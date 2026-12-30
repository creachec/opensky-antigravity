const { parseLolCommand } = require("./commands");
const {
  ROLE_PLAYBOOKS,
  normalizeRole,
  parseRole,
  formatRoleGuidance,
} = require("./roles");
const {
  lookupChampionBuild,
  normalizeChampion,
  fetchDdragonCatalog,
  formatBuildForPrompt,
  clearMetaCache,
} = require("./meta");
const {
  buildLolCoachSystemPrompt,
  buildProactiveWatchPrompt,
} = require("./prompts");
const { LolCoachWatcher, parseWatchResponse } = require("./watcher");

function createLolCoach({
  request,
  captureFrame,
  analyzeFrame,
  onStateChange,
  onAlert,
  onError,
  log,
  intervalMs = 3000,
  minAlertGapMs = 10000,
  urgentGapMs = 4500,
  frameDiff,
  delay,
  now = () => Date.now(),
  locale = "pt_BR",
  language = "pt-BR",
} = {}) {
  const state = {
    active: false,
    proactive: true,
    role: "auto",
    champion: "",
    build: null,
    lastAlert: "",
    lookingUpBuild: false,
  };

  let lookupGeneration = 0;
  let buildController = null;

  function snapshot() {
    return {
      active: state.active,
      proactive: state.proactive,
      role: state.role,
      champion: state.champion,
      build: state.build,
      lastAlert: state.lastAlert,
      lookingUpBuild: state.lookingUpBuild,
    };
  }

  function safeLog(entry) {
    if (typeof log !== "function") return;
    try {
      log(entry);
    } catch {
      // Never break coach lifecycle on logger errors.
    }
  }

  function emitState() {
    if (typeof onStateChange !== "function") return;
    try {
      onStateChange(snapshot());
    } catch (err) {
      onError?.(err);
    }
  }

  function abortBuildLookup() {
    lookupGeneration += 1;
    if (buildController) {
      const ctrl = buildController;
      buildController = null;
      ctrl.abort();
    }
    state.lookingUpBuild = false;
  }

  const watcher = new LolCoachWatcher({
    captureFrame,
    analyzeFrame,
    frameDiff,
    intervalMs,
    minAlertGapMs,
    urgentGapMs,
    delay,
    now,
    buildPrompt: ({ lastAlert, elapsedSec }) => {
      const sys = buildLolCoachSystemPrompt({
        role: state.role,
        champion: state.champion,
        buildData: state.build,
        language,
      });
      const watch = buildProactiveWatchPrompt({
        role: state.role,
        champion: state.champion,
        buildData: state.build,
        lastAlert,
        elapsedSec,
        language,
      });
      return `${sys}\n\n${watch}`;
    },
    onContextDetected: async (detected) => {
      if (!state.active || !detected) return;
      const nextRole = detected.role
        ? parseRole(detected.role) || state.role
        : state.role;
      const normalizedChamp = detected.champion
        ? normalizeChampion(detected.champion)?.name || detected.champion
        : state.champion;

      const roleChanged = nextRole && nextRole !== state.role;
      const champChanged =
        normalizedChamp &&
        normalizedChamp.toLowerCase() !== state.champion.toLowerCase();

      if (!roleChanged && !champChanged) return;

      safeLog({
        event: "lol_context_detected",
        role: nextRole,
        champion: normalizedChamp,
      });
      await setContext({
        role: roleChanged ? nextRole : undefined,
        champion: champChanged ? normalizedChamp : undefined,
      });
    },
    onAlert: async (alert) => {
      if (!state.active || !state.proactive) return;
      state.lastAlert = alert.text;
      safeLog({
        event: "lol_alert",
        urgent: Boolean(alert.urgent),
        role: state.role,
        champion: state.champion,
        text: alert.text,
      });
      if (typeof onAlert === "function") {
        await onAlert({
          ...alert,
          role: state.role,
          champion: state.champion,
        });
      }
    },
    onError: (err) => {
      safeLog({
        event: "lol_watcher_error",
        message: String(err?.message || err),
      });
      onError?.(err);
    },
  });

  async function setContext({ role, champion, forceLookup = false } = {}) {
    let nextRole = state.role;
    if (typeof role === "string" && role.trim()) {
      const explicit = parseRole(role);
      nextRole = explicit || normalizeRole(role);
    }

    let nextChampion = state.champion;
    if (typeof champion === "string") {
      const trimmed = champion.trim();
      if (!trimmed) {
        nextChampion = "";
      } else {
        const info = normalizeChampion(trimmed);
        nextChampion = info?.name || trimmed;
      }
    }

    const roleChanged = nextRole !== state.role;
    const champChanged =
      nextChampion.toLowerCase() !== state.champion.toLowerCase();

    if (!roleChanged && !champChanged && !forceLookup) {
      if (!nextChampion || state.build) {
        return snapshot();
      }
    }

    state.role = nextRole;
    state.champion = nextChampion;

    if (!nextChampion) {
      abortBuildLookup();
      state.build = null;
      emitState();
      return snapshot();
    }

    // Check if current build already matches champion + role and not forced.
    const buildMatches =
      !forceLookup &&
      state.build &&
      state.build.champion.toLowerCase() === nextChampion.toLowerCase() &&
      (nextRole === "auto" || state.build.role === nextRole);

    if (buildMatches) {
      emitState();
      return snapshot();
    }

    abortBuildLookup();
    const gen = lookupGeneration;
    const ctrl = new AbortController();
    buildController = ctrl;
    state.lookingUpBuild = true;
    emitState();

    try {
      const build = await lookupChampionBuild({
        champion: nextChampion,
        role: state.role,
        request,
        locale,
        signal: ctrl.signal,
        now,
      });
      if (ctrl.signal.aborted || gen !== lookupGeneration || !state.active) {
        return snapshot();
      }
      state.build = build;
      if (build?.champion) state.champion = build.champion;
      if (state.role === "auto" && build?.role) state.role = build.role;
      safeLog({
        event: "lol_build_loaded",
        champion: state.champion,
        role: state.role,
        source: build?.source || "none",
      });
    } catch (err) {
      if (!ctrl.signal.aborted && gen === lookupGeneration) {
        onError?.(err);
      }
    } finally {
      if (gen === lookupGeneration) {
        if (buildController === ctrl) buildController = null;
        state.lookingUpBuild = false;
        if (state.active) emitState();
      }
    }

    return snapshot();
  }

  async function enable({ role, champion } = {}) {
    const wasActive = state.active;
    state.active = true;
    state.proactive = true;
    if (!wasActive) {
      state.lastAlert = "";
    }

    if (typeof role === "string" && role.trim()) {
      state.role = parseRole(role) || normalizeRole(role);
    }

    const hasChampion =
      typeof champion === "string" && champion.trim().length > 0;
    if (hasChampion) {
      const info = normalizeChampion(champion.trim());
      state.champion = info?.name || champion.trim();
      state.build = null;
    }

    emitState();
    safeLog({
      event: "lol_enabled",
      role: state.role,
      champion: state.champion,
    });

    if (
      typeof captureFrame === "function" &&
      typeof analyzeFrame === "function"
    ) {
      if (!watcher.isRunning()) {
        watcher.start();
      } else if (watcher.isPaused()) {
        watcher.resume();
      }
    }

    if (hasChampion) {
      await setContext({
        role: state.role,
        champion: state.champion,
        forceLookup: true,
      });
    }

    return snapshot();
  }

  async function disable() {
    watcher.stop();
    abortBuildLookup();

    state.active = false;
    state.proactive = true;
    state.role = "auto";
    state.champion = "";
    state.build = null;
    state.lastAlert = "";
    state.lookingUpBuild = false;

    emitState();
    safeLog({ event: "lol_disabled" });
    return snapshot();
  }

  function pauseProactive() {
    if (!state.active) return snapshot();
    state.proactive = false;
    watcher.pause();
    emitState();
    return snapshot();
  }

  function resumeProactive() {
    if (!state.active) return snapshot();
    state.proactive = true;
    if (watcher.isRunning()) {
      watcher.resume();
    } else if (
      typeof captureFrame === "function" &&
      typeof analyzeFrame === "function"
    ) {
      watcher.start();
    }
    emitState();
    return snapshot();
  }

  function getPromptContext(lang = language) {
    if (!state.active) return "";
    return buildLolCoachSystemPrompt({
      role: state.role,
      champion: state.champion,
      buildData: state.build,
      language: lang,
    });
  }

  function handleLocalCommand(input) {
    return parseLolCommand(input, { active: state.active });
  }

  return {
    get state() {
      return snapshot();
    },
    getState: snapshot,
    watcher,
    enable,
    disable,
    setContext,
    pauseProactive,
    resumeProactive,
    getPromptContext,
    handleLocalCommand,
  };
}

module.exports = {
  createLolCoach,
  parseLolCommand,
  ROLE_PLAYBOOKS,
  normalizeRole,
  formatRoleGuidance,
  lookupChampionBuild,
  normalizeChampion,
  fetchDdragonCatalog,
  formatBuildForPrompt,
  clearMetaCache,
  buildLolCoachSystemPrompt,
  buildProactiveWatchPrompt,
  LolCoachWatcher,
  parseWatchResponse,
};
