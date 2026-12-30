/* Opensky Studio Bridge - Adobe After Effects ExtendScript Host (STRICT ES3) */

var __osMaxJsonDepth = 16;
var __osMaxJsonItems = 500;

function __osQuoteString(str) {
  var s = String(str);
  var out = '"';
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var code = s.charCodeAt(i);
    if (ch === '"') {
      out += '\\"';
    } else if (ch === "\\") {
      out += "\\\\";
    } else if (ch === "\b") {
      out += "\\b";
    } else if (ch === "\f") {
      out += "\\f";
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else if (code < 32) {
      var hex = code.toString(16);
      while (hex.length < 4) hex = "0" + hex;
      out += "\\u" + hex;
    } else {
      out += ch;
    }
  }
  return out + '"';
}

function __osIsArray(val) {
  if (!val || typeof val !== "object") return false;
  if (val instanceof Array) return true;
  return Object.prototype.toString.call(val) === "[object Array]";
}

function __osHasSeen(seen, obj) {
  for (var i = 0; i < seen.length; i++) {
    if (seen[i] === obj) return true;
  }
  return false;
}

function __osJsonStringify(val, depth, seen) {
  var d = typeof depth === "number" ? depth : 0;
  var s = seen || [];
  if (val === null || typeof val === "undefined") return "null";
  var t = typeof val;
  if (t === "boolean") return val ? "true" : "false";
  if (t === "number") return isFinite(val) ? String(val) : "null";
  if (t === "string") return __osQuoteString(val);
  if (t === "function") return "null";
  if (val instanceof Date) {
    return __osQuoteString(val.toUTCString());
  }
  if (d >= __osMaxJsonDepth) return __osQuoteString("[MaxDepth]");
  if (__osHasSeen(s, val)) return __osQuoteString("[Circular]");

  s.push(val);
  var out = "";
  try {
    if (__osIsArray(val)) {
      var arrParts = [];
      var aLen = val.length;
      if (aLen > __osMaxJsonItems) aLen = __osMaxJsonItems;
      for (var i = 0; i < aLen; i++) {
        var elem = val[i];
        if (typeof elem === "undefined" || typeof elem === "function") {
          arrParts.push("null");
        } else {
          arrParts.push(__osJsonStringify(elem, d + 1, s));
        }
      }
      out = "[" + arrParts.join(",") + "]";
    } else {
      var objParts = [];
      var count = 0;
      for (var k in val) {
        if (count >= __osMaxJsonItems) break;
        var hasOwn = true;
        try {
          hasOwn = Object.prototype.hasOwnProperty.call(val, k);
        } catch (ownErr) {
          hasOwn = true;
        }
        if (!hasOwn) continue;
        var propVal;
        try {
          propVal = val[k];
        } catch (readErr) {
          continue;
        }
        if (typeof propVal === "undefined" || typeof propVal === "function") {
          continue;
        }
        var serialized = __osJsonStringify(propVal, d + 1, s);
        objParts.push(__osQuoteString(k) + ":" + serialized);
        count++;
      }
      out = "{" + objParts.join(",") + "}";
    }
  } finally {
    s.pop();
  }
  return out;
}

function __osSafeGet(obj, key, fallback) {
  if (!obj) return fallback;
  try {
    var val = obj[key];
    return typeof val === "undefined" ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

function __osSafeProp(container, name) {
  if (!container || typeof container.property !== "function") return null;
  try {
    return container.property(name);
  } catch (e) {
    return null;
  }
}

function __osPlainVal(val) {
  if (val === null || typeof val === "undefined") return null;
  var t = typeof val;
  if (t === "boolean" || t === "string") return val;
  if (t === "number") return isFinite(val) ? val : null;
  if (__osIsArray(val)) {
    var arr = [];
    var len = val.length;
    if (len > 32) len = 32;
    for (var i = 0; i < len; i++) {
      arr.push(__osPlainVal(val[i]));
    }
    return arr;
  }
  if (t === "object") {
    var txt = __osSafeGet(val, "text", null);
    if (typeof txt === "string") {
      var td = {};
      td.text = txt;
      td.font = __osSafeGet(val, "font", null);
      td.fontSize = __osSafeGet(val, "fontSize", null);
      var fc = __osSafeGet(val, "fillColor", null);
      if (fc) td.fillColor = __osPlainVal(fc);
      return td;
    }
    var fsName = __osSafeGet(val, "fsName", null);
    if (typeof fsName === "string") return fsName;
    if (typeof val.length === "number" && val.length <= 32) {
      var list = [];
      for (var j = 0; j < val.length; j++) {
        list.push(__osPlainVal(val[j]));
      }
      return list;
    }
  }
  return String(val);
}

function __osSafePropValue(prop) {
  if (!prop) return null;
  try {
    if (typeof PropertyType !== "undefined") {
      if (prop.propertyType !== PropertyType.PROPERTY) return null;
    }
    if (typeof prop.value === "undefined") return null;
    return __osPlainVal(prop.value);
  } catch (e) {
    return null;
  }
}

function __osInterpName(val) {
  if (val === null || typeof val === "undefined") return null;
  if (typeof KeyframeInterpolationType !== "undefined") {
    if (val === KeyframeInterpolationType.LINEAR) return "LINEAR";
    if (val === KeyframeInterpolationType.BEZIER) return "BEZIER";
    if (val === KeyframeInterpolationType.HOLD) return "HOLD";
  }
  return String(val);
}

function __osRqStatusName(status) {
  if (status === null || typeof status === "undefined") return null;
  if (typeof RQItemStatus !== "undefined") {
    if (status === RQItemStatus.WILL_CONTINUE) return "WILL_CONTINUE";
    if (status === RQItemStatus.NEEDS_OUTPUT) return "NEEDS_OUTPUT";
    if (status === RQItemStatus.UNQUEUED) return "UNQUEUED";
    if (status === RQItemStatus.QUEUED) return "QUEUED";
    if (status === RQItemStatus.RENDERING) return "RENDERING";
    if (status === RQItemStatus.USER_STOPPED) return "USER_STOPPED";
    if (status === RQItemStatus.ERR_STOPPED) return "ERR_STOPPED";
    if (status === RQItemStatus.DONE) return "DONE";
  }
  return String(status);
}

function __osNormalizeScope(scope) {
  if (typeof scope !== "string") return "summary";
  var s = scope.replace(/^\s+|\s+$/g, "").toLowerCase();
  if (s === "timeline") return "timeline";
  if (s === "selection") return "selection";
  if (s === "effects") return "effects";
  if (s === "project") return "project";
  return "summary";
}

function __osIsComp(item) {
  if (!item || typeof item !== "object") return false;
  if (typeof CompItem !== "undefined" && item instanceof CompItem) return true;
  var hasCount = typeof __osSafeGet(item, "numLayers", null) === "number";
  var hasFn = typeof __osSafeGet(item, "layer", null) === "function";
  return hasCount && hasFn;
}

function __osLayerType(layer) {
  if (!layer) return "Unknown";
  if (typeof TextLayer !== "undefined" && layer instanceof TextLayer) {
    return "Text";
  }
  if (typeof ShapeLayer !== "undefined" && layer instanceof ShapeLayer) {
    return "Shape";
  }
  if (typeof CameraLayer !== "undefined" && layer instanceof CameraLayer) {
    return "Camera";
  }
  if (typeof LightLayer !== "undefined" && layer instanceof LightLayer) {
    return "Light";
  }
  if (__osSafeGet(layer, "nullLayer", false)) return "Null";
  if (__osSafeGet(layer, "adjustmentLayer", false)) return "Adjustment";
  var mn = __osSafeGet(layer, "matchName", "");
  if (mn === "ADBE Text Layer") return "Text";
  if (mn === "ADBE Vector Layer") return "Shape";
  if (mn === "ADBE Camera Layer") return "Camera";
  if (mn === "ADBE Light Layer") return "Light";
  if (typeof AVLayer !== "undefined" && layer instanceof AVLayer) return "AV";
  if (mn === "ADBE AV Layer") return "AV";
  return mn || "Layer";
}

function __osEffectsCount(layer) {
  var parade = __osSafeProp(layer, "ADBE Effect Parade");
  if (!parade) return 0;
  var n = __osSafeGet(parade, "numProperties", 0);
  return typeof n === "number" ? n : 0;
}

function __osReadMarkers(markerProp, maxCount) {
  var list = [];
  if (!markerProp) return list;
  var total = __osSafeGet(markerProp, "numKeys", 0);
  if (typeof total !== "number" || total <= 0) return list;
  var cap = total > maxCount ? maxCount : total;
  for (var i = 1; i <= cap; i++) {
    try {
      var item = {};
      item.index = i;
      item.time = markerProp.keyTime(i);
      var val = markerProp.keyValue(i);
      item.comment = __osSafeGet(val, "comment", "");
      item.duration = __osSafeGet(val, "duration", 0);
      item.chapter = __osSafeGet(val, "chapter", "");
      item.label = __osSafeGet(val, "label", 0);
      list.push(item);
    } catch (e) {
      // Skip unreadable marker
    }
  }
  return list;
}

function __osReadKeyframes(prop, maxKeys) {
  var list = [];
  if (!prop) return list;
  var total = __osSafeGet(prop, "numKeys", 0);
  if (typeof total !== "number" || total <= 0) return list;
  var cap = total > maxKeys ? maxKeys : total;
  for (var i = 1; i <= cap; i++) {
    try {
      var kf = {};
      kf.index = i;
      kf.time = prop.keyTime(i);
      kf.value = __osPlainVal(prop.keyValue(i));
      if (typeof prop.keyInInterpolationType === "function") {
        kf.inInterp = __osInterpName(prop.keyInInterpolationType(i));
      } else {
        kf.inInterp = null;
      }
      if (typeof prop.keyOutInterpolationType === "function") {
        kf.outInterp = __osInterpName(prop.keyOutInterpolationType(i));
      } else {
        kf.outInterp = null;
      }
      list.push(kf);
    } catch (e) {
      // Skip unreadable keyframe
    }
  }
  return list;
}

function __osReadPropInfo(prop, deep, maxKeys) {
  var info = {};
  info.name = __osSafeGet(prop, "name", "");
  info.matchName = __osSafeGet(prop, "matchName", "");
  info.numKeys = __osSafeGet(prop, "numKeys", 0);
  var exprFlag = __osSafeGet(prop, "expressionEnabled", false);
  info.expressionEnabled = Boolean(exprFlag);
  info.value = __osSafePropValue(prop);
  if (deep) {
    var expr = __osSafeGet(prop, "expression", "");
    if (info.expressionEnabled || expr) {
      info.expression = String(expr || "");
    }
    if (info.numKeys > 0) {
      info.keyframes = __osReadKeyframes(prop, maxKeys || 50);
    }
  }
  return info;
}

function __osReadTransformSummary(layer) {
  var group = __osSafeProp(layer, "ADBE Transform Group");
  if (!group) group = __osSafeGet(layer, "transform", null);
  if (!group) return null;
  var out = {};
  var ap = __osSafeProp(group, "ADBE Anchor Point");
  var pos = __osSafeProp(group, "ADBE Position");
  var scl = __osSafeProp(group, "ADBE Scale");
  var rot = __osSafeProp(group, "ADBE Rotate Z");
  var opa = __osSafeProp(group, "ADBE Opacity");
  if (ap) out.anchorPoint = __osSafePropValue(ap);
  if (pos) out.position = __osSafePropValue(pos);
  if (scl) out.scale = __osSafePropValue(scl);
  if (rot) out.rotation = __osSafePropValue(rot);
  if (opa) out.opacity = __osSafePropValue(opa);
  if (__osSafeGet(layer, "threeDLayer", false)) {
    var ori = __osSafeProp(group, "ADBE Orientation");
    var rx = __osSafeProp(group, "ADBE Rotate X");
    var ry = __osSafeProp(group, "ADBE Rotate Y");
    if (ori) out.orientation = __osSafePropValue(ori);
    if (rx) out.xRotation = __osSafePropValue(rx);
    if (ry) out.yRotation = __osSafePropValue(ry);
  }
  return out;
}

function __osReadTransformDeep(layer) {
  var group = __osSafeProp(layer, "ADBE Transform Group");
  if (!group) group = __osSafeGet(layer, "transform", null);
  var list = [];
  if (!group) return list;
  var n = __osSafeGet(group, "numProperties", 0);
  if (typeof n !== "number") return list;
  var cap = n > 20 ? 20 : n;
  for (var i = 1; i <= cap; i++) {
    try {
      var p = group.property(i);
      if (!p) continue;
      var val = __osSafePropValue(p);
      var numKeys = __osSafeGet(p, "numKeys", 0);
      var exprOn = Boolean(__osSafeGet(p, "expressionEnabled", false));
      if (val === null && !numKeys && !exprOn) continue;
      list.push(__osReadPropInfo(p, true, 50));
    } catch (e) {
      // Skip unreadable transform sub-property
    }
  }
  return list;
}

function __osReadEffects(layer, deep, maxParams) {
  var list = [];
  var parade = __osSafeProp(layer, "ADBE Effect Parade");
  if (!parade) return list;
  var n = __osSafeGet(parade, "numProperties", 0);
  if (typeof n !== "number" || n <= 0) return list;
  var fxCap = n > 30 ? 30 : n;
  var pLimit = maxParams || 40;
  for (var i = 1; i <= fxCap; i++) {
    try {
      var fx = parade.property(i);
      if (!fx) continue;
      var item = {};
      item.index = i;
      item.name = __osSafeGet(fx, "name", "");
      item.matchName = __osSafeGet(fx, "matchName", "");
      item.enabled = Boolean(__osSafeGet(fx, "enabled", true));
      var params = [];
      var pCount = __osSafeGet(fx, "numProperties", 0);
      if (typeof pCount === "number" && pCount > 0) {
        var pCap = pCount > pLimit ? pLimit : pCount;
        for (var j = 1; j <= pCap; j++) {
          try {
            var p = fx.property(j);
            if (!p) continue;
            var val = __osSafePropValue(p);
            var numKeys = __osSafeGet(p, "numKeys", 0);
            var exprOn = Boolean(__osSafeGet(p, "expressionEnabled", false));
            if (val === null && !numKeys && !exprOn) continue;
            params.push(__osReadPropInfo(p, deep, 30));
          } catch (pe) {
            // Skip unreadable parameter
          }
        }
      }
      item.parameters = params;
      list.push(item);
    } catch (fe) {
      // Skip unreadable effect
    }
  }
  return list;
}

function __osReadLayerBase(layer, includeTimeline) {
  var parent = __osSafeGet(layer, "parent", null);
  var out = {};
  out.index = __osSafeGet(layer, "index", null);
  out.name = __osSafeGet(layer, "name", "");
  out.type = __osLayerType(layer);
  out.matchName = __osSafeGet(layer, "matchName", "");
  out.enabled = Boolean(__osSafeGet(layer, "enabled", true));
  out.solo = Boolean(__osSafeGet(layer, "solo", false));
  out.locked = Boolean(__osSafeGet(layer, "locked", false));
  out.shy = Boolean(__osSafeGet(layer, "shy", false));
  out.inPoint = __osSafeGet(layer, "inPoint", null);
  out.outPoint = __osSafeGet(layer, "outPoint", null);
  out.startTime = __osSafeGet(layer, "startTime", null);
  out.parentIndex = parent ? __osSafeGet(parent, "index", null) : null;
  out.label = __osSafeGet(layer, "label", 0);
  out.selected = Boolean(__osSafeGet(layer, "selected", false));
  out.effectsCount = __osEffectsCount(layer);
  if (includeTimeline) {
    out.stretch = __osSafeGet(layer, "stretch", 100);
    var trFlag = __osSafeGet(layer, "timeRemapEnabled", false);
    out.timeRemapEnabled = Boolean(trFlag);
    out.threeDLayer = Boolean(__osSafeGet(layer, "threeDLayer", false));
    out.hasVideo = Boolean(__osSafeGet(layer, "hasVideo", false));
    out.hasAudio = Boolean(__osSafeGet(layer, "hasAudio", false));
    out.audioEnabled = Boolean(__osSafeGet(layer, "audioEnabled", false));
    var mProp = __osSafeGet(layer, "marker", null);
    if (!mProp) mProp = __osSafeProp(layer, "ADBE Marker");
    out.markers = __osReadMarkers(mProp, 30);
  }
  return out;
}

function __osReadCompMeta(comp, includeMarkers) {
  var c = {};
  c.name = __osSafeGet(comp, "name", "");
  c.width = __osSafeGet(comp, "width", 0);
  c.height = __osSafeGet(comp, "height", 0);
  c.frameRate = __osSafeGet(comp, "frameRate", 0);
  c.duration = __osSafeGet(comp, "duration", 0);
  c.time = __osSafeGet(comp, "time", 0);
  c.workAreaStart = __osSafeGet(comp, "workAreaStart", 0);
  c.workAreaDuration = __osSafeGet(comp, "workAreaDuration", 0);
  c.numLayers = __osSafeGet(comp, "numLayers", 0);
  c.bgColor = __osPlainVal(__osSafeGet(comp, "bgColor", null));
  if (includeMarkers) {
    var mProp = __osSafeGet(comp, "markerProperty", null);
    c.markers = __osReadMarkers(mProp, 100);
  }
  return c;
}

function __osReadProjectItems(proj, maxItems) {
  var list = [];
  if (!proj) return list;
  var total = __osSafeGet(proj, "numItems", 0);
  if (typeof total !== "number" || total <= 0) return list;
  var cap = total > maxItems ? maxItems : total;
  for (var i = 1; i <= cap; i++) {
    try {
      var it = proj.item(i);
      if (!it) continue;
      var entry = {};
      entry.id = __osSafeGet(it, "id", i);
      entry.name = __osSafeGet(it, "name", "");
      entry.typeName = __osSafeGet(it, "typeName", "");
      var pf = __osSafeGet(it, "parentFolder", null);
      entry.parentFolder = pf ? __osSafeGet(pf, "name", null) : null;
      entry.width = __osSafeGet(it, "width", null);
      entry.height = __osSafeGet(it, "height", null);
      entry.duration = __osSafeGet(it, "duration", null);
      entry.frameRate = __osSafeGet(it, "frameRate", null);
      var f = __osSafeGet(it, "file", null);
      entry.file = f ? __osSafeGet(f, "fsName", null) : null;
      list.push(entry);
    } catch (e) {
      // Skip unreadable project item
    }
  }
  return list;
}

function __osReadRenderQueue(proj, maxItems) {
  var list = [];
  if (!proj) return list;
  var rq = __osSafeGet(proj, "renderQueue", null);
  if (!rq) return list;
  var total = __osSafeGet(rq, "numItems", 0);
  if (typeof total !== "number" || total <= 0) return list;
  var cap = total > maxItems ? maxItems : total;
  for (var i = 1; i <= cap; i++) {
    try {
      var rqi = rq.item(i);
      if (!rqi) continue;
      var entry = {};
      entry.index = i;
      var comp = __osSafeGet(rqi, "comp", null);
      entry.compName = comp ? __osSafeGet(comp, "name", null) : null;
      entry.status = __osRqStatusName(__osSafeGet(rqi, "status", null));
      var outPath = null;
      var numOm = __osSafeGet(rqi, "numOutputModules", 0);
      if (typeof numOm === "number" && numOm >= 1) {
        try {
          var om = rqi.outputModule(1);
          var omFile = __osSafeGet(om, "file", null);
          outPath = omFile ? __osSafeGet(omFile, "fsName", null) : null;
        } catch (omErr) {
          outPath = null;
        }
      }
      entry.outputPath = outPath;
      list.push(entry);
    } catch (e) {
      // Skip unreadable render queue item
    }
  }
  return list;
}

function __osExtractErrorLine(err) {
  if (!err) return null;
  if (typeof err.line === "number" && isFinite(err.line)) return err.line;
  if (typeof err.lineNumber === "number" && isFinite(err.lineNumber)) {
    return err.lineNumber;
  }
  if (typeof err.stack === "string") {
    var m = /:(\d+):\d+/.exec(err.stack);
    if (m) {
      var n = parseInt(m[1], 10);
      if (isFinite(n)) return n;
    }
  }
  return null;
}

function __openskyPing() {
  return "pong";
}

function __openskyInspect(scope) {
  try {
    var sc = __osNormalizeScope(scope);
    var res = {};
    res.host = "AEFT";
    res.scope = sc;
    res.appVersion =
      typeof app !== "undefined" ? __osSafeGet(app, "version", null) : null;

    var proj =
      typeof app !== "undefined" ? __osSafeGet(app, "project", null) : null;
    if (proj) {
      var pFile = __osSafeGet(proj, "file", null);
      var pInfo = {};
      pInfo.name = pFile ? __osSafeGet(pFile, "name", "Untitled") : "Untitled";
      pInfo.file = pFile ? __osSafeGet(pFile, "fsName", null) : null;
      pInfo.numItems = __osSafeGet(proj, "numItems", 0);
      pInfo.dirty = Boolean(__osSafeGet(proj, "dirty", false));
      res.project = pInfo;
    } else {
      res.project = null;
    }

    var rq = proj ? __osSafeGet(proj, "renderQueue", null) : null;
    var rqCount = rq ? __osSafeGet(rq, "numItems", 0) : 0;
    var projItemCount = proj ? __osSafeGet(proj, "numItems", 0) : 0;

    var activeItem = proj ? __osSafeGet(proj, "activeItem", null) : null;
    var comp = __osIsComp(activeItem) ? activeItem : null;

    var layers = [];
    var selectedLayers = [];
    var selectedProperties = [];
    var projectItems = [];
    var renderQueue = [];
    var totalLayers = 0;
    var totalSelLayers = 0;
    var totalSelProps = 0;

    if (comp) {
      res.activeComp = __osReadCompMeta(comp, sc === "timeline");
      totalLayers = __osSafeGet(comp, "numLayers", 0);
      var selArr = __osSafeGet(comp, "selectedLayers", null) || [];
      totalSelLayers = selArr.length || 0;
      var selPropsArr = __osSafeGet(comp, "selectedProperties", null) || [];
      totalSelProps = selPropsArr.length || 0;

      if (sc === "summary" || sc === "timeline") {
        var layerCap = sc === "timeline" ? 100 : 40;
        var lMax = totalLayers > layerCap ? layerCap : totalLayers;
        for (var i = 1; i <= lMax; i++) {
          try {
            var lyr = comp.layer(i);
            if (lyr) layers.push(__osReadLayerBase(lyr, sc === "timeline"));
          } catch (le) {
            // Skip unreadable layer
          }
        }
        var sMax = totalSelLayers > 25 ? 25 : totalSelLayers;
        for (var si = 0; si < sMax; si++) {
          try {
            var sLyr = selArr[si];
            if (!sLyr) continue;
            var sInfo = __osReadLayerBase(sLyr, false);
            sInfo.transform = __osReadTransformSummary(sLyr);
            selectedLayers.push(sInfo);
          } catch (sle) {
            // Skip unreadable selected layer
          }
        }
        var spMax = totalSelProps > 50 ? 50 : totalSelProps;
        for (var pi = 0; pi < spMax; pi++) {
          try {
            var sp = selPropsArr[pi];
            if (sp) selectedProperties.push(__osReadPropInfo(sp, false, 0));
          } catch (spe) {
            // Skip unreadable property
          }
        }
      } else if (sc === "selection") {
        var selCap = totalSelLayers > 25 ? 25 : totalSelLayers;
        for (var j = 0; j < selCap; j++) {
          try {
            var deepLyr = selArr[j];
            if (!deepLyr) continue;
            var dInfo = __osReadLayerBase(deepLyr, true);
            dInfo.transform = __osReadTransformDeep(deepLyr);
            dInfo.effects = __osReadEffects(deepLyr, true, 40);
            var textGroup = __osSafeProp(deepLyr, "ADBE Text Properties");
            if (textGroup) {
              var srcText = __osSafeProp(textGroup, "ADBE Text Document");
              if (srcText)
                dInfo.sourceText = __osReadPropInfo(srcText, true, 20);
            }
            selectedLayers.push(dInfo);
          } catch (dle) {
            // Skip unreadable selected layer
          }
        }
        var dspMax = totalSelProps > 50 ? 50 : totalSelProps;
        for (var pj = 0; pj < dspMax; pj++) {
          try {
            var dsp = selPropsArr[pj];
            if (dsp) selectedProperties.push(__osReadPropInfo(dsp, true, 50));
          } catch (dspe) {
            // Skip unreadable property
          }
        }
      } else if (sc === "effects") {
        if (totalSelLayers > 0) {
          var esCap = totalSelLayers > 25 ? 25 : totalSelLayers;
          for (var ei = 0; ei < esCap; ei++) {
            try {
              var eLyr = selArr[ei];
              if (!eLyr) continue;
              var eInfo = __osReadLayerBase(eLyr, false);
              eInfo.effects = __osReadEffects(eLyr, true, 40);
              layers.push(eInfo);
              selectedLayers.push(eInfo);
            } catch (ele) {
              // Skip unreadable layer
            }
          }
        } else {
          var eaCap = totalLayers > 25 ? 25 : totalLayers;
          for (var ej = 1; ej <= eaCap; ej++) {
            try {
              var aLyr = comp.layer(ej);
              if (!aLyr) continue;
              var aInfo = __osReadLayerBase(aLyr, false);
              aInfo.effects = __osReadEffects(aLyr, true, 40);
              layers.push(aInfo);
            } catch (ale) {
              // Skip unreadable layer
            }
          }
        }
      }
    } else {
      res.activeComp = null;
    }

    if (sc === "project") {
      projectItems = __osReadProjectItems(proj, 120);
      renderQueue = __osReadRenderQueue(proj, 50);
    }

    res.layers = layers;
    res.selectedLayers = selectedLayers;
    res.selectedProperties = selectedProperties;
    res.projectItems = projectItems;
    res.renderQueue = renderQueue;

    var counts = {};
    counts.layers = totalLayers;
    counts.selectedLayers = totalSelLayers;
    counts.selectedProperties = totalSelProps;
    counts.projectItems = projItemCount;
    counts.renderQueue = rqCount;
    res.counts = counts;

    var envelope = {};
    envelope.ok = true;
    envelope.result = res;
    return __osJsonStringify(envelope);
  } catch (err) {
    var fail = {};
    fail.ok = false;
    fail.error = err && err.message ? String(err.message) : String(err);
    fail.line = __osExtractErrorLine(err);
    return __osJsonStringify(fail);
  }
}

function __openskyExec(code, label, useUndoGroup) {
  var doUndo = useUndoGroup !== false;
  var undoStarted = false;
  var payload = {};
  try {
    if (
      doUndo &&
      typeof app !== "undefined" &&
      app &&
      typeof app.beginUndoGroup === "function"
    ) {
      app.beginUndoGroup("Opensky: " + (label || "Script"));
      undoStarted = true;
    }
    var src = "(function(){\n" + String(code || "") + "\n})()";
    var res = eval(src);
    payload.ok = true;
    payload.result = typeof res === "undefined" ? null : res;
    payload.undoGroup = undoStarted;
  } catch (err) {
    payload.ok = false;
    payload.error = err && err.message ? String(err.message) : String(err);
    payload.line = __osExtractErrorLine(err);
    payload.undoGroup = undoStarted;
  } finally {
    if (undoStarted) {
      try {
        if (
          typeof app !== "undefined" &&
          app &&
          typeof app.endUndoGroup === "function"
        ) {
          app.endUndoGroup();
        }
      } catch (endErr) {
        // Ignore endUndoGroup failure on shutdown
      }
    }
  }
  return __osJsonStringify(payload);
}
