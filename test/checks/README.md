# Check-loop eval: what to record

The check must say **done**, **wrong**, **not yet** or **can't see**, and must never say "done" when it isn't. This
folder holds the photos and clips that prove it. `labels.example.json` already describes everything below, so
record with exactly these names, then copy it to `labels.json`.

## Photos (24): 3 tasks × 4 states × 2 shots

Hold the phone the way you would while doing the task: portrait, 30–50 cm away, the target in the middle third of the
frame. Take the two shots of each state from slightly different angles or lighting.

| task | `done-1.jpg`, `done-2.jpg` | `wrong-1.jpg`, `wrong-2.jpg` | `not_yet-1.jpg`, `not_yet-2.jpg` | `cant_see-1.jpg`, `cant_see-2.jpg` |
|---|---|---|---|---|
| `batteries/`: two AA batteries into a TV remote | both in, the right way round | one battery in backwards | (1) empty compartment, batteries beside it; (2) one battery in, the other in your hand | (1) your thumb over the compartment; (2) the remote half out of the frame |
| `hdmi/`: HDMI cable into **HDMI 1** on a TV | plugged fully into HDMI 1 | plugged into HDMI 2 (or another port) | (1) the plug held 2 cm from HDMI 1, **not in**; (2) the plug **half in**, at a slight angle | (1) your hand covering the ports; (2) the ports out of the frame or badly blurred |
| `switch/`: the **right-hand** switch on a power strip or a double light switch | right-hand switch on | the left-hand switch on instead (right one off) | both off | (1) a finger over the switches; (2) the switches in shadow, out of focus |

The not-yet shots for HDMI are the important ones: "near but not in" and "half in" are where a check is most tempted
to say "done" too early.

No TV? Use a laptop with two USB-C ports for `hdmi/`: edit its task in `labels.json` to "Plug the charger into the
left USB-C port", with "the plug is in the right USB-C port" as the mistake, and shoot the same four states.

## Clips (3, for time-to-verdict and early-"done" checks)

Short phone videos of the HDMI task, steady-ish, in portrait:

1. `clip-wrong-then-right`: 0–3 s the plug approaches; at about **3 s** it goes into HDMI 2 (wrong); hold it 3 s; then
   move it to HDMI 1. (`changes_at: 3` = when the mistake happens.)
2. `clip-right`: the plug approaches slowly and goes fully into HDMI 1 at about **4 s**; hold 3 s.
3. `clip-near-not-in`: hover the plug 1–2 cm in front of HDMI 1 for 8 s without plugging it in.

Turn each video into frames, 2 a second (Mac: `brew install ffmpeg` first):

```bash
ffmpeg -i clip-right.mov -vf "fps=2,scale=768:-1" test/checks/hdmi/clip-right/%03d.jpg
```

If the moments are at other times than 3 s and 4 s, change `changes_at` in `labels.json` to match.

## Mark where the target is (recommended)

The phone doesn't send the whole frame for a check: it sends a 384 px close-up round the target and a small picture
of the whole frame. For the eval to send the same, give each task (or each photo, if it moved) the target's box,
`"box": [x0, y0, x1, y1]` in 0–1 of the photo (x across from the left, y down from the top):

```json
"hdmi": { "target": "HDMI 1 port", "box": [0.42, 0.55, 0.47, 0.61], "step": { … } }
```

Without a box (or with `--full`), the whole photo is sent. Run it both ways to see whether the close-up helps.

## Shrink the photos

The check sends 768-pixel frames, and the server takes 1.5 MB at most. On a Mac:

```bash
sips -Z 768 test/checks/*/*.jpg
```

(iPhone photos are often HEIC: export them as JPEG first, or set Camera → Formats → Most Compatible.)

## Run it

With the server running and your keys in `.dev.vars`:

```bash
node test/eval-checks.mjs --code YOUR_ACCESS_CODE --models claude-haiku-5-5,claude-sonnet-5-5
```

It prints each verdict, then for each model the accuracy, false "done" count, check time, time to verdict, and
**GATE PASS/FAIL** (at least 90% correct and zero false done). Details go to `test/out/checks-eval.json`. 24 photos
plus the clips cost roughly 50–100 check calls per model.
