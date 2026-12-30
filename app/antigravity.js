const http = require("node:http");
const { spawn } = require("node:child_process");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { createInterface } = require("node:readline");
const { homedir, tmpdir } = require("node:os");
const { join, posix, win32 } = require("node:path");
const {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const {
  validate,
  maxSteps,
  navigation,
  LocalCommands,
  InvalidPosition,
  InvalidEffect,
  InvalidCloseup,
  UnsupportedCommand,
  usesReference,
  oneAtATime,
  maxRounds,
  longPause,
} = require("./commands");
const { View, desktopTool } = require("./zoom");
const { complete } = require("./complete");
const { serviceError } = require("./chat-stream");
const { ready, transcribe } = require("./local-services");
const { quickInstructions: instructions } = require("./realtime");
const { Speech, noTranscript } = require("./speech");
const {
  antigravityModels,
  antigravityThoughtLevels,
  defaultAntigravityEffort,
  takeProviderEnvironment,
  validAntigravityAccount,
  validAntigravityEffort,
  validModel,
} = require("./providers");
const { proxyVariables } = require("./proxy");

const { version: appVersion } = require("../package.json");

const maxMcpBody = 2 * 1024 * 1024;
const supportedMcpVersions = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
const maxSeenCallIds = 1024;
const defaultAccount = "antigravity-cli";
const accountKey = (dir) => (dir ? dir : defaultAccount);
const knownAntigravityAccounts = [
  { id: "antigravity-cli", label: "Antigravity CLI (Default)" },
  { id: "antigravity-acp", label: "Antigravity ACP (OpenBot)" },
  { id: "antigravity", label: "Antigravity App" },
  { id: "antigravity-ide", label: "Antigravity IDE" },
];
const knownAntigravityLabels = new Map(
  knownAntigravityAccounts.map((a) => [a.id, a.label]),
);
const customAccountPattern = /^opensky-ag-[a-zA-Z0-9_-]+$/;
const effortFallbackChains = {
  xhigh: ["xhigh", "high", "medium", "low"],
  high: ["high", "medium", "low"],
  medium: ["medium", "low", "high"],
  low: ["low", "medium", "high"],
};
const signInNeeded = "Sign in with Antigravity in Opensky Settings.";
const needsNewer =
  "This needs a newer Antigravity CLI. Update agy and try again.";
const authErrorPattern =
  /authentication required|not authenticated|unauthorized|sign in again|\b401\b/i;

function command({
  env = process.env,
  platform = process.platform,
  home = homedir(),
  exists = existsSync,
} = {}) {
  const override = env?.OPENSKY_AGY_PATH;
  if (typeof override === "string" && override && exists(override))
    return [override, []];
  const win = platform === "win32";
  const pathLib = win ? win32 : posix;
  const search = String(env?.PATH || env?.Path || "").split(pathLib.delimiter);
  const localAppData =
    env?.LOCALAPPDATA ||
    env?.LocalAppData ||
    pathLib.join(home, "AppData", "Local");
  const extras = win
    ? [
        pathLib.join(localAppData, "agy", "bin"),
        pathLib.join(home, ".local", "bin"),
      ]
    : platform === "darwin"
      ? [
          pathLib.join(home, ".local", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
        ]
      : [pathLib.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin"];
  const binary = win ? "agy.exe" : "agy";
  const seen = new Set();
  for (const rawDir of [...search, ...extras]) {
    const dir =
      typeof rawDir === "string" ? rawDir.trim().replace(/^"(.*)"$/, "$1") : "";
    if (!dir) continue;
    const key = win ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    const file = pathLib.join(dir, binary);
    if (exists(file)) return [file, []];
  }
  throw Error("Install the Antigravity CLI first, then try again.");
}

function tooOld(version) {
  const raw =
    typeof version === "string"
      ? version
      : (version?.agentInfo?.version ?? version?.version);
  if (typeof raw !== "string") return false;
  const match = /^v?(\d+)\.(\d+)/.exec(raw.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major < 1 || (major === 1 && minor < 5);
}

function errorText(error) {
  const parts = [];
  if (typeof error?.message === "string") parts.push(error.message);
  if (typeof error?.data === "string") parts.push(error.data);
  else if (error?.data && typeof error.data === "object") {
    for (const key of ["message", "details", "reason", "error", "status"]) {
      const value = error.data[key];
      if (typeof value === "string" || typeof value === "number")
        parts.push(String(value));
    }
  }
  return parts.join(" ");
}

function formatAccountSlug(id) {
  let body = id.replace(/^opensky-ag-/, "");
  body = body.replace(/-[0-9a-f]{4}$/i, (match, offset) =>
    offset > 0 ? "" : match,
  );
  const words = body
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.length ? words.join(" ") : id;
}

function createAccountId(label = "") {
  const raw = typeof label === "string" ? label : "";
  const slug = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  const suffix = randomBytes(2).toString("hex");
  return `opensky-ag-${slug || "profile"}-${suffix}`;
}

function discoverAccounts({
  home = homedir(),
  existsSyncFn = existsSync,
  readdirSyncFn = readdirSync,
  saved = [],
} = {}) {
  const savedEntries = [];
  const savedLabels = new Map();
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      if (!entry || typeof entry !== "object") continue;
      const id = entry.id;
      if (typeof id !== "string" || !id || !validAntigravityAccount(id))
        continue;
      const label =
        typeof entry.label === "string" ? entry.label.trim().slice(0, 60) : "";
      if (!savedLabels.has(id)) {
        savedLabels.set(id, label);
        savedEntries.push({ id, label });
      }
    }
  }

  const diskDirs = new Set();
  const geminiDir = join(home, ".gemini");
  try {
    if (existsSyncFn(geminiDir)) {
      const entries = readdirSyncFn(geminiDir, { withFileTypes: true });
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          let name = "";
          if (typeof entry === "string") {
            name = entry;
          } else if (entry && typeof entry === "object") {
            if (typeof entry.isDirectory === "function" && !entry.isDirectory())
              continue;
            if (typeof entry.name === "string") name = entry.name;
          }
          if (!name || !validAntigravityAccount(name)) continue;
          if (
            knownAntigravityLabels.has(name) ||
            customAccountPattern.test(name) ||
            savedLabels.has(name)
          ) {
            diskDirs.add(name);
          }
        }
      }
    }
  } catch {
    // Ignore missing or unreadable ~/.gemini directory.
  }

  const accounts = [];
  const seen = new Set();
  const add = (id, discovered) => {
    if (seen.has(id) || !id || !validAntigravityAccount(id)) return;
    seen.add(id);
    const label =
      savedLabels.get(id) ||
      knownAntigravityLabels.get(id) ||
      (customAccountPattern.test(id) ? formatAccountSlug(id) : id);
    accounts.push({ id, label, discovered });
  };

  for (const known of knownAntigravityAccounts) {
    if (diskDirs.has(known.id)) add(known.id, true);
  }
  const customDiscovered = [...diskDirs]
    .filter((id) => !seen.has(id) && customAccountPattern.test(id))
    .sort((a, b) => a.localeCompare(b));
  for (const id of customDiscovered) add(id, true);
  for (const entry of savedEntries) {
    add(entry.id, diskDirs.has(entry.id));
  }
  return accounts;
}

function failure(
  error,
  otherwise = "Antigravity request failed.",
  account = "",
) {
  const code = error?.code;
  const text = errorText(error);
  let out;
  if (code === -32000 || authErrorPattern.test(text)) {
    Server.setSignInLost(account, true);
    out = Error(signInNeeded);
  } else if (
    /rate limit|quota|usage limit|resource_exhausted|\b429\b/i.test(text)
  ) {
    out = serviceError("Antigravity", 429);
  } else if (
    /\b403\b|forbidden|permission denied|not available in your/i.test(text)
  ) {
    out = Error(
      "Antigravity refused the request. It may not be available in your location or on your account.",
    );
  } else if (
    /econn|enotfound|network|dns|proxy|fetch failed|unavailable|\b503\b/i.test(
      text,
    )
  ) {
    out = Error(
      "Could not reach Antigravity. Check your network or proxy settings.",
    );
  } else {
    out = Error(otherwise);
  }
  if (typeof code === "number") out.code = code;
  return out;
}

function mergeNoProxy(values) {
  const items = [];
  const seen = new Set();
  for (const raw of values) {
    for (const part of String(raw || "").split(",")) {
      const entry = part.trim();
      if (!entry) continue;
      const key = entry.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(entry);
    }
  }
  for (const host of ["127.0.0.1", "localhost"]) {
    if (!seen.has(host)) {
      seen.add(host);
      items.push(host);
    }
  }
  return items.join(",");
}

function agentMarkdown(mcpConfig, systemPrompt = "") {
  const lines = [
    "---",
    "name: opensky",
    "description: OpenSky isolated desktop control agent",
    "excludeDefaultComponents: true",
    "mainAgent: true",
    "subagent: false",
  ];
  if (mcpConfig?.url && mcpConfig?.token) {
    lines.push(
      "mcpServers:",
      "  - name: opensky_desktop",
      `    serverUrl: ${JSON.stringify(mcpConfig.url)}`,
      "    headers:",
      `      Authorization: ${JSON.stringify("Bearer " + mcpConfig.token)}`,
    );
  }
  lines.push("---", systemPrompt || "");
  return lines.join("\n");
}

function rejectPermissionResult(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const reject =
    options.find((o) => o?.kind === "reject_once") ||
    options.find((o) => o?.kind === "reject_always");
  return {
    outcome: reject?.optionId
      ? { outcome: "selected", optionId: reject.optionId }
      : { outcome: "cancelled" },
  };
}

function imageBlock(url) {
  if (typeof url !== "string") return null;
  const match =
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match || match[2].length % 4) return null;
  return { type: "image", data: match[2], mimeType: match[1] };
}

function normalizeMcpContent(content) {
  const items = [];
  if (Array.isArray(content)) {
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.type === "text" && typeof entry.text === "string") {
        items.push({ type: "text", text: entry.text });
      } else if (entry.type === "image" && typeof entry.data === "string") {
        items.push({
          type: "image",
          data: entry.data,
          mimeType:
            typeof entry.mimeType === "string" && entry.mimeType
              ? entry.mimeType
              : "image/jpeg",
        });
      }
    }
  }
  if (!items.some((item) => item.type === "text")) {
    items.unshift({ type: "text", text: "Executed" });
  }
  return items;
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

class DesktopMcpServer {
  #expectedAuth;

  constructor(options = {}) {
    const opts =
      typeof options === "function" ? { onDesktopCall: options } : options;
    this.tool = opts.tool || desktopTool({});
    this.onDesktopCall =
      opts.onDesktopCall ||
      (async () => ({
        content: [{ type: "text", text: "Executed" }],
      }));
    this.token = randomBytes(32).toString("hex");
    this.#expectedAuth = Buffer.from("Bearer " + this.token, "utf8");
    this.seenCallIds = new Set();
    this.server = null;
  }

  authorized(req) {
    const header = req.headers.authorization;
    if (typeof header !== "string") return false;
    const actual = Buffer.from(header, "utf8");
    if (actual.length !== this.#expectedAuth.length) return false;
    return timingSafeEqual(actual, this.#expectedAuth);
  }

  async start() {
    if (this.server) return this.info;
    const server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch(() => {
        if (!res.writableEnded) {
          res.writeHead(500);
          res.end();
        }
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const { port } = server.address();
    this.server = server;
    this.info = {
      url: "http://127.0.0.1:" + port + "/mcp",
      token: this.token,
      headers: [{ name: "Authorization", value: "Bearer " + this.token }],
    };
    return this.info;
  }

  async handleRequest(req, res) {
    if (req.headers.origin !== undefined) {
      res.writeHead(403);
      res.end();
      return;
    }
    const pathname = String(req.url || "").split("?")[0];
    if (req.method === "GET" && pathname.startsWith("/.well-known/")) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (!this.authorized(req)) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.url !== "/mcp") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" });
      res.end();
      return;
    }
    const raw = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      req.on("data", (chunk) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > maxMcpBody) {
          tooLarge = true;
          chunks.length = 0;
          resolve(null);
          return;
        }
        chunks.push(chunk);
      });
      req.once("end", () => {
        if (!tooLarge) resolve(Buffer.concat(chunks).toString("utf8"));
      });
      req.once("error", reject);
    });
    if (raw === null) {
      res.writeHead(413, { Connection: "close" });
      res.end();
      req.resume();
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      });
    }
    if (msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const ok = (result) =>
      sendJson(res, 200, { jsonrpc: "2.0", id: msg.id, result });
    const err = (code, message) =>
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code, message },
      });
    if (msg.method === "server/discover") {
      return err(-32601, "Method not found");
    }
    if (msg.method === "initialize") {
      const requested = msg.params?.protocolVersion;
      const protocolVersion = supportedMcpVersions.has(requested)
        ? requested
        : "2025-11-25";
      return ok({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "opensky_desktop", version: appVersion },
      });
    }
    if (msg.method === "tools/list") {
      return ok({
        tools: [
          {
            name: "desktop",
            description: this.tool.description,
            inputSchema: this.tool.parameters,
            _meta: { "antigravity/alwaysLoad": true },
          },
        ],
      });
    }
    if (msg.method === "tools/call") {
      if (msg.params?.name !== "desktop") {
        return err(-32602, "Unknown tool");
      }
      const callKey = typeof msg.id + ":" + String(msg.id);
      if (this.seenCallIds.has(callKey)) {
        return err(-32602, "Duplicate tool request.");
      }
      if (this.seenCallIds.size >= maxSeenCallIds) {
        this.seenCallIds.delete(this.seenCallIds.values().next().value);
      }
      this.seenCallIds.add(callKey);
      try {
        const result = await this.onDesktopCall(msg.params?.arguments);
        return ok({
          content: normalizeMcpContent(result?.content),
          ...(result?.isError ? { isError: true } : {}),
        });
      } catch (e) {
        return ok({
          content: [{ type: "text", text: e?.message || "Tool call failed." }],
          isError: true,
        });
      }
    }
    return err(-32601, "Method not found");
  }

  close() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    server.close();
    server.closeAllConnections?.();
  }
}

class Server {
  static signInLostByAccount = new Map();

  static get signInLost() {
    return Server.signInLostByAccount.get(defaultAccount) === true;
  }

  static set signInLost(value) {
    if (value) Server.signInLostByAccount.set(defaultAccount, true);
    else Server.signInLostByAccount.delete(defaultAccount);
  }

  static isSignInLost(account = "") {
    return Server.signInLostByAccount.get(accountKey(account)) === true;
  }

  static setSignInLost(account = "", value = true) {
    const key = accountKey(account);
    if (value) Server.signInLostByAccount.set(key, true);
    else Server.signInLostByAccount.delete(key);
  }

  constructor({
    isolate = true,
    mcpConfig = null,
    systemPrompt = "",
    appDataDir = "",
    spawnFn = spawn,
    commandFn = command,
    env = process.env,
    rmSyncFn = rmSync,
    existsSyncFn = existsSync,
  } = {}) {
    const account = appDataDir == null ? "" : appDataDir;
    if (!validAntigravityAccount(account)) {
      throw Error("That setting couldn’t be changed.");
    }
    this.appDataDir = account;
    const [program, args] = commandFn({ env });
    this.tmpDir = mkdtempSync(join(tmpdir(), "opensky-agy-"));
    this.agentFile = null;
    this.rmSyncFn = rmSyncFn;
    this.existsSyncFn = existsSyncFn;
    this.cleanupScheduled = false;
    this.cleanupTimers = [];
    try {
      if (process.platform !== "win32") chmodSync(this.tmpDir, 0o700);
      if (isolate) {
        const agentsDir = join(this.tmpDir, ".agents", "agents");
        mkdirSync(agentsDir, { recursive: true });
        const agentFile = join(agentsDir, "opensky.md");
        writeFileSync(agentFile, agentMarkdown(mcpConfig, systemPrompt), {
          encoding: "utf8",
          mode: 0o600,
        });
        if (process.platform !== "win32") chmodSync(agentFile, 0o600);
        this.agentFile = agentFile;
      }
      const childEnv = { ...env };
      takeProviderEnvironment(childEnv);
      Object.assign(childEnv, proxyVariables(childEnv));
      const existingNoProxy = Object.entries(childEnv)
        .filter(([key]) => key.toLowerCase() === "no_proxy")
        .map(([, value]) => value);
      for (const key of Object.keys(childEnv)) {
        if (key.toLowerCase() === "no_proxy") delete childEnv[key];
      }
      const noProxy = mergeNoProxy(existingNoProxy);
      childEnv.NO_PROXY = noProxy;
      childEnv.no_proxy = noProxy;

      this.child = spawnFn(
        program,
        [
          ...args,
          "acp",
          ...(this.appDataDir ? ["--app-data-dir", this.appDataDir] : []),
          ...(isolate ? ["--agent", "opensky"] : []),
          "--include-default-customizations=false",
          "--disable-telemetry",
        ],
        {
          env: childEnv,
          cwd: this.tmpDir,
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        },
      );
    } catch (error) {
      this.removeAgentFile();
      try {
        this.rmSyncFn(this.tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure when launch itself failed.
      }
      throw error;
    }
    this.pending = new Map();
    this.seq = 0;
    this.opened = false;
    this.closed = false;
    this.version = "";
    this.outdated = false;
    this.authMethods = [];
    this.capabilities = {};

    this.child.once("error", () =>
      this.close("Could not launch Antigravity. Check the CLI installation."),
    );
    const stopped = () =>
      this.close(
        this.opened
          ? "Antigravity disconnected."
          : "Antigravity stopped. Update the Antigravity CLI and retry.",
      );
    this.child.once("exit", stopped);
    this.child.stdin.on("error", stopped);
    this.child.stdout.once("close", stopped);
    const replies = createInterface({ input: this.child.stdout });
    replies.on("error", stopped);
    replies.once("close", stopped);
    replies.on("line", (line) => {
      if (this.closed) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
      if (msg.method) {
        if (msg.id != null) {
          if (msg.method === "session/request_permission") {
            queueMicrotask(() => {
              if (this.closed) return;
              if (this.onPermission) {
                Promise.resolve()
                  .then(() => this.onPermission(msg))
                  .catch(() => {
                    if (!this.closed)
                      this.reply(msg.id, rejectPermissionResult(msg.params));
                  });
              } else {
                this.reply(msg.id, rejectPermissionResult(msg.params));
              }
            });
            return;
          }
          this.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: "Unsupported request" },
          });
          return;
        }
        queueMicrotask(() => {
          if (!this.closed) this.onEvent?.(msg);
        });
      } else {
        this.pending.get(msg.id)?.(msg);
      }
    });
  }

  send(msg) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  notify(method, params = {}) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  reply(id, result) {
    this.send({ jsonrpc: "2.0", id, result });
  }

  request(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(Error("Antigravity disconnected."));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(
        () =>
          this.pending.get(id)?.({
            timedOut: true,
          }),
        timeoutMs,
      );
      timer.unref?.();
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (msg.timedOut) {
          const error = Error("Antigravity timed out.");
          error.timedOut = true;
          reject(error);
        } else if (msg.closed) {
          reject(Error(msg.message || "Antigravity disconnected."));
        } else if (msg.error) {
          reject(
            failure(msg.error, "Antigravity request failed.", this.appDataDir),
          );
        } else {
          resolve(msg.result);
        }
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async open() {
    const about = await this.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "opensky", version: appVersion },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    this.opened = true;
    this.version = about?.agentInfo?.version || "";
    this.outdated = tooOld(this.version);
    this.authMethods = Array.isArray(about?.authMethods)
      ? about.authMethods
      : [];
    this.capabilities = about?.agentCapabilities || {};
    if (
      about?.protocolVersion !== 1 ||
      about?.agentCapabilities?.promptCapabilities?.image !== true ||
      about?.agentCapabilities?.mcpCapabilities?.http === false
    ) {
      throw Error(needsNewer);
    }
    return about;
  }

  async probe() {
    if (!this.opened) await this.open();
    if (this.closed) throw Error("Antigravity disconnected.");
    const account = accountKey(this.appDataDir);
    if (Server.isSignInLost(this.appDataDir))
      return { signedIn: false, models: [], efforts: [], account };
    let res;
    try {
      res = await this.request("session/new", {
        cwd: this.tmpDir,
        mcpServers: [],
      });
    } catch (error) {
      if (
        error?.message === signInNeeded ||
        /authentication required|not authenticated|sign in/i.test(
          error?.message || "",
        )
      ) {
        return { signedIn: false, models: [], efforts: [], account };
      }
      throw error;
    }
    const models = antigravityModels(res);
    const efforts = antigravityThoughtLevels(res);
    if (res?.sessionId) {
      try {
        await this.request("session/close", { sessionId: res.sessionId });
      } catch (error) {
        if (error?.code !== -32002 && this.closed) throw error;
      }
    }
    if (this.closed) throw Error("Antigravity disconnected.");
    if (Server.isSignInLost(this.appDataDir))
      return { signedIn: false, models: [], efforts: [], account };
    return { signedIn: true, models, efforts, account };
  }

  async authenticate(methodId) {
    if (!this.opened) await this.open();
    const chosen =
      methodId ||
      this.authMethods.find((m) => m?.id === "oauth-personal")?.id ||
      this.authMethods.find((m) => /^oauth-/.test(m?.id || ""))?.id ||
      "oauth-personal";
    try {
      await this.request("authenticate", { methodId: chosen }, 300000);
    } catch (error) {
      if (error?.timedOut || /timed out/i.test(error?.message || ""))
        throw Error("Antigravity sign-in timed out. Try again.");
      throw error;
    }
    Server.setSignInLost(this.appDataDir, false);
    return true;
  }

  async logout() {
    if (!this.opened) await this.open();
    if (this.closed) throw Error("Antigravity disconnected.");
    if (!this.capabilities?.auth?.logout) {
      return { supported: false, loggedOut: false };
    }
    await this.request("auth/logout", {});
    Server.setSignInLost(this.appDataDir, true);
    return { supported: true, loggedOut: true };
  }

  removeAgentFile() {
    if (!this.agentFile) return;
    try {
      this.rmSyncFn(this.agentFile, { force: true });
    } catch {
      // Ignore cleanup failure for agent markdown.
    }
  }

  cleanupTmpDir() {
    this.removeAgentFile();
    if (!this.tmpDir) return;
    const tryRemove = () => {
      if (!this.tmpDir) return true;
      try {
        if (!this.existsSyncFn(this.tmpDir)) return true;
      } catch {
        return false;
      }
      this.removeAgentFile();
      try {
        this.rmSyncFn(this.tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore transient EBUSY while child exits on Windows.
      }
      try {
        return !this.existsSyncFn(this.tmpDir);
      } catch {
        return false;
      }
    };
    if (tryRemove()) return;
    if (this.cleanupScheduled) return;
    this.cleanupScheduled = true;

    const clearCleanup = () => {
      for (const timer of this.cleanupTimers) clearTimeout(timer);
      this.cleanupTimers.length = 0;
      this.child?.off?.("exit", attempt);
      this.child?.off?.("close", attempt);
    };
    const attempt = () => {
      if (tryRemove()) clearCleanup();
    };
    this.child?.once?.("exit", attempt);
    this.child?.once?.("close", attempt);
    for (const delay of [50, 150, 350, 700]) {
      const timer = setTimeout(attempt, delay);
      timer.unref?.();
      this.cleanupTimers.push(timer);
    }
  }

  close(message) {
    if (this.closed) return;
    this.closed = true;
    for (const resolvePending of this.pending.values()) {
      resolvePending({
        closed: true,
        message: message || "Antigravity disconnected.",
      });
    }
    this.pending.clear();
    this.removeAgentFile();
    try {
      this.child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      this.child.kill();
    } catch {
      // Ignore already-exited child.
    }
    this.cleanupTmpDir();
    if (message) this.onError?.(message);
  }
}

async function inspect({
  commandFn = command,
  ServerClass = Server,
  appDataDir = "",
} = {}) {
  try {
    commandFn();
  } catch {
    return { installed: false, works: false, outdated: false, version: "" };
  }
  let server;
  try {
    server = new ServerClass({
      isolate: true,
      commandFn,
      ...(appDataDir ? { appDataDir } : {}),
    });
    await server.open();
    return {
      installed: true,
      works: true,
      outdated: !!server.outdated,
      version: server.version || "",
    };
  } catch {
    return { installed: true, works: false, outdated: false, version: "" };
  } finally {
    server?.close();
  }
}

function frameHash(url) {
  if (
    typeof url !== "string" ||
    !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url) ||
    (url.length - url.indexOf(",") - 1) % 4
  )
    return;
  return createHash("sha256").update(url).digest("hex");
}

function correction(steps, error, { view }) {
  if (Array.isArray(steps) && steps.some(usesReference)) return;
  if (Array.isArray(steps) && steps.length > maxSteps)
    return `Send at most ${maxSteps} actions including waits, then inspect the screen before continuing.`;
  if (!view.region && error instanceof InvalidPosition) return error.hint;
  if (error instanceof InvalidEffect || error instanceof InvalidCloseup)
    return error.hint;
  if (error instanceof UnsupportedCommand)
    return error.message + ". " + error.hint;
}

function flatConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  return options.flatMap((entry) =>
    Array.isArray(entry?.options) ? entry.options : [entry],
  );
}

const baseSystemPrompt =
  instructions +
  " Only use the desktop tool from opensky_desktop. Do not use shell, filesystem, other tools or agents.";

class Antigravity {
  constructor(_, callbacks, Transport = Server) {
    Object.assign(this, callbacks);
    this.Transport = Transport;
    this.effort = validAntigravityEffort(this.effort)
      ? this.effort
      : defaultAntigravityEffort;
    this.account = this.account == null ? "" : this.account;
    this.maxZooms ??= 6;
    this.runtimeOverride = null;
    this.availableModels = [];
    this.configOptions = [];
    this.configuredModel = null;
    this.activeModel = null;
    this.activeEffort = null;
    this.pendingConfigSync = false;
    this.configQueue = Promise.resolve();
    this.deferredSyncPromise = null;
    this.generation = 0;
    this.rate = 16000;
    this.closed = false;
    this.sessionId = null;
    this.current = null;
    this.inflightPrompt = null;
    this.activeAskGen = null;
    this.drainWaiters = new Set();
    this.pendingPermissions = new Set();
    this.shortcuts ??= new LocalCommands();
    this.request ??= fetch;
    this.speech = new Speech(
      () => {
        this.interrupt();
        this.status("Listening…");
      },
      (url, pending) => {
        const g = this.generation;
        this.ask(null, url, pending).catch((e) => {
          if (g === this.generation) this.fail(e.message);
        });
      },
      this.prepare,
      this.rate,
      this.working,
    );
    this.speech.useLocalTranscription(
      (audio, signal, clip) =>
        transcribe(audio, this.request, signal, this.language, this.tr, clip),
      this.partial && ((text) => this.partial(text)),
      (text) => {
        const step = this.shortcuts.peek(text, this.language);
        return (
          (!step || navigation(step)) &&
          complete(text, this.shortcuts, this.language)
        );
      },
    );
    this.ready = this.start();
    this.ready.catch((e) => this.fail(e.message));
  }

  async start() {
    const tool = desktopTool(this);
    if (!this.mcp) {
      this.mcp = new DesktopMcpServer({
        tool,
        onDesktopCall: (args) => this.handleDesktopCall(args),
      });
    } else if (!this.mcp.onDesktopCall) {
      this.mcp.onDesktopCall = (args) => this.handleDesktopCall(args);
    }
    const mcp = this.mcp;
    const mcpConfig = await mcp.start();
    if (this.closed || this.mcp !== mcp) {
      mcp.close();
      return;
    }
    const account = this.account == null ? "" : this.account;
    if (!validAntigravityAccount(account)) {
      throw Error("That setting couldn’t be changed.");
    }
    const server = new this.Transport({
      isolate: true,
      mcpConfig,
      systemPrompt: baseSystemPrompt,
      ...(account ? { appDataDir: account } : {}),
    });
    this.server = server;
    server.onError = (message) => {
      if (this.server === server) this.fail(message);
    };
    server.onPermission = (msg) => {
      if (this.server === server) this.handlePermission(msg);
    };
    server.onEvent = (msg) => {
      if (this.server !== server) return;
      const g = this.generation;
      Promise.resolve()
        .then(() => {
          if (this.server === server) this.receive(msg);
        })
        .catch((e) => {
          if (this.server === server && this.generation === g)
            this.fail(e.message);
        });
    };
    await server.open();
    if (this.closed || this.server !== server) return;
    if (server.outdated) throw Error(needsNewer);

    const session = await server.request("session/new", {
      cwd: server.tmpDir || tmpdir(),
      mcpServers: mcpConfig
        ? [
            {
              type: "http",
              name: "opensky_desktop",
              url: mcpConfig.url,
              headers: mcpConfig.headers,
            },
          ]
        : [],
      _meta: {
        antigravity: {
          eagerMcpServers: ["opensky_desktop"],
          ...(this.preferences
            ? { systemPrompt: { append: this.preferences } }
            : {}),
        },
      },
    });
    if (this.closed || this.server !== server) return;
    this.sessionId = session?.sessionId;
    if (!this.sessionId) throw Error("Antigravity request failed.");

    const models = antigravityModels(session);
    this.availableModels = models;
    const configured = this.model
      ? models.find((m) => m.id === this.model)
      : models[0];
    if (!configured)
      throw Error("Select an available Antigravity model in Settings.");
    this.configuredModel = configured.id;
    const overrideModel = this.runtimeOverride?.model
      ? models.find((m) => m.id === this.runtimeOverride.model)
      : null;
    const model = overrideModel || configured;

    let configOptions = Array.isArray(session.configOptions)
      ? session.configOptions
      : [];
    const modelReply = await server
      .request("session/set_config_option", {
        sessionId: this.sessionId,
        configId: "model",
        value: model.id,
      })
      .catch(() => {
        if (this.closed || this.server !== server) return null;
        return server.request("session/set_model", {
          sessionId: this.sessionId,
          modelId: model.id,
        });
      });
    if (this.closed || this.server !== server) return;
    this.activeModel = model.id;
    if (Array.isArray(modelReply?.configOptions))
      configOptions = modelReply.configOptions;

    configOptions = await this.applyThoughtLevel(
      server,
      this.effectiveEffort(),
      configOptions,
    );
    if (this.closed || this.server !== server) return;

    const modeOption = configOptions.find((item) => item?.id === "mode");
    const currentMode =
      modeOption?.currentValue ?? session.modes?.currentModeId;
    if (currentMode && currentMode !== "default") {
      let modeReply;
      let modeOptionFailed = false;
      try {
        modeReply = await server.request("session/set_config_option", {
          sessionId: this.sessionId,
          configId: "mode",
          value: "default",
        });
      } catch {
        modeOptionFailed = true;
      }
      if (this.closed || this.server !== server) return;
      if (modeOptionFailed) {
        try {
          modeReply = await server.request("session/set_mode", {
            sessionId: this.sessionId,
            modeId: "default",
          });
        } catch {
          if (this.closed || this.server !== server) return;
          throw Error("Antigravity request failed.");
        }
        if (this.closed || this.server !== server) return;
      }
      if (Array.isArray(modeReply?.configOptions)) {
        configOptions = modeReply.configOptions;
        const updatedMode = configOptions.find((item) => item?.id === "mode");
        if (updatedMode && updatedMode.currentValue !== "default") {
          throw Error("Antigravity request failed.");
        }
      } else if (
        modeReply?.currentModeId &&
        modeReply.currentModeId !== "default"
      ) {
        throw Error("Antigravity request failed.");
      }
    }

    this.configOptions = configOptions;
    this.pendingConfigSync = false;
    this.selected?.(configured.id, models);
  }

  effectiveModel() {
    const override = this.runtimeOverride?.model;
    if (
      override &&
      (this.availableModels.length === 0 ||
        this.availableModels.some((m) => m.id === override))
    ) {
      return override;
    }
    return (
      this.configuredModel || this.model || this.availableModels[0]?.id || ""
    );
  }

  effectiveEffort() {
    if (validAntigravityEffort(this.runtimeOverride?.effort)) {
      return this.runtimeOverride.effort;
    }
    return validAntigravityEffort(this.effort)
      ? this.effort
      : defaultAntigravityEffort;
  }

  async applyThoughtLevel(server, requested, configOptions) {
    const thoughtOption = configOptions.find(
      (item) => item?.id === "thought_level",
    );
    if (!thoughtOption) return configOptions;
    const offered = flatConfigOptions(thoughtOption.options)
      .map((o) => o?.value)
      .filter(validAntigravityEffort);
    if (!offered.length) return configOptions;
    const chain =
      effortFallbackChains[requested] ||
      effortFallbackChains[defaultAntigravityEffort];
    const candidates = chain.filter((level) => offered.includes(level));
    for (const level of candidates) {
      try {
        const reply = await server.request("session/set_config_option", {
          sessionId: this.sessionId,
          configId: "thought_level",
          value: level,
        });
        if (this.closed || this.server !== server) return configOptions;
        this.activeEffort = level;
        if (Array.isArray(reply?.configOptions)) return reply.configOptions;
        return configOptions;
      } catch {
        if (this.closed || this.server !== server) return configOptions;
      }
    }
    return configOptions;
  }

  async syncRuntimeConfig(overrideTarget = null) {
    const run = async () => {
      if (
        this.closed ||
        !this.server ||
        this.server.closed ||
        !this.sessionId
      ) {
        return {
          model: this.activeModel || this.effectiveModel(),
          effort: this.activeEffort || this.effectiveEffort(),
          readOnly: Boolean(this.runtimeOverride?.readOnly),
        };
      }
      const server = this.server;
      const sessionId = this.sessionId;
      const desiredModel = overrideTarget?.model || this.effectiveModel();
      const targetModel =
        desiredModel &&
        (!this.availableModels.length ||
          this.availableModels.some((m) => m.id === desiredModel))
          ? desiredModel
          : this.activeModel || this.configuredModel;
      const desiredEffort = validAntigravityEffort(overrideTarget?.effort)
        ? overrideTarget.effort
        : this.effectiveEffort();

      let configOptions = Array.isArray(this.configOptions)
        ? this.configOptions
        : [];
      let modelChanged = false;
      if (targetModel && targetModel !== this.activeModel) {
        const modelReply = await server
          .request("session/set_config_option", {
            sessionId,
            configId: "model",
            value: targetModel,
          })
          .catch(() => {
            if (this.closed || this.server !== server) return null;
            return server.request("session/set_model", {
              sessionId,
              modelId: targetModel,
            });
          });
        if (this.closed || this.server !== server) return null;
        this.activeModel = targetModel;
        modelChanged = true;
        if (Array.isArray(modelReply?.configOptions)) {
          configOptions = modelReply.configOptions;
        }
      }
      if (modelChanged || desiredEffort !== this.activeEffort) {
        configOptions = await this.applyThoughtLevel(
          server,
          desiredEffort,
          configOptions,
        );
        if (this.closed || this.server !== server) return null;
      }
      this.configOptions = configOptions;
      if (!overrideTarget) this.pendingConfigSync = false;
      return {
        model: this.activeModel,
        effort: this.activeEffort,
        readOnly: Boolean(this.runtimeOverride?.readOnly),
      };
    };
    const next = (this.configQueue || Promise.resolve()).then(run, run);
    this.configQueue = next.catch(() => {});
    return next;
  }

  scheduleDeferredConfigSync() {
    const inflight = this.inflightPrompt;
    if (!inflight || this.deferredSyncPromise === inflight) return;
    this.deferredSyncPromise = inflight;
    inflight.finally(() => {
      if (this.deferredSyncPromise === inflight)
        this.deferredSyncPromise = null;
      queueMicrotask(() => {
        if (
          this.pendingConfigSync &&
          !this.closed &&
          !this.inflightPrompt &&
          !this.current &&
          this.activeAskGen === null
        ) {
          this.syncRuntimeConfig().catch(() => {});
        }
      });
    });
  }

  async setRuntimeOverride({
    model,
    effort,
    extraInstructions,
    readOnly,
  } = {}) {
    if (this.closed) return null;
    const next = {};
    if (typeof model === "string" && validModel("antigravity", model)) {
      next.model = model;
    }
    if (validAntigravityEffort(effort)) {
      next.effort = effort;
    }
    if (typeof extraInstructions === "string") {
      next.extraInstructions = extraInstructions;
    }
    if (typeof readOnly === "boolean") {
      next.readOnly = readOnly;
    }
    this.runtimeOverride = next;
    this.pendingConfigSync = true;
    await this.ready.catch(() => {});
    if (this.closed) return null;
    if (this.inflightPrompt || this.current || this.activeAskGen !== null) {
      this.scheduleDeferredConfigSync();
      return {
        model: this.activeModel || this.effectiveModel(),
        effort: this.activeEffort || this.effectiveEffort(),
        readOnly: Boolean(this.runtimeOverride?.readOnly),
        deferred: true,
      };
    }
    return this.syncRuntimeConfig();
  }

  async clearRuntimeOverride() {
    this.runtimeOverride = null;
    if (this.closed) return null;
    this.pendingConfigSync = true;
    await this.ready.catch(() => {});
    if (this.closed) return null;
    if (this.inflightPrompt || this.current || this.activeAskGen !== null) {
      this.scheduleDeferredConfigSync();
      return {
        model: this.activeModel || this.effectiveModel(),
        effort: this.activeEffort || this.effectiveEffort(),
        readOnly: false,
        deferred: true,
      };
    }
    return this.syncRuntimeConfig();
  }

  handlePermission(msg) {
    if (this.closed || !this.server) return;
    this.pendingPermissions.add(msg.id);
    const params = msg?.params || {};
    const options = Array.isArray(params.options) ? params.options : [];
    const allowed =
      !this.closed &&
      !!this.server &&
      !!this.sessionId &&
      params.sessionId === this.sessionId &&
      !!this.current &&
      !this.current.fatal &&
      !this.current.cancelled &&
      !this.current.readOnly &&
      !this.runtimeOverride?.readOnly &&
      params.toolCall?.name === "mcp_opensky_desktop_desktop";
    let result;
    if (allowed) {
      const allow = options.find((o) => o?.kind === "allow_once");
      result = allow?.optionId
        ? { outcome: { outcome: "selected", optionId: allow.optionId } }
        : rejectPermissionResult(params);
    } else {
      result = rejectPermissionResult(params);
    }
    this.pendingPermissions.delete(msg.id);
    this.server.reply(msg.id, result);
  }

  cancelPendingPermissions() {
    for (const id of this.pendingPermissions) {
      this.server?.reply(id, { outcome: { outcome: "cancelled" } });
    }
    this.pendingPermissions.clear();
  }

  abortActive(active, error) {
    active.fatal ??= error;
    if (this.sessionId && this.server && !this.server.closed) {
      this.server.notify("session/cancel", { sessionId: this.sessionId });
    }
    setImmediate(() => {
      if (this.current === active || active.fatal === error)
        active.failTurn(error);
    });
  }

  async handleDesktopCall(args) {
    const active = this.current;
    if (!active || this.closed || active.cancelled) {
      return {
        content: [{ type: "text", text: "Turn is no longer active." }],
        isError: true,
      };
    }
    if (active.fatal) {
      return {
        content: [{ type: "text", text: active.fatal.message }],
        isError: true,
      };
    }
    if (active.readOnly || this.runtimeOverride?.readOnly) {
      return {
        content: [{ type: "text", text: "Read only. No input sent." }],
        isError: true,
      };
    }
    if (++active.rounds > maxRounds) {
      const error = Error(longPause);
      this.abortActive(active, error);
      return {
        content: [{ type: "text", text: error.message }],
        isError: true,
      };
    }
    if (active.pending) {
      return {
        content: [{ type: "text", text: oneAtATime }],
        isError: true,
      };
    }
    const steps = args?.steps;
    active.pending = true;
    let next;
    try {
      next = active.view.resolve(steps);
      active.replanned = null;
    } catch (error) {
      const fix = !active.replanned && correction(steps, error, active);
      if (fix) {
        active.replanned = { round: active.rounds, error };
        active.reply = "";
        active.pending = false;
        return {
          content: [
            {
              type: "text",
              text:
                "Nothing ran in this call. Do not repeat earlier actions. " +
                fix,
            },
          ],
          isError: true,
        };
      }
      if (!active.replanned || !active.view.leave(error)) {
        active.pending = false;
        this.abortActive(active, error);
        return {
          content: [{ type: "text", text: error.message }],
          isError: true,
        };
      }
      active.replanned = null;
      next = {};
    }
    let result, box;
    try {
      box = next.box;
      result = next.steps
        ? await active.view.act(next.steps)
        : box
          ? "Read only. No input sent."
          : "Nothing ran.";
    } catch (error) {
      active.pending = false;
      if (this.current !== active || this.closed || active.cancelled) {
        return {
          content: [{ type: "text", text: "Cancelled" }],
          isError: true,
        };
      }
      this.abortActive(active, error);
      return {
        content: [{ type: "text", text: error.message }],
        isError: true,
      };
    }
    if (
      this.current !== active ||
      this.closed ||
      active.cancelled ||
      active.fatal
    ) {
      active.pending = false;
      return {
        content: [{ type: "text", text: active.fatal?.message || "Cancelled" }],
        isError: true,
      };
    }
    this.arm?.();
    let shot;
    try {
      shot = await active.view.read(
        () =>
          this.current === active &&
          !this.closed &&
          !active.cancelled &&
          !active.fatal,
        box,
      );
    } catch (error) {
      active.pending = false;
      if (this.current !== active || this.closed || active.cancelled) {
        return {
          content: [{ type: "text", text: "Cancelled" }],
          isError: true,
        };
      }
      this.abortActive(active, error);
      return {
        content: [{ type: "text", text: error.message }],
        isError: true,
      };
    }
    if (
      this.current !== active ||
      this.closed ||
      active.cancelled ||
      active.fatal ||
      !shot
    ) {
      active.pending = false;
      return {
        content: [{ type: "text", text: active.fatal?.message || "Cancelled" }],
        isError: true,
      };
    }
    const { image: imageUrl, hint, prompt } = shot;
    const hash = frameHash(imageUrl);
    const unchanged = !prompt && hash && hash === active.lastFrame;
    const repeatForWait =
      unchanged &&
      active.frameChanged &&
      Array.isArray(steps) &&
      steps.length > 0 &&
      steps.every((step) => step?.action === "wait");
    const content = [
      {
        type: "text",
        text: [
          result || "Executed",
          prompt,
          repeatForWait &&
            "The screen stayed the same while waiting. Use the attached image.",
          unchanged &&
            !repeatForWait &&
            "Fresh screenshot is unchanged. Refer to the last image in this turn.",
          hint,
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ];
    if (!unchanged || repeatForWait) {
      const image = imageBlock(imageUrl);
      if (image) content.push(image);
    }
    active.pending = false;
    active.frameChanged = Boolean(hash && active.lastFrame && !unchanged);
    active.lastFrame = hash;
    this.status("Checking…");
    return { content };
  }

  receive(msg) {
    if (msg?.method !== "session/update") return;
    const active = this.current;
    const params = msg.params;
    if (
      !active ||
      active.cancelled ||
      active.fatal ||
      params?.sessionId !== this.sessionId
    )
      return;
    const update = params.update;
    if (
      update?.sessionUpdate === "agent_message_chunk" &&
      update.content?.type === "text" &&
      typeof update.content.text === "string"
    ) {
      active.reply += update.content.text;
      if (!active.silent) this.status(active.reply);
    }
  }

  wakeDrainWaiters() {
    for (const wake of this.drainWaiters) wake();
    this.drainWaiters.clear();
  }

  async drainInflight(g) {
    const inflight = this.inflightPrompt;
    if (!inflight) return true;
    const timeoutMs =
      typeof this.cancelDrainMs === "number" && this.cancelDrainMs >= 0
        ? this.cancelDrainMs
        : 2500;
    let timer;
    const cancelWait = Promise.withResolvers();
    const wake = () => cancelWait.resolve("cancelled");
    this.drainWaiters.add(wake);
    try {
      const state = await Promise.race([
        inflight.then(() => "drained"),
        cancelWait.promise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("timeout"), timeoutMs);
          timer.unref?.();
        }),
      ]);
      if (state === "cancelled" || this.closed || g !== this.generation)
        return true;
      return state === "drained" || !this.inflightPrompt;
    } finally {
      clearTimeout(timer);
      this.drainWaiters.delete(wake);
    }
  }

  async resetSession() {
    if (this.closed) return;
    this.cancelPendingPermissions();
    const oldMcp = this.mcp;
    const oldServer = this.server;
    const oldSessionId = this.sessionId;
    this.mcp = null;
    this.server = null;
    this.sessionId = null;
    this.inflightPrompt = null;
    oldMcp?.close();
    if (oldServer) {
      oldServer.onError = null;
      oldServer.onPermission = null;
      oldServer.onEvent = null;
      if (oldSessionId && !oldServer.closed) {
        oldServer.notify("session/cancel", { sessionId: oldSessionId });
        oldServer
          .request("session/close", { sessionId: oldSessionId }, 500)
          .catch(() => {});
      }
      oldServer.close();
    }
    this.ready = this.start();
    await this.ready;
  }

  async voiceReady() {
    await this.ready;
    return ready("whisper", this.request);
  }

  audio(bytes) {
    if (this.closed) return;
    this.speech.push(bytes);
  }

  async ask(text, audio, pending) {
    if (this.closed) return;
    if (this.current || this.activeAskGen !== null) this.interrupt();
    const g = this.generation;
    this.activeAskGen = g;
    try {
      const turnController = audio
        ? (pending?.controller ?? new AbortController())
        : null;
      if (turnController) this.voiceTurn = turnController;
      if (!this.sessionId) this.status("Connecting to Antigravity…");
      await this.ready;
      if (this.closed || g !== this.generation) return;
      this.arm?.();
      if (turnController) {
        this.status("Transcribing locally…");
        text = await this.speech.transcript(
          audio,
          turnController.signal,
          pending,
        );
        if (this.closed || g !== this.generation) return;
        this.voiceTurn = null;
        if (!text) return noTranscript(this, pending);
        this.partial?.(text);
        const workflow = this.workflow?.(text);
        if (workflow) {
          const result = await workflow;
          if (!this.closed && g === this.generation) this.done(result);
          return;
        }
        const step = this.shortcuts.match(text, this.language);
        const numbered = this.numbers?.(text);
        if (numbered) {
          const result = await numbered;
          if (!this.closed && g === this.generation) this.done(result);
          return;
        }
        if (navigation(step) || step?.action === "copy_region") {
          const result = await this.act(validate([step]), true);
          if (this.closed || g !== this.generation) return;
          this.shortcuts.completed(step);
          return this.done(result || "Done · " + text);
        }
        if (this.point && (await this.point(text))) {
          if (!this.closed && g === this.generation) this.done("Marked");
          return;
        }
        if (this.closed || g !== this.generation) return;
        audio = null;
      }
      this.status("Looking…");
      const view = new View(this);
      const shot = await view.read(() => !this.closed && g === this.generation);
      if (this.closed || g !== this.generation || !shot) return;
      const { image: url, hint } = shot;
      const image = imageBlock(url);
      if (!image) throw Error("Missing screen image.");
      this.status("Thinking…");

      if (this.inflightPrompt) {
        const drained = await this.drainInflight(g);
        if (this.closed || g !== this.generation) return;
        if (!drained) {
          await this.resetSession();
          if (this.closed || g !== this.generation) return;
        }
      }
      await this.configQueue;
      if (this.closed || g !== this.generation) return;
      if (
        this.pendingConfigSync ||
        this.activeModel !== this.effectiveModel() ||
        this.activeEffort !== this.effectiveEffort()
      ) {
        await this.syncRuntimeConfig();
        if (this.closed || g !== this.generation) return;
      }

      let dynamicContext = "";
      if (typeof this.contextProvider === "function") {
        try {
          const provided = await this.contextProvider({
            text,
            hint,
            model: this.activeModel,
            effort: this.activeEffort,
          });
          if (typeof provided === "string") dynamicContext = provided.trim();
        } catch {
          // Dynamic context is advisory; never fail a user turn on provider error.
        }
        if (this.closed || g !== this.generation) return;
      }

      const settled = Promise.withResolvers();
      const active = {
        reply: "",
        rounds: 0,
        view,
        lastFrame: frameHash(url),
        frameChanged: false,
        pending: false,
        replanned: null,
        fatal: null,
        cancelled: false,
        readOnly: Boolean(this.runtimeOverride?.readOnly),
        silent: false,
        failTurn: (error) => {
          active.fatal ??= error;
          settled.resolve({ ok: false, error });
        },
        cancelTurn: () => {
          active.cancelled = true;
          settled.resolve({ cancelled: true });
        },
      };
      this.current = active;
      const overrideInstructions =
        typeof this.runtimeOverride?.extraInstructions === "string"
          ? this.runtimeOverride.extraInstructions.trim()
          : "";
      const promptText = [overrideInstructions, dynamicContext, hint, text]
        .filter(Boolean)
        .join("\n");
      const prompt = [
        image,
        ...(promptText ? [{ type: "text", text: promptText }] : []),
      ];
      const promptWork = this.server.request(
        "session/prompt",
        { sessionId: this.sessionId, prompt },
        180000,
      );
      const inflight = promptWork.then(
        () => {
          if (this.inflightPrompt === inflight) this.inflightPrompt = null;
        },
        () => {
          if (this.inflightPrompt === inflight) this.inflightPrompt = null;
        },
      );
      this.inflightPrompt = inflight;
      const outcome = await Promise.race([
        promptWork.then(
          (res) => ({ ok: true, res }),
          (error) => ({ ok: false, error }),
        ),
        settled.promise,
      ]);
      promptWork.catch(() => {});
      if (this.current === active) this.current = null;
      if (this.closed || g !== this.generation) return;
      if (active.fatal) throw active.fatal;
      if (outcome.cancelled || active.cancelled) return;
      if (!outcome.ok) throw outcome.error;
      if (active.pending)
        throw Error("Antigravity ended the turn during an action.");
      const stopReason = outcome.res?.stopReason;
      if (stopReason === "cancelled") {
        if (active.cancelled || g !== this.generation) return;
        throw Error("Antigravity request failed.");
      }
      if (stopReason === "refusal") {
        throw Error(
          "Antigravity refused the request. It may not be available in your location or on your account.",
        );
      }
      if (stopReason !== "end_turn") {
        throw Error("Antigravity request failed.");
      }
      Server.setSignInLost(this.account, false);
      if (active.replanned?.round === active.rounds && !active.reply.trim())
        throw active.replanned.error;
      this.done(active.reply.trim() || "Done");
    } finally {
      if (this.activeAskGen === g) this.activeAskGen = null;
      if (
        this.pendingConfigSync &&
        !this.closed &&
        !this.inflightPrompt &&
        !this.current &&
        this.activeAskGen === null
      ) {
        this.syncRuntimeConfig().catch(() => {});
      }
    }
  }

  async coachLook({ prompt, image, signal } = {}) {
    if (this.closed || signal?.aborted) return "";
    if (this.current || this.activeAskGen !== null || this.inflightPrompt) {
      return "";
    }
    await this.ready;
    if (
      this.closed ||
      signal?.aborted ||
      this.current ||
      this.activeAskGen !== null ||
      this.inflightPrompt
    ) {
      return "";
    }
    const imageUrl =
      typeof image === "string"
        ? image
        : typeof this.frame === "function"
          ? await this.frame()
          : null;
    if (this.closed || signal?.aborted) return "";
    const img = imageBlock(imageUrl);
    if (!img) throw Error("Missing screen image.");
    if (this.current || this.activeAskGen !== null || this.inflightPrompt) {
      return "";
    }

    const g = this.generation;
    const settled = Promise.withResolvers();
    const active = {
      reply: "",
      rounds: 0,
      view: null,
      lastFrame: null,
      frameChanged: false,
      pending: false,
      replanned: null,
      fatal: null,
      cancelled: false,
      readOnly: true,
      silent: true,
      failTurn: (error) => {
        active.fatal ??= error;
        settled.resolve({ ok: false, error });
      },
      cancelTurn: () => {
        active.cancelled = true;
        settled.resolve({ cancelled: true });
      },
    };
    this.current = active;
    let onAbort;
    let switchedForCoach = false;
    try {
      if (signal) {
        onAbort = () => {
          active.cancelTurn();
          if (this.sessionId && this.server && !this.server.closed) {
            this.server.notify("session/cancel", { sessionId: this.sessionId });
          }
        };
        if (signal.aborted) {
          onAbort();
          return "";
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      const coachModel = this.availableModels.some(
        (m) => m.id === "gemini-helium",
      )
        ? "gemini-helium"
        : this.activeModel || this.effectiveModel();
      if (this.activeModel !== coachModel || this.activeEffort !== "low") {
        switchedForCoach = true;
        await this.syncRuntimeConfig({ model: coachModel, effort: "low" });
        if (
          this.closed ||
          g !== this.generation ||
          active.cancelled ||
          signal?.aborted
        ) {
          return "";
        }
      }

      const promptText = typeof prompt === "string" ? prompt.trim() : "";
      const blocks = [
        img,
        ...(promptText ? [{ type: "text", text: promptText }] : []),
      ];
      const promptWork = this.server.request(
        "session/prompt",
        { sessionId: this.sessionId, prompt: blocks },
        60000,
      );
      const inflight = promptWork.then(
        () => {
          if (this.inflightPrompt === inflight) this.inflightPrompt = null;
        },
        () => {
          if (this.inflightPrompt === inflight) this.inflightPrompt = null;
        },
      );
      this.inflightPrompt = inflight;
      const outcome = await Promise.race([
        promptWork.then(
          (res) => ({ ok: true, res }),
          (error) => ({ ok: false, error }),
        ),
        settled.promise,
      ]);
      promptWork.catch(() => {});
      if (
        this.closed ||
        g !== this.generation ||
        outcome.cancelled ||
        active.cancelled ||
        signal?.aborted
      ) {
        return "";
      }
      if (active.fatal) throw active.fatal;
      if (!outcome.ok) throw outcome.error;
      const stopReason = outcome.res?.stopReason;
      if (stopReason === "cancelled") return "";
      if (stopReason === "refusal") {
        throw Error(
          "Antigravity refused the request. It may not be available in your location or on your account.",
        );
      }
      if (stopReason !== "end_turn") {
        throw Error("Antigravity request failed.");
      }
      Server.setSignInLost(this.account, false);
      return active.reply.trim();
    } finally {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      if (this.current === active) this.current = null;
      const needsRestore =
        (switchedForCoach || this.pendingConfigSync) &&
        (this.activeModel !== this.effectiveModel() ||
          this.activeEffort !== this.effectiveEffort());
      if (
        needsRestore &&
        !this.closed &&
        !this.inflightPrompt &&
        !this.current &&
        this.activeAskGen === null
      ) {
        await this.syncRuntimeConfig().catch(() => {});
      } else if (needsRestore && !this.closed) {
        this.pendingConfigSync = true;
        this.scheduleDeferredConfigSync();
      }
    }
  }

  interrupt() {
    this.generation++;
    this.activeAskGen = null;
    this.voiceTurn?.abort();
    this.voiceTurn = null;
    this.speech.reset();
    const hadCurrent = !!this.current;
    this.current?.cancelTurn();
    this.current = null;
    this.wakeDrainWaiters();
    if (this.sessionId && this.server && !this.server.closed) {
      this.server.notify("session/cancel", { sessionId: this.sessionId });
    }
    this.cancelPendingPermissions();
    if (hadCurrent || this.cancel) this.cancel?.();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.activeAskGen = null;
    this.voiceTurn?.abort();
    this.voiceTurn = null;
    this.speech.reset();
    this.current?.cancelTurn();
    this.current = null;
    this.wakeDrainWaiters();
    this.mcp?.close();
    this.cancelPendingPermissions();
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.inflightPrompt = null;
    if (this.server) {
      this.server.onError = null;
      this.server.onPermission = null;
      this.server.onEvent = null;
    }
    if (sessionId && this.server && !this.server.closed) {
      this.server.request("session/close", { sessionId }, 2000).catch(() => {});
    }
    this.server?.close();
  }

  fail(message) {
    if (!this.closed) {
      this.close();
      this.error(message);
    }
  }
}

module.exports = {
  Antigravity,
  Server,
  DesktopMcpServer,
  command,
  inspect,
  tooOld,
  discoverAccounts,
  createAccountId,
};
