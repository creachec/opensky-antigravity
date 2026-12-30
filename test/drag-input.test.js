const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  windowsClick,
  windowsMouseEvent,
  windowsWheelEvent,
  windowsDragPath,
  createDragExecutor,
} = require("../app/input-guard");
const { Pointer } = require("../app/pointer");
const { linux, chord } = require("../app/linux");
const { gnome } = require("../app/gnome");
const { findKey } = require("../app/mac-keys");
const Live = require("../app/realtime");
const { OpenAI, Google } = require("../app/openai");
const { Gemini } = require("../app/gemini");
const { Subscription } = require("../app/codex");
const LocalVision = require("../app/local-vision");

const PRO_KEYS = {
  f1: [122, 112],
  f2: [120, 113],
  f3: [99, 114],
  f4: [118, 115],
  f5: [96, 116],
  f6: [97, 117],
  f7: [98, 118],
  f8: [100, 119],
  f9: [101, 120],
  f10: [109, 121],
  f11: [103, 122],
  f12: [111, 123],
  "`": [50, 192],
  "\\": [42, 220],
  ";": [41, 186],
  "'": [39, 222],
  num0: [82, 96],
  num1: [83, 97],
  num2: [84, 98],
  num3: [85, 99],
  num4: [86, 100],
  num5: [87, 101],
  num6: [88, 102],
  num7: [89, 103],
  num8: [91, 104],
  num9: [92, 105],
  numenter: [76, 13],
  "num+": [69, 107],
  "num-": [78, 109],
  "num*": [67, 106],
  "num/": [75, 111],
};

// Load app/native.js freshly against a mock koffi and platform, restoring the
// real cache and process.platform afterward so tests stay isolated.
function withNative(platform, koffiExports, run) {
  const nativeId = require.resolve("../app/native");
  const koffiId = require.resolve("koffi");
  const savedNative = require.cache[nativeId];
  const savedKoffi = require.cache[koffiId];
  const savedPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  delete require.cache[nativeId];
  require.cache[koffiId] = {
    id: koffiId,
    filename: koffiId,
    loaded: true,
    exports: koffiExports,
  };
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
  let driver;
  try {
    driver = require("../app/native");
  } catch (error) {
    restore();
    throw error;
  }
  function restore() {
    delete require.cache[nativeId];
    if (savedNative) require.cache[nativeId] = savedNative;
    if (savedKoffi) require.cache[koffiId] = savedKoffi;
    else delete require.cache[koffiId];
    Object.defineProperty(process, "platform", savedPlatform);
  }
  const done = run(driver);
  if (done && typeof done.finally === "function") return done.finally(restore);
  restore();
  return done;
}

function makeWindowsHarness() {
  const sent = [];
  const wheels = [];
  const state = {
    area: [-1920, 0, 4480, 1440],
    swapped: 0,
    front: 11,
    below: () => 11,
    sendReturn: null,
    clicksPolled: 0,
    downVks: new Set(),
    trackKeyboardState: false,
  };
  const modVariants = {
    16: [16, 0xa0],
    17: [17, 0xa2],
    18: [18, 0xa4],
    91: [91],
  };
  const normal = 0x2000;
  const admin = 0x3000;
  const owners = { 11: 501, 12: 502 };
  const levels = { [process.pid]: normal, 501: normal, 502: admin };
  const calls = {
    GetForegroundWindow: () => state.front,
    WindowFromPoint: (packed) => {
      const x = Number(BigInt.asIntN(32, packed));
      const y = Number(packed >> 32n);
      return state.below({ x, y });
    },
    GetWindowThreadProcessId(window, out) {
      out?.writeUInt32LE(owners[window] ?? 0);
      return owners[window] ? 1 : 0;
    },
    GetSystemMetrics: (index) =>
      index === 23 ? state.swapped : state.area[index - 76],
    SetCursorPos: () => 1,
    GetCursorPos(out) {
      out.writeInt32LE(100, 0);
      out.writeInt32LE(200, 4);
      return 1;
    },
    SendInput(count, input) {
      const copy = Buffer.from(input);
      sent.push(copy);
      const accepted =
        typeof state.sendReturn === "function"
          ? state.sendReturn(count, copy)
          : (state.sendReturn ?? count);
      if (
        state.trackKeyboardState &&
        accepted > 0 &&
        copy.readUInt32LE(0) === 1
      ) {
        const vk = copy.readUInt16LE(8);
        const up = !!(copy.readUInt32LE(12) & 2);
        for (const v of modVariants[vk] ?? [vk]) {
          if (up) state.downVks.delete(v);
          else state.downVks.add(v);
        }
      }
      return accepted;
    },
    mouse_event: (...args) => wheels.push(args),
    OpenProcess: (_a, _i, pid) => "p" + pid,
    OpenProcessToken: (program, _a, out) => {
      out[0] = "t" + program.slice(1);
      return 1;
    },
    GetTokenInformation(token, _kind, out, _size, length) {
      out.writeUInt32LE(levels[token.slice(1)], 24);
      length.writeUInt32LE(28);
      return 1;
    },
    CloseHandle: () => 1,
    GetKeyboardLayout: () => 1,
    MapVirtualKeyExW: (vk) => vk & 0xff,
    VkKeyScanExW: () => -1,
    GetAsyncKeyState: (vk) => {
      state.clicksPolled++;
      return state.downVks.has(vk) ? -32768 : 0;
    },
    GetClassNameW: () => 0,
    GetGUIThreadInfo: () => 0,
    ClipCursor: () => 1,
  };
  const koffi = {
    load: () => ({
      func(signature) {
        const name = signature.match(/\w+(?=\()/)[0];
        return (...args) => calls[name]?.(...args);
      },
    }),
  };
  const decodeSent = () =>
    sent.splice(0).map((b) => {
      const type = b.readUInt32LE(0);
      if (type === 1) {
        return {
          kind: "key",
          vk: b.readUInt16LE(8),
          flags: b.readUInt32LE(12),
        };
      }
      return {
        kind: "mouse",
        count: b.length / 40,
        dx: b.readInt32LE(8),
        dy: b.readInt32LE(12),
        mouseData: b.readUInt32LE(16),
        flags: Array.from({ length: b.length / 40 }, (_, i) =>
          b.readUInt32LE(i * 40 + 20),
        ),
      };
    });
  return { state, sent, wheels, koffi, decodeSent };
}

function makeMacHarness() {
  const events = [];
  let hidKeySeconds = 10;
  const system = {
    CGEventCreateMouseEvent: (_src, type, pt, button) => ({
      kind: "mouse",
      type,
      point: { ...pt },
      button,
      flags: 0,
      fields: {},
    }),
    CGEventCreateScrollWheelEvent: (_src, _units, count, wheel1, ...rest) => ({
      kind: "wheel",
      count,
      wheel1,
      rest,
      flags: 0,
    }),
    CGEventCreateKeyboardEvent: (_src, code, down) => ({
      kind: "key",
      code,
      down,
      flags: 0,
    }),
    CGEventSetFlags: (e, flags) => {
      e.flags = flags;
    },
    CGEventSetIntegerValueField: (e, field, value) => {
      e.fields[field] = value;
    },
    CGEventPost: (place, e) => {
      e.place = place;
      // Tap 0 (kCGHIDEventTap) updates HID source idle time; tap 1 (kCGSessionEventTap) does not.
      if (e.kind === "key" && e.down && place === 0) hidKeySeconds = 0.005;
      events.push(e);
    },
    CGEventSourceSecondsSinceLastEventType: () => hidKeySeconds,
    CFRelease: () => {},
    TISCopyCurrentKeyboardLayoutInputSource: () => null,
    TISGetInputSourceProperty: () => null,
    CFDataGetBytePtr: () => null,
    LMGetKbdType: () => 40,
    UCKeyTranslate: () => 1,
  };
  const koffi = {
    struct: () => "point",
    decode: () => "name",
    load: () => ({
      symbol: () => "symbol",
      func: (signature) => system[signature.match(/\w+(?=\(|$)/)[0]],
    }),
  };
  return {
    events,
    koffi,
    resetIdle: () => {
      hidKeySeconds = 10;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. windowsDragPath
// ---------------------------------------------------------------------------

test("windowsDragPath interpolates smoothly with ease-in-out cubic and exact endpoints", () => {
  const from = { x: 100, y: 200 };
  const to = { x: 500, y: 600 };
  const points = windowsDragPath(from, to);
  assert.equal(points.length, 20);
  // All coordinates are integers and monotonically non-decreasing.
  for (let i = 0; i < points.length; i++) {
    assert.ok(Number.isInteger(points[i].x));
    assert.ok(Number.isInteger(points[i].y));
    assert.ok(points[i].x >= from.x && points[i].x <= to.x);
    assert.ok(points[i].y >= from.y && points[i].y <= to.y);
    if (i > 0) {
      assert.ok(points[i].x >= points[i - 1].x);
      assert.ok(points[i].y >= points[i - 1].y);
    }
  }
  // Starts near `from` (ease-in) and ends at exact `to`.
  assert.ok(points[0].x - from.x <= 5);
  assert.ok(points[0].y - from.y <= 5);
  assert.deepEqual(points.at(-1), to);
  // Middle step moves faster than first/last steps (ease-in-out S-curve).
  const startStep = points[1].x - points[0].x;
  const midStep = points[10].x - points[9].x;
  const endStep = points[19].x - points[18].x;
  assert.ok(midStep > startStep * 3);
  assert.ok(midStep > endStep * 3);
});

test("windowsDragPath clamps step counts and handles short, single-pixel, zero-distance, and negative coordinates", () => {
  assert.equal(
    windowsDragPath({ x: 0, y: 0 }, { x: 400, y: 0 }, { durationMs: 20 })
      .length,
    8,
  );
  assert.equal(
    windowsDragPath({ x: 0, y: 0 }, { x: 400, y: 0 }, { durationMs: 5000 })
      .length,
    80,
  );
  assert.equal(
    windowsDragPath({ x: 0, y: 0 }, { x: 400, y: 0 }, { steps: 12 }).length,
    12,
  );
  assert.equal(
    windowsDragPath({ x: 0, y: 0 }, { x: 400, y: 0 }, { steps: 1 }).length,
    1,
  );
  assert.deepEqual(
    windowsDragPath({ x: 0, y: 0 }, { x: 400, y: 0 }, { steps: 1 }),
    [{ x: 400, y: 0 }],
  );
  // Single-pixel drag stays inside [100, 101] and lands on exact `to`.
  const singlePx = windowsDragPath({ x: 100, y: 200 }, { x: 101, y: 200 });
  assert.ok(singlePx.every((p) => (p.x === 100 || p.x === 101) && p.y === 200));
  assert.deepEqual(singlePx.at(-1), { x: 101, y: 200 });
  // Zero-distance drag is safe and non-empty.
  assert.deepEqual(windowsDragPath({ x: 100, y: 200 }, { x: 100, y: 200 }), [
    { x: 100, y: 200 },
  ]);
  // Multi-monitor negative coordinates.
  const neg = windowsDragPath(
    { x: -1280, y: -300 },
    { x: 200, y: 400 },
    { steps: 10 },
  );
  assert.equal(neg.length, 10);
  assert.deepEqual(neg.at(-1), { x: 200, y: 400 });
  // Reject non-finite inputs.
  for (const bad of [
    [null, { x: 1, y: 1 }],
    [
      { x: NaN, y: 0 },
      { x: 1, y: 1 },
    ],
    [
      { x: 0, y: 0 },
      { x: Infinity, y: 1 },
    ],
  ]) {
    assert.throws(() => windowsDragPath(...bad), /Invalid drag coordinates/);
  }
});

// ---------------------------------------------------------------------------
// 2. windowsMouseEvent, windowsClick (left/right/middle), windowsWheelEvent
// ---------------------------------------------------------------------------

test("windowsMouseEvent encodes 40-byte MOUSEINPUT and rejects out-of-bounds displays", () => {
  const area = [-1920, 0, 4480, 1440];
  const point = { x: -400, y: 720 };
  for (const [flag, expectedFlags] of [
    [0, 0xc001],
    [0x0002, 0xc003],
    [0x0004, 0xc005],
    [0x0008, 0xc009],
    [0x0010, 0xc011],
    [0x0020, 0xc021],
    [0x0040, 0xc041],
  ]) {
    const buf = windowsMouseEvent(point, area, flag, 120);
    assert.equal(buf.length, 40);
    assert.equal(buf.readUInt32LE(0), 0);
    assert.equal(
      Math.floor((buf.readInt32LE(8) * 4480) / 65536) - 1920,
      point.x,
    );
    assert.equal(Math.floor((buf.readInt32LE(12) * 1440) / 65536), point.y);
    assert.equal(buf.readUInt32LE(16), 120);
    assert.equal(buf.readUInt32LE(20), expectedFlags);
  }
  for (const badArea of [
    [0, 0, 1920, 1080],
    [-1920, 0, 0, 1440],
    [-1920, 0, 4480, 720],
  ]) {
    assert.throws(
      () => windowsMouseEvent(point, badArea, 0x0002),
      /Display changed/,
    );
  }
});

test("windowsClick supports left, right, and middle buttons", () => {
  const area = [0, 0, 1920, 1080];
  for (const [downFlag, upFlag] of [
    [2, 4],
    [8, 16],
    [32, 64],
  ]) {
    const events = windowsClick({ x: 500, y: 300 }, area, downFlag, 2);
    const flags = Array.from({ length: events.length / 40 }, (_, i) =>
      events.readUInt32LE(i * 40 + 20),
    );
    assert.deepEqual(flags, [0xc001, downFlag, upFlag, downFlag, upFlag]);
  }
  assert.throws(
    () => windowsClick({ x: 1920, y: 300 }, area, 32, 1),
    /Display changed/,
  );
});

test("windowsWheelEvent builds vertical, horizontal, combined, and empty MOUSEINPUT buffers", () => {
  const v = windowsWheelEvent(120, 0);
  assert.equal(v.length, 40);
  assert.equal(v.readInt32LE(16), -120);
  assert.equal(v.readUInt32LE(20), 0x0800);

  const h = windowsWheelEvent(0, -240);
  assert.equal(h.length, 40);
  assert.equal(h.readInt32LE(16), -240);
  assert.equal(h.readUInt32LE(20), 0x1000);

  const both = windowsWheelEvent(-120, 120);
  assert.equal(both.length, 80);
  assert.equal(both.readInt32LE(16), 120);
  assert.equal(both.readUInt32LE(20), 0x0800);
  assert.equal(both.readInt32LE(56), 120);
  assert.equal(both.readUInt32LE(60), 0x1000);

  assert.equal(windowsWheelEvent(0, 0).length, 0);
});

// ---------------------------------------------------------------------------
// 3. createDragExecutor lifecycle, modifiers, abort & takeover safety
// ---------------------------------------------------------------------------

test("createDragExecutor runs down -> hold -> moves -> hold -> up and releases modifiers in reverse order", async () => {
  const log = [];
  const drag = createDragExecutor({
    resolveModifiers: (list) =>
      list.map((name, i) => ({ name, flag: 1 << (i + 1) })),
    keyDown: (mod) => log.push(["keyDown", mod.name]),
    keyUp: (mod) => log.push(["keyUp", mod.name]),
    mouseDown: (pt, btn) => log.push(["down", btn, pt.x, pt.y]),
    mouseMove: (pt) => log.push(["move", pt.x, pt.y]),
    mouseUp: (pt, btn) => log.push(["up", btn, pt.x, pt.y]),
    afterRelease: (btn) => log.push(["after", btn]),
  });

  await drag(
    { x: 10, y: 20 },
    { x: 110, y: 120 },
    {
      button: "middle",
      modifiers: ["alt", "ctrl"],
      steps: 4,
      holdStartMs: 45,
      holdEndMs: 35,
      delay: async (ms) => log.push(["wait", ms]),
    },
  );

  // Modifiers down first, then mouse down at `from`, holdStart, 4 moves, holdEnd,
  // mouse UP at `to` BEFORE modifiers release in reverse order, then afterRelease.
  assert.deepEqual(log.slice(0, 4), [
    ["keyDown", "alt"],
    ["keyDown", "ctrl"],
    ["down", "middle", 10, 20],
    ["wait", 45],
  ]);
  const moves = log.filter(([kind]) => kind === "move");
  assert.equal(moves.length, 4);
  assert.deepEqual(moves.at(-1), ["move", 110, 120]);
  assert.deepEqual(log.slice(-5), [
    ["wait", 35],
    ["up", "middle", 110, 120],
    ["keyUp", "ctrl"],
    ["keyUp", "alt"],
    ["after", "middle"],
  ]);
});

test("createDragExecutor ALWAYS emits mouseUp and reverse keyUp when aborted mid-drag", async () => {
  const log = [];
  const controller = new AbortController();
  let moves = 0;
  const drag = createDragExecutor({
    resolveModifiers: (list) => list.map((name) => ({ name, flag: 1 })),
    keyDown: (mod) => log.push(["keyDown", mod.name]),
    keyUp: (mod) => log.push(["keyUp", mod.name]),
    mouseDown: (pt) => log.push(["down", pt.x, pt.y]),
    mouseMove: (pt) => {
      log.push(["move", pt.x, pt.y]);
      if (++moves === 3) controller.abort();
    },
    mouseUp: (pt) => log.push(["up", pt.x, pt.y]),
    afterRelease: () => log.push(["after"]),
  });

  await assert.rejects(
    drag(
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      {
        modifiers: ["shift", "alt"],
        steps: 10,
        signal: controller.signal,
        delay: async () => {},
      },
    ),
    { name: "AbortError" },
  );

  const lastMove = log.filter(([k]) => k === "move").at(-1);
  assert.equal(moves, 3);
  assert.deepEqual(log.slice(-4), [
    ["up", lastMove[1], lastMove[2]],
    ["keyUp", "alt"],
    ["keyUp", "shift"],
    ["after"],
  ]);
});

test("createDragExecutor ALWAYS emits mouseUp and reverse keyUp when check() throws takeover mid-drag", async () => {
  const log = [];
  let checks = 0;
  const drag = createDragExecutor({
    resolveModifiers: (list) => list.map((name) => ({ name, flag: 1 })),
    keyDown: (mod) => log.push(["keyDown", mod.name]),
    keyUp: (mod) => log.push(["keyUp", mod.name]),
    mouseDown: (pt) => log.push(["down", pt.x, pt.y]),
    mouseMove: (pt) => log.push(["move", pt.x, pt.y]),
    mouseUp: (pt) => log.push(["up", pt.x, pt.y]),
    afterRelease: () => log.push(["after"]),
  });

  await assert.rejects(
    drag(
      { x: 50, y: 50 },
      { x: 250, y: 50 },
      {
        modifiers: ["shift"],
        steps: 10,
        delay: async () => {},
        check: async () => {
          // 1: pre-press, 2: post-holdStart, 3..5: moves 0..2, 6: takeover before move 3
          if (++checks === 6) throw Error("Paused · You took control");
        },
      },
    ),
    /You took control/,
  );

  const sentMoves = log.filter(([k]) => k === "move");
  assert.equal(sentMoves.length, 3);
  const last = sentMoves.at(-1);
  assert.deepEqual(log.slice(-3), [
    ["up", last[1], last[2]],
    ["keyUp", "shift"],
    ["after"],
  ]);
});

test("createDragExecutor emits zero input on pre-aborted signal, and sends best-effort release if keyDown or mouseDown fails (H5)", async () => {
  const log = [];
  let failKeyDown = false;
  let failMouseDown = false;
  const drag = createDragExecutor({
    resolveModifiers: (list) => list.map((name) => ({ name, flag: 1 })),
    keyDown: (mod) => {
      log.push(["keyDown", mod.name]);
      if (failKeyDown && mod.name === "ctrl") throw Error("keydown failed");
    },
    keyUp: (mod) => log.push(["keyUp", mod.name]),
    mouseDown: (pt) => {
      log.push(["down", pt.x, pt.y]);
      if (failMouseDown) throw Error("blocked");
    },
    mouseMove: () => log.push(["move"]),
    mouseUp: (pt) => log.push(["up", pt.x, pt.y]),
  });

  // Pre-aborted signal emits nothing at all.
  await assert.rejects(
    drag(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { signal: AbortSignal.abort(), modifiers: ["shift"] },
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(log, []);

  // Failure during keyDown still emits best-effort keyUp for that modifier and prior ones in reverse order.
  failKeyDown = true;
  await assert.rejects(
    drag(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { modifiers: ["alt", "ctrl"], delay: async () => {} },
    ),
    /keydown failed/,
  );
  assert.deepEqual(log.splice(0), [
    ["keyDown", "alt"],
    ["keyDown", "ctrl"],
    ["keyUp", "ctrl"],
    ["keyUp", "alt"],
  ]);

  // Failure during mouseDown still emits best-effort mouseUp AND reverse-order modifier release.
  failKeyDown = false;
  failMouseDown = true;
  await assert.rejects(
    drag(
      { x: 5, y: 6 },
      { x: 100, y: 0 },
      { modifiers: ["alt", "ctrl"], delay: async () => {} },
    ),
    /blocked/,
  );
  assert.deepEqual(log.splice(0), [
    ["keyDown", "alt"],
    ["keyDown", "ctrl"],
    ["down", 5, 6],
    ["up", 5, 6],
    ["keyUp", "ctrl"],
    ["keyUp", "alt"],
  ]);
});

// ---------------------------------------------------------------------------
// 4. Windows native driver: drag, click (middle + modifiers), scroll (dx + modifiers), Pro Keys
// ---------------------------------------------------------------------------

test("Windows driver.drag sends absolute SendInput events, respects SWAPBUTTON for left/right only, and releases cleanly", async () => {
  const h = makeWindowsHarness();
  await withNative("win32", h.koffi, async (driver) => {
    const noWait = async () => {};

    // Normal left drag with modifiers ["alt", "ctrl"]
    await driver.drag(
      { x: -400, y: 100 },
      { x: 200, y: 400 },
      { steps: 4, modifiers: ["alt", "ctrl"], delay: noWait },
    );
    const ev = h.decodeSent();
    assert.deepEqual(ev.slice(0, 2), [
      { kind: "key", vk: 18, flags: 0 },
      { kind: "key", vk: 17, flags: 0 },
    ]);
    assert.deepEqual(ev[2].flags, [0xc003]); // move + leftDown
    assert.equal(
      Math.floor((ev[2].dx * 4480) / 65536) - 1920,
      -400,
      "down at from.x",
    );
    const moveEvents = ev.slice(3, 7);
    assert.equal(moveEvents.length, 4);
    assert.ok(moveEvents.every((m) => m.flags[0] === 0xc001));
    assert.equal(
      Math.floor((moveEvents.at(-1).dx * 4480) / 65536) - 1920,
      200,
      "last move at to.x",
    );
    assert.deepEqual(ev[7].flags, [0xc005]); // move + leftUp at to
    assert.deepEqual(ev.slice(8), [
      { kind: "key", vk: 17, flags: 2 },
      { kind: "key", vk: 18, flags: 2 },
    ]);
    assert.ok(h.state.clicksPolled > 0, "held.clicks() refreshed on release");

    // SWAPBUTTON swaps left/right but leaves middle unaffected.
    h.state.swapped = 1;
    await driver.drag(
      { x: 10, y: 10 },
      { x: 50, y: 50 },
      { button: "left", steps: 2, delay: noWait },
    );
    const swappedLeft = h.decodeSent();
    assert.deepEqual(swappedLeft[0].flags, [0xc009]);
    assert.deepEqual(swappedLeft.at(-1).flags, [0xc011]);

    await driver.drag(
      { x: 10, y: 10 },
      { x: 50, y: 50 },
      { button: "right", steps: 2, delay: noWait },
    );
    const swappedRight = h.decodeSent();
    assert.deepEqual(swappedRight[0].flags, [0xc003]);
    assert.deepEqual(swappedRight.at(-1).flags, [0xc005]);

    await driver.drag(
      { x: 10, y: 10 },
      { x: 50, y: 50 },
      { button: "middle", steps: 2, delay: noWait },
    );
    const middleDrag = h.decodeSent();
    assert.deepEqual(middleDrag[0].flags, [0xc021]);
    assert.deepEqual(middleDrag.at(-1).flags, [0xc041]);

    // Display out-of-bounds rejects before ANY SendInput call.
    h.state.swapped = 0;
    await assert.rejects(
      driver.drag(
        { x: -3000, y: 10 },
        { x: 50, y: 50 },
        { modifiers: ["shift"], delay: noWait },
      ),
      /Display changed/,
    );
    assert.equal(h.decodeSent().length, 0);

    // Elevated window at `to` rejects before ANY SendInput call.
    h.state.below = (pt) => (pt.x === 50 ? 12 : 11);
    await assert.rejects(
      driver.drag(
        { x: 10, y: 10 },
        { x: 50, y: 50 },
        { modifiers: ["shift"], delay: noWait },
      ),
      /Windows blocked input/,
    );
    assert.equal(h.decodeSent().length, 0);

    // Abort mid-drag still releases mouse button + modifiers via SendInput.
    h.state.below = () => 11;
    const ac = new AbortController();
    let waits = 0;
    await assert.rejects(
      driver.drag(
        { x: 10, y: 10 },
        { x: 210, y: 10 },
        {
          steps: 8,
          modifiers: ["shift"],
          signal: ac.signal,
          delay: async () => {
            if (++waits === 3) ac.abort();
          },
        },
      ),
      { name: "AbortError" },
    );
    const aborted = h.decodeSent();
    assert.deepEqual(aborted[0], { kind: "key", vk: 16, flags: 0 });
    assert.deepEqual(aborted[1].flags, [0xc003]);
    assert.deepEqual(aborted.at(-2).flags, [0xc005]);
    assert.deepEqual(aborted.at(-1), { kind: "key", vk: 16, flags: 2 });
  });
});

test("Windows driver.click and driver.scroll support middle button, dx, and modifiers with guaranteed release", () => {
  const h = makeWindowsHarness();
  withNative("win32", h.koffi, (driver) => {
    // Middle click unaffected by SWAPBUTTON
    h.state.swapped = 1;
    driver.click({ x: 100, y: 200 }, "middle", 1);
    let ev = h.decodeSent();
    assert.equal(ev.length, 1);
    assert.deepEqual(ev[0].flags, [0xc001, 32, 64]);

    // Click with modifiers releases in reverse order even if SendInput fails
    h.state.swapped = 0;
    driver.click({ x: 100, y: 200 }, "left", 1, undefined, ["alt", "shift"]);
    ev = h.decodeSent();
    assert.deepEqual(ev[0], { kind: "key", vk: 18, flags: 0 });
    assert.deepEqual(ev[1], { kind: "key", vk: 16, flags: 0 });
    assert.deepEqual(ev[2].flags, [0xc001, 2, 4]);
    assert.deepEqual(ev[3], { kind: "key", vk: 16, flags: 2 });
    assert.deepEqual(ev[4], { kind: "key", vk: 18, flags: 2 });

    // Partial click failure still releases held modifiers
    h.state.sendReturn = (count, buf) =>
      buf.readUInt32LE(0) === 0 ? 0 : count;
    assert.throws(
      () => driver.click({ x: 100, y: 200 }, "left", 1, undefined, ["ctrl"]),
      /Windows blocked input/,
    );
    ev = h.decodeSent();
    assert.deepEqual(ev[0], { kind: "key", vk: 17, flags: 0 });
    assert.deepEqual(ev.at(-1), { kind: "key", vk: 17, flags: 2 });
    h.state.sendReturn = null;

    // Scroll with dx and modifiers
    driver.scroll(120, { dx: -240, modifiers: ["ctrl"] });
    ev = h.decodeSent();
    assert.deepEqual(ev, [
      { kind: "key", vk: 17, flags: 0 },
      { kind: "key", vk: 17, flags: 2 },
    ]);
    assert.deepEqual(h.wheels.splice(0), [
      [0x0800, 0, 0, -120 >>> 0, 0],
      [0x1000, 0, 0, -240 >>> 0, 0],
    ]);
  });
});

test("Windows Pro Keys map to exact VKs with extended flag on numenter and num/ only", () => {
  const h = makeWindowsHarness();
  withNative("win32", h.koffi, (driver) => {
    for (const [name, pair] of Object.entries(PRO_KEYS)) {
      assert.deepEqual(driver.keys[name], pair, `driver.keys["${name}"]`);
    }
    for (const [name, [, winVk]] of Object.entries(PRO_KEYS)) {
      driver.press(name);
      const ev = h.decodeSent();
      const extended = name === "numenter" || name === "num/" ? 1 : 0;
      assert.deepEqual(
        ev,
        [
          { kind: "key", vk: winVk, flags: extended },
          { kind: "key", vk: winVk, flags: extended | 2 },
        ],
        `Windows press("${name}")`,
      );
    }
    // Regular enter stays non-extended (flags 0 / 2)
    driver.press("enter");
    assert.deepEqual(h.decodeSent(), [
      { kind: "key", vk: 13, flags: 0 },
      { kind: "key", vk: 13, flags: 2 },
    ]);
    // Chord ending in "num+" works and malformed "num++" is rejected
    driver.press("ctrl+num+");
    assert.deepEqual(h.decodeSent(), [
      { kind: "key", vk: 17, flags: 0 },
      { kind: "key", vk: 107, flags: 0 },
      { kind: "key", vk: 107, flags: 2 },
      { kind: "key", vk: 17, flags: 2 },
    ]);
    assert.throws(() => driver.press("num++"), /Unsupported shortcut/);
    assert.throws(() => driver.press("ctrl+"), /Unsupported shortcut/);
  });
});

// ---------------------------------------------------------------------------
// 5. macOS Quartz native driver: click, scroll (dx + modifiers), drag, Pro Keys
// ---------------------------------------------------------------------------

test("macOS Quartz driver supports middle click, 2-axis scroll, modifier drag, and Pro Keys", async () => {
  const h = makeMacHarness();
  await withNative("darwin", h.koffi, async (driver) => {
    // Middle click with Shift
    driver.click({ x: 50, y: 60 }, "middle", 1, undefined, ["shift"]);
    assert.deepEqual(
      h.events
        .splice(0)
        .map((e) => [e.kind, e.type ?? e.code, e.button ?? e.down, e.flags]),
      [
        ["key", 56, true, 1 << 17],
        ["mouse", 25, 2, 1 << 17],
        ["mouse", 26, 2, 1 << 17],
        ["key", 56, false, 0],
      ],
    );

    // Horizontal + vertical scroll with Alt
    driver.scroll(120, { dx: 60, modifiers: ["alt"] });
    const scrolled = h.events.splice(0);
    assert.equal(scrolled[0].kind, "key");
    assert.equal(scrolled[1].kind, "wheel");
    assert.equal(scrolled[1].count, 2);
    assert.equal(scrolled[1].wheel1, -120);
    assert.deepEqual(scrolled[1].rest, ["int32_t", -60]);
    assert.equal(scrolled[1].flags, 1 << 19);
    assert.equal(scrolled[2].kind, "key");
    assert.equal(scrolled[2].down, false);

    // Drag with right button and abort mid-drag guarantees mouseUp (type 4) + modifier release
    const ac = new AbortController();
    let waits = 0;
    await assert.rejects(
      driver.drag(
        { x: 10, y: 10 },
        { x: 200, y: 10 },
        {
          button: "right",
          modifiers: ["primary"],
          steps: 6,
          signal: ac.signal,
          delay: async () => {
            if (++waits === 2) ac.abort();
          },
        },
      ),
      { name: "AbortError" },
    );
    const dragged = h.events.splice(0);
    assert.equal(dragged[0].kind, "key");
    assert.equal(dragged[0].code, 55);
    assert.equal(dragged[1].type, 5); // move to from
    assert.equal(dragged[2].type, 3); // right mouseDown
    assert.equal(dragged[3].type, 7); // right mouseDragged
    assert.equal(dragged.at(-2).type, 4); // right mouseUp in finally!
    assert.equal(dragged.at(-1).kind, "key");
    assert.equal(dragged.at(-1).down, false);

    // All Pro Keys on macOS emit exact Carbon keycodes
    for (const [name, [macCode]] of Object.entries(PRO_KEYS)) {
      driver.press(name);
      const pressed = h.events.splice(0);
      assert.deepEqual(
        pressed.map((e) => [e.code, e.down]),
        [
          [macCode, true],
          [macCode, false],
        ],
        `macOS press("${name}")`,
      );
    }
  });

  // mac-keys layout lookup handles French semicolon (place 43 instead of M at 41)
  const french = "qsdfhgwxcv@bazeryt&é\"'§(-çè)!à$ou^ip\rljùkm`;=n,:";
  const found = findKey(";", 41, (place) => french[place] ?? "", 1);
  assert.deepEqual(found, { place: 43 });
});

// ---------------------------------------------------------------------------
// 6. Pointer.borrowDrag
// ---------------------------------------------------------------------------

test("Pointer.borrowDrag borrows without pinning, allows own held drag button, and restores cursor", async () => {
  const state = {
    at: { x: 15, y: 25 },
    pressing: false,
    log: [],
  };
  const driver = {
    move(p) {
      state.at = { x: p.x / 2, y: p.y / 2 };
      state.log.push(["move", p.x, p.y]);
    },
    pin() {
      assert.fail("borrowDrag must never pin the cursor");
    },
    unpin() {
      assert.fail("borrowDrag must never call unpin");
    },
    pressing: () => state.pressing,
  };
  const pointer = new Pointer({
    driver,
    cursor: () => ({ ...state.at }),
    toScreen: ({ x, y }) => ({ x: x * 2, y: y * 2 }),
    delay: async (ms) => state.log.push(["wait", ms]),
  });

  let checkCalls = 0;
  await pointer.borrowDrag(
    { x: 100, y: 200 },
    { x: 300, y: 250 },
    async () => {
      checkCalls++;
    },
    async (from, to, readyForDrag) => {
      assert.deepEqual(from, { x: 200, y: 400 });
      assert.deepEqual(to, { x: 600, y: 500 });
      // Simulate Windows GetAsyncKeyState seeing Opensky's own synthetic mouse button down!
      state.pressing = true;
      await readyForDrag();
      state.log.push(["drag", from.x, from.y, to.x, to.y]);
      await readyForDrag();
      state.pressing = false;
    },
  );

  assert.ok(checkCalls >= 4);
  assert.deepEqual(state.log, [
    ["move", 200, 400],
    ["wait", 20],
    ["drag", 200, 400, 600, 500],
    ["wait", 30],
    ["move", 30, 50],
  ]);
  assert.deepEqual(state.at, { x: 15, y: 25 });
});

test("Pointer.borrowDrag aborts before press if user presses button during rest and restores cursor on mid-drag failure", async () => {
  // User takes control during initial rest before mouseDown
  let waits = 0;
  const restored = [];
  const p1 = new Pointer({
    driver: {
      move: (pt) => restored.push([pt.x, pt.y]),
      pressing: () => waits > 0,
    },
    cursor: () => ({ x: 5, y: 6 }),
    delay: async () => {
      waits++;
    },
  });
  await assert.rejects(
    p1.borrowDrag(
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      async () => {},
      () => assert.fail("should not start drag"),
    ),
    /You took control/,
  );
  assert.deepEqual(restored, [
    [100, 100],
    [5, 6],
  ]);

  // Mid-drag takeover still restores cursor cleanly
  const moved = [];
  let checks = 0;
  const p2 = new Pointer({
    driver: {
      move: (pt) => moved.push([pt.x, pt.y]),
      pressing: () => false,
    },
    cursor: () => ({ x: 40, y: 50 }),
    delay: async () => {},
  });
  await assert.rejects(
    p2.borrowDrag(
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      async () => {
        if (++checks >= 4) throw Error("Paused · You took control");
      },
      async (_from, _to, readyForDrag) => {
        await readyForDrag();
      },
    ),
    /You took control/,
  );
  assert.deepEqual(moved.at(-1), [40, 50]);
});

// ---------------------------------------------------------------------------
// 7. Linux (X11 + Hyprland + Wayland) Pro Keys, middle click, dx scroll, drag
// ---------------------------------------------------------------------------

test("Linux chord accepts Pro Keys and X11 driver supports middle click, dx scroll, and drag with cleanup", async () => {
  for (const [name, expected] of [
    ["f1", "F1"],
    ["f12", "F12"],
    ["`", "grave"],
    ["\\", "backslash"],
    [";", "semicolon"],
    ["'", "apostrophe"],
    ["num0", "KP_0"],
    ["num9", "KP_9"],
    ["numenter", "KP_Enter"],
    ["num+", "KP_Add"],
    ["num-", "KP_Subtract"],
    ["num*", "KP_Multiply"],
    ["num/", "KP_Divide"],
    ["ctrl+num+", "KP_Add"],
  ]) {
    assert.equal(chord(name).key, expected, name);
  }
  assert.throws(() => chord("num++"));

  const calls = [];
  const x11Driver = linux({}, async (file, args) => {
    calls.push([file, args]);
  });
  await x11Driver.click({}, "middle", 1, undefined, ["shift"]);
  await x11Driver.scroll(0, { dx: 200 });
  assert.deepEqual(calls.splice(0), [
    ["xdotool", ["keydown", "shift"]],
    ["xdotool", ["click", "--repeat", "1", "--delay", "12", "2"]],
    ["xdotool", ["keyup", "shift"]],
    [
      "xdotool",
      ["click", "--clearmodifiers", "--repeat", "2", "--delay", "12", "7"],
    ],
  ]);

  // X11 drag aborted mid-way guarantees mouseup and reverse keyup
  const ac = new AbortController();
  let moves = 0;
  const dragDriver = linux({}, async (file, args) => {
    calls.push([file, args]);
    if (args[0] === "mousemove" && ++moves === 3) ac.abort();
  });
  await assert.rejects(
    dragDriver.drag(
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      {
        button: "middle",
        modifiers: ["alt", "ctrl"],
        steps: 6,
        signal: ac.signal,
        delay: async () => {},
      },
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(calls.slice(0, 4), [
    ["xdotool", ["keydown", "alt"]],
    ["xdotool", ["keydown", "ctrl"]],
    ["xdotool", ["mousemove", "10", "20"]],
    ["xdotool", ["mousedown", "2"]],
  ]);
  assert.deepEqual(calls.slice(-3), [
    ["xdotool", ["mouseup", "2"]],
    ["xdotool", ["keyup", "ctrl"]],
    ["xdotool", ["keyup", "alt"]],
  ]);

  // Hyprland horizontal scroll passes vertical and horizontal to wlrctl
  const hyprCalls = [];
  const hyprDriver = linux(
    { HYPRLAND_INSTANCE_SIGNATURE: "test", WAYLAND_DISPLAY: "wayland-1" },
    async (file, args) => {
      hyprCalls.push([file, args]);
      return "ok";
    },
  );
  await hyprDriver.scroll(200, { dx: -300 });
  assert.deepEqual(hyprCalls, [["wlrctl", ["pointer", "scroll", "2", "-3"]]]);

  // Wayland local adapter (niri) passes horizontal dx to wlrctl pointer scroll
  const niriEnv = {
    OPENSKY_WAYLAND_LOCAL: "1",
    WAYLAND_DISPLAY: "wayland-test",
    XDG_CURRENT_DESKTOP: "niri",
    NIRI_SOCKET: "test",
  };
  const waylandCalls = [];
  let activeWin = { id: 42, pid: process.pid + 1, is_focused: true };
  const niriDriver = linux(niriEnv, async (file, args) => {
    if (args.at(-1) === "outputs")
      return Buffer.from(
        JSON.stringify({ "DP-1": { name: "DP-1", logical: {} } }),
      );
    if (args.at(-1) === "focused-window")
      return Buffer.from(JSON.stringify(activeWin));
    waylandCalls.push([file, args]);
  });
  const ac2 = new AbortController();
  const target = await niriDriver.wayland.target(ac2.signal);
  activeWin = { id: 43, pid: process.pid, is_focused: true };
  await niriDriver.wayland.send(
    { action: "scroll", dy: 0, dx: 300 },
    target,
    ac2.signal,
    () => {
      activeWin = { id: 42, pid: process.pid + 1, is_focused: true };
    },
  );
  assert.deepEqual(waylandCalls, [["wlrctl", ["pointer", "scroll", "0", "3"]]]);
});

test("aborting during real timer holdStartMs still guarantees mouseUp and modifier release", async () => {
  const log = [];
  const ac = new AbortController();
  const drag = createDragExecutor({
    resolveModifiers: (list) => list.map((name) => ({ name, flag: 1 })),
    keyDown: (mod) => log.push(["keyDown", mod.name]),
    keyUp: (mod) => log.push(["keyUp", mod.name]),
    mouseDown: (pt) => {
      log.push(["down", pt.x, pt.y]);
      setTimeout(() => ac.abort(), 10);
    },
    mouseMove: (pt) => log.push(["move", pt.x, pt.y]),
    mouseUp: (pt) => log.push(["up", pt.x, pt.y]),
  });

  await assert.rejects(
    drag(
      { x: 25, y: 35 },
      { x: 225, y: 35 },
      { modifiers: ["shift"], holdStartMs: 250, signal: ac.signal },
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(log, [
    ["keyDown", "shift"],
    ["down", 25, 35],
    ["up", 25, 35],
    ["keyUp", "shift"],
  ]);
});

test("Windows rejects invalid buttons/modifiers before input, deduplicates primary+ctrl, and releases on mid-drag SendInput failure", async () => {
  const h = makeWindowsHarness();
  await withNative("win32", h.koffi, async (driver) => {
    assert.throws(
      () => driver.click({ x: 10, y: 10 }, "bogus", 1),
      /Unsupported mouse button/,
    );
    assert.throws(
      () => driver.click({ x: 10, y: 10 }, "left", 1, undefined, ["bogus"]),
      /Unsupported modifier/,
    );
    assert.throws(
      () => driver.scroll(120, { modifiers: ["bogus"] }),
      /Unsupported modifier/,
    );
    await assert.rejects(
      driver.drag({ x: 10, y: 10 }, { x: 50, y: 50 }, { button: "bogus" }),
      /Unsupported mouse button/,
    );
    assert.equal(h.decodeSent().length, 0);

    // primary and ctrl share VK 17 on Windows -> pressed once, released once
    driver.click({ x: 10, y: 10 }, "left", 1, undefined, ["primary", "ctrl"]);
    assert.deepEqual(
      h.decodeSent().map((e) => (e.kind === "key" ? [e.vk, e.flags] : e.flags)),
      [
        [17, 0],
        [0xc001, 2, 4],
        [17, 2],
      ],
    );

    // SendInput failure mid-drag still emits mouseUp and releases modifiers
    let mouseMoves = 0;
    h.state.sendReturn = (count, buf) => {
      if (buf.readUInt32LE(0) === 0 && buf.readUInt32LE(20) === 0xc001) {
        if (++mouseMoves === 2) return 0;
      }
      return count;
    };
    await assert.rejects(
      driver.drag(
        { x: 10, y: 10 },
        { x: 200, y: 10 },
        { steps: 5, modifiers: ["alt"], delay: async () => {} },
      ),
      /Windows blocked input/,
    );
    const ev = h.decodeSent();
    assert.deepEqual(ev[0], { kind: "key", vk: 18, flags: 0 });
    assert.deepEqual(ev[1].flags, [0xc003]);
    assert.deepEqual(ev.at(-2).flags, [0xc005]);
    assert.deepEqual(ev.at(-1), { kind: "key", vk: 18, flags: 2 });
  });
});

test("Pointer.borrowDrag corrects drift before press and preserves result/error if cursor restore fails", async () => {
  // Hand drifts during rest -> borrowDrag moves back to `from` before pressing
  const state = { at: { x: 10, y: 10 }, waits: 0, log: [] };
  const p = new Pointer({
    driver: {
      move(pt) {
        state.at = { ...pt };
        state.log.push(["move", pt.x, pt.y]);
      },
      pressing: () => false,
    },
    cursor: () => ({ ...state.at }),
    delay: async () => {
      if (++state.waits === 1) state.at = { x: 130, y: 105 };
    },
  });
  await p.borrowDrag(
    { x: 100, y: 100 },
    { x: 200, y: 100 },
    async () => {},
    async (from) => state.log.push(["drag", from.x, from.y, state.at.x]),
  );
  assert.deepEqual(state.log, [
    ["move", 100, 100],
    ["move", 100, 100],
    ["drag", 100, 100, 100],
    ["move", 10, 10],
  ]);

  // Restore move failure after successful drag does not fail the drag;
  // restore move failure after failed drag preserves the original drag error.
  for (const dragFails of [false, true]) {
    let moves = 0;
    const p2 = new Pointer({
      driver: {
        move() {
          if (++moves === 2) throw Error("restore blocked");
        },
        pressing: () => false,
      },
      cursor: () => ({ x: 100, y: 100 }),
      delay: async () => {},
    });
    const run = p2.borrowDrag(
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      async () => {},
      async () => {
        if (dragFails) throw Error("drag failed");
      },
    );
    if (dragFails) await assert.rejects(run, /drag failed/);
    else await run;
  }
});

// ---------------------------------------------------------------------------
// 8. Post-audit hardening regressions (C2, H5, H4, L1, M6)
// ---------------------------------------------------------------------------

test("C2: Windows drag with modifiers never triggers driver.typing() false takeover, while real keys still pause", async () => {
  const h = makeWindowsHarness();
  h.state.trackKeyboardState = true;
  await withNative("win32", h.koffi, async (driver) => {
    const noWait = async () => {};
    let checksDuringDrag = 0;

    // During Shift+drag, Windows reports VK_SHIFT (16) and VK_LSHIFT (0xa0) down.
    // driver.typing() MUST stay false so check() never false-pauses.
    await driver.drag(
      { x: 10, y: 20 },
      { x: 150, y: 20 },
      {
        modifiers: ["shift"],
        steps: 4,
        delay: noWait,
        check() {
          checksDuringDrag++;
          if (h.state.downVks.has(16)) {
            assert.equal(h.state.downVks.has(0xa0), true);
            assert.equal(
              driver.typing(),
              false,
              "synthetic Shift must not trigger typing()",
            );
            assert.deepEqual(driver.heldKeys(), []);
          }
        },
      },
    );
    assert.ok(checksDuringDrag >= 5);
    assert.equal(h.state.downVks.size, 0, "all synthetic keys released");

    // Once drag finishes, synthetic exemption is cleared: real Shift press triggers typing().
    h.state.downVks.add(16);
    h.state.downVks.add(0xa0);
    assert.equal(driver.typing(), true);
    h.state.downVks.clear();

    // A real user key (e.g. Escape = 27) pressed mid-drag STILL triggers typing() -> takeover,
    // and drag releases mouseUp + Shift up cleanly.
    let stepChecks = 0;
    await assert.rejects(
      driver.drag(
        { x: 10, y: 20 },
        { x: 150, y: 20 },
        {
          modifiers: ["shift"],
          steps: 6,
          delay: noWait,
          check() {
            if (++stepChecks === 3) h.state.downVks.add(27);
            if (driver.typing()) throw Error("Paused · You took control");
          },
        },
      ),
      /You took control/,
    );
    assert.equal(h.state.downVks.has(16), false, "Shift released on takeover");
    assert.equal(
      h.state.downVks.has(0xa0),
      false,
      "LShift released on takeover",
    );
    h.state.downVks.clear();
  });
});

test("H5: Linux X11 click/scroll with modifiers releases best-effort if keydown fails or aborts mid-press", async () => {
  // Abort triggered during keydown: keydown finishes without signal kill, then keyup runs in reverse order.
  const calls = [];
  const ac = new AbortController();
  const x11 = linux({}, async (file, args, _stdin, sig) => {
    calls.push([file, args, sig]);
    if (args[0] === "keydown" && args[1] === "ctrl") {
      assert.equal(sig, undefined, "keydown must not receive abortable signal");
      ac.abort();
    }
  });
  await assert.rejects(x11.click({}, "left", 1, ac.signal, ["alt", "ctrl"]), {
    name: "AbortError",
  });
  assert.deepEqual(
    calls.map(([, args]) => args),
    [
      ["keydown", "alt"],
      ["keydown", "ctrl"],
      ["keyup", "ctrl"],
      ["keyup", "alt"],
    ],
  );

  // Error thrown by keydown on scroll still releases that modifier and earlier ones.
  const scrollCalls = [];
  const x11Fail = linux({}, async (_file, args) => {
    scrollCalls.push(args);
    if (args[0] === "keydown" && args[1] === "shift")
      throw Error("xdotool keydown error");
  });
  await assert.rejects(
    x11Fail.scroll(120, { modifiers: ["ctrl", "shift"] }),
    /xdotool keydown error/,
  );
  assert.deepEqual(scrollCalls, [
    ["keydown", "ctrl"],
    ["keydown", "shift"],
    ["keyup", "shift"],
    ["keyup", "ctrl"],
  ]);
});

test("H4: GNOME Wayland explicitly rejects middle_click, drag, modifiers, dx scroll, and unknown keys, and maps Pro Keys", async (t) => {
  const sent = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), {
      write(line) {
        const msg = JSON.parse(line);
        sent.push(msg);
        queueMicrotask(() => {
          if (msg.op === "start") {
            child.say({
              id: msg.id,
              monitor: { x: 0, y: 0, width: 1920, height: 1080 },
            });
          } else {
            child.say({ id: msg.id });
          }
        });
      },
      end() {
        setImmediate(() => child.emit("close"));
      },
    });
    child.kill = () => setImmediate(() => child.emit("close"));
    child.say = (msg) =>
      child.stdout.emit("data", Buffer.from(JSON.stringify(msg) + "\n"));
    queueMicrotask(() => child.say({ event: "ready" }));
    return child;
  };
  const driver = gnome({ spawn });
  t.after(() => driver.close());
  await driver.open();
  sent.length = 0;

  await assert.rejects(
    driver.drag({ x: 10, y: 10 }, { x: 100, y: 100 }),
    /Dragging is not supported on GNOME Wayland/,
  );
  await assert.rejects(
    driver.click({ x: 10, y: 10 }, "middle", 1),
    /Middle click is not supported on GNOME Wayland/,
  );
  await assert.rejects(
    driver.click({ x: 10, y: 10 }, "left", 1, undefined, ["shift"]),
    /Modifier clicks are not supported on GNOME Wayland/,
  );
  await assert.rejects(
    driver.scroll(0, { dx: 120 }),
    /Horizontal scrolling is not supported on GNOME Wayland/,
  );
  await assert.rejects(
    driver.scroll(120, { modifiers: ["ctrl"] }),
    /Modifier scrolling is not supported on GNOME Wayland/,
  );
  assert.throws(() => driver.press(["not_a_real_key"]), /Unsupported shortcut/);
  assert.equal(
    sent.length,
    0,
    "rejected GNOME operations must not call portal",
  );

  await driver.press(["ctrl", "f5", "num0", "numenter", "num+", ";"]);
  assert.deepEqual(sent.at(-1).keys, [
    0xffe3,
    0xffc2,
    0xffb0,
    0xff8d,
    0xffab,
    ";",
  ]);
});

test("L1: macOS quartz synthetic drag/click/scroll modifiers post at session tap 1 so holdStartMs < 32 never triggers typing()", async () => {
  const h = makeMacHarness();
  await withNative("darwin", h.koffi, async (driver) => {
    h.resetIdle();
    await driver.drag(
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      {
        modifiers: ["shift"],
        steps: 3,
        holdStartMs: 10,
        holdEndMs: 10,
        delay: async () => {},
        check() {
          assert.equal(
            driver.typing(),
            false,
            "tap-1 synthetic modifier must not flip typing()",
          );
        },
      },
    );
    const keyEvents = h.events.filter((e) => e.kind === "key");
    assert.equal(keyEvents.length, 2);
    assert.ok(
      keyEvents.every((e) => e.place === 1),
      "synthetic drag modifiers must post on tap 1 (kCGSessionEventTap)",
    );
  });
});

test("M6: contextProvider forwards dynamic context across all 6 providers and is a no-op when empty or throwing", async () => {
  class Sock extends EventEmitter {
    readyState = 0;
    sent = [];
    open() {
      this.readyState = 1;
      this.emit("open");
    }
    close() {
      this.readyState = 3;
    }
    send(str) {
      this.sent.push(JSON.parse(str));
    }
  }
  const frame = "data:image/jpeg;base64,AA==";

  // 1. OpenAI (Responses API) + Google (ChatCompletions)
  const openaiBodies = [];
  const oa = new OpenAI(
    "k",
    {
      model: "gpt-6.1-terra",
      preferences: "Pref.",
      contextProvider: () => "ADOBE_PREMIERE_CTX",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => frame,
      act: assert.fail,
      error: assert.fail,
      done() {},
    },
    async (_u, init) => {
      openaiBodies.push(JSON.parse(init.body));
      const ev = {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "Done" }],
            },
          ],
        },
      };
      return new Response("data: " + JSON.stringify(ev) + "\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  );
  await oa.ask("Cut clip");
  assert.match(openaiBodies[0].instructions, /ADOBE_PREMIERE_CTX/);

  const googleBodies = [];
  const g = new Google(
    "AIzaTest",
    {
      model: "gemini-4-neon",
      preferences: "",
      contextProvider: () => {
        throw Error("boom");
      },
      arm() {},
      cancel() {},
      status() {},
      frame: async () => frame,
      act: assert.fail,
      error: assert.fail,
      done() {},
    },
    async (_u, init) => {
      googleBodies.push(JSON.parse(init.body));
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  );
  await g.ask("Hello");
  assert.equal(googleBodies.length, 1);

  // 2. Realtime (Live) sync contextProvider on open + dynamic update mid-session
  let liveCtx = "INITIAL_CTX";
  const live = new Live(
    "k",
    {
      preferences: "",
      contextProvider: () => liveCtx,
      status() {},
      done() {},
      error: assert.fail,
      cancel() {},
      frame: async () => frame,
      act: async () => {},
    },
    Sock,
  );
  live.ws.open();
  assert.match(live.ws.sent[0].session.instructions, /INITIAL_CTX/);
  liveCtx = "SWITCHED_CTX";
  await live.ask("Next");
  assert.ok(
    live.ws.sent[1].item.content.some((p) => p.text === "SWITCHED_CTX"),
  );
  live.close();

  // 3. Gemini Live sync contextProvider on setup + switch mid-session
  let gemCtx = "GEM_SETUP_CTX";
  const gem = new Gemini(
    "AIzaTest",
    {
      provider: "gemini",
      model: "gemini-4-live",
      preferences: "",
      contextProvider: () => gemCtx,
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      act: assert.fail,
      frame: async () => frame,
    },
    Sock,
  );
  const gemAsk = gem.ask("Play");
  gem.ws.open();
  assert.match(
    gem.ws.sent[0].setup.systemInstruction.parts[0].text,
    /GEM_SETUP_CTX/,
  );
  gemCtx = "GEM_TURN_CTX";
  gem.ws.emit("message", Buffer.from(JSON.stringify({ setupComplete: {} })));
  await gemAsk;
  assert.match(
    gem.ws.sent[1].clientContent.turns[0].parts[1].text,
    /GEM_TURN_CTX/,
  );
  gem.close();

  // 4. Codex Subscription
  class FakeCodex {
    reqs = [];
    async account() {
      return true;
    }
    async request(m, p) {
      this.reqs.push([m, p]);
      if (m === "model/list")
        return {
          data: [
            { model: "gpt-5", inputModalities: ["image"], isDefault: true },
          ],
        };
      if (m === "config/read") return { config: {} };
      if (m === "thread/start") return { thread: { id: "t1" } };
      if (m === "turn/start") return { turn: { id: "u1" } };
    }
    send() {}
    close() {}
  }
  const sub = new Subscription(
    "",
    {
      preferences: "",
      contextProvider: () => "CODEX_ADOBE_CTX",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      act: assert.fail,
      frame: async () => frame,
    },
    FakeCodex,
  );
  await sub.ask("Edit");
  const turnStart = sub.server.reqs.find(([m]) => m === "turn/start")[1];
  assert.ok(turnStart.input.some((i) => i.text === "CODEX_ADOBE_CTX"));
  sub.close();

  // 5. LocalVision
  const lvBodies = [];
  const lv = new LocalVision(
    "",
    {
      provider: "ollama",
      model: "qwen3-vl:2b-instruct",
      preferences: "Pref",
      contextProvider: () => "LOCAL_ADOBE_CTX",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      act: assert.fail,
      frame: async () => frame,
    },
    async (url, init) => {
      if (url.endsWith("/api/tags"))
        return Response.json({ models: [{ name: "qwen3-vl:2b-instruct" }] });
      if (url.endsWith("/api/show"))
        return Response.json({ capabilities: ["vision"] });
      lvBodies.push(JSON.parse(init.body));
      return Response.json({
        message: { content: JSON.stringify({ answer: "OK", steps: [] }) },
        done: true,
      });
    },
  );
  await lv.ask("Inspect");
  assert.match(lvBodies[0].messages[0].content, /LOCAL_ADOBE_CTX/);
  lv.close();
});
