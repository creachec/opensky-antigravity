// Concise co-editor system prompt block for Adobe After Effects and Premiere Pro.
// Returns "" with zero token overhead when no Adobe app is active or connected.

const { recipeCatalogSummary } = require("./recipes");

const APP_LABELS = {
  aftereffects: "Adobe After Effects",
  premiere: "Adobe Premiere Pro",
};

function normalizeAdobeApp(app) {
  return app === "aftereffects" || app === "premiere" ? app : null;
}

function adobePromptBlock({
  activeApp = null,
  connected = {},
  includeRecipes = true,
} = {}) {
  const app = normalizeAdobeApp(activeApp);
  const aeConnected = Boolean(connected?.aftereffects?.connected);
  const pproConnected = Boolean(connected?.premiere?.connected);

  if (!app && !aeConnected && !pproConnected) return "";

  const connectedApps = [];
  if (aeConnected) connectedApps.push("aftereffects");
  if (pproConnected) connectedApps.push("premiere");

  const statusParts = [];
  if (app) statusParts.push(`Active app: ${APP_LABELS[app]} (${app}).`);
  if (connectedApps.length) {
    statusParts.push(
      `Bridge live: ${connectedApps.join(", ")} (adobe_inspect & adobe_script ready).`,
    );
  } else {
    statusParts.push(
      "Adobe bridge not connected; use precision shortcuts, drag, and scroll.",
    );
  }

  const lines = [
    "ADOBE STUDIO CO-EDITOR MODE",
    statusParts.join(" "),
    "- Inspect first: call adobe_inspect FIRST (read-only, fast, no approval) before multi-step edits so you know exact comp/sequence dimensions, FPS, CTI time, layer indices, selected clips, effects, and markers instead of guessing from tiny UI pixels.",
    "- Script complex edits: prefer adobe_script (built-in recipe + params, or custom ExtendScript) for multi-layer, keyframe, expression, marker, transform, effect, and batch operations. ExtendScript is STRICTLY ES3: use var, function(){}, and for loops only — NEVER const, let, arrow functions (=>), template literals, trailing commas, or native JSON/Array.map. Return a plain object (`return { ok: true, ... };`); After Effects scripts auto-wrap in an UndoGroup (Ctrl+Z reverts the whole batch).",
    '- Precision pointer & timeline: use drag (x, y, toX, toY; optional button, modifiers like ["shift"], ["alt"], ["ctrl"], and durationMs) for smooth scrubby sliders, playhead scrubbing, clip trims, keyframe drags, and marquee selection. Use scroll with dx for horizontal timeline panning and modifiers: ["alt"] for timeline zoom at the pointer.',
    "- Key shortcuts: F9 (Easy Ease), ` (maximize/restore panel), \\ (Premiere fit timeline) / ; (AE fit timeline), Ctrl+K (Premiere cut/add edit), Ctrl+Shift+D (AE split layer), J/K/L (shuttle), I/O (mark in/out), U/P/S/R/T/A (AE keyframes/position/scale/rotation/opacity/anchor), PageUp/PageDown (AE prev/next frame), Alt+Scroll (timeline zoom), Shift+Drag (snap/constrain).",
  ];

  if (includeRecipes) {
    let summaryApp = app;
    if (!summaryApp) {
      if (aeConnected && !pproConnected) summaryApp = "aftereffects";
      else if (pproConnected && !aeConnected) summaryApp = "premiere";
    }
    const catalog = recipeCatalogSummary(summaryApp || undefined);
    if (catalog) {
      lines.push("Built-in adobe_script recipes (* = required):");
      lines.push(catalog);
    }
  }

  return lines.join("\n");
}

module.exports = { adobePromptBlock };
