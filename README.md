<p align="center">
  <img src="docs/media/logo.svg" width="104" alt="showme logo: a pink pointer">
</p>

<h1 align="center">showme</h1>

<p align="center">
  <b>Point your phone at anything and ask out loud.<br>It talks back, draws on the live video, and checks your work.</b>
</p>

<p align="center">
  <img alt="Web app, no install" src="https://img.shields.io/badge/web%20app-no%20install-F2709C?style=flat-square">
  <img alt="Claude" src="https://img.shields.io/badge/AI-Claude-B07CFF?style=flat-square">
  <img alt="Gemini Live" src="https://img.shields.io/badge/optional-Gemini%20Live-7c8cff?style=flat-square">
  <img alt="MediaPipe on device" src="https://img.shields.io/badge/on%20device-MediaPipe-6fd19a?style=flat-square">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?style=flat-square">
  <img alt="Tests" src="https://img.shields.io/badge/tests-124%20unit%20%C2%B7%2025%20end--to--end-6fd19a?style=flat-square">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Try it</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#run-it-for-real">Run it for real</a> ·
  <a href="docs/TECHNICAL.md">Technical deep dive</a>
</p>

<p align="center">
  <img src="docs/media/demo.gif" width="300" alt="showme drawing an arrow on an HDMI port and circling a remote in hand-drawn ink, catching a wrong port, then saying Nice! and moving on">
  <br>
  <sub>Recorded in showme's scripted mode, with a fake camera and a stand-in model, so it runs with no API keys.</sub>
</p>

---

## The idea

*"How do I connect my laptop to the TV?"*

Help for real-world things is usually a video you keep pausing, or a chatbot describing a button you can't find.
showme is more like a friend standing next to you. It looks through your phone's camera, answers out loud, and draws
right on the live video: an arrow on the exact port, a loop round the right button, a note in handwriting. The marks
stay on the thing as you move. Then it **watches you do it**. Plug into the wrong port and it tells you exactly what's
off (*"that's HDMI 2; HDMI 1 is just to its left"*). Get it right and it says *"Nice!"* and moves on by itself.

It's a web app, so it opens from a link with no App Store.

> showme was inspired by [Clicky](https://heyclicky.com), the AI buddy that points at things on your screen. A phone
> can't see your other apps, but it has a camera, so showme brings that pointing to the physical world.

## What it does

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/draw-1-pen-notes-sketch.png" alt="Hand-drawn arrows and labels on a laptop's HDMI port and a TV remote">
      <h3>Draws on the real thing</h3>
      Arrows, loops and notes in hand-drawn ink, written a stroke and a letter at a time by a little pointer.
      They stick to the object as you move, and turn and tilt with its surface. Look away and back: they're still
      there, exactly where they were.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/artist-dragon.png" alt="A full-colour dragon breathing fire, drawn onto the scene by the pointer">
      <h3>Draws anything you ask</h3>
      "Draw a dragon on the wall." An AI artist draws a finished, full-colour illustration of anything you ask for.
      The pointer draws it in stroke by stroke and colours each shape in. Then it comes alive: wings sway, fire
      flickers. It stays on the wall.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/check-wrong.png" alt="The step card turns coral: Not quite, that's the USB-C port">
      <h3>Checks your work</h3>
      Every step has a "done when". showme watches, and when you've done it it says "Nice!" and moves on.
      When something's off it says exactly what, and points at the right thing again.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/hands-real.png" alt="Ink going behind a real hand and finger">
      <h3>Goes under your fingers</h3>
      Hand tracking runs on the phone, so your hand passes over the ink as it would over real ink drawn
      on the thing. If ink is drawn round something, it follows that thing's real outline.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/hands-3-pointing.png" alt="A cyan ring where a finger points, on a remote's button">
      <h3>Point with your finger</h3>
      Ask "this one?" while pointing: a ring marks the spot, and the AI knows what "this" means. Put your fingertip
      on the right thing and it lights up before you press it.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/handsfree-1-armed.png" alt="Hands-free mode: Just talk">
      <h3>Hands-free</h3>
      Your hands are on the task, so prop the phone up and just talk. It hears when you start and stop, ignores
      clicks and coughs, and lets you talk over it.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/labels.png" alt="Every port on a laptop named at once in handwriting, each with a thin line to it">
      <h3>Labels everything</h3>
      "What are all these ports?" Every one gets named at once, in handwriting, one after another. The labels are laid
      out together so none sits on another, and each has a line to its own port.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/hello.png" alt="The ports and a remote's button named in handwriting: Hi! I can see your laptop's ports and a TV remote.">
      <h3>Says hi first</h3>
      The first time you open it, before you've asked anything, the pointer says hi and names a few of the things it
      can see, so you know it understands what's in front of you.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/ar-pinned.png" alt="AR mode: a mark pinned on a red button">
      <h3>Real 3D on Android</h3>
      With WebXR, marks are pinned on real surfaces in 3D, so they stay put as you walk around.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/model3d-tank.png" alt="A 3D tank on the desk with numbered labels: armour, engine, drive sprocket, tracks, road wheels, turret, main gun">
      <h3>Builds a 3D model of anything</h3>
      "How does a tank work?" A 3D model of it is built in the scene while you watch, each part flying into place the
      moment the AI writes it. Everything that moves in the real one moves: the wheels turn, the tracks run round,
      the turret swings. The parts that matter are numbered.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/model3d-xray.png" alt="The tank's turret lit up pink while the rest of the tank turns into a pale see-through ghost">
      <h3>Walks you through it</h3>
      Then showme explains it, and each part lights up as it's named while the rest goes see-through, like an
      X-ray, so you can see a part even when it's inside.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/model3d-apart.png" alt="The tank pulled apart: turret lifted off, engine out of its bay, tracks pulled away">
      <h3>Turn it, tap it, take it apart</h3>
      Drag to turn it round, pinch to zoom, tap any part to hear what it does, and double-tap to pull it apart and
      see how it fits together. Or just say it: "take it apart", "turn it round", "spin it". It stays where it was
      built as you move the phone.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/builder-heart.png" alt="A heart cut open: the blue right atrium and ventricle, the red left side, the valves and the aorta, labelled">
      <h3>A heart, cut open</h3>
      Built by the real builder in 8 seconds, the first part on screen in one: the four chambers, the valves and the
      great vessels, with blood flowing through.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/builder-air-fryer.png" alt="An air fryer cut open: the motor, fan, glowing heating coil, fries in the basket and hot air going round them">
      <h3>An air fryer</h3>
      The motor and fan at the top, the glowing heating coil, the fries in the basket, and the hot air going round
      them.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/builder-watch.png" alt="A watch movement: the blue mainspring, the gold gear train, the escape wheel, the red pallet fork and the balance wheel">
      <h3>A watch's movement</h3>
      Asked for a wristwatch, it builds the movement big enough to see: the mainspring, the gears, the escapement and
      the balance wheel ticking. About 12 cents a model.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/guide-stuck.png" alt="Not quite, still the USB-C port: a 3D model of the laptop's side shows the HDMI plug going into the glowing HDMI port, and the real port is pointed at">
      <h3>Shows you how when you're stuck</h3>
      Get the same step wrong twice and it stops repeating itself. It builds the thing in front of you with the part
      you need glowing and the move shown on it, over and over (the plug going in), then points at the same part on
      your real one.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/guide-pi.png" alt="A Raspberry Pi from below, its microSD slot glowing and the card sliding in: Contacts facing the board, slide it straight in">
      <h3>"The SD card won't go in"</h3>
      A Raspberry Pi from underneath, the slot glowing and the card sliding in, contacts facing the board, until it
      clicks. Built by the real builder in under five seconds.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/model3d-drawn-in.png" alt="An air fryer being built: a heating coil arriving as a white ink drawing before its colour washes in">
      <h3>Drawn in by the pen</h3>
      Not a stock 3D render: every part arrives as an ink drawing on paper and its colour washes in. The ink is
      hand-drawn and lives, cut-open casings show solid walls like a textbook cutaway, and showme's pointer flies to
      each part as it's explained.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/xray-remote.png" alt="A TV remote seen through: its circuit board, keypad and batteries glowing cyan inside its traced outline, labelled">
      <h3>X-ray anything</h3>
      Point at a TV, a PS5 or a remote and say "x-ray". A scan beam sweeps across it, and its insides light up as
      the beam passes, lined up on the real thing: the board, the chips, the batteries, the fans. The outline is
      traced round the real device, not drawn as a box.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/xray-touch.png" alt="A real finger on a remote's power button: the X-ray shows the button lit pink under the finger, the signal running along the board, and says: Power button: Pressing it tells the chip to send the on/off code">
      <h3>Touch the real thing</h3>
      Put your finger on the real remote and the X-ray answers: the part under your finger lights up, the signal
      runs through the board to the infrared LED, which blinks, and it tells you what it is. Your finger stays in
      front of the insides. Here the hand tracking runs on a real hand.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/xray-pulled-out.png" alt="The remote's insides lifted out of it into the air, apart in layers: the casing lifted off like a lid, the board and keypad, the batteries below">
      <h3>Pull its insides out</h3>
      Double-tap, or say "take it apart", and the insides lift out of the real thing and come apart in layers like
      an exploded drawing, the casing lifted off like a lid. Turn them round with a finger, then double-tap and
      they fly back in, lined up again.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/builder-guitar.png" alt="An electric guitar: a red wooden body with its grain, a maple neck, chrome frets, strings and bridge, copper pickup coils, labelled">
      <h3>Made of real stuff</h3>
      Each part says what it's made of in one word and gets that surface: brushed metal, chrome, brass, copper, a
      circuit board with its traces, rubber, wood grain, glass, a grille you can see through, a glowing screen.
      Printed markings too ("HDMI", "5V"). This guitar took the real builder 9 seconds.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/model3d-focus.png" alt="The tank turned to show its road wheels, lit pink as they're named, the rest of it pale">
      <h3>The walk-through, filmed</h3>
      As each part's named, the model turns to show it head on while it lights up, like a camera moving round it,
      and settles back when the talk moves on. X-rays have a sound too: a sweep as the beam passes, a blip for each
      part it finds.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/artist-panda.png" alt="A cel-shaded red panda holding a steaming mug of cocoa, drawn on a TV">
      <h3>Drawn like an illustrator</h3>
      Drawings are cel-shaded: a shadow and a highlight on every form, a glint in each eye, and the soft things
      (steam, fire, a glow) see-through. This red panda took the real artist 10 seconds.
    </td>
  </tr>
</table>

**And also:**

- **Speaks first, fast.** Its spoken answer starts streaming while the AI is still working out the steps.
- **Screens too.** Point it at a TV's menu, a car's dashboard, a printer's panel or someone else's laptop, and it
  points at the menu items through the camera, one step per screen, and checks the screen changed. Clicky for every
  screen Clicky can't run on.
- **A pointer with a life.** It hops when you get it right, shakes its head at "not quite", looks at your fingertip,
  and trails your finger when you draw.
- **Two AI engines.** Claude by default, with a model for each job. Gemini Live is optional and gives instant
  two-way voice.
- **Snapshot mode.** One photo and one answer, as a fallback.
- **History and sharing.** Past tasks with a "do it again" button, a share card, and a recorded clip of the session
  with both voices.
- **Languages.** 19 of them, plus "same as this phone".
- **Safety first.** Risky tasks (mains power, gas, a running engine) get a spoken caution before anything else.
- **Max's look.** The pen, the pointer and the interface are ported from [Max](https://github.com/moosausman/max).

## Try it in a minute

No API keys needed. A scripted model stands in for the AI.

```bash
git clone https://github.com/moosausman/showme && cd showme
npm install
npm run serve
```

Then open one of these:

| Open | What you'll see |
|---|---|
| <http://127.0.0.1:8787/?mock=live> | A scripted live session on your own camera |
| <http://127.0.0.1:8787/?mock=live&demo=1> | The HDMI demo: a wrong port caught, then the right one, then "All done" |
| <http://127.0.0.1:8787/?mock=live&script=mock/doodle-script.json> | Asked to, the AI doodles on things. Draw with your finger, or tap a drawing to ask about it |
| <http://127.0.0.1:8787/?mock=live&script=mock/art-script.json> | "Draw a dragon on the wall": the artist's drawing, drawn in stroke by stroke (a canned one: with keys, it draws whatever you ask) |
| <http://127.0.0.1:8787/?mock=live&script=mock/panda-script.json> | A red panda with a mug of cocoa, the real artist's drawing, cel-shaded |
| <http://127.0.0.1:8787/?mock=live&script=mock/tank-script.json> | "How does a tank work?": a 3D tank built in the scene, then walked through part by part. Drag it, tap a part, double-tap to take it apart (a canned model: with keys, it builds whatever you ask) |
| <http://127.0.0.1:8787/?mock=live&script=mock/model-script.json> | The same with a jet engine, cut open: the fan spins and the air flows through it |
| <http://127.0.0.1:8787/?mock=live&script=mock/guitar-script.json> | "How does an electric guitar make its sound?": the real builder's guitar, in wood, chrome and copper |
| <http://127.0.0.1:8787/?mock=live&script=mock/xray-script.json> | "X-ray": the TV remote on the desk seen through, its board, keypad and batteries lined up on it (the real builder's X-ray). Double-tap it to pull its insides out |
| <http://127.0.0.1:8787/?mock=live&script=mock/pi-script.json> | "The SD card won't go in": a Raspberry Pi built from below, its slot glowing, the card sliding in (the real builder's model) |
| <http://127.0.0.1:8787/?mock=live&scenario=stuck> | The HDMI plug in the wrong port twice: shown how on a model of the laptop's side, then pointed at on the real one |
| <http://127.0.0.1:8787/?mock=1> | Snapshot mode with a canned answer |

Phones only allow the camera over HTTPS (or on localhost). To try it on your phone, deploy it (below) or use a
tunnel such as `cloudflared tunnel --url http://localhost:8787`.

## How it works

```mermaid
flowchart LR
  A["Phone camera<br/>and mic"] --> B["On the phone<br/>tracker · hand tracking · outlines"]
  B -- "the newest frame<br/>and what you said" --> C["Cloudflare Worker<br/>keys stay here"]
  C --> D["Claude<br/>plans · points · checks each step"]
  C --> E["ElevenLabs<br/>voice and ears"]
  C -. optional .-> F["Gemini Live"]
  C -- "draw me…" --> H["The artist<br/>Opus 5.5 · an SVG, streamed"]
  C -- "how does it work?" --> I["The builder<br/>Opus 5.5 · a 3D model, streamed"]
  D -- "words first, then<br/>steps and marks" --> G["Max's pen draws on the<br/>live video, stuck to the thing"]
  H -- "each shape<br/>as it's written" --> G
  I -- "each part<br/>as it's written" --> J["three.js builds it<br/>in the scene"]
```

1. **You ask**: tap the mic, say it, tap again (or hands-free). What you said and the newest camera frame go to Claude
   through the Worker, which keeps the API keys off the phone.
2. **Claude talks first.** Its words stream back as speech while it's still writing the steps, and each mark comes
   with a box round the target and a point on the exact spot.
3. **The marks land where the thing is now.** The phone tracks the scene every frame (optical flow and a homography).
   It knows which frame Claude was looking at, so it carries Claude's coordinates from that frame to now, even
   though the phone has moved in the second it took. From then on, the marks follow the thing.
4. **The pen draws them by hand,** through the surface's turn and tilt, and under your fingers. A small target gets a
   close-up second look, so the arrow lands on the port and not next to it.
5. **It watches you do the step, all the time, even while it's talking.** The moment your hand leaves the target (or
   something there changes and settles), a wide close-up and the whole frame go to a fast checking model, with a
   "before" picture of the target from the moment the step began, so it judges the change (a basket flush with the
   fryer, then a gap). The answer is done, wrong, not yet, or can't see. A quick "not yet" or an unsure "done" right
   after you did something gets a second look from a smarter model at once, a mistake is only said out loud when
   that second look agrees, and it never says done while your hand covers the target. Done while it's still saying
   the step? It stops and says "nice".

The full story, with every file and every number, is in **[docs/TECHNICAL.md](docs/TECHNICAL.md)**.

### Under the hood

- **Sticky marks:** FAST corners, pyramidal Lucas-Kanade optical flow (each point's search started where the last
  frame's motion says it'll be) and a RANSAC homography refitted on all its inliers, every frame
  ([jsfeat](https://github.com/inspirit/jsfeat)). The homographies are chained, so any frame from the last ~8 s maps
  to now. The tracker remembers views of the scene (ORB keyframes); when a quick move breaks tracking, the marks hide
  instead of floating over the wrong place, and a keyframe match puts them back exactly where they were.
- **Ink on the surface:** the Jacobian of that homography at each mark, split into turn and stretch. The turn is
  followed in full; the tilt is softened and capped so a mark never becomes a sliver.
- **Hands:** the [MediaPipe](https://ai.google.dev/edge/mediapipe) hand landmarker runs on the phone's GPU. Each hand
  becomes an SVG mask over the ink. A pointing finger is told apart from an open hand, a V and a thumbs-up.
- **Outlines:** MediaPipe's interactive segmenter looks at a close-up 3.5 times the size of the target. The edge is
  traced (flood fill, a Moore-neighbour boundary, then simplified and smoothed) and drawn as a hand-drawn loop.
  Anything unbelievable is thrown away.
- **Hands-free:** a voice detector that learns the room's noise, keeps the half second before it noticed you, and
  has to be beaten by a lot while showme itself is speaking.
- **The artist:** a drawing gets its own call to Opus 5.5 (low effort, fast mode) with an illustrator's brief, or to
  Claude Fable 5.2, the biggest model, if you pick it in Settings. Its SVG is read tag by tag as it streams, and
  each shape goes to the phone the moment it's whole. The pen draws the outline in the shape's own colour and width,
  then colours it in, and speeds up if it falls behind. An eraser at the top clears the drawings when you're done.
- **3D models:** a model gets its own call to Opus 5.5 (low effort, fast mode), or Fable 5.2 if you pick it. It
  writes the model as JSON lines, one part per line, from a small kit of shapes: boxes, spheres, cylinders, lathes
  (turned shapes), extrusions, tubes and gears, with how each part moves, what flows through it, and numbered labels
  that say what each part does. Each part is read the moment its line is whole and flies into place in
  [three.js](https://threejs.org) on the phone, in a canvas laid over the video and anchored to the scene by the
  same tracker as the ink. It's framed tightly by its parts' own corners (and how far its moving parts swing), and its
  labels go beside it, or above and below it when there's no room, with no line under another label. A casing
  cut open is turned so its open side faces you, so you always see in. With a real key, ten builds (a heart, a V8,
  a toilet cistern, a door lock, a bicycle's gears, the inner planets, an air fryer, a wind turbine twice, a watch): the
  first part on screen in about a second, the whole model in 7 to 9.5 s, about 12 cents each. Stuck on a step (two
  wrong tries), it builds the thing to show how: the part to act on glowing, the plug, card, button or key moving as
  it should, then the same part pointed at on the real one. In showme's own hand: parts drawn in ink on paper, then
  coloured in; the ink hand-drawn, a little uneven and alive; and the pointer at each part as it's explained.
- **A model for each job:** Claude Sonnet plans and talks, Haiku checks steps and points again, and Opus handles
  snapshot answers and a "deep mode".

## Run it for real

**1. Add your keys.** Copy `.dev.vars.example` to `.dev.vars` and fill it in:

```
ANTHROPIC_API_KEY=sk-ant-...    # Claude: planning, pointing and checking
ELEVENLABS_API_KEY=...          # optional: a natural voice, and hearing you on any phone
GEMINI_API_KEY=                 # optional: Gemini Live as the other engine, and sharper pointing
ACCESS_CODE=pick-a-code         # who's allowed in (several, comma-separated, each with its own daily cap)
```

**2. Run it locally** with `npm run serve`, then open <http://127.0.0.1:8787/?code=pick-a-code>.

**3. Deploy it to Cloudflare Workers:**

```bash
npx wrangler login
```

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
npx wrangler secret put ACCESS_CODE
```

```bash
npx wrangler deploy
```

That prints `https://showme.<your-subdomain>.workers.dev`. Open it on your phone with `?code=<your access code>`
(the code is remembered and dropped from the address bar), and add it to your home screen. Set `ELEVENLABS_API_KEY`
and `GEMINI_API_KEY` the same way if you use them. Model names live in `wrangler.toml` and `src/models.js`, so check
them against the providers' current lists.

Before a demo, run through the [real-phone checklist](docs/real-phone-checklist.md).

## Privacy, cost and limits

- **Your keys never reach the phone.** The Worker checks the access code (in constant time), rate-limits each route,
  and hands out one-use tokens locked to showme's own session.
- **Nothing is kept on a server.** The picture and your voice go to the AI only while a session is on. Hand tracking
  and outlines run on the phone. Your history stays in the phone's own storage.
- **A daily spending cap** per access code ($5 by default), and a live cost estimate in the `?debug=1` overlay.
- **Easy on the battery.** Sessions are capped at 5 minutes. Frames and checks rest when nothing's happening, and
  the camera stops when the app goes to the background.

## Built with

| | |
|---|---|
| **App** | Plain JavaScript, no framework: SVG ink, Web Audio, `getUserMedia`, WebXR; three.js for the 3D models |
| **Vision on the phone** | jsfeat (optical flow), MediaPipe Tasks (hand landmarker, interactive segmenter) |
| **Ink** | [perfect-freehand](https://github.com/steveruizok/perfect-freehand) and Max's hand, pen and pointer |
| **AI** | Claude through the Anthropic SDK (streaming, structured output, prompt caching); Gemini Live; ElevenLabs |
| **Server** | Cloudflare Workers: static assets and the API, access codes, rate limits, a daily spending cap |
| **Tests** | `node:test` (188 unit tests); Playwright with Chromium's fake camera and mic (39 end-to-end tests) |

## Testing

```bash
npm test
```

```bash
node test/make-video.mjs && node test/e2e.mjs
```

The end-to-end tests run at iPhone size on a generated video of a desk, a laptop and a TV remote. Every frame carries
its number as a barcode, so the tests know exactly where the port is and can measure the marks. On that moving camera,
marks stay within about 1.6% of the screen width of their target (the median), and turn with the camera to within
a fraction of a degree. The tests also cover hands, outlines, hands-free, the checks, recording, sharing and settings.

**Honest status:** everything above has been verified in headless Chromium, including the real MediaPipe models on
real photos. It hasn't yet been run with real API keys on a real phone. That's what the
[real-phone checklist](docs/real-phone-checklist.md) and the paid evals are for (see
[Testing](docs/TECHNICAL.md#testing)).

## What's next

- **Real phones, real keys:** run the evals for pointing, checks and speed, and tune each job's model to what they show.
- **Glasses:** the step card and the voice on display glasses (Meta Ray-Ban Display, Even Realities G2), with the
  phone in your pocket.
- **iPhone 3D:** a native ARKit app, for marks pinned in 3D on iPhone too (Safari has no WebXR AR).

## Project layout

```
public/    the web app: app.js (the state machine), marks.js (the ink), tracker.js, hands.js, outline.js,
           model3d.js (the 3D models), claude-live.js and live.js (the two engines), recorder.js, sharecard.js,
           lib/ (pure code, unit tested)
src/       the Cloudflare Worker: routes, access codes, rate limits, providers, prompts, voice, the spending cap,
           the artist and the builder
test/      unit tests, Playwright end-to-end tests, the fake-camera video maker, the evals
docs/      the technical deep dive, the real-phone checklist, the original build plan, screenshots
scripts/   vendor.mjs: copies MediaPipe into public/vendor/ on npm install; three-bundle.mjs: builds the small three.js
           bundle in public/vendor/ (npm run three)
```

Picking the project up? [CONTEXT.md](CONTEXT.md) has the whole context in one file: where it stands, the
architecture, where each feature lives, how to run and test it, the decisions behind it, and what's still open.

## Credits

- **Inspiration:** [Clicky](https://heyclicky.com), the AI buddy that lives by your cursor and points at things.
- **Max's pen, hand, pointer and look,** ported from [moosausman/max](https://github.com/moosausman/max).
- **Open source:** [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache 2.0),
  [jsfeat](https://github.com/inspirit/jsfeat) (MIT),
  [perfect-freehand](https://github.com/steveruizok/perfect-freehand) (MIT), and the fonts Patrick Hand and
  Excalifont (SIL Open Font License).
