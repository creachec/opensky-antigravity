const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");

const {
  actions,
  dragModifiers,
  dragButtons,
  adobeApps,
  adobeScopes,
  tool,
  validate,
  validateModel,
  local,
  normalizeShortcut,
  splitShortcut,
  mutates,
  nextLook,
  repeats,
  InvalidPlan,
  InvalidPosition,
  UnsupportedCommand,
} = require("../app/commands");
const { View, translate, zoomInstructions } = require("../app/zoom");
const { windowsApps, openWindowsApp } = require("../app/windows-apps");
const { cost, needsNumber, adobeHostPattern } = require("../app/controls/cost");
const { question, keyNames } = require("../app/controls/question");
const { translate: i18nTranslate } = require("../app/i18n");

const tr = (text, values) => i18nTranslate("en", text, values);

test("commands schema exposes new creative actions, enums and properties", () => {
  for (const name of ["middle_click", "drag", "adobe_inspect", "adobe_script"])
    assert.ok(actions.includes(name), name);
  assert.deepEqual(dragModifiers, ["primary", "ctrl", "alt", "shift", "meta"]);
  assert.deepEqual(dragButtons, ["left", "right", "middle"]);
  assert.deepEqual(adobeApps, ["aftereffects", "premiere"]);
  assert.deepEqual(adobeScopes, [
    "summary",
    "timeline",
    "selection",
    "effects",
    "project",
  ]);
  const props = tool.parameters.properties.steps.items.properties;
  assert.deepEqual(props.action.enum, actions);
  assert.deepEqual(props.button.enum, dragButtons);
  assert.deepEqual(props.modifiers.items.enum, dragModifiers);
  assert.equal(props.modifiers.maxItems, 3);
  assert.equal(props.durationMs.minimum, 80);
  assert.equal(props.durationMs.maximum, 4000);
  assert.equal(props.dx.minimum, -3000);
  assert.equal(props.dx.maximum, 3000);
  assert.deepEqual(props.app.enum, ["aftereffects", "premiere", "auto"]);
  assert.deepEqual(props.scope.enum, adobeScopes);
  assert.equal(props.toX.maximum, 1000);
  assert.equal(props.toY.maximum, 1000);
  assert.equal(props.script.type, "string");
  assert.equal(props.recipe.type, "string");
  assert.equal(props.params.type, "object");
  assert.equal(props.label.type, "string");
  assert.equal(props.undoGroup.type, "boolean");
});

test("validate accepts valid drag, middle_click, modified click/scroll and horizontal scroll", () => {
  const [drag] = validate([
    {
      action: "drag",
      x: 100,
      y: 200,
      toX: 800,
      toY: 200,
      button: "middle",
      durationMs: 450,
      modifiers: ["opt", "Shift"],
      effect: "none",
    },
  ]);
  assert.deepEqual(drag.modifiers, ["alt", "shift"]);

  validate([
    { action: "drag", x: 0, y: 0, toX: 1000, toY: 1000, durationMs: 80 },
    { action: "drag", x: 50, y: 50, toX: 60, toY: 60, durationMs: 4000 },
  ]);

  const [mid] = validate([
    { action: "middle_click", x: 400, y: 300, modifiers: ["cmd"] },
  ]);
  assert.deepEqual(mid.modifiers, ["primary"]);
  validate([{ action: "middle_click" }]);

  const [click] = validate([
    { action: "click", x: 120, y: 340, modifiers: ["Control", "Win"] },
  ]);
  assert.deepEqual(click.modifiers, ["ctrl", "meta"]);

  const [hScroll] = validate([
    { action: "scroll", dx: 400, modifiers: ["alt"] },
  ]);
  assert.equal(hScroll.dx, 400);
  assert.equal(hScroll.dy, 0);
  assert.deepEqual(hScroll.modifiers, ["alt"]);

  const [bothScroll] = validate([{ action: "scroll", dx: -120, dy: 240 }]);
  assert.equal(bothScroll.dx, -120);
  assert.equal(bothScroll.dy, 240);
});

test("validate rejects invalid drag, modifiers, scroll dx/dy and unnamed model middle_click", () => {
  for (const step of [
    { action: "drag", x: 10, y: 10, toX: 20 },
    { action: "drag", x: 10, y: 10, toX: -1, toY: 20 },
    { action: "drag", x: 10, y: 10, toX: 1001, toY: 20 },
    { action: "drag", x: NaN, y: 10, toX: 20, toY: 20 },
    { action: "drag", x: 10, y: 10, toX: 20, toY: Infinity },
  ])
    assert.throws(() => validate([step]), InvalidPosition);

  for (const step of [
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, button: "extra" },
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, button: null },
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, durationMs: 79 },
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, durationMs: 4001 },
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, durationMs: 250.5 },
    { action: "drag", x: 10, y: 10, toX: 20, toY: 20, durationMs: "300" },
    { action: "click", x: 10, y: 10, modifiers: [] },
    {
      action: "click",
      x: 10,
      y: 10,
      modifiers: ["primary", "ctrl", "alt", "shift"],
    },
    { action: "click", x: 10, y: 10, modifiers: ["cmd", "primary"] },
    { action: "click", x: 10, y: 10, modifiers: ["shift", "shift"] },
    { action: "click", x: 10, y: 10, modifiers: ["enter"] },
    { action: "click", x: 10, y: 10, modifiers: ["__proto__"] },
    { action: "click", x: 10, y: 10, modifiers: [1] },
    { action: "click", x: 10, y: 10, modifiers: "shift" },
    { action: "click", x: 10, y: 10, modifiers: null },
    { action: "type", text: "hi", modifiers: ["shift"] },
    { action: "press", text: "a", modifiers: ["shift"] },
    { action: "move", x: 10, y: 10, modifiers: ["shift"] },
    { action: "wait", modifiers: ["alt"] },
    { action: "adobe_inspect", modifiers: ["alt"] },
    { action: "scroll" },
    { action: "scroll", dx: 3001 },
    { action: "scroll", dx: -3001 },
    { action: "scroll", dx: 1.5 },
    { action: "scroll", dx: NaN },
    { action: "scroll", dx: 100, dy: 3001 },
    { action: "scroll", dx: 100, dy: "50" },
  ])
    assert.throws(() => validate([step]), InvalidPlan, JSON.stringify(step));

  assert.throws(
    () =>
      validateModel([
        { action: "middle_click", text: "Timeline", effect: "none" },
      ]),
    InvalidPosition,
  );
  validateModel([
    {
      action: "middle_click",
      x: 100,
      y: 200,
      text: "Timeline",
      effect: "none",
    },
  ]);
});

test("validate checks adobe_inspect and adobe_script contracts strictly", () => {
  const [inspectDefault] = validate([{ action: "adobe_inspect" }]);
  assert.equal(inspectDefault.app, "auto");
  assert.equal(inspectDefault.scope, "summary");

  for (const app of ["aftereffects", "premiere", "auto"])
    for (const scope of adobeScopes)
      validate([{ action: "adobe_inspect", app, scope }]);

  for (const bad of [
    { action: "adobe_inspect", app: "photoshop" },
    { action: "adobe_inspect", app: "" },
    { action: "adobe_inspect", app: 1 },
    { action: "adobe_inspect", scope: "layers" },
    { action: "adobe_inspect", scope: 42 },
  ])
    assert.throws(() => validate([bad]), InvalidPlan, JSON.stringify(bad));

  validate([
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var x = 1;",
      label: "Set x",
      undoGroup: true,
    },
    {
      action: "adobe_script",
      app: "premiere",
      recipe: "add_marker",
      params: { seconds: 2.5, name: "Beat 1" },
      undoGroup: false,
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "a".repeat(20000),
    },
  ]);

  for (const bad of [
    { action: "adobe_script", script: "var a = 1;" },
    { action: "adobe_script", app: "auto", script: "var a = 1;" },
    { action: "adobe_script", app: "photoshop", script: "var a = 1;" },
    { action: "adobe_script", app: "aftereffects" },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
      recipe: "add_marker",
    },
    { action: "adobe_script", app: "aftereffects", script: "" },
    { action: "adobe_script", app: "aftereffects", script: "   \n\t " },
    { action: "adobe_script", app: "aftereffects", script: "a".repeat(20001) },
    { action: "adobe_script", app: "aftereffects", script: 123 },
    { action: "adobe_script", app: "premiere", recipe: "a" },
    { action: "adobe_script", app: "premiere", recipe: "BadName" },
    { action: "adobe_script", app: "premiere", recipe: "../escape" },
    { action: "adobe_script", app: "premiere", recipe: "a".repeat(65) },
    {
      action: "adobe_script",
      app: "premiere",
      recipe: "add_marker",
      params: [1, 2],
    },
    {
      action: "adobe_script",
      app: "premiere",
      recipe: "add_marker",
      params: "raw",
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
      label: "",
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
      label: "   ",
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
      label: "x".repeat(121),
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
      undoGroup: "yes",
    },
  ])
    assert.throws(() => validate([bad]), InvalidPlan, JSON.stringify(bad));
});

test("mutates, nextLook and repeats handle drag, middle_click and Adobe actions", () => {
  assert.equal(mutates({ action: "middle_click" }), true);
  assert.equal(mutates({ action: "drag" }), true);
  assert.equal(mutates({ action: "adobe_script" }), true);
  assert.equal(mutates({ action: "adobe_inspect" }), false);

  assert.equal(
    nextLook([
      { action: "scroll", dy: 100 },
      { action: "drag", x: 10, y: 10, toX: 50, toY: 50 },
    ]),
    1,
  );
  assert.equal(
    nextLook([
      { action: "drag", x: 10, y: 10, toX: 50, toY: 50 },
      { action: "click", x: 20, y: 20 },
    ]),
    1,
  );
  assert.equal(
    nextLook([
      { action: "adobe_script", app: "aftereffects", script: "1;" },
      { action: "middle_click", x: 20, y: 20 },
    ]),
    1,
  );
  assert.equal(
    nextLook([
      { action: "adobe_inspect", app: "auto", scope: "summary" },
      { action: "click", x: 20, y: 20 },
    ]),
    2,
  );

  const d1 = [{ action: "drag", x: 100, y: 100, toX: 200, toY: 100 }];
  const d2 = [{ action: "drag", x: 105, y: 100, toX: 210, toY: 105 }];
  const d3 = [{ action: "drag", x: 100, y: 100, toX: 400, toY: 100 }];
  const d4 = [
    { action: "drag", x: 100, y: 100, toX: 200, toY: 100, button: "middle" },
  ];
  assert.equal(repeats(d1, d2), true);
  assert.equal(repeats(d1, d3), false);
  assert.equal(repeats(d1, d4), false);

  assert.equal(
    repeats(
      [{ action: "scroll", dx: 100, dy: 0 }],
      [{ action: "scroll", dx: -100, dy: 0 }],
    ),
    false,
  );
  assert.equal(
    repeats(
      [{ action: "adobe_script", app: "aftereffects", script: "a();" }],
      [{ action: "adobe_script", app: "aftereffects", script: "b();" }],
    ),
    false,
  );
  assert.equal(
    repeats(
      [
        {
          action: "adobe_script",
          app: "premiere",
          recipe: "add_marker",
          params: { t: 1 },
        },
      ],
      [
        {
          action: "adobe_script",
          app: "premiere",
          recipe: "add_marker",
          params: { t: 2 },
        },
      ],
    ),
    false,
  );
  assert.equal(
    repeats(
      [{ action: "adobe_script", app: "aftereffects", script: "a();" }],
      [{ action: "adobe_script", app: "aftereffects", script: "a();" }],
    ),
    true,
  );
});

test("pro editing keys normalize cleanly while malformed plus chords stay rejected", () => {
  for (const [raw, canonical] of [
    ["f1", "f1"],
    ["F9", "f9"],
    ["f12", "f12"],
    ["shift+f9", "shift+f9"],
    ["primary+shift+f9", "primary+shift+f9"],
    ["backtick", "`"],
    ["tilde", "`"],
    ["grave", "`"],
    ["`", "`"],
    ["backslash", "\\"],
    ["ctrl+backslash", "ctrl+\\"],
    ["semicolon", ";"],
    ["quote", "'"],
    ["apostrophe", "'"],
    ["num0", "num0"],
    ["numpad0", "num0"],
    ["numpad_9", "num9"],
    ["kp5", "num5"],
    ["numpadenter", "numenter"],
    ["numpad_enter", "numenter"],
    ["num+", "num+"],
    ["numplus", "num+"],
    ["numadd", "num+"],
    ["numpadadd", "num+"],
    ["ctrl+num+", "ctrl+num+"],
    ["Ctrl + num+", "ctrl+num+"],
    ["cmd+numplus", "primary+num+"],
    ["ctrl+numpadsubtract", "ctrl+num-"],
    ["numpadmultiply", "num*"],
    ["numpaddivide", "num/"],
  ]) {
    assert.equal(normalizeShortcut(raw), canonical, raw);
    assert.equal(normalizeShortcut(canonical), canonical, canonical);
    const [step] = validate([{ action: "press", text: raw }]);
    assert.equal(step.text, canonical, raw);
  }

  assert.deepEqual(splitShortcut("num+"), ["num+"]);
  assert.deepEqual(splitShortcut("ctrl+num+"), ["ctrl", "num+"]);
  assert.deepEqual(splitShortcut("+num+"), ["", "num+"]);
  assert.deepEqual(splitShortcut("ctrl++num+"), ["ctrl", "", "num+"]);
  assert.deepEqual(splitShortcut("num++"), ["num", "", ""]);
  assert.deepEqual(splitShortcut("ctrl+enter+"), ["ctrl", "enter", ""]);

  for (const [phrase, expected] of [
    ["press f9", "f9"],
    ["press shift+f9", "shift+f9"],
    ["press ctrl+num+", "ctrl+num+"],
    ["press ctrl num+", "ctrl+num+"],
    ["press backtick", "`"],
    ["press backslash", "\\"],
  ])
    assert.deepEqual(
      local(phrase),
      { action: "press", text: expected },
      phrase,
    );

  for (const bad of [
    "+delete",
    "ctrl++a",
    "ctrl+enter+",
    "ctrl++",
    "primary + +",
    "ctrl+shift++",
    "+",
    "alt+",
    "plus",
    "+num+",
    "ctrl++num+",
    "num++",
    "ctrl+num+a",
    "f0",
    "f13",
    "num10",
    "shift",
    "a+b",
    "__proto__",
  ]) {
    assert.equal(local("press " + bad), undefined, bad);
    assert.throws(
      () => validate([{ action: "press", text: bad }]),
      UnsupportedCommand,
      bad,
    );
  }
});

test("Adobe app aliases resolve on Windows and stay off other platforms", () => {
  for (const [label, canonical] of [
    ["Premiere", "premiere"],
    ["Premiere Pro", "premiere"],
    ["Adobe Premiere", "premiere"],
    ["Adobe Premiere Pro", "premiere"],
    ["After Effects", "aftereffects"],
    ["Adobe After Effects", "aftereffects"],
    ["aftereffects", "aftereffects"],
    ["Media Encoder", "mediaencoder"],
    ["Adobe Media Encoder", "mediaencoder"],
    ["Photoshop", "photoshop"],
    ["Adobe Photoshop", "photoshop"],
  ]) {
    assert.deepEqual(local("open " + label, "en", "win32"), {
      action: "open",
      text: canonical,
    });
    assert.equal(local("open " + label, "en", "darwin"), undefined);
    assert.equal(local("open " + label, "en", "linux"), undefined);
    if (process.platform === "win32")
      assert.deepEqual(validate([{ action: "open", text: label }]), [
        { action: "open", text: canonical },
      ]);
  }
});

test("zoom translates drag and middle_click inside close-ups and honors configurable maxZooms", async () => {
  assert.match(zoomInstructions, /six close-ups/);
  const crop = { x: 600, y: 250, w: 200, h: 150 };
  const bounds = { width: 1280, height: 720 };

  const dragStep = {
    action: "drag",
    x: 100,
    y: 200,
    toX: 800,
    toY: 600,
    button: "left",
    modifiers: ["shift"],
    durationMs: 300,
    effect: "none",
  };
  assert.deepEqual(translate(dragStep, crop, bounds), {
    ...dragStep,
    x: 620,
    y: 280,
    toX: 760,
    toY: 340,
  });

  const midStep = {
    action: "middle_click",
    x: 500,
    y: 500,
    modifiers: ["alt"],
    effect: "none",
  };
  assert.deepEqual(translate(midStep, crop, bounds), {
    ...midStep,
    x: 700,
    y: 325,
  });

  for (const bad of [
    { ...dragStep, toX: 1000 },
    { ...dragStep, toY: 1000 },
    { ...dragStep, toX: 999 },
    { ...dragStep, x: 999 },
    { ...dragStep, toX: NaN },
    { ...midStep, x: 999 },
  ])
    assert.throws(() => translate(bad, crop, bounds), /Invalid position/);

  const picture = (label) =>
    "data:image/jpeg;base64," + Buffer.from(label).toString("base64");
  const full = picture("full");
  const updated = picture("updated");
  const closeup = picture("closeup");
  const zoom = { action: "zoom", ...crop, effect: "none" };
  const wait = [{ action: "wait", effect: "none" }];
  const makeView = (maxZooms) =>
    new View({
      maxZooms,
      frame: async () => full,
      zoom: async () => ({ image: closeup, frame: updated, region: crop }),
      act: async () => {},
    });

  // Default remains 3 for backward compatibility.
  const defaultView = makeView(undefined);
  await defaultView.read(() => true);
  for (let i = 0; i < 3; i++) {
    await defaultView.read(() => true, defaultView.resolve([zoom]).box);
    await defaultView.act(defaultView.resolve(wait).steps);
    await defaultView.read(() => true);
  }
  assert.equal(defaultView.canZoom, false);
  assert.throws(() => defaultView.resolve([zoom]), /Invalid region/);

  // Configurable cap of 6 supports dense creative workspaces.
  const studioView = makeView(6);
  await studioView.read(() => true);
  for (let i = 0; i < 6; i++) {
    await studioView.read(() => true, studioView.resolve([zoom]).box);
    const resolved = studioView.resolve([dragStep]).steps[0];
    assert.equal(resolved.x, 620);
    assert.equal(resolved.toX, 760);
    await studioView.act(studioView.resolve(wait).steps);
    await studioView.read(() => true);
  }
  assert.equal(studioView.canZoom, false);
  assert.throws(() => studioView.resolve([zoom]), /Invalid region/);
});

test("windows-apps discovers Adobe apps newest-year-first and enforces realpath safety", async (t) => {
  for (const name of ["premiere", "aftereffects", "mediaencoder", "photoshop"])
    assert.ok(windowsApps.includes(name), name);

  const env = { ProgramFiles: "C:\\Program Files" };
  const launch = (expectedFile) => (actual, args, opts) => {
    assert.equal(actual, expectedFile);
    assert.deepEqual(args, []);
    assert.equal(opts.shell, false);
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };

  // Prefers 2026 over 2024 when both exist.
  const ae2026 =
    "C:\\Program Files\\Adobe\\Adobe After Effects 2026\\Support Files\\AfterFX.exe";
  const ae2024 =
    "C:\\Program Files\\Adobe\\Adobe After Effects 2024\\Support Files\\AfterFX.exe";
  const exe = await openWindowsApp("aftereffects", {
    env,
    exists: (file) => file === ae2026 || file === ae2024,
    run: launch(ae2026),
  });
  assert.equal(exe, "AfterFX.exe");

  // Falls back to 2024 when newer versions aren't installed.
  const pr2024 =
    "C:\\Program Files\\Adobe\\Adobe Premiere Pro 2024\\Adobe Premiere Pro.exe";
  assert.equal(
    await openWindowsApp("premiere", {
      env,
      exists: (file) => file === pr2024,
      run: launch(pr2024),
    }),
    "Adobe Premiere Pro.exe",
  );

  // Checks 2028 first for Media Encoder and Photoshop.
  const me2028 =
    "C:\\Program Files\\Adobe\\Adobe Media Encoder 2028\\Adobe Media Encoder.exe";
  assert.equal(
    await openWindowsApp("mediaencoder", {
      env,
      exists: (file) => file === me2028,
      run: launch(me2028),
    }),
    "Adobe Media Encoder.exe",
  );
  const ps2025 =
    "C:\\Program Files\\Adobe\\Adobe Photoshop 2025\\Photoshop.exe";
  assert.equal(
    await openWindowsApp("photoshop", {
      env,
      exists: (file) => file === ps2025,
      run: launch(ps2025),
    }),
    "Photoshop.exe",
  );

  // Real filesystem realpathSync check on Windows: reject a junction-redirected Adobe folder.
  if (process.platform === "win32") {
    const tmp = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "opensky-adobe-")),
    );
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const realRoot = path.join(tmp, "RealProgramFiles");
    const realDir = path.join(
      realRoot,
      "Adobe",
      "Adobe After Effects 2026",
      "Support Files",
    );
    fs.mkdirSync(realDir, { recursive: true });
    const realExe = path.join(realDir, "AfterFX.exe");
    fs.writeFileSync(realExe, "stub");

    // Genuine path succeeds with default real `isFile`.
    assert.equal(
      await openWindowsApp("aftereffects", {
        env: { ProgramFiles: realRoot },
        run: launch(realExe),
      }),
      "AfterFX.exe",
    );

    // Junction-redirected path MUST be rejected by realpathSync.native check.
    const fakeRoot = path.join(tmp, "FakeProgramFiles");
    fs.mkdirSync(fakeRoot, { recursive: true });
    fs.symlinkSync(
      path.join(realRoot, "Adobe"),
      path.join(fakeRoot, "Adobe"),
      "junction",
    );
    await assert.rejects(
      openWindowsApp("aftereffects", {
        env: { ProgramFiles: fakeRoot },
        run: assert.fail,
      }),
      /Adobe After Effects was not found/,
    );
  }
});

test("cost classifies adobe_script, adobe_inspect, pro keys, drag and middle_click safely", () => {
  const ae = { id: "AfterFX.exe", name: "Adobe After Effects" };
  const pr = { id: "Adobe Premiere Pro.exe", name: "Adobe Premiere Pro" };
  const term = { id: "powershell.exe", name: "PowerShell" };
  const slack = { id: "com.tinyspeck.slackmacgap", name: "Slack" };

  assert.equal(adobeHostPattern.test("AfterFX.exe"), true);
  assert.equal(adobeHostPattern.test("Adobe Premiere Pro.exe"), true);
  assert.equal(adobeHostPattern.test("com.adobe.AfterEffects"), true);
  assert.equal(adobeHostPattern.test("com.adobe.PremierePro.25"), true);
  assert.equal(adobeHostPattern.test("chrome.exe"), false);

  // adobe_inspect is always read-only.
  for (const effect of ["none", "run", "delete", "pay", undefined])
    assert.equal(
      cost({ action: "adobe_inspect", app: "auto", scope: "timeline", effect }),
      null,
    );

  // adobe_script NEVER returns null, even with effect: "none".
  const aeScript = {
    action: "adobe_script",
    app: "aftereffects",
    script: "app.project.activeItem;",
    effect: "none",
  };
  assert.equal(cost(aeScript, { app: ae }), "run");
  assert.equal(needsNumber(aeScript, "run"), true);
  assert.equal(
    cost(
      { ...aeScript, effect: undefined },
      { app: ae, adobeAnalysis: { risk: "low" } },
    ),
    "run",
  );
  assert.equal(
    cost(aeScript, {
      app: ae,
      adobeAnalysis: { risk: "high", reasons: ["File system write"] },
    }),
    "delete",
  );
  assert.equal(cost({ ...aeScript, effect: "delete" }, { app: ae }), "delete");
  assert.equal(cost({ ...aeScript, effect: "pay" }, { app: ae }), "pay");
  assert.equal(needsNumber(aeScript, "move"), true);

  // Pro editing hotkeys don't trigger strict "unknown" review.
  for (const text of [
    "f1",
    "f9",
    "f12",
    "shift+f9",
    "primary+shift+f9",
    "`",
    "\\",
    ";",
    "'",
    "num0",
    "numenter",
    "num+",
    "num-",
    "num*",
    "num/",
    "ctrl+num+",
    "ctrl+k",
    "ctrl+shift+d",
  ])
    assert.equal(
      cost({ action: "press", text, effect: "none" }, { app: ae }),
      null,
      text,
    );

  // Numpad Enter still protects terminals and chats.
  assert.equal(
    cost({ action: "press", text: "numenter", effect: "none" }, { app: term }),
    "run",
  );
  assert.equal(
    cost({ action: "press", text: "numenter", effect: "none" }, { app: slack }),
    "send",
  );
  assert.equal(
    cost({ action: "press", text: "numenter", effect: "none" }, { app: pr }),
    null,
  );

  // drag and middle_click respect declared effects and stay quiet for "none".
  assert.equal(
    cost(
      { action: "drag", x: 100, y: 100, toX: 200, toY: 100, effect: "none" },
      { app: ae },
    ),
    null,
  );
  assert.equal(
    cost(
      { action: "drag", x: 100, y: 100, toX: 200, toY: 100, effect: "move" },
      { app: ae },
    ),
    "move",
  );
  assert.equal(
    cost(
      { action: "drag", x: 100, y: 100, toX: 200, toY: 100, effect: "delete" },
      { app: ae },
    ),
    "delete",
  );
  assert.equal(
    cost({ action: "middle_click", x: 100, y: 100, effect: "none" }),
    null,
  );
  assert.equal(
    cost({ action: "middle_click", x: 100, y: 100, effect: "delete" }),
    "delete",
  );
});

test("question formats middle_click, drag, pro keys and adobe_script safely", () => {
  assert.equal(keyNames("ctrl+num+", "win32"), "Ctrl + Num +");
  assert.equal(keyNames("ctrl+num+", "darwin"), "⌃ Num +");
  assert.equal(keyNames("num0", "win32"), "Num 0");
  assert.equal(keyNames("shift+f9", "win32"), "Shift + F9");
  assert.equal(keyNames("numenter", "linux"), "Num Enter");

  const namedMid = question(
    {
      step: { action: "middle_click", x: 10, y: 10 },
      item: { name: "Tab 2", role: "tab" },
      app: { name: "Google Chrome" },
    },
    tr,
  );
  assert.equal(namedMid.title, "Middle-click “Tab 2”?");
  assert.equal(namedMid.click, true);

  const unnamedMid = question(
    { step: { action: "middle_click", x: 10, y: 10 } },
    tr,
  );
  assert.equal(unnamedMid.title, "Middle-click here?");
  assert.equal(unnamedMid.click, true);

  const plainDrag = question(
    {
      step: { action: "drag", x: 100, y: 200, toX: 400, toY: 200 },
      app: { name: "Adobe Premiere Pro" },
    },
    tr,
    { platform: "win32" },
  );
  assert.equal(plainDrag.title, "Drag here?");
  assert.equal(plainDrag.drag, true);
  assert.match(plainDrag.details, /Opensky will drag in Adobe Premiere Pro\./);
  assert.match(plainDrag.details, /→/);

  const modDrag = question(
    {
      step: {
        action: "drag",
        x: 500,
        y: 500,
        toX: 500,
        toY: 200,
        button: "middle",
        modifiers: ["alt", "shift"],
      },
      app: { name: "Adobe After Effects" },
    },
    tr,
    { platform: "win32" },
  );
  assert.equal(modDrag.title, "Drag with Alt + Shift?");
  assert.equal(modDrag.drag, true);
  assert.match(modDrag.details, /Button: middle/);
  assert.match(modDrag.details, /↑/);

  const aeRun = question(
    {
      step: {
        action: "adobe_script",
        app: "aftereffects",
        script: "var x = 1;\n// hide \u202E bidi",
        label: "Spoofed LLM summary",
        undoGroup: true,
      },
      kind: "run",
      strict: true,
      adobeAnalysis: {
        risk: "low",
        undoable: true,
        reasons: [],
      },
    },
    tr,
    { number: 47, platform: "win32" },
  );
  assert.equal(aeRun.title, "Run script in After Effects?");
  assert.equal(aeRun.no, "Don’t run");
  assert.match(aeRun.details, /Undoable with Ctrl\+Z/);
  assert.doesNotMatch(aeRun.details, /Spoofed LLM summary/);
  assert.match(aeRun.details, /\[U\+202E\]/);
  assert.equal(aeRun.code, "var x = 1;↵\n// hide [U+202E] bidi");
  assert.deepEqual(aeRun.adobe, {
    app: "After Effects",
    risk: "low",
    undoable: true,
    reasons: [],
    label: "",
    badgeText: "Undoable (Ctrl+Z)",
  });
  assert.equal(aeRun.spoken.strict, true);

  // macOS uses ⌘Z wording and built-in recipe displays only recipe ID (never LLM step.label).
  const aeRecipeMac = question(
    {
      step: {
        action: "adobe_script",
        app: "aftereffects",
        recipe: "ae_easy_ease",
        label: "Ignored LLM label",
        undoGroup: true,
      },
      kind: "run",
      strict: true,
      adobeAnalysis: {
        risk: "edit",
        undoable: true,
        reasons: [],
        code: "app.beginUndoGroup('Easy Ease'); app.endUndoGroup();",
      },
    },
    (s, v) => "TR:" + tr(s, v),
    { platform: "darwin" },
  );
  assert.match(aeRecipeMac.details, /^ae_easy_ease\n/);
  assert.doesNotMatch(aeRecipeMac.details, /Ignored LLM label/);
  assert.match(aeRecipeMac.details, /TR:Undoable with ⌘Z/);
  assert.equal(aeRecipeMac.adobe.label, "ae_easy_ease");
  assert.equal(aeRecipeMac.adobe.badgeText, "TR:Undoable (⌘Z)");

  const prHigh = question(
    {
      step: {
        action: "adobe_script",
        app: "premiere",
        script: 'File("/tmp/out.mp4").remove();',
        label: "Harmless cleanup",
      },
      kind: "delete",
      strict: true,
      adobeAnalysis: {
        risk: "high",
        undoable: false,
        reasons: ["Deletes files on disk"],
      },
    },
    tr,
    { number: 53, platform: "win32" },
  );
  assert.equal(prHigh.title, "Delete or modify files via Premiere Pro script?");
  assert.equal(prHigh.no, "Keep it");
  assert.match(prHigh.details, /High-risk script — check carefully/);
  assert.match(prHigh.details, /Deletes files on disk/);
  assert.doesNotMatch(prHigh.details, /Harmless cleanup/);
  assert.equal(prHigh.adobe.app, "Premiere Pro");
  assert.equal(prHigh.adobe.risk, "high");
  assert.equal(prHigh.adobe.undoable, false);
  assert.equal(prHigh.adobe.label, "");
  assert.equal(prHigh.adobe.badgeText, "High-risk");
  assert.deepEqual(prHigh.adobe.reasons, ["Deletes files on disk"]);
});

test("review crops drag previews with start/end markers and matches drag/middle_click origins", () => {
  const size = { width: 720, height: 450 };
  const pictures = new Map();
  function makeImage(bitmap, dims) {
    return {
      isEmpty: () => !bitmap.length,
      getSize: () => ({ ...dims }),
      toBitmap: () => bitmap,
      toDataURL: () => `data:image/png;base64,${dims.width}x${dims.height}`,
      crop(r) {
        assert(r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0);
        assert(r.x + r.width <= dims.width && r.y + r.height <= dims.height);
        const out = Buffer.alloc(r.width * r.height * 4);
        for (let y = 0; y < r.height; y++) {
          const from = ((r.y + y) * dims.width + r.x) * 4;
          bitmap.copy(out, y * r.width * 4, from, from + r.width * 4);
        }
        return makeImage(out, { width: r.width, height: r.height });
      },
    };
  }
  const filename = require.resolve("../app/controls/review");
  const load = createRequire(filename);
  const electron = {
    nativeImage: {
      createFromDataURL: (url) => makeImage(pictures.get(url), size),
    },
  };
  const mod = { exports: {} };
  compileFunction(
    fs.readFileSync(filename, "utf8"),
    ["require", "module", "__dirname"],
    { filename },
  )(
    (name) =>
      name === "electron"
        ? electron
        : name === "../visibility"
          ? { everywhere() {}, onTop() {} }
          : load(name),
    mod,
    "",
  );
  const { placeOf, region, pictureOf, patchMatches } = mod.exports;

  const paint = (rects = []) => {
    const buf = Buffer.alloc(size.width * size.height * 4, 240);
    for (const [rx, ry, rw, rh, shade] of rects) {
      for (let y = ry; y < ry + rh; y++)
        buf.fill(
          shade,
          (y * size.width + rx) * 4,
          (y * size.width + rx + rw) * 4,
        );
    }
    const key = "frame:" + JSON.stringify(rects);
    pictures.set(key, buf);
    return key;
  };

  const base = paint();
  const dragStep = { action: "drag", x: 100, y: 500, toX: 800, toY: 500 };

  // Preview crop covers both start and end points with padding and valid markers.
  const previewPlace = placeOf(size, dragStep, null, { preview: true });
  assert(previewPlace.width > 500);
  assert(previewPlace.height >= 108);
  const marker = {};
  const cropped = region(base, dragStep, marker);
  const cropSize = cropped.getSize();
  assert(marker.x >= 0 && marker.x < cropSize.width);
  assert(marker.y >= 0 && marker.y < cropSize.height);
  assert(marker.toX >= 0 && marker.toX < cropSize.width);
  assert(marker.toY >= 0 && marker.toY < cropSize.height);
  assert(marker.toX > marker.x);

  const pic = pictureOf(dragStep, base);
  assert.ok(pic.picture);
  assert.deepEqual(pic.marker, marker);

  // Full-screen corner-to-corner drag stays strictly clamped to image bounds.
  const cornerDrag = { action: "drag", x: 0, y: 0, toX: 1000, toY: 1000 };
  const cornerMarker = {};
  const cornerCrop = region(base, cornerDrag, cornerMarker).getSize();
  assert.deepEqual(cornerCrop, size);
  assert.deepEqual(cornerMarker, { x: 0, y: 0, toX: 719, toY: 449 });

  // patchMatches verifies BOTH drag start (x=72, y=225) AND destination (x=576, y=225).
  const changedAtDest = paint([[550, 210, 50, 30, 40]]);
  const changedAtStart = paint([[50, 210, 50, 30, 40]]);
  const changedElsewhere = paint([[300, 10, 40, 30, 40]]);
  assert.equal(patchMatches(base, changedAtDest, dragStep), false);
  assert.equal(patchMatches(base, changedAtStart, dragStep), false);
  assert.equal(patchMatches(base, changedElsewhere, dragStep), true);

  // patchMatches handles middle_click around its click point.
  const midStep = { action: "middle_click", x: 100, y: 500 };
  assert.equal(patchMatches(base, changedAtDest, midStep), true);
  assert.equal(patchMatches(base, changedAtStart, midStep), false);
});
