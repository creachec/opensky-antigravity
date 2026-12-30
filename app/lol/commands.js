const { parseRole } = require("./roles");
const { normalizeChampion } = require("./meta");

const NON_CHAMPION_WORDS = new Set([
  // English non-champion desktop/common words
  "a",
  "an",
  "the",
  "this",
  "that",
  "my",
  "your",
  "our",
  "app",
  "application",
  "project",
  "code",
  "script",
  "server",
  "client",
  "file",
  "files",
  "folder",
  "window",
  "tab",
  "screen",
  "browser",
  "chrome",
  "site",
  "page",
  "website",
  "docker",
  "image",
  "container",
  "package",
  "bundle",
  "test",
  "tests",
  "game",
  "match",
  "lol",
  "league",
  "coach",
  "mode",
  "lane",
  "role",
  "build",
  "rune",
  "runes",
  "item",
  "items",
  "open",
  "close",
  "click",
  "scroll",
  "type",
  "press",
  "run",
  "start",
  "stop",
  "help",
  "now",
  "here",
  "please",
  // Portuguese non-champion desktop/common words
  "o",
  "os",
  "as",
  "um",
  "uma",
  "uns",
  "umas",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "no",
  "na",
  "nos",
  "nas",
  "em",
  "pro",
  "pra",
  "para",
  "com",
  "sem",
  "por",
  "que",
  "meu",
  "minha",
  "seu",
  "sua",
  "esse",
  "essa",
  "isso",
  "isto",
  "projeto",
  "aplicativo",
  "codigo",
  "servidor",
  "arquivo",
  "arquivos",
  "pasta",
  "janela",
  "aba",
  "tela",
  "navegador",
  "jogo",
  "partida",
  "modo",
  "rota",
  "runa",
  "runas",
  "item",
  "itens",
  "abrir",
  "fechar",
  "clicar",
  "rolar",
  "digitar",
  "fazer",
  "olhar",
  "ver",
  "sair",
  "voltar",
  "parar",
  "aqui",
  "agora",
  "hoje",
  "bem",
  "mal",
  "favor",
]);

const LEADING_PREPOSITIONS =
  /^(?:de|do|da|dos|das|no|na|em|com|como|pro|pra|para|as|on|in|for|with|a|o)\s+/i;

const CONNECTOR_WORDS = new Set([
  "de",
  "do",
  "da",
  "no",
  "na",
  "em",
  "com",
  "como",
  "pro",
  "pra",
  "para",
  "as",
  "on",
  "in",
  "for",
  "with",
  "at",
  "o",
  "a",
]);

function stripAccents(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function cleanInput(raw) {
  if (typeof raw !== "string") return "";
  let text = raw
    .normalize("NFC")
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  // Strip wake-word greetings ("Hey Opensky", "Ei OpenSky", "Oi Opensky").
  text = text.replace(
    /^(?:(?:hey|hi|ok(?:ay)?|ei|oi|ola|olá),?\s+)?open\s*sky[,.:!?\s]+/i,
    "",
  );
  // Strip trailing punctuation and politeness markers.
  text = text
    .replace(/[.!?。！？,;:]+$/u, "")
    .replace(/(?:,?\s+(?:por favor|pfv|please))$/i, "")
    .replace(/[.!?。！？,;:]+$/u, "")
    .trim();
  return text;
}

function toAsciiLower(text) {
  return stripAccents(text).toLowerCase().replace(/\s+/g, " ").trim();
}

function isValidChampionCandidate(text) {
  const ascii = toAsciiLower(text);
  if (!ascii || ascii.length < 2 || ascii.length > 36) return false;
  if (!/^[a-z][a-z0-9 '.-]*$/.test(ascii)) return false;
  const words = ascii.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 3) return false;
  if (words.every((w) => NON_CHAMPION_WORDS.has(w))) return false;
  if (NON_CHAMPION_WORDS.has(words[0]) && words.length > 1) {
    // Allow "dr." / "dr" / "master" / "miss" / "twisted" / "aurelion" / "xin" / "lee" / "tahm" / "jarvan"
    if (words[0] !== "dr" && words[0] !== "dr.") return false;
  }
  if (
    words.some((w) => NON_CHAMPION_WORDS.has(w) && w !== "dr" && w !== "dr.")
  ) {
    return false;
  }
  return true;
}

function stripLeadingPrepositions(phrase) {
  let out = phrase.trim();
  for (let i = 0; i < 3; i++) {
    const next = out.replace(LEADING_PREPOSITIONS, "").trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function extractRoleAndChampion(rawTail) {
  const trimmed = stripLeadingPrepositions(String(rawTail ?? ""));
  if (!trimmed) return {};

  // Whole tail is just a role (e.g. "mid", "rota do topo", "ad carry").
  const directRole = parseRole(trimmed);
  if (directRole) return { role: directRole };

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  let role = null;
  let champTokens = tokens.slice();

  // Check trailing 2-word role then 1-word role.
  if (champTokens.length >= 3) {
    const lastTwo = `${champTokens[champTokens.length - 2]} ${champTokens[champTokens.length - 1]}`;
    const r2 = parseRole(lastTwo);
    if (r2) {
      role = r2;
      champTokens = champTokens.slice(0, -2);
    }
  }
  if (!role && champTokens.length >= 2) {
    const r1 = parseRole(champTokens[champTokens.length - 1]);
    if (r1) {
      role = r1;
      champTokens = champTokens.slice(0, -1);
    }
  }
  while (
    role &&
    champTokens.length > 0 &&
    CONNECTOR_WORDS.has(toAsciiLower(champTokens[champTokens.length - 1]))
  ) {
    champTokens.pop();
  }

  // If no trailing role, check leading 2-word or 1-word role ("mid ahri", "jungle lee sin").
  if (!role && champTokens.length >= 3) {
    const firstTwo = `${champTokens[0]} ${champTokens[1]}`;
    const r2 = parseRole(firstTwo);
    if (r2) {
      role = r2;
      champTokens = champTokens.slice(2);
    }
  }
  if (!role && champTokens.length >= 2) {
    const r1 = parseRole(champTokens[0]);
    if (r1) {
      role = r1;
      champTokens = champTokens.slice(1);
    }
  }
  while (
    role &&
    champTokens.length > 0 &&
    CONNECTOR_WORDS.has(toAsciiLower(champTokens[0]))
  ) {
    champTokens.shift();
  }

  const result = {};
  if (role) result.role = role;

  const champCandidate = stripLeadingPrepositions(champTokens.join(" "));
  if (champCandidate && isValidChampionCandidate(champCandidate)) {
    const normalized = normalizeChampion(champCandidate);
    if (normalized?.name) {
      result.champion = normalized.name;
    }
  }
  return result;
}

const LOL_NAME = "(?:l\\.?o\\.?l|league(?:\\s+of\\s+legends)?)";

// Disable patterns MUST be checked before Enable patterns!
const DISABLE_PATTERNS = [
  new RegExp(
    `^(?:desligar|desativar|fechar|encerrar|parar|sair\\s+d[eo])\\s+(?:o\\s+)?(?:modo\\s+(?:d[eo]\\s+)?${LOL_NAME}|coach\\s+(?:d[eo]\\s+)?${LOL_NAME}|${LOL_NAME}\\s+(?:mode|coach))$`,
    "i",
  ),
  new RegExp(
    `^(?:turn\\s+off|disable|stop|exit|quit|close|end)\\s+(?:the\\s+)?${LOL_NAME}\\s+(?:mode|coach)$`,
    "i",
  ),
];

const ENABLE_PATTERNS = [
  // PT-BR: "ligar modo lol [tail]", "ativar coach de lol [tail]", "modo lol [tail]", "coach de lol [tail]"
  new RegExp(
    `^(?:(?:ligar|ativar|iniciar|abrir|entrar\\s+n[oa])\\s+(?:o\\s+)?)?(?:modo\\s+(?:d[eo]\\s+)?${LOL_NAME}|coach\\s+(?:d[eo]\\s+)?${LOL_NAME})(?:\\s+(.+))?$`,
    "i",
  ),
  // EN: "turn on lol mode [tail]", "enable lol mode [tail]", "start lol coach [tail]", "league coach [tail]"
  new RegExp(
    `^(?:(?:turn\\s+on|enable|start|activate)\\s+(?:the\\s+)?)?${LOL_NAME}\\s+(?:mode|coach)(?:\\s+(.+))?$`,
    "i",
  ),
];

const PAUSE_PROACTIVE_PATTERNS = [
  /^(?:silenciar|pausar|mutar|parar|desligar|desativar)\s+(?:os\s+)?alertas(?:\s+d[eo]\s+(?:lol|coach|league))?$/i,
  /^(?:silenciar|mutar|pausar)\s+(?:o\s+)?coach(?:\s+d[eo]\s+lol)?$/i,
  /^(?:mute|silence|pause|stop)\s+(?:the\s+)?(?:lol\s+|proactive\s+)?(?:alerts|coach)$/i,
];

const RESUME_PROACTIVE_PATTERNS = [
  /^(?:voltar|retomar|reativar|ativar|ligar|desmutar)\s+(?:os\s+)?alertas(?:\s+d[eo]\s+(?:lol|coach|league))?$/i,
  /^(?:desmutar|retomar|voltar)\s+(?:o\s+)?coach(?:\s+d[eo]\s+lol)?$/i,
  /^(?:unmute|resume|enable)\s+(?:the\s+)?(?:lol\s+|proactive\s+)?(?:alerts|coach)$/i,
];

const LOOKUP_BUILD_PATTERNS = [
  // PT-BR explicit build/rune lookup questions & commands
  /^(?:pesquisar|buscar|procurar|ver|mostrar)\s+(?:a\s+|as\s+)?(?:build|runas?)\s+(?:d[eoao]s?|pr[oa]|para)\s+(.+)$/i,
  /^melhor\s+(?:build|runa|runas)\s+(?:(?:d[eoao]s?|pr[oa]|para)\s+)?(.+)$/i,
  /^(?:qual(?:\s+a|\s+e|\s+eh)?|quais(?:\s+as)?)\s+(?:melhor\s+)?(?:build|runas?)\s+(?:d[eoao]s?|pr[oa]|para)\s+(.+)$/i,
  /^(?:build|runas?)\s+(?:pr[oa]|para)\s+(.+)$/i,
  // EN explicit build/rune lookup
  /^(?:search|lookup|look\s+up|find|show|get|what(?:'s|\s+is)?(?:\s+the)?)\s+(?:best\s+)?(?:build|runes?)\s+(?:for\s+)?(.+)$/i,
  /^(?:best\s+)?(?:build|runes?)\s+for\s+(.+)$/i,
];

const SET_CONTEXT_PATTERNS = [
  // PT-BR role/champion context declarations
  /^(?:eu\s+)?vou\s+jogar\s+(?:(?:de|no|na)\s+)?(.+)$/i,
  /^(?:eu\s+)?(?:to|estou)\s+(?:jogando\s+)?(?:de|no|na)\s+(.+)$/i,
  /^(?:eu\s+)?jogando\s+(?:(?:de|no|na)\s+)?(.+)$/i,
  /^(?:eu\s+)?sou\s+(?:o\s+|a\s+)?(.+)$/i,
  /^(?:eu\s+)?vou\s+de\s+(.+)$/i,
  /^(?:eu\s+)?vou\s+(?:no\s+|na\s+)?(.+)$/i,
  /^minha\s+(?:rota|lane|role)\s+(?:e|eh)\s+(.+)$/i,
  /^(?:eu\s+)?(?:escolhi|peguei|pickei|foquei|to\s+com|estou\s+com)\s+(?:o\s+|a\s+)?(.+)$/i,
  // PT-BR direct "build do <champ> [role]" / "runas da <champ> [role]"
  /^(?:build|runas?)\s+d[eoa]\s+(.+)$/i,
  // EN role/champion context declarations
  /^(?:i'?m\s+|i\s+am\s+)?playing\s+(?:as\s+)?(.+)$/i,
  /^(?:i\s+)?picked\s+(.+)$/i,
  /^my\s+(?:role|lane)\s+is\s+(.+)$/i,
];

function parseLolCommand(input, options = {}) {
  const cleaned = cleanInput(input);
  if (!cleaned) return null;

  const active =
    typeof options === "boolean"
      ? options
      : options && typeof options === "object" && "active" in options
        ? Boolean(options.active)
        : true;

  const ascii = toAsciiLower(cleaned);

  // 1. Explicit disable (always honored).
  for (const pattern of DISABLE_PATTERNS) {
    if (pattern.test(ascii)) {
      return { type: "disable" };
    }
  }

  // 2. Explicit enable (always honored, with optional role/champion tail).
  for (const pattern of ENABLE_PATTERNS) {
    const match = pattern.exec(ascii);
    if (match) {
      const cmd = { type: "enable" };
      if (match[1]) {
        const extracted = extractRoleAndChampion(match[1]);
        if (extracted.role) cmd.role = extracted.role;
        if (extracted.champion) cmd.champion = extracted.champion;
      }
      return cmd;
    }
  }

  // CRITICAL: When LoL mode is OFF, never match anything except explicit enable/disable!
  if (!active) return null;

  // 3. Proactive alert pause/resume (only when active).
  for (const pattern of PAUSE_PROACTIVE_PATTERNS) {
    if (pattern.test(ascii)) return { type: "pause_proactive" };
  }
  for (const pattern of RESUME_PROACTIVE_PATTERNS) {
    if (pattern.test(ascii)) return { type: "resume_proactive" };
  }

  // 4. Explicit build/rune lookup (only when active).
  for (const pattern of LOOKUP_BUILD_PATTERNS) {
    const match = pattern.exec(ascii);
    if (match && match[1]) {
      const extracted = extractRoleAndChampion(match[1]);
      if (extracted.champion) {
        const cmd = { type: "lookup_build", champion: extracted.champion };
        if (extracted.role) cmd.role = extracted.role;
        return cmd;
      }
    }
  }

  // 5. Role / champion context updates (only when active).
  for (const pattern of SET_CONTEXT_PATTERNS) {
    const match = pattern.exec(ascii);
    if (match && match[1]) {
      // For bare "vou <tail>" (without "de" or "jogar"), require an explicit role so
      // normal phrases like "vou sair" / "vou abrir" never false-match!
      const isBareVou = /^(?:eu\s+)?vou\s+(?!de\s+|jogar\s+)/i.test(ascii);
      const isBareSou = /^(?:eu\s+)?sou\s+/i.test(ascii);
      const extracted = extractRoleAndChampion(match[1]);
      if (isBareVou || isBareSou) {
        if (!extracted.role) continue;
        return { type: "set_context", role: extracted.role };
      }
      if (extracted.role || extracted.champion) {
        const cmd = { type: "set_context" };
        if (extracted.role) cmd.role = extracted.role;
        if (extracted.champion) cmd.champion = extracted.champion;
        return cmd;
      }
    }
  }

  return null;
}

module.exports = {
  parseLolCommand,
  extractRoleAndChampion,
};
