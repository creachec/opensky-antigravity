const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { wrapExtendScript, normalizeAdobeApp } = require("./security");
const { detectAdobeApps } = require("./detector");

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const VALID_HOSTS = new Set(["AEFT", "PPRO"]);
const VALID_MODES = new Set(["panel", "headless"]);
const PREMIERE_NOT_CONNECTED_MSG =
  "Premiere Pro bridge is not connected. Open Window > Extensions > Opensky Studio Bridge in Premiere Pro (or install the bridge in Opensky Settings).";

function defaultDiscoveryFile({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const pathLib = platform === "win32" ? path.win32 : path.posix;
  if (platform === "win32") {
    const localAppData =
      env?.LOCALAPPDATA ||
      env?.LocalAppData ||
      pathLib.join(home, "AppData", "Local");
    return pathLib.join(localAppData, "Opensky", "adobe-bridge.json");
  }
  if (platform === "darwin") {
    return pathLib.join(
      home,
      "Library",
      "Application Support",
      "Opensky",
      "adobe-bridge.json",
    );
  }
  const base = env?.XDG_RUNTIME_DIR || pathLib.join(home, ".config");
  return pathLib.join(base, "opensky", "adobe-bridge.json");
}

function createAbortError(message = "Adobe bridge operation aborted.") {
  const err = new Error(message);
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

function appToHost(app) {
  const normalized = normalizeAdobeApp(app);
  if (normalized === "aftereffects") return "AEFT";
  if (normalized === "premiere") return "PPRO";
  throw new Error(
    'Unsupported Adobe application: "' +
      String(app || "") +
      '". Expected "aftereffects" or "premiere".',
  );
}

function sendJson(res, statusCode, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendEmpty(res, statusCode) {
  if (res.writableEnded) return;
  res.writeHead(statusCode, { "Cache-Control": "no-store" });
  res.end();
}

function isLoopbackAddress(addr) {
  return addr === "127.0.0.1" || addr === "::ffff:127.0.0.1";
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        resolve({ tooLarge: true, data: null });
        return;
      }
      chunks.push(chunk);
    });
    req.once("end", () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        resolve({ tooLarge: false, data: {} });
        return;
      }
      try {
        resolve({ tooLarge: false, data: JSON.parse(raw) });
      } catch {
        resolve({ tooLarge: false, parseError: true, data: null });
      }
    });
    req.once("error", reject);
  });
}

function buildCliInspectScript(scope) {
  const safeScope = String(scope || "summary").replace(/[^a-zA-Z0-9_-]/g, "");
  return [
    'var scope = "' + safeScope + '";',
    "var proj = app.project;",
    "if (!proj) {",
    '  return { app: "aftereffects", projectOpen: false };',
    "}",
    "var active = proj.activeItem;",
    "var hasComp = active && active instanceof CompItem;",
    "var compInfo = null;",
    "var selectedLayers = [];",
    "var layers = [];",
    "var i, j, lyr, fx, fxNames;",
    "if (hasComp) {",
    "  compInfo = {",
    "    name: active.name,",
    "    width: active.width,",
    "    height: active.height,",
    "    frameRate: active.frameRate,",
    "    duration: active.duration,",
    "    time: active.time,",
    "    numLayers: active.numLayers,",
    "    workAreaStart: active.workAreaStart,",
    "    workAreaDuration: active.workAreaDuration",
    "  };",
    "  var sel = active.selectedLayers || [];",
    "  for (i = 0; i < sel.length && i < 100; i++) {",
    "    lyr = sel[i];",
    "    selectedLayers.push({",
    "      index: lyr.index,",
    "      name: lyr.name,",
    "      enabled: lyr.enabled,",
    "      solo: lyr.solo,",
    "      locked: lyr.locked,",
    "      inPoint: lyr.inPoint,",
    "      outPoint: lyr.outPoint",
    "    });",
    "  }",
    '  if (scope === "layers" || scope === "all") {',
    "    for (i = 1; i <= active.numLayers && i <= 100; i++) {",
    "      lyr = active.layer(i);",
    "      fxNames = [];",
    '      fx = lyr.property("ADBE Effect Parade");',
    "      if (fx) {",
    "        for (j = 1; j <= fx.numProperties && j <= 30; j++) {",
    "          fxNames.push(fx.property(j).name);",
    "        }",
    "      }",
    "      layers.push({",
    "        index: lyr.index,",
    "        name: lyr.name,",
    "        enabled: lyr.enabled,",
    "        solo: lyr.solo,",
    "        locked: lyr.locked,",
    "        selected: lyr.selected,",
    "        inPoint: lyr.inPoint,",
    "        outPoint: lyr.outPoint,",
    "        parentIndex: lyr.parent ? lyr.parent.index : null,",
    "        effects: fxNames",
    "      });",
    "    }",
    "  }",
    "}",
    "var items = [];",
    'if (scope === "project" || scope === "all") {',
    "  var item;",
    "  for (i = 1; i <= proj.numItems && i <= 100; i++) {",
    "    item = proj.item(i);",
    "    items.push({",
    "      id: item.id,",
    "      name: item.name,",
    "      typeName: item.typeName,",
    '      width: typeof item.width === "number" ? item.width : null,',
    '      height: typeof item.height === "number" ? item.height : null,',
    '      duration: typeof item.duration === "number" ? item.duration : null',
    "    });",
    "  }",
    "}",
    "var renderQueue = [];",
    'if ((scope === "renderQueue" || scope === "all") && proj.renderQueue) {',
    "  var rqItem;",
    "  for (i = 1; i <= proj.renderQueue.numItems && i <= 50; i++) {",
    "    rqItem = proj.renderQueue.item(i);",
    "    renderQueue.push({",
    "      index: i,",
    "      compName: rqItem.comp ? rqItem.comp.name : null,",
    "      status: String(rqItem.status),",
    "      numOutputModules: rqItem.numOutputModules",
    "    });",
    "  }",
    "}",
    "return {",
    '  app: "aftereffects",',
    "  projectOpen: true,",
    "  projectFile: proj.file ? proj.file.fsName : null,",
    "  numItems: proj.numItems,",
    "  bitsPerChannel: proj.bitsPerChannel,",
    "  activeComp: compInfo,",
    "  selectedLayers: selectedLayers,",
    "  layers: layers,",
    "  items: items,",
    "  renderQueue: renderQueue",
    "};",
  ].join("\n");
}

function writeDiscoveryFileAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile =
    filePath +
    "." +
    process.pid +
    "." +
    randomBytes(4).toString("hex") +
    ".tmp";
  const body = JSON.stringify(payload, null, 2);
  fs.writeFileSync(tmpFile, body, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {
    // Windows does not enforce POSIX chmod bits.
  }
  fs.renameSync(tmpFile, filePath);
}

function removeDiscoveryFileIfOwned(filePath, expectedPid = process.pid) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid === expectedPid) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

class AdobeBridgeServer {
  #expectedAuth = null;

  constructor({
    discoveryFile,
    pollTimeoutMs = 15000,
    jobTimeoutMs = 25000,
    clientTtlMs = 45000,
    spawn = childProcess.spawn,
    detect,
    platform = process.platform,
    env = process.env,
    home = os.homedir(),
  } = {}) {
    this.discoveryFile =
      discoveryFile || defaultDiscoveryFile({ platform, env, home });
    this.pollTimeoutMs = pollTimeoutMs;
    this.jobTimeoutMs = jobTimeoutMs;
    this.clientTtlMs = clientTtlMs;
    this.spawn = spawn;
    this.detect =
      typeof detect === "function"
        ? detect
        : () => detectAdobeApps({ platform, env, home });
    this.platform = platform;
    this.env = env;
    this.home = home;

    this.server = null;
    this.port = null;
    this.token = null;
    this.startedAt = null;
    this.clients = new Map();
    this.queues = { AEFT: [], PPRO: [] };
    this.inFlight = new Map();
  }

  isRunning() {
    return Boolean(this.server && this.server.listening);
  }

  #authorized(req) {
    if (!this.#expectedAuth) return false;
    const header = req.headers.authorization;
    if (typeof header !== "string") return false;
    const actual = Buffer.from(header, "utf8");
    if (actual.length !== this.#expectedAuth.length) return false;
    return timingSafeEqual(actual, this.#expectedAuth);
  }

  async start() {
    if (this.server) {
      return { port: this.port, discoveryFile: this.discoveryFile };
    }
    this.token = randomBytes(32).toString("hex");
    this.#expectedAuth = Buffer.from("Bearer " + this.token, "utf8");
    this.startedAt = new Date().toISOString();

    const server = http.createServer((req, res) => {
      this.#handleRequest(req, res).catch(() => {
        if (!res.writableEnded) {
          sendJson(res, 500, { error: "Internal server error" });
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

    const address = server.address();
    this.server = server;
    this.port = address.port;

    try {
      writeDiscoveryFileAtomic(this.discoveryFile, {
        version: 1,
        host: "127.0.0.1",
        port: this.port,
        token: this.token,
        pid: process.pid,
        startedAt: this.startedAt,
      });
    } catch (err) {
      await this.stop();
      throw err;
    }

    return { port: this.port, discoveryFile: this.discoveryFile };
  }

  async stop() {
    for (const client of this.clients.values()) {
      this.#endClientPoll(client, 204);
    }
    this.clients.clear();

    const stopError = new Error("Adobe bridge stopped.");
    for (const host of Object.keys(this.queues)) {
      const queued = this.queues[host].splice(0);
      for (const job of queued) {
        this.#settleJob(job, stopError, null);
      }
    }
    for (const job of Array.from(this.inFlight.values())) {
      this.#settleJob(job, stopError, null);
    }
    this.inFlight.clear();

    const server = this.server;
    this.server = null;
    this.port = null;
    this.token = null;
    this.#expectedAuth = null;

    if (server) {
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      await new Promise((resolve) => {
        server.close(() => resolve());
      });
    }

    removeDiscoveryFileIfOwned(this.discoveryFile, process.pid);
  }

  #endClientPoll(client, statusCode = 204) {
    if (!client || !client.poll) return;
    const poll = client.poll;
    client.poll = null;
    clearTimeout(poll.timer);
    if (!poll.res.writableEnded) {
      sendEmpty(poll.res, statusCode);
    }
  }

  #isPollAlive(client) {
    if (!client || !client.poll) return false;
    const { res } = client.poll;
    if (!res || res.destroyed || res.writableEnded || res.socket?.destroyed) {
      clearTimeout(client.poll.timer);
      client.poll = null;
      return false;
    }
    return true;
  }

  #pruneStaleClients(now = Date.now()) {
    for (const [clientId, client] of this.clients.entries()) {
      if (this.#isPollAlive(client)) continue;
      if (now - client.lastSeen > this.clientTtlMs) {
        this.clients.delete(clientId);
      }
    }
  }

  #pickPreferredClient(host, { requireWaitingPoll = false } = {}) {
    this.#pruneStaleClients();
    let best = null;
    for (const client of this.clients.values()) {
      if (client.host !== host) continue;
      if (requireWaitingPoll && !this.#isPollAlive(client)) continue;
      if (!best) {
        best = client;
        continue;
      }
      if (client.mode === "panel" && best.mode !== "panel") {
        best = client;
        continue;
      }
      if (client.mode === best.mode && client.lastSeen > best.lastSeen) {
        best = client;
      }
    }
    return best;
  }

  connectedSummary() {
    const summarize = (host) => {
      const client = this.#pickPreferredClient(host);
      if (!client) {
        return {
          connected: false,
          mode: null,
          hostVersion: null,
          lastSeen: null,
        };
      }
      return {
        connected: true,
        mode: client.mode,
        hostVersion: client.hostVersion || null,
        lastSeen: client.lastSeen,
      };
    };

    return {
      aftereffects: summarize("AEFT"),
      premiere: summarize("PPRO"),
    };
  }

  #settleJob(job, err, value) {
    if (job.settled) return;
    job.settled = true;
    clearTimeout(job.timer);
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener("abort", job.onAbort);
    }
    this.inFlight.delete(job.id);
    const queue = this.queues[job.host];
    if (queue) {
      const idx = queue.indexOf(job);
      if (idx !== -1) queue.splice(idx, 1);
    }
    if (err) job.reject(err);
    else job.resolve(value);
  }

  #deliverJobToPoll(client, job) {
    if (!this.#isPollAlive(client)) return false;
    const poll = client.poll;
    client.poll = null;
    clearTimeout(poll.timer);
    client.lastSeen = Date.now();
    job.clientId = client.clientId;
    this.inFlight.set(job.id, job);
    sendJson(poll.res, 200, { job: job.wire });
    return true;
  }

  #takeNextQueuedJob(host) {
    const queue = this.queues[host];
    if (!queue) return null;
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next.settled) return next;
    }
    return null;
  }

  #dispatchToCep(host, wirePayload, { signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    return new Promise((resolve, reject) => {
      const jobId = randomBytes(12).toString("hex");
      const job = {
        id: jobId,
        host,
        clientId: null,
        startedAt: Date.now(),
        wire: { id: jobId, jobId, ...wirePayload },
        settled: false,
        resolve,
        reject,
        timer: null,
        signal: signal || null,
        onAbort: null,
      };

      job.timer = setTimeout(() => {
        this.#settleJob(
          job,
          new Error(
            "Adobe bridge request timed out after " + this.jobTimeoutMs + "ms.",
          ),
          null,
        );
      }, this.jobTimeoutMs);

      if (signal) {
        job.onAbort = () => {
          this.#settleJob(job, createAbortError(), null);
        };
        signal.addEventListener("abort", job.onAbort, { once: true });
      }

      let delivered = false;
      while (!delivered) {
        const waitingClient = this.#pickPreferredClient(host, {
          requireWaitingPoll: true,
        });
        if (!waitingClient) break;
        delivered = this.#deliverJobToPoll(waitingClient, job);
      }
      if (!delivered) {
        this.queues[host].push(job);
      }
    });
  }

  async #handleRequest(req, res) {
    if (req.headers.origin !== undefined) {
      sendJson(res, 403, { error: "Origin not allowed" });
      return;
    }
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback only" });
      return;
    }
    if (!this.#authorized(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    if (req.method === "GET" && pathname === "/v1/health") {
      sendJson(res, 200, { ok: true, connected: this.connectedSummary() });
      return;
    }

    if (req.method === "GET" && pathname === "/v1/poll") {
      const clientId = parsedUrl.searchParams.get("clientId");
      const client = clientId ? this.clients.get(clientId) : null;
      if (!client) {
        sendJson(res, 404, { error: "Unknown client" });
        return;
      }
      client.lastSeen = Date.now();
      if (client.poll) {
        this.#endClientPoll(client, 204);
      }
      const queuedJob = this.#takeNextQueuedJob(client.host);
      if (queuedJob) {
        queuedJob.clientId = client.clientId;
        this.inFlight.set(queuedJob.id, queuedJob);
        sendJson(res, 200, { job: queuedJob.wire });
        return;
      }

      const timer = setTimeout(() => {
        if (client.poll && client.poll.res === res) {
          client.poll = null;
          client.lastSeen = Date.now();
          sendEmpty(res, 204);
        }
      }, this.pollTimeoutMs);

      client.poll = { res, timer };
      res.once("close", () => {
        if (!res.writableEnded && client.poll && client.poll.res === res) {
          clearTimeout(client.poll.timer);
          client.poll = null;
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/v1/register") {
      const parsed = await readJsonBody(req);
      if (parsed.tooLarge) {
        sendJson(res, 413, { error: "Payload too large" });
        return;
      }
      if (
        parsed.parseError ||
        !parsed.data ||
        typeof parsed.data !== "object"
      ) {
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }
      const {
        host,
        hostVersion = "",
        mode = "panel",
        extensionVersion = "",
      } = parsed.data;
      if (!VALID_HOSTS.has(host)) {
        sendJson(res, 400, { error: "Unsupported host" });
        return;
      }
      if (!VALID_MODES.has(mode)) {
        sendJson(res, 400, { error: "Unsupported mode" });
        return;
      }
      const clientId = randomBytes(12).toString("hex");
      const now = Date.now();
      this.clients.set(clientId, {
        clientId,
        host,
        hostVersion: String(hostVersion || ""),
        mode,
        extensionVersion: String(extensionVersion || ""),
        registeredAt: now,
        lastSeen: now,
        poll: null,
      });
      sendJson(res, 200, { clientId, pollTimeoutMs: this.pollTimeoutMs });
      return;
    }

    if (req.method === "POST" && pathname === "/v1/result") {
      const parsed = await readJsonBody(req);
      if (parsed.tooLarge) {
        sendJson(res, 413, { error: "Payload too large" });
        return;
      }
      if (
        parsed.parseError ||
        !parsed.data ||
        typeof parsed.data !== "object"
      ) {
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }
      const { clientId, jobId, ok, result, error, line, durationMs } =
        parsed.data;
      const client = clientId ? this.clients.get(clientId) : null;
      if (!client) {
        sendJson(res, 404, { error: "Unknown client" });
        return;
      }
      client.lastSeen = Date.now();
      const job = jobId ? this.inFlight.get(jobId) : null;
      if (!job) {
        sendJson(res, 410, { ok: false, expired: true, error: "Job expired" });
        return;
      }
      if (job.clientId !== clientId) {
        sendJson(res, 403, { error: "Job belongs to another client" });
        return;
      }

      this.#settleJob(job, null, {
        ok: Boolean(ok),
        result: result === undefined ? null : result,
        error: error ? String(error) : null,
        line: typeof line === "number" ? line : null,
        durationMs:
          typeof durationMs === "number"
            ? durationMs
            : Math.max(0, Date.now() - job.startedAt),
        transport: "cep",
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && pathname === "/v1/unregister") {
      const parsed = await readJsonBody(req);
      if (parsed.tooLarge) {
        sendJson(res, 413, { error: "Payload too large" });
        return;
      }
      if (
        parsed.parseError ||
        !parsed.data ||
        typeof parsed.data !== "object"
      ) {
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }
      const { clientId } = parsed.data;
      const client = clientId ? this.clients.get(clientId) : null;
      if (client) {
        this.#endClientPoll(client, 204);
        this.clients.delete(clientId);
        for (const job of Array.from(this.inFlight.values())) {
          if (job.clientId === clientId) {
            this.#settleJob(
              job,
              new Error("Adobe bridge client disconnected."),
              null,
            );
          }
        }
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }

  async runAfterEffectsCli({
    exePath,
    code,
    label = "Opensky Action",
    undoGroup = true,
    signal,
  }) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (!exePath || typeof exePath !== "string") {
      throw new Error("After Effects executable path is unavailable.");
    }

    const startedAt = Date.now();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-ae-"));
    try {
      fs.chmodSync(tempDir, 0o700);
    } catch {
      // Windows ignores POSIX chmod.
    }

    const scriptFile = path.join(tempDir, "action.jsx");
    const resultFile = path.join(tempDir, "result.json");
    const wrapped = wrapExtendScript({
      app: "aftereffects",
      code,
      label,
      undoGroup,
      resultFile,
    });

    let child = null;
    let pollInterval = null;
    let timeoutTimer = null;
    let exitGraceTimer = null;
    let onAbort = null;

    try {
      fs.writeFileSync(scriptFile, wrapped, { encoding: "utf8", mode: 0o600 });

      const outcome = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          clearInterval(pollInterval);
          clearTimeout(timeoutTimer);
          clearTimeout(exitGraceTimer);
          if (signal && onAbort) {
            signal.removeEventListener("abort", onAbort);
          }
          if (err) reject(err);
          else resolve(value);
        };

        const tryReadResult = () => {
          if (!fs.existsSync(resultFile)) return false;
          try {
            const raw = fs.readFileSync(resultFile, "utf8");
            if (!raw.trim()) return false;
            const parsed = JSON.parse(raw);
            finish(null, {
              ok: Boolean(parsed.ok),
              result: parsed.result === undefined ? null : parsed.result,
              error: parsed.error ? String(parsed.error) : null,
              line: typeof parsed.line === "number" ? parsed.line : null,
              durationMs: Math.max(0, Date.now() - startedAt),
              transport: "cli",
            });
            return true;
          } catch {
            return false;
          }
        };

        onAbort = () => {
          if (child && typeof child.kill === "function") {
            try {
              child.kill();
            } catch {
              // Ignore kill errors on already-exited processes.
            }
          }
          finish(createAbortError(), null);
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        }

        timeoutTimer = setTimeout(() => {
          if (child && typeof child.kill === "function") {
            try {
              child.kill();
            } catch {
              // Ignore.
            }
          }
          finish(
            new Error(
              "After Effects CLI timed out after " + this.jobTimeoutMs + "ms.",
            ),
            null,
          );
        }, this.jobTimeoutMs);

        try {
          child = this.spawn(exePath, ["-r", scriptFile], {
            shell: false,
            windowsHide: true,
            stdio: "ignore",
          });
        } catch (spawnErr) {
          finish(spawnErr, null);
          return;
        }

        if (child && typeof child.once === "function") {
          child.once("error", (err) => {
            finish(err, null);
          });
          child.once("exit", (exitCode) => {
            if (tryReadResult()) return;
            if (exitCode !== 0 && exitCode !== null) {
              exitGraceTimer = setTimeout(() => {
                if (!tryReadResult()) {
                  finish(
                    new Error(
                      "After Effects CLI exited with code " + exitCode + ".",
                    ),
                    null,
                  );
                }
              }, 120);
            }
          });
        }

        pollInterval = setInterval(() => {
          tryReadResult();
        }, 40);
        tryReadResult();
      });

      return outcome;
    } finally {
      clearInterval(pollInterval);
      clearTimeout(timeoutTimer);
      clearTimeout(exitGraceTimer);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }

  async inspect(app, { scope = "summary", allowLaunch = false, signal } = {}) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const host = appToHost(app);
    const liveClient = this.#pickPreferredClient(host);
    if (liveClient) {
      return this.#dispatchToCep(
        host,
        { kind: "inspect", scope: String(scope || "summary") },
        { signal },
      );
    }

    if (host === "PPRO") {
      throw new Error(PREMIERE_NOT_CONNECTED_MSG);
    }

    const detected = await Promise.resolve(this.detect());
    const ae = detected?.aftereffects;
    if (!ae || !ae.installed || !ae.exePath) {
      throw new Error(
        "After Effects is not installed and no live bridge is connected.",
      );
    }
    if (ae.running === false && !allowLaunch) {
      throw new Error(
        "After Effects is not running and the Opensky bridge is not connected. Open After Effects (and Window > Extensions > Opensky Studio Bridge) first.",
      );
    }

    return this.runAfterEffectsCli({
      exePath: ae.exePath,
      code: buildCliInspectScript(scope),
      label: "Inspect " + String(scope || "summary"),
      undoGroup: false,
      signal,
    });
  }

  async evalScript(
    app,
    {
      code,
      label = "Opensky Action",
      undoGroup = true,
      allowLaunch = false,
      signal,
    } = {},
  ) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (typeof code !== "string" || !code.trim()) {
      throw new Error("ExtendScript code must be a non-empty string.");
    }
    const host = appToHost(app);
    const liveClient = this.#pickPreferredClient(host);
    if (liveClient) {
      return this.#dispatchToCep(
        host,
        {
          kind: "eval",
          code,
          label: String(label || "Opensky Action"),
          undoGroup: undoGroup !== false,
        },
        { signal },
      );
    }

    if (host === "PPRO") {
      throw new Error(PREMIERE_NOT_CONNECTED_MSG);
    }

    const detected = await Promise.resolve(this.detect());
    const ae = detected?.aftereffects;
    if (!ae || !ae.installed || !ae.exePath) {
      throw new Error(
        "After Effects is not installed and no live bridge is connected.",
      );
    }
    if (ae.running === false && !allowLaunch) {
      throw new Error(
        "After Effects is not running and the Opensky bridge is not connected. Open After Effects (and Window > Extensions > Opensky Studio Bridge) first.",
      );
    }

    return this.runAfterEffectsCli({
      exePath: ae.exePath,
      code,
      label: String(label || "Opensky Action"),
      undoGroup: undoGroup !== false,
      signal,
    });
  }
}

module.exports = {
  AdobeBridgeServer,
  defaultDiscoveryFile,
  buildCliInspectScript,
  MAX_BODY_BYTES,
};
