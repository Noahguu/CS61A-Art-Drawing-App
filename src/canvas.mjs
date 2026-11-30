// The canvas animation loop. The renderer is kept out of Lustre's virtual DOM:
// Gleam computes the full curve of every path once (whenever the code or
// `shape_slider` changes) and pushes it here via `setDrawing`. A single
// requestAnimationFrame loop owns the clock and, each frame, reveals a growing
// prefix of the precomputed points straight to the 2D context. So per frame
// there is no geometry work and no vdom diffing — just canvas strokes — which
// is what lets many paths animate at high frames per second.
//
// Values cross the Gleam/JS boundary directly — no JSON: a Gleam record arrives
// as an object with named fields, and a Gleam list is iterable.
//
// Paint fills live on a low-resolution offscreen layer (see FILL_MAX) and are
// rebuilt only when seeds/geometry change — never every animation frame.


let canvas = null;
let ctx = null;
// { paths: [{ pts: Float64Array [x0,y0,...], thickness, color, start, end }] }
let drawing = null;
let rate = 1; // a multiple of normal speed; negative plays the drawing backward
let clock = 0; // the drawing's time, in tenths of a second, in [0, endClock]
let lastTs = 0;
let running = false;
let framesWithoutCanvas = 0;

const TENTHS_PER_SECOND = 10;
// How many frames (about 10 seconds' worth) to wait for the canvas to appear
// before reporting that it hasn't.
const MAX_FRAMES_WITHOUT_CANVAS = 600;

// Paint / flood-fill state. Fills run at most FILL_MAX px on a side so retina
// displays don't flood-fill millions of pixels per click.
const ERASE = "__erase__";
const LINE_ALPHA_BARRIER = 20;
// High enough that curved walls look clean; low enough to keep flood-fill cheap.
const FILL_MAX = 720;
let paintColor = null;
let fillSeeds = []; // [{ wx, wy, color }]
let fillCanvas = null;
let fillCtx = null;
let maskCanvas = null;
let maskCtx = null;
let fillDirty = true;
let clickBound = false;
let wasComplete = false;
let lastCursor = null;
let cursorCache = new Map();
let onFillsChanged = null; // Gleam callback: receives [{x,y,color}, ...]
let fillRevealTimer = null;

// Drag-to-draw tools: "paint" | "line" | "circle" | "bezier" | "erase_stroke"
let drawTool = "paint";
let onShapeDrawn = null; // Gleam callback: receives a Path(...) source string
let onEraseStroke = null; // Gleam callback: (wx, wy) -> Nil
let drag = null; // { tool, x0, y0, x1, y1, moved }
let suppressPaintClick = false;
const PREVIEW_COLOR = "#7eb8c9";
const MIN_DRAG_PX = 6;

// Replace the drawing being animated. `pathList` is the List(RenderPath) built
// by render.gleam; each path's points are packed into a flat Float64Array so
// the per-frame draw loop touches only contiguous numbers.
export function setDrawing(pathList) {
  const paths = [];
  for (const p of pathList) {
    const flat = [];
    for (const q of p.points) flat.push(q.x, q.y);
    paths.push({
      pts: new Float64Array(flat),
      thickness: p.thickness,
      color: p.color,
      start: p.start,
      end: p.end,
    });
  }
  // Keep the current clock across drawing swaps: dragging the shape slider on an
  // already-finished drawing shows the new shape complete, rather than restarting.
  // `endClock` is the moment the last path finishes drawing, past which the frame
  // loop holds time still (see frame).
  drawing = { paths, endClock: drawingEndClock(paths) };
  // Keep the clock inside the new range (e.g. after deleting the last path).
  clock = clamp(clock, 0, drawing.endClock);
  fillDirty = true;
  if (!running) {
    running = true;
    lastTs = performance.now();
    requestAnimationFrame(frame);
  }
}

// The clock at which every path has fully drawn — the largest per-path finish
// time (u = 1). A path finishes at its `end` time, or right at `start` when it
// has no positive duration (end ≤ start, an instant path). An empty drawing
// has nothing to finish, so time runs on unbounded (Infinity).
function drawingEndClock(paths) {
  // An empty drawing is already "finished" so sketch/paint tools unlock
  // (otherwise endClock stays Infinity and the UI never enables).
  if (!paths.length) return 0;
  let end = 0;
  for (const p of paths) {
    const finish = Math.max(p.start, p.end);
    end = Math.max(end, finish);
  }
  return end;
}

export function setSpeed(r) {
  rate = r;
}

// Jump the animation back to the start (empty canvas).
export function resetClock() {
  clock = 0;
  fillDirty = true;
}

/// Set the active paint colour (CSS hex), `"__erase__"` for erase, or `""` / null to disable.
export function setPaintColor(color) {
  if (color === null || color === undefined || color === "") {
    paintColor = null;
  } else {
    paintColor = color;
  }
  applyCursor(isDrawingComplete());
}

/// Drop every fill seed and clear the fill layer (Reset / new drawing).
/// Does not notify Gleam — callers update saved fills themselves when needed.
export function clearFills() {
  stopFillReveal();
  fillSeeds = [];
  fillDirty = true;
  if (fillCtx && fillCanvas) {
    fillCtx.setTransform(1, 0, 0, 1, 0, 0);
    fillCtx.clearRect(0, 0, fillCanvas.width, fillCanvas.height);
  }
}

/// Current fill seeds as `{ x, y, color }` (world coordinates).
export function getFills() {
  return fillSeeds.map((s) => ({ x: s.wx, y: s.wy, color: s.color }));
}

export function getFillsJson() {
  return JSON.stringify(getFills());
}

/// Replace fill seeds. When `animate` is true, seeds appear one-by-one after
/// the line art is complete (a short colouring reveal on load).
export function setFills(seeds, animate) {
  stopFillReveal();
  const list = Array.isArray(seeds)
    ? seeds.map((s) => ({
        wx: Number(s.x),
        wy: Number(s.y),
        color: String(s.color),
      }))
    : [];
  if (!animate || list.length === 0) {
    fillSeeds = list;
    fillDirty = true;
    return;
  }
  fillSeeds = [];
  fillDirty = true;
  let i = 0;
  const step = () => {
    if (i >= list.length) {
      fillRevealTimer = null;
      return;
    }
    // Wait until the line art has finished so fills don't fight the reveal.
    if (!isDrawingComplete()) {
      fillRevealTimer = setTimeout(step, 80);
      return;
    }
    fillSeeds.push(list[i++]);
    fillDirty = true;
    fillRevealTimer = setTimeout(step, 140);
  };
  fillRevealTimer = setTimeout(step, 200);
}

export function setFillsJson(json, animate) {
  let seeds = [];
  try {
    const parsed = JSON.parse(json || "[]");
    if (Array.isArray(parsed)) seeds = parsed;
  } catch (_) {
    seeds = [];
  }
  setFills(seeds, !!animate);
}

/// Register a callback whenever the user paints or erases a fill region.
export function setOnFillsChangedJson(cb) {
  onFillsChanged = typeof cb === "function" ? cb : null;
}

function stopFillReveal() {
  if (fillRevealTimer != null) {
    clearTimeout(fillRevealTimer);
    fillRevealTimer = null;
  }
}

function notifyFillsChanged() {
  if (onFillsChanged) onFillsChanged(getFillsJson());
}

/// Active sketch tool: `"line"`, `"circle"`, `"bezier"`, or `"paint"`.
export function setDrawTool(tool) {
  drawTool = tool || "paint";
  drag = null;
  applyCursor(isDrawingComplete());
}

/// Register the Gleam callback invoked with a Path(...) expression after a drag.
export function setOnShapeDrawn(cb) {
  onShapeDrawn = typeof cb === "function" ? cb : null;
}

/// Register the Gleam callback for the stroke-eraser tool (world x/y).
export function setOnEraseStroke(cb) {
  onEraseStroke = typeof cb === "function" ? cb : null;
}

/// Snap the reveal clock to the end so a just-sketched stroke is fully visible
/// (it still has timed start/end so Reset/Start will draw it with the rest).
export function jumpClockToEnd() {
  if (drawing && Number.isFinite(drawing.endClock)) {
    clock = drawing.endClock;
    fillDirty = true;
  }
}

function frame(ts) {
  // Cap dt so a backgrounded/paused tab can't jump the clock far ahead.
  const dt = Math.min((ts - lastTs) / 1000, 0.1);
  lastTs = ts;
  // The clock runs forward, each path drawing in over its window and then
  // staying; there is no loop back to an empty canvas. It is bounded at both
  // ends: reverse rewinds only as far as the start (0), and forward stops the
  // instant the last path has fully drawn (endClock), so time never runs on past
  // a finished drawing.
  clock += dt * rate * TENTHS_PER_SECOND;
  clock = clamp(clock, 0, drawing.endClock);
  render();
  requestAnimationFrame(frame);
}

// Match the backing store to the element's CSS size (× device pixel ratio) so
// the drawing stays crisp; only touched when the size actually changes.
function ensureSize() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
    canvas.width = w;
    canvas.height = h;
    fillDirty = true;
  }
}

function fillSize() {
  const w = canvas.width;
  const h = canvas.height;
  const scale = Math.min(1, FILL_MAX / Math.max(w, h));
  return {
    fw: Math.max(1, Math.round(w * scale)),
    fh: Math.max(1, Math.round(h * scale)),
  };
}

function ensureFillSurface(fw, fh) {
  if (!fillCanvas) {
    fillCanvas = document.createElement("canvas");
    fillCtx = fillCanvas.getContext("2d", { willReadFrequently: false });
  }
  if (fillCanvas.width !== fw || fillCanvas.height !== fh) {
    fillCanvas.width = fw;
    fillCanvas.height = fh;
  }
  if (!maskCanvas) {
    maskCanvas = document.createElement("canvas");
    maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (maskCanvas.width !== fw || maskCanvas.height !== fh) {
    maskCanvas.width = fw;
    maskCanvas.height = fh;
  }
}

// Find the page's canvas, which Lustre can add to the page after the first drawing
// arrives. Returns whether it is there.
function findCanvas() {
  const el = document.getElementById("animation-canvas");
  if (!el) {
    framesWithoutCanvas += 1;
    if (framesWithoutCanvas === MAX_FRAMES_WITHOUT_CANVAS) {
      console.error('The page has no <canvas id="animation-canvas"> element to draw on.');
    }
    return false;
  }
  if (el !== canvas) {
    canvas = el;
    ctx = canvas.getContext("2d");
    bindPaintEvents();
    lastCursor = null;
    applyCursor(isDrawingComplete());
  }
  return true;
}

function bindPaintEvents() {
  if (clickBound || !canvas) return;
  clickBound = true;
  canvas.addEventListener("click", onCanvasClick);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
}

function isDrawingComplete() {
  return (
    drawing != null &&
    Number.isFinite(drawing.endClock) &&
    clock >= drawing.endClock
  );
}

function syncUiForCompletion(complete) {
  // Always force the hidden/shown class: on first load both sides can be
  // "incomplete", and a change-only toggle would leave the chrome visible.
  const palette = document.querySelector(".palette");
  if (palette) palette.classList.toggle("palette-waiting", !complete);
  const tools = document.querySelector(".draw-tools");
  if (tools) tools.classList.toggle("draw-tools-waiting", !complete);
  if (!complete) drag = null;
  if (complete === wasComplete) return;
  wasComplete = complete;
  applyCursor(complete);
  if (complete) fillDirty = true;
}

function applyCursor(complete) {
  if (!canvas) return;
  let next = "";
  if (
    complete &&
    (drawTool === "line" || drawTool === "circle" || drawTool === "bezier")
  ) {
    next = "crosshair";
  } else if (complete && drawTool === "erase_stroke") {
    next = cursorFor(ERASE);
  } else if (paintColor && complete && drawTool === "paint") {
    next = cursorFor(paintColor);
  }
  if (next === lastCursor) return;
  lastCursor = next;
  canvas.style.cursor = next;
}

function cursorFor(color) {
  const cached = cursorCache.get(color);
  if (cached) return cached;
  let value;
  if (color === ERASE) {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28">' +
      '<circle cx="14" cy="14" r="8" fill="none" stroke="#dddddd" stroke-width="2"/>' +
      '<line x1="8" y1="8" x2="20" y2="20" stroke="#ff6b6b" stroke-width="2.5" stroke-linecap="round"/>' +
      "</svg>";
    value = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 14 14, cell`;
  } else {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28">' +
      `<circle cx="14" cy="14" r="7" fill="${color}" stroke="#ffffff" stroke-width="2"/>` +
      '<circle cx="14" cy="14" r="7" fill="none" stroke="#000000" stroke-opacity="0.35" stroke-width="1"/>' +
      "</svg>";
    value = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 14 14, crosshair`;
  }
  cursorCache.set(color, value);
  return value;
}

function onPointerDown(ev) {
  // Same unlock rule as painting: only sketch once the reveal has finished.
  if (!canvas || !drawing || !isDrawingComplete()) return;
  if (drawTool !== "line" && drawTool !== "circle" && drawTool !== "bezier") {
    return;
  }
  ev.preventDefault();
  canvas.setPointerCapture(ev.pointerId);
  const p = worldFromClient(ev.clientX, ev.clientY);
  drag = { tool: drawTool, x0: p.x, y0: p.y, x1: p.x, y1: p.y, moved: false };
}

function onPointerMove(ev) {
  if (!drag) return;
  const p = worldFromClient(ev.clientX, ev.clientY);
  drag.x1 = p.x;
  drag.y1 = p.y;
  const rect = canvas.getBoundingClientRect();
  const dx = ((drag.x1 - drag.x0) / 1000) * rect.width;
  const dy = ((drag.y1 - drag.y0) / 1000) * rect.height;
  if (Math.hypot(dx, dy) >= MIN_DRAG_PX) drag.moved = true;
}

function onPointerUp(ev) {
  if (!drag) return;
  try {
    canvas.releasePointerCapture(ev.pointerId);
  } catch (_) {
    // already released
  }
  const finished = drag;
  drag = null;
  if (!finished.moved || !onShapeDrawn) return;
  const expr = pathExprFromDrag(finished);
  if (!expr) return;
  suppressPaintClick = true;
  onShapeDrawn(expr);
}

function worldFromClient(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.round(((clientX - rect.left) / rect.width) * 1000 - 500);
  const y = Math.round(((clientY - rect.top) / rect.height) * 1000 - 500);
  return {
    x: clamp(x, -500, 500),
    y: clamp(y, -500, 500),
  };
}

function pathExprFromDrag(d) {
  const thick = 3;
  // Schedule after the current drawing's end so Reset/Start reveals the stroke
  // with the rest of the art (and reverse play derenders it the same way).
  const start = Number.isFinite(drawing?.endClock)
    ? Math.round(drawing.endClock)
    : 0;
  const end = start + 10;
  if (d.tool === "line") {
    if (d.x0 === d.x1 && d.y0 === d.y1) return null;
    return `Path(Line(Point(${d.x0}, ${d.y0}), Point(${d.x1}, ${d.y1})), ${start}, ${end}, ${thick})`;
  }
  if (d.tool === "circle") {
    const r = Math.max(1, Math.round(Math.hypot(d.x1 - d.x0, d.y1 - d.y0)));
    return `Path(Circle(Point(${d.x0}, ${d.y0}), ${r}), ${start}, ${end}, ${thick})`;
  }
  if (d.tool === "bezier") {
    const mx = Math.round((d.x0 + d.x1) / 2);
    const my = Math.round((d.y0 + d.y1) / 2);
    const dx = d.x1 - d.x0;
    const dy = d.y1 - d.y0;
    // Bend the curve sideways from the chord so a straight drag still curves.
    const cx = Math.round(mx - dy * 0.35);
    const cy = Math.round(my + dx * 0.35);
    return `Path(Bezier(Point(${d.x0}, ${d.y0}), Point(${cx}, ${cy}), Point(${d.x1}, ${d.y1})), ${start}, ${end}, ${thick})`;
  }
  return null;
}

function strokeDragPreview() {
  if (!drag || !drag.moved) return;
  ctx.strokeStyle = PREVIEW_COLOR;
  ctx.lineWidth = 3;
  ctx.setLineDash([10, 8]);
  if (drag.tool === "line") {
    ctx.beginPath();
    ctx.moveTo(drag.x0, drag.y0);
    ctx.lineTo(drag.x1, drag.y1);
    ctx.stroke();
  } else if (drag.tool === "circle") {
    const r = Math.max(1, Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0));
    ctx.beginPath();
    ctx.arc(drag.x0, drag.y0, r, 0, Math.PI * 2);
    ctx.stroke();
  } else if (drag.tool === "bezier") {
    const mx = (drag.x0 + drag.x1) / 2;
    const my = (drag.y0 + drag.y1) / 2;
    const dx = drag.x1 - drag.x0;
    const dy = drag.y1 - drag.y0;
    const cx = mx - dy * 0.35;
    const cy = my + dx * 0.35;
    ctx.beginPath();
    ctx.moveTo(drag.x0, drag.y0);
    ctx.quadraticCurveTo(cx, cy, drag.x1, drag.y1);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

function onCanvasClick(ev) {
  if (suppressPaintClick) {
    suppressPaintClick = false;
    return;
  }
  if (!drawing || !canvas || !isDrawingComplete()) return;

  // Stroke eraser: click near a Path(...) literal in source to delete it.
  if (drawTool === "erase_stroke") {
    if (!onEraseStroke) return;
    const p = worldFromClient(ev.clientX, ev.clientY);
    onEraseStroke(p.x, p.y);
    return;
  }

  // Colour fill only in paint mode.
  if (drawTool !== "paint") return;
  if (!paintColor) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const { fw, fh } = fillSize();
  const fx = (((ev.clientX - rect.left) / rect.width) * fw) | 0;
  const fy = (((ev.clientY - rect.top) / rect.height) * fh) | 0;
  if (fx < 0 || fy < 0 || fx >= fw || fy >= fh) return;

  const wx = ((fx + 0.5) / fw) * 1000 - 500;
  const wy = ((fy + 0.5) / fh) * 1000 - 500;

  const barrier = buildBarrier(fw, fh);
  if (!barrier) return;
  const i0 = fx + fy * fw;
  if (barrier[i0]) return;

  // One flood mark at low resolution — used both to drop old seeds in this
  // pocket and (via rebuild) to paint. No giant Set of pixel indices.
  const visited = markRegion(barrier, fw, fh, fx, fy);
  fillSeeds = fillSeeds.filter((seed) => {
    const sx = ((seed.wx + 500) / 1000) * fw;
    const sy = ((seed.wy + 500) / 1000) * fh;
    const si = (sx | 0) + (sy | 0) * fw;
    return si < 0 || si >= fw * fh || !visited[si];
  });
  if (paintColor !== ERASE) {
    fillSeeds.push({ wx, wy, color: paintColor });
  }
  fillDirty = true;
  rebuildFillLayer();
  notifyFillsChanged();
}

function render() {
  if (!findCanvas()) return;
  if (!drawing) return;
  ensureSize();
  const w = canvas.width;
  const h = canvas.height;
  const complete = isDrawingComplete();
  syncUiForCompletion(complete);

  if (complete && fillDirty) {
    rebuildFillLayer();
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (complete && fillCanvas && fillSeeds.length > 0) {
    // Smooth upscale so low-res fills meet anti-aliased curves cleanly.
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(fillCanvas, 0, 0, w, h);
  }

  // Draw functions work in a 0..1000 world centred on the origin: scale it to
  // fill the canvas and translate (0, 0) to the middle, so positive coordinates
  // run toward the bottom-right corner.
  ctx.setTransform(w / 1000, 0, 0, h / 1000, w / 2, h / 2);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  strokeVisiblePaths(ctx);
  strokeDragPreview();
}

function strokeVisiblePaths(target) {
  for (const p of drawing.paths) {
    // Each path is revealed by a parameter u ∈ [0, 1] that advances at a steady
    // rate. A path is complete once u reaches 1.
    const u = penU(p);
    // `u` clamps to 0 both before a path starts and at the very instant it
    // does, so it can't tell "not yet" from "just begun". Gate on the start
    // time instead, so a just-begun path is shown at rest at u = 0
    // rather than staying hidden until the clock advances.
    if (clock >= p.start) {
      drawUpToU(target, p, u);
    }
  }
}

function rebuildFillLayer() {
  fillDirty = false;
  if (!canvas || !drawing) return;
  const { fw, fh } = fillSize();
  if (fw <= 0 || fh <= 0) return;
  ensureFillSurface(fw, fh);
  fillCtx.setTransform(1, 0, 0, 1, 0, 0);
  fillCtx.clearRect(0, 0, fw, fh);
  if (fillSeeds.length === 0) return;

  const barrier = buildBarrier(fw, fh);
  if (!barrier) return;
  const fillData = fillCtx.createImageData(fw, fh);
  const pixels = fillData.data;

  for (const seed of fillSeeds) {
    const rgb = parseCssColor(seed.color);
    if (!rgb) continue;
    const px = ((((seed.wx + 500) / 1000) * fw) | 0);
    const py = ((((seed.wy + 500) / 1000) * fh) | 0);
    if (px < 0 || py < 0 || px >= fw || py >= fh) continue;
    if (barrier[px + py * fw]) continue;
    paintRegion(pixels, barrier, fw, fh, px, py, rgb.r, rgb.g, rgb.b);
  }
  fillCtx.putImageData(fillData, 0, 0);
}

function buildBarrier(fw, fh) {
  if (!drawing) return null;
  ensureFillSurface(fw, fh);
  maskCtx.setTransform(1, 0, 0, 1, 0, 0);
  maskCtx.clearRect(0, 0, fw, fh);
  maskCtx.setTransform(fw / 1000, 0, 0, fh / 1000, fw / 2, fh / 2);
  maskCtx.lineCap = "round";
  maskCtx.lineJoin = "round";
  strokeVisiblePaths(maskCtx);
  const { data } = maskCtx.getImageData(0, 0, fw, fh);
  const barrier = new Uint8Array(fw * fh);
  for (let i = 0, p = 0; i < barrier.length; i++, p += 4) {
    if (data[p + 3] >= LINE_ALPHA_BARRIER) barrier[i] = 1;
  }
  return barrier;
}

// Scanline flood fill into ImageData — no intermediate Set of pixel indices.
function paintRegion(pixels, barrier, width, height, x, y, r, g, b) {
  const stack = [x, y];
  const seen = new Uint8Array(width * height);
  seen[x + y * width] = 1;
  while (stack.length) {
    const cy = stack.pop();
    const cx = stack.pop();
    const o = (cx + cy * width) * 4;
    pixels[o] = r;
    pixels[o + 1] = g;
    pixels[o + 2] = b;
    pixels[o + 3] = 255;
    pushIfOpen(stack, seen, barrier, width, height, cx - 1, cy);
    pushIfOpen(stack, seen, barrier, width, height, cx + 1, cy);
    pushIfOpen(stack, seen, barrier, width, height, cx, cy - 1);
    pushIfOpen(stack, seen, barrier, width, height, cx, cy + 1);
  }
}

function markRegion(barrier, width, height, x, y) {
  const seen = new Uint8Array(width * height);
  const stack = [x, y];
  seen[x + y * width] = 1;
  while (stack.length) {
    const cy = stack.pop();
    const cx = stack.pop();
    pushIfOpen(stack, seen, barrier, width, height, cx - 1, cy);
    pushIfOpen(stack, seen, barrier, width, height, cx + 1, cy);
    pushIfOpen(stack, seen, barrier, width, height, cx, cy - 1);
    pushIfOpen(stack, seen, barrier, width, height, cx, cy + 1);
  }
  return seen;
}

function pushIfOpen(stack, seen, barrier, width, height, x, y) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const i = x + y * width;
  if (seen[i] || barrier[i]) return;
  seen[i] = 1;
  stack.push(x, y);
}

function parseCssColor(color) {
  if (!color || typeof color !== "string") return null;
  const hex = color.trim();
  if (hex[0] === "#" && (hex.length === 7 || hex.length === 4)) {
    if (hex.length === 7) {
      return {
        r: parseInt(hex.slice(1, 3), 16),
        g: parseInt(hex.slice(3, 5), 16),
        b: parseInt(hex.slice(5, 7), 16),
      };
    }
    return {
      r: parseInt(hex[1] + hex[1], 16),
      g: parseInt(hex[2] + hex[2], 16),
      b: parseInt(hex[3] + hex[3], 16),
    };
  }
  return null;
}

// How much of a path is revealed now: its parameter u ∈ [0, 1], advancing
// linearly from its start time to its end time — 0 before it starts, 1 once
// done. A path with no positive duration (end ≤ start) appears complete the
// moment it starts.
function penU(p) {
  const duration = p.end - p.start;
  if (duration <= 0) return clock >= p.start ? 1 : 0;
  const u = (clock - p.start) / duration;
  return u < 0 ? 0 : u > 1 ? 1 : u;
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

// Stroke the first `u` fraction of a path's polyline, interpolating the final
// partial segment so the curve reveals smoothly rather than a vertex at a time.
function drawUpToU(target, p, u) {
  const pts = p.pts;
  const count = pts.length / 2;
  if (count < 2) return;
  const segs = count - 1;
  const f = u * segs;
  const k = Math.min(segs, Math.floor(f));
  target.beginPath();
  target.moveTo(pts[0], pts[1]);
  for (let i = 1; i <= k; i++) target.lineTo(pts[2 * i], pts[2 * i + 1]);
  const frac = f - k;
  if (k < segs && frac > 0) {
    const ax = pts[2 * k];
    const ay = pts[2 * k + 1];
    const bx = pts[2 * k + 2];
    const by = pts[2 * k + 3];
    target.lineTo(ax + (bx - ax) * frac, ay + (by - ay) * frac);
  }
  target.lineWidth = p.thickness;
  target.strokeStyle = p.color;
  target.stroke();
}
