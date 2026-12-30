const { ipcRenderer } = require("electron");
const get = (id) => document.getElementById(id);

ipcRenderer.on("level", (_, level) =>
  document.dispatchEvent(new CustomEvent("level", { detail: level })),
);
const boxW = 320;
const boxH = 104;
const num = (value) => Number(value).toFixed(1);
// Draw the drag start dot, directional shaft, arrowhead and destination dot.
function drawDrag(image, marker) {
  const nw = image.naturalWidth;
  const nh = image.naturalHeight || Math.round(nw * 0.5);
  let scale = boxW / nw;
  let drawW = boxW;
  let drawH = nh * scale;
  let offsetX = 0;
  let offsetY = 0;
  if (drawH <= boxH) {
    offsetY = (boxH - drawH) / 2;
  } else if (Math.abs(marker.toY - marker.y) * scale <= boxH - 24) {
    const midY = ((marker.y + marker.toY) / 2) * scale;
    offsetY = Math.min(0, Math.max(boxH - drawH, boxH / 2 - midY));
  } else {
    scale = Math.min(boxW / nw, boxH / nh);
    drawW = nw * scale;
    drawH = nh * scale;
    offsetX = (boxW - drawW) / 2;
    offsetY = (boxH - drawH) / 2;
  }
  image.style.left = offsetX + "px";
  image.style.top = offsetY + "px";
  image.style.width = drawW + "px";
  image.style.height = drawH + "px";

  const clamp = (value, limit) => Math.min(limit, Math.max(0, value));
  const x1 = clamp(offsetX + marker.x * scale, boxW);
  const y1 = clamp(offsetY + marker.y * scale, boxH);
  const x2 = clamp(offsetX + marker.toX * scale, boxW);
  const y2 = clamp(offsetY + marker.toY * scale, boxH);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);

  const start = get("drag-start");
  start.setAttribute("cx", num(x1));
  start.setAttribute("cy", num(y1));
  const end = get("drag-end");
  end.setAttribute("cx", num(x2));
  end.setAttribute("cy", num(y2));

  let lineEndX = x2;
  let lineEndY = y2;
  const head = get("drag-head");
  if (dist >= 8) {
    const ux = dx / dist;
    const uy = dy / dist;
    const px = -uy;
    const py = ux;
    const tipX = x2 - ux * 4;
    const tipY = y2 - uy * 4;
    const baseX = tipX - ux * 8;
    const baseY = tipY - uy * 8;
    const leftX = baseX + px * 4.5;
    const leftY = baseY + py * 4.5;
    const rightX = baseX - px * 4.5;
    const rightY = baseY - py * 4.5;
    head.setAttribute(
      "points",
      `${num(tipX)},${num(tipY)} ${num(leftX)},${num(leftY)} ${num(rightX)},${num(rightY)}`,
    );
    head.hidden = false;
    if (dist > 14) {
      lineEndX = baseX;
      lineEndY = baseY;
    }
  } else {
    head.hidden = true;
  }

  for (const id of ["drag-halo", "drag-line"]) {
    const line = get(id);
    line.setAttribute("x1", num(x1));
    line.setAttribute("y1", num(y1));
    line.setAttribute("x2", num(lineEndX));
    line.setAttribute("y2", num(lineEndY));
  }
  get("ring").hidden = true;
  get("drag-overlay").hidden = false;
}
// Place the crop so its target sits in the middle, with a ring around it,
// or render a drag trajectory arrow when destination coordinates are present.
function frame(image, marker) {
  if (Number.isFinite(marker.toX) && Number.isFinite(marker.toY))
    return drawDrag(image, marker);
  get("drag-overlay").hidden = true;
  const scale = boxW / image.naturalWidth;
  const height = image.naturalHeight * scale;
  const top = Math.min(0, Math.max(boxH - height, boxH / 2 - marker.y * scale));
  image.style.top = top + "px";
  const ring = get("ring");
  ring.style.left = marker.x * scale + "px";
  ring.style.top = marker.y * scale + top + "px";
  const edge = (size) => Math.min(300, Math.max(40, size * scale + 14)) + "px";
  ring.style.width = edge(marker.w || 0);
  ring.style.height = edge(marker.h || 0);
  ring.hidden = false;
}
function renderAdobe(data) {
  const meta = get("adobe-meta");
  const codeEl = get("script-code");
  const adobe =
    data.adobe && typeof data.adobe === "object" ? data.adobe : null;
  if (adobe) {
    const appName = typeof adobe.app === "string" ? adobe.app.trim() : "";
    const highRisk = adobe.risk === "high";
    const undoable = Boolean(adobe.undoable);
    const undoKeys = data.platform === "darwin" ? "⌘Z" : "Ctrl+Z";
    const badgeLabel =
      typeof adobe.badgeText === "string"
        ? adobe.badgeText.trim()
        : highRisk
          ? "High-risk"
          : undoable
            ? `Undoable (${undoKeys})`
            : "";
    get("adobe-app").textContent = appName;
    get("adobe-app").hidden = !appName;
    get("adobe-sep").hidden = !(appName && badgeLabel);
    get("adobe-badge-text").textContent = badgeLabel;
    const mark = get("adobe-mark");
    mark.className = "st " + (highRisk ? "no" : "ok");
    mark.hidden = !badgeLabel;
    get("adobe-badge").hidden = !badgeLabel;
    meta.className = highRisk ? "high-risk" : "";
    meta.hidden = !(appName || badgeLabel);
  } else {
    meta.className = "";
    meta.hidden = true;
  }

  const codeText = typeof data.code === "string" ? data.code : "";
  const hasCode = codeText.length > 0;
  codeEl.textContent = codeText;
  codeEl.hidden = !hasCode;

  let detailsText = typeof data.details === "string" ? data.details : "";
  if (hasCode) {
    if (detailsText === codeText) detailsText = "";
    else if (detailsText.endsWith("\n" + codeText))
      detailsText = detailsText.slice(0, -(codeText.length + 1));
    if (!detailsText && adobe) {
      const lines = [];
      if (typeof adobe.label === "string" && adobe.label.trim())
        lines.push(adobe.label.trim());
      if (Array.isArray(adobe.reasons))
        for (const reason of adobe.reasons)
          if (typeof reason === "string" && reason.trim())
            lines.push("• " + reason.trim());
      detailsText = lines.join("\n");
    }
  }
  get("details").textContent = detailsText;
  get("details").hidden = !detailsText;
  return hasCode;
}
ipcRenderer.once("proposal", async (_, data) => {
  document.documentElement.lang = data.locale;
  if (data.platform !== "darwin") document.documentElement.classList.add("win");
  for (const key of ["title", "waiting", "how"])
    get(key).textContent = data[key] || "";
  const hasCode = renderAdobe(data);
  get("cancel").textContent = data.no;
  get("allow").textContent = data.yes;
  get("stop").setAttribute("aria-label", data.stop);
  get("wave").hidden = !data.spoken;
  if (data.picture) {
    const image = get("preview");
    image.src = data.picture;
    get("picture").hidden = false;
    try {
      await image.decode();
      if (!image.naturalWidth) throw Error("Empty preview");
      if (data.marker) frame(image, data.marker);
      else image.className = "whole";
    } catch {
      ipcRenderer.send("opensky:review", false);
      return;
    }
  }
  // Long text and scripts have to be read to their end before anyone can allow.
  const text = get("details");
  const codeEl = get("script-code");
  const scrollables = hasCode ? [text, codeEl] : [text];
  const unread = (el) =>
    !el.hidden && el.scrollHeight - el.clientHeight - el.scrollTop > 2;
  let doneReading = false;
  const read = () => {
    if (doneReading || scrollables.some(unread)) return;
    doneReading = true;
    for (const el of scrollables) el.onscroll = null;
    get("allow").disabled = false;
    get("how").textContent = data.how || "";
    ipcRenderer.send("opensky:read");
  };
  for (const [id, answer] of [
    ["allow", true],
    ["cancel", false],
    ["stop", "stop"],
  ])
    get(id).onclick = (event) => {
      if (event.isTrusted) ipcRenderer.send("opensky:review", answer);
    };
  ipcRenderer.send(
    "opensky:painted",
    Math.ceil(document.querySelector("main").getBoundingClientRect().height),
  );
  for (const el of scrollables) el.onscroll = read;
  // A line stays in view, so it's clear where to read on.
  ipcRenderer.on("page", (_, pages) => {
    const visible = scrollables.find((el) => !el.hidden) || scrollables[0];
    const target =
      pages < 0
        ? [...scrollables]
            .reverse()
            .find((el) => !el.hidden && el.scrollTop > 0) || visible
        : scrollables.find(unread) || scrollables.at(-1);
    target.scrollTop += pages * Math.max(24, target.clientHeight - 24);
  });
  read();
  if (!doneReading) get("how").textContent = data.scroll || "";
});
