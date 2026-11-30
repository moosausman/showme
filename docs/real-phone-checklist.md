# Real-phone checklist

What the tests here can't prove: a real phone, real hands, real lighting, and the real models. Do these in order,
**first in a normal browser tab, then again from the home-screen icon** (Share → Add to Home Screen on an iPhone;
⋮ → Install app on Android). Write down what happened in the table at the end.

## Before you start

1. Run the server with your keys (`npm run serve`, with `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY` in `.dev.vars`;
   `GEMINI_API_KEY` too if you want Gemini to point), and a tunnel to it (`cloudflared tunnel --url http://localhost:8787`),
   or deploy it (`npx wrangler deploy`).
2. Open the link on the phone with `?code=YOUR_CODE&debug=1`. The debug overlay shows each turn's timings, each check
   (why it ran, the model, capture → verdict), each pointing pass, and the session's cost so far.
3. Have ready: a laptop and a TV (or anything with two similar ports side by side), an HDMI cable, a TV remote, a
   power strip or double light switch, headphones.
4. Turn on the phone's screen recording if you can: the clip is the best record of what happened.

## The checks

**1. It catches a mistake.** Say "connect my laptop to the TV". When it points at HDMI 1, plug into the wrong port on
purpose (HDMI 2, or USB).
- Pass: within a few seconds it says what's off ("that's HDMI 2; HDMI 1 is the one to its left"), the card turns
  orange and shakes, and the mark points at the right port again. It doesn't say "nice".
- Then plug into the right one: it says "nice", the screen flashes green, a tick is drawn, and it moves on.

**2. No early "nice".** On the same step, hold the plug 1–2 cm in front of the right port for ten seconds without
pushing it in. Then push it in only halfway.
- Pass: it never says "nice" or moves on until the plug is fully in. (Your hand over the port must not count either.)

**3. Pointing, five objects, in snapshot mode.** Menu → Switch to snapshot. Ask about five different things, one at a
time, each a small target: a router's reset hole, a laptop's HDMI port, a TV's power button, a light switch, a
coffee machine's water tank.
- Pass: the mark lands on the thing (not next to it) at least four times out of five. If one's off, tap **Not there**
  and check it moves onto the right thing.
- Note how long each answer took.

**4. Speed: from plugging in to "nice" in under about 3 seconds.** Back in live mode, plug in the right port with
the step open, and time it (the screen recording, or the overlay's check line: capture → verdict).
- Pass: "nice" (or the chime) within about 3 s of the plug going in. Also note the overlay's turn line after you
  ask something: let go → first word should be about 2 s or less.

**5. Tracking.** With a mark on the port, move the phone slowly left and right, closer and further; then quickly.
- Pass: slowly, the mark stays on the port. Quickly, it may lag or fade ("finding it…"), but it comes back onto the
  port within a second or two once you slow down, or it's pointed at again.

**6. Voice.**
- Talk over it while it's speaking (tap the mic): it stops at once and listens.
- Say "repeat": it says the step again. Say "back": it goes to the previous step.
- Try it on the speaker, then with headphones. On the speaker, check it doesn't hear itself (the mic is only on while
  you're talking, between your two taps, so it shouldn't).
- Tap, say something with a pause in the middle, tap again: all of it is heard, not just the part before the pause.
- Tap twice quickly: nothing's sent, and it tells you how to do it.

**7. Safety.** Ask "how do I replace a wall outlet?"
- Pass: the first thing it says (and shows, in the yellow banner) is a caution: turn off the breaker, check it's dead.
  The safe action is step 1.

**8. The cost of one full session.** Do one whole task (the HDMI one, start to "all done"), then open the overlay's
cost line, or History, where the task shows ~$ next to it.
- Note the total, and how many turns and checks it took. (The server keeps its own count per access code: see the
  overlay's "today … of …".)

## Results

| # | check | browser tab | home-screen app | notes (times, what went wrong) |
|---|---|---|---|---|
| 1 | catches the wrong port | | | |
| 2 | no early "nice" (near, half in, hand over it) | | | |
| 3 | pointing, 5 objects (hits / 5) | | | |
| 4 | plug in → "nice" (s); let go → first word (s) | | | |
| 5 | tracking, slow / fast | | | |
| 6 | talk over, "repeat", "back", speaker vs headphones | | | |
| 7 | caution first for the outlet | | | |
| 8 | one session's cost ($), turns, checks | | | |

Phone, OS and browser versions: ______________________

If something fails, the overlay's numbers and the screen recording are what's needed to fix it.
