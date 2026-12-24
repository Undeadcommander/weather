import { hourLabel, lineStyle, namesHour, spread } from "./model.js";
import { scrub } from "./scrub.js";

const DASHES = [[], [8, 5], [1, 5], [10, 5, 1, 5]];
const FADED = .16;
const FADE_MS = 160;
// The precipitation strips draw in at the same pace.
export const DRAW_MS = 330;

function chartScale(metric, values) {
  const low = metric === "wind" ? 0 : Math.min(...values) - 1;
  const high = Math.max(...values) + 1;
  const rawStep = (high - low) / 4;
  const power = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(1, ([1, 2, 5, 10].find((n) => n * power >= rawStep) ?? 10) * power);
  return { min: Math.floor(low / step) * step, max: Math.ceil(high / step) * step, step };
}

export function createChart(plot, onHover, onSelect) {
  const canvas = plot.querySelector("canvas");
  const context = canvas.getContext("2d");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let model;
  let shown = null;
  let note = "";
  let geometry;
  let width = 0;
  let height = 0;

  // Resolved CSS colors, cleared when the theme changes so hovering doesn't re-read styles each redraw.
  const colorCache = new Map();
  let rootStyles = null;
  function colorFor(name) {
    let value = colorCache.get(name);
    if (value === undefined) {
      rootStyles ??= getComputedStyle(document.documentElement);
      value = rootStyles.getPropertyValue(name).trim();
      if (value) colorCache.set(name, value);
    }
    return value;
  }

  // Scale, band and hour labels depend only on the model, not on the shown hour.
  let derived = null;
  function derive() {
    if (derived?.model !== model) {
      const { times, series, metric, timezone } = model;
      const usable = series.flatMap(({ values }) => values.filter(Number.isFinite));
      // Only lines form the band: a lone reading between gaps would pinch it.
      const joined = ({ values }, index) => Number.isFinite(values[index]) &&
        (Number.isFinite(values[index - 1]) || Number.isFinite(values[index + 1]));
      derived = {
        model,
        scale: usable.length ? chartScale(metric, usable) : null,
        band: times.map((_, index) => spread(series.filter((line) => joined(line, index)).map(({ values }) => values[index]))),
        labels: times.flatMap((time, index) => namesHour(time, timezone, times.length) || index === times.length - 1
          ? { index, label: hourLabel(time, timezone) } : []),
      };
    }
    return derived;
  }

  // The highlighted source keeps its color while the others fade.
  let highlighted = null;
  const opacity = new Map();
  let fadeFrame = 0;
  const targetOpacity = (id) => highlighted === null || highlighted === id ? 1 : FADED;
  function fade(last) {
    fadeFrame = 0;
    const now = performance.now();
    const step = (1 - FADED) * (reducedMotion.matches ? 1 : (now - last) / FADE_MS);
    let moving = false;
    for (const { id } of model?.series ?? []) {
      const from = opacity.get(id) ?? 1;
      const to = targetOpacity(id);
      const next = from < to ? Math.min(to, from + step) : Math.max(to, from - step);
      opacity.set(id, next);
      moving ||= next !== to;
    }
    redraw();
    if (moving) fadeFrame = requestAnimationFrame(() => fade(now));
  }

  // The lines of another day or reading draw themselves in from the left. The scale, grid and hour stay still: a
  // whole chart in motion is unpleasant to watch.
  let drawStart = null;
  let drawFrame = 0;
  function drawnShare() {
    if (drawStart === null) return 1;
    const left = 1 - (performance.now() - drawStart) / DRAW_MS;
    if (left > 0) return 1 - left ** 2;
    drawStart = null;
    return 1;
  }
  function drawOn() {
    drawFrame = 0;
    redraw();
    // Also ends when there was no room to draw in.
    if (drawStart !== null && performance.now() - drawStart >= DRAW_MS) drawStart = null;
    if (drawStart !== null) drawFrame = requestAnimationFrame(drawOn);
  }

  function redraw() {
    if (!model || plot.hidden) return;
    const { times, series, metric, axisUnit, elapsed } = model;
    const { scale, band, labels } = derive();
    if (!width || !height || !scale || !context) return;

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pixelsWide = Math.round(width * dpr);
    const pixelsHigh = Math.round(height * dpr);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = '400 13px "DM Sans", system-ui, sans-serif';
    context.textBaseline = "middle";

    const { min, max, step } = scale;
    const left = width < 480 ? 32 : 42;
    const right = width - 6;
    const top = 26;
    const bottom = height - 30;
    const x = (index) => times.length === 1 ? (left + right) / 2 : left + (right - left) * index / (times.length - 1);
    const y = (value) => bottom - (bottom - top) * (value - min) / (max - min);
    geometry = { left, right };

    const suffix = metric === "temp" ? "°" : "";
    const gutter = left - (width < 480 ? 8 : 11);
    context.fillStyle = colorFor("--muted");
    context.textAlign = "right";
    if (axisUnit) context.fillText(axisUnit, Math.max(gutter, context.measureText(axisUnit).width), 7);
    context.strokeStyle = colorFor("--line");
    context.lineWidth = 1;
    for (let value = min; value <= max; value += step) {
      const py = Math.round(y(value)) + .5;
      context.beginPath();
      context.moveTo(left, py);
      context.lineTo(right, py);
      context.stroke();
      context.fillText(`${value}${suffix}`, gutter, py);
    }

    let taken = -Infinity;
    const lastLabel = labels.at(-1);
    const place = ({ index, label }) => {
      const half = context.measureText(label).width / 2;
      return { center: Math.min(width - half, Math.max(left + half, x(index))), half };
    };
    context.textAlign = "center";
    for (const entry of labels) {
      const { center, half } = place(entry);
      const end = place(lastLabel);
      // The last hour always has its label; an hour too close to it gives way.
      if (center - half < taken + 8 || (entry !== lastLabel && center + half > end.center - end.half - 8)) continue;
      context.fillText(entry.label, center, bottom + 19);
      taken = center + half;
    }

    if (elapsed > 0) {
      context.fillStyle = colorFor("--chart-past");
      context.fillRect(left, top, (right - left) * elapsed, bottom - top);
    }

    const share = drawnShare();
    const edge = left + (right - left) * share;
    const clipToDrawn = () => {
      context.save();
      if (share === 1) return;
      context.beginPath();
      context.rect(0, 0, edge, height);
      context.clip();
    };

    clipToDrawn();
    context.fillStyle = colorFor("--accent");
    context.globalAlpha = .1;
    for (let start = 0; start < band.length; start++) {
      if (!band[start]) continue;
      let end = start;
      while (band[end + 1]) end++;
      context.beginPath();
      for (let index = start; index <= end; index++) context.lineTo(x(index), y(band[index].max));
      for (let index = end; index >= start; index--) context.lineTo(x(index), y(band[index].min));
      context.fill();
      start = end;
    }
    context.restore();

    if (shown !== null) {
      context.fillStyle = colorFor("--accent");
      context.fillRect(x(shown) - 1, top, 2, bottom - top);
      if (note) {
        context.font = '700 13px "DM Sans", system-ui, sans-serif';
        const half = context.measureText(note).width / 2;
        context.fillStyle = colorFor("--accent-dark");
        context.fillText(note, Math.min(width - half, Math.max(left + half, x(shown))), 8);
      }
    }

    clipToDrawn();
    context.lineWidth = 2.5;
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const { id, slot, values } of series) {
      const { color, dash } = lineStyle(slot);
      context.globalAlpha = opacity.get(id) ?? targetOpacity(id);
      context.strokeStyle = context.fillStyle = colorFor(`--line-${color}`);
      context.setLineDash(DASHES[dash]);
      context.beginPath();
      values.forEach((value, index) => {
        if (!Number.isFinite(value)) return;
        if (Number.isFinite(values[index - 1])) context.lineTo(x(index), y(value));
        else context.moveTo(x(index), y(value));
      });
      context.stroke();
      context.setLineDash([]);
      values.forEach((value, index) => {
        if (!Number.isFinite(value) || Number.isFinite(values[index - 1]) || Number.isFinite(values[index + 1])) return;
        context.beginPath();
        context.arc(x(index), y(value), 4, 0, 2 * Math.PI);
        context.fill();
      });
    }
    context.restore();
    // Markers go on top of every line, once the lines reach them.
    if (shown !== null && x(shown) <= edge) {
      for (const { id, slot, values } of series) {
        if (!Number.isFinite(values[shown])) continue;
        context.globalAlpha = opacity.get(id) ?? targetOpacity(id);
        for (const [radius, color] of [[8.5, "--surface"], [6, `--line-${lineStyle(slot).color}`]]) {
          context.fillStyle = colorFor(color);
          context.beginPath();
          context.arc(x(shown), y(values[shown]), radius, 0, 2 * Math.PI);
          context.fill();
        }
      }
    }
    context.globalAlpha = 1;
  }

  scrub(canvas, (clientX) => {
    if (!geometry || !model || plot.hidden) return null;
    const offset = clientX - canvas.getBoundingClientRect().left;
    const fraction = (offset - geometry.left) / (geometry.right - geometry.left);
    return Math.round(Math.min(1, Math.max(0, fraction)) * (model.times.length - 1));
  }, onHover, onSelect);

  document.addEventListener("themechange", () => {
    colorCache.clear();
    redraw();
  });
  new ResizeObserver(([{ contentRect }]) => {
    // Match the integer CSS pixel grid used for the canvas and clipping edges.
    width = Math.round(contentRect.width);
    height = Math.round(contentRect.height);
    redraw();
  }).observe(plot);
  // The font can arrive after the first drawing.
  document.fonts?.addEventListener("loadingdone", redraw);
  return {
    // note is written above the shown hour, or empty.
    update(next, index, text = "") {
      if (plot.hidden) return this.leave();
      if (model !== next) {
        model = next;
        for (const id of opacity.keys()) if (!next.series.some((line) => line.id === id)) opacity.delete(id);
      }
      shown = index >= 0 ? index : null;
      note = text;
      redraw();
    },
    draw() {
      if (plot.hidden || reducedMotion.matches) return;
      drawStart = performance.now();
      redraw();
      drawFrame ||= requestAnimationFrame(drawOn);
    },
    // Something else took the chart's place. It comes back complete, with every line at the strength
    // it should have, whatever was still moving.
    leave() {
      drawStart = null;
      model = null;
      opacity.clear();
    },
    highlight(id) {
      if (id === highlighted) return;
      // Lines fade from the strength they were last drawn at.
      for (const line of model?.series ?? []) if (!opacity.has(line.id)) opacity.set(line.id, targetOpacity(line.id));
      highlighted = id;
      if (!fadeFrame) {
        const now = performance.now();
        fadeFrame = requestAnimationFrame(() => fade(now));
      }
    },
  };
}
