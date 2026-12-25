import { CONDITIONS, DEFAULT_LOCATION, HOUR, SOURCES, validTimeZone } from "../shared/weather.js";

export const METRICS = {
  temp: { label: "temperature", F: "°", C: "°" },
  rain: { label: "precipitation chance", F: "%", C: "%" },
  wind: { label: "wind", F: " mph", C: " km/h" },
  humidity: { label: "humidity", F: "%", C: "%" },
  precip: { label: "precipitation data" },
  snow: { F: " in", C: " cm" },
};

// Groups for the sources panel. The areas (south, north, west, east) are generous outlines of
// everywhere the group's sources reach together: outside them, none of the group can answer.
export const REGIONS = [
  { id: "north-america", name: "North America", areas: [[5, 90, -180, -10], [60, 90, 160, 180], [11, 22, 143, 147], [-16, -10, -173, -168]] },
  { id: "world", name: "Worldwide" },
  { id: "europe", name: "Europe", areas: [[20, 75, -40, 65]] },
  { id: "japan", name: "Japan", areas: [[22, 48, 120, 150]] },
];

export function regionCovers({ areas }, { latitude, longitude }) {
  return !areas || areas.some(([south, north, west, east]) =>
    latitude >= south && latitude <= north && longitude >= west && longitude <= east);
}

// The order sources are compared in: the best-known first, then the order they are defined in.
const PRIORITY = ["nws", "open-meteo", "met-norway", "ecmwf", "gfs", "ukmo"];
const rank = ({ id }) => (PRIORITY.indexOf(id) + PRIORITY.length + 1) % (PRIORITY.length + 1);
const RANKED_SOURCES = [...SOURCES].sort((a, b) => rank(a) - rank(b));

// Gives every switched-on source a line slot it keeps while others come and go. Slots pick the
// color (8) and dash (4), and stay unique for the first 32 sources.
export function lineSlots(enabled, saved) {
  const slots = {};
  const used = new Set();
  for (const id of enabled) {
    const slot = saved && Object.hasOwn(saved, id) ? saved[id] : null;
    if (!Number.isInteger(slot) || slot < 0 || slot >= SOURCES.length || used.has(slot)) continue;
    slots[id] = slot;
    used.add(slot);
  }
  let next = 0;
  for (const { id } of RANKED_SOURCES) {
    if (!enabled.includes(id) || Object.hasOwn(slots, id)) continue;
    while (used.has(next)) next++;
    slots[id] = next;
    used.add(next);
  }
  return slots;
}

export function lineStyle(slot) {
  return { color: slot % 8, dash: (slot + Math.floor(slot / 8)) % 4 };
}

const formatters = new Map();
function format(time, timezone, shape, options) {
  const key = `${shape}|${timezone}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, ...options });
    formatters.set(key, formatter);
    if (formatters.size > 80) formatters.delete(formatters.keys().next().value);
  }
  return formatter.format(time);
}

function computeDateKey(time, timezone) {
  const key = format(time, timezone, "day", { year: "numeric", month: "2-digit", day: "2-digit" });
  const [month, day, year] = key.split("/");
  return `${year}-${month}-${day}`;
}

// render() asks for the date of every forecast hour of every source; Intl formatting dominates that loop.
const dayKeys = new Map();
export function dateKey(time, timezone) {
  let zone = dayKeys.get(timezone);
  if (!zone) {
    zone = new Map();
    dayKeys.set(timezone, zone);
    if (dayKeys.size > 8) dayKeys.delete(dayKeys.keys().next().value);
  }
  let key = zone.get(time);
  if (key === undefined) {
    if (zone.size >= 4096) zone.clear();
    key = computeDateKey(time, timezone);
    zone.set(time, key);
  }
  return key;
}

export function dateChoices(now, timezone, end) {
  const base = Date.parse(`${dateKey(now, timezone)}T00:00:00Z`);
  const last = Date.parse(`${dateKey(end, timezone)}T00:00:00Z`);
  return Array.from({ length: Math.max(1, 1 + (last - base) / (24 * HOUR)) }, (_, offset) => {
    const time = base + offset * 24 * HOUR;
    const key = new Date(time).toISOString().slice(0, 10);
    // The month is named only where it is new.
    const shape = offset === 0 || key.endsWith("-01") ? { month: "short", day: "numeric" } : { day: "numeric" };
    return {
      key,
      name: offset === 0 ? "Today" : format(time, "UTC", "weekday-short", { weekday: "short" }),
      date: format(time, "UTC", `date-${Object.keys(shape).join("-")}`, shape),
    };
  });
}

export function localHour(time, timezone) {
  return Number(format(time, timezone, "hour-number", { hour: "2-digit", hourCycle: "h23" }));
}

export function hourLabel(time, timezone, withZone = false) {
  const zone = withZone ? { timeZoneName: "short" } : {};
  return format(time, timezone, withZone ? "hour-zone" : "hour", { hour: "numeric", minute: "2-digit", ...zone }).replace(":00 ", " ");
}

export function detailLabel(time, timezone) {
  return `${format(time, timezone, "weekday", { weekday: "short", month: "short", day: "numeric" })}, ${hourLabel(time, timezone, true)}`;
}

export function fullDateLabel(time, timezone) {
  return format(time, timezone, "full-date", { weekday: "long", month: "long", day: "numeric" });
}

export function locationLabel({ name, region, country }) {
  const context = [region, country].find((value) => value && value !== name);
  return context ? `${name}, ${context}` : name;
}

// Whether two locations would return the same forecasts; labels such as the name may differ.
export function samePlace(a, b) {
  return a.latitude === b.latitude && a.longitude === b.longitude &&
    a.countryCode === b.countryCode && a.timezone === b.timezone;
}

export function normalizePreferences(value) {
  const ids = SOURCES.map(({ id }) => id);
  const saved = value?.location;
  const validLabel = (text) => typeof text === "string" && text.length <= 100;
  const enabled = SOURCES.filter(({ id, model, provider }) => Array.isArray(value?.enabled) ? value.enabled.includes(id) : !model && !provider).map(({ id }) => id);
  const locationIsValid = saved && ["name", "region", "country", "countryCode"].every((key) => validLabel(saved[key])) &&
    saved.name.trim() && /^([A-Z]{2})?$/.test(saved.countryCode) &&
    Number.isFinite(saved.latitude) && Math.abs(saved.latitude) <= 90 &&
    Number.isFinite(saved.longitude) && Math.abs(saved.longitude) <= 180 && validTimeZone(saved.timezone);
  return {
    unit: value?.unit === "C" ? "C" : "F",
    enabled,
    slots: lineSlots(enabled, value?.slots),
    favorites: ids.filter((id) => Array.isArray(value?.favorites) && value.favorites.includes(id)),
    favoritesOnly: value?.favoritesOnly === true,
    location: locationIsValid ? saved : DEFAULT_LOCATION,
  };
}

export function compareSources({ enabled, favorites, favoritesOnly }) {
  return RANKED_SOURCES.filter(({ id }) => enabled.includes(id) && (!favoritesOnly || favorites.includes(id)));
}

export function atHour(now) {
  return Math.floor(now / HOUR) * HOUR;
}

export function timesForDay(day, timezone) {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const times = [];
  for (let t = midnight - 15 * HOUR; t <= midnight + 39 * HOUR; t += HOUR) {
    if (dateKey(t, timezone) === day) times.push(t);
    else if (times.length) break;
  }
  return times;
}

// The hours to name along a chart: every sixth, or every third when only part of a day is shown.
export function namesHour(time, timezone, count) {
  return localHour(time, timezone) % (count > 12 ? 6 : 3) === 0;
}

export function displayNumber(value, metric, unit) {
  if (!Number.isFinite(value)) return null;
  if (metric === "temp" && unit === "F") return Math.round(value * 1.8 + 32);
  if (metric === "wind" && unit === "F") return Math.round(value / 1.609344);
  return Math.round(value);
}

export function formatValue(value, metric, unit) {
  if (!Number.isFinite(value)) return "—";
  return `${value}${METRICS[metric][unit]}`;
}

// Averages the unrounded readings, then converts and rounds once, so display rounding doesn't skew the mean.
export function averageReading(rows, metric, unit) {
  const values = rows.map((row) => row?.[metric]).filter(Number.isFinite);
  if (!values.length) return null;
  return displayNumber(values.reduce((sum, value) => sum + value, 0) / values.length, metric, unit);
}

// The lowest and highest of a set of displayed values, or null when there is nothing to compare.
export function spread(values) {
  const usable = values.filter(Number.isFinite);
  if (usable.length < 2) return null;
  const min = Math.min(...usable);
  const max = Math.max(...usable);
  return { min, max, gap: max - min };
}

// The first hour with the widest gap between sources, or null when they never differ.
export function widestGap(times, series, from = -Infinity) {
  let widest = null;
  times.forEach((time, index) => {
    if (time < from) return;
    const at = spread(series.map(({ values }) => values[index]));
    if (at && at.gap > (widest?.gap ?? 0)) widest = { ...at, time };
  });
  return widest;
}

const HOURLY_READINGS = 18;

// One day of the day strip. sources: a Map of readings by time for each reporting source.
export function dayOverview(times, sources, unit, timezone, current) {
  const ahead = times.filter((time) => time >= current);
  const temps = (list, byTime) => list.map((time) => byTime.get(time)?.temp).filter(Number.isFinite);
  // Highs and lows come from sources that cover most of the day hour by hour. Without one, today
  // describes what is left of it, and other days use sources that report every few hours.
  let days = sources.map((byTime) => temps(times, byTime)).filter(({ length }) => length >= HOURLY_READINGS);
  if (!days.length) {
    const covers = (byTime) => {
      const reported = ahead.filter((time) => Number.isFinite(byTime.get(time)?.temp));
      if (ahead.length < times.length) return reported.length >= Math.max(1, ahead.length * .75);
      return reported.length >= 4 && localHour(reported[0], timezone) <= 9 && localHour(reported.at(-1), timezone) >= 18;
    };
    days = sources.filter(covers).map((byTime) => temps(ahead, byTime));
  }
  const average = (values) => values.length
    ? displayNumber(values.reduce((sum, value) => sum + value, 0) / values.length, "temp", unit) : null;

  const series = sources.map((byTime) => ({ values: ahead.map((time) => displayNumber(byTime.get(time)?.temp, "temp", unit)) }));
  const compared = ahead.some((_, index) => spread(series.map(({ values }) => values[index])));
  const reported = ahead.filter((time) => sources.some((byTime) => byTime.has(time)));
  const daytime = reported.filter((time) => localHour(time, timezone) >= 7 && localHour(time, timezone) < 21);
  const rows = (daytime.length ? daytime : reported).flatMap((time) => sources.map((byTime) => byTime.get(time)));
  return {
    high: average(days.map((values) => Math.max(...values))),
    low: average(days.map((values) => Math.min(...values))),
    gap: compared ? widestGap(ahead, series)?.gap ?? 0 : null,
    sources: series.filter(({ values }) => values.some(Number.isFinite)).length,
    last: reported.at(-1) ?? null,
    condition: conditionInfo(commonRow(rows)),
  };
}

function commonRow(rows) {
  const counts = new Map();
  for (const row of rows) if (conditionInfo(row)) counts.set(row.condition, (counts.get(row.condition) ?? 0) + 1);
  const [condition] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  const matching = condition ? rows.filter((row) => row?.condition === condition) : [];
  // Winter mornings start dark: a clear day is sunny, not a moon.
  return matching.find(({ night }) => !night) ?? matching[0];
}

function median(values) {
  const usable = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!usable.length) return null;
  const center = Math.floor(usable.length / 2);
  return usable.length % 2 ? usable[center] : (usable[center - 1] + usable[center]) / 2;
}

export function conditionInfo(row) {
  if (!row || !Object.hasOwn(CONDITIONS, row.condition)) return null;
  const info = CONDITIONS[row.condition];
  if (row.condition !== "clear") return info;
  return row.night ? { ...info, icon: "moon" } : { ...info, label: "Sunny" };
}

function hasSnow(row) {
  return row?.snowfall > 0 || row?.snowMentioned === true || row?.condition === "snow";
}

// Hourly snowfall when the source gives an amount; null when it only mentions snow, or says nothing.
function snowAmount(row, unit) {
  if (!Number.isFinite(row?.snowfall) || (row.snowfall === 0 && hasSnow(row))) return null;
  return unit === "F" ? row.snowfall / 2.54 : row.snowfall;
}

function formatSnow(amount) {
  const rounded = Number(amount.toFixed(2));
  return amount > 0 && !rounded ? "<0.01" : String(rounded);
}

const WET = new Set(["drizzle", "rain", "freezingRain", "sleet", "hail", "snow", "thunder"]);

// What falls in one hour: { name, icon, chance, amount }, or null when the source doesn't say.
export function precipitation(row, unit) {
  if (row?.conditionHours === 6) return null;
  return precipitationSummary(row, unit);
}

function precipitationSummary(row, unit) {
  const chance = displayNumber(row?.rain, "rain", unit);
  const amount = snowAmount(row, unit);
  const info = conditionInfo(row);
  const wet = WET.has(row?.condition);
  if (amount > 0 || row?.condition === "snow") return { name: "Snow", icon: "snow", chance, amount };
  if (wet) return { name: info.label, icon: info.icon, chance, amount: null };
  if (hasSnow(row)) return { name: "Snow possible", icon: "snow", chance, amount: null };
  // Without a sky to go by, a source counts on rain once it is more likely than not.
  if (!info && chance > 50) return { name: "Rain", icon: "rain", chance, amount: null };
  return info || chance !== null || amount === 0 ? { name: "Dry", icon: null, chance, amount: null } : null;
}

// A six-hour outlook can begin the previous evening. Keep it out of hourly verdicts.
export function stripReading(byTime, time, unit) {
  for (let offset = 0; offset < 6; offset++) {
    const row = byTime.get(time - offset * HOUR);
    if (row?.conditionHours === 6) {
      const summary = precipitationSummary(row, unit);
      return summary && { ...summary, periodStart: row.t };
    }
    if (row) return offset ? null : precipitation(row, unit);
  }
  return null;
}

// Joins neighboring hours with the same precipitation into runs for one source's strip.
// detail is the snow that falls in the run, or its highest chance. end is exclusive; alone marks a
// single reading with nothing reported on either side.
export function precipitationRuns(times, byTime, unit) {
  const cells = times.map((time) => stripReading(byTime, time, unit));
  const runs = [];
  cells.forEach((cell, index) => {
    if (!cell) return;
    let run = runs.at(-1);
    if (run?.end !== index || run.name !== cell.name || run.periodStart !== cell.periodStart) {
      runs.push(run = { name: cell.name, icon: cell.icon, start: index, cells: [] });
      if (cell.periodStart != null) run.periodStart = cell.periodStart;
    }
    run.end = index + 1;
    run.cells.push(cell);
  });
  return runs.map(({ cells: hours, ...run }) => {
    const reported = (key) => hours.map((hour) => hour[key]).filter((value) => value !== null);
    const amounts = reported("amount");
    const chances = reported("chance");
    const snow = amounts.length ? `${formatSnow(amounts.reduce((sum, amount) => sum + amount, 0))}${METRICS.snow[unit]}` : "";
    const chance = chances.length ? `${Math.max(...chances)}%` : "";
    return {
      ...run, detail: run.icon ? snow || chance : "",
      label: [run.name, snow, chance && `up to ${chance} chance`].filter(Boolean).join(", "),
      alone: run.periodStart == null && hours.length === 1 && !cells[run.start - 1] && !cells[run.end],
    };
  });
}

const listed = (words) => words
  .map((word, index) => index && /^[A-Z]/.test(word) ? word[0].toLowerCase() + word.slice(1) : word)
  .join(", ").replace(/, ([^,]*)$/, " or $1");

// What the readings say about one hour. entries: { short, row } for each reporting source.
export function hourVerdict(entries, metric, unit) {
  const name = (list) => list.length > 1 ? `${list.length} sources` : list[0].short;
  // "Every source" only when none is missing this hour or reading.
  const all = (count) => count === entries.length ? "Every source" : `${count} sources`;
  const format = (value) => formatValue(value, metric, unit);
  const values = entries.map((entry) => ({ ...entry, value: displayNumber(entry.row?.[metric], metric, unit) })).filter(({ value }) => value !== null);
  const range = spread(values.map(({ value }) => value));
  if (range?.gap > 0) {
    const end = (value) => ({ value: format(value), who: name(values.filter((entry) => entry.value === value)) });
    return { title: format(range.gap), note: "apart", low: end(range.min), high: end(range.max) };
  }
  if (metric === "precip") {
    const labels = entries.map(({ short, row }) => ({ short, label: precipitation(row, unit)?.name })).filter(({ label }) => label);
    const distinct = [...new Set(labels.map(({ label }) => label))];
    if (!labels.length) return { title: "No data", note: "No source reports this hour" };
    return {
      title: distinct.length > 3 ? `${distinct.length} different forecasts` : listed(distinct),
      note: labels.length === 1 ? `Only ${labels[0].short} reports this hour` : distinct.length > 1 ? "Sources disagree" : `${all(labels.length)} ${labels.length === entries.length ? "agrees" : "agree"}`,
    };
  }
  if (range) return { title: "All agree", note: `${all(values.length)} ${values.length === entries.length ? "says" : "say"} ${format(range.min)}` };
  if (values.length) return { title: format(values[0].value), note: `Only ${values[0].short} reports this hour` };
  return { title: "No data", note: "No source reports this hour" };
}

export function currentSummary(rows) {
  const readings = rows.filter(Boolean);
  if (!readings.length) return null;
  const hourly = readings.filter((row) => !row.conditionHours && conditionInfo(row));
  const counts = new Map();
  for (const row of hourly) counts.set(row.condition, (counts.get(row.condition) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const condition = ranked[0]?.[0];
  const isTied = ranked.length > 1 && ranked[0][1] === ranked[1][1];
  return {
    temp: median(readings.map(({ temp }) => temp)),
    rain: median(readings.map(({ rain }) => rain)),
    wind: median(readings.map(({ wind }) => wind)),
    humidity: median(readings.map(({ humidity }) => humidity)),
    condition: isTied ? null : conditionInfo(hourly.find((row) => row.condition === condition)),
    isTied,
  };
}
