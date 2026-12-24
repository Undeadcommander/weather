import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LOCATION, HOUR, SOURCES } from "../shared/weather.js";
import {
  REGIONS, atHour, averageReading, compareSources, conditionInfo, currentSummary, dateChoices, dateKey, dayOverview,
  detailLabel, displayNumber, formatValue, hourLabel, hourVerdict, lineSlots, lineStyle, locationLabel,
  normalizePreferences, regionCovers, precipitationRuns, spread, timesForDay, widestGap,
} from "../web/model.js";

test("preferences recover from corrupt storage and keep only available source IDs", () => {
  assert.deepEqual(normalizePreferences(null).enabled, ["open-meteo", "met-norway", "nws"]);
  const saved = normalizePreferences({
    unit: "K", enabled: ["nws", "nws", "unknown"], favorites: ["met-norway", "nws", "invalid"],
    favoritesOnly: true, location: { ...DEFAULT_LOCATION, timezone: "Unknown/City" },
  });
  assert.equal(saved.unit, "F");
  assert.deepEqual(saved.location, DEFAULT_LOCATION);
  assert.deepEqual(saved.favorites, ["met-norway", "nws"]);
  assert.deepEqual(compareSources(saved).map(({ id }) => id), ["nws"]);
  assert.deepEqual(compareSources(normalizePreferences({ enabled: [] })), []);
});

test("calendar choices use the city date across UTC boundaries and the new year", () => {
  const now = Date.parse("2027-01-01T04:20:00Z");
  assert.deepEqual(dateChoices(now, "America/Los_Angeles", now + 48 * HOUR).map(({ key }) => key),
    ["2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.deepEqual(dateChoices(now, "America/Los_Angeles", now + 48 * HOUR).map(({ name, date }) => `${name} ${date}`),
    ["Today Dec 31", "Fri Jan 1", "Sat 2"]);
  assert.equal(dateKey(now, "Asia/Tokyo"), "2027-01-01");
  assert.equal(locationLabel({ name: "Singapore", country: "Singapore", region: "" }), "Singapore");
});

test("Today includes the full 23-hour and 25-hour local calendar days", () => {
  const timezone = "America/Los_Angeles";
  const fall = timesForDay("2026-11-01", timezone);
  const spring = timesForDay("2026-03-08", timezone);
  assert.equal(fall.length, 25);
  assert.equal(spring.length, 23);
  assert.equal(hourLabel(fall[1], timezone, true), "1 AM PDT");
  assert.equal(hourLabel(fall[2], timezone, true), "1 AM PST");
  assert.equal(spring[2] - spring[1], HOUR);
  assert.equal(detailLabel(spring[2], timezone), "Sun, Mar 8, 3 AM PDT");
  assert.equal(hourLabel(spring[2], "Asia/Kolkata"), "3:30 PM");
});

test("a day spans its local hours across UTC boundaries", () => {
  const now = Date.parse("2026-11-22T17:30:00Z");
  for (const timezone of ["America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const day = dateKey(now, timezone);
    const times = timesForDay(day, timezone);
    assert.equal(times.length, 24);
    assert.equal(hourLabel(times[0], timezone), "12 AM");
    assert.equal(hourLabel(times.at(-1), timezone), "11 PM");
    assert.ok(times.every(time => dateKey(time, timezone) === day));
  }
});

test("unit conversions and comparison labels match displayed precision", () => {
  assert.equal(displayNumber(10, "temp", "F"), 50);
  assert.equal(displayNumber(10.49, "temp", "C"), 10);
  assert.equal(displayNumber(10, "wind", "F"), 6);
  assert.equal(displayNumber(0, "rain", "C"), 0);
  assert.equal(displayNumber(null, "rain", "C"), null);
  assert.equal(formatValue(0, "rain", "F"), "0%");
  assert.equal(formatValue(10, "wind", "C"), "10 km/h");
  assert.equal(formatValue(53, "temp", "F"), "53°");
  assert.equal(formatValue(null, "temp", "F"), "—");
});

test("the widest gap compares sources only at the same hour", () => {
  const times = [0, HOUR, HOUR * 2, HOUR * 3];
  const series = [{ values: [10, null, 20, 10] }, { values: [8, 99, 14, 10] }, { values: [null, null, 16, 10] }];
  assert.deepEqual(spread([10, 8, null]), { min: 8, max: 10, gap: 2 });
  assert.equal(spread([null, 99, null]), null);
  assert.deepEqual(widestGap(times, series), { min: 14, max: 20, gap: 6, time: 2 * HOUR });
  assert.equal(widestGap(times, series, 3 * HOUR), null, "agreement is not a gap");
});

const DAY_ZONE = "America/New_York";
const dayTimes = timesForDay("2026-12-25", DAY_ZONE);
const daySource = (read, keep = () => true) => new Map(dayTimes.flatMap((t, hour) =>
  keep(hour) ? [[t, { t, condition: "cloudy", ...read(hour) }]] : []));

test("a day's high and low average the sources that cover it hour by hour", () => {
  const warm = daySource((hour) => ({ temp: hour, condition: "rain" }));
  const cool = daySource((hour) => ({ temp: hour - 4, condition: hour < 12 ? "rain" : "cloudy" }));
  // Only four readings: compared at those hours, but too few to know the day's high.
  const sparse = daySource(() => ({ temp: 40 }), (hour) => hour % 6 === 1);
  const overview = dayOverview(dayTimes, [warm, cool, sparse], "C", DAY_ZONE, dayTimes[0] - HOUR);
  assert.equal(overview.high, 21);
  assert.equal(overview.low, -2);
  assert.equal(overview.gap, 43);
  assert.equal(overview.sources, 3);
  assert.equal(overview.condition.label, "Rain");

  const alone = dayOverview(dayTimes, [sparse], "C", DAY_ZONE, dayTimes[0]);
  assert.deepEqual([alone.high, alone.low, alone.gap], [40, 40, null]);
});

test("a day that stops early has no high or low, and today counts what is left", () => {
  const morning = daySource((hour) => ({ temp: hour }), (hour) => hour < 12);
  const partial = dayOverview(dayTimes, [morning], "C", DAY_ZONE, dayTimes[0]);
  assert.equal(partial.high, null);
  assert.equal(partial.last, dayTimes[11]);

  const evening = daySource((hour) => ({ temp: hour }), (hour) => hour >= 20);
  const today = dayOverview(dayTimes, [evening], "C", DAY_ZONE, dayTimes[20]);
  assert.deepEqual([today.high, today.low], [23, 20]);

  // Still dark at 7 AM, but a clear day is sunny.
  const clear = daySource((hour) => ({ temp: 0, condition: "clear", night: hour < 8 || hour > 16 }));
  assert.equal(dayOverview(dayTimes, [clear], "C", DAY_ZONE, dayTimes[0]).condition.label, "Sunny");
  assert.equal(dayOverview(dayTimes, [clear], "C", DAY_ZONE, dayTimes[20]).condition.label, "Clear");
});

test("precipitation runs join equal hours, name what falls and mark lone readings", () => {
  const source = daySource((hour) => ({ condition: hour < 4 ? "rain" : hour < 6 ? "thunder" : "clear", rain: hour < 4 ? 50 + hour * 10 : 5 }), (hour) => hour < 20 || hour === 22);
  assert.deepEqual(precipitationRuns(dayTimes, source, "F").map(({ name, detail, label, start, end, alone }) => [name, detail, label, start, end, alone]), [
    ["Rain", "80%", "Rain, up to 80% chance", 0, 4, false], ["Thunderstorms", "5%", "Thunderstorms, up to 5% chance", 4, 6, false],
    ["Dry", "", "Dry, up to 5% chance", 6, 20, false], ["Dry", "", "Dry, up to 5% chance", 22, 23, true],
  ]);
  // MET Norway gives no chance; other sources may give only that.
  const met = daySource(() => ({ condition: "sleet", snowMentioned: true }), (hour) => hour < 2);
  assert.deepEqual(precipitationRuns(dayTimes, met, "F").map(({ name, detail, label }) => [name, detail, label]), [["Sleet", "", "Sleet"]]);
  const chance = daySource((hour) => ({ condition: null, rain: hour < 3 ? 60 : 50 }), (hour) => hour < 6);
  assert.deepEqual(precipitationRuns(dayTimes, chance, "F").map(({ name, end }) => [name, end]), [["Rain", 3], ["Dry", 6]]);
  assert.deepEqual(precipitationRuns(dayTimes, daySource(() => ({ condition: null, temp: 4 })), "F"), []);
});

test("six-hour outlooks cross midnight without contributing an hourly vote", () => {
  const start = dayTimes[0] - 2 * HOUR;
  const row = { t: start, condition: "rain", conditionHours: 6, temp: 6 };
  const source = new Map([[start, row], [start + 6 * HOUR, { ...row, t: start + 6 * HOUR }]]);
  const runs = precipitationRuns(dayTimes, source, "C");
  assert.deepEqual(runs.map(({ start, end }) => [start, end]), [[0, 4], [4, 10]]);
  assert.equal(runs[0].periodStart, start);
  const entries = [{ short: "MET", row }, { short: "NWS", row: { condition: "clear" } }];
  assert.equal(hourVerdict(entries, "precip", "C").title, "Dry");
  assert.equal(currentSummary([row]).condition, null);
  assert.equal(currentSummary([row]).temp, 6);
  const outlook = { ...row, condition: "clear", night: true };
  assert.equal(currentSummary([outlook, { condition: "clear", night: false }]).condition.icon, "sun");
  assert.deepEqual(precipitationRuns(dayTimes, new Map([[start, { ...row, condition: null }]]), "C"), []);
});

test("snow runs add up amounts, and never invent one for a source that only mentions snow", () => {
  const runs = (source, unit = "F") => precipitationRuns(dayTimes, source, unit).map(({ name, detail }) => [name, detail]);
  const amounts = daySource((hour) => ({ snowfall: hour > 1 && hour < 4 ? 2.54 : 0 }), (hour) => hour < 6);
  assert.deepEqual(runs(amounts), [["Dry", ""], ["Snow", "2 in"], ["Dry", ""]]);
  assert.deepEqual(runs(amounts, "C")[1], ["Snow", "5.08 cm"]);
  assert.deepEqual(runs(daySource(() => ({ condition: "snow", snowfall: 0 }), (hour) => hour < 6)), [["Snow", ""]]);
  assert.deepEqual(runs(daySource(() => ({ condition: "cloudy", snowMentioned: true, rain: 30 }), (hour) => hour < 6)), [["Snow possible", "30%"]]);
  assert.deepEqual(runs(daySource(() => ({ snowfall: .001 }), (hour) => hour === 3)), [["Snow", "<0.01 in"]]);
});

test("one hour is summed up as a range, an agreement, or who reports it", () => {
  const at = (short, row) => ({ short, row });
  const temps = [at("NWS", { temp: 10 }), at("GFS", { temp: 14 }), at("GEM", { temp: 14 }), at("ICON", undefined)];
  assert.deepEqual(hourVerdict(temps, "temp", "C"), {
    title: "4°", note: "apart", low: { value: "10°", who: "NWS" }, high: { value: "14°", who: "2 sources" },
  });
  assert.deepEqual(hourVerdict(temps.slice(1, 3), "temp", "C"), { title: "All agree", note: "Every source says 14°" });
  assert.equal(hourVerdict(temps.slice(1), "temp", "C").note, "2 sources say 14°");
  assert.deepEqual(hourVerdict(temps.slice(0, 1), "temp", "C"), { title: "10°", note: "Only NWS reports this hour" });
  assert.deepEqual(hourVerdict([], "temp", "C"), { title: "No data", note: "No source reports this hour" });

  const wet = [at("NWS", { condition: "snow" }), at("GFS", { condition: "rain" }), at("GEM", { condition: "partlyCloudy" })];
  assert.deepEqual(hourVerdict(wet, "precip", "F"), { title: "Snow, rain or dry", note: "Sources disagree" });
  assert.equal(hourVerdict(wet.slice(0, 1), "precip", "F").note, "Only NWS reports this hour");

  const same = [at("NWS", { condition: "cloudy" }), at("GFS", { condition: "clear" })];
  assert.deepEqual(hourVerdict(same, "precip", "F"), { title: "Dry", note: "Every source agrees" });
  assert.equal(hourVerdict([...same, at("GEM", undefined)], "precip", "F").note, "2 sources agree");
});

test("line slots stay with their source, fill gaps, and give 32 distinct lines", () => {
  const slots = lineSlots(["open-meteo", "met-norway", "nws"]);
  assert.deepEqual(slots, { nws: 0, "open-meteo": 1, "met-norway": 2 });
  const without = lineSlots(["met-norway", "nws"], slots);
  assert.deepEqual(without, { "met-norway": 2, nws: 0 });
  assert.equal(lineSlots(["met-norway", "nws", "gem"], without).gem, 1);
  assert.deepEqual(lineSlots(["nws", "gem"], { nws: 3, gem: 3 }), { nws: 3, gem: 0 }, "saved duplicates are repaired");
  assert.deepEqual(lineSlots(["nws"], { nws: "2" }), { nws: 0 });
  const styles = Object.values(lineSlots(SOURCES.map(({ id }) => id))).filter((slot) => slot < 32)
    .map((slot) => JSON.stringify(lineStyle(slot)));
  assert.equal(new Set(styles).size, 32);
  assert.deepEqual(normalizePreferences({ enabled: ["nws"], slots: { nws: 5, gem: 1 } }).slots, { nws: 5 });
});

test("source regions say only when none of their sources can reach a place", () => {
  const covering = (latitude, longitude) => REGIONS.filter((region) => regionCovers(region, { latitude, longitude })).map(({ id }) => id);
  assert.deepEqual(covering(42.36, -71.06), ["north-america", "world"]);
  assert.deepEqual(covering(51.5, -.13), ["world", "europe"]);
  assert.deepEqual(covering(35.68, 139.69), ["world", "japan"]);
  assert.deepEqual(covering(13.44, 144.79), ["north-america", "world"], "NWS covers Guam");
  assert.deepEqual(covering(-33.87, 151.21), ["world"]);
  assert.ok(SOURCES.every(({ region, short }) => REGIONS.some(({ id }) => id === region) && short.length <= 12));
});

test("hourly averages use unrounded readings and allow a single reporting source", () => {
  assert.equal(averageReading([{ temp: 10 }, { temp: 10 }, { temp: 40 }], "temp", "C"), 20);
  assert.equal(averageReading([{ temp: 0 }, null, { temp: NaN }, { temp: Infinity }], "temp", "C"), 0);
  assert.equal(averageReading([null, {}], "temp", "C"), null);
  assert.equal(averageReading([], "temp", "C"), null);
  // 64.4°F and 65.4°F display as 64 and 65, but their true mean (64.9°F) rounds to 65.
  assert.equal(averageReading([{ temp: 18 }, { temp: 18.5556 }], "temp", "F"), 65);
  assert.equal(averageReading([{ wind: 16.09344 }, { wind: 19.312128 }], "wind", "F"), 11);
});

test("current summary uses medians and identifies mixed conditions and night icons", () => {
  const rows = [
    { temp: 7, rain: 0, wind: 8, humidity: 80, condition: "clear", night: true },
    { temp: 11, rain: null, wind: 16, humidity: 90, condition: "cloudy" },
  ];
  const tied = currentSummary(rows);
  assert.deepEqual(tied, { temp: 9, rain: 0, wind: 12, humidity: 85, condition: null, isTied: true });
  assert.equal(conditionInfo(rows[0]).icon, "moon");
  assert.equal(currentSummary([...rows, { ...rows[0], temp: 100 }]).temp, 11);
  assert.equal(currentSummary([null, undefined]), null);
});

test("calendar choices still offer today just after midnight in half-hour offset zones", () => {
  // 00:15 on Dec 2 in Kolkata (UTC+5:30); the UTC-aligned current hour is still 23:30 on Dec 1 there.
  const now = Date.parse("2026-12-01T18:45:00Z");
  assert.deepEqual(dateChoices(now, "Asia/Kolkata", atHour(now)), [{ key: "2026-12-02", name: "Today", date: "Dec 2" }]);
  assert.equal(dateKey(atHour(now), "Asia/Kolkata"), "2026-12-01");
});

test("dateKey stays consistent across repeated calls and time zones for the same instant", () => {
  const instant = Date.parse("2027-01-01T04:20:00Z");
  assert.equal(dateKey(instant, "America/Los_Angeles"), "2026-12-31");
  assert.equal(dateKey(instant, "Asia/Tokyo"), "2027-01-01");
  assert.equal(dateKey(instant, "America/Los_Angeles"), "2026-12-31");
  assert.equal(dateKey(instant, "Asia/Tokyo"), "2027-01-01");
});
