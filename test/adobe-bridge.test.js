const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const {
  analyzeExtendScript,
  es3JsonPolyfill,
  wrapExtendScript,
  validateEs3Syntax,
} = require("../app/adobe/security");
const { detectAdobeApps, isRunning } = require("../app/adobe/detector");
const {
  defaultCepExtensionsDir,
  installAdobeBridge,
  uninstallAdobeBridge,
} = require("../app/adobe/installer");
const {
  AdobeBridgeServer,
  defaultDiscoveryFile,
  buildCliInspectScript,
} = require("../app/adobe/bridge");
const { createAdobeStudio } = require("../app/adobe");

function makeTempDir(t, prefix = "opensky-adobe-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function httpRequest({
  port,
  method = "GET",
  reqPath = "/",
  headers = {},
  body,
}) {
  return new Promise((resolve, reject) => {
    const payload =
      body === undefined
        ? null
        : typeof body === "string" || Buffer.isBuffer(body)
          ? body
          : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null && reqHeaders["Content-Length"] === undefined) {
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode, text, json, headers: res.headers });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

describe("app/adobe/security.js", () => {
  test("classifies read-only inspection scripts as risk='read'", () => {
    const script = [
      "var comp = app.project.activeItem;",
      "if (!comp || comp.numLayers === 0) return null;",
      "var names = [];",
      "for (var i = 1; i <= comp.numLayers; i++) {",
      '  var parts = comp.layer(i).name.split("_");',
      "  if (parts.length != 0) names.push(parts[0]);",
      "}",
      "return { name: comp.name, count: names.length, names: names };",
    ].join("\n");

    const res = analyzeExtendScript(script);
    assert.equal(res.risk, "read");
    assert.deepEqual(res.reasons, []);
    assert.equal(res.requiresStrictApproval, false);
    assert.equal(res.canAutoAllowUndoable, true);
  });

  test("classifies property writes and mutating host methods as risk='edit'", () => {
    const propWrite = analyzeExtendScript(
      'var c = app.project.activeItem; c.layer(1).name = "Hero";',
    );
    assert.equal(propWrite.risk, "edit");
    assert.equal(propWrite.requiresStrictApproval, false);
    assert.equal(propWrite.canAutoAllowUndoable, true);
    assert.ok(propWrite.reasons.length > 0);

    const methodEdit = analyzeExtendScript(
      'var l = app.project.activeItem.layers.addText("Hi"); l.property("Position").setValue([960, 540]);',
    );
    assert.equal(methodEdit.risk, "edit");
    assert.equal(methodEdit.requiresStrictApproval, false);
    assert.equal(methodEdit.canAutoAllowUndoable, true);

    const noUndoEdit = analyzeExtendScript(
      'app.project.activeItem.layers.addText("Hi");',
      { undoGroup: false },
    );
    assert.equal(noUndoEdit.risk, "edit");
    assert.equal(noUndoEdit.canAutoAllowUndoable, false);
  });

  test("flags every high-risk ExtendScript vector and bypass attempt", () => {
    const highRiskCases = [
      ["system.callSystem", 'system.callSystem("calc.exe");'],
      ["system bracket access", 'system["callSystem"]("whoami");'],
      ["system single-quote bracket", "system['callSystem']('id');"],
      ["$.global", "var g = $.global;"],
      ["$.evalFile", '$.evalFile("/tmp/evil.jsx");'],
      ["eval(", 'eval("1 + 1");'],
      ["new Function", 'new Function("return 1")();'],
      ["Function(", 'Function("return 1")();'],
      ["Socket", "var s = new Socket();"],
      ["ExternalObject", 'var x = new ExternalObject("lib:foo");'],
      ["BridgeTalk", "var bt = new BridgeTalk();"],
      ["Folder.execute", 'Folder.execute("/tmp");'],
      ["File.execute", 'File.execute("/tmp/a");'],
      [".execute(", 'new File("/tmp/a").execute();'],
      ["File.remove", "File.remove('/tmp/a');"],
      [".remove(", 'new File("/tmp/a").remove();'],
      [".removeFolder(", 'new Folder("/tmp/a").removeFolder();'],
      [".rename(", 'new File("/tmp/a").rename("b");'],
      ["app.quit", "app.quit();"],
      ["app.exitAfterLaunchAndEval", "app.exitAfterLaunchAndEval = true;"],
      [
        "app.project.close",
        "app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES);",
      ],
      ["app.purge", "app.purge(PurgeTarget.ALL_CACHES);"],
      ['open("w")', 'var f = new File("x"); f.open("w");'],
      ["open('w')", "var f = new File('x'); f.open('w');"],
      ['open("a")', 'var f = new File("x"); f.open("a");'],
      ["open('a')", "var f = new File('x'); f.open('a');"],
      [".write(", 'f.write("data");'],
      [".writeln(", 'f.writeln("data");'],
      [".copy(", 'f.copy("/tmp/dst");'],
      ["renderQueue.render", "app.project.renderQueue.render();"],
      ["encodeSequence", "app.encoder.encodeSequence(seq, out, preset, 0);"],
      ["exportAsMediaDirect", "seq.exportAsMediaDirect(out, preset, 0);"],
      ["exportAOM", "seq.exportAOM(out);"],
      ["saveFrameToPng", "comp.saveFrameToPng(0, file);"],
      ["\\u00 obfuscation", 'var s = "\\u0073ystem";'],
      ["\\x obfuscation", 'var s = "\\x73ystem";'],
      ["String.fromCharCode", "var s = String.fromCharCode(115, 121, 115);"],
      ["unescape(", 'var s = unescape("%73ystem");'],
      ["app.executeCommand(", "app.executeCommand(2004);"],
      ["comment-split callSystem", 'system./*hide*/callSystem("id");'],
      ["comment-hidden callSystem", '// system.callSystem("id")\nreturn 1;'],
      ["concat bracket property access", 'var x = g["sys" + "tem"];'],
      ["string bracket property access", 'var x = g["system"];'],
      ["this bracket access", "var x = this[k];"],
      ["window bracket access", "var x = window[k];"],
      ["global bracket access", "var x = global[k];"],
      ["constructor escape", '[].constructor.constructor("return 1")();'],
      ["__proto__ access", "var p = obj.__proto__;"],
      ["prototype access", "var p = Object.prototype;"],
      ["aliased eval", 'var e = eval; e("1");'],
      ["aliased Function", 'var F = Function; F("return 1")();'],
      ["File.read exfiltration", 'var t = new File("/etc/passwd").read();'],
      ["Folder reference", 'var f = new Folder("/tmp");'],
      ["aliased project.close", "var p = app.project; p.close(0);"],
      ["aliased quit", "var a = app; a.quit();"],
      ["aliased purge", "var a = app; a.purge(0);"],
      ["aliased executeCommand", "var a = app; a.executeCommand(2004);"],
      ["unguarded newProject", "var a = app; a.newProject();"],
      ["aliased render", "var rq = app.project.renderQueue; rq.render();"],
      ["aliased encode", "enc.encodeSequence(seq, out, preset, 0);"],
      ["aliased export", "seq.exportAsMediaDirect(out, preset, 0);"],
      ["savePref", 'app.preferences.savePrefAsString("s", "k", "v");'],
      ["aliased $ helper", 'var d = $; d.evalFile("/tmp/evil.jsx");'],
      ["standalone $ reference", "var d = $;"],
      ["decodeURI", 'var s = decodeURI("%73ystem");'],
      ["decodeURIComponent", 'var s = decodeURIComponent("%73");'],
      ["octal string escape", 'var s = "\\163ystem";'],
      [
        "regex followed by callSystem",
        "var r = /'/; system.callSystem(\"id\"); // '",
      ],
    ];

    for (const [name, code] of highRiskCases) {
      const res = analyzeExtendScript(code);
      assert.equal(res.risk, "high", `Expected high risk for ${name}`);
      assert.equal(
        res.requiresStrictApproval,
        true,
        `Expected strict approval for ${name}`,
      );
      assert.equal(
        res.canAutoAllowUndoable,
        false,
        `Expected canAutoAllowUndoable=false for ${name}`,
      );
      assert.ok(
        res.reasons.length > 0,
        `Expected non-empty reasons for ${name}`,
      );
    }
  });

  test("C1 lexer handles RegExp literals and division without swallowing subsequent code", () => {
    // RegExp containing a quote must NOT swallow subsequent assignment as a string
    const regexMutate = analyzeExtendScript(
      "var r = /'/; app.project.activeItem.name = \"x\"; // '",
    );
    assert.equal(regexMutate.risk, "edit");
    assert.ok(regexMutate.reasons.length > 0);

    // Character class containing slash & quote inside RegExp
    const regexClassMutate = analyzeExtendScript(
      "var r = /[/']/; app.project.activeItem.name = \"x\"; // '",
    );
    assert.equal(regexClassMutate.risk, "edit");

    // Escaped slash in RegExp
    const regexEscapedSlash = analyzeExtendScript(
      "var r = /a\\/''/; app.project.activeItem.name = \"x\"; // '",
    );
    assert.equal(regexEscapedSlash.risk, "edit");

    // Division operators and escaped Windows backslashes stay read-only (not misread as regex/octal)
    const divisionRead = analyzeExtendScript(
      'var c = app.project.activeItem; var p = "C:\\\\2025\\\\clip.mp4"; return [c.width / 2, c.height / 2, p];',
    );
    assert.equal(divisionRead.risk, "read");
  });

  test("validateEs3Syntax catches ES5/ES6 traps and passes strict ES3", () => {
    const bad = [
      "const a = 1;",
      "let b = 2;",
      "var fn = () => `val ${a}`;",
      "var obj = { x: 1, };",
    ].join("\n");
    const warnings = validateEs3Syntax(bad);
    assert.ok(warnings.length >= 4, `Got warnings: ${warnings.join("; ")}`);

    const good = 'var x = "let\'s => `go`"; function f(a) { return a + 1; }';
    assert.deepEqual(validateEs3Syntax(good), []);

    // Valid ES3 string arrays/objects must not trigger false trailing-comma warnings
    assert.deepEqual(
      validateEs3Syntax('var bins = ["01_Footage","02_Audio"];'),
      [],
    );
    assert.deepEqual(
      validateEs3Syntax('var map = { a: "01_Footage", b: "02_Audio" };'),
      [],
    );
    // Actual trailing commas after string literals must still be flagged
    assert.ok(validateEs3Syntax('var badArr = ["01_Footage",];').length >= 1);
  });

  test("es3JsonPolyfill executes without ES5 globals and handles escaping, cycles, and depth", () => {
    const polyfill = es3JsonPolyfill();
    assert.deepEqual(validateEs3Syntax(polyfill), []);

    const sandbox = {
      JSON: undefined,
      result: null,
    };
    vm.createContext(sandbox);
    vm.runInContext(polyfill, sandbox);

    const shared = { tag: "shared" };
    const cyclic = { name: "root" };
    cyclic.self = cyclic;

    let deep = { leaf: true };
    for (let i = 0; i < 12; i += 1) {
      deep = { level: i, child: deep };
    }

    const input = {
      n: null,
      u: undefined,
      b1: true,
      b2: false,
      num: 42.5,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      str: 'line1\n"quote"\\slash\t\r\x07',
      arr: [1, undefined, () => {}, "ok"],
      dagA: shared,
      dagB: shared,
      cyclic,
      deep,
    };

    sandbox.input = input;
    const rawJson = vm.runInContext("__osJsonStringify(input)", sandbox);
    const parsed = JSON.parse(rawJson);

    assert.equal(parsed.n, null);
    assert.equal("u" in parsed, false);
    assert.equal(parsed.b1, true);
    assert.equal(parsed.b2, false);
    assert.equal(parsed.num, 42.5);
    assert.equal(parsed.nan, null);
    assert.equal(parsed.inf, null);
    assert.equal(parsed.str, 'line1\n"quote"\\slash\t\r\x07');
    assert.deepEqual(parsed.arr, [1, null, null, "ok"]);
    assert.deepEqual(parsed.dagA, { tag: "shared" });
    assert.deepEqual(parsed.dagB, { tag: "shared" });
    assert.equal(parsed.cyclic.self, "[Circular]");

    let cursor = parsed.deep;
    let depthSteps = 0;
    while (cursor && typeof cursor === "object") {
      cursor = cursor.child;
      depthSteps += 1;
    }
    assert.equal(cursor, "[MaxDepth]");
    assert.ok(depthSteps <= 9);
  });

  test("wrapExtendScript generates strict ES3 with AE UndoGroup and non-UndoGroup Premiere wrapping", () => {
    const aeWrapped = wrapExtendScript({
      app: "aftereffects",
      code: 'return { okCount: 3, msg: "hi" };',
      label: 'Add "Glow"\nNow',
      undoGroup: true,
    });
    assert.deepEqual(validateEs3Syntax(aeWrapped), []);
    assert.match(aeWrapped, /app\.beginUndoGroup\(/);
    assert.match(aeWrapped, /app\.endUndoGroup\(/);

    const events = [];
    const aeCtx = vm.createContext({
      app: {
        beginUndoGroup(name) {
          events.push(["begin", name]);
        },
        endUndoGroup() {
          events.push(["end"]);
        },
      },
    });
    const aeJson = vm.runInContext(aeWrapped, aeCtx);
    assert.deepEqual(JSON.parse(aeJson), {
      ok: true,
      result: { okCount: 3, msg: "hi" },
    });
    assert.deepEqual(events, [["begin", 'Opensky: Add "Glow"\nNow'], ["end"]]);

    // Verify endUndoGroup runs even when script throws!
    const failEvents = [];
    const failWrapped = wrapExtendScript({
      app: "aftereffects",
      code: 'var e = new Error("boom"); e.line = 7; throw e;',
      label: "Failing Step",
      undoGroup: true,
    });
    const failCtx = vm.createContext({
      app: {
        beginUndoGroup(name) {
          failEvents.push(["begin", name]);
        },
        endUndoGroup() {
          failEvents.push(["end"]);
        },
      },
    });
    const failJson = JSON.parse(vm.runInContext(failWrapped, failCtx));
    assert.equal(failJson.ok, false);
    assert.equal(failJson.error, "boom");
    assert.equal(failJson.line, 7);
    assert.deepEqual(failEvents, [["begin", "Opensky: Failing Step"], ["end"]]);

    // Premiere should NOT include beginUndoGroup / endUndoGroup
    const prWrapped = wrapExtendScript({
      app: "premiere",
      code: 'return { seq: "Main" };',
      label: "Premiere Action",
      undoGroup: true,
    });
    assert.deepEqual(validateEs3Syntax(prWrapped), []);
    assert.doesNotMatch(prWrapped, /beginUndoGroup/);
    assert.doesNotMatch(prWrapped, /endUndoGroup/);
    const prJson = JSON.parse(vm.runInContext(prWrapped, vm.createContext({})));
    assert.deepEqual(prJson, { ok: true, result: { seq: "Main" } });

    // CLI inspect script must also be strict ES3
    assert.deepEqual(validateEs3Syntax(buildCliInspectScript("all")), []);
  });
});

describe("app/adobe/bridge.js", () => {
  test("enforces Bearer auth, rejects any Origin header, and enforces body size limit", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    const server = new AdobeBridgeServer({
      discoveryFile,
      pollTimeoutMs: 500,
      jobTimeoutMs: 2000,
    });
    t.after(() => server.stop());

    const { port } = await server.start();
    assert.ok(fs.existsSync(discoveryFile));
    const disc = JSON.parse(fs.readFileSync(discoveryFile, "utf8"));
    assert.equal(disc.version, 1);
    assert.equal(disc.port, port);
    assert.equal(disc.pid, process.pid);
    assert.match(disc.token, /^[0-9a-f]{64}$/);

    // Missing Bearer -> 401
    const noAuth = await httpRequest({ port, reqPath: "/v1/health" });
    assert.equal(noAuth.status, 401);

    // Wrong Bearer (different length & same length) -> 401
    const wrongShort = await httpRequest({
      port,
      reqPath: "/v1/health",
      headers: { Authorization: "Bearer short" },
    });
    assert.equal(wrongShort.status, 401);

    const wrongSameLen = await httpRequest({
      port,
      reqPath: "/v1/health",
      headers: { Authorization: "Bearer " + "0".repeat(64) },
    });
    assert.equal(wrongSameLen.status, 401);

    // Valid Bearer + ANY Origin header -> 403!
    for (const origin of ["https://evil.example", "http://127.0.0.1", "null"]) {
      const withOrigin = await httpRequest({
        port,
        reqPath: "/v1/health",
        headers: {
          Authorization: "Bearer " + disc.token,
          Origin: origin,
        },
      });
      assert.equal(withOrigin.status, 403, `Expected 403 for Origin=${origin}`);
      assert.equal(withOrigin.json.error, "Origin not allowed");
    }

    // Valid Bearer without Origin -> 200
    const okHealth = await httpRequest({
      port,
      reqPath: "/v1/health",
      headers: { Authorization: "Bearer " + disc.token },
    });
    assert.equal(okHealth.status, 200);
    assert.equal(okHealth.json.ok, true);

    // Oversized body (> 2 MiB) -> 413
    const huge = Buffer.alloc(2 * 1024 * 1024 + 64, "a");
    const tooBig = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: {
        Authorization: "Bearer " + disc.token,
        "Content-Type": "application/json",
      },
      body: huge,
    });
    assert.equal(tooBig.status, 413);
  });

  test("register -> long-poll -> dispatch -> result round-trip for AEFT and PPRO, panel priority, and ownership", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    const server = new AdobeBridgeServer({
      discoveryFile,
      pollTimeoutMs: 2500,
      jobTimeoutMs: 5000,
    });
    t.after(() => server.stop());

    const { port } = await server.start();
    const auth = { Authorization: "Bearer " + server.token };

    // Register AEFT headless AND AEFT panel, plus PPRO panel
    const aeHeadlessReg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        host: "AEFT",
        hostVersion: "25.0",
        mode: "headless",
        extensionVersion: "1.0.0",
      },
    });
    assert.equal(aeHeadlessReg.status, 200);

    const aePanelReg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        host: "AEFT",
        hostVersion: "25.0",
        mode: "panel",
        extensionVersion: "1.0.0",
      },
    });
    assert.equal(aePanelReg.status, 200);

    const prReg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        host: "PPRO",
        hostVersion: "25.1",
        mode: "panel",
        extensionVersion: "1.0.0",
      },
    });
    assert.equal(prReg.status, 200);

    const summary = server.connectedSummary();
    assert.equal(summary.aftereffects.connected, true);
    assert.equal(summary.aftereffects.mode, "panel");
    assert.equal(summary.premiere.connected, true);
    assert.equal(summary.premiere.hostVersion, "25.1");

    // Both AEFT clients open long-poll; panel must receive the job!
    const headlessPoll = httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + aeHeadlessReg.json.clientId,
      headers: auth,
    });
    const panelPoll = httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + aePanelReg.json.clientId,
      headers: auth,
    });

    await new Promise((r) => setTimeout(r, 30));

    const evalPromise = server.evalScript("aftereffects", {
      code: "return { layers: 5 };",
      label: "Count Layers",
      undoGroup: true,
    });

    const panelPollRes = await panelPoll;
    assert.equal(panelPollRes.status, 200);
    const aeJob = panelPollRes.json.job;
    assert.equal(aeJob.kind, "eval");
    assert.equal(aeJob.code, "return { layers: 5 };");
    assert.equal(aeJob.label, "Count Layers");
    assert.equal(aeJob.undoGroup, true);
    assert.equal(aeJob.id, aeJob.jobId);

    // Wrong client trying to submit result must receive 403!
    const hijackRes = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: aeHeadlessReg.json.clientId,
        jobId: aeJob.id,
        ok: true,
        result: { hijacked: true },
      },
    });
    assert.equal(hijackRes.status, 403);

    // Owning client delivers result
    const deliverAe = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: aePanelReg.json.clientId,
        jobId: aeJob.id,
        ok: true,
        result: { layers: 5 },
        durationMs: 12,
      },
    });
    assert.equal(deliverAe.status, 200);

    const aeResult = await evalPromise;
    assert.equal(aeResult.ok, true);
    assert.deepEqual(aeResult.result, { layers: 5 });
    assert.equal(aeResult.transport, "cep");
    assert.equal(aeResult.durationMs, 12);

    // PPRO inspect round-trip (queued BEFORE poll opens!)
    const prInspectPromise = server.inspect("premiere", { scope: "summary" });
    const prPollRes = await httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + prReg.json.clientId,
      headers: auth,
    });
    assert.equal(prPollRes.status, 200);
    assert.equal(prPollRes.json.job.kind, "inspect");
    assert.equal(prPollRes.json.job.scope, "summary");

    await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: prReg.json.clientId,
        jobId: prPollRes.json.job.id,
        ok: true,
        result: { activeSequence: "Edit_01" },
      },
    });
    const prInspect = await prInspectPromise;
    assert.equal(prInspect.ok, true);
    assert.deepEqual(prInspect.result, { activeSequence: "Edit_01" });

    // Unregistering headless client cancels its pending long-poll cleanly with 204
    const unregRes = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/unregister",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { clientId: aeHeadlessReg.json.clientId },
    });
    assert.equal(unregRes.status, 200);
    const headlessPollRes = await headlessPoll;
    assert.equal(headlessPollRes.status, 204);
  });

  test("handles poll timeout (204), AbortSignal cancellation mid-job, and PID-safe discovery cleanup", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    const server = new AdobeBridgeServer({
      discoveryFile,
      pollTimeoutMs: 120,
      jobTimeoutMs: 5000,
    });

    const { port } = await server.start();
    const auth = { Authorization: "Bearer " + server.token };

    const reg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { host: "PPRO", hostVersion: "25.0", mode: "panel" },
    });
    const clientId = reg.json.clientId;

    // Empty poll times out cleanly with 204
    const timedOutPoll = await httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + clientId,
      headers: auth,
    });
    assert.equal(timedOutPoll.status, 204);

    // Mid-job AbortSignal cancellation
    const ac = new AbortController();
    const jobPromise = server.evalScript("premiere", {
      code: "return 1;",
      signal: ac.signal,
    });
    const pollWithJob = await httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + clientId,
      headers: auth,
    });
    assert.equal(pollWithJob.status, 200);
    ac.abort();
    await assert.rejects(jobPromise, { name: "AbortError" });

    // Late result for aborted/expired job from registered client returns HTTP 410 Gone
    const lateRes = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId,
        jobId: pollWithJob.json.job.id,
        ok: true,
        result: 1,
      },
    });
    assert.equal(lateRes.status, 410);
    assert.equal(lateRes.json.ok, false);
    assert.equal(lateRes.json.expired, true);
    assert.equal(lateRes.json.error, "Job expired");

    // Result from unknown clientId still returns 404 (triggers CEP reconnect)
    const unknownClientRes = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: "nonexistent-client-id",
        jobId: pollWithJob.json.job.id,
        ok: true,
        result: 1,
      },
    });
    assert.equal(unknownClientRes.status, 404);

    // Unregistering Premiere causes subsequent Premiere calls to return actionable error
    await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/unregister",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { clientId },
    });
    await assert.rejects(
      server.inspect("premiere"),
      /Premiere Pro bridge is not connected/,
    );

    // PID-safe discovery cleanup: if another PID overwrote discoveryFile, stop() must NOT delete it!
    fs.writeFileSync(
      discoveryFile,
      JSON.stringify({
        version: 1,
        port: 9999,
        token: "a".repeat(64),
        pid: process.pid + 99999,
      }),
    );
    await server.stop();
    assert.equal(fs.existsSync(discoveryFile), true);

    // Now start and stop normally -> owned discoveryFile IS deleted!
    await server.start();
    assert.equal(fs.existsSync(discoveryFile), true);
    await server.stop();
    assert.equal(fs.existsSync(discoveryFile), false);
  });

  test("H6: res.once('close') cleans disconnected poll, dead socket skips to live client, and start() rolls back on discovery write error", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    const server = new AdobeBridgeServer({
      discoveryFile,
      pollTimeoutMs: 5000,
      jobTimeoutMs: 5000,
    });
    t.after(() => server.stop());

    const { port } = await server.start();
    const auth = { Authorization: "Bearer " + server.token };

    const panelReg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { host: "AEFT", hostVersion: "25.0", mode: "panel" },
    });
    const headlessReg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { host: "AEFT", hostVersion: "25.0", mode: "headless" },
    });

    const panelId = panelReg.json.clientId;
    const headlessId = headlessReg.json.clientId;

    // 1. Open raw long-poll for panel, verify client.poll stays registered (NOT prematurely cleared by req 'close'),
    //    then abort/destroy client socket and verify res.once('close') clears client.poll!
    const abortedPanelReq = http.request({
      hostname: "127.0.0.1",
      port,
      path: "/v1/poll?clientId=" + panelId,
      method: "GET",
      headers: auth,
    });
    abortedPanelReq.on("error", () => {});
    abortedPanelReq.end();

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(
      server.clients.get(panelId).poll !== null,
      "Poll must remain open while waiting (not cleared on req close)",
    );

    abortedPanelReq.destroy();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(
      server.clients.get(panelId).poll,
      null,
      "res.once('close') must clear client.poll when client socket disconnects",
    );

    // 2. Simulate a dead/destroyed poll still lingering on panel while headless has a live poll:
    //    dispatch must skip the dead panel poll and deliver cleanly to headless!
    const fakeDeadTimer = setTimeout(() => {}, 60000);
    server.clients.get(panelId).poll = {
      res: {
        destroyed: true,
        writableEnded: false,
        socket: { destroyed: true },
      },
      timer: fakeDeadTimer,
    };

    const headlessPollPromise = httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + headlessId,
      headers: auth,
    });
    await new Promise((r) => setTimeout(r, 30));

    const evalPromise = server.evalScript("aftereffects", {
      code: "return 77;",
      label: "Dead-socket fallback",
    });

    const headlessPollRes = await headlessPollPromise;
    assert.equal(headlessPollRes.status, 200);
    assert.equal(headlessPollRes.json.job.code, "return 77;");
    assert.equal(
      server.clients.get(panelId).poll,
      null,
      "Dead poll must be cleared on inspection",
    );

    await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: headlessId,
        jobId: headlessPollRes.json.job.id,
        ok: true,
        result: 77,
      },
    });
    const evalOut = await evalPromise;
    assert.equal(evalOut.ok, true);
    assert.equal(evalOut.result, 77);

    // 3. start() rolls back and closes HTTP server if writeDiscoveryFileAtomic fails
    const blockerFile = path.join(dir, "not-a-directory");
    fs.writeFileSync(blockerFile, "file-blocking-mkdir");
    const badServer = new AdobeBridgeServer({
      discoveryFile: path.join(blockerFile, "nested", "adobe-bridge.json"),
    });
    await assert.rejects(badServer.start());
    assert.equal(badServer.isRunning(), false);
    assert.equal(badServer.server, null);
    assert.equal(badServer.port, null);
  });

  test("After Effects CLI fallback executes AfterFX.exe -r, reads JSON result, and removes temp dir", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    let capturedExe = null;
    let capturedArgs = null;
    let capturedOpts = null;
    let capturedTempDir = null;

    const fakeSpawn = (exe, args, opts) => {
      capturedExe = exe;
      capturedArgs = args;
      capturedOpts = opts;
      const scriptFile = args[1];
      capturedTempDir = path.dirname(scriptFile);
      const scriptSource = fs.readFileSync(scriptFile, "utf8");
      assert.deepEqual(validateEs3Syntax(scriptSource), []);
      assert.match(scriptSource, /beginUndoGroup/);

      const resultFile = path.join(capturedTempDir, "result.json");
      const child = new EventEmitter();
      child.kill = () => {};
      setTimeout(() => {
        fs.writeFileSync(
          resultFile,
          JSON.stringify({
            ok: true,
            result: { comp: "Main_1080p", layers: 4 },
          }),
          "utf8",
        );
        child.emit("exit", 0);
      }, 25);
      return child;
    };

    const server = new AdobeBridgeServer({
      discoveryFile,
      jobTimeoutMs: 5000,
      spawn: fakeSpawn,
      detect: () => ({
        aftereffects: {
          installed: true,
          version: "2025",
          year: 2025,
          exePath:
            "C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe",
          cliCapable: true,
          scriptingAllowed: true,
          running: true,
        },
        premiere: {
          installed: false,
          version: null,
          year: null,
          exePath: null,
          running: false,
        },
      }),
    });

    const outcome = await server.evalScript("aftereffects", {
      code: 'return { comp: "Main_1080p", layers: 4 };',
      label: "CLI Check",
      undoGroup: true,
    });

    assert.equal(outcome.ok, true);
    assert.equal(outcome.transport, "cli");
    assert.deepEqual(outcome.result, { comp: "Main_1080p", layers: 4 });
    assert.equal(
      capturedExe,
      "C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe",
    );
    assert.equal(capturedArgs[0], "-r");
    assert.equal(capturedOpts.shell, false);
    assert.ok(capturedTempDir);
    assert.equal(
      fs.existsSync(capturedTempDir),
      false,
      "CLI temp dir must be cleaned up in finally",
    );

    // CLI fallback cleans up temp dir on AbortSignal cancellation
    let abortedTempDir = null;
    let killed = false;
    const hangingSpawn = (_exe, args) => {
      abortedTempDir = path.dirname(args[1]);
      const child = new EventEmitter();
      child.kill = () => {
        killed = true;
      };
      return child;
    };
    const abortServer = new AdobeBridgeServer({
      discoveryFile,
      jobTimeoutMs: 5000,
      spawn: hangingSpawn,
      detect: () => ({
        aftereffects: {
          installed: true,
          exePath:
            "C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe",
          running: true,
        },
      }),
    });
    const ac = new AbortController();
    const abortPromise = abortServer.evalScript("aftereffects", {
      code: "return 1;",
      signal: ac.signal,
    });
    await new Promise((r) => setTimeout(r, 25));
    ac.abort();
    await assert.rejects(abortPromise, { name: "AbortError" });
    assert.equal(killed, true);
    assert.ok(abortedTempDir);
    assert.equal(fs.existsSync(abortedTempDir), false);

    // If AE is not running and allowLaunch is false, inspect refuses to cold-boot AE
    const stoppedAeServer = new AdobeBridgeServer({
      discoveryFile,
      spawn: fakeSpawn,
      detect: () => ({
        aftereffects: {
          installed: true,
          exePath:
            "C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe",
          running: false,
        },
      }),
    });
    await assert.rejects(
      stoppedAeServer.inspect("aftereffects"),
      /After Effects is not running/,
    );
  });

  test("defaultDiscoveryFile returns platform-appropriate paths", () => {
    const winPath = defaultDiscoveryFile({
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local" },
      home: "C:\\Users\\Ada",
    });
    assert.equal(
      winPath,
      "C:\\Users\\Ada\\AppData\\Local\\Opensky\\adobe-bridge.json",
    );

    const macPath = defaultDiscoveryFile({
      platform: "darwin",
      env: {},
      home: "/Users/ada",
    });
    assert.equal(
      macPath,
      "/Users/ada/Library/Application Support/Opensky/adobe-bridge.json",
    );

    const linuxPath = defaultDiscoveryFile({
      platform: "linux",
      env: { XDG_RUNTIME_DIR: "/run/user/1000" },
      home: "/home/ada",
    });
    assert.equal(linuxPath, "/run/user/1000/opensky/adobe-bridge.json");
  });
});

describe("app/adobe/installer.js", () => {
  test("installs OpenskyAdobeBridge without touching sibling MCPBridgeCEP and uninstalls safely", (t) => {
    const tempRoot = makeTempDir(t);
    const sourceDir = path.join(tempRoot, "bundled-cep");
    const targetBaseDir = path.join(tempRoot, "extensions");
    const mcpDir = path.join(targetBaseDir, "MCPBridgeCEP");

    fs.mkdirSync(path.join(sourceDir, "CSXS"), { recursive: true });
    fs.writeFileSync(
      path.join(sourceDir, "CSXS", "manifest.xml"),
      '<?xml version="1.0"?><ExtensionManifest ExtensionBundleId="com.opensky.adobe.bridge" ExtensionBundleVersion="1.2.3"></ExtensionManifest>',
    );
    fs.writeFileSync(path.join(sourceDir, "index.html"), "<html>ok</html>");

    fs.mkdirSync(mcpDir, { recursive: true });
    fs.writeFileSync(path.join(mcpDir, "keep.txt"), "do-not-touch");

    const registryCalls = [];
    const res = installAdobeBridge({
      sourceDir,
      targetBaseDir,
      platform: "win32",
      enableDebugMode: true,
      registryWrite: (key, name, value) => {
        registryCalls.push({ key, name, value });
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.version, "1.2.3");
    assert.equal(res.debugModeUpdated, true);
    assert.equal(
      res.installedPath,
      path.join(targetBaseDir, "OpenskyAdobeBridge"),
    );
    assert.equal(
      fs.readFileSync(path.join(res.installedPath, "index.html"), "utf8"),
      "<html>ok</html>",
    );
    assert.equal(
      fs.readFileSync(path.join(mcpDir, "keep.txt"), "utf8"),
      "do-not-touch",
    );
    assert.equal(registryCalls.length, 7);
    assert.equal(registryCalls[0].key, "HKCU\\Software\\Adobe\\CSXS.9");
    assert.equal(registryCalls[6].key, "HKCU\\Software\\Adobe\\CSXS.15");

    // Uninstall removes only OpenskyAdobeBridge and leaves MCPBridgeCEP intact
    const removed = uninstallAdobeBridge({ targetBaseDir });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed, true);
    assert.equal(fs.existsSync(res.installedPath), false);
    assert.equal(
      fs.readFileSync(path.join(mcpDir, "keep.txt"), "utf8"),
      "do-not-touch",
    );

    // Uninstalling when absent succeeds idempotently
    const secondRemove = uninstallAdobeBridge({ targetBaseDir });
    assert.equal(secondRemove.ok, true);
    assert.equal(secondRemove.removed, false);

    // Default bundled app/adobe/cep installs cleanly with verified manifest
    // H3: copyDirSafe uses readFileSync + writeFileSync (never copyFileSync, which fails inside app.asar on Windows)
    const origCopyFileSync = fs.copyFileSync;
    let copyFileSyncCalled = false;
    fs.copyFileSync = (...args) => {
      copyFileSyncCalled = true;
      return origCopyFileSync(...args);
    };
    let bundledInstall;
    try {
      bundledInstall = installAdobeBridge({
        targetBaseDir,
        platform: "win32",
        enableDebugMode: false,
      });
    } finally {
      fs.copyFileSync = origCopyFileSync;
    }
    assert.equal(
      copyFileSyncCalled,
      false,
      "installer must use readFileSync+writeFileSync instead of copyFileSync for app.asar compatibility",
    );
    assert.equal(bundledInstall.ok, true);
    assert.equal(bundledInstall.version, "1.0.0");
    assert.ok(
      fs.existsSync(
        path.join(bundledInstall.installedPath, "CSXS", "manifest.xml"),
      ),
    );
    assert.equal(
      fs.readFileSync(path.join(mcpDir, "keep.txt"), "utf8"),
      "do-not-touch",
    );
  });

  test("refuses invalid source manifest and refuses uninstalling foreign directory", (t) => {
    const tempRoot = makeTempDir(t);
    const badSrc = path.join(tempRoot, "bad-src");
    fs.mkdirSync(path.join(badSrc, "CSXS"), { recursive: true });
    fs.writeFileSync(
      path.join(badSrc, "CSXS", "manifest.xml"),
      '<ExtensionManifest ExtensionBundleId="com.other.extension"/>',
    );

    assert.throws(
      () =>
        installAdobeBridge({
          sourceDir: badSrc,
          targetBaseDir: path.join(tempRoot, "ext"),
          enableDebugMode: false,
        }),
      /com\.opensky\.adobe\.bridge/,
    );

    // Foreign directory placed at OpenskyAdobeBridge cannot be uninstalled
    const extBase = path.join(tempRoot, "ext-foreign");
    const foreign = path.join(extBase, "OpenskyAdobeBridge");
    fs.mkdirSync(path.join(foreign, "CSXS"), { recursive: true });
    fs.writeFileSync(
      path.join(foreign, "CSXS", "manifest.xml"),
      '<ExtensionManifest ExtensionBundleId="com.someone.else"/>',
    );
    assert.throws(
      () => uninstallAdobeBridge({ targetBaseDir: extBase }),
      /com\.opensky\.adobe\.bridge/,
    );
    assert.equal(fs.existsSync(foreign), true);

    assert.equal(
      defaultCepExtensionsDir({
        platform: "darwin",
        home: "/Users/ada",
      }),
      "/Users/ada/Library/Application Support/Adobe/CEP/extensions",
    );
  });
});

describe("app/adobe/detector.js", () => {
  test("detects multi-year Windows installations, prefs, CSXS debug mode, and MCPBridgeCEP", () => {
    const files = new Map([
      [
        "C:\\Program Files\\Adobe\\Adobe After Effects 2024\\Support Files\\AfterFX.exe",
        "",
      ],
      [
        "C:\\Program Files\\Adobe\\Adobe After Effects 2026\\Support Files\\AfterFX.exe",
        "",
      ],
      [
        "C:\\Program Files\\Adobe\\Adobe Premiere Pro 2025\\Adobe Premiere Pro.exe",
        "",
      ],
      [
        "C:\\Users\\Ada\\AppData\\Roaming\\Adobe\\After Effects\\26.0\\Adobe After Effects 26.0 Prefs-indep-general.txt",
        '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"\n',
      ],
      [
        "C:\\Users\\Ada\\AppData\\Roaming\\Adobe\\CEP\\extensions\\OpenskyAdobeBridge\\CSXS\\manifest.xml",
        '<ExtensionManifest ExtensionBundleId="com.opensky.adobe.bridge" ExtensionBundleVersion="1.0.0"/>',
      ],
      [
        "C:\\Users\\Ada\\AppData\\Roaming\\Adobe\\CEP\\extensions\\MCPBridgeCEP",
        "",
      ],
      [
        "C:\\bundled\\manifest.xml",
        '<ExtensionManifest ExtensionBundleId="com.opensky.adobe.bridge" ExtensionBundleVersion="1.0.0"/>',
      ],
    ]);

    const dirs = new Map([
      [
        "C:\\Users\\Ada\\AppData\\Roaming\\Adobe\\After Effects",
        ["24.6", "26.0"],
      ],
      [
        "C:\\Users\\Ada\\AppData\\Roaming\\Adobe\\After Effects\\26.0",
        ["Adobe After Effects 26.0 Prefs-indep-general.txt"],
      ],
    ]);

    const mockFs = {
      existsSync: (p) => files.has(p) || dirs.has(p),
      readFileSync: (p) => {
        if (!files.has(p)) throw new Error("ENOENT: " + p);
        return files.get(p);
      },
      readdirSync: (p) => dirs.get(p) || [],
    };

    const detected = detectAdobeApps({
      platform: "win32",
      env: {
        ProgramFiles: "C:\\Program Files",
        APPDATA: "C:\\Users\\Ada\\AppData\\Roaming",
      },
      home: "C:\\Users\\Ada",
      fsImpl: mockFs,
      bundledManifestPath: "C:\\bundled\\manifest.xml",
      registryRead: (key) => (key.endsWith("CSXS.12") ? "1" : null),
      checkRunning: (exe) => exe === "AfterFX.exe",
    });

    assert.equal(detected.aftereffects.installed, true);
    assert.equal(detected.aftereffects.year, 2026);
    assert.equal(detected.aftereffects.version, "2026");
    assert.equal(detected.aftereffects.cliCapable, true);
    assert.equal(detected.aftereffects.scriptingAllowed, true);
    assert.equal(detected.aftereffects.running, true);

    assert.equal(detected.premiere.installed, true);
    assert.equal(detected.premiere.year, 2025);
    assert.equal(detected.premiere.running, false);

    assert.equal(detected.cep.installed, true);
    assert.equal(detected.cep.upToDate, true);
    assert.equal(detected.cep.debugModeEnabled, true);
    assert.equal(detected.cep.versionsChecked["CSXS.12"], true);
    assert.equal(detected.cep.versionsChecked["CSXS.11"], false);

    assert.equal(detected.otherBridges.mcpBridgeCep, true);
  });

  test("detects macOS installations and outdated CEP version", () => {
    const files = new Map([
      [
        "/Applications/Adobe After Effects 2025/Adobe After Effects 2025.app/Contents/MacOS/After Effects",
        "",
      ],
      [
        "/Users/ada/Library/Preferences/Adobe/After Effects/25.0/Prefs-indep-general.txt",
        '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"\n',
      ],
      [
        "/Users/ada/Library/Application Support/Adobe/CEP/extensions/OpenskyAdobeBridge/CSXS/manifest.xml",
        '<ExtensionManifest ExtensionBundleId="com.opensky.adobe.bridge" ExtensionBundleVersion="0.9.0"/>',
      ],
      [
        "/bundled/manifest.xml",
        '<ExtensionManifest ExtensionBundleId="com.opensky.adobe.bridge" ExtensionBundleVersion="1.0.0"/>',
      ],
    ]);

    const dirs = new Map([
      ["/Users/ada/Library/Preferences/Adobe/After Effects", ["25.0"]],
      [
        "/Users/ada/Library/Preferences/Adobe/After Effects/25.0",
        ["Prefs-indep-general.txt"],
      ],
    ]);

    const mockFs = {
      existsSync: (p) => files.has(p) || dirs.has(p),
      readFileSync: (p) => {
        if (!files.has(p)) throw new Error("ENOENT: " + p);
        return files.get(p);
      },
      readdirSync: (p) => dirs.get(p) || [],
    };

    const detected = detectAdobeApps({
      platform: "darwin",
      env: {},
      home: "/Users/ada",
      fsImpl: mockFs,
      bundledManifestPath: "/bundled/manifest.xml",
      registryRead: () => null,
      checkRunning: false,
    });

    assert.equal(detected.aftereffects.installed, true);
    assert.equal(detected.aftereffects.year, 2025);
    assert.equal(detected.aftereffects.scriptingAllowed, false);
    assert.equal(detected.premiere.installed, false);
    assert.equal(detected.cep.installed, true);
    assert.equal(detected.cep.upToDate, false);
    assert.equal(detected.cep.debugModeEnabled, false);
    assert.equal(detected.otherBridges.mcpBridgeCep, false);

    assert.equal(isRunning("AfterFX.exe & calc"), false);
  });
});

describe("app/adobe/index.js", () => {
  test("createAdobeStudio wires analyzeScript, listRecipes, status, and runScript over live CEP", async (t) => {
    const dir = makeTempDir(t);
    const discoveryFile = path.join(dir, "adobe-bridge.json");
    const logs = [];
    const studio = createAdobeStudio({
      discoveryFile,
      pollTimeoutMs: 2000,
      jobTimeoutMs: 5000,
      detect: () => ({
        aftereffects: {
          installed: true,
          version: "2025",
          year: 2025,
          exePath:
            "C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe",
          cliCapable: true,
          scriptingAllowed: true,
          running: true,
        },
        premiere: {
          installed: false,
          version: null,
          year: null,
          exePath: null,
          running: false,
        },
        cep: {
          installed: true,
          upToDate: true,
          path: "C:\\ext\\OpenskyAdobeBridge",
          debugModeEnabled: true,
          versionsChecked: { "CSXS.12": true },
        },
        otherBridges: { mcpBridgeCep: false },
      }),
      log: (entry) => logs.push(entry),
    });
    t.after(() => studio.stop());

    const aeRecipes = studio.listRecipes("aftereffects");
    assert.ok(Array.isArray(aeRecipes) && aeRecipes.length > 0);
    const firstRecipe = aeRecipes[0];

    const analyzedRaw = studio.analyzeScript({
      app: "aftereffects",
      script: 'system.callSystem("calc");',
    });
    assert.equal(analyzedRaw.risk, "high");
    assert.equal(analyzedRaw.requiresStrictApproval, true);
    assert.equal(analyzedRaw.canAutoAllowUndoable, false);

    // C1: Premiere Pro has no UndoGroup — even when undoGroup:true is passed, resolvedUndoGroup & canAutoAllowUndoable must be false for edits
    const analyzedPremiereEdit = studio.analyzeScript({
      app: "premiere",
      script: 'app.project.activeSequence.name = "Cut 02";',
      undoGroup: true,
    });
    assert.equal(analyzedPremiereEdit.app, "premiere");
    assert.equal(analyzedPremiereEdit.risk, "edit");
    assert.equal(analyzedPremiereEdit.undoGroup, false);
    assert.equal(analyzedPremiereEdit.canAutoAllowUndoable, false);

    const { port } = await studio.start();
    const auth = { Authorization: "Bearer " + studio.bridge.token };

    const reg = await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/register",
      headers: { ...auth, "Content-Type": "application/json" },
      body: { host: "AEFT", hostVersion: "25.0", mode: "panel" },
    });

    const st = studio.status();
    assert.equal(st.running, true);
    assert.equal(st.aftereffects.installed, true);
    assert.equal(st.aftereffects.connected, true);
    assert.equal(st.premiere.connected, false);

    const pollPromise = httpRequest({
      port,
      reqPath: "/v1/poll?clientId=" + reg.json.clientId,
      headers: auth,
    });
    await new Promise((r) => setTimeout(r, 20));

    const runPromise = studio.runScript({
      app: "aftereffects",
      script: "var comp = app.project.activeItem; return { comp: comp.name };",
      label: "Read Active Comp",
      undoGroup: false,
    });

    const pollRes = await pollPromise;
    assert.equal(pollRes.status, 200);
    await httpRequest({
      port,
      method: "POST",
      reqPath: "/v1/result",
      headers: { ...auth, "Content-Type": "application/json" },
      body: {
        clientId: reg.json.clientId,
        jobId: pollRes.json.job.id,
        ok: true,
        result: { comp: "Hero_Comp" },
        durationMs: 7,
      },
    });

    const out = await runPromise;
    assert.equal(out.ok, true);
    assert.equal(out.app, "aftereffects");
    assert.equal(out.risk, "read");
    assert.equal(out.transport, "cep");
    assert.deepEqual(out.result, { comp: "Hero_Comp" });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].ok, true);
    assert.ok(firstRecipe.id);

    // Real recipe compilation via analyzeScript (pick a zero-required-params recipe)
    const noReqRecipe = aeRecipes.find(
      (r) => !Object.values(r.params || {}).some((p) => p && p.required),
    );
    assert.ok(
      noReqRecipe,
      "Expected at least one zero-required-param AE recipe",
    );
    const analyzedRecipe = studio.analyzeScript({
      app: "aftereffects",
      recipe: noReqRecipe.id,
      params: {},
    });
    assert.equal(analyzedRecipe.app, "aftereffects");
    assert.equal(analyzedRecipe.recipe, noReqRecipe.id);
    assert.ok(analyzedRecipe.code.length > 0);
    assert.deepEqual(analyzedRecipe.es3Warnings, []);

    assert.throws(
      () =>
        studio.analyzeScript({
          app: "premiere",
          recipe: noReqRecipe.id,
          params: {},
        }),
      /targets "aftereffects"/,
    );

    // Prompt context & local shortcuts integration
    const promptWithAe = studio.buildPromptContext("aftereffects");
    assert.match(promptWithAe, /ADOBE STUDIO CO-EDITOR MODE/);

    const shortcut = studio.matchLocalShortcut(
      "easy ease",
      "aftereffects",
      "en",
    );
    assert.deepEqual(shortcut, { action: "press", text: "f9" });
    assert.equal(studio.matchLocalShortcut("easy ease", "chrome", "en"), null);
  });
});
