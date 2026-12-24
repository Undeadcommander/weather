import { $, arrange, icon, lineKey, setIcon, sourceNames, text } from "./dom.js";
import { METRICS, conditionInfo, displayNumber, hourVerdict } from "./model.js";

// Every source's forecast for one hour, with the lowest and highest above it.
export function createReadings(onHighlight) {
  const body = $("detail-rows");
  const rows = new Map();
  let pointed = null;
  function point(id) {
    pointed = id;
    onHighlight(id);
  }

  function createRow({ id, slot, ...names }) {
    const row = document.createElement("tr");
    row.dataset.source = id;
    const head = document.createElement("th");
    head.scope = "row";
    const name = text("span", "", "row-name");
    const note = text("small", "");
    const label = document.createElement("span");
    label.append(...sourceNames(names), note);
    name.append(lineKey(slot), label);
    head.append(name);
    const sky = icon("cloud");
    sky.removeAttribute("aria-hidden");
    sky.setAttribute("role", "img");
    const noSky = text("span", "—", "none");
    const cells = Object.fromEntries(["sky", "temp", "rain", "wind", "humidity"].map((key) => [key, document.createElement("td")]));
    cells.sky.append(sky, noSky);
    for (const key of ["temp", "rain", "wind", "humidity"]) cells[key].append(document.createElement("span"));
    // Takes the place of the values when there is something to explain.
    const message = document.createElement("td");
    message.className = "message";
    message.colSpan = 5;
    message.hidden = true;
    row.append(head, ...Object.values(cells), message);
    // Touch taps enter and leave at once, which would only flash the highlight.
    row.addEventListener("pointerenter", ({ pointerType }) => { if (pointerType !== "touch") point(id); });
    row.addEventListener("pointerleave", ({ pointerType }) => { if (pointerType !== "touch") point(null); });
    return { row, slot, note, sky, noSky, cells, message };
  }

  // Several sources with the same thing to say share one row.
  const shared = new Map();
  function sharedRow(value, sources, others) {
    if (!shared.has(value)) {
      const row = document.createElement("tr");
      const head = text("th", "");
      head.scope = "row";
      const message = text("td", value, "message");
      message.colSpan = 5;
      row.append(head, message);
      shared.set(value, row);
    }
    const row = shared.get(value);
    row.firstElementChild.textContent = `${sources.length} ${others ? "more " : ""}sources`;
    row.title = sources.map(({ name }) => name).join(", ");
    return row;
  }

  function paint(cell, value, chosen) {
    const span = cell.firstElementChild;
    span.textContent = value ?? "—";
    span.className = `${value === null ? "none" : ""}${chosen ? " chosen" : ""}`.trim();
  }

  return {
    // sources: { id, name, short, slot, status, note, message, byTime }. Returns the number of rows.
    update({ sources, unit }) {
      const known = new Set(sources.map(({ id }) => id));
      for (const [id, { slot }] of rows) {
        if (!known.has(id) || sources.find((source) => source.id === id).slot !== slot) rows.delete(id);
      }
      const alike = new Map();
      for (const source of sources) if (source.message) alike.set(source.message, [...alike.get(source.message) ?? [], source]);
      const folded = [...alike].filter(([, group]) => group.length >= 2);
      const hidden = new Set(folded.flatMap(([, group]) => group));
      for (const value of shared.keys()) if (!folded.some(([message]) => message === value)) shared.delete(value);
      const own = sources.map((source) => {
        if (!rows.has(source.id)) rows.set(source.id, createRow(source));
        const { row, note, cells, message } = rows.get(source.id);
        row.dataset.status = source.status;
        note.textContent = source.note;
        note.hidden = !source.note;
        message.textContent = source.message ?? "";
        message.hidden = !source.message;
        for (const cell of Object.values(cells)) cell.hidden = Boolean(source.message);
        return row;
      }).filter((_, index) => !hidden.has(sources[index]));
      arrange(body, [...own, ...folded.map(([message, group]) => sharedRow(message, group, hidden.size < sources.length))]);
      // A row taken away from under the pointer never says that the pointer left.
      if (pointed && !rows.get(pointed)?.row.isConnected) point(null);
      $("wind-unit").textContent = METRICS.wind[unit].trim();
      return own.length + folded.length;
    },
    // empty: what to say when no source has a forecast at all.
    show({ sources, metric, unit }, time, title, empty) {
      const entries = [];
      for (const { id, short, byTime } of sources) {
        const { sky, noSky, cells } = rows.get(id);
        const row = byTime?.get(time);
        if (byTime) entries.push({ short, row });
        const info = conditionInfo(row);
        // Not .hidden: SVG elements have no such property.
        sky.toggleAttribute("hidden", !info);
        noSky.hidden = Boolean(info);
        if (info) {
          setIcon(sky, info.icon);
          sky.setAttribute("aria-label", info.label);
        }
        for (const key of ["temp", "rain", "wind", "humidity"]) {
          const value = displayNumber(row?.[key], key, unit);
          paint(cells[key], value === null ? null : `${value}${key === "temp" ? "°" : ""}`, key === (metric === "precip" ? "rain" : metric));
        }
      }
      $("hour").textContent = title;
      const verdict = empty ?? hourVerdict(entries, metric, unit);
      const { low, high } = verdict;
      $("verdict").classList.toggle("single", !low);
      $("verdict").classList.toggle("long", !low && verdict.title.length > 22);
      $("verdict-title").textContent = verdict.title;
      $("verdict-note").textContent = verdict.note;
      $("lowest").textContent = low?.value ?? "";
      $("lowest-source").textContent = low?.who ?? "";
      $("highest").textContent = high?.value ?? "";
      $("highest-source").textContent = high?.who ?? "";
      return verdict;
    },
  };
}
