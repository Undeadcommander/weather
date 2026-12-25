import { $, arrange, icon, setAttribute, setIcon, setText, text } from "./dom.js";
import { averageReading, currentSummary, detailLabel, formatValue, fullDateLabel, hourLabel } from "./model.js";

// Use the chart's actual timestamps, including partial days and repeated local hours.
export function createHourlyForecast(onPick) {
  const list = $("hours");
  const cards = new Map();
  function createCard(time) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hour";
    const label = text("span", "");
    const sky = icon("cloud");
    const temp = text("b", "");
    button.append(label, sky, temp);
    button.addEventListener("click", () => onPick(time));
    return { button, label, sky, temp };
  }

  function update({ times, timezone, unit, sources, reportingSources, waiting }) {
    $("hourly").hidden = !waiting && !reportingSources.length;
    if ($("hourly").hidden) return;
    setText($("hourly-date"), fullDateLabel(times[0], timezone));
    for (const time of cards.keys()) if (!times.includes(time)) cards.delete(time);
    arrange(list, times.map((time) => {
      if (!cards.has(time)) cards.set(time, createCard(time));
      const { button, label, sky, temp } = cards.get(time);
      button.disabled = waiting;
      const rows = sources.map(({ byTime }) => byTime?.get(time));
      const summary = currentSummary(rows);
      const average = averageReading(rows, "temp", unit);
      const value = formatValue(average, "temp", unit);
      const condition = summary?.condition?.label ?? (summary?.isTied ? "Mixed conditions" : "");
      setText(label, hourLabel(time, timezone));
      setText(temp, value);
      sky.classList.toggle("no-icon", !summary?.condition);
      if (summary?.condition) setIcon(sky, summary.condition.icon);
      const description = [detailLabel(time, timezone), condition, average === null ? "No temperature" : value].filter(Boolean).join(", ");
      setAttribute(button, "aria-label", description);
      setAttribute(button, "title", description);
      return button;
    }));
  }

  function show(index, chosen) {
    for (let i = 0; i < list.children.length; i++) {
      const button = list.children[i];
      setAttribute(button, "aria-pressed", String(i === index));
      setAttribute(button, "tabindex", i === chosen ? "0" : "-1");
    }
  }
  return { update, show };
}
