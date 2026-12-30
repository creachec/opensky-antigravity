// Context-gated instant local voice/text editing shortcuts for Adobe After Effects
// and Adobe Premiere Pro (PT-BR & EN). Never intercepts commands outside Adobe apps
// and never matches multi-clause prompts.

const AE_PATTERN = /afterfx|after effects|com\.adobe\.aftereffects/i;
const PPRO_PATTERN = /premiere|com\.adobe\.premierepro/i;

function adobeAppFromInfo(appInfo) {
  if (!appInfo || typeof appInfo !== "object") return null;
  const fields = [appInfo.id, appInfo.name, appInfo.file].filter(
    (v) => typeof v === "string" && v.length > 0,
  );
  if (!fields.length) return null;
  const combined = fields.join(" ");
  if (AE_PATTERN.test(combined)) return "aftereffects";
  if (PPRO_PATTERN.test(combined)) return "premiere";
  return null;
}

const LEADING_FILLERS = [
  /^(?:(?:hey|hi|ei|oi)[,\s]+)?open\s*sky[,\s.!?:-]+/,
  /^(?:por favor|please)[,\s]+/,
  /^(?:voce pode|pode|poderia|can you|could you)\s+/,
  /^(?:no|in)\s+(?:adobe\s+)?(?:premiere(?:\s+pro)?|after(?:\s+effects)?|ae)[,\s]+/,
];

const TRAILING_FILLERS = [
  /[,\s]+(?:por favor|please)$/,
  /[,\s]+(?:no|in)\s+(?:adobe\s+)?(?:premiere(?:\s+pro)?|after(?:\s+effects)?|ae)$/,
];

function normalizeAdobePhrase(input) {
  let text = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[-–—]/g, " ")
    .replace(/^\s+|\s+$/g, "")
    .replace(/[.!?。！？]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();

  for (let pass = 0; pass < 6; pass++) {
    const before = text;
    for (const pattern of LEADING_FILLERS) {
      text = text.replace(pattern, "").trim();
    }
    for (const pattern of TRAILING_FILLERS) {
      text = text.replace(pattern, "").trim();
    }
    text = text.replace(/^[,\s]+|[,\s.!?。！？]+$/gu, "").trim();
    if (text === before) break;
  }

  return text;
}

// Each rule maps exact normalized phrases to app-specific key chords.
// lang: "pt" | "en" | "both". English terms are accepted in every locale
// (matching app/languages.js and real-world PT-BR editor usage).
const COMMANDS = [
  // Play / Pause
  {
    phrases: [
      ["tocar", "pt"],
      ["pausar", "pt"],
      ["reproduzir", "pt"],
      ["dar play", "pt"],
      ["play", "both"],
      ["pause", "both"],
      ["play pause", "both"],
    ],
    premiere: "space",
    aftereffects: "space",
  },
  // Split / Cut at playhead
  {
    phrases: [
      ["cortar aqui", "pt"],
      ["fazer corte", "pt"],
      ["fazer um corte", "pt"],
      ["dividir camada", "pt"],
      ["corte", "pt"],
      ["cortar clip", "pt"],
      ["cortar clipe", "pt"],
      ["dividir clip", "pt"],
      ["dividir clipe", "pt"],
      ["split layer", "en"],
      ["add edit", "en"],
      ["razor here", "en"],
      ["cut here", "en"],
      ["split here", "en"],
    ],
    premiere: "primary+k",
    aftereffects: "primary+shift+d",
  },
  // Easy Ease (AE)
  {
    phrases: [
      ["easy ease", "both"],
      ["suavizar keyframes", "pt"],
      ["suavizar quadros", "pt"],
      ["aplicar easy ease", "pt"],
    ],
    aftereffects: "f9",
  },
  // Easy Ease In (AE)
  {
    phrases: [
      ["easy ease in", "both"],
      ["suavizar entrada", "pt"],
      ["suavizar entrada dos keyframes", "pt"],
    ],
    aftereffects: "shift+f9",
  },
  // Easy Ease Out (AE)
  {
    phrases: [
      ["easy ease out", "both"],
      ["suavizar saida", "pt"],
      ["suavizar saida dos keyframes", "pt"],
    ],
    aftereffects: "primary+shift+f9",
  },
  // Maximize / Restore Panel
  {
    phrases: [
      ["maximizar painel", "pt"],
      ["tela cheia no painel", "pt"],
      ["painel em tela cheia", "pt"],
      ["restaurar painel", "pt"],
      ["maximize panel", "en"],
      ["restore panel", "en"],
    ],
    premiere: "`",
    aftereffects: "`",
  },
  // Fit Timeline
  {
    phrases: [
      ["ajustar timeline", "pt"],
      ["zoom total", "pt"],
      ["ver tudo na timeline", "pt"],
      ["encaixar timeline", "pt"],
      ["ajustar linha do tempo", "pt"],
      ["fit timeline", "en"],
      ["zoom to fit", "en"],
    ],
    premiere: "\\",
    aftereffects: ";",
  },
  // Timeline Zoom In
  {
    phrases: [
      ["aproximar timeline", "pt"],
      ["aumentar timeline", "pt"],
      ["aproximar linha do tempo", "pt"],
      ["dar zoom na timeline", "pt"],
      ["zoom in timeline", "both"],
      ["zoom timeline in", "en"],
    ],
    premiere: "=",
    aftereffects: "=",
  },
  // Timeline Zoom Out
  {
    phrases: [
      ["afastar timeline", "pt"],
      ["diminuir timeline", "pt"],
      ["afastar linha do tempo", "pt"],
      ["tirar zoom da timeline", "pt"],
      ["zoom out timeline", "both"],
      ["zoom timeline out", "en"],
    ],
    premiere: "-",
    aftereffects: "-",
  },
  // Next Frame
  {
    phrases: [
      ["proximo frame", "pt"],
      ["avancar frame", "pt"],
      ["proximo quadro", "pt"],
      ["avancar quadro", "pt"],
      ["avancar um frame", "pt"],
      ["next frame", "en"],
    ],
    premiere: "right",
    aftereffects: "pagedown",
  },
  // Previous Frame
  {
    phrases: [
      ["frame anterior", "pt"],
      ["voltar frame", "pt"],
      ["quadro anterior", "pt"],
      ["voltar quadro", "pt"],
      ["voltar um frame", "pt"],
      ["previous frame", "en"],
      ["prev frame", "en"],
    ],
    premiere: "left",
    aftereffects: "pageup",
  },
  // Mark In / Work Area Start
  {
    phrases: [
      ["ponto de entrada", "pt"],
      ["marcar entrada", "pt"],
      ["definir entrada", "pt"],
      ["mark in", "en"],
    ],
    premiere: "i",
    aftereffects: "b",
  },
  // Mark Out / Work Area End
  {
    phrases: [
      ["ponto de saida", "pt"],
      ["marcar saida", "pt"],
      ["definir saida", "pt"],
      ["mark out", "en"],
    ],
    premiere: "o",
    aftereffects: "n",
  },
  // Reveal Keyframes (AE)
  {
    phrases: [
      ["mostrar keyframes", "pt"],
      ["ver keyframes", "pt"],
      ["mostrar quadros chave", "pt"],
      ["reveal keyframes", "en"],
    ],
    aftereffects: "u",
  },
  // Reveal Modified (AE)
  {
    phrases: [
      ["mostrar modificados", "pt"],
      ["ver tudo alterado", "pt"],
      ["mostrar alterados", "pt"],
      ["reveal modified", "en"],
    ],
    aftereffects: "u",
  },
  // Transform properties (AE)
  {
    phrases: [
      ["mostrar escala", "pt"],
      ["escala", "pt"],
      ["scale", "en"],
      ["show scale", "en"],
      ["reveal scale", "en"],
    ],
    aftereffects: "s",
  },
  {
    phrases: [
      ["mostrar posicao", "pt"],
      ["posicao", "pt"],
      ["position", "en"],
      ["show position", "en"],
      ["reveal position", "en"],
    ],
    aftereffects: "p",
  },
  {
    phrases: [
      ["mostrar rotacao", "pt"],
      ["rotacao", "pt"],
      ["rotation", "en"],
      ["show rotation", "en"],
      ["reveal rotation", "en"],
    ],
    aftereffects: "r",
  },
  {
    phrases: [
      ["mostrar opacidade", "pt"],
      ["opacidade", "pt"],
      ["opacity", "en"],
      ["show opacity", "en"],
      ["reveal opacity", "en"],
    ],
    aftereffects: "t",
  },
  {
    phrases: [
      ["mostrar ancora", "pt"],
      ["ancora", "pt"],
      ["ponto de ancora", "pt"],
      ["anchor point", "en"],
      ["show anchor point", "en"],
      ["reveal anchor point", "en"],
    ],
    aftereffects: "a",
  },
  // Unlink (Premiere)
  {
    phrases: [
      ["desvincular", "pt"],
      ["desagrupar audio", "pt"],
      ["desvincular audio", "pt"],
      ["desvincular clipe", "pt"],
      ["desvincular clip", "pt"],
      ["unlink", "en"],
    ],
    premiere: "primary+l",
  },
  // Add Marker
  {
    phrases: [
      ["adicionar marcador", "pt"],
      ["marcar aqui", "pt"],
      ["colocar marcador", "pt"],
      ["novo marcador", "pt"],
      ["inserir marcador", "pt"],
      ["add marker", "en"],
    ],
    premiere: "m",
    aftereffects: "num*",
  },
  // Undo / Redo / Save
  {
    phrases: [
      ["desfazer", "pt"],
      ["undo", "en"],
    ],
    premiere: "primary+z",
    aftereffects: "primary+z",
  },
  {
    phrases: [
      ["refazer", "pt"],
      ["redo", "en"],
    ],
    premiere: "primary+shift+z",
    aftereffects: "primary+shift+z",
  },
  {
    phrases: [
      ["salvar projeto", "pt"],
      ["salvar", "pt"],
      ["save project", "en"],
      ["save", "en"],
    ],
    premiere: "primary+s",
    aftereffects: "primary+s",
  },
  // RAM Preview (AE)
  {
    phrases: [
      ["preview", "both"],
      ["ram preview", "both"],
      ["pre visualizar", "pt"],
    ],
    aftereffects: "num0",
  },
  // Tools
  {
    phrases: [
      ["ferramenta selecao", "pt"],
      ["ferramenta de selecao", "pt"],
      ["ferramenta seta", "pt"],
      ["selection tool", "en"],
    ],
    premiere: "v",
    aftereffects: "v",
  },
  {
    phrases: [
      ["ferramenta corte", "pt"],
      ["ferramenta de corte", "pt"],
      ["gilete", "pt"],
      ["ferramenta gilete", "pt"],
      ["lamina", "pt"],
      ["ferramenta lamina", "pt"],
      ["razor tool", "en"],
    ],
    premiere: "c",
  },
  {
    phrases: [
      ["ferramenta mao", "pt"],
      ["ferramenta de mao", "pt"],
      ["hand tool", "en"],
    ],
    premiere: "h",
    aftereffects: "h",
  },
  {
    phrases: [
      ["ferramenta caneta", "pt"],
      ["ferramenta de caneta", "pt"],
      ["pen tool", "en"],
    ],
    premiere: "p",
    aftereffects: "g",
  },
];

// Pre-build O(1) lookup tables per app.
const LOOKUP = {
  aftereffects: Object.create(null),
  premiere: Object.create(null),
};

for (const cmd of COMMANDS) {
  for (const [phrase, lang] of cmd.phrases) {
    if (cmd.aftereffects) {
      LOOKUP.aftereffects[phrase] = { key: cmd.aftereffects, lang };
    }
    if (cmd.premiere) {
      LOOKUP.premiere[phrase] = { key: cmd.premiere, lang };
    }
  }
}

function languageAllows(entryLang, language) {
  if (entryLang === "en" || entryLang === "both") return true;
  if (!language || language === "auto") return true;
  const code = String(language).toLowerCase();
  return code === "pt" || code.startsWith("pt-");
}

function matchAdobeCommand(input, adobeApp, language = "auto") {
  if (adobeApp !== "aftereffects" && adobeApp !== "premiere") return null;
  if (typeof input !== "string" || !input.trim()) return null;

  const normalized = normalizeAdobePhrase(input);
  if (!normalized) return null;

  const table = LOOKUP[adobeApp];
  const entry = table[normalized];
  if (!entry) return null;
  if (!languageAllows(entry.lang, language)) return null;

  return { action: "press", text: entry.key };
}

module.exports = {
  adobeAppFromInfo,
  matchAdobeCommand,
};
