import { DEFAULT_LOCATION, HOUR, SOURCES } from "../shared/weather.js";
import { fetchBrightSky } from "../shared/bright-sky.js";
import { allowOpenMeteoProbe, fetchOpenMeteo } from "../shared/open-meteo.js";
import { fetchBrowserForecast, findBrowserLocations } from "../shared/browser-providers.js";
import {
  METRICS, REGIONS, atHour, averageReading, compareSources, currentSummary, dateChoices, dateKey, dayOverview,
  detailLabel, displayNumber, formatValue, hourLabel, lineSlots, localHour, locationLabel, normalizePreferences,
  regionCovers, samePlace, spread, stripReading, timesForDay, widestGap,
} from "./model.js";
import { MAX_FORECAST_AGE, ageLabel, packForecasts, savedNote, unpackForecasts, usable } from "./saved-forecasts.js";
import { $, lineKey, setAttribute, setIcon, setText, text } from "./dom.js";
import { createChart } from "./chart.js";
import { createDayStrip, widescreen } from "./day-strip.js";
import { createHourlyForecast } from "./hourly.js";
import { createPopover } from "./popover.js";
import { createReadings } from "./readings.js";
import { createStrips } from "./strips.js";
import { createSourcesPanel } from "./sources-panel.js";
import { createAurora } from "./aurora.js";
import { initializeTheme } from "./theme.js";

// Before the theme, which tells it to draw.
createAurora($("aurora"), $("moving-lights"));
initializeTheme();

const STORE_KEY = "skylens.preferences.v1";
const FORECASTS_KEY = "skylens.forecasts.v1";
const DEVICE_FIX_KEY = "skylens.device-fix.v1";
const DEVICE_FIX_MAX_AGE = 30 * 24 * HOUR;
const STATIC_HOSTING = typeof __SKYLENS_STATIC__ !== "undefined" && __SKYLENS_STATIC__;
const US_COVERAGE = new Set(["US", "PR", "GU", "VI", "AS", "MP", "UM"]);

function readPreferences() {
  try {
    const saved = normalizePreferences(JSON.parse(localStorage.getItem(STORE_KEY)));
    // Older versions saved a device fix with only a display label to identify it.
    if (saved.location.device || (!saved.location.countryCode && !saved.location.country &&
        ["Recent device location", "Device location", "Current location"].includes(saved.location.name))) {
      saved.location = { ...saved.location, device: true, name: "Device location" };
    }
    return saved;
  } catch {
    return normalizePreferences();
  }
}

const preferences = readPreferences();
let devicePermission;
async function watchDevicePermission() {
  try {
    const permission = await navigator.permissions?.query({ name: "geolocation" });
    if (!permission) return;
    if (permission !== devicePermission) {
      devicePermission?.removeEventListener?.("change", permissionChanged);
      devicePermission = permission;
      permission.addEventListener?.("change", permissionChanged);
    }
    return permission.state;
  } catch {
    // Without a permission check, only a new, user-requested fix can be used.
  }
}

// Check before reading saved forecasts or sending any coordinates to providers.
const hasDeviceFix = Boolean(readDeviceFix());
if (preferences.location.device || hasDeviceFix) {
  if (await watchDevicePermission() !== "granted" || !hasDeviceFix) {
    forgetDeviceFix();
    if (preferences.location.device) {
      preferences.location = DEFAULT_LOCATION;
      forgetForecasts();
      persist();
    }
  }
}
// time is the chosen hour; hover the one under the pointer, which shows instead while there is one.
const state = {
  day: null, metric: "temp", time: null, automaticTime: true, hover: null, pinned: null, pointed: null,
  results: readForecasts(), pending: new Map(), retries: new Map(),
};
// Upper-bound delays before each automatic retry; each is jittered to 75–100% of its value so
// sources that failed together do not all retry at the same moment.
const RETRY_DELAYS = [2_000, 5_000, 10_000];
let resultVersion = 0;
let view;

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(preferences));
  } catch {
    // Preferences are still available for this visit when storage is blocked.
  }
}

function readForecasts() {
  try {
    return unpackForecasts(JSON.parse(localStorage.getItem(FORECASTS_KEY)), preferences.location, Date.now());
  } catch {
    return new Map();
  }
}

// Set when a fresh forecast arrives; saved once every source has answered, when the page is idle.
let unsavedForecasts = false;
const whenIdle = window.requestIdleCallback ?? ((run) => setTimeout(run, 200));
function saveForecasts() {
  unsavedForecasts = false;
  whenIdle(() => {
    const ids = inComparison().map(({ id }) => id);
    const packed = packForecasts(ids, state.results, preferences.location, Date.now());
    if (!packed) return;
    try {
      localStorage.setItem(FORECASTS_KEY, JSON.stringify(packed));
    } catch {
      // Without storage, the next visit waits for the providers as before.
    }
  });
}

function forgetForecasts() {
  try {
    localStorage.removeItem(FORECASTS_KEY);
  } catch {}
}

function announce(message) {
  $("announcement").textContent = message;
}

function canReport(source) {
  const country = preferences.location.countryCode;
  return source !== "nws" || !country || US_COVERAGE.has(country);
}

function inComparison() {
  return compareSources(preferences);
}

function reporting(source) {
  return state.results.get(source)?.status === "ok";
}

function isPending(active) {
  return active.some(({ id }) => state.pending.has(id));
}

// Device positions have no city or country, only a label such as "Current location".
function placeName() {
  const { name, country, countryCode } = preferences.location;
  return country || countryCode ? name : "your location";
}

// Says when a provider's limit ends, in the device's own time, or null when it isn't worth saying.
// To the nearest five minutes, so that sources with the same limit say the same.
function limitNote({ retryAt, daily }) {
  if (!(retryAt - Date.now() > 3 * 60_000)) return null;
  return `${daily ? "Daily limit" : "Limit"} reached, back at ${hourLabel(Math.round(retryAt / (5 * 60_000)) * 5 * 60_000)}`;
}

// The same note when every source waits for a limit. Most sources come through Open-Meteo, so they
// reach it together.
function sharedLimit(active) {
  const notes = active.map(({ id }) => sourceStatus(id)).filter(({ status }) => status !== "outside").map(({ message }) => message);
  return notes.length && notes.every(Boolean) ? notes[0] : null;
}

// What a switched-on source is doing. Only lasting problems get a note in the sources panel: a note
// for every quick load would push the list around.
function sourceStatus(id) {
  const result = state.results.get(id);
  const loading = state.pending.has(id);
  if (preferences.favoritesOnly && !preferences.favorites.includes(id)) return { status: "filtered", note: "Not a favorite", short: "" };
  if (!canReport(id) || result?.status === "unsupported") {
    return { status: "outside", note: `Doesn’t cover ${placeName()}`, short: "", message: "Not covered here" };
  }
  const limit = result?.status === "unavailable" && !loading && limitNote(result);
  if (limit) return { status: "unavailable", loading, note: limit, short: "", message: limit };
  if (result?.status === "unavailable") {
    return { status: "unavailable", loading, note: loading ? "Trying again…" : "Unavailable right now", short: loading ? "Trying again…" : "Unavailable" };
  }
  if (!result) return { status: "loading", loading: true, note: "", short: "Loading…" };
  if (!view.availableSources.has(id)) {
    const missing = `No ${METRICS[state.metric].label} this day`;
    return { status: "missing", loading, note: missing, short: "" };
  }
  const age = Date.now() - result.retrievedAt;
  const saved = result.stale ? age >= 10 * 60_000 ? `Saved ${ageLabel(age)}` : "Saved" : "";
  return { status: result.stale ? "stale" : "ok", loading, note: loading ? "" : saved, short: loading ? "" : saved };
}

// Every source that may report for the place. Some cover only part of their region, and say so when asked.
function areaSources() {
  return SOURCES.filter((source) => canReport(source.id) && state.results.get(source.id)?.status !== "unsupported" &&
    regionCovers(REGIONS.find(({ id }) => id === source.region), preferences.location)).map(({ id }) => id);
}

// The sources "Include all" switched on. earlier is the choice before that button, "Uncheck all" or
// "Reset", which can be brought back until something else is chosen; by says which button it was.
let included = new Set();
let earlier = null;
const DEFAULT_SOURCES = normalizePreferences().enabled;

function rememberSources(by) {
  const { enabled, favoritesOnly, slots } = preferences;
  earlier = { by, enabled, favoritesOnly, slots };
}

function restoreSources() {
  preferences.favoritesOnly = earlier.favoritesOnly;
  preferences.slots = earlier.slots;
  enable(earlier.enabled);
  included.clear();
  earlier = null;
  announce("Your earlier sources are back.");
}

function enable(ids) {
  preferences.enabled = ids;
  preferences.slots = lineSlots(ids, preferences.slots);
  persist();
}

const updateSourcesPanel = createSourcesPanel({
  onOpen: renderSourceCards,
  onToggle({ id }, on) {
    included.delete(id);
    earlier = null;
    enable(on ? [...preferences.enabled, id] : preferences.enabled.filter((other) => other !== id));
    loadForecasts();
  },
  onIncludeAll() {
    if (earlier?.by === "include") restoreSources();
    else {
      const { enabled } = preferences;
      rememberSources("include");
      included = new Set(areaSources().filter((id) => !enabled.includes(id)));
      // The filter would hide what was just switched on.
      preferences.favoritesOnly = false;
      enable([...enabled, ...included]);
      announce("All sources in your area are on.");
    }
    loadForecasts();
  },
  onUncheckAll() {
    if (earlier?.by === "uncheck") restoreSources();
    else {
      rememberSources("uncheck");
      included.clear();
      enable([]);
      announce("All sources are off.");
    }
    loadForecasts();
  },
  onReset() {
    if (earlier?.by === "reset") restoreSources();
    else {
      rememberSources("reset");
      included.clear();
      preferences.favoritesOnly = false;
      enable(DEFAULT_SOURCES);
      announce("Only the default sources are on.");
    }
    loadForecasts();
  },
  onFavorite({ id, name }) {
    const wasFavorite = preferences.favorites.includes(id);
    preferences.favorites = wasFavorite ? preferences.favorites.filter((other) => other !== id) : [...preferences.favorites, id];
    persist();
    // Favorites only change which sources compare while the favorites filter is on.
    if (preferences.favoritesOnly) loadForecasts();
    else renderSources();
    announce(wasFavorite ? `${name} removed from favorites.` : `${name} added to favorites.`);
  },
  onFavoritesOnly(on) {
    earlier = null;
    preferences.favoritesOnly = on;
    persist();
    loadForecasts();
  },
});

function renderSourceCards() {
  const { enabled, favoritesOnly } = preferences;
  const isDefault = !favoritesOnly && enabled.length === DEFAULT_SOURCES.length && DEFAULT_SOURCES.every((id) => enabled.includes(id));
  updateSourcesPanel(preferences, sourceStatus, (region) => regionCovers(region, preferences.location), placeName(), {
    include: earlier?.by === "include" ? "undo" : !favoritesOnly && areaSources().every((id) => enabled.includes(id)) ? "none" : "add",
    uncheck: earlier?.by === "uncheck" ? "undo" : enabled.length ? "uncheck" : "none",
    reset: earlier?.by === "reset" ? "undo" : isDefault ? "none" : "reset",
  });
}

function renderSources() {
  if ($("sources").open) renderSourceCards();
  const { length } = view.active;
  setText($("sources-pill-count"), length === 1 ? "1 source" : `${length} sources`);
  setText($("sources-on"), preferences.favoritesOnly
    ? `${length} ${length === 1 ? "favorite" : "favorites"}` : `${length} of ${SOURCES.length} on`);
  const busy = isPending(view.active);
  setAttribute($("refresh"), "aria-busy", String(busy));
  setAttribute($("refresh"), "aria-disabled", String(busy));
  if (busy) $("refresh").classList.add("spinning");
}

// Stop the refresh icon only at the end of a full turn, so quick refreshes still show one.
$("refresh").querySelector(".icon").addEventListener("animationiteration", () => {
  if ($("refresh").getAttribute("aria-busy") !== "true") $("refresh").classList.remove("spinning");
});

// Progress notes for quick location lookups would flash on and off, so they appear only after
// a short wait, and once shown, stay up long enough to read before clearing.
const geoStatus = { timer: 0, shownAt: 0 };
function setGeoStatus(text, { progress = false } = {}) {
  const element = $("geo-status");
  clearTimeout(geoStatus.timer);
  const progressShown = geoStatus.shownAt > 0;
  if (progress) {
    if (progressShown) element.textContent = text;
    else geoStatus.timer = setTimeout(() => {
      element.textContent = text;
      geoStatus.shownAt = performance.now();
    }, 400);
    return;
  }
  const show = () => {
    element.textContent = text;
    geoStatus.shownAt = 0;
  };
  const hold = text === "" && progressShown ? geoStatus.shownAt + 900 - performance.now() : 0;
  if (hold > 0) geoStatus.timer = setTimeout(show, hold);
  else show();
}

function renderPlace() {
  const { location } = preferences;
  const label = locationLabel(location);
  setText($("place-name"), location.name);
  setText($("place-region"), label.slice(location.name.length));
  setText($("page-title"), `Weather for ${label}`);
}

// The header always describes the present, whatever hour is chosen below.
function renderNow(waiting, current) {
  const { active, timezone, unit, reportingSources } = view;
  const results = reportingSources.map(({ id }) => state.results.get(id));
  // A forecast can start with the next hour, just after the current one has ended.
  const time = Math.min(...results.map(({ rows }) => rows.find(({ t }) => t >= current)?.t ?? Infinity));
  const rows = results.map(({ byTime }) => byTime.get(time));
  const summary = currentSummary(rows);
  $("now").classList.toggle("blank", !summary);
  setText($("now-temperature"), summary ? formatValue(averageReading(rows, "temp", unit), "temp", unit) : "");
  setIcon($("now-icon"), summary?.condition?.icon ?? "cloud");
  setText($("now-condition"), summary ? summary.condition?.label ?? (summary.isTied ? "Mixed conditions" : "Forecast") :
    waiting ? "Loading forecast" : active.length ? "Forecast unavailable" : "No sources on");
  setText($("now-note"), !summary
    ? waiting ? "Sources appear as they answer" : active.length ? sharedLimit(active) ?? "Your sources aren’t answering" : "Choose a source to begin"
    : savedNote(results, isPending(active), Date.now()) ??
      `${time === current ? "This hour" : `At ${hourLabel(time, timezone)}`}, ${results.length > 1 ? "across your sources" : `from ${reportingSources[0].name}`}`);
  for (const metric of ["rain", "wind", "humidity"]) {
    setText($(`now-${metric}`), formatValue(displayNumber(summary?.[metric], metric, unit), metric, unit));
  }
}

const updateDays = createDayStrip((day) => {
  const isNew = day !== state.day;
  state.day = day;
  state.time = null;
  state.hover = null;
  render();
  if (isNew) drawIn();
});

// A different metric or selected day doesn't change coverage or daily summaries.
let calendar;
function forecastDays(reportingSources, now, current, today, timezone, unit) {
  const key = [today, current, unit, timezone, ...reportingSources.map(({ id }) => `${id}:${state.results.get(id).version ?? 0}`)].join("|");
  if (calendar?.key === key) return calendar;
  const available = new Set();
  // Until something answers, hold room for the longest forecasts so the strip doesn't shift later.
  let end = reportingSources.length ? current : current + 15 * 24 * HOUR;
  for (const { id } of reportingSources) {
    for (const { t } of state.results.get(id).rows) {
      if (t < current) continue;
      const day = dateKey(t, timezone);
      if (day < today) continue;
      available.add(day);
      end = Math.max(end, t);
    }
  }
  const choices = dateChoices(now, timezone, end);
  const sources = reportingSources.map(({ id }) => state.results.get(id).byTime);
  const days = available.size ? choices.filter((choice) => available.has(choice.key)).map((choice) => ({
    ...choice, overview: dayOverview(timesForDay(choice.key, timezone), sources, unit, timezone, current),
  })) : choices;
  calendar = { key, choices, available, days };
  return calendar;
}

function renderOptions() {
  for (const button of document.querySelectorAll("[data-metric]")) {
    setAttribute(button, "aria-pressed", String(button.dataset.metric === state.metric));
  }
  for (const button of document.querySelectorAll("[data-unit]")) {
    setAttribute(button, "aria-pressed", String(button.dataset.unit === preferences.unit));
  }
}

// Why there is nothing to compare: { title, note, action, verdict }.
function emptyMessage() {
  const { active, reportingSources, metric } = view;
  if (!active.length) {
    return preferences.favoritesOnly
      ? { title: "No favorites to compare", note: "Star a source, or turn off Compare favorites only.", action: "sources" }
      : { title: "Nothing to compare yet", note: "Choose at least one source.", action: "sources" };
  }
  if (reportingSources.length) {
    return { title: `No ${METRICS[metric].label} this day`, note: "Try another day, or add a source that reports it.", action: "sources" };
  }
  if (active.every(({ id }) => sourceStatus(id).status === "outside")) {
    return { title: `Your sources don’t cover ${placeName()}`, note: "Choose one that does.", action: "sources" };
  }
  const limit = sharedLimit(active);
  if (limit) return { title: limit, note: "Until then, try MET Norway. It works everywhere.", action: "sources" };
  return { title: "No source answered", note: "Check your connection, or try other sources.", action: "retry" };
}

let emptyAction = null;
function renderComparison(waiting) {
  const { active, availableSources, reportingSources, metric, widest, compared } = view;
  const isPrecip = metric === "precip";
  const hasData = availableSources.size > 0;
  $("comparison").classList.toggle("shows-strips", hasData && isPrecip);
  $("chart-loading").toggleAttribute("hidden", !waiting);
  $("empty").toggleAttribute("hidden", hasData || waiting);
  $("plot").toggleAttribute("hidden", !hasData || isPrecip);
  $("strips").toggleAttribute("hidden", !(hasData && isPrecip));
  $("legend").toggleAttribute("hidden", !(hasData || waiting) || isPrecip);
  if (!hasData && !waiting) {
    const { title, note, action } = emptyMessage();
    emptyAction = action;
    setText($("empty-title"), title);
    setText($("empty-note"), note);
    const busy = String(action === "retry" && isPending(active));
    $("empty-action").setAttribute("aria-busy", busy);
    $("empty-action").setAttribute("aria-disabled", busy);
    setText($("empty-action"), action === "sources" ? "Choose sources" : isPending(active) ? "Trying again…" : "Try again");
  }
  if (hasData && isPrecip) strips.update(view);

  $("widest").toggleAttribute("hidden", !widest);
  if (widest) setText($("widest-label"), `Furthest apart at ${hourLabel(widest.time, view.timezone)}`);
  const note = widest || isPrecip || !hasData || reportingSources.length < 2 ? "" :
    availableSources.size < 2 ? `Only one source has ${METRICS[metric].label}` : compared ? "No difference this day" : "No hours in common this day";
  $("comparison-note").toggleAttribute("hidden", !note);
  setText($("comparison-note"), note);

  // Names every source from the start, so the readings below stay put as forecasts arrive, and is
  // kept in place while the same sources are compared, so a tapped name keeps focus.
  const legend = $("legend");
  const signature = active.map(({ id, slot }) => `${id}:${slot}`).join();
  if (legend.dataset.sources !== signature) {
    legend.dataset.sources = signature;
    legend.replaceChildren(...active.map(({ id, short, slot }) => {
      const button = text("button", "");
      button.type = "button";
      button.dataset.source = id;
      button.append(lineKey(slot), text("span", short));
      return button;
    }));
  }
  const limited = new Set(view.sources.filter(({ message }) => message).map(({ id }) => id));
  for (const button of legend.children) {
    const missing = !availableSources.has(button.dataset.source);
    // The readings say which sources are out until their limit ends.
    button.toggleAttribute("hidden", limited.has(button.dataset.source));
    setAttribute(button, "aria-pressed", String(!missing && button.dataset.source === state.pinned));
    button.classList.toggle("missing", missing);
    button.toggleAttribute("disabled", missing);
  }
}

function highlight() {
  const id = [state.pointed, state.pinned].find((source) => source && view.availableSources.has(source)) ?? null;
  chart.highlight(id);
  strips.highlight(id);
}
// Picks a source out of the chart, from its name below the chart or its row in the readings.
function pin(id) {
  state.pinned = state.pinned === id ? null : id;
  for (const button of $("legend").children) button.setAttribute("aria-pressed", String(button.dataset.source === state.pinned));
  readings.pick(state.pinned);
  highlight();
}
$("legend").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-source]");
  if (button) pin(button.dataset.source);
});

const readings = createReadings({
  onHighlight(id) {
    state.pointed = id;
    highlight();
  },
  onPick: pin,
  onSort(label, down) {
    showHour();
    announce(label ? `Sources sorted by ${label}, ${down ? "highest" : "lowest"} first.` : "Sources in their usual order.");
  },
});
const hoverHour = (index) => {
  state.hover = index === null ? null : view.times[index];
  showHour();
};
const chooseHour = (index) => selectTime(view.times[index]);
const hourly = createHourlyForecast((time) => selectTime(time, true));
widescreen.addEventListener("change", scheduleRender);
const chart = createChart($("plot"), hoverHour, chooseHour);
const strips = createStrips(hoverHour, chooseHour);
// Below this width the readings sit under the chart, so the chart itself says which hour a finger is on.
const stacked = matchMedia("(max-width: 980px)");

function showHour() {
  const { times, metric, timezone, waiting, reportingSources, active } = view;
  const time = state.hover ?? state.time;
  const index = times.indexOf(time);
  const heading = time === null ? choiceLabel : detailLabel(time, timezone);
  const empty = reportingSources.length ? null :
    active.length || waiting ? { title: "", note: "" } : { title: "No sources on", note: "Choose a source to see its forecast" };
  const verdict = readings.show(view, time, heading, empty, state.time);
  if (metric === "precip") {
    chart.leave();
    strips.show(index);
  }
  else {
    const apart = verdict.low ? `, ${verdict.title} apart` : "";
    chart.update(view, index, state.hover !== null && stacked.matches ? `${hourLabel(time, timezone)}${apart}` : "");
  }
  const chosen = times.indexOf(state.time);
  if (widescreen.matches) hourly.show(index, chosen);
  setAttribute($("hour-back"), "aria-disabled", String(chosen <= 0));
  setAttribute($("hour-on"), "aria-disabled", String(chosen < 0 || chosen === times.length - 1));
}

// Another day or reading, once shown, draws in from the left.
function drawIn() {
  (state.metric === "precip" ? strips : chart).draw();
}

function selectTime(time, spoken = false) {
  if (typeof time !== "number" || !view.times.includes(time)) return;
  state.automaticTime = false;
  state.time = time;
  state.hover = null;
  showHour();
  if (spoken) announce(`Forecast for ${detailLabel(time, view.timezone)}.`);
}

function stepHour(step) {
  const index = view.times.indexOf(state.time);
  if (index >= 0) selectTime(view.times[index + step], true);
}
$("hour-back").addEventListener("click", () => stepHour(-1));
$("hour-on").addEventListener("click", () => stepHour(1));
for (const area of [$("plot"), $("strips"), $("hours")]) {
  area.addEventListener("keydown", (event) => {
    if (state.time === null) return;
    const last = view.times.length - 1;
    const index = view.times.indexOf(state.time);
    const next = {
      ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(last, index + 1), Home: 0, End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectTime(view.times[next], true);
    if (area === $("hours")) area.children[next].focus();
  });
}
$("widest").addEventListener("click", () => { if (view.widest) selectTime(view.widest.time, true); });

// The hour a day opens on: now for today, otherwise where the sources disagree most.
function openingHour({ times, widest, reportingSources, isToday }, current) {
  const populated = times.filter((time) => reportingSources.some(({ id }) => state.results.get(id).byTime.has(time)));
  if (isToday) return populated.find((time) => time >= current) ?? populated.at(-1) ?? null;
  return widest?.time ?? populated.find((time) => localHour(time, preferences.location.timezone) >= 12) ?? populated.at(-1) ?? null;
}

// Forecast responses arrive in bursts; render them once per frame instead of once per source.
let renderFrame = 0;
let announceWhenSettled = false;
function scheduleRender() {
  if (!renderFrame) renderFrame = requestAnimationFrame(render);
}

let choiceLabel = "";
function render() {
  cancelAnimationFrame(renderFrame);
  renderFrame = 0;
  const now = Date.now();
  const { timezone } = preferences.location;
  for (const [id, result] of state.results) {
    if (result.status === "ok" && !usable(result.retrievedAt, now)) {
      // On wake, the old reading can expire before its replacement has answered.
      if (!result.failed && state.pending.has(id)) {
        state.results.delete(id);
        continue;
      }
      const { failed, retryAt, daily } = result;
      state.results.set(id, { status: "unavailable", failed, retryAt, daily, checkedAt: 0 });
    }
  }
  const { unit } = preferences;
  const active = inComparison().map((source) => ({ ...source, slot: preferences.slots[source.id] }));
  const reportingSources = active.filter(({ id }) => reporting(id));
  // Sources that failed once keep the "No source answered" message up while they are tried again.
  const waiting = !reportingSources.length && active.some(({ id }) => state.pending.has(id) && !state.results.has(id));
  const current = atHour(now);
  // In :30/:45 offset zones the UTC-aligned current hour can still fall on yesterday's local date.
  const today = dateKey(now, timezone);
  const { choices, available, days } = forecastDays(reportingSources, now, current, today, timezone, unit);
  if (!available.has(state.day)) state.day = choices.find(({ key }) => available.has(key))?.key ?? choices[0].key;
  const choice = choices.find(({ key }) => key === state.day);
  choiceLabel = choice.name === "Today" ? "Today" : `${choice.name} ${choice.date}`;
  const isToday = state.day === today;
  let times = timesForDay(state.day, timezone);
  // Most sources only look ahead, so today starts at the first hour any of them has. Waits for every
  // source to answer, so the hours change at most once, and always leaves enough of them for a chart.
  if (isToday && !active.some(({ id }) => state.pending.has(id) && !state.results.has(id))) {
    const first = times.findIndex((time) => reportingSources.some(({ id }) => state.results.get(id).byTime.has(time)));
    if (first > 0) times = times.slice(Math.min(first, times.length - 6));
  }
  const { metric } = state;

  const lines = (field) => reportingSources.map(({ id, short, slot }) => {
    const { byTime } = state.results.get(id);
    return { id, short, slot, values: times.map((time) => displayNumber(byTime.get(time)?.[field], field, unit)) };
  });
  const isPrecip = metric === "precip";
  const series = lines(isPrecip ? "temp" : metric);
  const widest = widestGap(times, series, isToday ? current : -Infinity);
  const availableSources = new Set(isPrecip
    ? reportingSources.filter(({ id }) => times.some((time) => stripReading(state.results.get(id).byTime, time, unit))).map(({ id }) => id)
    : series.filter(({ values }) => values.some((value) => value !== null)).map(({ id }) => id));
  view = {
    active, reportingSources, times, series, availableSources, metric, unit, timezone, isToday, waiting,
    widest: isPrecip ? null : widest,
    compared: times.some((time, index) => (!isToday || time >= current) && spread(series.map(({ values }) => values[index]))),
    axisUnit: metric === "wind" ? METRICS.wind[unit].trim() : "",
    // Shade up to the current hour's point, where the chosen hour's line sits, not to the exact
    // minute: the shade only moves on when the hour turns and the app re-renders.
    elapsed: isToday ? Math.min(1, Math.max(0, (current - times[0]) / (times.at(-1) - times[0]))) : 0,
  };
  view.sources = active.map((source) => {
    const { status, short: note, message } = sourceStatus(source.id);
    return { ...source, status, note, message, byTime: reporting(source.id) ? state.results.get(source.id).byTime : null };
  });
  if (!times.includes(state.time)) state.automaticTime = true;
  if (!reportingSources.length) state.time = null;
  else if (state.automaticTime && (isToday || !times.includes(state.time))) {
    state.time = openingHour({ times, widest, reportingSources, isToday }, current);
  }
  if (!times.includes(state.hover)) state.hover = null;

  if (!waiting) delete document.documentElement.dataset.slow;
  $("main").classList.toggle("waiting", waiting);
  $("now").classList.toggle("waiting", waiting);
  const rowCount = readings.update(view);
  $("compare").classList.toggle("dense", rowCount > 6);
  $("compare").classList.toggle("packed", rowCount > 12);
  renderPlace();
  renderSources();
  renderNow(waiting, current);
  updateDays(days, state.day, timezone);
  renderOptions();
  renderComparison(waiting);
  if (widescreen.matches) hourly.update(view);
  showHour();
  readings.pick(state.pinned);
  highlight();

  if (announceWhenSettled && !isPending(active)) {
    announceWhenSettled = false;
    announce(`${availableSources.size} of ${active.length} sources reporting for the selected forecast in ${preferences.location.name}.`);
  }
  if (unsavedForecasts && !isPending(active)) saveForecasts();
  scheduleClock(now, timezone);
}

function withTimeout(signal, ms) {
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]), done() {} };
  }
  // Older browsers (Safari < 17.4, Chrome < 116) lack AbortSignal.any.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const abort = () => {
    clearTimeout(timer);
    controller.abort();
  };
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    },
  };
}

// fresh skips the short-lived cache of browser-side forecasts, for an explicit refresh. MET Norway and
// NWS are exempt: their cache follows each provider's own expiry, which a refresh must still honor.
async function requestForecast(source, location, signal, fresh = false) {
  const feed = SOURCES.find(({ id }) => id === source);
  if (source === "open-meteo" || feed.model) return fetchOpenMeteo(location, signal, feed, { fresh });
  if (feed.provider === "brightsky") return fetchBrightSky(location, signal, feed, { fresh });
  if (STATIC_HOSTING) return fetchBrowserForecast(source, location, signal);
  const query = new URLSearchParams({ source, lat: location.latitude, lon: location.longitude });
  const timeout = withTimeout(signal, 10_000);
  try {
    const response = await fetch(`/api/weather?${query}`, { signal: timeout.signal });
    if (!response.ok) throw new Error("Source unavailable");
    return await response.json();
  } finally {
    timeout.done();
  }
}

// Providers often return the same hourly readings with a newer retrieval time.
// Keep the index and its version stable, while still updating freshness and status.
function sameRows(previous, rows) {
  return previous === rows || previous?.length === rows.length && rows.every((row, index) => {
    const old = previous[index];
    return Object.keys(row).length === Object.keys(old).length && Object.keys(row).every((key) => row[key] === old[key]);
  });
}

async function fetchForecast(source, location, controller, fresh = false) {
  const previous = state.results.get(source);
  let result;
  let failed = false;
  let limit;
  try {
    const payload = await requestForecast(source, location, controller.signal, fresh);
    if (payload.source !== source || !["ok", "unsupported"].includes(payload.status) || !Array.isArray(payload.rows)) {
      throw new Error("Unexpected forecast response");
    }
    result = sameRows(previous?.rows, payload.rows)
      ? { ...payload, rows: previous.rows, byTime: previous.byTime }
      : { ...payload, byTime: new Map(payload.rows.map((row) => [row.t, row])) };
  } catch (error) {
    failed = true;
    limit = { retryAt: error?.retryAt, daily: error?.daily, rateLimited: error?.rateLimited };
    result = previous?.status === "ok" && usable(previous.retrievedAt, Date.now())
      ? { ...previous, stale: true }
      : { status: "unavailable" };
  }
  if (state.pending.get(source) !== controller || controller.signal.aborted) return;
  state.pending.delete(source);
  // Its region reaches this place, but the source itself doesn't.
  if (result.status === "unsupported" && included.delete(source)) {
    enable(preferences.enabled.filter((id) => id !== source));
    // Nothing was added after all, so there is nothing to undo.
    if (!included.size && earlier?.by === "include" && !earlier.favoritesOnly) earlier = null;
  }
  const version = result.byTime === previous?.byTime ? previous?.version : ++resultVersion;
  state.results.set(source, { ...result, ...limit, failed, checkedAt: Date.now(), version });
  if (failed) {
    scheduleRetry(source, location, limit);
  } else {
    clearRetry(source);
    unsavedForecasts = true;
  }
  announceWhenSettled = true;
  scheduleRender();
}

function startForecast(source, fresh = false) {
  const controller = new AbortController();
  state.pending.set(source, controller);
  // A failed explicit refresh can leave the pre-refresh response in the browser cache.
  void fetchForecast(source, preferences.location, controller, fresh || state.results.get(source)?.failed);
}

// Retries a source that failed (an earlier forecast may still be showing), up to RETRY_DELAYS.length times,
// or once its provider's limit ends.
function scheduleRetry(source, location, { retryAt, rateLimited }) {
  const attempt = state.retries.get(source)?.attempt ?? 0;
  // Give up for now, but let a later failure (after the next normal reload) start over.
  if (!retryAt && attempt >= RETRY_DELAYS.length) {
    clearRetry(source);
    return;
  }
  const retry = () => {
    if (document.hidden) {
      state.retries.set(source, { attempt, resume: retry });
      return;
    }
    state.retries.set(source, { attempt: retryAt ? 0 : attempt + 1 });
    if (!samePlace(preferences.location, location) || state.pending.has(source) ||
        !state.results.get(source)?.failed) return;
    if (!canReport(source) || !inComparison().some(({ id }) => id === source)) {
      // Out of the comparison for now: forget the failure so bringing the source back loads it again
      // instead of showing "Temporarily unavailable" with no retry left to run.
      // A kept earlier forecast stays, and is loaded again too.
      resetFailure(source);
      scheduleRender();
      return;
    }
    startForecast(source);
    scheduleRender();
  };
  // Short quota waits share a probe. Keep each wave together and outside the cooldown.
  const delay = retryAt ? retryAt - Date.now() + Math.random() * 5_000 :
    RETRY_DELAYS[attempt] * (rateLimited ? 1 : 0.75 + Math.random() * 0.25);
  const timer = setTimeout(retry, Math.round(delay));
  // A reload before this source's last wait was over leaves that wait running.
  clearTimeout(state.retries.get(source)?.timer);
  state.retries.set(source, { attempt, timer });
}

function clearRetry(source) {
  clearTimeout(state.retries.get(source)?.timer);
  state.retries.delete(source);
}

function resetFailure(source) {
  clearRetry(source);
  const result = state.results.get(source);
  if (result?.status === "ok") result.checkedAt = 0;
  else state.results.delete(source);
}

function cancelRetries() {
  for (const source of [...state.retries.keys()]) clearRetry(source);
}

function loadForecasts(force = false) {
  // Requests for sources that are no longer compared would only use up their provider's limit.
  const compared = new Set(inComparison().map(({ id }) => id));
  for (const [id, controller] of [...state.pending]) {
    if (compared.has(id)) continue;
    controller.abort();
    state.pending.delete(id);
    if (state.results.get(id)?.failed) resetFailure(id);
  }
  for (const { id } of inComparison()) {
    if (!canReport(id) || state.pending.has(id)) continue;
    const previous = state.results.get(id);
    if (!force && previous && (Date.now() - previous.checkedAt < 5 * 60_000 || previous.failed && previous.retryAt > Date.now())) continue;
    startForecast(id, force);
  }
  render();
}

// Approximate great-circle distance, accurate enough for distances of a few kilometres.
function distanceKm(a, b) {
  const radians = Math.PI / 180;
  const x = (b.longitude - a.longitude) * radians * Math.cos((a.latitude + b.latitude) / 2 * radians);
  const y = (b.latitude - a.latitude) * radians;
  return Math.hypot(x, y) * 6371;
}

// The last device fix, rounded like the location it produced, so a later lookup can show
// forecasts at once while the device finds a fresh position.
function readDeviceFix() {
  try {
    const raw = localStorage.getItem(DEVICE_FIX_KEY);
    if (!raw) return null;
    const { latitude, longitude, timestamp } = JSON.parse(raw) ?? {};
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) ||
        Math.abs(longitude) > 180 || !Number.isFinite(timestamp) || timestamp > Date.now() ||
        Date.now() - timestamp >= DEVICE_FIX_MAX_AGE) {
      forgetDeviceFix();
      return null;
    }
    return { coords: { latitude, longitude }, timestamp };
  } catch {
    return null;
  }
}

function rememberDeviceFix({ coords, timestamp }) {
  try {
    localStorage.setItem(DEVICE_FIX_KEY, JSON.stringify({
      latitude: Number(coords.latitude.toFixed(3)), longitude: Number(coords.longitude.toFixed(3)), timestamp,
    }));
  } catch {
    // Without storage, each visit waits for the device as before.
  }
}

function forgetDeviceFix() {
  try {
    localStorage.removeItem(DEVICE_FIX_KEY);
  } catch {}
}

const LOCATION_DENIED = "Location access was denied. Search for a city instead.";
let locationVersion = 0;
function permissionChanged() {
  if (devicePermission?.state === "granted") return;
  forgetDeviceFix();
  locationVersion++;
  // The permission event and the geolocation error can arrive in either order.
  const button = $("detect-location");
  if (button.disabled) {
    button.disabled = false;
    setGeoStatus(devicePermission?.state === "denied" ? LOCATION_DENIED : "");
  }
  if (preferences.location.device) chooseLocation(DEFAULT_LOCATION);
}

function chooseLocation(location) {
  const previous = preferences.location;
  cancelRetries();
  if (!samePlace(previous, location)) {
    for (const controller of state.pending.values()) controller.abort();
    state.pending.clear();
    state.results.clear();
    state.day = null;
    state.time = null;
    state.hover = null;
    forgetForecasts();
    included.clear();
    earlier = null;
  } else {
    // Load failed sources again now that their retries are cancelled.
    allowOpenMeteoProbe();
    for (const [id, result] of state.results) {
      if (result.status === "unavailable") state.results.delete(id);
      else if (result.failed) result.checkedAt = result.retryAt = 0;
    }
  }
  preferences.location = location;
  persist();
  loadForecasts();
}

function refresh() {
  if (isPending(inComparison())) return;
  $("refresh").classList.add("spinning");
  cancelRetries();
  allowOpenMeteoProbe();
  loadForecasts(true);
}
$("refresh").addEventListener("click", refresh);
$("empty-action").addEventListener("click", () => {
  if (emptyAction === "retry") refresh();
  else document.querySelector("[data-open-sources]").click();
});
document.querySelector(".metrics").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-metric]");
  if (!button || button.dataset.metric === state.metric) return;
  state.metric = button.dataset.metric;
  state.hover = null;
  render();
  drawIn();
});
document.querySelector(".units").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-unit]");
  if (!button || button.dataset.unit === preferences.unit) return;
  preferences.unit = button.dataset.unit;
  persist();
  render();
});
createPopover($("settings-button"), $("settings-panel"));

function setupSearch() {
  const panel = createPopover($("place-button"), $("place-panel"), () => {
    input.value = "";
    close();
    if (!locating()) setGeoStatus("");
    input.focus();
  }, close);
  const form = $("location-form");
  const input = $("location-query");
  const list = $("location-options");
  const popover = $("location-popover");
  const message = $("location-message");
  let controller;
  let timer;
  let matches = [];
  let selected = -1;

  function clearSearch() {
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    matches = [];
    selected = -1;
    list.replaceChildren();
    input.removeAttribute("aria-activedescendant");
  }

  function close() {
    clearSearch();
    popover.hidden = true;
    // While someone types, results take the place of the other choice, so the panel stays short.
    $("detect-location").hidden = input.value.trim() !== "";
    input.setAttribute("aria-expanded", "false");
    message.textContent = "";
  }

  function open(note) {
    popover.hidden = false;
    setGeoStatus("");
    input.setAttribute("aria-expanded", "true");
    message.textContent = note;
  }

  // The version of the device location lookup still in progress, if any.
  let lookup = null;
  const locating = () => lookup !== null && lookup === locationVersion;

  $("detect-location").addEventListener("click", () => {
    close();
    if (!navigator.geolocation) {
      setGeoStatus("Location detection is unavailable. Search for a city instead.");
      return;
    }
    const version = ++locationVersion;
    lookup = version;
    $("detect-location").disabled = true;
    setGeoStatus("Finding your location…", { progress: true });
    let shown = false;
    // Ends the lookup. Fixes shown along the way leave the button disabled and progress up until now.
    const finish = (done = true) => {
      if (lookup !== version) return;
      lookup = null;
      $("detect-location").disabled = false;
      setGeoStatus("");
      if (done) panel.close(true);
    };

    function showPosition({ coords }, recent) {
      shown = true;
      input.value = "";
      close();
      chooseLocation({ device: true, name: recent ? "Recent device location" : "Current location", region: "", country: "", countryCode: "",
        latitude: Number(coords.latitude.toFixed(3)), longitude: Number(coords.longitude.toFixed(3)),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      announce(recent ? "Loading forecasts for your recent location." : "Loading forecasts for your current location.");
    }
    // Keeps the coordinates (and the forecasts already loaded for them) while changing only the label.
    function relabel(name) {
      preferences.location = { ...preferences.location, name };
      persist();
      render();
    }
    // Shows a fix, returning whether it is fresh enough that no further check is needed.
    function apply(position) {
      const fresh = Date.now() - position.timestamp <= 5 * 60_000;
      rememberDeviceFix(position);
      if (!devicePermission) void watchDevicePermission().then((status) => {
        if (status === "denied" && version === locationVersion) permissionChanged();
      });
      // Fixes rarely match exactly. Refetching every source for a move smaller than the
      // forecast grids would only make the user wait again.
      if (shown && distanceKm(preferences.location, position.coords) < 1) {
        if (fresh) relabel("Current location");
      } else {
        showPosition(position, !fresh);
      }
      return fresh;
    }
    function fail(error) {
      if (version !== locationVersion) return;
      finish(false);
      if (error.code === 1) {
        forgetDeviceFix();
        if (preferences.location.device) chooseLocation(DEFAULT_LOCATION);
        setGeoStatus(LOCATION_DENIED);
        return;
      }
      if (shown) {
        setGeoStatus("Current position unavailable. Showing your recent location.");
        // Keep the recent fix, but don't leave a "Recent" label that would persist across reloads.
        relabel("Device location");
        return;
      }
      setGeoStatus("Could not find your location. Try again or search for a city.");
    }
    function checkCurrent() {
      setGeoStatus("Checking your current position…", { progress: true });
      navigator.geolocation.getCurrentPosition(position => {
        if (version !== locationVersion) return;
        apply(position);
        finish();
      }, fail, { maximumAge: 0, timeout: 12_000 });
    }

    // A first fix can take the operating system several seconds. Accept any position the
    // browser already holds, then confirm it with a fresh one.
    navigator.geolocation.getCurrentPosition(position => {
      if (version !== locationVersion) return;
      if (apply(position)) finish();
      else checkCurrent();
    }, fail, { maximumAge: Infinity, timeout: 12_000 });

    // The browser forgets positions when it restarts, so also show the last fix this site saw
    // while the first one is found, if location access is still granted.
    const remembered = readDeviceFix();
    if (remembered) {
      void watchDevicePermission().then((state) => {
        // Skip it once the lookup has already succeeded or failed.
        if (version !== locationVersion || shown || lookup !== version) return;
        if (state !== "granted") {
          forgetDeviceFix();
          return;
        }
        showPosition(remembered, true);
        setGeoStatus("Checking your current position…", { progress: true });
      }).catch(() => {});
    }
  });

  async function search(query) {
    clearSearch();
    const active = new AbortController();
    controller = active;
    open("Searching places…");
    try {
      let locations;
      if (STATIC_HOSTING) {
        locations = await findBrowserLocations(query, active.signal);
      } else {
        const response = await fetch(`/api/locations?${new URLSearchParams({ q: query })}`, { signal: active.signal });
        if (!response.ok) throw new Error("Search unavailable");
        ({ locations } = await response.json());
      }
      if (controller !== active) return;
      matches = locations;
      list.replaceChildren(...matches.map(({ name, region, country }, index) => {
        const item = text("li", "", "location-option");
        item.id = `location-option-${index}`;
        item.dataset.option = index;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        item.append(text("strong", name), text("span", [region, country].filter(Boolean).join(", ")));
        return item;
      }));
      open(matches.length ? "" : "No matching places found.");
    } catch {
      if (controller === active) open("Location search is unavailable. Try again.");
    }
  }

  function choose(index) {
    const location = matches[index];
    if (!location) return;
    locationVersion++;
    // Supersedes any device location lookup still in progress.
    $("detect-location").disabled = false;
    setGeoStatus("");
    input.value = "";
    close();
    panel.close(true);
    chooseLocation(location);
    announce(`Loading forecasts for ${locationLabel(location)}.`);
  }

  input.addEventListener("input", () => {
    if (locating()) {
      locationVersion++;
      lookup = null;
      $("detect-location").disabled = false;
      setGeoStatus("");
      if (preferences.location.name === "Recent device location") {
        preferences.location = { ...preferences.location, name: "Device location" };
        persist();
        renderPlace();
      }
    }
    close();
    const query = input.value.trim();
    if (query.length >= 2) timer = setTimeout(() => search(query), 250);
  });
  input.addEventListener("keydown", (event) => {
    // Escape puts away the results first; the next one closes the panel.
    if (event.key === "Escape" && !popover.hidden) {
      event.preventDefault();
      input.value = "";
      close();
    }
    if (matches.length && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      selected = selected === -1 ? (step > 0 ? 0 : matches.length - 1) : (selected + step + matches.length) % matches.length;
      for (const option of list.children) option.setAttribute("aria-selected", String(Number(option.dataset.option) === selected));
      const option = list.children[selected];
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (matches.length) choose(Math.max(0, selected));
    else if (input.value.trim().length >= 2) void search(input.value.trim());
  });
  list.addEventListener("mousedown", (event) => event.preventDefault());
  list.addEventListener("click", (event) => {
    const option = event.target.closest("[data-option]");
    if (option) choose(Number(option.dataset.option));
  });
}

// Wake for the next forecast hour, local midnight, or the oldest forecast's age limit.
let clockTimer;
let clockDue;
let clockHour;
function wakeClock() {
  if (document.hidden) return;
  if (Date.now() < clockDue) {
    // The system clock was set back while waiting.
    scheduleClock(Date.now(), preferences.location.timezone);
    return;
  }
  const current = atHour(Date.now());
  if (state.time === clockHour) state.time = current;
  if (current !== clockHour) loadForecasts();
  else render();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  for (const { resume } of [...state.retries.values()]) resume?.();
  wakeClock();
});

function scheduleClock(now, timezone) {
  clearTimeout(clockTimer);
  const hour = atHour(now);
  let next = hour + HOUR;
  if (dateKey(next - 1, timezone) !== dateKey(now, timezone)) {
    // In fractional-offset zones the day rolls over between UTC forecast points.
    while (dateKey(next - 60_000, timezone) !== dateKey(now, timezone)) next -= 60_000;
  }
  for (const { status, retrievedAt } of state.results.values()) {
    if (status === "ok") next = Math.min(next, retrievedAt + MAX_FORECAST_AGE);
  }
  clockHour = hour;
  clockDue = next;
  clockTimer = setTimeout(wakeClock, Math.max(0, next - Date.now()) + 50);
}

// iOS Safari applies :active styles (the press feedback) only on pages that listen for touches.
document.addEventListener("touchstart", () => {}, { passive: true });

setupSearch();
loadForecasts();
