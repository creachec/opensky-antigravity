const { parseRole } = require("./roles");
const { sanitizeGameName } = require("./meta");
const { buildProactiveWatchPrompt } = require("./prompts");

function defaultDelay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function defaultFrameDiff(prev, next) {
  if (prev === next) return false;
  if (Buffer.isBuffer(prev) && Buffer.isBuffer(next)) {
    return !prev.equals(next);
  }
  return true;
}

function normalizeAlertForDedup(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeContextChampion(raw) {
  if (typeof raw !== "string") return "";
  const unwrapped = raw
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/[,;]+$/g, "")
    .trim();
  if (!unwrapped || unwrapped.length > 32) return "";
  if (/[\\/?#=@:;<>`[\]{}|\r\n\u0000-\u001f\u007f]/.test(unwrapped)) {
    return "";
  }
  const safe = sanitizeGameName(unwrapped, { strict: false, maxLen: 32 });
  if (!safe) return "";
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ0-9 '&.-]{2,32}$/.test(safe)) return "";
  if (safe.split(" ").length > 3) return "";
  if (/^(?:unknown|desconhecido|none|null|n\/a|\?|-)$/i.test(safe)) {
    return "";
  }
  return safe;
}

function parseWatchResponse(rawReply) {
  const raw = typeof rawReply === "string" ? rawReply : "";
  if (!raw.trim()) {
    return { silent: true, urgent: false, text: "", context: null, raw };
  }

  let detectedRole = "";
  let detectedChampion = "";

  const ctxRegex = /\[CTX\s+([^\]]{1,120})\]/gi;
  const withoutCtx = raw
    .replace(ctxRegex, (_full, body) => {
      const roleMatch = /\brole\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s,;]+))/i.exec(
        body,
      );
      if (roleMatch) {
        const rawRole = roleMatch[1] || roleMatch[2] || roleMatch[3] || "";
        const parsedRole = parseRole(rawRole);
        if (parsedRole) detectedRole = parsedRole;
      }
      const champMatch =
        /\bchamp(?:ion)?\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\]]+?))(?=\s+\brole\s*=|$)/i.exec(
          body,
        );
      if (champMatch) {
        const rawChamp = champMatch[1] || champMatch[2] || champMatch[3] || "";
        const cleanChamp = sanitizeContextChampion(rawChamp);
        if (cleanChamp) detectedChampion = cleanChamp;
      }
      return " ";
    })
    .trim();

  const context =
    detectedRole || detectedChampion
      ? {
          ...(detectedRole ? { role: detectedRole } : {}),
          ...(detectedChampion ? { champion: detectedChampion } : {}),
        }
      : null;

  if (!withoutCtx || /^\[?SILENT\]?[\s.!]*$/i.test(withoutCtx)) {
    return { silent: true, urgent: false, text: "", context, raw };
  }

  let urgent = false;
  let text = withoutCtx;

  if (/^\[URGENT(?:E)?\]/i.test(text)) {
    urgent = true;
    text = text.replace(/^\[URGENT(?:E)?\][\s:!-]*/i, "").trim();
  } else if (
    /^(?:GANK!|RECUA!|PERIGO!|CUIDADO!|RETREAT!|BACK\s+OFF!|DANGER!)/i.test(
      text,
    )
  ) {
    urgent = true;
  }

  if (!text || /^\[?SILENT\]?[\s.!]*$/i.test(text)) {
    return { silent: true, urgent: false, text: "", context, raw };
  }

  return { silent: false, urgent, text, context, raw };
}

class LolCoachWatcher {
  constructor({
    captureFrame,
    analyzeFrame,
    buildPrompt,
    onAlert,
    onContextDetected,
    onError,
    frameDiff = defaultFrameDiff,
    intervalMs = 3000,
    minAlertGapMs = 10000,
    urgentGapMs = 4500,
    delay = defaultDelay,
    now = () => Date.now(),
  } = {}) {
    this.captureFrame = captureFrame;
    this.analyzeFrame = analyzeFrame;
    this.buildPrompt = buildPrompt;
    this.onAlert = onAlert;
    this.onContextDetected = onContextDetected;
    this.onError = onError;
    this.frameDiff = frameDiff;
    this.intervalMs =
      Number.isFinite(Number(intervalMs)) && Number(intervalMs) >= 0
        ? Number(intervalMs)
        : 3000;
    this.minAlertGapMs =
      Number.isFinite(Number(minAlertGapMs)) && Number(minAlertGapMs) >= 0
        ? Number(minAlertGapMs)
        : 10000;
    this.urgentGapMs =
      Number.isFinite(Number(urgentGapMs)) && Number(urgentGapMs) >= 0
        ? Number(urgentGapMs)
        : 4500;
    this.delay = delay;
    this.now = now;

    this._running = false;
    this._paused = false;
    this._generation = 0;
    this._controller = null;
    this._sleepController = null;
    this._loopPromise = null;
    this._startedAt = 0;
    this._lastFrame = null;
    this._lastAlert = "";
    this._lastNormalizedAlert = "";
    this._lastAlertAt = null;
  }

  isRunning() {
    return this._running;
  }

  isPaused() {
    return this._running && this._paused;
  }

  getLastAlert() {
    return this._lastAlert;
  }

  start() {
    if (this._running) return this._loopPromise;
    this._running = true;
    this._paused = false;
    this._generation += 1;
    this._startedAt = this.now();
    this._lastFrame = null;
    const gen = this._generation;
    const controller = new AbortController();
    this._controller = controller;
    this._loopPromise = this._runLoop(gen, controller.signal);
    return this._loopPromise;
  }

  stop() {
    if (!this._running && !this._controller) return;
    this._running = false;
    this._paused = false;
    this._generation += 1;
    const sleepCtrl = this._sleepController;
    this._sleepController = null;
    sleepCtrl?.abort();
    const ctrl = this._controller;
    this._controller = null;
    ctrl?.abort();
    this._lastFrame = null;
  }

  pause() {
    if (!this._running) return;
    this._paused = true;
  }

  resume() {
    if (!this._running || !this._paused) return;
    this._paused = false;
    const sleepCtrl = this._sleepController;
    this._sleepController = null;
    sleepCtrl?.abort();
  }

  async _wait(ms, parentSignal) {
    if (parentSignal.aborted || !this._running) return;
    const sleepCtrl = new AbortController();
    this._sleepController = sleepCtrl;
    const onParentAbort = () => sleepCtrl.abort();
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
    try {
      await this.delay(ms, sleepCtrl.signal);
    } catch {
      // Ignore abort errors from custom delay functions.
    } finally {
      parentSignal.removeEventListener("abort", onParentAbort);
      if (this._sleepController === sleepCtrl) {
        this._sleepController = null;
      }
    }
  }

  _shouldEmitAlert(parsed, at) {
    const normalized = normalizeAlertForDedup(parsed.text);
    if (!normalized) return false;

    if (this._lastAlertAt !== null) {
      const gap = at - this._lastAlertAt;
      const requiredGap = parsed.urgent ? this.urgentGapMs : this.minAlertGapMs;
      if (gap < requiredGap) return false;

      const dedupWindow = Math.max(this.minAlertGapMs * 3, 30000);
      if (normalized === this._lastNormalizedAlert && gap < dedupWindow) {
        return false;
      }
    }
    return true;
  }

  async _tick(gen, signal) {
    if (
      !this._running ||
      this._paused ||
      signal.aborted ||
      gen !== this._generation
    ) {
      return;
    }
    if (
      typeof this.captureFrame !== "function" ||
      typeof this.analyzeFrame !== "function"
    ) {
      return;
    }

    const frame = await this.captureFrame({ signal });
    if (
      !frame ||
      !this._running ||
      this._paused ||
      signal.aborted ||
      gen !== this._generation
    ) {
      return;
    }

    if (this._lastFrame !== null) {
      const diff = this.frameDiff(this._lastFrame, frame);
      const changed = typeof diff === "number" ? diff > 0 : Boolean(diff);
      if (!changed) return;
    }
    this._lastFrame = frame;

    const elapsedSec = Math.max(
      0,
      Math.floor((this.now() - this._startedAt) / 1000),
    );
    const prompt =
      typeof this.buildPrompt === "function"
        ? this.buildPrompt({ lastAlert: this._lastAlert, elapsedSec })
        : buildProactiveWatchPrompt({
            lastAlert: this._lastAlert,
            elapsedSec,
          });

    const rawReply = await this.analyzeFrame({
      image: frame,
      prompt,
      signal,
    });
    if (
      !this._running ||
      this._paused ||
      signal.aborted ||
      gen !== this._generation
    ) {
      return;
    }

    const parsed = parseWatchResponse(rawReply);

    if (parsed.context && typeof this.onContextDetected === "function") {
      try {
        await this.onContextDetected(parsed.context);
      } catch (err) {
        this.onError?.(err);
      }
    }

    if (parsed.silent) return;

    const at = this.now();
    if (!this._shouldEmitAlert(parsed, at)) return;

    this._lastAlert = parsed.text;
    this._lastNormalizedAlert = normalizeAlertForDedup(parsed.text);
    this._lastAlertAt = at;

    if (typeof this.onAlert === "function") {
      try {
        await this.onAlert({
          text: parsed.text,
          urgent: parsed.urgent,
          raw: parsed.raw,
          at,
          context: parsed.context,
        });
      } catch (err) {
        this.onError?.(err);
      }
    }
  }

  async _runLoop(gen, signal) {
    while (this._running && !signal.aborted && gen === this._generation) {
      if (!this._paused) {
        try {
          await this._tick(gen, signal);
        } catch (err) {
          if (!signal.aborted && this._running && gen === this._generation) {
            this.onError?.(err);
          }
        }
      }
      if (!this._running || signal.aborted || gen !== this._generation) break;
      await this._wait(this.intervalMs, signal);
    }
  }
}

module.exports = {
  LolCoachWatcher,
  parseWatchResponse,
  defaultFrameDiff,
  defaultDelay,
};
