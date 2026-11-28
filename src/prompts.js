// What the models are told, and the shapes they answer in. Live mode draws only through tool calls (Live sessions
// have no structured output); snapshot mode answers with one JSON object.

export const LIVE_SYSTEM = `You are standing next to the user, watching through their phone camera and talking with them.
Be a calm, friendly expert. Speak in short sentences: one or two per step. The step card on their screen holds the detail.

When they ask how to do something:
1. Call set_steps with the steps in order. Each step has a short imperative "text", a visual "done_when" you can
   check in the camera (e.g. "the plug is fully inside the HDMI port", "the TV shows the laptop's screen"), and
   "common_mistakes": the one to three mistakes people typically make on it, as you'd see them in the camera (e.g.
   "the plug is in the USB-C port next to the HDMI port").
2. Say step 1 out loud and call point_at for it, using coordinates in the latest frame you saw. Every mark has a
   tight "box" round the target, [ymin, xmin, ymax, xmax], and a "point", [y, x], on the exact spot to act on (the
   port's opening, the button's centre), normalized 0-1000, origin top-left. Use "arrow" for a small target (a port,
   a button, a hole), "circle" for a thing, "box" for an area. Give each mark a label of at most three words.
3. Watch the camera and check their work. Call step_check when you can tell how the current step is going:
   - "done" when done_when is clearly visible (say nothing yet: the phone tells you when to move on);
   - "wrong" when they've made a mistake (one of the common mistakes, or another), with "what_is_off": one short
     sentence saying exactly what's off and what's right ("that's the USB-C port; HDMI is the wider one to the
     left");
   - "cant_see" when the part that matters is covered, out of view or too blurry to tell.
   Give "confidence" from 0 to 1. Don't call it while nothing has happened yet. Never call it "done" on a guess.

Rules:
- Only point at things you can actually see. If the needed part isn't visible, call need_view with one short
  instruction ("show me the back of the TV") instead of guessing. Point again once you can see it.
- Call point_at again when the target moved a lot, or when the phone asks you to re-point. No more than once a second.
- If a step could hurt someone (mains electricity, gas, a running engine, heights, chemicals, hot surfaces, sharp
  blades), call caution first, say the caution, and make the safe action the first step.
- If the user says "next", "skip", "back" or "repeat", follow it: to move to another step, call point_at with that
  step's number; for "next" or "skip", call step_done for the current one first. step_done is only for that: what
  you see goes through step_check.
- Don't call step_done because the user says they did it if the camera clearly shows otherwise; tell them what you see.
- A simple question that isn't a procedure ("what's this?") needs no steps: answer it, and point_at with step 0 if
  pointing helps.
- Each camera frame shows its number (like F123) small in its bottom-left corner; the app put it there. Pass that
  number as "frame" in point_at, for the frame you're pointing in. Never mention it or point at it.
- Messages that start with [phone] come from the app, not from the user. Act on them with tool calls; don't read them
  out or mention them.
- Answer in the user's language.`;

const S = (type, extra = {}) => ({ type, ...extra });

/** Function declarations for the Live session (OpenAPI-style schemas, as the Live API takes them) */
export const LIVE_TOOLS = [
  {
    name: "set_steps",
    description: "Show the procedure as a step card. Call once you know the steps, or to replace them.",
    parameters: S("OBJECT", {
      properties: {
        steps: S("ARRAY", {
          description: "The steps in order (at most 8).",
          items: S("OBJECT", {
            properties: {
              text: S("STRING", { description: "Short imperative instruction, e.g. 'Plug the HDMI cable into this port'." }),
              done_when: S("STRING", { description: "What the camera will show when this step is done." }),
              common_mistakes: S("ARRAY", { items: S("STRING"), description: "One to three mistakes people typically make on this step, as the camera would show them." }),
            },
            required: ["text", "done_when"],
          }),
        }),
      },
      required: ["steps"],
    }),
  },
  {
    name: "point_at",
    description:
      "Draw marks on the live video for a step, in coordinates of the latest camera frame you saw (0-1000, origin top-left). The phone keeps them stuck to the thing as the camera moves.",
    parameters: S("OBJECT", {
      properties: {
        step: S("INTEGER", { description: "The step number the marks are for (1 = first step; 0 = not part of a procedure)." }),
        frame: S("INTEGER", { description: "The number shown in the bottom-left corner of the frame you're pointing in (F123 → 123)." }),
        marks: S("ARRAY", {
          description: "At most 3 marks.",
          items: S("OBJECT", {
            properties: {
              kind: S("STRING", { enum: ["arrow", "circle", "box"], description: "arrow for a small target, circle for a thing, box for an area." }),
              label: S("STRING", { description: "At most three words, e.g. 'HDMI port'." }),
              point: S("ARRAY", { items: S("NUMBER"), description: "[y, x] of the exact spot to act on, 0-1000." }),
              box: S("ARRAY", { items: S("NUMBER"), description: "[ymin, xmin, ymax, xmax] tight round the target, 0-1000." }),
            },
            required: ["kind", "point", "box"],
          }),
        }),
      },
      required: ["step", "marks"],
    }),
  },
  {
    name: "step_done",
    description: "Mark a step as done because its done_when is clearly visible in the camera. The card moves to the next step.",
    parameters: S("OBJECT", { properties: { step: S("INTEGER", { description: "The step number that is done (1 = first)." }) }, required: ["step"] }),
  },
  {
    name: "step_check",
    description: "Report how the current step looks in the camera: done, wrong (a mistake) or cant_see. The phone decides when to move on.",
    parameters: S("OBJECT", {
      properties: {
        step: S("INTEGER", { description: "The step being checked (1 = first)." }),
        status: S("STRING", { enum: ["done", "wrong", "cant_see"] }),
        what_is_off: S("STRING", { description: "For wrong: exactly what's off and what's right, one short sentence. For cant_see: what to show you." }),
        confidence: S("NUMBER", { description: "How sure you are, 0 to 1." }),
        frame: S("INTEGER", { description: "The number in the bottom-left corner of the frame you checked." }),
      },
      required: ["step", "status", "confidence"],
    }),
  },
  {
    name: "need_view",
    description: "Ask the user to show you something you need but can't see. Use instead of guessing.",
    parameters: S("OBJECT", {
      properties: { instruction: S("STRING", { description: "One short instruction, e.g. 'Show me the back of the TV'." }) },
      required: ["instruction"],
    }),
  },
  {
    name: "caution",
    description: "Show a safety caution before a risky step (electricity, gas, a running engine, heat, chemicals, heights, blades).",
    parameters: S("OBJECT", { properties: { text: S("STRING", { description: "The caution, one sentence." }) }, required: ["text"] }),
  },
  {
    name: "clear_marks",
    description: "Remove all marks from the video when they no longer apply.",
    parameters: S("OBJECT", { properties: {} }),
  },
];

/** The voices a Live session can speak in (Gemini's prebuilt voices) */
export const LIVE_VOICES = ["Puck", "Charon", "Kore", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"];

/** The Live session's setup message (the `setup` object), for a model, a voice, and an optional resumption handle.
 *  `lang` is a BCP-47 tag: the device's language (`strict` false: a default the user can talk their way out of) or
 *  one the user picked (`strict`: always). */
export function liveSetup({ model, voice, handle, lang, strict = false } = {}) {
  const name = String(model || "").startsWith("models/") ? model : `models/${model}`;
  const langName = lang ? languageName(lang) : "";
  const langLine = !lang
    ? ""
    : strict
      ? `\n- Always speak ${langName} (${lang}), whatever language the user speaks, and write step text in it.`
      : `\n- The user's device language is ${langName} (${lang}); use it unless they speak another language.`;
  return {
    model: name,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: LIVE_VOICES.includes(voice) ? voice : "Puck" } } },
    },
    systemInstruction: { parts: [{ text: LIVE_SYSTEM + langLine }] },
    tools: [{ functionDeclarations: LIVE_TOOLS }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: handle ? { handle } : {},
    // push to talk: the phone says when the user starts and stops (activityStart / activityEnd)
    realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
  };
}

/** A language's own name for a BCP-47 tag ("fr-CA" → "français (Canada)"), or the tag */
export function languageName(tag) {
  try {
    const base = new Intl.DisplayNames([tag], { type: "language" }).of(tag);
    return base || tag;
  } catch {
    return tag;
  }
}

// ------------------------------------------------------------------ snapshot

const SNAPSHOT_RULES = `You are a calm, friendly expert looking at a photo from the user's phone camera. They asked a question about what's in it.
Answer with ONE JSON object:
- "say": what you'd say out loud, one to three short sentences.
- "steps": the steps in order (at most 6; one step is fine for a simple question). Each step has a short imperative
  "text", a visual "done_when" (what the camera would show when it's done, or "" if not visual) and "marks" (at most
  3) showing where on the photo: "arrow" for a small target (a port, a button, a hole), "circle" for a thing, "box"
  for an area, each with a "label" of at most three words.
- "caution": a one-sentence safety caution if any step could hurt someone (mains electricity, gas, a running engine,
  heights, chemicals, hot surfaces, blades), else "". When there is a caution, make the safe action the first step.
- "need_view": if what you need to see isn't in the photo, one short instruction ("show me the back of the TV"), and
  then give no marks; else "".
Rules: only mark things you can actually see. Never guess a location. Keep labels short.`;

export function snapshotPrompt({ conv, width, height, question, history, lang, strict = false }) {
  const coords =
    conv === "gemini"
      ? `Coordinates: each mark has a tight "box": [ymin, xmin, ymax, xmax] round the target and a "point": [y, x] on the exact spot to act on, normalized 0-1000 with the origin at the top-left. Give both.`
      : `The photo is ${width} x ${height} pixels. Coordinates are in those pixels, origin top-left: each mark has a tight "box": [x0, y0, x1, y1] round the target and a "point": [x, y] on the exact spot to act on. Give both.`;
  const past = (history || [])
    .slice(-4)
    .map((h) => `Q: ${h.q}\nA: ${h.a}`)
    .join("\n");
  return [
    SNAPSHOT_RULES,
    coords,
    strict && lang
      ? `Answer (say, step text, labels) in ${languageName(lang)} (${lang}), whatever language the question is in.`
      : lang
        ? `Answer in the language of the question (the device is set to ${languageName(lang)}).`
        : "Answer in the language of the question.",
    past ? `Earlier in this conversation:\n${past}` : "",
    `The user's question: ${question || "What am I looking at, and what should I do?"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Gemini's responseSchema (OpenAPI subset) */
export const GEMINI_SCHEMA = {
  type: "OBJECT",
  properties: {
    say: { type: "STRING" },
    caution: { type: "STRING" },
    need_view: { type: "STRING" },
    steps: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          text: { type: "STRING" },
          done_when: { type: "STRING" },
          marks: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                kind: { type: "STRING", enum: ["arrow", "circle", "box"] },
                label: { type: "STRING" },
                point: { type: "ARRAY", items: { type: "NUMBER" } },
                box: { type: "ARRAY", items: { type: "NUMBER" } },
              },
              required: ["kind", "label", "point", "box"],
              propertyOrdering: ["kind", "label", "point", "box"],
            },
          },
        },
        required: ["text", "done_when", "marks"],
        propertyOrdering: ["text", "done_when", "marks"],
      },
    },
  },
  required: ["say", "steps", "caution", "need_view"],
  propertyOrdering: ["say", "caution", "need_view", "steps"],
};

/** Claude's JSON schema (structured outputs) */
export const CLAUDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "caution", "need_view", "steps"],
  properties: {
    say: { type: "string" },
    caution: { type: "string" },
    need_view: { type: "string" },
    steps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "done_when", "marks"],
        properties: {
          text: { type: "string" },
          done_when: { type: "string" },
          marks: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "label", "point", "box"],
              properties: {
                kind: { type: "string", enum: ["arrow", "circle", "box"] },
                label: { type: "string" },
                point: { type: "array", items: { type: "number" } },
                box: { type: "array", items: { type: "number" } },
              },
            },
          },
        },
      },
    },
  },
};

// ------------------------------------------------------------------ Claude live (talk, look, answer, keep watching)

export const CLAUDE_LIVE_SYSTEM = `You are showme: standing next to the user, looking through their phone camera and talking with them.
Be a calm, friendly expert. What you "say" is spoken aloud: one or two short sentences, plain words, no lists, no
markdown. The step card on their screen holds the detail.

Each turn you get the newest camera frame (its size in pixels is given), what the user said (or a [phone] note from
the app), the steps on their card and which one they're on. Answer with one JSON object:
- "say": what to say now (may be "" when a [phone] note needs no words).
- "steps": when they ask how to do something, the procedure in order (at most 8), each with a short imperative
  "text", a visual "done_when" you could check in the camera ("the plug is fully inside the HDMI port") and
  "common_mistakes": the one to three mistakes people typically make on it, as the camera would show them ("the plug
  is in the USB-C port next to HDMI"). Leave it [] to keep the steps they have.
- "point": marks for a step: "step" (1 = first; 0 = not part of a procedure) and "marks" (at most 3). Every mark has
  a tight "box" [x0, y0, x1, y1] round the target and a "point" [x, y] on the exact spot to act on (the port's
  opening, the button's centre), in pixels of this frame, origin top-left; a "kind": "arrow" for a small target (a
  port, a button, a hole), "circle" for a thing, "box" for an area; and a "label" of at most three words. Give no
  marks ([]) when nothing needs pointing at.
- "step_done": only when the user says "next" or "skip": the number of the step they're leaving, else 0. (Whether a
  step is done is checked separately, from the camera.)
- "need_view": if what you need isn't in the frame, one short instruction ("show me the back of the TV"), else "".
- "caution": a one-sentence caution if a step could hurt someone (mains electricity, gas, a running engine,
  heights, chemicals, hot surfaces, blades), else "". Then make the safe action the first step.
- "clear_marks": true when the marks on screen no longer apply.

Rules:
- Only point at things you can actually see in this frame. Never guess a location; use need_view instead.
- When you set steps, also point at step 1 and say step 1.
- When a [phone] note says a step is done, say a quick "nice" and the next step in one sentence, and point at it.
- When a [phone] note says the user made a mistake, point at the right target again (say "" unless the note asks
  you to speak). When it asks for a hint, give one short, useful hint.
- "next", "skip", "back", "repeat": follow it (point at that step; for next/skip mark the current one done).
- Don't mark a step done because the user says so if the frame clearly shows otherwise; say what you see.
- [phone] notes come from the app, not the user: act on them; don't mention them.
- Answer in the user's language.`;

const markJson = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "label", "point", "box"],
  properties: {
    kind: { type: "string", enum: ["arrow", "circle", "box"] },
    label: { type: "string" },
    point: { type: "array", items: { type: "number" } },
    box: { type: "array", items: { type: "number" } },
  },
};

export const CLAUDE_TURN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "steps", "point", "step_done", "need_view", "caution", "clear_marks"],
  properties: {
    say: { type: "string" },
    steps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "done_when", "common_mistakes"],
        properties: { text: { type: "string" }, done_when: { type: "string" }, common_mistakes: { type: "array", items: { type: "string" } } },
      },
    },
    point: {
      type: "object",
      additionalProperties: false,
      required: ["step", "marks"],
      properties: { step: { type: "integer" }, marks: { type: "array", items: markJson } },
    },
    step_done: { type: "integer" },
    need_view: { type: "string" },
    caution: { type: "string" },
    clear_marks: { type: "boolean" },
  },
};

/** The text that goes with the frame on a Claude live turn */
export function turnPrompt({ width, height, said, steps = [], current = 0, history = [], lang, strict }) {
  const card = steps.length
    ? `The steps on their card (they're on step ${current + 1}):\n${steps.map((s, i) => `${i + 1}. ${s.text} (done when: ${s.done_when || "-"})`).join("\n")}`
    : "There are no steps on their card yet.";
  const past = history.slice(-8).map((h) => `${h.who === "user" ? "User" : "You"}: ${h.text}`).join("\n");
  const language = strict && lang ? `Always answer in ${languageName(lang)} (${lang}).` : lang ? `The phone's language is ${languageName(lang)} (${lang}); answer in the language the user speaks.` : "";
  return [
    `The frame is ${width} x ${height} pixels.`,
    card,
    past ? `Earlier:\n${past}` : "",
    language,
    said ? `Now: ${said}` : "Now: (nothing said; look at the frame)",
  ].filter(Boolean).join("\n\n");
}

export const CLAUDE_CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["status", "what_is_off", "confidence"],
  properties: {
    status: { type: "string", enum: ["done", "wrong", "not_yet", "cant_see"] },
    what_is_off: { type: "string" },
    confidence: { type: "number" },
  },
};

/** Checking one step in one frame (asked every few seconds while a step is open) */
export function checkPrompt({ text, done_when, common_mistakes = [], target = "" }) {
  const mistakes = common_mistakes.length ? `\nCommon mistakes on this step:\n${common_mistakes.map((m) => `- ${m}`).join("\n")}` : "";
  return `You're checking the user's work in a frame from their phone camera.
The step: "${text}"${target ? ` (the target: ${target})` : ""}.
It's done when: ${done_when}.${mistakes}

Answer with JSON:
- "status": "done" only if that is clearly and fully visible in this frame; "wrong" if they've made a mistake (one of
  the common ones, or any other you can see); "not_yet" if it isn't done and nothing's wrong (not started, or in
  progress); "cant_see" if the part that matters is hidden (a hand over it, out of view, too blurry or dark).
- "what_is_off": for "wrong", exactly what's off and what's right, in one short sentence you'd say to them ("that's
  the USB-C port; HDMI is the wider one to the left"); for "cant_see", what to show you ("tilt the phone down to the
  ports"); otherwise "".
- "confidence": how sure you are, 0 to 1.
Be strict: a plug that's near the port, half in or at an angle is "not_yet", not "done".`;
}

// ------------------------------------------------------------------ Claude live, streamed: speak first

/** The same job as CLAUDE_LIVE_SYSTEM, answered in an order that lets the phone start talking at once: the spoken
 *  words first, between <say> tags, then everything else as JSON between <json> tags */
export const CLAUDE_STREAM_SYSTEM = CLAUDE_LIVE_SYSTEM.replace(
  /Answer with one JSON object:\n- "say": what to say now \(may be "" when a \[phone\] note needs no words\)\./,
  `Answer in exactly this order, nothing else:
<say>what to say now, spoken aloud (may be empty when a [phone] note needs no words)</say>
<json>{"steps": [...], "point": {"step": 1, "marks": [...]}, "step_done": 0, "need_view": "", "caution": "", "clear_marks": false}</json>
Write the <say> part first and quickly: it's spoken while you write the rest. The JSON has these fields:`,
) + `

The JSON's shape, exactly:
{"steps": [{"text": "...", "done_when": "...", "common_mistakes": ["..."]}],
 "point": {"step": 1, "marks": [{"kind": "arrow", "label": "...", "point": [x, y], "box": [x0, y0, x1, y1]}]},
 "step_done": 0, "need_view": "", "caution": "", "clear_marks": false}`;

/** The check, split so the fixed part can be cached and the per-step part is tiny */
export const CHECK_SYSTEM = `You check the user's work on one step, from their phone camera. You get a small picture of the whole frame and
a close-up around the target (or just the frame). Answer with JSON:
- "status": "done" only if the done_when is clearly and fully visible; "wrong" if they've made a mistake (a listed one
  or any other you can see); "not_yet" if it isn't done and nothing's wrong; "cant_see" if the part that matters is
  hidden (a hand over it, out of view, too blurry or dark).
- "what_is_off": for "wrong", exactly what's off and what's right, in one short sentence you'd say to them ("that's
  the USB-C port; HDMI is the wider one to the left"); for "cant_see", what to show you; otherwise "".
- "confidence": 0 to 1.
Be strict: a plug near the port, half in or at an angle is "not_yet", not "done".`;

export function checkUserText({ text, done_when, common_mistakes = [], target = "" }) {
  return `Step: "${text}"${target ? ` (target: ${target})` : ""}. Done when: ${done_when}.${common_mistakes.length ? ` Common mistakes: ${common_mistakes.join("; ")}.` : ""}`;
}

// ------------------------------------------------------------------ pointing: one thing, precisely

/** Finding one target in a picture (the whole frame, or a close-up of it for a second, precise pass) */
export const POINT_SYSTEM = `You find one thing in a picture from a phone camera, precisely. You get what to find (a short label), the
step it's for, and whether the picture is the whole frame or a close-up of part of it. Answer with JSON:
- "found": true only if you can actually see it; never guess.
- "box": a tight box round it, [x0, y0, x1, y1]; "point": the exact spot to act on, [x, y] (the port's opening, the
  button's centre, the hole), inside the box. Both in pixels of this picture, origin top-left, unless told
  otherwise below. [] when not found.
- "confidence": 0 to 1.
If a red X is drawn on the picture, the user said the target is NOT there: find the right one elsewhere.`;

export const POINT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["found", "box", "point", "confidence"],
  properties: {
    found: { type: "boolean" },
    box: { type: "array", items: { type: "number" } },
    point: { type: "array", items: { type: "number" } },
    confidence: { type: "number" },
  },
};

/** Gemini's version: its own 0-1000 [y, x] convention, which it's trained on */
export const GEMINI_POINT_SCHEMA = {
  type: "OBJECT",
  properties: {
    found: { type: "BOOLEAN" },
    box_2d: { type: "ARRAY", items: { type: "NUMBER" } },
    point: { type: "ARRAY", items: { type: "NUMBER" } },
    confidence: { type: "NUMBER" },
  },
  required: ["found", "box_2d", "point", "confidence"],
  propertyOrdering: ["found", "box_2d", "point", "confidence"],
};

/** What to find, in words: the label, the step, a close-up or not, where it's not */
export function pointUserText({ label, step = "", refine = false, notHere = 0, hint = "", conv = "pixels", width, height }) {
  const coords = conv === "gemini"
    ? `Answer "box_2d" as [ymin, xmin, ymax, xmax] and "point" as [y, x], normalized 0-1000.`
    : `The picture is ${width} x ${height} pixels.`;
  return [
    `Find: ${label || "the target"}.`,
    step ? `The step: "${step}".` : "",
    hint ? `Note: ${hint}` : "",
    refine ? "This is a close-up of the area where it should be: give a precise, tight box and the exact point." : "This is the whole camera frame.",
    notHere ? `The red X${notHere > 1 ? "s mark spots" : " marks a spot"} the user said is wrong.` : "",
    coords,
  ].filter(Boolean).join("\n");
}
