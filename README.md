# showme

Point your phone camera at anything and ask out loud. It talks back in real time, draws hand-drawn arrows on the
**live video** that stay on the thing as you move, and **moves on by itself** when it sees you've done each step.

It's a web app, so it opens from a link with no App Store. The plan it was built from is [docs/build-plan.md](docs/build-plan.md).

| Pointing, stuck to the port | It saw the plug go in: step 2 | Done | Snapshot mode |
|---|---|---|---|
| ![](docs/screenshots/live-1-pointing.png) | ![](docs/screenshots/live-3-step-two.png) | ![](docs/screenshots/live-4-done.png) | ![](docs/screenshots/snapshot-1-answer.png) |

| AR mode (Android): pinned in 3D | The share card | History | A recorded clip |
|---|---|---|---|
| ![](docs/screenshots/ar-pinned.png) | ![](docs/screenshots/share-card.png) | ![](docs/screenshots/history.png) | ![](docs/screenshots/clip.png) |

*(Screenshots from the end-to-end test: Chromium's fake camera playing a generated video of a laptop and a TV remote at
iPhone size, and for AR a stand-in WebXR device. The model's side is scripted there; see [Testing](#testing).)*

**What's in it**
- **Live mode on Claude** (the default): you talk, Claude looks at the camera and answers out loud, draws marks that
  stick to the thing as you move, and moves on by itself when it sees you've done a step. ElevenLabs is optional and
  gives it a voice and ears. You choose the Claude model and effort in Settings.
- **Live mode on Gemini Live** (optional): the same, with voice both ways in real time.
- **AR mode (Android Chrome):** marks pinned in 3D on the real surface, so they stay put as you walk around.
- **Snapshot mode:** a fallback using one photo and one answer, from Gemini or Claude.
- **History:** your past tasks on the phone, each with its picture, plus "do it again".
- **A share card:** the picture with its marks, the question and the steps, as one image.
- **Replay:** record a clip of the session (camera, marks, captions, step card, both voices) to share.
- **Languages and voices:** 19 languages plus "same as this phone", and 8 live voices.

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

## It checks your work

Every step has a `done_when` and a few `common_mistakes`, written by the model when it plans. While a step is open,
each check of the camera ([`/api/check`](src/worker.js)) says one of four things, as
`{status, what_is_off, confidence}`. What the phone does about it is decided by [`public/lib/verdict.js`](public/lib/verdict.js):

| verdict | what happens |
|---|---|
| **done** | a short "nice", the next step, and a mark on it. It needs high confidence (≥ 0.85) or two "done" checks in a row on different frames, and **never** happens while the target is covered by a hand or off screen (the tracker knows). |
| **wrong** | it says exactly what's off ("that's the USB-C port; HDMI is the wider one to the left"), the step card turns orange and shakes, and it points at the right target again. The same mistake isn't repeated within 6 s. |
| **not_yet** | it keeps watching quietly; after ~20 s with no change it offers one hint. |
| **cant_see** | it asks you to show it the target, at most every 8 s. |

At the end, a one-line recap: "3 steps, 1 fix". With Gemini Live, the model reports what it sees through a
`step_check` tool, and the same rules apply.

- **Try each case without keys:** `?mock=live&scenario=done`, `wrong`, `not_yet` or `cant_see`.
- **The check eval** ([`test/eval-checks.mjs`](test/eval-checks.mjs)) measures verdict accuracy, false "done" and
  time to verdict on real photos and clips. It gates the speed work: at least 90% correct and zero false "done".
  [`test/checks/README.md`](test/checks/README.md) lists exactly what to record.

## The screen

- **The camera fills it.** At the top, a slim status line (the engine, whether it's connected and what it's doing,
  ● to record a clip) and the menu. At the bottom, a glass step card (blurred, big text, progress dots, Back, Repeat,
  Not there, Next) above the big mic button, centred where a thumb reaches. The notch and the home bar are kept
  clear; held sideways, the card goes left and the mic right.
- **What it's doing, at a glance:**
  - listening: the mic button glows, with a live waveform and your words as you say them;
  - thinking: the cursor buddy flickers;
  - speaking: big captions, two lines at most, each word lit as it's said (by the streamed voice's playback, or the
    phone's own voice's word timings);
  - checking: a small eye pulses by the target;
  - done: a green flash round the screen, a tick drawn by the pen at what was done, the card's check mark, a chime;
  - wrong: the card shakes and turns orange with "Not quite · " and what's off, and a soft low cue.
- **Sounds** (a cue as it starts listening, a chime when a step's done, a low cue when something's wrong) can be
  turned off; on Android the phone also buzzes.
- **First launch:** three quick cards (point it at the thing, hold to talk, it checks your work), then a word on why
  the browser's about to ask for the camera and the microphone, before it does.
- **Settings:** the engine, a model for each job, planning effort and deep mode, the voice, the language, how
  careful the checks are (careful, normal or quick; it never moves on while your hand is over the part that
  matters), captions, sounds, push to talk or tap, and the debug overlay.
- Every control is at least 48 px, in the system font.

## Push to talk

The mic is **off** until you hold the big button at the bottom ([`public/talk.js`](public/talk.js)). Or, with
Settings → Talking → Tap, tap to start; it stops by itself after ~1.2 s of quiet.
- **The mic:** asked for with its own `getUserMedia`, separate from the camera, with echo cancellation, noise
  suppression and auto gain. Its track is stopped the moment you let go, so the phone's mic light goes off.
- **Accidental taps:** in hold mode, a press under ~250 ms sends nothing.
- **Talking over it:** pressing while showme is talking stops its voice at once, then listens.
- **Without the mic:** the camera check loop keeps running, so steps still move on by themselves. Back, Repeat and
  Next are on the card.
- **The button shows the state:**
  - idle: dimmed;
  - listening: it glows, with a live waveform and live words where the engine gives them;
  - thinking: three dots;
  - speaking: a speaker.
- **Gemini Live:** automatic voice detection is off in the session setup
  (`realtimeInputConfig.automaticActivityDetection.disabled`). The phone sends `activityStart` when you press and
  `activityEnd` when you let go.
- **Claude:** what you said while holding goes to ElevenLabs speech-to-text, or to the browser's own recognition.
- **On a computer:** hold the space bar.

## Running it with Claude (and ElevenLabs)

Put your keys in `.dev.vars` (copy `.dev.vars.example`). For a deployed copy, use `wrangler secret put` instead.

```
ANTHROPIC_API_KEY=sk-ant-...
ELEVENLABS_API_KEY=...          # optional: a natural voice, and hearing you on any phone
ACCESS_CODE=pick-a-code
GEMINI_API_KEY=                  # optional: Gemini Live as the other engine
```

Claude has no real-time voice-and-video API, so Claude live mode ([`public/claude-live.js`](public/claude-live.js))
is built from turns, each stage arranged so the first word comes as soon as it can:
- **Ears:** while you hold the talk button, the mic streams to ElevenLabs realtime speech-to-text
  (`scribe_v2_realtime`, over a WebSocket opened with a single-use token from `/api/stt-token`; the key stays on the
  server). Your words appear as you say them, and are ready the moment you let go. If realtime isn't available, the
  clip goes to batch speech-to-text (`/api/listen`, `scribe_v2`) after you let go. Without ElevenLabs, the browser's
  own speech recognition does it.
- **Brain:** what you said goes to Claude with the newest camera frame (768 px), the steps and the conversation
  (`/api/turn`, streamed). Claude writes the spoken words first (`<say>…</say>`) and then the steps and marks as JSON
  (the same actions Gemini Live takes). The fixed part of the prompt is cached. Claude saw exactly the frame it points
  in, so marks land without guessing which frame it meant.
- **Voice:** the server turns each sentence into speech (ElevenLabs `eleven_flash_v2_5`, raw 24 kHz PCM) while Claude
  is still writing, and sends the audio in the same stream; the phone plays it through its AudioContext as it
  arrives. Or the phone's own voice. Pressing the talk button stops it. Short clips ("Nice!", "Not quite.", "Next
  step.") are made once per session and play the instant a step's checked, while the next sentence is on its way.
- **Watching:** the tracker watches the patch round the open step's target. When something changes there and then
  holds still for 0.6 s, the phone sends a close-up round the target (384 px) and a small picture of the whole frame
  to `/api/check`. Also every 6 s anyway, in case the tracker missed it, and again 1.2 s after an unsure "done". The
  verdict goes through the rules in "It checks your work".
- **Warm:** pressing the button pings the server, so the connection's open by the time you let go.

**A model for each job** (Settings → Claude, or on the server: `CLAUDE_PLAN_MODEL`, `CLAUDE_CHECK_MODEL`,
`CLAUDE_POINT_MODEL`, `CLAUDE_SNAPSHOT_MODEL`, `CLAUDE_DEEP_MODEL`; see [`src/models.js`](src/models.js)):

| job | default | why |
|---|---|---|
| planning and talking | Sonnet 5.5, low effort | quick, and good at steps |
| checking each step | Haiku 5.5, no extended thinking, a tiny prompt, a verdict only | it runs often and has to be fast |
| pointing again (after a mistake or a lost mark) | Haiku 5.5 | just a mark, no words |
| snapshot answers | Opus 5.5, high effort | there's no hurry, so the best answer |
| deep mode (Settings → Deep mode) | Opus 5.5, high effort, for planning | for hard tasks, slower |

Each can be set to any model (or a `claude-…` name you type). Planning's effort is a setting too. If Haiku turns
out worse at the checks in the eval (`node test/eval-checks.mjs --models claude-haiku-5-5,claude-sonnet-5-5`), set
the check model to Sonnet 5.5; the latency bench below shows what that costs in speed.

## Speed

The targets: under 2 s from letting go of the button to the first word heard, and under 2 s from doing a step to the
verdict.

- **See it on the phone:** open with `?debug=1`. The overlay shows the last turn's stages in ms from letting go
  (heard, sent, first byte, first word written, the whole sentence, first audio, playback start, marks, end) and the
  server's own (Claude's first token, the spoken part done, the first audio from ElevenLabs, Claude done). It also
  shows the last check: why it ran, the model, and capture → verdict.
- **Measure it:** `node test/bench-latency.mjs` runs the old path against the new through your running server (with
  real keys) and prints a before/after table (it's saved to `test/out/latency.json`). It uses Playwright to make the
  JPEGs and Node 22+ for the realtime WebSocket. Try it with stand-ins first:
  `node test/serve.mjs --fake-providers --fake-voice`, then `node test/bench-latency.mjs --code test`.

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

### Pointing precisely ([`public/pointing.js`](public/pointing.js), [`public/lib/pointing.js`](public/lib/pointing.js))

- **A box and a point.** Every mark comes with a tight box round the target (what to highlight) and a point on the
  exact spot to act on (the port's opening, the button's centre). Arrows sit on the point; circles and boxes go round
  the box.
- **Two passes for small targets.** When a target's box is under 12% of the frame (ports, holes, buttons, switches),
  the phone crops a square round it from the full-resolution frame the model saw (a quarter of the frame wide, or
  three times the target), sends it to `/api/point` for a precise box and point, maps that back to the frame, and the
  mark glides there. The phone keeps the last six frames it sent, at full resolution, for this.
- **Correcting for lag.** Each answer is about a frame the phone sent a moment ago, and the phone has moved since. The
  frame's tracker reference goes with it, so the mark is placed where that spot is *now* (the tracker's history
  carries it from that frame to the current one), and then follows it.
- **Gemini for coordinates.** With a Gemini key on the server, `/api/point` uses `gemini-3.7-flash`
  (`GEMINI_POINT_MODEL`), which is trained to give `[y, x]` and `[ymin, xmin, ymax, xmax]` in 0–1000, and every
  target Claude points at gets Gemini's own look too. Claude still plans and talks. Without a Gemini key, Claude Haiku
  5.5 does the pointing. `POINT_PROVIDER` (`gemini` / `claude`) and `POINT_PASSES` (`two` / `one`) override it.
- **"Not there".** When a mark is on the wrong thing, tap Not there on the card. The phone draws a red X on each spot
  it was told is wrong, asks again on the current frame (with the close-up pass for a small target) and moves the
  mark. If it can't find it, it asks you to show more.
- **Found again.** A mark the tracker has lost, or a target after a mistake, is found the same way (no words needed),
  instead of a whole Claude turn.
- **Snapshot mode** gives small targets the same close-up look on the frozen photo.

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

These are 2D stickers on the video. Small moves are fine; a big turn means a re-point (about a second). AR mode
(below) pins them in 3D instead.

### AR mode: true 3D anchors ([`public/xr.js`](public/xr.js))

On Android Chrome, live mode runs inside a WebXR `immersive-ar` session. It uses:
- `hit-test`;
- `anchors`;
- `dom-overlay`, so the page's own UI and marks are drawn over the AR view;
- `camera-access`, the camera image sent to the model.

The phone's AR tracking knows where the camera was at every frame. So when the model points at a spot in a frame it
saw a second ago:
1. That spot becomes a ray in the world, cast from where the camera **was** then ([`lib/xrmath.js`](public/lib/xrmath.js)).
2. A hit test finds the real surface along that ray.
3. An anchor pins the mark there.

From then on the mark is projected onto the screen each frame from wherever the camera is now. If you walk round,
turn away and come back, it's still on the thing, with no re-pointing. If no surface is found within 1.2 s, it's
pinned at a guessed depth of 60 cm. If the phone loses track of where it is, the mark fades, as in 2D mode.

AR mode is offered only where `navigator.xr` says `immersive-ar` is supported (Android Chrome with ARCore). It's on by
default there and can be turned off on the start screen or in Settings. iPhone Safari has no WebXR AR, so there it's
the 2D mode; a native ARKit app would be the way to get 3D anchors on an iPhone.

### History, share card, replay, languages

- **History** ([`public/history.js`](public/history.js)): every procedure is kept, live (from its `set_steps`) or
  snapshot (each answer). Each keeps the question, the steps, how far you got, and one picture with its marks. It's
  stored in IndexedDB on the phone only, and the last 50 are kept. **Do it again** puts the steps back on the card
  and tells a new live session to start from step 1.
- **Share card** ([`public/sharecard.js`](public/sharecard.js)): a 1080 × 1350 image of the picture, its hand-drawn
  marks, the question and the numbered steps. Get it from **Share** when you're done, the ⋯ menu, or a history entry.
  It goes through the phone's share sheet where there is one, and is saved where there isn't.
- **Replay** ([`public/recorder.js`](public/recorder.js)): ● in the top bar records a clip of up to 90 s. A phone
  can't screen-record a web page, so each frame is drawn again onto a canvas and recorded with MediaRecorder: the
  camera, the marks as they draw in and follow, the cursor buddy, the captions and the step card. The sound is
  showme's voice, the chime and your mic. It saves as MP4 where the browser can (Chrome, Safari), else WebM. The
  browser's own voice in snapshot mode can't be recorded.
- **Languages and voices** ([`public/settings.js`](public/settings.js)): "Same as this phone" follows whatever
  language you speak; choosing a language makes showme always speak it. The live voice is one of Gemini's eight
  prebuilt ones. Both are locked into the session's token by the Worker, so the voice is checked against a list there.
  Snapshot mode uses the language for the answer, the browser's speech recognition and the read-out answer.

### The marks: Max's pen on the camera ([`public/marks.js`](public/marks.js), [`public/lib/pen.js`](public/lib/pen.js), [`public/lib/hand.js`](public/lib/hand.js))

showme draws like Max does: the cursor buddy is the pen.
- **It draws as you watch.** The buddy flies to a thing on Clicky's arc, then draws its arrow, loop or box a stroke at
  a time, riding the tip of the stroke, and writes its label by hand a letter at a time, then moves on to the next.
  Strokes are paced like a real hand (Max's `pace`: off slowly, quick in the middle, slowing on bends and at corners).
- **Marker ink.** Every stroke is perfect-freehand ink (Excalidraw's pen, MIT, vendored in `public/vendor/`): tapered
  where it starts and lifts, heavier where the pen was slow. The shapes are Max's hand: a loop that overshoots where
  it began and doesn't quite close, a box in one stroke that runs on past its corner, an arrow that bows a little
  with its head drawn in one go, each a little different (seeded), with a hand's slight shake.
- **Handwriting.** Labels and notes are written in Max's hand (Patrick Hand, with Excalifont for what it doesn't
  have; both OFL, in `public/fonts/`), each letter uncovered from its left as the pen crosses it. When a step has
  more than one target, each is numbered with a circled number.
- **It writes and draws what helps.** Besides pointing, the model can `write` a few words by something ("HDMI 1, not
  USB", "push till it clicks"), with an arrow to it, and `draw` a quick sketch round it: an arrow showing where a
  thing goes, a curve, a loop or a box, a tick on what's right, a cross on what's wrong, an underline, a highlight.
  Both stay on the thing as the camera moves. (Gemini Live has `write` and `draw` tools; Claude answers with
  `notes` and `sketch`.)
- **The spotlight** is the main highlight: everything but the current target is dimmed, through a soft rounded
  cutout that fades in, with a glowing edge.
- **What to do.** Each step has an action, and the mark shows it: plug, an arrow nudging into the port; unplug or
  pull, an arrow nudging out; rotate, an arc arrow turning the right way; press, a ring pulsing on the point; slide,
  an arrow alongside; flip, an up-and-down arrow; read, a magnifier.
- **Readable anywhere.** Bright ink on a dark halo. The current step is yellow, a step with a mistake orange, a step
  done green as it fades.
- **Smooth.** Marks ride a critically damped spring towards where the tracker puts them, with moves under a pixel
  ignored. When a mark is pointed at again (a closer look, "Not there", the model again), it glides there.
- **Labels** go where there's most room (beyond an arrow's tail, or the clearest side of a loop, outside its
  glyph), never under the step card, off screen or on another label, with a leader line when they had to move away.
  A note finds the clearest side of its thing, off other marks, labels and arrows.
- **Sizes** follow the target's box, with limits so marks stay readable near and far.
- **Reduced motion** (the system setting): everything is there at once; nothing is drawn in, glides, pulses or nudges.
- A recorded clip draws the same strokes and handwriting, as far as they'd got.

The pen, the hand and the buddy's flight are ported from Max ([`moosausman/max`](https://github.com/moosausman/max):
`lib/hand.ts`, `components/max/ink.ts`, `lib/pen.ts`, `lib/cursor.ts`, `lib/maxBoard.ts`).

## Files

```
src/worker.js        routes, access code, rate limits, /api/session, /api/live-token, /api/ask
src/providers.js     snapshot: gemini(), claude() (Anthropic SDK, structured output, server-side refusal fallback);
                     Claude live: the streamed turn (words, then speech, then actions), the quick check
src/models.js        which Claude model and effort each job uses
public/pointing.js   the close-up second pass, "Not there", finding a mark again (POST /api/point)
public/lib/pointing.js  the close-up's crop, mapping it back, hit and overlap (shared with the pointing eval)
public/lib/prices.js the prices (Claude, Gemini, ElevenLabs), in one place
public/cost.js       a session's cost, as it goes
src/spend.js         the daily spending cap per access code
src/saystream.js     picks the spoken part out of Claude's streamed answer, sentence by sentence
src/prompts.js       the live system instruction and tool declarations; the snapshot prompt and schemas
public/app.js        the state machine: idle → connecting → live (listening | talking) ⇄ reconnecting; snapshot; error;
                     and the menu, sheets, history, share card and recording wiring
public/claude-live.js  Claude live: realtime / batch / browser ears, streamed turns, the step check, timings
src/voice.js         ElevenLabs text-to-speech, speech-to-text, realtime tokens
public/live.js       Gemini Live over WebSocket: setup, audio and frames out, audio, transcripts and tool calls in, resume
public/mock-live.js  ?mock=live: the same interface, playing a script
public/camera.js     camera and mic, every-frame callback, frames for the model (with their number and tracker reference)
public/audio.js      AudioContext unlocked by the Start tap, mic → PCM worklet, the model's voice queued, the chime
public/pcm-worklet.js  mic → 16 kHz 16-bit PCM in 40 ms chunks
public/tracker.js    optical-flow tracking, latency compensation, per-mark patches, confidence
public/marks.js      the SVG marks: spotlight, springs, action glyph motion, labels and leader lines, edge arrows
public/lib/markshape.js  each mark's strokes, its action glyph, sketches; drawn the same on SVG and canvas
public/lib/hand.js   Max's hand: pace, loops, boxes, lines, arrows, arcs, ticks, crosses
public/lib/pen.js    Max's pen: marker ink (perfect-freehand), stroke and letter timing
public/vendor/       jsfeat (optical flow) and perfect-freehand (the ink), served as they are
public/fonts/        the handwriting: Patrick Hand and Excalifont (OFL)
public/buddy.js      the cursor buddy
public/speech.js     snapshot mode's hold-to-talk (Web Speech) and spoken answers
public/xr.js         AR mode: the WebXR session, the camera image, hit tests and anchors, pins projected to the screen
public/history.js    past tasks (IndexedDB)
public/sharecard.js  the share card, and sharing a file (share sheet, else download)
public/recorder.js   recording a clip of the session
public/settings.js   language, voice, read-out, AR
public/lib/          pure code shared with the tests (and norm.js with the Worker): cover mapping, homographies,
                     cleaning model output, hand-drawn strokes and mark shapes, AR rays and projection
```

### Settings in the link

| | |
|---|---|
| `?code=…` | the access code (kept on the phone, removed from the address bar) |
| `?mock=live` / `?mock=1` | the scripted live demo / snapshot with a canned answer (no server calls) |
| `?mode=snapshot` | start in snapshot mode |
| `?provider=claude` | snapshot mode asks Claude first |
| `?debug` | tracker numbers and the last turn's and check's timings on screen |
| `?checkms=6000` | Claude live: the backup check timer, in ms (the tests make it quicker) |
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
- **AR mode** ([`test/fake-xr.js`](test/fake-xr.js)), with a stand-in WebXR device. The camera wanders in front of
  a wall with a red button on it. The hit tests are real ray–wall intersections, there are anchors, and the camera
  image is a real WebGL texture. The stand-in "model" finds the red button in a frame sent 1.2 s earlier. The test
  checks that the pinned mark stays on the button's true screen position as the camera moves.
- **History, share card, clip and settings:** the task is kept, with its picture; the 1080 × 1350 card is saved; a
  clip is recorded, loads in a video element and saves; a task is deleted; the settings are kept. A chosen voice and
  language reach the live session's setup, and that's checked in the protocol test.
- **Claude live:** the server's streamed answers are stood in for. A typed question, a spoken one streamed to a
  stand-in realtime speech-to-text socket, and a spoken one sent as a WAV to `/api/listen` (realtime refused). The
  steps and marks appear; the first answer's audio comes in the stream and isn't asked for again; the others are
  spoken through `/api/say` as PCM; the quick clips are made. The check sends a 384 px close-up and a thumbnail with
  its own model, and the card moves on to step 2. The planning model and effort go with every turn, the button
  warms the connection, and the `?debug=1` overlay shows the timings.
- **The rest:** live failing twice falls back to snapshot mode; snapshot mode (freeze, marks, Next/Back, back to live
  with the marks following); the access code.

Latest run: 8/8 passed, plus 44/44 unit tests. Mark error as a share of the screen width (390 px), over about 50
samples each:

| mark | how it was placed | median | p90 | max |
|---|---|---|---|---|
| arrow on the port | frame not named, model latency 0.7 s | 3.0% | 4.7% | 5.8% |
| arrow on the port | frame named, latency 1.4 s | 3.8% | 6.2% | 6.7% |
| arrow on the port | frame not named, latency 1.4 s (learnt) | 2.4% | 3.6% | 4.4% |
| circle on Input | frame named, latency 0.9 s | 1.7% | 2.2% | 2.5% |
| **AR:** arrow on the button | frame named, latency 1.2 s, camera moving | 0.8% | 1.2% | — |

The plan's target was under 5%. The 2D numbers vary from run to run (the test starts at a different point of the
video each time). Over the last five runs the medians were between 1.5% and 3.8%, including while the hand covered the
port; the run above was the worst of them. Before the per-mark patch learnt to spot a hand, the hand dragged a mark 11% off. Before the app learnt the model's
latency, a mark placed from the wrong frame was 17% off.

```bash
node test/eval-pointing.mjs --code YOUR_CODE
```

This is the pointing eval: your own photos in `test/pointing/`, with each target labelled in
`test/pointing/labels.json` (see [`test/pointing/README.md`](test/pointing/README.md)). For each approach (Claude's
plan turn, snapshot mode, Claude Haiku and Sonnet, Gemini if the server has its key, each with and without the
close-up second pass) it reports the hit rate (overall and on small targets), how well the box fits, the median and
p90 latency, and the cost per photo, then names the best (and the server settings for it). It runs against a server
with real keys, so it costs money.

## What's verified and what isn't

- **Verified here:** everything above, in headless Chromium. The Live WebSocket endpoint and its `access_token`
  parameter were checked against Google's real server: a fake token was refused with "Missing or malformed auth
  token… pass it in an `access_token` query parameter", so the URL and parameter are right. The Worker bundles with
  `wrangler deploy --dry-run`.
- **Not verified:**
  - **A real Claude, Gemini or ElevenLabs call.** There were no API keys here. The Claude calls use the Anthropic
    SDK with structured output. The ElevenLabs calls follow its official SDK (`@elevenlabs/elevenlabs-js`): the
    `xi-api-key` header, `/v1/text-to-speech/{voice}/stream`, and `/v1/speech-to-text` as a multipart upload with
    `model_id`. The message shapes follow
    Google's `@google/genai` SDK (3.6.1): `setup`, `realtimeInput.audio` / `video` / `text`, `toolResponse`,
    `sessionResumption`, `auth_tokens` with `bidiGenerateContentSetup`.
  - **AR mode on a real Android phone.** The geometry, hit tests, anchors and camera-image readback are tested
    against the stand-in device; the WebXR calls follow the spec. Unchecked on real hardware: whether Chrome's
    camera image lines up exactly with the view (the spec says it does, and the code assumes it), and how ARCore's
    hit tests behave on real surfaces.
  - **Sharing and recording on phones.** The share sheet (Web Share with files) and MP4 recording are untested on an
    iPhone. The download fallback and recording are tested in Chromium.
  - **How well the real model picks `done_when` moments and frame numbers.** That needs a phone and real tasks.
  - **iPhone Safari, the home-screen app, Android, AirPods.** Live mode has its own echo guard: while showme talks,
    quiet mic input is sent as silence, so its own voice doesn't interrupt it.
- **To do first with real keys:** confirm the model names, run a session, and run `test/eval-pointing.mjs`
  (then set `POINT_PROVIDER`, `POINT_PASSES` and `CLAUDE_POINT_MODEL` to what it picks).

## Cost, battery and limits

- **What a session costs** is estimated as it goes ([`public/cost.js`](public/cost.js)): every model call's tokens by
  model, what ElevenLabs said (characters) and heard (seconds), and Gemini Live's tokens, priced from one file,
  [`public/lib/prices.js`](public/lib/prices.js). It's shown in the `?debug=1` overlay (with the day's spending for
  the access code, from the server) and kept with each task in History. Gemini's prices depend on your plan: set them
  in that file (until then its share is left out and the estimate is marked "+").
- **A daily spending cap per access code** ([`src/spend.js`](src/spend.js)): the server adds up what each code's
  requests used (the same prices), per UTC day, and once it reaches `DAILY_SPEND_CAP_USD` (default $5; 0 turns it
  off) that code's paid requests get "Today's limit … is used up" until midnight UTC. `ACCESS_CODE` can list several
  codes, comma-separated, each with its own cap. It's counted per Worker instance; bind a KV namespace as `SPEND` for
  one count across all of them. Codes are kept only as a short hash.
- **Sessions are capped** at `LIVE_SESSION_MINUTES` (5 by default, 1 to 15), Gemini Live and Claude live alike.
- **Resting:** frames stop going to the model, and checks stop, when nothing's happened for 20 s (nobody talking,
  nothing moving at the target, nothing from the model), or when there's no task and nobody's talked for 6 s. Pressing
  the talk button, or a hand at the target, wakes it at once. The status says "Paused".
- **In the background,** a live session ends and the camera, tracking and checks stop with it; in snapshot mode the
  camera is let go and comes back when you return.
- **The tracker** works on a 480 px copy of the video, at most 30 times a second (every other frame on a slow phone),
  and rests when there's nothing to follow and nothing on its way.
- **Rate limits** stay as they were: per client, per route (30 asks and 12 live sessions per 10 minutes, and so on),
  per Worker instance; uncomment `[[ratelimits]]` in `wrangler.toml` for a hard limit across instances. Also set a
  budget alert with each provider, and change the code after a demo.

## Later

- A native iPhone app with ARKit, for 3D anchors on iPhone (Safari has no WebXR AR). It wasn't built here because
  it can't be compiled or run without Xcode.
