// Distances use the logical screen coordinates reported by the desktop.
const limits = { sensitive: 5, standard: 10, controller: 16 };
function pointerMode(value, platform = process.platform) {
  if (typeof value === "string" && Object.hasOwn(limits, value)) return value;
  return platform === "win32" ? "standard" : "sensitive";
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// While executing, always measure from the intended position. An accepted
// offset must never let the next step drift farther from its target.
function movedDuringAction(mode, expected, current) {
  return distance(expected, current) > limits[pointerMode(mode)];
}

// Start fresh for each model wait. Only Controller follows gradual drift.
// Compare before following, and cap both the per-sample and total allowance
// so a long event-loop stall or a series of small moves can't hide a takeover.
function watchMovement(mode) {
  const limit = Math.max(6, limits[pointerMode(mode)]);
  let origin, anchor, previous;
  return (point, now = performance.now()) => {
    if (!origin) {
      origin = anchor = point;
      previous = now;
      return false;
    }
    const offset = distance(anchor, point);
    if (offset > limit) return true;
    if (mode === "controller") {
      if (distance(origin, point) > 64) return true;
      // Allow up to 25 logical pixels per second of slow stick drift.
      const allowance = Math.min(150, Math.max(0, now - previous)) / 40;
      previous = now;
      const fraction = offset ? Math.min(1, allowance / offset) : 0;
      anchor = {
        x: anchor.x + (point.x - anchor.x) * fraction,
        y: anchor.y + (point.y - anchor.y) * fraction,
      };
    }
    return false;
  };
}

// Windows sends a click wherever the cursor is. Use the user's tolerance to
// decide whether to retry a drifting pointer, never to accept a nearby click.
function alignWindowsPointer(target, current, screen, move, mode) {
  const atTarget = (p) => p.x === target.x && p.y === target.y;
  if (atTarget(current)) return;
  const physical = screen.dipToScreenPoint(target);
  move(physical);
  const observed = screen.getCursorScreenPoint();
  if (atTarget(observed)) return;
  if (mode && !movedDuringAction(mode, target, observed)) {
    move(physical);
    if (atTarget(screen.getCursorScreenPoint())) return;
  }
  throw Error("Paused · The pointer moved off target");
}

// Held down, these neither type, move nor change what another key does: locks,
// input method keys, F13 to F24, controller navigation, browser, volume, media
// and app keys, and codes without a meaning.
const idleKeys = [
  ...[0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1c, 0x1d, 0x1e, 0x1f],
  ...[0x29, 0x2a, 0x2b, 0x2c, 0x2f, 0x5e, 0x5f],
  ...Array.from({ length: 0xa0 - 0x7c }, (_, i) => 0x7c + i),
  ...Array.from({ length: 0xba - 0xa6 }, (_, i) => 0xa6 + i),
];
// An input method, a media driver or a macro pad can leave one of them reported
// down indefinitely. Only discount a state that predates the request. The first
// release or fresh press ends the exception.
function windowsKeyboard(read) {
  const latched = new Set();
  let before = new Set();
  function held(key) {
    const state = read(key);
    if (state >= 0) before.delete(key);
    if (!latched.has(key)) return state;
    if (state < 0 && !(state & 1)) return 0;
    latched.delete(key);
    return state;
  }
  held.begin = () => {
    latched.clear();
    before = new Set();
    for (const key of idleKeys) if (read(key) < 0) latched.add(key);
    for (const key of windowsKeys(held)) before.add(key);
  };
  // Is another key still down from before the request? Then nobody pressed it
  // to take over. It would still change what Opensky types, so the pause stays.
  held.stuck = () => [...windowsKeys(held)].some((key) => before.has(key));
  return held;
}

function* windowsKeys(held, ignored) {
  for (let vk = 8; vk <= 0xe2; vk++) {
    // VK_GAMEPAD_A through VK_GAMEPAD_RIGHT_THUMBSTICK_LEFT are controller
    // states. A separately mapped keyboard key still counts as typing.
    if (vk >= 0xc3 && vk <= 0xda) continue;
    // Only some keyboards have the last two: 0xdf is ! on a French one and
    // 0xe2 the key beside its left Shift. In between, no key has a character.
    if (vk === 0xe0 || vk === 0xe1) continue;
    if (ignored?.has(vk)) continue;
    if (held(vk) < 0) yield vk;
  }
}
function windowsTyping(held, ignored) {
  return !windowsKeys(held, ignored).next().done;
}

// Encode a virtual-desktop pixel into Windows' 0..65535 absolute range.
// Rounding up lands on the same pixel when Windows rounds down.
function windowsVirtualPoint({ x, y }, [left, top, width, height]) {
  const step = (value, size) => {
    if (!Number.isFinite(value) || !Number.isFinite(size) || size <= 0)
      throw Error("Display changed. Ask again.");
    const encoded = Math.ceil((value * 65536) / size);
    // The virtual desktop can change after the monitor was checked. Never
    // send a point that Windows would clamp or round onto a different pixel.
    if (
      !(value >= 0 && value < size) ||
      encoded >= 65536 ||
      Math.floor((encoded * size) / 65536) !== value
    )
      throw Error("Display changed. Ask again.");
    return encoded;
  };
  return { dx: step(x - left, width), dy: step(y - top, height) };
}

// Single 40-byte Windows MOUSEINPUT record at absolute virtual-desktop pixels
// (MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK = 0xc001)
// combined with any optional button or wheel flags.
function windowsMouseEvent({ x, y }, area, flags = 0, mouseData = 0) {
  const { dx, dy } = windowsVirtualPoint({ x, y }, area);
  const event = Buffer.alloc(40);
  event.writeInt32LE(dx, 8);
  event.writeInt32LE(dy, 12);
  event.writeUInt32LE(mouseData >>> 0, 16);
  event.writeUInt32LE((0xc001 | flags) >>> 0, 20);
  return event;
}

// Windows wheel MOUSEINPUT buffer: vertical (0x0800) and/or horizontal (0x1000).
function windowsWheelEvent(dy, dx = 0) {
  const parts = [];
  if (dy) {
    const event = Buffer.alloc(40);
    event.writeUInt32LE(-dy >>> 0, 16);
    event.writeUInt32LE(0x0800, 20);
    parts.push(event);
  }
  if (dx) {
    const event = Buffer.alloc(40);
    event.writeUInt32LE(dx >>> 0, 16);
    event.writeUInt32LE(0x1000, 20);
    parts.push(event);
  }
  return parts.length ? Buffer.concat(parts) : Buffer.alloc(0);
}

// Smooth ease-in-out cubic drag waypoints from `from` to `to` in integer screen
// pixels, starting near `from` and always ending at exact `{ x: to.x, y: to.y }`.
function windowsDragPath(from, to, { durationMs = 320, steps } = {}) {
  if (!from || !to || ![from.x, from.y, to.x, to.y].every(Number.isFinite))
    throw Error("Invalid drag coordinates.");
  const fx = Math.round(from.x);
  const fy = Math.round(from.y);
  const tx = Math.round(to.x);
  const ty = Math.round(to.y);
  if (fx === tx && fy === ty) return [{ x: tx, y: ty }];
  const count =
    steps !== undefined
      ? Math.min(80, Math.max(1, Math.round(Number(steps) || 1)))
      : Math.min(
          80,
          Math.max(
            8,
            Math.round(
              (Number.isFinite(durationMs) && durationMs > 0
                ? durationMs
                : 320) / 16,
            ),
          ),
        );
  const points = [];
  for (let i = 1; i <= count; i++) {
    if (i === count) {
      points.push({ x: tx, y: ty });
      continue;
    }
    const t = i / count;
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    points.push({
      x: Math.round(fx + (tx - fx) * eased),
      y: Math.round(fy + (ty - fy) * eased),
    });
  }
  return points;
}

const dragButtons = new Set(["left", "right", "middle"]);

// Deterministic drag state machine shared across OS drivers and unit tests.
// Guarantees mouse button UP and reverse-order modifier UP in `finally` even on
// AbortSignal cancellation, takeover checks, or driver errors.
function createDragExecutor({
  resolveModifiers = (list) => list ?? [],
  validateBefore,
  keyDown = () => {},
  keyUp = () => {},
  mouseDown,
  mouseMove,
  mouseUp,
  afterRelease,
}) {
  return async function drag(from, to, options = {}) {
    const {
      button = "left",
      modifiers = [],
      durationMs = 320,
      steps,
      holdStartMs = 45,
      holdEndMs = 35,
      signal,
      check,
      delay = require("node:timers/promises").setTimeout,
    } = options;

    signal?.throwIfAborted();
    if (!dragButtons.has(button)) throw Error("Unsupported mouse button");
    const resolvedMods = resolveModifiers(modifiers);
    const points = windowsDragPath(from, to, { durationMs, steps });
    const startPoint = { x: Math.round(from.x), y: Math.round(from.y) };
    const state = await validateBefore?.(
      startPoint,
      points.at(-1),
      button,
      points,
    );
    await check?.();
    signal?.throwIfAborted();

    const sleep = async (ms) => {
      if (!(ms > 0)) return;
      await delay(ms, undefined, signal ? { signal } : undefined);
    };

    const startHold =
      Number.isFinite(holdStartMs) && holdStartMs >= 0 ? holdStartMs : 45;
    const endHold =
      Number.isFinite(holdEndMs) && holdEndMs >= 0 ? holdEndMs : 35;
    const totalDuration =
      Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 320;
    const stepMs = Math.max(4, Math.round(totalDuration / points.length));

    let mask = 0;
    const heldMods = [];
    let buttonDown = false;
    let lastPoint = startPoint;
    let primaryError;
    let cleanupError;

    try {
      for (const mod of resolvedMods) {
        signal?.throwIfAborted();
        const flag = typeof mod === "object" && mod ? (mod.flag ?? 0) : 0;
        const nextMask = mask | flag;
        mask = nextMask;
        // Register before dispatching keyDown so `finally` always attempts a
        // best-effort release even if keyDown throws or aborts mid-send.
        heldMods.unshift(mod);
        await keyDown(mod, nextMask, state);
        signal?.throwIfAborted();
      }

      signal?.throwIfAborted();
      // Register before dispatching mouseDown so `finally` always attempts a
      // best-effort mouseUp even if mouseDown fails after entering the OS queue.
      buttonDown = true;
      await mouseDown(startPoint, button, mask, state);
      signal?.throwIfAborted();

      if (startHold > 0) await sleep(startHold);
      signal?.throwIfAborted();
      await check?.();

      for (let i = 0; i < points.length; i++) {
        signal?.throwIfAborted();
        await check?.();
        const pt = points[i];
        await mouseMove(pt, button, mask, state);
        lastPoint = pt;
        if (i < points.length - 1) await sleep(stepMs);
      }

      if (endHold > 0) await sleep(endHold);
      signal?.throwIfAborted();
      await check?.();
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      if (buttonDown) {
        try {
          await mouseUp(lastPoint, button, mask, state);
        } catch (error) {
          cleanupError ??= error;
        } finally {
          buttonDown = false;
        }
      }
      for (const mod of heldMods) {
        const flag = typeof mod === "object" && mod ? (mod.flag ?? 0) : 0;
        mask &= ~flag;
        try {
          await keyUp(mod, mask, state);
        } catch (error) {
          cleanupError ??= error;
        }
      }
      try {
        await afterRelease?.(button, state);
      } catch (error) {
        cleanupError ??= error;
      }
    }
    if (!primaryError && cleanupError) throw cleanupError;
  };
}

// MOUSEINPUT records: one that places the pointer, then each press and release.
// Works for left (0x0002 -> 0x0004), right (0x0008 -> 0x0010), and middle
// (0x0020 -> 0x0040) since each release flag is `flag * 2`.
function windowsClick({ x, y }, area, flag, count) {
  const { dx, dy } = windowsVirtualPoint({ x, y }, area);
  const flags = [0xc001]; // Move, absolute, all displays.
  for (let i = 0; i < count; i++) flags.push(flag, flag * 2);
  const events = Buffer.alloc(flags.length * 40);
  flags.forEach((value, i) => {
    if (!i) {
      events.writeInt32LE(dx, 8);
      events.writeInt32LE(dy, 12);
    }
    events.writeUInt32LE(value, i * 40 + 20);
  });
  return events;
}

// Counts how often a mouse button went down, whoever asks about it. Windows says
// once if a button was pressed since the last look, even if it's up again.
function countPresses(read, now = () => performance.now()) {
  const buttons = [1, 2, 4, 5, 6];
  const down = new Set();
  let count = 0;
  function held(key) {
    const state = read(key);
    if (!buttons.includes(key)) return state;
    if (state & 1 || (state < 0 && !down.has(key))) count++;
    if (state < 0) down.add(key);
    else down.delete(key);
    return state;
  }
  held.clicks = () => {
    buttons.forEach(held);
    return count;
  };
  // Opensky just sent a double click with this button. Windows gets to the
  // second half a moment after the first, so a look could come in between and
  // take it for a click of the person. Wait here until Windows is done, and
  // count both as one press. Whatever comes after that is the person's.
  held.twice = (key) => {
    const first = count + 1,
      last = now() + 25;
    let end = last;
    while (count <= first && now() < end) {
      held(key);
      if (count === first && end === last) end = Math.min(last, now() + 3);
    }
    if (count > first) count = first;
  };
  return held;
}

// Counts how often a key went down. Shift, Ctrl, Alt and the Windows key do
// nothing by themselves. Opensky's own keys are up again before anyone looks.
const modifiers = new Set([
  16, 17, 18, 91, 92, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5,
]);
function countStrokes(held) {
  let down = new Set(),
    count = 0;
  return () => {
    const now = new Set(windowsKeys(held));
    for (const key of now) if (!down.has(key) && !modifiers.has(key)) count++;
    down = now;
    return count;
  };
}

// While the keyboard moves from one app to another, Windows names no window in
// front, and often the taskbar in between. That usually takes less than 15 ms and
// isn't a person taking over, so look again for a moment. Nothing may be sent
// until a window is back, and the caller decides if it's the right one. `check`
// runs after every pause and throws if someone takes over meanwhile. `passing`
// tells which windows only pass through, unless it's the `expected` one.
async function foreground(
  active,
  check,
  delay = require("node:timers/promises").setTimeout,
  { expected, passing = () => false } = {},
) {
  const deadline = performance.now() + 400;
  for (;;) {
    const window = active();
    if (
      (window && (window === expected || !passing(window))) ||
      performance.now() >= deadline
    )
      return window;
    await delay(5);
    await check();
  }
}

// Notepad can repeat the last VK_PACKET character in a burst. Give the
// receiving window time to process each code point, including surrogate pairs.
// The caller must supply the window selected before any approval wait.
async function typeWindowsText(text, driver, check, delay, target) {
  const characters = [...text.replace(/\r\n?/g, "\n")];
  async function checkTarget() {
    await check();
    const { active, passing } = driver;
    const now =
      target &&
      (await foreground(active, check, delay, { expected: target, passing }));
    if (!target || now !== target)
      throw Error("Paused · The target changed. Ask again.");
  }
  let restore;
  try {
    if (characters.length && driver.literal) {
      await checkTarget();
      restore = driver.literal();
    }
    // Focus can move while Windows checks the input method.
    for (const character of characters) {
      await checkTarget();
      await driver.type(character);
      await delay(15);
    }
    // The app can still be busy with the last characters.
    if (restore) await delay(100);
  } finally {
    restore?.();
  }
}

// Split text into key events for a Mac, in parts of at most 60 characters. The
// caller checks the window before each part. Calculator and other apps without
// a text box read only the first character of an event, so short text and
// numbers get an event for each. Long text would arrive too slowly that way.
// A line break or tab on its own could press a button, so it stays with its
// neighbors. Emoji, accents and joined letters are never cut, unless one is
// longer than the 20 code units that macOS accepts.
//
// No event starts with a space if there's another way. macOS takes two such
// events in a row for a double space. It can turn that into a full stop, and in
// Mail and Safari the text after it arrives first. Only a gap of more than 17
// spaces needs one. From the second one on, each is a part of its own. After a
// double space a new event starts, or Mail keeps only one of the two.
function* macText(text) {
  const segments = new Intl.Segmenter("und", { granularity: "grapheme" });
  const pieces = [...segments.segment(text)].flatMap(({ segment }) =>
    segment.length > 20 ? segment.match(/.{1,10}/gsu) : segment,
  );
  const alone =
    !/\p{Cc}/u.test(text) && (pieces.length <= 60 || !/\p{L}/u.test(text));
  const size = (value) => [...value].length;
  const isControl = (piece) => /^\p{Cc}+$/u.test(piece);
  const events = [];
  for (const piece of pieces) {
    const control = isControl(piece),
      space = piece === " ";
    const last = events.at(-1);
    const joined = (last?.join("") ?? "") + piece;
    if (
      last &&
      (!alone || space) &&
      (space || control || !last.join("").endsWith("  ")) &&
      // Leave room for a space and a line break after it.
      joined.length <= (control ? 20 : space ? 18 : 17) &&
      (size(joined) <= 12 || control || space)
    ) {
      last.push(piece);
      continue;
    }
    // Take the character before the gap along.
    const from = space
      ? last?.findLastIndex((before) => before !== " " && !isControl(before))
      : 0;
    events.push([...(from > 0 ? last.splice(from) : []), piece]);
  }
  let part = [],
    total = 0,
    gap = false;
  for (const event of events) {
    const again = gap && event[0] === " ";
    const length = size(event.join(""));
    if (part.length && (again || total + length > 60)) {
      yield part;
      part = [];
      total = 0;
    }
    part.push(event.join(""));
    total += length;
    gap = event[0] === " ";
    if (!again) continue;
    yield part;
    part = [];
    total = 0;
  }
  if (part.length) yield part;
}
// How long to wait after a part. The next one can start with a space as well,
// and macOS first has to be done with this one.
const macRest = (part) => (part.at(-1).startsWith(" ") ? 100 : 12);

// Windows fires on key down. Only keys held at the first sample may
// remain down, and each loses its exception as soon as it's released.
async function waitForRelease(
  held,
  allowed,
  {
    signal,
    interrupted,
    ready = () => true,
    delay = require("node:timers/promises").setTimeout,
    now = () => performance.now(),
  },
) {
  let remaining = new Set(allowed);
  const deadline = now() + 600;
  for (;;) {
    signal.throwIfAborted();
    const down = [...windowsKeys(held)];
    if (
      now() >= deadline ||
      interrupted() ||
      [1, 2, 4, 5, 6].some((button) => held(button) < 0) ||
      down.some((key) => !remaining.has(key))
    )
      throw Error("Paused · You took control");
    if (!down.length && ready()) return;
    remaining = new Set(down);
    await delay(12);
  }
}

function waitForApprovalRelease(held, options) {
  // Ctrl+Shift+Enter including the left and right modifier variants.
  return waitForRelease(held, [13, 16, 17, 0xa0, 0xa1, 0xa2, 0xa3], options);
}

// People who type fast press Enter before the last letter is up. `keys` are the
// ones that were down when they sent the command. All of them have to lift.
function waitForEnterRelease(held, { keys = [13], ...options }) {
  return waitForRelease(held, keys, options);
}

module.exports = {
  pointerMode,
  movedDuringAction,
  watchMovement,
  alignWindowsPointer,
  windowsKeys,
  windowsKeyboard,
  windowsTyping,
  windowsClick,
  windowsMouseEvent,
  windowsWheelEvent,
  windowsDragPath,
  createDragExecutor,
  countPresses,
  countStrokes,
  foreground,
  typeWindowsText,
  macText,
  macRest,
  waitForApprovalRelease,
  waitForEnterRelease,
};
