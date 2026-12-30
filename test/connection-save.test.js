const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction, runInNewContext } = require("node:vm");
const { EventEmitter } = require("node:events");
const {
  codexModels,
  credentials,
  modelSettings,
  saveConfig,
} = require("../app/providers");
const { setOption } = require("../app/options");

// Run the real connection and settings handlers with a fake key store, disk
// and provider. Each key check completes when the test chooses.
function session(initial = {}, env = {}, file) {
  const handlers = {};
  const checks = [];
  const catalogs = [];
  const writes = [];
  const installs = [];
  const clients = [];
  const codex = { works: true, outdated: false };
  const antigravity = {
    missing: false,
    outdated: false,
    version: "1.2.0",
    signedIn: true,
    authenticateSignedIn: true,
    authenticateError: null,
    openError: null,
    models: [
      { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro", preferred: true },
      { id: "gemini-3-flash", name: "Gemini 3 Flash", preferred: false },
    ],
    opens: [],
    probes: [],
    authenticates: [],
    servers: [],
    probeCalls: 0,
    authenticateCalls: 0,
    deferOpen: false,
    deferProbe: false,
    deferAuthenticate: false,
  };
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => (handlers[name] = fn);
  const mocks = {
    electron: {
      app: {
        commandLine: { appendSwitch() {} },
        requestSingleInstanceLock: () => false,
        quit() {},
        on() {},
      },
      ipcMain,
      globalShortcut: { unregister() {}, isRegistered: () => false },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (data) => data.toString(),
      },
    },
    "./native": {},
    "./setup-window": {},
    "./presence": {},
    "./controls/review": { reviewing: () => false },
    "./codex": {
      Server: class {
        account() {
          return true;
        }
        request(method) {
          assert.equal(method, "model/list");
          const catalog = Promise.withResolvers();
          catalogs.push(catalog);
          return catalog.promise;
        }
        close() {}
      },
      Subscription: class {
        constructor(_, callbacks) {
          clients.push(callbacks);
        }
        close() {}
      },
      inspect: async () => codex,
    },
    "./antigravity": {
      command() {
        if (antigravity.missing)
          throw Error("Install the Antigravity CLI first, then try again.");
        return ["agy", []];
      },
      Server: class {
        constructor(options) {
          this.options = options;
          this.closed = false;
          this.closeReasons = [];
          antigravity.servers.push(this);
        }
        async open() {
          if (antigravity.deferOpen) {
            const pending = Promise.withResolvers();
            pending.server = this;
            antigravity.opens.push(pending);
            await pending.promise;
          }
          if (antigravity.openError) throw antigravity.openError;
          this.outdated = antigravity.outdated;
          this.version = antigravity.version;
          this.authMethods = [{ id: "google" }];
        }
        async probe(signingIn) {
          antigravity.probeCalls++;
          if (antigravity.deferProbe) {
            const pending = Promise.withResolvers();
            pending.signingIn = signingIn;
            pending.server = this;
            antigravity.probes.push(pending);
            return pending.promise;
          }
          return {
            signedIn: antigravity.signedIn,
            models: antigravity.signedIn ? antigravity.models : [],
          };
        }
        async authenticate() {
          antigravity.authenticateCalls++;
          if (antigravity.deferAuthenticate) {
            const pending = Promise.withResolvers();
            pending.server = this;
            antigravity.authenticates.push(pending);
            await pending.promise;
          }
          if (antigravity.authenticateError)
            throw antigravity.authenticateError;
          antigravity.signedIn = antigravity.authenticateSignedIn;
          return true;
        }
        close(reason) {
          this.closed = true;
          this.closeReasons.push(reason);
        }
      },
      Antigravity: class {
        constructor(_, callbacks) {
          clients.push(callbacks);
        }
        close() {}
      },
    },
    "./connector": {
      async installConnector({ progress }) {
        installs.push(1);
        progress(150e6, 150e6);
        if (codex.download) throw codex.download;
      },
    },
    "./updates": {
      Updates: class {
        close() {}
      },
    },
    "./controls/platform": { platformAccess: () => ({ close() {} }) },
    "./connections": {
      ...require("../app/connections"),
      inspectServer(...args) {
        const check = Promise.withResolvers();
        check.args = args;
        checks.push(check);
        return check.promise;
      },
      checkKey(...args) {
        const check = Promise.withResolvers();
        check.args = args;
        checks.push(check);
        return check.promise;
      },
    },
    "./save-file": file
      ? require("../app/save-file")
      : { saveFile: (_, data) => writes.push(JSON.parse(data)) },
  };
  const filename = require.resolve("../app/main");
  const load = createRequire(filename);
  const boot = compileFunction(
    readFileSync(filename, "utf8") +
      `\nconfigPath = file;
      config = { provider: "chatgpt", ...initial };
      setup = {
        owns: () => true,
        send() {},
        ended() {},
        stopTrial() {},
        close() {},
        closed: setupClosed,
      };
      settings = () => ({
        provider: provider(),
        model: config.models?.[provider()],
        ...chatHearing(),
      });
      return {
        settings: () => settings(),
        setup,
        remember,
        openClient: () => connect(),
        cleanup,
      };`,
    ["require", "process", "initial", "file"],
    { filename },
  );
  const { settings, setup, remember, openClient, cleanup } = boot(
    (name) => mocks[name] ?? load(name),
    { platform: "win32", env: { ...env }, argv: [] },
    initial,
    file,
  );
  const invoke = (name, ...args) => handlers[name]({}, ...args);
  const connect = (model) =>
    invoke("connect", {
      connection: "openai",
      model,
      key: "synthetic-" + model,
    });
  const warm = () => ipcMain.emit("warm", {});
  return {
    checks,
    writes,
    invoke,
    connect,
    catalogs,
    codex,
    antigravity,
    installs,
    clients,
    settings,
    setup,
    remember,
    openClient,
    cleanup,
    warm,
  };
}

test("More models checks just the chosen local model before switching", async () => {
  const root = "http://localhost:1234/v1";
  const { invoke, writes, checks } = session({
    provider: "custom",
    customBaseUrl: root,
    models: { custom: "current" },
  });
  const choose = (model) => invoke("connect", { connection: "custom", model });
  const rejected = choose("text-only");
  assert.equal(checks.length, 1);
  assert.equal(checks[0].args[0], root);
  assert.equal(checks[0].args[3], "text-only");
  checks[0].resolve({ models: [{ id: "text-only", sees: null }] });
  await assert.rejects(rejected, /see pictures/);
  assert.equal(writes.length, 0);

  const first = choose("slow");
  const second = choose("chosen");
  checks[2].resolve({ models: [{ id: "chosen", sees: true }] });
  assert.equal((await second).model, "chosen");
  checks[1].resolve({ models: [{ id: "slow", sees: true }] });
  assert.equal(await first, null);
  assert.deepEqual(
    writes.map((w) => w.models.custom),
    ["chosen"],
  );
});

test("a ChatGPT model change requires a current, available vision model", async () => {
  const { invoke, writes, catalogs } = session({
    provider: "chatgpt",
    models: { chatgpt: "current" },
  });
  const choose = (model) => invoke("connect", { connection: "chatgpt", model });
  const data = [
    { model: "hidden", hidden: true, inputModalities: ["image"] },
    { model: "text", inputModalities: ["text"] },
    { model: "available", inputModalities: ["image"] },
  ];
  for (const id of ["missing", "hidden", "text"]) {
    const pending = choose(id);
    await Promise.resolve();
    catalogs.shift()?.resolve({ data });
    await assert.rejects(pending, /available ChatGPT vision model/);
    assert.equal(writes.length, 0);
  }
  const pending = choose("available");
  await Promise.resolve();
  catalogs.shift().resolve({ data });
  assert.equal((await pending).model, "available");
  const late = choose("current");
  await Promise.resolve();
  await invoke("connect", { connection: "here", model: "qwen3-vl-2b" });
  catalogs
    .shift()
    .resolve({ data: [{ model: "current", inputModalities: ["image"] }] });
  assert.equal(await late, null);
  assert.deepEqual(
    writes.map((w) => w.provider),
    ["chatgpt", "here"],
  );
});

test("Settings knows whether the chosen ChatGPT model can hear", async () => {
  const data = [
    { model: "sees", inputModalities: ["image"] },
    { model: "hears", inputModalities: ["image", "audio"] },
  ];
  const { invoke, catalogs, settings, clients, warm } = session({
    models: { chatgpt: "sees" },
  });
  const known = ({ deaf, hearers }) => [deaf, [...hearers]];
  assert.deepEqual(known(settings()), [null, []], "nobody asked yet");
  // The connector tells when it starts, without another question.
  warm();
  clients[0].selected("sees", codexModels(data));
  assert.deepEqual(known(settings()), [true, ["hears"]]);
  const choose = async (model) => {
    const pending = invoke("connect", { connection: "chatgpt", model });
    await Promise.resolve();
    catalogs.shift().resolve({ data });
    return pending;
  };
  assert.deepEqual(known(await choose("hears")), [false, ["hears"]]);
  assert.deepEqual(known(await choose("sees")), [true, ["hears"]]);
  // With text from this computer, or another AI, it makes no difference.
  await invoke("set", "localVoice", true);
  assert.equal(settings().deaf, false);
  await invoke("set", "localVoice", false);
  assert.equal(settings().deaf, true);
  await invoke("connect", { connection: "here", model: "qwen3-vl-2b" });
  assert.equal(settings().deaf, false);
});

test("a model that an old Codex doesn't know says how to get it", async () => {
  const { invoke, writes, catalogs, codex } = session({
    models: { chatgpt: "gpt-5.5" },
  });
  codex.outdated = true;
  const pending = invoke("connect", {
    connection: "chatgpt",
    model: "gpt-6.1-terra",
  });
  await Promise.resolve();
  const data = [{ model: "gpt-5.5", inputModalities: ["image"] }];
  catalogs.shift().resolve({ data });
  await assert.rejects(
    pending,
    /needs a newer ChatGPT connector\. Press Switch/,
  );
  assert.equal(writes.length, 0);
});

test("setup replaces a missing, broken or old Codex and keeps a current one", async () => {
  const { invoke, codex, installs } = session();
  await invoke("connector");
  assert.equal(installs.length, 0);
  codex.outdated = true;
  await invoke("connector");
  assert.equal(installs.length, 1);
  // Without the download, an older Codex may still have a model that works.
  codex.download = Object.assign(Error("offline"), { kind: "offline" });
  await invoke("connector");
  assert.equal(installs.length, 2);
  Object.assign(codex, { works: false, outdated: false });
  await assert.rejects(invoke("connector"), /couldn’t be downloaded/);
  codex.download.kind = "certificate";
  await assert.rejects(invoke("connector"), /server’s certificate/);
  codex.download.kind = "space";
  await assert.rejects(invoke("connector"), /enough free space/);
  delete codex.download;
  await invoke("connector");
  assert.equal(installs.length, 6);
});

test("a partial settings write or failed replacement preserves the saved preferences", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-preferences-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "preferences.json");
  const initial = { shortcut: "Control+Space", reviewMode: "all" };
  const original = JSON.stringify(initial);
  fs.writeFileSync(file, original, { mode: 0o600 });
  let failure = "write";
  const { writeFileSync, fsyncSync, renameSync } = fs;
  t.mock.method(fs, "writeFileSync", (target, data, options) => {
    if (failure === "write") {
      writeFileSync(target, data.slice(0, 4), options);
      throw Error("Disk full");
    }
    writeFileSync(target, data, options);
  });
  t.mock.method(fs, "fsyncSync", (fd) => {
    if (failure === "flush") throw Error("Disk full");
    fsyncSync(fd);
  });
  t.mock.method(fs, "renameSync", (from, to) => {
    if (failure === "rename") throw Error("File in use");
    renameSync(from, to);
  });
  const { invoke } = session(initial, {}, file);
  for (failure of ["write", "flush", "rename"]) {
    await assert.rejects(
      async () => invoke("set", "reviewMode", "matters"),
      /Disk full|File in use/,
    );
    assert.equal(readFileSync(file, "utf8"), original);
    assert.deepEqual(fs.readdirSync(dir), ["preferences.json"]);
  }
  failure = "";
  await invoke("set", "voice", false);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.reviewMode, "all");
  assert.equal(saved.shortcut, initial.shortcut);
  assert.equal(saved.voice, false);
  if (process.platform !== "win32")
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  assert.deepEqual(fs.readdirSync(dir), ["preferences.json"]);
  assert.equal(fs.fsyncSync.mock.callCount(), 3);
});

test("Switch AI can check an inactive OpenRouter environment key without exposing it", async () => {
  const env = { OPENROUTER_API_KEY: "sk-or-synthetic" };
  const initial = {
    provider: "chatgpt",
    models: { openrouter: "test/vision" },
  };
  const { checks, writes, invoke } = session(initial, env);
  const payloads = [];
  const panel = { addEventListener() {}, querySelector() {}, append() {} };
  const ui = {
    panel,
    window: panel,
    $: () => panel,
    fail: assert.fail,
    h() {},
    tip() {},
    reason: (e) => e.message,
    tr: (s, args) => s.replace("{variable}", args?.variable),
    opens: (title, detail, onclick) => ({ title, detail, onclick }),
    prefs: {
      ...initial,
      models: modelSettings(initial, env),
      credentials: credentials(initial, {}),
    },
    sky: {
      invoke(name, payload) {
        if (name === "settings") return new Promise(() => {});
        payloads.push(JSON.parse(JSON.stringify(payload)));
        return invoke(name, payload);
      },
    },
  };
  const row = runInNewContext(
    readFileSync(require.resolve("../app/settings"), "utf8") +
      `\npage = "switch";
      applyPrefs = (saved) => Object.assign(prefs, saved);
      go = (next) => page = next;
      () => pages.switch().find((entry) => entry?.title === "OpenRouter");`,
    ui,
  );
  assert.equal(row(), undefined);
  ui.prefs.credentials = credentials(initial, env);
  const router = row();
  assert.equal(router?.detail, "Key from OPENROUTER_API_KEY");
  assert.equal(checks.length, 0);
  const failed = router.onclick();
  assert.ok(router.disabled);
  assert.deepEqual(payloads, [
    { connection: "openrouter", model: "test/vision" },
  ]);
  assert.deepEqual(checks[0].args, [
    "openrouter",
    "test/vision",
    env.OPENROUTER_API_KEY,
  ]);
  checks[0].reject(Error("Refused"));
  await failed;
  assert.equal(router.disabled, false);
  assert.deepEqual(writes, []);
  assert.equal(ui.prefs.provider, "chatgpt");
  const accepted = router.onclick();
  checks[1].resolve();
  await accepted;
  assert.equal(writes[0].provider, "openrouter");
  assert.equal(writes[0].routerSecret, undefined);
  assert.equal(
    JSON.stringify(ui.prefs).includes(env.OPENROUTER_API_KEY),
    false,
  );
  assert.equal(row(), undefined);
  ui.prefs.provider = "routerlive";
  assert.equal(row(), undefined);
});

test("an entered key is checked and used although Windows has one too", async () => {
  const env = { DEEPSEEK_API_KEY: "sk-from-windows" };
  const { checks, writes, invoke } = session({}, env);
  const enter = (key) =>
    invoke("connect", { connection: "deepseek", model: "deepseek-flash", key });
  const refused = enter("sk-mistyped");
  assert.equal(checks[0].args[2], "sk-mistyped");
  checks[0].reject(Error("Refused"));
  await assert.rejects(refused, /Refused/);
  assert.deepEqual(writes, []);

  const accepted = enter("sk-entered");
  assert.equal(checks[1].args[2], "sk-entered");
  checks[1].resolve();
  await accepted;
  assert.equal(writes[0].provider, "deepseek");
  const saved = Buffer.from(writes[0].deepseekSecret, "base64").toString();
  assert.equal(saved, "sk-entered");
  assert.ok(!JSON.stringify(writes).includes(env.DEEPSEEK_API_KEY));
  invoke("forgetKey");
  assert.equal(writes[1].deepseekSecret, undefined);
  assert.equal(writes[1].enteredKeys, undefined);
});

test("editing or leaving a pending key check keeps the previous connection", async () => {
  for (const leave of ["edit", "back", "close"]) {
    const { setup, remember, connect, checks, writes, invoke } = session();
    let closed = false;
    setup.window = { isDestroyed: () => closed };
    remember("key");
    const pending = connect("first");
    if (leave === "back") {
      remember("ai");
      remember("key");
    } else if (leave === "edit") await invoke("setup", "cancelKey");
    else closed = true;
    const before = writes.length;
    checks[0].resolve();
    assert.equal(await pending, null);
    assert.equal(writes.length, before);
    assert.equal(writes.at(-1).provider, "chatgpt");
  }
});

test("an earlier check cannot undo a newer model, key or setup progress", async () => {
  const { checks, writes, invoke, connect } = session();
  const first = connect("first");
  const second = connect("second");
  checks[1].resolve();
  await second;
  invoke("set", "setupStep", "practice");
  invoke("set", "preferences", "Current instructions");
  checks[0].resolve();
  const stale = await first;
  assert.equal(writes.length, 3);
  const saved = writes.at(-1);
  assert.equal(saved.models.openai, "second");
  assert.equal(
    Buffer.from(saved.secret, "base64").toString(),
    "synthetic-second",
  );
  assert.equal(saved.preferences, "Current instructions");
  assert.equal(saved.setupStep, "practice");
  assert.equal(stale, null);
});

test("the latest key check keeps settings changed while it ran", async () => {
  const { checks, writes, invoke, connect } = session();
  const pending = connect("vision");
  invoke("set", "preferences", "Updated while checking");
  invoke("set", "reviewMode", "all");
  invoke("set", "autoListen", true);
  invoke("set", "shareControls", true);
  checks[0].resolve();
  await pending;
  const saved = writes.at(-1);
  assert.equal(saved.models.openai, "vision");
  assert.equal(saved.preferences, "Updated while checking");
  assert.equal(saved.reviewMode, "all");
  // Consent for the old provider stays with that provider.
  assert.notEqual(saved.autoListen, true);
  assert.equal(saved.shareControls, false);
  assert.equal(checks.length, 1);
});

test("a key change keeps the current provider’s consent and a switch respects an opt-out", async () => {
  for (const same of [true, false]) {
    const { checks, writes, invoke, connect } = session({
      provider: same ? "openai" : "chatgpt",
    });
    const pending = connect("vision");
    invoke("set", "autoListen", same);
    invoke("set", "shareControls", true);
    invoke("set", "reviewMode", "never");
    checks[0].resolve();
    await pending;
    const saved = writes.at(-1);
    assert.equal(saved.autoListen, same);
    assert.equal(saved.shareControls, same);
    assert.equal(saved.reviewMode, same ? "never" : "matters");
  }
});

test("a superseded check cannot save or report an error while its replacement is pending", async () => {
  for (const outcome of ["resolve", "reject"]) {
    const { checks, writes, connect } = session();
    const first = connect("first");
    const second = connect("second");
    checks[0][outcome](Error("old error"));
    assert.equal(await first, null);
    checks[1].reject(Error("new error"));
    await assert.rejects(second, /new error/);
    assert.deepEqual(writes, []);
  }
});

test("forgetting a key or selecting a local model cancels an earlier check", async () => {
  for (const forget of [true, false]) {
    const { checks, writes, invoke, connect } = session({
      provider: "openai",
      secret: Buffer.from("synthetic").toString("base64"),
    });
    const pending = connect("replacement");
    if (forget) await invoke("forgetKey");
    else await invoke("connect", { connection: "here", model: "qwen3-vl-2b" });
    checks[0].resolve();
    await pending;
    assert.equal(writes.length, 1);
    if (forget) assert.equal(writes[0].secret, undefined);
    else assert.equal(writes[0].provider, "here");
  }
});

test("antigravityAccount reports missing, outdated, signed-out, login, empty and active states", async () => {
  const { invoke, antigravity, cleanup } = session({
    provider: "antigravity",
    models: { antigravity: "gemini-3.1-pro" },
  });

  antigravity.missing = true;
  assert.deepEqual(await invoke("antigravityAccount", false), {
    ok: false,
    missing: true,
    error: "Install the Antigravity CLI first, then try again.",
  });
  assert.equal(antigravity.servers.length, 0);
  antigravity.missing = false;

  antigravity.outdated = true;
  assert.deepEqual(await invoke("antigravityAccount", false), {
    ok: false,
    outdated: true,
    error: "This needs a newer Antigravity CLI. Update agy and try again.",
  });
  assert.deepEqual(antigravity.servers.at(-1).options, { isolate: true });
  assert.equal(antigravity.servers.at(-1).closed, true);
  antigravity.outdated = false;

  antigravity.signedIn = false;
  assert.deepEqual(await invoke("antigravityAccount", false), {
    ok: false,
    signedIn: false,
    error: "Sign in with Antigravity in Opensky Settings.",
  });
  assert.equal(antigravity.authenticateCalls, 0);
  assert.equal(antigravity.servers.at(-1).closed, true);

  antigravity.authenticateSignedIn = false;
  assert.deepEqual(await invoke("antigravityAccount", true), {
    ok: false,
    signedIn: false,
    error: "Antigravity did not finish signing in. Try again.",
  });
  assert.equal(antigravity.authenticateCalls, 1);
  assert.equal(antigravity.servers.at(-1).closed, true);

  antigravity.authenticateSignedIn = true;
  assert.deepEqual(await invoke("antigravityAccount", true), {
    ok: true,
    models: antigravity.models,
    version: "1.2.0",
  });
  assert.equal(antigravity.authenticateCalls, 2);
  assert.equal(antigravity.servers.at(-1).closed, true);

  const savedModels = antigravity.models;
  antigravity.models = [];
  assert.deepEqual(await invoke("antigravityAccount", false), {
    ok: false,
    error: "Select an available Antigravity model in Settings.",
  });
  antigravity.models = savedModels;

  antigravity.openError = Error("ACP crashed");
  assert.deepEqual(await invoke("antigravityAccount", false), {
    ok: false,
    error: "ACP crashed",
  });
  assert.equal(antigravity.servers.at(-1).closed, true);
  antigravity.openError = null;

  // Starting a second check cancels the previous server, and cleanup closes any in-flight one.
  antigravity.deferProbe = true;
  const first = invoke("antigravityAccount", false);
  await Promise.resolve();
  const firstServer = antigravity.servers.at(-1);
  const second = invoke("antigravityAccount", false);
  assert.equal(firstServer.closed, true);
  assert.equal(firstServer.closeReasons[0], "Sign-in cancelled.");
  await Promise.resolve();
  const secondServer = antigravity.servers.at(-1);
  cleanup();
  assert.equal(secondServer.closed, true);
  assert.equal(secondServer.closeReasons[0], "Sign-in cancelled.");
  antigravity.probes.shift().reject(Error("Sign-in cancelled."));
  antigravity.probes.shift().reject(Error("Closed."));
  assert.deepEqual(await first, { ok: false, error: "Sign-in cancelled." });
  assert.deepEqual(await second, { ok: false, error: "Sign-in cancelled." });
  for (const server of antigravity.servers) {
    assert.deepEqual(server.options, { isolate: true });
  }
});

test("models handler lists Antigravity models or throws the account error", async () => {
  const { invoke, antigravity } = session({
    provider: "antigravity",
    models: { antigravity: "gemini-3.1-pro" },
  });
  assert.deepEqual(await invoke("models"), [
    { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
    { id: "gemini-3-flash", name: "Gemini 3 Flash" },
  ]);

  antigravity.missing = true;
  await assert.rejects(
    invoke("models"),
    /Install the Antigravity CLI first, then try again\./,
  );
  antigravity.missing = false;

  antigravity.outdated = true;
  await assert.rejects(
    invoke("models"),
    /This needs a newer Antigravity CLI\. Update agy and try again\./,
  );
  antigravity.outdated = false;

  antigravity.signedIn = false;
  await assert.rejects(
    invoke("models"),
    /Sign in with Antigravity in Opensky Settings\./,
  );
});

test("an Antigravity model change requires an available model and keeps the previous one on failure", async () => {
  const { invoke, writes, antigravity } = session({
    provider: "antigravity",
    models: { antigravity: "gemini-3.1-pro" },
  });
  const choose = (model) =>
    invoke("connect", { connection: "antigravity", model });

  await assert.rejects(
    choose("not-in-account"),
    /Select an available Antigravity model in Settings\./,
  );
  assert.equal(writes.length, 0);

  antigravity.missing = true;
  await assert.rejects(
    choose("gemini-3-flash"),
    /Install the Antigravity CLI first, then try again\./,
  );
  assert.equal(writes.length, 0);
  antigravity.missing = false;

  antigravity.outdated = true;
  await assert.rejects(
    choose("gemini-3-flash"),
    /This needs a newer Antigravity CLI\. Update agy and try again\./,
  );
  assert.equal(writes.length, 0);
  antigravity.outdated = false;

  antigravity.signedIn = false;
  await assert.rejects(
    choose("gemini-3-flash"),
    /Sign in with Antigravity in Opensky Settings\./,
  );
  assert.equal(writes.length, 0);
  antigravity.signedIn = true;

  assert.equal((await choose("gemini-3-flash")).model, "gemini-3-flash");
  assert.deepEqual(
    writes.map((w) => w.models.antigravity),
    ["gemini-3-flash"],
  );

  antigravity.deferProbe = true;
  const late = choose("gemini-3.1-pro");
  await Promise.resolve();
  await invoke("connect", { connection: "here", model: "qwen3-vl-2b" });
  antigravity.probes.shift().resolve({
    signedIn: true,
    models: antigravity.models,
  });
  assert.equal(await late, null);
  assert.deepEqual(
    writes.map((w) => w.provider),
    ["antigravity", "here"],
  );
});

test("Antigravity model selection does not overwrite ChatGPT hearing state", async () => {
  const data = [
    { model: "sees", inputModalities: ["image"] },
    { model: "hears", inputModalities: ["image", "audio"] },
  ];
  const { invoke, settings, clients, warm, openClient, antigravity } = session({
    models: { chatgpt: "sees" },
  });
  warm();
  clients[0].selected("sees", codexModels(data));
  assert.deepEqual(settings().hearers, ["hears"]);
  await invoke("connect", {
    connection: "antigravity",
    model: "gemini-3.1-pro",
  });
  openClient();
  clients[1].selected("gemini-3.1-pro", antigravity.models);
  assert.equal(settings().provider, "antigravity");
  assert.equal(settings().deaf, false);
  assert.deepEqual(settings().hearers, ["hears"]);
});

test("switching to Antigravity from another provider validates first and preserves previous provider on failure", async () => {
  for (const initial of [
    {
      provider: "openai",
      models: { openai: "gpt-4o" },
      secret: Buffer.from("synthetic").toString("base64"),
    },
    {
      provider: "chatgpt",
      models: { chatgpt: "gpt-5" },
    },
  ]) {
    const { invoke, writes, settings, antigravity } = session(initial);
    const switchTo = (model) =>
      invoke("connect", { connection: "antigravity", model });

    antigravity.missing = true;
    await assert.rejects(
      switchTo("gemini-3.1-pro"),
      /Install the Antigravity CLI first, then try again\./,
    );
    assert.equal(writes.length, 0);
    assert.equal(settings().provider, initial.provider);
    antigravity.missing = false;

    antigravity.outdated = true;
    await assert.rejects(
      switchTo("gemini-3.1-pro"),
      /This needs a newer Antigravity CLI\. Update agy and try again\./,
    );
    assert.equal(writes.length, 0);
    assert.equal(settings().provider, initial.provider);
    antigravity.outdated = false;

    antigravity.signedIn = false;
    await assert.rejects(
      switchTo("gemini-3.1-pro"),
      /Sign in with Antigravity in Opensky Settings\./,
    );
    assert.equal(writes.length, 0);
    assert.equal(settings().provider, initial.provider);
    antigravity.signedIn = true;

    await assert.rejects(
      switchTo("not-in-account"),
      /Select an available Antigravity model in Settings\./,
    );
    assert.equal(writes.length, 0);
    assert.equal(settings().provider, initial.provider);

    const saved = await switchTo("gemini-3.1-pro");
    assert.equal(saved.provider, "antigravity");
    assert.equal(saved.model, "gemini-3.1-pro");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].provider, "antigravity");
    assert.equal(writes[0].models.antigravity, "gemini-3.1-pro");
    for (const server of antigravity.servers) {
      assert.deepEqual(server.options, { isolate: true });
    }
  }
});

test("leaving the Antigravity setup step or closing Setup cancels pending sign-in immediately", async () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  // 1. Leaving step via remember("ai") during probe(true) cancels and prevents authenticate().
  {
    const { invoke, remember, antigravity } = session();
    antigravity.deferProbe = true;
    remember("antigravity");
    const pending = invoke("antigravityAccount", true);
    await tick();
    const server = antigravity.servers.at(-1);
    assert.deepEqual(server.options, { isolate: true });
    // Staying on the antigravity step keeps the login server alive.
    remember("antigravity");
    assert.equal(server.closed, false);

    remember("ai");
    assert.equal(server.closed, true);
    assert.equal(server.closeReasons[0], "Sign-in cancelled.");

    // Even if probe resolves afterwards, authenticate() must not be called.
    antigravity.probes.shift().resolve({ signedIn: false, models: [] });
    assert.deepEqual(await pending, { ok: false, error: "Sign-in cancelled." });
    assert.equal(antigravity.authenticateCalls, 0);
  }

  // 2. Closing Setup via setup.closed() during authenticate() cancels and skips post-login probe().
  {
    const { invoke, setup, antigravity } = session();
    antigravity.signedIn = false;
    antigravity.deferAuthenticate = true;
    const pending = invoke("antigravityAccount", true);
    await tick();
    const server = antigravity.servers.at(-1);
    assert.equal(antigravity.probeCalls, 1);
    assert.equal(antigravity.authenticateCalls, 1);
    assert.equal(server.closed, false);

    setup.closed();
    assert.equal(server.closed, true);
    assert.equal(server.closeReasons[0], "Sign-in cancelled.");

    // Even if authenticate resolves afterwards, post-login probe() must not run.
    antigravity.authenticates.shift().resolve(true);
    assert.deepEqual(await pending, { ok: false, error: "Sign-in cancelled." });
    assert.equal(antigravity.probeCalls, 1);
  }

  // 3. Closing Setup via setup.closed() during open() cancels before probe().
  {
    const { invoke, setup, antigravity } = session();
    antigravity.deferOpen = true;
    antigravity.deferProbe = true;
    const pending = invoke("antigravityAccount", true);
    const server = antigravity.servers.at(-1);
    assert.equal(server.closed, false);

    setup.closed();
    assert.equal(server.closed, true);
    assert.equal(server.closeReasons[0], "Sign-in cancelled.");

    antigravity.opens.shift().resolve();
    assert.deepEqual(await pending, { ok: false, error: "Sign-in cancelled." });
    assert.equal(antigravity.probeCalls, 0);
  }

  // 4. Leaving step during post-authenticate probe(false) discards stale models.
  {
    const { invoke, remember, antigravity } = session();
    antigravity.signedIn = false;
    antigravity.deferProbe = true;
    const pending = invoke("antigravityAccount", true);
    await tick();
    antigravity.probes.shift().resolve({ signedIn: false, models: [] });
    await tick();
    const server = antigravity.servers.at(-1);
    assert.equal(antigravity.authenticateCalls, 1);
    assert.equal(antigravity.probes.length, 1);
    assert.equal(antigravity.probes[0].signingIn, false);

    remember("ai");
    assert.equal(server.closed, true);
    assert.equal(server.closeReasons[0], "Sign-in cancelled.");

    antigravity.probes.shift().resolve({
      signedIn: true,
      models: antigravity.models,
    });
    assert.deepEqual(await pending, { ok: false, error: "Sign-in cancelled." });
  }
});

test("saveConfig persists antigravityAccount, antigravityEffort, and sanitized antigravityAccounts", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text),
    decryptString: (data) => data.toString(),
  };

  // Default antigravity save defaults effort to "medium" and account to "".
  const initial = saveConfig(
    {},
    {
      provider: "antigravity",
      model: "gemini-helium",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(initial.antigravityEffort, "medium");
  assert.equal(initial.antigravityAccount, "");

  // Valid effort, account, and sanitized accounts list (deduped, traversal rejected, labels trimmed/capped at 60, list capped at 20).
  const manyAccounts = [
    { id: "opensky-ag-work-a1b2", label: "  Work Studio  " },
    { id: "../evil", label: "Traversal" },
    { id: "", label: "Empty" },
    { id: "opensky-ag-work-a1b2", label: "Duplicate" },
    { id: "antigravity-acp", label: "x".repeat(80) },
    ...Array.from({ length: 25 }, (_, i) => ({
      id: `opensky-ag-extra-${i}`,
      label: `Extra ${i}`,
    })),
  ];
  const saved = saveConfig(
    initial,
    {
      provider: "antigravity",
      model: "gemini-helium",
      preferences: "",
      antigravityEffort: "high",
      antigravityAccount: "opensky-ag-work-a1b2",
      antigravityAccounts: manyAccounts,
    },
    storage,
    {},
  );
  assert.equal(saved.antigravityEffort, "high");
  assert.equal(saved.antigravityAccount, "opensky-ag-work-a1b2");
  assert.equal(saved.antigravityAccounts.length, 20);
  assert.deepEqual(saved.antigravityAccounts[0], {
    id: "opensky-ag-work-a1b2",
    label: "Work Studio",
  });
  assert.deepEqual(saved.antigravityAccounts[1], {
    id: "antigravity-acp",
    label: "x".repeat(60),
  });

  // Invalid values in a subsequent save keep previously persisted valid values.
  const kept = saveConfig(
    saved,
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      preferences: "",
      antigravityEffort: "ultra",
      antigravityAccount: "../escape",
    },
    storage,
    {},
  );
  assert.equal(kept.antigravityEffort, "high");
  assert.equal(kept.antigravityAccount, "opensky-ag-work-a1b2");
  assert.equal(kept.antigravityAccounts.length, 20);
});

test("setOption validates antigravityEffort, antigravityAccount, adobeScriptsMode, and lolCoach", () => {
  for (const effort of ["low", "medium", "high", "xhigh"]) {
    assert.equal(
      setOption({}, "antigravityEffort", effort).antigravityEffort,
      effort,
    );
  }
  for (const bad of ["", "max", "LOW", null, 1]) {
    assert.throws(() => setOption({}, "antigravityEffort", bad));
  }

  for (const account of ["", "antigravity-acp", "opensky-ag-work-a1b2"]) {
    assert.equal(
      setOption({}, "antigravityAccount", account).antigravityAccount,
      account,
    );
  }
  for (const bad of ["../evil", "a/b", "a\\b", "-flag", "with space", null]) {
    assert.throws(() => setOption({}, "antigravityAccount", bad));
  }

  for (const mode of ["ask", "undoable"]) {
    assert.equal(
      setOption({}, "adobeScriptsMode", mode).adobeScriptsMode,
      mode,
    );
  }
  for (const bad of ["", "auto", "never", true, null]) {
    assert.throws(() => setOption({}, "adobeScriptsMode", bad));
  }

  assert.equal(setOption({}, "lolCoach", true).lolCoach, true);
  assert.equal(setOption({}, "lolCoach", false).lolCoach, false);
  for (const bad of ["true", 1, null, undefined]) {
    assert.throws(() => setOption({}, "lolCoach", bad));
  }
});
