/* Opensky Studio Bridge CEP client (visible panel + persistent headless host). */
(function (root) {
  "use strict";

  const EXTENSION_VERSION = "1.0.0";
  const DISCOVERY_TOKEN_RE = /^[0-9a-f]{64}$/i;
  const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
  const POLL_TIMEOUT_MS = 45000;
  const REQUEST_TIMEOUT_MS = 10000;
  const UNREGISTER_TIMEOUT_MS = 2000;
  const DEFAULT_BACKOFF_BASE_MS = 1000;
  const DEFAULT_BACKOFF_MAX_MS = 5000;

  const HOST_SCRIPTS = Object.freeze({
    AEFT: "host/aeft.jsx",
    PPRO: "host/ppro.jsx",
  });

  const HOST_LABELS = Object.freeze({
    AEFT: "After Effects",
    PPRO: "Premiere Pro",
  });

  // Exact values from app/tokens.css so the standalone CEP copy matches Opensky.
  const DEFAULT_TOKENS = Object.freeze({
    "--color-text": "#ffffff",
    "--color-text-2": "#d3e3fad9",
    "--color-text-3": "#c9dcf8b8",
    "--color-on-light": "#0a2350",
    "--color-surface-top": "#22365ff7",
    "--color-surface-bottom": "#101c3afa",
    "--color-surface-solid": "#1a2a4d",
    "--color-well": "#04102c99",
    "--color-line": "#ffffff1f",
    "--color-fill": "#ffffff1c",
    "--color-fill-hover": "#ffffff30",
    "--color-primary": "#ffffff",
    "--color-accent": "#1763e6",
    "--color-sky": "#268bff",
    "--color-ice": "#66d7ff",
    "--color-indigo": "#3844df",
    "--color-ok": "#4fe0b0",
    "--color-warn": "#ffc861",
    "--color-stop": "#ff8d85",
    "--color-outline": "#ffffff80",
    "--color-off": "#59637a",
    "--color-key-face": "#d7e7fa",
    "--size-heading": "17px",
    "--size-label": "14px",
    "--size-caption": "13px",
    "--space-1": "4px",
    "--space-2": "8px",
    "--space-3": "12px",
    "--space-4": "16px",
    "--radius-card": "20px",
    "--radius-control": "10px",
    "--radius-small": "6px",
    "--radius-pill": "999px",
    "--motion-quick": "200ms",
    "--ease-out": "cubic-bezier(0.2, 0.8, 0.2, 1)",
  });

  const WIN_RADIUS_TOKENS = Object.freeze({
    "--radius-card": "8px",
    "--radius-control": "6px",
    "--radius-small": "4px",
    "--radius-pill": "8px",
  });

  function resolveNodeRequire(override) {
    if (typeof override === "function") return override;
    if (root && root.cep_node && typeof root.cep_node.require === "function") {
      return root.cep_node.require;
    }
    if (
      typeof window !== "undefined" &&
      window.cep_node &&
      typeof window.cep_node.require === "function"
    ) {
      return window.cep_node.require;
    }
    if (typeof require === "function") return require;
    return null;
  }

  function getDiscoveryPath(options) {
    const opts = options || {};
    const nodeReq = resolveNodeRequire(opts.nodeRequire);
    const osMod = opts.os || (nodeReq ? nodeReq("os") : null);
    const pathMod = opts.path || (nodeReq ? nodeReq("path") : null);
    const platform =
      opts.platform || (typeof process !== "undefined" ? process.platform : "");
    const env =
      opts.env || (typeof process !== "undefined" && process.env) || {};
    const home =
      opts.homedir !== undefined
        ? opts.homedir
        : osMod && typeof osMod.homedir === "function"
          ? osMod.homedir()
          : "";
    const p =
      pathMod && platform === "win32" && pathMod.win32
        ? pathMod.win32
        : pathMod && platform !== "win32" && pathMod.posix
          ? pathMod.posix
          : pathMod;

    if (!p) throw new Error("Node path module is unavailable");

    if (platform === "win32") {
      const localAppData =
        env.LOCALAPPDATA ||
        env.LocalAppData ||
        p.join(home, "AppData", "Local");
      return p.join(localAppData, "Opensky", "adobe-bridge.json");
    }
    if (platform === "darwin") {
      return p.join(
        home,
        "Library",
        "Application Support",
        "Opensky",
        "adobe-bridge.json",
      );
    }
    const runtimeBase = env.XDG_RUNTIME_DIR || p.join(home, ".config");
    return p.join(runtimeBase, "opensky", "adobe-bridge.json");
  }

  function validateDiscovery(data) {
    if (!data || typeof data !== "object") return null;
    const port = data.port;
    const token = data.token;
    if (typeof port !== "number" || !Number.isInteger(port)) return null;
    if (port < 1 || port > 65535) return null;
    if (typeof token !== "string" || !DISCOVERY_TOKEN_RE.test(token)) {
      return null;
    }
    if (data.host !== undefined && data.host !== "127.0.0.1") return null;
    return {
      host: "127.0.0.1",
      port: port,
      token: token,
      pid: typeof data.pid === "number" ? data.pid : null,
      protocolVersion:
        typeof data.protocolVersion === "number" ? data.protocolVersion : 1,
    };
  }

  function readDiscoveryFile(filePath, fsMod) {
    if (!filePath || !fsMod || typeof fsMod.readFileSync !== "function") {
      return null;
    }
    try {
      const raw = fsMod.readFileSync(filePath, "utf8");
      if (!raw) return null;
      return validateDiscovery(JSON.parse(raw));
    } catch (_err) {
      return null;
    }
  }

  function escapeForExtendScript(value) {
    return JSON.stringify(String(value))
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function parseEvalScriptReply(raw) {
    if (raw === null || raw === undefined) {
      return {
        ok: false,
        result: null,
        error: "Empty ExtendScript response",
        line: null,
      };
    }
    const text = String(raw);
    if (!text || text === "undefined" || text === "EvalScript error.") {
      return {
        ok: false,
        result: null,
        error: text || "Empty ExtendScript response",
        line: null,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_err) {
      return {
        ok: false,
        result: null,
        error: "Malformed ExtendScript JSON response",
        line: null,
      };
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.ok !== "boolean"
    ) {
      return {
        ok: false,
        result: null,
        error: "Unexpected ExtendScript response envelope",
        line: null,
      };
    }
    if (parsed.ok) {
      return {
        ok: true,
        result: parsed.result === undefined ? null : parsed.result,
        error: null,
        line: null,
      };
    }
    const line =
      typeof parsed.line === "number" && isFinite(parsed.line)
        ? parsed.line
        : null;
    return {
      ok: false,
      result: null,
      error: String(parsed.error || "ExtendScript execution failed"),
      line: line,
    };
  }

  function computeBackoffMs(attempt, baseMs, maxMs) {
    const base =
      typeof baseMs === "number" && baseMs > 0
        ? baseMs
        : DEFAULT_BACKOFF_BASE_MS;
    const max =
      typeof maxMs === "number" && maxMs >= base
        ? maxMs
        : DEFAULT_BACKOFF_MAX_MS;
    const step = Math.max(0, Math.floor(attempt || 0));
    return Math.min(max, base * Math.pow(2, step));
  }

  function applyDesignTokens(doc, platform) {
    if (!doc || !doc.documentElement || !doc.documentElement.style) return;
    const style = doc.documentElement.style;
    const keys = Object.keys(DEFAULT_TOKENS);
    for (let i = 0; i < keys.length; i++) {
      const name = keys[i];
      if (!style.getPropertyValue(name)) {
        style.setProperty(name, DEFAULT_TOKENS[name]);
      }
    }
    if (platform && platform !== "darwin") {
      const winKeys = Object.keys(WIN_RADIUS_TOKENS);
      for (let j = 0; j < winKeys.length; j++) {
        const wName = winKeys[j];
        style.setProperty(wName, WIN_RADIUS_TOKENS[wName]);
      }
    }
  }

  function isHeadlessExtension(extensionId, searchQuery) {
    if (typeof extensionId === "string") {
      if (
        extensionId === "com.opensky.adobe.bridge.headless" ||
        /\.headless$/i.test(extensionId)
      ) {
        return true;
      }
    }
    if (typeof searchQuery === "string") {
      if (/[?&]mode=headless(?:&|$)/i.test(searchQuery)) return true;
    }
    return false;
  }

  function createBridgeClient(options) {
    const opts = options || {};
    const nodeReq = resolveNodeRequire(opts.nodeRequire);
    const fsMod = opts.fs || (nodeReq ? nodeReq("fs") : null);
    const httpMod = opts.http || (nodeReq ? nodeReq("http") : null);
    const osMod = opts.os || (nodeReq ? nodeReq("os") : null);
    const pathMod = opts.path || (nodeReq ? nodeReq("path") : null);
    const platform =
      opts.platform || (typeof process !== "undefined" ? process.platform : "");
    const env =
      opts.env || (typeof process !== "undefined" && process.env) || {};
    const win =
      opts.window !== undefined
        ? opts.window
        : typeof window !== "undefined"
          ? window
          : null;
    const doc =
      opts.document !== undefined
        ? opts.document
        : typeof document !== "undefined"
          ? document
          : null;
    const setTimer = opts.setTimeout || setTimeout;
    const clearTimer = opts.clearTimeout || clearTimeout;

    const CSInterfaceCtor =
      opts.CSInterface ||
      (root && root.CSInterface) ||
      (nodeReq ? nodeReq("./CSInterface").CSInterface : null);
    const SystemPathEnum = opts.SystemPath ||
      (root && root.SystemPath) ||
      (nodeReq ? nodeReq("./CSInterface").SystemPath : null) || {
        EXTENSION: "extension",
      };
    const CSEventCtor =
      opts.CSEvent ||
      (root && root.CSEvent) ||
      (nodeReq ? nodeReq("./CSInterface").CSEvent : null);

    const cs =
      opts.csInterface || (CSInterfaceCtor ? new CSInterfaceCtor() : null);

    const backoffBaseMs =
      opts.backoffBaseMs !== undefined
        ? opts.backoffBaseMs
        : DEFAULT_BACKOFF_BASE_MS;
    const backoffMaxMs =
      opts.backoffMaxMs !== undefined
        ? opts.backoffMaxMs
        : DEFAULT_BACKOFF_MAX_MS;
    const pollTimeoutMs = opts.pollTimeoutMs || POLL_TIMEOUT_MS;
    const requestTimeoutMs = opts.requestTimeoutMs || REQUEST_TIMEOUT_MS;

    const hostEnv = cs ? cs.getHostEnvironment() : null;
    const host =
      opts.host ||
      (hostEnv && typeof hostEnv.appName === "string" ? hostEnv.appName : "");
    const hostVersion =
      opts.hostVersion !== undefined
        ? opts.hostVersion
        : hostEnv && hostEnv.appVersion
          ? String(hostEnv.appVersion)
          : "";
    const extensionId =
      opts.extensionId !== undefined
        ? opts.extensionId
        : cs
          ? cs.getExtensionID()
          : "";
    const searchQuery =
      opts.search !== undefined
        ? opts.search
        : win && win.location && typeof win.location.search === "string"
          ? win.location.search
          : "";
    const isHeadless =
      opts.isHeadless !== undefined
        ? Boolean(opts.isHeadless)
        : isHeadlessExtension(extensionId, searchQuery);
    const mode = isHeadless ? "headless" : "panel";

    let running = false;
    let hostLoaded = false;
    let discovery = null;
    let clientId = null;
    let backoffAttempt = 0;
    let retryTimer = null;
    let activeReq = null;
    let jobsCount = 0;
    let unregistered = false;
    let manualReconnect = false;
    let loopPromise = null;
    let wakeSleep = null;

    const ui = !isHeadless && doc ? bindUiElements(doc) : null;

    function bindUiElements(d) {
      return {
        hostBadge: d.getElementById("host-badge"),
        statusDot: d.getElementById("status-dot"),
        statusTitle: d.getElementById("status-title"),
        statusDetail: d.getElementById("status-detail"),
        endpointValue: d.getElementById("endpoint-value"),
        hostScriptValue: d.getElementById("host-script-value"),
        jobsCountValue: d.getElementById("jobs-count-value"),
        lastTaskValue: d.getElementById("last-task-value"),
        pingBtn: d.getElementById("ping-btn"),
        reconnectBtn: d.getElementById("reconnect-btn"),
      };
    }

    function setText(el, text) {
      if (el) el.textContent = String(text);
    }

    function updateStatus(kind, title, detail) {
      if (!ui) return;
      if (ui.statusDot) {
        ui.statusDot.className = "st " + kind;
      }
      setText(ui.statusTitle, title);
      setText(ui.statusDetail, detail);
    }

    function updateMeta() {
      if (!ui) return;
      const hostName = HOST_LABELS[host] || host || "Unknown host";
      setText(
        ui.hostBadge,
        hostVersion ? hostName + " " + hostVersion : hostName,
      );
      setText(
        ui.endpointValue,
        discovery ? "127.0.0.1:" + discovery.port : "Not connected",
      );
      setText(ui.hostScriptValue, hostLoaded ? "Ready" : "Not loaded");
      setText(ui.jobsCountValue, String(jobsCount));
    }

    function resolveDiscoveryPath() {
      if (opts.discoveryPath) return opts.discoveryPath;
      return getDiscoveryPath({
        platform: platform,
        env: env,
        homedir: opts.homedir,
        os: osMod,
        path: pathMod,
      });
    }

    function evalScriptAsync(script) {
      return new Promise(function (resolve) {
        if (!cs || typeof cs.evalScript !== "function") {
          resolve("EvalScript error.");
          return;
        }
        cs.evalScript(script, function (reply) {
          resolve(reply);
        });
      });
    }

    async function loadHostScript() {
      const rel = HOST_SCRIPTS[host];
      if (!rel) {
        hostLoaded = false;
        updateMeta();
        return { ok: false, error: "Unsupported Adobe host: " + host };
      }
      const extRoot = cs ? cs.getSystemPath(SystemPathEnum.EXTENSION) : "";
      if (!extRoot) {
        hostLoaded = false;
        updateMeta();
        return { ok: false, error: "Unable to resolve CEP extension path" };
      }
      const sep = extRoot.indexOf("\\") !== -1 ? "\\" : "/";
      const cleanRoot = extRoot.replace(/[\\/]+$/, "");
      const scriptPath = cleanRoot + sep + rel.replace(/\//g, sep);
      const evalExpr = "$.evalFile(" + escapeForExtendScript(scriptPath) + ")";

      const evalReply = await evalScriptAsync(evalExpr);
      if (evalReply === "EvalScript error.") {
        hostLoaded = false;
        updateMeta();
        return { ok: false, error: "Failed to load " + rel };
      }

      const pingReply = await evalScriptAsync("__openskyPing()");
      hostLoaded = String(pingReply) === "pong";
      updateMeta();
      if (!hostLoaded) {
        return { ok: false, error: "Host ping failed after loading " + rel };
      }
      return { ok: true, scriptPath: scriptPath };
    }

    function loopbackRequest(
      method,
      reqPath,
      bodyObj,
      timeoutMs,
      discOverride,
    ) {
      const disc = discOverride || discovery;
      if (!disc || !httpMod || typeof httpMod.request !== "function") {
        return Promise.reject(new Error("Bridge connection unavailable"));
      }
      return new Promise(function (resolve, reject) {
        const hasBody = bodyObj !== undefined && bodyObj !== null;
        const payload = hasBody ? JSON.stringify(bodyObj) : "";
        const headers = {
          Authorization: "Bearer " + disc.token,
          Accept: "application/json",
        };
        if (hasBody) {
          headers["Content-Type"] = "application/json";
          headers["Content-Length"] = Buffer.byteLength(payload, "utf8");
        }

        let settled = false;
        function done(err, result) {
          if (settled) return;
          settled = true;
          if (activeReq === req) activeReq = null;
          if (err) reject(err);
          else resolve(result);
        }

        const req = httpMod.request(
          {
            hostname: "127.0.0.1",
            port: disc.port,
            path: reqPath,
            method: method,
            headers: headers,
            timeout: timeoutMs || requestTimeoutMs,
          },
          function (res) {
            const chunks = [];
            let totalBytes = 0;
            res.on("data", function (chunk) {
              const buf = Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(String(chunk), "utf8");
              totalBytes += buf.length;
              if (totalBytes > MAX_RESPONSE_BYTES) {
                req.destroy(new Error("Bridge response too large"));
                return;
              }
              chunks.push(buf);
            });
            res.on("end", function () {
              const raw = Buffer.concat(chunks).toString("utf8");
              let json = null;
              if (raw) {
                try {
                  json = JSON.parse(raw);
                } catch (_err) {
                  json = null;
                }
              }
              done(null, {
                statusCode: res.statusCode || 0,
                body: raw,
                json: json,
              });
            });
            res.on("error", function (err) {
              done(err);
            });
          },
        );

        activeReq = req;

        req.on("timeout", function () {
          req.destroy(new Error("Bridge request timed out"));
        });
        req.on("error", function (err) {
          done(err);
        });

        if (hasBody) req.write(payload);
        req.end();
      });
    }

    async function register() {
      const res = await loopbackRequest(
        "POST",
        "/v1/register",
        {
          host: host,
          hostVersion: hostVersion,
          mode: mode,
          extensionVersion: EXTENSION_VERSION,
        },
        requestTimeoutMs,
      );
      if (
        (res.statusCode === 200 || res.statusCode === 201) &&
        res.json &&
        typeof res.json.clientId === "string" &&
        res.json.clientId.length > 0
      ) {
        clientId = res.json.clientId;
        unregistered = false;
        return clientId;
      }
      const err = new Error("Registration failed (" + res.statusCode + ")");
      err.statusCode = res.statusCode;
      throw err;
    }

    async function executeJob(job) {
      const startedAt = Date.now();
      const jobLabel =
        job.kind === "inspect"
          ? "Inspect (" + (job.scope || "summary") + ")"
          : job.label || "Run script";

      updateStatus("go", "Working", jobLabel);

      if (!hostLoaded) {
        const loaded = await loadHostScript();
        if (!loaded.ok) {
          return {
            ok: false,
            result: null,
            error: loaded.error || "Host script unavailable",
            line: null,
            durationMs: Math.max(0, Date.now() - startedAt),
          };
        }
      }

      let rawReply;
      if (job.kind === "inspect") {
        const scope =
          typeof job.scope === "string" && job.scope ? job.scope : "summary";
        rawReply = await evalScriptAsync(
          "__openskyInspect(" + escapeForExtendScript(scope) + ")",
        );
      } else if (job.kind === "eval") {
        const code = typeof job.code === "string" ? job.code : "";
        const label =
          typeof job.label === "string" && job.label ? job.label : "Script";
        const useUndoGroup = job.undoGroup !== false;
        rawReply = await evalScriptAsync(
          "__openskyExec(" +
            escapeForExtendScript(code) +
            ", " +
            escapeForExtendScript(label) +
            ", " +
            (useUndoGroup ? "true" : "false") +
            ")",
        );
      } else {
        return {
          ok: false,
          result: null,
          error: "Unsupported job kind: " + String(job.kind),
          line: null,
          durationMs: Math.max(0, Date.now() - startedAt),
        };
      }

      const parsed = parseEvalScriptReply(rawReply);
      const durationMs = Math.max(0, Date.now() - startedAt);
      jobsCount += 1;
      if (ui) {
        setText(ui.jobsCountValue, String(jobsCount));
        setText(
          ui.lastTaskValue,
          parsed.ok ? jobLabel : jobLabel + " (failed)",
        );
      }
      return {
        ok: parsed.ok,
        result: parsed.result,
        error: parsed.error,
        line: parsed.line,
        durationMs: durationMs,
      };
    }

    function sleep(ms) {
      return new Promise(function (resolve) {
        wakeSleep = function () {
          if (retryTimer !== null) {
            clearTimer(retryTimer);
            retryTimer = null;
          }
          wakeSleep = null;
          resolve();
        };
        retryTimer = setTimer(function () {
          retryTimer = null;
          wakeSleep = null;
          resolve();
        }, ms);
      });
    }

    async function waitForBackoff(reasonText) {
      const delay = computeBackoffMs(
        backoffAttempt,
        backoffBaseMs,
        backoffMaxMs,
      );
      backoffAttempt += 1;
      clientId = null;
      discovery = null;
      updateMeta();
      updateStatus(
        "no",
        "Waiting for Opensky",
        reasonText || "Start Opensky to connect this bridge.",
      );
      if (running) await sleep(delay);
    }

    async function runLoop() {
      await loadHostScript();

      while (running) {
        manualReconnect = false;
        if (!discovery) {
          discovery = readDiscoveryFile(resolveDiscoveryPath(), fsMod);
          if (!discovery) {
            await waitForBackoff("Looking for Opensky on this computer.");
            continue;
          }
          updateMeta();
        }

        if (!clientId) {
          updateStatus(
            "go",
            "Connecting",
            "Connecting to Opensky on 127.0.0.1:" + discovery.port + ".",
          );
          try {
            await register();
            backoffAttempt = 0;
            updateMeta();
            updateStatus(
              "ok",
              "Connected",
              "Ready for Opensky tasks in " +
                (HOST_LABELS[host] || host || "Adobe") +
                ".",
            );
          } catch (_err) {
            if (!running) break;
            if (manualReconnect) {
              manualReconnect = false;
              continue;
            }
            await waitForBackoff(
              "Opensky is not answering yet. Retrying automatically.",
            );
            continue;
          }
        }

        try {
          const pollRes = await loopbackRequest(
            "GET",
            "/v1/poll?clientId=" + encodeURIComponent(clientId),
            null,
            pollTimeoutMs,
          );
          if (!running) break;

          if (pollRes.statusCode === 204) {
            backoffAttempt = 0;
            continue;
          }

          if (pollRes.statusCode === 200) {
            backoffAttempt = 0;
            const job = pollRes.json && pollRes.json.job;
            if (!job || typeof job.id !== "string") continue;

            const outcome = await executeJob(job);
            if (!running) break;

            const postRes = await loopbackRequest(
              "POST",
              "/v1/result",
              {
                clientId: clientId,
                jobId: job.id,
                ok: outcome.ok,
                result: outcome.result,
                error: outcome.error,
                line: outcome.line,
                durationMs: outcome.durationMs,
              },
              requestTimeoutMs,
            );
            const isExpiredJob =
              postRes.statusCode === 410 ||
              Boolean(postRes.json && postRes.json.expired === true);
            if (postRes.statusCode === 401) {
              await waitForBackoff("Opensky restarted. Reconnecting now.");
              continue;
            }
            if (isExpiredJob) {
              backoffAttempt = 0;
              if (ui) setText(ui.lastTaskValue, "Task expired");
              updateStatus(
                "ok",
                "Connected",
                "Ready for Opensky tasks in " +
                  (HOST_LABELS[host] || host || "Adobe") +
                  ".",
              );
              continue;
            }
            if (postRes.statusCode === 404) {
              await waitForBackoff("Opensky restarted. Reconnecting now.");
              continue;
            }
            updateStatus(
              "ok",
              "Connected",
              "Ready for Opensky tasks in " +
                (HOST_LABELS[host] || host || "Adobe") +
                ".",
            );
            continue;
          }

          if (
            pollRes.statusCode === 401 ||
            pollRes.statusCode === 403 ||
            pollRes.statusCode === 404
          ) {
            await waitForBackoff("Opensky session changed. Reconnecting now.");
            continue;
          }

          await waitForBackoff(
            "Opensky bridge returned status " +
              pollRes.statusCode +
              ". Retrying.",
          );
        } catch (_err) {
          if (!running) break;
          if (manualReconnect) {
            manualReconnect = false;
            continue;
          }
          await waitForBackoff(
            "Lost connection to Opensky. Retrying automatically.",
          );
        }
      }
    }

    async function sendUnregister() {
      if (unregistered || !clientId || !discovery) return;
      unregistered = true;
      const cid = clientId;
      const disc = discovery;
      clientId = null;
      try {
        await loopbackRequest(
          "POST",
          "/v1/unregister",
          { clientId: cid },
          UNREGISTER_TIMEOUT_MS,
          disc,
        );
      } catch (_err) {
        // Ignore shutdown errors if Opensky already exited.
      }
    }

    function requestPersistence() {
      if (!isHeadless || !cs || typeof cs.dispatchEvent !== "function") return;
      if (!CSEventCtor) return;
      try {
        const evt = new CSEventCtor(
          "com.adobe.csxs.events.Persistent",
          "APPLICATION",
          host,
          extensionId,
        );
        cs.dispatchEvent(evt);
      } catch (_err) {
        // Non-fatal if host rejects persistence event.
      }
    }

    function reconnectNow() {
      manualReconnect = true;
      backoffAttempt = 0;
      clientId = null;
      discovery = null;
      if (activeReq && typeof activeReq.destroy === "function") {
        try {
          activeReq.destroy(new Error("Manual reconnect"));
        } catch (_err) {
          // ignore
        }
      }
      if (wakeSleep) wakeSleep();
    }

    function onUnload() {
      stop();
    }

    function wireUi() {
      if (!doc) return;
      applyDesignTokens(doc, platform);
      if (isHeadless) {
        if (doc.body && doc.body.classList) doc.body.classList.add("headless");
        return;
      }
      updateMeta();
      if (ui && ui.reconnectBtn) {
        ui.reconnectBtn.addEventListener("click", function () {
          updateStatus("go", "Connecting", "Checking for Opensky now.");
          reconnectNow();
        });
      }
      if (ui && ui.pingBtn) {
        ui.pingBtn.addEventListener("click", async function () {
          ui.pingBtn.disabled = true;
          try {
            const loaded = await loadHostScript();
            if (loaded.ok) {
              setText(ui.hostScriptValue, "Ready");
              setText(ui.lastTaskValue, "Host responded");
            } else {
              setText(ui.hostScriptValue, "Unavailable");
              setText(ui.lastTaskValue, loaded.error || "Host check failed");
            }
          } finally {
            ui.pingBtn.disabled = false;
          }
        });
      }
    }

    function start() {
      if (running) return loopPromise;
      running = true;
      unregistered = false;
      requestPersistence();
      wireUi();
      if (win && typeof win.addEventListener === "function") {
        win.addEventListener("beforeunload", onUnload);
        win.addEventListener("unload", onUnload);
      }
      loopPromise = runLoop();
      return loopPromise;
    }

    async function stop() {
      if (!running && unregistered) return;
      running = false;
      if (win && typeof win.removeEventListener === "function") {
        win.removeEventListener("beforeunload", onUnload);
        win.removeEventListener("unload", onUnload);
      }
      if (wakeSleep) wakeSleep();
      if (activeReq && typeof activeReq.destroy === "function") {
        try {
          activeReq.destroy(new Error("Client stopped"));
        } catch (_err) {
          // ignore
        }
      }
      await sendUnregister();
      if (loopPromise) {
        try {
          await loopPromise;
        } catch (_err) {
          // ignore
        }
      }
    }

    return {
      start: start,
      stop: stop,
      reconnectNow: reconnectNow,
      loadHostScript: loadHostScript,
      getState: function () {
        return {
          running: running,
          host: host,
          hostVersion: hostVersion,
          mode: mode,
          isHeadless: isHeadless,
          hostLoaded: hostLoaded,
          clientId: clientId,
          port: discovery ? discovery.port : null,
          jobsCount: jobsCount,
        };
      },
    };
  }

  // Auto-boot inside Adobe CEP runtime only (never when required in Node tests).
  if (
    typeof window !== "undefined" &&
    window.__adobe_cep__ &&
    !window.__openskySkipAutoStart
  ) {
    const boot = function () {
      const client = createBridgeClient();
      window.__openskyBridgeClient = client;
      client.start();
    };
    if (typeof document !== "undefined" && document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      EXTENSION_VERSION,
      HOST_SCRIPTS,
      DEFAULT_TOKENS,
      getDiscoveryPath,
      validateDiscovery,
      readDiscoveryFile,
      escapeForExtendScript,
      parseEvalScriptReply,
      computeBackoffMs,
      applyDesignTokens,
      isHeadlessExtension,
      createBridgeClient,
    };
  }
})(typeof window !== "undefined" ? window : globalThis);
