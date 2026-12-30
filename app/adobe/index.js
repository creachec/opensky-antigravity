const os = require("node:os");
const {
  analyzeExtendScript,
  es3JsonPolyfill,
  wrapExtendScript,
  validateEs3Syntax,
  normalizeAdobeApp,
} = require("./security");
const { detectAdobeApps, isRunning } = require("./detector");
const {
  defaultCepExtensionsDir,
  installAdobeBridge,
  uninstallAdobeBridge,
} = require("./installer");
const {
  AdobeBridgeServer,
  defaultDiscoveryFile,
  buildCliInspectScript,
} = require("./bridge");

function tryRequire(relPath) {
  try {
    return require(relPath);
  } catch (err) {
    if (
      err &&
      err.code === "MODULE_NOT_FOUND" &&
      String(err.message || "").includes(relPath)
    ) {
      return null;
    }
    throw err;
  }
}

function mergeRisk(analysis, declaredRisk, undoGroup) {
  if (!declaredRisk) return analysis;
  if (declaredRisk === "high" && analysis.risk !== "high") {
    const reasons = analysis.reasons.slice();
    reasons.push("Recipe is classified as high-risk");
    return {
      risk: "high",
      reasons,
      requiresStrictApproval: true,
      canAutoAllowUndoable: false,
    };
  }
  if (declaredRisk === "edit" && analysis.risk === "read") {
    return {
      risk: "edit",
      reasons: analysis.reasons.slice(),
      requiresStrictApproval: false,
      canAutoAllowUndoable: undoGroup !== false,
    };
  }
  return analysis;
}

function createAdobeStudio({
  discoveryFile,
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  spawn,
  detect,
  log,
  pollTimeoutMs,
  jobTimeoutMs,
  clientTtlMs,
} = {}) {
  let cachedRecipes = null;
  let cachedShortcuts = null;
  let cachedPrompts = null;

  const getRecipes = () => {
    if (!cachedRecipes) cachedRecipes = tryRequire("./recipes");
    return cachedRecipes;
  };
  const getShortcuts = () => {
    if (!cachedShortcuts) cachedShortcuts = tryRequire("./shortcuts");
    return cachedShortcuts;
  };
  const getPrompts = () => {
    if (!cachedPrompts) cachedPrompts = tryRequire("./prompts");
    return cachedPrompts;
  };

  const detectFn =
    typeof detect === "function"
      ? detect
      : () => detectAdobeApps({ platform, env, home });

  const bridge = new AdobeBridgeServer({
    discoveryFile,
    env,
    platform,
    home,
    spawn,
    detect: detectFn,
    pollTimeoutMs,
    jobTimeoutMs,
    clientTtlMs,
  });

  function status() {
    const detected = detectFn();
    const connected = bridge.connectedSummary();
    return {
      aftereffects: {
        ...detected.aftereffects,
        connected: connected.aftereffects.connected,
        mode: connected.aftereffects.mode,
        hostVersion: connected.aftereffects.hostVersion,
        lastSeen: connected.aftereffects.lastSeen,
        bridge: connected.aftereffects,
      },
      premiere: {
        ...detected.premiere,
        connected: connected.premiere.connected,
        mode: connected.premiere.mode,
        hostVersion: connected.premiere.hostVersion,
        lastSeen: connected.premiere.lastSeen,
        bridge: connected.premiere,
      },
      cep: detected.cep,
      otherBridges: detected.otherBridges,
      connected,
      running: bridge.isRunning(),
      port: bridge.port,
      discoveryFile: bridge.discoveryFile,
    };
  }

  function listRecipes(app) {
    const mod = getRecipes();
    if (!mod || typeof mod.listRecipes !== "function") return [];
    const normalized = app ? normalizeAdobeApp(app) : undefined;
    return mod.listRecipes(normalized || undefined);
  }

  function analyzeScript({
    app,
    script,
    recipe,
    params,
    label,
    undoGroup,
  } = {}) {
    let targetApp;
    let code;
    let resolvedLabel;
    let resolvedUndoGroup;
    let declaredRisk = null;

    if (recipe) {
      const mod = getRecipes();
      if (!mod || typeof mod.compileRecipe !== "function") {
        throw new Error("Adobe recipe library is not available.");
      }
      const compiled = mod.compileRecipe(recipe, params || {});
      const requestedApp = app ? normalizeAdobeApp(app) : compiled.app;
      if (requestedApp && requestedApp !== compiled.app) {
        throw new Error(
          'Recipe "' +
            recipe +
            '" targets "' +
            compiled.app +
            '", not "' +
            requestedApp +
            '".',
        );
      }
      targetApp = compiled.app;
      code = compiled.code;
      resolvedLabel = label || compiled.label || recipe;
      resolvedUndoGroup =
        targetApp === "aftereffects" &&
        (undoGroup !== undefined
          ? undoGroup !== false
          : compiled.undoGroup !== false);
      declaredRisk = compiled.risk || null;
    } else {
      targetApp = normalizeAdobeApp(app);
      if (targetApp !== "aftereffects" && targetApp !== "premiere") {
        throw new Error(
          'Unsupported Adobe application: "' +
            String(app || "") +
            '". Expected "aftereffects" or "premiere".',
        );
      }
      if (typeof script !== "string" || !script.trim()) {
        throw new Error("Either recipe or non-empty script must be provided.");
      }
      code = script;
      resolvedLabel = label || "Opensky Action";
      resolvedUndoGroup = targetApp === "aftereffects" && undoGroup !== false;
    }

    const rawAnalysis = analyzeExtendScript(code, {
      undoGroup: resolvedUndoGroup,
    });
    const analysis = mergeRisk(rawAnalysis, declaredRisk, resolvedUndoGroup);
    const es3Warnings = validateEs3Syntax(code);

    return {
      app: targetApp,
      code,
      recipe: recipe || null,
      params: params || null,
      label: resolvedLabel,
      undoGroup: resolvedUndoGroup,
      risk: analysis.risk,
      reasons: analysis.reasons,
      requiresStrictApproval: analysis.requiresStrictApproval,
      canAutoAllowUndoable: analysis.canAutoAllowUndoable,
      es3Warnings,
    };
  }

  async function runScript({
    app,
    script,
    recipe,
    params,
    label,
    undoGroup,
    allowLaunch = false,
    signal,
  } = {}) {
    const analyzed = analyzeScript({
      app,
      script,
      recipe,
      params,
      label,
      undoGroup,
    });

    const execResult = await bridge.evalScript(analyzed.app, {
      code: analyzed.code,
      label: analyzed.label,
      undoGroup: analyzed.undoGroup,
      allowLaunch,
      signal,
    });

    if (typeof log === "function") {
      try {
        log({
          event: "adobe_run_script",
          app: analyzed.app,
          recipe: analyzed.recipe,
          label: analyzed.label,
          risk: analyzed.risk,
          ok: Boolean(execResult.ok),
          transport: execResult.transport,
          durationMs: execResult.durationMs,
        });
      } catch {
        // Never break execution on logger error.
      }
    }

    return {
      ok: Boolean(execResult.ok),
      app: analyzed.app,
      result: execResult.result === undefined ? null : execResult.result,
      error: execResult.error || null,
      line: execResult.line ?? null,
      label: analyzed.label,
      undoGroup: analyzed.undoGroup,
      risk: analyzed.risk,
      reasons: analyzed.reasons,
      requiresStrictApproval: analyzed.requiresStrictApproval,
      durationMs: execResult.durationMs,
      transport: execResult.transport,
    };
  }

  function resolveActiveAdobeApp(activeApp) {
    if (!activeApp) return null;
    if (typeof activeApp === "object") {
      const shortcutsMod = getShortcuts();
      if (shortcutsMod && typeof shortcutsMod.adobeAppFromInfo === "function") {
        return shortcutsMod.adobeAppFromInfo(activeApp);
      }
      return null;
    }
    const normalized = normalizeAdobeApp(activeApp);
    if (normalized === "aftereffects" || normalized === "premiere") {
      return normalized;
    }
    const shortcutsMod = getShortcuts();
    if (shortcutsMod && typeof shortcutsMod.adobeAppFromInfo === "function") {
      return shortcutsMod.adobeAppFromInfo({ name: String(activeApp) });
    }
    return null;
  }

  function buildPromptContext(activeApp, options = {}) {
    const mod = getPrompts();
    if (!mod) return "";
    const resolvedApp = resolveActiveAdobeApp(activeApp);
    const connected = options.connected || bridge.connectedSummary();
    if (typeof mod.adobePromptBlock === "function") {
      return mod.adobePromptBlock({
        activeApp: resolvedApp,
        connected,
        includeRecipes: options.includeRecipes !== false,
      });
    }
    const fn = mod.buildAdobePromptContext || mod.buildPromptContext;
    if (typeof fn !== "function") return "";
    return fn(resolvedApp, { ...options, connected, status: status() });
  }

  function matchLocalShortcut(input, activeApp, language) {
    const mod = getShortcuts();
    if (!mod) return null;
    const resolvedApp = resolveActiveAdobeApp(activeApp);
    if (!resolvedApp) return null;
    const fn =
      mod.matchAdobeCommand || mod.matchAdobeShortcut || mod.matchLocalShortcut;
    if (typeof fn !== "function") return null;
    return fn(input, resolvedApp, language);
  }

  return {
    bridge,
    start: () => bridge.start(),
    stop: () => bridge.stop(),
    status,
    installBridge: (opts = {}) =>
      installAdobeBridge({ platform, env, home, ...opts }),
    uninstallBridge: (opts = {}) =>
      uninstallAdobeBridge({ platform, env, home, ...opts }),
    inspect: (app, opts = {}) => bridge.inspect(app, opts),
    analyzeScript,
    runScript,
    listRecipes,
    buildPromptContext,
    matchLocalShortcut,
  };
}

module.exports = {
  createAdobeStudio,
  analyzeExtendScript,
  es3JsonPolyfill,
  wrapExtendScript,
  validateEs3Syntax,
  detectAdobeApps,
  isRunning,
  defaultCepExtensionsDir,
  installAdobeBridge,
  uninstallAdobeBridge,
  AdobeBridgeServer,
  defaultDiscoveryFile,
  buildCliInspectScript,
};
