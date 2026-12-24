// The last forecasts for the current place, kept in the browser so the next visit shows them at once
// while fresh ones load. Also the rule for how old a forecast may get before it is no longer shown.
import { reading, validRows } from "../shared/forecast.js";
import { CONDITIONS, HOUR, SOURCES } from "../shared/weather.js";
import { samePlace } from "./model.js";

export const MAX_FORECAST_AGE = 6 * HOUR;
// A source takes about 40 KB, and browsers allow a site roughly 5 MB: keep the first few only.
const MAX_SOURCES = 8;

// Whether a forecast fetched at that time can still stand in for a fresh one. A time in the future
// means the device clock was changed, so the real age is unknown.
export function usable(retrievedAt, now) {
  return Number.isFinite(retrievedAt) && now - retrievedAt < MAX_FORECAST_AGE && retrievedAt - now < 5 * 60_000;
}

// Returns null when there is nothing worth keeping.
export function packForecasts(ids, results, location, now) {
  const sources = [];
  for (const id of ids) {
    const result = results.get(id);
    if (result?.status !== "ok" || !usable(result.retrievedAt, now)) continue;
    // Today's earlier hours stay (the chart shows them); older ones are never shown again.
    sources.push({ id, retrievedAt: result.retrievedAt, rows: result.rows.filter(({ t }) => t > now - 24 * HOUR) });
    if (sources.length === MAX_SOURCES) break;
  }
  if (!sources.length) return null;
  const { latitude, longitude, countryCode, timezone } = location;
  return { location: { latitude, longitude, countryCode, timezone }, sources };
}

export function unpackForecasts(saved, location, now) {
  const results = new Map();
  if (!saved?.location || !samePlace(saved.location, location) || !Array.isArray(saved.sources)) return results;
  for (const source of saved.sources) {
    if (!SOURCES.some(({ id }) => id === source?.id) || !usable(source.retrievedAt, now) || !Array.isArray(source.rows)) continue;
    // Checked like a provider response: an absurd time in damaged data would break or freeze the page.
    const rows = validRows(source.rows.filter(Boolean).map((saved) => {
      const row = reading(saved.t, saved);
      if (typeof row.condition !== "string" || !Object.hasOwn(CONDITIONS, row.condition)) row.condition = null;
      if (saved.conditionHours === 6 && row.condition) row.conditionHours = 6;
      return row;
    }), now);
    if (!rows.some(({ t }) => t >= now)) continue;
    // stale: shown with its age until a fresh forecast replaces it. checkedAt 0: always fetch that forecast.
    results.set(source.id, {
      source: source.id, status: "ok", rows, byTime: new Map(rows.map((row) => [row.t, row])),
      retrievedAt: source.retrievedAt, stale: true, checkedAt: 0,
    });
  }
  return results;
}

export function ageLabel(age) {
  const minutes = Math.round(age / 60_000);
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} hr ago`;
}

// Says how old the shown forecasts are, or null when they are all recent. Ages below 10 minutes are
// as good as fresh and would only flash by on a quick reload.
export function savedNote(shown, updating, now) {
  const old = shown.filter(({ stale, retrievedAt }) => stale && now - retrievedAt >= 10 * 60_000);
  if (!old.length) return null;
  const age = ageLabel(now - Math.min(...old.map(({ retrievedAt }) => retrievedAt)));
  const subject = old.length === shown.length ? `Saved ${age}` : `Some saved ${age}`;
  return `${subject}, ${updating ? "updating…" : "couldn’t update"}`;
}
