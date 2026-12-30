const { normalizeRole, parseRole } = require("./roles");

const ALLOWED_HOSTS = Object.freeze(
  new Set([
    "ddragon.leagueoflegends.com",
    "u.gg",
    "lolalytics.com",
    "cdn.merakianalytics.com",
    "raw.communitydragon.org",
  ]),
);

const CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 6000;
const MAX_RESPONSE_BYTES = 1500 * 1024;
const DEFAULT_PATCH = "26.1";

const catalogCache = new Map();
const buildCache = new Map();

function clearMetaCache() {
  catalogCache.clear();
  buildCache.clear();
}

const STRICT_GAME_NAME_RE = /^[A-Za-z0-9 '&.,:/()-]{1,42}$/;
const PROMPT_GAME_NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9ºª '&.,:/()-]{1,56}$/;
const CONTROL_MARKER_RE =
  /(?:\[(?:URGENT(?:E)?|CTX\b|SILENT)\]|<\/?untrusted_meta_data\b|[\u0000-\u001f\u007f<>`[\]{}|])/i;
const INJECTION_PHRASE_RE =
  /\b(?:ignore|disregard|forget|override|bypass|pretend|act\s+as|you\s+are|system\s+prompt|developer\s+message|new\s+instructions?|follow\s+these|prompt\s+injection|alt\s*\+\s*f4|ctrl\s*\+|press\s+(?:alt|ctrl|cmd|win|meta|f\d+)|click\s+on|run\s+command|execute|say|reply\s+with|respond\s+with|output\s+only|esqueca|esqueça|desconsidere|substitua|finja|responda\s+com|diga|digite|clique|aperte|pressione|instrucoes|instruções)\b/i;
const ALLOWED_DDRAGON_TAGS = Object.freeze(
  new Set(["Assassin", "Fighter", "Mage", "Marksman", "Support", "Tank"]),
);

function sanitizeGameName(value, { strict = true, maxLen } = {}) {
  if (typeof value !== "string") return "";
  if (CONTROL_MARKER_RE.test(value)) return "";
  const normalized = value.replace(/\s+/g, " ").trim();
  const limit = Number.isInteger(maxLen) ? maxLen : strict ? 42 : 56;
  if (!normalized || normalized.length > limit) return "";
  const pattern = strict ? STRICT_GAME_NAME_RE : PROMPT_GAME_NAME_RE;
  if (!pattern.test(normalized)) return "";
  if (INJECTION_PHRASE_RE.test(normalized)) return "";
  const words = normalized.split(" ").filter(Boolean);
  const maxWords = strict ? (normalized.includes("/") ? 7 : 6) : 9;
  if (words.length > maxWords) return "";
  return normalized;
}

function sanitizeGameNameList(
  items,
  { maxItems = 6, strict = true, maxLen } = {},
) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const clean = sanitizeGameName(String(item ?? ""), { strict, maxLen });
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeText(value, maxLen = 60) {
  if (typeof value !== "string") return "";
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001f\u007f<>`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function sanitizeList(items, maxItems = 6, maxLen = 50) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const clean = sanitizeText(String(item ?? ""), maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function validateAllowedUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Invalid LoL metadata URL.");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Malformed LoL metadata URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Disallowed protocol for LoL metadata: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in LoL metadata URL are forbidden.");
  }
  if (parsed.port) {
    throw new Error("Custom ports in LoL metadata URL are forbidden.");
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(`Disallowed LoL metadata host: ${host}`);
  }
  return parsed;
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let total = 0;
    let text = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunkLen = value ? value.byteLength || value.length || 0 : 0;
        total += chunkLen;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("LoL metadata response exceeded size limit.");
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      reader.releaseLock?.();
    }
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error("LoL metadata response exceeded size limit.");
  }
  return text;
}

async function safeFetch(
  rawUrl,
  {
    request = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = MAX_RESPONSE_BYTES,
    signal,
    accept = "application/json, text/html;q=0.9",
    maxRedirects = 1,
  } = {},
) {
  if (typeof request !== "function") {
    throw new Error("HTTP fetch implementation unavailable.");
  }
  let currentUrl = validateAllowedUrl(rawUrl).toString();
  let redirectsLeft = Math.max(0, Math.min(2, maxRedirects));

  while (true) {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        controller.abort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await request(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: accept,
          "User-Agent": "Opensky-LoL-Coach/2026 (read-only)",
        },
      });
      if (!response) {
        throw new Error("Empty response from LoL metadata host.");
      }
      const status = Number(response.status ?? 0);
      if (status >= 300 && status < 400) {
        const location = response.headers?.get?.("location");
        if (!location || redirectsLeft <= 0) {
          throw new Error("Redirect rejected for LoL metadata request.");
        }
        const resolved = new URL(location, currentUrl).toString();
        currentUrl = validateAllowedUrl(resolved).toString();
        redirectsLeft -= 1;
        continue;
      }
      if (!response.ok) {
        throw new Error(`LoL metadata request failed with HTTP ${status}.`);
      }
      const contentType = String(
        response.headers?.get?.("content-type") || "",
      ).toLowerCase();
      const text = await readBoundedText(response, maxBytes);
      return { status, contentType, text, url: currentUrl };
    } catch (err) {
      if (timedOut) {
        throw new Error(`LoL metadata request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }
}

function stripKey(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Built-in directory for fast offline champion normalization & default lane mapping.
const KNOWN_CHAMPIONS = Object.freeze([
  { id: "Aatrox", name: "Aatrox", tags: ["Fighter"], defaultRole: "top" },
  {
    id: "Ahri",
    name: "Ahri",
    tags: ["Mage", "Assassin"],
    defaultRole: "mid",
  },
  { id: "Akali", name: "Akali", tags: ["Assassin"], defaultRole: "mid" },
  {
    id: "Alistar",
    name: "Alistar",
    tags: ["Tank", "Support"],
    defaultRole: "support",
  },
  {
    id: "Amumu",
    name: "Amumu",
    tags: ["Tank", "Support"],
    defaultRole: "jungle",
  },
  {
    id: "Ashe",
    name: "Ashe",
    tags: ["Marksman", "Support"],
    defaultRole: "adc",
  },
  {
    id: "AurelionSol",
    name: "Aurelion Sol",
    tags: ["Mage"],
    defaultRole: "mid",
  },
  { id: "Belveth", name: "Bel'Veth", tags: ["Fighter"], defaultRole: "jungle" },
  {
    id: "Blitzcrank",
    name: "Blitzcrank",
    tags: ["Tank", "Support"],
    defaultRole: "support",
  },
  {
    id: "Braum",
    name: "Braum",
    tags: ["Tank", "Support"],
    defaultRole: "support",
  },
  { id: "Caitlyn", name: "Caitlyn", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "Camille",
    name: "Camille",
    tags: ["Fighter", "Assassin"],
    defaultRole: "top",
  },
  {
    id: "Chogath",
    name: "Cho'Gath",
    tags: ["Tank", "Mage"],
    defaultRole: "top",
  },
  {
    id: "Darius",
    name: "Darius",
    tags: ["Fighter", "Tank"],
    defaultRole: "top",
  },
  {
    id: "Diana",
    name: "Diana",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  { id: "Draven", name: "Draven", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "DrMundo",
    name: "Dr. Mundo",
    tags: ["Tank", "Fighter"],
    defaultRole: "top",
  },
  {
    id: "Ekko",
    name: "Ekko",
    tags: ["Assassin", "Mage"],
    defaultRole: "jungle",
  },
  {
    id: "Ezreal",
    name: "Ezreal",
    tags: ["Marksman", "Mage"],
    defaultRole: "adc",
  },
  {
    id: "Fiora",
    name: "Fiora",
    tags: ["Fighter", "Assassin"],
    defaultRole: "top",
  },
  { id: "Galio", name: "Galio", tags: ["Tank", "Mage"], defaultRole: "mid" },
  { id: "Gangplank", name: "Gangplank", tags: ["Fighter"], defaultRole: "top" },
  { id: "Garen", name: "Garen", tags: ["Fighter", "Tank"], defaultRole: "top" },
  {
    id: "Graves",
    name: "Graves",
    tags: ["Marksman", "Fighter"],
    defaultRole: "jungle",
  },
  { id: "Hecarim", name: "Hecarim", tags: ["Fighter"], defaultRole: "jungle" },
  {
    id: "JarvanIV",
    name: "Jarvan IV",
    tags: ["Fighter", "Tank"],
    defaultRole: "jungle",
  },
  { id: "Jax", name: "Jax", tags: ["Fighter"], defaultRole: "top" },
  { id: "Jhin", name: "Jhin", tags: ["Marksman"], defaultRole: "adc" },
  { id: "Jinx", name: "Jinx", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "Kaisa",
    name: "Kai'Sa",
    tags: ["Marksman", "Assassin"],
    defaultRole: "adc",
  },
  {
    id: "Karma",
    name: "Karma",
    tags: ["Mage", "Support"],
    defaultRole: "support",
  },
  {
    id: "Kassadin",
    name: "Kassadin",
    tags: ["Assassin", "Mage"],
    defaultRole: "mid",
  },
  {
    id: "Katarina",
    name: "Katarina",
    tags: ["Assassin", "Mage"],
    defaultRole: "mid",
  },
  {
    id: "Kayn",
    name: "Kayn",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  { id: "Khazix", name: "Kha'Zix", tags: ["Assassin"], defaultRole: "jungle" },
  { id: "KogMaw", name: "Kog'Maw", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "KSante",
    name: "K'Sante",
    tags: ["Tank", "Fighter"],
    defaultRole: "top",
  },
  {
    id: "Leblanc",
    name: "LeBlanc",
    tags: ["Assassin", "Mage"],
    defaultRole: "mid",
  },
  {
    id: "LeeSin",
    name: "Lee Sin",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  {
    id: "Leona",
    name: "Leona",
    tags: ["Tank", "Support"],
    defaultRole: "support",
  },
  { id: "Lissandra", name: "Lissandra", tags: ["Mage"], defaultRole: "mid" },
  {
    id: "Lucian",
    name: "Lucian",
    tags: ["Marksman", "Assassin"],
    defaultRole: "adc",
  },
  {
    id: "Lulu",
    name: "Lulu",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  { id: "Lux", name: "Lux", tags: ["Mage", "Support"], defaultRole: "mid" },
  {
    id: "Malphite",
    name: "Malphite",
    tags: ["Tank", "Mage"],
    defaultRole: "top",
  },
  {
    id: "MasterYi",
    name: "Master Yi",
    tags: ["Assassin", "Fighter"],
    defaultRole: "jungle",
  },
  {
    id: "Milio",
    name: "Milio",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  {
    id: "MissFortune",
    name: "Miss Fortune",
    tags: ["Marksman"],
    defaultRole: "adc",
  },
  {
    id: "MonkeyKing",
    name: "Wukong",
    slug: "wukong",
    tags: ["Fighter", "Tank"],
    defaultRole: "top",
  },
  {
    id: "Mordekaiser",
    name: "Mordekaiser",
    tags: ["Fighter", "Mage"],
    defaultRole: "top",
  },
  {
    id: "Morgana",
    name: "Morgana",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  {
    id: "Nami",
    name: "Nami",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  { id: "Nasus", name: "Nasus", tags: ["Fighter", "Tank"], defaultRole: "top" },
  {
    id: "Nautilus",
    name: "Nautilus",
    tags: ["Tank", "Support"],
    defaultRole: "support",
  },
  {
    id: "Nocturne",
    name: "Nocturne",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  {
    id: "Nunu",
    name: "Nunu & Willump",
    tags: ["Tank", "Mage"],
    defaultRole: "jungle",
  },
  { id: "Orianna", name: "Orianna", tags: ["Mage"], defaultRole: "mid" },
  { id: "Ornn", name: "Ornn", tags: ["Tank"], defaultRole: "top" },
  {
    id: "Pantheon",
    name: "Pantheon",
    tags: ["Fighter", "Assassin"],
    defaultRole: "top",
  },
  {
    id: "Pyke",
    name: "Pyke",
    tags: ["Support", "Assassin"],
    defaultRole: "support",
  },
  { id: "Rakan", name: "Rakan", tags: ["Support"], defaultRole: "support" },
  { id: "RekSai", name: "Rek'Sai", tags: ["Fighter"], defaultRole: "jungle" },
  {
    id: "Renata",
    name: "Renata Glasc",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  {
    id: "Renekton",
    name: "Renekton",
    tags: ["Fighter", "Tank"],
    defaultRole: "top",
  },
  { id: "Sejuani", name: "Sejuani", tags: ["Tank"], defaultRole: "jungle" },
  {
    id: "Senna",
    name: "Senna",
    tags: ["Support", "Marksman"],
    defaultRole: "support",
  },
  {
    id: "Seraphine",
    name: "Seraphine",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  { id: "Sett", name: "Sett", tags: ["Fighter", "Tank"], defaultRole: "top" },
  { id: "Smolder", name: "Smolder", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "Soraka",
    name: "Soraka",
    tags: ["Support", "Mage"],
    defaultRole: "support",
  },
  {
    id: "Sylas",
    name: "Sylas",
    tags: ["Mage", "Assassin"],
    defaultRole: "mid",
  },
  { id: "Syndra", name: "Syndra", tags: ["Mage"], defaultRole: "mid" },
  {
    id: "TahmKench",
    name: "Tahm Kench",
    tags: ["Tank", "Support"],
    defaultRole: "top",
  },
  {
    id: "Thresh",
    name: "Thresh",
    tags: ["Support", "Tank"],
    defaultRole: "support",
  },
  { id: "Tristana", name: "Tristana", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "TwistedFate",
    name: "Twisted Fate",
    tags: ["Mage"],
    defaultRole: "mid",
  },
  {
    id: "Varus",
    name: "Varus",
    tags: ["Marksman", "Mage"],
    defaultRole: "adc",
  },
  {
    id: "Vayne",
    name: "Vayne",
    tags: ["Marksman", "Assassin"],
    defaultRole: "adc",
  },
  { id: "Veigar", name: "Veigar", tags: ["Mage"], defaultRole: "mid" },
  {
    id: "Velkoz",
    name: "Vel'Koz",
    tags: ["Mage", "Support"],
    defaultRole: "mid",
  },
  {
    id: "Vi",
    name: "Vi",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  {
    id: "Viego",
    name: "Viego",
    tags: ["Fighter", "Assassin"],
    defaultRole: "jungle",
  },
  { id: "Viktor", name: "Viktor", tags: ["Mage"], defaultRole: "mid" },
  {
    id: "Vladimir",
    name: "Vladimir",
    tags: ["Mage", "Fighter"],
    defaultRole: "mid",
  },
  {
    id: "Volibear",
    name: "Volibear",
    tags: ["Fighter", "Tank"],
    defaultRole: "top",
  },
  {
    id: "Warwick",
    name: "Warwick",
    tags: ["Fighter", "Tank"],
    defaultRole: "jungle",
  },
  { id: "Xayah", name: "Xayah", tags: ["Marksman"], defaultRole: "adc" },
  {
    id: "XinZhao",
    name: "Xin Zhao",
    tags: ["Fighter", "Tank"],
    defaultRole: "jungle",
  },
  {
    id: "Yasuo",
    name: "Yasuo",
    tags: ["Fighter", "Assassin"],
    defaultRole: "mid",
  },
  {
    id: "Yone",
    name: "Yone",
    tags: ["Fighter", "Assassin"],
    defaultRole: "mid",
  },
  { id: "Zed", name: "Zed", tags: ["Assassin"], defaultRole: "mid" },
]);

const KNOWN_BY_ID = new Map(KNOWN_CHAMPIONS.map((c) => [c.id, c]));
const KNOWN_BY_KEY = new Map();
for (const champ of KNOWN_CHAMPIONS) {
  KNOWN_BY_KEY.set(stripKey(champ.id), champ);
  KNOWN_BY_KEY.set(stripKey(champ.name), champ);
  if (champ.slug) KNOWN_BY_KEY.set(stripKey(champ.slug), champ);
}

const CHAMPION_ALIASES = Object.freeze({
  lee: "LeeSin",
  leesin: "LeeSin",
  kaisa: "Kaisa",
  wukong: "MonkeyKing",
  monkeyking: "MonkeyKing",
  macaco: "MonkeyKing",
  jarvan: "JarvanIV",
  jarvan4: "JarvanIV",
  jarvaniv: "JarvanIV",
  j4: "JarvanIV",
  mf: "MissFortune",
  missfortune: "MissFortune",
  tf: "TwistedFate",
  twistedfate: "TwistedFate",
  mundo: "DrMundo",
  drmundo: "DrMundo",
  yi: "MasterYi",
  masteryi: "MasterYi",
  mestre: "MasterYi",
  mestreyi: "MasterYi",
  asol: "AurelionSol",
  aurelion: "AurelionSol",
  aurelionsol: "AurelionSol",
  kha: "Khazix",
  khazix: "Khazix",
  cho: "Chogath",
  chogath: "Chogath",
  kog: "KogMaw",
  kogmaw: "KogMaw",
  reksai: "RekSai",
  velkoz: "Velkoz",
  belveth: "Belveth",
  ksante: "KSante",
  xin: "XinZhao",
  xinzhao: "XinZhao",
  tk: "TahmKench",
  tahm: "TahmKench",
  tahmkench: "TahmKench",
  renata: "Renata",
  renataglasc: "Renata",
  nunu: "Nunu",
  nunuewillump: "Nunu",
  nunuwillump: "Nunu",
  cait: "Caitlyn",
  ez: "Ezreal",
  kat: "Katarina",
  kata: "Katarina",
  lb: "Leblanc",
  leblanc: "Leblanc",
  morde: "Mordekaiser",
  naut: "Nautilus",
  ori: "Orianna",
  panth: "Pantheon",
  renek: "Renekton",
  sej: "Sejuani",
  trist: "Tristana",
  vlad: "Vladimir",
  voli: "Volibear",
  ww: "Warwick",
  malph: "Malphite",
  blitz: "Blitzcrank",
  morg: "Morgana",
  ali: "Alistar",
  sera: "Seraphine",
  cam: "Camille",
  gp: "Gangplank",
  heca: "Hecarim",
  kass: "Kassadin",
  trynda: "Tryndamere",
  yas: "Yasuo",
});

function buildSlugForId(id, name) {
  if (id === "MonkeyKing") return "wukong";
  return stripKey(id || name);
}

function normalizeChampion(name, catalog = null) {
  const cleaned = sanitizeText(String(name ?? ""), 48);
  if (!cleaned) return null;
  const key = stripKey(cleaned);
  if (!key) return null;

  const aliasId = Object.hasOwn(CHAMPION_ALIASES, key)
    ? CHAMPION_ALIASES[key]
    : null;

  if (catalog && catalog.byId) {
    const direct =
      (aliasId && catalog.byId.get(aliasId)) ||
      catalog.byKey?.get(key) ||
      catalog.byId.get(cleaned);
    if (direct) {
      const known = KNOWN_BY_ID.get(direct.id);
      return {
        id: direct.id,
        name: direct.name,
        slug: known?.slug || buildSlugForId(direct.id, direct.name),
        tags: Array.isArray(direct.tags) ? direct.tags : known?.tags || [],
        defaultRole: known?.defaultRole || inferRoleFromTags(direct.tags),
      };
    }
  }

  const fromKnown =
    (aliasId && KNOWN_BY_ID.get(aliasId)) || KNOWN_BY_KEY.get(key);
  if (fromKnown) {
    return {
      id: fromKnown.id,
      name: fromKnown.name,
      slug: fromKnown.slug || buildSlugForId(fromKnown.id, fromKnown.name),
      tags: fromKnown.tags.slice(),
      defaultRole: fromKnown.defaultRole,
    };
  }

  if (aliasId) {
    return {
      id: aliasId,
      name: aliasId,
      slug: buildSlugForId(aliasId, aliasId),
      tags: [],
      defaultRole: "auto",
    };
  }

  const titleCased = cleaned
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ""))
    .join(" ");
  const fallbackId = titleCased.replace(/[^a-zA-Z0-9]/g, "");
  if (!fallbackId) return null;
  return {
    id: fallbackId,
    name: titleCased,
    slug: fallbackId.toLowerCase(),
    tags: [],
    defaultRole: "auto",
  };
}

function inferRoleFromTags(tags) {
  const list = Array.isArray(tags) ? tags : [];
  if (list.includes("Marksman")) return "adc";
  if (list.includes("Support")) return "support";
  if (list.includes("Mage")) return "mid";
  if (list.includes("Assassin")) return "mid";
  if (list.includes("Tank")) return "top";
  if (list.includes("Fighter")) return "top";
  return "mid";
}

function sanitizeLocale(locale) {
  if (typeof locale === "string" && /^[a-z]{2}_[A-Z]{2}$/.test(locale)) {
    return locale;
  }
  return "pt_BR";
}

async function fetchDdragonCatalog({
  request = globalThis.fetch,
  locale = "pt_BR",
  force = false,
  signal,
  now = Date.now,
} = {}) {
  const safeLocale = sanitizeLocale(locale);
  const cached = catalogCache.get(safeLocale);
  if (!force && cached && now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.catalog;
  }

  const versionsRes = await safeFetch(
    "https://ddragon.leagueoflegends.com/api/versions.json",
    { request, signal, accept: "application/json" },
  );
  const versions = JSON.parse(versionsRes.text);
  const version = Array.isArray(versions)
    ? versions.find((v) => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v))
    : null;
  if (!version) {
    throw new Error("Could not resolve latest Data Dragon version.");
  }

  const champRes = await safeFetch(
    `https://ddragon.leagueoflegends.com/cdn/${version}/data/${safeLocale}/champion.json`,
    { request, signal, accept: "application/json" },
  );
  const payload = JSON.parse(champRes.text);
  const data = payload?.data;
  if (!data || typeof data !== "object") {
    throw new Error("Invalid Data Dragon champion catalog payload.");
  }

  const byId = new Map();
  const byKey = new Map();
  const list = [];
  for (const entry of Object.values(data)) {
    if (!entry || typeof entry.id !== "string") continue;
    const safeId = entry.id.trim();
    if (!/^[A-Za-z0-9]{2,24}$/.test(safeId)) continue;
    const safeName =
      sanitizeGameName(String(entry.name || safeId), {
        strict: false,
        maxLen: 36,
      }) || safeId;
    const safeTags = Array.isArray(entry.tags)
      ? entry.tags.filter((t) => ALLOWED_DDRAGON_TAGS.has(t)).slice(0, 4)
      : [];
    const item = {
      id: safeId,
      name: safeName,
      title: sanitizeText(entry.title || "", 60),
      tags: safeTags,
      key: /^\d{1,6}$/.test(String(entry.key || "")) ? String(entry.key) : "",
    };
    byId.set(item.id, item);
    byKey.set(stripKey(item.id), item);
    byKey.set(stripKey(item.name), item);
    list.push(item);
  }

  const catalog = { version, locale: safeLocale, byId, byKey, list };
  catalogCache.set(safeLocale, { fetchedAt: now(), catalog });
  return catalog;
}

const SITUATIONAL_PRESETS = Object.freeze({
  ap: Object.freeze({
    antiHeal: "Morellonomicon",
    armor: "Zhonya's Hourglass",
    magicResist: "Banshee's Veil",
    defensive: "Zhonya's Hourglass",
    pen: "Void Staff / Cryptbloom",
  }),
  adBruiser: Object.freeze({
    antiHeal: "Chempunk Chainsword",
    armor: "Death's Dance",
    magicResist: "Maw of Malmortius",
    defensive: "Sterak's Gage / Guardian Angel",
    pen: "Black Cleaver / Serylda's Grudge",
  }),
  adAssassin: Object.freeze({
    antiHeal: "Chempunk Chainsword",
    armor: "Death's Dance / Edge of Night",
    magicResist: "Maw of Malmortius",
    defensive: "Edge of Night / Guardian Angel",
    pen: "Serylda's Grudge / Lord Dominik's Regards",
  }),
  marksman: Object.freeze({
    antiHeal: "Mortal Reminder",
    armor: "Guardian Angel",
    magicResist: "Maw of Malmortius / Wit's End",
    defensive: "Mercurial Scimitar / Bloodthirster",
    pen: "Lord Dominik's Regards",
  }),
  tank: Object.freeze({
    antiHeal: "Thornmail",
    armor: "Frozen Heart / Randuin's Omen",
    magicResist: "Kaenic Rookern / Force of Nature",
    defensive: "Jak'Sho, The Protean",
    pen: "Abyssal Mask / Black Cleaver",
  }),
  enchanter: Object.freeze({
    antiHeal: "Morellonomicon",
    armor: "Zhonya's Hourglass / Locket of the Iron Solari",
    magicResist: "Mikael's Blessing",
    defensive: "Redemption / Mikael's Blessing",
    pen: "Imperial Mandate",
  }),
});

function makeBuild({
  role,
  runes,
  summoners,
  skillOrder,
  startingItems,
  boots,
  coreItems,
  situational,
  bansOrCounters,
}) {
  return {
    role,
    runes,
    summoners,
    skillOrder,
    startingItems,
    boots,
    coreItems,
    situationalItems:
      typeof situational === "string"
        ? { ...SITUATIONAL_PRESETS[situational] }
        : { ...SITUATIONAL_PRESETS.adBruiser, ...situational },
    bansOrCounters,
  };
}

// High-elo Season 2026 curated champion builds for top popular champions.
const CURATED_CHAMPION_BUILDS = Object.freeze({
  Ahri: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Taste of Blood", "Grisly Mementos", "Ultimate Hunter"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Manaflow Band", "Transcendence"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes (Tier-3 Mid Quest)",
    coreItems: ["Malignance", "Lich Bane", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Yasuo", "Syndra", "Galio"],
  }),
  Yasuo: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Second Wind", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (Tier-3 Mid Quest)",
    coreItems: [
      "Blade of the Ruined King",
      "Immortal Shieldbow",
      "Infinity Edge",
    ],
    situational: "adBruiser",
    bansOrCounters: ["Renekton", "Pantheon", "Lissandra"],
  }),
  Yone: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Absorb Life", "Legend: Alacrity", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Second Wind", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Shield", "Health Potion"],
    boots: "Berserker's Greaves",
    coreItems: [
      "Blade of the Ruined King",
      "Immortal Shieldbow",
      "Infinity Edge",
    ],
    situational: "adBruiser",
    bansOrCounters: ["Renekton", "Vex", "Pantheon"],
  }),
  Zed: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Taste of Blood", "Grisly Mementos", "Ultimate Hunter"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Transcendence", "Scorch"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["Long Sword", "Refillable Potion"],
    boots: "Ionian Boots of Lucidity",
    coreItems: ["Voltaic Cyclosword", "Opportunity", "Serylda's Grudge"],
    situational: "adAssassin",
    bansOrCounters: ["Lissandra", "Malphite", "Galio"],
  }),
  Syndra: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Inspiration",
      keystone: "First Strike",
      primaryRunes: ["Magical Footwear", "Triple Tonic", "Cosmic Insight"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Transcendence", "Gathering Storm"],
      shards: ["Ability Haste", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes (Tier-3 Mid Quest)",
    coreItems: ["Luden's Companion", "Shadowflame", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Fizz", "Ekko", "Kassadin"],
  }),
  Orianna: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Summon Aery",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes (Tier-3 Mid Quest)",
    coreItems: ["Archangel's Staff", "Liandry's Torment", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Syndra", "Xerath", "Kassadin"],
  }),
  Lux: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Arcane Comet",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Domination",
      secondaryRunes: ["Cheap Shot", "Ultimate Hunter"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "E > Q > W",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes",
    coreItems: ["Malignance", "Horizon Focus", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Yasuo", "Zed", "Fizz"],
  }),
  Katarina: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Haste", "Last Stand"],
      secondaryTree: "Domination",
      secondaryRunes: ["Sudden Impact", "Relentless Hunter"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Sorcerer's Shoes",
    coreItems: ["Nashor's Tooth", "Shadowflame", "Zhonya's Hourglass"],
    situational: "ap",
    bansOrCounters: ["Galio", "Lissandra", "Kassadin"],
  }),
  Akali: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Sudden Impact", "Grisly Mementos", "Ultimate Hunter"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Second Wind", "Overgrowth"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Shield", "Health Potion"],
    boots: "Sorcerer's Shoes",
    coreItems: ["Lich Bane", "Shadowflame", "Zhonya's Hourglass"],
    situational: "ap",
    bansOrCounters: ["Galio", "Lissandra", "Vex"],
  }),
  Viktor: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Summon Aery",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Shield Bash"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "E > Q > W",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes (Tier-3 Mid Quest)",
    coreItems: ["Blackfire Torch", "Liandry's Torment", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Syndra", "Kassadin", "Ekko"],
  }),
  Sylas: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Sudden Impact", "Grisly Mementos", "Ultimate Hunter"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Second Wind", "Overgrowth"],
      shards: ["Ability Haste", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "W > E > Q",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Ionian Boots of Lucidity",
    coreItems: ["Lich Bane", "Shadowflame", "Zhonya's Hourglass"],
    situational: "ap",
    bansOrCounters: ["Cassiopeia", "Galio", "Vex"],
  }),
  Leblanc: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Sudden Impact", "Grisly Mementos", "Ultimate Hunter"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Manaflow Band", "Transcendence"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "W > Q > E",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes",
    coreItems: ["Luden's Companion", "Shadowflame", "Rabadon's Deathcap"],
    situational: "ap",
    bansOrCounters: ["Galio", "Lissandra", "Malzahar"],
  }),
  TwistedFate: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Domination",
      keystone: "Electrocute",
      primaryRunes: ["Taste of Blood", "Grisly Mementos", "Relentless Hunter"],
      secondaryTree: "Inspiration",
      secondaryRunes: [
        "Minion Dematerializer / Biscuit Delivery",
        "Cosmic Insight",
      ],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Boots of Swiftness (Tier-3 Mid Quest)",
    coreItems: ["Rod of Ages", "Lich Bane", "Rapid Firecannon"],
    situational: "ap",
    bansOrCounters: ["Yasuo", "Sylas", "Fizz"],
  }),
  AurelionSol: makeBuild({
    role: "mid",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Arcane Comet",
      primaryRunes: ["Manaflow Band", "Transcendence", "Gathering Storm"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Overgrowth"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Sorcerer's Shoes",
    coreItems: [
      "Rylai's Crystal Scepter",
      "Liandry's Torment",
      "Blackfire Torch",
    ],
    situational: "ap",
    bansOrCounters: ["Fizz", "Yone", "Kassadin"],
  }),

  // Jungle
  LeeSin: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > W > E",
    startingItems: ["Scorchclaw Pup", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Sundered Sky", "Eclipse", "Black Cleaver"],
    situational: "adBruiser",
    bansOrCounters: ["Poppy", "Kindred", "Taliyah"],
  }),
  Viego: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Gustwalker Hatchling", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Trinity Force", "Collector / Sundered Sky", "Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Kindred", "Rammus", "Jax"],
  }),
  Graves: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Domination",
      keystone: "Dark Harvest",
      primaryRunes: ["Sudden Impact", "Grisly Mementos", "Treasure Hunter"],
      secondaryTree: "Precision",
      secondaryRunes: ["Legend: Alacrity", "Coup de Grace"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Gustwalker Hatchling", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: [
      "Youmuu's Ghostblade",
      "The Collector",
      "Lord Dominik's Regards",
    ],
    situational: "adAssassin",
    bansOrCounters: ["Lillia", "Amumu", "Evelynn"],
  }),
  Khazix: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Domination",
      keystone: "Dark Harvest",
      primaryRunes: ["Sudden Impact", "Grisly Mementos", "Treasure Hunter"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > W > E",
    startingItems: ["Gustwalker Hatchling", "Health Potion"],
    boots: "Ionian Boots of Lucidity",
    coreItems: ["Youmuu's Ghostblade", "Profane Hydra", "Serylda's Grudge"],
    situational: "adAssassin",
    bansOrCounters: ["Rengar", "Lee Sin", "Poppy"],
  }),
  JarvanIV: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Haste", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Mossstomper Seedling", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Eclipse", "Sundered Sky", "Frozen Heart / Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Poppy", "Graves", "Kindred"],
  }),
  Vi: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Mossstomper Seedling", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Sundered Sky", "Black Cleaver", "Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Morgana", "Olaf", "Nocturne"],
  }),
  Nocturne: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
      secondaryTree: "Domination",
      secondaryRunes: ["Sudden Impact", "Ultimate Hunter"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Scorchclaw Pup", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Stridebreaker", "Experimental Hexplate", "Death's Dance"],
    situational: "adBruiser",
    bansOrCounters: ["Rammus", "Jax", "Udyr"],
  }),
  MasterYi: makeBuild({
    role: "jungle",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
      secondaryTree: "Domination",
      secondaryRunes: ["Sudden Impact", "Treasure Hunter"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Smite"],
    skillOrder: "Q > E > W",
    startingItems: ["Gustwalker Hatchling", "Health Potion"],
    boots: "Berserker's Greaves",
    coreItems: [
      "Blade of the Ruined King",
      "Guinsoo's Rageblade",
      "Kraken Slayer",
    ],
    situational: "adBruiser",
    bansOrCounters: ["Rammus", "Jax", "Amumu"],
  }),

  // Top
  Darius: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Last Stand"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Nimbus Cloak", "Celerity"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ghost"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Stridebreaker", "Sterak's Gage", "Dead Man's Plate"],
    situational: "adBruiser",
    bansOrCounters: ["Vayne", "Quinn", "Yorick"],
  }),
  Garen: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Haste", "Last Stand"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Nimbus Cloak", "Celerity"],
      shards: ["Adaptive Force", "Move Speed", "Health Scaling"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "E > Q > W",
    startingItems: ["Doran's Shield", "Health Potion"],
    boots: "Berserker's Greaves / Boots of Swiftness",
    coreItems: ["Stridebreaker", "Phantom Dancer", "Dead Man's Plate"],
    situational: "adBruiser",
    bansOrCounters: ["Camille", "Kayle", "Vayne"],
  }),
  Aatrox: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Haste", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Revitalize"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Spear of Shojin", "Sundered Sky", "Death's Dance"],
    situational: "adBruiser",
    bansOrCounters: ["Irelia", "Fiora", "Malphite"],
  }),
  Camille: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Resolve",
      keystone: "Grasp of the Undying",
      primaryRunes: ["Shield Bash", "Bone Plating", "Overgrowth"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Teleport", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Trinity Force", "Ravenous Hydra", "Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Jax", "Renekton", "Poppy"],
  }),
  Mordekaiser: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Haste", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Revitalize"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Shield", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Rylai's Crystal Scepter", "Riftmaker", "Liandry's Torment"],
    situational: "tank",
    bansOrCounters: ["Olaf", "Fiora", "Vayne"],
  }),
  Jax: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Resolve",
      keystone: "Grasp of the Undying",
      primaryRunes: ["Demolish", "Bone Plating", "Overgrowth"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "W > E > Q",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: [
      "Trinity Force",
      "Sundered Sky",
      "Zhonya's Hourglass / Sterak's Gage",
    ],
    situational: "adBruiser",
    bansOrCounters: ["Malphite", "Gragas", "Kennen"],
  }),
  Renekton: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Press the Attack",
      primaryRunes: ["Triumph", "Legend: Haste", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Eclipse", "Black Cleaver", "Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Illaoi", "Quinn", "Garen"],
  }),
  Malphite: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Arcane Comet",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Second Wind", "Overgrowth"],
      shards: ["Ability Haste", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Ring", "Health Potion x2"],
    boots: "Plated Steelcaps",
    coreItems: ["Sunfire Aegis", "Thornmail", "Frozen Heart"],
    situational: "tank",
    bansOrCounters: ["Sylas", "Mordekaiser", "Gwen"],
  }),
  MonkeyKing: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Trinity Force", "Sundered Sky", "Black Cleaver"],
    situational: "adBruiser",
    bansOrCounters: ["Mordekaiser", "Malphite", "Rumble"],
  }),
  DrMundo: makeBuild({
    role: "top",
    runes: {
      primaryTree: "Resolve",
      keystone: "Grasp of the Undying",
      primaryRunes: ["Demolish", "Second Wind", "Overgrowth"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Approach Velocity"],
      shards: ["Attack Speed", "Health Scaling", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Shield", "Health Potion"],
    boots: "Boots of Swiftness",
    coreItems: ["Warmog's Armor", "Heartsteel", "Overlord's Bloodmail"],
    situational: "tank",
    bansOrCounters: ["Gwen", "Aatrox", "Fiora"],
  }),

  // ADC / Bot
  Jinx: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Absorb Life", "Legend: Bloodline", "Cut Down"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Cash Back / Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
    coreItems: ["Yun Tal Wildarrows", "Runaan's Hurricane", "Infinity Edge"],
    situational: "marksman",
    bansOrCounters: ["Draven", "Lucian", "Nautilus"],
  }),
  Kaisa: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
    coreItems: ["Kraken Slayer", "Guinsoo's Rageblade", "Nashor's Tooth"],
    situational: "marksman",
    bansOrCounters: ["Caitlyn", "Draven", "Kog'Maw"],
  }),
  Ezreal: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Press the Attack",
      primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Ionian Boots of Lucidity (7º slot dedicado Bot Quest)",
    coreItems: ["Trinity Force", "Muramana", "Serylda's Grudge"],
    situational: "marksman",
    bansOrCounters: ["Draven", "Vayne", "Sivir"],
  }),
  Caitlyn: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Fleet Footwork",
      primaryRunes: ["Absorb Life", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Absolute Focus", "Gathering Storm"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
    coreItems: ["The Collector", "Infinity Edge", "Rapid Firecannon"],
    situational: "marksman",
    bansOrCounters: ["Ashe", "Jhin", "Blitzcrank"],
  }),
  MissFortune: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Press the Attack",
      primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Boots of Swiftness (7º slot dedicado Bot Quest)",
    coreItems: ["Bloodthirster", "Essence Reaver", "Infinity Edge"],
    situational: "marksman",
    bansOrCounters: ["Yasuo", "Braum", "Tristana"],
  }),
  Jhin: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Fleet Footwork",
      primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Sorcery",
      secondaryRunes: ["Celerity", "Gathering Storm"],
      shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Boots of Swiftness (7º slot dedicado Bot Quest)",
    coreItems: ["The Collector", "Infinity Edge", "Rapid Firecannon"],
    situational: "marksman",
    bansOrCounters: ["Tristana", "Draven", "Nautilus"],
  }),
  Ashe: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Presence of Mind", "Legend: Alacrity", "Cut Down"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Approach Velocity", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "W > Q > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
    coreItems: ["Kraken Slayer", "Phantom Dancer", "Infinity Edge"],
    situational: "marksman",
    bansOrCounters: ["Nautilus", "Draven", "Nocturne"],
  }),
  Lucian: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Press the Attack",
      primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Coup de Grace"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Barrier"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Ionian Boots of Lucidity (7º slot dedicado Bot Quest)",
    coreItems: ["Essence Reaver", "Navori Flickerblade", "Infinity Edge"],
    situational: "marksman",
    bansOrCounters: ["Caitlyn", "Draven", "Ashe"],
  }),
  Vayne: makeBuild({
    role: "adc",
    runes: {
      primaryTree: "Precision",
      keystone: "Lethal Tempo",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Cut Down"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Ghost"],
    skillOrder: "Q > W > E",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
    coreItems: ["Blade of the Ruined King", "Guinsoo's Rageblade", "Terminus"],
    situational: "marksman",
    bansOrCounters: ["Caitlyn", "Draven", "Miss Fortune"],
  }),

  // Support
  Thresh: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Resolve",
      keystone: "Aftershock",
      primaryRunes: ["Font of Life", "Bone Plating", "Unflinching"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
      shards: ["Ability Haste", "Move Speed", "Health Flat"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Boots of Swiftness / Plated Steelcaps",
    coreItems: [
      "Celestial Opposition",
      "Locket of the Iron Solari",
      "Knight's Vow",
    ],
    situational: "tank",
    bansOrCounters: ["Morgana", "Zyra", "Braum"],
  }),
  Nautilus: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Resolve",
      keystone: "Aftershock",
      primaryRunes: ["Font of Life", "Bone Plating", "Overgrowth"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Hextech Flashtraption", "Cosmic Insight"],
      shards: ["Ability Haste", "Health Scaling", "Health Flat"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > W > E",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Symbiotic Soles / Plated Steelcaps",
    coreItems: [
      "Solstice Sleigh",
      "Locket of the Iron Solari",
      "Zeke's Convergence",
    ],
    situational: "tank",
    bansOrCounters: ["Morgana", "Taric", "Braum"],
  }),
  Leona: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Resolve",
      keystone: "Aftershock",
      primaryRunes: ["Font of Life", "Bone Plating", "Overgrowth"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
      shards: ["Ability Haste", "Health Scaling", "Health Flat"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "W > E > Q",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: [
      "Celestial Opposition",
      "Locket of the Iron Solari",
      "Knight's Vow",
    ],
    situational: "tank",
    bansOrCounters: ["Morgana", "Janna", "Thresh"],
  }),
  Lulu: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Summon Aery",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Revitalize"],
      shards: ["Ability Haste", "Adaptive Force", "Health Flat"],
    },
    summoners: ["Flash", "Exhaust"],
    skillOrder: "E > W > Q",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Ionian Boots of Lucidity",
    coreItems: ["Dream Maker", "Ardent Censer", "Moonstone Renewer"],
    situational: "enchanter",
    bansOrCounters: ["Blitzcrank", "Nautilus", "Pyke"],
  }),
  Nami: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Summon Aery",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Revitalize"],
      shards: ["Ability Haste", "Adaptive Force", "Health Flat"],
    },
    summoners: ["Flash", "Exhaust"],
    skillOrder: "W > E > Q",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Ionian Boots of Lucidity",
    coreItems: ["Dream Maker", "Imperial Mandate", "Moonstone Renewer"],
    situational: "enchanter",
    bansOrCounters: ["Blitzcrank", "Pyke", "Nautilus"],
  }),
  Morgana: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Sorcery",
      keystone: "Arcane Comet",
      primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
      secondaryTree: "Inspiration",
      secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
      shards: ["Ability Haste", "Adaptive Force", "Health Flat"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Ionian Boots of Lucidity",
    coreItems: [
      "Zaz'Zak's Realmspike",
      "Zhonya's Hourglass",
      "Liandry's Torment",
    ],
    situational: "ap",
    bansOrCounters: ["Karma", "Lux", "Vel'Koz"],
  }),
  Blitzcrank: makeBuild({
    role: "support",
    runes: {
      primaryTree: "Inspiration",
      keystone: "Glacial Augment",
      primaryRunes: [
        "Hextech Flashtraption",
        "Biscuit Delivery",
        "Cosmic Insight",
      ],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Unflinching"],
      shards: ["Ability Haste", "Move Speed", "Health Flat"],
    },
    summoners: ["Flash", "Ignite"],
    skillOrder: "Q > E > W",
    startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
    boots: "Boots of Swiftness",
    coreItems: ["Solstice Sleigh", "Trailblazer", "Locket of the Iron Solari"],
    situational: "tank",
    bansOrCounters: ["Morgana", "Alistar", "Leona"],
  }),
});

function buildArchetypeFallback(champInfo, effectiveRole) {
  const tags = Array.isArray(champInfo.tags) ? champInfo.tags : [];
  const isMage = tags.includes("Mage");
  const isAssassin = tags.includes("Assassin");
  const isTank = tags.includes("Tank");
  const isMarksman = tags.includes("Marksman");
  const isSupport = tags.includes("Support");

  if (effectiveRole === "adc" || (effectiveRole === "auto" && isMarksman)) {
    return makeBuild({
      role: "adc",
      runes: {
        primaryTree: "Precision",
        keystone: "Lethal Tempo",
        primaryRunes: ["Presence of Mind", "Legend: Bloodline", "Cut Down"],
        secondaryTree: "Inspiration",
        secondaryRunes: ["Magical Footwear", "Biscuit Delivery"],
        shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
      },
      summoners: ["Flash", "Barrier"],
      skillOrder: "Q > W > E",
      startingItems: ["Doran's Blade", "Health Potion"],
      boots: "Berserker's Greaves (7º slot dedicado Bot Quest)",
      coreItems: ["Kraken Slayer", "Phantom Dancer", "Infinity Edge"],
      situational: "marksman",
      bansOrCounters: ["Draven", "Nautilus", "Caitlyn"],
    });
  }

  if (effectiveRole === "support" || (effectiveRole === "auto" && isSupport)) {
    if (isTank) {
      return makeBuild({
        role: "support",
        runes: {
          primaryTree: "Resolve",
          keystone: "Aftershock",
          primaryRunes: ["Font of Life", "Bone Plating", "Overgrowth"],
          secondaryTree: "Inspiration",
          secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
          shards: ["Ability Haste", "Health Scaling", "Health Flat"],
        },
        summoners: ["Flash", "Ignite"],
        skillOrder: "Q > W > E",
        startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
        boots: "Plated Steelcaps / Boots of Swiftness",
        coreItems: [
          "Solstice Sleigh",
          "Locket of the Iron Solari",
          "Knight's Vow",
        ],
        situational: "tank",
        bansOrCounters: ["Morgana", "Braum", "Janna"],
      });
    }
    return makeBuild({
      role: "support",
      runes: {
        primaryTree: "Sorcery",
        keystone: "Summon Aery",
        primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
        secondaryTree: "Resolve",
        secondaryRunes: ["Bone Plating", "Revitalize"],
        shards: ["Ability Haste", "Adaptive Force", "Health Flat"],
      },
      summoners: ["Flash", "Exhaust"],
      skillOrder: "E > W > Q",
      startingItems: ["World Atlas", "Health Potion x2 (Control Ward V)"],
      boots: "Ionian Boots of Lucidity",
      coreItems: ["Dream Maker", "Moonstone Renewer", "Redemption"],
      situational: "enchanter",
      bansOrCounters: ["Blitzcrank", "Nautilus", "Pyke"],
    });
  }

  if (effectiveRole === "jungle") {
    if (isMage) {
      return makeBuild({
        role: "jungle",
        runes: {
          primaryTree: "Domination",
          keystone: "Dark Harvest",
          primaryRunes: ["Sudden Impact", "Grisly Mementos", "Treasure Hunter"],
          secondaryTree: "Inspiration",
          secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
          shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
        },
        summoners: ["Flash", "Smite"],
        skillOrder: "Q > E > W",
        startingItems: ["Gustwalker Hatchling", "Health Potion"],
        boots: "Sorcerer's Shoes",
        coreItems: ["Liandry's Torment", "Shadowflame", "Zhonya's Hourglass"],
        situational: "ap",
        bansOrCounters: ["Lee Sin", "Kha'Zix", "Kindred"],
      });
    }
    if (isTank) {
      return makeBuild({
        role: "jungle",
        runes: {
          primaryTree: "Resolve",
          keystone: "Aftershock",
          primaryRunes: ["Font of Life", "Conditioning", "Overgrowth"],
          secondaryTree: "Precision",
          secondaryRunes: ["Triumph", "Legend: Haste"],
          shards: ["Attack Speed", "Health Scaling", "Health Scaling"],
        },
        summoners: ["Flash", "Smite"],
        skillOrder: "Q > W > E",
        startingItems: ["Mossstomper Seedling", "Health Potion"],
        boots: "Plated Steelcaps / Mercury's Treads",
        coreItems: ["Sunfire Aegis", "Abyssal Mask", "Thornmail"],
        situational: "tank",
        bansOrCounters: ["Lillia", "Kindred", "Viego"],
      });
    }
    return makeBuild({
      role: "jungle",
      runes: {
        primaryTree: "Precision",
        keystone: "Conqueror",
        primaryRunes: ["Triumph", "Legend: Alacrity", "Coup de Grace"],
        secondaryTree: "Inspiration",
        secondaryRunes: ["Magical Footwear", "Cosmic Insight"],
        shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
      },
      summoners: ["Flash", "Smite"],
      skillOrder: "Q > E > W",
      startingItems: ["Scorchclaw Pup", "Health Potion"],
      boots: "Plated Steelcaps / Mercury's Treads",
      coreItems: ["Sundered Sky", "Eclipse", "Black Cleaver"],
      situational: "adBruiser",
      bansOrCounters: ["Poppy", "Kindred", "Graves"],
    });
  }

  if (effectiveRole === "mid") {
    if (isAssassin && !isMage) {
      return makeBuild({
        role: "mid",
        runes: {
          primaryTree: "Domination",
          keystone: "Electrocute",
          primaryRunes: ["Sudden Impact", "Grisly Mementos", "Ultimate Hunter"],
          secondaryTree: "Sorcery",
          secondaryRunes: ["Transcendence", "Scorch"],
          shards: ["Adaptive Force", "Adaptive Force", "Health Scaling"],
        },
        summoners: ["Flash", "Ignite"],
        skillOrder: "Q > E > W",
        startingItems: ["Long Sword", "Refillable Potion"],
        boots: "Ionian Boots of Lucidity (Tier-3 Mid Quest)",
        coreItems: ["Voltaic Cyclosword", "Opportunity", "Serylda's Grudge"],
        situational: "adAssassin",
        bansOrCounters: ["Lissandra", "Galio", "Malphite"],
      });
    }
    return makeBuild({
      role: "mid",
      runes: {
        primaryTree: "Sorcery",
        keystone: "Arcane Comet",
        primaryRunes: ["Manaflow Band", "Transcendence", "Scorch"],
        secondaryTree: "Inspiration",
        secondaryRunes: ["Biscuit Delivery", "Cosmic Insight"],
        shards: ["Ability Haste", "Adaptive Force", "Health Scaling"],
      },
      summoners: ["Flash", "Teleport"],
      skillOrder: "Q > E > W",
      startingItems: ["Doran's Ring", "Health Potion x2"],
      boots: "Sorcerer's Shoes (Tier-3 Mid Quest)",
      coreItems: ["Luden's Companion", "Shadowflame", "Rabadon's Deathcap"],
      situational: "ap",
      bansOrCounters: ["Fizz", "Yasuo", "Syndra"],
    });
  }

  // Top lane fallback (Fighter / Tank / AP Bruiser)
  if (isTank && !tags.includes("Fighter")) {
    return makeBuild({
      role: "top",
      runes: {
        primaryTree: "Resolve",
        keystone: "Grasp of the Undying",
        primaryRunes: ["Demolish", "Second Wind", "Overgrowth"],
        secondaryTree: "Inspiration",
        secondaryRunes: ["Biscuit Delivery", "Approach Velocity"],
        shards: ["Attack Speed", "Health Scaling", "Health Scaling"],
      },
      summoners: ["Flash", "Teleport"],
      skillOrder: "Q > W > E",
      startingItems: ["Doran's Shield", "Health Potion"],
      boots: "Plated Steelcaps / Mercury's Treads",
      coreItems: ["Sunfire Aegis", "Heartsteel", "Thornmail"],
      situational: "tank",
      bansOrCounters: ["Fiora", "Gwen", "Vayne"],
    });
  }

  return makeBuild({
    role: "top",
    runes: {
      primaryTree: "Precision",
      keystone: "Conqueror",
      primaryRunes: ["Triumph", "Legend: Alacrity", "Last Stand"],
      secondaryTree: "Resolve",
      secondaryRunes: ["Bone Plating", "Overgrowth"],
      shards: ["Attack Speed", "Adaptive Force", "Health Scaling"],
    },
    summoners: ["Flash", "Teleport"],
    skillOrder: "Q > E > W",
    startingItems: ["Doran's Blade", "Health Potion"],
    boots: "Plated Steelcaps / Mercury's Treads",
    coreItems: ["Trinity Force", "Sundered Sky", "Sterak's Gage"],
    situational: "adBruiser",
    bansOrCounters: ["Vayne", "Malphite", "Fiora"],
  });
}

const KNOWN_KEYSTONES = Object.freeze([
  ["Electrocute", "Domination"],
  ["Dark Harvest", "Domination"],
  ["Hail of Blades", "Domination"],
  ["Conqueror", "Precision"],
  ["Lethal Tempo", "Precision"],
  ["Press the Attack", "Precision"],
  ["Fleet Footwork", "Precision"],
  ["Arcane Comet", "Sorcery"],
  ["Summon Aery", "Sorcery"],
  ["Phase Rush", "Sorcery"],
  ["Grasp of the Undying", "Resolve"],
  ["Aftershock", "Resolve"],
  ["Guardian", "Resolve"],
  ["First Strike", "Inspiration"],
  ["Glacial Augment", "Inspiration"],
  ["Unsealed Spellbook", "Inspiration"],
]);

const KNOWN_SUMMONERS = Object.freeze([
  "Flash",
  "Ignite",
  "Teleport",
  "Smite",
  "Barrier",
  "Exhaust",
  "Heal",
  "Cleanse",
  "Ghost",
]);

function normalizeSkillOrder(raw) {
  if (typeof raw !== "string") return "";
  const match =
    /\b([QWE])\s*(?:>|->|»)\s*([QWE])\s*(?:>|->|»)\s*([QWE])\b/i.exec(raw);
  if (!match) return "";
  const seq = [
    match[1].toUpperCase(),
    match[2].toUpperCase(),
    match[3].toUpperCase(),
  ];
  if (new Set(seq).size !== 3) return "";
  return `${seq[0]} > ${seq[1]} > ${seq[2]}`;
}

function extractLiveBuildFromStructured(obj) {
  if (!obj || typeof obj !== "object") return null;
  const out = {};

  if (typeof obj.patch === "string" && /^\d+\.\d+(?:\.\d+)?$/.test(obj.patch)) {
    out.patch = obj.patch;
  }

  if (obj.runes && typeof obj.runes === "object") {
    const keystone = sanitizeGameName(obj.runes.keystone || "", {
      strict: true,
      maxLen: 36,
    });
    if (keystone) {
      out.runes = {
        primaryTree: sanitizeGameName(obj.runes.primaryTree || "", {
          strict: true,
          maxLen: 24,
        }),
        keystone,
        primaryRunes: sanitizeGameNameList(obj.runes.primaryRunes, {
          maxItems: 4,
          strict: true,
          maxLen: 36,
        }),
        secondaryTree: sanitizeGameName(obj.runes.secondaryTree || "", {
          strict: true,
          maxLen: 24,
        }),
        secondaryRunes: sanitizeGameNameList(obj.runes.secondaryRunes, {
          maxItems: 3,
          strict: true,
          maxLen: 36,
        }),
        shards: sanitizeGameNameList(obj.runes.shards, {
          maxItems: 3,
          strict: true,
          maxLen: 30,
        }),
      };
    }
  } else if (typeof obj.keystone === "string") {
    const keystone = sanitizeGameName(obj.keystone, {
      strict: true,
      maxLen: 36,
    });
    if (keystone) {
      const pair = KNOWN_KEYSTONES.find(
        ([k]) => k.toLowerCase() === keystone.toLowerCase(),
      );
      out.runes = {
        primaryTree: pair ? pair[1] : "",
        keystone: pair ? pair[0] : keystone,
        primaryRunes: [],
        secondaryTree: "",
        secondaryRunes: [],
        shards: [],
      };
    }
  }

  const summoners = sanitizeGameNameList(obj.summoners, {
    maxItems: 2,
    strict: true,
    maxLen: 20,
  }).filter((s) =>
    KNOWN_SUMMONERS.some((k) => k.toLowerCase() === s.toLowerCase()),
  );
  if (summoners.length === 2) out.summoners = summoners;

  const skillOrder = normalizeSkillOrder(obj.skillOrder || obj.skills || "");
  if (skillOrder) out.skillOrder = skillOrder;

  const startingItems = sanitizeGameNameList(obj.startingItems, {
    maxItems: 3,
    strict: true,
    maxLen: 42,
  });
  if (startingItems.length) out.startingItems = startingItems;

  const boots = sanitizeGameName(obj.boots || "", {
    strict: true,
    maxLen: 42,
  });
  if (boots) out.boots = boots;

  const coreItems = sanitizeGameNameList(obj.coreItems || obj.items, {
    maxItems: 3,
    strict: true,
    maxLen: 42,
  });
  if (coreItems.length) out.coreItems = coreItems;

  if (obj.situationalItems && typeof obj.situationalItems === "object") {
    const sit = {};
    for (const key of [
      "antiHeal",
      "armor",
      "magicResist",
      "defensive",
      "pen",
    ]) {
      const v = sanitizeGameName(obj.situationalItems[key] || "", {
        strict: true,
        maxLen: 42,
      });
      if (v) sit[key] = v;
    }
    if (Object.keys(sit).length) out.situationalItems = sit;
  }

  const counters = sanitizeGameNameList(
    obj.bansOrCounters || obj.counters || obj.bans,
    { maxItems: 5, strict: true, maxLen: 28 },
  );
  if (counters.length) out.bansOrCounters = counters;

  const hasSubstantive = Boolean(
    out.runes?.keystone ||
    (out.coreItems && out.coreItems.length >= 2) ||
    out.skillOrder,
  );
  return hasSubstantive ? out : null;
}

function parseLiveMetaResponse(text, contentType) {
  if (typeof text !== "string" || !text.trim()) return null;

  // 1. Direct JSON payload (e.g. JSON API or structured mock).
  const trimmed = text.trim();
  if (contentType.includes("json") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const extracted = extractLiveBuildFromStructured(parsed);
      if (extracted) return extracted;
    } catch {
      // Fall through to HTML/meta parsing.
    }
  }

  // 2. Embedded JSON-LD script block (strict JSON.parse only, never eval).
  const ldMatch =
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]{1,20000}?)<\/script>/i.exec(
      text,
    );
  if (ldMatch) {
    try {
      const parsed = JSON.parse(ldMatch[1].trim());
      const extracted = extractLiveBuildFromStructured(parsed);
      if (extracted) return extracted;
    } catch {
      // Ignore malformed JSON-LD.
    }
  }

  // 3. Safe text/meta extraction from untrusted HTML (strictly bounded slice).
  const headSlice = text.slice(0, 60000);
  const metaDescMatch =
    /<meta[^>]+name=["']description["'][^>]+content="([^"]{1,600})"/i.exec(
      headSlice,
    ) ||
    /<meta[^>]+name=["']description["'][^>]+content='([^']{1,600})'/i.exec(
      headSlice,
    ) ||
    /<meta[^>]+content="([^"]{1,600})"[^>]+name=["']description["']/i.exec(
      headSlice,
    ) ||
    /<meta[^>]+content='([^']{1,600})'[^>]+name=["']description["']/i.exec(
      headSlice,
    );
  const bodyClean = headSlice
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .slice(0, 20000);
  const searchable = sanitizeText(
    `${metaDescMatch ? metaDescMatch[1] : ""} ${bodyClean}`,
    12000,
  );

  const out = {};

  const patchMatch = /\bpatch\s*(\d{1,2}\.\d{1,2})\b/i.exec(searchable);
  if (patchMatch) out.patch = patchMatch[1];

  const skillOrder = normalizeSkillOrder(searchable);
  if (skillOrder) out.skillOrder = skillOrder;

  for (const [keystone, tree] of KNOWN_KEYSTONES) {
    if (searchable.toLowerCase().includes(keystone.toLowerCase())) {
      out.runes = {
        primaryTree: tree,
        keystone,
        primaryRunes: [],
        secondaryTree: "",
        secondaryRunes: [],
        shards: [],
      };
      break;
    }
  }

  const foundSummoners = [];
  for (const spell of KNOWN_SUMMONERS) {
    const re = new RegExp(`\\b${spell}\\b`, "i");
    if (re.test(searchable)) {
      foundSummoners.push(spell);
      if (foundSummoners.length === 2) break;
    }
  }
  if (foundSummoners.length === 2) out.summoners = foundSummoners;

  const coreMatch = /core\s*items?\s*[:\-]\s*([^.;|\n]{4,180})/i.exec(
    searchable,
  );
  if (coreMatch) {
    const core = sanitizeGameNameList(coreMatch[1].split(/[,;]|->|>/), {
      maxItems: 3,
      strict: true,
      maxLen: 42,
    });
    if (core.length >= 2) out.coreItems = core;
  }

  const hasSubstantive = Boolean(
    out.runes?.keystone ||
    (out.coreItems && out.coreItems.length >= 2) ||
    out.skillOrder,
  );
  return hasSubstantive ? out : null;
}

function roleToExternalLane(role) {
  switch (role) {
    case "top":
      return { lolalytics: "top", ugg: "top" };
    case "jungle":
      return { lolalytics: "jungle", ugg: "jungle" };
    case "mid":
      return { lolalytics: "middle", ugg: "mid" };
    case "adc":
      return { lolalytics: "bottom", ugg: "adc" };
    case "support":
      return { lolalytics: "support", ugg: "support" };
    default:
      return { lolalytics: "", ugg: "" };
  }
}

function adaptBuildForRole(baseBuild, effectiveRole) {
  const result = {
    ...baseBuild,
    role: effectiveRole,
    runes: {
      ...baseBuild.runes,
      primaryRunes: [...(baseBuild.runes?.primaryRunes || [])],
      secondaryRunes: [...(baseBuild.runes?.secondaryRunes || [])],
      shards: [...(baseBuild.runes?.shards || [])],
    },
    summoners: [...(baseBuild.summoners || [])],
    startingItems: [...(baseBuild.startingItems || [])],
    coreItems: [...(baseBuild.coreItems || [])],
    situationalItems: { ...(baseBuild.situationalItems || {}) },
    bansOrCounters: [...(baseBuild.bansOrCounters || [])],
  };

  if (effectiveRole === "jungle" && !result.summoners.includes("Smite")) {
    result.summoners = ["Flash", "Smite"];
    result.startingItems = ["Scorchclaw Pup", "Health Potion"];
  } else if (
    effectiveRole === "support" &&
    !result.startingItems.some((i) => /world atlas/i.test(i))
  ) {
    result.startingItems = ["World Atlas", "Health Potion x2 (Control Ward V)"];
  }
  return result;
}

async function lookupChampionBuild({
  champion,
  role = "auto",
  request = globalThis.fetch,
  locale = "pt_BR",
  signal,
  now = Date.now,
} = {}) {
  const rawChamp = sanitizeGameName(String(champion ?? ""), {
    strict: false,
    maxLen: 36,
  });
  if (!rawChamp) return null;

  const requestedRole = parseRole(role) || normalizeRole(role);
  const safeLocale = sanitizeLocale(locale);

  let catalog = null;
  let patchVersion = DEFAULT_PATCH;
  try {
    catalog = await fetchDdragonCatalog({
      request,
      locale: safeLocale,
      signal,
      now,
    });
    if (catalog?.version) patchVersion = catalog.version;
  } catch {
    // Offline or blocked: seamlessly continue with built-in catalog.
  }

  const champInfo = normalizeChampion(rawChamp, catalog);
  if (!champInfo) return null;

  const isVerifiedChampion = Boolean(
    (KNOWN_BY_ID.has(champInfo.id) || catalog?.byId?.has(champInfo.id)) &&
    /^[a-z0-9]{2,24}$/.test(champInfo.slug),
  );

  const effectiveRole =
    requestedRole !== "auto"
      ? requestedRole
      : champInfo.defaultRole && champInfo.defaultRole !== "auto"
        ? champInfo.defaultRole
        : "mid";

  const cacheKey = `${champInfo.id.toLowerCase()}:${effectiveRole}:${safeLocale}`;
  const cached = buildCache.get(cacheKey);
  if (cached && now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const curatedBase = CURATED_CHAMPION_BUILDS[champInfo.id]
    ? adaptBuildForRole(CURATED_CHAMPION_BUILDS[champInfo.id], effectiveRole)
    : buildArchetypeFallback(champInfo, effectiveRole);

  let liveData = null;
  if (isVerifiedChampion) {
    const lane = roleToExternalLane(effectiveRole);
    const candidateUrls = [
      lane.lolalytics
        ? `https://lolalytics.com/lol/${champInfo.slug}/build/?lane=${lane.lolalytics}`
        : `https://lolalytics.com/lol/${champInfo.slug}/build/`,
      lane.ugg
        ? `https://u.gg/lol/champions/${champInfo.slug}/build/${lane.ugg}`
        : `https://u.gg/lol/champions/${champInfo.slug}/build`,
    ];

    for (const url of candidateUrls) {
      if (signal?.aborted) break;
      try {
        const res = await safeFetch(url, { request, signal });
        const parsed = parseLiveMetaResponse(res.text, res.contentType);
        if (parsed) {
          liveData = parsed;
          break;
        }
      } catch {
        // Try next allowed meta source or fall back to curated 2026 build.
      }
    }
  }

  const mergedRunes = liveData?.runes
    ? {
        primaryTree:
          liveData.runes.primaryTree || curatedBase.runes.primaryTree,
        keystone: liveData.runes.keystone || curatedBase.runes.keystone,
        primaryRunes: liveData.runes.primaryRunes?.length
          ? liveData.runes.primaryRunes
          : curatedBase.runes.primaryRunes,
        secondaryTree:
          liveData.runes.secondaryTree || curatedBase.runes.secondaryTree,
        secondaryRunes: liveData.runes.secondaryRunes?.length
          ? liveData.runes.secondaryRunes
          : curatedBase.runes.secondaryRunes,
        shards: liveData.runes.shards?.length
          ? liveData.runes.shards
          : curatedBase.runes.shards,
      }
    : curatedBase.runes;

  const result = {
    patch: liveData?.patch || patchVersion,
    champion: champInfo.name,
    championId: champInfo.id,
    role: effectiveRole,
    source: liveData ? "live" : "curated-2026",
    runes: mergedRunes,
    summoners: liveData?.summoners?.length
      ? liveData.summoners
      : curatedBase.summoners,
    skillOrder: liveData?.skillOrder || curatedBase.skillOrder,
    startingItems: liveData?.startingItems?.length
      ? liveData.startingItems
      : curatedBase.startingItems,
    boots: liveData?.boots || curatedBase.boots,
    coreItems: liveData?.coreItems?.length
      ? liveData.coreItems
      : curatedBase.coreItems,
    situationalItems: liveData?.situationalItems
      ? { ...curatedBase.situationalItems, ...liveData.situationalItems }
      : curatedBase.situationalItems,
    bansOrCounters: liveData?.bansOrCounters?.length
      ? liveData.bansOrCounters
      : curatedBase.bansOrCounters,
  };

  buildCache.set(cacheKey, { fetchedAt: now(), data: result });
  return result;
}

function formatBuildForPrompt(buildData) {
  if (!buildData || typeof buildData !== "object") return "";
  const r = buildData.runes || {};
  const sit = buildData.situationalItems || {};
  const safeChampion =
    sanitizeGameName(String(buildData.champion || ""), {
      strict: false,
      maxLen: 32,
    }) || "Unknown";
  const safeRole = normalizeRole(buildData.role);
  const rawPatch = String(buildData.patch || "").trim();
  const safePatch = /^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(rawPatch)
    ? rawPatch
    : DEFAULT_PATCH;
  const safeSource = buildData.source === "live" ? "live" : "curated-2026";

  const primaryTree = sanitizeGameName(String(r.primaryTree || ""), {
    strict: true,
    maxLen: 24,
  });
  const keystone = sanitizeGameName(String(r.keystone || ""), {
    strict: true,
    maxLen: 32,
  });
  const primaryRunes = sanitizeGameNameList(r.primaryRunes, {
    maxItems: 4,
    strict: true,
    maxLen: 36,
  });
  const secondaryTree = sanitizeGameName(String(r.secondaryTree || ""), {
    strict: true,
    maxLen: 24,
  });
  const secondaryRunes = sanitizeGameNameList(r.secondaryRunes, {
    maxItems: 3,
    strict: true,
    maxLen: 42,
  });
  const shards = sanitizeGameNameList(r.shards, {
    maxItems: 3,
    strict: true,
    maxLen: 30,
  });

  const summoners = sanitizeGameNameList(buildData.summoners, {
    maxItems: 2,
    strict: true,
    maxLen: 20,
  }).filter((s) =>
    KNOWN_SUMMONERS.some((k) => k.toLowerCase() === s.toLowerCase()),
  );
  const skillOrder = normalizeSkillOrder(String(buildData.skillOrder || ""));
  const startingItems = sanitizeGameNameList(buildData.startingItems, {
    maxItems: 3,
    strict: true,
    maxLen: 42,
  });
  const boots = sanitizeGameName(String(buildData.boots || ""), {
    strict: false,
    maxLen: 56,
  });
  const coreItems = sanitizeGameNameList(buildData.coreItems, {
    maxItems: 3,
    strict: true,
    maxLen: 42,
  });
  const safeSit = {
    antiHeal: sanitizeGameName(String(sit.antiHeal || ""), {
      strict: false,
      maxLen: 48,
    }),
    armor: sanitizeGameName(String(sit.armor || ""), {
      strict: false,
      maxLen: 48,
    }),
    magicResist: sanitizeGameName(String(sit.magicResist || ""), {
      strict: false,
      maxLen: 48,
    }),
    defensive: sanitizeGameName(String(sit.defensive || ""), {
      strict: false,
      maxLen: 48,
    }),
    pen: sanitizeGameName(String(sit.pen || ""), {
      strict: false,
      maxLen: 48,
    }),
  };
  const counters = sanitizeGameNameList(buildData.bansOrCounters, {
    maxItems: 4,
    strict: true,
    maxLen: 28,
  });

  const primaryList = primaryRunes.join(", ");
  const secondaryList = secondaryRunes.join(", ");
  const shardsList = shards.join(" / ");
  const lines = [
    `BUILD ATIVA (${safeChampion} | ${safeRole} | Patch ${safePatch} | ${safeSource})`,
    `Runas: ${primaryTree} (${keystone}${primaryList ? ": " + primaryList : ""}) + ${secondaryTree}${secondaryList ? " (" + secondaryList + ")" : ""}${shardsList ? " | Shards: " + shardsList : ""}`,
    `Feitiços: ${summoners.join(" + ")} | Skills: ${skillOrder}`,
    `Início: ${startingItems.join(", ")} | Botas: ${boots}`,
    `Core: ${coreItems.join(" -> ")}`,
    `Situacionais: Anti-cura=${safeSit.antiHeal} | Armadura=${safeSit.armor} | MR=${safeSit.magicResist} | Def=${safeSit.defensive} | Pen=${safeSit.pen}`,
  ];
  if (counters.length) {
    lines.push(`Counters/Bans: ${counters.join(", ")}`);
  }
  const joined = lines.join("\n");
  return joined.length <= 880 ? joined : joined.slice(0, 877) + "...";
}

module.exports = {
  ALLOWED_HOSTS,
  CACHE_TTL_MS,
  KNOWN_CHAMPIONS,
  STRICT_GAME_NAME_RE,
  sanitizeGameName,
  sanitizeGameNameList,
  validateAllowedUrl,
  safeFetch,
  clearMetaCache,
  normalizeChampion,
  fetchDdragonCatalog,
  lookupChampionBuild,
  formatBuildForPrompt,
};
