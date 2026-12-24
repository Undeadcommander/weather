import { $, arrange, lineKey, sourceNames, text, icon } from "./dom.js";
import { HOUR } from "../shared/weather.js";
import { hourLabel, localHour, namesHour, precipitation, precipitationRuns } from "./model.js";
import { DRAW_MS } from "./chart.js";
import { scrub } from "./scrub.js";

// The chance of precipitation as a column for each hour, or null if there is none to show.
function drawChances(chances) {
  if (chances.every((chance) => !chance)) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "chances");
  svg.setAttribute("viewBox", `0 0 ${chances.length} 100`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  // One outline for neighboring hours, so no seams show between columns.
  path.setAttribute("d", chances.map((chance, index) => chance === null ? "" :
    `${(chances[index - 1] ?? null) === null ? `M${index} 100` : ""}V${100 - chance}H${index + 1}${(chances[index + 1] ?? null) === null ? "V100Z" : ""}`).join(""));
  svg.append(path);
  return svg;
}

// One strip per source with its precipitation through the day, joined into runs.
export function createStrips(onHover, onSelect) {
  const lanes = $("lanes");
  const hours = $("strip-hours");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let model;
  let entries = new Map();
  let axis;

  function fitLabels() {
    let right = -Infinity;
    const labels = [...hours.children].map((label) => ({ label, box: label.getBoundingClientRect() }));
    for (const { label, box } of labels) {
      const fits = box.left >= right + 4;
      label.style.visibility = fits ? "" : "hidden";
      if (fits) right = box.right;
    }
  }
  new ResizeObserver(fitLabels).observe(hours);
  document.fonts?.addEventListener("loadingdone", fitLabels);

  function drawRun({ icon: weather, name, detail, label, start, end, alone, periodStart }, { times, timezone }) {
    const share = (end - start) / times.length * 100;
    const run = text("div", "", "run");
    run.dataset.weather = weather ?? "none";
    run.dataset.start = start;
    if (alone) run.classList.add("alone");
    else if (share < 3) run.classList.add("tight", "tiny");
    else if (share < 14) run.classList.add("tight");
    if (share < 5) run.classList.add("one");
    run.style.setProperty("left", `${start / times.length * 100}%`);
    run.style.setProperty("width", `${share}%`);
    const summary = periodStart != null;
    const from = hourLabel(periodStart ?? times[start], timezone);
    const until = summary ? periodStart + 6 * HOUR : times[end - 1] + HOUR;
    const when = alone ? `at ${from}` : `${from} to ${hourLabel(until, timezone)}`;
    run.title = `${summary ? "6-hour outlook: " : ""}${label}, ${when}`;
    // One line high: what doesn't fit wraps out of sight whole, never cut in half.
    const line = text("div", "", "run-line");
    if (weather) line.append(icon(weather));
    if (summary) line.append(text("span", "6h"));
    line.append(text("span", name, "run-name"));
    if (detail) line.append(text("span", detail));
    run.append(line);
    return run;
  }

  function laneFor(source, next, grid) {
    const { byTime, slot, id } = source;
    const { times, unit, isToday } = next;
    const previous = entries.get(id);
    const sameGrid = previous?.grid === grid && previous.slot === slot;
    if (sameGrid && previous.byTime === byTime) return previous;

    const chances = times.map((time) => precipitation(byTime.get(time), unit)?.chance ?? null);
    const periods = precipitationRuns(times, byTime, unit);
    // Other days or non-precipitation readings can change without affecting this strip.
    const signature = JSON.stringify([chances, periods]);
    if (sameGrid && previous.signature === signature) return { ...previous, byTime };

    const lane = text("div", "", "lane");
    lane.dataset.source = id;
    const graph = drawChances(chances);
    lane.classList.toggle("graphed", Boolean(graph));
    const name = text("div", "", "lane-name");
    name.append(lineKey(slot), ...sourceNames(source));
    const strip = text("div", "", "strip");
    const runs = periods.map((run) => drawRun(run, next));
    strip.setAttribute("role", "img");
    const first = periods[0].start;
    strip.setAttribute("aria-label", runs.map(({ title }) => title).join("; "));
    const cursor = text("i", "", "strip-cursor");
    cursor.style.setProperty("width", `${100 / times.length}%`);
    const track = text("div", "", "runs");
    // On other days a gap only means that the source reports every few hours.
    if (isToday && first > 0) {
      const before = text("div", "", "run unreported");
      before.dataset.weather = "none";
      before.style.setProperty("width", `${first / times.length * 100}%`);
      const line = text("div", "", "run-line");
      // The empty first item lets the words wrap out of sight when they don't fit.
      line.append(text("i", ""), text("span", "No earlier data"));
      before.append(line);
      track.append(before);
    }
    track.append(...runs);
    if (graph) track.append(graph);
    strip.append(track, cursor);
    lane.append(name, strip);
    return { lane, cursor, graphed: Boolean(graph), byTime, slot, grid, signature };
  }

  scrub(lanes, (clientX) => {
    const strip = lanes.querySelector(".strip");
    if (!strip || !model) return null;
    const { left, width } = strip.getBoundingClientRect();
    // Hidden before a pending move ran.
    if (!width) return null;
    const index = Math.floor((clientX - left) / width * model.times.length);
    return index < 0 ? null : Math.min(model.times.length - 1, index);
  }, onHover, onSelect);

  return {
    update(next) {
      if (model === next) return;
      model = next;
      const { times, timezone, unit, isToday, availableSources } = next;
      // Like the chart, only sources that reach this day.
      const sources = next.sources.filter(({ id }) => availableSources.has(id));
      const nextAxis = `${timezone}|${times[0]}|${times.length}`;
      const grid = `${nextAxis}|${unit}|${isToday}`;
      const rows = sources.map((source) => laneFor(source, next, grid));
      const previous = [...entries.values()];
      if (rows.length === previous.length && rows.every((entry, i) => entry === previous[i])) return;
      entries = new Map(rows.map((entry, index) => [sources[index].id, entry]));
      const graphed = rows.filter((row) => row.graphed).length;
      const few = graphed > 0 && graphed <= 4;
      lanes.classList.toggle("few", few);
      lanes.style.setProperty("grid-template-rows", rows.map((row) =>
        row.graphed ? "minmax(var(--graph), 1fr)" : `minmax(var(--plain), ${few ? .4 : 1}fr)`).join(" "));
      lanes.style.setProperty("max-height", graphed ? "none" : `${sources.length * 180}px`);
      for (const [index, { lane }] of rows.entries()) {
        const old = lanes.children[index];
        if (old?.dataset.source === lane.dataset.source && old !== lane) old.replaceWith(lane);
      }
      arrange(lanes, rows.map(({ lane }) => lane));
      if (axis === nextAxis) return;
      axis = nextAxis;
      hours.replaceChildren(...times.flatMap((time, index) => {
        const hour = localHour(time, timezone);
        // Where clocks go back at midnight, 12 AM comes twice.
        if (!namesHour(time, timezone, times.length) || index && hour === localHour(times[index - 1], timezone)) return [];
        const label = text("span", hourLabel(time, timezone));
        label.classList.toggle("start", index === 0);
        label.style.setProperty("left", `${index / times.length * 100}%`);
        return label;
      }));
      fitLabels();
    },
    // Like the chart: what is new draws in from the left, while names, hours and the chosen hour stay still.
    draw() {
      if (reducedMotion.matches) return;
      for (const track of lanes.querySelectorAll(".runs")) {
        const { clientWidth: width, clientHeight: height } = track;
        // clip, not clip-path, which would lift the strip above the chosen hour's mark while it runs.
        track.animate({ clip: [0, width].map((right) => `rect(0px, ${right}px, ${height}px, 0px)`) },
          { duration: DRAW_MS, easing: "cubic-bezier(.5, 1, .89, 1)" });
      }
    },
    // The picked source keeps its strength while the others fade, like the chart's lines.
    highlight(id) {
      for (const [source, { lane }] of entries) lane.classList.toggle("faded", id !== null && source !== id);
    },
    show(index) {
      for (const { cursor } of entries.values()) {
        cursor.toggleAttribute("hidden", index < 0);
        cursor.style.setProperty("left", `${index / model.times.length * 100}%`);
      }
    },
  };
}
