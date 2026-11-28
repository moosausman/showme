# showme

Point your phone camera at anything and ask out loud. It talks back in real time, draws hand-drawn arrows on the
**live video** that stay on the thing as you move, and **moves on by itself** when it sees you've done each step.

It's a web app, so it opens from a link with no App Store. The plan it was built from is [docs/build-plan.md](docs/build-plan.md).

| Pointing, stuck to the port | It saw the plug go in: step 2 | Done | Snapshot mode |
|---|---|---|---|
| ![](docs/screenshots/live-1-pointing.png) | ![](docs/screenshots/live-3-step-two.png) | ![](docs/screenshots/live-4-done.png) | ![](docs/screenshots/snapshot-1-answer.png) |

*(Screenshots from the end-to-end test: Chromium's fake camera playing a generated video of a laptop and a TV remote, at
iPhone size. The model's side is scripted there; see [Testing](#testing).)*

## Try it without any keys

```bash
npm install
```

```bash
npm run serve
```

Then open <http://127.0.0.1:8787/?mock=live> (a scripted live session) or <http://127.0.0.1:8787/?mock=1> (snapshot mode
with a canned answer). The camera needs https or localhost, so to try it on a phone, deploy it (below) and open
`https://…/?mock=live`.

## Deploy (Cloudflare Workers)

```bash
npm install -g wrangler
```

```bash
wrangler login
```

```bash
wrangler secret put GEMINI_API_KEY
```

```bash
wrangler secret put ANTHROPIC_API_KEY
```

```bash
wrangler secret put ACCESS_CODE
```

```bash
wrangler deploy
```

That prints `https://showme.<your-subdomain>.workers.dev`. Open `https://showme.<your-subdomain>.workers.dev/?code=<ACCESS_CODE>`
on your phone: the code is kept on the phone and dropped from the address bar. Tap **Start**. To add it to the home
screen, use Share → *Add to Home Screen* (iPhone) or *Install app* (Android).

Before deploying, **check the model names** in `wrangler.toml` against Google's and Anthropic's model lists. The
`[vars]` there are the plan's: `GEMINI_LIVE_MODEL = "gemini-3.1-flash-live-preview"`, `GEMINI_MODEL =
"gemini-3.7-flash"`, `CLAUDE_MODEL = "claude-sonnet-5-5"`. Live model names change often. `ANTHROPIC_API_KEY` is
optional; without it, snapshot mode uses Gemini only.

For `wrangler dev`, copy `.dev.vars.example` to `.dev.vars` and fill it in.

## How it works

```
LIVE (main)
  Phone ──POST /api/live-token (X-Access-Code)──► Worker ──► mints a one-use Gemini token, the session's setup locked in
  Phone ⇄ Gemini Live over WebSocket (with that token)
          out: mic audio (16 kHz PCM) + 1 camera frame a second (768 px JPEG)
          in:  spoken audio (24 kHz PCM), transcripts, tool calls: set_steps, point_at, step_done, need_view, caution, clear_marks
  Phone:  tracks the scene every camera frame, so the marks stick between the model's looks

SNAPSHOT (fallback)
  Phone ──POST /api/ask {image, question, history}──► Worker ──► Gemini (structured JSON, [y, x] in 0–1000)
                                                               └► Claude (structured output, pixels), each the other's fallback
```

- **The API keys never reach the phone.** The Worker checks the access code (compared in constant time), rate-limits
  each route per client, and hands out a short-lived token. The token can be used once, must start a session within
  a minute, and has the whole session setup locked into it (model, system prompt, tools, voice). So a leaked token
  can only run this app's session. Requests from other origins are refused.
- **Everything drawn in live mode comes through tool calls**, because Live sessions have no structured output. The
  phone answers each call at once (`{ok: true, frame_id: 812}`) so the model keeps talking.
- **Sessions:** context-window compression is on. A GoAway or a dropped socket reconnects with the session-resumption
  handle and a fresh token, and the conversation carries on. Steps are kept on the phone. A new session started in
  the middle of a task is told where you are. Sessions are capped at 5 minutes (`LIVE_SESSION_MINUTES`). Frames stop
  after 20 seconds with no task and nobody talking. Everything stops when the app goes to the background.
- **Fallback:** if the live connection fails twice, or replies keep taking more than 3 seconds, it switches to
  snapshot mode and says so.

### Making the arrows stick ([`public/tracker.js`](public/tracker.js))

The model sees about one frame a second, and its answer arrives up to a second or more after the frame it looked at.
The phone fills the gap:

1. **Every camera frame:** grayscale at 480 px, FAST corners, pyramidal Lucas–Kanade optical flow, and a homography
   by RANSAC ([jsfeat](https://github.com/inspirit/jsfeat), MIT, vendored). The homographies are chained, so the
   transform from any frame in the last ~8 s to now is known.
2. **Latency compensation:** each frame sent to the model carries a small frame number in its corner (`F812`), and
   `point_at` names the frame it pointed in. The mark goes through that frame's transform to where the thing is now.
   When the model doesn't name a frame, the app uses the last frame sent longer ago than the model usually takes. It
   learns that delay from the calls where the model did name the frame.
3. **Each mark also tracks its own small patch of points.** Those points are checked forward and backward, and only
   their movement beyond the scene's own motion is added, which helps where the scene isn't flat. If the patch
   wanders from where the scene's motion puts the mark, the patch is following something else (a hand over the
   port). The mark then sticks with the scene's motion and fades.
4. **Confidence:** a mark the tracker can't hold fades to 40% with a "finding it…" pulse. After 1.3 s the app quietly
   tells the model `[phone] Re-point step 2…`, and it calls `point_at` again. A mark that's off screen, or hidden
   under the step card, becomes an arrow at the edge pointing to it, with its label.
5. **Auto-advance:** each step has a visual `done_when`. The model calls `step_done` when it sees it, with a chime and
   a ✓. If the target was covered in the frame the model looked at, the step waits for a clear frame and a second
   `step_done`. "Next", "back" and "skip" work by voice or with the buttons.

These are 2D stickers on the video, not 3D anchors. Small moves are fine. A big turn means a re-point (about a second).

### The marks

These are hand-drawn: a loop that overshoots where it started, a box drawn in one stroke, and an arrow that bows a
little, with its head drawn in one go. Each one draws in over about 400 ms and is gone over twice, the second pass
lighter. Arrows come in from the emptiest side of the picture around the target, keeping the tail on screen and off
other marks. The shapes and Clicky's flight arc for the cursor buddy are ported from Max
([`moosausman/max`](https://github.com/moosausman/max): `web/src/lib/hand.ts`, `lib/maxSketch.ts`,
`lib/maxBoard.ts flightAt`, `lib/cursor.ts`).

## Files

```
src/worker.js        routes, access code, rate limits, /api/session, /api/live-token, /api/ask
src/providers.js     snapshot: gemini(), claude() (Anthropic SDK, structured output, server-side refusal fallback)
src/prompts.js       the live system instruction and tool declarations; the snapshot prompt and schemas
public/app.js        the state machine: idle → connecting → live (listening | talking) ⇄ reconnecting; snapshot; error
public/live.js       Gemini Live over WebSocket: setup, audio and frames out, audio, transcripts and tool calls in, resume
public/mock-live.js  ?mock=live: the same interface, playing a script
public/camera.js     camera and mic, every-frame callback, frames for the model (with their number and tracker reference)
public/audio.js      AudioContext unlocked by the Start tap, mic → PCM worklet, the model's voice queued, the chime
public/pcm-worklet.js  mic → 16 kHz 16-bit PCM in 40 ms chunks
public/tracker.js    optical-flow tracking, latency compensation, per-mark patches, confidence
public/marks.js      the SVG marks, cover mapping, smoothing, fading, edge arrows, label pills
public/buddy.js      the cursor buddy
public/speech.js     snapshot mode's hold-to-talk (Web Speech) and spoken answers
public/lib/          pure code shared with the tests (and norm.js with the Worker): cover mapping, homographies,
                     cleaning model output, hand-drawn strokes
```

### Settings in the link

| | |
|---|---|
| `?code=…` | the access code (kept on the phone, removed from the address bar) |
| `?mock=live` / `?mock=1` | the scripted live demo / snapshot with a canned answer (no server calls) |
| `?mode=snapshot` | start in snapshot mode |
| `?provider=claude` | snapshot mode asks Claude first |
| `?debug` | tracker numbers on screen |
| `?stamp=0` | don't number the frames sent to the model |
| `?lag=300` | how long after sending a frame the model can first have seen it, in ms (default 300) |

## Testing

```bash
npm test
```

These are unit tests for the cover mapping (portrait and landscape, on a grid), homographies, cleaning model output,
the hand-drawn strokes, the Worker's routes (access code, origin, rate limits, photo checks, provider fallback, the
token request's exact body) and both providers against stand-ins.

```bash
node test/make-video.mjs && node test/e2e.mjs
```

These are the end-to-end tests in Chromium at iPhone size, with a fake camera:
- **The video.** `make-video.mjs` generates a 12 s portrait video of a desk, a laptop's side and a TV remote. The
  camera pans, zooms and tilts, a hand passes over the HDMI port, and then a plug goes in. Every frame carries its
  number as a barcode, and `truth.json` says where the port and the remote's Input button are in every frame.
- **Live, scripted** (`test/live-hdmi.json`). The stand-in "model" reads the barcode of the frame it saw and points at
  the true port position for that frame, with a model's latency (0.7–1.4 s). The test measures how far each drawn mark
  is from the real port as the camera moves. It also checks step 1 → step 2 → done.
- **Live, protocol.** The real `LiveClient` runs against a stand-in Gemini Live WebSocket. It checks the setup, 1
  frame a second, mic audio, the model's audio and tool calls, the tool responses, a GoAway, and a reconnect that
  resumes with the handle.
- **The rest:** live failing twice falls back to snapshot mode; snapshot mode (freeze, marks, Next/Back, back to live
  with the marks following); the access code.

Latest run: 5/5 passed. Mark error as a share of the screen width (390 px), over about 50 samples each:

| mark | how it was placed | median | p90 | max |
|---|---|---|---|---|
| arrow on the port | frame not named, model latency 0.7 s | 1.4% | 2.4% | 3.2% |
| arrow on the port | frame named, latency 1.4 s | 2.8% | 4.5% | 5.4% |
| arrow on the port | frame not named, latency 1.4 s (learnt) | 1.7% | 2.6% | 3.1% |
| circle on Input | frame named, latency 0.9 s | 1.4% | 2.0% | 2.8% |

The plan's target was under 5%. Across runs the medians stayed at 1–3%, including while the hand covered the port.
Before the per-mark patch learnt to spot a hand, the hand dragged a mark 11% off. Before the app learnt the model's
latency, a mark placed from the wrong frame was 17% off.

```bash
node test/eval-pointing.mjs --live
```

This is the pointing eval: your own photos, with targets labelled in `test/photos/labels.json` (see
`labels.example.json`). It reports the hit rate for Gemini against Claude in snapshot mode, and with `--live` for the
same photos as single frames in a Live session. It runs against a server with real keys, so it costs money.

## What's verified and what isn't

- **Verified here:** everything above, in headless Chromium. The Live WebSocket endpoint and its `access_token`
  parameter were checked against Google's real server: a fake token was refused with "Missing or malformed auth
  token… pass it in an `access_token` query parameter", so the URL and parameter are right. The Worker bundles with
  `wrangler deploy --dry-run`.
- **Not verified:**
  - **A real Gemini Live session or a real snapshot answer.** There was no API key here. The message shapes follow
    Google's `@google/genai` SDK (3.6.1): `setup`, `realtimeInput.audio` / `video` / `text`, `toolResponse`,
    `sessionResumption`, `auth_tokens` with `bidiGenerateContentSetup`.
  - **How well the real model picks `done_when` moments and frame numbers.** That needs a phone and real tasks.
  - **iPhone Safari, the home-screen app, Android, AirPods.** Live mode has its own echo guard: while showme talks,
    quiet mic input is sent as silence, so its own voice doesn't interrupt it.
- **To do first with real keys:** confirm the model names, run a session, and run `test/eval-pointing.mjs`.

## Cost and abuse

A live session streams audio and video both ways, so it costs more than a photo. Sessions are capped (5 min), frames
pause when nothing's happening, and the app stops when it's in the background. Before sharing the link, you have the
access code, one-use tokens and per-client rate limits (30 asks and 12 live sessions per 10 minutes per IP, per Worker
instance). For a hard limit across instances, uncomment the `[[ratelimits]]` binding in `wrangler.toml`. Also set a
budget alert in Google AI Studio, and change the code after a demo.

## Later

- True 3D anchors: a native iPhone app with ARKit, or Android's WebXR hit-test and anchors.
- History, a share card, replay, voices in more languages.
