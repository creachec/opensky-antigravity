const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const design = require("../scripts/design");
const { translate } = require("../app/i18n");
const { question } = require("../app/controls/question");

const root = path.join(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

function contrastRatio(tokens, fgName, bgName, behind) {
  const parse = (name) => {
    const hex = tokens.color[name].$value.slice(1);
    const [r, g, b, a = 255] = hex.match(/../g).map((n) => parseInt(n, 16));
    return { rgb: [r, g, b], alpha: a / 255 };
  };
  const light = ([r, g, b]) =>
    [r, g, b]
      .map((n) => n / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
      .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  const over = ({ rgb, alpha }, below) =>
    rgb.map((n, i) => n * alpha + below[i] * (1 - alpha));
  const back = over(parse(bgName), behind);
  const [low, high] = [light(over(parse(fgName), back)), light(back)].sort(
    (a, b) => a - b,
  );
  return (high + 0.05) / (low + 0.05);
}

test("LoL crimson tokens exist in tokens.json & tokens.css and pass WCAG contrast", () => {
  const tokens = JSON.parse(read("design", "tokens.json"));
  const tokensCss = read("app", "tokens.css");
  const expected = [
    "lol-surface-top",
    "lol-surface-bottom",
    "lol-surface-solid",
    "lol-accent",
    "lol-glow",
    "lol-well",
  ];
  for (const name of expected) {
    assert.ok(tokens.color[name]?.$value, `missing color token ${name}`);
    assert.ok(
      tokensCss.includes(`--color-${name}: ${tokens.color[name].$value};`),
      `app/tokens.css missing --color-${name}`,
    );
  }
  const requiredPairs = [
    ["text", "lol-surface-top", 7],
    ["text-2", "lol-surface-top", 4.5],
    ["text", "lol-accent", 4.5],
    ["warn", "lol-surface-top", 4.5],
  ];
  for (const [fg, bg, min] of requiredPairs) {
    assert.ok(
      tokens.contrast.pairs.some(
        ([a, b, least]) => a === fg && b === bg && least >= min,
      ),
      `tokens.json contrast.pairs missing [${fg}, ${bg}, ${min}]`,
    );
    for (const behind of [
      [255, 255, 255],
      [0, 0, 0],
    ]) {
      const ratio = contrastRatio(tokens, fg, bg, behind);
      assert.ok(
        ratio >= min,
        `${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 < ${min}:1`,
      );
    }
  }
});

test("LoL theme & approval preview stylesheets contain zero raw design values", () => {
  for (const file of [
    "app/ui.css",
    "app/bar.css",
    "app/controls/review.css",
    "app/controls/review.html",
  ]) {
    assert.equal(
      design.raw(read(file)),
      0,
      `${file} must not contain raw colors, font sizes, or border radii`,
    );
  }
  const barCss = read("app", "bar.css");
  assert.match(barCss, /#bar::before\s*\{[\s\S]*opacity:\s*0;/);
  assert.match(
    barCss,
    /#bar::before\s*\{[\s\S]*transition:\s*opacity var\(--motion-arrive\) var\(--ease-out\);/,
  );
  assert.match(barCss, /#bar\.lol-mode::before[\s\S]*opacity:\s*1;/);
  assert.match(barCss, /var\(--color-lol-glow\)/);
  assert.match(
    barCss,
    /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\)[\s\S]*var\(--color-lol-surface-solid\)/,
  );
  const uiCss = read("app", "ui.css");
  assert.match(uiCss, /--lol-surface:\s*linear-gradient/);
  assert.match(uiCss, /\.rnd\.mic::before[\s\S]*var\(--color-lol-accent\)/);
  assert.match(uiCss, /\.lol-mode \.rnd\.mic::before[\s\S]*opacity:\s*1;/);
});

function loadBar() {
  const elements = new Map();
  const sent = [];
  let emit;
  function makeClassList() {
    const classes = new Set();
    return {
      toggle: (name, on) =>
        on === undefined
          ? classes.has(name)
            ? (classes.delete(name), false)
            : (classes.add(name), true)
          : (classes[on ? "add" : "delete"](name), Boolean(on)),
      contains: (name) => classes.has(name),
    };
  }
  function element(id, children = []) {
    const attributes = {};
    return {
      id,
      value: "",
      placeholder: "",
      textContent: "",
      children,
      dataset: {},
      style: {
        setProperty(name, value) {
          this[name] = value;
        },
      },
      offsetHeight: 42,
      offsetWidth: 80,
      scrollTop: 0,
      hidden: ["sheet", "settings"].includes(id),
      classList: makeClassList(),
      get firstChild() {
        return this.children[0];
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = nodes;
      },
      setAttribute: (name, value) => (attributes[name] = value),
      getAttribute: (name) => attributes[name],
      removeAttribute: (name) => delete attributes[name],
      matches: () => false,
      querySelector: () => null,
      getContext: () => ({ measureText: (t) => ({ width: t.length * 7 }) }),
      focus() {
        if (!this.hidden) sandbox.document.activeElement = this;
      },
      closest(selector) {
        return selector === "[hidden]" && this.hidden ? this : null;
      },
    };
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element(id));
    return elements.get(id);
  };
  const h = (tag, all, ...children) => {
    const { style: _, ...props } = all || {};
    const localName = tag.split(/[.#]/)[0];
    const node = element(tag, children.flat().filter(Boolean));
    return Object.assign(node, { localName }, props);
  };
  const docEl = { classList: makeClassList(), dataset: {} };
  const sandbox = {
    document: {
      documentElement: docEl,
      activeElement: null,
      getElementById: get,
      querySelector: () => null,
      createElement: (tag) => element(tag),
    },
    screen: { availHeight: 900 },
    getComputedStyle: () => ({ font: "14px sans-serif" }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance: { now: () => Date.now() },
    ResizeObserver: class {
      observe() {}
    },
    navigator: { mediaDevices: {} },
    Wave: class {
      start() {}
      stop() {}
      set() {}
    },
    loudness: () => 0,
    draw: (name) => element(name),
    drawScreen: () => "",
    h,
    btn: (kind, label, onclick) => h("button." + kind, { onclick }, label),
    two: (...buttons) => h(".two", null, ...buttons),
    reason: (error) => error.message,
    sky: {
      send: (name, ...args) => name !== "resize" && sent.push([name, ...args]),
      invoke: async () => ({}),
      on: (name, fn) => {
        if (name === "ui") emit = fn;
      },
    },
    tr: (text, values) => translate("en", text, values),
    closeSettings() {},
    openSettings() {
      sandbox.closeSheet();
    },
  };
  vm.runInNewContext(read("app", "bar.js"), sandbox, { filename: "bar.js" });
  const textOf = (node) =>
    typeof node === "string"
      ? node
      : node.textContent + node.children.map(textOf).join("");
  return {
    get,
    docEl,
    sent,
    active: () => sandbox.document.activeElement,
    text: (id) => textOf(get(id)),
    ui: (name, data) => emit(name, data),
  };
}

test("bar smoothly toggles .lol-mode and shows proactive LoL alerts without stealing focus", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { get, docEl, sent, active, text, ui } = loadBar();
  const bar = get("bar");
  const sheet = get("sheet");
  const prompt = get("prompt");

  assert.equal(bar.classList.contains("lol-mode"), false);
  assert.equal(docEl.classList.contains("lol-mode"), false);

  await ui("lolMode", { active: true, role: "ADC", champion: "Jinx" });
  assert.equal(bar.classList.contains("lol-mode"), true);
  assert.equal(docEl.classList.contains("lol-mode"), true);
  assert.equal(bar.dataset.lolRole, "ADC");
  assert.equal(bar.dataset.lolChampion, "Jinx");
  assert.equal(sheet.hidden, true);

  // Proactive alert opens compact reply sheet without stealing focus or injecting HTML.
  await ui("lolMode", {
    active: true,
    role: "ADC",
    champion: "Jinx",
    title: "Objective",
    alert: "**Dragon** spawns in 45s — <img src=x onerror=alert(1)>",
    urgent: true,
    alertMs: 4000,
  });
  assert.equal(active(), null);
  assert.equal(sheet.hidden, false);
  assert.equal(sheet.dataset.kind, "lol-alert");
  assert.equal(bar.classList.contains("lol-urgent"), true);
  assert.equal(get("close-reply").hidden, false);
  assert.match(text("sheet"), /ObjectiveDragon spawns in 45s/);
  assert.ok(text("sheet").includes("<img src=x onerror=alert(1)>"));
  const bodyNode = sheet.children.at(-1);
  assert.equal(bodyNode.classList.contains("lol-alert"), true);
  assert.equal(bodyNode.classList.contains("urgent"), true);
  assert.match(text("live"), /Objective\. Dragon spawns in 45s/);

  // Auto-dismiss cleans up sheet and urgent ring.
  t.mock.timers.tick(4000);
  assert.equal(sheet.hidden, true);
  assert.equal(bar.classList.contains("lol-urgent"), false);

  // Dismissing a LoL alert via close button keeps the bar visible (no hide IPC).
  await ui("lolAlert", { text: "Reset for Baron vision", alertMs: 0 });
  assert.equal(sheet.hidden, false);
  get("close-reply").onclick();
  assert.equal(sheet.hidden, true);
  assert.deepEqual(sent, []);

  // Compact inline alert displays without opening the sheet and clears when LoL mode ends.
  await ui("lolMode", {
    active: true,
    alert: "Enemy jungler spotted top",
    compact: true,
    alertMs: 0,
  });
  assert.equal(sheet.hidden, true);
  assert.equal(prompt.placeholder, "Enemy jungler spotted top");

  await ui("lolMode", { active: false });
  assert.equal(bar.classList.contains("lol-mode"), false);
  assert.equal(docEl.classList.contains("lol-mode"), false);
  assert.equal(bar.dataset.lolRole, undefined);
  assert.equal(bar.dataset.lolChampion, undefined);
  assert.equal(prompt.placeholder, "Ask Opensky…");
});

test("proactive LoL alert never clobbers Settings, typed drafts, or approval waits", async () => {
  const { get, ui } = loadBar();
  const sheet = get("sheet");

  // User typing a command draft.
  get("prompt").value = "check my build";
  await ui("lolMode", { active: true, alert: "Wave crashing" });
  assert.equal(get("bar").classList.contains("lol-mode"), true);
  assert.equal(sheet.hidden, true);
  get("prompt").value = "";

  // Waiting for an approval.
  await ui("review", true);
  await ui("lolAlert", { text: "Herald up" });
  assert.equal(sheet.hidden, true);
  await ui("review", false);

  // Settings open.
  get("settings").hidden = false;
  await ui("lolAlert", { text: "Baron spawning" });
  assert.equal(sheet.hidden, true);
  get("settings").hidden = true;

  // L4: Non-urgent LoL alert never overwrites an open reply sheet, while urgent alerts can.
  await ui("end", { kind: "reply", text: "Your build answer stays visible" });
  assert.equal(sheet.hidden, false);
  assert.equal(sheet.dataset.kind, "reply");
  await ui("lolAlert", { text: "Ward river soon", urgent: false, alertMs: 0 });
  assert.equal(sheet.dataset.kind, "reply");
  await ui("lolAlert", { text: "Gank mid now!", urgent: true, alertMs: 0 });
  assert.equal(sheet.dataset.kind, "lol-alert");
});

function loadReview({
  proposal,
  naturalWidth = 320,
  naturalHeight = 104,
  detailsHeight = 0,
  codeHeight = 0,
} = {}) {
  const sent = [];
  const handlers = {};
  const elements = {};
  const makeEl = (id) => {
    const attrs = {};
    const el = {
      id,
      hidden: [
        "adobe-meta",
        "script-code",
        "picture",
        "ring",
        "drag-overlay",
      ].includes(id),
      textContent: "",
      className: "",
      style: {},
      scrollHeight:
        id === "details"
          ? detailsHeight
          : id === "script-code"
            ? codeHeight
            : 0,
      clientHeight: 0,
      scrollTop: 0,
      setAttribute: (name, value) => (attrs[name] = String(value)),
      getAttribute: (name) => attrs[name],
      attrs,
    };
    if (id === "preview") {
      el.decode = async () => {};
      el.naturalWidth = naturalWidth;
      el.naturalHeight = naturalHeight;
    }
    return el;
  };
  const get = (id) => (elements[id] ??= makeEl(id));
  vm.runInNewContext(
    read("app", "controls", "review-preload.js"),
    {
      document: {
        documentElement: { classList: { add() {} } },
        getElementById: get,
        querySelector: () => ({
          getBoundingClientRect: () => ({ height: 240 }),
        }),
      },
      require(name) {
        assert.equal(name, "electron");
        return {
          ipcRenderer: {
            on: (name, handler) => (handlers[name] = handler),
            once: (name, handler) => (handlers[name] = handler),
            send: (...args) => sent.push(args),
          },
        };
      },
    },
    { filename: "review-preload.js" },
  );
  const ready = handlers.proposal({}, proposal);
  return {
    sent,
    elements,
    get,
    ready,
    page: (pages) => handlers.page({}, pages),
  };
}

test("review preload never uses innerHTML or unsafe HTML insertion APIs", () => {
  const src = read("app", "controls", "review-preload.js");
  assert.doesNotMatch(
    src,
    /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/,
  );
  const html = read("app", "controls", "review.html");
  assert.match(html, /id="drag-overlay"/);
  assert.match(html, /id="adobe-meta"/);
  assert.match(html, /id="script-code"/);
});

test("review preview renders drag SVG trajectory arrow for horizontal, vertical, and zero-length drags", async () => {
  // Horizontal drag on a 320x104 crop.
  {
    const { get, ready } = loadReview({
      naturalWidth: 320,
      naturalHeight: 104,
      proposal: {
        title: "Drag here?",
        details: "Opensky will drag in Premiere Pro. →",
        no: "Cancel",
        yes: "Allow",
        picture: "data:image/png;base64,sample",
        marker: { x: 40, y: 52, toX: 280, toY: 52 },
      },
    });
    await ready;
    assert.equal(get("ring").hidden, true);
    assert.equal(get("drag-overlay").hidden, false);
    assert.equal(get("drag-start").attrs.cx, "40.0");
    assert.equal(get("drag-start").attrs.cy, "52.0");
    assert.equal(get("drag-end").attrs.cx, "280.0");
    assert.equal(get("drag-end").attrs.cy, "52.0");
    assert.equal(get("drag-line").attrs.x1, "40.0");
    assert.equal(get("drag-line").attrs.y1, "52.0");
    assert.equal(get("drag-head").hidden, false);
    assert.match(get("drag-head").attrs.points, /^276\.0,52\.0 /);
  }

  // Tall vertical drag (200x600 crop) fits both endpoints inside 320x104 viewBox.
  {
    const { get, ready } = loadReview({
      naturalWidth: 200,
      naturalHeight: 600,
      proposal: {
        title: "Drag here?",
        details: "Opensky will drag. ↓",
        no: "Cancel",
        yes: "Allow",
        picture: "data:image/png;base64,sample",
        marker: { x: 100, y: 40, toX: 100, toY: 560 },
      },
    });
    await ready;
    const y1 = Number(get("drag-start").attrs.cy);
    const y2 = Number(get("drag-end").attrs.cy);
    const x1 = Number(get("drag-start").attrs.cx);
    assert.ok(x1 >= 0 && x1 <= 320);
    assert.ok(y1 >= 0 && y1 < y2 && y2 <= 104);
    assert.equal(get("drag-head").hidden, false);
  }

  // Zero-distance drag hides arrowhead cleanly with no NaN.
  {
    const { get, ready } = loadReview({
      proposal: {
        title: "Drag here?",
        details: "Opensky will drag.",
        no: "Cancel",
        yes: "Allow",
        picture: "data:image/png;base64,sample",
        marker: { x: 80, y: 50, toX: 80, toY: 50 },
      },
    });
    await ready;
    assert.equal(get("drag-head").hidden, true);
    assert.equal(get("drag-line").attrs.x2, "80.0");
    assert.equal(get("drag-line").attrs.y2, "50.0");
  }

  // Ordinary click still uses #ring and hides #drag-overlay.
  {
    const { get, ready } = loadReview({
      proposal: {
        title: "Click here?",
        details: "Check picture.",
        no: "Cancel",
        yes: "Allow",
        picture: "data:image/png;base64,sample",
        marker: { x: 100, y: 50 },
      },
    });
    await ready;
    assert.equal(get("ring").hidden, false);
    assert.equal(get("drag-overlay").hidden, true);
  }
});

test("review preview renders Adobe badge + monospace ExtendScript safely via textContent and enforces scroll-to-bottom", async () => {
  const tr = (text, values) => translate("en", text, values);
  const rawScript =
    'app.beginUndoGroup("Fade");\n// <img src=x onerror=alert(1)>\n' +
    "var x = 1;\n".repeat(40) +
    "app.endUndoGroup();";
  const words = question(
    {
      step: {
        action: "adobe_script",
        app: "aftereffects",
        label: "Add fade in",
        script: rawScript,
      },
      kind: "run",
      adobeAnalysis: {
        risk: "low",
        undoable: true,
        reasons: [],
        code: rawScript,
      },
    },
    tr,
    { keys: "Ctrl + Shift + Enter", platform: "win32" },
  );

  const { sent, get, ready, page } = loadReview({
    detailsHeight: 40,
    codeHeight: 900,
    proposal: {
      ...words,
      locale: "en",
      platform: "win32",
      waiting: "Waiting for you",
      stop: "Stop",
      scroll: "Scroll to the end first",
    },
  });
  await ready;

  // Metadata strip shows After Effects + Undoable (Ctrl+Z) with ok mark.
  assert.equal(get("adobe-meta").hidden, false);
  assert.equal(get("adobe-meta").className, "");
  assert.equal(get("adobe-app").textContent, "After Effects");
  assert.equal(get("adobe-badge-text").textContent, "Undoable (Ctrl+Z)");
  assert.equal(get("adobe-mark").className, "st ok");

  // Script code rendered via textContent without duplicating code inside #details.
  // M4: LLM-supplied step.label is NEVER shown for custom step.script.
  assert.equal(get("script-code").hidden, false);
  assert.ok(
    get("script-code").textContent.includes("<img src=x onerror=alert(1)>"),
  );
  assert.equal(
    get("details").textContent.includes("app.beginUndoGroup"),
    false,
  );
  assert.equal(get("details").textContent.includes("Add fade in"), false);
  assert.match(get("details").textContent, /Undoable with Ctrl\+Z/);

  // Long ExtendScript must be scrolled to bottom before Allow enables!
  assert.notEqual(get("allow").disabled, false);
  assert.equal(get("how").textContent, "Scroll to the end first");
  assert(!sent.some(([name]) => name === "opensky:read"));

  get("details").clientHeight = 40;
  get("script-code").clientHeight = 160;
  page(1);
  assert.equal(get("script-code").scrollTop, 136);
  get("script-code").onscroll();
  assert(!sent.some(([name]) => name === "opensky:read"));

  get("script-code").scrollTop = 900;
  get("script-code").onscroll();
  assert.equal(get("allow").disabled, false);
  assert.equal(get("how").textContent, words.how);
  assert.deepEqual(sent.at(-1), ["opensky:read"]);

  // Built-in recipe displays its verified recipe ID and forwards translated badgeText.
  const recipeWords = question(
    {
      step: {
        action: "adobe_script",
        app: "aftereffects",
        recipe: "ae_easy_ease",
        label: "Ignored LLM label",
      },
      kind: "run",
      adobeAnalysis: {
        risk: "edit",
        undoable: true,
        reasons: [],
        code: "app.beginUndoGroup('Easy Ease'); app.endUndoGroup();",
      },
    },
    (text, values) =>
      text === "Undoable (Ctrl+Z)"
        ? "Desfazível (Ctrl+Z)"
        : translate("en", text, values),
    { keys: "Ctrl + Shift + Enter", platform: "win32" },
  );
  const recipeView = loadReview({
    proposal: {
      ...recipeWords,
      locale: "pt-BR",
      platform: "win32",
      waiting: "Aguardando",
      stop: "Parar",
    },
  });
  await recipeView.ready;
  assert.equal(
    recipeView.get("adobe-badge-text").textContent,
    "Desfazível (Ctrl+Z)",
  );
  assert.match(recipeView.get("details").textContent, /ae_easy_ease/);
  assert.doesNotMatch(
    recipeView.get("details").textContent,
    /Ignored LLM label/,
  );
});

test("review preview flags high-risk Adobe script and uses Cmd+Z label on macOS", async () => {
  const highRisk = loadReview({
    proposal: {
      title: "Delete or modify files via After Effects script?",
      details: "Remove cache\nHigh-risk script — check carefully\n• File I/O",
      code: "new File('/tmp/a').remove();",
      adobe: {
        app: "After Effects",
        risk: "high",
        undoable: false,
        reasons: ["File I/O"],
        label: "Remove cache",
      },
      no: "Keep it",
      yes: "Allow",
      how: "⌘ ⇧ Return allows.",
      platform: "darwin",
      locale: "en",
    },
  });
  await highRisk.ready;
  assert.equal(highRisk.get("adobe-meta").className, "high-risk");
  assert.equal(highRisk.get("adobe-badge-text").textContent, "High-risk");
  assert.equal(highRisk.get("adobe-mark").className, "st no");
  assert.equal(highRisk.get("allow").disabled, false);

  const macUndo = loadReview({
    proposal: {
      title: "Run script in After Effects?",
      details: "",
      code: "app.beginUndoGroup('x'); app.endUndoGroup();",
      adobe: {
        app: "After Effects",
        risk: "low",
        undoable: true,
        reasons: ["Applies fade"],
        label: "Fade layer",
      },
      no: "Don’t run",
      yes: "Allow",
      how: "⌘ ⇧ Return allows.",
      platform: "darwin",
      locale: "en",
    },
  });
  await macUndo.ready;
  assert.equal(macUndo.get("adobe-badge-text").textContent, "Undoable (⌘Z)");
  assert.match(
    macUndo.get("details").textContent,
    /Fade layer\n• Applies fade/,
  );
});
