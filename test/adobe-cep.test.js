const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const design = require("../scripts/design");
const {
  CSInterface,
  SystemPath,
  CSEvent,
  normalizeSystemPath,
} = require("../app/adobe/cep/CSInterface");
const panel = require("../app/adobe/cep/panel");

const root = path.join(__dirname, "..");
const cepDir = path.join(root, "app", "adobe", "cep");
const manifestPath = path.join(cepDir, "CSXS", "manifest.xml");
const aeftPath = path.join(cepDir, "host", "aeft.jsx");
const pproPath = path.join(cepDir, "host", "ppro.jsx");
const panelJsPath = path.join(cepDir, "panel.js");
const indexHtmlPath = path.join(cepDir, "index.html");
const stylesCssPath = path.join(cepDir, "styles.css");

function readUtf8(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

// Strips // comments, /* */ comments, and single/double-quoted strings so ES3
// keyword and syntax checks inspect code tokens without string false positives.
function stripCommentsAndStrings(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") i += 2;
        else i++;
      }
      if (i < n) i++;
      out += quote;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripCommentsOnly(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function assertXmlBalanced(xml) {
  const withoutDecl = xml
    .replace(/<\?xml[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  const tagRe = /<\/?([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(withoutDecl)) !== null) {
    const full = match[0];
    const name = match[1];
    const selfClosing = match[3] === "/";
    if (selfClosing) continue;
    if (full.startsWith("</")) {
      const popped = stack.pop();
      assert.equal(popped, name, `Mismatched XML closing tag </${name}>`);
    } else {
      stack.push(name);
    }
  }
  assert.equal(stack.length, 0, `Unclosed XML tags: ${stack.join(", ")}`);
}

function makeAeMockSandbox() {
  const PropertyType = {
    PROPERTY: 6212,
    INDEXED_GROUP: 6213,
    NAMED_GROUP: 6214,
  };
  const KeyframeInterpolationType = {
    LINEAR: 6612,
    BEZIER: 6613,
    HOLD: 6614,
  };
  const RQItemStatus = {
    WILL_CONTINUE: 3012,
    NEEDS_OUTPUT: 3013,
    UNQUEUED: 3014,
    QUEUED: 3015,
    RENDERING: 3016,
    USER_STOPPED: 3017,
    ERR_STOPPED: 3018,
    DONE: 3019,
  };

  function CompItem(data) {
    Object.assign(this, data);
  }
  function TextLayer(data) {
    Object.assign(this, data);
  }
  function AVLayer(data) {
    Object.assign(this, data);
  }

  function makeProp({
    name,
    matchName,
    value,
    keyframes = [],
    expression = "",
    expressionEnabled = false,
  }) {
    return {
      name,
      matchName,
      propertyType: PropertyType.PROPERTY,
      value,
      numKeys: keyframes.length,
      expression,
      expressionEnabled,
      keyTime: (k) => keyframes[k - 1].time,
      keyValue: (k) => keyframes[k - 1].value,
      keyInInterpolationType: (k) => keyframes[k - 1].inInterp,
      keyOutInterpolationType: (k) => keyframes[k - 1].outInterp,
    };
  }

  function makeGroup(name, matchName, children, extra = {}) {
    return {
      name,
      matchName,
      propertyType: PropertyType.NAMED_GROUP,
      numProperties: children.length,
      property(key) {
        if (typeof key === "number") return children[key - 1] || null;
        return (
          children.find((c) => c.matchName === key || c.name === key) || null
        );
      },
      ...extra,
    };
  }

  const posProp = makeProp({
    name: "Position",
    matchName: "ADBE Position",
    value: [960, 540],
    keyframes: [
      {
        time: 0,
        value: [640, 540],
        inInterp: KeyframeInterpolationType.BEZIER,
        outInterp: KeyframeInterpolationType.BEZIER,
      },
      {
        time: 1.5,
        value: [960, 540],
        inInterp: KeyframeInterpolationType.LINEAR,
        outInterp: KeyframeInterpolationType.HOLD,
      },
    ],
    expression: "wiggle(2, 15)",
    expressionEnabled: true,
  });

  const opacityProp = makeProp({
    name: "Opacity",
    matchName: "ADBE Opacity",
    value: 100,
  });

  const scaleProp = makeProp({
    name: "Scale",
    matchName: "ADBE Scale",
    value: [100, 100],
  });

  const anchorProp = makeProp({
    name: "Anchor Point",
    matchName: "ADBE Anchor Point",
    value: [0, 0],
  });

  const rotProp = makeProp({
    name: "Rotation",
    matchName: "ADBE Rotate Z",
    value: 12.5,
  });

  const transformGroup = makeGroup("Transform", "ADBE Transform Group", [
    anchorProp,
    posProp,
    scaleProp,
    rotProp,
    opacityProp,
  ]);

  const blurRadius = makeProp({
    name: "Blurriness",
    matchName: "ADBE Gaussian Blur 2-0001",
    value: 24,
    keyframes: [
      {
        time: 0,
        value: 0,
        inInterp: KeyframeInterpolationType.BEZIER,
        outInterp: KeyframeInterpolationType.BEZIER,
      },
      {
        time: 1.0,
        value: 24,
        inInterp: KeyframeInterpolationType.LINEAR,
        outInterp: KeyframeInterpolationType.LINEAR,
      },
    ],
  });

  const gaussianBlur = makeGroup(
    "Gaussian Blur",
    "ADBE Gaussian Blur 2",
    [blurRadius],
    { enabled: true },
  );

  const effectParade = makeGroup("Effects", "ADBE Effect Parade", [
    gaussianBlur,
  ]);

  const textDocProp = makeProp({
    name: "Source Text",
    matchName: "ADBE Text Document",
    value: {
      text: "Hello Opensky",
      font: "SegoeUI-Bold",
      fontSize: 72,
      fillColor: [1, 1, 1],
    },
  });

  const textPropsGroup = makeGroup("Text", "ADBE Text Properties", [
    textDocProp,
  ]);

  const layerMarker = {
    numKeys: 1,
    keyTime: () => 2.0,
    keyValue: () => ({
      comment: "Beat hit",
      duration: 0.25,
      chapter: "",
      label: 2,
    }),
  };

  const layer1 = new TextLayer({
    index: 1,
    name: "Hero Title",
    matchName: "ADBE Text Layer",
    enabled: true,
    solo: false,
    locked: false,
    shy: false,
    inPoint: 0,
    outPoint: 10,
    startTime: 0,
    parent: null,
    label: 5,
    selected: true,
    stretch: 100,
    timeRemapEnabled: false,
    threeDLayer: false,
    hasVideo: true,
    hasAudio: false,
    audioEnabled: false,
    marker: layerMarker,
    transform: transformGroup,
    property(key) {
      if (key === "ADBE Transform Group") return transformGroup;
      if (key === "ADBE Effect Parade") return effectParade;
      if (key === "ADBE Text Properties") return textPropsGroup;
      if (key === "ADBE Marker") return layerMarker;
      return null;
    },
  });

  const layer2 = new AVLayer({
    index: 2,
    name: "Background Plate",
    matchName: "ADBE AV Layer",
    enabled: true,
    solo: false,
    locked: true,
    shy: false,
    inPoint: 0,
    outPoint: 10,
    startTime: 0,
    parent: layer1,
    label: 1,
    selected: false,
    stretch: 100,
    timeRemapEnabled: false,
    threeDLayer: false,
    hasVideo: true,
    hasAudio: true,
    audioEnabled: true,
    property(key) {
      if (key === "ADBE Effect Parade")
        return makeGroup("Effects", "ADBE Effect Parade", []);
      return null;
    },
  });

  const compMarker = {
    numKeys: 1,
    keyTime: () => 1.0,
    keyValue: () => ({
      comment: "Intro",
      duration: 0,
      chapter: "Ch1",
      label: 1,
    }),
  };

  const activeComp = new CompItem({
    id: 101,
    name: "Main Comp",
    typeName: "Composition",
    parentFolder: { name: "Root" },
    width: 1920,
    height: 1080,
    frameRate: 30,
    duration: 10,
    time: 1.5,
    workAreaStart: 0.5,
    workAreaDuration: 5.0,
    numLayers: 2,
    bgColor: [0.05, 0.08, 0.15],
    markerProperty: compMarker,
    selectedLayers: [layer1],
    selectedProperties: [posProp],
    layer: (idx) => (idx === 1 ? layer1 : idx === 2 ? layer2 : null),
  });

  const footageItem = {
    id: 102,
    name: "plate.mov",
    typeName: "Footage",
    parentFolder: { name: "Footage" },
    width: 1920,
    height: 1080,
    duration: 12,
    frameRate: 30,
    file: { fsName: "C:\\Media\\plate.mov" },
  };

  const projectItems = [activeComp, footageItem];
  const rqItems = [
    {
      comp: activeComp,
      status: RQItemStatus.QUEUED,
      numOutputModules: 1,
      outputModule: () => ({ file: { fsName: "C:\\Exports\\Main.mov" } }),
    },
  ];

  const undoLog = [];
  const app = {
    version: "24.6.0x84",
    beginUndoGroup(name) {
      undoLog.push({ op: "begin", name });
    },
    endUndoGroup() {
      undoLog.push({ op: "end" });
    },
    project: {
      file: {
        name: "LaunchPromo.aep",
        fsName: "C:\\Projects\\LaunchPromo.aep",
      },
      numItems: projectItems.length,
      dirty: true,
      activeItem: activeComp,
      item: (i) => projectItems[i - 1] || null,
      renderQueue: {
        numItems: rqItems.length,
        item: (i) => rqItems[i - 1] || null,
      },
    },
  };

  const sandbox = {
    app,
    CompItem,
    TextLayer,
    AVLayer,
    PropertyType,
    KeyframeInterpolationType,
    RQItemStatus,
  };
  vm.createContext(sandbox);
  vm.runInContext(readUtf8(aeftPath), sandbox, { filename: "aeft.jsx" });
  return { sandbox, app, activeComp, undoLog };
}

function makePproMockSandbox() {
  const ProjectItemType = { CLIP: 1, BIN: 2, ROOT: 3, FILE: 4 };
  const TICKS = 254016000000;

  const opacityParam = {
    displayName: "Opacity",
    matchName: "AE.ADBE Opacity-0001",
    getValue: () => 85,
    isTimeVarying: () => true,
  };

  const lumetriParam = {
    displayName: "Exposure",
    matchName: "AE.ADBE Lumetri-0010",
    getValue: () => 0.45,
    isTimeVarying: () => false,
  };

  const clip1 = {
    name: "A-Roll_01.mp4",
    mediaType: "Video",
    start: { seconds: 0, ticks: "0" },
    end: { seconds: 5.5, ticks: String(5.5 * TICKS) },
    duration: { seconds: 5.5 },
    inPoint: { ticks: String(2.5 * TICKS) }, // ticks-only fallback test!
    outPoint: { seconds: 8.0 },
    isSelected: () => true,
    disabled: false,
    nodeId: "clip-node-1",
    projectItem: { name: "A-Roll_01.mp4" },
    components: Object.assign(
      [
        {
          displayName: "Opacity",
          matchName: "AE.ADBE Opacity",
          properties: Object.assign([opacityParam], { numItems: 1 }),
        },
        {
          displayName: "Lumetri Color",
          matchName: "AE.ADBE Lumetri",
          properties: Object.assign([lumetriParam], { numItems: 1 }),
        },
      ],
      { numItems: 2 },
    ),
  };

  const audioClip1 = {
    name: "VO_Main.wav",
    mediaType: "Audio",
    start: { seconds: 0 },
    end: { seconds: 10 },
    inPoint: { seconds: 0 },
    outPoint: { seconds: 10 },
    isSelected: () => false,
    disabled: false,
    nodeId: "audio-node-1",
    projectItem: { name: "VO_Main.wav" },
    components: Object.assign([], { numItems: 0 }),
  };

  const vTrack0 = {
    name: "Video 1",
    isMuted: () => false,
    isTargeted: () => true,
    isLocked: () => false,
    clips: Object.assign([clip1], { numItems: 1 }),
  };

  const aTrack0 = {
    name: "Audio 1",
    isMuted: () => false,
    isTargeted: () => true,
    isLocked: () => false,
    clips: Object.assign([audioClip1], { numItems: 1 }),
  };

  const m2 = {
    name: "Outro",
    comments: "Fade out music",
    start: { seconds: 9.0 },
    end: { seconds: 10.0 },
    type: "Comment",
    getColorByIndex: () => 3,
  };
  const m1 = {
    name: "Hook",
    comments: "Title punch-in",
    start: { ticks: String(1.5 * TICKS) },
    end: { ticks: String(2.0 * TICKS) },
    type: "Comment",
    getColorByIndex: () => 1,
  };

  const activeSequence = {
    name: "Episode 01 Cut",
    sequenceID: "seq-uuid-1234",
    frameSizeHorizontal: 1920,
    frameSizeVertical: 1080,
    timebase: "10584000000", // 24 fps
    getPlayerPosition: () => ({ ticks: String(2.5 * TICKS) }),
    getInPointAsTime: () => ({ seconds: 1.0 }),
    getOutPointAsTime: () => ({ seconds: 8.5 }),
    videoTracks: Object.assign([vTrack0], { numTracks: 1 }),
    audioTracks: Object.assign([aTrack0], { numTracks: 1 }),
    getSelection: () => [clip1],
    markers: {
      getFirstMarker: () => m1,
      getNextMarker: (cur) => (cur === m1 ? m2 : null),
    },
  };

  const nestedClip = {
    name: "A-Roll_01.mp4",
    type: ProjectItemType.CLIP,
    treePath: "\\Edit.prproj\\Footage\\A-Roll_01.mp4",
    nodeId: "proj-item-2",
    getMediaPath: () => "D:\\Footage\\A-Roll_01.mp4",
    children: { numItems: 0 },
  };
  const footageBin = {
    name: "Footage",
    type: ProjectItemType.BIN,
    treePath: "\\Edit.prproj\\Footage",
    nodeId: "proj-item-1",
    getMediaPath: () => "",
    children: Object.assign([nestedClip], { numItems: 1 }),
  };

  let qeEnabled = false;
  const sandbox = {
    ProjectItemType,
    qe: undefined,
    app: {
      version: "25.1.0",
      enableQE() {
        qeEnabled = true;
        sandbox.qe = { project: { name: "QE Project" } };
      },
      project: {
        name: "Edit.prproj",
        path: "D:\\Projects\\Edit.prproj",
        activeSequence,
        rootItem: {
          name: "Root",
          children: Object.assign([footageBin], { numItems: 1 }),
        },
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(readUtf8(pproPath), sandbox, { filename: "ppro.jsx" });
  return {
    sandbox,
    app: sandbox.app,
    wasQeEnabled: () => qeEnabled,
  };
}

test("CSXS/manifest.xml defines non-colliding panel + headless extensions for AEFT and PPRO", () => {
  const xml = readUtf8(manifestPath);
  assertXmlBalanced(xml);

  assert.match(xml, /ExtensionBundleId="com\.opensky\.adobe\.bridge"/);
  assert.match(xml, /ExtensionBundleName="Opensky Studio Bridge"/);

  // Zero collision with existing extensions
  assert.doesNotMatch(xml, /com\.mcp\.premiere\.bridge/i);
  assert.doesNotMatch(xml, /MCPBridgeCEP/i);
  assert.doesNotMatch(xml, /com\.autocut\.ppro/i);

  // Host support AEFT + PPRO through 2027+
  assert.match(xml, /<Host\s+Name="AEFT"\s+Version="\[17\.0,99\.9\]"\s*\/>/);
  assert.match(xml, /<Host\s+Name="PPRO"\s+Version="\[14\.0,99\.9\]"\s*\/>/);
  assert.match(xml, /<RequiredRuntime\s+Name="CSXS"\s+Version="9\.0"\s*\/>/);

  // Both extensions declared
  assert.match(xml, /<Extension\s+Id="com\.opensky\.adobe\.bridge\.panel"/);
  assert.match(xml, /<Extension\s+Id="com\.opensky\.adobe\.bridge\.headless"/);

  // Panel extension attributes
  assert.match(xml, /<Type>Panel<\/Type>/);
  assert.match(xml, /<Menu>Opensky Studio Bridge<\/Menu>/);
  assert.match(xml, /<AutoVisible>true<\/AutoVisible>/);

  // Headless persistent extension attributes
  assert.match(xml, /<Type>Custom<\/Type>/);
  assert.match(xml, /<AutoVisible>false<\/AutoVisible>/);
  assert.match(
    xml,
    /<StartOn>\s*<Event>applicationActivate<\/Event>\s*<\/StartOn>/,
  );

  // Node.js enabled in CEF command line
  const enableNodeMatches = xml.match(
    /<Parameter>--enable-nodejs<\/Parameter>/g,
  );
  const mixedCtxMatches = xml.match(/<Parameter>--mixed-context<\/Parameter>/g);
  assert.equal(enableNodeMatches && enableNodeMatches.length, 2);
  assert.equal(mixedCtxMatches && mixedCtxMatches.length, 2);

  // MainPath exists
  assert.ok(fs.existsSync(indexHtmlPath));
});

test("CEP panel styles, HTML, and client follow DESIGN.md and SECURITY.md rules", () => {
  assert.equal(
    design.raw(readUtf8(stylesCssPath)),
    0,
    "app/adobe/cep/styles.css must have zero raw color/size/radius values",
  );
  assert.equal(
    design.raw(readUtf8(indexHtmlPath)),
    0,
    "app/adobe/cep/index.html must have zero raw color/size/radius values",
  );

  const panelSrc = readUtf8(panelJsPath);
  assert.doesNotMatch(panelSrc, /\binnerHTML\b/);
  assert.doesNotMatch(panelSrc, /\bouterHTML\b/);
  assert.doesNotMatch(panelSrc, /\binsertAdjacentHTML\b/);
  assert.doesNotMatch(panelSrc, /["']Origin["']\s*:/i);
});

test("CSInterface.js wraps __adobe_cep__ safely and normalizes file:// paths", () => {
  const listeners = [];
  const dispatched = [];
  const mockCep = {
    getHostEnvironment: () =>
      JSON.stringify({ appName: "AEFT", appVersion: "24.6.0" }),
    getSystemPath: (t) =>
      t === SystemPath.EXTENSION
        ? "file:///C:/Program%20Files/Common%20Files/Adobe/CEP/extensions/com.opensky.adobe.bridge"
        : "",
    getExtensionId: () => "com.opensky.adobe.bridge.panel",
    evalScript: (script, cb) => cb("ok:" + script),
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    dispatchEvent: (evt) => dispatched.push(evt),
  };

  const cs = new CSInterface(mockCep);
  assert.deepEqual(cs.getHostEnvironment(), {
    appName: "AEFT",
    appVersion: "24.6.0",
  });
  assert.equal(
    cs.getSystemPath(SystemPath.EXTENSION),
    "C:/Program Files/Common Files/Adobe/CEP/extensions/com.opensky.adobe.bridge",
  );
  assert.equal(
    normalizeSystemPath("file:///Library/Application%20Support/Adobe/CEP"),
    "/Library/Application Support/Adobe/CEP",
  );
  assert.equal(cs.getExtensionID(), "com.opensky.adobe.bridge.panel");

  let evalResult = "";
  cs.evalScript("__openskyPing()", (res) => {
    evalResult = res;
  });
  assert.equal(evalResult, "ok:__openskyPing()");

  cs.addEventListener("custom", () => {});
  assert.equal(listeners.length, 1);

  const evt = new CSEvent(
    "com.adobe.csxs.events.Persistent",
    "APPLICATION",
    "AEFT",
    "com.opensky.adobe.bridge.headless",
  );
  cs.dispatchEvent(evt);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, "com.adobe.csxs.events.Persistent");
});

test("ES3 static verifier: host/aeft.jsx and host/ppro.jsx contain strict ES3 syntax only", () => {
  for (const [label, filePath] of [
    ["host/aeft.jsx", aeftPath],
    ["host/ppro.jsx", pproPath],
  ]) {
    const raw = readUtf8(filePath);
    const noComments = stripCommentsOnly(raw);
    const codeOnly = stripCommentsAndStrings(raw);

    assert.doesNotMatch(
      codeOnly,
      /\bconst\b/,
      `${label} must not use const (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /\blet\b/,
      `${label} must not use let (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /=>/,
      `${label} must not use arrow functions (ES3 only)`,
    );
    assert.doesNotMatch(
      noComments,
      /`/,
      `${label} must not use template literals (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /,\s*[}\])]/,
      `${label} must not contain trailing commas (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /\bJSON\s*\.\s*(?:stringify|parse)\b/,
      `${label} must not call native JSON.stringify/parse (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /\.(?:forEach|map|filter|reduce|some|every|includes|startsWith|endsWith|trim)\s*\(/,
      `${label} must not use ES5+/ES6+ Array/String methods (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /\b(?:Object\.keys|Array\.isArray|Date\.now)\s*\(/,
      `${label} must not use ES5+ static helpers (ES3 only)`,
    );
    assert.doesNotMatch(
      codeOnly,
      /\bclass\s+[A-Za-z_$]|\.\.\.|for\s*\([^)]*\bof\b/,
      `${label} must not use ES6 class, spread, or for..of (ES3 only)`,
    );
  }
});

test("host/aeft.jsx executes cleanly in VM across all inspect scopes, undo groups, and errors", () => {
  const { sandbox, app, activeComp, undoLog } = makeAeMockSandbox();

  assert.equal(sandbox.__openskyPing(), "pong");

  // summary scope
  const summary = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(summary.ok, true);
  assert.equal(summary.result.host, "AEFT");
  assert.equal(summary.result.appVersion, "24.6.0x84");
  assert.equal(summary.result.project.name, "LaunchPromo.aep");
  assert.equal(summary.result.project.dirty, true);
  assert.equal(summary.result.activeComp.name, "Main Comp");
  assert.equal(summary.result.activeComp.width, 1920);
  assert.equal(summary.result.activeComp.height, 1080);
  assert.equal(summary.result.layers.length, 2);
  assert.equal(summary.result.layers[0].type, "Text");
  assert.equal(summary.result.layers[0].effectsCount, 1);
  assert.equal(summary.result.layers[1].parentIndex, 1);
  assert.equal(summary.result.selectedLayers.length, 1);
  assert.deepEqual(
    summary.result.selectedLayers[0].transform.position,
    [960, 540],
  );
  assert.equal(summary.result.selectedProperties[0].expressionEnabled, true);
  assert.equal(summary.result.counts.projectItems, 2);
  assert.equal(summary.result.counts.renderQueue, 1);

  // timeline scope
  const timeline = JSON.parse(sandbox.__openskyInspect("timeline"));
  assert.equal(timeline.ok, true);
  assert.equal(timeline.result.activeComp.markers.length, 1);
  assert.equal(timeline.result.activeComp.markers[0].comment, "Intro");
  assert.equal(timeline.result.layers[0].markers[0].comment, "Beat hit");

  // selection scope (deep keyframes + expressions + effects + sourceText)
  const selection = JSON.parse(sandbox.__openskyInspect("selection"));
  assert.equal(selection.ok, true);
  const selLayer = selection.result.selectedLayers[0];
  const selPos = selLayer.transform.find(
    (p) => p.matchName === "ADBE Position",
  );
  assert.equal(selPos.keyframes.length, 2);
  assert.equal(selPos.keyframes[0].inInterp, "BEZIER");
  assert.equal(selPos.keyframes[1].outInterp, "HOLD");
  assert.equal(selPos.expression, "wiggle(2, 15)");
  assert.equal(selLayer.effects[0].name, "Gaussian Blur");
  assert.equal(selLayer.effects[0].parameters[0].value, 24);
  assert.equal(selLayer.effects[0].parameters[0].keyframes.length, 2);
  assert.equal(selLayer.effects[0].parameters[0].keyframes[0].value, 0);
  assert.equal(
    selLayer.effects[0].parameters[0].keyframes[0].inInterp,
    "BEZIER",
  );
  assert.equal(selLayer.sourceText.value.text, "Hello Opensky");

  // effects scope (selected layers, then fallback to all layers when none selected)
  const fxSelected = JSON.parse(sandbox.__openskyInspect("effects"));
  assert.equal(fxSelected.ok, true);
  assert.equal(fxSelected.result.layers.length, 1);
  assert.equal(fxSelected.result.layers[0].effects[0].name, "Gaussian Blur");

  activeComp.selectedLayers = [];
  const fxAll = JSON.parse(sandbox.__openskyInspect("effects"));
  assert.equal(fxAll.ok, true);
  assert.equal(fxAll.result.layers.length, 2);

  // project scope (projectItems + renderQueue)
  const project = JSON.parse(sandbox.__openskyInspect("project"));
  assert.equal(project.ok, true);
  assert.equal(project.result.projectItems.length, 2);
  assert.equal(project.result.projectItems[1].file, "C:\\Media\\plate.mov");
  assert.equal(project.result.renderQueue.length, 1);
  assert.equal(project.result.renderQueue[0].status, "QUEUED");
  assert.equal(
    project.result.renderQueue[0].outputPath,
    "C:\\Exports\\Main.mov",
  );

  // __openskyExec with undo group (success)
  undoLog.length = 0;
  const execOk = JSON.parse(
    sandbox.__openskyExec("return 20 + 22;", "Add numbers", true),
  );
  assert.equal(execOk.ok, true);
  assert.equal(execOk.result, 42);
  assert.equal(execOk.undoGroup, true);
  assert.deepEqual(undoLog, [
    { op: "begin", name: "Opensky: Add numbers" },
    { op: "end" },
  ]);

  // __openskyExec MUST endUndoGroup even when code throws
  undoLog.length = 0;
  const execErr = JSON.parse(
    sandbox.__openskyExec(
      "var x = 1;\nthrow new Error('ae-boom');",
      "Fail",
      true,
    ),
  );
  assert.equal(execErr.ok, false);
  assert.equal(execErr.error, "ae-boom");
  assert.equal(typeof execErr.line, "number");
  assert.deepEqual(undoLog, [
    { op: "begin", name: "Opensky: Fail" },
    { op: "end" },
  ]);

  // __openskyExec with useUndoGroup === false skips beginUndoGroup
  undoLog.length = 0;
  const execNoUndo = JSON.parse(
    sandbox.__openskyExec("return { ok: 1 };", "No undo", false),
  );
  assert.equal(execNoUndo.ok, true);
  assert.equal(execNoUndo.undoGroup, false);
  assert.deepEqual(undoLog, []);

  // Circular reference safety in __osJsonStringify
  const execCycle = JSON.parse(
    sandbox.__openskyExec(
      "var a = { name: 'loop' }; a.self = a; return a;",
      "Cycle",
      false,
    ),
  );
  assert.equal(execCycle.ok, true);
  assert.equal(execCycle.result.name, "loop");
  assert.equal(execCycle.result.self, "[Circular]");

  // Null activeItem and null project handled gracefully
  app.project.activeItem = null;
  const noComp = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(noComp.ok, true);
  assert.equal(noComp.result.activeComp, null);

  app.project = null;
  const noProj = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(noProj.ok, true);
  assert.equal(noProj.result.project, null);
  assert.equal(noProj.result.activeComp, null);
});

test("host/ppro.jsx executes cleanly in VM across all inspect scopes, ticks math, and exec", () => {
  const { sandbox, app, wasQeEnabled } = makePproMockSandbox();

  assert.equal(sandbox.__openskyPing(), "pong");

  // summary scope
  const summary = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(summary.ok, true);
  assert.equal(summary.result.host, "PPRO");
  assert.equal(summary.result.project.name, "Edit.prproj");
  assert.equal(summary.result.activeSequence.name, "Episode 01 Cut");
  assert.equal(summary.result.activeSequence.frameRate, 24);
  assert.equal(summary.result.activeSequence.playheadSeconds, 2.5);
  assert.equal(summary.result.activeSequence.inPoint, 1.0);
  assert.equal(summary.result.activeSequence.outPoint, 8.5);
  assert.equal(summary.result.videoTracks.length, 1);
  assert.equal(summary.result.videoTracks[0].clips[0].inPoint, 2.5);
  assert.equal(summary.result.audioTracks.length, 1);
  assert.equal(summary.result.selectedClips.length, 1);
  assert.equal(summary.result.markers.length, 2);
  assert.equal(summary.result.markers[0].start, 1.5);
  assert.equal(summary.result.markers[0].colorIndex, 1);

  // selection & effects scopes include clip components + properties
  const sel = JSON.parse(sandbox.__openskyInspect("selection"));
  assert.equal(sel.ok, true);
  assert.equal(sel.result.selectedClips.length, 1);
  assert.equal(
    sel.result.selectedClips[0].components[1].displayName,
    "Lumetri Color",
  );
  assert.equal(
    sel.result.selectedClips[0].components[1].properties[0].value,
    0.45,
  );

  const fx = JSON.parse(sandbox.__openskyInspect("effects"));
  assert.equal(fx.ok, true);
  assert.equal(
    fx.result.videoTracks[0].clips[0].components[0].properties[0].isTimeVarying,
    true,
  );

  // project scope traverses nested bins
  const proj = JSON.parse(sandbox.__openskyInspect("project"));
  assert.equal(proj.ok, true);
  assert.equal(proj.result.projectItems.length, 2);
  assert.equal(proj.result.projectItems[0].type, "BIN");
  assert.equal(proj.result.projectItems[1].parentBin, "Footage");
  assert.equal(
    proj.result.projectItems[1].mediaPath,
    "D:\\Footage\\A-Roll_01.mp4",
  );

  // __openskyExec provides project, seq, and __osEnableQE()
  const execOk = JSON.parse(
    sandbox.__openskyExec(
      "var q = __osEnableQE(); return { seq: seq.name, proj: project.name, hasQe: !!q };",
      "Check PPro locals",
    ),
  );
  assert.equal(execOk.ok, true);
  assert.deepEqual(execOk.result, {
    seq: "Episode 01 Cut",
    proj: "Edit.prproj",
    hasQe: true,
  });
  assert.equal(wasQeEnabled(), true);

  // __openskyExec catches thrown errors cleanly
  const execErr = JSON.parse(
    sandbox.__openskyExec("throw new Error('ppro-fail');", "Crash"),
  );
  assert.equal(execErr.ok, false);
  assert.equal(execErr.error, "ppro-fail");

  // Null activeSequence & null project handled gracefully
  app.project.activeSequence = null;
  const noSeq = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(noSeq.ok, true);
  assert.equal(noSeq.result.activeSequence, null);

  app.project = null;
  const noProj = JSON.parse(sandbox.__openskyInspect("summary"));
  assert.equal(noProj.ok, true);
  assert.equal(noProj.result.project, null);
  assert.equal(noProj.result.activeSequence, null);
});

test("panel.js discovery path, validation, escaping, and backoff rules", () => {
  assert.equal(
    panel.getDiscoveryPath({
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      homedir: "C:\\Users\\alice",
    }),
    "C:\\Users\\alice\\AppData\\Local\\Opensky\\adobe-bridge.json",
  );
  assert.equal(
    panel.getDiscoveryPath({
      platform: "win32",
      env: {},
      homedir: "C:\\Users\\alice",
    }),
    "C:\\Users\\alice\\AppData\\Local\\Opensky\\adobe-bridge.json",
  );
  assert.equal(
    panel.getDiscoveryPath({
      platform: "darwin",
      env: {},
      homedir: "/Users/alice",
    }),
    "/Users/alice/Library/Application Support/Opensky/adobe-bridge.json",
  );
  assert.equal(
    panel.getDiscoveryPath({
      platform: "linux",
      env: { XDG_RUNTIME_DIR: "/run/user/1000" },
      homedir: "/home/alice",
    }),
    "/run/user/1000/opensky/adobe-bridge.json",
  );
  assert.equal(
    panel.getDiscoveryPath({
      platform: "linux",
      env: {},
      homedir: "/home/alice",
    }),
    "/home/alice/.config/opensky/adobe-bridge.json",
  );

  const validToken = "a".repeat(64);
  assert.ok(panel.validateDiscovery({ port: 45123, token: validToken }));
  assert.equal(panel.validateDiscovery({ port: 0, token: validToken }), null);
  assert.equal(
    panel.validateDiscovery({ port: 70000, token: validToken }),
    null,
  );
  assert.equal(
    panel.validateDiscovery({ port: 12.5, token: validToken }),
    null,
  );
  assert.equal(panel.validateDiscovery({ port: 45123, token: "short" }), null);
  assert.equal(
    panel.validateDiscovery({ port: 45123, token: "z".repeat(64) }),
    null,
  );
  assert.equal(
    panel.validateDiscovery({
      host: "0.0.0.0",
      port: 45123,
      token: validToken,
    }),
    null,
  );

  assert.equal(
    panel.escapeForExtendScript('C:\\Ext\\host\\aeft.jsx"test'),
    '"C:\\\\Ext\\\\host\\\\aeft.jsx\\"test"',
  );

  assert.equal(panel.computeBackoffMs(0), 1000);
  assert.equal(panel.computeBackoffMs(1), 2000);
  assert.equal(panel.computeBackoffMs(2), 4000);
  assert.equal(panel.computeBackoffMs(3), 5000);
  assert.equal(panel.computeBackoffMs(10), 5000);
});

test("panel.js full loopback lifecycle: register, poll, inspect/eval, error handling, 401 reconnect, unregister", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-cep-test-"));
  const discoveryFile = path.join(tmpDir, "adobe-bridge.json");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  let activeToken = crypto.randomBytes(32).toString("hex");
  let nextClientSeq = 1;
  const seenOrigins = [];
  const registerPayloads = [];
  const postedResults = [];
  const unregisteredIds = [];
  let pollIndex = 0;

  let resolveAllDone;
  const allDone = new Promise((resolve) => {
    resolveAllDone = resolve;
  });

  const server = http.createServer((req, res) => {
    if ("origin" in req.headers) seenOrigins.push(req.headers.origin);

    const auth = req.headers.authorization || "";
    if (auth !== `Bearer ${activeToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const body = bodyText ? JSON.parse(bodyText) : null;

      if (req.method === "POST" && req.url === "/v1/register") {
        registerPayloads.push(body);
        const clientId = `client-${nextClientSeq++}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ clientId }));
        return;
      }

      if (req.method === "GET" && req.url.startsWith("/v1/poll?")) {
        pollIndex++;
        if (pollIndex === 1) {
          res.writeHead(204);
          res.end();
          return;
        }
        if (pollIndex === 2) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: { id: "job-inspect-1", kind: "inspect", scope: "summary" },
            }),
          );
          return;
        }
        if (pollIndex === 3) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-eval-2",
                kind: "eval",
                code: "return 6 * 7;",
                label: "Multiply",
                undoGroup: true,
              },
            }),
          );
          return;
        }
        if (pollIndex === 4) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-eval-err-3",
                kind: "eval",
                code: "__TRIGGER_EVAL_SCRIPT_ERROR__",
                label: "Broken",
                undoGroup: true,
              },
            }),
          );
          return;
        }
        if (pollIndex === 5) {
          // Simulate OpenSky restart with rotated token & updated discovery file
          activeToken = crypto.randomBytes(32).toString("hex");
          fs.writeFileSync(
            discoveryFile,
            JSON.stringify({
              host: "127.0.0.1",
              port: server.address().port,
              token: activeToken,
            }),
          );
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "session rotated" }));
          return;
        }
        if (pollIndex === 6) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-after-reconnect-4",
                kind: "eval",
                code: "return 'reconnected';",
                label: "After reconnect",
                undoGroup: false,
              },
            }),
          );
          return;
        }
        // Hold subsequent poll briefly until stop() aborts it
        const holdTimer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(204);
            res.end();
          }
        }, 5000);
        req.on("close", () => clearTimeout(holdTimer));
        return;
      }

      if (req.method === "POST" && req.url === "/v1/result") {
        postedResults.push(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        if (postedResults.length === 4) resolveAllDone();
        return;
      }

      if (req.method === "POST" && req.url === "/v1/unregister") {
        unregisteredIds.push(body.clientId);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  fs.writeFileSync(
    discoveryFile,
    JSON.stringify({
      host: "127.0.0.1",
      port: server.address().port,
      token: activeToken,
    }),
  );

  // Back the mock __adobe_cep__ with our real AE VM sandbox!
  const { sandbox } = makeAeMockSandbox();
  const evalCalls = [];
  const mockCep = {
    getHostEnvironment: () =>
      JSON.stringify({ appName: "AEFT", appVersion: "24.6.0" }),
    getSystemPath: () =>
      "C:\\Program Files\\Adobe\\CEP\\com.opensky.adobe.bridge",
    getExtensionId: () => "com.opensky.adobe.bridge.panel",
    evalScript(script, cb) {
      evalCalls.push(script);
      if (script.startsWith("$.evalFile(")) {
        // Verify host script path was properly backslash-escaped
        assert.match(script, /host\\\\aeft\.jsx"\)$/);
        cb("undefined");
        return;
      }
      if (script.includes("__TRIGGER_EVAL_SCRIPT_ERROR__")) {
        cb("EvalScript error.");
        return;
      }
      const out = vm.runInContext(script, sandbox);
      cb(String(out));
    },
  };

  const client = panel.createBridgeClient({
    csInterface: new CSInterface(mockCep),
    discoveryPath: discoveryFile,
    backoffBaseMs: 25,
    backoffMaxMs: 60,
    document: null,
    window: null,
  });

  client.start();
  await allDone;
  await client.stop();

  // Zero Origin header ever sent
  assert.deepEqual(seenOrigins, []);

  // Registered initially and again after 401 token rotation
  assert.equal(registerPayloads.length, 2);
  assert.deepEqual(registerPayloads[0], {
    host: "AEFT",
    hostVersion: "24.6.0",
    mode: "panel",
    extensionVersion: "1.0.0",
  });

  // All 4 job results received accurately
  assert.equal(postedResults.length, 4);

  const r1 = postedResults[0];
  assert.equal(r1.jobId, "job-inspect-1");
  assert.equal(r1.ok, true);
  assert.equal(r1.result.host, "AEFT");
  assert.equal(r1.result.activeComp.name, "Main Comp");
  assert.equal(typeof r1.durationMs, "number");

  const r2 = postedResults[1];
  assert.equal(r2.jobId, "job-eval-2");
  assert.equal(r2.ok, true);
  assert.equal(r2.result, 42);

  const r3 = postedResults[2];
  assert.equal(r3.jobId, "job-eval-err-3");
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "EvalScript error.");

  const r4 = postedResults[3];
  assert.equal(r4.jobId, "job-after-reconnect-4");
  assert.equal(r4.ok, true);
  assert.equal(r4.result, "reconnected");
  assert.equal(r4.clientId, "client-2");

  // Unregistered cleanly on stop()
  assert.deepEqual(unregisteredIds, ["client-2"]);
  assert.ok(evalCalls.some((c) => c.startsWith("$.evalFile(")));
});

test("panel.js headless mode loads ppro.jsx, dispatches Persistent event, and registers mode=headless", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-cep-ppro-"));
  const discoveryFile = path.join(tmpDir, "adobe-bridge.json");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const token = crypto.randomBytes(32).toString("hex");
  const registered = [];
  let onRegistered;
  const registeredPromise = new Promise((resolve) => {
    onRegistered = resolve;
  });

  const server = http.createServer((req, res) => {
    assert.equal(req.headers.origin, undefined);
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString())
        : null;
      if (req.method === "POST" && req.url === "/v1/register") {
        registered.push(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ clientId: "ppro-headless-1" }));
        onRegistered();
        return;
      }
      if (req.method === "POST" && req.url === "/v1/unregister") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(204);
          res.end();
        }
      }, 5000);
      req.on("close", () => clearTimeout(timer));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  fs.writeFileSync(
    discoveryFile,
    JSON.stringify({
      host: "127.0.0.1",
      port: server.address().port,
      token,
    }),
  );

  const dispatchedEvents = [];
  const evalScripts = [];
  const mockCep = {
    getHostEnvironment: () =>
      JSON.stringify({ appName: "PPRO", appVersion: "25.1.0" }),
    getSystemPath: () =>
      "/Library/Application Support/Adobe/CEP/extensions/com.opensky.adobe.bridge",
    getExtensionId: () => "com.opensky.adobe.bridge.headless",
    dispatchEvent: (evt) => dispatchedEvents.push(evt),
    evalScript(script, cb) {
      evalScripts.push(script);
      if (script === "__openskyPing()") cb("pong");
      else cb("undefined");
    },
  };

  const client = panel.createBridgeClient({
    csInterface: new CSInterface(mockCep),
    discoveryPath: discoveryFile,
    backoffBaseMs: 25,
    backoffMaxMs: 50,
    document: null,
    window: null,
  });

  client.start();
  await registeredPromise;
  await client.stop();

  assert.equal(dispatchedEvents.length, 1);
  assert.equal(dispatchedEvents[0].type, "com.adobe.csxs.events.Persistent");
  assert.ok(evalScripts.some((s) => s.includes("/host/ppro.jsx")));
  assert.deepEqual(registered, [
    {
      host: "PPRO",
      hostVersion: "25.1.0",
      mode: "headless",
      extensionVersion: "1.0.0",
    },
  ]);
});

test("panel.js visible UI updates via textContent only, applies design tokens, and never exposes Bearer token", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-cep-ui-"));
  const discoveryFile = path.join(tmpDir, "adobe-bridge.json");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const secretToken = crypto.randomBytes(32).toString("hex");
  let onRegistered;
  const registeredPromise = new Promise((resolve) => {
    onRegistered = resolve;
  });

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/register") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ clientId: "ui-panel-1" }));
      onRegistered();
      return;
    }
    if (req.method === "POST" && req.url === "/v1/unregister") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(204);
        res.end();
      }
    }, 5000);
    req.on("close", () => clearTimeout(timer));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  fs.writeFileSync(
    discoveryFile,
    JSON.stringify({
      host: "127.0.0.1",
      port: server.address().port,
      token: secretToken,
    }),
  );

  const elements = {};
  const ids = [
    "host-badge",
    "status-dot",
    "status-title",
    "status-detail",
    "endpoint-value",
    "host-script-value",
    "jobs-count-value",
    "last-task-value",
    "ping-btn",
    "reconnect-btn",
  ];
  for (const id of ids) {
    const handlers = {};
    elements[id] = {
      textContent: "",
      className: "",
      disabled: false,
      addEventListener(evt, fn) {
        handlers[evt] = fn;
      },
      click() {
        return handlers.click ? handlers.click() : undefined;
      },
    };
  }
  const styleProps = new Map();
  const mockDoc = {
    documentElement: {
      style: {
        getPropertyValue: (k) => styleProps.get(k) || "",
        setProperty: (k, v) => styleProps.set(k, v),
      },
    },
    body: { classList: { add() {} } },
    getElementById: (id) => elements[id] || null,
  };

  const mockCep = {
    getHostEnvironment: () =>
      JSON.stringify({ appName: "AEFT", appVersion: "24.6.0" }),
    getSystemPath: () => "C:\\Ext\\com.opensky.adobe.bridge",
    getExtensionId: () => "com.opensky.adobe.bridge.panel",
    evalScript(script, cb) {
      if (script === "__openskyPing()") cb("pong");
      else cb("undefined");
    },
  };

  const client = panel.createBridgeClient({
    csInterface: new CSInterface(mockCep),
    discoveryPath: discoveryFile,
    platform: "win32",
    backoffBaseMs: 25,
    backoffMaxMs: 50,
    document: mockDoc,
    window: null,
  });

  client.start();
  await registeredPromise;
  // Wait a microtask tick for Connected UI update after register() resolves
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(styleProps.get("--color-text"), "#ffffff");
  assert.equal(styleProps.get("--radius-card"), "8px"); // win32 radius token
  assert.equal(elements["host-badge"].textContent, "After Effects 24.6.0");
  assert.equal(elements["status-title"].textContent, "Connected");
  assert.equal(elements["status-dot"].className, "st ok");
  assert.equal(
    elements["endpoint-value"].textContent,
    `127.0.0.1:${server.address().port}`,
  );
  assert.equal(elements["host-script-value"].textContent, "Ready");

  // Trigger Check host button
  await elements["ping-btn"].click();
  assert.equal(elements["last-task-value"].textContent, "Host responded");

  // Ensure Bearer token NEVER appears in any element text
  for (const id of ids) {
    assert.ok(
      !elements[id].textContent.includes(secretToken),
      `Element #${id} must never contain Bearer token`,
    );
  }

  await client.stop();
});

test("panel.js H6: HTTP 410 / expired result preserves clientId and continues polling without reconnect or backoff", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-cep-h6-"));
  const discoveryFile = path.join(tmpDir, "adobe-bridge.json");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const token = crypto.randomBytes(32).toString("hex");
  let registerCount = 0;
  let pollCount = 0;
  let expiredSentAt = 0;
  let nextPollReceivedAt = 0;
  const pollClientIds = [];
  const postedResults = [];

  let resolveDone;
  const donePromise = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const server = http.createServer((req, res) => {
    assert.equal(req.headers.origin, undefined);
    assert.equal(req.headers.authorization, `Bearer ${token}`);

    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : null;

      if (req.method === "POST" && req.url === "/v1/register") {
        registerCount += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ clientId: `steady-client-${registerCount}` }));
        return;
      }

      if (req.method === "GET" && req.url.startsWith("/v1/poll?")) {
        pollCount += 1;
        const parsedUrl = new URL(req.url, "http://127.0.0.1");
        pollClientIds.push(parsedUrl.searchParams.get("clientId"));

        if (pollCount === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-expired-1",
                kind: "eval",
                code: "return 'late';",
                label: "Late task",
                undoGroup: false,
              },
            }),
          );
          return;
        }
        if (pollCount === 2) {
          nextPollReceivedAt = Date.now();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-expired-flag-2",
                kind: "eval",
                code: "return 'late-flag';",
                label: "Late flag task",
                undoGroup: false,
              },
            }),
          );
          return;
        }
        if (pollCount === 3) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              job: {
                id: "job-after-410-3",
                kind: "eval",
                code: "return 'still-connected';",
                label: "Next task",
                undoGroup: false,
              },
            }),
          );
          return;
        }
        const holdTimer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(204);
            res.end();
          }
        }, 5000);
        req.on("close", () => clearTimeout(holdTimer));
        return;
      }

      if (req.method === "POST" && req.url === "/v1/result") {
        postedResults.push(body);
        if (body.jobId === "job-expired-1") {
          expiredSentAt = Date.now();
          res.writeHead(410, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, expired: true }));
          return;
        }
        if (body.jobId === "job-expired-flag-2") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, expired: true }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        if (body.jobId === "job-after-410-3") resolveDone();
        return;
      }

      if (req.method === "POST" && req.url === "/v1/unregister") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  fs.writeFileSync(
    discoveryFile,
    JSON.stringify({
      host: "127.0.0.1",
      port: server.address().port,
      token,
    }),
  );

  const { sandbox } = makeAeMockSandbox();
  const mockCep = {
    getHostEnvironment: () =>
      JSON.stringify({ appName: "AEFT", appVersion: "24.6.0" }),
    getSystemPath: () => "C:\\Ext\\com.opensky.adobe.bridge",
    getExtensionId: () => "com.opensky.adobe.bridge.panel",
    evalScript(script, cb) {
      if (script.startsWith("$.evalFile(")) {
        cb("undefined");
        return;
      }
      cb(String(vm.runInContext(script, sandbox)));
    },
  };

  // Large backoffBaseMs (2000ms) ensures any unintended backoff would be detected.
  const client = panel.createBridgeClient({
    csInterface: new CSInterface(mockCep),
    discoveryPath: discoveryFile,
    backoffBaseMs: 2000,
    backoffMaxMs: 5000,
    document: null,
    window: null,
  });

  client.start();
  await donePromise;
  const stateBeforeStop = client.getState();
  await client.stop();

  assert.equal(registerCount, 1, "Must not re-register after HTTP 410");
  assert.equal(stateBeforeStop.clientId, "steady-client-1");
  assert.deepEqual(pollClientIds.slice(0, 3), [
    "steady-client-1",
    "steady-client-1",
    "steady-client-1",
  ]);
  assert.equal(postedResults.length, 3);
  assert.equal(postedResults[0].jobId, "job-expired-1");
  assert.equal(postedResults[0].clientId, "steady-client-1");
  assert.equal(postedResults[1].jobId, "job-expired-flag-2");
  assert.equal(postedResults[1].clientId, "steady-client-1");
  assert.equal(postedResults[2].jobId, "job-after-410-3");
  assert.equal(postedResults[2].clientId, "steady-client-1");
  assert.equal(postedResults[2].ok, true);
  assert.equal(postedResults[2].result, "still-connected");
  assert.ok(
    nextPollReceivedAt - expiredSentAt < 1000,
    `Expected immediate repoll after 410 without backoff, got ${nextPollReceivedAt - expiredSentAt}ms`,
  );
});
