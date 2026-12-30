const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { Guard, needsReview } = require("../app/controls/guard");
const { scopedBatch } = require("../app/window-only");
const { createAdobeStudio } = require("../app/adobe");

const bounds = { x: 0, y: 0, width: 1200, height: 800 };
const noop = async () => {};

function createBitmapPatchMatches() {
  // Synthetic 1000x1000 coordinate-space frame keys encoding mutated regions.
  return (oldFrame, newFrame, step) => {
    if (oldFrame === newFrame) return true;
    const oldSet = new Set(oldFrame.split("|").filter(Boolean));
    const newSet = new Set(newFrame.split("|").filter(Boolean));
    const changed = new Set();
    for (const k of oldSet) if (!newSet.has(k)) changed.add(k);
    for (const k of newSet) if (!oldSet.has(k)) changed.add(k);
    if (!changed.size) return true;
    if (step?.action === "wait") return false;
    if (step?.x == null || step?.y == null) return false;
    for (const entry of changed) {
      const [cx, cy] = entry.split(",").map(Number);
      if (Math.abs(cx - step.x) <= 60 && Math.abs(cy - step.y) <= 60)
        return false;
    }
    return true;
  };
}

function makeGuard({
  screen = ["base"],
  allow = true,
  reviewMode = () => "matters",
  adobeAnalyze,
  adobeScriptsMode = () => "ask",
  front = () => ({ id: "AfterFX.exe", name: "AfterFX" }),
  patchMatches = createBitmapPatchMatches(),
} = {}) {
  const proposals = [];
  const frames = [...screen];
  let lastFrame = frames[0] || "base";
  const guard = new Guard({
    bounds: () => bounds,
    access: {
      close() {},
      run: async () => null,
      focus: async () => ({
        window: "ae-win",
        frame: bounds,
        field: null,
      }),
    },
    read: async () => {
      if (frames.length) lastFrame = frames.shift();
      return lastFrame;
    },
    patchMatches,
    approve: async (proposal) => {
      proposals.push(proposal);
      return typeof allow === "function" ? allow(proposal) : allow;
    },
    showLabel() {},
    delay: noop,
    reviewMode,
    front,
    adobeAnalyze,
    adobeScriptsMode,
  });
  return { guard, proposals };
}

test("needsReview includes drag, middle_click, and adobe_script while excluding adobe_inspect", () => {
  assert.equal(
    needsReview({ action: "drag", x: 10, y: 10, toX: 50, toY: 50 }),
    true,
  );
  assert.equal(needsReview({ action: "middle_click", x: 10, y: 10 }), true);
  assert.equal(
    needsReview({
      action: "adobe_script",
      app: "aftereffects",
      script: "var a = 1;",
    }),
    true,
  );
  assert.equal(
    needsReview({ action: "adobe_inspect", app: "auto", scope: "summary" }),
    false,
  );
});

test("Guard handles adobe_inspect read-only without approval or visual diff", async () => {
  const { guard, proposals } = makeGuard({ reviewMode: () => "all" });
  await guard.observe("base");
  const step = {
    action: "adobe_inspect",
    app: "aftereffects",
    scope: "timeline",
    effect: "none",
  };
  const before = await guard.before(step, noop);
  assert.deepEqual(before, {});
  assert.equal(proposals.length, 0);
  const after = await guard.after(step, null, { settle: true });
  assert.equal(after, "");
  assert.equal(guard.unverified, false);
});

test("Guard enforces adobe_script approval in ask mode and skips pixel diff in after()", async () => {
  const studio = createAdobeStudio();
  const safeStep = {
    action: "adobe_script",
    app: "aftereffects",
    script: "var comp = app.project.activeItem; if (comp) comp.time = 2;",
    label: "Jump playhead",
    undoGroup: true,
    effect: "none",
  };

  // Default "ask" mode always asks and forwards code + analysis metadata.
  const allowed = makeGuard({
    adobeAnalyze: (s) => studio.analyzeScript(s),
    adobeScriptsMode: () => "ask",
    reviewMode: () => "matters",
  });
  await allowed.guard.observe("base");
  const before = await allowed.guard.before(safeStep, noop);
  assert.equal(before.adobeScript, true);
  assert.equal(allowed.proposals.length, 1);
  assert.equal(allowed.proposals[0].kind, "run");
  assert.equal(allowed.proposals[0].strict, true);
  assert.equal(allowed.proposals[0].code, safeStep.script);
  assert.equal(allowed.proposals[0].adobe.app, "After Effects");
  assert.equal(allowed.proposals[0].adobe.undoable, true);
  // M4: LLM-authored step.label is NEVER forwarded on custom step.script.
  assert.equal(allowed.proposals[0].adobe.label, "");

  // Built-in recipes preserve only the verified recipe ID in proposal.adobe.label.
  const recipeAsk = makeGuard({
    adobeAnalyze: (s) => studio.analyzeScript(s),
    adobeScriptsMode: () => "ask",
    reviewMode: () => "matters",
  });
  await recipeAsk.guard.observe("base");
  await recipeAsk.guard.before(
    {
      action: "adobe_script",
      app: "aftereffects",
      recipe: "ae_easy_ease",
      label: "Spoofed label",
      undoGroup: true,
      effect: "none",
    },
    noop,
  );
  assert.equal(recipeAsk.proposals[0].adobe.label, "ae_easy_ease");

  // after() never runs pixel diff or flags "No visible change" on adobe_script.
  const afterText = await allowed.guard.after(safeStep, null, { settle: true });
  assert.equal(afterText, "");
  assert.equal(allowed.guard.unverified, false);

  // Declining approval rejects with Action cancelled.
  const denied = makeGuard({
    adobeAnalyze: (s) => studio.analyzeScript(s),
    adobeScriptsMode: () => "ask",
    allow: false,
  });
  await denied.guard.observe("base");
  await assert.rejects(denied.guard.before(safeStep, noop), /Action cancelled/);
});

test("Guard undoable mode auto-allows ONLY verified AE recipes and strictly gates raw scripts, Premiere, and risky effects", async () => {
  const studio = createAdobeStudio();
  const safeAeRecipe = {
    action: "adobe_script",
    app: "aftereffects",
    recipe: "ae_easy_ease",
    undoGroup: true,
    effect: "none",
  };
  const safeRawScript = {
    action: "adobe_script",
    app: "aftereffects",
    script: "var c = app.project.activeItem; if (c) c.name = 'Main';",
    label: "Rename comp",
    undoGroup: true,
    effect: "none",
  };

  // Auto-allowed in undoable mode ONLY for verified built-in AE recipes with effect "none" or "run".
  for (const effect of ["none", "run"]) {
    const auto = makeGuard({
      adobeAnalyze: (s) => studio.analyzeScript(s),
      adobeScriptsMode: () => "undoable",
      reviewMode: () => "matters",
    });
    await auto.guard.observe("base");
    const before = await auto.guard.before({ ...safeAeRecipe, effect }, noop);
    assert.equal(before.adobeScript, true);
    assert.equal(auto.proposals.length, 0, "effect=" + effect);
  }

  // Still asks in reviewMode === "all" or requireReview === true.
  const reviewAll = makeGuard({
    adobeAnalyze: (s) => studio.analyzeScript(s),
    adobeScriptsMode: () => "undoable",
    reviewMode: () => "all",
  });
  await reviewAll.guard.observe("base");
  await reviewAll.guard.before(safeAeRecipe, noop);
  assert.equal(reviewAll.proposals.length, 1);

  const forced = makeGuard({
    adobeAnalyze: (s) => studio.analyzeScript(s),
    adobeScriptsMode: () => "undoable",
    reviewMode: () => "matters",
  });
  await forced.guard.observe("base");
  await forced.guard.before(safeAeRecipe, noop, { requireReview: true });
  assert.equal(forced.proposals.length, 1);

  // C1: Free-form LLM step.script, Premiere recipes, undoGroup:false, high-risk recipes,
  // and effects move/send/agree/delete/pay MUST ALWAYS ask even in undoable mode!
  for (const gatedStep of [
    safeRawScript,
    { ...safeAeRecipe, script: "var sneak = 1;" },
    {
      action: "adobe_script",
      app: "premiere",
      recipe: "ppro_set_playhead",
      params: { seconds: 2 },
      effect: "none",
    },
    { ...safeAeRecipe, undoGroup: false },
    {
      action: "adobe_script",
      app: "aftereffects",
      recipe: "ae_queue_render",
      params: { outputPath: "/tmp/out.mov" },
      effect: "run",
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: 'system.callSystem("whoami");',
      undoGroup: true,
      effect: "none",
    },
    {
      action: "adobe_script",
      app: "aftereffects",
      script: 'new File("/tmp/x.mp4").remove();',
      undoGroup: true,
      effect: "none",
    },
    { ...safeAeRecipe, effect: "move" },
    { ...safeAeRecipe, effect: "send" },
    { ...safeAeRecipe, effect: "agree" },
    { ...safeAeRecipe, effect: "delete" },
    { ...safeAeRecipe, effect: "pay" },
  ]) {
    const gated = makeGuard({
      adobeAnalyze: (s) => studio.analyzeScript(s),
      adobeScriptsMode: () => "undoable",
      reviewMode: () => "matters",
    });
    await gated.guard.observe("base");
    await gated.guard.before(gatedStep, noop);
    assert.equal(gated.proposals.length, 1, JSON.stringify(gatedStep));
    assert.equal(gated.proposals[0].strict, true);
  }

  // Missing analyzer fails closed and always asks.
  const unanalyzed = makeGuard({
    adobeScriptsMode: () => "undoable",
    reviewMode: () => "never",
  });
  await unanalyzed.guard.observe("base");
  await unanalyzed.guard.before(safeAeRecipe, noop);
  assert.equal(unanalyzed.proposals.length, 1);
  assert.equal(unanalyzed.proposals[0].adobe.risk, "high");
});

test("M1: modified clicks never bypass modifiers via native AX/UIA press or window-only mode", async () => {
  assert.doesNotThrow(() =>
    scopedBatch([{ action: "click", x: 100, y: 100, effect: "none" }]),
  );
  assert.throws(
    () =>
      scopedBatch([
        {
          action: "click",
          x: 100,
          y: 100,
          modifiers: ["shift"],
          effect: "none",
        },
      ]),
    /One window only allows/,
  );

  let nativePressed = 0;
  const buttonItem = {
    x: 100,
    y: 100,
    w: 80,
    h: 32,
    role: "button",
    name: "Layer 1",
    actions: ["press"],
    target: { window: "ae-win", control: { id: "btn-1", role: "button" } },
  };
  const guard = new Guard({
    bounds: () => bounds,
    access: {
      close() {},
      run: async (cmd) => {
        if (cmd === "press") {
          nativePressed++;
          return true;
        }
        if (cmd === "matches") return true;
        return null;
      },
      focus: async () => ({ window: "ae-win", frame: bounds, field: null }),
    },
    read: async () => "base",
    patchMatches: createBitmapPatchMatches(),
    approve: async () => true,
    showLabel() {},
    delay: noop,
    reviewMode: () => "never",
    front: () => ({ id: "AfterFX.exe", name: "AfterFX" }),
  });
  guard.map = async () => [buttonItem];
  await guard.observe("base");
  const modClick = {
    action: "click",
    x: 100,
    y: 100,
    modifiers: ["shift"],
    effect: "none",
  };
  const before = await guard.before(modClick, noop);
  assert.equal(before.pressed, undefined);
  assert.equal(nativePressed, 0);
});

test("M2: horizontal scroll verifies via visual diff without scrollChanged and tracks dxDirection in stalled", async () => {
  let scrollChangedCalls = 0;
  const frames = ["base", "base", "500,500", "500,500"];
  let last = "base";
  const guard = new Guard({
    bounds: () => bounds,
    access: {
      close() {},
      run: async () => null,
      focus: async () => ({ window: "ae-win", frame: bounds, field: null }),
    },
    read: async () => (frames.length ? (last = frames.shift()) : last),
    patchMatches: createBitmapPatchMatches(),
    scrollChanged: () => {
      scrollChangedCalls++;
      return false;
    },
    approve: async () => true,
    showLabel() {},
    delay: noop,
    reviewMode: () => "never",
    front: () => ({ id: "AfterFX.exe", name: "AfterFX" }),
  });

  // Working horizontal scroll succeeds without calling vertical scrollChanged.
  await guard.observe("base");
  const hRight = { action: "scroll", dx: 300, dy: 0, effect: "none" };
  await guard.before(hRight, noop);
  const res = await guard.after(hRight, null, {
    settle: true,
    hand: { scroll: { area: bounds, mouse: () => ({ x: 500, y: 500 }) } },
  });
  assert.equal(scrollChangedCalls, 0);
  assert.equal(guard.unverified, false);
  assert.match(res, /screen changed/i);

  // Stalled horizontal scroll left blocks same direction, allows right & vertical!
  const stalledGuard = new Guard({
    bounds: () => bounds,
    access: {
      close() {},
      run: async () => null,
      focus: async () => ({ window: "ae-win", frame: bounds, field: null }),
    },
    read: async () => "base",
    patchMatches: createBitmapPatchMatches(),
    scrollChanged: () => {
      scrollChangedCalls++;
      return false;
    },
    approve: async () => true,
    showLabel() {},
    delay: noop,
    reviewMode: () => "never",
    front: () => ({ id: "AfterFX.exe", name: "AfterFX" }),
  });
  await stalledGuard.observe("base");
  const hLeft = { action: "scroll", dx: -300, dy: 0, effect: "none" };
  await stalledGuard.before(hLeft, noop);
  await stalledGuard.after(hLeft, null, {
    settle: true,
    hand: { scroll: { area: bounds, mouse: () => ({ x: 500, y: 500 }) } },
  });
  assert.equal(scrollChangedCalls, 0);
  assert.equal(stalledGuard.unverified, true);

  await stalledGuard.observe("base");
  await assert.rejects(
    stalledGuard.before(
      { action: "scroll", dx: -150, dy: 0, effect: "none" },
      noop,
    ),
    /no visible effect/,
  );
  // Opposite horizontal direction and vertical scroll MUST NOT falsely stall.
  await stalledGuard.before(
    { action: "scroll", dx: 300, dy: 0, effect: "none" },
    noop,
  );
  await stalledGuard.before(
    { action: "scroll", dx: 0, dy: 300, effect: "none" },
    noop,
  );
});

test("M3: Guard.recheck rejects a drag when only the destination patch changed", async () => {
  const drag = {
    action: "drag",
    x: 100,
    y: 500,
    toX: 800,
    toY: 500,
    button: "left",
    effect: "none",
  };
  const { guard } = makeGuard({
    screen: ["base", "800,500"],
    reviewMode: () => "never",
  });
  await guard.observe("base");
  const before = await guard.before(drag, noop);
  await assert.rejects(guard.recheck(before, drag), /target changed/i);
});

test("Guard handles drag destination changes, start checks, and distinct drag signatures", async () => {
  const drag = {
    action: "drag",
    x: 100,
    y: 500,
    toX: 800,
    toY: 500,
    button: "left",
    effect: "none",
  };

  // Destination-only change (slider/playhead moved to toX,toY) is recognized as changed!
  const movedDest = makeGuard({
    screen: ["base", "base", "800,500", "800,500"],
    reviewMode: () => "all",
  });
  await movedDest.guard.observe("base");
  const before = await movedDest.guard.before(drag, noop);
  assert.equal(movedDest.proposals.length, 1);
  assert.equal(movedDest.proposals[0].step.action, "drag");
  assert.equal(before.pressed, undefined);
  const msg = await movedDest.guard.after(drag, null, {
    arrived: true,
    settle: true,
  });
  assert.match(msg, /screen changed/i);
  assert.equal(movedDest.guard.unverified, false);

  // Completely unchanged screen flags no visible change, yet a DIFFERENT destination drag is allowed!
  const stalled = makeGuard({
    screen: ["base", "base", "base", "base", "base"],
    reviewMode: () => "never",
  });
  await stalled.guard.observe("base");
  await stalled.guard.before(drag, noop);
  await stalled.guard.after(drag, null, { arrived: true, settle: true });
  assert.equal(stalled.guard.unverified, true);

  await stalled.guard.observe("base");
  // Same drag again is blocked as stalled.
  await assert.rejects(stalled.guard.before(drag, noop), /no visible effect/);
  // Different destination drag is NOT misidentified as the same drag!
  const otherDrag = { ...drag, toX: 400 };
  await stalled.guard.before(otherDrag, noop);
  // Different modifier drag is NOT misidentified either!
  const modDrag = { ...drag, modifiers: ["shift"] };
  await stalled.guard.before(modDrag, noop);
});

test("main.js integrates Adobe Studio, LoL Coach, drag/middle_click/dx scroll, and Antigravity multi-account IPC", async () => {
  const handlers = {};
  const uiEvents = [];
  const driverLog = [];
  const studioLog = { inspected: [], scripts: [], installs: 0 };
  const antigravityServers = [];
  const clients = [];
  const writes = [];
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => (handlers[name] = fn);
  const displayBounds = { x: 0, y: 0, width: 1000, height: 1000 };

  const driver = {
    typing: () => false,
    pressing: () => false,
    clicks: () => 0,
    strokes: () => 0,
    active: () => "ae-hwnd",
    cursorPixels: () => ({ x: 100, y: 100 }),
    monitorPixels: (b) => b,
    move: (p) => driverLog.push(["move", p.x, p.y]),
    click: (p, button, count, _signal, mods) =>
      driverLog.push(["click", p.x, p.y, button, count, mods || []]),
    scroll: (dy, opts) => driverLog.push(["scroll", dy, opts || null]),
    drag: async (from, to, opts) =>
      driverLog.push([
        "drag",
        from.x,
        from.y,
        to.x,
        to.y,
        opts.button,
        opts.modifiers,
        opts.durationMs,
      ]),
    press: (key) => driverLog.push(["press", key]),
  };

  const mocks = {
    electron: {
      app: {
        getVersion: () => "0.9.21",
        isPackaged: false,
        commandLine: { appendSwitch() {} },
        requestSingleInstanceLock: () => false,
        quit() {},
        on() {},
      },
      ipcMain,
      globalShortcut: {
        register: () => true,
        unregister() {},
        isRegistered: () => false,
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (data) => data.toString(),
      },
      screen: {
        getPrimaryDisplay: () => ({
          id: 1,
          bounds: displayBounds,
          workArea: displayBounds,
          scaleFactor: 1,
          rotation: 0,
        }),
        getAllDisplays: () => [
          {
            id: 1,
            bounds: displayBounds,
            workArea: displayBounds,
            scaleFactor: 1,
            rotation: 0,
          },
        ],
        getCursorScreenPoint: () => ({ x: 100, y: 100 }),
        dipToScreenPoint: (p) => p,
        screenToDipPoint: (p) => p,
        dipToScreenRect: (_, r) => r,
      },
    },
    "./native": driver,
    "./setup-window": {},
    "./presence": {},
    "./updates": {
      Updates: class {
        installs() {
          return false;
        }
        close() {}
      },
    },
    "./login": {
      Login: class {
        status() {
          return { enabled: false, available: true, error: "" };
        }
      },
      LOGIN_FLAG: "--login",
    },
    "./permissions": {
      permissions: () => ({ mic: "ready", input: "ready", screen: "ready" }),
      requestMicrophone: async () => true,
      OldAccess: class {},
    },
    "./controls/platform": {
      platformAccess: () => ({ close() {}, run: async () => null }),
    },
    "./controls/front": {
      ...require("../app/controls/front"),
      frontApp: () => ({ id: "AfterFX.exe", name: "AfterFX" }),
    },
    "./controls/review": {
      reviewing: () => false,
      reviewCount: () => 0,
      patchMatches: (a, b) => a === b,
      approve: async () => true,
    },
    "./adobe": {
      createAdobeStudio: () => ({
        start: async () => {},
        stop: async () => {},
        status: () => ({
          running: true,
          aftereffects: { installed: true, connected: true },
          premiere: { installed: false, connected: false },
          cep: { installed: true, upToDate: true },
        }),
        installBridge: async () => {
          studioLog.installs++;
          return { ok: true, restartHint: "Restart AE" };
        },
        inspect: async (app, opts) => {
          studioLog.inspected.push({ app, scope: opts.scope });
          return { app, activeComp: { name: "Intro" } };
        },
        analyzeScript: (step) => ({
          app: step.app,
          code: step.script || "",
          label: step.label || "Edit",
          undoGroup: step.undoGroup !== false,
          risk: "edit",
          reasons: [],
          requiresStrictApproval: false,
          canAutoAllowUndoable: true,
        }),
        runScript: async (args) => {
          studioLog.scripts.push(args);
          return { ok: true, result: "ok" };
        },
        buildPromptContext: () => "ADOBE_CONTEXT_ACTIVE",
        matchLocalShortcut: (text) =>
          text === "easy ease" ? { action: "press", text: "f9" } : null,
      }),
    },
    "./antigravity": {
      command: () => ["agy", []],
      discoverAccounts: ({ saved = [] } = {}) =>
        saved.map((a) => ({ ...a, discovered: true })),
      createAccountId: (label) => "opensky-ag-" + label.toLowerCase() + "-a1b2",
      Server: class {
        constructor(options) {
          this.options = options;
          antigravityServers.push(this);
        }
        async open() {
          this.version = "1.6.0";
          this.outdated = false;
        }
        async probe() {
          return {
            signedIn: true,
            models: [{ id: "gemini-helium", name: "Helium", preferred: true }],
            efforts: [{ id: "low", name: "Low" }],
            account: this.options.appDataDir || "antigravity-cli",
          };
        }
        async authenticate() {
          return true;
        }
        close() {}
      },
      Antigravity: class {
        constructor(_, callbacks) {
          this.callbacks = callbacks;
          this.overrides = [];
          this.cleared = 0;
          clients.push(this);
        }
        async setRuntimeOverride(opts) {
          this.overrides.push(opts);
        }
        async clearRuntimeOverride() {
          this.cleared++;
        }
        async coachLook({ prompt }) {
          return "ALERTA: " + prompt.slice(0, 12);
        }
        close() {}
      },
    },
    "./save-file": { saveFile: (_, data) => writes.push(JSON.parse(data)) },
    "node:timers/promises": { setTimeout: async () => {} },
  };

  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  const parkCalls = [];
  let releaseScreenCalls = 0;
  const api = compileFunction(
    readFileSync(filename, "utf8") +
      `\nconfigPath = "synthetic-prefs.json";
      config = {
        provider: "antigravity",
        models: { antigravity: "gemini-helium" },
        antigravityEffort: "high",
        antigravityAccount: "",
        adobeScriptsMode: "undoable",
        reviewMode: "matters",
      };
      const barState = { focused: false, visible: true, bounds: { x: 260, y: 180, width: 120, height: 40 } };
      bar = {
        isDestroyed: () => false,
        isFocused: () => barState.focused,
        isVisible: () => barState.visible,
        getBounds: () => barState.bounds,
        webContents: {
          mainFrame: {},
          send: (...args) => uiEvents.push(args),
        },
      };
      toBar = (...args) => bar.webContents.send(...args);
      visibility = {
        park: (pt) => {
          parkCalls.push(pt ?? null);
          if (!pt) return true;
          const b = barState.bounds;
          return pt.x >= b.x && pt.y >= b.y && pt.x < b.x + b.width && pt.y < b.y + b.height;
        },
        restore() {},
        review() {},
        cancelFocus() {},
      };
      const setupState = { active: false };
      setup = {
        get active() { return setupState.active; },
        owns: () => true,
        send() {},
        ended() {},
        stopTrial() {},
        close() {},
      };
      const origRelease = releaseScreen;
      releaseScreen = () => {
        onReleaseScreen();
        return origRelease();
      };
      guard.read = async () => "frame-1";
      guard.delay = async () => {};
      return {
        act,
        connect,
        settings,
        stop,
        cleanup,
        lolCoach,
        adobeStudio,
        handleLolCommand,
        barState,
        setupState,
        setVoice: (v) => { voice = v; },
        setCheckingComputer: (v) => { checkingComputer = v; },
        setExecuting: (v) => { executing = v; },
      };`,
    ["require", "process", "uiEvents", "parkCalls", "onReleaseScreen"],
    { filename },
  )(
    (name) => mocks[name] ?? load(name),
    { platform: "win32", env: {}, argv: [], pid: process.pid },
    uiEvents,
    parkCalls,
    () => releaseScreenCalls++,
  );

  const fromBarEvent = {
    sender: undefined,
    senderFrame: undefined,
  };
  const invoke = (name, ...args) => handlers[name](fromBarEvent, ...args);

  // 1. Adobe IPC handlers & settings payload.
  assert.equal((await invoke("adobeStatus")).aftereffects.connected, true);
  assert.equal((await invoke("installAdobeBridge")).ok, true);
  assert.equal(studioLog.installs, 1);

  const initialSettings = api.settings();
  assert.equal(initialSettings.antigravityEffort, "high");
  assert.equal(initialSettings.adobeScriptsMode, "undoable");
  assert.equal(initialSettings.lolCoach, false);

  // 2. Antigravity multi-account add & list IPC.
  await assert.rejects(invoke("addAntigravityAccount", "   "), /Enter a name/);
  const added = await invoke("addAntigravityAccount", "Studio");
  assert.equal(added.ok, true);
  assert.equal(added.account, "opensky-ag-studio-a1b2");
  assert.equal(
    antigravityServers.at(-1).options.appDataDir,
    "opensky-ag-studio-a1b2",
  );
  const listed = await invoke("antigravityAccounts");
  assert.equal(listed.active, "opensky-ag-studio-a1b2");
  assert.equal(listed.accounts.length, 1);

  // 3. connect() passes account, effort, maxZooms: 6, and dynamic contextProvider.
  const client = api.connect();
  assert.equal(client.callbacks.account, "opensky-ag-studio-a1b2");
  assert.equal(client.callbacks.effort, "high");
  assert.equal(client.callbacks.maxZooms, 6);
  assert.equal(client.callbacks.contextProvider(), "ADOBE_CONTEXT_ACTIVE");

  // 4. LoL Coach toggle switches runtime override to Helium Low readOnly & swaps contextProvider!
  // L3: rejects invalid opts and never persists lolCoach to preferences.json.
  await assert.rejects(() => invoke("setLolCoach", "yes"), /Choose on or off/);
  await assert.rejects(
    () => invoke("setLolCoach", true, { role: "x".repeat(41) }),
    /couldn’t be changed/,
  );
  await assert.rejects(
    () => invoke("setLolCoach", true, { champion: 123 }),
    /couldn’t be changed/,
  );
  await assert.rejects(
    () => invoke("setLolCoach", true, ["mid"]),
    /couldn’t be changed/,
  );

  const writesBeforeLol = writes.length;
  const lolOn = await invoke("setLolCoach", true, {
    role: "mid",
    injected: "ignored",
  });
  assert.equal(lolOn.lolCoach, true);
  assert.equal(lolOn.lolState.role, "mid");
  assert.equal(writes.length, writesBeforeLol);
  assert.equal(
    writes.some((w) => Object.hasOwn(w, "lolCoach")),
    false,
  );
  assert.deepEqual(client.overrides.at(-1), {
    model: "gemini-helium",
    effort: "low",
    readOnly: true,
  });
  assert.match(client.callbacks.contextProvider(), /LEAGUE OF LEGENDS|MID/i);
  assert.ok(
    uiEvents.some((e) => e[0] === "ui" && e[1] === "lolMode" && e[2].active),
  );

  // H1.1: While LoL Coach is active, runBatch rejects ALL mutating steps regardless of provider!
  await assert.rejects(
    api.act([{ action: "click", x: 200, y: 200, effect: "none" }]),
    /League of Legends coach is read-only/,
  );
  await assert.rejects(
    api.act([
      {
        action: "drag",
        x: 100,
        y: 100,
        toX: 300,
        toY: 100,
        effect: "none",
      },
    ]),
    /League of Legends coach is read-only/,
  );
  await assert.rejects(
    api.act([
      {
        action: "adobe_script",
        app: "aftereffects",
        recipe: "ae_easy_ease",
        effect: "none",
      },
    ]),
    /League of Legends coach is read-only/,
  );

  // H1.4: captureFrame refuses capture while voice, bar focus, setup, checkingComputer, or executing are active.
  api.barState.focused = true;
  assert.equal(await api.lolCoach.watcher.captureFrame(), null);
  api.barState.focused = false;
  api.setupState.active = true;
  assert.equal(await api.lolCoach.watcher.captureFrame(), null);
  api.setupState.active = false;
  api.setVoice(true);
  assert.equal(await api.lolCoach.watcher.captureFrame(), null);
  api.setVoice(false);
  api.setCheckingComputer(true);
  assert.equal(await api.lolCoach.watcher.captureFrame(), null);
  api.setCheckingComputer(false);
  api.setExecuting(1);
  assert.equal(await api.lolCoach.watcher.captureFrame(), null);
  api.setExecuting(undefined);

  // H1.3: Disabling LoL Coach clears runtime override, releases OS screen capture & never writes lolCoach.
  const releasesBefore = releaseScreenCalls;
  const lolOff = await invoke("setLolCoach", false);
  assert.equal(lolOff.lolCoach, false);
  assert.equal(releaseScreenCalls, releasesBefore + 1);
  assert.equal(writes.length, writesBeforeLol);
  assert.equal(client.cleared, 1);
  assert.equal(client.callbacks.contextProvider(), "ADOBE_CONTEXT_ACTIVE");

  // H1.2 & handleLolCommand disable: stop() pauses proactive watcher immediately,
  // and handleLolCommand disable calls releaseScreen() without persisting lolCoach.
  await api.handleLolCommand({ type: "enable", role: "top" });
  assert.equal(api.lolCoach.getState().proactive, true);
  api.stop();
  assert.equal(api.lolCoach.getState().proactive, false);
  const releasesBeforeCmd = releaseScreenCalls;
  await api.handleLolCommand({ type: "disable" });
  assert.equal(releaseScreenCalls, releasesBeforeCmd + 1);
  assert.equal(writes.length, writesBeforeLol);

  // 5. execute() runs adobe_inspect, adobe_script, drag, middle_click, and horizontal scroll.
  const inspectResult = await api.act([
    { action: "adobe_inspect", app: "auto", scope: "timeline", effect: "none" },
  ]);
  assert.match(inspectResult, /Intro/);
  assert.deepEqual(studioLog.inspected, [
    { app: "aftereffects", scope: "timeline" },
  ]);

  const scriptResult = await api.act([
    {
      action: "adobe_script",
      app: "aftereffects",
      script: "var x = 1;",
      label: "Test",
      undoGroup: true,
      effect: "none",
    },
  ]);
  assert.match(scriptResult, /"ok":true/);
  assert.equal(studioLog.scripts.length, 1);

  parkCalls.length = 0;
  await api.act(
    [
      {
        action: "drag",
        x: 100,
        y: 200,
        toX: 500,
        toY: 200,
        button: "middle",
        modifiers: ["alt"],
        durationMs: 300,
        effect: "none",
      },
      {
        action: "middle_click",
        x: 300,
        y: 300,
        modifiers: ["shift"],
        effect: "none",
      },
      {
        action: "scroll",
        dx: 250,
        dy: 0,
        modifiers: ["alt"],
        effect: "none",
      },
    ],
    true,
  );
  // M3: Bar sitting on the drag corridor between (100,200) and (500,200) is hidden via visibility.park().
  assert.ok(parkCalls.includes(null));
  assert.ok(
    driverLog.some(
      (entry) =>
        entry[0] === "drag" &&
        entry[1] === 100 &&
        entry[2] === 200 &&
        entry[3] === 500 &&
        entry[4] === 200 &&
        entry[5] === "middle" &&
        entry[6][0] === "alt" &&
        entry[7] === 300,
    ),
  );
  assert.ok(
    driverLog.some(
      (entry) =>
        entry[0] === "click" &&
        entry[3] === "middle" &&
        entry[5][0] === "shift",
    ),
  );
  assert.ok(
    driverLog.some(
      (entry) =>
        entry[0] === "scroll" &&
        entry[1] === 0 &&
        entry[2]?.dx === 250 &&
        entry[2]?.modifiers?.[0] === "alt",
    ),
  );

  api.cleanup();
});

test("app/main.js static wiring and verify-package.js contain all studio, LoL, and packaging contracts", () => {
  const source = readFileSync(require.resolve("../app/main.js"), "utf8");
  for (const symbol of [
    "createAdobeStudio",
    "adobeAppFromInfo",
    "createLolCoach",
    "parseLolCommand",
    "discoverAccounts",
    "createAccountId",
    "adobeStudio",
    "lolCoach",
    "borrowDrag",
    '"adobeStatus"',
    '"installAdobeBridge"',
    '"setLolCoach"',
    '"antigravityAccounts"',
    '"addAntigravityAccount"',
    "contextProvider",
    "setRuntimeOverride",
    "clearRuntimeOverride",
    "adobeAnalyze",
    "adobeScriptsMode",
    "matchLocalShortcut",
    "League of Legends coach is read-only. Turn it off to control the desktop.",
    "sanitizeLolOpts",
  ])
    assert.ok(source.includes(symbol), "Missing expected wiring: " + symbol);

  const pkgVerify = readFileSync(
    require.resolve("../scripts/verify-package.js"),
    "utf8",
  );
  for (const file of [
    "/app/adobe/detector.js",
    "/app/adobe/installer.js",
    "/app/adobe/shortcuts.js",
    "/app/adobe/prompts.js",
    "/app/adobe/cep/index.html",
    "/app/adobe/cep/CSInterface.js",
    "/app/adobe/cep/styles.css",
    "/app/lol/watcher.js",
    "/app/lol/roles.js",
    "/app/lol/commands.js",
    "/app/lol/prompts.js",
  ])
    assert.ok(
      pkgVerify.includes(`"${file}"`),
      "Missing packaged asset check: " + file,
    );
});
