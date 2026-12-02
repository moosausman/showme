# showme: the whole context

Everything someone (or a new AI session) needs to pick this project up cold: what it is, where it stands, how it's
built, where each thing lives, how to run and test it, what was learned the hard way, and what's still open. The
README is the public face and [docs/TECHNICAL.md](docs/TECHNICAL.md) is the deep dive. This file is the map between
them, plus the history and the decisions that aren't written down anywhere else.

Last updated 2 December 2026, after PR #7 was merged.

---

## 1. What it is, and why

showme is a phone-camera AI tutor, built as a web app. Point your phone at anything, ask out loud ("how do I connect
this laptop to the TV?"), and it talks back, draws on the live video, and checks your work:

- arrows and circles drawn by a pen, stuck to the real thing as the camera moves;
- a step card that moves on by itself when it sees you've done the step;
- illustrations drawn onto the scene by an AI artist;
- 3D models of how things work, built part by part in the scene;
- **X-ray**: say "x-ray" at a TV, a PS5 or a remote and see its insides through it, lined up on the real thing. Touch a
  part of the real thing and the X-ray tells you what's under your finger. Say "take it apart" and the insides come
  out of it in layers.

It's "Clicky for the physical world". Clicky (heyclicky.com, by Farza) points and draws on your computer's screen. On a
phone an app can't see other apps' screens, so the camera is the natural pair of eyes. showme was built for a
hackathon and as a pitch for a mobile role at Clicky. Its look (the pen, the pointer "buddy", the interface) is ported
from Max, the owner's other project (github.com/moosausman/max). A demo video is being recorded with the real app on a
real phone.

The owner's own goal for it: "insane, never seen before". Features are judged by whether they make someone watching
say "wait, what?".

---

## 2. Where it stands

- **Everything is in `main`.** Seven PRs from the working branch `claude/stoic-ramanujan-gmhius`, all merged with
  merge commits (PR #1 to #7, history in section 12).
- **Tests:** 188/188 unit (`npm test`) and 39/39 end-to-end (`npm run test:e2e`) on the last full run.
- **Not verified yet** (the tests can't prove these, see section 11): a real phone's camera, voice and speed; an X-ray
  of a real TV or PS5 (only the remote has had a real X-ray build); speed on older phones.
- **Before the demo:** run [docs/real-phone-checklist.md](docs/real-phone-checklist.md) on the phone.

---

## 3. How to run it

**No keys** (a scripted AI stands in):

```bash
npm install
```

```bash
npm run serve
```

Then open http://127.0.0.1:8787/?mock=live. The scripted demos (each a JSON file in `public/mock/`):

| Link (after `?mock=live&`) | What it shows |
|---|---|
| (nothing) | a scripted live session on your own camera |
| `demo=1` | the HDMI demo: a wrong port caught, the right one, "All done" |
| `script=mock/doodle-script.json` | doodles; draw with your finger |
| `script=mock/art-script.json` | the artist draws a dragon (canned) |
| `script=mock/panda-script.json` | a red panda, the real artist's drawing |
| `script=mock/tank-script.json` | a 3D tank built and walked through |
| `script=mock/model-script.json` | a jet engine cut open |
| `script=mock/guitar-script.json` | the real builder's electric guitar, in wood, chrome and copper |
| `script=mock/xray-script.json` | the remote X-rayed (double-tap: insides out) |
| `script=mock/pi-script.json` | "the SD card won't go in", shown on a Raspberry Pi |
| `scenario=stuck` | the plug in the wrong port twice, then shown how on a model |

The scripted demos aim at fixed spots from the test video. On a real camera they land wherever those spots are, so
for a real demo use the real AI.

**With the real AI:** copy `.dev.vars.example` to `.dev.vars` and fill in `ANTHROPIC_API_KEY` and `ACCESS_CODE` (and
optionally `ELEVENLABS_API_KEY` for a natural voice and hearing on any phone, `GEMINI_API_KEY` for Gemini Live and
sharper pointing). Run `npm run serve` and open http://127.0.0.1:8787/?code=YOUR_CODE. Add `&debug=1` for the overlay
with each turn's timings, checks and cost.

**On a phone** (the camera needs HTTPS): either a quick tunnel to the local server,

```bash
cloudflared tunnel --url http://localhost:8787
```

(use `http://127.0.0.1:8787` if it gives a 502), or deploy to Cloudflare Workers:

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

Then open the printed `https://showme.<subdomain>.workers.dev/?code=YOUR_CODE`. A quick tunnel's address changes every
restart and has no uptime guarantee: fine for practice, but deploy for the recording.

---

## 4. Architecture

```
phone (public/)  ──HTTPS──▶  Cloudflare Worker (src/)  ──▶  Claude / Gemini / ElevenLabs
   camera, tracker, pen,        access codes, rate limits,       (keys only ever on the server)
   3D renderer, hands            daily spend caps, prompts
```

- **The Worker** (`src/worker.js`) serves `public/` as static assets and runs `/api/*`. Every route needs the access
  code (`X-Access-Code`), is rate limited, and adds its cost to the code's daily spend (cap `DAILY_SPEND_CAP_USD`, $5 by
  default; `src/spend.js`).
- **The phone** (`public/`) is plain ES modules, no build step. Big dependencies are vendored at `npm install`
  (`scripts/vendor.mjs`: MediaPipe, perfect-freehand). three.js is a lazy-loaded bundle of only what's used
  (`scripts/three-entry.js`, built by `npm run three` into `public/vendor/three.min.js`, about 147 KB gzipped).
- **Pure shared logic** lives in `public/lib/` so it runs the same on the phone, the server and the unit tests.

### The routes

| Route | What it does | Code |
|---|---|---|
| `GET /api/session` | is the code good, what's available | `src/worker.js` |
| `POST /api/live-token` | a short-lived Gemini Live token, setup locked in | `src/worker.js` |
| `POST /api/ask` | snapshot mode: a photo and a question → steps and marks | `src/providers.js` |
| `POST /api/turn` | a Claude live turn, streamed: spoken words first, then the actions | `src/providers.js`, `src/saystream.js` |
| `POST /api/check` | is the open step done / wrong / not yet / can't see? | `src/providers.js` |
| `POST /api/say`, `/api/listen`, `/api/stt-token` | ElevenLabs voice, batch speech-to-text, realtime token | `src/voice.js` |
| `POST /api/point` | find one target precisely (a close-up second pass) | `src/providers.js` |
| `POST /api/draw` | the artist: an SVG illustration, streamed element by element | `src/artist.js` |
| `POST /api/build` | the builder: a 3D model, streamed part by part | `src/builder.js` |

### A model for each job (`src/models.js`; Settings on the phone can override)

| Job | Default | Notes |
|---|---|---|
| plan (everything you say, steps, marks) | Sonnet 5.5, low effort | |
| check (is the step done?) | Haiku 5.5, no thinking | every few seconds, plus a smarter second look when unsure |
| point (pointing again, the close-up) | Haiku 5.5 | Gemini instead when there's a key |
| snapshot, deep | Opus 5.5, high effort | |
| draw (the artist) | Opus 5.5, low effort, fast mode | Fable 5.2 can be picked in Settings |
| build (3D models and X-rays) | Opus 5.5, low effort, fast mode | Fable 5.2 can be picked |

Model names change: check them against the providers' current lists (`wrangler.toml`, `src/models.js`).

### Two live engines

- **Claude live** (the default): the phone records what you say (tap to talk, or hands-free with a voice detector),
  turns it into text (ElevenLabs realtime, batch, or the browser's), and posts a turn with the newest frame. Claude
  answers with `<say>…</say>` first (spoken at once by ElevenLabs while the rest streams) and then `<json>…</json>`
  with every action. `turnActions` in `src/providers.js` maps the JSON fields to the same actions Gemini's tools give.
  JSON fields: `say, steps, point, step_done, need_view, caution, clear_marks, notes, labels, sketch, model, xray, view`.
- **Gemini Live** (optional): two-way audio over a WebSocket, with 13 tools (`LIVE_TOOLS` in `src/prompts.js`):
  `set_steps, point_at, step_done, step_check, write, label, draw, build_model, xray, model_view, need_view, caution,
  clear_marks`.
- Every prompt is in `src/prompts.js`: the live system prompts, `MODEL_HELP` (when to build a model, guide, X-ray, or
  show it differently), `ART_SYSTEM` (the artist's brief), `BUILD_SYSTEM` (the builder's brief), the check prompts.
- The app tells the live model what happened with `[phone] …` notes (`[phone] built: …`, `[phone] stuck: …`,
  `[phone] tapped: …`, `[phone] hello: …`). The model acts on them and never mentions them.

---

## 5. Where each feature lives

| Feature | Phone | Shared logic | Server / prompt |
|---|---|---|---|
| Pointing (box + point, close-up second look, "Not there") | `pointing.js` | `lib/pointing.js`, `lib/norm.js` | `/api/point` |
| Marks that stick to the thing (homography tracker, floating anchors) | `tracker.js` | `lib/homography.js` | |
| Ink on the surface (turns and tilts with it) | `marks.js` | `lib/surface.js`, `lib/cover.js` | |
| Max's pen and handwriting, the buddy | `marks.js`, `buddy.js` | `lib/pen.js`, `lib/hand.js`, `lib/markshape.js` | |
| Checking your work (done / wrong / not yet / can't see) | `app.js` | `lib/verdict.js` | `/api/check` |
| Your hands (ink under your fingers, pointing, fingertip on target) | `hands.js`, `vision.js` | `lib/handshape.js`, `lib/finger.js` | |
| Outlines that hug the real thing (MediaPipe interactive segmenter) | `outline.js` | `lib/contour.js` | |
| Tap to talk, hands-free, speech | `talk.js`, `speech.js`, `audio.js` | `lib/vad.js` | `/api/listen`, `/api/stt-token`, `/api/say` |
| Doodles and drawing together | `fingerpad.js` | `lib/doodles.js`, `lib/svgpath.js` | |
| The artist's drawings (drawn in, come alive) | `artist.js`, `marks.js` | `lib/svgart.js`, `lib/art.js` | `/api/draw`, `ART_SYSTEM` |
| Labels everything | `marks.js` | `lib/labels.js` | |
| 3D models (build, walk-through, turn, tap, apart) | `model3d.js`, `builder.js` | `lib/model3d.js` | `/api/build`, `BUILD_SYSTEM` |
| Shown how when stuck (insert / press / turn on a model) | `app.js`, `model3d.js` | `lib/model3d.js` (`moveAt`) | `MODEL_HELP` |
| X-ray, touch, pull out | `model3d.js`, `app.js` (`feelXray`, `traceXray`) | `lib/model3d.js` | `xray` tool, `BUILD_SYSTEM` |
| Voice control of a model ("take it apart") | `model3d.js` (`view`) | | `model_view` tool / `view` field |
| AR mode (WebXR, Android) | `xr.js` | `lib/xrmath.js` | |
| History, share card, recorded clips | `history.js`, `sharecard.js`, `recorder.js` | `lib/markshape.js` | |
| Cost meter, settings | `cost.js`, `settings.js` | `lib/prices.js` | `src/spend.js` |
| Scripted demos (no keys) | `mock-live.js` | | `public/mock/` |

`public/app.js` wires it all together: the live loop, tool calls (`handleTool` → `runTool`, a `switch` over tool
names), the step card, captions, and the per-frame work (`seeHands`, `touchTarget`, `feelXray`).

---

## 6. The 3D models and X-ray, in detail

These were the most recent work and the main demo, so here's more than the README gives.

**The builder** writes JSON lines: a first line `{"model": name, "view": {"yaw", "pitch"}}`, then one part per line.
`PartStream` reads them as they stream (brace counting, so prose and fences are skipped) and `cleanPart` bounds each
part (at most 120 parts, 8 labels, 48 copies). Each part goes to the phone the moment its line is whole. A part is a
shape from a kit (`box, sphere, cylinder, cone, torus, capsule, lathe, extrude, tube, gear, text, group`) with place,
turn, size, parent, copies (`repeat`), a move (`spin, sway, pump, pulse, beat, orbit`, and for guides `insert, press,
turn`), a flow (dots along a tube), a numbered label with an `about`, and a `material`.

**Materials:** 13 words (`brushed metal, chrome, brass, copper, pcb, rubber, plastic, glass, mesh, wood, fabric, screen,
carbon`), matched roughly ("anodised aluminium" → brushed metal). Each gives a colour and finish the part's own
`color`/`metal`/`rough` override, and a surface painted once on a canvas on the phone (`texture()` in `model3d.js`):
brushed streaks (also as a roughness map), circuit tracks with vias and pads, grille holes cut by alpha, wood grain,
fabric weave, carbon twill, a rubber/plastic bump, a screen's glow. Glass defaults to opacity 0.25. `text` parts are
printed markings ("HDMI", "200°C"), a plane drawn just in front of its face.

**The renderer** (`public/model3d.js`, class `Models3D`): parts fly in drawn as white ink on paper, then their colour
washes in; a back-face ink outline that "boils" 8 times a second; a studio light and soft shadow. The camera fits every
part's corners at rest (never mid-flight). A lathe cut open is swept so its gap faces the viewer (`cutFacing`). Labels
are handwritten pills beside or above and below the model (`layoutLabels` in `lib/model3d.js`). They keep their spots
frame to frame, but are laid out afresh when a line has come to run under another label. Walk-through: each part
lights up pink as it's named (the caption's words matched to the labels' own words, `lastNamed`) while the rest goes
pale, and the model turns up to 35° to show it head on (`FOCUS`). Drag to turn, pinch, tap (says the part's `about`),
double-tap to pull apart, or say it (`view()`: apart, together, turn, spin, zoom).

**X-ray:** the live model calls `xray` with the thing and its box. The phone traces the thing's real outline with the
segmenter (a rounded rectangle if it can't) and sends the builder the photo and the box. The builder builds the
casing first (`"casing": true`, matching the outside from the photo's angle), then the insides. On the phone:
- The casing's hull is fitted to the thing's box on screen, so the insides line up (the remote: within 3 px).
- The view darkens inside the outline with a grid and glowing edge (`#xray` canvas, under the 3D canvas).
- A scan beam reveals parts as it passes, with a white flash, drawn as additive fresnel "glass" (`xrayMaterial`).
- The 3D canvas is CSS-clipped to the outline.
- Sounds: a sweep per beam pass, and a rising pentatonic blip per part found (`audio.js` `scan`, `blip`).

**Touch the real thing** (`feel()` in `model3d.js`, `feelXray()` in `app.js`): while an X-ray is up, hand tracking
keeps running. The index fingertip is raycast into the X-ray (revealed insides only, never the casing). The part
under it lights up, the flows surge (`SURGE_MS`), and anything with `glow` blinks like an IR LED. Held 0.55 s, it's
said what it is. The real hand is painted back in front from the camera's own pixels, inside the hand's shape, on a
canvas above the 3D one (`drawHandOver`, `#xray-hand`). Verified with the real MediaPipe landmarker on a real hand photo
composited onto the test video.

**Pull its insides out:** a double-tap, or "take it apart", lifts the X-ray's square up and makes it 1.7× bigger
(`LIFT`). It turns to a three-quarter view, drops the clip, and comes apart in layers along its slimmest axis, the
casing lifted off like a lid (`layerOut`, `LAYERS`). Drag to turn. Double-tap again and it flies back, lined up.

**Guide mode:** two wrong verdicts on the same step send `[phone] stuck`. The live model builds the thing with `show`
and `target`. The target glows yellow, the moving part repeats `insert`, `press` or `turn`, and the buddy points at it.

---

## 7. Testing

```bash
npm test
```

188 unit tests (`test/unit/*.test.js`, `node:test`): the pure libs, the prompts, the Worker's routes with stand-in
providers, the builder and artist streams, `turnActions`, materials, label layout.

```bash
node test/make-video.mjs && node test/e2e.mjs
```

39 end-to-end tests (Playwright, Chromium at iPhone size, `--use-fake-device-for-media-stream`). `test/make-video.mjs`
generates a 12 s video of a desk, a laptop's side and a TV remote, panning, zooming and tilting, with each frame's
number as a barcode. `test/videos/truth.json` says where the HDMI port and the remote's buttons are in each frame, so
stand-in models can point at the truth and the tests can measure the marks. Run one test with
`node test/e2e.mjs --only "X-ray:"` (a substring of its name). Screenshots and `report.json` go to `test/out/`.

- `test/serve.mjs --fake-providers` stands in for every AI: a canned answer, a fake Live token, the canned dragon for
  the artist, the canned tank or jet engine for the builder.
- `?hands=fake` takes hands from `window.__showmeFakeHands(video)` in the page (the e2e tests define it).
- The X-ray test makes its own still video, `test/videos/still40.y4m` (frame 40, the remote whole in view).
- Generated videos (`test/videos/*.y4m`, `*.json`) are gitignored.

**Things that make tests flaky, and the fixes in place:**
- Headless Chromium renders WebGL in software. A frame takes 230–300 ms at the phone's size, about 30% more with
  textured materials.
- Playwright's `waitForFunction` polls once per animation frame by default, so a short timeout can expire before the
  first check. Use `polling: 100` or a longer timeout.
- Taps are timed by the event's `timeStamp`, not when the page handles them, and can land on a label where it was shown
  a frame ago (`onLabel`).
- Don't run other browsers while the suite runs: the timing-sensitive check tests fail under load.

**Evals with real keys** (paid): `test/eval-checks.mjs`, `test/eval-pointing.mjs`, `test/bench-latency.mjs`.

---

## 8. Decisions and lessons (why things are the way they are)

- **The cover mapping** (`lib/cover.js`): the video fills the screen with `object-fit: cover`. Every overlay goes
  through `toScreen` / `toImage`. Getting this wrong is the commonest camera-overlay bug.
- **Models measured at rest:** measuring parts while their parents were mid-flight made models far too small.
- **Cut-open casings face the viewer automatically:** the real builder turned an air fryer's and a heart's openings
  away, hiding everything. The e2e test fails without `cutFacing`.
- **Floating anchors:** a model sits in clear space, not on a thing. When tracking breaks it holds its screen place
  instead of vanishing (it once stayed hidden forever after a stall).
- **Labels:** memory and hysteresis stop them jumping (they used to jump up to 45 px a frame). A fresh layout is used
  when the kept one is muddled (an unplaceable label, or a line under a label).
- **A tapped part stays lit** while its description is said, even when that names other parts (`md.pinned`).
- **Drawings have no white "sticker" outline.** It was built, and the owner disliked it, so it was removed. Don't
  bring it back. The cel-shading brief (shadow, highlight, rim light, glints) stayed.
- **No model IDs in commits, PRs or code comments.** Keys never in the repo (`.dev.vars` is gitignored; secrets go
  through `wrangler secret put`).
- **Real-builder costs:** a model or X-ray is about $0.09–0.16 (3–5k output tokens, 4–10 s, first part in about 1 s).
  A drawing is about $0.14 (about 10 s).
- **Fast mode** (the `speed: "fast"` request option) is used for the artist and the builder: about 2.5× the tokens a
  second, twice the price, with a fallback to the usual speed when the account can't use it.

---

## 9. Conventions

- **Code comments** are plain English sentences, often with a parenthetical aside: `// (a lathe cut open: its gap
  faces the viewer)`. Function docs say what something is, then `→` what it returns.
- **Test names** are sentences describing what the user sees.
- **Commits:** a subject saying what the user gets ("X-ray you can touch: put a finger on the real thing, pull its
  insides out"), and a body of short bullets.
- **Branch and PRs:** work happens on `claude/stoic-ramanujan-gmhius`, merged into `main` by PR with a merge commit.
- **The README** reads like a published app's page: a feature table with screenshots (`docs/screenshots/`), "Try it in a
  minute", "Run it for real".
- **Writing style for anything user-facing:** short, concrete, no jargon. Say what it does, not how clever it is.

---

## 10. Costs, limits, privacy

- Each access code has a daily spending cap (`DAILY_SPEND_CAP_USD`, $5). Each route is rate limited per client per 10
  minutes (`LIMITS` in `src/worker.js`: 240 turns, 400 checks, 40 drawings, 40 models, and so on). Live sessions are
  capped at 5 minutes (`LIVE_SESSION_MINUTES`).
- Prices for the cost meter are in `public/lib/prices.js`.
- Nothing is kept on a server. Frames and voice go to the AI only while a session is on. Hand tracking and outlines run
  on the phone. History stays in the phone's own storage (IndexedDB).
- An Anthropic key was pasted into a chat during development. It should be rotated. It is not in the repo or its
  history.

---

## 11. Open items and ideas

**To verify on a real phone (the demo depends on these):**
- Voice in and out, the live loop's latency, and the X-ray on a real TV and a real PS5 (do the real builder's layers and
  casing fit look right on a big flat thing?).
- Touch with a real hand on a real device, in real light.
- Frame rate on an older phone with hand tracking, the segmenter, three.js and the tracker all running during an X-ray.
- The home-screen app, not just the browser tab.

**Suggested demo order:**
1. The hello (it labels what it sees and suggests "x-ray").
2. "X-ray this" at a remote, TV or PS5.
3. Touch a button on the real thing.
4. "Take it apart", drag to turn, "put it back".
5. "How does an electric guitar make its sound?"
6. "Draw a red panda on the wall."
7. The stuck flow (the wrong port twice).

**Ideas not built yet:**
- An X-ray that turns with the real thing as you walk round it (using the tracker's homography for the view angle).
- A "ghost hand" that shows a manual action on the real thing.
- Diagnosis ("why is it noisy?" → X-ray with the culprit glowing).
- A dimension or "blueprint" style for models.

---

## 12. History

| PR | What it added |
|---|---|
| (before PRs) | The base app in parts 0–9: checking your work, push to talk, speed (speak first, streaming, a model per job), better pointing, Max's pen, the screen, cost/battery limits, tests, demo mode, the tracker, doodles. Earlier: live mode on Claude with ElevenLabs, AR mode, history, share card, clips |
| #1 | Ink on the surface, your hands, outlines, hands-free, and Max's look |
| #2 | A README like a published app's |
| #3 | It sees you've done the step: a look when your hand leaves, a before picture, a second opinion |
| #4 | Loose ends: clips show the ink under your hand, nothing hangs, a switch for hands |
| #5 | The artist draws anything you ask, labels everything, tap to talk, speech that never gets stuck |
| #6 | Drawings that stay put, step checks that see what happened, an eraser |
| #7 | 3D models (tank, jet engine, real builds), shown how when stuck, X-ray (touch, pull out, voice), real materials and markings, cel-shaded drawings |

Docs: [README.md](README.md) (the public page), [docs/TECHNICAL.md](docs/TECHNICAL.md) (every subsystem in depth,
the latest test numbers), [docs/real-phone-checklist.md](docs/real-phone-checklist.md) (what to try on a real phone),
[docs/build-plan.md](docs/build-plan.md) (the original plan, historical).
