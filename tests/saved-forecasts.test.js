import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LOCATION, HOUR, SOURCES } from "../shared/weather.js";
import { MAX_FORECAST_AGE, packForecasts, savedNote, unpackForecasts } from "../web/saved-forecasts.js";

const NOW = Date.parse("2026-11-22T17:20:00Z");
const MINUTE = 60_000;
const rows = (from = -30, to = 48) => Array.from({ length: to - from }, (_, i) => ({ t: NOW - 20 * MINUTE + (from + i) * HOUR, temp: 12 }));
const ok = (retrievedAt = NOW, extra) => ({ status: "ok", rows: rows(), retrievedAt, stale: false, ...extra });
// Through JSON, like browser storage.
const roundTrip = (results, { savedAt = NOW, openedAt = NOW, location = DEFAULT_LOCATION } = {}) => unpackForecasts(
  JSON.parse(JSON.stringify(packForecasts([...results.keys()], results, DEFAULT_LOCATION, savedAt))), location, openedAt);

test("saved forecasts come back marked as old, without yesterday's hours", () => {
  const restored = roundTrip(new Map([["nws", ok()], ["open-meteo", { status: "unavailable" }]]), { openedAt: NOW + HOUR });
  assert.deepEqual([...restored.keys()], ["nws"]);
  const nws = restored.get("nws");
  assert.equal(nws.stale, true);
  assert.equal(nws.checkedAt, 0);
  assert.equal(nws.retrievedAt, NOW);
  assert.ok(nws.rows.every(({ t }) => t > NOW - 24 * HOUR));
  assert.equal(nws.byTime.get(nws.rows[0].t), nws.rows[0]);
});

test("saved forecasts are dropped when they are too old, from the future or for another place", () => {
  const results = new Map([["nws", ok()]]);
  assert.equal(roundTrip(results, { openedAt: NOW + MAX_FORECAST_AGE - MINUTE }).size, 1);
  assert.equal(roundTrip(results, { openedAt: NOW + MAX_FORECAST_AGE }).size, 0);
  assert.equal(roundTrip(results, { openedAt: NOW - HOUR }).size, 0);
  assert.equal(roundTrip(results, { location: { ...DEFAULT_LOCATION, latitude: 40 } }).size, 0);
  assert.equal(roundTrip(results, { location: { ...DEFAULT_LOCATION, name: "Device location" } }).size, 1);
});

test("nothing is saved without a usable forecast, and the number of sources is limited", () => {
  assert.equal(packForecasts(["nws"], new Map([["nws", { status: "unavailable" }]]), DEFAULT_LOCATION, NOW), null);
  assert.equal(packForecasts(["nws"], new Map([["nws", ok(NOW - MAX_FORECAST_AGE)]]), DEFAULT_LOCATION, NOW), null);
  const all = new Map(SOURCES.map(({ id }) => [id, ok()]));
  assert.deepEqual(packForecasts([...all.keys()], all, DEFAULT_LOCATION, NOW).sources.map(({ id }) => id), SOURCES.slice(0, 8).map(({ id }) => id));
});

test("corrupt saved forecasts are ignored", () => {
  const { latitude, longitude, countryCode, timezone } = DEFAULT_LOCATION;
  const location = { latitude, longitude, countryCode, timezone };
  for (const saved of [null, 5, "x", {}, { location }, { location, sources: "x" },
    { location, sources: [null, { id: "unknown", retrievedAt: NOW, rows: rows() }, { id: "nws", retrievedAt: "x", rows: rows() },
      { id: "nws", retrievedAt: NOW, rows: [null, {}, { t: "x" }] }, { id: "nws", retrievedAt: NOW }] },
    // Times no date can hold, or so far ahead that listing every day until then would freeze the page.
    { location, sources: [{ id: "nws", retrievedAt: NOW, rows: [1e20, HOUR * 2e8].map((t) => ({ t, temp: 12 })) }] }]) {
    assert.equal(unpackForecasts(saved, DEFAULT_LOCATION, NOW).size, 0);
  }
});

test("stored measurements are bounded before plotting, including mixed valid and damaged rows", () => {
  const data = rows(1, 3);
  Object.assign(data[0], { temp: 1e20, wind: -1, humidity: 101, rain: 45, condition: "unknown", conditionHours: 6 });
  Object.assign(data[1], { condition: "rain", conditionHours: 6 });
  const result = roundTrip(new Map([["met-norway", ok(NOW, { rows: data })]])).get("met-norway");
  const [first, second] = result.rows;
  assert.deepEqual([first.temp, first.wind, first.humidity, first.rain, first.condition], [null, null, null, 45, null]);
  assert.equal(first.conditionHours, undefined);
  assert.equal(second.conditionHours, 6);
});

test("the note gives the oldest shown age only when a forecast is old", () => {
  const old = (minutes) => ok(NOW - minutes * MINUTE, { stale: true });
  assert.equal(savedNote([], true, NOW), null);
  assert.equal(savedNote([ok(NOW - 3 * HOUR)], true, NOW), null);
  assert.equal(savedNote([old(5)], true, NOW), null);
  assert.equal(savedNote([old(25), old(12)], true, NOW), "Saved 25 min ago, updating…");
  assert.equal(savedNote([old(125), old(12)], false, NOW), "Saved 2 hr ago, couldn’t update");
  assert.equal(savedNote([old(125), ok()], true, NOW), "Some saved 2 hr ago, updating…");
});
