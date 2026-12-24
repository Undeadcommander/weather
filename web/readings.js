import { $, arrange, icon, lineKey, setAttribute, setIcon, setText, sourceNames, text } from "./dom.js";
import { METRICS, conditionInfo, displayNumber, hourVerdict } from "./model.js";

// Every source's forecast for one hour, with the lowest and highest above it.
export function createReadings({ onHighlight, onPick, onSort }) {
  const body = $("detail-rows");
  const headers = [...document.querySelectorAll("thead [data-sort]")];
  let sort = { key: null, down: true };
  // The sources with a row of their own, and the shared rows below them.
  let listed = [];
  let sharedRows = [];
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
    const name = text("button", "", "row-name");
    name.type = "button";
    const note = text("small", "");
    const label = document.createElement("span");
    label.append(...sourceNames(names), note);
    name.append(lineKey(slot), label);
    head.append(name);
    const sky = icon("cloud");
    sky.removeAttribute("aria-hidden");
    sky.setAttribute("role", "img");
    const period = text("span", "6h", "sky-period");
    const noSky = text("span", "—", "none");
    const cells = Object.fromEntries(["sky", "temp", "rain", "wind", "humidity"].map((key) => [key, document.createElement("td")]));
    cells.sky.append(sky, noSky, period);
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
    return { row, name, slot, note, sky, noSky, period, cells, message };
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
    setText(row.firstElementChild, `${sources.length} ${others ? "more " : ""}sources`);
    setAttribute(row, "title", sources.map(({ name }) => name).join(", "));
    return row;
  }

  // Highest first, then lowest first, then the usual order again.
  for (const button of headers) {
    button.addEventListener("click", () => {
      const { sort: key } = button.dataset;
      sort = sort.key !== key ? { key, down: true } : sort.down ? { key, down: false } : { key: null, down: true };
      for (const other of headers) {
        const cell = other.closest("th");
        if (other.dataset.sort === sort.key) cell.setAttribute("aria-sort", sort.down ? "descending" : "ascending");
        else cell.removeAttribute("aria-sort");
      }
      onSort(sort.key && METRICS[sort.key].label, sort.down);
    });
  }
  body.addEventListener("click", (event) => {
    const id = event.target.closest("tr[data-source]")?.dataset.source;
    if (id && !rows.get(id).name.disabled) onPick(id);
  });

  function order(time, unit) {
    let sources = listed;
    if (sort.key) {
      const values = new Map(listed.map(({ id, byTime }) => [id, displayNumber(byTime?.get(time)?.[sort.key], sort.key, unit)]));
      // Sources without a value stay last either way.
      sources = [...listed].sort((a, b) => {
        const [first, second] = [values.get(a.id), values.get(b.id)];
        if (first === null || second === null) return (first === null) - (second === null);
        return sort.down ? second - first : first - second;
      });
    }
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    arrange(body, [...sources.map(({ id }) => rows.get(id).row), ...sharedRows]);
    // Moving a row takes the focus off it.
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    // A row taken away from under the pointer never says that the pointer left.
    if (pointed && !rows.get(pointed)?.row.isConnected) point(null);
  }

  function paint(cell, value, chosen) {
    const span = cell.firstElementChild;
    setText(span, value ?? "—");
    span.classList.toggle("none", value === null);
    span.classList.toggle("chosen", chosen);
  }

  return {
    // sources: { id, name, short, slot, status, note, message, byTime }. Returns the number of rows.
    update({ sources, unit }) {
      const slots = new Map(sources.map(({ id, slot }) => [id, slot]));
      for (const [id, { slot }] of rows) {
        if (slots.get(id) !== slot) rows.delete(id);
      }
      const alike = new Map();
      for (const source of sources) if (source.message) alike.set(source.message, [...alike.get(source.message) ?? [], source]);
      const folded = [...alike].filter(([, group]) => group.length >= 2);
      const hidden = new Set(folded.flatMap(([, group]) => group));
      for (const value of shared.keys()) if (!folded.some(([message]) => message === value)) shared.delete(value);
      for (const source of sources) {
        if (!rows.has(source.id)) rows.set(source.id, createRow(source));
        const { row, name, note, cells, message } = rows.get(source.id);
        setAttribute(row, "data-status", source.status);
        setText(note, source.note);
        note.toggleAttribute("hidden", !source.note);
        setText(message, source.message ?? "");
        message.toggleAttribute("hidden", !source.message);
        for (const cell of Object.values(cells)) cell.toggleAttribute("hidden", Boolean(source.message));
        // Only a source with something to show this day can be picked out.
        name.toggleAttribute("disabled", !["ok", "stale"].includes(source.status));
      }
      listed = sources.filter((source) => !hidden.has(source));
      sharedRows = folded.map(([message, group]) => sharedRow(message, group, hidden.size < sources.length));
      setText($("wind-unit"), METRICS.wind[unit].trim());
      return listed.length + sharedRows.length;
    },
    pick(id) {
      for (const [source, { row, name }] of rows) {
        const picked = source === id && !name.disabled;
        row.classList.toggle("picked", picked);
        setAttribute(name, "aria-pressed", String(picked));
      }
    },
    // empty: what to say when no source has a forecast at all. Rows are sorted by the chosen hour, not
    // the one under the pointer, so they don't jump about while the pointer crosses the chart.
    show({ sources, metric, unit }, time, title, empty, chosenTime) {
      order(chosenTime, unit);
      const entries = [];
      for (const { id, short, byTime } of sources) {
        const { sky, noSky, period, cells } = rows.get(id);
        const row = byTime?.get(time);
        if (byTime) entries.push({ short, row });
        const info = conditionInfo(row);
        period.toggleAttribute("hidden", !info || row.conditionHours !== 6);
        setAttribute(cells.sky, "title", period.hidden ? "" : `${info.label}, outlook for the next 6 hours`);
        // Not .hidden: SVG elements have no such property.
        sky.toggleAttribute("hidden", !info);
        noSky.toggleAttribute("hidden", Boolean(info));
        if (info) {
          setIcon(sky, info.icon);
          setAttribute(sky, "aria-label", cells.sky.title || info.label);
        }
        for (const key of ["temp", "rain", "wind", "humidity"]) {
          const value = displayNumber(row?.[key], key, unit);
          paint(cells[key], value === null ? null : `${value}${key === "temp" ? "°" : ""}`, key === (metric === "precip" ? "rain" : metric));
        }
      }
      setText($("hour"), title);
      const verdict = empty ?? hourVerdict(entries, metric, unit);
      const { low, high } = verdict;
      $("verdict").classList.toggle("single", !low);
      $("verdict").classList.toggle("long", !low && verdict.title.length > 22);
      setText($("verdict-title"), verdict.title);
      setText($("verdict-note"), verdict.note);
      setText($("lowest"), low?.value ?? "");
      setText($("lowest-source"), low?.who ?? "");
      setText($("highest"), high?.value ?? "");
      setText($("highest-source"), high?.who ?? "");
      return verdict;
    },
  };
}
