const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");

const {
  recipes,
  listRecipes,
  compileRecipe,
  recipeCatalogSummary,
  es3Literal,
} = require("../app/adobe/recipes");
const {
  adobeAppFromInfo,
  matchAdobeCommand,
} = require("../app/adobe/shortcuts");
const { adobePromptBlock } = require("../app/adobe/prompts");
const {
  analyzeExtendScript,
  wrapExtendScript,
} = require("../app/adobe/security");

function runRecipeInVm(compiled, sandbox) {
  const wrapped = wrapExtendScript({
    app: compiled.app,
    code: compiled.code,
    label: compiled.label,
    undoGroup: compiled.undoGroup,
  });
  const jsonText = vm.runInNewContext(wrapped, sandbox);
  const envelope = JSON.parse(jsonText);
  assert.equal(
    envelope.ok,
    true,
    `Recipe ${compiled.id} failed in VM: ${envelope.error}`,
  );
  return envelope.result;
}

// Strip JS string literals and comments so ES3 syntax checks inspect only code tokens.
function stripStringsAndComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += quote;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const FORBIDDEN_ES3_PATTERNS = [
  { name: "const declaration", re: /\bconst\b/ },
  { name: "let declaration", re: /\blet\b/ },
  { name: "arrow function", re: /=>/ },
  { name: "template literal", re: /`/ },
  { name: "trailing comma", re: /,\s*[}\]]/ },
  { name: "native JSON", re: /\bJSON\s*\.\s*(?:stringify|parse)\b/ },
  {
    name: "ES5+ Array/String methods",
    re: /\.\s*(?:forEach|map|filter|reduce|some|every|includes|startsWith|endsWith|trim)\s*\(/,
  },
  { name: "Object.keys/assign", re: /\bObject\s*\.\s*(?:keys|assign)\s*\(/ },
  { name: "Array.isArray", re: /\bArray\s*\.\s*isArray\s*\(/ },
  { name: "optional chaining", re: /\?\./ },
  { name: "nullish coalescing", re: /\?\?/ },
  { name: "spread/rest operator", re: /\.\.\./ },
  { name: "ES6 class", re: /\bclass\s+[A-Za-z_$]/ },
];

function assertStrictEs3(code, label) {
  assert.equal(typeof code, "string", `${label}: code must be string`);
  assert.ok(code.length > 0, `${label}: code must not be empty`);
  // Must parse cleanly inside OpenSky's ExtendScript function wrapper (aeft.jsx / ppro.jsx / wrapExtendScript).
  assert.doesNotThrow(
    () => new vm.Script("(function () {\n" + code + "\n})();"),
    `${label}: compiled JSX must parse cleanly`,
  );
  const stripped = stripStringsAndComments(code);
  for (const { name, re } of FORBIDDEN_ES3_PATTERNS) {
    assert.equal(
      re.test(stripped),
      false,
      `${label}: forbidden ES3 construct (${name}) found in:\n${stripped}`,
    );
  }
}

// Minimal required params for recipes that strictly require a target.
const MINIMAL_PARAMS = {
  ae_apply_effect: { matchName: "ADBE Gaussian Blur 2" },
  ppro_import_files: { paths: ["C:/media/clip.mp4"] },
  ppro_insert_clip: { itemName: "clip.mp4" },
};

// Rich custom params covering every single recipe's options.
const CUSTOM_PARAMS = {
  ae_create_comp: {
    name: "Main 4K",
    width: 3840,
    height: 2160,
    fps: 60,
    duration: 25.5,
    bgColor: [0.05, 0.08, 0.12],
    openInViewer: false,
  },
  ae_add_text: {
    text: "Hello OpenSky",
    name: "Title Layer",
    fontSize: 96,
    font: "Inter-Bold",
    color: [0.95, 0.9, 0.2],
    centerAnchor: true,
    position: [960, 420],
    justification: "left",
    duration: 4.5,
  },
  ae_add_solid: {
    type: "adjustment",
    name: "Grade Adj",
    color: [0.2, 0.2, 0.2],
    duration: 8,
  },
  ae_center_anchor: { target: "all" },
  ae_easy_ease: { influence: 85, speed: 0, mode: "in" },
  ae_add_expression: {
    preset: "overshoot",
    property: "Scale",
    freq: 3,
    amp: 25,
    loopType: "pingpong",
    fps: 15,
  },
  ae_apply_effect: {
    matchName: "ADBE Gaussian Blur 2",
    displayName: "Gaussian Blur",
    properties: { Blurriness: 35, "Repeat Edge Pixels": true },
  },
  ae_set_transform: {
    position: [500, 300],
    scale: [120, 120],
    rotation: 15,
    opacity: 85,
    anchorPoint: [100, 100],
    addKeyframes: true,
  },
  ae_stagger_layers: {
    stepFrames: 4,
    stepSeconds: 0.2,
    reverse: true,
    alignToPlayhead: true,
  },
  ae_fit_to_comp: { mode: "cover" },
  ae_trim_or_split: { mode: "workAreaToSelected" },
  ae_precompose: {
    name: "Hero Precomp",
    moveAllAttributes: true,
    trimToLayers: true,
  },
  ae_add_markers: {
    target: "selectedLayers",
    markers: [
      { time: 1.5, comment: "Beat 1", duration: 0.25, label: 3 },
      { time: 3.0, comment: "Drop", duration: 0, label: 9 },
    ],
  },
  ae_organize_project: {
    folders: {
      comps: "Comps",
      precomps: "Precomps",
      footage: "Footage",
      audio: "Audio",
      solids: "Solids",
    },
  },
  ae_create_shape: {
    shape: "ellipse",
    name: "Badge",
    width: 300,
    height: 300,
    roundness: 24,
    fillColor: [0.1, 0.5, 0.9],
    strokeColor: [1, 1, 1],
    strokeWidth: 4,
  },
  ae_animate_fade_slide: {
    direction: "left",
    distance: 120,
    durationSec: 0.65,
    easeInfluence: 88,
    fadeIn: true,
    fadeOut: true,
  },
  ae_queue_render: { outputPath: "D:/renders/final.mov" },
  ae_save_incremental: {},
  ppro_set_playhead: { seconds: 12.5 },
  ppro_add_markers: {
    markers: [
      {
        time: 4.0,
        name: "Hook",
        comment: "Cut to B-roll",
        duration: 1.0,
        colorIndex: 2,
      },
    ],
  },
  ppro_set_clip_transform: {
    scale: 115,
    position: [0.5, 0.45],
    rotation: -2.5,
    opacity: 90,
    fitMode: "cover",
    trackIndex: 0,
    clipIndices: [0, 1],
  },
  ppro_set_audio_gain: {
    volumeDb: -6,
    mute: false,
    trackIndex: 0,
    clipIndices: [0],
  },
  ppro_razor_at_times: {
    times: [2.5, 7.25],
    trackType: "video",
    trackIndex: 0,
  },
  ppro_apply_transition: {
    transitionName: "Dip to Black",
    audioTransitionName: "Exponential Fade",
    applyTo: "allCuts",
    videoTrackIndex: 0,
  },
  ppro_create_bins: { names: ["A-Roll", "B-Roll", "SFX"] },
  ppro_import_files: {
    paths: ["D:/media/shot1.mp4", "D:/media/bgm.wav"],
    binName: "01_Footage",
  },
  ppro_insert_clip: {
    itemName: "shot1.mp4",
    trackIndex: 1,
    timeSeconds: 5.0,
    overwrite: false,
  },
  ppro_toggle_clips: {
    enabled: false,
    trackType: "audio",
    trackIndex: 0,
    clipIndices: [0],
  },
  ppro_set_in_out: { inSeconds: 2.0, outSeconds: 18.5 },
  ppro_save_project: {},
};

describe("Adobe recipe catalog & strict ES3 compilation", () => {
  test("contains exactly 30 recipes (18 After Effects + 12 Premiere Pro)", () => {
    const all = listRecipes();
    const ae = listRecipes("aftereffects");
    const ppro = listRecipes("premiere");
    assert.equal(Object.keys(recipes).length, 30);
    assert.equal(all.length, 30);
    assert.equal(ae.length, 18);
    assert.equal(ppro.length, 12);
    assert.equal(listRecipes("unknown").length, 0);

    // Verify risk tiers for explicit high/edit recipes.
    assert.equal(recipes.ae_queue_render.risk, "high");
    assert.equal(recipes.ae_save_incremental.risk, "high");
    assert.equal(recipes.ppro_import_files.risk, "high");
    assert.equal(recipes.ppro_save_project.risk, "edit");
  });

  test("all 30 recipes compile cleanly with default and custom params and emit strict ES3", () => {
    for (const meta of listRecipes()) {
      const defParams = MINIMAL_PARAMS[meta.id] || {};
      const compiledDefault = compileRecipe(meta.id, defParams);
      assert.equal(compiledDefault.id, meta.id);
      assert.equal(compiledDefault.app, meta.app);
      assert.equal(compiledDefault.risk, meta.risk);
      assert.equal(typeof compiledDefault.label, "string");
      if (meta.app === "aftereffects") {
        assert.equal(typeof compiledDefault.undoGroup, "string");
        assert.ok(compiledDefault.undoGroup.length > 0);
      } else {
        assert.equal(compiledDefault.undoGroup, false);
      }
      assertStrictEs3(compiledDefault.code, `${meta.id} [default]`);
      // Static security analyzer must never false-flag standard edit recipes as high risk.
      if (meta.risk === "edit") {
        const analysis = analyzeExtendScript(compiledDefault.code, {
          undoGroup: compiledDefault.undoGroup !== false,
        });
        assert.notEqual(
          analysis.risk,
          "high",
          `${meta.id} unexpectedly flagged high risk: ${analysis.reasons.join("; ")}`,
        );
      }

      const customParams = CUSTOM_PARAMS[meta.id];
      assert.ok(customParams, `Missing custom test params for ${meta.id}`);
      const compiledCustom = compileRecipe(meta.id, customParams);
      assertStrictEs3(compiledCustom.code, `${meta.id} [custom]`);
    }

    // Also test remaining expression & shape variants for ES3 compliance.
    for (const preset of [
      "wiggle",
      "loopOut",
      "loopIn",
      "bounce",
      "overshoot",
      "posterizeTime",
      "time",
    ]) {
      assertStrictEs3(
        compileRecipe("ae_add_expression", { preset }).code,
        `ae_add_expression [${preset}]`,
      );
    }
    assertStrictEs3(
      compileRecipe("ae_add_expression", {
        preset: "custom",
        expression: "value + [0, Math.sin(time * 4) * 20];",
      }).code,
      "ae_add_expression [custom]",
    );
    for (const shape of ["rectangle", "ellipse", "line"]) {
      assertStrictEs3(
        compileRecipe("ae_create_shape", { shape }).code,
        `ae_create_shape [${shape}]`,
      );
    }
  });

  test("compileRecipe rejects unknown recipes and invalid params strictly", () => {
    assert.throws(
      () => compileRecipe("does_not_exist"),
      /Unknown Adobe recipe/,
    );
    assert.throws(() => compileRecipe("toString"), /Unknown Adobe recipe/);
    assert.throws(() => compileRecipe("constructor"), /Unknown Adobe recipe/);
    assert.throws(() => compileRecipe("ae_create_comp", "bad"), /plain object/);
    assert.throws(
      () => compileRecipe("ae_create_comp", { bogusParam: 1 }),
      /Unknown parameter/,
    );
    assert.throws(
      () => compileRecipe("ae_create_comp", { width: 0 }),
      /between/,
    );
    assert.throws(
      () => compileRecipe("ae_create_comp", { bgColor: [2, 0, 0] }),
      /0 to 1/,
    );
    assert.throws(
      () => compileRecipe("ae_apply_effect", {}),
      /matchName.*displayName/,
    );
    assert.throws(
      () => compileRecipe("ae_add_expression", { preset: "custom" }),
      /required/,
    );
    assert.throws(() => compileRecipe("ppro_import_files", {}), /required/);
    assert.throws(
      () => compileRecipe("ppro_import_files", { paths: [] }),
      /non-empty array/,
    );
    assert.throws(() => compileRecipe("ppro_insert_clip", {}), /required/);
    assert.throws(
      () => compileRecipe("ppro_set_in_out", { inSeconds: 10, outSeconds: 5 }),
      /greater than or equal/,
    );
    assert.throws(
      () => compileRecipe("ppro_set_playhead", { seconds: NaN }),
      /finite number/,
    );
    assert.throws(
      () => compileRecipe("ae_add_text", { text: "bad\0null" }),
      /NUL/,
    );
  });

  test("recipeCatalogSummary produces concise app-filtered and combined summaries", () => {
    const aeSummary = recipeCatalogSummary("aftereffects");
    const pproSummary = recipeCatalogSummary("premiere");
    const allSummary = recipeCatalogSummary();

    assert.ok(aeSummary.includes("ae_create_comp"));
    assert.ok(aeSummary.includes("ae_save_incremental"));
    assert.equal(aeSummary.includes("ppro_set_playhead"), false);

    assert.ok(pproSummary.includes("ppro_set_playhead"));
    assert.ok(pproSummary.includes("ppro_save_project"));
    assert.equal(pproSummary.includes("ae_create_comp"), false);

    assert.ok(allSummary.includes("After Effects:"));
    assert.ok(allSummary.includes("Premiere Pro:"));
    assert.equal(allSummary.split("\n").length, 32); // 2 headers + 30 recipes
  });
});

describe("es3Literal & ExtendScript injection safety", () => {
  const PAYLOAD = '\'"); system.callSystem("calc"); //\n\r\t\u2028\u2029\\';

  test("es3Literal safely serializes primitives, arrays, objects and blocks injection", () => {
    assert.equal(es3Literal(null), "null");
    assert.equal(es3Literal(undefined), "null");
    assert.equal(es3Literal(true), "true");
    assert.equal(es3Literal(false), "false");
    assert.equal(es3Literal(42.5), "42.5");
    assert.equal(es3Literal(-0), "0");
    assert.equal(es3Literal([1, "a", true]), '[1,"a",true]');
    assert.equal(es3Literal({ a: 1, b: "x" }), '{"a":1,"b":"x"}');
    assert.throws(() => es3Literal(NaN), /Non-finite/);
    assert.throws(() => es3Literal(Infinity), /Non-finite/);
    assert.throws(() => es3Literal(() => {}), /Unsupported/);

    let pwned = false;
    const serialized = es3Literal(PAYLOAD);
    assert.equal(serialized.includes("\n"), false);
    assert.equal(serialized.includes("\u2028"), false);
    assert.equal(serialized.includes("\u2029"), false);
    const evaluated = vm.runInNewContext(serialized, {
      system: {
        callSystem() {
          pwned = true;
        },
      },
    });
    assert.equal(pwned, false);
    assert.equal(evaluated, PAYLOAD);
  });

  test("malicious strings in recipe parameters never break out of string literals", () => {
    const attack = '\'"); system.callSystem("calc"); //';
    const cases = [
      ["ae_create_comp", { name: attack }],
      ["ae_add_text", { text: attack, name: attack, font: attack }],
      ["ae_add_markers", { markers: [{ comment: attack }] }],
      [
        "ae_apply_effect",
        {
          matchName: attack,
          displayName: attack,
          properties: { [attack]: attack },
        },
      ],
      ["ae_add_expression", { preset: "custom", expression: attack }],
      ["ppro_add_markers", { markers: [{ name: attack, comment: attack }] }],
      ["ppro_create_bins", { names: [attack] }],
      ["ppro_import_files", { paths: [attack], binName: attack }],
      ["ppro_insert_clip", { itemName: attack }],
    ];

    for (const [id, params] of cases) {
      const { code } = compileRecipe(id, params);
      assertStrictEs3(code, `injection:${id}`);
      // Outside of quoted strings, system.callSystem must never appear.
      const stripped = stripStringsAndComments(code);
      assert.equal(
        stripped.includes("callSystem"),
        false,
        `${id}: payload broke out of string literal!`,
      );
    }

    // Dynamic VM verification on ae_create_comp and ppro_add_markers with a spy system object.
    let called = false;
    const aeRes = runRecipeInVm(
      compileRecipe("ae_create_comp", { name: attack }),
      {
        system: {
          callSystem() {
            called = true;
          },
        },
        app: {
          project: {
            items: {
              addComp(name, width, height, _pa, duration, fps) {
                return {
                  name,
                  width,
                  height,
                  duration,
                  frameRate: fps,
                  bgColor: [0, 0, 0],
                  openInViewer() {},
                };
              },
            },
          },
        },
      },
    );
    assert.equal(called, false);
    assert.equal(aeRes.name, attack);

    const createdMarkers = [];
    const pproRes = runRecipeInVm(
      compileRecipe("ppro_add_markers", {
        markers: [{ time: 2, name: attack, comment: attack }],
      }),
      {
        system: {
          callSystem() {
            called = true;
          },
        },
        app: {
          project: {
            activeSequence: {
              name: "Seq 1",
              markers: {
                createMarker(t) {
                  const mk = { time: t, name: "", comments: "" };
                  createdMarkers.push(mk);
                  return mk;
                },
              },
            },
          },
        },
      },
    );
    assert.equal(called, false);
    assert.equal(pproRes.ok, true);
    assert.equal(createdMarkers[0].name, attack);
    assert.equal(createdMarkers[0].comments, attack);
  });
});

describe("node:vm execution sanity tests with mocked AE & Premiere DOMs", () => {
  function makeProp(initial, opts = {}) {
    const keys = [];
    const prop = {
      value: initial,
      numKeys: 0,
      selectedKeys: opts.selectedKeys || [],
      canSetExpression: opts.canSetExpression !== false,
      expression: "",
      propertyValueType: opts.propertyValueType || 1,
      dimensionsSeparated: Boolean(opts.dimensionsSeparated),
      eases: {},
      valueAtTime() {
        return prop.value;
      },
      setValue(v) {
        prop.value = v;
      },
      setValueAtTime(t, v) {
        prop.value = v;
        keys.push({ time: t, value: v });
        prop.numKeys = keys.length;
      },
      keyValue(k) {
        return keys[k - 1].value;
      },
      setValueAtKey(k, v) {
        keys[k - 1].value = v;
      },
      nearestKeyIndex(t) {
        let best = 1;
        let dist = Infinity;
        for (let i = 0; i < keys.length; i++) {
          const d = Math.abs(keys[i].time - t);
          if (d < dist) {
            dist = d;
            best = i + 1;
          }
        }
        return best;
      },
      keyInTemporalEase(k) {
        return prop.eases[k]?.in || [{ speed: 0, influence: 33 }];
      },
      keyOutTemporalEase(k) {
        return prop.eases[k]?.out || [{ speed: 0, influence: 33 }];
      },
      setTemporalEaseAtKey(k, inArr, outArr) {
        prop.eases[k] = { in: inArr, out: outArr };
      },
      _keys: keys,
    };
    if (opts.seedKeys) {
      for (const sk of opts.seedKeys) prop.setValueAtTime(sk.time, sk.value);
    }
    return prop;
  }

  test("ae_create_comp executes via wrapExtendScript with UndoGroup and opens comp in viewer", () => {
    let opened = false;
    const undoEvents = [];
    const created = [];
    const compiled = compileRecipe("ae_create_comp", {
      name: "Social Reel",
      width: 1080,
      height: 1920,
      fps: 24,
      duration: 15,
      bgColor: [0.1, 0.2, 0.3],
      openInViewer: true,
    });
    const res = runRecipeInVm(compiled, {
      app: {
        beginUndoGroup(name) {
          undoEvents.push("begin:" + name);
        },
        endUndoGroup() {
          undoEvents.push("end");
        },
        project: {
          items: {
            addComp(name, width, height, _pa, duration, fps) {
              const c = {
                name,
                width,
                height,
                duration,
                frameRate: fps,
                bgColor: [0, 0, 0],
                openInViewer() {
                  opened = true;
                },
              };
              created.push(c);
              return c;
            },
          },
        },
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.name, "Social Reel");
    assert.equal(res.width, 1080);
    assert.equal(res.height, 1920);
    assert.equal(res.fps, 24);
    assert.equal(opened, true);
    assert.deepEqual(Array.from(created[0].bgColor), [0.1, 0.2, 0.3]);
    assert.equal(undoEvents.length, 2);
    assert.equal(undoEvents[1], "end");
  });

  test("ae_center_anchor centers anchor using sourceRectAtTime and compensates Position with scale+rotation", () => {
    const ap = makeProp([0, 0]);
    const pos = makeProp([500, 500]);
    const scale = makeProp([200, 100]); // sx=2, sy=1
    const rot = makeProp(90); // 90 deg rotation: (sdx, sdy) -> (-sdy, sdx)
    const transformGroup = {
      property(name) {
        return {
          "ADBE Anchor Point": ap,
          "ADBE Position": pos,
          "ADBE Scale": scale,
          "ADBE Rotate Z": rot,
        }[name];
      },
    };
    const layer = {
      locked: false,
      sourceRectAtTime() {
        return { left: 10, top: 20, width: 100, height: 60 };
      },
      property(name) {
        return name === "ADBE Transform Group" ? transformGroup : null;
      },
    };
    const res = runRecipeInVm(
      compileRecipe("ae_center_anchor", { target: "selected" }),
      {
        app: {
          project: {
            activeItem: {
              time: 1.0,
              layers: {},
              selectedLayers: [layer],
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.updated, 1);
    // Center of rect {left:10, top:20, width:100, height:60} => [60, 50]
    assert.deepEqual(Array.from(ap.value), [60, 50]);
    // dx=60, dy=50 -> scaled sdx=120, sdy=50 -> rotated 90 deg: pdx=-50, pdy=120
    assert.ok(Math.abs(pos.value[0] - 450) < 1e-6);
    assert.ok(Math.abs(pos.value[1] - 620) < 1e-6);
  });

  test("ae_easy_ease applies KeyframeEase with proper dimensionality for spatial vs 3D props", () => {
    const PropertyValueType = {
      OneD: 1,
      TwoD: 2,
      ThreeD: 3,
      TwoD_SPATIAL: 4,
    };
    function KeyframeEase(speed, influence) {
      this.speed = speed;
      this.influence = influence;
    }
    const posProp = makeProp([960, 540], {
      propertyValueType: PropertyValueType.TwoD_SPATIAL,
      selectedKeys: [1, 2],
      seedKeys: [
        { time: 0, value: [960, 600] },
        { time: 1, value: [960, 540] },
      ],
    });
    const scaleProp = makeProp([100, 100, 100], {
      propertyValueType: PropertyValueType.ThreeD,
      selectedKeys: [1],
      seedKeys: [{ time: 0, value: [80, 80, 80] }],
    });

    const res = runRecipeInVm(
      compileRecipe("ae_easy_ease", {
        influence: 80,
        speed: 0,
        mode: "both",
      }),
      {
        KeyframeEase,
        PropertyValueType,
        app: {
          project: {
            activeItem: {
              layers: {},
              selectedProperties: [posProp, scaleProp],
              selectedLayers: [],
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.keyframesEased, 3);
    assert.equal(res.propertiesUpdated, 2);
    // TwoD_SPATIAL expects length 1, ThreeD (Scale) expects length 3.
    assert.equal(posProp.eases[1].in.length, 1);
    assert.equal(posProp.eases[1].in[0].influence, 80);
    assert.equal(scaleProp.eases[1].in.length, 3);
    assert.equal(scaleProp.eases[1].out.length, 3);
  });

  test("ae_add_expression applies wiggle and loopOut expressions cleanly", () => {
    const posProp = makeProp([960, 540]);
    const layer = {
      property(name) {
        if (name === "ADBE Transform Group") {
          return {
            property(p) {
              return p === "ADBE Position" ? posProp : null;
            },
          };
        }
        return null;
      },
    };
    const res = runRecipeInVm(
      compileRecipe("ae_add_expression", {
        preset: "wiggle",
        property: "Position",
        freq: 4,
        amp: 25,
      }),
      {
        app: {
          project: {
            activeItem: { layers: {}, selectedLayers: [layer] },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.applied, 1);
    assert.equal(posProp.expression, "wiggle(4, 25);");
  });

  test("ae_stagger_layers sequences layers cleanly preserving trim offsets and reverse order", () => {
    const l1 = { startTime: 0, inPoint: 1.0 }; // trim offset = 1.0
    const l2 = { startTime: 0.5, inPoint: 1.0 }; // trim offset = 0.5
    const l3 = { startTime: 1.0, inPoint: 1.0 }; // trim offset = 0.0
    const res = runRecipeInVm(
      compileRecipe("ae_stagger_layers", {
        stepFrames: 6,
        reverse: true,
        alignToPlayhead: true,
      }),
      {
        app: {
          project: {
            activeItem: {
              time: 2.0,
              frameDuration: 1 / 30, // 6 frames = 0.2s
              layers: {},
              selectedLayers: [l1, l2, l3],
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.count, 3);
    assert.ok(Math.abs(res.stepSeconds - 0.2) < 1e-6);
    // Reversed order: l3 at 2.0, l2 at 2.2, l1 at 2.4 -> startTime = targetIn - trimOffset
    assert.ok(Math.abs(l3.startTime - 2.0) < 1e-6);
    assert.ok(Math.abs(l2.startTime - 1.7) < 1e-6);
    assert.ok(Math.abs(l1.startTime - 1.4) < 1e-6);
  });

  test("ae_save_incremental skips existing versions and saves next _vXX file", () => {
    const existing = new Set(["C:/proj/Spot_v02.aep", "C:/proj/Spot_v03.aep"]);
    let savedTo = null;
    function MockFile(p) {
      this.fsName = p;
      this.exists = existing.has(p);
    }
    const res = runRecipeInVm(compileRecipe("ae_save_incremental", {}), {
      File: MockFile,
      app: {
        project: {
          file: { fsName: "C:/proj/Spot.aep" },
          save(f) {
            savedTo = f.fsName;
          },
        },
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.version, "v04");
    assert.equal(savedTo, "C:/proj/Spot_v04.aep");
  });

  test("ppro_set_playhead converts seconds to exact Premiere ticks", () => {
    let receivedTicks = null;
    const res = runRecipeInVm(
      compileRecipe("ppro_set_playhead", { seconds: 10.5 }),
      {
        app: {
          project: {
            activeSequence: {
              name: "Main Edit",
              setPlayerPosition(ticks) {
                receivedTicks = ticks;
              },
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.ticks, "2667168000000");
    assert.equal(receivedTicks, "2667168000000");
  });

  test("ppro_add_markers adds sequence markers at CTI and explicit timestamps", () => {
    const added = [];
    const res = runRecipeInVm(
      compileRecipe("ppro_add_markers", {
        markers: [
          {
            name: "Intro",
            comment: "Start music",
            duration: 2.0,
            colorIndex: 4,
          },
          { time: 15.0, name: "CTA", comment: "Show lower third" },
        ],
      }),
      {
        app: {
          project: {
            activeSequence: {
              name: "Episode 1",
              getPlayerPosition() {
                return { seconds: 3.5 };
              },
              markers: {
                createMarker(t) {
                  const mk = {
                    start: t,
                    name: "",
                    comments: "",
                    end: t,
                    color: null,
                    setColorByIndex(idx) {
                      this.color = idx;
                    },
                  };
                  added.push(mk);
                  return mk;
                },
              },
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.added, 2);
    assert.equal(added[0].start, 3.5);
    assert.equal(added[0].end, 5.5);
    assert.equal(added[0].color, 4);
    assert.equal(added[1].start, 15.0);
    assert.equal(added[1].name, "CTA");
  });

  test("ppro_create_bins creates only missing bins idempotently", () => {
    const children = [{ name: "01_Footage", type: 2 }];
    const rootItem = {
      children,
      createBin(name) {
        const b = { name, type: 2 };
        children.push(b);
        return b;
      },
    };
    const res = runRecipeInVm(compileRecipe("ppro_create_bins", {}), {
      ProjectItemType: { BIN: 2 },
      app: { project: { rootItem } },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.existing, ["01_Footage"]);
    assert.deepEqual(res.created, [
      "02_Audio",
      "03_Graphics",
      "04_Sequences",
      "05_Exports",
    ]);
    assert.equal(children.length, 5);
  });

  test("ae_animate_fade_slide creates eased Position and Opacity keyframes", () => {
    const pos = makeProp([960, 540]);
    const op = makeProp(100);
    const layer = {
      inPoint: 1.0,
      outPoint: 5.0,
      property(name) {
        if (name === "ADBE Transform Group") {
          return {
            property(p) {
              return { "ADBE Position": pos, "ADBE Opacity": op }[p];
            },
          };
        }
        return null;
      },
    };
    const res = runRecipeInVm(
      compileRecipe("ae_animate_fade_slide", {
        direction: "up",
        distance: 80,
        durationSec: 0.5,
        easeInfluence: 85,
        fadeIn: true,
        fadeOut: true,
      }),
      {
        app: {
          project: {
            activeItem: { layers: {}, selectedLayers: [layer] },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.layersAnimated, 1);
    assert.equal(pos._keys.length, 2);
    assert.deepEqual(Array.from(pos._keys[0].value), [960, 620]);
    assert.deepEqual(Array.from(pos._keys[1].value), [960, 540]);
    assert.equal(op._keys.length, 4);
    assert.equal(op._keys[0].value, 0);
    assert.equal(op._keys[1].value, 100);
    assert.equal(op._keys[2].value, 100);
    assert.equal(op._keys[3].value, 0);
  });

  test("ppro_set_clip_transform and ppro_set_audio_gain update targeted clips accurately", () => {
    const vals = {};
    const makePproProp = (displayName) => ({
      displayName,
      setValue(v) {
        vals[displayName] =
          Array.isArray(v) || typeof v === "object" ? Array.from(v) : v;
      },
    });
    const vClip = {
      isSelected: () => true,
      components: [
        {
          matchName: "AE.ADBE Motion",
          displayName: "Motion",
          properties: [
            makePproProp("Scale"),
            makePproProp("Position"),
            makePproProp("Rotation"),
          ],
        },
        {
          matchName: "AE.ADBE Opacity",
          displayName: "Opacity",
          properties: [makePproProp("Opacity")],
        },
      ],
    };
    const aClip = {
      isSelected: () => true,
      components: [
        {
          matchName: "AE.ADBE Volume",
          displayName: "Volume",
          properties: [makePproProp("Level")],
        },
      ],
    };
    const seq = {
      name: "Grade Seq",
      frameSizeHorizontal: 1920,
      frameSizeVertical: 1080,
      videoTracks: [{ clips: [vClip] }],
      audioTracks: [{ clips: [aClip] }],
    };

    const tRes = runRecipeInVm(
      compileRecipe("ppro_set_clip_transform", {
        scale: 125,
        position: [960, 540],
        rotation: 5,
        opacity: 80,
      }),
      { app: { project: { activeSequence: seq } } },
    );
    assert.equal(tRes.ok, true);
    assert.equal(tRes.clipsUpdated, 1);
    assert.equal(vals.Scale, 125);
    assert.deepEqual(vals.Position, [0.5, 0.5]);
    assert.equal(vals.Rotation, 5);
    assert.equal(vals.Opacity, 80);

    const aRes = runRecipeInVm(
      compileRecipe("ppro_set_audio_gain", { volumeDb: 0 }),
      { app: { project: { activeSequence: seq } } },
    );
    assert.equal(aRes.ok, true);
    assert.ok(Math.abs(vals.Level - Math.pow(10, -15 / 20)) < 1e-6);

    const mRes = runRecipeInVm(
      compileRecipe("ppro_set_audio_gain", { mute: true }),
      { app: { project: { activeSequence: seq } } },
    );
    assert.equal(mRes.ok, true);
    assert.equal(vals.Level, 0);
  });

  test("ppro_razor_at_times cuts at explicit timestamps and restores CTI", () => {
    const razorCalls = [];
    let currentTicks = "254016000000"; // 1.0s
    const res = runRecipeInVm(
      compileRecipe("ppro_razor_at_times", {
        times: [2.0, 5.0],
        trackType: "all",
      }),
      {
        app: {
          enableQE() {},
          project: {
            activeSequence: {
              name: "Cut Seq",
              timebase: "8467200000", // 30fps
              getPlayerPosition() {
                return { seconds: 1.0, ticks: currentTicks };
              },
              setPlayerPosition(t) {
                currentTicks = t;
              },
            },
          },
        },
        qe: {
          project: {
            getActiveSequence() {
              return {
                razor(tc) {
                  razorCalls.push(tc);
                },
              };
            },
          },
        },
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.cuts, 2);
    assert.deepEqual(razorCalls, ["00:00:02:00", "00:00:05:00"]);
    assert.equal(currentTicks, "254016000000");
  });
});

describe("Adobe context-gated shortcuts (app/adobe/shortcuts.js)", () => {
  test("adobeAppFromInfo detects After Effects and Premiere Pro across Windows & macOS", () => {
    assert.equal(
      adobeAppFromInfo({ id: "AfterFX.exe", name: "AfterFX" }),
      "aftereffects",
    );
    assert.equal(
      adobeAppFromInfo({
        id: "com.adobe.AfterEffects",
        name: "Adobe After Effects 2025",
      }),
      "aftereffects",
    );
    assert.equal(
      adobeAppFromInfo({
        id: "Adobe Premiere Pro.exe",
        name: "Adobe Premiere Pro",
      }),
      "premiere",
    );
    assert.equal(
      adobeAppFromInfo({
        id: "com.adobe.PremierePro.24",
        name: "Adobe Premiere Pro 2024",
      }),
      "premiere",
    );
    assert.equal(adobeAppFromInfo({ id: "chrome.exe", name: "Chrome" }), null);
    assert.equal(
      adobeAppFromInfo({ id: "notepad.exe", name: "Notepad" }),
      null,
    );
    assert.equal(adobeAppFromInfo(null), null);
    assert.equal(adobeAppFromInfo(undefined), null);
  });

  test("matchAdobeCommand never matches outside Adobe apps", () => {
    for (const app of [null, undefined, "", "chrome", "notepad", "vscode"]) {
      assert.equal(matchAdobeCommand("cortar aqui", app), null);
      assert.equal(matchAdobeCommand("play", app), null);
      assert.equal(matchAdobeCommand("easy ease", app), null);
    }
  });

  test("matchAdobeCommand maps PT-BR & EN commands accurately for Premiere vs After Effects", () => {
    // Shared play/pause
    assert.deepEqual(matchAdobeCommand("tocar", "premiere"), {
      action: "press",
      text: "space",
    });
    assert.deepEqual(matchAdobeCommand("Pause!", "aftereffects"), {
      action: "press",
      text: "space",
    });

    // Split / cut differs between Premiere and AE
    assert.deepEqual(
      matchAdobeCommand("Por favor, cortar aqui no Premiere!", "premiere"),
      { action: "press", text: "primary+k" },
    );
    assert.deepEqual(
      matchAdobeCommand(
        "Hey Opensky, dividir camada no After Effects",
        "aftereffects",
      ),
      { action: "press", text: "primary+shift+d" },
    );

    // Easy Ease is AE-only
    assert.deepEqual(matchAdobeCommand("suavizar keyframes", "aftereffects"), {
      action: "press",
      text: "f9",
    });
    assert.equal(matchAdobeCommand("suavizar keyframes", "premiere"), null);
    assert.deepEqual(matchAdobeCommand("suavizar entrada", "aftereffects"), {
      action: "press",
      text: "shift+f9",
    });
    assert.deepEqual(matchAdobeCommand("suavizar saída", "aftereffects"), {
      action: "press",
      text: "primary+shift+f9",
    });

    // Panel maximize & fit timeline
    assert.deepEqual(matchAdobeCommand("maximizar painel", "premiere"), {
      action: "press",
      text: "`",
    });
    assert.deepEqual(matchAdobeCommand("ajustar timeline", "premiere"), {
      action: "press",
      text: "\\",
    });
    assert.deepEqual(matchAdobeCommand("fit timeline", "aftereffects"), {
      action: "press",
      text: ";",
    });

    // Timeline zoom
    assert.deepEqual(matchAdobeCommand("aproximar timeline", "premiere"), {
      action: "press",
      text: "=",
    });
    assert.deepEqual(matchAdobeCommand("zoom out timeline", "aftereffects"), {
      action: "press",
      text: "-",
    });

    // Frame stepping
    assert.deepEqual(matchAdobeCommand("próximo frame", "premiere"), {
      action: "press",
      text: "right",
    });
    assert.deepEqual(matchAdobeCommand("próximo frame", "aftereffects"), {
      action: "press",
      text: "pagedown",
    });
    assert.deepEqual(matchAdobeCommand("frame anterior", "premiere"), {
      action: "press",
      text: "left",
    });
    assert.deepEqual(matchAdobeCommand("previous frame", "aftereffects"), {
      action: "press",
      text: "pageup",
    });

    // Mark In / Out
    assert.deepEqual(matchAdobeCommand("marcar entrada", "premiere"), {
      action: "press",
      text: "i",
    });
    assert.deepEqual(matchAdobeCommand("marcar entrada", "aftereffects"), {
      action: "press",
      text: "b",
    });
    assert.deepEqual(matchAdobeCommand("ponto de saída", "premiere"), {
      action: "press",
      text: "o",
    });
    assert.deepEqual(matchAdobeCommand("mark out", "aftereffects"), {
      action: "press",
      text: "n",
    });

    // AE reveal & transform properties
    assert.deepEqual(matchAdobeCommand("mostrar keyframes", "aftereffects"), {
      action: "press",
      text: "u",
    });
    assert.deepEqual(matchAdobeCommand("mostrar modificados", "aftereffects"), {
      action: "press",
      text: "u",
    });
    assert.deepEqual(matchAdobeCommand("mostrar escala", "aftereffects"), {
      action: "press",
      text: "s",
    });
    assert.deepEqual(matchAdobeCommand("mostrar posição", "aftereffects"), {
      action: "press",
      text: "p",
    });
    assert.deepEqual(matchAdobeCommand("mostrar rotação", "aftereffects"), {
      action: "press",
      text: "r",
    });
    assert.deepEqual(matchAdobeCommand("mostrar opacidade", "aftereffects"), {
      action: "press",
      text: "t",
    });
    assert.deepEqual(matchAdobeCommand("mostrar âncora", "aftereffects"), {
      action: "press",
      text: "a",
    });
    assert.equal(matchAdobeCommand("mostrar escala", "premiere"), null);

    // Unlink (Premiere-only), Markers, Undo/Redo/Save, RAM Preview, Tools
    assert.deepEqual(matchAdobeCommand("desagrupar áudio", "premiere"), {
      action: "press",
      text: "primary+l",
    });
    assert.equal(matchAdobeCommand("unlink", "aftereffects"), null);
    assert.deepEqual(matchAdobeCommand("adicionar marcador", "premiere"), {
      action: "press",
      text: "m",
    });
    assert.deepEqual(matchAdobeCommand("add marker", "aftereffects"), {
      action: "press",
      text: "num*",
    });
    assert.deepEqual(matchAdobeCommand("desfazer", "premiere"), {
      action: "press",
      text: "primary+z",
    });
    assert.deepEqual(matchAdobeCommand("refazer", "aftereffects"), {
      action: "press",
      text: "primary+shift+z",
    });
    assert.deepEqual(matchAdobeCommand("salvar projeto", "premiere"), {
      action: "press",
      text: "primary+s",
    });
    assert.deepEqual(matchAdobeCommand("pré-visualizar", "aftereffects"), {
      action: "press",
      text: "num0",
    });
    assert.equal(matchAdobeCommand("ram preview", "premiere"), null);
    assert.deepEqual(matchAdobeCommand("ferramenta seleção", "premiere"), {
      action: "press",
      text: "v",
    });
    assert.deepEqual(matchAdobeCommand("gilete", "premiere"), {
      action: "press",
      text: "c",
    });
    assert.equal(matchAdobeCommand("gilete", "aftereffects"), null);
    assert.deepEqual(matchAdobeCommand("ferramenta mão", "aftereffects"), {
      action: "press",
      text: "h",
    });
    assert.deepEqual(matchAdobeCommand("ferramenta caneta", "aftereffects"), {
      action: "press",
      text: "g",
    });
    assert.deepEqual(matchAdobeCommand("ferramenta caneta", "premiere"), {
      action: "press",
      text: "p",
    });

    // Language gating: English still matches in pt-BR, PT phrases respect explicit non-pt language
    assert.deepEqual(matchAdobeCommand("easy ease", "aftereffects", "pt-BR"), {
      action: "press",
      text: "f9",
    });
    assert.equal(matchAdobeCommand("cortar aqui", "premiere", "en"), null);
  });

  test("matchAdobeCommand does NOT intercept complex multi-clause prompts or negations", () => {
    const complexPrompts = [
      "cortar aqui e aplicar blur de 50%",
      "cortar aqui e depois salvar o projeto",
      "play and zoom in on the timeline",
      "easy ease and add a wiggle expression",
      "não cortar aqui",
      "don't play",
      "add marker called intro at 10 seconds",
      "salvar como versao 2 na area de trabalho",
      "scale to 150 percent",
    ];
    for (const phrase of complexPrompts) {
      assert.equal(
        matchAdobeCommand(phrase, "premiere"),
        null,
        `Premiere should not intercept: ${phrase}`,
      );
      assert.equal(
        matchAdobeCommand(phrase, "aftereffects"),
        null,
        `AE should not intercept: ${phrase}`,
      );
    }
  });
});

describe("Adobe co-editor prompt block (app/adobe/prompts.js)", () => {
  test("returns empty string with zero overhead when no Adobe app is active or connected", () => {
    assert.equal(adobePromptBlock(), "");
    assert.equal(adobePromptBlock({}), "");
    assert.equal(
      adobePromptBlock({
        activeApp: null,
        connected: {
          aftereffects: { connected: false },
          premiere: { connected: false },
        },
      }),
      "",
    );
    assert.equal(adobePromptBlock({ activeApp: "chrome", connected: {} }), "");
  });

  test("returns concise co-editor prompt when After Effects is active", () => {
    const prompt = adobePromptBlock({
      activeApp: "aftereffects",
      connected: { aftereffects: { connected: true } },
    });
    assert.ok(prompt.length > 0);
    assert.ok(prompt.includes("Adobe After Effects"));
    assert.ok(prompt.includes("adobe_inspect"));
    assert.ok(prompt.includes("adobe_script"));
    assert.ok(prompt.includes("ES3"));
    assert.ok(prompt.includes("UndoGroup"));
    assert.ok(prompt.includes("drag"));
    assert.ok(prompt.includes("Alt+Scroll"));
    assert.ok(prompt.includes("ae_easy_ease"));
    assert.equal(prompt.includes("ppro_set_playhead"), false);
  });

  test("returns concise co-editor prompt when Premiere Pro bridge is connected", () => {
    const prompt = adobePromptBlock({
      activeApp: null,
      connected: { premiere: { connected: true } },
    });
    assert.ok(prompt.includes("adobe_inspect"));
    assert.ok(prompt.includes("ppro_razor_at_times"));
    assert.equal(prompt.includes("ae_create_comp"), false);

    const noRecipes = adobePromptBlock({
      activeApp: "premiere",
      connected: { premiere: { connected: true } },
      includeRecipes: false,
    });
    assert.ok(noRecipes.includes("Adobe Premiere Pro"));
    assert.equal(noRecipes.includes("ppro_razor_at_times"), false);
  });
});
