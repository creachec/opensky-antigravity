const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "delete",
  "void",
  "typeof",
  "in",
  "instanceof",
  "new",
  "do",
  "else",
  "yield",
  "await",
  "of",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

const NON_MEMBER_BRACKET_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "delete",
  "void",
  "typeof",
  "in",
  "instanceof",
  "new",
  "do",
  "else",
  "yield",
  "await",
  "of",
]);

const DANGEROUS_BRACKET_TARGETS = new Set([
  "this",
  "window",
  "global",
  "globalThis",
  "self",
  "system",
  "$",
]);

const DANGEROUS_BRACKET_IDENTIFIERS = new Set([
  "String",
  "fromCharCode",
  "decodeURI",
  "decodeURIComponent",
  "unescape",
  "eval",
  "Function",
]);

const SAFE_ENUM_BRACKET_TARGETS = new Set(["ParagraphJustification"]);

const RAW_HIGH_RISK_RULES = [
  {
    id: "system-call",
    reason: "Executes OS shell commands via system.callSystem",
    pattern: /\bsystem\s*\.\s*callSystem\b/i,
  },
  {
    id: "system-computed",
    reason: "Accesses ExtendScript system object via computed property",
    pattern: /\bsystem\s*\[/,
  },
  {
    id: "dollar-global",
    reason: "Accesses ExtendScript global scope via $.global or $[...]",
    pattern: /\$\s*(?:\.\s*global\b|\[)/,
  },
  {
    id: "dollar-evalfile",
    reason: "Loads or evaluates external script via $.evalFile or $.eval",
    pattern: /\$\s*\.\s*(?:evalFile|eval|setenv)\b/,
  },
  {
    id: "dynamic-eval",
    reason: "Evaluates dynamic code via eval()",
    pattern: /(?:^|[^\w$])eval\s*\(/,
  },
  {
    id: "dynamic-function",
    reason: "Constructs dynamic code via Function()",
    pattern: /(?:\bnew\s+Function\b|(?:^|[^\w$])Function\s*\()/,
  },
  {
    id: "disk-open-write",
    reason: "Opens a file for writing or appending",
    pattern: /\.\s*open\s*\(\s*["'][wae]/i,
  },
  {
    id: "render-export",
    reason: "Renders or exports media to disk",
    pattern:
      /\brenderQueue\s*\.\s*render\b|\bencodeSequence\b|\bexportAsMediaDirect\b|\bexportAOM\b|\bsaveFrameToPng\b/,
  },
  {
    id: "execute-command",
    reason: "Invokes arbitrary After Effects menu command via executeCommand()",
    pattern: /\bapp\s*\.\s*executeCommand\s*\(/,
  },
  {
    id: "app-lifecycle",
    reason:
      "Quits, closes project, or purges caches (app.quit / close / purge)",
    pattern:
      /\bapp\s*\.\s*(?:quit|exitAfterLaunchAndEval|purge)\b|\bapp\s*\.\s*project\s*\.\s*close\b/,
  },
  {
    id: "obfuscation-escape-raw",
    reason: "Contains obfuscated character escapes (\\u or \\x)",
    pattern: /\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}/i,
  },
];

const CODE_HIGH_RISK_RULES = [
  {
    id: "filesystem-network-shell-api",
    reason:
      "References restricted filesystem, network, or shell API (File/Folder/system/ExternalObject/Socket/BridgeTalk)",
    pattern: /\b(?:File|Folder|system|ExternalObject|Socket|BridgeTalk)\b/,
  },
  {
    id: "dollar-helper",
    reason: "References ExtendScript $ helper object",
    pattern: /(?<![A-Za-z0-9_$])\$(?![A-Za-z0-9_$])|\$\s*(?:\.|\[)/,
  },
  {
    id: "eval-or-function-ref",
    reason: "References eval or Function constructor",
    pattern: /\b(?:eval|Function)\b/,
  },
  {
    id: "prototype-constructor-escape",
    reason: "Accesses constructor or prototype chain",
    pattern: /\.\s*constructor\b|\b(?:__proto__|prototype)\b/,
  },
  {
    id: "destructive-lifecycle-render-method",
    reason:
      "Invokes destructive, filesystem, lifecycle, render, or export method",
    pattern:
      /\.\s*(?:close|quit|purge|executeCommand|render|encode\w*|export\w*|savePref\w*|exitAfterLaunchAndEval|saveFrameToPng|remove(?:Folder)?|rename|execute|write(?:ln)?|copy)\b/,
  },
  {
    id: "obfuscation-decode-api",
    reason:
      "Constructs or decodes strings dynamically (decodeURI/decodeURIComponent/unescape/fromCharCode)",
    pattern: /\b(?:decodeURI|decodeURIComponent|unescape|fromCharCode)\b/,
  },
];

const SAFE_NULL_PROJECT_GUARD =
  /if\s*\(\s*!\s*app\s*\.\s*project\s*\)\s*\{\s*if\s*\(\s*typeof\s+app\s*\.\s*newProject\s*===\s*(?:""|'')\s*\)\s*\{\s*app\s*\.\s*newProject\s*\(\s*\)\s*;?\s*\}/g;

const EDIT_MUTATION_RULES = [
  {
    reason: "Modifies an object property",
    pattern:
      /(?:\.\s*[A-Za-z_$][\w$]*|\])\s*(?:(?:[+\-*/%&|^]|<<|>>|>>>)?=(?!=)|\+\+|--)/,
  },
  {
    reason: "Deletes an object property",
    pattern: /\bdelete\s+/,
  },
  {
    reason: "Invokes a mutating host method",
    pattern:
      /\.\s*(?:set[A-Z]\w*|add(?:[A-Z]\w*)?|create(?:[A-Z]\w*)?|insert(?:[A-Z]\w*)?|overwrite(?:[A-Z]\w*)?|delete(?:[A-Z]\w*)?|clear(?:[A-Z]\w*)?|duplicate(?:[A-Z]\w*)?|move(?:[A-Z]\w*)?|apply(?:[A-Z]\w*)?|import(?:[A-Z]\w*)?|replace(?:Source|With\w*|[A-Z]\w*)|save(?:[A-Z]\w*)?|new[A-Z]\w*|beginUndoGroup|endUndoGroup|precompose|split[A-Z]\w*|trim[A-Z]\w*|enable(?:[A-Z]\w*)?|disable(?:[A-Z]\w*)?|mute(?:[A-Z]\w*)?|solo(?:[A-Z]\w*)?|lock(?:[A-Z]\w*)?|unlock(?:[A-Z]\w*)?|reset(?:[A-Z]\w*)?|undo|redo|copyToComp|autoOrient|collapseTransformation|link(?:[A-Z]\w*)?|unlink(?:[A-Z]\w*)?|nest(?:[A-Z]\w*)?|ripple(?:[A-Z]\w*)?|razor(?:[A-Z]\w*)?|cut(?:[A-Z]\w*)?|paste(?:[A-Z]\w*)?|close(?:[A-Z]\w*)?|open(?:[A-Z]\w*)?|start(?:[A-Z]\w*)?|stop(?:[A-Z]\w*)?|play(?:[A-Z]\w*)?|pause(?:[A-Z]\w*)?|toggle(?:[A-Z]\w*)?|update(?:[A-Z]\w*)?|modify(?:[A-Z]\w*)?|assign(?:[A-Z]\w*)?|attach(?:[A-Z]\w*)?|detach(?:[A-Z]\w*)?|bake(?:[A-Z]\w*)?|convert(?:[A-Z]\w*)?|flatten(?:[A-Z]\w*)?|merge(?:[A-Z]\w*)?)\s*\(/,
  },
  {
    reason: "Calls Adobe QE DOM API",
    pattern: /\bqe\s*\./,
  },
];

function isIdentStart(ch) {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36 ||
    c > 127
  );
}

function isIdentPart(ch) {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function canStartRegex(lastType, lastText, lastParenWasControl) {
  if (
    lastType === "start" ||
    lastType === "punct" ||
    lastType === "closeBrace"
  ) {
    return true;
  }
  if (lastType === "closeParen") return lastParenWasControl;
  if (lastType === "keyword") return REGEX_PREFIX_KEYWORDS.has(lastText);
  return false;
}

function scanJs(code, { stripStrings = false } = {}) {
  let out = "";
  const tokens = [];
  let suspiciousEscape = false;
  let i = 0;
  const n = code.length;

  let lastType = "start";
  let lastText = "";
  const parenStack = [];
  let lastParenWasControl = false;

  while (i < n) {
    const ch = code[i];
    const next = i + 1 < n ? code[i + 1] : "";

    // Whitespace
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "\f" ||
      ch === "\v" ||
      ch === "\u2028" ||
      ch === "\u2029"
    ) {
      out += ch;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (
        i < n &&
        code[i] !== "\n" &&
        code[i] !== "\r" &&
        code[i] !== "\u2028" &&
        code[i] !== "\u2029"
      ) {
        i += 1;
      }
      out += "\n";
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n) {
        if (code[i] === "*" && i + 1 < n && code[i + 1] === "/") {
          i += 2;
          break;
        }
        i += 1;
      }
      out += " ";
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      out += quote;
      i += 1;
      while (i < n) {
        const c = code[i];
        if (c === "\\" && i + 1 < n) {
          const esc = code[i + 1];
          if (
            esc === "x" ||
            esc === "X" ||
            esc === "u" ||
            esc === "U" ||
            (esc >= "0" && esc <= "7")
          ) {
            suspiciousEscape = true;
          }
          if (!stripStrings) out += c + esc;
          i += 2;
          continue;
        }
        if (!stripStrings) out += c;
        i += 1;
        if (c === quote) break;
      }
      if (stripStrings) out += quote;
      const raw = code.slice(start, i);
      tokens.push({ type: "string", raw, text: raw });
      lastType = "string";
      lastText = raw;
      continue;
    }

    // RegExp literal vs division operator
    if (ch === "/" && canStartRegex(lastType, lastText, lastParenWasControl)) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = code[i];
        if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") {
          break;
        }
        if (c === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          i += 1;
          continue;
        }
        if (c === "]") {
          inClass = false;
          i += 1;
          continue;
        }
        i += 1;
        if (c === "/" && !inClass) break;
      }
      const flagsStart = i;
      while (i < n && /[a-zA-Z]/.test(code[i])) {
        i += 1;
      }
      const flags = code.slice(flagsStart, i);
      const raw = code.slice(start, i);
      out += stripStrings ? "/ /" + flags : raw;
      tokens.push({ type: "regex", raw, text: raw });
      lastType = "regex";
      lastText = raw;
      continue;
    }

    // Identifier or keyword
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < n && isIdentPart(code[i])) {
        i += 1;
      }
      const word = code.slice(start, i);
      out += word;
      const isPropertyName = lastType === "punct" && lastText === ".";
      const isKeyword =
        !isPropertyName &&
        (REGEX_PREFIX_KEYWORDS.has(word) || CONTROL_PAREN_KEYWORDS.has(word));
      const tokType = isKeyword ? "keyword" : "ident";
      tokens.push({ type: tokType, raw: word, text: word });
      lastType = tokType;
      lastText = word;
      continue;
    }

    // Numeric literal
    if (isDigit(ch) || (ch === "." && i + 1 < n && isDigit(next))) {
      const start = i;
      i += 1;
      while (i < n && /[0-9a-fA-FxXoObBeE._]/.test(code[i])) {
        i += 1;
      }
      const raw = code.slice(start, i);
      out += raw;
      tokens.push({ type: "number", raw, text: raw });
      lastType = "number";
      lastText = raw;
      continue;
    }

    // Increment / decrement punctuators
    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      const raw = ch + next;
      out += raw;
      i += 2;
      tokens.push({ type: "incdec", raw, text: raw });
      lastType = "incdec";
      lastText = raw;
      continue;
    }

    // Delimiters & punctuators
    out += ch;
    i += 1;
    if (ch === "(") {
      const isCtrl =
        lastType === "keyword" && CONTROL_PAREN_KEYWORDS.has(lastText);
      parenStack.push(isCtrl);
      tokens.push({ type: "punct", raw: "(", text: "(" });
      lastType = "punct";
      lastText = "(";
    } else if (ch === ")") {
      lastParenWasControl = parenStack.length > 0 ? parenStack.pop() : false;
      tokens.push({
        type: "closeParen",
        raw: ")",
        text: ")",
        wasControl: lastParenWasControl,
      });
      lastType = "closeParen";
      lastText = ")";
    } else if (ch === "[") {
      tokens.push({ type: "openBracket", raw: "[", text: "[" });
      lastType = "punct";
      lastText = "[";
    } else if (ch === "]") {
      tokens.push({ type: "closeBracket", raw: "]", text: "]" });
      lastType = "closeBracket";
      lastText = "]";
    } else if (ch === "}") {
      tokens.push({ type: "closeBrace", raw: "}", text: "}" });
      lastType = "closeBrace";
      lastText = "}";
    } else {
      tokens.push({ type: "punct", raw: ch, text: ch });
      lastType = "punct";
      lastText = ch;
    }
  }

  return { out, tokens, suspiciousEscape };
}

function stripComments(code, { stripStrings = false } = {}) {
  return scanJs(typeof code === "string" ? code : "", { stripStrings }).out;
}

function isMemberBracketAccess(prev) {
  if (!prev) return false;
  if (prev.type === "closeBracket") return true;
  if (prev.type === "closeParen") return !prev.wasControl;
  if (prev.type === "ident") return !NON_MEMBER_BRACKET_KEYWORDS.has(prev.text);
  return false;
}

function detectDangerousBracketAccess(tokens) {
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type !== "openBracket") continue;
    const prev = i > 0 ? tokens[i - 1] : null;
    if (!isMemberBracketAccess(prev)) continue;

    // Collect balanced bracket contents
    let depth = 1;
    const inner = [];
    let j = i + 1;
    while (j < tokens.length && depth > 0) {
      if (tokens[j].type === "openBracket") depth += 1;
      else if (tokens[j].type === "closeBracket") {
        depth -= 1;
        if (depth === 0) break;
      }
      if (depth > 0) inner.push(tokens[j]);
      j += 1;
    }

    if (
      prev &&
      prev.type === "ident" &&
      DANGEROUS_BRACKET_TARGETS.has(prev.text)
    ) {
      return "Accesses global or restricted object via computed bracket notation";
    }

    const isSafeEnumLookup =
      prev &&
      prev.type === "ident" &&
      SAFE_ENUM_BRACKET_TARGETS.has(prev.text) &&
      inner.length === 1 &&
      inner[0].type === "string" &&
      /^["'][A-Z][A-Z0-9_]*["']$/.test(inner[0].raw);

    if (isSafeEnumLookup) continue;

    for (const tok of inner) {
      if (tok.type === "string") {
        return "Accesses object member via string bracket notation";
      }
      if (tok.type === "punct" && tok.text === "+") {
        return "Accesses object member via concatenated/dynamic bracket expression";
      }
      if (
        (tok.type === "ident" || tok.type === "keyword") &&
        DANGEROUS_BRACKET_IDENTIFIERS.has(tok.text)
      ) {
        return "Accesses object member via dynamically constructed bracket key";
      }
    }
  }
  return null;
}

function analyzeExtendScript(code, { undoGroup = true } = {}) {
  const raw = typeof code === "string" ? code : "";
  const decommentedScan = scanJs(raw, { stripStrings: false });
  const codeOnlyScan = scanJs(raw, { stripStrings: true });
  const decommented = decommentedScan.out;
  const codeOnly = codeOnlyScan.out;
  const reasons = [];
  const seen = new Set();

  const addReason = (reason) => {
    if (!seen.has(reason)) {
      seen.add(reason);
      reasons.push(reason);
    }
  };

  for (const rule of RAW_HIGH_RISK_RULES) {
    if (rule.pattern.test(raw) || rule.pattern.test(decommented)) {
      addReason(rule.reason);
    }
  }

  for (const rule of CODE_HIGH_RISK_RULES) {
    if (rule.pattern.test(codeOnly)) {
      addReason(rule.reason);
    }
  }

  const codeWithoutNullProjectGuard = codeOnly.replace(
    SAFE_NULL_PROJECT_GUARD,
    "",
  );
  if (/\.\s*newProject\b/.test(codeWithoutNullProjectGuard)) {
    addReason("Creates or replaces project via newProject()");
  }

  if (decommentedScan.suspiciousEscape) {
    addReason("Contains obfuscated string escape (\\x, \\u, or octal)");
  }

  const bracketReason = detectDangerousBracketAccess(decommentedScan.tokens);
  if (bracketReason) {
    addReason(bracketReason);
  }

  if (reasons.length > 0) {
    return {
      risk: "high",
      reasons,
      requiresStrictApproval: true,
      canAutoAllowUndoable: false,
    };
  }

  for (const rule of EDIT_MUTATION_RULES) {
    if (rule.pattern.test(codeOnly)) {
      addReason(rule.reason);
    }
  }

  if (reasons.length > 0) {
    return {
      risk: "edit",
      reasons,
      requiresStrictApproval: false,
      canAutoAllowUndoable: undoGroup !== false,
    };
  }

  return {
    risk: "read",
    reasons: [],
    requiresStrictApproval: false,
    canAutoAllowUndoable: true,
  };
}

function es3StringLiteral(value) {
  const str = String(value == null ? "" : value);
  let out = '"';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    const code = str.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code === 0x2028) out += "\\u2028";
    else if (code === 0x2029) out += "\\u2029";
    else if (code < 0x20) {
      const hex = code.toString(16);
      out += "\\u" + ("0000" + hex).slice(-4);
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function es3JsonPolyfill() {
  return [
    "function __osJsonEscape(str) {",
    '  var out = "\\"";',
    "  var i, ch, code, hex;",
    "  for (i = 0; i < str.length; i++) {",
    "    ch = str.charAt(i);",
    "    code = str.charCodeAt(i);",
    '    if (ch === "\\\\") out += "\\\\\\\\";',
    '    else if (ch === "\\"") out += "\\\\\\"";',
    '    else if (ch === "\\b") out += "\\\\b";',
    '    else if (ch === "\\f") out += "\\\\f";',
    '    else if (ch === "\\n") out += "\\\\n";',
    '    else if (ch === "\\r") out += "\\\\r";',
    '    else if (ch === "\\t") out += "\\\\t";',
    '    else if (code === 0x2028) out += "\\\\u2028";',
    '    else if (code === 0x2029) out += "\\\\u2029";',
    "    else if (code < 0x20) {",
    "      hex = code.toString(16);",
    '      out += "\\\\u" + ("0000" + hex).slice(-4);',
    "    } else {",
    "      out += ch;",
    "    }",
    "  }",
    '  return out + "\\"";',
    "}",
    "function __osJsonStringify(val, depth, seen) {",
    "  var d = typeof depth === 'number' ? depth : 0;",
    "  var s = seen || [];",
    "  var t = typeof val;",
    '  if (val === null || t === "undefined") return "null";',
    '  if (t === "boolean") return val ? "true" : "false";',
    '  if (t === "number") return isFinite(val) ? String(val) : "null";',
    '  if (t === "string") return __osJsonEscape(val);',
    '  if (t === "function") return "null";',
    '  if (d > 8) return "\\"[MaxDepth]\\"";',
    "  var i;",
    "  for (i = 0; i < s.length; i++) {",
    '    if (s[i] === val) return "\\"[Circular]\\"";',
    "  }",
    "  var tag = Object.prototype.toString.call(val);",
    '  if (tag === "[object Date]") {',
    "    return __osJsonEscape(String(val));",
    "  }",
    "  s.push(val);",
    "  var parts = [];",
    '  if (tag === "[object Array]") {',
    "    for (i = 0; i < val.length; i++) {",
    "      var elem;",
    "      try {",
    "        elem = val[i];",
    "      } catch (_eArr) {",
    "        elem = null;",
    "      }",
    '      if (typeof elem === "undefined" || typeof elem === "function") {',
    '        parts.push("null");',
    "      } else {",
    "        parts.push(__osJsonStringify(elem, d + 1, s));",
    "      }",
    "    }",
    "    s.pop();",
    '    return "[" + parts.join(",") + "]";',
    "  }",
    "  var k, v, own;",
    "  for (k in val) {",
    "    own = false;",
    "    try {",
    "      own = Object.prototype.hasOwnProperty.call(val, k);",
    "    } catch (_eOwn) {",
    "      own = true;",
    "    }",
    "    if (!own) continue;",
    "    try {",
    "      v = val[k];",
    "    } catch (_eProp) {",
    "      continue;",
    "    }",
    '    if (typeof v === "undefined" || typeof v === "function") continue;',
    '    parts.push(__osJsonEscape(String(k)) + ":" + __osJsonStringify(v, d + 1, s));',
    "  }",
    "  s.pop();",
    '  return "{" + parts.join(",") + "}";',
    "}",
  ].join("\n");
}

function normalizeAdobeApp(app) {
  const raw = String(app || "")
    .trim()
    .toLowerCase();
  if (raw === "aftereffects" || raw === "aeft" || raw === "ae") {
    return "aftereffects";
  }
  if (raw === "premiere" || raw === "ppro" || raw === "pr") {
    return "premiere";
  }
  return raw;
}

function wrapExtendScript({
  app,
  code,
  label = "Opensky Action",
  undoGroup = true,
  resultFile = null,
} = {}) {
  const normalizedApp = normalizeAdobeApp(app);
  const useUndo = normalizedApp === "aftereffects" && undoGroup !== false;
  const safeLabel = es3StringLiteral(label || "Opensky Action");
  const body = typeof code === "string" ? code : "";

  const lines = ["(function () {", es3JsonPolyfill(), "var __osPayload;"];

  if (useUndo) {
    lines.push("var __osUndoOpened = false;");
  }

  lines.push("try {");
  if (useUndo) {
    lines.push(
      '  if (typeof app !== "undefined" && app && typeof app.beginUndoGroup === "function") {',
      '    app.beginUndoGroup("Opensky: " + ' + safeLabel + ");",
      "    __osUndoOpened = true;",
      "  }",
    );
  }
  lines.push(
    "  var __osValue = (function () {",
    body,
    "  })();",
    '  __osPayload = { ok: true, result: typeof __osValue === "undefined" ? null : __osValue };',
    "} catch (__osErr) {",
    "  __osPayload = {",
    "    ok: false,",
    "    error: String(__osErr && __osErr.message ? __osErr.message : __osErr),",
    "    line: __osErr && __osErr.line ? __osErr.line : null",
    "  };",
    "}",
  );

  if (useUndo) {
    lines.push(
      "finally {",
      "  if (__osUndoOpened) {",
      "    try {",
      "      app.endUndoGroup();",
      "    } catch (_osUndoErr) {}",
      "  }",
      "}",
    );
  }

  lines.push("var __osJson = __osJsonStringify(__osPayload);");

  if (typeof resultFile === "string" && resultFile.length > 0) {
    const tmpLiteral = es3StringLiteral(resultFile + ".tmp");
    const finalLiteral = es3StringLiteral(resultFile);
    lines.push(
      "try {",
      "  var __osTmp = new File(" + tmpLiteral + ");",
      '  __osTmp.encoding = "UTF-8";',
      '  if (__osTmp.open("w")) {',
      "    __osTmp.write(__osJson);",
      "    __osTmp.close();",
      "    var __osFinal = new File(" + finalLiteral + ");",
      "    if (__osFinal.exists) {",
      "      __osFinal.remove();",
      "    }",
      "    if (!__osTmp.rename(__osFinal.name)) {",
      '      __osFinal.encoding = "UTF-8";',
      '      if (__osFinal.open("w")) {',
      "        __osFinal.write(__osJson);",
      "        __osFinal.close();",
      "      }",
      "    }",
      "  }",
      "} catch (_osWriteErr) {}",
    );
  }

  lines.push("return __osJson;", "})();");
  return lines.join("\n");
}

function validateEs3Syntax(code) {
  const raw = typeof code === "string" ? code : "";
  const warnings = [];
  const codeOnly = stripComments(raw, { stripStrings: true });

  if (/\b(?:const|let)\s+/.test(codeOnly)) {
    warnings.push(
      "ES6 block declarations (const/let) are not supported in ExtendScript ES3; use var.",
    );
  }
  if (/=>/.test(codeOnly)) {
    warnings.push(
      "Arrow functions (=>) are not supported in ExtendScript ES3; use function().",
    );
  }
  if (/`/.test(codeOnly)) {
    warnings.push(
      "Template literals (backticks) are not supported in ExtendScript ES3; use string concatenation.",
    );
  }
  if (/,\s*[}\]]/.test(codeOnly)) {
    warnings.push(
      "Trailing commas in objects or arrays are not supported in ExtendScript ES3.",
    );
  }
  if (/\bclass\s+[A-Za-z_$]/.test(codeOnly)) {
    warnings.push(
      "ES6 class syntax is not supported in ExtendScript ES3; use constructor functions.",
    );
  }
  if (/\basync\s+function\b|\bawait\s+/.test(codeOnly)) {
    warnings.push(
      "async/await syntax is not supported in ExtendScript ES3; ExtendScript executes synchronously.",
    );
  }

  return warnings;
}

module.exports = {
  analyzeExtendScript,
  es3JsonPolyfill,
  wrapExtendScript,
  validateEs3Syntax,
  normalizeAdobeApp,
  stripComments,
};
