import { $, lineKey, sourceNames, text, icon } from "./dom.js";
import { hourLabel, localHour, namesHour, precipitation, precipitationRuns } from "./model.js";
import { DRAW_MS } from "./chart.js";
import { scrub } from "./scrub.js";

// The chance of rain as a column for each hour, or null if there is none to show.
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
  let cursors = [];

  function drawRun({ icon: weather, name, detail, label, start, end, alone }, { times, timezone }) {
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
    const until = times[end] ?? times.at(-1) + (times[1] - times[0]);
    const when = alone ? `at ${hourLabel(times[start], timezone)}` : `${hourLabel(times[start], timezone)} to ${hourLabel(until, timezone)}`;
    run.title = `${label}, ${when}`;
    // One line high: what doesn't fit wraps out of sight whole, never cut in half.
    const line = text("div", "", "run-line");
    if (weather) line.append(icon(weather));
    line.append(text("span", name, "run-name"));
    if (detail) line.append(text("span", detail));
    run.append(line);
    return run;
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
      cursors = [];
      const graphs = sources.map(({ byTime }) => drawChances(times.map((time) => precipitation(byTime.get(time), unit)?.chance ?? null)));
      const graphed = graphs.filter(Boolean).length;
      const few = graphed > 0 && graphed <= 4;
      lanes.classList.toggle("few", few);
      lanes.style.setProperty("grid-template-rows", graphs.map((graph) =>
        graph ? "minmax(var(--graph), 1fr)" : `minmax(var(--plain), ${few ? .4 : 1}fr)`).join(" "));
      // Without a graph to show, height adds nothing.
      lanes.style.setProperty("max-height", graphed ? "none" : `${sources.length * 180}px`);
      lanes.replaceChildren(...sources.map((source, index) => {
        const lane = text("div", "", "lane");
        lane.dataset.source = source.id;
        lane.classList.toggle("graphed", graphs[index] !== null);
        const name = text("div", "", "lane-name");
        name.append(lineKey(source.slot), ...sourceNames(source));
        const strip = text("div", "", "strip");
        const runs = precipitationRuns(times, source.byTime, unit).map((run) => drawRun(run, next));
        strip.setAttribute("role", "img");
        const first = Number(runs[0].dataset.start);
        strip.setAttribute("aria-label", runs.map(({ title }) => title).join("; "));
        const cursor = text("i", "", "strip-cursor");
        cursor.style.setProperty("width", `${100 / times.length}%`);
        cursors.push(cursor);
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
        track.append(...runs, ...graphs[index] ? [graphs[index]] : []);
        strip.append(track, cursor);
        lane.append(name, strip);
        return lane;
      }));
      hours.replaceChildren(...times.flatMap((time, index) => {
        const hour = localHour(time, timezone);
        // Where clocks go back at midnight, 12 AM comes twice.
        if (!namesHour(time, timezone, times.length) || index && hour === localHour(times[index - 1], timezone)) return [];
        const label = text("span", hourLabel(time, timezone));
        label.classList.toggle("start", index === 0);
        label.style.setProperty("left", `${index / times.length * 100}%`);
        return label;
      }));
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
    show(index) {
      for (const cursor of cursors) {
        cursor.hidden = index < 0;
        cursor.style.setProperty("left", `${index / model.times.length * 100}%`);
      }
    },
  };
}
