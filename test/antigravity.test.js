const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { setImmediate: tick } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");
const {
  Antigravity,
  Server,
  DesktopMcpServer,
  command,
  inspect,
  tooOld,
  discoverAccounts,
  createAccountId,
} = require("../app/antigravity");
const {
  antigravityModels,
  antigravityThoughtLevels,
  antigravityEfforts,
  defaultAntigravityEffort,
  validAntigravityAccount,
  validAntigravityEffort,
} = require("../app/providers");
const aiCatalog = require("../app/ai");
const { trouble } = require("../app/trouble");
const { endpoint } = require("../app/local-services");

const screenshot = (name) =>
  "data:image/jpeg;base64," +
  fs.readFileSync(path.join(__dirname, "fixtures", name + ".jpg"), "base64");

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.written = [];
  child.stdin.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) child.written.push(JSON.parse(line));
    }
  });
  child.kill = () => {
    child.killed = true;
  };
  child.sendLine = (msg) => child.stdout.write(JSON.stringify(msg) + "\n");
  return child;
}

test("command() discovers agy across platforms, respects OPENSKY_AGY_PATH, and fails cleanly when missing", () => {
  // Explicit override wins over PATH.
  assert.deepEqual(
    command({
      env: { OPENSKY_AGY_PATH: "/custom/agy", PATH: "/usr/bin" },
      platform: "linux",
      home: "/home/dev",
      exists: (p) => p === "/custom/agy" || p === "/usr/bin/agy",
    }),
    ["/custom/agy", []],
  );

  // Windows: PATH, LOCALAPPDATA\agy\bin, and ~/.local/bin
  for (const [env, found] of [
    [{ PATH: "C:\\Tools;C:\\Other" }, "C:\\Tools\\agy.exe"],
    [
      { PATH: "", LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local" },
      "C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe",
    ],
    [{ PATH: "" }, "C:\\Users\\dev\\.local\\bin\\agy.exe"],
  ]) {
    assert.deepEqual(
      command({
        env,
        platform: "win32",
        home: "C:\\Users\\dev",
        exists: (p) => p === found,
      }),
      [found, []],
    );
  }

  // macOS: PATH, ~/.local/bin, /opt/homebrew/bin, /usr/local/bin
  for (const found of [
    "/Users/dev/.local/bin/agy",
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ]) {
    assert.deepEqual(
      command({
        env: { PATH: "/bin" },
        platform: "darwin",
        home: "/Users/dev",
        exists: (p) => p === found,
      }),
      [found, []],
    );
  }

  // Linux: PATH, ~/.local/bin, /usr/local/bin, /usr/bin
  for (const found of [
    "/home/dev/.local/bin/agy",
    "/usr/local/bin/agy",
    "/usr/bin/agy",
  ]) {
    assert.deepEqual(
      command({
        env: { PATH: "" },
        platform: "linux",
        home: "/home/dev",
        exists: (p) => p === found,
      }),
      [found, []],
    );
  }

  assert.throws(
    () =>
      command({
        env: { OPENSKY_AGY_PATH: "/missing/agy", PATH: "/bin" },
        platform: "linux",
        home: "/home/dev",
        exists: () => false,
      }),
    { message: "Install the Antigravity CLI first, then try again." },
  );
});

test("tooOld() flags CLI versions below 1.5 and accepts 1.5+", () => {
  for (const value of [
    "0.9.9",
    "1.0.0",
    "1.4.9",
    "v1.4.12",
    { version: "1.4.0" },
    { agentInfo: { version: "1.4.99" } },
  ])
    assert.equal(tooOld(value), true, JSON.stringify(value));

  for (const value of [
    "1.5.0",
    "1.5.22",
    "v1.5.0-rc.1",
    "2.0.0",
    "",
    undefined,
    "unknown",
    { agentInfo: { version: "1.5.0" } },
  ])
    assert.equal(tooOld(value), false, JSON.stringify(value));
});

test("DesktopMcpServer enforces auth, routes, size limits, and MCP JSON-RPC contract on 127.0.0.1:0", async (t) => {
  const received = [];
  const jpgBase64 = fs.readFileSync(
    path.join(__dirname, "fixtures", "blue.jpg"),
    "base64",
  );
  const mcp = new DesktopMcpServer({
    onDesktopCall: async (args) => {
      received.push(args);
      return {
        content: [
          { type: "text", text: "Clicked button" },
          { type: "image", data: jpgBase64, mimeType: "image/jpeg" },
        ],
      };
    },
  });
  const info = await mcp.start();
  t.after(() => mcp.close());

  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.match(info.token, /^[0-9a-f]{64}$/);
  assert.deepEqual(info.headers, [
    { name: "Authorization", value: "Bearer " + info.token },
  ]);

  const base = info.url.replace(/\/mcp$/, "");
  const auth = {
    Authorization: "Bearer " + info.token,
    "Content-Type": "application/json",
  };
  const rpc = async (payload, headers = auth) => {
    const res = await fetch(info.url, {
      method: "POST",
      headers,
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    });
    return {
      status: res.status,
      text: await res.text(),
    };
  };

  // /.well-known/* returns 404 without requiring Authorization.
  const wk = await fetch(base + "/.well-known/oauth-protected-resource");
  assert.equal(wk.status, 404);

  // Missing or wrong Bearer token returns 401.
  assert.equal(
    (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize" }, {})).status,
    401,
  );
  assert.equal(
    (
      await rpc(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { Authorization: "Bearer " + "0".repeat(64) },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await rpc(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { Authorization: "Bearer short" },
      )
    ).status,
    401,
  );

  // Wrong path -> 404; wrong method -> 405.
  assert.equal(
    (await fetch(base + "/other", { method: "POST", headers: auth })).status,
    404,
  );
  assert.equal(
    (await fetch(info.url, { method: "GET", headers: auth })).status,
    405,
  );

  // Oversized body (> 2 MiB) -> 413.
  const huge = await rpc("a".repeat(2 * 1024 * 1024 + 16));
  assert.equal(huge.status, 413);

  // Invalid JSON -> -32700.
  const badJson = await rpc("{bad");
  assert.equal(badJson.status, 200);
  assert.equal(JSON.parse(badJson.text).error.code, -32700);

  // server/discover -> -32601.
  const disc = await rpc({ jsonrpc: "2.0", id: 2, method: "server/discover" });
  assert.equal(disc.status, 200);
  assert.equal(JSON.parse(disc.text).error.code, -32601);

  // initialize -> protocolVersion + capabilities + opensky_desktop.
  const init = await rpc({
    jsonrpc: "2.0",
    id: 3,
    method: "initialize",
    params: { protocolVersion: "2025-11-25" },
  });
  assert.equal(init.status, 200);
  const initBody = JSON.parse(init.text);
  assert.equal(initBody.result.protocolVersion, "2025-11-25");
  assert.deepEqual(initBody.result.capabilities, { tools: {} });
  assert.equal(initBody.result.serverInfo.name, "opensky_desktop");
  assert.equal(
    initBody.result.serverInfo.version,
    require("../package.json").version,
  );

  // Notification -> HTTP 202 empty body.
  const notif = await rpc({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif.status, 202);
  assert.equal(notif.text, "");

  // tools/list -> only desktop with antigravity/alwaysLoad: true.
  const list = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/list" });
  const tools = JSON.parse(list.text).result.tools;
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "desktop");
  assert.deepEqual(tools[0]._meta, { "antigravity/alwaysLoad": true });
  assert.ok(tools[0].inputSchema?.properties?.steps);

  // tools/call with unknown tool -> -32602.
  const unknownTool = await rpc({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "run_command", arguments: { cmd: "id" } },
  });
  assert.equal(JSON.parse(unknownTool.text).error.code, -32602);
  assert.equal(JSON.parse(unknownTool.text).error.message, "Unknown tool");

  // tools/call desktop -> executes callback and returns text + image.
  const callArgs = {
    steps: [{ action: "click", x: 100, y: 200, effect: "none" }],
  };
  const called = await rpc({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "desktop", arguments: callArgs },
  });
  const callRes = JSON.parse(called.text).result;
  assert.deepEqual(received, [callArgs]);
  assert.deepEqual(callRes.content, [
    { type: "text", text: "Clicked button" },
    { type: "image", data: jpgBase64, mimeType: "image/jpeg" },
  ]);

  // resources/list and resources/read -> -32601.
  for (const method of ["resources/list", "resources/read"]) {
    const res = await rpc({ jsonrpc: "2.0", id: 7, method });
    assert.equal(JSON.parse(res.text).error.code, -32601, method);
  }
});

test("Server writes isolated opensky.md without tools:, strips API keys, sets NO_PROXY, and cleans tmpDir on close", async (t) => {
  let spawned;
  const child = fakeChild();
  const server = new Server({
    isolate: true,
    mcpConfig: {
      url: "http://127.0.0.1:43210/mcp",
      token: "tok123",
      headers: [{ name: "Authorization", value: "Bearer tok123" }],
    },
    systemPrompt: "Control the desktop carefully.",
    commandFn: () => ["/fake/agy", []],
    env: {
      PATH: "/usr/bin",
      OPENAI_API_KEY: "sk-secret",
      GEMINI_API_KEY: "AIza-secret",
      CUSTOM_API_KEY: "secret-2",
      OPENSKY_AGY_PATH: "/fake/agy",
      NO_PROXY: "corp.local,127.0.0.1",
    },
    spawnFn: (program, args, options) => {
      spawned = { program, args, options };
      return child;
    },
  });
  t.after(() => server.close());

  assert.equal(spawned.program, "/fake/agy");
  assert.deepEqual(spawned.args, [
    "acp",
    "--agent",
    "opensky",
    "--include-default-customizations=false",
    "--disable-telemetry",
  ]);
  assert.equal(spawned.options.cwd, server.tmpDir);
  assert.equal(spawned.options.windowsHide, true);
  assert.deepEqual(spawned.options.stdio, ["pipe", "pipe", "ignore"]);

  // Secrets stripped; OPENSKY_AGY_PATH preserved; NO_PROXY/no_proxy merged without duplicates.
  assert.equal(spawned.options.env.OPENAI_API_KEY, undefined);
  assert.equal(spawned.options.env.GEMINI_API_KEY, undefined);
  assert.equal(spawned.options.env.CUSTOM_API_KEY, undefined);
  assert.equal(spawned.options.env.OPENSKY_AGY_PATH, "/fake/agy");
  assert.equal(spawned.options.env.NO_PROXY, "corp.local,127.0.0.1,localhost");
  assert.equal(spawned.options.env.no_proxy, "corp.local,127.0.0.1,localhost");

  // Agent markdown file has frontmatter with excludeDefaultComponents: true and NO tools: key.
  const mdPath = path.join(server.tmpDir, ".agents", "agents", "opensky.md");
  const md = fs.readFileSync(mdPath, "utf8");
  const [, frontmatter, body] = md.split("---\n");
  assert.match(frontmatter, /^name: opensky$/m);
  assert.match(frontmatter, /^excludeDefaultComponents: true$/m);
  assert.match(frontmatter, /^mainAgent: true$/m);
  assert.match(frontmatter, /^subagent: false$/m);
  assert.match(frontmatter, /name: opensky_desktop/);
  assert.match(frontmatter, /serverUrl: "http:\/\/127\.0\.0\.1:43210\/mcp"/);
  assert.match(frontmatter, /Authorization: "Bearer tok123"/);
  assert.doesNotMatch(frontmatter, /^\s*tools\s*:/m);
  assert.equal(body, "Control the desktop carefully.");

  // Incoming non-permission request gets -32601.
  child.sendLine({
    jsonrpc: "2.0",
    id: 77,
    method: "fs/read_text_file",
    params: { path: "/etc/passwd" },
  });
  await tick();
  assert.deepEqual(child.written.at(-1), {
    jsonrpc: "2.0",
    id: 77,
    error: { code: -32601, message: "Unsupported request" },
  });

  // Incoming permission request defaults to reject when onPermission is unset.
  child.sendLine({
    jsonrpc: "2.0",
    id: 78,
    method: "session/request_permission",
    params: {
      toolCall: { name: "run_command" },
      options: [
        { optionId: "a1", kind: "allow_once" },
        { optionId: "r1", kind: "reject_once" },
      ],
    },
  });
  await tick();
  assert.deepEqual(child.written.at(-1), {
    jsonrpc: "2.0",
    id: 78,
    result: { outcome: { outcome: "selected", optionId: "r1" } },
  });

  // close() kills child and deletes tmpDir.
  const tmpDir = server.tmpDir;
  assert.equal(fs.existsSync(tmpDir), true);
  server.close();
  assert.equal(child.killed, true);
  assert.equal(fs.existsSync(tmpDir), false);
});

test("Server open(), probe(), authenticate(), failure mapping, and inspect() handle auth and versions", async (t) => {
  Server.signInLost = false;
  t.after(() => {
    Server.signInLost = false;
  });

  const makeServer = () => {
    const child = fakeChild();
    const server = new Server({
      isolate: false,
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
    });
    return { server, child };
  };

  // Unauthenticated probe (-32000) -> signedIn: false, then authenticate -> probe succeeds.
  const { server, child } = makeServer();
  t.after(() => server.close());

  const probe1 = server.probe(false);
  await tick();
  assert.equal(child.written[0].method, "initialize");
  assert.equal(child.written[0].params.protocolVersion, 1);
  assert.deepEqual(child.written[0].params.clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  });
  child.sendLine({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: 1,
      agentInfo: { version: "1.5.22" },
      authMethods: [{ id: "oauth-personal", name: "Google" }],
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true },
      },
    },
  });
  await tick();
  assert.equal(child.written[1].method, "session/new");
  child.sendLine({
    jsonrpc: "2.0",
    id: 2,
    error: { code: -32000, message: "Authentication required" },
  });
  assert.deepEqual(await probe1, {
    signedIn: false,
    models: [],
    efforts: [],
    account: "antigravity-cli",
  });
  assert.equal(Server.signInLost, true);

  // While signInLost is true, both probe(false) and probe(true) return signedIn: false, models: [].
  assert.deepEqual(await server.probe(false), {
    signedIn: false,
    models: [],
    efforts: [],
    account: "antigravity-cli",
  });
  assert.deepEqual(await server.probe(true), {
    signedIn: false,
    models: [],
    efforts: [],
    account: "antigravity-cli",
  });

  // authenticate() clears signInLost.
  const authReq = server.authenticate();
  await tick();
  assert.equal(child.written[2].method, "authenticate");
  assert.deepEqual(child.written[2].params, { methodId: "oauth-personal" });
  child.sendLine({ jsonrpc: "2.0", id: 3, result: {} });
  assert.equal(await authReq, true);
  assert.equal(Server.signInLost, false);

  // After authenticate(), probe(false) creates session, sorts models (Helium first), and closes session.
  const probeOk = server.probe(false);
  await tick();
  assert.equal(child.written[3].method, "session/new");
  child.sendLine({
    jsonrpc: "2.0",
    id: 4,
    result: {
      sessionId: "s-probe",
      configOptions: [
        {
          id: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-helium", name: "Gemini Helium" },
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          ],
        },
        {
          id: "thought_level",
          currentValue: "medium",
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
          ],
        },
      ],
    },
  });
  await tick();
  assert.equal(child.written[4].method, "session/close");
  child.sendLine({ jsonrpc: "2.0", id: 5, result: {} });
  const okRes = await probeOk;
  assert.equal(okRes.signedIn, true);
  assert.equal(okRes.account, "antigravity-cli");
  assert.deepEqual(
    okRes.models.map((m) => m.id),
    ["gemini-helium", "gemini-4-neon"],
  );
  assert.equal(okRes.models[0].preferred, true);
  assert.deepEqual(okRes.efforts, [
    { id: "low", name: "Low", recommended: false },
    { id: "medium", name: "Medium", recommended: true },
    { id: "high", name: "High", recommended: false },
  ]);

  // Failure mapping never leaks raw upstream text/URLs.
  const failCases = [
    [
      { code: -32603, message: "RESOURCE_EXHAUSTED quota exceeded" },
      "Antigravity rate limit reached. Try again shortly.",
    ],
    [
      { code: -32603, message: "403 Forbidden: not available in your region" },
      "Antigravity refused the request. It may not be available in your location or on your account.",
    ],
    [
      { code: -32603, message: "ECONNREFUSED https://internal.example/v1" },
      "Could not reach Antigravity. Check your network or proxy settings.",
    ],
    [
      { code: -32603, message: "Secret internal stack https://leak.invalid/x" },
      "Antigravity request failed.",
    ],
  ];
  let nextId = 6;
  for (const [error, expected] of failCases) {
    const req = server.request("session/prompt", {});
    await tick();
    child.sendLine({ jsonrpc: "2.0", id: nextId++, error });
    await assert.rejects(req, { message: expected });
  }

  // inspect(): not installed, broken, outdated, and ready.
  assert.deepEqual(
    await inspect({
      commandFn: () => {
        throw Error("missing");
      },
    }),
    { installed: false, works: false, outdated: false, version: "" },
  );
  assert.deepEqual(
    await inspect({
      commandFn: () => ["/fake/agy", []],
      ServerClass: class {
        async open() {
          throw Error("boom");
        }
        close() {}
      },
    }),
    { installed: true, works: false, outdated: false, version: "" },
  );
  for (const [version, outdated] of [
    ["1.4.9", true],
    ["1.5.22", false],
  ]) {
    let closed = false;
    let initOpts;
    const res = await inspect({
      commandFn: () => ["/fake/agy", []],
      ServerClass: class {
        constructor(opts) {
          initOpts = opts;
        }
        async open() {
          this.version = version;
          this.outdated = tooOld(version);
        }
        close() {
          closed = true;
        }
      },
    });
    assert.deepEqual(res, { installed: true, works: true, outdated, version });
    assert.equal(initOpts.isolate, true);
    assert.equal(closed, true);
  }
});

class FakeTransport {
  constructor(options) {
    this.options = options;
    this.tmpDir = "/tmp/fake-agy";
    this.requests = [];
    this.notifications = [];
    this.replies = [];
    this.closed = false;
    this.version = "1.5.22";
    this.outdated = false;
    this.onPrompt = null;
  }
  async open() {
    this.opened = true;
  }
  async request(method, params) {
    this.requests.push({ method, params });
    if (method === "session/new") {
      return {
        sessionId: "sess-1",
        configOptions: [
          {
            id: "model",
            currentValue: "gemini-helium",
            options: [
              { value: "gemini-helium", name: "Gemini Helium" },
              { value: "gemini-4-neon", name: "Gemini 4 Neon" },
              { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
            ],
          },
          {
            id: "thought_level",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
            ],
          },
          {
            id: "mode",
            currentValue: "plan",
            options: [
              { value: "default", name: "Default" },
              { value: "plan", name: "Plan" },
            ],
          },
        ],
      };
    }
    if (method === "session/set_config_option") return {};
    if (method === "session/set_model") return {};
    if (method === "session/close") return {};
    if (method === "session/prompt") {
      if (this.onPrompt) return this.onPrompt(params, this);
      return { stopReason: "end_turn" };
    }
  }
  notify(method, params) {
    this.notifications.push({ method, params });
  }
  reply(id, result) {
    this.replies.push({ id, result });
  }
  close() {
    this.closed = true;
  }
}

async function callMcpDesktop(mcpConfig, id, steps) {
  const res = await fetch(mcpConfig.url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + mcpConfig.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "desktop", arguments: { steps } },
    }),
  });
  return res.json();
}

test("Antigravity permission allowlist permits only mcp_opensky_desktop_desktop with allow_once", async (t) => {
  const bot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      frame: async () => screenshot("blue"),
      act: async () => {},
    },
    FakeTransport,
  );
  t.after(() => bot.close());
  await bot.ready;

  const options = [
    { optionId: "allow-once", kind: "allow_once" },
    { optionId: "allow-always", kind: "allow_always" },
    { optionId: "reject-once", kind: "reject_once" },
  ];

  // No active turn -> rejected even for matching sessionId and opensky desktop.
  bot.server.onPermission({
    id: 0,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });

  // Active turn + matching sessionId + allowed tool -> allow_once.
  bot.current = { fatal: null, cancelled: false };
  bot.server.onPermission({
    id: 1,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });
  // Disallowed built-in and other MCP tools -> reject_once.
  for (const [id, name] of [
    [2, "run_command"],
    [3, "read_file"],
    [4, "mcp_other_desktop"],
    [5, "mcp_opensky_desktop_other"],
  ]) {
    bot.server.onPermission({
      id,
      method: "session/request_permission",
      params: { sessionId: "sess-1", toolCall: { name }, options },
    });
  }
  // Missing allow_once fails closed even for opensky desktop.
  bot.server.onPermission({
    id: 6,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options: [{ optionId: "allow-always", kind: "allow_always" }],
    },
  });
  // Wrong or missing sessionId -> reject_once.
  bot.server.onPermission({
    id: 7,
    method: "session/request_permission",
    params: {
      sessionId: "sess-other",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });
  bot.server.onPermission({
    id: 8,
    method: "session/request_permission",
    params: {
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });
  // Cancelled or fatal active turn -> reject_once.
  bot.current = { fatal: null, cancelled: true };
  bot.server.onPermission({
    id: 9,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });
  bot.current = { fatal: Error("boom"), cancelled: false };
  bot.server.onPermission({
    id: 10,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall: { name: "mcp_opensky_desktop_desktop" },
      options,
    },
  });
  bot.current = null;

  assert.deepEqual(bot.server.replies, [
    {
      id: 0,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 1,
      result: { outcome: { outcome: "selected", optionId: "allow-once" } },
    },
    {
      id: 2,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 3,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 4,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 5,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    { id: 6, result: { outcome: { outcome: "cancelled" } } },
    {
      id: 7,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 8,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 9,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
    {
      id: 10,
      result: { outcome: { outcome: "selected", optionId: "reject-once" } },
    },
  ]);
});

test("Antigravity runs full ask -> MCP desktop tool -> streaming updates -> done cycle, including 1x replan and frame dedup", async (t) => {
  const blue = screenshot("blue");
  const red = screenshot("red");
  const frames = [blue, blue, red, red];
  const actions = [];
  const statuses = [];
  const replies = [];
  let selectedInfo;

  class TurnTransport extends FakeTransport {
    async request(method, params) {
      if (method === "session/prompt") {
        this.requests.push({ method, params });
        const mcpConfig = this.options.mcpConfig;

        // 1. Bad plan (unlisted app) triggers 1x correction hint without executing.
        const bad = await callMcpDesktop(mcpConfig, 10, [
          { action: "open", text: "Firefox", effect: "none" },
        ]);
        assert.equal(bad.result.isError, true);
        assert.match(bad.result.content[0].text, /Nothing ran in this call/);
        assert.match(bad.result.content[0].text, /listed app/i);

        // 2. Valid label on unchanged blue frame -> omits duplicate image.
        const same = await callMcpDesktop(mcpConfig, 11, [
          { action: "label", x: 100, y: 200, text: "Target", effect: "none" },
        ]);
        assert.equal(same.result.isError, undefined);
        assert.equal(same.result.content.length, 1);
        assert.match(same.result.content[0].text, /unchanged/i);

        // 3. Click changes frame to red -> attaches new JPEG image.
        const changed = await callMcpDesktop(mcpConfig, 12, [
          { action: "click", x: 500, y: 500, effect: "none" },
        ]);
        assert.equal(changed.result.content.length, 2);
        assert.equal(changed.result.content[1].type, "image");
        assert.equal(changed.result.content[1].mimeType, "image/jpeg");

        // 4. Wait after screen transition repeats settled image once.
        const waited = await callMcpDesktop(mcpConfig, 13, [
          { action: "wait", effect: "none" },
        ]);
        assert.equal(waited.result.content.length, 2);
        assert.match(
          waited.result.content[0].text,
          /stayed the same while waiting/i,
        );

        // 5. Stream assistant chunks via session/update.
        this.onEvent({
          method: "session/update",
          params: {
            sessionId: "sess-1",
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "internal thought ignored" },
            },
          },
        });
        this.onEvent({
          method: "session/update",
          params: {
            sessionId: "sess-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "All " },
            },
          },
        });
        this.onEvent({
          method: "session/update",
          params: {
            sessionId: "sess-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "set!" },
            },
          },
        });
        await tick();
        return { stopReason: "end_turn" };
      }
      return super.request(method, params);
    }
  }

  const bot = new Antigravity(
    null,
    {
      preferences: "Be concise.",
      arm() {},
      cancel() {},
      status: (s) => statuses.push(s),
      selected: (id, models) => (selectedInfo = { id, models }),
      observe: async () => "Controls ready",
      frame: async () => frames.shift(),
      act: async (steps) => {
        actions.push(steps);
        return "Acted";
      },
      done: (reply) => replies.push(reply),
      error: assert.fail,
    },
    TurnTransport,
  );
  t.after(() => bot.close());

  await bot.ask("Click the red button");

  // Startup configured model (Helium first), thought_level=medium, mode=default, and eagerMcpServers.
  assert.equal(selectedInfo.id, "gemini-helium");
  const sessionNew = bot.server.requests.find(
    (r) => r.method === "session/new",
  );
  assert.deepEqual(sessionNew.params._meta.antigravity, {
    eagerMcpServers: ["opensky_desktop"],
    systemPrompt: { append: "Be concise." },
  });
  const configCalls = bot.server.requests
    .filter((r) => r.method === "session/set_config_option")
    .map((r) => [r.params.configId, r.params.value]);
  assert.deepEqual(configCalls, [
    ["model", "gemini-helium"],
    ["thought_level", "medium"],
    ["mode", "default"],
  ]);

  // Prompt contained base64 image + combined hint/text.
  const promptReq = bot.server.requests.find(
    (r) => r.method === "session/prompt",
  );
  assert.equal(promptReq.params.prompt[0].type, "image");
  assert.equal(promptReq.params.prompt[0].mimeType, "image/jpeg");
  assert.equal(
    promptReq.params.prompt[1].text,
    "Controls ready\nClick the red button",
  );

  // Only valid calls ran (bad open call did not execute).
  assert.equal(actions.length, 3);
  assert.equal(actions[0][0].action, "label");
  assert.equal(actions[1][0].action, "click");
  assert.equal(actions[2][0].action, "wait");
  assert.ok(statuses.includes("All "));
  assert.ok(statuses.includes("All set!"));
  assert.ok(!statuses.some((s) => s.includes("internal thought")));
  assert.deepEqual(replies, ["All set!"]);
});

test("Antigravity interrupt() sends session/cancel and aborts in-flight turn cleanly", async (t) => {
  const promptStarted = Promise.withResolvers();
  const promptGate = Promise.withResolvers();
  let cancelled = 0;
  const done = [];
  const errors = [];

  class HangingTransport extends FakeTransport {
    async request(method, params) {
      if (method === "session/prompt") {
        this.requests.push({ method, params });
        promptStarted.resolve();
        return promptGate.promise;
      }
      return super.request(method, params);
    }
  }

  const bot = new Antigravity(
    null,
    {
      arm() {},
      cancel: () => cancelled++,
      status() {},
      frame: async () => screenshot("blue"),
      act: async () => {},
      done: (text) => done.push(text),
      error: (err) => errors.push(err),
    },
    HangingTransport,
  );
  t.after(() => bot.close());

  const asking = bot.ask("Take a while");
  await promptStarted.promise;
  bot.interrupt();
  await asking;
  promptGate.resolve({ stopReason: "cancelled" });
  await tick();

  assert.equal(cancelled, 1);
  assert.deepEqual(bot.server.notifications, [
    { method: "session/cancel", params: { sessionId: "sess-1" } },
  ]);
  assert.deepEqual(done, []);
  assert.deepEqual(errors, []);
});

test("Antigravity handles outdated CLI, auth errors, quota errors, set_model fallback, and local Whisper shortcuts", async (t) => {
  // 1. Outdated CLI refuses to start.
  const outdatedErrors = [];
  const outdatedBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: (msg) => outdatedErrors.push(msg),
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async open() {
        this.opened = true;
        this.version = "1.4.9";
        this.outdated = true;
      }
    },
  );
  t.after(() => outdatedBot.close());
  await assert.rejects(
    outdatedBot.ready,
    /This needs a newer Antigravity CLI\. Update agy and try again\./,
  );
  assert.deepEqual(outdatedErrors, [
    "This needs a newer Antigravity CLI. Update agy and try again.",
  ]);

  // 2. -32000 auth error maps to trouble signedOut -> setup:antigravity.
  const authBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error() {},
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/new")
          throw Error("Sign in with Antigravity in Opensky Settings.");
        return super.request(method, params);
      }
    },
  );
  t.after(() => authBot.close());
  await assert.rejects(authBot.ready, (err) => {
    const page = trouble(err.message, {
      connection: "antigravity",
      platform: "win32",
      tr: (s) => s,
    });
    assert.equal(page.id, "signedOut");
    assert.equal(page.right.act, "setup:antigravity");
    return true;
  });

  // 3. Quota error during prompt maps to trouble limit.
  const quotaBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error() {},
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/prompt")
          throw Error("Antigravity rate limit reached. Try again shortly.");
        return super.request(method, params);
      }
    },
  );
  t.after(() => quotaBot.close());
  await assert.rejects(quotaBot.ask("hello"), (err) => {
    const page = trouble(err.message, {
      connection: "antigravity",
      platform: "win32",
      tr: (s) => s,
    });
    assert.equal(page.id, "limit");
    assert.equal(
      page.text,
      "Your Antigravity account hit its usage limit for now.",
    );
    return true;
  });

  // 4. Fallback to session/set_model + local Whisper navigation shortcut skips session/prompt.
  const acts = [];
  const dones = [];
  const voiceBot = new Antigravity(
    null,
    {
      language: "en",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => screenshot("blue"),
      act: async (steps) => {
        acts.push(steps);
      },
      done: (text) => dones.push(text),
      error: assert.fail,
      request: async (url) => {
        if (url === endpoint("whisper") + "/health")
          return Response.json({ status: "ok" });
        return Response.json({ text: "Scroll down." });
      },
    },
    class extends FakeTransport {
      async request(method, params) {
        if (
          method === "session/set_config_option" &&
          params.configId === "model"
        )
          throw Error("unsupported");
        return super.request(method, params);
      }
    },
  );
  t.after(() => voiceBot.close());
  await voiceBot.voiceReady();
  assert.ok(
    voiceBot.server.requests.some(
      (r) =>
        r.method === "session/set_model" &&
        r.params.modelId === "gemini-helium",
    ),
  );
  await voiceBot.ask(null, "data:audio/wav;base64,AA==");
  assert.deepEqual(acts, [[{ action: "scroll", dy: 600 }]]);
  assert.deepEqual(dones, ["Done · Scroll down"]);
  assert.ok(
    !voiceBot.server.requests.some((r) => r.method === "session/prompt"),
  );
});

test("Antigravity guards overlapping tool calls, maxRounds, mid-action turn end, second bad plan, and auth timeout", async (t) => {
  const blue = screenshot("blue");

  // 1. Overlapping desktop calls get oneAtATime; turn ending while pending rejects cleanly.
  const holdAction = Promise.withResolvers();
  const actionStarted = Promise.withResolvers();
  let firstCallPromise;
  const overlapBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done: assert.fail,
      error() {},
      frame: async () => blue,
      act: async () => {
        actionStarted.resolve();
        await holdAction.promise;
      },
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/prompt") {
          const mcpConfig = this.options.mcpConfig;
          firstCallPromise = callMcpDesktop(mcpConfig, 1, [
            { action: "wait", effect: "none" },
          ]).catch(() => {});
          await actionStarted.promise;
          const second = await callMcpDesktop(mcpConfig, 2, [
            { action: "wait", effect: "none" },
          ]);
          assert.equal(second.result.isError, true);
          assert.match(second.result.content[0].text, /one call at a time/i);
          setImmediate(() => holdAction.resolve());
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    },
  );
  t.after(async () => {
    holdAction.resolve();
    await firstCallPromise;
    overlapBot.close();
  });
  await assert.rejects(
    overlapBot.ask("overlap"),
    /Antigravity ended the turn during an action\./,
  );

  // 2. Second bad plan in a row aborts the turn with the validation error.
  const secondBadBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done: assert.fail,
      error() {},
      frame: async () => blue,
      act: assert.fail,
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/prompt") {
          const mcpConfig = this.options.mcpConfig;
          const first = await callMcpDesktop(mcpConfig, 1, [
            { action: "open", text: "Firefox", effect: "none" },
          ]);
          assert.equal(first.result.isError, true);
          const second = await callMcpDesktop(mcpConfig, 2, [
            { action: "open", text: "Firefox", effect: "none" },
          ]);
          assert.equal(second.result.isError, true);
          return { stopReason: "cancelled" };
        }
        return super.request(method, params);
      }
    },
  );
  t.after(() => secondBadBot.close());
  await assert.rejects(secondBadBot.ask("open firefox"), /Unsupported app/);

  // 3. Replanned call followed by empty reply rethrows the original validation error.
  const emptyAfterReplan = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done: assert.fail,
      error() {},
      frame: async () => blue,
      act: assert.fail,
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/prompt") {
          await callMcpDesktop(this.options.mcpConfig, 1, [
            { action: "open", text: "Firefox", effect: "none" },
          ]);
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    },
  );
  t.after(() => emptyAfterReplan.close());
  await assert.rejects(emptyAfterReplan.ask("open firefox"), /Unsupported app/);

  // 4. Exceeding maxRounds pauses the turn cleanly with longPause.
  const roundsBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done: assert.fail,
      error() {},
      frame: async () => blue,
      act: async () => "OK",
    },
    class extends FakeTransport {
      async request(method, params) {
        if (method === "session/prompt") {
          for (let i = 1; i <= 21; i++) {
            const res = await callMcpDesktop(this.options.mcpConfig, i, [
              { action: "wait", effect: "none" },
            ]);
            if (i === 21) {
              assert.equal(res.result.isError, true);
              assert.match(res.result.content[0].text, /taking a while/i);
            }
          }
          return { stopReason: "cancelled" };
        }
        return super.request(method, params);
      }
    },
  );
  t.after(() => roundsBot.close());
  await assert.rejects(roundsBot.ask("keep waiting"), /taking a while/i);

  // 5. Server.authenticate() timeout reports the sign-in timeout message.
  const child = fakeChild();
  const server = new Server({
    isolate: false,
    commandFn: () => ["/fake/agy", []],
    spawnFn: () => child,
  });
  t.after(() => server.close());
  server.opened = true;
  server.authMethods = [{ id: "oauth-google" }];
  server.request = async (method, params) => {
    assert.equal(method, "authenticate");
    assert.deepEqual(params, { methodId: "oauth-google" });
    const err = Error("Antigravity timed out.");
    err.timedOut = true;
    throw err;
  };
  await assert.rejects(server.authenticate(), {
    message: "Antigravity sign-in timed out. Try again.",
  });
});

test("DesktopMcpServer rejects Origin with 403, negotiates supported protocol versions, and deduplicates tools/call ids", async (t) => {
  let callCount = 0;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const mcp = new DesktopMcpServer({
    onDesktopCall: async (args) => {
      callCount++;
      if (args?.slow) {
        started.resolve();
        await gate.promise;
      }
      return { content: [{ type: "text", text: "OK" }] };
    },
  });
  const info = await mcp.start();
  t.after(() => {
    gate.resolve();
    mcp.close();
  });

  const base = info.url.replace(/\/mcp$/, "");
  const auth = {
    Authorization: "Bearer " + info.token,
    "Content-Type": "application/json",
  };
  const rpc = async (payload, headers = auth) => {
    const res = await fetch(info.url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    return { status: res.status, text: await res.text() };
  };

  // Any Origin header (even with valid Bearer or on /.well-known/) -> 403.
  const crossOrigin = await rpc(
    { jsonrpc: "2.0", id: 1, method: "initialize" },
    { ...auth, Origin: "https://evil.example" },
  );
  assert.equal(crossOrigin.status, 403);
  const emptyOrigin = await rpc(
    { jsonrpc: "2.0", id: 2, method: "initialize" },
    { ...auth, Origin: "" },
  );
  assert.equal(emptyOrigin.status, 403);
  const wellKnownOrigin = await fetch(base + "/.well-known/oauth", {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(wellKnownOrigin.status, 403);

  // initialize negotiates only supported MCP versions and never echoes arbitrary strings.
  for (const [requested, expected] of [
    ["2025-11-25", "2025-11-25"],
    ["2025-06-18", "2025-06-18"],
    ["2025-03-26", "2025-03-26"],
    ["2024-11-05", "2024-11-05"],
    ["2099-01-01", "2025-11-25"],
    ["arbitrary-evil-version", "2025-11-25"],
    [undefined, "2025-11-25"],
  ]) {
    const res = await rpc({
      jsonrpc: "2.0",
      id: 10,
      method: "initialize",
      params: requested === undefined ? {} : { protocolVersion: requested },
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).result.protocolVersion, expected);
  }

  // Concurrent duplicate tools/call with same id invokes onDesktopCall only once.
  const firstSlow = rpc({
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "desktop", arguments: { slow: true } },
  });
  await started.promise;
  const dupConcurrent = await rpc({
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "desktop", arguments: { slow: true } },
  });
  assert.deepEqual(JSON.parse(dupConcurrent.text).error, {
    code: -32602,
    message: "Duplicate tool request.",
  });
  gate.resolve();
  assert.equal(JSON.parse((await firstSlow).text).result.content[0].text, "OK");
  assert.equal(callCount, 1);

  // Sequential replay with same id is also rejected.
  const dupSequential = await rpc({
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "desktop", arguments: {} },
  });
  assert.deepEqual(JSON.parse(dupSequential.text).error, {
    code: -32602,
    message: "Duplicate tool request.",
  });
  assert.equal(callCount, 1);

  // Typed id distinguishes number 42 from string "42", but rejects second "42".
  const strFirst = await rpc({
    jsonrpc: "2.0",
    id: "42",
    method: "tools/call",
    params: { name: "desktop", arguments: {} },
  });
  assert.equal(JSON.parse(strFirst.text).result.content[0].text, "OK");
  assert.equal(callCount, 2);
  const strDup = await rpc({
    jsonrpc: "2.0",
    id: "42",
    method: "tools/call",
    params: { name: "desktop", arguments: {} },
  });
  assert.deepEqual(JSON.parse(strDup.text).error, {
    code: -32602,
    message: "Duplicate tool request.",
  });
  assert.equal(callCount, 2);

  // FIFO cap at 1024 entries evicts the oldest key.
  mcp.seenCallIds.clear();
  for (let i = 0; i < 1024; i++) mcp.seenCallIds.add("number:" + i);
  const afterCap = await rpc({
    jsonrpc: "2.0",
    id: 9999,
    method: "tools/call",
    params: { name: "desktop", arguments: {} },
  });
  assert.equal(JSON.parse(afterCap.text).result.content[0].text, "OK");
  assert.equal(mcp.seenCallIds.size, 1024);
  assert.equal(mcp.seenCallIds.has("number:0"), false);
  assert.equal(mcp.seenCallIds.has("number:9999"), true);
});

test("Server.open() validates protocolVersion, promptCapabilities.image, and mcpCapabilities.http", async (t) => {
  const needsNewer =
    "This needs a newer Antigravity CLI. Update agy and try again.";

  const runOpen = async (result) => {
    const child = fakeChild();
    const server = new Server({
      isolate: false,
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
    });
    t.after(() => server.close());
    const opening = server.open();
    await tick();
    child.sendLine({ jsonrpc: "2.0", id: 1, result });
    return opening;
  };

  // Rejects protocolVersion !== 1.
  await assert.rejects(
    runOpen({
      protocolVersion: 2,
      agentInfo: { version: "1.5.22" },
      agentCapabilities: { promptCapabilities: { image: true } },
    }),
    { message: needsNewer },
  );

  // Rejects promptCapabilities.image !== true.
  await assert.rejects(
    runOpen({
      protocolVersion: 1,
      agentInfo: { version: "1.5.22" },
      agentCapabilities: { promptCapabilities: { image: false } },
    }),
    { message: needsNewer },
  );

  // Rejects mcpCapabilities.http === false.
  await assert.rejects(
    runOpen({
      protocolVersion: 1,
      agentInfo: { version: "1.5.22" },
      agentCapabilities: {
        promptCapabilities: { image: true },
        mcpCapabilities: { http: false },
      },
    }),
    { message: needsNewer },
  );

  // Accepts mcpCapabilities === undefined (real agy v1.5.22 compatibility).
  const okV1522 = await runOpen({
    protocolVersion: 1,
    agentInfo: { version: "1.5.22" },
    agentCapabilities: { promptCapabilities: { image: true } },
  });
  assert.equal(okV1522.protocolVersion, 1);

  // Accepts mcpCapabilities.http === true.
  const okHttp = await runOpen({
    protocolVersion: 1,
    agentInfo: { version: "1.6.0" },
    agentCapabilities: {
      promptCapabilities: { image: true },
      mcpCapabilities: { http: true },
    },
  });
  assert.equal(okHttp.agentCapabilities.mcpCapabilities.http, true);
});

test("Server.probe() respects signInLost and surfaces disconnects during session/close", async (t) => {
  Server.signInLost = false;
  t.after(() => {
    Server.signInLost = false;
  });

  // 1. signInLost=true forces probe(false) to return signedIn: false, models: [] without trusting session/new.
  {
    const child = fakeChild();
    const server = new Server({
      isolate: false,
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
    });
    t.after(() => server.close());
    server.opened = true;
    Server.signInLost = true;
    assert.deepEqual(await server.probe(false), {
      signedIn: false,
      models: [],
      efforts: [],
      account: "antigravity-cli",
    });
    assert.equal(child.written.length, 0);
    Server.signInLost = false;
  }

  // 2. Disconnect while awaiting session/close propagates instead of returning signedIn: true.
  {
    const child = fakeChild();
    const server = new Server({
      isolate: false,
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
    });
    t.after(() => server.close());
    server.opened = true;
    const probing = server.probe(false);
    await tick();
    assert.equal(child.written[0].method, "session/new");
    child.sendLine({
      jsonrpc: "2.0",
      id: 1,
      result: {
        sessionId: "s-drop",
        configOptions: [
          {
            id: "model",
            currentValue: "gemini-4-neon",
            options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
          },
        ],
      },
    });
    await tick();
    assert.equal(child.written[1].method, "session/close");
    child.emit("exit", 1);
    await assert.rejects(probing, { message: "Antigravity disconnected." });
  }

  // 3. -32002 on session/close while server stays alive does not fail probe.
  {
    const child = fakeChild();
    const server = new Server({
      isolate: false,
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
    });
    t.after(() => server.close());
    server.opened = true;
    const probing = server.probe(false);
    await tick();
    child.sendLine({
      jsonrpc: "2.0",
      id: 1,
      result: {
        sessionId: "s-gone",
        configOptions: [
          {
            id: "model",
            currentValue: "gemini-4-neon",
            options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
          },
        ],
      },
    });
    await tick();
    child.sendLine({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32002, message: "Session not found" },
    });
    const res = await probing;
    assert.equal(res.signedIn, true);
    assert.deepEqual(
      res.models.map((m) => m.id),
      ["gemini-4-neon"],
    );
  }
});

test("Antigravity.start() fails when mode cannot be forced to default and guards set_model fallback on close", async (t) => {
  // 1. Both set_config_option(mode) and fallback set_mode(default) fail -> start fails.
  let selectedCalled = 0;
  const bothFailBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      selected: () => selectedCalled++,
      error() {},
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (
          method === "session/set_config_option" &&
          params.configId === "mode"
        )
          throw Error("unsupported");
        if (method === "session/set_mode") throw Error("refused");
        return super.request(method, params);
      }
    },
  );
  t.after(() => bothFailBot.close());
  await assert.rejects(bothFailBot.ready, {
    message: "Antigravity request failed.",
  });
  assert.equal(selectedCalled, 0);

  // 2. set_config_option(mode) succeeds but still reports mode !== "default" -> start fails.
  const stuckModeBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      selected: () => selectedCalled++,
      error() {},
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (
          method === "session/set_config_option" &&
          params.configId === "mode"
        ) {
          return {
            configOptions: [{ id: "mode", currentValue: "plan", options: [] }],
          };
        }
        return super.request(method, params);
      }
    },
  );
  t.after(() => stuckModeBot.close());
  await assert.rejects(stuckModeBot.ready, {
    message: "Antigravity request failed.",
  });
  assert.equal(selectedCalled, 0);

  // 3. Fallback session/set_mode(default) succeeds when set_config_option(mode) fails.
  const fallbackModeBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      selected: () => selectedCalled++,
      error: assert.fail,
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (
          method === "session/set_config_option" &&
          params.configId === "mode"
        )
          throw Error("unsupported");
        return super.request(method, params);
      }
    },
  );
  t.after(() => fallbackModeBot.close());
  await fallbackModeBot.ready;
  assert.equal(selectedCalled, 1);
  assert.ok(
    fallbackModeBot.server.requests.some(
      (r) => r.method === "session/set_mode" && r.params.modeId === "default",
    ),
  );

  // 4. Closing while set_config_option(model) rejects does not invoke set_model fallback.
  const modelGate = Promise.withResolvers();
  const modelHit = Promise.withResolvers();
  let setModelCalled = false;
  const closeMidStartBot = new Antigravity(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error() {},
      frame: async () => screenshot("blue"),
    },
    class extends FakeTransport {
      async request(method, params) {
        if (
          method === "session/set_config_option" &&
          params.configId === "model"
        ) {
          modelHit.resolve();
          return modelGate.promise;
        }
        if (method === "session/set_model") {
          setModelCalled = true;
          return {};
        }
        return super.request(method, params);
      }
    },
  );
  t.after(() => closeMidStartBot.close());
  await modelHit.promise;
  closeMidStartBot.close();
  modelGate.reject(Error("Antigravity disconnected."));
  await closeMidStartBot.ready;
  assert.equal(setModelCalled, false);
});

test("Antigravity.ask() rejects refusal, max_tokens, max_turn_requests, missing stopReason, and spontaneous cancelled", async (t) => {
  const cases = [
    [
      { stopReason: "refusal" },
      "Antigravity refused the request. It may not be available in your location or on your account.",
    ],
    [{ stopReason: "max_tokens" }, "Antigravity request failed."],
    [{ stopReason: "max_turn_requests" }, "Antigravity request failed."],
    [{}, "Antigravity request failed."],
    [{ stopReason: "cancelled" }, "Antigravity request failed."],
  ];

  for (const [promptResult, expectedMessage] of cases) {
    let doneCalled = 0;
    const bot = new Antigravity(
      null,
      {
        arm() {},
        cancel() {},
        status() {},
        done: () => doneCalled++,
        error() {},
        frame: async () => screenshot("blue"),
        act: async () => {},
      },
      class extends FakeTransport {
        async request(method, params) {
          if (method === "session/prompt") return promptResult;
          return super.request(method, params);
        }
      },
    );
    t.after(() => bot.close());
    await assert.rejects(bot.ask("test"), { message: expectedMessage });
    assert.equal(doneCalled, 0, JSON.stringify(promptResult));
  }
});

test("Antigravity serializes ask(), drains interrupted prompts, and resets session with new Bearer token when old prompt hangs", async (t) => {
  // 1. Overlapping ask() interrupts turn A, waits for cancellation drain, and reuses session cleanly.
  {
    const turnAStarted = Promise.withResolvers();
    const turnAGate = Promise.withResolvers();
    let promptNum = 0;
    let transportCount = 0;
    const replies = [];
    const statuses = [];

    class DrainingTransport extends FakeTransport {
      constructor(opts) {
        super(opts);
        transportCount++;
      }
      async request(method, params) {
        if (method === "session/prompt") {
          this.requests.push({ method, params });
          const n = ++promptNum;
          if (n === 1) {
            turnAStarted.resolve(this);
            return turnAGate.promise;
          }
          this.onEvent({
            method: "session/update",
            params: {
              sessionId: "sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Turn B reply" },
              },
            },
          });
          await tick();
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    }

    const bot = new Antigravity(
      null,
      {
        cancelDrainMs: 250,
        arm() {},
        cancel() {},
        status: (s) => statuses.push(s),
        done: (r) => replies.push(r),
        error: assert.fail,
        frame: async () => screenshot("blue"),
        act: async () => {},
      },
      DrainingTransport,
    );
    t.after(() => bot.close());

    const askA = bot.ask("Turn A");
    const server1 = await turnAStarted.promise;
    const token1 = bot.mcp.token;

    // Start turn B while turn A is active; emit stale chunk from A before resolving cancellation.
    const askB = bot.ask("Turn B");
    server1.onEvent({
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "LEAKED FROM A" },
        },
      },
    });
    setTimeout(() => turnAGate.resolve({ stopReason: "cancelled" }), 15);

    await Promise.all([askA, askB]);
    assert.equal(transportCount, 1);
    assert.equal(bot.mcp.token, token1);
    assert.deepEqual(replies, ["Turn B reply"]);
    assert.ok(!statuses.some((s) => s.includes("LEAKED FROM A")));
  }

  // 2. When old prompt refuses to cancel within cancelDrainMs, resetSession revokes old MCP/token and starts clean session.
  {
    const turnAStarted = Promise.withResolvers();
    const hungGate = Promise.withResolvers();
    const servers = [];
    const actions = [];
    const replies = [];
    const statuses = [];

    class HangingThenFreshTransport extends FakeTransport {
      constructor(opts) {
        super(opts);
        this.index = servers.length + 1;
        servers.push(this);
      }
      async request(method, params) {
        if (method === "session/new") {
          const base = await super.request(method, params);
          return { ...base, sessionId: "sess-" + this.index };
        }
        if (method === "session/prompt") {
          this.requests.push({ method, params });
          if (this.index === 1) {
            turnAStarted.resolve(this);
            return hungGate.promise;
          }
          // Turn B on fresh session executes an action and streams reply.
          const res = await callMcpDesktop(this.options.mcpConfig, 1, [
            { action: "click", x: 10, y: 20, effect: "none" },
          ]);
          assert.equal(res.result.isError, undefined);
          this.onEvent({
            method: "session/update",
            params: {
              sessionId: "sess-2",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Clean B" },
              },
            },
          });
          await tick();
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    }

    const bot = new Antigravity(
      null,
      {
        cancelDrainMs: 25,
        arm() {},
        cancel() {},
        status: (s) => statuses.push(s),
        done: (r) => replies.push(r),
        error: assert.fail,
        frame: async () => screenshot("blue"),
        act: async (steps) => {
          actions.push(steps);
          return "Acted";
        },
      },
      HangingThenFreshTransport,
    );
    t.after(() => {
      hungGate.resolve({ stopReason: "cancelled" });
      bot.close();
    });

    const askA = bot.ask("Turn A");
    const server1 = await turnAStarted.promise;
    const oldMcpInfo = { ...bot.mcp.info };

    bot.interrupt();
    await askA;

    // Start turn B while turn A's server1 prompt is still hung.
    await bot.ask("Turn B");

    assert.equal(servers.length, 2);
    assert.equal(server1.closed, true);
    assert.equal(bot.sessionId, "sess-2");
    assert.notEqual(bot.mcp.token, oldMcpInfo.token);
    assert.match(bot.mcp.token, /^[0-9a-f]{64}$/);

    // Old MCP endpoint is revoked and rejects/fails connections.
    await assert.rejects(
      callMcpDesktop(oldMcpInfo, 99, [{ action: "wait", effect: "none" }]),
    );

    // Late chunks from stale server1 never leak into status or replies.
    server1.onEvent?.({
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "STALE CHUNK" },
        },
      },
    });
    assert.equal(actions.length, 1);
    assert.equal(actions[0][0].x, 10);
    assert.deepEqual(replies, ["Clean B"]);
    assert.ok(!statuses.some((s) => s.includes("STALE CHUNK")));
  }

  // 3. Antigravity.close() closes MCP immediately before server.close().
  {
    const order = [];
    const bot = new Antigravity(
      null,
      {
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => screenshot("blue"),
      },
      class extends FakeTransport {
        close() {
          order.push("server");
          super.close();
        }
      },
    );
    await bot.ready;
    const mcpUrl = bot.mcp.info.url;
    const mcpToken = bot.mcp.token;
    const origMcpClose = bot.mcp.close.bind(bot.mcp);
    bot.mcp.close = () => {
      order.push("mcp");
      origMcpClose();
    };
    bot.close();
    assert.deepEqual(order, ["mcp", "server"]);
    await assert.rejects(
      callMcpDesktop({ url: mcpUrl, token: mcpToken }, 1, [
        { action: "wait", effect: "none" },
      ]),
    );
  }
});

test("Server.close() deletes opensky.md immediately and retries tmpDir cleanup after EBUSY", async (t) => {
  // 1. opensky.md is deleted before child.kill(); EBUSY on tmpDir clears on child exit.
  {
    const child = fakeChild();
    let agentFileGoneBeforeKill = false;
    let locked = true;
    let tmpDir;
    let agentFile;
    const server = new Server({
      isolate: true,
      mcpConfig: {
        url: "http://127.0.0.1:43210/mcp",
        token: "secret-bearer-token",
      },
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
      rmSyncFn: (target, opts) => {
        if (locked && target === tmpDir) {
          const err = Error("EBUSY: resource busy or locked");
          err.code = "EBUSY";
          throw err;
        }
        return fs.rmSync(target, opts);
      },
    });
    tmpDir = server.tmpDir;
    agentFile = server.agentFile;
    t.after(() => {
      locked = false;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    assert.ok(agentFile);
    assert.equal(fs.existsSync(agentFile), true);
    const origKill = child.kill.bind(child);
    child.kill = () => {
      agentFileGoneBeforeKill = !fs.existsSync(agentFile);
      origKill();
    };

    server.close();
    assert.equal(agentFileGoneBeforeKill, true);
    assert.equal(fs.existsSync(agentFile), false);
    assert.equal(fs.existsSync(tmpDir), true);

    locked = false;
    child.emit("exit", 0);
    assert.equal(fs.existsSync(tmpDir), false);
  }

  // 2. When child exit already passed, timed retry still removes tmpDir once EBUSY clears.
  {
    const child = fakeChild();
    let attempts = 0;
    let tmpDir;
    const server = new Server({
      isolate: true,
      mcpConfig: {
        url: "http://127.0.0.1:43210/mcp",
        token: "secret-bearer-token-2",
      },
      commandFn: () => ["/fake/agy", []],
      spawnFn: () => child,
      rmSyncFn: (target, opts) => {
        if (target === tmpDir && ++attempts < 2) {
          const err = Error("EBUSY: resource busy or locked");
          err.code = "EBUSY";
          throw err;
        }
        return fs.rmSync(target, opts);
      },
    });
    tmpDir = server.tmpDir;
    const agentFile = server.agentFile;
    t.after(() => {
      attempts = 99;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    server.close();
    assert.equal(fs.existsSync(agentFile), false);
    assert.equal(fs.existsSync(tmpDir), true);

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(fs.existsSync(tmpDir), false);
  }
});

test("antigravityModels() and app/ai.js always recommend Gemini Helium first with Medium default effort", () => {
  // app/ai.js catalog puts Gemini Helium first with recommended + defaultEffort metadata.
  assert.equal(aiCatalog.antigravityModels[0].id, "gemini-helium");
  assert.equal(aiCatalog.antigravityModels[0].name, "Gemini Helium");
  assert.equal(aiCatalog.antigravityModels[0].recommended, true);
  assert.equal(aiCatalog.antigravityModels[0].defaultEffort, "medium");
  assert.deepEqual(
    aiCatalog.antigravityModels.map((m) => m.id),
    ["gemini-helium", "gemini-4-neon", "gemini-4-carbon"],
  );
  assert.equal(aiCatalog.defaultAntigravityEffort, "medium");
  assert.deepEqual(aiCatalog.antigravityEfforts, [
    { id: "low", name: "Low" },
    { id: "medium", name: "Medium", recommended: true },
    { id: "high", name: "High" },
    { id: "xhigh", name: "Extra" },
  ]);

  // Even when ACP reports currentValue as gemini-4-neon, Gemini Helium is sorted first and preferred.
  const fromConfig = antigravityModels({
    configOptions: [
      {
        id: "model",
        currentValue: "gemini-4-neon",
        options: [
          { value: "zeta-model", name: "Zeta" },
          { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-helium", name: "Gemini Helium" },
          { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        ],
      },
    ],
  });
  assert.deepEqual(fromConfig, [
    { id: "gemini-helium", name: "Gemini Helium", preferred: true },
    { id: "gemini-4-neon", name: "Gemini 4 Neon", preferred: false },
    { id: "gemini-4-carbon", name: "Gemini 4 Carbon", preferred: false },
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", preferred: false },
    { id: "zeta-model", name: "Zeta", preferred: false },
  ]);

  // Fallback models.availableModels also prefers gemini-helium when present.
  const fromFallback = antigravityModels({
    models: {
      currentModelId: "gemini-4-neon-high",
      availableModels: [
        { modelId: "gemini-4-neon", name: "Gemini 4 Neon" },
        { modelId: "gemini-helium", name: "Gemini Helium" },
      ],
    },
  });
  assert.deepEqual(fromFallback, [
    { id: "gemini-helium", name: "Gemini Helium", preferred: true },
    { id: "gemini-4-neon", name: "Gemini 4 Neon", preferred: false },
  ]);
});

test("antigravityThoughtLevels() normalizes session options and falls back to low/medium/high/xhigh with medium recommended", () => {
  assert.deepEqual(antigravityEfforts, ["low", "medium", "high", "xhigh"]);
  assert.equal(defaultAntigravityEffort, "medium");

  const fallback = [
    { id: "low", name: "Low", recommended: false },
    { id: "medium", name: "Medium", recommended: true },
    { id: "high", name: "High", recommended: false },
    { id: "xhigh", name: "Extra", recommended: false },
  ];
  assert.deepEqual(antigravityThoughtLevels(null), fallback);
  assert.deepEqual(antigravityThoughtLevels({ configOptions: [] }), fallback);

  const normalized = antigravityThoughtLevels({
    configOptions: [
      {
        id: "thought_level",
        currentValue: "high",
        options: [
          {
            options: [
              { value: "xhigh", name: "Extra High" },
              { value: "invalid", name: "Ignore" },
              { value: "low", name: "Low" },
            ],
          },
          { value: "high", name: "High" },
          { value: "medium", name: "Medium" },
          { value: "low", name: "Duplicate Low" },
        ],
      },
    ],
  });
  assert.deepEqual(normalized, [
    { id: "low", name: "Low", recommended: false },
    { id: "medium", name: "Medium", recommended: true },
    { id: "high", name: "High", recommended: false },
    { id: "xhigh", name: "Extra High", recommended: false },
  ]);
});

test("validAntigravityAccount() and validAntigravityEffort() reject traversal, spaces, and shell metacharacters", () => {
  for (const good of [
    "",
    "a",
    "antigravity-cli",
    "antigravity-acp",
    "antigravity",
    "antigravity-ide",
    "opensky-ag-work-a1b2",
    "Profile_01-test",
    "a".repeat(48),
  ]) {
    assert.equal(validAntigravityAccount(good), true, good);
  }
  for (const bad of [
    "../evil",
    "..\\evil",
    "a/b",
    "a\\b",
    "..",
    ".hidden",
    "-leading-dash",
    "_leading-under",
    "has space",
    "semi;colon",
    "pipe|char",
    "quote'char",
    "sub$(cmd)",
    "a".repeat(49),
    null,
    undefined,
    123,
    {},
  ]) {
    assert.equal(validAntigravityAccount(bad), false, String(bad));
  }

  for (const good of ["low", "medium", "high", "xhigh"]) {
    assert.equal(validAntigravityEffort(good), true, good);
  }
  for (const bad of ["", "auto", "max", "LOW", null, undefined, 2]) {
    assert.equal(validAntigravityEffort(bad), false, String(bad));
  }
});

test("discoverAccounts() lists ~/.gemini profile names without reading files inside them and createAccountId() builds safe slugs", () => {
  const os = require("node:os");
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-home-"));
  const geminiDir = path.join(fakeHome, ".gemini");
  fs.mkdirSync(geminiDir, { recursive: true });
  for (const dir of [
    "antigravity-cli",
    "antigravity-acp",
    "antigravity",
    "antigravity-ide",
    "opensky-ag-work-a1b2",
    "opensky-ag-studio-edit-9f0c",
    "unrelated-cache",
  ]) {
    fs.mkdirSync(path.join(geminiDir, dir), { recursive: true });
    // Put a decoy secret file inside to verify discoverAccounts NEVER reads inside profile dirs.
    fs.writeFileSync(
      path.join(geminiDir, dir, "oauth_creds.json"),
      '{"secret":"never-read"}',
    );
  }
  fs.writeFileSync(path.join(geminiDir, "antigravity-cli.txt"), "not a dir");

  try {
    const readDirs = [];
    const accounts = discoverAccounts({
      home: fakeHome,
      existsSyncFn: fs.existsSync,
      readdirSyncFn: (dir, opts) => {
        readDirs.push(dir);
        return fs.readdirSync(dir, opts);
      },
      saved: [
        { id: "opensky-ag-work-a1b2", label: "Work Studio" },
        { id: "opensky-ag-client-3d4e", label: "Client Profile" },
        { id: "../escape", label: "Evil" },
        { id: "", label: "Blank" },
        { id: "opensky-ag-work-a1b2", label: "Duplicate Ignored" },
      ],
    });

    // Only ~/.gemini itself was listed — zero subdirectories were opened or read!
    assert.deepEqual(readDirs, [geminiDir]);
    assert.deepEqual(accounts, [
      {
        id: "antigravity-cli",
        label: "Antigravity CLI (Default)",
        discovered: true,
      },
      {
        id: "antigravity-acp",
        label: "Antigravity ACP (OpenBot)",
        discovered: true,
      },
      { id: "antigravity", label: "Antigravity App", discovered: true },
      { id: "antigravity-ide", label: "Antigravity IDE", discovered: true },
      {
        id: "opensky-ag-studio-edit-9f0c",
        label: "Studio Edit",
        discovered: true,
      },
      {
        id: "opensky-ag-work-a1b2",
        label: "Work Studio",
        discovered: true,
      },
      {
        id: "opensky-ag-client-3d4e",
        label: "Client Profile",
        discovered: false,
      },
    ]);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  for (const label of [
    "Work Account",
    "Estúdio Vídeo #1!",
    "../etc/passwd",
    "",
    "!!!",
    "a".repeat(120),
  ]) {
    const id = createAccountId(label);
    assert.match(id, /^opensky-ag-[a-z0-9][a-z0-9-]{0,31}-[0-9a-f]{4}$/);
    assert.equal(validAntigravityAccount(id), true, id);
  }
});

test("Server passes --app-data-dir, isolates signInLost per account, rejects invalid appDataDir, and supports logout()", async (t) => {
  Server.signInLostByAccount.clear();
  t.after(() => {
    Server.signInLostByAccount.clear();
  });

  // Rejects path traversal / invalid appDataDir before spawning anything.
  let spawnCalled = false;
  assert.throws(
    () =>
      new Server({
        appDataDir: "../evil",
        commandFn: () => ["/fake/agy", []],
        spawnFn: () => {
          spawnCalled = true;
          return fakeChild();
        },
      }),
    { message: "That setting couldn’t be changed." },
  );
  assert.equal(spawnCalled, false);

  // Account A spawns with --app-data-dir opensky-ag-work-a1b2.
  const childA = fakeChild();
  let argsA;
  const serverA = new Server({
    isolate: true,
    appDataDir: "opensky-ag-work-a1b2",
    commandFn: () => ["/fake/agy", []],
    spawnFn: (_, args) => {
      argsA = args;
      return childA;
    },
  });
  t.after(() => serverA.close());
  assert.deepEqual(argsA, [
    "acp",
    "--app-data-dir",
    "opensky-ag-work-a1b2",
    "--agent",
    "opensky",
    "--include-default-customizations=false",
    "--disable-telemetry",
  ]);

  // Account B spawns with --app-data-dir antigravity-acp.
  const childB = fakeChild();
  const serverB = new Server({
    isolate: false,
    appDataDir: "antigravity-acp",
    commandFn: () => ["/fake/agy", []],
    spawnFn: () => childB,
  });
  t.after(() => serverB.close());

  serverA.opened = true;
  serverB.opened = true;

  // -32000 on Account A marks ONLY Account A signed out; Account B and default stay unaffected.
  const probeA = serverA.probe();
  await tick();
  childA.sendLine({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32000, message: "Authentication required" },
  });
  assert.deepEqual(await probeA, {
    signedIn: false,
    models: [],
    efforts: [],
    account: "opensky-ag-work-a1b2",
  });
  assert.equal(Server.isSignInLost("opensky-ag-work-a1b2"), true);
  assert.equal(Server.isSignInLost("antigravity-acp"), false);
  assert.equal(Server.signInLost, false);

  // Account B probes normally and returns efforts + account.
  const probeB = serverB.probe();
  await tick();
  childB.sendLine({
    jsonrpc: "2.0",
    id: 1,
    result: {
      sessionId: "s-b",
      configOptions: [
        {
          id: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-helium", name: "Gemini Helium" },
          ],
        },
        {
          id: "thought_level",
          currentValue: "medium",
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
            { value: "xhigh", name: "Extra" },
          ],
        },
      ],
    },
  });
  await tick();
  childB.sendLine({ jsonrpc: "2.0", id: 2, result: {} });
  const resB = await probeB;
  assert.equal(resB.signedIn, true);
  assert.equal(resB.account, "antigravity-acp");
  assert.equal(resB.models[0].id, "gemini-helium");
  assert.equal(resB.efforts.length, 4);

  // logout(): unsupported returns { supported: false, loggedOut: false } without error.
  serverB.capabilities = {};
  assert.deepEqual(await serverB.logout(), {
    supported: false,
    loggedOut: false,
  });
  assert.equal(Server.isSignInLost("antigravity-acp"), false);

  // logout(): supported sends auth/logout and marks ONLY Account B signed out.
  serverB.capabilities = { auth: { logout: true } };
  const loggingOut = serverB.logout();
  await tick();
  assert.equal(childB.written.at(-1).method, "auth/logout");
  childB.sendLine({ jsonrpc: "2.0", id: 3, result: {} });
  assert.deepEqual(await loggingOut, { supported: true, loggedOut: true });
  assert.equal(Server.isSignInLost("antigravity-acp"), true);
  assert.equal(Server.signInLost, false);
});

test("Antigravity applies thought_level with xhigh->high->medium fallback, forwards account, sets maxZooms=6, and switches live via setRuntimeOverride/clearRuntimeOverride", async (t) => {
  // 1. xhigh falls back gracefully to high -> medium without crashing, and account is forwarded.
  {
    const bot = new Antigravity(
      null,
      {
        model: "gemini-4-neon",
        effort: "xhigh",
        account: "opensky-ag-work-a1b2",
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => screenshot("blue"),
        act: async () => {},
      },
      class extends FakeTransport {
        async request(method, params) {
          if (method === "session/new") {
            return {
              sessionId: "sess-1",
              configOptions: [
                {
                  id: "model",
                  currentValue: "gemini-4-neon",
                  options: [
                    { value: "gemini-helium", name: "Gemini Helium" },
                    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                  ],
                },
                {
                  id: "thought_level",
                  currentValue: "medium",
                  options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                  ],
                },
                { id: "mode", currentValue: "default", options: [] },
              ],
            };
          }
          if (
            method === "session/set_config_option" &&
            params.configId === "thought_level" &&
            params.value === "high"
          ) {
            this.requests.push({ method, params });
            throw Error("high unsupported on this model");
          }
          return super.request(method, params);
        }
      },
    );
    t.after(() => bot.close());
    await bot.ready;

    assert.equal(bot.maxZooms, 6);
    assert.equal(bot.server.options.appDataDir, "opensky-ag-work-a1b2");
    assert.equal(bot.activeModel, "gemini-4-neon");
    assert.equal(bot.activeEffort, "medium");

    const thoughtCalls = bot.server.requests
      .filter(
        (r) =>
          r.method === "session/set_config_option" &&
          r.params.configId === "thought_level",
      )
      .map((r) => r.params.value);
    // xhigh wasn't offered -> tried high (rejected) -> fell back cleanly to medium.
    assert.deepEqual(thoughtCalls, ["high", "medium"]);
  }

  // 2. Live setRuntimeOverride() switches to gemini-helium + low, and clearRuntimeOverride() restores gemini-4-neon + high.
  {
    const bot = new Antigravity(
      null,
      {
        model: "gemini-4-neon",
        effort: "high",
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => screenshot("blue"),
        act: async () => {},
      },
      class extends FakeTransport {
        async request(method, params) {
          if (method === "session/new") {
            return {
              sessionId: "sess-1",
              configOptions: [
                {
                  id: "model",
                  currentValue: "gemini-4-neon",
                  options: [
                    { value: "gemini-helium", name: "Gemini Helium" },
                    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                  ],
                },
                {
                  id: "thought_level",
                  currentValue: "medium",
                  options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                    { value: "xhigh", name: "Extra" },
                  ],
                },
                { id: "mode", currentValue: "default", options: [] },
              ],
            };
          }
          return super.request(method, params);
        }
      },
    );
    t.after(() => bot.close());
    await bot.ready;
    assert.equal(bot.activeModel, "gemini-4-neon");
    assert.equal(bot.activeEffort, "high");

    const beforeOverride = bot.server.requests.length;
    const applied = await bot.setRuntimeOverride({
      model: "gemini-helium",
      effort: "low",
      extraInstructions: "LoL Coach mode active.",
      readOnly: true,
    });
    assert.deepEqual(applied, {
      model: "gemini-helium",
      effort: "low",
      readOnly: true,
    });
    const overrideCalls = bot.server.requests
      .slice(beforeOverride)
      .filter((r) => r.method === "session/set_config_option")
      .map((r) => [r.params.configId, r.params.value]);
    assert.deepEqual(overrideCalls, [
      ["model", "gemini-helium"],
      ["thought_level", "low"],
    ]);

    const beforeClear = bot.server.requests.length;
    const restored = await bot.clearRuntimeOverride();
    assert.deepEqual(restored, {
      model: "gemini-4-neon",
      effort: "high",
      readOnly: false,
    });
    const restoreCalls = bot.server.requests
      .slice(beforeClear)
      .filter((r) => r.method === "session/set_config_option")
      .map((r) => [r.params.configId, r.params.value]);
    assert.deepEqual(restoreCalls, [
      ["model", "gemini-4-neon"],
      ["thought_level", "high"],
    ]);
  }
});

test("Antigravity prepends dynamic contextProvider, blocks input in readOnly override, and supports read-only coachLook()", async (t) => {
  const blue = screenshot("blue");
  const statuses = [];
  const replies = [];
  const acts = [];
  const prompts = [];
  let inFlightGate = null;
  let inFlightStarted = null;

  class CoachTransport extends FakeTransport {
    async request(method, params) {
      if (method === "session/new") {
        return {
          sessionId: "sess-1",
          configOptions: [
            {
              id: "model",
              currentValue: "gemini-4-neon",
              options: [
                { value: "gemini-helium", name: "Gemini Helium" },
                { value: "gemini-4-neon", name: "Gemini 4 Neon" },
              ],
            },
            {
              id: "thought_level",
              currentValue: "medium",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
            { id: "mode", currentValue: "default", options: [] },
          ],
        };
      }
      if (method === "session/prompt") {
        this.requests.push({ method, params });
        prompts.push(params.prompt);
        if (inFlightGate) {
          inFlightStarted.resolve();
          await inFlightGate.promise;
        }
        // Verify permission + MCP desktop tool are both blocked when readOnly is active!
        if (params.prompt[1]?.text?.includes("TRY_CLICK")) {
          this.onPermission({
            id: 901,
            method: "session/request_permission",
            params: {
              sessionId: "sess-1",
              toolCall: { name: "mcp_opensky_desktop_desktop" },
              options: [
                { optionId: "allow-once", kind: "allow_once" },
                { optionId: "reject-once", kind: "reject_once" },
              ],
            },
          });
          const mcpRes = await callMcpDesktop(this.options.mcpConfig, 501, [
            { action: "click", x: 100, y: 100, effect: "none" },
          ]);
          assert.equal(mcpRes.result.isError, true);
          assert.match(mcpRes.result.content[0].text, /Read only/i);
        }
        this.onEvent({
          method: "session/update",
          params: {
            sessionId: "sess-1",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Ward river bush now." },
            },
          },
        });
        await tick();
        return { stopReason: "end_turn" };
      }
      return super.request(method, params);
    }
  }

  const bot = new Antigravity(
    null,
    {
      model: "gemini-4-neon",
      effort: "high",
      contextProvider: async () => "Active app: Adobe Premiere Pro",
      arm() {},
      cancel() {},
      status: (s) => statuses.push(s),
      done: (r) => replies.push(r),
      error: assert.fail,
      observe: async () => "Timeline visible",
      frame: async () => blue,
      act: async (steps) => {
        acts.push(steps);
        return "Acted";
      },
    },
    CoachTransport,
  );
  t.after(() => bot.close());
  await bot.ready;

  // 1. Normal ask() prepends contextProvider output cleanly.
  await bot.ask("Trim the clip");
  assert.equal(
    prompts[0][1].text,
    "Active app: Adobe Premiere Pro\nTimeline visible\nTrim the clip",
  );
  assert.deepEqual(replies, ["Ward river bush now."]);

  // 2. coachLook() switches to gemini-helium + low, blocks all clicks, does not pollute status/done, and restores gemini-4-neon + high.
  statuses.length = 0;
  replies.length = 0;
  const beforeCoach = bot.server.requests.length;
  const callout = await bot.coachLook({
    prompt: "TRY_CLICK Check minimap",
    image: blue,
  });
  assert.equal(callout, "Ward river bush now.");
  assert.deepEqual(acts, []);
  assert.deepEqual(statuses, []);
  assert.deepEqual(replies, []);
  assert.deepEqual(bot.server.replies.at(-1), {
    id: 901,
    result: { outcome: { outcome: "selected", optionId: "reject-once" } },
  });
  // Verify model/effort switched to helium+low and restored to neon+high afterwards.
  const coachConfigCalls = bot.server.requests
    .slice(beforeCoach)
    .filter((r) => r.method === "session/set_config_option")
    .map((r) => [r.params.configId, r.params.value]);
  assert.deepEqual(coachConfigCalls, [
    ["model", "gemini-helium"],
    ["thought_level", "low"],
    ["model", "gemini-4-neon"],
    ["thought_level", "high"],
  ]);
  assert.equal(bot.activeModel, "gemini-4-neon");
  assert.equal(bot.activeEffort, "high");

  // 3. coachLook() skips cleanly when a normal ask() is already in flight, and deferred setRuntimeOverride applies after prompt settles.
  inFlightGate = Promise.withResolvers();
  inFlightStarted = Promise.withResolvers();
  const asking = bot.ask("Long turn");
  await inFlightStarted.promise;
  assert.equal(await bot.coachLook({ prompt: "Should skip", image: blue }), "");
  const deferred = await bot.setRuntimeOverride({
    model: "gemini-helium",
    effort: "low",
    readOnly: true,
  });
  assert.equal(deferred.deferred, true);
  inFlightGate.resolve();
  inFlightGate = null;
  await asking;
  await tick();
  await bot.configQueue;
  assert.equal(bot.activeModel, "gemini-helium");
  assert.equal(bot.activeEffort, "low");
});

test("M5 hardening: coachLook() finally defers restore while ask() is in frame(), effectiveModel() ignores unavailable override, and ask() reconciles interrupted coachLook() config mutation", async (t) => {
  const blue = screenshot("blue");

  // 1. coachLook() finally checks activeAskGen === null so it never races ask() during await frame().
  {
    const coachPromptStarted = Promise.withResolvers();
    const coachPromptGate = Promise.withResolvers();
    const askFrameStarted = Promise.withResolvers();
    const askFrameGate = Promise.withResolvers();
    let promptSeenConfig = null;
    let promptCount = 0;

    class RaceTransport extends FakeTransport {
      async request(method, params) {
        if (method === "session/new") {
          return {
            sessionId: "sess-1",
            configOptions: [
              {
                id: "model",
                currentValue: "gemini-4-neon",
                options: [
                  { value: "gemini-helium", name: "Gemini Helium" },
                  { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                ],
              },
              {
                id: "thought_level",
                currentValue: "high",
                options: [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
              { id: "mode", currentValue: "default", options: [] },
            ],
          };
        }
        if (method === "session/prompt") {
          this.requests.push({ method, params });
          promptCount++;
          if (promptCount === 1) {
            coachPromptStarted.resolve();
            return coachPromptGate.promise;
          }
          promptSeenConfig = {
            model: bot.activeModel,
            effort: bot.activeEffort,
          };
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    }

    const bot = new Antigravity(
      null,
      {
        model: "gemini-4-neon",
        effort: "high",
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => {
          askFrameStarted.resolve();
          await askFrameGate.promise;
          return blue;
        },
        act: async () => {},
      },
      RaceTransport,
    );
    t.after(() => {
      coachPromptGate.resolve({ stopReason: "cancelled" });
      askFrameGate.resolve();
      bot.close();
    });
    await bot.ready;

    const coachRun = bot.coachLook({ prompt: "Check dragon", image: blue });
    await coachPromptStarted.promise;
    assert.equal(bot.activeModel, "gemini-helium");
    assert.equal(bot.activeEffort, "low");

    const beforeAsk = bot.server.requests.length;
    const askRun = bot.ask("Click settings");
    await askFrameStarted.promise;

    // Resolve the cancelled coach prompt while ask() is STILL inside await frame():
    // bot.current === null, bot.inflightPrompt === null, bot.activeAskGen !== null.
    coachPromptGate.resolve({ stopReason: "cancelled" });
    assert.equal(await coachRun, "");
    await tick();
    assert.equal(bot.current, null);
    assert.equal(bot.inflightPrompt, null);
    assert.notEqual(bot.activeAskGen, null);
    assert.equal(bot.pendingConfigSync, true);

    // coachLook() finally MUST NOT have fired session/set_config_option during ask()'s frame().
    const duringFrame = bot.server.requests
      .slice(beforeAsk)
      .filter((r) => r.method === "session/set_config_option");
    assert.deepEqual(duringFrame, []);

    // Release frame(): ask() reconciles back to gemini-4-neon + high BEFORE session/prompt.
    askFrameGate.resolve();
    await askRun;
    assert.deepEqual(promptSeenConfig, {
      model: "gemini-4-neon",
      effort: "high",
    });
    assert.equal(bot.activeModel, "gemini-4-neon");
    assert.equal(bot.activeEffort, "high");
  }

  // 2. effectiveModel() ignores unavailable runtimeOverride.model so syncRuntimeConfig() is not called redundantly.
  {
    class NoHeliumTransport extends FakeTransport {
      async request(method, params) {
        if (method === "session/new") {
          return {
            sessionId: "sess-1",
            configOptions: [
              {
                id: "model",
                currentValue: "gemini-4-neon",
                options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
              },
              {
                id: "thought_level",
                currentValue: "high",
                options: [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
              { id: "mode", currentValue: "default", options: [] },
            ],
          };
        }
        if (method === "session/prompt") {
          this.requests.push({ method, params });
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    }

    const bot = new Antigravity(
      null,
      {
        model: "gemini-4-neon",
        effort: "high",
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => blue,
        act: async () => {},
      },
      NoHeliumTransport,
    );
    t.after(() => bot.close());
    await bot.ready;

    await bot.setRuntimeOverride({
      model: "gemini-helium",
      effort: "low",
      readOnly: true,
    });
    assert.equal(bot.activeModel, "gemini-4-neon");
    assert.equal(bot.effectiveModel(), "gemini-4-neon");
    assert.equal(bot.activeEffort, "low");

    let syncCalls = 0;
    const origSync = bot.syncRuntimeConfig.bind(bot);
    bot.syncRuntimeConfig = (...args) => {
      syncCalls++;
      return origSync(...args);
    };
    const beforeTurns = bot.server.requests.length;

    await bot.ask("Build advice");
    await bot.coachLook({ prompt: "Minimap check", image: blue });

    assert.equal(syncCalls, 0);
    const extraConfigCalls = bot.server.requests
      .slice(beforeTurns)
      .filter((r) => r.method === "session/set_config_option");
    assert.deepEqual(extraConfigCalls, []);

    // Before availableModels is populated, effectiveModel() still returns runtimeOverride.model.
    bot.availableModels = [];
    assert.equal(bot.effectiveModel(), "gemini-helium");
  }

  // 3. ask() waits for and reconciles a queued config mutation from a coachLook() interrupted mid-syncRuntimeConfig.
  {
    const switchStarted = Promise.withResolvers();
    const switchGate = Promise.withResolvers();
    let promptSeenConfig = null;
    let promptSentBeforeSwitchReleased = false;
    let switchReleased = false;

    class MidSwitchTransport extends FakeTransport {
      async request(method, params) {
        if (method === "session/new") {
          return {
            sessionId: "sess-1",
            configOptions: [
              {
                id: "model",
                currentValue: "gemini-4-neon",
                options: [
                  { value: "gemini-helium", name: "Gemini Helium" },
                  { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                ],
              },
              {
                id: "thought_level",
                currentValue: "high",
                options: [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
              { id: "mode", currentValue: "default", options: [] },
            ],
          };
        }
        if (
          method === "session/set_config_option" &&
          params.configId === "model" &&
          params.value === "gemini-helium"
        ) {
          this.requests.push({ method, params });
          switchStarted.resolve();
          await switchGate.promise;
          return {};
        }
        if (method === "session/prompt") {
          if (!switchReleased) promptSentBeforeSwitchReleased = true;
          this.requests.push({ method, params });
          promptSeenConfig = {
            model: bot.activeModel,
            effort: bot.activeEffort,
          };
          return { stopReason: "end_turn" };
        }
        return super.request(method, params);
      }
    }

    const bot = new Antigravity(
      null,
      {
        model: "gemini-4-neon",
        effort: "high",
        arm() {},
        cancel() {},
        status() {},
        done() {},
        error: assert.fail,
        frame: async () => blue,
        act: async () => {},
      },
      MidSwitchTransport,
    );
    t.after(() => {
      switchGate.resolve();
      bot.close();
    });
    await bot.ready;

    // Start coachLook() and pause right inside its model=gemini-helium switch.
    const coachRun = bot.coachLook({ prompt: "Check wave", image: blue });
    await switchStarted.promise;

    // User triggers ask() while coachLook()'s config switch is still in flight on configQueue.
    const askRun = bot.ask("Edit timeline");
    await tick();
    assert.equal(promptSentBeforeSwitchReleased, false);

    // Release coachLook()'s switch; ask() must wait for it, reconcile back to neon+high, then run prompt.
    switchReleased = true;
    switchGate.resolve();
    assert.equal(await coachRun, "");
    await askRun;

    assert.equal(promptSentBeforeSwitchReleased, false);
    assert.deepEqual(promptSeenConfig, {
      model: "gemini-4-neon",
      effort: "high",
    });
    assert.equal(bot.activeModel, "gemini-4-neon");
    assert.equal(bot.activeEffort, "high");
  }
});
