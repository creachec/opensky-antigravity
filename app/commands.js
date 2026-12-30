const { isDeepStrictEqual } = require("node:util");
const {
  quickCommand,
  spoken,
  withoutCommandPrefix,
  withoutTrailingPunctuation,
} = require("./languages");
const { shortcut } = require("./shortcuts");
const { windowsApps } = require("./windows-apps");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.google.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome"],
  slack: ["Slack", "slack:"],
  discord: ["Discord", "discord:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
};
const appNames = [...Object.keys(programs), ...folders];
if (process.platform === "win32")
  for (const name of windowsApps)
    if (!appNames.includes(name)) appNames.push(name);
// Names models often use for the same programs.
const aliases = {
  safari: "browser",
  "web browser": "browser",
  "default browser": "browser",
  "google chrome": "chrome",
  "microsoft edge": "edge",
  "microsoft word": "word",
  "microsoft excel": "excel",
  "microsoft teams": "teams",
  "visual studio code": "vscode",
  "vs code": "vscode",
  finder: "files",
  "file explorer": "files",
  "system settings": "settings",
  "system preferences": "settings",
  "photo booth": "camera",
  "apple music": "music",
  premiere: "premiere",
  "premiere pro": "premiere",
  "adobe premiere": "premiere",
  "adobe premiere pro": "premiere",
  "after effects": "aftereffects",
  "adobe after effects": "aftereffects",
  aftereffects: "aftereffects",
  "media encoder": "mediaencoder",
  "adobe media encoder": "mediaencoder",
  photoshop: "photoshop",
  "adobe photoshop": "photoshop",
};
// "Chrome", "Google Chrome.app" and "Safari" mean listed programs.
function appName(text) {
  const name = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\.app$/, "");
  return Object.hasOwn(aliases, name) ? aliases[name] : name;
}
// Keep the initial instructions and first-call correction in sync.
const openHint =
  "Use open only for listed app and folder names. It cannot search. For an unlisted app, use a clearly identified icon on the current screen or explain the limitation. Never substitute a different app. For a website, open browser, press primary+l, type its address and press enter.";
const shortcutHint =
  "Use press for one key or chord such as down, enter, primary+l or primary+c. Modifiers (primary for Cmd or Ctrl, ctrl, alt, shift, meta) cannot be pressed alone.";

// Every desktop driver accepts these chords.
const chordPattern =
  "(?:(?:primary|ctrl|alt|shift|meta)\\s*\\+\\s*){0,4}(?:[a-z0-9,./=[\\]`\\\\;'-]|f(?:1[0-2]|[1-9])|num(?:[0-9]|enter|[+*/-])|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)";
const chordOnly = new RegExp("^" + chordPattern + "$", "i");
// Models and people spell the same keys many ways. Map every alias onto a
// canonical chord the drivers and chordPattern already accept.
const aliasKeys = {
  control: "ctrl",
  ctl: "ctrl",
  cmd: "primary",
  command: "primary",
  win: "meta",
  windows: "meta",
  super: "meta",
  os: "meta",
  gui: "meta",
  option: "alt",
  opt: "alt",
  return: "enter",
  cr: "enter",
  esc: "escape",
  del: "delete",
  bs: "backspace",
  spacebar: "space",
  "space bar": "space",
  arrowup: "up",
  arrow_up: "up",
  "arrow up": "up",
  arrowdown: "down",
  arrow_down: "down",
  "arrow down": "down",
  arrowleft: "left",
  arrow_left: "left",
  "arrow left": "left",
  arrowright: "right",
  arrow_right: "right",
  "arrow right": "right",
  pgup: "pageup",
  page_up: "pageup",
  "page up": "pageup",
  prior: "pageup",
  pgdn: "pagedown",
  page_down: "pagedown",
  "page down": "pagedown",
  next: "pagedown",
  equal: "=",
  equals: "=",
  minus: "-",
  dash: "-",
  hyphen: "-",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  forwardslash: "/",
  bracketleft: "[",
  leftbracket: "[",
  bracketright: "]",
  rightbracket: "]",
  backtick: "`",
  tilde: "`",
  grave: "`",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  apostrophe: "'",
  numpad0: "num0",
  numpad1: "num1",
  numpad2: "num2",
  numpad3: "num3",
  numpad4: "num4",
  numpad5: "num5",
  numpad6: "num6",
  numpad7: "num7",
  numpad8: "num8",
  numpad9: "num9",
  numpad_0: "num0",
  numpad_1: "num1",
  numpad_2: "num2",
  numpad_3: "num3",
  numpad_4: "num4",
  numpad_5: "num5",
  numpad_6: "num6",
  numpad_7: "num7",
  numpad_8: "num8",
  numpad_9: "num9",
  "numpad 0": "num0",
  "numpad 1": "num1",
  "numpad 2": "num2",
  "numpad 3": "num3",
  "numpad 4": "num4",
  "numpad 5": "num5",
  "numpad 6": "num6",
  "numpad 7": "num7",
  "numpad 8": "num8",
  "numpad 9": "num9",
  kp0: "num0",
  kp1: "num1",
  kp2: "num2",
  kp3: "num3",
  kp4: "num4",
  kp5: "num5",
  kp6: "num6",
  kp7: "num7",
  kp8: "num8",
  kp9: "num9",
  numpadenter: "numenter",
  numpad_enter: "numenter",
  "numpad enter": "numenter",
  kpenter: "numenter",
  kp_enter: "numenter",
  numpadadd: "num+",
  numpad_add: "num+",
  numplus: "num+",
  numadd: "num+",
  kpadd: "num+",
  numpadsubtract: "num-",
  numpad_subtract: "num-",
  numminus: "num-",
  numsub: "num-",
  kpsubtract: "num-",
  numpadmultiply: "num*",
  numpad_multiply: "num*",
  nummul: "num*",
  nummult: "num*",
  kpmultiply: "num*",
  numpaddivide: "num/",
  numpad_divide: "num/",
  numdiv: "num/",
  kpdivide: "num/",
};
// Split a shortcut on "+", preserving a trailing literal "num+" key without
// dropping empty components from "+delete", "ctrl++a" or "ctrl+enter+".
function splitShortcut(value) {
  const match = /(^|[+\s])num\+$/i.exec(value);
  if (!match) return value.split("+");
  const prefix = value.slice(0, match.index);
  if (match[1] === "+") return [...prefix.split("+"), "num+"];
  const parts = prefix.split("+");
  parts[parts.length - 1] += match[1] + "num+";
  return parts;
}
// Empty components stay in the result so chordOnly and the drivers reject
// "+delete", "ctrl++a" and "ctrl+enter+" instead of dropping them. A literal
// plus stays unsupported: unshifted "=" types "=" on a US layout.
function normalizeShortcut(value) {
  const trimmed = value.toLowerCase().replace(/\s+/g, " ").trim();
  const trailingNumPlus = /(^|[+\s])num\+$/.exec(trimmed);
  const body = trailingNumPlus
    ? trimmed.slice(0, trailingNumPlus.index + trailingNumPlus[1].length)
    : trimmed;
  const collapsed = body.replace(/\s*\+\s*/g, "+");
  let parts;
  if (trailingNumPlus) {
    if (collapsed.endsWith("+"))
      parts = [...collapsed.slice(0, -1).split("+"), "num+"];
    else if (collapsed) {
      parts = collapsed.split("+");
      parts[parts.length - 1] += "num+";
    } else parts = ["num+"];
  } else {
    parts = collapsed.split("+");
  }
  return parts
    .map((part) => (Object.hasOwn(aliasKeys, part) ? aliasKeys[part] : part))
    .join("+");
}

function cleanTranscript(input, language) {
  const line = input.trim();
  // A literal period can be the key in an otherwise complete shortcut.
  if (/[+\s]\.$/.test(line)) {
    const step = local(line, language);
    if (step?.action === "press" && step.text.endsWith(".")) return line;
  }
  const cleaned = line.replace(/[.!?。]+$/u, "").trimEnd();
  // Dropping the entire input in "run workflow note with ..." would
  // turn the argument marker into part of a different name, "note-with".
  if (
    /\swith$/i.test(cleaned) &&
    /^run\s+workflow\s+/i.test(withoutCommandPrefix(cleaned))
  )
    return line;
  return cleaned;
}
const chineseCommands = (language = "auto") =>
  ["auto", "zh", "zh-Hans", "zh-Hant"].includes(language);
const arrows = { 左: "left", 右: "right", 上: "up", 下: "down" };

function local(input, language, platform = process.platform) {
  const typed = /^type ([\s\S]+)$/i.exec(input.trimStart());
  if (typed && typed[1].trim()) return { action: "type", text: typed[1] };
  const label = /^label ([\s\S]+)$/i.exec(input.trim());
  if (label) return { action: "label", text: label[1], x: 500, y: 400 };
  if (chineseCommands(language)) {
    if (
      /^(?:打开|打開|开启|開啟) *(?:Google +)?Chrome[。！.!]?$/i.test(
        input.trim(),
      )
    )
      return { action: "open", text: "chrome" };
    const arrow = /^按下?向([左右上下])[键鍵][。！.!]?$/.exec(input.trim());
    if (arrow) return { action: "press", text: arrows[arrow[1]] };
  }
  const text = spoken(input);
  // "Open up Safari", "open the calculator app" and "open my pictures folder".
  const open =
    /^open (?:up )?(?:(?:my|the) )?([a-z ]+?)(?: (app|folder))?$/.exec(text);
  if (open) {
    const kind = open[2];
    // Whisper sometimes drops the final s in “my Downloads folder”.
    const name =
      kind === "folder" && open[1] === "download"
        ? "downloads"
        : appName(open[1]);
    if (
      (kind !== "app" && folders.includes(name)) ||
      (kind !== "folder" &&
        (Object.hasOwn(programs, name) ||
          (platform === "win32" && windowsApps.includes(name))))
    )
      return { action: "open", text: name };
  }
  const step = shortcut(text, platform);
  if (step) return step;
  // Keep punctuation keys (press primary+.) intact and accept key aliases.
  // Normalize and validate each candidate in order: the raw text, then
  // prefixes stripped with the literal period kept, then the spoken form.
  // An invalid candidate falls through, so negations and added actions that
  // merely contain "press ..." stay rejected.
  const key = /^press ([\s\S]+)$/i;
  const spaced = input.trim().replace(/\s+/g, " ");
  for (const candidate of [input.trim(), withoutCommandPrefix(spaced), text]) {
    const chord = key.exec(candidate);
    if (!chord) continue;
    // Speech often omits the plus signs. Only split leading modifiers,
    // leaving names like "page down" and the model's grammar intact.
    // A hyphen between words joins them, as in "Ctrl-C" or "Page-Down".
    let press = normalizeShortcut(
      chord[1].replace(/([a-z])-(?=[a-z0-9])/gi, "$1 "),
    );
    // Whisper can write just one plus in “Command Shift + P”. Preserve
    // every explicit separator, including the empty keys in “Ctrl ++ P”.
    if (press.includes(" "))
      press = splitShortcut(press)
        .map((part) => {
          const words = part.split(" ");
          const modifiers = [];
          while (modifiers.length < 4 && words.length > 1) {
            const key = normalizeShortcut(words[0]);
            if (!/^(primary|ctrl|alt|shift|meta)$/.test(key)) break;
            modifiers.push(key);
            words.shift();
          }
          // “Left arrow” names the same key with a modifier as on its own.
          const name = words
            .join(" ")
            .replace(/^(left|right|up|down) arrow(?: key)?$/, "$1");
          return [...modifiers, normalizeShortcut(name)].join("+");
        })
        .join("+");
    if (chordOnly.test(press)) return { action: "press", text: press };
  }
  if (text === "click") return { action: "click" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(input, language);
}

// Exact navigation commands can run locally after a short pause.
function navigation(step) {
  return (
    step?.action === "scroll" ||
    step?.action === "open" ||
    (step?.action === "press" &&
      /^(?:primary\+[0-9tfl=-]|ctrl\+(?:shift\+)?tab|pageup|pagedown|left|right|up|down)$/.test(
        step.text,
      ))
  );
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language) {
    const step = this.peek(input, language);
    this.reset();
    return step;
  }
  // The same answer, without using up the follow-up.
  peek(input, language = "auto", platform = process.platform) {
    const { previous } = this;
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      (/^(?:a little more|a bit more|scroll a little more)$/.test(
        spoken(input),
      ) ||
        (chineseCommands(language) &&
          /^(?:再滚动一点|再滾動一點|再捲動一點)[。！？.!?]?$/.test(
            input.trim(),
          )))
    )
      return { action: "scroll", dy: previous.direction * 200 };
    // A person who says "Press Next" means a button. These names for Page Down
    // and Page Up are only for a model's shortcuts and saved workflow steps.
    if (/^press (?:next|prior)$/.test(spoken(input))) return;
    return local(input, language, platform);
  }
  completed(step) {
    if (step.action === "scroll" && step.dy)
      this.previous = { at: this.now(), direction: Math.sign(step.dy) };
  }
}
const actions = [
  "open",
  "move",
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "drag",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
  "adobe_inspect",
  "adobe_script",
];
const dragModifiers = ["primary", "ctrl", "alt", "shift", "meta"];
const dragButtons = ["left", "right", "middle"];
const adobeApps = ["aftereffects", "premiere"];
const adobeScopes = ["summary", "timeline", "selection", "effects", "project"];
const modifierActions = [
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "drag",
  "scroll",
];
const { effects } = require("./controls/cost");
const number = { type: "number", minimum: 0, maximum: 1000 };
const maxSteps = 8;
// An AI that never finishes would click and cost money forever. Each request
// gets this many rounds. Then the person decides if it should go on.
const maxRounds = 20;
const longPause =
  "Paused · This is taking a while. Check the screen, then carry on if it’s going well.";
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. For copy_region give x, y, w and h of the requested image. To copy text, use the app's Copy command. Inspect the new screen before the next batch.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action", "effect"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            toX: {
              ...number,
              description: "End X position (0–1000) for drag.",
            },
            toY: {
              ...number,
              description: "End Y position (0–1000) for drag.",
            },
            w: number,
            h: number,
            button: {
              type: "string",
              enum: dragButtons,
              description: "Mouse button for drag (default left).",
            },
            modifiers: {
              type: "array",
              items: { type: "string", enum: dragModifiers },
              maxItems: 3,
              description:
                "Optional held modifiers for click, drag, or scroll (e.g. ['shift'] or ['alt']).",
            },
            durationMs: {
              type: "integer",
              minimum: 80,
              maximum: 4000,
              description: "Smooth drag duration in ms (default 320).",
            },
            text: {
              type: "string",
              description:
                "Literal typing, label, shortcut or app name: " +
                appNames.join(", "),
            },
            dx: {
              type: "integer",
              minimum: -3000,
              maximum: 3000,
              description:
                "Horizontal scroll amount (-3000 to 3000). Positive scrolls right.",
            },
            dy: {
              type: "integer",
              minimum: -3000,
              maximum: 3000,
              description:
                "Scroll by an integer from -3000 to 3000. Positive scrolls down. In a small list, use less than its height so nothing is skipped.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
            app: {
              type: "string",
              enum: [...adobeApps, "auto"],
              description:
                "Target Adobe app for adobe_inspect or adobe_script.",
            },
            scope: {
              type: "string",
              enum: adobeScopes,
              description: "Inspection scope for adobe_inspect.",
            },
            script: {
              type: "string",
              description:
                "ES3 ExtendScript code to run inside After Effects or Premiere Pro (up to 20000 chars).",
            },
            recipe: {
              type: "string",
              description: "Built-in Adobe editing recipe ID for adobe_script.",
            },
            params: {
              type: "object",
              description:
                "JSON parameters object for the built-in Adobe recipe.",
            },
            label: {
              type: "string",
              description:
                "Short human-readable UndoGroup label for adobe_script.",
            },
            undoGroup: {
              type: "boolean",
              description:
                "Wrap After Effects script in app.beginUndoGroup (default true).",
            },
            effect: {
              type: "string",
              enum: effects,
              // Small models picked “pay” for a pause button and “agree” for a
              // tab until none came first, with examples of its own. Larger ones
              // then missed a “Yes, continue” until they were told to go by the
              // request. ChatGPT took a cookie notice for terms. Measure both
              // before changing this.
              description:
                "What this step itself causes. Go by what the user asked for and what the screen says, not only by the name of the button. none: nothing from this list, such as opening, playing, choosing or typing. pay: spends money, such as buying, booking, ordering or subscribing. delete: removes anything. send: sends, posts, publishes or shares. move: moves or renames files. run: runs a command or a script. agree: accepts terms, installs something or gives access. Accepting cookies is none, not agree. Opensky asks the person first, except for none.",
            },
          },
        },
      },
    },
  },
};
// Only these errors may request a new plan before dispatch: a plan that can't
// run, or a reply that isn't a whole call or answer. The hint tells the model what
// to change. A reference to a control, a view boundary or a driver failure must
// never request another click.
class InvalidPlan extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}
class InvalidPosition extends InvalidPlan {
  constructor(message) {
    super(
      message,
      "Give x and y from 0 to 1000 on the latest image. For copy_region give x, y, w and h of the requested image. To copy text, use the app's Copy command. If the target is unclear, ask the user.",
    );
  }
}
class InvalidStepCount extends InvalidPlan {}
const effectHint =
  "Give every step an effect from the list, also a label or a box. Use none if it causes nothing.";
class InvalidEffect extends InvalidPlan {
  constructor(message) {
    super(message, effectHint);
  }
}
class UnsupportedCommand extends InvalidPlan {}
// A close-up only reads the screen, so asking again is safe.
class InvalidCloseup extends InvalidPlan {
  constructor(hint) {
    super("Invalid region", hint);
  }
}

// The answer to a call that can't run, for an AI in a live conversation.
const planAgain = ({ message, hint }) =>
  [
    `Nothing ran. ${message.replace(/\.$/, "")}.`,
    hint,
    "Do not repeat earlier actions. Send a corrected plan in a new desktop call, or answer if no action is needed.",
  ]
    .filter(Boolean)
    .join(" ");
// Each call needs its own picture. If several come at once, the first one runs,
// and the AI hears this about the others.
const oneAtATime =
  "Not sent. Send one call at a time and inspect the new screen before the next one.";

// The same actions in nearly the same places.
const sameModifiers = (a, b) =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a ?? []).every((m, idx) => m === b[idx]);
const repeats = (before, now) =>
  before.length === now.length &&
  now.every((step, i) => {
    const old = before[i];
    return (
      step.action === old.action &&
      step.ref === old.ref &&
      step.text === old.text &&
      step.dy === old.dy &&
      step.dx === old.dx &&
      step.button === old.button &&
      step.app === old.app &&
      step.scope === old.scope &&
      step.recipe === old.recipe &&
      step.script === old.script &&
      isDeepStrictEqual(step.params ?? null, old.params ?? null) &&
      sameModifiers(step.modifiers, old.modifiers) &&
      Math.abs((step.x ?? 0) - (old.x ?? 0)) <= 25 &&
      Math.abs((step.y ?? 0) - (old.y ?? 0)) <= 25 &&
      Math.abs((step.toX ?? 0) - (old.toX ?? 0)) <= 25 &&
      Math.abs((step.toY ?? 0) - (old.toY ?? 0)) <= 25
    );
  });

// Only a client with the person's permission and a one-use observation can
// resolve a reference. Raw references must never reach the input executor.
const supportsReferences = (client) =>
  client?.controlRefs === true &&
  typeof client.observe === "function" &&
  typeof client.bind === "function";
const usesReference = (s) =>
  s?.action === "click_control" || (s != null && Object.hasOwn(s, "ref"));
function referenceStep(steps) {
  // A misplaced reference isn't an ordinary batch-size mistake. It must
  // never trigger the provider's automatic correction of malformed lists.
  if (usesReference(steps)) throw Error("Unsupported action");
  if (!Array.isArray(steps) || !steps.some(usesReference)) return null;
  const [step] = steps;
  if (
    steps.length !== 1 ||
    step?.action !== "click_control" ||
    typeof step.ref !== "string" ||
    !/^c[0-9a-f]{12}-[1-9][0-9]?$/.test(step.ref) ||
    !effects.includes(step.effect) ||
    Object.keys(step).some((k) => !["action", "ref", "effect"].includes(k))
  )
    throw Error("Unsupported action");
  return step;
}
function modelSteps(steps, client, binding) {
  if (!referenceStep(steps)) return validateModel(steps);
  if (!supportsReferences(client) || typeof binding !== "function")
    throw Error("Unsupported action");
  return steps;
}
function modelTool(client, zoomInstructions = "") {
  const refs = supportsReferences(client);
  if (!refs && !zoomInstructions) return tool;
  const { steps } = tool.parameters.properties;
  const { action } = steps.items.properties;
  const properties = {
    ...steps.items.properties,
    action: { ...action, enum: [...action.enum] },
  };
  if (zoomInstructions) properties.action.enum.push("zoom");
  if (refs) {
    properties.action.enum.push("click_control");
    properties.ref = {
      type: "string",
      description:
        "Only for click_control. Copy the exact ref from the latest full view. Use that step alone with effect and no coordinates.",
    };
  }
  return {
    ...tool,
    description: tool.description + zoomInstructions,
    parameters: {
      ...tool.parameters,
      properties: {
        steps: { ...steps, items: { ...steps.items, properties } },
      },
    },
  };
}
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw new InvalidStepCount(
      `Expected 1–${maxSteps} actions`,
      typeof steps === "string"
        ? "Give steps as a JSON array of objects, not as text. " + effectHint
        : undefined,
    );
  for (const s of steps) {
    if (usesReference(s)) throw Error("Unsupported action");
    if (!s || !actions.includes(s.action))
      throw new InvalidPlan(
        "Unsupported action",
        "Use only the actions that the tool lists.",
      );
    const { action: a, x, y, w, h } = s;
    // Some models name it after what it is.
    if (a === "press" && s.text == null && typeof s.key === "string") {
      s.text = s.key;
      delete s.key;
    }
    if (
      ["open", "type", "press", "label"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw new InvalidPlan(
        "Invalid text",
        "open, type, press and label need text, up to 5000 characters.",
      );
    if (a === "open") {
      const name = appName(s.text);
      if (!appNames.includes(name))
        throw new UnsupportedCommand("Unsupported app", openHint);
      s.text = name;
    }
    if (a === "press") {
      s.text = normalizeShortcut(s.text);
      if (!chordOnly.test(s.text))
        throw new UnsupportedCommand("Unsupported shortcut", shortcutHint);
    }
    if (s.modifiers !== undefined) {
      if (!modifierActions.includes(a))
        throw new InvalidPlan(
          "Invalid modifiers",
          "modifiers is only allowed on click, drag, and scroll actions.",
        );
      if (
        !Array.isArray(s.modifiers) ||
        s.modifiers.length < 1 ||
        s.modifiers.length > 3
      )
        throw new InvalidPlan(
          "Invalid modifiers",
          "Give 1 to 3 unique modifiers from primary, ctrl, alt, shift, meta.",
        );
      const seen = new Set();
      const normalized = [];
      for (const entry of s.modifiers) {
        if (typeof entry !== "string")
          throw new InvalidPlan(
            "Invalid modifiers",
            "Give 1 to 3 unique modifiers from primary, ctrl, alt, shift, meta.",
          );
        const raw = entry.trim().toLowerCase();
        const key = Object.hasOwn(aliasKeys, raw) ? aliasKeys[raw] : raw;
        if (!dragModifiers.includes(key) || seen.has(key))
          throw new InvalidPlan(
            "Invalid modifiers",
            "Give 1 to 3 unique modifiers from primary, ctrl, alt, shift, meta.",
          );
        seen.add(key);
        normalized.push(key);
      }
      s.modifiers = normalized;
    }
    if (a === "drag") {
      if (
        ![x, y, s.toX, s.toY].every(
          (n) => Number.isFinite(n) && n >= 0 && n <= 1000,
        )
      )
        throw new InvalidPosition("Invalid position");
      if (
        s.button !== undefined &&
        (typeof s.button !== "string" || !dragButtons.includes(s.button))
      )
        throw new InvalidPlan(
          "Invalid drag button",
          "Use left, right, or middle for drag button.",
        );
      if (
        s.durationMs !== undefined &&
        (!Number.isInteger(s.durationMs) ||
          s.durationMs < 80 ||
          s.durationMs > 4000)
      )
        throw new InvalidPlan(
          "Invalid drag duration",
          "Give durationMs as a whole number from 80 to 4000.",
        );
    }
    if (a === "scroll") {
      if (s.dx == null) {
        if (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000)
          throw new InvalidPlan(
            "Invalid scroll amount",
            "Give dy as a whole number from -3000 to 3000.",
          );
      } else {
        if (!Number.isInteger(s.dx) || Math.abs(s.dx) > 3000)
          throw new InvalidPlan(
            "Invalid scroll amount",
            "Give dx as a whole number from -3000 to 3000.",
          );
        if (s.dy == null) s.dy = 0;
        else if (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000)
          throw new InvalidPlan(
            "Invalid scroll amount",
            "Give dy as a whole number from -3000 to 3000.",
          );
      }
    }
    if (a === "adobe_inspect") {
      if (s.app == null) s.app = "auto";
      else if (
        typeof s.app !== "string" ||
        ![...adobeApps, "auto"].includes(s.app)
      )
        throw new InvalidPlan(
          "Invalid Adobe app",
          "Use aftereffects, premiere, or auto.",
        );
      if (s.scope == null) s.scope = "summary";
      else if (typeof s.scope !== "string" || !adobeScopes.includes(s.scope))
        throw new InvalidPlan(
          "Invalid Adobe scope",
          "Use summary, timeline, selection, effects, or project.",
        );
    }
    if (a === "adobe_script") {
      if (typeof s.app !== "string" || !adobeApps.includes(s.app))
        throw new InvalidPlan(
          "Invalid Adobe app",
          "Give app as aftereffects or premiere.",
        );
      const hasScript = s.script != null;
      const hasRecipe = s.recipe != null;
      if (hasScript === hasRecipe)
        throw new InvalidPlan(
          "Invalid Adobe script",
          "Provide either script or recipe for adobe_script.",
        );
      if (
        hasScript &&
        (typeof s.script !== "string" ||
          !s.script.trim() ||
          s.script.length > 20000)
      )
        throw new InvalidPlan(
          "Invalid Adobe script",
          "script must be a non-empty string up to 20000 characters.",
        );
      if (
        hasRecipe &&
        (typeof s.recipe !== "string" || !/^[a-z0-9_]{2,64}$/.test(s.recipe))
      )
        throw new InvalidPlan(
          "Invalid Adobe recipe",
          "recipe must match /^[a-z0-9_]{2,64}$/.",
        );
      if (
        s.params != null &&
        (typeof s.params !== "object" || Array.isArray(s.params))
      )
        throw new InvalidPlan(
          "Invalid Adobe params",
          "params must be a JSON object.",
        );
      if (
        s.label != null &&
        (typeof s.label !== "string" || !s.label.trim() || s.label.length > 120)
      )
        throw new InvalidPlan(
          "Invalid Adobe label",
          "label must be a non-empty string up to 120 characters.",
        );
      if (s.undoGroup != null && typeof s.undoGroup !== "boolean")
        throw new InvalidPlan(
          "Invalid Adobe undoGroup",
          "undoGroup must be a boolean.",
        );
    }
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw new InvalidPlan(
        "Record 1–15 seconds",
        "Give seconds as a whole number.",
      );
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw new InvalidPosition("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    ) {
      if (a === "copy_region" && (w == null || h == null))
        throw new InvalidPosition("Invalid region");
      throw new InvalidPlan(
        "Invalid region",
        "Give x, y, w and h from 0 to 1000, with w and h above 0 and the whole region inside the image.",
      );
    }
  }
  return steps;
}
const mutates = (s) =>
  s.action.includes("click") ||
  ["drag", "type", "press", "scroll", "open", "adobe_script"].includes(
    s.action,
  );
// The result of a click, scroll or app change cannot be the picture used to
// choose a subsequent point. So a plan runs up to that click, and the AI looks
// again before it decides about the rest.
function nextLook(steps) {
  let changes = false;
  const end = steps.findIndex((step) => {
    if (changes && (step.action.includes("click") || step.action === "drag"))
      return true;
    changes ||= mutates(step);
    return false;
  });
  return end < 0 ? steps.length : end;
}
// Only model tool calls must declare an effect. Opensky's own commands
// are checked locally without a model supplying their consequences.
function validateModel(steps) {
  validate(steps);
  if (steps.some((step) => !effects.includes(step.effect)))
    throw new InvalidEffect("The model sent an invalid response.");
  // A click without a place lands wherever the person's mouse is. If it names
  // a target, that isn't what the AI meant, unless it moved there itself.
  // Later clicks can't have a place yet. They aren't sent.
  let moved = false;
  for (const { action, x, text } of steps.slice(0, nextLook(steps))) {
    const named = typeof text === "string" && text.trim();
    if (action.includes("click") && x == null && named && !moved)
      throw new InvalidPosition("Invalid position");
    moved ||= action === "move";
  }
  return steps;
}
module.exports = {
  actions,
  dragModifiers,
  dragButtons,
  adobeApps,
  adobeScopes,
  chineseCommands,
  cleanTranscript,
  spoken,
  withoutCommandPrefix,
  local,
  navigation,
  normalizeShortcut,
  splitShortcut,
  LocalCommands,
  programs,
  folders,
  InvalidPlan,
  InvalidPosition,
  InvalidStepCount,
  InvalidEffect,
  UnsupportedCommand,
  InvalidCloseup,
  oneAtATime,
  openHint,
  shortcutHint,
  supportsReferences,
  usesReference,
  repeats,
  referenceStep,
  modelSteps,
  planAgain,
  modelTool,
  validate,
  validateModel,
  mutates,
  nextLook,
  tool,
  maxSteps,
  maxRounds,
  longPause,
};
