# showme — build plan (camera web app) · v2: live mode

> Open the camera, point it at anything and ask out loud.
> It talks back in real time and draws arrows on the **live video** that stay on the thing as you move.
> It watches you do each step and **moves on by itself** when you've done it.

Working name: **showme** (rename it freely). Status: plan only, nothing built yet.

---

## 0. Why this exists
- Clicky points and draws on your screen. On phones, an app can't freely see other apps' screens (iOS especially), so the natural eyes for a phone Clicky are the camera.
- Real-world "how do I…" questions are everywhere: connecting a laptop to a TV, router lights and reset holes, espresso machines, car dashboard symbols, breaker panels, lab equipment, the wrong line on a worksheet.
- heyclicky is hiring a mobile engineer to bring it to phones. This is a working v0 of what that could feel like.
- As a web app, anyone (Farza) can try it from a link, with no App Store.

---

## 1. The experience

### Live mode (the main experience)
1. Open the link → the rear camera fills the screen, with a small cursor buddy in the corner. Tap **Start** once (iPhone needs one tap before it allows the mic and sound).
2. Just talk: "how do I connect this to the TV?" You can interrupt it anytime, like a call.
3. It answers out loud and shows a step card: **Step 1 of 3: plug the HDMI cable into this port**.
4. An arrow appears **on the live video**, on the port, and **stays on it as you move the phone**.
5. You plug it in → it sees it → "nice, now grab the TV remote" → the card moves to step 2 and the arrow jumps to the next thing.
6. Say "wait, which one?", "go back", "repeat" or "next" anytime. Tapping the card works too.
7. If it can't see what it needs, it says so: "show me the back of the TV."
8. Risky tasks (mains power, gas, a running car engine) get a caution first, spoken and on screen.

### Snapshot mode (the fallback and the Day 1–2 foundation)
Ask → the frame freezes → marks are drawn on that photo, with Next / Back through the steps. It's used when the live connection fails or is too slow, and it's where the overlay and prompt get built first.

---

## 2. Scope
**v1 must have:** live mode (voice in and out, 1 frame/sec to the model, tool calls that draw marks, on-phone tracking so marks stick, auto-advance when a step is done); snapshot mode as a fallback; caution and need-view; an access code; error states; add to home screen.

**Later:** true 3D anchoring (native app or Android WebXR), history, a share card (plus replay), voices in more languages.

---

## 3. Architecture

```
LIVE (main)
  Phone ──POST /api/live-token (X-Access-Code)──► Worker ──► mints a short-lived Gemini token
  Phone ⇄ Gemini Live over WebSocket (using that token)
          in:  mic audio (streamed) + 1 camera frame per second
          out: spoken audio + tool calls (set_steps, point_at, step_done, need_view, caution)
  Phone:  tracks every mark at ~30 fps between tool calls, so arrows stick

SNAPSHOT (fallback)
  Phone ──POST /api/ask {image, question, history}──► Worker ──► Gemini (gemini-3.7-flash)
                                                               └► Claude (claude-sonnet-5-5)
```

Why it's split this way:
- **The Live API is the only piece that streams voice and video both ways in real time.** It takes audio, video frames and text in and streams audio out, and it supports tool calls.
- **The API key never reaches the phone.** The Worker checks your access code and hands out a short-lived token. The phone connects to Gemini Live with that token.
- **Structured JSON output isn't available in Live sessions**, so everything the app draws comes through **tool calls** with arguments.
- **The model only sees about 1 frame per second** (that's the max you can send). The phone fills the gap by tracking the marks itself at 30 fps.

### Deploy (once the code exists)
```
npm i -g wrangler
wrangler login
wrangler secret put GEMINI_API_KEY
wrangler secret put ANTHROPIC_API_KEY
wrangler secret put ACCESS_CODE
wrangler deploy           # → https://showme.<your-subdomain>.workers.dev
```

`wrangler.toml` (sketch):
```toml
name = "showme"
main = "src/worker.js"
compatibility_date = "2026-11-01"

[assets]
directory = "./public"
binding = "ASSETS"

[vars]
GEMINI_LIVE_MODEL = "gemini-3.1-flash-live-preview"   # check the Live API docs; names change
GEMINI_MODEL      = "gemini-3.7-flash"
CLAUDE_MODEL      = "claude-sonnet-5-5"
```
Requests for files in `public/` are served directly. Everything else reaches the Worker, which handles `/api/*` and falls back to `env.ASSETS.fetch(request)`.

---

## 4. Repo layout

```
showme/
  wrangler.toml
  src/
    worker.js          # routes, access code, rate limit, /api/live-token, /api/ask
    providers.js       # snapshot: gemini(), claude(), normalize()
    prompts.js         # live system instruction + tool declarations; snapshot prompt + schema
  public/
    index.html
    app.js             # state machine (live + snapshot)
    camera.js          # getUserMedia, frame capture, frame ids
    live.js            # Gemini Live WebSocket: setup, audio/video out, tool calls in
    audio.js           # mic → PCM (AudioWorklet), playback of model audio
    pcm-worklet.js     # AudioWorklet processor
    tracker.js         # optical-flow tracking of marks + latency compensation
    overlay.js         # SVG hand-drawn marks + cover mapping
    style.css
    manifest.webmanifest
    icons/
  test/
    mock-response.json         # snapshot mock
    live-script.json           # fake tool-call timeline for live mock
    photos/ + labels.json      # pointing-accuracy eval
    videos/hdmi.y4m            # scripted fake-camera video
    ui.spec.js                 # Playwright with fake camera + mocks
  README.md
```

---

## 5. Frontend

### 5.1 Camera and audio capture
- `getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: { echoCancellation: true, noiseSuppression: true } })`
  - **echoCancellation matters:** without it, the model hears its own voice through the speaker and interrupts itself.
- `<video autoplay playsinline muted>` (`playsinline` is required on iOS).
- Everything starts from the **Start** tap: `AudioContext.resume()`, mic permission, camera permission.

### 5.2 Frames to the model (live)
- Once per second while a task is active: draw the video to a canvas with a **768 px** long side → JPEG 0.7 → send as a realtime video frame.
- Give each sent frame an id and timestamp, and keep the last ~3 s of frames' tracking state (needed for §6.4).
- Pause frames when nothing is happening (no task, no speech for 20 s) to save cost.

### 5.3 Voice (live)
- Mic → AudioWorklet → raw 16-bit PCM (16 kHz in; the docs list exact formats) → stream to the session.
- Model audio (24 kHz PCM per the docs) → queue into an AudioContext and play. Stop playback instantly when the API reports you interrupted.
- Show live captions of both sides if the session returns transcriptions (nice for noisy places).

### 5.4 Voice (snapshot fallback)
- In: `window.SpeechRecognition || window.webkitSpeechRecognition`. Safari 14.5+ supports it; installed home-screen apps are inconsistent, so keep a typed box.
- Out: `speechSynthesis`.

### 5.5 Overlay
- An SVG layer over the live `<video>` (or over the frozen frame in snapshot mode).
- **Cover mapping (the most common bug):** the video is shown with `object-fit: cover`, so part of the image is cropped off. Map normalized coordinates to the screen with
  `scale = max(W / iw, H / ih)`, `offX = (W − iw·scale) / 2`, `offY = (H − ih·scale) / 2`, `sx = x·iw·scale + offX`, `sy = y·ih·scale + offY`.
  Unit-test it with a grid image, in portrait and landscape.
- Mark types: **arrow** (curved, hand-drawn, comes in from the emptier side and stops just short of the target, with a target dot), **circle** (a wobbly ellipse), **box** (a rounded rectangle), plus a **label** pill (≤ 3 words).
- Hand-drawn look: jitter the control points and draw each stroke twice (the second pass offset, at 50% opacity). Animate the draw-in with `stroke-dashoffset` (~400 ms). It matches Clicky's hand-drawn annotations.
- When a mark is being tracked, move it smoothly (lerp toward the tracked position each frame). When tracking confidence drops, fade it to 40% and show a small "finding it…" pulse.
- If a mark leaves the screen, show an edge arrow pointing toward it.

### 5.6 Step card and states
- Bottom card: step text, progress dots (1 of 3), Back / Next, plus a ✓ chime and a short pop animation when a step completes.
- States: `idle → connecting → live(listening | talking) → step(i) → done`, plus `need_view`, `caution`, `reconnecting`, `snapshot` (fallback) and `error` (no camera or mic, offline, rate limited).

### 5.7 Access code and home screen
- On first open, ask for the code (or read `?code=` from the link) and store it in `localStorage`.
- `manifest.webmanifest` (`display: standalone`), `apple-touch-icon`, `apple-mobile-web-app-capable`.

---

## 6. Live mode (the core)

### 6.1 Session setup
- `POST /api/live-token` → the Worker checks the access code and rate limit, then creates a **short-lived token** restricted to the Live model and a ~10 min lifetime.
- The phone opens the Live WebSocket with that token and sends the setup message first: model, audio response, voice, the system instruction (§8.1) and the tool declarations (§6.2).
- Turn on **context-window compression and session resumption** (video sessions have tight default limits; check current numbers in the docs). Reconnect transparently and keep the step state on the phone.

### 6.2 Tools (what the model can do to the screen)

| tool | arguments | when the model calls it |
|---|---|---|
| `set_steps` | `steps: [{ text, done_when }]` | once it knows the procedure (or to replace it) |
| `point_at` | `step`, `marks: [{ kind: arrow/circle/box, label, point: [y, x] or box: [ymin, xmin, ymax, xmax] }]`, normalized 0–1000 on **the latest frame it saw** | at the start of each step, when the thing moved a lot, or when the phone asks it to re-point; at most ~1×/s |
| `step_done` | `step` | when that step's `done_when` is clearly visible |
| `need_view` | `instruction` | when the needed part isn't in view |
| `caution` | `text` | before a risky step |
| `clear_marks` | (none) | when marks no longer apply |

The phone answers every tool call right away (e.g. `{ ok: true, frame_id: 812 }`) so the model keeps talking.

### 6.3 Auto-advance ("if I do it, it moves on")
- Every step carries a visual **done_when**: "the HDMI plug is fully inside the port", "the TV shows the laptop's screen", "the light is solid green".
- The model is watching the 1 fps frames and calls `step_done` when it sees the condition, then says a short "nice" and points at the next step.
- Backups: saying "next" or "done", or tapping Next. If the model calls `step_done` while the phone's tracker says the target was covered or out of view, wait one more frame and confirm before advancing.
- A short ✓ chime plays, the card animates, and the old marks fade as the new ones draw in.

### 6.4 Making arrows stick (tracking + latency compensation)
The model's coordinates arrive ~0.5–1.5 s after the frame it looked at, and the phone has moved since.
1. **Track the scene every frame:** grayscale at ~360 px wide → find corners (`goodFeaturesToTrack`) → pyramidal Lucas–Kanade optical flow frame to frame → estimate a homography with RANSAC. Use **OpenCV.js** (about 9 MB, load it lazily) or **jsfeat** (tiny, has pyramidal LK).
2. **Keep a transform history:** for each recent frame, store the transform to the current frame.
3. **When `point_at` arrives:** take its coordinates in frame F (the last frame sent before the call), apply F → now from the history, and place the mark there.
4. **Then follow it:** update every frame with the incremental transform. For extra stickiness, track a small patch of points around each mark (median flow).
5. **Confidence:** if too few points survive (hand in the way, big turn), fade the mark and send a text nudge to the session: "re-point step 2". The model answers with a fresh `point_at`.

Limits: these are 2D stickers glued to the video, not true 3D AR. Small moves are fine; big moves or turning around trigger a re-point (~1 s). Safari doesn't support WebXR AR on iPhone, so true 3D anchors need a native app (ARKit) later; Android Chrome could use WebXR anchors.

### 6.5 Conversation behavior
- Built-in voice activity detection handles turn-taking; the user can talk over it and it stops.
- Keep spoken answers short (1–2 sentences per step); the card holds the detail.
- "repeat", "go back", "skip", "what's this?" all work naturally.

### 6.6 Fallback
If the Live connection fails twice, or the round trip stays over ~3 s, switch to snapshot mode automatically and say so on screen.

---

## 7. Snapshot backend (`POST /api/ask`)
Request:
```json
{ "image": "<base64 jpeg>", "width": 1024, "height": 768,
  "question": "how do I reset this?", "history": [{ "q": "...", "a": "..." }],
  "lang": "en-CA", "provider": "gemini" }
```
Response (both providers are normalized to this):
```json
{ "say": "That's the reset hole on the back. Hold it in for about ten seconds.",
  "caution": null, "need_view": null,
  "steps": [
    { "text": "Hold the reset hole for 10 seconds with a pin", "done_when": "the lights blink",
      "marks": [{ "kind": "circle", "x": 0.42, "y": 0.58, "w": 0.06, "h": 0.05, "label": "reset" }] } ] }
```
- **Gemini:** `POST https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent` with `x-goog-api-key`; image as `inlineData`; `generationConfig: { responseMimeType: "application/json", responseSchema, temperature: 0.2 }`. Ask for points as `[y, x]` and boxes as `[ymin, xmin, ymax, xmax]`, normalized 0–1000 (Gemini's native convention), then convert.
- **Claude:** `POST https://api.anthropic.com/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`, `claude-sonnet-5-5`); give the image size, ask for pixel coordinates and JSON only; parse tolerantly; retry once.
- **Validation:** clamp to [0, 1]; ≤ 6 steps; ≤ 3 marks per step; labels ≤ 24 characters; on error, try the other provider once.
- Checks: access code; image ≤ 1.5 MB; rate limit (e.g. 30 asks per 10 min per IP).

---

## 8. Prompts (drafts)

### 8.1 Live system instruction
```
You are standing next to the user, watching through their phone camera and talking with them.
Be a calm, friendly expert. Speak in short sentences.

When they ask how to do something:
1. Call set_steps with the steps in order. Each step has a short imperative "text" and a visual
   "done_when" you can check in the camera (e.g. "the plug is fully inside the HDMI port").
2. Say step 1 out loud and call point_at for it, using coordinates in the latest frame you saw:
   points as [y, x], boxes as [ymin, xmin, ymax, xmax], normalized 0–1000, origin top-left.
3. Watch the camera. When done_when is clearly visible, call step_done, say a quick confirmation,
   then point at the next step.

Rules:
- Only point at things you can actually see. If the needed part isn't visible, call need_view
  with one short instruction instead of guessing.
- Call point_at again when the target moved a lot or when asked to "re-point". No more than once per second.
- If a step could hurt someone (mains electricity, gas, a running engine, heights, chemicals,
  hot surfaces), call caution first and make the safe action the first step.
- If the user says "next", "back", "repeat" or "skip", follow it.
- Answer in the user's language.
```

### 8.2 Snapshot prompt
The same rules, but return one JSON object with `say`, `steps` (with `done_when` and `marks`), `caution` and `need_view`.

---

## 9. Milestones (5 days)

| Day | Goal | Done when |
|---|---|---|
| **1** | Snapshot pipe | Camera + capture + typed question → Worker → Gemini → raw JSON on the phone, deployed to workers.dev |
| **2** | Snapshot mode complete | Overlay with cover mapping, step cards, spoken answer, hold-to-talk. Prompt and overlay are now proven |
| **3** | Live session | `/api/live-token`, WebSocket, mic in / voice out, 1 fps frames, tools logged; marks drawn on the live video at the reported spot (no tracking yet) |
| **4** | It sticks and moves on | Tracker + latency compensation, re-point on lost tracking, `step_done` auto-advance with chime and card animation |
| **5** | Magic + demo | Hand-drawn animation, cursor buddy, reconnect and fallback, pointing eval, demo video (cut with replay) |

---

## 10. Testing
- **Mock modes:** `?mock=1` (snapshot JSON) and `?mock=live` (plays `live-script.json`: tool calls at set times over a fake-camera video). Build the whole UI without API cost.
- **Playwright:** Chrome's fake camera (`--use-fake-device-for-media-stream --use-file-for-fake-video-capture=hdmi.y4m`) + mocks → screenshots of each state at iPhone size.
- **Tracker test:** record a 20 s phone video of moving around a laptop with a known port location; measure how far the tracked mark drifts from the true spot (target: < 5% of the screen width, recovers within 1.5 s after a re-point).
- **Auto-advance test:** scripted videos (plugging in HDMI, flipping a switch). Measure time from the action to `step_done` (target ≤ 2.5 s) and false advances (target 0).
- **Pointing eval:** 30 photos + `labels.json` → hit rate for Gemini vs Claude in snapshot mode; the same photos as single frames in a Live session.
- **Devices:** iPhone Safari, iPhone home-screen app, Android Chrome, low light, landscape, speaker vs AirPods (echo).

---

## 11. Demo for Farza (20–30 s)
1. Point at a laptop → "how do I connect this to the TV?" → an arrow lands on the HDMI port and **follows it as you move**.
2. Plug the cable in → it notices on its own: "nice, now the remote" → the arrow jumps to the input button.
3. Press it → "you're on HDMI 1, you're done."
4. Optional: point at a handwritten line → "what's wrong here?" → it circles the wrong step.

Screen-record the phone, cut it with replay, and send it in the same email as replay.
Line: "clicky's pointing, through your phone camera, live. works from a link: [url]?code=[code]"

---

## 12. Cost and abuse
- A live session costs more than a photo, because audio and video stream continuously. Cap sessions (e.g. 5 minutes), send frames only during a task, and pause after 20 s of silence.
- Check current Live API pricing and set a budget alert in Google AI Studio.
- Access code + short-lived tokens + rate limit before sharing the link; change the code after the demo.

---

## 13. Risks and fixes

| Risk | Fix |
|---|---|
| The model only sees 1 frame/sec | Track on the phone between frames; latency compensation (§6.4) |
| Arrows drift or slide off | Homography + per-mark patch tracking; fade + auto re-point when confidence drops |
| Hands cover the target while you do the step | Expected: keep the last position faded; `step_done` confirms on the next clear frame |
| False "done" | Specific `done_when` wording; double-check on the next frame when the target was occluded |
| The model hears itself | `echoCancellation: true`; test with the speaker and with AirPods |
| Live model names / limits change (preview) | Model name in config; session resumption; automatic snapshot fallback |
| iPhone home-screen app quirks (mic, speech) | Test early; live mode uses its own audio pipeline, not Web Speech |
| Someone abuses your key | Short-lived tokens, access code, rate limit, budget alert |
| Confident wrong advice on risky tasks | caution tool; need_view instead of guessing; never mark what isn't visible |

---

## 14. Later: true 3D (native)
A native iPhone app with ARKit can raycast the model's 2D point onto real surfaces and drop an anchor, so the arrow stays locked in 3D even if you walk around. On Android, Chrome's WebXR hit-test and anchors can do something similar in the browser. Do this after the web version proves the idea.

---

## 15. Kickoff prompt (paste into Claude Code)
> Read showme-build-plan.md. Build Day 1 only: wrangler.toml, src/worker.js + providers.js (Gemini only) + prompts.js, and a minimal public/ app with the camera, a typed question and the raw JSON shown on screen. Include `?mock=1`. Then tell me the exact commands to deploy to workers.dev and open it on my phone.
