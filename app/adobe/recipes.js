// Pro-grade ExtendScript recipe library for Adobe After Effects and Premiere Pro.
// Every compiled script is strict ECMAScript 3 (ES3) with safe literal escaping.

const MAX_SERIALIZE_DEPTH = 8;
const TICKS_PER_SECOND = 254016000000;

const AE_JUSTIFICATION = {
  left: "LEFT_JUSTIFY",
  center: "CENTER_JUSTIFY",
  right: "RIGHT_JUSTIFY",
  fullLeft: "FULL_JUSTIFY_LASTLINE_LEFT",
  fullCenter: "FULL_JUSTIFY_LASTLINE_CENTER",
  fullRight: "FULL_JUSTIFY_LASTLINE_RIGHT",
  full: "FULL_JUSTIFY_LASTLINE_FULL",
};

const AE_TRANSFORM_PROPS = {
  Position: "ADBE Position",
  Scale: "ADBE Scale",
  Rotation: "ADBE Rotate Z",
  Opacity: "ADBE Opacity",
};

const DEFAULT_AE_FOLDERS = {
  comps: "01_Comps",
  precomps: "02_Precomps",
  footage: "03_Footage",
  audio: "04_Audio",
  solids: "05_Solids",
};

const DEFAULT_PPRO_BINS = [
  "01_Footage",
  "02_Audio",
  "03_Graphics",
  "04_Sequences",
  "05_Exports",
];

function escapeEs3String(str) {
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = str.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "'") out += "\\'";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code === 0x2028) out += "\\u2028";
    else if (code === 0x2029) out += "\\u2029";
    else if (code < 0x20 || code === 0x7f) {
      out += "\\u" + code.toString(16).padStart(4, "0");
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function es3Literal(value, depth = 0) {
  if (depth > MAX_SERIALIZE_DEPTH) {
    throw new Error("Value exceeds maximum ES3 serialization depth.");
  }
  if (value === null || value === undefined) return "null";
  const type = typeof value;
  if (type === "boolean") return value ? "true" : "false";
  if (type === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Non-finite numbers cannot be serialized to ES3.");
    }
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (type === "string") return escapeEs3String(value);
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i++) {
      items.push(es3Literal(value[i], depth + 1));
    }
    return "[" + items.join(",") + "]";
  }
  if (type === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) {
      throw new Error("Only plain objects can be serialized to ES3.");
    }
    const entries = [];
    for (const key of Object.keys(value)) {
      if (value[key] === undefined) continue;
      entries.push(
        escapeEs3String(key) + ":" + es3Literal(value[key], depth + 1),
      );
    }
    return "{" + entries.join(",") + "}";
  }
  throw new Error(`Unsupported value type for ES3 serialization: ${type}`);
}

function isPlainObject(val) {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function assertAllowedKeys(params, allowedKeys, recipeId) {
  for (const key of Object.keys(params)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`Unknown parameter "${key}" for recipe "${recipeId}".`);
    }
  }
}

function parseString(
  val,
  name,
  {
    required = false,
    defaultValue = null,
    maxLen = 512,
    allowEmpty = false,
  } = {},
) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`Parameter "${name}" is required.`);
    return defaultValue;
  }
  if (typeof val !== "string") {
    throw new Error(`Parameter "${name}" must be a string.`);
  }
  if (val.includes("\0")) {
    throw new Error(`Parameter "${name}" must not contain NUL characters.`);
  }
  if (!allowEmpty && val.length === 0) {
    throw new Error(`Parameter "${name}" must be a non-empty string.`);
  }
  if (val.length > maxLen) {
    throw new Error(
      `Parameter "${name}" exceeds maximum length of ${maxLen} characters.`,
    );
  }
  return val;
}

function parseNumber(
  val,
  name,
  {
    required = false,
    defaultValue = null,
    min = -Infinity,
    max = Infinity,
    integer = false,
  } = {},
) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`Parameter "${name}" is required.`);
    return defaultValue;
  }
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new Error(`Parameter "${name}" must be a finite number.`);
  }
  if (integer && !Number.isInteger(val)) {
    throw new Error(`Parameter "${name}" must be an integer.`);
  }
  if (val < min || val > max) {
    throw new Error(`Parameter "${name}" must be between ${min} and ${max}.`);
  }
  return val;
}

function parseBoolean(val, name, defaultValue = false) {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val !== "boolean") {
    throw new Error(`Parameter "${name}" must be a boolean.`);
  }
  return val;
}

function parseEnum(val, name, allowed, defaultValue) {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val !== "string" || !allowed.includes(val)) {
    throw new Error(
      `Parameter "${name}" must be one of: ${allowed.join(", ")}.`,
    );
  }
  return val;
}

function parseColor(val, name, defaultValue, { allowNull = false } = {}) {
  if (val === undefined) return defaultValue;
  if (val === null) {
    if (allowNull) return null;
    throw new Error(`Parameter "${name}" must be an [r, g, b] color array.`);
  }
  if (
    !Array.isArray(val) ||
    val.length !== 3 ||
    val.some(
      (n) => typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1,
    )
  ) {
    throw new Error(
      `Parameter "${name}" must be an [r, g, b] array with numbers from 0 to 1.`,
    );
  }
  return [val[0], val[1], val[2]];
}

function parseVector(val, name, { minLen = 2, maxLen = 3 } = {}) {
  if (val === undefined || val === null) return null;
  if (
    !Array.isArray(val) ||
    val.length < minLen ||
    val.length > maxLen ||
    val.some((n) => typeof n !== "number" || !Number.isFinite(n))
  ) {
    throw new Error(
      `Parameter "${name}" must be an array of ${minLen}${minLen === maxLen ? "" : `-${maxLen}`} finite numbers.`,
    );
  }
  return val.slice();
}

function parseIntArray(val, name, { min = 0, max = 100000 } = {}) {
  if (val === undefined || val === null) return null;
  if (!Array.isArray(val)) {
    throw new Error(`Parameter "${name}" must be an array of integers.`);
  }
  if (val.length > 500) {
    throw new Error(`Parameter "${name}" exceeds 500 items.`);
  }
  return val.map((item, idx) =>
    parseNumber(item, `${name}[${idx}]`, {
      required: true,
      min,
      max,
      integer: true,
    }),
  );
}

function parseStringArray(
  val,
  name,
  { required = false, defaultValue = null, maxItems = 200, maxLen = 1024 } = {},
) {
  if (val === undefined || val === null) {
    if (required) throw new Error(`Parameter "${name}" is required.`);
    return defaultValue;
  }
  if (!Array.isArray(val)) {
    throw new Error(`Parameter "${name}" must be an array of strings.`);
  }
  if (required && val.length === 0) {
    throw new Error(`Parameter "${name}" must be a non-empty array.`);
  }
  if (val.length > maxItems) {
    throw new Error(`Parameter "${name}" exceeds ${maxItems} items.`);
  }
  return val.map((item, idx) =>
    parseString(item, `${name}[${idx}]`, { required: true, maxLen }),
  );
}

function parseEffectPropertyValue(val, key) {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    if (val.includes("\0") || val.length > 1024) {
      throw new Error(`Effect property "${key}" has an invalid string value.`);
    }
    return val;
  }
  if (
    Array.isArray(val) &&
    val.length >= 1 &&
    val.length <= 4 &&
    val.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return val.slice();
  }
  throw new Error(
    `Effect property "${key}" must be a finite number, boolean, string, or 1-4 number array.`,
  );
}

function buildExpressionSource(
  preset,
  { freq, amp, loopType, fps, expression },
) {
  if (preset === "wiggle") return `wiggle(${freq}, ${amp});`;
  if (preset === "loopOut") return `loopOut("${loopType}");`;
  if (preset === "loopIn") return `loopIn("${loopType}");`;
  if (preset === "posterizeTime") return `posterizeTime(${fps});\nvalue;`;
  if (preset === "time") return `value + time * ${amp};`;
  if (preset === "overshoot") {
    return [
      `var freq = ${freq};`,
      "var decay = 5.0;",
      "var n = 0;",
      "if (numKeys > 0) {",
      "  n = nearestKey(time).index;",
      "  if (key(n).time > time) { n--; }",
      "}",
      "if (n > 0) {",
      "  var t = time - key(n).time;",
      "  var v = velocityAtTime(key(n).time - 0.001);",
      "  var w = freq * Math.PI * 2;",
      "  value + v * (Math.sin(t * w) / Math.exp(decay * t) / w);",
      "} else {",
      "  value;",
      "}",
    ].join("\n");
  }
  if (preset === "bounce") {
    return [
      "var e = 0.7;",
      "var g = 5000;",
      "var nMax = 9;",
      "var n = 0;",
      "if (numKeys > 0) {",
      "  n = nearestKey(time).index;",
      "  if (key(n).time > time) { n--; }",
      "}",
      "if (n > 0) {",
      "  var t = time - key(n).time;",
      "  var v = -velocityAtTime(key(n).time - 0.001) * e;",
      "  var vl = length(v);",
      "  var vu = value instanceof Array ? (vl > 0 ? normalize(v) : [0, 0, 0]) : (v < 0 ? -1 : 1);",
      "  var tCur = 0;",
      "  var segDur = (2 * vl) / g;",
      "  var tNext = segDur;",
      "  var nb = 1;",
      "  while (tNext < t && nb <= nMax) {",
      "    vl *= e;",
      "    segDur *= e;",
      "    tCur = tNext;",
      "    tNext += segDur;",
      "    nb++;",
      "  }",
      "  if (nb <= nMax) {",
      "    var delta = t - tCur;",
      "    value + vu * delta * (vl - (g * delta) / 2);",
      "  } else {",
      "    value;",
      "  }",
      "} else {",
      "  value;",
      "}",
    ].join("\n");
  }
  return expression;
}

// Reusable ES3 snippet helpers embedded in generated scripts.
const ES3_AE_REQUIRE_COMP = [
  "var comp = app.project ? app.project.activeItem : null;",
  'var isComp = comp && (typeof CompItem !== "undefined" ? comp instanceof CompItem : typeof comp.layers !== "undefined");',
  'if (!isComp) { throw new Error("No active composition in After Effects."); }',
].join("\n");

const ES3_AE_REQUIRE_SELECTED_LAYERS = [
  "var selected = [];",
  "if (comp.selectedLayers) {",
  "  for (var _si = 0; _si < comp.selectedLayers.length; _si++) {",
  "    selected.push(comp.selectedLayers[_si]);",
  "  }",
  "}",
  'if (selected.length === 0) { throw new Error("No layers selected in the active composition."); }',
].join("\n");

const ES3_AE_TRANSFORM_HELPER = [
  "function getTransformGroup(layer) {",
  '  return layer.property ? (layer.property("ADBE Transform Group") || layer.transform) : layer.transform;',
  "}",
  "function getPropByNames(group, matchName, fallbackName) {",
  "  if (!group || !group.property) { return null; }",
  "  var p = group.property(matchName);",
  "  if (!p && fallbackName) { p = group.property(fallbackName); }",
  "  return p;",
  "}",
].join("\n");

const ES3_PPRO_REQUIRE_SEQ = [
  "if (!app.project || !app.project.activeSequence) {",
  '  throw new Error("No active sequence in Premiere Pro.");',
  "}",
  "var seq = app.project.activeSequence;",
].join("\n");

const ES3_PPRO_COLLECT_CLIPS = [
  "function collectClips(tracks, trackIndex, clipIndices) {",
  "  var out = [];",
  "  if (!tracks) { return out; }",
  '  var numTracks = typeof tracks.numTracks === "number" ? tracks.numTracks : tracks.length;',
  "  var startTrack = trackIndex !== null ? trackIndex : 0;",
  "  var endTrack = trackIndex !== null ? trackIndex : numTracks - 1;",
  "  if (trackIndex !== null && (trackIndex < 0 || trackIndex >= numTracks)) {",
  '    throw new Error("Track index out of range: " + trackIndex);',
  "  }",
  "  var t;",
  "  for (t = startTrack; t <= endTrack; t++) {",
  "    var track = tracks[t];",
  "    if (!track || !track.clips) { continue; }",
  '    var numClips = typeof track.clips.numItems === "number" ? track.clips.numItems : track.clips.length;',
  "    if (clipIndices !== null) {",
  "      var ci;",
  "      for (ci = 0; ci < clipIndices.length; ci++) {",
  "        var idx = clipIndices[ci];",
  "        if (idx >= 0 && idx < numClips) { out.push(track.clips[idx]); }",
  "      }",
  "    } else {",
  "      var foundSelected = false;",
  "      var c;",
  "      for (c = 0; c < numClips; c++) {",
  "        var clip = track.clips[c];",
  '        if (clip && typeof clip.isSelected === "function" && clip.isSelected()) {',
  "          out.push(clip);",
  "          foundSelected = true;",
  "        }",
  "      }",
  "      if (!foundSelected && trackIndex !== null) {",
  "        for (c = 0; c < numClips; c++) {",
  "          if (track.clips[c]) { out.push(track.clips[c]); }",
  "        }",
  "      }",
  "    }",
  "  }",
  "  return out;",
  "}",
].join("\n");

function wrapEs3Iife(bodyLines) {
  return "return (function () {\n" + bodyLines.join("\n") + "\n})();";
}

const recipes = {
  // =========================================================================
  // AFTER EFFECTS (18 recipes)
  // =========================================================================

  ae_create_comp: {
    id: "ae_create_comp",
    app: "aftereffects",
    title: "Create Composition",
    description:
      "Create a new After Effects composition and optionally open it in the viewer.",
    risk: "edit",
    undoGroup: "OpenSky: Create Composition",
    params: {
      name: { type: "string", default: "Comp 1" },
      width: { type: "integer", default: 1920 },
      height: { type: "integer", default: 1080 },
      fps: { type: "number", default: 30 },
      duration: { type: "number", default: 10 },
      bgColor: { type: "color", default: [0, 0, 0] },
      openInViewer: { type: "boolean", default: true },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const name = parseString(params.name, "name", {
        defaultValue: "Comp 1",
        maxLen: 256,
      });
      const width = parseNumber(params.width, "width", {
        defaultValue: 1920,
        min: 4,
        max: 30000,
        integer: true,
      });
      const height = parseNumber(params.height, "height", {
        defaultValue: 1080,
        min: 4,
        max: 30000,
        integer: true,
      });
      const fps = parseNumber(params.fps, "fps", {
        defaultValue: 30,
        min: 1,
        max: 999,
      });
      const duration = parseNumber(params.duration, "duration", {
        defaultValue: 10,
        min: 0.01,
        max: 10800,
      });
      const bgColor = parseColor(params.bgColor, "bgColor", [0, 0, 0]);
      const openInViewer = parseBoolean(
        params.openInViewer,
        "openInViewer",
        true,
      );
      return wrapEs3Iife([
        "if (!app.project) {",
        '  if (typeof app.newProject === "function") { app.newProject(); }',
        '  else { throw new Error("No open project in After Effects."); }',
        "}",
        "var comp = app.project.items.addComp(" +
          es3Literal(name) +
          ", " +
          es3Literal(width) +
          ", " +
          es3Literal(height) +
          ", 1.0, " +
          es3Literal(duration) +
          ", " +
          es3Literal(fps) +
          ");",
        "comp.bgColor = " + es3Literal(bgColor) + ";",
        "if (" +
          es3Literal(openInViewer) +
          ' && typeof comp.openInViewer === "function") {',
        "  comp.openInViewer();",
        "}",
        "return {",
        "  ok: true,",
        "  name: comp.name,",
        "  width: comp.width,",
        "  height: comp.height,",
        "  fps: comp.frameRate,",
        "  duration: comp.duration",
        "};",
      ]);
    },
  },

  ae_add_text: {
    id: "ae_add_text",
    app: "aftereffects",
    title: "Add Text Layer",
    description:
      "Add a styled text layer to the active composition with optional centered anchor.",
    risk: "edit",
    undoGroup: "OpenSky: Add Text Layer",
    params: {
      text: { type: "string", default: "Text" },
      name: { type: "string", default: null },
      fontSize: { type: "number", default: 72 },
      font: { type: "string", default: null },
      color: { type: "color", default: [1, 1, 1] },
      centerAnchor: { type: "boolean", default: true },
      position: { type: "vector", default: null },
      justification: { type: "enum", default: "center" },
      duration: { type: "number", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const text = parseString(params.text, "text", {
        defaultValue: "Text",
        maxLen: 10000,
      });
      const name = parseString(params.name, "name", {
        defaultValue: null,
        maxLen: 256,
      });
      const fontSize = parseNumber(params.fontSize, "fontSize", {
        defaultValue: 72,
        min: 1,
        max: 2000,
      });
      const font = parseString(params.font, "font", {
        defaultValue: null,
        maxLen: 256,
      });
      const color = parseColor(params.color, "color", [1, 1, 1]);
      const centerAnchor = parseBoolean(
        params.centerAnchor,
        "centerAnchor",
        true,
      );
      const position = parseVector(params.position, "position", {
        minLen: 2,
        maxLen: 3,
      });
      const justification = parseEnum(
        params.justification,
        "justification",
        Object.keys(AE_JUSTIFICATION),
        "center",
      );
      const duration = parseNumber(params.duration, "duration", {
        defaultValue: null,
        min: 0.01,
        max: 10800,
      });
      const justEnum = AE_JUSTIFICATION[justification];
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_TRANSFORM_HELPER,
        "var textVal = " + es3Literal(text) + ";",
        "var layer = comp.layers.addText(textVal);",
        "var layerName = " + es3Literal(name) + ";",
        "if (layerName !== null) { layer.name = layerName; }",
        'var textGroup = layer.property("ADBE Text Properties");',
        'var textProp = textGroup ? textGroup.property("ADBE Text Document") : null;',
        "if (textProp) {",
        "  var doc = textProp.value;",
        "  doc.text = textVal;",
        "  doc.fontSize = " + es3Literal(fontSize) + ";",
        "  doc.fillColor = " + es3Literal(color) + ";",
        "  doc.applyFill = true;",
        "  var fontName = " + es3Literal(font) + ";",
        "  if (fontName !== null) { doc.font = fontName; }",
        '  if (typeof ParagraphJustification !== "undefined" && ParagraphJustification[' +
          es3Literal(justEnum) +
          "]) {",
        "    doc.justification = ParagraphJustification[" +
          es3Literal(justEnum) +
          "];",
        "  }",
        "  textProp.setValue(doc);",
        "}",
        "var dur = " + es3Literal(duration) + ";",
        "if (dur !== null) {",
        "  layer.inPoint = comp.time;",
        "  layer.outPoint = comp.time + dur;",
        "}",
        "var tr = getTransformGroup(layer);",
        "if (" +
          es3Literal(centerAnchor) +
          ' && typeof layer.sourceRectAtTime === "function") {',
        "  var rect = layer.sourceRectAtTime(comp.time, false);",
        "  if (rect) {",
        '    var apProp = getPropByNames(tr, "ADBE Anchor Point", "Anchor Point");',
        "    if (apProp) {",
        "      apProp.setValue([rect.left + rect.width / 2, rect.top + rect.height / 2]);",
        "    }",
        "  }",
        "}",
        "var pos = " + es3Literal(position) + ";",
        "if (pos === null) { pos = [comp.width / 2, comp.height / 2]; }",
        'var posProp = getPropByNames(tr, "ADBE Position", "Position");',
        "if (posProp) { posProp.setValue(pos); }",
        "return {",
        "  ok: true,",
        "  index: layer.index,",
        "  name: layer.name,",
        "  position: pos",
        "};",
      ]);
    },
  },

  ae_add_solid: {
    id: "ae_add_solid",
    app: "aftereffects",
    title: "Add Solid / Adjustment / Null",
    description:
      "Add a solid, adjustment layer, or null object to the active composition.",
    risk: "edit",
    undoGroup: "OpenSky: Add Solid / Adjustment / Null",
    params: {
      type: { type: "enum", default: "solid" },
      name: { type: "string", default: null },
      color: { type: "color", default: [0, 0, 0] },
      duration: { type: "number", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const type = parseEnum(
        params.type,
        "type",
        ["solid", "adjustment", "null"],
        "solid",
      );
      const defaultName =
        type === "null"
          ? "Null"
          : type === "adjustment"
            ? "Adjustment Layer"
            : "Solid";
      const name = parseString(params.name, "name", {
        defaultValue: defaultName,
        maxLen: 256,
      });
      const color = parseColor(params.color, "color", [0, 0, 0]);
      const duration = parseNumber(params.duration, "duration", {
        defaultValue: null,
        min: 0.01,
        max: 10800,
      });
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        "var dur = " + es3Literal(duration) + ";",
        "if (dur === null) { dur = comp.duration; }",
        "var layerType = " + es3Literal(type) + ";",
        "var layerName = " + es3Literal(name) + ";",
        "var layer;",
        'if (layerType === "null") {',
        "  layer = comp.layers.addNull(dur);",
        "  layer.name = layerName;",
        "} else {",
        "  var aspect = comp.pixelAspect ? comp.pixelAspect : 1.0;",
        "  layer = comp.layers.addSolid(" +
          es3Literal(color) +
          ", layerName, comp.width, comp.height, aspect, dur);",
        '  if (layerType === "adjustment") { layer.adjustmentLayer = true; }',
        "}",
        "return {",
        "  ok: true,",
        "  type: layerType,",
        "  index: layer.index,",
        "  name: layer.name",
        "};",
      ]);
    },
  },

  ae_center_anchor: {
    id: "ae_center_anchor",
    app: "aftereffects",
    title: "Center Anchor Point",
    description:
      "Center anchor points using sourceRectAtTime while compensating Position so layers do not jump.",
    risk: "edit",
    undoGroup: "OpenSky: Center Anchor Point",
    params: {
      target: { type: "enum", default: "selected" },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const target = parseEnum(
        params.target,
        "target",
        ["selected", "all"],
        "selected",
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_TRANSFORM_HELPER,
        "var targetMode = " + es3Literal(target) + ";",
        "var layers = [];",
        "var i;",
        'if (targetMode === "all") {',
        "  for (i = 1; i <= comp.numLayers; i++) {",
        "    layers.push(comp.layer(i));",
        "  }",
        "} else {",
        "  if (comp.selectedLayers) {",
        "    for (i = 0; i < comp.selectedLayers.length; i++) {",
        "      layers.push(comp.selectedLayers[i]);",
        "    }",
        "  }",
        "}",
        'if (layers.length === 0) { throw new Error("No target layers found."); }',
        "var updated = 0;",
        "var skipped = 0;",
        "var t = comp.time;",
        "for (i = 0; i < layers.length; i++) {",
        "  var layer = layers[i];",
        '  if (!layer || layer.locked || typeof layer.sourceRectAtTime !== "function") {',
        "    skipped++;",
        "    continue;",
        "  }",
        "  var rect = layer.sourceRectAtTime(t, false);",
        "  if (!rect || (rect.width === 0 && rect.height === 0)) {",
        "    skipped++;",
        "    continue;",
        "  }",
        "  var tr = getTransformGroup(layer);",
        '  var apProp = getPropByNames(tr, "ADBE Anchor Point", "Anchor Point");',
        '  var posProp = getPropByNames(tr, "ADBE Position", "Position");',
        '  var scaleProp = getPropByNames(tr, "ADBE Scale", "Scale");',
        '  var rotProp = getPropByNames(tr, "ADBE Rotate Z", "Rotation");',
        "  if (!apProp || !posProp) { skipped++; continue; }",
        '  var oldA = typeof apProp.valueAtTime === "function" ? apProp.valueAtTime(t, false) : apProp.value;',
        "  var newA = [rect.left + rect.width / 2, rect.top + rect.height / 2];",
        "  if (oldA.length > 2) { newA.push(oldA[2]); }",
        "  var dx = newA[0] - oldA[0];",
        "  var dy = newA[1] - oldA[1];",
        '  var sc = scaleProp ? (typeof scaleProp.valueAtTime === "function" ? scaleProp.valueAtTime(t, false) : scaleProp.value) : [100, 100];',
        '  var rot = rotProp ? (typeof rotProp.valueAtTime === "function" ? rotProp.valueAtTime(t, false) : rotProp.value) : 0;',
        "  var sx = sc[0] / 100.0;",
        "  var sy = sc[1] / 100.0;",
        "  var rad = (rot * Math.PI) / 180.0;",
        "  var cosR = Math.cos(rad);",
        "  var sinR = Math.sin(rad);",
        "  var sdx = dx * sx;",
        "  var sdy = dy * sy;",
        "  var pdx = sdx * cosR - sdy * sinR;",
        "  var pdy = sdx * sinR + sdy * cosR;",
        "  if (apProp.numKeys > 0) {",
        "    apProp.setValueAtTime(t, newA);",
        "  } else {",
        "    apProp.setValue(newA);",
        "  }",
        "  if (posProp.dimensionsSeparated) {",
        '    var xProp = getPropByNames(tr, "ADBE Position_0", "X Position");',
        '    var yProp = getPropByNames(tr, "ADBE Position_1", "Y Position");',
        "    if (xProp) {",
        "      if (xProp.numKeys > 0) {",
        "        for (var xk = 1; xk <= xProp.numKeys; xk++) { xProp.setValueAtKey(xk, xProp.keyValue(xk) + pdx); }",
        "      } else {",
        "        xProp.setValue(xProp.value + pdx);",
        "      }",
        "    }",
        "    if (yProp) {",
        "      if (yProp.numKeys > 0) {",
        "        for (var yk = 1; yk <= yProp.numKeys; yk++) { yProp.setValueAtKey(yk, yProp.keyValue(yk) + pdy); }",
        "      } else {",
        "        yProp.setValue(yProp.value + pdy);",
        "      }",
        "    }",
        "  } else if (posProp.numKeys > 0) {",
        "    for (var pk = 1; pk <= posProp.numKeys; pk++) {",
        "      var kv = posProp.keyValue(pk);",
        "      var nextKv = [kv[0] + pdx, kv[1] + pdy];",
        "      if (kv.length > 2) { nextKv.push(kv[2]); }",
        "      posProp.setValueAtKey(pk, nextKv);",
        "    }",
        "  } else {",
        "    var oldP = posProp.value;",
        "    var newP = [oldP[0] + pdx, oldP[1] + pdy];",
        "    if (oldP.length > 2) { newP.push(oldP[2]); }",
        "    posProp.setValue(newP);",
        "  }",
        "  updated++;",
        "}",
        "return { ok: true, target: targetMode, updated: updated, skipped: skipped };",
      ]);
    },
  },

  ae_easy_ease: {
    id: "ae_easy_ease",
    app: "aftereffects",
    title: "Easy Ease Keyframes",
    description:
      "Apply KeyframeEase(speed, influence) to selected keyframes or all keyframes on selected layers.",
    risk: "edit",
    undoGroup: "OpenSky: Easy Ease Keyframes",
    params: {
      influence: { type: "number", default: 75 },
      speed: { type: "number", default: 0 },
      mode: { type: "enum", default: "both" },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const influence = parseNumber(params.influence, "influence", {
        defaultValue: 75,
        min: 0.1,
        max: 100,
      });
      const speed = parseNumber(params.speed, "speed", {
        defaultValue: 0,
        min: -100000,
        max: 100000,
      });
      const mode = parseEnum(
        params.mode,
        "mode",
        ["both", "in", "out"],
        "both",
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        "var influenceVal = " + es3Literal(influence) + ";",
        "var speedVal = " + es3Literal(speed) + ";",
        "var easeMode = " + es3Literal(mode) + ";",
        "function makeEase() {",
        '  return typeof KeyframeEase === "function" ? new KeyframeEase(speedVal, influenceVal) : { speed: speedVal, influence: influenceVal };',
        "}",
        "function easeCountForProp(prop) {",
        '  if (typeof PropertyValueType !== "undefined" && prop.propertyValueType) {',
        "    if (prop.propertyValueType === PropertyValueType.TwoD) { return 2; }",
        "    if (prop.propertyValueType === PropertyValueType.ThreeD) { return 3; }",
        "  }",
        "  return 1;",
        "}",
        "function buildEaseArray(count) {",
        "  var arr = [];",
        "  var n;",
        "  for (n = 0; n < count; n++) { arr.push(makeEase()); }",
        "  return arr;",
        "}",
        "function collectKeyframedProps(group, list) {",
        '  if (!group || typeof group.numProperties !== "number") { return; }',
        "  var idx;",
        "  for (idx = 1; idx <= group.numProperties; idx++) {",
        "    var p = group.property(idx);",
        "    if (!p) { continue; }",
        '    if (typeof p.numProperties === "number" && p.numProperties > 0) {',
        "      collectKeyframedProps(p, list);",
        '    } else if (typeof p.numKeys === "number" && p.numKeys > 0 && typeof p.setTemporalEaseAtKey === "function") {',
        "      list.push(p);",
        "    }",
        "  }",
        "}",
        "var targets = [];",
        "var i;",
        "if (comp.selectedProperties) {",
        "  for (i = 0; i < comp.selectedProperties.length; i++) {",
        "    var sp = comp.selectedProperties[i];",
        '    if (sp && typeof sp.numKeys === "number" && sp.numKeys > 0 && sp.selectedKeys && sp.selectedKeys.length > 0) {',
        "      targets.push({ prop: sp, keys: sp.selectedKeys });",
        "    }",
        "  }",
        "}",
        "if (targets.length === 0 && comp.selectedLayers && comp.selectedLayers.length > 0) {",
        "  var foundProps = [];",
        "  for (i = 0; i < comp.selectedLayers.length; i++) {",
        "    collectKeyframedProps(comp.selectedLayers[i], foundProps);",
        "  }",
        "  for (i = 0; i < foundProps.length; i++) {",
        "    var fp = foundProps[i];",
        "    var keys = [];",
        "    if (fp.selectedKeys && fp.selectedKeys.length > 0) {",
        "      keys = fp.selectedKeys;",
        "    } else {",
        "      for (var k = 1; k <= fp.numKeys; k++) { keys.push(k); }",
        "    }",
        "    targets.push({ prop: fp, keys: keys });",
        "  }",
        "}",
        'if (targets.length === 0) { throw new Error("No keyframes found on selected properties or layers."); }',
        "var easedKeys = 0;",
        "var updatedProps = 0;",
        "for (i = 0; i < targets.length; i++) {",
        "  var item = targets[i];",
        "  var prop = item.prop;",
        "  var dim = easeCountForProp(prop);",
        "  var propTouched = false;",
        "  for (var j = 0; j < item.keys.length; j++) {",
        "    var keyIndex = item.keys[j];",
        "    try {",
        '      var inArr = easeMode === "out" && typeof prop.keyInTemporalEase === "function" ? prop.keyInTemporalEase(keyIndex) : buildEaseArray(dim);',
        '      var outArr = easeMode === "in" && typeof prop.keyOutTemporalEase === "function" ? prop.keyOutTemporalEase(keyIndex) : buildEaseArray(dim);',
        "      prop.setTemporalEaseAtKey(keyIndex, inArr, outArr);",
        "      easedKeys++;",
        "      propTouched = true;",
        "    } catch (err) {",
        "      // Skip non-interpolable keyframes.",
        "    }",
        "  }",
        "  if (propTouched) { updatedProps++; }",
        "}",
        "return {",
        "  ok: true,",
        "  keyframesEased: easedKeys,",
        "  propertiesUpdated: updatedProps,",
        "  influence: influenceVal,",
        "  speed: speedVal,",
        "  mode: easeMode",
        "};",
      ]);
    },
  },

  ae_add_expression: {
    id: "ae_add_expression",
    app: "aftereffects",
    title: "Add Expression",
    description:
      "Apply a preset expression (wiggle, loopOut, loopIn, bounce, overshoot, posterizeTime, time) or custom expression.",
    risk: "edit",
    undoGroup: "OpenSky: Add Expression",
    params: {
      preset: { type: "enum", default: "wiggle" },
      property: { type: "enum", default: "Position" },
      freq: { type: "number", default: 2 },
      amp: { type: "number", default: 15 },
      loopType: { type: "enum", default: "cycle" },
      fps: { type: "number", default: 12 },
      expression: { type: "string", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const preset = parseEnum(
        params.preset,
        "preset",
        [
          "wiggle",
          "loopOut",
          "loopIn",
          "bounce",
          "overshoot",
          "posterizeTime",
          "time",
          "custom",
        ],
        "wiggle",
      );
      const property = parseEnum(
        params.property,
        "property",
        ["Position", "Scale", "Rotation", "Opacity", "selected"],
        "Position",
      );
      const freq = parseNumber(params.freq, "freq", {
        defaultValue: 2,
        min: 0.01,
        max: 1000,
      });
      const amp = parseNumber(params.amp, "amp", {
        defaultValue: 15,
        min: -100000,
        max: 100000,
      });
      const loopType = parseEnum(
        params.loopType,
        "loopType",
        ["cycle", "pingpong", "continue"],
        "cycle",
      );
      const fps = parseNumber(params.fps, "fps", {
        defaultValue: 12,
        min: 0.1,
        max: 240,
      });
      const expression = parseString(params.expression, "expression", {
        required: preset === "custom",
        defaultValue: null,
        maxLen: 20000,
      });
      const exprText = buildExpressionSource(preset, {
        freq,
        amp,
        loopType,
        fps,
        expression,
      });
      const matchName =
        property === "selected" ? null : AE_TRANSFORM_PROPS[property];
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_TRANSFORM_HELPER,
        "var exprCode = " + es3Literal(exprText) + ";",
        "var targetPropName = " + es3Literal(property) + ";",
        "var targetMatchName = " + es3Literal(matchName) + ";",
        "var applied = 0;",
        "var i;",
        'if (targetPropName === "selected") {',
        "  if (comp.selectedProperties) {",
        "    for (i = 0; i < comp.selectedProperties.length; i++) {",
        "      var sp = comp.selectedProperties[i];",
        "      if (sp && sp.canSetExpression) {",
        "        sp.expression = exprCode;",
        "        applied++;",
        "      }",
        "    }",
        "  }",
        "} else {",
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "  for (i = 0; i < selected.length; i++) {",
        "    var tr = getTransformGroup(selected[i]);",
        "    var prop = getPropByNames(tr, targetMatchName, targetPropName);",
        '    if (prop && (typeof prop.canSetExpression === "undefined" || prop.canSetExpression)) {',
        "      prop.expression = exprCode;",
        "      applied++;",
        "    }",
        "  }",
        "}",
        'if (applied === 0) { throw new Error("No expression-capable properties found."); }',
        "return {",
        "  ok: true,",
        "  preset: " + es3Literal(preset) + ",",
        "  property: targetPropName,",
        "  applied: applied,",
        "  expression: exprCode",
        "};",
      ]);
    },
  },

  ae_apply_effect: {
    id: "ae_apply_effect",
    app: "aftereffects",
    title: "Apply Effect",
    description:
      "Apply an After Effects effect by matchName or displayName to selected layers and set properties.",
    risk: "edit",
    undoGroup: "OpenSky: Apply Effect",
    params: {
      matchName: { type: "string", default: null },
      displayName: { type: "string", default: null },
      properties: { type: "object", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const matchName = parseString(params.matchName, "matchName", {
        defaultValue: null,
        maxLen: 256,
      });
      const displayName = parseString(params.displayName, "displayName", {
        defaultValue: null,
        maxLen: 256,
      });
      if (!matchName && !displayName) {
        throw new Error(
          'Recipe "ae_apply_effect" requires "matchName" or "displayName".',
        );
      }
      const propPairs = [];
      if (params.properties !== undefined && params.properties !== null) {
        if (!isPlainObject(params.properties)) {
          throw new Error('Parameter "properties" must be a plain object.');
        }
        const keys = Object.keys(params.properties);
        if (keys.length > 64) {
          throw new Error('Parameter "properties" exceeds 64 entries.');
        }
        for (const key of keys) {
          parseString(key, "properties key", { required: true, maxLen: 256 });
          propPairs.push([
            key,
            parseEffectPropertyValue(params.properties[key], key),
          ]);
        }
      }
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "var effMatch = " + es3Literal(matchName) + ";",
        "var effDisplay = " + es3Literal(displayName) + ";",
        "var propPairs = " + es3Literal(propPairs) + ";",
        "function findEffectProp(fx, key) {",
        "  var direct = fx.property(key);",
        "  if (direct) { return direct; }",
        "  var lower = key.toLowerCase();",
        '  if (typeof fx.numProperties === "number") {',
        "    for (var pi = 1; pi <= fx.numProperties; pi++) {",
        "      var candidate = fx.property(pi);",
        "      if (candidate && candidate.name && candidate.name.toLowerCase() === lower) {",
        "        return candidate;",
        "      }",
        "    }",
        "  }",
        "  return null;",
        "}",
        "var updated = 0;",
        "var propsSet = 0;",
        "var appliedName = effDisplay || effMatch;",
        "for (var i = 0; i < selected.length; i++) {",
        '  var fxGroup = selected[i].property("ADBE Effect Parade");',
        "  if (!fxGroup) { continue; }",
        "  var fx = null;",
        '  if (effMatch !== null && (typeof fxGroup.canAddProperty !== "function" || fxGroup.canAddProperty(effMatch))) {',
        "    fx = fxGroup.addProperty(effMatch);",
        "  }",
        '  if (!fx && effDisplay !== null && (typeof fxGroup.canAddProperty !== "function" || fxGroup.canAddProperty(effDisplay))) {',
        "    fx = fxGroup.addProperty(effDisplay);",
        "  }",
        "  if (!fx) { continue; }",
        "  if (fx.name) { appliedName = fx.name; }",
        "  for (var p = 0; p < propPairs.length; p++) {",
        "    var targetProp = findEffectProp(fx, propPairs[p][0]);",
        '    if (targetProp && typeof targetProp.setValue === "function") {',
        "      targetProp.setValue(propPairs[p][1]);",
        "      propsSet++;",
        "    }",
        "  }",
        "  updated++;",
        "}",
        'if (updated === 0) { throw new Error("Effect could not be applied to any selected layer."); }',
        "return {",
        "  ok: true,",
        "  effect: appliedName,",
        "  layersUpdated: updated,",
        "  propertiesSet: propsSet",
        "};",
      ]);
    },
  },

  ae_set_transform: {
    id: "ae_set_transform",
    app: "aftereffects",
    title: "Set Transform Properties",
    description:
      "Set Position, Scale, Rotation, Opacity, or Anchor Point on selected layers with optional keyframes.",
    risk: "edit",
    undoGroup: "OpenSky: Set Transform",
    params: {
      position: { type: "vector", default: null },
      scale: { type: "number|vector", default: null },
      rotation: { type: "number", default: null },
      opacity: { type: "number", default: null },
      anchorPoint: { type: "vector", default: null },
      addKeyframes: { type: "boolean", default: false },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const position = parseVector(params.position, "position", {
        minLen: 2,
        maxLen: 3,
      });
      let scale = null;
      if (params.scale !== undefined && params.scale !== null) {
        if (typeof params.scale === "number") {
          const s = parseNumber(params.scale, "scale", {
            min: -100000,
            max: 100000,
          });
          scale = [s, s];
        } else {
          scale = parseVector(params.scale, "scale", { minLen: 2, maxLen: 3 });
        }
      }
      const rotation = parseNumber(params.rotation, "rotation", {
        defaultValue: null,
        min: -360000,
        max: 360000,
      });
      const opacity = parseNumber(params.opacity, "opacity", {
        defaultValue: null,
        min: 0,
        max: 100,
      });
      const anchorPoint = parseVector(params.anchorPoint, "anchorPoint", {
        minLen: 2,
        maxLen: 3,
      });
      const addKeyframes = parseBoolean(
        params.addKeyframes,
        "addKeyframes",
        false,
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        ES3_AE_TRANSFORM_HELPER,
        "var posVal = " + es3Literal(position) + ";",
        "var scaleVal = " + es3Literal(scale) + ";",
        "var rotVal = " + es3Literal(rotation) + ";",
        "var opVal = " + es3Literal(opacity) + ";",
        "var apVal = " + es3Literal(anchorPoint) + ";",
        "var keyIt = " + es3Literal(addKeyframes) + ";",
        "var t = comp.time;",
        "function applyValue(prop, val) {",
        "  if (!prop) { return false; }",
        '  if (keyIt || (typeof prop.numKeys === "number" && prop.numKeys > 0)) {',
        "    prop.setValueAtTime(t, val);",
        "  } else {",
        "    prop.setValue(val);",
        "  }",
        "  return true;",
        "}",
        "var updated = 0;",
        "for (var i = 0; i < selected.length; i++) {",
        "  var tr = getTransformGroup(selected[i]);",
        "  if (!tr) { continue; }",
        '  if (apVal !== null) { applyValue(getPropByNames(tr, "ADBE Anchor Point", "Anchor Point"), apVal); }',
        '  if (posVal !== null) { applyValue(getPropByNames(tr, "ADBE Position", "Position"), posVal); }',
        '  if (scaleVal !== null) { applyValue(getPropByNames(tr, "ADBE Scale", "Scale"), scaleVal); }',
        '  if (rotVal !== null) { applyValue(getPropByNames(tr, "ADBE Rotate Z", "Rotation"), rotVal); }',
        '  if (opVal !== null) { applyValue(getPropByNames(tr, "ADBE Opacity", "Opacity"), opVal); }',
        "  updated++;",
        "}",
        "return { ok: true, layersUpdated: updated, addKeyframes: keyIt, time: t };",
      ]);
    },
  },

  ae_stagger_layers: {
    id: "ae_stagger_layers",
    app: "aftereffects",
    title: "Stagger Layers",
    description:
      "Stagger selected layers sequentially by frames or seconds, optionally reversed or aligned to playhead.",
    risk: "edit",
    undoGroup: "OpenSky: Stagger Layers",
    params: {
      stepFrames: { type: "number", default: 5 },
      stepSeconds: { type: "number", default: null },
      reverse: { type: "boolean", default: false },
      alignToPlayhead: { type: "boolean", default: false },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const stepFrames = parseNumber(params.stepFrames, "stepFrames", {
        defaultValue: 5,
        min: 0,
        max: 100000,
      });
      const stepSeconds = parseNumber(params.stepSeconds, "stepSeconds", {
        defaultValue: null,
        min: 0,
        max: 3600,
      });
      const reverse = parseBoolean(params.reverse, "reverse", false);
      const alignToPlayhead = parseBoolean(
        params.alignToPlayhead,
        "alignToPlayhead",
        false,
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "var stepSecParam = " + es3Literal(stepSeconds) + ";",
        "var stepFramesParam = " + es3Literal(stepFrames) + ";",
        "var rev = " + es3Literal(reverse) + ";",
        "var alignPlayhead = " + es3Literal(alignToPlayhead) + ";",
        "var ordered = [];",
        "var i;",
        "if (rev) {",
        "  for (i = selected.length - 1; i >= 0; i--) { ordered.push(selected[i]); }",
        "} else {",
        "  for (i = 0; i < selected.length; i++) { ordered.push(selected[i]); }",
        "}",
        "var frameDur = comp.frameDuration ? comp.frameDuration : (1.0 / (comp.frameRate || 30));",
        "var step = stepSecParam !== null ? stepSecParam : stepFramesParam * frameDur;",
        "var baseTime = alignPlayhead ? comp.time : ordered[0].inPoint;",
        "for (i = 0; i < ordered.length; i++) {",
        "  var layer = ordered[i];",
        "  var trimOffset = layer.inPoint - layer.startTime;",
        "  var targetIn = baseTime + i * step;",
        "  layer.startTime = targetIn - trimOffset;",
        "}",
        "return {",
        "  ok: true,",
        "  count: ordered.length,",
        "  stepSeconds: step,",
        "  baseTime: baseTime",
        "};",
      ]);
    },
  },

  ae_fit_to_comp: {
    id: "ae_fit_to_comp",
    app: "aftereffects",
    title: "Fit Layer to Comp",
    description:
      "Scale and center selected layers to fit the composition (contain, cover, width, or height).",
    risk: "edit",
    undoGroup: "OpenSky: Fit Layer to Comp",
    params: {
      mode: { type: "enum", default: "contain" },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const mode = parseEnum(
        params.mode,
        "mode",
        ["contain", "cover", "width", "height"],
        "contain",
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        ES3_AE_TRANSFORM_HELPER,
        "var fitMode = " + es3Literal(mode) + ";",
        "var updated = 0;",
        "var t = comp.time;",
        "for (var i = 0; i < selected.length; i++) {",
        "  var layer = selected[i];",
        '  var w = typeof layer.width === "number" && layer.width > 0 ? layer.width : 0;',
        '  var h = typeof layer.height === "number" && layer.height > 0 ? layer.height : 0;',
        '  if ((w <= 0 || h <= 0) && typeof layer.sourceRectAtTime === "function") {',
        "    var rect = layer.sourceRectAtTime(t, false);",
        "    if (rect) { w = rect.width; h = rect.height; }",
        "  }",
        "  if (w <= 0 || h <= 0) { continue; }",
        "  var rx = comp.width / w;",
        "  var ry = comp.height / h;",
        "  var factor;",
        '  if (fitMode === "width") { factor = rx; }',
        '  else if (fitMode === "height") { factor = ry; }',
        '  else if (fitMode === "cover") { factor = rx > ry ? rx : ry; }',
        "  else { factor = rx < ry ? rx : ry; }",
        "  var pct = factor * 100.0;",
        "  var tr = getTransformGroup(layer);",
        '  var scaleProp = getPropByNames(tr, "ADBE Scale", "Scale");',
        '  var posProp = getPropByNames(tr, "ADBE Position", "Position");',
        "  if (scaleProp) {",
        "    var curS = scaleProp.value;",
        "    if (curS && curS.length > 2) { scaleProp.setValue([pct, pct, pct]); }",
        "    else { scaleProp.setValue([pct, pct]); }",
        "  }",
        "  if (posProp) {",
        "    var curP = posProp.value;",
        "    if (curP && curP.length > 2) { posProp.setValue([comp.width / 2, comp.height / 2, curP[2]]); }",
        "    else { posProp.setValue([comp.width / 2, comp.height / 2]); }",
        "  }",
        "  updated++;",
        "}",
        "return { ok: true, mode: fitMode, layersUpdated: updated };",
      ]);
    },
  },

  ae_trim_or_split: {
    id: "ae_trim_or_split",
    app: "aftereffects",
    title: "Trim or Split Layers",
    description:
      "Split selected layers at CTI, trim in/out to CTI, or fit the comp work area to selected layers.",
    risk: "edit",
    undoGroup: "OpenSky: Trim or Split Layers",
    params: {
      mode: { type: "enum", default: "split" },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const mode = parseEnum(
        params.mode,
        "mode",
        ["split", "trimIn", "trimOut", "workAreaToSelected"],
        "split",
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "var editMode = " + es3Literal(mode) + ";",
        "var t = comp.time;",
        "var affected = 0;",
        "var i;",
        'if (editMode === "workAreaToSelected") {',
        "  var minIn = selected[0].inPoint;",
        "  var maxOut = selected[0].outPoint;",
        "  for (i = 1; i < selected.length; i++) {",
        "    if (selected[i].inPoint < minIn) { minIn = selected[i].inPoint; }",
        "    if (selected[i].outPoint > maxOut) { maxOut = selected[i].outPoint; }",
        "  }",
        "  if (minIn < 0) { minIn = 0; }",
        "  if (maxOut > comp.duration) { maxOut = comp.duration; }",
        "  var minDur = comp.frameDuration ? comp.frameDuration : 0.04;",
        "  var dur = maxOut - minIn;",
        "  if (dur < minDur) { dur = minDur; }",
        "  comp.workAreaStart = minIn;",
        "  comp.workAreaDuration = dur;",
        "  affected = selected.length;",
        "} else {",
        "  for (i = 0; i < selected.length; i++) {",
        "    var layer = selected[i];",
        '    if (editMode === "trimIn") {',
        "      if (t < layer.outPoint) { layer.inPoint = t; affected++; }",
        '    } else if (editMode === "trimOut") {',
        "      if (t > layer.inPoint) { layer.outPoint = t; affected++; }",
        "    } else {",
        "      if (t > layer.inPoint && t < layer.outPoint) {",
        "        var dup = layer.duplicate();",
        '        if (typeof dup.moveBefore === "function") { dup.moveBefore(layer); }',
        "        layer.outPoint = t;",
        "        dup.inPoint = t;",
        "        layer.selected = false;",
        "        dup.selected = true;",
        "        affected++;",
        "      }",
        "    }",
        "  }",
        "}",
        "return { ok: true, mode: editMode, affected: affected, time: t };",
      ]);
    },
  },

  ae_precompose: {
    id: "ae_precompose",
    app: "aftereffects",
    title: "Pre-compose Layers",
    description:
      "Pre-compose selected layers with optional move-all-attributes and trim-to-layers duration.",
    risk: "edit",
    undoGroup: "OpenSky: Pre-compose",
    params: {
      name: { type: "string", default: "Pre-comp" },
      moveAllAttributes: { type: "boolean", default: true },
      trimToLayers: { type: "boolean", default: true },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const name = parseString(params.name, "name", {
        defaultValue: "Pre-comp",
        maxLen: 256,
      });
      const moveAllAttributes = parseBoolean(
        params.moveAllAttributes,
        "moveAllAttributes",
        true,
      );
      const trimToLayers = parseBoolean(
        params.trimToLayers,
        "trimToLayers",
        true,
      );
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "var indices = [];",
        "var minIn = selected[0].inPoint;",
        "var maxOut = selected[0].outPoint;",
        "var i;",
        "for (i = 0; i < selected.length; i++) {",
        "  indices.push(selected[i].index);",
        "  if (selected[i].inPoint < minIn) { minIn = selected[i].inPoint; }",
        "  if (selected[i].outPoint > maxOut) { maxOut = selected[i].outPoint; }",
        "}",
        "indices.sort(function (a, b) { return a - b; });",
        "var precomp = comp.layers.precompose(indices, " +
          es3Literal(name) +
          ", " +
          es3Literal(moveAllAttributes) +
          ");",
        "if (" + es3Literal(trimToLayers) + " && precomp && maxOut > minIn) {",
        "  var newDur = maxOut - minIn;",
        "  for (i = 1; i <= precomp.numLayers; i++) {",
        "    precomp.layer(i).startTime -= minIn;",
        "  }",
        "  precomp.duration = newDur;",
        "  for (i = 1; i <= comp.numLayers; i++) {",
        "    var l = comp.layer(i);",
        "    if (l.source === precomp) {",
        "      l.startTime = minIn;",
        "      l.inPoint = minIn;",
        "      l.outPoint = maxOut;",
        "      break;",
        "    }",
        "  }",
        "}",
        "return {",
        "  ok: true,",
        "  name: precomp ? precomp.name : " + es3Literal(name) + ",",
        "  layerCount: indices.length,",
        "  duration: precomp ? precomp.duration : null",
        "};",
      ]);
    },
  },

  ae_add_markers: {
    id: "ae_add_markers",
    app: "aftereffects",
    title: "Add Markers",
    description:
      "Add one or more markers to the active composition or selected layers (defaults to a marker at CTI).",
    risk: "edit",
    undoGroup: "OpenSky: Add Markers",
    params: {
      target: { type: "enum", default: "comp" },
      markers: { type: "array", default: [{}] },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const target = parseEnum(
        params.target,
        "target",
        ["comp", "selectedLayers"],
        "comp",
      );
      const rawMarkers =
        params.markers === undefined || params.markers === null
          ? [{}]
          : params.markers;
      if (!Array.isArray(rawMarkers) || rawMarkers.length === 0) {
        throw new Error('Parameter "markers" must be a non-empty array.');
      }
      if (rawMarkers.length > 200) {
        throw new Error('Parameter "markers" exceeds 200 entries.');
      }
      const markers = rawMarkers.map((m, idx) => {
        if (!isPlainObject(m)) {
          throw new Error(`markers[${idx}] must be an object.`);
        }
        assertAllowedKeys(
          m,
          ["time", "comment", "duration", "label"],
          `${this.id}.markers[${idx}]`,
        );
        return {
          time: parseNumber(m.time, `markers[${idx}].time`, {
            defaultValue: null,
            min: 0,
            max: 86400,
          }),
          comment: parseString(m.comment, `markers[${idx}].comment`, {
            defaultValue: "",
            allowEmpty: true,
            maxLen: 1024,
          }),
          duration: parseNumber(m.duration, `markers[${idx}].duration`, {
            defaultValue: 0,
            min: 0,
            max: 86400,
          }),
          label: parseNumber(m.label, `markers[${idx}].label`, {
            defaultValue: null,
            min: 0,
            max: 16,
            integer: true,
          }),
        };
      });
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        "var targetMode = " + es3Literal(target) + ";",
        "var markerSpecs = " + es3Literal(markers) + ";",
        "function makeMarker(spec) {",
        '  var mv = typeof MarkerValue !== "undefined" ? new MarkerValue(spec.comment) : { comment: spec.comment };',
        "  if (spec.duration > 0) { mv.duration = spec.duration; }",
        "  if (spec.label !== null) { mv.label = spec.label; }",
        "  return mv;",
        "}",
        "var added = 0;",
        "var i;",
        'if (targetMode === "comp") {',
        '  if (!comp.markerProperty) { throw new Error("Composition markerProperty is unavailable."); }',
        "  for (i = 0; i < markerSpecs.length; i++) {",
        "    var t = markerSpecs[i].time !== null ? markerSpecs[i].time : comp.time;",
        "    comp.markerProperty.setValueAtTime(t, makeMarker(markerSpecs[i]));",
        "    added++;",
        "  }",
        "} else {",
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        "  for (var li = 0; li < selected.length; li++) {",
        '    var mp = selected[li].property("ADBE Marker");',
        "    if (!mp) { continue; }",
        "    for (i = 0; i < markerSpecs.length; i++) {",
        "      var lt = markerSpecs[i].time !== null ? markerSpecs[i].time : comp.time;",
        "      mp.setValueAtTime(lt, makeMarker(markerSpecs[i]));",
        "      added++;",
        "    }",
        "  }",
        "}",
        "return { ok: true, target: targetMode, added: added };",
      ]);
    },
  },

  ae_organize_project: {
    id: "ae_organize_project",
    app: "aftereffects",
    title: "Organize Project",
    description:
      "Create standard project folders (Comps, Precomps, Footage, Audio, Solids) and sort root items.",
    risk: "edit",
    undoGroup: "OpenSky: Organize Project",
    params: {
      folders: { type: "object|array", default: DEFAULT_AE_FOLDERS },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const folders = { ...DEFAULT_AE_FOLDERS };
      if (params.folders !== undefined && params.folders !== null) {
        if (Array.isArray(params.folders)) {
          const keys = ["comps", "precomps", "footage", "audio", "solids"];
          if (params.folders.length !== keys.length) {
            throw new Error(
              'Parameter "folders" array must contain exactly 5 folder names.',
            );
          }
          for (let i = 0; i < keys.length; i++) {
            folders[keys[i]] = parseString(params.folders[i], `folders[${i}]`, {
              required: true,
              maxLen: 128,
            });
          }
        } else if (isPlainObject(params.folders)) {
          assertAllowedKeys(
            params.folders,
            Object.keys(DEFAULT_AE_FOLDERS),
            `${this.id}.folders`,
          );
          for (const key of Object.keys(params.folders)) {
            folders[key] = parseString(params.folders[key], `folders.${key}`, {
              required: true,
              maxLen: 128,
            });
          }
        } else {
          throw new Error(
            'Parameter "folders" must be an object or a 5-element string array.',
          );
        }
      }
      return wrapEs3Iife([
        'if (!app.project) { throw new Error("No open project in After Effects."); }',
        "var folderNames = " + es3Literal(folders) + ";",
        "var root = app.project.rootFolder;",
        "function isFolder(item) {",
        '  return typeof FolderItem !== "undefined" ? item instanceof FolderItem : item && item.typeName === "Folder";',
        "}",
        "function isCompItem(item) {",
        '  return typeof CompItem !== "undefined" ? item instanceof CompItem : item && typeof item.layers !== "undefined";',
        "}",
        "function isFootageItem(item) {",
        '  return typeof FootageItem !== "undefined" ? item instanceof FootageItem : item && typeof item.mainSource !== "undefined";',
        "}",
        "function getOrCreateFolder(name) {",
        "  for (var fi = 1; fi <= app.project.numItems; fi++) {",
        "    var existing = app.project.item(fi);",
        "    if (isFolder(existing) && existing.parentFolder === root && existing.name === name) {",
        "      return existing;",
        "    }",
        "  }",
        "  return app.project.items.addFolder(name);",
        "}",
        "var fComps = getOrCreateFolder(folderNames.comps);",
        "var fPrecomps = getOrCreateFolder(folderNames.precomps);",
        "var fFootage = getOrCreateFolder(folderNames.footage);",
        "var fAudio = getOrCreateFolder(folderNames.audio);",
        "var fSolids = getOrCreateFolder(folderNames.solids);",
        "var managed = [fComps, fPrecomps, fFootage, fAudio, fSolids];",
        "function isManaged(item) {",
        "  for (var mi = 0; mi < managed.length; mi++) {",
        "    if (managed[mi] === item) { return true; }",
        "  }",
        "  return false;",
        "}",
        "var rootItems = [];",
        "var i;",
        "for (i = 1; i <= app.project.numItems; i++) {",
        "  var it = app.project.item(i);",
        "  if (it && it.parentFolder === root && !isManaged(it) && !isFolder(it)) {",
        "    rootItems.push(it);",
        "  }",
        "}",
        "var moved = 0;",
        "for (i = 0; i < rootItems.length; i++) {",
        "  var item = rootItems[i];",
        "  if (isCompItem(item)) {",
        "    item.parentFolder = item.usedIn && item.usedIn.length > 0 ? fPrecomps : fComps;",
        "    moved++;",
        "  } else if (isFootageItem(item)) {",
        '    var isSolid = item.mainSource && (typeof SolidSource !== "undefined" ? item.mainSource instanceof SolidSource : typeof item.mainSource.color !== "undefined");',
        "    if (isSolid) { item.parentFolder = fSolids; }",
        "    else if (item.hasAudio && !item.hasVideo) { item.parentFolder = fAudio; }",
        "    else { item.parentFolder = fFootage; }",
        "    moved++;",
        "  }",
        "}",
        "return {",
        "  ok: true,",
        "  moved: moved,",
        "  folders: [fComps.name, fPrecomps.name, fFootage.name, fAudio.name, fSolids.name]",
        "};",
      ]);
    },
  },

  ae_create_shape: {
    id: "ae_create_shape",
    app: "aftereffects",
    title: "Create Shape Layer",
    description:
      "Create a rectangle, ellipse, or line shape layer with fill and stroke styling.",
    risk: "edit",
    undoGroup: "OpenSky: Create Shape Layer",
    params: {
      shape: { type: "enum", default: "rectangle" },
      name: { type: "string", default: null },
      width: { type: "number", default: 400 },
      height: { type: "number", default: 200 },
      roundness: { type: "number", default: 0 },
      fillColor: { type: "color", default: [1, 1, 1] },
      strokeColor: { type: "color", default: null },
      strokeWidth: { type: "number", default: 0 },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const shape = parseEnum(
        params.shape,
        "shape",
        ["rectangle", "ellipse", "line"],
        "rectangle",
      );
      const defaultName =
        shape === "ellipse"
          ? "Ellipse"
          : shape === "line"
            ? "Line"
            : "Rectangle";
      const name = parseString(params.name, "name", {
        defaultValue: defaultName,
        maxLen: 256,
      });
      const width = parseNumber(params.width, "width", {
        defaultValue: 400,
        min: 1,
        max: 30000,
      });
      const height = parseNumber(params.height, "height", {
        defaultValue: 200,
        min: 1,
        max: 30000,
      });
      const roundness = parseNumber(params.roundness, "roundness", {
        defaultValue: 0,
        min: 0,
        max: 10000,
      });
      const fillColor = parseColor(params.fillColor, "fillColor", [1, 1, 1], {
        allowNull: true,
      });
      let strokeColor = parseColor(params.strokeColor, "strokeColor", null, {
        allowNull: true,
      });
      let strokeWidth = parseNumber(params.strokeWidth, "strokeWidth", {
        defaultValue: shape === "line" ? 6 : 0,
        min: 0,
        max: 1000,
      });
      if (shape === "line" && strokeColor === null) {
        strokeColor = fillColor || [1, 1, 1];
      }
      if (strokeWidth > 0 && strokeColor === null) {
        strokeColor = [1, 1, 1];
      }
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        "var shapeKind = " + es3Literal(shape) + ";",
        "var w = " + es3Literal(width) + ";",
        "var h = " + es3Literal(height) + ";",
        "var rnd = " + es3Literal(roundness) + ";",
        "var fillVal = " + es3Literal(fillColor) + ";",
        "var strokeVal = " + es3Literal(strokeColor) + ";",
        "var strokeW = " + es3Literal(strokeWidth) + ";",
        "var layer = comp.layers.addShape();",
        "layer.name = " + es3Literal(name) + ";",
        'var rootVec = layer.property("ADBE Root Vectors Group");',
        'var group = rootVec.addProperty("ADBE Vector Group");',
        'var vectors = group.property("ADBE Vectors Group");',
        'if (shapeKind === "rectangle") {',
        '  var rect = vectors.addProperty("ADBE Vector Shape - Rect");',
        '  rect.property("ADBE Vector Rect Size").setValue([w, h]);',
        '  rect.property("ADBE Vector Rect Roundness").setValue(rnd);',
        '} else if (shapeKind === "ellipse") {',
        '  var ell = vectors.addProperty("ADBE Vector Shape - Ellipse");',
        '  ell.property("ADBE Vector Ellipse Size").setValue([w, h]);',
        "} else {",
        '  var pathGrp = vectors.addProperty("ADBE Vector Shape - Group");',
        '  var pathProp = pathGrp.property("ADBE Vector Shape");',
        '  var s = typeof Shape === "function" ? new Shape() : {};',
        "  s.vertices = [[-w / 2, 0], [w / 2, 0]];",
        "  s.closed = false;",
        "  pathProp.setValue(s);",
        "}",
        'if (shapeKind !== "line" && fillVal !== null) {',
        '  var fill = vectors.addProperty("ADBE Vector Graphic - Fill");',
        '  fill.property("ADBE Vector Fill Color").setValue(fillVal);',
        "}",
        "if (strokeW > 0 && strokeVal !== null) {",
        '  var stroke = vectors.addProperty("ADBE Vector Graphic - Stroke");',
        '  stroke.property("ADBE Vector Stroke Color").setValue(strokeVal);',
        '  stroke.property("ADBE Vector Stroke Width").setValue(strokeW);',
        "}",
        "return {",
        "  ok: true,",
        "  index: layer.index,",
        "  name: layer.name,",
        "  shape: shapeKind",
        "};",
      ]);
    },
  },

  ae_animate_fade_slide: {
    id: "ae_animate_fade_slide",
    app: "aftereffects",
    title: "Animate Fade & Slide",
    description:
      "Add a smooth motion-graphics fade and directional slide entrance (and optional fade-out) to selected layers.",
    risk: "edit",
    undoGroup: "OpenSky: Animate Fade & Slide",
    params: {
      direction: { type: "enum", default: "up" },
      distance: { type: "number", default: 60 },
      durationSec: { type: "number", default: 0.5 },
      easeInfluence: { type: "number", default: 80 },
      fadeIn: { type: "boolean", default: true },
      fadeOut: { type: "boolean", default: false },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const direction = parseEnum(
        params.direction,
        "direction",
        ["up", "down", "left", "right", "none"],
        "up",
      );
      const distance = parseNumber(params.distance, "distance", {
        defaultValue: 60,
        min: 0,
        max: 10000,
      });
      const durationSec = parseNumber(params.durationSec, "durationSec", {
        defaultValue: 0.5,
        min: 0.02,
        max: 60,
      });
      const easeInfluence = parseNumber(params.easeInfluence, "easeInfluence", {
        defaultValue: 80,
        min: 0.1,
        max: 100,
      });
      const fadeIn = parseBoolean(params.fadeIn, "fadeIn", true);
      const fadeOut = parseBoolean(params.fadeOut, "fadeOut", false);
      const offsetMap = {
        up: [0, distance],
        down: [0, -distance],
        left: [distance, 0],
        right: [-distance, 0],
        none: [0, 0],
      };
      const offset = offsetMap[direction];
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        ES3_AE_REQUIRE_SELECTED_LAYERS,
        ES3_AE_TRANSFORM_HELPER,
        "var ox = " + es3Literal(offset[0]) + ";",
        "var oy = " + es3Literal(offset[1]) + ";",
        "var dur = " + es3Literal(durationSec) + ";",
        "var infl = " + es3Literal(easeInfluence) + ";",
        "var doFadeIn = " + es3Literal(fadeIn) + ";",
        "var doFadeOut = " + es3Literal(fadeOut) + ";",
        "function applyEaseAt(prop, timeVal) {",
        '  if (!prop || typeof prop.nearestKeyIndex !== "function" || typeof prop.setTemporalEaseAtKey !== "function") { return; }',
        "  var k = prop.nearestKeyIndex(timeVal);",
        '  var e = typeof KeyframeEase === "function" ? new KeyframeEase(0, infl) : { speed: 0, influence: infl };',
        "  try { prop.setTemporalEaseAtKey(k, [e], [e]); } catch (err) {}",
        "}",
        "var animated = 0;",
        "for (var i = 0; i < selected.length; i++) {",
        "  var layer = selected[i];",
        "  var tr = getTransformGroup(layer);",
        '  var posProp = getPropByNames(tr, "ADBE Position", "Position");',
        '  var opProp = getPropByNames(tr, "ADBE Opacity", "Opacity");',
        "  var t0 = layer.inPoint;",
        "  var t1 = t0 + dur;",
        "  if ((ox !== 0 || oy !== 0) && posProp) {",
        '    var restPos = typeof posProp.valueAtTime === "function" ? posProp.valueAtTime(t0, false) : posProp.value;',
        "    var startPos = [restPos[0] + ox, restPos[1] + oy];",
        "    if (restPos.length > 2) { startPos.push(restPos[2]); }",
        "    posProp.setValueAtTime(t0, startPos);",
        "    posProp.setValueAtTime(t1, restPos);",
        "    applyEaseAt(posProp, t0);",
        "    applyEaseAt(posProp, t1);",
        "  }",
        "  if (opProp && (doFadeIn || doFadeOut)) {",
        '    var targetOp = typeof opProp.valueAtTime === "function" ? opProp.valueAtTime(t0, false) : opProp.value;',
        "    if (!targetOp || targetOp <= 0) { targetOp = 100; }",
        "    if (doFadeIn) {",
        "      opProp.setValueAtTime(t0, 0);",
        "      opProp.setValueAtTime(t1, targetOp);",
        "      applyEaseAt(opProp, t0);",
        "      applyEaseAt(opProp, t1);",
        "    }",
        "    if (doFadeOut) {",
        "      var tOut1 = layer.outPoint;",
        "      var tOut0 = tOut1 - dur;",
        "      if (tOut0 < t1) { tOut0 = t1; }",
        "      opProp.setValueAtTime(tOut0, targetOp);",
        "      opProp.setValueAtTime(tOut1, 0);",
        "      applyEaseAt(opProp, tOut0);",
        "      applyEaseAt(opProp, tOut1);",
        "    }",
        "  }",
        "  animated++;",
        "}",
        "return {",
        "  ok: true,",
        "  layersAnimated: animated,",
        "  direction: " + es3Literal(direction) + ",",
        "  durationSec: dur",
        "};",
      ]);
    },
  },

  ae_queue_render: {
    id: "ae_queue_render",
    app: "aftereffects",
    title: "Add to Render Queue",
    description:
      "Add the active composition to the After Effects Render Queue with an optional output path.",
    risk: "high",
    undoGroup: "OpenSky: Add to Render Queue",
    params: {
      outputPath: { type: "string", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const outputPath = parseString(params.outputPath, "outputPath", {
        defaultValue: null,
        maxLen: 1024,
      });
      return wrapEs3Iife([
        ES3_AE_REQUIRE_COMP,
        "var rqItem = app.project.renderQueue.items.add(comp);",
        "var outPath = " + es3Literal(outputPath) + ";",
        "if (outPath !== null && rqItem.outputModules) {",
        "  var om = rqItem.outputModules[1] || rqItem.outputModules[0];",
        "  if (om) {",
        '    om.file = typeof File === "function" ? new File(outPath) : { fsName: outPath };',
        "  }",
        "}",
        "return {",
        "  ok: true,",
        "  comp: comp.name,",
        "  outputPath: outPath,",
        "  queueCount: app.project.renderQueue.numItems",
        "};",
      ]);
    },
  },

  ae_save_incremental: {
    id: "ae_save_incremental",
    app: "aftereffects",
    title: "Save Incremental Version",
    description:
      "Save an incremented version copy (_v02, _v03, ...) next to the current .aep project file.",
    risk: "high",
    undoGroup: "OpenSky: Save Incremental",
    params: {},
    compile(params) {
      assertAllowedKeys(params, [], this.id);
      return wrapEs3Iife([
        'if (!app.project || !app.project.file) { throw new Error("Save the After Effects project at least once before saving an incremental version."); }',
        "var curFile = app.project.file;",
        "var curPath = curFile.fsName ? curFile.fsName : String(curFile);",
        'var sepIdx = Math.max(curPath.lastIndexOf("/"), curPath.lastIndexOf("\\\\"));',
        'var dir = sepIdx >= 0 ? curPath.substring(0, sepIdx + 1) : "";',
        "var fileName = sepIdx >= 0 ? curPath.substring(sepIdx + 1) : curPath;",
        'var dotIdx = fileName.lastIndexOf(".");',
        "var base = dotIdx > 0 ? fileName.substring(0, dotIdx) : fileName;",
        'var ext = dotIdx > 0 ? fileName.substring(dotIdx) : ".aep";',
        "var match = /^(.*?)_v(\\d+)$/i.exec(base);",
        "var stem = match ? match[1] : base;",
        "var num = match ? parseInt(match[2], 10) + 1 : 2;",
        "var padWidth = match && match[2].length > 2 ? match[2].length : 2;",
        "function padNum(n, w) {",
        "  var s = String(n);",
        '  while (s.length < w) { s = "0" + s; }',
        "  return s;",
        "}",
        'var nextPath = "";',
        "var nextFile = null;",
        "var attempts = 0;",
        "while (attempts < 999) {",
        '  var verStr = "v" + padNum(num, padWidth);',
        '  nextPath = dir + stem + "_" + verStr + ext;',
        '  nextFile = typeof File === "function" ? new File(nextPath) : { fsName: nextPath, exists: false };',
        "  if (!nextFile.exists) { break; }",
        "  num++;",
        "  attempts++;",
        "}",
        "app.project.save(nextFile);",
        "return {",
        "  ok: true,",
        "  previousPath: curPath,",
        "  savedPath: nextFile.fsName ? nextFile.fsName : nextPath,",
        '  version: "v" + padNum(num, padWidth)',
        "};",
      ]);
    },
  },

  // =========================================================================
  // PREMIERE PRO (12 recipes)
  // =========================================================================

  ppro_set_playhead: {
    id: "ppro_set_playhead",
    app: "premiere",
    title: "Set Playhead Time",
    description:
      "Move the active Premiere Pro sequence playhead (CTI) to an exact timestamp in seconds.",
    risk: "edit",
    undoGroup: false,
    params: {
      seconds: { type: "number", default: 0 },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const seconds = parseNumber(params.seconds, "seconds", {
        defaultValue: 0,
        min: 0,
        max: 86400,
      });
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        "var sec = " + es3Literal(seconds) + ";",
        "var whole = Math.floor(sec);",
        "var frac = sec - whole;",
        "var ticksNum = whole * " +
          TICKS_PER_SECOND +
          " + Math.round(frac * " +
          TICKS_PER_SECOND +
          ");",
        "var ticks = String(ticksNum);",
        "seq.setPlayerPosition(ticks);",
        "return { ok: true, seconds: sec, ticks: ticks, sequence: seq.name };",
      ]);
    },
  },

  ppro_add_markers: {
    id: "ppro_add_markers",
    app: "premiere",
    title: "Add Sequence Markers",
    description:
      "Add one or more markers to the active Premiere Pro sequence at CTI or explicit timestamps.",
    risk: "edit",
    undoGroup: false,
    params: {
      markers: { type: "array", default: [{}] },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const rawMarkers =
        params.markers === undefined || params.markers === null
          ? [{}]
          : params.markers;
      if (!Array.isArray(rawMarkers) || rawMarkers.length === 0) {
        throw new Error('Parameter "markers" must be a non-empty array.');
      }
      if (rawMarkers.length > 200) {
        throw new Error('Parameter "markers" exceeds 200 entries.');
      }
      const markers = rawMarkers.map((m, idx) => {
        if (!isPlainObject(m)) {
          throw new Error(`markers[${idx}] must be an object.`);
        }
        assertAllowedKeys(
          m,
          ["time", "name", "comment", "duration", "colorIndex"],
          `${this.id}.markers[${idx}]`,
        );
        return {
          time: parseNumber(m.time, `markers[${idx}].time`, {
            defaultValue: null,
            min: 0,
            max: 86400,
          }),
          name: parseString(m.name, `markers[${idx}].name`, {
            defaultValue: "",
            allowEmpty: true,
            maxLen: 256,
          }),
          comment: parseString(m.comment, `markers[${idx}].comment`, {
            defaultValue: "",
            allowEmpty: true,
            maxLen: 1024,
          }),
          duration: parseNumber(m.duration, `markers[${idx}].duration`, {
            defaultValue: 0,
            min: 0,
            max: 86400,
          }),
          colorIndex: parseNumber(m.colorIndex, `markers[${idx}].colorIndex`, {
            defaultValue: null,
            min: 0,
            max: 7,
            integer: true,
          }),
        };
      });
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        "var specs = " + es3Literal(markers) + ";",
        "var cti = 0;",
        'if (typeof seq.getPlayerPosition === "function") {',
        "  var posObj = seq.getPlayerPosition();",
        '  if (posObj && typeof posObj.seconds === "number") { cti = posObj.seconds; }',
        "}",
        "var added = 0;",
        "for (var i = 0; i < specs.length; i++) {",
        "  var spec = specs[i];",
        "  var t = spec.time !== null ? spec.time : cti;",
        "  var mk = seq.markers.createMarker(t);",
        "  if (spec.name) { mk.name = spec.name; }",
        "  if (spec.comment) { mk.comments = spec.comment; }",
        "  if (spec.duration > 0) { mk.end = t + spec.duration; }",
        '  if (spec.colorIndex !== null && typeof mk.setColorByIndex === "function") {',
        "    mk.setColorByIndex(spec.colorIndex);",
        "  }",
        "  added++;",
        "}",
        "return { ok: true, added: added, sequence: seq.name };",
      ]);
    },
  },

  ppro_set_clip_transform: {
    id: "ppro_set_clip_transform",
    app: "premiere",
    title: "Set Clip Transform",
    description:
      "Update Motion (Scale, Position, Rotation, Fit) and Opacity on selected or targeted video clips.",
    risk: "edit",
    undoGroup: false,
    params: {
      scale: { type: "number", default: null },
      position: { type: "vector", default: null },
      rotation: { type: "number", default: null },
      opacity: { type: "number", default: null },
      fitMode: { type: "enum", default: "none" },
      trackIndex: { type: "integer", default: null },
      clipIndices: { type: "array", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const scale = parseNumber(params.scale, "scale", {
        defaultValue: null,
        min: 0,
        max: 10000,
      });
      const position = parseVector(params.position, "position", {
        minLen: 2,
        maxLen: 2,
      });
      const rotation = parseNumber(params.rotation, "rotation", {
        defaultValue: null,
        min: -360000,
        max: 360000,
      });
      const opacity = parseNumber(params.opacity, "opacity", {
        defaultValue: null,
        min: 0,
        max: 100,
      });
      const fitMode = parseEnum(
        params.fitMode,
        "fitMode",
        ["cover", "contain", "none"],
        "none",
      );
      const trackIndex = parseNumber(params.trackIndex, "trackIndex", {
        defaultValue: null,
        min: 0,
        max: 1000,
        integer: true,
      });
      const clipIndices = parseIntArray(params.clipIndices, "clipIndices");
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        ES3_PPRO_COLLECT_CLIPS,
        "var scaleVal = " + es3Literal(scale) + ";",
        "var posVal = " + es3Literal(position) + ";",
        "var rotVal = " + es3Literal(rotation) + ";",
        "var opVal = " + es3Literal(opacity) + ";",
        "var fitMode = " + es3Literal(fitMode) + ";",
        "var clips = collectClips(seq.videoTracks, " +
          es3Literal(trackIndex) +
          ", " +
          es3Literal(clipIndices) +
          ");",
        'if (clips.length === 0) { throw new Error("No target video clips found."); }',
        "function findComponent(clip, matchName, displayName) {",
        "  if (!clip.components) { return null; }",
        '  var count = typeof clip.components.numItems === "number" ? clip.components.numItems : clip.components.length;',
        "  for (var i = 0; i < count; i++) {",
        "    var c = clip.components[i];",
        "    if (c && (c.matchName === matchName || c.displayName === displayName)) { return c; }",
        "  }",
        "  return null;",
        "}",
        "function findProp(compObj, propName) {",
        "  if (!compObj || !compObj.properties) { return null; }",
        '  var count = typeof compObj.properties.numItems === "number" ? compObj.properties.numItems : compObj.properties.length;',
        "  for (var i = 0; i < count; i++) {",
        "    var p = compObj.properties[i];",
        "    if (p && (p.displayName === propName || p.matchName === propName)) { return p; }",
        "  }",
        "  return null;",
        "}",
        "var seqW = seq.frameSizeHorizontal || 1920;",
        "var seqH = seq.frameSizeVertical || 1080;",
        "var updated = 0;",
        "for (var ci = 0; ci < clips.length; ci++) {",
        "  var clip = clips[ci];",
        '  var motion = findComponent(clip, "AE.ADBE Motion", "Motion");',
        "  if (motion) {",
        "    var targetScale = scaleVal;",
        '    if (targetScale === null && fitMode !== "none" && clip.projectItem && clip.projectItem.getFootageInterpretation) {',
        "      var mw = clip.projectItem.videoWidth || seqW;",
        "      var mh = clip.projectItem.videoHeight || seqH;",
        "      if (mw > 0 && mh > 0) {",
        "        var rx = seqW / mw;",
        "        var ry = seqH / mh;",
        '        targetScale = (fitMode === "cover" ? (rx > ry ? rx : ry) : (rx < ry ? rx : ry)) * 100.0;',
        "      }",
        "    }",
        "    if (targetScale !== null) {",
        '      var sProp = findProp(motion, "Scale");',
        "      if (sProp) { sProp.setValue(targetScale, true); }",
        "    }",
        "    if (posVal !== null) {",
        "      var nx = posVal[0];",
        "      var ny = posVal[1];",
        "      if ((Math.abs(nx) > 2 || Math.abs(ny) > 2) && seqW > 0 && seqH > 0) {",
        "        nx = nx / seqW;",
        "        ny = ny / seqH;",
        "      }",
        '      var pProp = findProp(motion, "Position");',
        "      if (pProp) { pProp.setValue([nx, ny], true); }",
        "    }",
        "    if (rotVal !== null) {",
        '      var rProp = findProp(motion, "Rotation");',
        "      if (rProp) { rProp.setValue(rotVal, true); }",
        "    }",
        "  }",
        "  if (opVal !== null) {",
        '    var opComp = findComponent(clip, "AE.ADBE Opacity", "Opacity");',
        '    var oProp = findProp(opComp, "Opacity");',
        "    if (oProp) { oProp.setValue(opVal, true); }",
        "  }",
        "  updated++;",
        "}",
        "return { ok: true, clipsUpdated: updated };",
      ]);
    },
  },

  ppro_set_audio_gain: {
    id: "ppro_set_audio_gain",
    app: "premiere",
    title: "Set Audio Volume / Mute",
    description:
      "Adjust Volume/Level (in dB) or mute selected or targeted audio clips in Premiere Pro.",
    risk: "edit",
    undoGroup: false,
    params: {
      volumeDb: { type: "number", default: null },
      mute: { type: "boolean", default: null },
      trackIndex: { type: "integer", default: null },
      clipIndices: { type: "array", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const volumeDb = parseNumber(params.volumeDb, "volumeDb", {
        defaultValue: null,
        min: -96,
        max: 15,
      });
      const mute =
        params.mute === undefined || params.mute === null
          ? null
          : parseBoolean(params.mute, "mute", false);
      const trackIndex = parseNumber(params.trackIndex, "trackIndex", {
        defaultValue: null,
        min: 0,
        max: 1000,
        integer: true,
      });
      const clipIndices = parseIntArray(params.clipIndices, "clipIndices");
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        ES3_PPRO_COLLECT_CLIPS,
        "var volDb = " + es3Literal(volumeDb) + ";",
        "var muteFlag = " + es3Literal(mute) + ";",
        "var clips = collectClips(seq.audioTracks, " +
          es3Literal(trackIndex) +
          ", " +
          es3Literal(clipIndices) +
          ");",
        'if (clips.length === 0) { throw new Error("No target audio clips found."); }',
        "function dbToLinear(db) {",
        "  if (db <= -96) { return 0; }",
        "  var lin = Math.pow(10, (db - 15.0) / 20.0);",
        "  if (lin < 0) { return 0; }",
        "  if (lin > 1) { return 1; }",
        "  return lin;",
        "}",
        "var targetLevel = null;",
        "if (muteFlag === true) { targetLevel = 0; }",
        "else if (volDb !== null) { targetLevel = dbToLinear(volDb); }",
        "else if (muteFlag === false) { targetLevel = dbToLinear(0); }",
        "var updated = 0;",
        "for (var ci = 0; ci < clips.length; ci++) {",
        "  var clip = clips[ci];",
        "  if (clip.components) {",
        '    var count = typeof clip.components.numItems === "number" ? clip.components.numItems : clip.components.length;',
        "    for (var k = 0; k < count; k++) {",
        "      var compObj = clip.components[k];",
        '      if (compObj && (compObj.matchName === "AE.ADBE Volume" || compObj.displayName === "Volume")) {',
        '        var pCount = typeof compObj.properties.numItems === "number" ? compObj.properties.numItems : compObj.properties.length;',
        "        for (var p = 0; p < pCount; p++) {",
        "          var prop = compObj.properties[p];",
        '          if (prop && (prop.displayName === "Level" || prop.matchName === "ADBE Volume Level")) {',
        "            if (targetLevel !== null) { prop.setValue(targetLevel, true); }",
        "          }",
        "        }",
        "      }",
        "    }",
        "  }",
        "  updated++;",
        "}",
        "return { ok: true, clipsUpdated: updated, volumeDb: volDb, mute: muteFlag };",
      ]);
    },
  },

  ppro_razor_at_times: {
    id: "ppro_razor_at_times",
    app: "premiere",
    title: "Razor at Times",
    description:
      "Cut clips at the current playhead or explicit timestamps (in seconds) via Premiere QE razor.",
    risk: "edit",
    undoGroup: false,
    params: {
      times: { type: "array", default: null },
      trackType: { type: "enum", default: "all" },
      trackIndex: { type: "integer", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      let times = null;
      if (params.times !== undefined && params.times !== null) {
        if (!Array.isArray(params.times)) {
          throw new Error('Parameter "times" must be an array of numbers.');
        }
        if (params.times.length > 500) {
          throw new Error('Parameter "times" exceeds 500 items.');
        }
        times = params.times.map((t, idx) =>
          parseNumber(t, `times[${idx}]`, {
            required: true,
            min: 0,
            max: 86400,
          }),
        );
      }
      const trackType = parseEnum(
        params.trackType,
        "trackType",
        ["all", "video", "audio"],
        "all",
      );
      const trackIndex = parseNumber(params.trackIndex, "trackIndex", {
        defaultValue: null,
        min: 0,
        max: 1000,
        integer: true,
      });
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        'if (typeof app.enableQE === "function") { app.enableQE(); }',
        'if (typeof qe === "undefined" || !qe.project || typeof qe.project.getActiveSequence !== "function") {',
        '  throw new Error("Premiere Pro QE DOM is unavailable.");',
        "}",
        "var qeSeq = qe.project.getActiveSequence();",
        "var timesParam = " + es3Literal(times) + ";",
        "var trackType = " + es3Literal(trackType) + ";",
        "var trackIdx = " + es3Literal(trackIndex) + ";",
        'var origPos = typeof seq.getPlayerPosition === "function" ? seq.getPlayerPosition() : null;',
        'var cutTimes = timesParam && timesParam.length > 0 ? timesParam : [origPos && typeof origPos.seconds === "number" ? origPos.seconds : 0];',
        'function pad2(n) { return n < 10 ? "0" + n : String(n); }',
        "function secondsToTc(sec) {",
        "  var tb = Number(seq.timebase) || 8467200000;",
        "  var fps = Math.round(" + TICKS_PER_SECOND + " / tb);",
        "  if (fps < 1) { fps = 30; }",
        "  var totalFrames = Math.round(sec * fps);",
        "  var ff = totalFrames % fps;",
        "  var totalSec = Math.floor(totalFrames / fps);",
        "  var ss = totalSec % 60;",
        "  var totalMin = Math.floor(totalSec / 60);",
        "  var mm = totalMin % 60;",
        "  var hh = Math.floor(totalMin / 60);",
        '  return pad2(hh) + ":" + pad2(mm) + ":" + pad2(ss) + ":" + pad2(ff);',
        "}",
        "var cuts = 0;",
        "for (var i = 0; i < cutTimes.length; i++) {",
        "  var sec = cutTimes[i];",
        "  var ticks = String(Math.round(sec * " + TICKS_PER_SECOND + "));",
        '  if (typeof seq.setPlayerPosition === "function") { seq.setPlayerPosition(ticks); }',
        "  var tc = qeSeq.CTI && qeSeq.CTI.timecode ? qeSeq.CTI.timecode : secondsToTc(sec);",
        '  if (trackType === "all" && trackIdx === null) {',
        "    qeSeq.razor(tc);",
        "    cuts++;",
        '  } else if (trackType === "all") {',
        "    if (trackIdx < qeSeq.numVideoTracks) {",
        "      qeSeq.getVideoTrackAt(trackIdx).razor(tc);",
        "      cuts++;",
        "    }",
        "    if (trackIdx < qeSeq.numAudioTracks) {",
        "      qeSeq.getAudioTrackAt(trackIdx).razor(tc);",
        "      cuts++;",
        "    }",
        '  } else if (trackType === "video") {',
        "    if (trackIdx !== null) {",
        "      qeSeq.getVideoTrackAt(trackIdx).razor(tc);",
        "      cuts++;",
        "    } else {",
        "      for (var vt = 0; vt < qeSeq.numVideoTracks; vt++) {",
        "        qeSeq.getVideoTrackAt(vt).razor(tc);",
        "        cuts++;",
        "      }",
        "    }",
        "  } else {",
        "    if (trackIdx !== null) {",
        "      qeSeq.getAudioTrackAt(trackIdx).razor(tc);",
        "      cuts++;",
        "    } else {",
        "      for (var at = 0; at < qeSeq.numAudioTracks; at++) {",
        "        qeSeq.getAudioTrackAt(at).razor(tc);",
        "        cuts++;",
        "      }",
        "    }",
        "  }",
        "}",
        'if (origPos && origPos.ticks && typeof seq.setPlayerPosition === "function") {',
        "  seq.setPlayerPosition(String(origPos.ticks));",
        "}",
        "return { ok: true, cuts: cuts, trackType: trackType };",
      ]);
    },
  },

  ppro_apply_transition: {
    id: "ppro_apply_transition",
    app: "premiere",
    title: "Apply Transition",
    description:
      "Apply a video and/or audio transition to selected clips or all cuts on a Premiere Pro track.",
    risk: "edit",
    undoGroup: false,
    params: {
      transitionName: { type: "string", default: "Cross Dissolve" },
      audioTransitionName: { type: "string", default: "Constant Power" },
      applyTo: { type: "enum", default: "selected" },
      videoTrackIndex: { type: "integer", default: 0 },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const transitionName = parseString(
        params.transitionName,
        "transitionName",
        {
          defaultValue: "Cross Dissolve",
          maxLen: 128,
        },
      );
      const audioTransitionName =
        params.audioTransitionName === null
          ? null
          : parseString(params.audioTransitionName, "audioTransitionName", {
              defaultValue: "Constant Power",
              maxLen: 128,
            });
      const applyTo = parseEnum(
        params.applyTo,
        "applyTo",
        ["selected", "allCuts"],
        "selected",
      );
      const videoTrackIndex = parseNumber(
        params.videoTrackIndex,
        "videoTrackIndex",
        {
          defaultValue: 0,
          min: 0,
          max: 1000,
          integer: true,
        },
      );
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        'if (typeof app.enableQE === "function") { app.enableQE(); }',
        'if (typeof qe === "undefined" || !qe.project || typeof qe.project.getActiveSequence !== "function") {',
        '  throw new Error("Premiere Pro QE DOM is unavailable.");',
        "}",
        "var vName = " + es3Literal(transitionName) + ";",
        "var aName = " + es3Literal(audioTransitionName) + ";",
        "var mode = " + es3Literal(applyTo) + ";",
        "var trackIdx = " + es3Literal(videoTrackIndex) + ";",
        "var qeSeq = qe.project.getActiveSequence();",
        "var vTrans = qe.project.getVideoTransitionByName(vName);",
        'if (!vTrans) { throw new Error("Video transition not found: " + vName); }',
        'var aTrans = aName !== null && typeof qe.project.getAudioTransitionByName === "function" ? qe.project.getAudioTransitionByName(aName) : null;',
        "var qeVTrack = qeSeq.getVideoTrackAt(trackIdx);",
        'if (!qeVTrack) { throw new Error("Video track not found at index: " + trackIdx); }',
        "var domVTrack = seq.videoTracks[trackIdx];",
        "var applied = 0;",
        "var clipIdx = 0;",
        "var i;",
        "for (i = 0; i < qeVTrack.numItems; i++) {",
        "  var qeItem = qeVTrack.getItemAt(i);",
        '  if (!qeItem || qeItem.type === "Empty") { continue; }',
        "  var domClip = domVTrack && domVTrack.clips ? domVTrack.clips[clipIdx] : null;",
        "  var shouldApply = false;",
        '  if (mode === "allCuts") { shouldApply = clipIdx > 0; }',
        '  else { shouldApply = domClip && typeof domClip.isSelected === "function" ? domClip.isSelected() : true; }',
        '  if (shouldApply && typeof qeItem.addTransition === "function") {',
        "    qeItem.addTransition(vTrans, true);",
        "    applied++;",
        "  }",
        "  clipIdx++;",
        "}",
        'if (aTrans && typeof qeSeq.getAudioTrackAt === "function" && trackIdx < qeSeq.numAudioTracks) {',
        "  var qeATrack = qeSeq.getAudioTrackAt(trackIdx);",
        "  var domATrack = seq.audioTracks[trackIdx];",
        "  var aClipIdx = 0;",
        "  for (i = 0; i < qeATrack.numItems; i++) {",
        "    var qeAItem = qeATrack.getItemAt(i);",
        '    if (!qeAItem || qeAItem.type === "Empty") { continue; }',
        "    var domAClip = domATrack && domATrack.clips ? domATrack.clips[aClipIdx] : null;",
        '    var applyAudio = mode === "allCuts" ? aClipIdx > 0 : (domAClip && typeof domAClip.isSelected === "function" ? domAClip.isSelected() : true);',
        '    if (applyAudio && typeof qeAItem.addTransition === "function") {',
        "      qeAItem.addTransition(aTrans, true);",
        "      applied++;",
        "    }",
        "    aClipIdx++;",
        "  }",
        "}",
        "return { ok: true, transitionName: vName, audioTransitionName: aName, applied: applied };",
      ]);
    },
  },

  ppro_create_bins: {
    id: "ppro_create_bins",
    app: "premiere",
    title: "Create Project Bins",
    description:
      "Create missing top-level organization bins in the active Premiere Pro project.",
    risk: "edit",
    undoGroup: false,
    params: {
      names: { type: "array", default: DEFAULT_PPRO_BINS },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const names = parseStringArray(params.names, "names", {
        defaultValue: DEFAULT_PPRO_BINS,
        maxItems: 100,
        maxLen: 128,
      });
      return wrapEs3Iife([
        'if (!app.project || !app.project.rootItem) { throw new Error("No open project in Premiere Pro."); }',
        "var root = app.project.rootItem;",
        "var binNames = " + es3Literal(names) + ";",
        "function hasBin(name) {",
        '  var count = typeof root.children.numItems === "number" ? root.children.numItems : root.children.length;',
        "  for (var i = 0; i < count; i++) {",
        "    var child = root.children[i];",
        '    var isBin = typeof ProjectItemType !== "undefined" ? child.type === ProjectItemType.BIN : child.type === 2;',
        "    if (child && isBin && child.name === name) { return true; }",
        "  }",
        "  return false;",
        "}",
        "var created = [];",
        "var existing = [];",
        "for (var bi = 0; bi < binNames.length; bi++) {",
        "  var bName = binNames[bi];",
        "  if (hasBin(bName)) {",
        "    existing.push(bName);",
        "  } else {",
        "    root.createBin(bName);",
        "    created.push(bName);",
        "  }",
        "}",
        "return { ok: true, created: created, existing: existing };",
      ]);
    },
  },

  ppro_import_files: {
    id: "ppro_import_files",
    app: "premiere",
    title: "Import Media Files",
    description:
      "Import local media files into the active Premiere Pro project (optionally inside a target bin).",
    risk: "high",
    undoGroup: false,
    params: {
      paths: { type: "array", required: true },
      binName: { type: "string", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const paths = parseStringArray(params.paths, "paths", {
        required: true,
        maxItems: 200,
        maxLen: 1024,
      });
      const binName = parseString(params.binName, "binName", {
        defaultValue: null,
        maxLen: 128,
      });
      return wrapEs3Iife([
        'if (!app.project || !app.project.rootItem) { throw new Error("No open project in Premiere Pro."); }',
        "var filePaths = " + es3Literal(paths) + ";",
        "var targetBinName = " + es3Literal(binName) + ";",
        "var targetBin = app.project.rootItem;",
        "if (targetBinName !== null) {",
        "  var foundBin = null;",
        '  var count = typeof targetBin.children.numItems === "number" ? targetBin.children.numItems : targetBin.children.length;',
        "  for (var i = 0; i < count; i++) {",
        "    var child = targetBin.children[i];",
        '    var isBin = typeof ProjectItemType !== "undefined" ? child.type === ProjectItemType.BIN : child.type === 2;',
        "    if (child && isBin && child.name === targetBinName) { foundBin = child; break; }",
        "  }",
        "  targetBin = foundBin ? foundBin : targetBin.createBin(targetBinName);",
        "}",
        "var imported = app.project.importFiles(filePaths, true, targetBin, false);",
        "return {",
        "  ok: !!imported,",
        "  count: filePaths.length,",
        '  binName: targetBinName !== null ? targetBinName : "root"',
        "};",
      ]);
    },
  },

  ppro_insert_clip: {
    id: "ppro_insert_clip",
    app: "premiere",
    title: "Insert or Overwrite Clip",
    description:
      "Find a project item by name and insert or overwrite it onto a video track at a timestamp or CTI.",
    risk: "edit",
    undoGroup: false,
    params: {
      itemName: { type: "string", required: true },
      trackIndex: { type: "integer", default: 0 },
      timeSeconds: { type: "number", default: null },
      overwrite: { type: "boolean", default: true },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const itemName = parseString(params.itemName, "itemName", {
        required: true,
        maxLen: 256,
      });
      const trackIndex = parseNumber(params.trackIndex, "trackIndex", {
        defaultValue: 0,
        min: 0,
        max: 1000,
        integer: true,
      });
      const timeSeconds = parseNumber(params.timeSeconds, "timeSeconds", {
        defaultValue: null,
        min: 0,
        max: 86400,
      });
      const overwrite = parseBoolean(params.overwrite, "overwrite", true);
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        "var searchName = " + es3Literal(itemName) + ";",
        "var searchLower = searchName.toLowerCase();",
        "var trackIdx = " + es3Literal(trackIndex) + ";",
        "var timeParam = " + es3Literal(timeSeconds) + ";",
        "var doOverwrite = " + es3Literal(overwrite) + ";",
        "function findItem(folder, exact) {",
        "  if (!folder || !folder.children) { return null; }",
        '  var count = typeof folder.children.numItems === "number" ? folder.children.numItems : folder.children.length;',
        "  for (var i = 0; i < count; i++) {",
        "    var child = folder.children[i];",
        "    if (!child) { continue; }",
        '    var isBin = typeof ProjectItemType !== "undefined" ? child.type === ProjectItemType.BIN : child.type === 2;',
        "    if (isBin) {",
        "      var nested = findItem(child, exact);",
        "      if (nested) { return nested; }",
        "    } else if (exact ? child.name === searchName : (child.name && child.name.toLowerCase() === searchLower)) {",
        "      return child;",
        "    }",
        "  }",
        "  return null;",
        "}",
        "var item = findItem(app.project.rootItem, true) || findItem(app.project.rootItem, false);",
        'if (!item) { throw new Error("Project item not found: " + searchName); }',
        'var numTracks = typeof seq.videoTracks.numTracks === "number" ? seq.videoTracks.numTracks : seq.videoTracks.length;',
        'if (trackIdx < 0 || trackIdx >= numTracks) { throw new Error("Video track index out of range: " + trackIdx); }',
        "var t = timeParam;",
        "if (t === null) {",
        '  var posObj = typeof seq.getPlayerPosition === "function" ? seq.getPlayerPosition() : null;',
        '  t = posObj && typeof posObj.seconds === "number" ? posObj.seconds : 0;',
        "}",
        "var track = seq.videoTracks[trackIdx];",
        "if (doOverwrite) { track.overwriteClip(item, t); }",
        "else { track.insertClip(item, t); }",
        "return {",
        "  ok: true,",
        "  itemName: item.name,",
        "  trackIndex: trackIdx,",
        "  timeSeconds: t,",
        "  overwrite: doOverwrite",
        "};",
      ]);
    },
  },

  ppro_toggle_clips: {
    id: "ppro_toggle_clips",
    app: "premiere",
    title: "Enable / Disable Clips",
    description:
      "Enable or disable selected or targeted video or audio clips in the active sequence.",
    risk: "edit",
    undoGroup: false,
    params: {
      enabled: { type: "boolean", default: true },
      trackType: { type: "enum", default: "video" },
      trackIndex: { type: "integer", default: null },
      clipIndices: { type: "array", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const enabled = parseBoolean(params.enabled, "enabled", true);
      const trackType = parseEnum(
        params.trackType,
        "trackType",
        ["video", "audio"],
        "video",
      );
      const trackIndex = parseNumber(params.trackIndex, "trackIndex", {
        defaultValue: null,
        min: 0,
        max: 1000,
        integer: true,
      });
      const clipIndices = parseIntArray(params.clipIndices, "clipIndices");
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        ES3_PPRO_COLLECT_CLIPS,
        "var enableFlag = " + es3Literal(enabled) + ";",
        "var tType = " + es3Literal(trackType) + ";",
        'var tracks = tType === "audio" ? seq.audioTracks : seq.videoTracks;',
        "var clips = collectClips(tracks, " +
          es3Literal(trackIndex) +
          ", " +
          es3Literal(clipIndices) +
          ");",
        'if (clips.length === 0) { throw new Error("No target clips found."); }',
        "for (var i = 0; i < clips.length; i++) {",
        "  clips[i].disabled = !enableFlag;",
        "}",
        "return {",
        "  ok: true,",
        "  enabled: enableFlag,",
        "  trackType: tType,",
        "  clipsUpdated: clips.length",
        "};",
      ]);
    },
  },

  ppro_set_in_out: {
    id: "ppro_set_in_out",
    app: "premiere",
    title: "Set Sequence In / Out Points",
    description:
      "Set the active Premiere Pro sequence In and/or Out points in seconds.",
    risk: "edit",
    undoGroup: false,
    params: {
      inSeconds: { type: "number", default: null },
      outSeconds: { type: "number", default: null },
    },
    compile(params) {
      assertAllowedKeys(params, Object.keys(this.params), this.id);
      const inSeconds = parseNumber(params.inSeconds, "inSeconds", {
        defaultValue: null,
        min: 0,
        max: 86400,
      });
      const outSeconds = parseNumber(params.outSeconds, "outSeconds", {
        defaultValue: null,
        min: 0,
        max: 86400,
      });
      if (inSeconds !== null && outSeconds !== null && outSeconds < inSeconds) {
        throw new Error(
          'Parameter "outSeconds" must be greater than or equal to "inSeconds".',
        );
      }
      return wrapEs3Iife([
        ES3_PPRO_REQUIRE_SEQ,
        "var inSec = " + es3Literal(inSeconds) + ";",
        "var outSec = " + es3Literal(outSeconds) + ";",
        "if (inSec === null && outSec === null) {",
        '  var posObj = typeof seq.getPlayerPosition === "function" ? seq.getPlayerPosition() : null;',
        '  inSec = posObj && typeof posObj.seconds === "number" ? posObj.seconds : 0;',
        "}",
        "if (inSec !== null) { seq.setInPoint(String(inSec)); }",
        "if (outSec !== null) { seq.setOutPoint(String(outSec)); }",
        "return {",
        "  ok: true,",
        "  inSeconds: inSec,",
        "  outSeconds: outSec,",
        "  sequence: seq.name",
        "};",
      ]);
    },
  },

  ppro_save_project: {
    id: "ppro_save_project",
    app: "premiere",
    title: "Save Premiere Pro Project",
    description: "Save the active Premiere Pro project.",
    risk: "edit",
    undoGroup: false,
    params: {},
    compile(params) {
      assertAllowedKeys(params, [], this.id);
      return wrapEs3Iife([
        'if (!app.project) { throw new Error("No open project in Premiere Pro."); }',
        "app.project.save();",
        "return {",
        "  ok: true,",
        '  name: app.project.name || "",',
        '  path: app.project.path || ""',
        "};",
      ]);
    },
  },
};

function listRecipes(app) {
  const result = [];
  for (const recipe of Object.values(recipes)) {
    if (app && recipe.app !== app) continue;
    result.push({
      id: recipe.id,
      app: recipe.app,
      title: recipe.title,
      description: recipe.description,
      risk: recipe.risk,
      params: recipe.params,
    });
  }
  return result;
}

function compileRecipe(recipeId, params = {}) {
  if (typeof recipeId !== "string" || !Object.hasOwn(recipes, recipeId)) {
    throw new Error(`Unknown Adobe recipe: "${String(recipeId)}".`);
  }
  if (!isPlainObject(params)) {
    throw new Error(`Recipe "${recipeId}" params must be a plain object.`);
  }
  const recipe = recipes[recipeId];
  const code = recipe.compile(params);
  return {
    id: recipe.id,
    app: recipe.app,
    code,
    label: recipe.title,
    undoGroup: recipe.undoGroup,
    risk: recipe.risk,
  };
}

function formatRecipeLine(r) {
  const paramNames = Object.keys(r.params).map((k) =>
    r.params[k]?.required ? `${k}*` : k,
  );
  const sig = paramNames.length ? `(${paramNames.join(", ")})` : "()";
  const riskTag = r.risk === "high" ? " [high]" : "";
  return `- ${r.id}${sig}${riskTag}`;
}

function recipeCatalogSummary(app) {
  const list = listRecipes(app);
  if (!list.length) return "";
  if (app) {
    return list.map(formatRecipeLine).join("\n");
  }
  const ae = list.filter((r) => r.app === "aftereffects");
  const ppro = list.filter((r) => r.app === "premiere");
  const sections = [];
  if (ae.length) {
    sections.push("After Effects:\n" + ae.map(formatRecipeLine).join("\n"));
  }
  if (ppro.length) {
    sections.push("Premiere Pro:\n" + ppro.map(formatRecipeLine).join("\n"));
  }
  return sections.join("\n");
}

module.exports = {
  recipes,
  listRecipes,
  compileRecipe,
  recipeCatalogSummary,
  es3Literal,
};
