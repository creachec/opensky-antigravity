// Bind once. No shell or helper process on the input path.
const ffi = require("koffi");
const {
  windowsKeys,
  windowsKeyboard,
  windowsTyping,
  windowsClick,
  windowsMouseEvent,
  createDragExecutor,
  countPresses,
  countStrokes,
  waitForApprovalRelease,
  waitForEnterRelease,
} = require("./input-guard");
const { normalizeShortcut } = require("./commands");
const { macKeys } = require("./mac-keys");
const mac = process.platform === "darwin";
const keys = {
  enter: [36, 13],
  tab: [48, 9],
  space: [49, 32],
  escape: [53, 27],
  backspace: [51, 8],
  delete: [117, 46],
  left: [123, 37],
  right: [124, 39],
  down: [125, 40],
  up: [126, 38],
  home: [115, 36],
  end: [119, 35],
  pageup: [116, 33],
  pagedown: [121, 34],
  primary: [55, 17],
  ctrl: [59, 17],
  shift: [56, 16],
  alt: [58, 18],
  meta: [55, 91],
  "-": [27, 189],
  "=": [24, 187],
  ",": [43, 188],
  ".": [47, 190],
  "/": [44, 191],
  "[": [33, 219],
  "]": [30, 221],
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
[
  0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32,
  9, 13, 7, 16, 6,
].forEach((code, i) => (keys[String.fromCharCode(97 + i)] = [code, 65 + i]));
[29, 18, 19, 20, 21, 23, 22, 26, 28, 25].forEach(
  (code, i) => (keys[i] = [code, 48 + i]),
);

const modifierFlags = {
  primary: 1 << 20,
  meta: 1 << 20,
  shift: 1 << 17,
  ctrl: 1 << 18,
  alt: 1 << 19,
};

function splitChord(value) {
  const parts = normalizeShortcut(value).split("+");
  // Preserve canonical trailing "num+" (e.g. "num+", "ctrl+num+") while still
  // rejecting malformed chords like "num++" or "ctrl+".
  if (parts.length >= 2 && parts.at(-1) === "" && parts.at(-2) === "num")
    parts.splice(-2, 2, "num+");
  return parts;
}

function resolveModifiers(list) {
  if (!list || !list.length) return [];
  if (!Array.isArray(list)) throw Error("Unsupported modifier");
  const seenCodes = new Set();
  const resolved = [];
  for (const item of list) {
    if (typeof item !== "string") throw Error("Unsupported modifier");
    const name = normalizeShortcut(item);
    if (!Object.hasOwn(modifierFlags, name))
      throw Error("Unsupported modifier");
    const code = keys[name][mac ? 0 : 1];
    if (seenCodes.has(code)) continue;
    seenCodes.add(code);
    resolved.push({ name, code, flag: modifierFlags[name] });
  }
  return resolved;
}

function withModifiers(mods, pressMod, releaseMod, run) {
  if (!mods.length) return run(0);
  let mask = 0;
  const heldMods = [];
  let result;
  let failed = false;
  let releaseError;
  try {
    for (const mod of mods) {
      const nextMask = mask | mod.flag;
      mask = nextMask;
      heldMods.unshift(mod);
      pressMod(mod, nextMask);
    }
    result = run(mask);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    for (const mod of heldMods) {
      mask &= ~mod.flag;
      try {
        releaseMod(mod, mask);
      } catch (error) {
        releaseError ??= error;
      }
    }
  }
  if (!failed && releaseError) throw releaseError;
  return result;
}

const macMouseButtons = {
  left: { down: 1, up: 2, dragged: 6, button: 0 },
  right: { down: 3, up: 4, dragged: 7, button: 1 },
  middle: { down: 25, up: 26, dragged: 27, button: 2 },
};

// Windows GetAsyncKeyState reports both generic and left/right VKs for
// synthetic modifiers sent via SendInput. Track all variants while a synthetic
// drag/click/scroll holds them so typing() never triggers a false takeover.
const windowsModifierAliases = {
  16: [16, 0xa0, 0xa1],
  17: [17, 0xa2, 0xa3],
  18: [18, 0xa4, 0xa5],
  91: [91, 92],
};

function quartz() {
  const lib = ffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const point = ffi.struct("SkyPoint", { x: "double", y: "double" });
  const mouse = lib.func("CGEventCreateMouseEvent", "void *", [
    "void *",
    "int",
    point,
    "int",
  ]);
  // The first distance has a place of its own. Apple silicon reads it from
  // somewhere else than the optional ones after it.
  const wheel = lib.func(
    "void *CGEventCreateScrollWheelEvent(void *, int, uint32_t, int32_t, ...)",
  );
  const keyboard = lib.func(
    "void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)",
  );
  const unicode = lib.func(
    "void CGEventKeyboardSetUnicodeString(void *, unsigned long, const void *)",
  );
  const flags = lib.func("void CGEventSetFlags(void *, uint64_t)");
  const field = lib.func(
    "void CGEventSetIntegerValueField(void *, int, int64_t)",
  );
  const post = lib.func("void CGEventPost(int, void *)");
  const release = lib.func("void CFRelease(void *)");
  const idle = lib.func(
    "double CGEventSourceSecondsSinceLastEventType(int, uint32_t)",
  );
  const held = lib.func("bool CGEventSourceButtonState(int, uint32_t)");
  const counter = lib.func(
    "uint32_t CGEventSourceCounterForEventType(int, uint32_t)",
  );
  const emit = (e, place = 0) => {
    post(place, e);
    release(e);
  };
  // Post synthetic modifier presses at tap 1 (kCGSessionEventTap, like type())
  // so CGEventSourceSecondsSinceLastEventType(1, 10) never mistakes them for
  // human typing even when holdStartMs < 32 ms.
  const key = (code, down, mask, place = 0) => {
    const e = keyboard(null, code, down);
    flags(e, mask);
    emit(e, place);
  };
  const resolveMacButton = (button = "left") => {
    if (!Object.hasOwn(macMouseButtons, button))
      throw Error("Unsupported mouse button");
    return macMouseButtons[button];
  };
  const drag = createDragExecutor({
    resolveModifiers,
    validateBefore: (_from, _to, button) => ({ btn: resolveMacButton(button) }),
    keyDown: (mod, mask) => key(mod.code, true, mask, 1),
    keyUp: (mod, mask) => key(mod.code, false, mask, 1),
    mouseDown(pt, _button, mask, { btn }) {
      const moved = mouse(null, 5, pt, 0);
      if (mask) flags(moved, mask);
      emit(moved);
      const down = mouse(null, btn.down, pt, btn.button);
      if (mask) flags(down, mask);
      field(down, 1, 1);
      emit(down);
    },
    mouseMove(pt, _button, mask, { btn }) {
      const dragged = mouse(null, btn.dragged, pt, btn.button);
      if (mask) flags(dragged, mask);
      emit(dragged);
    },
    mouseUp(pt, _button, mask, { btn }) {
      const up = mouse(null, btn.up, pt, btn.button);
      if (mask) flags(up, mask);
      field(up, 1, 1);
      emit(up);
    },
  });
  return {
    typing: () => idle(1, 10) < 0.032,
    pressing: () => [0, 1, 2].some((button) => held(1, button)),
    // How often a mouse button has gone down. Only the difference means something.
    clicks: () => [1, 3, 25].reduce((sum, type) => sum + counter(1, type), 0),
    // The same for keys. What Opensky types isn't in here.
    strokes: () => counter(1, 10),
    // Whether only the desktop, the Dock or the menu bar is there.
    bare: (p) => require("./controls/window-mac").bareAt(p),
    move: (p) => emit(mouse(null, 5, p, 0)),
    click(p, button = "left", count = 1, signal, modifiers = []) {
      signal?.throwIfAborted();
      const btn = resolveMacButton(button);
      const mods = resolveModifiers(modifiers);
      withModifiers(
        mods,
        (mod, mask) => key(mod.code, true, mask, 1),
        (mod, mask) => key(mod.code, false, mask, 1),
        (mask) => {
          for (let i = 1; i <= count; i++)
            for (const type of [btn.down, btn.up]) {
              const e = mouse(null, type, p, btn.button);
              if (mask) flags(e, mask);
              field(e, 1, i);
              emit(e);
            }
        },
      );
    },
    scroll(dy, options = {}) {
      const { dx = 0, modifiers = [] } = options || {};
      const mods = resolveModifiers(modifiers);
      if (!dy && !dx) return;
      withModifiers(
        mods,
        (mod, mask) => key(mod.code, true, mask, 1),
        (mod, mask) => key(mod.code, false, mask, 1),
        (mask) => {
          const e = dx
            ? wheel(null, 0, 2, -dy || 0, "int32_t", -dx)
            : wheel(null, 0, 1, -dy);
          if (mask) flags(e, mask);
          emit(e);
        },
      );
    },
    drag,
    // Where the last key of a shortcut is on this Mac's keyboard, and whether a
    // digit needs Shift there.
    ...macKeys(ffi),
    key,
    // Takes the key events that macText prepares. They enter after the hardware
    // (1), or `typing` above would take them for the person's own keys.
    type(events) {
      for (const text of events) {
        for (const down of [true, false]) {
          const e = keyboard(null, 0, down);
          flags(e, 0);
          unicode(e, text.length, Buffer.from(text, "utf16le"));
          emit(e, 1);
        }
      }
    },
  };
}
const blocked = "Windows blocked input to this window.";
function windows() {
  const lib = ffi.load("user32.dll");
  const move = lib.func("int SetCursorPos(int, int)");
  const getCursor = lib.func("int GetCursorPos(void *)");
  const monitor = lib.func("void *MonitorFromRect(const void *, uint32_t)");
  const info = lib.func("int GetMonitorInfoW(void *, void *)");
  const mouse = lib.func(
    "void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)",
  );
  const send = lib.func("uint32_t SendInput(uint32_t, const void *, int)");
  const active = lib.func("void *GetForegroundWindow()");
  const focus = lib.func("int SetForegroundWindow(void *)");
  const highest = lib.func("void *GetTopWindow(void *)");
  const below = lib.func("void *GetWindow(void *, uint32_t)");
  const long = lib.func("int32_t GetWindowLongW(void *, int)");
  const owner = lib.func("uint32_t GetWindowThreadProcessId(void *, void *)");
  const keyboardWindow = lib.func("int GetGUIThreadInfo(uint32_t, void *)");
  const layout = lib.func("void *GetKeyboardLayout(uint32_t)");
  // The same as a number, whose lowest part is the language.
  const language = lib.func("uintptr_t GetKeyboardLayout(uint32_t)");
  const scanCode = lib.func(
    "uint32_t MapVirtualKeyExW(uint32_t, uint32_t, void *)",
  );
  const keyFor = lib.func("int16_t VkKeyScanExW(uint16_t, void *)");
  const visible = lib.func("int IsWindowVisible(void *)");
  const minimized = lib.func("int IsIconic(void *)");
  const classOf = lib.func("int GetClassNameW(void *, void *, int)");
  const keyboard = windowsKeyboard(lib.func("int16_t GetAsyncKeyState(int)"));
  const held = countPresses(keyboard);
  const strokes = countStrokes(held);
  const metric = lib.func("int GetSystemMetrics(int)");
  // POINT is passed by value, as one number.
  const under = lib.func("void *WindowFromPoint(int64_t)");
  const ancestor = lib.func("void *GetAncestor(void *, uint32_t)");
  const system = ffi.load("kernel32.dll");
  const opened = system.func("void *OpenProcess(uint32_t, int, uint32_t)");
  const close = system.func("int CloseHandle(void *)");
  const security = ffi.load("advapi32.dll");
  const tokenOf = security.func(
    "int OpenProcessToken(void *, uint32_t, _Out_ void **)",
  );
  const tokenInfo = security.func(
    "int GetTokenInformation(void *, int, void *, uint32_t, void *)",
  );
  // How much Windows allows a program (its integrity level), or null.
  const rights = (pid) => {
    const program = opened(0x1000 /* QUERY_LIMITED_INFORMATION */, 0, pid);
    if (!program) return null;
    const token = [null];
    try {
      if (!tokenOf(program, 8 /* QUERY */, token)) return null;
      const label = Buffer.alloc(96),
        size = Buffer.alloc(4);
      if (!tokenInfo(token[0], 25 /* IntegrityLevel */, label, 96, size))
        return null;
      // The level is the last number of the answer.
      const end = size.readUInt32LE();
      return end >= 12 && end <= 96 ? label.readUInt32LE(end - 4) : null;
    } finally {
      if (token[0]) close(token[0]);
      close(program);
    }
  };
  const windowAt = ({ x, y }) =>
    under(
      BigInt.asIntN(64, (BigInt(y) << 32n) | BigInt.asUintN(32, BigInt(x))),
    );
  const own = rights(process.pid);
  // Windows drops input for an app with more rights, such as one that runs as
  // administrator, and still reports it as sent. While that app is in front,
  // this goes for every other window too.
  const mayUse = (...windows) => {
    // The foreground and target can belong to the same app. Check it once
    // here, but Windows can reuse its process ID before the next input.
    let checked;
    for (const window of windows) {
      const id = Buffer.alloc(4);
      if (own == null || !window || !owner(window, id)) continue;
      const pid = id.readUInt32LE();
      if (pid === checked) continue;
      if (rights(pid) > own) throw Error(blocked);
      checked = pid;
    }
  };
  const clip = lib.func("int ClipCursor(const void *)");
  const outer = lib.func("int GetWindowRect(void *, void *)");
  const attribute = ffi
    .load("dwmapi.dll")
    .func("int DwmGetWindowAttribute(void *, uint32_t, void *, uint32_t)");
  // Start and Search never close. Windows only stops drawing them.
  const cloaked = (window) => {
    const value = Buffer.alloc(4);
    return (
      !!window &&
      !attribute(window, 14 /* CLOAKED */, value, 4) &&
      value.readUInt32LE() > 0
    );
  };
  // Somebody can still go back to this window.
  const standing = (window) =>
    !!window && !!visible(window) && !minimized(window) && !cloaked(window);
  let pinned = false;
  const affinity = lib.func(
    "int GetWindowDisplayAffinity(void *, _Out_ uint32_t *)",
  );
  const place = lib.func(
    "int SetWindowPos(void *, void *, int, int, int, int, uint32_t)",
  );
  const device = lib.func(
    "int EnumDisplayDevicesW(const void *, uint32_t, void *, uint32_t)",
  );
  const className = (window) => {
    const name = Buffer.alloc(128);
    return name.toString("utf16le", 0, classOf(window, name, 64) * 2);
  };
  // The taskbar can have the keyboard while it moves between apps. Hidden
  // icons open in a separate window that belongs to the taskbar too.
  const taskbar = (name) =>
    /^(?:Shell_(?:Secondary)?TrayWnd|NotifyIconOverflowWindow|TopLevelWindowForOverflowXamlIsland)$/.test(
      name,
    );
  const rectangle = (buffer, at = 0) => {
    const [left, top, right, bottom] = [0, 4, 8, 12].map((n) =>
      buffer.readInt32LE(at + n),
    );
    return { x: left, y: top, width: right - left, height: bottom - top };
  };
  function monitorInfo({ x, y, width, height }, extended = false) {
    const rect = Buffer.alloc(16);
    [x, y, x + width, y + height].forEach((n, i) =>
      rect.writeInt32LE(n, 4 * i),
    );
    const handle = monitor(rect, 0); // No nearest-monitor fallback.
    const data = Buffer.alloc(extended ? 104 : 40); // MONITORINFOEXW or MONITORINFO
    data.writeUInt32LE(data.length);
    if (handle && info(handle, data)) return data;
  }
  // The box with the keyboard, if the app has a window for it.
  const focused = () => {
    const state = Buffer.alloc(72); // GUITHREADINFO
    state.writeUInt32LE(state.length);
    return keyboardWindow(0, state) && state.readBigUInt64LE(16);
  };
  // Is it a web page that gets the text? It can be inside another app's window.
  const inBrowser = () =>
    /^(?:Chrome_|Mozilla)/.test(className(focused() || active()));
  const inputMethod = ffi
    .load("imm32.dll")
    .func("void *ImmGetDefaultIMEWnd(void *)");
  const message = lib.func(
    "intptr_t SendMessageTimeoutW(void *, uint32_t, uintptr_t, intptr_t, uint32_t, uint32_t, void *)",
  );
  // Page Up through the arrows and Delete share scan codes with the keypad.
  // Without the extended flag, Num Lock makes Windows release Shift around them.
  // The Windows key and numpad divide (VK_DIVIDE = 111) have only extended codes.
  // Numpad Enter shares VK_RETURN (13) with Enter and sets extended per key press.
  const extended = new Set([33, 34, 35, 36, 37, 38, 39, 40, 46, 91, 111]);
  // The keyboard of the box that gets the key. In Notepad, its window can still
  // have another one.
  const typedOn = () => layout(owner(focused() || active(), null));
  // Web apps, games and remote desktops tell keys apart by their scan code. It
  // depends on the keyboard.
  const scan = (code) => scanCode(code, 0, typedOn()) & 0xff;
  function key(code, down, unicode = false, forceExtended = false) {
    // A key that is down has to come up again, whatever is in front by then.
    if (down) mayUse(active());
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(unicode ? 0 : code, 8);
    b.writeUInt16LE(unicode ? code : scan(code), 10);
    b.writeUInt32LE(
      (unicode ? 4 : forceExtended || extended.has(code) ? 1 : 0) |
        (down ? 0 : 2),
      12,
    );
    if (!send(1, b, 40)) throw Error(blocked);
  }
  const resolveMouseButton = (button = "left") => {
    if (button === "middle") return { down: 0x0020, up: 0x0040, vk: 4 };
    // With swapped mouse buttons, Windows also swaps what a program sends
    // for left and right, while middle is unaffected.
    const swapped = !!metric(23 /* SWAPBUTTON */);
    if (button === "right")
      return swapped
        ? { down: 0x0002, up: 0x0004, vk: 1 }
        : { down: 0x0008, up: 0x0010, vk: 2 };
    if (button === "left")
      return swapped
        ? { down: 0x0008, up: 0x0010, vk: 2 }
        : { down: 0x0002, up: 0x0004, vk: 1 };
    throw Error("Unsupported mouse button");
  };
  const syntheticKeys = new Set();
  const markSynthetic = (code, active) => {
    for (const vk of windowsModifierAliases[code] ?? [code]) {
      if (active) syntheticKeys.add(vk);
      else syntheticKeys.delete(vk);
    }
  };
  const drag = createDragExecutor({
    resolveModifiers,
    validateBefore(from, to, button) {
      const btn = resolveMouseButton(button);
      const area = [76, 77, 78, 79].map((index) => metric(index));
      // Verify both endpoints against the current virtual desktop before any input.
      windowsMouseEvent(from, area, btn.down);
      windowsMouseEvent(to, area, btn.up);
      mayUse(active(), windowAt(from), windowAt(to));
      return { area, btn };
    },
    keyDown(mod) {
      markSynthetic(mod.code, true);
      key(mod.code, true);
    },
    keyUp(mod) {
      try {
        key(mod.code, false);
      } finally {
        markSynthetic(mod.code, false);
      }
    },
    mouseDown(pt, _button, _mask, { area, btn }) {
      const event = windowsMouseEvent(pt, area, btn.down);
      if (!send(1, event, 40)) throw Error(blocked);
    },
    mouseMove(pt, _button, _mask, { area }) {
      const event = windowsMouseEvent(pt, area, 0);
      if (!send(1, event, 40)) throw Error(blocked);
    },
    mouseUp(pt, _button, _mask, { area, btn }) {
      let event;
      try {
        event = windowsMouseEvent(pt, area, btn.up);
      } catch {
        event = Buffer.alloc(40);
        event.writeUInt32LE(btn.up, 20);
      }
      if (!send(1, event, 40)) throw Error(blocked);
    },
    afterRelease() {
      syntheticKeys.clear();
      held.clicks();
    },
  });
  return {
    active,
    focus,
    passing: (window) => taskbar(className(window)),
    // Whether only the desktop or the taskbar is there.
    bare(p) {
      const window = windowAt(p);
      return (
        !window ||
        /^(?:Progman|WorkerW|Shell_(?:Secondary)?TrayWnd)$/.test(
          className(ancestor(window, 2 /* ROOT */)),
        )
      );
    },
    standing,
    cloaked,
    // The app window people see on top, which is the one they used last. Null
    // without one. The taskbar, Start and floating tools don't count.
    latest() {
      let window = highest(null);
      for (let i = 0; window && i < 1000; i++, window = below(window, 2)) {
        if (!standing(window)) continue;
        // Topmost, tool window, or one that never takes the keyboard.
        if (long(window, -20) & (8 | 0x80 | 0x08000000)) continue;
        const name = className(window);
        if (
          taskbar(name) ||
          /^(?:Progman|WorkerW|Windows\.UI\.Core\.CoreWindow)$/.test(name)
        )
          continue;
        const pid = Buffer.alloc(4);
        owner(window, pid);
        if (pid.readUInt32LE() !== process.pid) return window;
      }
      return null;
    },
    // The empty desktop. It covers every display.
    desktop: (window) =>
      !!window && /^(?:Progman|WorkerW)$/.test(className(window)),
    // Where a window is, in pixels. Null for the taskbar and the desktop, which
    // say nothing about the display somebody is using.
    frameOf(window) {
      if (
        !window ||
        /^(?:Progman|WorkerW|Shell_(?:Secondary)?TrayWnd)$/.test(
          className(window),
        )
      )
        return null;
      // The border you grab to resize is invisible, and it reaches onto the
      // next display when a window is maximized. Prefer the visible frame.
      for (const read of [
        (rect) => attribute(window, 9 /* EXTENDED_FRAME_BOUNDS */, rect, 16),
        (rect) => !outer(window, rect),
      ]) {
        const rect = Buffer.alloc(16);
        if (read(rect)) continue;
        const frame = rectangle(rect);
        if (frame.width > 0 && frame.height > 0) return frame;
      }
      return null;
    },
    typing: () => windowsTyping(held, syntheticKeys),
    beginInput: keyboard.begin,
    keyStuck: keyboard.stuck,
    pressing: () => [1, 2, 4].some((button) => held(button) < 0),
    clicks: () => held.clicks(),
    strokes,
    enterHeld: () => held(13) < 0,
    heldKeys: () => [...windowsKeys(held, syntheticKeys)],
    cursorPixels() {
      const p = Buffer.alloc(8);
      if (!getCursor(p)) throw Error("Paused · The target changed. Ask again.");
      return { x: p.readInt32LE(0), y: p.readInt32LE(4) };
    },
    // Electron rounds the size to whole DIPs. Use that estimate only to
    // identify the monitor, never to calculate an input coordinate.
    monitorPixels(estimate, scale = 1) {
      const data = monitorInfo(estimate);
      if (data) {
        const actual = rectangle(data, 4);
        if (
          actual.width > 0 &&
          actual.height > 0 &&
          Object.keys(actual).every(
            (k) => Math.abs(actual[k] - estimate[k]) <= Math.ceil(scale),
          )
        )
          return actual;
      }
      throw Error("Display changed. Ask again.");
    },
    // The number Windows gives the main display, or null if that's unclear.
    // Chromium numbers the screens it captures in the same order.
    primaryScreen() {
      const main = [];
      for (let i = 0; i < 64; i++) {
        const info = Buffer.alloc(840); // DISPLAY_DEVICEW
        info.writeUInt32LE(info.length);
        if (!device(null, i, info, 0)) break;
        // Switched on (1) and main (4).
        if ((info.readUInt32LE(324) & 5) === 5) main.push(i);
      }
      return main.length === 1 ? main[0] : null;
    },
    // Without DirectX, WebRTC identifies captures by their Windows
    // enumeration index. Match the selected monitor by its native name and
    // recheck the physical rectangle before accepting that index.
    screenNumber(bounds) {
      const data = monitorInfo(bounds, true);
      if (!data) return null;
      const { x, y, width, height } = bounds;
      if (
        [x, y, x + width, y + height].some(
          (n, i) => data.readInt32LE(4 + 4 * i) !== n,
        )
      )
        return null;
      const nameAt = (buf, at) =>
        buf.toString("utf16le", at, at + 64).split("\0")[0];
      const name = nameAt(data, 40);
      if (!name) return null;
      let found = null;
      for (let i = 0; i < 64; i++) {
        const output = Buffer.alloc(840);
        output.writeUInt32LE(output.length);
        if (!device(null, i, output, 0)) return found;
        if (!(output.readUInt32LE(324) & 1) || nameAt(output, 4) !== name)
          continue;
        if (found !== null) return null;
        found = i;
      }
      return null;
    },
    // Did Windows agree to leave this window out of pictures of the screen?
    leftOut(handle) {
      const value = [0];
      return (
        !!affinity(ffi.decode(handle, "void *"), value) && value[0] === 0x11
      );
    },
    // Exactly this many pixels. Without SWP_NOSENDCHANGING (0x400), Windows
    // applies its smallest size. It moves (2), raises (4) and activates (16)
    // nothing.
    resize: (handle, width, height) =>
      place(ffi.decode(handle, "void *"), null, 0, 0, width, height, 0x416),
    waitForApprovalRelease: (options) => waitForApprovalRelease(held, options),
    waitForEnterRelease: (options) => waitForEnterRelease(held, options),
    move: (p) => {
      if (!move(p.x, p.y)) throw Error(blocked);
    },
    // Keep the pointer on one spot for a moment. A click goes wherever it is
    // when the app gets to it, and a hand on the mouse would move that.
    pin({ x, y }) {
      const area = Buffer.alloc(16);
      [x, y, x + 1, y + 1].forEach((v, i) => area.writeInt32LE(v, i * 4));
      if (!clip(area)) throw Error("Paused · The target changed. Ask again.");
      pinned = true;
    },
    unpin() {
      if (pinned) clip(null);
      pinned = false;
    },
    // The click also carries its own position.
    click(p, button = "left", count = 1, signal, modifiers = []) {
      signal?.throwIfAborted();
      const btn = resolveMouseButton(button);
      const mods = resolveModifiers(modifiers);
      const area = [76, 77, 78, 79].map((index) => metric(index));
      const events = windowsClick(p, area, btn.down, count);
      mayUse(active(), windowAt(p));
      // Confirm the actual borrowed pixel after the final asynchronous check.
      // A local command at the person's own pointer never borrows it.
      if (pinned) {
        const at = this.cursorPixels();
        if (at.x !== p.x || at.y !== p.y)
          throw Error("Paused · The target changed. Ask again.");
      }
      withModifiers(
        mods,
        (mod) => {
          markSynthetic(mod.code, true);
          key(mod.code, true);
        },
        (mod) => {
          try {
            key(mod.code, false);
          } finally {
            markSynthetic(mod.code, false);
          }
        },
        () => {
          const size = events.length / 40;
          const accepted = send(size, events, 40);
          if (accepted !== size) {
            // A move followed by down/up pairs stops on a press at 2 or 4.
            // Try just its release before the pointer goes back.
            if (accepted > 0 && accepted < size && accepted % 2 === 0) {
              const at = accepted * 40;
              try {
                send(1, events.subarray(at, at + 40), 40);
              } catch {}
            }
            throw Error(blocked);
          }
          // Windows reports the button itself, whichever way they are swapped.
          if (count > 1) held.twice(btn.vk);
        },
      );
    },
    scroll(dy, options = {}) {
      const { dx = 0, modifiers = [] } = options || {};
      const mods = resolveModifiers(modifiers);
      if (!dy && !dx) return;
      mayUse(active(), windowAt(this.cursorPixels()));
      withModifiers(
        mods,
        (mod) => {
          markSynthetic(mod.code, true);
          key(mod.code, true);
        },
        (mod) => {
          try {
            key(mod.code, false);
          } finally {
            markSynthetic(mod.code, false);
          }
        },
        () => {
          if (dy) mouse(0x0800, 0, 0, -dy >>> 0, 0);
          if (dx) mouse(0x1000, 0, 0, dx >>> 0, 0);
        },
      );
    },
    drag,
    key: (code, down, _mask, forceExtended = false) =>
      key(code, down, false, forceExtended),
    // The usual key for / has # on a German keyboard, where / is Shift + 7. With
    // Ctrl or another key held, keep the usual one. Many apps go by its code.
    find(sign, usual, chord) {
      if (chord.length > 1 || !/^[=,./[\]`;'\\-]$/.test(sign)) return;
      const found = keyFor(sign.charCodeAt(), typedOn());
      const held = found >> 8;
      // No key has it, or it needs something other than Shift, Ctrl and Alt.
      if (held < 0 || held > 7) return;
      return {
        place: found & 0xff,
        shift: !!(held & 1),
        ctrl: !!(held & 2),
        alt: !!(held & 4),
      };
    },
    // The input methods for Japanese and for Chinese in Taiwan take their own
    // characters for the start of a word, also from another program. Enter would
    // then only confirm the word and send nothing. Switch one that's on off for
    // the text, and return how to switch it on again. Others leave it alone.
    literal() {
      const window = focused() || active();
      const keyboard = BigInt(language(owner(window, null)));
      if (![0x411n, 0x404n].includes(keyboard & 0xffffn)) return;
      const ime = inputMethod(window);
      const ask = (what, value) => {
        const answer = Buffer.alloc(8);
        // WM_IME_CONTROL. Don't wait for an app that hangs.
        message(ime, 0x283, what, value, 2, 100, answer);
        return answer.readUInt32LE();
      };
      if (!ime || !ask(5 /* GETOPENSTATUS */, 0)) return;
      ask(6 /* SETOPENSTATUS */, 0);
      return () => ask(6, 1);
    },
    type(value) {
      for (let i = 0; i < value.length; i++)
        // Browsers and apps built like one ignore this character. Return alone
        // could send a message before the rest of it is there.
        if (value[i] === "\n" && inBrowser()) driver.press("shift+enter");
        else
          for (const down of [true, false])
            key(value.charCodeAt(i), down, true);
    },
  };
}
const driver = mac ? quartz() : windows();
driver.keys = Object.freeze({ ...keys });
driver.createDragExecutor = createDragExecutor;
driver.press = (value) => {
  const chord = splitChord(value);
  if (
    chord.length > 5 ||
    chord.some(
      (k, i) =>
        !Object.hasOwn(keys, k) ||
        (i < chord.length - 1 && !Object.hasOwn(modifierFlags, k)),
    )
  )
    throw Error("Unsupported shortcut");
  const last = chord.at(-1);
  const found = driver.find?.(last, keys[last][0], chord);
  for (const k of ["ctrl", "alt", "shift"])
    if (found?.[k] && !chord.includes(k)) chord.splice(-1, 0, k);
  const code = (k) =>
    found && k === last ? found.place : keys[k][mac ? 0 : 1];
  let mask = 0;
  const held = [];
  let releaseError;
  try {
    for (const k of chord) {
      const flags = mask | (modifierFlags[k] || 0);
      driver.key(code(k), true, flags, k === "numenter");
      mask = flags;
      held.unshift(k);
    }
  } finally {
    for (const k of held) {
      mask &= ~(modifierFlags[k] || 0);
      try {
        driver.key(code(k), false, mask, k === "numenter");
      } catch (error) {
        // Attempt every remaining release without masking a failed press.
        releaseError ??= error;
      }
    }
  }
  if (releaseError) throw releaseError;
};
module.exports = driver;
