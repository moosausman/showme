// A Gemini Live session over WebSocket, with a short-lived token from the Worker (POST /api/live-token): mic audio
// and camera frames out; the model's voice, transcripts and tool calls in. When the server says it's going away, or
// the socket drops, it reconnects with the last session-resumption handle (a fresh token each time), and the
// conversation carries on.
//
// Events (EventTarget, detail in e.detail):
//   open {resumed}  audio {data, rate}  interrupted  turn  user-text {text}  model-text {text}
//   tool {id, name, args}  tool-cancel {ids}  reconnecting {attempt}  closed {reason, fatal}
import { bytesToBase64 } from "./camera.js";

export class LiveClient extends EventTarget {
  /** getToken(handle) → { token, wsUrl, setup, sessionMs } */
  constructor({ getToken }) {
    super();
    this.getToken = getToken;
    this.ws = null;
    this.handle = null;
    this.resumable = false;
    this.closing = false;
    this.ready = false;
    this.attempts = 0;
    this.sessionMs = 5 * 60 * 1000;
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /** Connect (or reconnect, resuming); resolves once the setup is complete */
  async connect() {
    this.closing = false;
    const resumed = !!this.handle;
    const t = await this.getToken(this.handle);
    if (t.sessionMs) this.sessionMs = t.sessionMs;
    const url = `${t.wsUrl}?access_token=${encodeURIComponent(t.token)}`;
    await new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      this.ready = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* closing */
        }
        reject(Object.assign(new Error("The live connection took too long to start."), { code: "live_timeout" }));
      }, 12000);
      ws.onopen = () => ws.send(JSON.stringify({ setup: t.setup }));
      // (messages can arrive as Blobs, read asynchronously: handled strictly in order, so audio stays in order)
      let chain = Promise.resolve();
      ws.onmessage = (ev) => {
        chain = chain.then(() => onMessage(ev)).catch(() => {});
      };
      const onMessage = async (ev) => {
        const msg = await readMessage(ev.data);
        if (!msg || this.ws !== ws) return;
        if (msg.setupComplete && !settled) {
          settled = true;
          clearTimeout(timer);
          this.ready = true;
          this.attempts = 0;
          resolve();
          this.emit("open", { resumed });
          return;
        }
        this.handleMessage(msg);
      };
      ws.onerror = () => {
        /* followed by onclose */
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        this.ready = false;
        if (!settled) {
          settled = true;
          reject(Object.assign(new Error(`The live connection closed before it started (${ev.code}${ev.reason ? `: ${ev.reason}` : ""}).`), { code: "live_closed", wsCode: ev.code }));
          return;
        }
        if (this.ws === ws) this.dropped(ev);
      };
    });
  }

  handleMessage(msg) {
    // (what the session's used so far, for the cost estimate: the Live API reports it as it goes)
    if (msg.usageMetadata?.totalTokenCount) {
      // (a running total, or a turn's own: either way, what's new)
      const total = msg.usageMetadata.totalTokenCount;
      const prev = this.tokens || 0;
      this.emit("usage", { tokens: total >= prev ? total - prev : total });
      this.tokens = total;
    }
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) this.emit("interrupted");
      for (const part of sc.modelTurn?.parts ?? []) {
        const d = part.inlineData;
        if (d?.data && String(d.mimeType || "").startsWith("audio/")) {
          const rate = Number(/rate=(\d+)/.exec(d.mimeType)?.[1]) || 24000;
          this.emit("audio", { data: d.data, rate });
        }
      }
      if (sc.inputTranscription?.text) this.emit("user-text", { text: sc.inputTranscription.text });
      if (sc.outputTranscription?.text) this.emit("model-text", { text: sc.outputTranscription.text });
      if (sc.turnComplete) this.emit("turn");
    }
    for (const call of msg.toolCall?.functionCalls ?? []) {
      this.emit("tool", { id: call.id, name: call.name, args: call.args || {} });
    }
    if (msg.toolCallCancellation?.ids) this.emit("tool-cancel", { ids: msg.toolCallCancellation.ids });
    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable !== false && u.newHandle) this.handle = u.newHandle;
      this.resumable = u.resumable !== false;
    }
    if (msg.goAway) {
      // the server will close soon: move to a new connection now, carrying the conversation over
      this.reconnect("go_away");
    }
  }

  dropped(ev) {
    if (this.closing) {
      this.emit("closed", { reason: "closed", fatal: false });
      return;
    }
    // 1007 / 1008: the server refused what was sent (a bad setup, an expired token): reconnecting won't help
    const fatal = ev.code === 1007 || ev.code === 1008 || ev.code === 1003;
    if (fatal) {
      this.emit("closed", { reason: ev.reason || `closed (${ev.code})`, fatal: true, code: ev.code });
      return;
    }
    this.reconnect("dropped");
  }

  async reconnect(why) {
    if (this.reconnecting || this.closing) return;
    this.reconnecting = true;
    const old = this.ws;
    this.ws = null;
    try {
      old?.close();
    } catch {
      /* gone */
    }
    while (!this.closing && this.attempts < 3) {
      this.attempts++;
      this.emit("reconnecting", { attempt: this.attempts, why });
      try {
        await this.connect();
        this.reconnecting = false;
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 600 * this.attempts));
      }
    }
    this.reconnecting = false;
    if (!this.closing) this.emit("closed", { reason: "Couldn't reconnect.", fatal: true });
  }

  send(obj) {
    if (this.ws && this.ready && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  /** A mic chunk (Int16Array, 16 kHz) */
  sendAudio(pcm) {
    return this.send({ realtimeInput: { audio: { data: bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), mimeType: "audio/pcm;rate=16000" } } });
  }

  /** Push to talk: the user started talking (the model stops speaking) */
  talkStart() {
    return this.send({ realtimeInput: { activityStart: {} } });
  }

  /** Push to talk: the user stopped (their turn is over); a cancelled one is ended too, so the session isn't left
   *  waiting */
  talkEnd() {
    return this.send({ realtimeInput: { activityEnd: {} } });
  }

  /** A camera frame (base64 JPEG) */
  sendFrame(b64) {
    return this.send({ realtimeInput: { video: { data: b64, mimeType: "image/jpeg" } } });
  }

  /** Text into the conversation (the app's [phone] notes, or typed questions) */
  sendText(text) {
    return this.send({ realtimeInput: { text } });
  }

  /** The answer to a tool call, sent at once so the model keeps going */
  respond(id, name, response) {
    return this.send({ toolResponse: { functionResponses: [{ id, name, response }] } });
  }

  close() {
    this.closing = true;
    try {
      this.ws?.close(1000, "bye");
    } catch {
      /* closed */
    }
    this.ws = null;
    this.ready = false;
  }
}

async function readMessage(data) {
  try {
    if (typeof data === "string") return JSON.parse(data);
    if (data instanceof Blob) return JSON.parse(await data.text());
    if (data instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
  return null;
}
