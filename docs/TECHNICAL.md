# showme: the technical deep dive

Everything about how showme works, in detail: the check loop, the tracker, the pen, your hands, outlines, hands-free,
every file, every test, what's verified and what isn't, and what it costs. For the overview, a demo and how to run
it, see the [README](../README.md).

**Contents:** [It checks your work](#it-checks-your-work) · [Demo mode](#demo-mode-demo1) · [The screen](#the-screen) ·
[Push to talk](#push-to-talk) · [Claude and ElevenLabs](#running-it-with-claude-and-elevenlabs) · [Speed](#speed) ·
[How it works](#how-it-works) · [Files](#files) · [Testing](#testing) · [What's verified](#whats-verified-and-what-isnt) ·
[Cost, battery and limits](#cost-battery-and-limits)

## It checks your work

Every step has a `done_when` and a few `common_mistakes`, written by the model when it plans. While a step is open,
each check of the camera ([`/api/check`](../src/worker.js)) says one of four things, as
`{status, what_is_off, confidence}`. What the phone does about it is decided by [`public/lib/verdict.js`](../public/lib/verdict.js):

| verdict | what happens |
|---|---|
| **done** | a short "nice", the next step, and a mark on it. It needs high confidence (≥ 0.85) or two "done" checks in a row on different frames, and **never** happens while the target is covered by a hand or off screen (the tracker knows). |
| **wrong** | it says exactly what's off ("that's the USB-C port; HDMI is the wider one to the left"), the step card turns orange and shakes, and it points at the right target again. The same mistake isn't repeated within 6 s. |
| **not_yet** | it keeps watching quietly; after ~20 s with no change it offers one hint. |
| **cant_see** | it asks you to show it the target, at most every 8 s. |

At the end, a one-line recap: "3 steps, 1 fix". With Gemini Live, the model reports what it sees through a
`step_check` tool, and the same rules apply.

**When it looks, and what it sees** (Claude live):
- **It's always watching, even while it talks.** Your hand at the target and away again, or a change there, is
  noticed the moment it happens, while showme's still saying the step too (you're often quicker than the sentence).
  The look goes as soon as it can: one at a time, and not while you're talking (then the moment you stop).
- **The moment your hand leaves the target.** Your hand at the target for a moment (doing the step), then away from
  it: it looks at once, and again a moment later. That's the strongest sign a step's just been done. While your hand
  covers the target it doesn't spend a look on it (for 12 s at most).
- **When something there changes and settles,** from the tracker's patch round the target; and every 4.5 s anyway.
- **What it sees:** a close-up round the target, wide enough to see a basket pulled out or a lid off (3.5× the
  target, 40–85% of the frame), the whole frame at 512 px (where a moved thing went), and a **"before" picture**: the
  same close-up cropped from the frame the step began with (found through the tracker), so it shows the thing before
  you touched it even when you're quicker than the step's mark. The checker judges the change (a basket flush with
  the fryer, then a gap) instead of guessing from one picture. The plan's `done_when` describes a state you can see
  in a photo ("the basket is out of the fryer, with a gap"), not a motion ("pull the basket"); the check prompt says
  how pulled-out and pushed-in things look (bigger or smaller, a gap or seam opening or closing).
- **A second opinion, at once.** A quick "not yet" or "can't see" right after your hand left or something changed, an
  unsure "done", and any "wrong" are looked at again straight away by a smarter model (Sonnet, unless the checker
  chosen in Settings is already a bigger one). A "wrong" is said out loud only if the second look agrees: the quick
  checker sometimes says "wrong: the basket's still in" when it means "not yet".
- **Done while it's talking:** when a look finds the step done while showme's still saying the step, it stops there
  and says "nice" and the next step; when it's answering a question of yours, it finishes first.
- **A moved target isn't "covered".** For a step that moves its target (pull, plug, unplug, slide, turn, flip), the
  tracker losing the target's patch is the step happening, not a hand over it; with your hands being tracked, only a
  hand over the target's own spot hides it.
- **It keeps watching while a step is open:** it rests only after 2 minutes with nothing happening (20 s otherwise),
  and your hands in view count as something happening. You're probably off getting the cable.
- **Your hand only hides the target** when the target's own spot is under it: a hand beside the port, holding the plug
  that's in it, doesn't stop a "done".
- **`?debug=1`** shows each check: why it ran, the model, whether it had the before picture, the verdict and its
  confidence, what was decided (and why), any check that failed, and when it's resting.
- **Nothing hangs for good.** A check gives up after 12 s and a pointing pass after 15 s (by then they'd be out of
  date), any other request after 90 s, and a turn whose answer hasn't started within 30 s (or finished within 3
  minutes): on a phone's patchy connection, one stalled request used to hold up everything after it.

- **Try each case without keys:** `?mock=live&scenario=done`, `wrong`, `not_yet` or `cant_see`.
- **The check eval** ([`test/eval-checks.mjs`](../test/eval-checks.mjs)) measures verdict accuracy, false "done" and
  time to verdict on real photos and clips. It gates the speed work: at least 90% correct and zero false "done".
  [`test/checks/README.md`](../test/checks/README.md) lists exactly what to record.

## Demo mode (`?demo=1`)

For recording the clip. Open `https://…/?code=YOUR_CODE&demo=1` on the phone:
- no debug anything (even with the overlay on in Settings), no "demo" chip;
- the best voice: ElevenLabs whenever the server has a key, whatever Settings says;
- a bigger step card, captions and handwriting, easy to read in a video;
- recording (● at the top) starts by itself when a task starts, and stops a few seconds after the recap is said; the
  clip opens ready to share or save, with showme's voice in it.

The flow it's built for: "how do I connect my laptop to the TV?" → it points at HDMI 1 and writes "the wide one" → you
plug into HDMI 2 → it says exactly what's off, the card turns orange, the arrow points at HDMI 1 again → you plug into
HDMI 1 → "nice", a green flash and a tick → "press Input" → "All done: 2 steps, 1 fix".

To rehearse it with no keys at all: `?mock=live&demo=1` plays exactly that flow, scripted
([`public/mock/demo-script.json`](../public/mock/demo-script.json)). Tips for the real take: good light on the ports, the
phone 30–50 cm away and fairly steady, and hold the plug still for a moment once it's in.

## The screen

- **Max's look** ([moosausman/max](https://github.com/moosausman/max)'s tokens, Night): black with a trace of purple at
  the very top; what floats (the status line, the step card, the menu, the captions, the banner) is glass with one
  soft light edge; headings medium, never bold; buttons full pills. The main thing to press (Next, Start, the mic) is
  the logo's gradient with dark ink on it; the soft pink is for highlights and the focus ring. What showme says is
  Max's subtitle (a dark pill, each word lighting up as it's said) and what you said is the pink pill Max gives a
  student's message. Max's greens and corals for done and not quite.
- **The cursor buddy is Max's pointer** (which is Clicky's): a petite flat triangle, 11 px tall, sharp at its tip, in
  Max's pink with a breath of glow. While showme thinks it's a little spinning ring; it pulses while listening and
  breathes while talking; it says "Nice!" or "Not quite" in a bubble that springs in and types itself.
- **The camera fills it.** At the top, a slim status line (the engine, whether it's connected and what it's doing,
  ● to record a clip) and the menu. At the bottom, a glass step card (blurred, big text, progress dots, Back, Repeat,
  Not there, Next) above the big mic button, centred where a thumb reaches. The notch and the home bar are kept
  clear; held sideways, the card goes left and the mic right.
- **What it's doing, at a glance:**
  - listening: the mic button glows, with a live waveform and your words as you say them;
  - thinking: the cursor buddy becomes a little spinning ring;
  - speaking: big captions, two lines at most, each word lit as it's said (by the streamed voice's playback, or the
    phone's own voice's word timings);
  - checking: a small eye pulses by the target;
  - done: a green flash round the screen, a tick drawn by the pen at what was done, the card's check mark, "Nice!"
    from the buddy, a chime;
  - wrong: the card shakes and turns coral with "Not quite · " and what's off, the buddy says "Not quite", and a soft
    low cue.
- **Sounds** (a cue as it starts listening, a chime when a step's done, a low cue when something's wrong) can be
  turned off; on Android the phone also buzzes.
- **First launch:** three quick cards (point it at the thing, tap to talk, it checks your work), then a word on why
  the browser's about to ask for the camera and the microphone, before it does.
- **Settings:** the engine, a model for each job, planning effort and deep mode, the voice, the language, how
  careful the checks are (careful, normal or quick; it never moves on while your hand is over the part that
  matters), captions, sounds, push to talk, tap or hands-free, and the debug overlay.
- Every control is at least 48 px, in the system font.

## Talking: tap to talk

The mic is **off** until you tap the big button at the bottom ([`public/talk.js`](../public/talk.js)): tap, say it,
tap again and it answers. A pause while you think doesn't stop it; only your second tap does. (Settings → Talking
also has hold-to-talk, and hands-free, below. A "hold" saved by an older version, when hold was the default and no
one chose it, is tap now.)
- **The mic:** asked for with its own `getUserMedia`, separate from the camera, with echo cancellation, noise
  suppression and auto gain. Its track is stopped the moment it's sent, so the phone's mic light goes off. The audio's
  woken inside the tap itself (an iPhone gives nothing from a mic woken later), and the mic's worklet is loaded when
  the session starts, so the first tap hears from your first word.
- **Taps that aren't talking:** a second tap under ~0.35 s after the first is a double tap: nothing's sent, and it
  says how ("Tap once, say it, then tap again to send"). Listening 25 s to nothing at all turns the mic off and says
  so; 45 s of talking is sent. In hold mode, a press under ~250 ms sends nothing.
- **Nothing's lost without a word:** a tap while it's reconnecting says so; if the mic can't start (no microphone, a
  broken audio context), it says why and the next tap works (before, it could get stuck "opening" and ignore every
  tap after); no words heard says "Didn't catch that"; the server failing to hear it says so, differently.
- **Talking over it:** tapping while showme is talking stops its voice at once, then listens; talking while it's
  thinking is answered next.
- **Without the mic:** the camera check loop keeps running, so steps still move on by themselves. Back, Repeat and
  Next are on the card.
- **The button shows the state:**
  - idle: dimmed, "Tap to talk";
  - listening: it glows, with a live waveform and live words where the engine gives them; "Listening · tap to send";
  - thinking: three dots (from your second tap, while it's being heard, too);
  - speaking: a speaker.
- **Gemini Live:** automatic voice detection is off in the session setup
  (`realtimeInputConfig.automaticActivityDetection.disabled`). The phone sends `activityStart` on the first tap and
  `activityEnd` on the second.
- **Claude:** what you said goes to ElevenLabs realtime speech-to-text as you say it (the words ready on the second
  tap); if realtime can't start or doesn't answer within 2.5 s, the whole clip goes to batch speech-to-text. With no
  ElevenLabs, the browser's own recognition, which browsers stop by themselves on a pause: while you're still talking
  it's started again, keeping what it heard, and all of it goes on the second tap.
- **On a computer:** the space bar, as the button: once to start, again to send.
- **Snapshot mode's mic** is tap, say it, tap again too.
- **Hands-free** (Settings → Talking → Hands-free): for when your hands are on the task. Prop the phone up and just
  talk: the mic stays open (its light stays on), and [`public/lib/vad.js`](../public/lib/vad.js) hears when you start
  (loud for 180 ms, well above the room's own noise, which it learns as it goes) and when you stop (a second of quiet).
  The half second before it noticed is kept and sent first, so your first word isn't lost. A click, a clunk or a cough
  isn't talking. While showme's speaking, its own voice through the mic has to be beaten (2.8 times louder) to count,
  which is you talking over it: then it stops and listens. The big button pauses and resumes it. Pointing with your
  finger works the same as with the button held. It needs to hear the mic itself, so on Claude it needs ElevenLabs (or
  use Gemini); without, it says so and you tap instead.

## Running it with Claude (and ElevenLabs)

Put your keys in `.dev.vars` (copy `.dev.vars.example`). For a deployed copy, use `wrangler secret put` instead.

```
ANTHROPIC_API_KEY=sk-ant-...
ELEVENLABS_API_KEY=...          # optional: a natural voice, and hearing you on any phone
ACCESS_CODE=pick-a-code
GEMINI_API_KEY=                  # optional: Gemini Live as the other engine
```

Claude has no real-time voice-and-video API, so Claude live mode ([`public/claude-live.js`](../public/claude-live.js))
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
`CLAUDE_POINT_MODEL`, `CLAUDE_SNAPSHOT_MODEL`, `CLAUDE_DEEP_MODEL`, `CLAUDE_DRAW_MODEL`; see
[`src/models.js`](../src/models.js)):

| job | default | why |
|---|---|---|
| planning and talking | Sonnet 5.5, low effort | quick, and good at steps |
| checking each step | Haiku 5.5, no extended thinking, a tiny prompt, a verdict only | it runs often and has to be fast |
| pointing again (after a mistake or a lost mark) | Haiku 5.5 | just a mark, no words |
| snapshot answers | Opus 5.5, high effort | there's no hurry, so the best answer |
| deep mode (Settings → Deep mode) | Opus 5.5, high effort, for planning | for hard tasks, slower |
| drawing what you ask for (the artist) | Opus 5.5, low effort, fast mode (`CLAUDE_DRAW_SPEED=standard` turns it off) | the best drawings, and it starts drawing at once; deep mode gives it high effort |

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

### Pointing precisely ([`public/pointing.js`](../public/pointing.js), [`public/lib/pointing.js`](../public/lib/pointing.js))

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

### Making the arrows stick ([`public/tracker.js`](../public/tracker.js))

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

6. **Quick moves:** each point's search starts where the last frame's motion says it'll be (an initial guess for the
   optical flow: the vendored jsfeat's one change), so a pan is followed further than the pyramid (now 4 levels)
   could find alone. A frame's motion is believed only when most of its points agree with it: in a blurred frame a
   few can line up with a motion that isn't the camera's.
7. **Remembering the place (keyframes, [`public/lib/keyframes.js`](../public/lib/keyframes.js)):** while there are
   marks, the tracker keeps up to 8 views of the scene, taken with the camera still: their ORB features (FAST corners
   on 0.7× and 0.5× copies, each turned by its intensity centroid, 256-bit descriptors), and where each mark is in
   each one. ~9 ms to take one, and only when the view's new.
8. **When tracking breaks** (a whip of the phone, the lens covered, a frame that can't be tracked while moving, or the
   whole picture changing at once), the marks aren't left stuck to the glass over whatever's there now: they're
   "unsure", hidden, until their place is seen again. The frame now is matched against the keyframes (descriptors by
   Hamming distance with a ratio test, then a homography by RANSAC, refitted on its inliers): a match puts every
   mark from before back exactly where it is now (from where it was in that keyframe), and they fade back in. Tried
   every other frame just after a break, every third after that. Somewhere new, they stay hidden; come back, and
   they're there. A step's mark that stays unsure 2.5 s is pointed at afresh.
9. **Off screen and back:** a mark keeps moving with the scene while it's out of view; when it comes back after a
   second or more, it's checked against a keyframe once the camera's still, and nudged to where the match says (the
   chain drifts a little over a long pan).
10. **Drawings, notes and labels aren't "lost"** when there are few points round them (a drawing on a plain wall):
   the scene's motion carries them fine, so they don't fade or ask to be pointed at again; only what points at a
   step's target is.

Measured on a synthetic desk ([`test/e2e.mjs`](../test/e2e.mjs), "tracker:"): through a wobble the marks are within
3 px; after a quick pan away and back, a whip somewhere never seen and back, or a slow pan away and back, they're
back within 1–6 frames and within 0–1 px of where they were; somewhere new, none is ever shown. These are 2D
stickers on the video; AR mode (below) pins them in 3D instead.

### AR mode: true 3D anchors ([`public/xr.js`](../public/xr.js))

On Android Chrome, live mode runs inside a WebXR `immersive-ar` session. It uses:
- `hit-test`;
- `anchors`;
- `dom-overlay`, so the page's own UI and marks are drawn over the AR view;
- `camera-access`, the camera image sent to the model.

The phone's AR tracking knows where the camera was at every frame. So when the model points at a spot in a frame it
saw a second ago:
1. That spot becomes a ray in the world, cast from where the camera **was** then ([`lib/xrmath.js`](../public/lib/xrmath.js)).
2. A hit test finds the real surface along that ray.
3. An anchor pins the mark there.

From then on the mark is projected onto the screen each frame from wherever the camera is now. If you walk round,
turn away and come back, it's still on the thing, with no re-pointing. If no surface is found within 1.2 s, it's
pinned at a guessed depth of 60 cm. If the phone loses track of where it is, the mark fades, as in 2D mode.

AR mode is offered only where `navigator.xr` says `immersive-ar` is supported (Android Chrome with ARCore). It's on by
default there and can be turned off on the start screen or in Settings. iPhone Safari has no WebXR AR, so there it's
the 2D mode; a native ARKit app would be the way to get 3D anchors on an iPhone.

### History, share card, replay, languages

- **History** ([`public/history.js`](../public/history.js)): every procedure is kept, live (from its `set_steps`) or
  snapshot (each answer). Each keeps the question, the steps, how far you got, and one picture with its marks. It's
  stored in IndexedDB on the phone only, and the last 50 are kept. **Do it again** puts the steps back on the card
  and tells a new live session to start from step 1.
- **Share card** ([`public/sharecard.js`](../public/sharecard.js)): a 1080 × 1350 image of the picture, its hand-drawn
  marks, the question and the numbered steps. Get it from **Share** when you're done, the ⋯ menu, or a history entry.
  It goes through the phone's share sheet where there is one, and is saved where there isn't.
- **Replay** ([`public/recorder.js`](../public/recorder.js)): ● in the top bar records a clip of up to 90 s. A phone
  can't screen-record a web page, so each frame is drawn again onto a canvas and recorded with MediaRecorder: the
  camera, the marks as they draw in and follow, the cursor buddy, the captions and the step card. The sound is
  showme's voice, the chime and your mic. It saves as MP4 where the browser can (Chrome, Safari), else WebM. The
  browser's own voice in snapshot mode can't be recorded.
- **Languages and voices** ([`public/settings.js`](../public/settings.js)): "Same as this phone" follows whatever
  language you speak; choosing a language makes showme always speak it. The live voice is one of Gemini's eight
  prebuilt ones. Both are locked into the session's token by the Worker, so the voice is checked against a list there.
  Snapshot mode uses the language for the answer, the browser's speech recognition and the read-out answer.

### The marks: Max's pen on the camera ([`public/marks.js`](../public/marks.js), [`public/lib/pen.js`](../public/lib/pen.js), [`public/lib/hand.js`](../public/lib/hand.js))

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
- **Readable anywhere.** Bright ink on a dark halo. The current step is drawn in Max's colours (the logo's gradient,
  peach to pink to purple, its handwriting pink), a step with a mistake coral, a step done green as it fades.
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

### Doodles, drawings, and drawing together ([`public/lib/doodles.js`](../public/lib/doodles.js), [`public/lib/svgpath.js`](../public/lib/svgpath.js), [`public/fingerpad.js`](../public/fingerpad.js))

As in Max, the model draws on the spot from what it describes, out of building blocks, and has a set of doodles for
the cute things that look best done by hand:
- **Drawings of anything: the artist.** For anything that isn't a doodle, the live model gives the box on the frame
  and a subject ("a red dragon rearing up and breathing fire, wings spread"), and the artist draws it as a finished
  illustration (see "The artist" below). A drawing the old way, an SVG path in a 0–100 box with no subject, still
  works: every command is followed (M L H V C S Q T A Z, relative too), curves and arcs flattened, each M a pen lift,
  fitted into the box and drawn in Max's hand in 4.5 s at most, bounded at 2,400 characters, 40 strokes, 2,400 points.
- **Max's building blocks:** lines, arrows, curves, loops, boxes, ticks, crosses, underlines, highlights, dashed
  routes, polygons and ellipses; and words, as a note with an arrow to the thing or as a plain label on it.

- **Doodles.** The model can doodle on real things, in Max's hand and pen: 30 hand-drawn doodles (star, sparkle,
  sparkles, heart, burst, lines, swirl, smiley, sun, cloud, bolt, crown, flower, exclaim, question, music, squiggle,
  zigzag, eyes, top hat, party hat, glasses, mustache, speech bubble, target, light bulb, drop, flame, pin,
  snowflake), each put where the model says (a point, or two corners of the box it fills), a little tilted and
  uneven each time, drawn a stroke at a time. And a dashed **route** with an arrowhead ("the cable goes this way").
  Any sketch can be in colour: yellow, pink, red, orange, green, blue, purple, white. They stick to the thing like
  every mark, and show in recorded clips and the share card. While helping with a task the model keeps it sparse;
  it never decorates on its own (people use it for real work: plumbers, electricians, engineers), so a doodle only
  when someone asks for one ("put a crown on it"), and drawings when asked to draw or show something ("draw how the
  cable runs"), up to 8 shapes.
- **You draw too.** Drag a finger on the camera view and your ink appears, in cyan (so it's never taken for the
  model's). Each point is placed on the thing under your finger as you draw it, so a loop round something stays round
  it even if the phone moved while you drew. Your drawing goes into the frames the model sees. Draw while you talk
  ("this one?") and it goes with your question; draw without talking and, a second after you stop, the model is told
  what you drew ("a loop round something near the middle left") and answers. Your ink fades after 25 s, or when you
  start a new drawing.
- **Tap to ask.** Tap any of the model's marks, notes or drawings: it lights up, and the model says what it is and
  what to do with it. A sketch's shapes are told apart, so a tap on the crown asks about the crown.
- **A step done** gets a tick by its target (nothing more: no bursts or sparkles).
- **Clearing up.** Drawings stay stuck where they were drawn, out of view when you look elsewhere and back when you
  look again. The eraser at the top (there only when there's something to clear) wipes the drawings, notes, labels
  and your own ink, and stops a drawing that's still coming; what points at the open step's target stays. They're
  all cleared when the task's done, and the model clears them when you move on to something else.

Try it with no keys: `?mock=live&script=mock/doodle-script.json` (the model doodles; then draw round something, or
tap the crown).

### The artist: drawings of anything ([`src/artist.js`](../src/artist.js), [`public/lib/svgart.js`](../public/lib/svgart.js), [`public/lib/art.js`](../public/lib/art.js), [`public/artist.js`](../public/artist.js))

"Draw a dragon on the wall" used to get the live model's own dozen-stroke line drawing, written in a 0–100 box in the
middle of a quick spoken turn, and it looked like it. Now a drawing has its own call, to a model told only how to
draw:

1. **The live model says what and where**, not how: a box on the frame and a subject in one rich sentence. It says
   what it's drawing in a few words and stops talking.
2. **The phone puts the drawing's mark there** (the box kept all in view, off the screen's edges, the top bar and the
   card), the buddy flies to it and says "Sketching…", and it sends `/api/draw` the subject, the box's shape as a
   viewBox (1000 on its long side), how big it is on the screen, the colour asked for, and a close-up of the spot
   (512 px), so the artist can choose colours that stand out on that surface and put the subject on a shelf if it's
   standing on one.
3. **The artist** is Opus 5.5 at low effort (it barely thinks: a plan of two or three lines in an XML comment, then
   it draws), in fast mode where the account has it (about 2.5 times the tokens a second; turned down, it draws at
   the usual speed), with the server-side refusal fallback. Its prompt (`ART_SYSTEM` in
   [`src/prompts.js`](../src/prompts.js)) asks for a finished vector illustration: flowing Bézier contours in a dark
   ink with weights for contours, inner lines and detail; flat fills from a small palette, cel-shaded with the light
   from the top left (on each form a shadow shape in a darker, cooler shade along its lower right and a highlight in a
   lighter, warmer tint on its upper left, a rim of bounced light inside a round form's shadow side, a white glint on
   anything shiny, and texture in a few fine strokes where its material calls for it: scales, fur, wood grain,
   stitches); closed shapes filled and outlined in one element; composed so every part reads
   (a plan with each main part's rough box; the face never covered, wings rising behind the head, every part joined
   to the body where it really joins); written back to front a part at a time, each part finished, details and all,
   before the next (no pass of details over everything at the end, which is how a dragon's wing lines once crossed
   its face), the head and face last; effects last; no background; 70 to 160 elements, under 5,500 tokens. **A
   bigger artist:** pick Claude Fable 5.2 (the most capable model) for "Drawing what you ask for" in Settings, for
   finer drawings: slower and twice the price, fast mode too, and if the account can't use Fable (it needs its data
   kept 30 days), Opus 5.5 draws instead. With no Claude key, Gemini draws (`GEMINI_DRAW_MODEL`); `DRAW_PROVIDER`
   chooses.
4. **The SVG is read as it's written.** `SvgStream` finds each tag the moment it's whole and hands on each shape
   (path, circle, ellipse, line, polyline, polygon, rect) as one element: its outline as path data, its transform
   with its groups' composed, and its paint inherited from its groups as SVG does (a gradient as its middle colour;
   an open line with no fill said is a line, not SVG's black blob). Text, images, filters, masks, clip paths,
   patterns, `<use>` and `<defs>` (but gradients) are skipped. It's bounded: 360 elements (then the stream's stopped,
   so the rest isn't paid for), 9,000 characters a path, 200,000 in all. Each element goes to the phone as one
   newline-delimited JSON event the moment it's read.
5. **The pen draws each element as it comes**, in painter's order: its outline a stroke at a time in the element's
   colour and width (scaled to the screen, in Max's ink, barely shaken: the illustrator's line is the point), then
   it's coloured in as the outline closes; a shape with no outline (a shadow, a highlight, fire) is coloured in by a
   quick scribble of the pen across it. Strokes take 120 to 900 ms by their length; when the drawing comes faster
   than that, the pen goes quicker (it's never more than about 1.8 s behind), so it finishes soon after the artist.
   While it waits for the next stroke the buddy hovers where it lifted, thinking. Done, a glow runs over it, the
   buddy says "Done" and there's a chime.
6. **It comes alive.** The artist marks the parts that move (`data-move` on a group or a shape: sway, bob, spin,
   flicker, pulse, swim or drift, about `data-pivot`, where a tail joins the body or a wheel's hub; without one, the
   part's middle, or its base for what sways and flickers). Once the pen's done, each moves in its own way, eased in,
   phased apart (`artMotion` in [`public/lib/art.js`](../public/lib/art.js)): a tail rocks a few degrees, fire
   flickers in size and brightness, fish swim back and forth. Soft colour it made see-through with no outline (a glow,
   water) shimmers a little. Each moving part's elements are wrapped in a group of their own as they arrive, so it
   moves whole. The artist also grounds what it draws: a soft contact shadow under anything standing on something,
   and its feet on what it stands on in the photo.
7. **Then it's a mark like any other:** stuck to the surface (it turns and tilts with it), under your fingers, in
   recorded clips, and tapped, the model is told "your drawing of a red dragon…". Cleared while it's drawing, the
   request is cancelled. If the artist fails before drawing anything, the buddy says "My pen slipped!" and the empty
   mark goes.

The scripted demo has canned drawings so it can be seen with no keys (`?mock=live&script=mock/art-script.json`,
[`public/mock/art/dragon.svg`](../public/mock/art/dragon.svg), drawn to the artist's brief, and
`mock/panda-script.json`, [`public/mock/art/red-panda.svg`](../public/mock/art/red-panda.svg), the real artist's
red panda holding a mug of cocoa: 44 elements, the first at 1.6 s, all of it in 10.5 s, $0.14), each read as if it
were being written. With keys, the artist draws whatever you ask.

### 3D models: build it, turn it, take it apart ([`src/builder.js`](../src/builder.js), [`public/lib/model3d.js`](../public/lib/model3d.js), [`public/model3d.js`](../public/model3d.js), [`public/builder.js`](../public/builder.js))

"How does a tank work?" gets a 3D model of one, built in the scene while you watch.

- **Asked for** by the live model's `build_model` tool (`subject`, `focus`: what it should make clear, `at`: where,
  [y, x] 0–1000), when seeing how something works or what's inside would help more than words or a drawing.
- **The builder** (`POST /api/build`) is its own call: Opus 5.5 at low effort in fast mode, or Fable 5.2 if it's picked
  for "3D models" in Settings (Opus 5.5 when the account can't use it; the usual speed when fast mode isn't open). It
  gets the builder's brief (cached) and the whole camera frame, so a model of the thing in front of you matches it.
  It writes JSON lines: the first names the model and the angle it's best seen from, then one part per line. A part
  is a shape from a small kit (box, sphere, cylinder, cone, torus, capsule, lathe, extrude, tube, gear, a text marking,
  or a group to hold others) with its place, turn and size, what it's made of (a material by its word, below, and its
  colour, metal, roughness, see-through and glow, which override the material's own), a parent, copies (round an
  axis, or in a row), how it moves (spin, sway, pump, pulse, beat, orbit), what flows
  through it (dots along a tube, round a loop for a track or a belt), a numbered label with one sentence on what it
  does, and which way it goes when it's pulled apart. `PartStream` reads the stream as it comes (counting braces,
  minding strings; prose, code fences, a wrapping array and trailing commas are skipped), `cleanPart` bounds
  everything (at most 120 parts, 8 labels, 48 copies, 128 points an outline), and each part goes to the phone the
  moment its line is whole. Gemini builds when there's no Claude key. 40 models per 10 minutes per client.
- **On the phone** the model is a mark, placed where the live model said or in the clear middle of the view, so the
  tracker carries it with the scene as it does the ink. Its anchor floats: a model sits in a clear space, not on a
  particular thing, so when tracking breaks (a whip of the phone, or the page busy for a moment) it's held where it
  is on the screen rather than hidden, and goes on with the scene from there. three.js (a 147 KB bundle of only what's used, loaded the
  first time it's needed) draws it in a WebGL canvas over the video, in the mark's square. Each part flies into place
  as it comes (one after another, overshooting a little); a group is in place at once, so the parts that go in it fly
  into a settled place. A lathe cut open ("arc") is swept so its gap faces the way the model's first seen, whatever
  way the builder turned it: the builder can't know which side three.js leaves open, and on its first real run it
  turned an air fryer's casing and a heart's wall so their open sides faced away, hiding everything inside. Ink outlines (back faces pushed out a pixel or two), a studio light, a soft shadow under it.
  Everything that moves in the real thing moves: a row's copies each move on their own (wheels on their own axles,
  pistons in turn), and flows' dots run along their tubes.
- **Made of real stuff:** a part's `material` is one of 13 words (brushed metal, chrome, brass, copper, pcb, rubber,
  plastic, glass, mesh, wood, fabric, screen, carbon; worded roughly, "anodised aluminium" is brushed metal, "speaker
  grille" mesh, "LCD" a screen), and gives it a colour, a finish and a surface. The surfaces are painted once on small
  canvases on the phone (no image files) and each part gets its own copy, repeated to suit its size: brushed metal's
  streaks, in its colour and its shine; a circuit board's buses of tracks bending at 45°, its vias and pairs of solder
  pads; a grille's holes, cut right through by their alpha so the parts behind show; wood's grain, fabric's weave,
  carbon's twill; rubber's and plastic's grain as a bump map; a screen's glow; glass clear. A text part is a plane with
  its letters on, coloured as it's printed and drawn just in front of the face it's on ("HDMI" by a port, "200°C" on
  an air fryer's display, "microSD" on a card). A grille's holes and a marking's letters stay as their part fades in
  the walk-through, and a screen keeps its glow after it's been lit. The brief asks for the real detail that makes a
  thing unmistakable (screws, vents, seams, ports, a chip's legs, the markings; 20 to 80 lines, up to 6,000 tokens).
  The real builder: an electric guitar in wood with chrome frets, strings and saddles and copper pickup coils (24
  parts, 9.2 s, $0.16), and a PS5 cut open with its copper heat pipes, brushed-metal fins, mesh vents and green board
  (29 parts, 9.5 s, $0.16), each part given its material.
- **X-ray.** Point at a TV, a PS5 or a remote and say "x-ray": the live model's `xray` tool gives the thing and its box
  on the frame. The phone traces the thing's real outline with the interactive segmenter (a rounded rectangle if it
  can't), puts the model's square over it, and sends the builder the photo and the box. The builder builds what's
  inside that thing, true to how it's really built and where each part really is: first its casing (`"casing":
  true`), matching its outside from the angle the photo shows it, then its boards, chips, batteries, fans and cables
  within it. On the phone the casing is fitted to the thing's box on the screen, so the insides line up on the real
  one (the remote's, to within 3 px), and the model holds still (no sway, no turning by drag). The view darkens inside
  the outline, with a faint grid and a glowing edge; a scan beam sweeps across, and each part appears as the beam
  passes it, with a white flash, drawn as glowing glass (an additive shader, its edges bright, the casing barely
  there); the model's clipped to the outline so nothing spills past the real thing's edge, until it's pulled apart.
  The labels come with the parts they name, and the walk-through lights each one pink as it's said. Each pass of the
  beam is heard as a soft rising sweep, and each part it finds as a blip a step up a pentatonic scale. The demo:
  `?mock=live&script=mock/xray-script.json`, the real builder's X-ray of the remote on the desk.
- **Touch the real thing.** While an X-ray's up, the hand tracker keeps looking (it otherwise runs only when there's
  ink to go under your fingers), and your index fingertip is cast into the X-ray as a tap would be (`feel` in
  [`public/model3d.js`](../public/model3d.js)), counting only the insides it's revealed, never the casing round them.
  The part under your finger lights up pink while the rest dims, and what flows through the thing surges (its dots
  rush, bigger, for 1.6 s), and what gives off light blinks fast, as an infrared LED does through a phone's camera when
  a remote's button is pressed. Held there 0.55 s, it's said what that part is (once a touch; lift your finger for a
  moment and it can be said again). Your real hand is painted back over the insides from the camera's own picture,
  inside your hand's shape (lib/handshape.js) and a soft edge round it, so your finger's in front of them, as it is
  in front of the ink; only the part of the frame your hand covers is copied. With a real hand composited onto the
  test video, MediaPipe's hand landmarker found the finger on the remote's power button and the X-ray lit and named
  it.
- **Pull its insides out.** A double tap on an X-ray (or "take it apart" out loud) lifts its insides off the real
  thing: its square grows 1.7 times (to fit the screen) and moves up most of its height into the clear part of the
  screen, it turns to a three-quarter view (34° round, 30° from above), it's no longer clipped to the real thing's
  outline, and it comes apart in layers, as an exploded assembly drawing shows a thing (`layerOut`): along its
  slimmest way (a remote's or a TV's front to back, the way that faced the camera up), each part's height at rest
  sorted into layers (parts about level share one), each layer a fifth of its size from the next, and the casing
  lifted off the top like a lid. A drag turns it then; a double tap flies it back in, lined up and clipped again.
- **Shown differently, asked out loud:** "take it apart", "put it back", "turn it round", "spin it", "closer": the
  live model's `model_view` tool (Claude's "view" field) with apart, together, turn (150° round, eased), spin (a
  whole turn) or zoom. An X-ray turned or brought closer comes out of the real thing first.
- **Framed tightly:** the camera fits every corner of every part's own box (a row by its first and last copies, a
  ring by the box round all of it) and the corners each part reaches as what it hangs from swings (the gun in a
  turret's 30° sweep), all measured with every part in its place, not mid-flight. It looks at the middle of that
  outline as the camera sees it, the near end bigger, so a long thing at an angle sits in the middle of its square.
  The tank fills about 80% of its square across.
- **Labels:** numbered pills in handwriting, each with a line and a dot to its part. A label goes beside the model on
  its part's side if there's room. If not (a wide model), it goes above or below the model: in the row nearest it,
  hanging off its part's spot towards its side if it can, wherever it's clear of the other labels, its line doesn't
  cross another label's or run under one, and no line already there runs under it. Only if nothing fits does it go
  just inside the model's edge. A label keeps its spot from one frame to the next, carried along with its part, for as
  long as it's still clear there, and doesn't change sides for a few pixels' move, so labels don't jump about as the
  model sways and the phone moves; but when a line has come to run under another label (the model turned under them),
  they're laid out afresh if that's tidier. A label on a spinning part points at it as if it weren't spinning (a fan's label
  doesn't go round with a blade). A label whose part is hidden behind another fades, and its line is dashed.
- **The walk-through, filmed:** as each part's named and lights up, the model turns smoothly (up to 35°, a 0.65 s
  ease) to show it head on, from where its middle is round the model's, and settles back once the talk moves on; not
  while it's being handled, not pulled apart, never an X-ray (it stays lined up).
- **The walk-through:** once it's built, the live model is told `[phone] built: your 3D model of … its key parts
  numbered: 1. Armour, 2. Engine, …` and explains it. As each part's name is said (the caption's words matched to
  the labels' own words: "Bypass air" is listened for as "bypass", not "air"), that part lights up and everything
  else goes faint and pale, an X-ray, so a part inside still shows. A part you tap stays lit while what it does is
  said, even when that names other parts.
- **Shows you how when you're stuck.** When the same step's been got wrong twice (two "wrong" verdicts the judge
  said out loud), the live model gets a `[phone] stuck` note instead of a second "wrong": show them how. It asks for
  a model with `show` (what to do on it: "push the HDMI plug straight into the HDMI port, the wide edge up") and
  `target` (the part they act on), and the user can ask for the same ("I don't get it"). The builder builds the thing
  as it is in the photo, plain, with the part to act on marked `"target": true` (it glows highlighter-yellow all the
  while, and the buddy sits by it, pointing) and the thing they move given a move that shows the action over and
  over: `insert` (it slides in from `amount` away along its axis, rests in place, shrinks away and comes again:
  plugs, cards, cables), `press` (pushed in and let go: buttons, clips), `turn` (turned and back: knobs, keys,
  latches). Built, the live model's told to say how in a sentence or two and point at the same part on their real
  one. Once a step: a third miss isn't shown again. With the real builder, a Raspberry Pi's microSD slot and a
  laptop's HDMI port took 4.4 and 5.2 s, $0.09 and $0.10.
- **In showme's own hand,** not a stock 3D render: each part arrives as an ink drawing on paper (white, inked) and its
  colour washes in as it lands, as the pen colours in a drawing; the ink is a little thicker here and thinner there,
  and redrawn eight times a second, as a hand-drawn line in an animation is; a lathe cut open has a wall with a
  thickness and lighter faces where it's cut, as a cutaway drawing shades a section; and once it's built, the buddy
  flies to each part as it's named and points at it, as it points at things in the real world.
- **Hands on:** drag to turn it (no ink is drawn), pinch to zoom, tap a part or its label to hear what it does at once
  (a second tap asks the live model about it), double-tap to pull it apart. The eraser clears it with the drawings.
- **The demos:** `?mock=live&script=mock/tank-script.json`: a tank whose wheels turn, whose track's links run round,
  whose turret swings and gun rocks, with its engine seen through a glass deck, air going in and exhaust coming out.
  `?mock=live&script=mock/model-script.json`: a jet engine cut open. The canned models in `public/mock/model3d/` are
  read a line at a time, as if they were being written, by the same reader the server uses; the test server's
  stand-in builder streams the same files. The tank and the jet engine were written by hand to the builder's brief;
  the air fryer, the Raspberry Pi and the laptop's side are the real builder's. `?mock=live&script=mock/pi-script.json`:
  "the SD card won't go in", shown on the Pi. `?mock=live&scenario=stuck`: the HDMI plug in the wrong port twice,
  then shown how on the laptop's side and pointed at on the real one. `?mock=live&script=mock/guitar-script.json`: the
  real builder's electric guitar, walked through from a plucked string to the output jack. The canned models give
  their parts materials (the Pi's board, its brass pins and metal ports; the jet engine's brushed metal and chrome
  spinner; the air fryer's mesh basket; the tank's engine grille) and markings.

### Labels: "what are all these ports?" ([`public/lib/labels.js`](../public/lib/labels.js))

Ask what things are and every one is named at once: Gemini Live's `label` tool, or `labels` in Claude's answer, up to
12, each a name of one to three words (as printed on it when the model can read it) at its exact spot. A new set
replaces the last.

- **Laid out together** (`layoutTags`), not one by one: each label is tried round its thing (above first, then below,
  the near-vertical slants, the diagonals, the sides; near before far, its nearest edge 32 to 114 px from the thing),
  the most crowded first, and kept where it scores best: no overlap with another label, none on another label's
  thing, inside the clear part of the screen (not under the top bar or the card), off the other marks, its line not
  crossing another's or running over another thing. A row of close ports comes out above and below in turn. A dozen
  labels take about 5 ms.
- **Drawn as notes are,** in Max's hand: the pen writes each name, then a thin, even line from it to a small dot on
  the thing, one label after another, left to right. They stick to their things as the camera moves, and a tap on
  one tells the model "your label "HDMI"".

### Screens

Point it at a screen it can't run on (a TV's menu, a car's dashboard, a printer's, an oven's or a thermostat's
panel, someone else's laptop) and it helps as with anything else, through the camera. Both live engines are told how
(`SCREENS_HELP` in [`src/prompts.js`](../src/prompts.js)): point at the on-screen item itself (a box round a menu item,
a setting or an icon), its label as it's written there; a step is one move (a menu to open, an item to choose, a key to
press, and where that key is); its done_when is what the screen shows next ("the Input menu is open"); when the screen
changes, point at what's on it now; glare or moiré: ask them to tilt the phone. The step check judges what the screen
shows (the wrong item highlighted is "wrong"), and the close-up pointing pass boxes on-screen text tightly. The
tracker follows the screen's frame and its surroundings; when a menu changes under a mark, the mark should lose its
patch, fade and be pointed at again, as a moved thing is. That last part, and how it does with glare and moiré, is
untested: there's no screen in the test video, so it needs a try on a real TV.

### The first time: a hello

The first time showme's opened (after the three intro cards), a moment after the camera's on and before anything's
been asked, the model's told it's their first time: it says hi in one short sentence about something it can see and
labels up to five of the useful things it sees, by their real names (a port, a valve, a breaker), so they know it
understands what's in front of it. Nothing decorative. Only once, and not if they've already
started talking. `?hello=1` makes it happen anyway (the scripted demo has one: `?mock=live&hello=1`).

### Ink on the thing, not on the glass ([`public/lib/surface.js`](../public/lib/surface.js))

A mark used to be a sticker that followed one point. Now each mark's drawing goes through how the surface under it has
turned and tilted since it was made: the Jacobian of the tracker's homography at its anchor (`tracker.surface`). As the
phone rolls, the arrow turns with the laptop; as it tips, a loop round a port on the laptop's side flattens into an
ellipse, as if it were drawn there.
- **Turn in full, tilt softened, growth left out.** The matrix is split (2 × 2 SVD) into turn and stretch. Its turn is
  followed exactly; its squash is softened (`tilt` 0.8) and limited (`maxAniso` 1.9: a mark seen nearly edge on would
  be a sliver); its growth is left to the refit that keeps marks readable near and far. Eased over ~70 ms, so the
  tracker's jitter doesn't show.
- **Everything that's drawn round a mark follows it:** its label (placed beyond the turned tail), a note's words (where
  they were written on the surface, upright), leader lines, the buddy's resting place, the pen's tip while it draws, the
  spotlight's hole, taps on it, your ink in the frames the model sees, and recorded clips.
- **Pointed at again**, a mark starts from the screen as it is then, its turn so far folded into its drawing, so it
  doesn't swing back.
- **Checked:** the e2e compares each mark's turn with the fake camera's true roll: within 0.08° (median), 0.17° (p90),
  over turns of 6.8°.

### The buddy in the scene, and heard ([`public/buddy.js`](../public/buddy.js), [`public/audio.js`](../public/audio.js))

- **It flies, it lands.** It lifts off the surface to fly (a little bigger: nearer the camera), its soft shadow left on
  the surface below and a faint trail behind; it squashes as it lands to draw, its shadow meeting its tip, as a pen
  touching down. Resting by a mark, it hovers just above it, as big as the thing is near. Clips draw the shadow too.
- **The pen, heard:** a felt-tip's whisper while ink goes down or a label's written, following the pen's speed on the
  screen; a sweep of air as the buddy flies, panned the way it goes; a tiny tick as it touches down; a soft "ting" for
  "that's it" (below). All made from filtered noise and two sine notes, no files; quiet under showme's voice; off with
  Settings → Sounds; through the same output as the voice, so clips have them.
- **A little life of its own,** kept small: a hop when it's pleased ("Nice!", a drawing done), landing with its squash; a
  quick shake for "not quite" and for "I can't see it"; resting, it turns to look at your fingertip when your hand's in
  view, and leans towards where you point; while you draw with your finger it flies over and trails it, pointing at
  your fingertip. Not while it's drawing (the pen stays on the stroke), and none of it with reduced motion. Clips show
  it, through the buddy's own view.

### Your hands ([`public/hands.js`](../public/hands.js), [`public/lib/handshape.js`](../public/lib/handshape.js))

MediaPipe's hand landmarker runs on the phone (GPU, about 30 looks a second; [`public/vision.js`](../public/vision.js)
loads it in the background when a live session starts): 21 points for each of up to two hands.
- **The ink goes under your fingers.** Each hand becomes shapes on the screen: each finger a thick round-ended line as
  wide as a finger of a hand that size, the palm, the wrist. They mask the marks, their leader lines and the buddy (an
  SVG mask with a soft edge), so a hand reaching for the port goes over the arrow, not under it. A label your hand's
  over fades.
- **Point with your real finger.** Hold the talk button while pointing at something: a cyan ring shows where your
  finger's pointing (just past its tip, along it); the frame the model sees has the ring on the spot; and the model's
  told that "this", "that" or "here" means that spot. Pointing is the index finger out and straight and the middle one
  curled (a V, an open hand, a fist and a thumbs-up aren't).
- **"That's it."** Your fingertip on the open step's target, for a moment, lights it up (a ring tightening onto it, a
  soft ting, a tap of the buzzer) before you press, plug or turn it. Once a step, unless you go away and come back.
- **Checks know your hand's there.** A step isn't judged done in a frame where your hand was over its target, whatever
  the tracker's points say.
- **Checked on real photos** (MediaPipe's own test pictures, the real model in Chromium): a pointing finger is found
  and called pointing, its tip within a few pixels; a V, a thumbs-up and an open hand aren't. On a fake camera showing a
  real hand, the marks go under its finger and fist.
- `?hands=off` turns it off; it's off on a connection that asks to save data, or a 2G one. ~15 MB of WebAssembly and an
  8 MB model, fetched once and cached.

### Outlines that hug the thing ([`public/outline.js`](../public/outline.js), [`public/lib/contour.js`](../public/lib/contour.js))

When the model rings something, the phone asks MediaPipe's interactive segmenter ("magic touch") what's under the point
it gave, in a close-up about 3.5 times the target's size (in the whole frame it takes the remote for its button). The
thing's edge is traced (flood fill, Moore-neighbour boundary, simplified and smoothed), and the pen goes round the real
button, plug or remote (`handOutline`: a little outside it, overshooting where it began, as Max's loops do) instead of an
oval. If what comes back isn't believable (most of the picture; a speck; running off the close-up's edges; much bigger
or smaller than the box the model gave) the oval stays. It's done while the buddy's still flying there, and never once
any ink is down. `?outline=off` turns it off.

## Files

```
src/worker.js        routes, access code, rate limits, /api/session, /api/live-token, /api/ask
src/providers.js     snapshot: gemini(), claude() (Anthropic SDK, structured output, server-side refusal fallback);
                     Claude live: the streamed turn (words, then speech, then actions), the quick check
src/models.js        which Claude model and effort each job uses
src/artist.js        the artist: a drawing asked for, drawn by its own model call (Claude, else Gemini), its SVG read as
                     it streams and sent to the phone element by element (POST /api/draw)
src/builder.js       the builder: a 3D model asked for, written by its own model call (Claude, else Gemini) as JSON lines,
                     each part sent to the phone the moment it's whole (POST /api/build)
public/lib/model3d.js  3D models' shared parts: reading parts as they stream, cleaning them, how they move, where the
                     labels go, which part's being talked about
public/model3d.js    3D models on the phone: three.js, each part flying in, moving, framed, labelled, lit up as it's
                     named; turned, tapped and pulled apart
public/builder.js    asking the builder (or playing a canned model in the demo), each part to the model on the screen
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
public/lib/doodles.js  the 30 doodles, the dashed route, freehand drawings, polygons and ellipses in Max's hand; the colours
public/lib/svgpath.js  reading a model's SVG path (every command) into strokes, bounded; fitting them into a box
public/lib/svgart.js  reading the artist's SVG as it's written: each shape the moment it's whole, painted as its groups say
public/lib/labels.js  "what are all these ports?": where each of many labels goes, worked out for all of them together
public/lib/art.js    each of the artist's elements as the pen's strokes and fills on the screen, and how long each takes
public/artist.js     asking the artist (or playing a canned drawing in the demo), each element to the drawing's mark
public/fingerpad.js  drawing with your finger on the camera view, and tapping what's drawn
public/lib/finger.js  your strokes tidied and put in words for the model; which mark a tap is on
public/lib/pen.js    Max's pen: marker ink (perfect-freehand), stroke and letter timing
public/vendor/       jsfeat (optical flow), perfect-freehand (the ink) and a three.js bundle of only what the 3D models use
                     (`npm run three`, scripts/three-bundle.mjs), served as they are; mediapipe/ copied in by
                     `npm install` (scripts/vendor.mjs, not committed)
public/lib/surface.js  ink on the surface: the turn and tilt of the surface under a mark (from the tracker's Jacobian)
public/hands.js      your hands (MediaPipe's hand landmarker): masks for the ink, pointing, "that's it", checks
public/lib/handshape.js  a hand's 21 points as shapes on the screen; whether it's pointing, and at what
public/outline.js    outlines of what's ringed (MediaPipe's interactive segmenter, in a close-up)
public/lib/contour.js  a segmentation mask's region under a point, its boundary, simplified and smoothed; believable?
public/vision.js     loading MediaPipe (this app's copy, else jsDelivr) and its models (Google's)
public/lib/vad.js    hands-free: when you start and stop talking, from the mic's loudness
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
| `?hello=1` | the first-launch hello (the buddy says hi and doodles on something) whether or not it's the first time |
| `?mode=snapshot` | start in snapshot mode |
| `?provider=claude` | snapshot mode asks Claude first |
| `?debug` | tracker numbers, the last turn's, check's and pointing's timings, and the cost, on screen |
| `?demo=1` | demo mode: no debug, the best voice, big card and captions, a clip from the task's start to its recap |
| `?checkms=6000` | Claude live: the backup check timer, in ms (the tests make it quicker) |
| `?stamp=0` | don't number the frames sent to the model |
| `?lag=600` | how long after sending a frame the model can first have seen it, in ms (default 600) |
| `?hands=off` | no hand tracking (`real` to force it on; `fake` takes hands from the tests) |
| `?outline=off` | no outlines (`real` to force them on; `fake` for the tests) |

## Testing

Everything runs without API keys: the models, ElevenLabs and Gemini Live are stood in for. Three evals and a
checklist need the real things.

```bash
npm test
```

188 unit tests: the cover mapping, homographies (and their Jacobian, and ink on the surface: turn, tilt, the limits),
your hands as shapes and pointing, outlines from a mask (regions, boundaries round necks, believable or not), the
hands-free voice detector (a sentence, a click, a cough, a fan, showme's own echo), cleaning model output (marks with a box and a point, notes,
sketches, step actions), Max's hand and pen (pace, loops, arrows, ink, stroke and letter timing), the action glyphs,
the check rules and sensitivity, push to talk, the streamed "say first" parser, the models for each job, pointing
(the close-up's crop and mapping back, hits), prices, the evals' scoring, and the Worker's routes: access codes,
origin, rate limits, the daily spending cap per code, photo checks, provider fallback, the streamed turn with its
audio, `/api/check`, `/api/point` (Gemini's 0–1000 [y, x] and Claude's pixels), ElevenLabs, the Live token's exact
body; and the artist: its SVG read in pieces of any size (groups, transforms, styles, gradients, what's skipped, a
background left out, the limits), each element as the pen's strokes and fills on the screen, the call (Opus 5.5, low
effort, fast mode and its fallback to the usual speed, no thinking where a model can stop, deep thinking harder, a
refusal, the stream stopped at its limit), Gemini's streamed events, and `/api/draw`; the moving parts (read, and how
each moves); labels (cleaned, laid out: a row of ports above and below in turn, kept on the clear part of the screen,
a crowd with no overlap, from both engines); and what the models are told about screens, labels and drawings. And
3D models: the builder's brief, its parts read from a stream in pieces of any size (prose, fences and a trailing comma
skipped; stopped at its limit), each part cleaned and bounded, how parts move and fly in, the labels (beside the
model, or above and below a wide one: none on another or on the model, no line crossing another or running under a
label), which part's being talked about, the canned jet engine and tank read whole, the call (Opus 5.5 in fast mode,
Fable 5.2 falling back to Opus) and `/api/build`; and showing how: a plug sliding in and coming again, a button
pressed and let go, a key turned and back, the part to act on marked, what to show and the part going to the builder
from Claude's turn and from `/api/build`; materials by their word (worded roughly, their colour and finish unless the
part says its own, glass see-through) and printed markings; and a model shown differently, asked out loud (Claude's
"view" to the model_view action).

```bash
node test/make-video.mjs && node test/e2e.mjs        # one test: node test/e2e.mjs --only "drawings"
```

39 end-to-end tests in Chromium at iPhone size, with a fake camera: a generated 12 s video of a desk, a laptop's
side and a TV remote, panning, zooming and tilting, a hand passing over the HDMI port and then a plug going in. Every
frame carries its number as a barcode, and `truth.json` says where the port and the remote's Input button are in
each, so the stand-in models can point at the true spot for the frame they saw, and the tests can measure the marks.
- **Live, scripted:** marks stay on the port as the camera moves (error as a share of the screen width) and turn as it
  rolls (against its true roll), step 1 → step 2 → done, the task in History.
- **Hands:** a stand-in hand tracker (from the video's own hand going over the port): the marks and the buddy are
  masked by it while it's there and never when it isn't; a fingertip on the port lights the arrow up with its ting;
  pointing at the remote while holding the button shows the ring on it and tells the model.
- **Outlines:** a stand-in segmenter's outline: the loop goes round that shape, not an oval.
- **The artist:** "draw a dragon on the wall" (the canned drawing, written quicker than the pen draws): the buddy
  says it's sketching, the drawing comes in stroke by stroke and is coloured in as it goes, with the buddy on the
  pen; the pen keeps up (done a few seconds after the artist); its box all in view as it begins; it moves with the
  scene; the glow and "Done" at the end; a clip draws it; tapped, the model's told "your drawing of a red
  dragon…". It comes alive (its wings, tail, fire and embers move), and the buddy hops. A failed drawing: "My pen
  slipped!" and nothing left behind. Cleared while it's drawing: it stops coming.
- **3D models:** "how does a jet engine work?" builds one part by part with the buddy at each part as it lands;
  numbered labels with lines; the fan spins and the air flows; each part lights up as it's named; a drag turns it
  (no ink), a tap says what a part does, a double tap pulls it apart; the eraser clears it; its parts are made of
  what they say (the casing's brushed grain in its colour and its shine, the spinner chrome, a flame no surface at
  all); asked out loud, it turns round, comes apart and goes back together. Through the server: the
  phone streams `/api/build`, counts its cost, and the live model is told the numbered parts. A tank: it fills its
  square without being cut off, its wheels each turn, its tracks run round, its turret turns, and its labels sit above
  and below it, clear of it and of each other, no line under another label. An air fryer the real builder wrote,
  its casing turned the wrong way by it, still shows its inside: none of its parts' labels hidden behind the casing
  (all six were, before the gap was turned to the viewer). Stuck: the HDMI plug in the wrong port twice gets "wrong",
  then a stuck note; the laptop's side is built showing how, the HDMI port glowing with its "HDMI" marking printed
  beside it, the plug going in over and over, the buddy by the port; the built note says to point at the same port on the real one, and it is; not shown again.
- **X-ray:** "x-ray this remote" on a still frame of the video with the remote whole in view: the view darkens inside
  its outline (the models' canvas clipped to it) while a beam scans across; its insides appear as the beam passes (1
  of 4 shown mid-scan), all 14 by the end with 6 labels; its casing lined up on the remote (277 px wide on the
  remote's 277, centred on it); its parts lit as they're named (the board, the keypad's mat, the power button); a drag
  doesn't turn it out of line; a fingertip on the real power button (a stand-in hand tracker) lights it up, makes
  what flows through it surge, says what it is and paints the finger back in front; a double tap pulls the insides
  out (up 71 px, 319 → 374 px across, turned 29°, the casing lifted off further than the board), a drag turns them,
  and a double tap puts them back, lined up exactly; the eraser takes it all away.
- **Labels:** "what are all these ports?": five labels written one after another by the pen, none on another, each
  line on its own port (from the video's truth, which has every port), staying on them; tapped, one is named.
- **The hello:** the first time (`?hello=1`), the model's told, the buddy says hi and labels three things it sees,
  nothing decorative;
  not again.
- **The buddy:** it shakes its head at "not quite" and hops at "nice", looks where you point, and trails your finger
  while you draw.
- **Speech, tap to talk** (one test, fifteen ways): the default is tap ("Tap to talk", "Listening · tap to send"), and
  a pause in the middle doesn't stop it; an older saved "hold" is tap; realtime speech-to-text's words reach Claude;
  with no realtime token, or a realtime socket that never answers, the whole clip goes to batch; no words → "Didn't
  catch that"; batch failing too → "Couldn't hear that", and it's ready again; a quick double tap sends nothing and
  says how; talking while it thinks is answered next; a tap while it talks stops it; a tap while reconnecting says so;
  no ElevenLabs: the browser's recognition, stopping by itself on a pause, is started again and all of it goes;
  snapshot mode's mic too; Gemini Live gets start, audio, end; the mic refused says so and the next tap tries again;
  the sound asleep (an iPhone suspends it) is woken by the tap.
- **The artist, through the server:** a turn asks for a drawing; the phone streams the Worker's `/api/draw` (a
  stand-in artist writing the dragon element by element), draws it, counts its cost, and the overlay shows how long
  its first shape took.
- **Checks (Claude), with a stand-in hand:** your hand at the port, then away: a look within half a second, with the
  before picture; its unsure "done" gets a second opinion from Sonnet, and the task finishes. **While it's still
  talking** (six seconds of the next step being said), your hand at the port and away is caught mid-sentence, with
  the before picture from when the step began; the quick checker's "not yet" gets a Sonnet look at once, which sees
  it's done; it stops talking and says nice. **A quick "wrong"** isn't said until Sonnet agrees: when it says
  "not yet", nothing's said; when it agrees, its words are.
- **The tracker, on a synthetic desk** (its own frames, fed to a tracker of its own, five marks measured against the
  truth every frame): a wobble (within 3 px), a quick pan away and back, a whip with blur somewhere never seen and
  back, a slow pan away and back. Never shown where it isn't; back within 6 frames, within 2 px. A floating anchor
  (a 3D model's) is never hidden through any of it.
- **The eraser:** with a step's arrow, a note, two labels, a sketch and a drawing still coming, it clears all but the
  arrow, stops the drawing, and goes away.
- **Captions** through the whole demo on a tall phone and a short one: never over the middle of the view, the card
  or the mic.
- **Recorded clips** cut the ink out under your hand, as the screen does.
- **A check that never gets an answer** (a stalled connection) gives up after 12 s, and the next one goes.
- **Hands-free:** its own browser, with a fake mic playing a voice-like WAV: a turn each time it plays (with the half
  second before it noticed), the click in it ignored, the button pausing it and closing the mic.
- **Live, protocol:** the real Gemini Live client against a stand-in WebSocket: setup (thirteen tools), a frame a second,
  mic audio only while the button's held, tool calls and responses, GoAway, a resumed reconnect.
- **Falling back** to snapshot mode when live fails twice; **snapshot mode** (freeze, marks, steps, back to live).
- **Claude live:** a typed question, a spoken one streamed to a stand-in realtime speech-to-text socket, one sent as
  a WAV after realtime is refused; the streamed turn's words lit in the caption as its audio plays; close-up checks
  on their own model; the quick clips; the connection warmed on press; the timings and the cost in the overlay; the
  eye while checking.
- **Pointing:** a rough point gets a close-up second look (52 → about 10 px off); Not there draws a red X on the
  wrong spot, asks again and moves the mark (about 220 → 10 px off); "can't find it" is said.
- **Drawings:** the buddy flies to each mark and draws it on the pen's tip, a stroke at a time; labels written a
  letter at a time; circled numbers; a note with its arrow; a sketch; the spotlight on the target; the plug arrow
  nudging, the press ring pulsing, the rotate arc; orange on a mistake, green when done; labels clear of the card;
  reduced motion.
- **Doodles:** the model's crown, sparkles, heart and route are drawn in their colours and stay on the port as the
  camera moves; its freehand drawing (a plug, from an SVG path), an ellipse round the Input button and a plain
  "Input" label are drawn; a loop you draw round the port with the mouse (following it as it moves) is your cyan ink, stays
  round the port, is on the next frame the model sees, and the model is told "a loop round something" and answers;
  tapping the crown lights it up and the model is asked about "your crown (a doodle)".
- **First launch** (the three cards, the camera explained, then started; not shown again) and **the screen** (every
  control 48 px or more, the card and the mic in thumb reach, portrait and landscape).
- **Battery and limits:** frames and tracking rest when nothing's happening and wake on talk; the camera stops in the
  background; the daily cap ends a session, saying so.
- **The four check states** (mock scenarios): done waits for a second unsure "done"; wrong says what's off, turns
  the card orange and counts the fix in the recap; not yet stays quiet and gives one hint after ~20 s; can't see
  asks to be shown.
- **Push to talk** (tap mode), **History, the share card, a recorded clip and settings**, **AR mode** (a mark pinned
  in 3D from a frame seen 1.2 s earlier stays on the button, with a stand-in WebXR device), **the access code**.

Latest full run: 39/39 and 188/188. Ink on the surface turned with the camera to within 0.13° (median), 0.22° (p90)
over turns of 6.9°. Marks on the moving camera: the port's arrow median 1.6%, p90 2.0%; the Input button's circle
median 1.7%, p90 2.2% of the screen's width; in AR, median 1.1%. The tracker's synthetic desk: 2.7 px through the
wobble, and back exactly where they were (0.0–0.3 px) after each quick pan, whip and slow pan away; a floating
anchor shown in all 428 frames, through 22 of broken tracking. The tank: no line under a label in any of 8 frames.
While it was still talking, your hand leaving the port was looked at at once and Sonnet's second look 0.2 s after.
Three things the 3D tests turned up on the way: a model hidden after its first frame held the page up, and so never
built (now its anchor floats); labels jumping up to 45 px a frame (now they keep their places); a tapped part's
light moving to a part its description named (now it stays).
"Live, scripted" used to fail its p90 limit about one run in five, after a re-point from a frame seen 1.4 s earlier,
until the tracker refitted each frame's motion on all its inliers and dropped the points that drift from it.

**The evals (with real keys; every call is paid):**

```bash
node test/eval-checks.mjs --code YOUR_CODE --models claude-haiku-5-5,claude-sonnet-5-5
node test/eval-pointing.mjs --code YOUR_CODE
node test/bench-latency.mjs --code YOUR_CODE
```

- **The check loop** ([`test/checks/README.md`](../test/checks/README.md) says exactly what to record: 3 tasks × 4
  states, and 3 clips): accuracy, false "done" (must be 0), time to verdict, for each model; sent as the phone sends
  it (a close-up and a thumbnail) when the target's box is labelled.
- **Pointing** ([`test/pointing/README.md`](../test/pointing/README.md)): hit rate, latency and cost for each model and
  one or two passes, and which to use.
- **Latency:** let go → first word, and action → verdict, the old way against the new.

**On a real phone:** [`docs/real-phone-checklist.md`](real-phone-checklist.md): the mistake test, no early
"nice", pointing on five objects, speed, tracking, voice, safety and the cost of a session, in a browser tab and from
the home-screen icon.

## What's verified and what isn't

- **The builder, with a real key** (Opus 5.5, low effort, fast mode): ten models: a heart, a V8, a toilet cistern, a
  door lock, a bicycle drivetrain, the inner planets, an air fryer, a wind turbine (twice) and a watch. All built
  whole: 15 to 21 parts and 6 to 8 labels each, the first text in 0.2 to 0.75 s, the first part in 0.65 to 1.13 s,
  the whole model in 6.8 to 9.5 s, 2,300 to 3,400 tokens written, $0.09 to $0.16 each ($1.24 for all ten). What
  that first run found, and what was done: casings cut open but turned the wrong way (the renderer now turns the
  gap to the viewer); a wind turbine true to scale, its gearbox and generator specks (the brief now says to build
  the part where the work happens, close up: it built the nacelle cut open); labels left behind by planets going
  round (they follow them now). The heart, lock, cistern, V8, drivetrain, watch and air fryer read clearly.
- **Verified here:** everything above, in headless Chromium. MediaPipe's real hand landmarker and segmenter, loaded
  through the app's own `vision.js` (its local copy) with Google's models, on real photos (MediaPipe's own test
  pictures) and on the test video: hands found and pointing told apart; the ink going under a real hand; a loop
  following the remote's button. The Live WebSocket endpoint and its `access_token`
  parameter were checked against Google's real server: a fake token was refused with "Missing or malformed auth
  token… pass it in an `access_token` query parameter", so the URL and parameter are right. The Worker bundles with
  `wrangler deploy --dry-run`.
- **Not verified:**
  - **The artist with a real model.** Its prompt, the stream reader and the pen are tested with a canned drawing and
    stand-in streams; how good and how quick real drawings are (and whether fast mode's open to your account) needs
    keys. `node test/serve.mjs`, then ask for a drawing; `?debug=1` shows the last one.
  - **three.js on a phone.** In headless Chromium, drawing the tank took about 8 ms a frame, but on a software GPU,
    which says little about a phone's.
  - **A real Claude, Gemini or ElevenLabs call.** There were no API keys here, so the latency, check-loop and
    pointing numbers have to come from running the evals with yours. The Claude calls use the Anthropic SDK
    (streaming, structured output, prompt caching, refusal fallback). The ElevenLabs calls follow its official SDK
    (`@elevenlabs/elevenlabs-js`): the `xi-api-key` header, `/v1/text-to-speech/{voice}/stream` (PCM for the
    streamed voice), `/v1/speech-to-text` as a multipart upload with `model_id`, and realtime speech-to-text over a
    WebSocket with a single-use token. Gemini's coordinates follow its documented 0–1000 `[y, x]` and `box_2d`
    conventions. The message shapes follow
    Google's `@google/genai` SDK (3.6.1): `setup`, `realtimeInput.audio` / `video` / `text`, `toolResponse`,
    `sessionResumption`, `auth_tokens` with `bidiGenerateContentSetup`.
  - **Hand tracking and outlines on a phone.** Their speed there (GPU: tens of milliseconds a look is expected; in
    headless Chromium, whose GPU is emulated, a look took about 0.5 s and an outline 1.4 s), and how they do in real
    light with real hands.
  - **Hands-free in a real room**, on a speaker: how much of showme's voice comes back through the mic.
  - **AR mode on a real Android phone.** The geometry, hit tests, anchors and camera-image readback are tested
    against the stand-in device; the WebXR calls follow the spec. Unchecked on real hardware: whether Chrome's
    camera image lines up exactly with the view (the spec says it does, and the code assumes it), and how ARCore's
    hit tests behave on real surfaces.
  - **Sharing and recording on phones.** The share sheet (Web Share with files) and MP4 recording are untested on an
    iPhone. The download fallback and recording are tested in Chromium.
  - **How well the real model picks `done_when` moments and frame numbers.** That needs a phone and real tasks.
  - **iPhone Safari, the home-screen app, Android, AirPods.** Live mode has its own echo guard: while showme talks,
    quiet mic input is sent as silence, so its own voice doesn't interrupt it.
- **To do first with real keys:** confirm the model names, run a session, run the three evals (then set
  `POINT_PROVIDER`, `POINT_PASSES` and `CLAUDE_POINT_MODEL` to what the pointing eval picks, and `CLAUDE_CHECK_MODEL`
  to Sonnet 5.5 if Haiku does worse on the check loop), and go through
  [`docs/real-phone-checklist.md`](real-phone-checklist.md).

## Cost, battery and limits

- **What a session costs** is estimated as it goes ([`public/cost.js`](../public/cost.js)): every model call's tokens by
  model, what ElevenLabs said (characters) and heard (seconds), and Gemini Live's tokens, priced from one file,
  [`public/lib/prices.js`](../public/lib/prices.js). It's shown in the `?debug=1` overlay (with the day's spending for
  the access code, from the server) and kept with each task in History. Gemini's prices depend on your plan: set them
  in that file (until then its share is left out and the estimate is marked "+").
- **A daily spending cap per access code** ([`src/spend.js`](../src/spend.js)): the server adds up what each code's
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
