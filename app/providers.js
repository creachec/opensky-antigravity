const { languageCode } = require("./languages");
const { localModel, studioId } = require("./local-services");
const { normalizeBaseUrl } = require("./gateway-url");
// “clicks” is from earlier versions. Settings no longer offers it.
const reviewModes = ["matters", "all", "never"];
// Earlier versions also had “clicks”, or saved no answer at all. Both ask only
// when it matters, like a new setup.
const reviewLevel = (config) =>
  reviewModes.includes(config.reviewMode) ? config.reviewMode : "matters";
// 0.8.0 saved “all” for everyone, so it doesn't show what somebody wants. Move
// it once. `asksLess` is false until the bar has said so, and true after that or
// after any choice in Settings, which then stays.
const askLess = (config) =>
  config.reviewMode === "all" && config.asksLess === undefined
    ? { ...config, reviewMode: "matters", asksLess: false }
    : config;
// Speech came to the Linux download later. For people who set up Opensky before
// that, the microphone turns on when they press it, and their own speech server
// goes on.
const setUpBefore = (config, platform = process.platform) =>
  platform === "linux" && !!config.onboarded && !config.speechIncluded;
// Opening the bar starts listening, unless someone turned that off. A live
// conversation sends sound and the screen away, so there it waits for a yes.
const listensOnOpen = (config, { voiceHere, direct }) =>
  config.voice !== false && (config.autoListen ?? (voiceHere && !direct));
const names = {
  openai: "OpenAI",
  google: "Google",
  api: "OpenAI",
  vercel: "Vercel AI Gateway",
  deepseek: "DeepSeek",
  custom: "OpenAI-compatible API",
  openrouter: "OpenRouter",
  trustedrouter: "TrustedRouter",
  routerlive: "OpenRouter",
  gemini: "Google",
};
// Two ways to use one service share its key.
const slots = {
  openai: "secret",
  google: "geminiSecret",
  api: "secret",
  vercel: "gatewaySecret",
  deepseek: "deepseekSecret",
  custom: "customSecret",
  openrouter: "routerSecret",
  trustedrouter: "trustedRouterSecret",
  routerlive: "routerSecret",
  gemini: "geminiSecret",
};
const variables = {
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  api: "OPENAI_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  trustedrouter: "TRUSTEDROUTER_API_KEY",
  routerlive: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
};
// Read only the provider settings we use. Keep credentials out of the
// environment inherited by helpers, browsers and other apps we start.
function takeProviderEnvironment(env) {
  const settings = Object.create(null);
  const names = new Set(Object.values(variables));
  for (const name of [...names, "OPENSKY_CUSTOM_BASE_URL", "OPENSKY_MODEL"]) {
    if (env[name] !== undefined) settings[name] = env[name];
  }
  // Windows names are case-insensitive. A spread copy of process.env isn't.
  for (const name of Object.keys(env)) {
    if (names.has(name.toUpperCase()) || /_API_KEY$/i.test(name))
      delete env[name];
  }
  return settings;
}
const liveModels = {
  gemini: ["gemini-4-live", "gemini-3.8-live"],
  routerlive: ["google/gemini-3.8-live"],
};
// Button names make Gemini Live click worse. Where several buttons share a
// name, it often picks the wrong one. MiniCPM can't click at all.
const sharesNames = (id) => id !== "gemini" && id !== "minicpm";
const defaults = {
  openai: "gpt-6.1-terra",
  google: "gemini-4-neon",
  api: "gpt-realtime-2.1",
  vercel: "openai/gpt-6.1-terra",
  deepseek: "deepseek-flash",
  custom: "",
  openrouter: "openai/gpt-6.1-terra",
  trustedrouter: "anthropic/claude-haiku-5.5",
  gemini: liveModels.gemini[0],
  routerlive: liveModels.routerlive[0],
  here: "qwen3-vl-2b",
  ollama: "qwen3-vl:2b-instruct",
  studio: "",
  minicpm: "MiniCPM-o 4.5",
  chatgpt: "",
  antigravity: "",
};

// Keep existing fallback priority so adding another key does not reroute requests.
function availableKey(config, env = process.env) {
  return [
    "gemini",
    "api",
    "openrouter",
    "vercel",
    "deepseek",
    "trustedrouter",
  ].find((id) => env[variables[id]] || config[slots[id]]);
}
function modelSettings(config, env = process.env) {
  return {
    ...defaults,
    ollama: config.model || defaults.ollama,
    api: env.OPENSKY_MODEL || defaults.api,
    ...config.models,
  };
}
// A custom key only applies to its configured root, including any tenant path.
function customEnvRoot(env) {
  if (!env.OPENSKY_CUSTOM_API_KEY || !env.OPENSKY_CUSTOM_BASE_URL) return "";
  try {
    return normalizeBaseUrl(env.OPENSKY_CUSTOM_BASE_URL);
  } catch {
    return "";
  }
}
// A key set on the computer comes before a saved one, unless somebody entered
// theirs while it was set. Two ways to use one service still share that choice.
function activeVariable(id, config, env) {
  if (
    id === "custom" &&
    (!config.customBaseUrl || config.customBaseUrl !== customEnvRoot(env))
  )
    return null;
  const slot = slots[id];
  if (config[slot] && config.enteredKeys?.includes(slot)) return null;
  return env[variables[id]] ? variables[id] : null;
}
// Without the saved key, the one set on the computer counts again.
function forgetKey(config, slot) {
  const { [slot]: _, enteredKeys = [], ...next } = config;
  const rest = enteredKeys.filter((name) => name !== slot);
  return rest.length ? { ...next, enteredKeys: rest } : next;
}
function credentials(config, env = process.env) {
  const result = Object.fromEntries(
    Object.keys(slots).map((id) => [
      id,
      {
        saved: Boolean(config[slots[id]]),
        env: activeVariable(id, config, env),
      },
    ]),
  );
  result.custom.envBaseUrl = customEnvRoot(env);
  return result;
}
function readKey(id, config, storage, env = process.env) {
  if (!Object.hasOwn(slots, id)) return null;
  const variable = activeVariable(id, config, env);
  if (variable) return env[variable];
  const value = config[slots[id]];
  if (!value) return "";
  const secret = storage.decryptString(Buffer.from(value, "base64"));
  if (id !== "custom") return secret;
  // Also check at use time in case the preferences file was edited directly.
  const prefix = config.customBaseUrl + "\n";
  return secret.startsWith(prefix) ? secret.slice(prefix.length) : "";
}

const antigravityEfforts = ["low", "medium", "high", "xhigh"];
const defaultAntigravityEffort = "medium";
const antigravityEffortNames = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
};
const antigravityAccountPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
function validAntigravityAccount(value) {
  return (
    typeof value === "string" &&
    (value === "" || antigravityAccountPattern.test(value))
  );
}
function validAntigravityEffort(value) {
  return typeof value === "string" && antigravityEfforts.includes(value);
}
function sanitizeAntigravityAccounts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = entry.id;
    if (
      typeof id !== "string" ||
      !id ||
      !validAntigravityAccount(id) ||
      seen.has(id)
    )
      continue;
    seen.add(id);
    const label =
      typeof entry.label === "string" ? entry.label.trim().slice(0, 60) : "";
    result.push({ id, label });
    if (result.length >= 20) break;
  }
  return result;
}
function validModel(id, model) {
  if (typeof model !== "string") return false;
  if (id === "studio") return studioId(model);
  if (id === "minicpm" || id === "here") return model === defaults[id];
  // A custom ID is sent as a JSON string. Gateways can use names like @org/model+vision.
  if (id === "custom")
    return !!model.trim() && /^[^\p{Cc}]{1,256}$/u.test(model);
  return /^[~a-zA-Z0-9._:/-]{1,160}$/.test(model);
}
function saveConfig(config, prefs, storage, env = process.env) {
  const { provider: id, model, key, remove } = prefs;
  if (!Object.hasOwn(defaults, id)) throw Error("Unknown connection.");
  if (!validModel(id, model)) throw Error("Choose a model first.");
  if (id === "ollama" && !localModel(model))
    throw Error("Use a locally installed model.");
  if (liveModels[id] && !liveModels[id].includes(model))
    throw Error("Select a supported Gemini Live model.");
  // Settings resubmits the previous approval level on every save. A new
  // connection or custom API root must not inherit it silently.
  const customRoot = id === "custom" ? normalizeBaseUrl(prefs.baseUrl) : null;
  const connectionChanged =
    !!config.provider &&
    (id !== config.provider ||
      (id === "custom" && customRoot !== config.customBaseUrl));
  let next = {
    ...config,
    provider: id,
    models: { ...config.models, [id]: model },
    slow: !!prefs.slow,
    reviewMode: reviewModes.includes(prefs.reviewMode)
      ? prefs.reviewMode
      : reviewLevel(config),
    shareControls: sharesNames(id) && prefs.shareControls === true,
    localVoice:
      id === "chatgpt" && typeof prefs.localVoice === "boolean"
        ? prefs.localVoice
        : !!config.localVoice,
    speed:
      id === "chatgpt"
        ? ["priority", "ultrafast"].includes(prefs.speed)
          ? prefs.speed
          : ""
        : config.speed,
    language: languageCode(prefs.language ?? config.language),
    preferences: prefs.preferences.slice(0, 3000),
    onboarded: true,
    autoListen:
      typeof prefs.autoListen === "boolean"
        ? prefs.autoListen
        : config.autoListen,
  };
  if (connectionChanged && next.reviewMode === "never")
    next.reviewMode = "matters";
  if (validAntigravityEffort(prefs.antigravityEffort)) {
    next.antigravityEffort = prefs.antigravityEffort;
  } else if (id === "antigravity" || config.antigravityEffort !== undefined) {
    next.antigravityEffort = validAntigravityEffort(config.antigravityEffort)
      ? config.antigravityEffort
      : defaultAntigravityEffort;
  }
  if (validAntigravityAccount(prefs.antigravityAccount)) {
    next.antigravityAccount = prefs.antigravityAccount;
  } else if (id === "antigravity" || config.antigravityAccount !== undefined) {
    next.antigravityAccount = validAntigravityAccount(config.antigravityAccount)
      ? config.antigravityAccount
      : "";
  }
  if (Array.isArray(prefs.antigravityAccounts)) {
    next.antigravityAccounts = sanitizeAntigravityAccounts(
      prefs.antigravityAccounts,
    );
  } else if (Array.isArray(config.antigravityAccounts)) {
    next.antigravityAccounts = sanitizeAntigravityAccounts(
      config.antigravityAccounts,
    );
  }
  if (id === "custom") {
    next.customBaseUrl = customRoot;
    if (config.customBaseUrl !== next.customBaseUrl) {
      next = forgetKey(next, slots.custom);
      if (config.customBaseUrl) next.shareControls = false;
      if (config.customBaseUrl) next.autoListen = false;
    }
  }
  if (slots[id]) {
    const slot = slots[id];
    if (remove) next = forgetKey(next, slot);
    if (key) {
      // Someone who enters a key wants that one, whatever is set already.
      const replaces = activeVariable(id, next, env);
      if (
        id !== "trustedrouter" &&
        id !== "custom" &&
        key.startsWith("sk-tr-v1-")
      )
        throw Error("Choose TrustedRouter for this key.");
      if (id !== "vercel" && id !== "custom" && /^vck[_-]/.test(key))
        throw Error("Choose Vercel AI Gateway for this key.");
      if (id === "vercel" && /^(sk-|AIza|AQ\.|vcp_)/.test(key))
        throw Error("Use a Vercel AI Gateway API key.");
      if (
        ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
        key.startsWith("sk-or-")
      )
        throw Error("Choose OpenRouter for this key.");
      if (
        ["deepseek", "trustedrouter"].includes(id) &&
        key.startsWith("sk-proj-")
      )
        throw Error("Choose OpenAI for this key.");
      if (slot === "routerSecret" && !key.startsWith("sk-or-"))
        throw Error("Use an OpenRouter key beginning with sk-or-.");
      if (["gemini", "google"].includes(id) && key.startsWith("sk-"))
        throw Error("Use a Gemini API key from Google AI Studio.");
      if (
        ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
        /^(AIza|AQ\.)/.test(key)
      )
        throw Error("Choose Google for this key.");
      if (
        !storage.isEncryptionAvailable() ||
        (typeof storage.getSelectedStorageBackend === "function" &&
          storage.getSelectedStorageBackend() === "basic_text")
      )
        throw Error(
          id === "custom"
            ? "Unlock the system key store or set both OPENSKY_CUSTOM_BASE_URL and OPENSKY_CUSTOM_API_KEY."
            : "Unlock the system key store or set " + variables[id] + ".",
        );
      const secret = id === "custom" ? next.customBaseUrl + "\n" + key : key;
      next[slot] = storage.encryptString(secret).toString("base64");
      if (replaces) next.enteredKeys = [...(next.enteredKeys ?? []), slot];
    }
    if (id !== "custom" && !env[variables[id]] && !next[slot] && !remove)
      throw Error("Enter your " + names[id] + " API key.");
    if (remove && !key) next.autoListen = false;
  }
  return next;
}
function codexModels(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (m) =>
        validModel("chatgpt", m?.model) &&
        hasCapability(m.inputModalities, "image") &&
        !m.hidden,
    )
    .map((m) => ({
      id: m.model,
      audio: m.inputModalities.includes("audio"),
      preferred: m.isDefault === true,
      tiers: (Array.isArray(m.serviceTiers) ? m.serviceTiers : [])
        .filter((t) => ["priority", "ultrafast"].includes(t?.id))
        .map((t) => ({
          id: t.id,
          name: typeof t.name === "string" ? t.name : t.id,
        })),
    }))
    .sort(
      (a, b) =>
        Number(b.audio) - Number(a.audio) ||
        Number(b.preferred) - Number(a.preferred),
    );
}
const antigravityOrder = [
  "gemini-helium",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-4-hydrogen",
];
const antigravityVariant = /-(?:low|medium|high|xhigh)$/i;
function antigravityModels(session) {
  if (!session || typeof session !== "object") return [];
  const rank = (id) => {
    const i = antigravityOrder.indexOf(id);
    return i < 0 ? antigravityOrder.length : i;
  };
  const sort = (list) =>
    list.sort(
      (a, b) =>
        rank(a.id) - rank(b.id) ||
        Number(b.preferred) - Number(a.preferred) ||
        a.id.localeCompare(b.id),
    );
  const finalize = (list) => {
    sort(list);
    const helium = list.find((m) => m.id === "gemini-helium");
    if (helium) {
      for (const item of list) item.preferred = item === helium;
    } else if (
      list.length &&
      !list.some((m) => m.preferred) &&
      rank(list[0].id) < antigravityOrder.length
    ) {
      list[0].preferred = true;
    }
    return list;
  };
  if (Array.isArray(session.configOptions)) {
    const option = session.configOptions.find((item) => item?.id === "model");
    if (option && Array.isArray(option.options)) {
      const current =
        typeof option.currentValue === "string" ? option.currentValue : "";
      const flat = option.options.flatMap((entry) =>
        Array.isArray(entry?.options) ? entry.options : [entry],
      );
      const seen = new Set();
      const list = [];
      for (const entry of flat) {
        const id = entry?.value;
        if (!validModel("antigravity", id) || seen.has(id)) continue;
        seen.add(id);
        const name =
          typeof entry.name === "string" && entry.name.trim()
            ? entry.name.trim()
            : id;
        list.push({ id, name, preferred: !!current && id === current });
      }
      if (list.length) return finalize(list);
    }
  }
  const available = session.models?.availableModels;
  if (!Array.isArray(available)) return [];
  const current =
    typeof session.models?.currentModelId === "string"
      ? session.models.currentModelId
      : "";
  const currentBase = current.replace(antigravityVariant, "");
  const valid = available.filter((m) => validModel("antigravity", m?.modelId));
  const rawIds = new Set(valid.map((m) => m.modelId));
  const seen = new Set();
  const list = [];
  for (const entry of valid) {
    const id = entry.modelId;
    const base = id.replace(antigravityVariant, "");
    if (base !== id && rawIds.has(base)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const name =
      typeof entry.name === "string" && entry.name.trim()
        ? entry.name.trim()
        : id;
    list.push({
      id,
      name,
      preferred: !!current && (id === current || id === currentBase),
    });
  }
  return finalize(list);
}
function defaultThoughtLevels() {
  return antigravityEfforts.map((id) => ({
    id,
    name: antigravityEffortNames[id],
    recommended: id === defaultAntigravityEffort,
  }));
}
function antigravityThoughtLevels(session) {
  if (!session || typeof session !== "object") return defaultThoughtLevels();
  const option = Array.isArray(session.configOptions)
    ? session.configOptions.find((item) => item?.id === "thought_level")
    : null;
  if (!option || !Array.isArray(option.options)) return defaultThoughtLevels();
  const flat = option.options.flatMap((entry) =>
    Array.isArray(entry?.options) ? entry.options : [entry],
  );
  const seen = new Set();
  const list = [];
  for (const entry of flat) {
    const id = entry?.value;
    if (!validAntigravityEffort(id) || seen.has(id)) continue;
    seen.add(id);
    const name =
      typeof entry.name === "string" && entry.name.trim()
        ? entry.name.trim()
        : antigravityEffortNames[id];
    list.push({ id, name, recommended: id === defaultAntigravityEffort });
  }
  if (!list.length) return defaultThoughtLevels();
  list.sort(
    (a, b) =>
      antigravityEfforts.indexOf(a.id) - antigravityEfforts.indexOf(b.id),
  );
  return list;
}
// One malformed catalog entry should not hide the other models. Strings also
// have includes(), but only an array can declare individual capabilities.
function hasCapability(list, name) {
  return Array.isArray(list) && list.includes(name);
}
function routerModels(data) {
  return data
    .filter(
      (m) =>
        validModel("openrouter", m?.id) &&
        hasCapability(m.architecture?.input_modalities, "image") &&
        hasCapability(m.supported_parameters, "tools") &&
        !m.id.endsWith(":batch"),
    )
    .map((m) => ({
      id: m.id,
      audio: m.architecture.input_modalities.includes("audio"),
    }))
    .sort(
      (a, b) => Number(b.audio) - Number(a.audio) || a.id.localeCompare(b.id),
    );
}
module.exports = {
  takeProviderEnvironment,
  availableKey,
  modelSettings,
  credentials,
  readKey,
  saveConfig,
  forgetKey,
  validModel,
  hasCapability,
  codexModels,
  antigravityModels,
  antigravityThoughtLevels,
  antigravityEfforts,
  defaultAntigravityEffort,
  validAntigravityAccount,
  validAntigravityEffort,
  routerModels,
  liveModels,
  sharesNames,
  defaults,
  slots,
  reviewModes,
  reviewLevel,
  askLess,
  listensOnOpen,
  setUpBefore,
};
