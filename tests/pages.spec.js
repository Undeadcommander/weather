import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { HOUR, SOURCES } from "../shared/weather.js";

const START = Date.parse("2026-11-22T17:00:00Z");
const ORIGIN = "http://127.0.0.1:4191";
const FILES = new Set([
  "index.html",
  "app.js",
  "styles.css",
  "assets/icon.svg",
  ...["coast", "snow", "golden", "aurora", "storm", "moon"].map((id) => `assets/theme-${id}.svg`),
  "assets/dm-sans.woff2",
  "assets/dm-sans-OFL.txt",
]);
const LONDON = {
  name: "London", admin1: "England", country: "United Kingdom", country_code: "GB",
  latitude: 51.5074, longitude: -0.1278, timezone: "Europe/London",
};

async function openPages(page, { failMet = false, badNws = false, beforeWeather, onAsset } = {}) {
  await page.clock.setFixedTime(START + 15_000);
  const requests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push(url);
    if (url.origin === ORIGIN) {
      expect(url.pathname).toMatch(/^\/weather\//);
      const relative = url.pathname.slice("/weather/".length) || "index.html";
      expect(FILES.has(relative)).toBe(true);
      onAsset?.(relative);
      return route.fulfill({ path: fileURLToPath(new URL(`../dist/pages/${relative}`, import.meta.url)) });
    }
    await beforeWeather?.();
    expect(request.headers().authorization).toBeUndefined();
    expect(request.headers().cookie).toBeUndefined();
    const headers = { "Access-Control-Allow-Origin": "*", Expires: new Date(START + 2 * HOUR).toUTCString() };
    const reply = (json) => route.fulfill({ json, headers });
    if (url.origin === "https://api.open-meteo.com") {
      expect(request.headers().referer).toBeUndefined();
      const model = url.searchParams.get("models");
      const hours = model && model !== "ecmwf_ifs025" ? 49 : 73;
      return reply({ hourly: {
        time: Array.from({ length: hours }, (_, index) => START / 1000 + index * 3600),
        temperature_2m: Array(hours).fill(12),
        precipitation_probability: Array(hours).fill(["jma_seamless", "meteofrance_seamless"].includes(model) ? null : 20),
        wind_speed_10m: Array(hours).fill(10), relative_humidity_2m: Array(hours).fill(80),
        weather_code: Array(hours).fill(3), is_day: Array(hours).fill(1),
      } });
    }
    if (url.origin === "https://api.brightsky.dev") {
      expect(request.headers().referer).toBeUndefined();
      return reply({ weather: Array.from({ length: 73 }, (_, index) => ({
        timestamp: new Date(START + index * HOUR).toISOString(), temperature: 12, wind_speed: 10,
        relative_humidity: 80, precipitation_probability: 20, icon: "cloudy",
      })) });
    }
    if (url.origin === "https://api.met.no") {
      expect(request.headers().referer).toBe(`${ORIGIN}/`);
      expect(url.searchParams.get("lat")).toMatch(/^-?\d+\.\d{4}$/);
      if (failMet) return route.fulfill({ status: 503, headers });
      return reply({ properties: { timeseries: Array.from({ length: 72 }, (_, index) => ({
        time: new Date(START + index * HOUR).toISOString(),
        data: {
          instant: { details: { air_temperature: 14, wind_speed: 3, relative_humidity: 85 } },
          next_1_hours: { summary: { symbol_code: "cloudy" } },
        },
      })) } });
    }
    if (url.origin === "https://api.weather.gov") {
      if (url.pathname.startsWith("/points/")) {
        return reply({ properties: { forecastHourly: badNws
          ? "https://untrusted.example/forecast/hourly"
          : "https://api.weather.gov/gridpoints/MTR/85,105/forecast/hourly" } });
      }
      expect(url.pathname).toBe("/gridpoints/MTR/85,105/forecast/hourly");
      return reply({ properties: { periods: Array.from({ length: 72 }, (_, index) => ({
        startTime: new Date(START + index * HOUR).toISOString(),
        endTime: new Date(START + (index + 1) * HOUR).toISOString(),
        temperature: 16, temperatureUnit: "C", windSpeed: "5 mph", shortForecast: "Sunny",
        probabilityOfPrecipitation: { value: 10 }, relativeHumidity: { value: 70 }, isDaytime: true,
      })) } });
    }
    expect(url.origin).toBe("https://geocoding-api.open-meteo.com");
    expect(url.searchParams.get("name")).toBe("London");
    return reply({ results: [LONDON] });
  });
  await page.goto("/weather/");
  return { requests, errors };
}

for (const [effectiveType, downlink, waits] of [["2g", .4, true], ["3g", .05, true], ["4g", 10, false]]) {
  test(`on ${effectiveType} at ${downlink} Mbps, the font and header picture ${waits ? "wait for" : "don't wait for"} the weather`, async ({ page }) => {
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "connection", { value });
    }, { effectiveType, downlink });
    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    const extras = [];
    const { errors } = await openPages(page, { beforeWeather: () => held, onAsset: (path) => {
      if (/woff2|theme-/.test(path)) extras.push(path);
    } });
    await expect(page.locator("#now-condition")).toHaveText("Loading forecast");
    if (waits) {
      await page.waitForLoadState("load");
      expect(extras).toEqual([]);
    } else await expect.poll(() => extras.length).toBe(2);
    answer();
    await expectReporting(page, 3);
    await expect.poll(() => extras.sort()).toEqual(["assets/dm-sans.woff2", "assets/theme-coast.svg"]);
    await expect.poll(() => page.evaluate(() => document.fonts.check('16px "DM Sans"'))).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("DM Sans");
    expect(errors).toEqual([]);
  });
}

// Sources with a value for the shown day and metric.
async function expectReporting(page, count) {
  await expect(page.locator('#detail-rows tr:is([data-status="ok"], [data-status="stale"])')).toHaveCount(count);
}
const readingRow = (page, id) => page.locator(`#detail-rows [data-source="${id}"]`);
const openSources = (page) => page.locator("[data-open-sources]:visible").first().click();
const closeSources = (page) => page.getByRole("button", { name: "Close sources" }).click();

test("Pages can compare all individual models through their reported forecast ranges", async ({ page }) => {
  const { requests, errors } = await openPages(page);
  const models = SOURCES.filter(({ model }) => model);
  await openSources(page);
  for (const { name } of SOURCES.filter(({ model, provider }) => model || provider)) {
    await page.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
  }
  await closeSources(page);
  await expectReporting(page, SOURCES.length);
  await expect(page.locator("#legend button")).toHaveCount(SOURCES.length);
  await expect(page.locator("#detail-rows tr")).toHaveCount(SOURCES.length);
  expect(requests.map(url => url.searchParams.get("models"))).toEqual(expect.arrayContaining(models.map(({ model }) => model)));
  for (const id of ["jma", "meteofrance"]) {
    await expect(readingRow(page, id)).toContainText("—");
  }
  await page.locator(".metrics").getByRole("button", { name: "Temp", exact: true }).click();
  await page.getByRole("button", { name: /^Wed 25/ }).click();
  // The longest forecasts end at 9 AM on the last day.
  const chart = page.locator("#chart");
  const { width } = await chart.boundingBox();
  await chart.click({ position: { x: 42 + (width - 48) * 9 / 23, y: 120 } });
  await expect(page.locator("#hour")).toHaveText("Wed, Nov 25, 9 AM PST");
  await expect(readingRow(page, "ecmwf")).toContainText("54°");
  await expect(readingRow(page, "gem")).toContainText("—");
  await page.getByRole("button", { name: "Hour after" }).click();
  await expect(readingRow(page, "ecmwf")).toContainText("—");
  await openSources(page);
  await page.getByRole("button", { name: "Favorite ECMWF IFS", exact: true }).click();
  await page.getByRole("switch", { name: "Compare favorites only" }).check();
  await expectReporting(page, 1);
  await page.reload();
  await expectReporting(page, 1);
  await openSources(page);
  await expect(page.getByRole("switch", { name: "Compare ECMWF IFS", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Favorite ECMWF IFS", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("Pages serves all assets below the repository path and compares three direct providers", async ({ page }) => {
  const { requests, errors } = await openPages(page);
  await expectReporting(page, 3);
  await expect(page.locator("#legend button")).toHaveCount(3);
  await expect(page.locator("#now-temperature")).toHaveText(/^\d+°$/);
  await expect(page.locator("#plot")).toBeVisible();
  await expect(page.locator("#detail-rows tr")).toHaveCount(3);
  expect(requests.some((url) => url.pathname === "/weather/assets/theme-coast.svg")).toBe(true);
  expect(requests.some((url) => url.pathname === "/weather/assets/dm-sans.woff2")).toBe(true);
  expect(errors).toEqual([]);
});

test("Pages searches cities directly and preserves non-US coverage", async ({ page }) => {
  const { requests, errors } = await openPages(page);
  await expectReporting(page, 3);
  await page.locator("#place-button").click();
  await page.getByRole("combobox", { name: "Search for a city" }).fill("London");
  await page.getByRole("listbox", { name: "Matching places" }).getByRole("option").click();
  await expect(page.locator("#place-button")).toHaveText(/London, England/);
  await expectReporting(page, 2);
  await expect(readingRow(page, "nws")).toHaveAttribute("data-status", "outside");
  expect(requests.filter((url) => url.pathname.startsWith("/points/"))).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("Pages keeps comparing when a provider is unavailable", async ({ page }) => {
  const { errors } = await openPages(page, { failMet: true });
  await expectReporting(page, 2);
  await expect(readingRow(page, "met-norway")).toHaveAttribute("data-status", "unavailable");
  expect(errors).toEqual([]);
});

test("Pages rejects an unexpected NWS endpoint before making a request", async ({ page }) => {
  const { requests, errors } = await openPages(page, { badNws: true });
  await expectReporting(page, 2);
  await expect(readingRow(page, "nws")).toHaveAttribute("data-status", "unavailable");
  expect(requests.some((url) => url.hostname === "untrusted.example")).toBe(false);
  expect(errors).toEqual([]);
});

test("Pages honors provider expiry when refreshing", async ({ page }) => {
  const { requests, errors } = await openPages(page);
  await expectReporting(page, 3);
  await page.clock.setFixedTime(START + 90 * 60_000);
  await page.getByRole("button", { name: "Refresh forecasts" }).click();
  await expect(page.locator("#refresh")).toHaveAttribute("aria-busy", "false");
  expect(requests.filter((url) => url.hostname === "api.met.no")).toHaveLength(1);
  // NWS reuses its point lookup but revalidates the hourly data after one hour.
  expect(requests.filter((url) => url.hostname === "api.weather.gov")).toHaveLength(3);
  expect(requests.filter((url) => url.hostname === "api.open-meteo.com")).toHaveLength(2);
  expect(errors).toEqual([]);
});
