# Pointing photos

The pointing eval (`node test/eval-pointing.mjs`) asks each model and approach where the target is in each photo here,
and reports how often it lands on it, how long it takes and what it costs.

1. Take photos with your phone of the kinds of things showme points at: the back of a TV, a router, a laptop's side,
   a coffee machine, a car's engine bay, a fuse box (closed), a game controller. Aim for 30 or more, at least half of
   them small targets (ports, holes, buttons, switches), from different distances and angles, in normal light.
2. Save them here as JPEGs (under 1.5 MB each, or have Playwright installed so they're resized).
3. Copy `labels.example.json` to `labels.json` and add one entry per photo: the question you'd ask, a short label
   for the target, and its box `[x0, y0, x1, y1]` in 0–1 of the photo (x across from the left, y down from the
   top). Draw the box tight round the thing you'd touch. `"small": true` for ports, holes, buttons and switches.
4. Run the server with your keys (`npm run serve`), then `node test/eval-pointing.mjs --code YOUR_CODE`.

The photos and `labels.json` stay on your computer (they're in `.gitignore`); remove those lines to commit them.
