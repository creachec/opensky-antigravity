/* Opensky Studio Bridge - Adobe Premiere Pro ExtendScript Host (STRICT ES3) */

var __osTicksPerSec = 254016000000;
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

function __osSafeCall(obj, methodName, fallback) {
  if (!obj) return fallback;
  try {
    if (typeof obj[methodName] === "function") {
      var res = obj[methodName]();
      return typeof res === "undefined" ? fallback : res;
    }
  } catch (e) {
    return fallback;
  }
  return fallback;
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
    var sec = __osSafeGet(val, "seconds", null);
    if (typeof sec === "number" && isFinite(sec)) return sec;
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

function __osNormalizeScope(scope) {
  if (typeof scope !== "string") return "summary";
  var s = scope.replace(/^\s+|\s+$/g, "").toLowerCase();
  if (s === "timeline") return "timeline";
  if (s === "selection") return "selection";
  if (s === "effects") return "effects";
  if (s === "project") return "project";
  return "summary";
}

function __osTimeToSeconds(val) {
  if (val === null || typeof val === "undefined") return null;
  if (typeof val === "number") return isFinite(val) ? val : null;
  if (typeof val === "string") {
    var trimmed = val.replace(/^\s+|\s+$/g, "");
    if (!trimmed) return null;
    var num = Number(trimmed);
    if (!isFinite(num)) return null;
    return num / __osTicksPerSec;
  }
  if (typeof val === "object") {
    var sec = __osSafeGet(val, "seconds", null);
    if (typeof sec === "number" && isFinite(sec)) return sec;
    var ticks = __osSafeGet(val, "ticks", null);
    if (ticks !== null && ticks !== "") {
      var tn = Number(ticks);
      if (isFinite(tn)) return tn / __osTicksPerSec;
    }
  }
  return null;
}

function __osTimebaseToFps(timebase) {
  var tb = Number(timebase);
  if (!isFinite(tb) || tb <= 0) return null;
  return Math.round((__osTicksPerSec / tb) * 1000) / 1000;
}

function __osReadSeqPoint(seq, timeMethod, rawMethod) {
  var tObj = __osSafeCall(seq, timeMethod, null);
  var sec = __osTimeToSeconds(tObj);
  if (sec !== null) {
    return sec <= -399999 ? null : sec;
  }
  var raw = __osSafeCall(seq, rawMethod, null);
  if (raw === null || raw === "") return null;
  var n = Number(raw);
  if (!isFinite(n) || n <= -399999) return null;
  return n;
}

function __osEnableQE() {
  try {
    if (
      typeof app !== "undefined" &&
      app &&
      typeof app.enableQE === "function"
    ) {
      app.enableQE();
    }
    if (typeof qe !== "undefined") return qe;
  } catch (e) {
    // QE DOM is optional and unavailable in some contexts
  }
  return null;
}

function __osProjectItemTypeName(typeVal) {
  if (typeof ProjectItemType !== "undefined") {
    if (typeVal === ProjectItemType.CLIP) return "CLIP";
    if (typeVal === ProjectItemType.BIN) return "BIN";
    if (typeVal === ProjectItemType.ROOT) return "ROOT";
    if (typeVal === ProjectItemType.FILE) return "FILE";
  }
  if (typeVal === 1) return "CLIP";
  if (typeVal === 2) return "BIN";
  if (typeVal === 3) return "ROOT";
  if (typeVal === 4) return "FILE";
  return typeVal === null || typeof typeVal === "undefined"
    ? null
    : String(typeVal);
}

function __osReadComponents(clip, includeProps, maxProps) {
  var list = [];
  var comps = __osSafeGet(clip, "components", null);
  if (!comps) return list;
  var total = __osSafeGet(comps, "numItems", 0);
  if (typeof total !== "number" || total <= 0) return list;
  var cap = total > 30 ? 30 : total;
  var pLimit = maxProps || 40;
  for (var i = 0; i < cap; i++) {
    try {
      var comp = comps[i];
      if (!comp) continue;
      var entry = {};
      entry.index = i;
      entry.displayName = __osSafeGet(comp, "displayName", "");
      entry.matchName = __osSafeGet(comp, "matchName", "");
      if (includeProps) {
        var propsOut = [];
        var props = __osSafeGet(comp, "properties", null);
        var pTotal = props ? __osSafeGet(props, "numItems", 0) : 0;
        if (typeof pTotal === "number" && pTotal > 0) {
          var pCap = pTotal > pLimit ? pLimit : pTotal;
          for (var j = 0; j < pCap; j++) {
            try {
              var pr = props[j];
              if (!pr) continue;
              var pInfo = {};
              pInfo.displayName = __osSafeGet(pr, "displayName", "");
              pInfo.matchName = __osSafeGet(pr, "matchName", "");
              var rawVal = __osSafeCall(pr, "getValue", null);
              if (rawVal === null) rawVal = __osSafeGet(pr, "value", null);
              pInfo.value = __osPlainVal(rawVal);
              var isTv = __osSafeCall(pr, "isTimeVarying", false);
              pInfo.isTimeVarying = Boolean(isTv);
              propsOut.push(pInfo);
            } catch (pe) {
              // Skip unreadable component property
            }
          }
        }
        entry.properties = propsOut;
      }
      list.push(entry);
    } catch (ce) {
      // Skip unreadable component
    }
  }
  return list;
}

function __osComponentNames(clip) {
  var names = [];
  var comps = __osSafeGet(clip, "components", null);
  if (!comps) return names;
  var total = __osSafeGet(comps, "numItems", 0);
  if (typeof total !== "number" || total <= 0) return names;
  var cap = total > 30 ? 30 : total;
  for (var i = 0; i < cap; i++) {
    try {
      var comp = comps[i];
      if (!comp) continue;
      var dn = __osSafeGet(comp, "displayName", "");
      if (dn) names.push(String(dn));
    } catch (e) {
      // Skip unreadable component
    }
  }
  return names;
}

function __osIsClipSelected(clip) {
  if (!clip) return false;
  if (typeof clip.isSelected === "function") {
    return Boolean(__osSafeCall(clip, "isSelected", false));
  }
  return Boolean(__osSafeGet(clip, "selected", false));
}

function __osReadClip(clip, idx, trackType, trackIndex, withComps) {
  var startSec = __osTimeToSeconds(__osSafeGet(clip, "start", null));
  var endSec = __osTimeToSeconds(__osSafeGet(clip, "end", null));
  var durSec = __osTimeToSeconds(__osSafeGet(clip, "duration", null));
  if (durSec === null && startSec !== null && endSec !== null) {
    durSec = endSec - startSec;
  }
  var comps = __osSafeGet(clip, "components", null);
  var projItem = __osSafeGet(clip, "projectItem", null);

  var info = {};
  info.index = idx;
  info.name = __osSafeGet(clip, "name", "");
  info.mediaType = __osSafeGet(clip, "mediaType", null);
  info.trackType = trackType;
  info.trackIndex = trackIndex;
  info.start = startSec;
  info.end = endSec;
  info.duration = durSec;
  info.inPoint = __osTimeToSeconds(__osSafeGet(clip, "inPoint", null));
  info.outPoint = __osTimeToSeconds(__osSafeGet(clip, "outPoint", null));
  info.selected = __osIsClipSelected(clip);
  info.disabled = Boolean(__osSafeGet(clip, "disabled", false));
  info.nodeId = __osSafeGet(clip, "nodeId", null);
  info.projectItemName = projItem ? __osSafeGet(projItem, "name", null) : null;
  info.componentsCount = comps ? __osSafeGet(comps, "numItems", 0) : 0;
  if (withComps) {
    info.components = __osReadComponents(clip, true, 40);
  } else {
    info.componentNames = __osComponentNames(clip);
  }
  return info;
}

function __osReadTracks(collection, trackType, opts, selOut) {
  var tracksOut = [];
  if (!collection) return tracksOut;
  var totalTracks = __osSafeGet(collection, "numTracks", 0);
  if (typeof totalTracks !== "number" || totalTracks <= 0) return tracksOut;
  var tCap = totalTracks > 64 ? 64 : totalTracks;
  var maxClips = opts.maxClips || 40;

  for (var t = 0; t < tCap; t++) {
    try {
      var tr = collection[t];
      if (!tr) continue;
      var clipsColl = __osSafeGet(tr, "clips", null);
      var numClips = clipsColl ? __osSafeGet(clipsColl, "numItems", 0) : 0;
      if (typeof numClips !== "number") numClips = 0;

      var tInfo = {};
      tInfo.index = t;
      tInfo.name = __osSafeGet(tr, "name", trackType + " " + (t + 1));
      tInfo.isMuted = Boolean(__osSafeCall(tr, "isMuted", false));
      tInfo.isTargeted = Boolean(__osSafeCall(tr, "isTargeted", false));
      tInfo.isLocked = Boolean(__osSafeCall(tr, "isLocked", false));
      tInfo.numClips = numClips;
      tInfo.clips = [];

      var scanCap = numClips > maxClips ? maxClips : numClips;
      for (var c = 0; c < scanCap; c++) {
        try {
          var cl = clipsColl[c];
          if (!cl) continue;
          var isSel = __osIsClipSelected(cl);
          var needComps = opts.allEffects || (opts.selEffects && isSel);
          var clipData = __osReadClip(cl, c, trackType, t, needComps);
          if (opts.includeTrackClips) {
            tInfo.clips.push(clipData);
          }
          if (isSel && selOut.length < 80) {
            selOut.push(clipData);
          }
        } catch (ce) {
          // Skip unreadable clip
        }
      }

      if (opts.includeTracks) {
        tracksOut.push(tInfo);
      }
    } catch (te) {
      // Skip unreadable track
    }
  }
  return tracksOut;
}

function __osReadMarkers(seq, maxMarkers) {
  var list = [];
  if (!seq) return list;
  var markers = __osSafeGet(seq, "markers", null);
  if (!markers) return list;

  if (typeof markers.getFirstMarker === "function") {
    var cur = __osSafeCall(markers, "getFirstMarker", null);
    var guard = 0;
    while (cur && list.length < maxMarkers && guard < 1000) {
      guard++;
      try {
        var m = {};
        m.name = __osSafeGet(cur, "name", "");
        m.comments = __osSafeGet(cur, "comments", "");
        m.start = __osTimeToSeconds(__osSafeGet(cur, "start", null));
        m.end = __osTimeToSeconds(__osSafeGet(cur, "end", null));
        m.type = __osSafeGet(cur, "type", null);
        var colorIdx = __osSafeCall(cur, "getColorByIndex", null);
        if (colorIdx === null) colorIdx = __osSafeGet(cur, "colorIndex", null);
        m.colorIndex = colorIdx;
        list.push(m);
      } catch (me) {
        // Skip unreadable marker
      }
      try {
        cur = markers.getNextMarker(cur);
      } catch (ne) {
        cur = null;
      }
    }
    return list;
  }

  var numM = __osSafeGet(markers, "numMarkers", 0);
  if (typeof numM === "number" && numM > 0) {
    var cap = numM > maxMarkers ? maxMarkers : numM;
    for (var i = 0; i < cap; i++) {
      try {
        var mk = markers[i];
        if (!mk) continue;
        var item = {};
        item.name = __osSafeGet(mk, "name", "");
        item.comments = __osSafeGet(mk, "comments", "");
        item.start = __osTimeToSeconds(__osSafeGet(mk, "start", null));
        item.end = __osTimeToSeconds(__osSafeGet(mk, "end", null));
        item.type = __osSafeGet(mk, "type", null);
        item.colorIndex = __osSafeGet(mk, "colorIndex", null);
        list.push(item);
      } catch (mErr) {
        // Skip unreadable marker
      }
    }
  }
  return list;
}

function __osReadProjectItems(rootItem, maxItems) {
  var out = [];
  if (!rootItem) return out;
  var queue = [];
  var rootChildren = __osSafeGet(rootItem, "children", null);
  var rootLen = rootChildren ? __osSafeGet(rootChildren, "numItems", 0) : 0;
  for (var r = 0; r < rootLen; r++) {
    var first = {};
    first.item = rootChildren[r];
    first.parentBin = "Root";
    queue.push(first);
  }

  var head = 0;
  while (head < queue.length && out.length < maxItems) {
    var node = queue[head];
    head++;
    var it = node.item;
    if (!it) continue;
    try {
      var entry = {};
      entry.name = __osSafeGet(it, "name", "");
      entry.type = __osProjectItemTypeName(__osSafeGet(it, "type", null));
      entry.treePath = __osSafeGet(it, "treePath", null);
      entry.nodeId = __osSafeGet(it, "nodeId", null);
      entry.mediaPath = __osSafeCall(it, "getMediaPath", null);
      entry.parentBin = node.parentBin;
      out.push(entry);

      var ch = __osSafeGet(it, "children", null);
      var chLen = ch ? __osSafeGet(ch, "numItems", 0) : 0;
      if (typeof chLen === "number" && chLen > 0) {
        for (var j = 0; j < chLen; j++) {
          if (queue.length >= maxItems * 2) break;
          var childNode = {};
          childNode.item = ch[j];
          childNode.parentBin = entry.name || node.parentBin;
          queue.push(childNode);
        }
      }
    } catch (e) {
      // Skip unreadable project item
    }
  }
  return out;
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
    res.host = "PPRO";
    res.scope = sc;
    res.appVersion =
      typeof app !== "undefined" ? __osSafeGet(app, "version", null) : null;

    var proj =
      typeof app !== "undefined" ? __osSafeGet(app, "project", null) : null;
    if (proj) {
      var pInfo = {};
      pInfo.name = __osSafeGet(proj, "name", "");
      pInfo.path = __osSafeGet(proj, "path", null);
      res.project = pInfo;
    } else {
      res.project = null;
    }

    var seq = proj ? __osSafeGet(proj, "activeSequence", null) : null;
    var videoTracks = [];
    var audioTracks = [];
    var selectedClips = [];
    var markers = [];
    var projectItems = [];

    if (seq) {
      var vColl = __osSafeGet(seq, "videoTracks", null);
      var aColl = __osSafeGet(seq, "audioTracks", null);
      var vCount = vColl ? __osSafeGet(vColl, "numTracks", 0) : 0;
      var aCount = aColl ? __osSafeGet(aColl, "numTracks", 0) : 0;
      var tb = __osSafeGet(seq, "timebase", null);
      var pos = __osSafeCall(seq, "getPlayerPosition", null);

      var sInfo = {};
      sInfo.name = __osSafeGet(seq, "name", "");
      sInfo.id = __osSafeGet(seq, "sequenceID", null);
      if (!sInfo.id) sInfo.id = __osSafeGet(seq, "id", null);
      sInfo.frameSizeHorizontal = __osSafeGet(seq, "frameSizeHorizontal", 0);
      sInfo.frameSizeVertical = __osSafeGet(seq, "frameSizeVertical", 0);
      sInfo.timebase = tb;
      sInfo.frameRate = __osTimebaseToFps(tb);
      sInfo.playheadSeconds = __osTimeToSeconds(pos);
      sInfo.inPoint = __osReadSeqPoint(seq, "getInPointAsTime", "getInPoint");
      var outPt = __osReadSeqPoint(seq, "getOutPointAsTime", "getOutPoint");
      sInfo.outPoint = outPt;
      sInfo.videoTrackCount = vCount;
      sInfo.audioTrackCount = aCount;
      res.activeSequence = sInfo;

      if (sc !== "project") {
        var trackOpts = {};
        trackOpts.maxClips = sc === "summary" ? 40 : 80;
        trackOpts.includeTracks = true;
        trackOpts.includeTrackClips = sc !== "selection";
        trackOpts.allEffects = sc === "effects";
        trackOpts.selEffects = sc === "selection" || sc === "effects";
        videoTracks = __osReadTracks(vColl, "video", trackOpts, selectedClips);
        audioTracks = __osReadTracks(aColl, "audio", trackOpts, selectedClips);

        if (selectedClips.length === 0) {
          var selApi = __osSafeCall(seq, "getSelection", null);
          if (selApi && typeof selApi.length === "number") {
            var selCap = selApi.length > 80 ? 80 : selApi.length;
            var deepSel = sc === "selection" || sc === "effects";
            for (var si = 0; si < selCap; si++) {
              try {
                var scItem = selApi[si];
                if (!scItem) continue;
                var scClip = __osReadClip(scItem, si, "unknown", -1, deepSel);
                selectedClips.push(scClip);
              } catch (se) {
                // Skip unreadable selection item
              }
            }
          }
        }

        if (sc === "summary" || sc === "timeline") {
          markers = __osReadMarkers(seq, 100);
        }
      }
    } else {
      res.activeSequence = null;
    }

    var rootItem = proj ? __osSafeGet(proj, "rootItem", null) : null;
    var rootCh = rootItem ? __osSafeGet(rootItem, "children", null) : null;
    var rootCount = rootCh ? __osSafeGet(rootCh, "numItems", 0) : 0;

    if (sc === "project" && rootItem) {
      projectItems = __osReadProjectItems(rootItem, 120);
    }

    res.videoTracks = videoTracks;
    res.audioTracks = audioTracks;
    res.selectedClips = selectedClips;
    res.markers = markers;
    res.projectItems = projectItems;

    var counts = {};
    counts.videoTracks = videoTracks.length;
    counts.audioTracks = audioTracks.length;
    counts.selectedClips = selectedClips.length;
    counts.markers = markers.length;
    counts.projectItems = sc === "project" ? projectItems.length : rootCount;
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

function __openskyExec(code, label) {
  var payload = {};
  try {
    var project =
      typeof app !== "undefined" ? __osSafeGet(app, "project", null) : null;
    var seq = project ? __osSafeGet(project, "activeSequence", null) : null;
    var src = "(function(){\n" + String(code || "") + "\n})()";
    var res = eval(src);
    payload.ok = true;
    payload.result = typeof res === "undefined" ? null : res;
    if (label) payload.label = String(label);
    if (project && !seq) {
      // Keeps project/seq bound cleanly in closure for eval
    }
  } catch (err) {
    payload.ok = false;
    payload.error = err && err.message ? String(err.message) : String(err);
    payload.line = __osExtractErrorLine(err);
  }
  return __osJsonStringify(payload);
}
