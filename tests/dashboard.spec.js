import AxeBuilder from "@axe-core/playwright";
import { expect, test as base } from "@playwright/test";
import { DEFAULT_LOCATION, HOUR, SOURCES } from "../shared/weather.js";
import { BRIGHT_SKY_ORIGIN } from "../shared/bright-sky.js";
import { OPEN_METEO_ORIGIN } from "../shared/open-meteo.js";

const START = Date.parse("2026-11-22T17:00:00Z");
const LONDON = {
  name: "London", region: "England", country: "United Kingdom", countryCode: "GB",
  latitude: 51.5074, longitude: -0.1278, timezone: "Europe/London",
};
const LONDON_CA = {
  name: "London", region: "Ontario", country: "Canada", countryCode: "CA",
  latitude: 42.9834, longitude: -81.233, timezone: "America/Toronto",
};

const test = base.extend({
  browserErrors: [async ({ page }, use) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await use();
    expect(errors).toEqual([]);
  }, { auto: true }],
});

const cityOptions = (page) => page.getByRole("listbox", { name: "Matching places" }).getByRole("option");

function fixture(source, latitude = DEFAULT_LOCATION.latitude, stale = false) {
  const rows = Array.from({ length: 78 }, (_, i) => ({
    t: START + i * HOUR,
    temp: (latitude === LONDON.latitude ? -4 : 0) +
      ({ "open-meteo": 12 + (i > 20 ? 2 : 0), "met-norway": 13, nws: i === 5 ? 20 : 11 }[source] ?? 14),
    rain: { "open-meteo": i === 3 ? 75 : 10, "met-norway": null, nws: i === 3 ? 15 : 0 }[source],
    wind: { "open-meteo": 16, "met-norway": 8, nws: i === 8 ? 35 : 21 }[source],
    humidity: i < 15 ? 80 : 65,
    condition: source === "nws" ? "partlyCloudy" : "cloudy",
    night: false,
  }));
  return { source, rows, retrievedAt: START, status: "ok", stale };
}

function openMeteoFixture({ rows }) {
  return { hourly: {
    time: [...rows.map(({ t }) => t / 1000), (rows.at(-1).t + HOUR) / 1000],
    temperature_2m: rows.map(({ temp }) => temp),
    precipitation_probability: [0, ...rows.map(({ rain }) => rain)],
    wind_speed_10m: rows.map(({ wind }) => wind),
    relative_humidity_2m: rows.map(({ humidity }) => humidity),
    weather_code: [3, ...rows.map(() => 3)],
    is_day: rows.map(() => 1),
  } };
}

function brightSkyFixture({ rows }) {
  return { weather: rows.map(({ t, temp, wind, humidity, rain }) => ({
    timestamp: new Date(t).toISOString(), temperature: temp, wind_speed: wind, relative_humidity: humidity,
    precipitation_probability: rain, icon: "cloudy",
  })) };
}

async function mockDashboard(page, { forecast, cities, fixedTime = true } = {}) {
  if (fixedTime) await page.clock.setFixedTime(START + 15_000);
  const requests = [];
  async function routeForecast(route) {
    const url = new URL(route.request().url());
    const isBrightSky = url.origin === BRIGHT_SKY_ORIGIN;
    const isDirect = isBrightSky || url.origin === OPEN_METEO_ORIGIN;
    const source = isBrightSky ? "mosmix" : isDirect
      ? SOURCES.find(({ model }) => model && model === url.searchParams.get("models"))?.id ?? "open-meteo"
      : url.searchParams.get("source");
    const latitude = Number(url.searchParams.get(url.origin === OPEN_METEO_ORIGIN ? "latitude" : "lat"));
    requests.push({ source, latitude });
    if (forecast && await forecast(route, source)) return;
    const data = fixture(source, latitude);
    if (isDirect) {
      if (!isBrightSky) expect(url.searchParams.get("past_days")).toBe("1");
      const headers = route.request().headers();
      expect(headers.authorization).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      await route.fulfill({
        json: isBrightSky ? brightSkyFixture(data) : openMeteoFixture(data),
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    } else {
      await route.fulfill({ json: data });
    }
  }
  await page.route("**/api/weather?*", routeForecast);
  await page.route(`${OPEN_METEO_ORIGIN}/v1/forecast?*`, routeForecast);
  await page.route(`${BRIGHT_SKY_ORIGIN}/weather?*`, routeForecast);
  await page.route("**/api/locations?*", async (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    if (cities && await cities(route, query)) return;
    await route.fulfill({ json: { locations: query.toLowerCase() === "london" ? [LONDON, LONDON_CA] : [] } });
  });
  await page.goto("/");
  return requests;
}

// Sources with a value for the shown day and metric, fresh or saved.
async function expectReporting(page, count) {
  await expect(page.locator('#detail-rows tr:is([data-status="ok"], [data-status="stale"])')).toHaveCount(count);
}
const initialForecast = (page) => expectReporting(page, 3);

const panel = (page) => page.getByRole("dialog", { name: "Sources" });
async function openSources(page) {
  if (!await panel(page).isVisible()) await page.locator("[data-open-sources]:visible").first().click();
  return panel(page);
}
async function closeSources(page) {
  await page.getByRole("button", { name: "Close sources" }).click();
  await expect(page.locator("#sources")).toBeHidden();
}
async function toggleSource(page, name, on) {
  const dialog = await openSources(page);
  await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).setChecked(on);
  await closeSources(page);
}
const card = (page, id) => page.locator(`#source-list [data-source="${id}"]`);
const readingRow = (page, id) => page.locator(`#detail-rows [data-source="${id}"]`);
const placeSearch = (page) => page.getByRole("combobox", { name: "Search for a city" });
async function openPlace(page) {
  if (!await page.locator("#place-panel").isVisible()) await page.locator("#place-button").click();
  return placeSearch(page);
}
async function openSettings(page) {
  if (!await page.locator("#settings-panel").isVisible()) await page.getByRole("button", { name: "Settings", exact: true }).click();
  return page.locator("#settings-panel");
}
// A short fingerprint: comparing whole pictures as text can take the test runner many seconds.
const chartPicture = (page, canvas = "#chart") => page.locator(canvas).evaluate((canvas) =>
  [...canvas.toDataURL()].reduce((hash, letter) => Math.imul(hash, 31) + letter.charCodeAt(0) | 0, 0));
// The chart draws itself in at first, so a picture of it only counts once it stops changing.
async function settled(pixels) {
  let last;
  await expect.poll(async () => {
    const previous = last;
    last = await pixels();
    return last === previous;
  }, { intervals: [250] }).toBe(true);
  return last;
}
const metric = (page, name) => page.locator(".metrics").getByRole("button", { name, exact: true });
const hourAt = (box, hour) => ({ x: 42 + (box.width - 48) * hour / 23, y: 120 });

test("compares individual models in the Worker build and preserves model choices", async ({ page }) => {
  let gemRequests = 0;
  await page.clock.install({ time: START + 15_000 });
  const requests = await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "gem" || ++gemRequests !== 1) return false;
    await route.fulfill({ status: 429, headers: { "Access-Control-Allow-Origin": "*" } });
    return true;
  } });
  await initialForecast(page);
  const models = SOURCES.filter(({ model, provider }) => model || provider);
  const dialog = await openSources(page);
  for (const { name } of models) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
  await expectReporting(page, SOURCES.length);
  expect(gemRequests).toBe(2);
  await closeSources(page);
  await expect(page.locator("#sources-on")).toHaveText(`${SOURCES.length} of ${SOURCES.length} on`);
  for (const { id } of models) {
    expect(requests.some(({ source }) => source === id)).toBe(true);
    await expect(readingRow(page, id)).toContainText("57°");
  }
  // Every line can be told apart by color and dash, up to the 32 combinations there are.
  const keys = await page.locator("#detail-rows .line-key").evaluateAll((nodes) => nodes.map((node) =>
    `${node.dataset.line}/${node.firstElementChild.getAttribute("stroke-dasharray")}`));
  expect(new Set(keys).size).toBe(32);
  // The long table must not stretch the chart with it.
  expect((await page.locator("#comparison").boundingBox()).height).toBeLessThanOrEqual(900);
  await page.reload();
  await expectReporting(page, SOURCES.length);
  await openSources(page);
  for (const { name } of models) await expect(dialog.getByRole("switch", { name: `Compare ${name}`, exact: true })).toBeChecked();
});

for (const width of [1440, 1024, 900, 320]) {
  test(`eight sources, Sky and the sources panel fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockDashboard(page);
    await initialForecast(page);
    const dialog = await openSources(page);
    for (const name of ["ECMWF IFS", "NOAA GFS", "DWD ICON", "Canada GEM", "DWD MOSMIX"]) {
      await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
    }
    await expectReporting(page, 8);
    const list = page.locator("#source-list");
    expect(await list.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (width < 1440) {
      await list.focus();
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    }
    await closeSources(page);
    for (const name of ["Temp", "Precipitation"]) {
      await metric(page, name).click();
      const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
      expect(size[0]).toBe(width);
      if (width === 1440) expect(size[1], name).toBe(900);
    }
    const [chart, readings] = await Promise.all(["#comparison", "#readings"].map((id) => page.locator(id).boundingBox()));
    if (width > 980) {
      expect(readings.y).toBe(chart.y);
      expect(readings.x).toBeGreaterThan(chart.x + chart.width);
    } else {
      expect(readings.y).toBeGreaterThan(chart.y + chart.height);
    }
  });
}

for (const [width, height] of [[2133, 1219], [1600, 740], [1536, 730], [1366, 641], [1280, 720]]) {
  test(`the sources panel shows every source without scrolling at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockDashboard(page, { forecast: async (route, source) => {
      if (SOURCES.find(({ id }) => id === source).region !== "europe") return false;
      await route.fulfill({ status: 400, json: { error: true, reason: "No data is available for this location" }, headers: { "Access-Control-Allow-Origin": "*" } });
      return true;
    } });
    await initialForecast(page);
    const dialog = await openSources(page);
    const list = page.locator("#source-list");
    const hidden = () => list.evaluate((node) => [node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth]);
    expect(await hidden()).toEqual([0, 0]);
    for (const { name } of SOURCES) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
    await expectReporting(page, SOURCES.filter(({ region }) => region !== "europe").length);
    expect(await hidden()).toEqual([0, 0]);
  });
}

test("the sources panel animates in and out, however it is closed", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await mockDashboard(page);
  await initialForecast(page);
  const dialog = page.locator("#sources");
  // What moves each time the panel opens or starts to close, and for how long.
  await dialog.evaluate((element) => {
    window.moves = [];
    new MutationObserver(() => {
      window.moves.push(...element.getAnimations().map(({ transitionProperty, effect }) => `${transitionProperty} ${effect.getTiming().duration}`));
    }).observe(element, { attributeFilter: ["open", "class"] });
  });
  const moves = () => page.evaluate(() => window.moves.splice(0).sort());
  const ways = {
    button: () => closeSources(page),
    escape: () => page.keyboard.press("Escape"),
    outside: () => page.mouse.click(5, 5),
  };
  for (const [way, close] of Object.entries(ways)) {
    await openSources(page);
    await expect(dialog).toHaveCSS("opacity", "1");
    expect(await moves(), way).toEqual(["opacity 200", "transform 200"]);
    await close();
    await expect(dialog).toBeHidden();
    expect(await moves(), way).toEqual(["opacity 130", "transform 130"]);
    await expect(dialog).not.toHaveClass(/closing/);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openSources(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await moves()).every((move) => Number(move.split(" ")[1]) < 1)).toBe(true);
});

test("the sources panel searches, groups by region, and says what a group doesn't cover", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const dialog = await openSources(page);
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(["North America", "Worldwide", "Europe", "Japan"]);
  const europe = page.locator('.source-group[data-region="europe"]');
  await expect(europe).toContainText("Doesn’t cover San Francisco");
  await expect(page.locator('.source-group[data-region="north-america"] .source-group-head')).toHaveText("North America");
  const search = dialog.getByRole("searchbox", { name: "Search sources" });
  await search.fill("meteo-france hd");
  await expect(dialog.locator(".source:visible")).toHaveCount(1);
  await expect(dialog.locator(".source:visible")).toContainText("Météo-France AROME HD");
  await search.fill("nothing like this");
  await expect(dialog.getByText("No source matches that search.")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(dialog.locator(".source:visible")).toHaveCount(SOURCES.length);
  await search.press("Escape");
  await expect(dialog).toBeHidden();
  await openSources(page);
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});

test("starts at the current hour, and the readings follow chart hover and selection", async ({ page }) => {
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "open-meteo") return false;
    const data = fixture(source);
    const earlier = Array.from({ length: 9 }, (_, index) => ({
      ...data.rows[0], t: START - (9 - index) * HOUR,
    }));
    data.rows.unshift(...earlier);
    await route.fulfill({ json: openMeteoFixture(data) });
    return true;
  } });
  await initialForecast(page);

  await expect(page.getByRole("heading", { name: "Weather for San Francisco, California" })).toBeAttached();
  await expect(page.locator("#place-button")).toHaveText(/San Francisco, California/);
  await expect(page.locator("#now-temperature")).toHaveText("54°");
  await expect(page.locator("#now-humidity")).toHaveText("80%");
  await expect(page.locator("#now-rain")).toHaveText("5%");
  await expect(page.locator("#now-condition")).toHaveText("Cloudy");
  await expect(page.locator("#now-note")).toHaveText("This hour, across your sources");
  const hour = page.locator("#hour");
  const verdict = page.locator("#verdict");
  await expect(hour).toHaveText("Sun, Nov 22, 9 AM PST");
  await expect(verdict).toContainText("3°apart");

  const canvas = page.locator("#chart");
  const box = await canvas.boundingBox();
  const shading = () => canvas.evaluate((element) => {
    const context = element.getContext("2d");
    const scale = element.width / element.clientWidth;
    return [8.5, 9.5].map((at) => context.getImageData(
      Math.round((42 + (element.clientWidth - 48) * at / 23) * scale), Math.round(30 * scale), 1, 1,
    ).data[3]);
  });
  for (const theme of ["Clear Coast", "Northern Lights"]) {
    await chooseTheme(page, theme);
    const [past, future] = await shading();
    expect(past).toBeGreaterThan(0);
    expect(future).toBe(0);
  }

  await canvas.hover({ position: hourAt(box, 14) });
  await expect(hour).toHaveText("Sun, Nov 22, 2 PM PST");
  await expect(page.locator("#verdict-title")).toHaveText("14°");
  await expect(page.locator("#lowest")).toHaveText("54°");
  await expect(page.locator("#lowest-source")).toHaveText("Open-Meteo");
  await expect(page.locator("#highest")).toHaveText("68°");
  await expect(page.locator("#highest-source")).toHaveText("NWS");
  await expect(readingRow(page, "nws")).toContainText("68°");
  // The header stays on the present.
  await expect(page.locator("#now-temperature")).toHaveText("54°");
  await page.locator(".footer").hover();
  await expect(hour).toHaveText("Sun, Nov 22, 9 AM PST");

  await canvas.click({ position: hourAt(box, 14) });
  await page.locator(".footer").hover();
  await expect(hour).toHaveText("Sun, Nov 22, 2 PM PST");
  await page.locator("#plot").press("Home");
  await expect(hour).toHaveText("Sun, Nov 22, 12 AM PST");
  await expect(verdict).toContainText("Only Open-Meteo reports this hour");
  await expect(page.getByRole("button", { name: "Hour before" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Hour after" }).click();
  await expect(hour).toContainText("1 AM PST");
  await page.getByRole("button", { name: "Furthest apart at 2 PM" }).click();
  await expect(hour).toContainText("2 PM PST");
  await expect(page.locator("#announcement")).toHaveText("Forecast for Sun, Nov 22, 2 PM PST.");

  await page.getByRole("button", { name: /^Mon 23/ }).click();
  await expect.poll(shading).toEqual([0, 0]);
  expect(errors).toEqual([]);
});

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("dragging a finger across the chart scrubs hours like hover, and lifting it chooses the hour", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Touch drags are dispatched through the Chrome DevTools Protocol");
    await mockDashboard(page);
    await initialForecast(page);
    const canvas = page.locator("#chart");
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    // The forecasts, and so today, start at 9 AM.
    const at = (hour) => ({ x: box.x + 32 + (box.width - 38) * (hour - 9) / 14, y: box.y + box.height / 2 });
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, point) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: point ? [{ ...point, id: 1 }] : [],
    });
    const hour = page.locator("#hour");
    await expect(hour).toContainText("9 AM PST");
    await touch("touchStart", at(12));
    await expect(hour).toContainText("12 PM");
    for (let step = 12.25; step <= 18; step += .25) await touch("touchMove", at(step));
    await expect(hour).toContainText("6 PM");
    // A cancelled touch (the page took over to scroll) goes back to the chosen hour.
    await touch("touchCancel");
    await expect(hour).toContainText("9 AM PST");

    await touch("touchStart", at(12));
    for (let step = 12.25; step <= 18; step += .25) await touch("touchMove", at(step));
    await touch("touchEnd");
    await expect(hour).toContainText("6 PM PST");
    await canvas.tap({ position: { x: at(14).x - box.x, y: box.height / 2 } });
    await expect(hour).toContainText("2 PM PST");
  });

  test("tapping a source under the chart keeps its line and fades the others", async ({ page }) => {
    await mockDashboard(page);
    await initialForecast(page);
    const legend = page.getByRole("group", { name: "Highlight a source on the chart" });
    await expect(legend.getByRole("button")).toHaveText(["NWS", "Open-Meteo", "MET Norway"]);
    const pixels = () => chartPicture(page);
    const before = await settled(pixels);
    await legend.getByRole("button", { name: "NWS" }).tap();
    await expect(legend.getByRole("button", { name: "NWS" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(pixels).not.toBe(before);
    await legend.getByRole("button", { name: "NWS" }).tap();
    await expect(legend.getByRole("button", { name: "NWS" })).toHaveAttribute("aria-pressed", "false");
    await expect.poll(pixels).toBe(before);
  });
});

test("pointing at a source in the table fades the other lines", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const pixels = () => chartPicture(page);
  await page.locator(".footer").hover();
  const before = await settled(pixels);
  await readingRow(page, "nws").hover();
  await expect.poll(pixels).not.toBe(before);
  await page.locator(".footer").hover();
  await expect.poll(pixels).toBe(before);
});

for (const width of [1920, 1440, 1100, 375]) {
  test(`nothing moves while hovering hours at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockDashboard(page);
    await initialForecast(page);
    const layout = () => page.evaluate(() => ["#comparison", "#readings", "#detail-rows", "#now"].map((id) => {
      const { top, height } = document.querySelector(id).getBoundingClientRect();
      return [top, height];
    }));
    for (const [name, area] of [["Temp", "#chart"], ["Wind", "#chart"], ["Precipitation", "#lanes"]]) {
      await metric(page, name).click();
      await page.locator(area).scrollIntoViewIfNeeded();
      const box = await page.locator(area).boundingBox();
      const expected = await layout();
      const seen = new Set();
      const start = name === "Precipitation" ? 165 : 45;
      for (let step = 0; step <= 12; step++) {
        await page.locator(area).hover({ position: { x: start + (box.width - start - 5) * step / 12, y: 40 } });
        seen.add(await page.locator("#hour").textContent());
        expect(await layout(), `${name} at step ${step}`).toEqual(expected);
      }
      expect(seen.size, name).toBeGreaterThan(5);
    }
  });
}

for (const width of [1920, 1440, 375]) {
  test(`the page keeps its shape while forecasts arrive at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let unblock;
    const held = new Promise((resolve) => { unblock = resolve; });
    await mockDashboard(page, { forecast: async (route, source) => {
      await held;
      if (source !== "open-meteo") return false;
      const data = fixture(source);
      data.rows = Array.from({ length: 15 * 24 }, (_, i) => ({ ...data.rows[0], t: START + i * HOUR }));
      await route.fulfill({ json: openMeteoFixture(data) });
      return true;
    } });
    await expect(page.locator("#now-condition")).toHaveText("Loading forecast");
    await page.evaluate(() => document.fonts.ready);
    const places = () => page.evaluate(() => ["#day-strip", ".day", ".day:nth-child(3)", "#comparison", "#readings", "#detail-rows", ".footer"]
      .map((id) => { const { left, top } = document.querySelector(id).getBoundingClientRect(); return [Math.round(left), Math.round(top)]; }));
    const before = await places();
    unblock();
    await initialForecast(page);
    expect(await places()).toEqual(before);
  });
}

test("shades the chart up to the current hour and moves on with the selection when the hour turns", async ({ page }) => {
  // The forecasts, and so today, start at 9 AM.
  await page.clock.install({ time: START + 100 * 60_000 });
  await mockDashboard(page, { fixedTime: false });
  await initialForecast(page);
  await expect(page.locator("#hour")).toContainText("10 AM PST");
  const shadeAt = hours => page.locator("#chart").evaluate((element, hours) => {
    const context = element.getContext("2d");
    const scale = element.width / element.clientWidth;
    return hours.map(hour => context.getImageData(
      Math.round((42 + (element.clientWidth - 48) * (hour - 9) / 14) * scale), Math.round(30 * scale), 1, 1,
    ).data[3]);
  }, hours);
  // 10:40: the shade stops at the 10 AM line rather than creeping toward 11 AM.
  let [past, ahead] = await shadeAt([9.9, 10.6]);
  expect(past).toBeGreaterThan(0);
  expect(ahead).toBe(0);

  await page.clock.fastForward(21 * 60_000);
  await expect(page.locator("#hour")).toContainText("11 AM PST");
  [past, ahead] = await shadeAt([10.6, 11.4]);
  expect(past).toBeGreaterThan(0);
  expect(ahead).toBe(0);
});

test("switches wind and temperature and handles missing rain probability", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const title = page.locator("#verdict-title");
  await page.getByRole("button", { name: "Furthest apart at 2 PM" }).click();
  await expect(readingRow(page, "met-norway").locator("td").nth(2)).toHaveText("—");
  await expect(readingRow(page, "open-meteo").locator("td").nth(2)).toHaveText("10");

  await metric(page, "Wind").click();
  await page.getByRole("button", { name: "Furthest apart at 5 PM" }).click();
  await expect(title).toHaveText("17 mph");
  await initialForecast(page);
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: /Celsius and kilometers/ }).click();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(page.locator("#now-temperature")).toHaveText("12°");
  await expect(title).toHaveText("27 km/h");
  await expect(page.locator("#wind-unit")).toHaveText("km/h");
  await metric(page, "Temp").click();
  await page.getByRole("button", { name: "Furthest apart at 2 PM" }).click();
  await expect(title).toHaveText("8°");
  await page.reload();
  await initialForecast(page);
  await openSettings(page);
  await expect(page.getByRole("button", { name: /Celsius and kilometers/ })).toHaveAttribute("aria-pressed", "true");
});

test("draws rain and snow for each source through the day", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "open-meteo") return false;
    const data = openMeteoFixture(fixture(source));
    data.hourly.weather_code[1] = 0;
    data.hourly.weather_code[2] = 66;
    data.hourly.weather_code[3] = 96;
    data.hourly.precipitation_probability = data.hourly.time.map((_, index) => index === 2 ? 70 : 20);
    data.hourly.snowfall = Array(data.hourly.time.length).fill(0);
    data.hourly.snowfall[17] = 2.54;
    await route.fulfill({ json: data });
    return true;
  } });
  await initialForecast(page);
  await expect(page.locator("[data-metric]")).toHaveText(["Temp", "Wind", "Precipitation"]);
  await metric(page, "Precipitation").click();
  await expect(page.locator("#plot")).toBeHidden();
  const lane = page.locator('.lane[data-source="open-meteo"]');
  await expect(lane.getByRole("img")).toHaveAttribute("aria-label", "Dry, up to 20% chance, 9 AM to 10 AM; Freezing rain, up to 70% chance, 10 AM to 11 AM; Hail, up to 20% chance, 11 AM to 12 PM; Dry, up to 20% chance, 12 PM to 12 AM");
  await expect(lane.locator(".run").nth(1)).toHaveAttribute("data-weather", "freezingRain");
  await expect(lane.locator(".run").nth(2).locator("use")).toHaveAttribute("href", "#icon-hail");
  const strip = lane.locator(".strip");
  const { width } = await strip.boundingBox();
  await strip.click({ position: { x: width * 1.5 / 15, y: 20 } });
  await expect(page.locator("#hour")).toContainText("10 AM PST");
  await expect(page.locator("#verdict-title")).toHaveText("Dry or freezing rain");
  await expect(readingRow(page, "open-meteo").locator("td").nth(2)).toHaveText("70");
  // Moving onto the source names goes back to the chosen hour.
  await strip.hover({ position: { x: width * 6.5 / 15, y: 20 } });
  await expect(page.locator("#hour")).toContainText("3 PM PST");
  await lane.locator(".lane-name").hover();
  await expect(page.locator("#hour")).toContainText("10 AM PST");
  await page.locator("#strips").press("ArrowRight");
  await expect(page.locator("#hour")).toContainText("11 AM PST");
  await expect(readingRow(page, "open-meteo").getByRole("img", { name: "Hail" })).toBeVisible();

  await page.getByRole("button", { name: /^Mon 23/ }).click();
  await expect(lane.locator('[data-weather="snow"]')).toHaveAttribute("title", "Snow, 1 in, up to 20% chance, 1 AM to 2 AM");
  await openSettings(page);
  await page.getByRole("button", { name: /Celsius and kilometers/ }).click();
  await expect(lane.locator('[data-weather="snow"]')).toHaveAttribute("title", /^Snow, 2\.54 cm/);
});

test("includes every source in the area, leaves out those that turn out not to reach it, and undoes it", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "hrdpsw") return false;
    await route.fulfill({ status: 400, headers: { "Access-Control-Allow-Origin": "*" },
      json: { error: true, reason: "No data is available for this location" } });
    return true;
  } });
  await initialForecast(page);
  const dialog = await openSources(page);
  const button = page.locator("#include-all");
  await dialog.getByRole("switch", { name: "Compare favorites only" }).setChecked(true);
  await expect(button).toHaveText("Include all sources in my area");
  await button.click();
  const area = SOURCES.filter(({ id, region }) => ["world", "north-america"].includes(region) && id !== "hrdpsw").map(({ id }) => id);
  await expectReporting(page, area.length);
  const on = () => dialog.locator("li:has([role=switch]:checked)").evaluateAll((cards) => cards.map(({ dataset }) => dataset.source));
  expect((await on()).sort()).toEqual([...area].sort());
  await expect(dialog.getByRole("switch", { name: "Compare favorites only" })).not.toBeChecked();

  await expect(button).toHaveText("Undo include all");
  await button.click();
  expect((await on()).sort()).toEqual(["met-norway", "nws", "open-meteo"]);
  await expect(dialog.getByRole("switch", { name: "Compare favorites only" })).toBeChecked();

  // A choice of one's own ends the undo. The choice survives a reload.
  await button.click();
  await expect.poll(async () => (await on()).length).toBe(area.length);
  await dialog.getByRole("switch", { name: "Compare Japan JMA", exact: true }).setChecked(false);
  await expect(button).toHaveText("Include all sources in my area");
  await dialog.getByRole("switch", { name: "Compare Japan JMA", exact: true }).setChecked(true);
  await expect(button).toHaveText("All sources in your area are on");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  // With only favorites compared, there is still something to include.
  await dialog.getByRole("switch", { name: "Compare favorites only" }).setChecked(true);
  await expect(button).toHaveText("Include all sources in my area");
  await dialog.getByRole("switch", { name: "Compare favorites only" }).setChecked(false);
  await page.reload();
  await expectReporting(page, area.length);
});

test("undoing include all stops the requests it started", async ({ page }) => {
  const held = [];
  await mockDashboard(page, { forecast: async (route, source) => {
    if (["open-meteo", "nws", "met-norway"].includes(source)) return false;
    held.push(source);
    await new Promise(() => {});
  } });
  await initialForecast(page);
  await openSources(page);
  const button = page.locator("#include-all");
  await button.click();
  await expect.poll(() => held.length).toBeGreaterThan(3);
  const started = held.length;
  await button.click();
  await expect(page.locator("#refresh")).toHaveAttribute("aria-busy", "false");
  await page.waitForTimeout(500);
  // The ones still in line never start.
  expect(held.length).toBe(started);
  expect(started).toBeLessThan(12);
  await expect(page.locator("#announcement")).toHaveText("Your earlier sources are back.");
});

test("a source has a precipitation strip only on the days it reaches", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "open-meteo") return false;
    const data = fixture(source, 47.6062);
    // Until this evening, and nothing in the first two hours.
    await route.fulfill({ json: openMeteoFixture({ rows: data.rows.slice(2, 12) }), headers: { "Access-Control-Allow-Origin": "*" } });
    return true;
  } });
  await initialForecast(page);
  await metric(page, "Precipitation").click();
  await expect(page.locator(".lane")).toHaveCount(3);
  await expect(page.locator('.lane[data-source="open-meteo"] .unreported')).toHaveCount(1);
  await page.locator(".day").nth(1).click();
  await expect(page.locator(".lane")).toHaveCount(2);
  await expect(page.locator('.lane[data-source="open-meteo"]')).toHaveCount(0);
});

test("the readings card holds every source, whatever the window size", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  await openSources(page);
  await page.locator("#include-all").click();
  await closeSources(page);
  for (const [width, height] of [[1130, 800], [1440, 900], [2133, 1200], [820, 1000], [360, 800]]) {
    await page.setViewportSize({ width, height });
    for (const name of ["Temp", "Precipitation"]) {
      await metric(page, name).click();
      const [rows, inside, clear] = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const cards = ["#readings", "#comparison"].map((id) => box(id).bottom);
        return [document.querySelectorAll("#detail-rows tr").length, box("#detail-rows").bottom <= cards[0], box(".footer").top >= Math.max(...cards) - 1];
      });
      expect(rows).toBeGreaterThan(15);
      expect([inside, clear], `${name} at ${width}px`).toEqual([true, true]);
    }
  }
});

// At 1440px every source covers the place. 844px is a phone on its side.
for (const [width, height, everywhere] of [[2133, 1240], [1100, 1200], [390, 844], [320, 740], [1440, 900, true], [844, 390]]) {
  test(`every source on keeps the table compact at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const elsewhere = new Set(everywhere ? [] : SOURCES.filter(({ id, region }) => region === "europe" || id === "hrdpsw").map(({ id }) => id));
    await mockDashboard(page, { forecast: async (route, source) => {
      if (!elsewhere.has(source)) return false;
      await route.fulfill({ status: 400, json: { error: true, reason: "No data is available for this location" }, headers: { "Access-Control-Allow-Origin": "*" } });
      return true;
    } });
    await initialForecast(page);
    const dialog = await openSources(page);
    for (const { name } of SOURCES) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
    await closeSources(page);
    const covered = SOURCES.length - elsewhere.size;
    await expectReporting(page, covered);
    const rows = page.locator("#detail-rows tr");
    await expect(rows).toHaveCount(covered + (everywhere ? 0 : 1));
    if (!everywhere) await expect(rows.last()).toHaveText(`${elsewhere.size} more sourcesNot covered here`);
    const heights = await rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThanOrEqual(width > 560 ? 30 : 35);
    expect(await page.locator("#detail-rows .row-name").evaluateAll((names) => names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const name of ["Temp", "Precipitation"]) {
      await metric(page, name).click();
      // With every row the table is taller than the window, and the chart stays in view beside it.
      if (width > 980 && !everywhere) {
        const [chart, table] = await Promise.all(["#comparison", "#readings"].map((id) => page.locator(id).boundingBox()));
        expect(Math.abs(chart.height - table.height), name).toBeLessThanOrEqual(1);
      }
      if (width === 2133) expect(await page.evaluate(() => document.documentElement.scrollHeight), name).toBe(height);
      const spill = await page.locator("#comparison").evaluate((card) => Math.max(...[...card.children].map((part) => part.getBoundingClientRect().bottom)) - card.getBoundingClientRect().bottom);
      expect(spill, `${name} stays in its card`).toBeLessThanOrEqual(0);
    }
  });
}

test("sources out for the day share one row, and today starts where the others do", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (["nws", "met-norway"].includes(source)) return false;
    await route.fulfill({ status: 429, json: { error: true }, headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "retry-after, x-ratelimit-window",
      "Retry-After": "7200", "X-RateLimit-Window": "86400",
    } });
    return true;
  } });
  await expectReporting(page, 2);
  const dialog = await openSources(page);
  for (const name of ["ECMWF IFS", "NOAA GFS", "DWD ICON"]) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
  await closeSources(page);
  await expect(page.locator("#detail-rows tr")).toHaveCount(3);
  // Eight are on, but three rows need no squeezing.
  await openSources(page);
  for (const name of ["Canada GEM", "UK Met Office"]) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).check();
  await expect(page.locator("#detail-rows tr").last()).toHaveText(/^6 more sources/);
  await expect(page.locator("#compare")).not.toHaveClass(/dense|packed/);
  for (const name of ["Canada GEM", "UK Met Office"]) await dialog.getByRole("switch", { name: `Compare ${name}`, exact: true }).uncheck();
  await closeSources(page);
  await expect(page.locator("#detail-rows tr").last()).toHaveText(/^4 more sourcesDaily limit reached, back at/);
  await metric(page, "Precipitation").click();
  await expect(page.locator(".lane")).toHaveCount(2);
  // Both start at 9 AM: no empty morning before them.
  await expect(page.locator(".unreported")).toHaveCount(0);
  await expect(page.locator(".run").first()).toHaveAttribute("title", /9 AM to/);
});

test("widescreen puts dates beside the chart and keeps the hourly forecast in sync", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mockDashboard(page);
  await initialForecast(page);
  const [days, chart, readings, hourly] = await Promise.all(["#day-strip", "#comparison", "#readings", "#hourly"]
    .map((id) => page.locator(id).boundingBox()));
  expect(days.x + days.width).toBeLessThan(chart.x);
  expect(days.y).toBe(chart.y);
  expect(chart.width).toBeCloseTo(831, 0);
  expect(hourly.x).toBe(chart.x);
  expect(hourly.y).toBeGreaterThan(chart.y + chart.height);
  expect(hourly.x + hourly.width).toBeCloseTo(readings.x + readings.width);
  expect(hourly.y + hourly.height).toBeCloseTo(days.y + days.height);

  const hours = page.locator("#hours button");
  await expect(hours).toHaveCount(15);
  await expect(hours.first()).toHaveAccessibleName(/9 AM PST, Cloudy, 54°/);
  await hours.nth(5).click();
  await expect(page.locator("#hour")).toHaveText(/2 PM PST/);
  await expect(hours.nth(5)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(hours.nth(6)).toBeFocused();
  await expect(page.locator("#hour")).toHaveText(/3 PM PST/);
  await page.locator("#plot").press("End");
  await expect(hours.last()).toHaveAttribute("aria-pressed", "true");
  await page.locator(".day").nth(1).click();
  await expect(hours).toHaveCount(24);
  await expect(page.locator("#hourly-date")).toHaveText("Monday, November 23");
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(audit.violations).toEqual([]);
  await metric(page, "Precipitation").click();
  await hours.first().click();
  await expect(page.locator("#hour")).toHaveText(/12 AM PST/);
  await openSettings(page);
  await page.locator('[data-unit="C"]').click();
  await expect(hours.first().locator("b")).toHaveText("12°");
});

test("a short ultrawide keeps the plot proportional and all hours visible", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 900 });
  await mockDashboard(page);
  await initialForecast(page);
  await page.locator(".day").nth(1).click();
  const plot = await page.locator("#plot").boundingBox();
  expect(plot.width / plot.height).toBeLessThan(1.8);
  await expect(page.locator("#hours button").last()).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(2560);
});

test("a tall screen keeps the chart wide, and precipitation fills the same card", async ({ page }) => {
  await page.setViewportSize({ width: 2133, height: 1200 });
  await mockDashboard(page);
  await initialForecast(page);
  const box = (selector) => page.locator(selector).boundingBox();
  const plot = await box("#plot");
  expect(plot.width / plot.height).toBeGreaterThan(1.4);
  const card = await box("#comparison");
  await metric(page, "Precipitation").click();
  expect(await box("#comparison")).toEqual(card);
  const hours = await box("#strip-hours");
  const lanes = await box(".lane:last-child");
  expect(hours.y - lanes.y - lanes.height).toBeLessThan(12);
  expect(card.y + card.height - hours.y - hours.height).toBeLessThan(20);
  // Only a source that gives a chance has a graph of it.
  await expect(page.locator('.lane[data-source="open-meteo"] .chances')).toBeVisible();
  await expect(page.locator('.lane[data-source="met-norway"] .chances')).toHaveCount(0);
});

test("the day strip offers only reported dates, with highs, lows and the widest gap", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    const data = fixture(source);
    data.rows.push({ ...data.rows[0], t: START + 10 * 24 * HOUR });
    await route.fulfill({ json: data });
    return true;
  } });
  await initialForecast(page);
  const days = page.getByRole("group", { name: "Forecast day" }).getByRole("button");
  await expect(days).toHaveCount(5);
  await expect(days.nth(0)).toHaveAccessibleName(/^Today Nov 22 Cloudy ?, high 59° ?, low 54° ?, Up to 14° apart$/);
  await expect(days.nth(1)).toHaveAccessibleName(/^Mon 23 .*high 55° ?, low 54° ?, Up to 5° apart$/);
  await expect(days.nth(4)).toHaveAccessibleName(/^Wed 2 .*Until 9 AM$/);
  await days.nth(4).click();
  await expect(days.nth(4)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#hour")).toHaveText("Wed, Dec 2, 9 AM PST");
  await expectReporting(page, 1);
  await openSources(page);
  await expect(card(page, "open-meteo").locator(".source-status")).toHaveText("No temperature this day");
  await expect(card(page, "met-norway")).toHaveAttribute("data-status", "ok");

  await toggleSource(page, "MET Norway", false);
  await expect(days.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(days).toHaveCount(4);
  await expect(days.nth(3)).toContainText("Until");
  await expectReporting(page, 2);
});

test("a long day strip scrolls with its arrows and keeps the chosen day in view on a phone", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "open-meteo") return false;
    const data = fixture(source);
    data.rows = Array.from({ length: 15 * 24 }, (_, i) => ({ ...data.rows[0], t: START + i * HOUR }));
    await route.fulfill({ json: openMeteoFixture(data) });
    return true;
  } });
  await initialForecast(page);
  const days = page.getByRole("group", { name: "Forecast day" });
  await expect(days.getByRole("button")).toHaveCount(16);
  const earlier = page.getByRole("button", { name: "Earlier days" });
  const later = page.getByRole("button", { name: "Later days" });
  await expect(earlier).toHaveAttribute("aria-disabled", "true");
  await later.click();
  await expect(later).toHaveAttribute("aria-disabled", "true");
  await expect(earlier).toHaveAttribute("aria-disabled", "false");
  await days.getByRole("button").last().click();
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect(page.locator("#hourly")).toBeVisible();
  await expect(later).toBeHidden();
  await expect(days.getByRole("button").last()).toBeInViewport({ ratio: .99 });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page.locator("#hourly")).toBeHidden();
  await expect(days.getByRole("button").last()).toBeInViewport({ ratio: .99 });
  await expect(later).toBeHidden();
  await days.getByRole("button").nth(8).click();
  await expect(days.getByRole("button").nth(8)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("another day's lines draw in from the left, and nothing else moves", async ({ page }) => {
  await page.clock.install({ time: START });
  await mockDashboard(page, { fixedTime: false });
  await initialForecast(page);
  await page.clock.pauseAt(START + 60_000);
  const pixels = () => chartPicture(page);
  const settle = async () => { await page.clock.runFor(600); return pixels(); };
  // How much of each half clearly differs from the finished chart. Clipping changes the shade of some edges.
  const halves = () => page.locator("#chart").evaluate((canvas) => {
    const width = Math.floor(canvas.width / 2);
    const now = [0, width].map((x) => canvas.getContext("2d").getImageData(x, 0, width, canvas.height).data);
    window.finished ??= now;
    return now.map((data, half) => data.filter((value, index) => Math.abs(value - window.finished[half][index]) > 80).length);
  });
  const today = page.getByRole("button", { name: /^Today/ });
  const monday = page.getByRole("button", { name: /^Mon 23/ });
  const first = await settle();
  await monday.click();
  const second = await settle();
  expect(await halves()).toEqual([0, 0]);
  await today.click();
  expect(await settle()).toBe(first);
  await monday.click();
  await page.clock.runFor(150);
  // The numbers don't wait for the lines.
  await expect(page.locator("#hour")).toHaveText("Mon, Nov 23, 6 AM PST");
  const partway = await halves();
  expect(partway[0]).toBe(0);
  expect(partway[1]).toBeGreaterThan(500);

  // Turning back and forth partway still ends on the exact chart.
  await today.click();
  await page.clock.runFor(100);
  await monday.click();
  expect(await settle()).toBe(second);

  // Another reading draws in too, also when the chart comes back from Precipitation. The same one again doesn't.
  await metric(page, "Wind").click();
  const started = await pixels();
  const wind = await settle();
  expect(started).not.toBe(wind);
  await metric(page, "Precipitation").click();
  await metric(page, "Temp").click();
  expect(await pixels()).not.toBe(second);
  expect(await settle()).toBe(second);
  await metric(page, "Temp").click();
  expect(await pixels()).toBe(second);

  // Units are the same lines, so they switch at once.
  await openSettings(page);
  await page.getByRole("button", { name: /Celsius and kilometers/ }).click();
  const celsius = await pixels();
  expect(celsius).not.toBe(second);
  expect(await settle()).toBe(celsius);
  await page.getByRole("button", { name: /Fahrenheit and miles/ }).click();
  expect(await pixels()).toBe(second);
  await page.keyboard.press("Escape");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await today.click();
  expect(await pixels()).toBe(first);
});

test("precipitation strips draw in from the left for another day or reading", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  // Clicks, then reports how many strips are drawing in, and how wide each is halfway and at the end.
  const drawing = (selector) => page.evaluate((selector) => {
    document.querySelector(selector).click();
    return [...document.querySelectorAll("#lanes .runs")].flatMap((track) => track.getAnimations().map((animation) => {
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration / 2;
      const shown = parseFloat(getComputedStyle(track).clip.split(",")[1]) / track.clientWidth;
      animation.finish();
      return shown > .6 && shown < .9 && getComputedStyle(track).clip === "auto";
    }));
  }, selector);
  const every = [true, true, true];
  expect(await drawing("[data-metric=precip]")).toEqual(every);
  expect(await drawing("[data-metric=precip]")).toEqual([]);
  expect(await drawing("#days .day:nth-child(2)")).toEqual(every);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await drawing("#days .day:nth-child(1)")).toEqual([]);
});

test("lines faded for a picked source come back at full strength when it goes away", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: START });
  await mockDashboard(page, { fixedTime: false });
  await initialForecast(page);
  await page.clock.pauseAt(START + 60_000);
  const settled = async () => {
    await page.clock.runFor(600);
    return chartPicture(page);
  };
  const name = (id) => page.locator(`#legend [data-source="${id}"]`);
  await name("nws").click();
  await settled();
  await page.locator(".metrics").getByRole("button", { name: "Precipitation", exact: true }).click();
  await toggleSource(page, "National Weather Service", false);
  await settled();
  await page.locator(".metrics").getByRole("button", { name: "Temp", exact: true }).click();
  const returned = await settled();
  await name("open-meteo").click();
  expect(await settled()).not.toBe(returned);
  await name("open-meteo").click();
  expect(await settled()).toBe(returned);
});

test("a source picked from its row stays highlighted in the chart, the strips and the table", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const row = (id) => page.locator(`#detail-rows [data-source="${id}"]`);
  const plain = await chartPicture(page);
  await row("nws").locator("td").nth(1).click();
  await page.mouse.move(2, 2);
  await expect(row("nws").getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => chartPicture(page)).not.toBe(plain);
  await metric(page, "Precipitation").click();
  await expect(page.locator(".lane:not(.faded)")).toHaveCount(1);
  await expect(page.locator('.lane[data-source="nws"]')).not.toHaveClass(/faded/);

  // From the keyboard, another one takes over; the same one again lets go.
  await row("met-norway").getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(row("nws").getByRole("button")).toHaveAttribute("aria-pressed", "false");
  await expect(row("met-norway")).toHaveClass(/picked/);
  await expect(row("met-norway").getByRole("button")).toBeFocused();
  const { violations } = await new AxeBuilder({ page }).include("#readings").analyze();
  expect(violations).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".lane.faded, tr.picked")).toHaveCount(0);
  await metric(page, "Temp").click();
  await expect.poll(() => chartPicture(page)).toBe(plain);
});

test("the readings sort by any value, for the chosen hour, with missing values last", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const order = () => page.locator("#detail-rows tr").evaluateAll((rows) => rows.map(({ dataset }) => dataset.source));
  const header = (name) => page.locator("thead").getByRole("button", { name });
  const usual = ["nws", "open-meteo", "met-norway"];
  expect(await order()).toEqual(usual);
  await header("Temp").click();
  expect(await order()).toEqual(["met-norway", "open-meteo", "nws"]);
  await expect(page.locator("thead th").nth(2)).toHaveAttribute("aria-sort", "descending");
  await expect(page.locator("#announcement")).toHaveText("Sources sorted by temperature, highest first.");

  // At 2 PM the National Weather Service is the warmest. Hovering an hour leaves the rows in place.
  const plot = await page.locator("#plot").boundingBox();
  await page.mouse.move(plot.x + plot.width / 2, plot.y + 100);
  await expect(page.locator("#hour")).not.toContainText("9 AM");
  expect(await order()).toEqual(["met-norway", "open-meteo", "nws"]);
  await page.mouse.move(2, 2);
  for (let i = 0; i < 5; i++) await page.locator("#hour-on").click();
  await expect(page.locator("#hour")).toContainText("2 PM");
  expect(await order()).toEqual(["nws", "met-norway", "open-meteo"]);

  await header("Temp").click();
  expect(await order()).toEqual(["open-meteo", "met-norway", "nws"]);
  await header("Temp").click();
  expect(await order()).toEqual(usual);
  await expect(page.locator("thead [aria-sort]")).toHaveCount(0);
  // MET Norway gives no chance of precipitation.
  await header(/Precip/).click();
  expect((await order()).at(-1)).toBe("met-norway");
  await header(/Precip/).click();
  expect((await order()).at(-1)).toBe("met-norway");
});

test("the default sources come back with one button, also after a reload, and that can be undone", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  let dialog = await openSources(page);
  const reset = page.locator("#reset-sources");
  await expect(reset).toHaveAttribute("aria-disabled", "true");
  await page.locator("#include-all").click();
  await expect(reset).toHaveAttribute("aria-disabled", "false");
  await page.reload();
  await expect.poll(() => page.locator("#detail-rows tr").count()).toBeGreaterThan(15);
  dialog = await openSources(page);
  const on = () => dialog.locator("li:has([role=switch]:checked)").evaluateAll((cards) => cards.map(({ dataset }) => dataset.source).sort());
  const slots = () => page.evaluate(() => JSON.parse(localStorage.getItem("skylens.preferences.v1")).slots);
  const [all, lines] = [await on(), await slots()];
  await reset.click();
  expect(await on()).toEqual(["met-norway", "nws", "open-meteo"]);
  await initialForecast(page);
  await expect(reset).toHaveText("Undo reset");
  await reset.click();
  expect(await on()).toEqual(all);
  // Every source has its old line again.
  expect(await slots()).toEqual(lines);
  await expect(reset).toHaveText("Reset to default");
  await reset.click();
  await dialog.getByRole("switch", { name: "Compare NOAA GFS", exact: true }).setChecked(true);
  await expect(reset).toHaveText("Reset to default");
  await expect(reset).toHaveAttribute("aria-disabled", "false");
});

test("every source can be unchecked at once, and brought back", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const dialog = await openSources(page);
  const button = page.locator("#uncheck-all");
  const checked = dialog.locator(".source [role=switch]:checked");
  await expect(button).toHaveText("Uncheck all");
  await button.click();
  await expect(checked).toHaveCount(0);
  await expect(page.locator("#empty-title")).toHaveText("Nothing to compare yet");
  await expect(button).toHaveText("Undo uncheck all");
  // The buttons stay on one line on a desktop, so every source still fits without scrolling.
  for (const width of [1241, 1440, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => {
      const [head, list] = [document.querySelector(".sources-head"), document.querySelector("#source-list")];
      return [head.scrollWidth - head.clientWidth, list.scrollHeight - list.clientHeight];
    }), `${width}px`).toEqual([0, 0]);
  }
  await button.click();
  await expect(checked).toHaveCount(3);
  await initialForecast(page);

  // It stays that way on the next visit, where the defaults are still one button away.
  await button.click();
  await page.reload();
  await openSources(page);
  await expect(checked).toHaveCount(0);
  await expect(button).toHaveText("Uncheck all");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await page.locator("#reset-sources").click();
  await expect(checked).toHaveCount(3);
  await initialForecast(page);
});

test("only one header panel is open at a time, from the keyboard too", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  await page.locator("#settings-button").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#settings-panel")).toBeVisible();
  await page.locator("#place-button").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#place-panel")).toBeVisible();
  await expect(page.locator("#settings-panel")).toBeHidden();
});

test("a day opens where sources disagree most, and hours change with the chart and keyboard", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const monday = page.getByRole("button", { name: /^Mon 23/ });
  await monday.click();
  await expect(monday).toHaveAttribute("aria-pressed", "true");
  const hour = page.locator("#hour");
  await expect(hour).toHaveText("Mon, Nov 23, 6 AM PST");
  await expect(page.locator("#verdict-title")).toHaveText("5°");
  const plot = page.locator("#plot");
  await plot.focus();
  await plot.press("ArrowRight");
  await expect(hour).toHaveText("Mon, Nov 23, 7 AM PST");
  await plot.press("End");
  await expect(hour).toContainText("11 PM PST");
  await plot.press("ArrowRight");
  await expect(hour).toContainText("Mon, Nov 23, 11 PM PST");
  await plot.locator("canvas").click({ position: { x: 42, y: 120 } });
  await expect(hour).toContainText("12 AM PST");
  await page.getByRole("button", { name: /^Today/ }).click();
  await expect(hour).toHaveText("Sun, Nov 22, 9 AM PST");
});

test("stores source switches and favorites and guides users through empty states", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const dialog = await openSources(page);
  const filter = dialog.getByRole("switch", { name: "Compare favorites only" });
  const favorite = dialog.getByRole("button", { name: "Favorite Open-Meteo" });
  const toggle = dialog.getByRole("switch", { name: "Compare Open-Meteo" });

  await filter.check();
  await expect(page.locator("#empty-title")).toHaveText("No favorites to compare");
  await expect(page.locator("#now-condition")).toHaveText("No sources on");
  await favorite.click();
  await expect(favorite).toHaveAttribute("aria-pressed", "true");
  await expectReporting(page, 1);
  await expect(page.locator("#verdict-note")).toHaveText("Only Open-Meteo reports this hour");
  await expect(page.locator("#now-temperature")).toHaveText("54°");
  await expect(page.locator("#now-note")).toHaveText("This hour, from Open-Meteo");
  await dialog.getByRole("button", { name: "Favorite MET Norway" }).click();
  await expectReporting(page, 2);

  await toggle.uncheck();
  await expectReporting(page, 1);
  await page.reload();
  await expectReporting(page, 1);
  await openSources(page);
  await expect(filter).toBeChecked();
  await expect(favorite).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#now-temperature")).toHaveText("55°");
  await favorite.click();
  await expect(favorite).toHaveAttribute("aria-pressed", "false");
  await filter.uncheck();
  await dialog.getByRole("switch", { name: "Compare MET Norway" }).uncheck();
  await dialog.getByRole("switch", { name: "Compare National Weather Service" }).uncheck();
  await closeSources(page);
  await expect(page.getByText("Nothing to compare yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Hour after" })).toHaveAttribute("aria-disabled", "true");
  await page.locator("#empty").getByRole("button", { name: "Choose sources" }).click();
  await toggle.check();
  await expectReporting(page, 1);
});

test("a source keeps its line color while others come and go", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const line = (id) => readingRow(page, id).locator(".line-key").getAttribute("data-line");
  const before = await line("met-norway");
  await toggleSource(page, "Open-Meteo", false);
  expect(await line("met-norway")).toBe(before);
  await toggleSource(page, "Canada GEM", true);
  await expectReporting(page, 3);
  expect(await line("met-norway")).toBe(before);
  await page.reload();
  await expectReporting(page, 3);
  expect(await line("met-norway")).toBe(before);
});

test("switches cities with keyboard and pointer, uses local time, and saves the location", async ({ page }) => {
  const requests = await mockDashboard(page);
  await initialForecast(page);
  const search = await openPlace(page);
  await search.fill("London");
  await expect(cityOptions(page)).toHaveCount(2);
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await search.press("ArrowUp");
  await search.press("Enter");
  await expect(page.locator("#place-button")).toHaveText(/London, England/);
  await expectReporting(page, 2);
  // The heading says it once for the whole region.
  await expect(page.locator("#place-button")).toBeFocused();
  await openSources(page);
  await expect(page.locator('.source-group[data-region="north-america"] .source-group-head')).toContainText("Doesn’t cover London");
  await expect(card(page, "nws").locator(".source-status")).toBeHidden();
  await closeSources(page);
  await expect(readingRow(page, "nws")).toContainText("Not covered here");
  await expect(page.locator("#hour")).toContainText("5 PM GMT");
  expect(requests.filter(({ latitude }) => latitude === LONDON.latitude).map(({ source }) => source).sort())
    .toEqual(["met-norway", "open-meteo"]);
  await page.reload();
  await expect(page.locator("#place-button")).toHaveText(/London, England/);
  await (await openPlace(page)).fill("London");
  await page.getByRole("option", { name: /London Ontario/ }).click();
  await expect(page.locator("#place-button")).toHaveText(/London, Ontario/);
});

test("late direct provider results cannot overwrite forecasts for a newly selected city", async ({ page }) => {
  let unblock;
  let delivered;
  const held = new Promise((resolve) => { unblock = resolve; });
  const finished = new Promise((resolve) => { delivered = resolve; });
  await mockDashboard(page, { forecast: async (route, source) => {
    const url = new URL(route.request().url());
    if (source !== "open-meteo" || Number(url.searchParams.get("latitude")) !== DEFAULT_LOCATION.latitude) return false;
    await held;
    await route.fulfill({
      json: openMeteoFixture(fixture(source)),
      headers: { "Access-Control-Allow-Origin": "*" },
    }).catch(() => {});
    delivered();
    return true;
  } });
  try {
    await expectReporting(page, 2);
    await (await openPlace(page)).fill("London");
    await cityOptions(page).first().click();
    await expect(page.locator("#place-button")).toHaveText(/London, England/);
    await expect(page.locator("#now-temperature")).toHaveText("47°");
    unblock();
    await finished;
    await expect(page.locator("#now-temperature")).toHaveText("47°");
    await expectReporting(page, 2);
  } finally {
    unblock();
  }
});

test("handles search no-results, errors, dismissal and stale responses", async ({ page }) => {
  let unblock;
  const held = new Promise((resolve) => { unblock = resolve; });
  const asked = [];
  await mockDashboard(page, { cities: async (route, query) => {
    asked.push(query);
    if (query === "error") {
      await route.fulfill({ status: 503, json: {} });
      return true;
    }
    if (query === "slow") {
      await held;
      await route.fulfill({ json: { locations: [LONDON_CA] } }).catch(() => {});
      return true;
    }
    return false;
  } });
  const search = await openPlace(page);
  try {
    await search.fill("x");
    await expect(search).toHaveAttribute("aria-expanded", "false");
    await search.fill("missing");
    await expect(page.getByText("No matching places found.")).toBeVisible();
    await search.press("Escape");
    await expect(search).toHaveAttribute("aria-expanded", "false");
    await expect(search).toHaveValue("");
    await search.fill("error");
    await expect(page.getByText("Location search is unavailable. Try again.")).toBeVisible();
    await search.fill("slow");
    await expect(page.getByText("Searching places…")).toBeVisible();
    await search.fill("London");
    await expect(cityOptions(page)).toHaveCount(2);
    unblock();
    await expect(cityOptions(page)).toHaveCount(2);
    await page.locator(".footer").click({ position: { x: 5, y: 5 } });
    await expect(page.locator("#place-panel")).toBeHidden();
    // Closing before a search starts means it never does.
    await (await openPlace(page)).fill("Paris");
    await page.keyboard.press("Escape");
    await expect(page.locator("#place-panel")).toBeHidden();
    await page.waitForTimeout(500);
    expect(asked).not.toContain("Paris");
  } finally {
    unblock();
  }
});

test("shows partial data promptly, retries failed sources and labels cached data", async ({ page }) => {
  let unblock;
  const held = new Promise((resolve) => { unblock = resolve; });
  let phase = "outage";
  await mockDashboard(page, { forecast: async (route, source) => {
    if (phase === "outage" && source !== "open-meteo") {
      await held;
      await route.fulfill({ status: 503, json: {} });
      return true;
    }
    if (phase === "stale" && source === "open-meteo") {
      await route.fulfill({ status: 503, json: {} });
      return true;
    }
    if (phase === "stale" && source === "met-norway") {
      await route.fulfill({ json: fixture(source, undefined, true) });
      return true;
    }
    return false;
  } });
  try {
    await expectReporting(page, 1);
    await expect(page.locator("#plot")).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh forecasts" })).toHaveAttribute("aria-busy", "true");
    unblock();
    await expect(page.locator('#detail-rows [data-status="unavailable"]')).toHaveCount(2);
    phase = "healthy";
    const refresh = page.getByRole("button", { name: "Refresh forecasts" });
    await refresh.click();
    await initialForecast(page);
    phase = "stale";
    await refresh.click();
    await expect(page.locator('#detail-rows [data-status="stale"]')).toHaveCount(2);
    await initialForecast(page);
  } finally {
    unblock();
  }
});

test("shows the saved forecast with its age on the next visit until fresh ones replace it", async ({ page }) => {
  let phase = "healthy";
  let unblock;
  const held = new Promise((resolve) => { unblock = resolve; });
  await mockDashboard(page, { forecast: async (route, source) => {
    if (phase === "outage") {
      await route.fulfill({ status: 503, json: {} });
      return true;
    }
    if (phase === "slow" && source !== "nws") await held;
    return false;
  } });
  const note = page.locator("#now-note");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("skylens.forecasts.v1"))?.sources.length ?? 0);
  try {
    await initialForecast(page);
    await expect(note).toHaveText("This hour, across your sources");
    await expect.poll(saved).toBe(3);

    phase = "slow";
    await page.clock.setFixedTime(START + 2 * HOUR + 15_000);
    await page.reload();
    await initialForecast(page);
    await expect(page.locator("#now-temperature")).toHaveText(/^\d+°$/);
    await expect(note).toHaveText("Some saved 2 hr ago, updating…");
    await openSources(page);
    await expect(card(page, "open-meteo")).toHaveClass(/\bloading\b/);
    unblock();
    await expect(note).toHaveText("This hour, across your sources");
    await expect(page.locator('#detail-rows [data-status="ok"]')).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("skylens.forecasts.v1")).sources.find(({ id }) => id === "open-meteo").retrievedAt))
      .toBe(START + 2 * HOUR + 15_000);

    // Every provider is down: the saved forecast stays, says so, and recovers by itself.
    phase = "outage";
    await page.clock.setFixedTime(START + 5 * HOUR);
    await page.reload();
    await expect(page.locator('#detail-rows [data-status="stale"]')).toHaveCount(3);
    await expect(note).toHaveText("Saved 5 hr ago, couldn’t update");
    phase = "healthy";
    await expect(page.locator('#detail-rows [data-status="ok"]')).toHaveCount(3);
    await expect(note).toHaveText("This hour, across your sources");
  } finally {
    unblock();
  }
});

test("forgets the saved forecast in a new place, and loads failed sources again when the same place is chosen", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let down = false;
  const requests = await mockDashboard(page, { forecast: async (route) => {
    if (down) await route.fulfill({ status: 503, json: {} });
    return down;
  } });
  const savedLatitude = () => page.evaluate(() => JSON.parse(localStorage.getItem("skylens.forecasts.v1"))?.location.latitude ?? null);
  const refresh = page.getByRole("button", { name: "Refresh forecasts" });
  const chooseLondon = async () => {
    await (await openPlace(page)).fill("London");
    await page.getByRole("option", { name: /London England/ }).click();
  };
  await initialForecast(page);
  await expect.poll(savedLatitude).toBe(DEFAULT_LOCATION.latitude);

  down = true;
  await chooseLondon();
  await expect(page.locator("#place-button")).toHaveText(/London, England/);
  expect(await savedLatitude()).toBeNull();
  await expect(refresh).toHaveAttribute("aria-busy", "false");
  down = false;
  await refresh.click();
  await expectReporting(page, 2);
  await expect.poll(savedLatitude).toBe(LONDON.latitude);

  // Past the five minutes for which a retry may reuse Open-Meteo's last answer.
  await page.clock.setFixedTime(START + 10 * 60_000);
  down = true;
  await refresh.click();
  await expect(page.locator('#detail-rows [data-status="stale"]')).toHaveCount(2);
  // Use up the automatic retries, so only choosing the city again can load anything.
  for (let left = 3; left > 0; left--) {
    const before = requests.length;
    await page.clock.fastForward(10_000);
    await expect.poll(() => requests.length).toBe(before + 2);
    await expect(page.locator('#detail-rows [data-status="stale"]')).toHaveCount(2);
  }
  down = false;
  await chooseLondon();
  await expect(page.locator('#detail-rows [data-status="ok"]')).toHaveCount(2);
});

test("does not show a saved forecast that is too old", async ({ page }) => {
  let down = false;
  await mockDashboard(page, { forecast: async (route) => {
    if (down) await route.fulfill({ status: 503, json: {} });
    return down;
  } });
  await initialForecast(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("skylens.forecasts.v1") !== null)).toBe(true);
  down = true;
  await page.clock.setFixedTime(START + 7 * HOUR);
  await page.reload();
  await expect(page.locator('#detail-rows [data-status="unavailable"]')).toHaveCount(3);
  await expect(page.locator("#now-condition")).toHaveText("Forecast unavailable");
});

test("automatically retries an unavailable source until it recovers", async ({ page }) => {
  let metRequests = 0;
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway" || ++metRequests > 1) return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  } });
  const row = readingRow(page, "met-norway");
  await expect(row).toHaveAttribute("data-status", "unavailable");
  await expect(row).toHaveAttribute("data-status", "ok");
  await initialForecast(page);
  expect(metRequests).toBe(2);
});

test("says when Open-Meteo's daily limit ends, stops asking, and loads it then", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let limited = true;
  let asked = 0;
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "open-meteo" || ++asked && !limited) return false;
    await route.fulfill({ status: 429, json: { error: true }, headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "retry-after, x-ratelimit-window",
      "Retry-After": "7200", "X-RateLimit-Window": "86400",
    } });
    return true;
  } });
  await expectReporting(page, 2);
  const row = readingRow(page, "open-meteo");
  const back = /^Daily limit reached, back at \d{1,2}(:\d\d)? [AP]M$/;
  await expect(row.locator("td:visible")).toHaveText(back);
  await openSources(page);
  await expect(card(page, "open-meteo").locator(".source-status")).toHaveText(back);
  await closeSources(page);
  expect(asked).toBe(1);
  await page.clock.runFor(30 * 60_000);
  expect(asked).toBe(1);

  // Alone, it explains the empty page. Refresh still asks, in case the connection changed.
  await toggleSource(page, "MET Norway", false);
  await toggleSource(page, "National Weather Service", false);
  await expect(page.locator("#empty-title")).toHaveText(back);
  await expect(page.locator("#now-note")).toHaveText(back);
  await page.getByRole("button", { name: "Refresh forecasts" }).click();
  await expect.poll(() => asked).toBe(2);
  await expect(page.locator("#empty-title")).toHaveText(/^Daily limit reached/);
  limited = false;
  await page.clock.runFor(2 * HOUR + 10_000);
  await expectReporting(page, 1);
  expect(asked).toBe(3);
});

test("a new limit replaces the wait for the one before it", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  // The automatic reload comes up to 5 seconds after the limit ends. Keep it last.
  await page.addInitScript(() => { Math.random = () => .99; });
  let asked = 0;
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "open-meteo") return false;
    asked++;
    await route.fulfill({ status: 429, json: { error: true }, headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "retry-after", "Retry-After": "7200",
    } });
    return true;
  } });
  await expectReporting(page, 2);
  await page.clock.pauseAt(START + 15 * 60_000);
  const waited = await page.evaluate(() => Date.now());
  // Another source is switched just after the limit ends, before the automatic reload.
  await page.clock.runFor(START + 2 * HOUR + 17_500 - waited);
  expect(asked).toBe(1);
  await toggleSource(page, "MET Norway", false);
  await expect.poll(() => asked).toBe(2);
  await page.clock.runFor(100);
  await expect(readingRow(page, "open-meteo").locator("td.message")).toHaveText(/^Limit reached/);
  await page.clock.runFor(60 * 60_000);
  expect(asked).toBe(2);
});

test("choosing the same place again asks a limited source again, even with an earlier forecast", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let limited = false;
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "open-meteo" || !limited) return false;
    await route.fulfill({ status: 429, json: { error: true }, headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "retry-after", "Retry-After": "7200",
    } });
    return true;
  } });
  const chooseLondon = async () => {
    await (await openPlace(page)).fill("London");
    await page.getByRole("option", { name: /London England/ }).click();
  };
  const row = readingRow(page, "open-meteo");
  await initialForecast(page);
  await chooseLondon();
  await expectReporting(page, 2);
  limited = true;
  await page.getByRole("button", { name: "Refresh forecasts" }).click();
  await expect(row).toHaveAttribute("data-status", "stale");
  // Past the five minutes for which Open-Meteo's last answer may be reused.
  await page.clock.runFor(6 * 60_000);
  limited = false;
  await chooseLondon();
  await expect(row).toHaveAttribute("data-status", "ok");
});

test("loads a failed source again when it is switched back on after its retry was skipped", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let metRequests = 0;
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway" || ++metRequests > 1) return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  } });
  const row = readingRow(page, "met-norway");
  await expect(row).toHaveAttribute("data-status", "unavailable");
  await toggleSource(page, "MET Norway", false);
  // The retry comes due while the source is off, so it is skipped.
  await page.clock.fastForward(10_000);
  expect(metRequests).toBe(1);
  await toggleSource(page, "MET Norway", true);
  await expect(row).toHaveAttribute("data-status", "ok");
  expect(metRequests).toBe(2);
});

test("keeps a cached forecast when its source is switched back on after a skipped retry", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let down = false;
  let metRequests = 0;
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    metRequests++;
    if (down) await route.fulfill({ status: 503, json: {} });
    return down;
  } });
  await initialForecast(page);
  down = true;
  await page.getByRole("button", { name: "Refresh forecasts" }).click();
  const row = readingRow(page, "met-norway");
  await expect(row).toHaveAttribute("data-status", "stale");
  await toggleSource(page, "MET Norway", false);
  await page.clock.fastForward(10_000);
  expect(metRequests).toBe(2);
  await toggleSource(page, "MET Norway", true);
  await expect.poll(() => metRequests).toBe(3);
  await expect(row).toHaveAttribute("data-status", "stale");
});

test("stops retrying an unavailable source after three attempts", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let metRequests = 0;
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    metRequests++;
    await route.fulfill({ status: 503, json: {} });
    return true;
  } });
  const row = readingRow(page, "met-norway");
  for (let attempt = 1; attempt <= 4; attempt++) {
    await expect.poll(() => metRequests).toBe(attempt);
    await expect(row).toHaveAttribute("data-status", "unavailable");
    await page.clock.fastForward(10_000);
  }
  await page.clock.fastForward(60_000);
  await expect(row).toHaveAttribute("data-status", "unavailable");
  expect(metRequests).toBe(4);
  await page.getByRole("button", { name: "Refresh forecasts" }).click();
  await expect.poll(() => metRequests).toBe(5);
});

test("recovers from a total provider outage and unavailable browser storage", async ({ page }) => {
  let healthy = false;
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
    get() { throw new DOMException("Storage disabled", "SecurityError"); },
  }));
  await mockDashboard(page, { forecast: async (route) => {
    if (healthy) return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  } });
  await expect(page.getByText("No source answered", { exact: true })).toBeVisible();
  await expect(page.locator("#now-condition")).toHaveText("Forecast unavailable");
  await expect(page.locator(".day").first()).toBeDisabled();
  healthy = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await initialForecast(page);
  await openSources(page);
  await page.getByRole("button", { name: "Favorite MET Norway" }).click();
  await expect(page.getByRole("button", { name: "Favorite MET Norway" })).toHaveAttribute("aria-pressed", "true");
});

test("uses device coordinates only after the location button is clicked", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 42.36, longitude: -71.06 });
  const requests = await mockDashboard(page);
  await initialForecast(page);
  expect(requests.some(request => request.latitude === 42.36)).toBe(false);
  await openPlace(page);
  await page.getByRole("button", { name: "Use my location" }).click();
  await expect(page.locator("#place-name")).toHaveText("Current location");
  await expect.poll(() => requests.some(request => request.latitude === 42.36)).toBe(true);
  await initialForecast(page);
  await expect(page.locator("#place-panel")).toBeHidden();
  await openPlace(page);
  const locationButton = page.getByRole("button", { name: "Use my location" });
  await locationButton.click();
  await expect(page.locator("#place-panel")).toBeHidden();
  await initialForecast(page);
  expect(requests.filter(request => request.latitude === 42.36)).toHaveLength(3);
});

for (const selectCity of [false, true]) {
  test(`shows weather from a recent device fix while ${selectCity ? "a city selection supersedes detection" : "checking for movement"}`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "geolocation", { value: {
        getCurrentPosition(success, _failure, { maximumAge }) {
          const age = 12 * 60_000;
          if (maximumAge >= age) {
            success({ coords: { latitude: 42.36, longitude: -71.06 }, timestamp: Date.now() - age });
          } else {
            window.finishLocationCheck = () => success({
              coords: { latitude: 42.5, longitude: -71.1 }, timestamp: Date.now(),
            });
          }
        },
      } });
    });
    const requests = await mockDashboard(page);
    await openPlace(page);
  await page.getByRole("button", { name: "Use my location" }).click();
    await expect(page.locator("#place-name")).toHaveText("Recent device location");
    await initialForecast(page);
    expect(requests.filter(request => request.latitude === 42.36)).toHaveLength(3);
    if (selectCity) {
      await (await openPlace(page)).fill("London");
      await cityOptions(page).first().click();
    }
    await page.evaluate(() => window.finishLocationCheck());
    if (selectCity) {
      await expect(page.locator("#place-name")).toHaveText("London");
      expect(requests.some(request => request.latitude === 42.5)).toBe(false);
    } else {
      await expect(page.locator("#place-name")).toHaveText("Current location");
      await initialForecast(page);
      expect(requests.filter(request => request.latitude === 42.5)).toHaveLength(3);
    }
  });
}

test("keeps loaded forecasts when a fresh device fix barely moves", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition(success, _failure, { maximumAge }) {
        const age = 12 * 60_000;
        if (maximumAge >= age) {
          success({ coords: { latitude: 42.36, longitude: -71.06 }, timestamp: Date.now() - age });
        } else {
          // About 200 m away: typical jitter between two fixes in the same place.
          window.finishLocationCheck = () => success({
            coords: { latitude: 42.3615, longitude: -71.0581 }, timestamp: Date.now(),
          });
        }
      },
    } });
  });
  const requests = await mockDashboard(page);
  await initialForecast(page);
  const stripTop = async () => (await page.locator("#day-strip").boundingBox()).y;
  const before = await stripTop();
  await openPlace(page);
  await page.getByRole("button", { name: "Use my location" }).click();
  await expect(page.locator("#place-name")).toHaveText("Recent device location");
  await expect(page.locator("#geo-status")).toHaveText("Checking your current position…");
  await expect(page.locator("#geo-status")).toBeVisible();
  expect(await stripTop()).toBe(before);
  await initialForecast(page);
  const count = requests.length;
  await page.evaluate(() => window.finishLocationCheck());
  await expect(page.locator("#place-name")).toHaveText("Current location");
  await expect(page.locator("#geo-status")).toHaveText("");
  await initialForecast(page);
  expect(requests).toHaveLength(count);
});

for (const permission of ["granted", "prompt"]) {
  test(`${permission === "granted" ? "shows" : "skips"} the remembered device fix while a slow first fix is ${permission === "granted" ? "found" : "requested again"}`, async ({ page }) => {
    await page.addInitScript(({ state, timestamp }) => {
      localStorage.setItem("skylens.device-fix.v1", JSON.stringify({ latitude: 42.36, longitude: -71.06, timestamp }));
      Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state }) } });
      // No cached position: the first fix only arrives when the test finishes it.
      Object.defineProperty(navigator, "geolocation", { value: {
        getCurrentPosition(success) {
          window.finishLocationCheck = () => success({ coords: { latitude: 42.3616, longitude: -71.0581 }, timestamp: Date.now() });
        },
      } });
    }, { state: permission, timestamp: START - 86_400_000 });
    const requests = await mockDashboard(page);
    await initialForecast(page);
    await openPlace(page);
  await page.getByRole("button", { name: "Use my location" }).click();
    if (permission === "granted") {
      await expect(page.locator("#place-name")).toHaveText("Recent device location");
      await expect(page.locator("#geo-status")).toHaveText("Checking your current position…");
      await initialForecast(page);
      const count = requests.length;
      expect(requests.filter(request => request.latitude === 42.36)).toHaveLength(3);
      await page.evaluate(() => window.finishLocationCheck());
      await expect(page.locator("#place-name")).toHaveText("Current location");
      await expect(page.locator("#geo-status")).toHaveText("");
      expect(requests).toHaveLength(count);
    } else {
      await expect(page.locator("#geo-status")).toHaveText("Finding your location…");
      await expect.poll(() => page.evaluate(() => localStorage.getItem("skylens.device-fix.v1"))).toBeNull();
      expect(requests.some(request => request.latitude === 42.36)).toBe(false);
      await page.evaluate(() => window.finishLocationCheck());
      await expect(page.locator("#place-name")).toHaveText("Current location");
      await expect.poll(() => requests.some(request => request.latitude === 42.362)).toBe(true);
    }
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("skylens.device-fix.v1")));
    expect(saved).toMatchObject({ latitude: 42.362, longitude: -71.058 });
  });
}

test("location errors show in the place panel without moving the page", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition(_success, failure) { failure({ code: 1 }); },
    } });
  });
  await mockDashboard(page);
  await initialForecast(page);
  const stripTop = async () => (await page.locator("#day-strip").boundingBox()).y;
  const before = await stripTop();
  await openPlace(page);
  await page.getByRole("button", { name: "Use my location" }).click();
  await expect(page.locator("#geo-status")).toHaveText("Location access was denied. Search for a city instead.");
  expect(await stripTop()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(page.locator("#place-panel")).toBeHidden();
  await openPlace(page);
  await expect(page.locator("#geo-status")).toBeHidden();
  await expect(page.getByRole("button", { name: "Use my location" })).toBeEnabled();
});

test("navigation and source links work, with no automated accessibility violations", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skylens" })).toBeFocused();
  await page.getByRole("link", { name: "Skylens" }).click();
  await expect(page).toHaveURL(/#overview$/);
  await expect(page.getByRole("link", { name: "MET Norway" })).toHaveAttribute("href", "https://www.met.no/en");
  const audit = () => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect((await audit()).violations).toEqual([]);
  await metric(page, "Precipitation").click();
  expect((await audit()).violations, "Precipitation").toEqual([]);
  await (await openPlace(page)).fill("London");
  await expect(cityOptions(page)).toHaveCount(2);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations).toEqual([]);
});

test("controls dim while pressed and recover on release", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const opacity = (locator) => locator.evaluate((node) => getComputedStyle(node).opacity);
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const star = page.locator(".star").first();
  const pressed = async (target, dims) => {
    await target.hover();
    expect(await opacity(dims)).toBe("1");
    await page.mouse.down();
    expect(await opacity(dims)).toBe("0.6");
    // Releasing elsewhere cancels the click.
    await page.mouse.move(700, 600);
    await page.mouse.up();
    expect(await opacity(dims)).toBe("1");
  };
  await pressed(settings, settings);
  await openSources(page);
  await pressed(star, star);
  await pressed(page.locator("#source-list .switch").first(), page.locator("#source-list .track").first());
});

test("fits narrow screens and keeps source controls usable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 775 });
  await mockDashboard(page);
  await initialForecast(page);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(await overflow()).toBe(false);
  await expect(page.getByRole("button", { name: "3 sources" })).toBeInViewport();
  const dialog = await openSources(page);
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 0, width: 320, height: 775 });
  await dialog.getByRole("switch", { name: "Compare Open-Meteo" }).uncheck();
  await expectReporting(page, 2);
  await page.getByRole("button", { name: "Favorite MET Norway" }).click();
  await dialog.getByRole("switch", { name: "Compare favorites only" }).check();
  await expectReporting(page, 1);
  await closeSources(page);
  await openSettings(page);
  expect(await overflow()).toBe(false);
});

const THEME_LABELS = { coast: "Clear Coast", snow: "First Snow", golden: "Golden Hour", aurora: "Northern Lights", storm: "Thunderstorm", moon: "Full Moon" };
async function chooseTheme(page, name) {
  const settings = await openSettings(page);
  await settings.getByRole("button", { name, exact: true }).click();
  await expect(settings.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
}

test("the theme follows the system until one is chosen, then remembers it", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await mockDashboard(page);
  await initialForecast(page);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveCSS("background-color", "rgb(8, 18, 34)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await chooseTheme(page, "Northern Lights");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await initialForecast(page);
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "dark" });
  await chooseTheme(page, "Clear Coast");
  await page.reload();
  await initialForecast(page);
  await expect(root).toHaveAttribute("data-theme", "light");
});

test("settings offers six themes and applies each at once", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await mockDashboard(page);
  await initialForecast(page);
  const root = page.locator("html");
  const settings = await openSettings(page);
  const themes = settings.getByRole("group", { name: "Theme" }).getByRole("button");
  await expect(themes).toHaveText(Object.values(THEME_LABELS));
  await expect(settings.locator('.theme[aria-pressed="true"]')).toHaveText("Clear Coast");
  for (const [id, background] of Object.entries({
    snow: "rgb(245, 248, 250)", storm: "rgb(18, 20, 24)", golden: "rgb(255, 248, 241)", moon: "rgb(0, 0, 0)",
  })) {
    await themes.filter({ hasText: THEME_LABELS[id] }).click();
    await expect(root).toHaveAttribute("data-palette", id);
    await expect(root).toHaveCSS("background-color", background);
    await expect(settings).toBeVisible();
  }
  await page.reload();
  await initialForecast(page);
  await expect(root).toHaveAttribute("data-palette", "moon");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#000");
  await chooseTheme(page, "Northern Lights");
  await expect(root).not.toHaveAttribute("data-palette", /.*/);
});

test("only the shown theme's picture loads, and a theme saved from the old set falls back to the default", async ({ page }) => {
  const pictures = [];
  page.on("request", (request) => { if (/theme-\w+\.svg/.test(request.url())) pictures.push(new URL(request.url()).pathname); });
  await page.addInitScript(() => localStorage.setItem("skylens.palette.light", "sand"));
  await page.emulateMedia({ colorScheme: "light" });
  await mockDashboard(page);
  await initialForecast(page);
  await expect(page.locator("html")).not.toHaveAttribute("data-palette", /.*/);
  await openSettings(page);
  await expect(page.locator('.theme[aria-pressed="true"]')).toHaveText("Clear Coast");
  expect([...new Set(pictures)]).toEqual(["/assets/theme-coast.svg"]);
});

test("switching themes cross-fades the whole page, but not on first load or with reduced motion", async ({ page }) => {
  await page.addInitScript(() => {
    window.viewTransitions = 0;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = update => {
      window.viewTransitions++;
      return start(update);
    };
  });
  await page.emulateMedia({ colorScheme: "light" });
  await mockDashboard(page);
  await initialForecast(page);
  const root = page.locator("html");
  const transitions = () => page.evaluate(() => window.viewTransitions);
  expect(await transitions()).toBe(0);

  await chooseTheme(page, "Full Moon");
  await expect(root).toHaveAttribute("data-palette", "moon");
  expect(await transitions()).toBe(1);
  await chooseTheme(page, "First Snow");
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(await transitions()).toBe(2);

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await chooseTheme(page, "Golden Hour");
  await expect(root).toHaveAttribute("data-palette", "golden");
  expect(await transitions()).toBe(2);
});

test("the last of two quick theme choices wins, with one change", async ({ page }) => {
  await page.addInitScript(() => {
    window.changes = 0;
    document.addEventListener("themechange", () => window.changes++);
  });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await mockDashboard(page);
  await initialForecast(page);
  await chooseTheme(page, "Clear Coast");
  await openSettings(page);
  const before = await page.evaluate(() => window.changes);
  await page.evaluate(() => {
    for (const id of ["snow", "coast", "golden", "coast"]) document.querySelector(`[data-theme-id="${id}"]`).click();
  });
  await page.waitForTimeout(500);
  await expect(page.locator('.theme[aria-pressed="true"]')).toHaveText("Clear Coast");
  await expect(page.locator("html")).not.toHaveAttribute("data-palette", /.*/);
  await expect.poll(() => page.evaluate(() => window.changes)).toBe(before + 1);
});

test("the northern lights move only in their theme, on screen, and with motion welcome", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await mockDashboard(page);
  await initialForecast(page);
  const lights = page.locator("#aurora");
  const picture = () => chartPicture(page, "#aurora");
  const moves = async () => {
    const before = await picture();
    await page.waitForTimeout(300);
    return await picture() !== before;
  };
  await expect(lights).toBeVisible();
  await expect.poll(moves).toBe(true);
  await page.evaluate(() => { document.documentElement.dataset.slow = ""; });
  await expect(lights).toBeHidden();
  await expect.poll(moves).toBe(false);
  await page.evaluate(() => { delete document.documentElement.dataset.slow; });
  await expect.poll(moves).toBe(true);
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.evaluate(() => scrollTo(0, 400));
  await expect.poll(moves).toBe(false);
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(moves).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect.poll(moves).toBe(false);
  await expect(lights).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await expect.poll(moves).toBe(true);
  await chooseTheme(page, "Full Moon");
  await expect(lights).toBeHidden();
  expect(await moves()).toBe(false);
  await chooseTheme(page, "Northern Lights");
  await expect(lights).toBeVisible();
  await expect.poll(moves).toBe(true);
  // The switch stops them, also on the next visit, and shows only with this theme.
  const toggle = page.getByRole("switch", { name: "Moving lights" });
  await openSettings(page);
  await toggle.uncheck();
  await expect.poll(moves).toBe(false);
  await page.reload();
  await initialForecast(page);
  await expect(lights).toBeVisible();
  expect(await moves()).toBe(false);
  await openSettings(page);
  await toggle.check();
  await expect.poll(moves).toBe(true);
  await page.getByRole("button", { name: "Thunderstorm" }).click();
  await expect(toggle).toBeHidden();
  await page.getByRole("button", { name: "Northern Lights" }).click();
  await expect(toggle).toBeVisible();
  // Still from the start for someone who asked for that, but not empty.
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.reload();
  await initialForecast(page);
  expect(await moves()).toBe(false);
  expect(await lights.evaluate((canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean))).toBe(true);
});

test("the northern lights are already drawn when their theme starts to cross-fade in", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await mockDashboard(page);
  await initialForecast(page);
  await page.evaluate(() => document.addEventListener("themechange", () => {
    const canvas = document.querySelector("#aurora");
    window.lightsDrawn = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
  }));
  await chooseTheme(page, "Full Moon");
  await expect.poll(() => page.evaluate(() => window.lightsDrawn)).toBe(false);
  await chooseTheme(page, "Northern Lights");
  await expect.poll(() => page.evaluate(() => window.lightsDrawn)).toBe(true);
});

// Axe can't judge words over a picture, so this compares them with the pixels behind them.
test("header words stay readable over every theme's picture", async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await mockDashboard(page);
  await initialForecast(page);
  for (const theme of Object.values(THEME_LABELS)) {
    await chooseTheme(page, theme);
    const inks = await page.evaluate(() => {
      const lines = { "now-condition": "Partly cloudy", "now-note": "Saved 25 min ago, updating…" };
      return Object.fromEntries(Object.entries(lines).map(([id, text]) => {
        const line = document.getElementById(id);
        line.textContent = text;
        line.style.color = "transparent";
        return [id, getComputedStyle(line).getPropertyValue(id === "now-note" ? "--band-soft" : "--band-ink")];
      }));
    });
    for (const width of [320, 390, 561, 700, 1000, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction((wide) => innerWidth === wide && new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))), width);
      for (const id of ["now-condition", "now-note"]) {
        const box = await page.evaluate((target) => {
          const range = document.createRange();
          range.selectNodeContents(document.getElementById(target));
          const { x, y, width, height } = range.getBoundingClientRect();
          return { x, y, width, height };
        }, id);
        const picture = (await page.screenshot({ clip: box })).toString("base64");
        const contrast = await page.evaluate(async ([data, color]) => {
          const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))]));
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const ink = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
          context.drawImage(image, 0, 0);
          const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
          const light = (rgb) => rgb.map((part) => part / 255).map((part) => part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4)
            .reduce((sum, part, index) => sum + part * [.2126, .7152, .0722][index], 0);
          const words = light(ink);
          let worst = 21;
          for (let at = 0; at < pixels.length; at += 4) {
            const behind = light([...pixels.subarray(at, at + 3)]);
            worst = Math.min(worst, (Math.max(words, behind) + .05) / (Math.min(words, behind) + .05));
          }
          return worst;
        }, [picture, inks[id]]);
        expect.soft(contrast, `${theme}, ${width}px, ${id}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { for (const id of ["now-condition", "now-note"]) document.getElementById(id).style.color = ""; });
  }
});

test("panels work from the keyboard, close one another, and close on an outside click", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const button = page.getByRole("button", { name: "Settings", exact: true });
  const settings = page.locator("#settings-panel");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(settings).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await page.locator("#place-button").click();
  await expect(settings).toBeHidden();
  await expect(placeSearch(page)).toBeFocused();
  await page.locator("#comparison").click({ position: { x: 5, y: 5 } });
  await expect(page.locator("#place-panel")).toBeHidden();
});

test("every theme passes accessibility checks", async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ colorScheme: "light" });
  await mockDashboard(page);
  await initialForecast(page);
  for (const theme of Object.values(THEME_LABELS)) {
    const audit = async (what) => {
      await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(({ effect }) => effect.getTiming().iterations !== Infinity).map((animation) => animation.finished)));
      const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(result.violations, `${theme}, ${what}`).toEqual([]);
    };
    await chooseTheme(page, theme);
    // A broken picture shows nothing and reports no error, so try to open it.
    await page.evaluate(() => {
      const picture = new Image();
      picture.src = getComputedStyle(document.querySelector(".sky"), "::after").backgroundImage.slice(5, -2);
      return picture.decode();
    });
    await openSettings(page);
    await audit("settings");
    await page.keyboard.press("Escape");
    await metric(page, "Precipitation").click();
    await audit("precipitation");
    await metric(page, "Temp").click();
    await openSources(page);
    await audit("sources");
    await closeSources(page);
  }
});

test("themes work when local storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new Error("Storage blocked"); };
    Storage.prototype.setItem = () => { throw new Error("Storage blocked"); };
  });
  await page.emulateMedia({ colorScheme: "light" });
  await mockDashboard(page);
  await initialForecast(page);
  await chooseTheme(page, "Northern Lights");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

for (const revoked of ["before reload", "while open"]) {
  test(`device permission revoked ${revoked} clears coordinates and stops using them`, async ({ page }) => {
    await page.addInitScript(({ revoked, timestamp }) => {
      const permission = Object.assign(new EventTarget(), { state: revoked ? "denied" : "granted" });
      Object.defineProperty(navigator, "permissions", { value: { query: async () => permission } });
      window.revoke = () => {
        permission.state = "denied";
        permission.dispatchEvent(new Event("change"));
      };
      const location = { name: "Current location", country: "", countryCode: "", region: "",
        latitude: 42.36, longitude: -71.06, timezone: "America/New_York" };
      localStorage.setItem("skylens.preferences.v1", JSON.stringify({ location, unit: "C" }));
      localStorage.setItem("skylens.device-fix.v1", JSON.stringify({ ...location, timestamp }));
      localStorage.setItem("skylens.forecasts.v1", JSON.stringify({ location, sources: [] }));
    }, { revoked: revoked === "before reload", timestamp: START - 60_000 });
    const requests = await mockDashboard(page);
    await initialForecast(page);
    if (revoked === "while open") {
      await expect(page.locator("#place-name")).toHaveText("Device location");
      requests.length = 0;
      await page.evaluate(() => window.revoke());
    }
    await expect(page.locator("#place-name")).toHaveText("San Francisco");
    await initialForecast(page);
    expect(requests.some(({ latitude }) => latitude === 42.36)).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem("skylens.device-fix.v1"))).toBeNull();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("42.36");
    await expect(page.locator('[data-unit="C"]')).toHaveAttribute("aria-pressed", "true");
  });
}

for (const changeFirst of [true, false]) {
  test(`location denial survives a permission event ${changeFirst ? "before" : "after"} the error`, async ({ page }) => {
    await page.addInitScript(({ changeFirst, timestamp }) => {
      localStorage.setItem("skylens.device-fix.v1", JSON.stringify({ latitude: 42.36, longitude: -71.06, timestamp }));
      const permission = Object.assign(new EventTarget(), { state: "prompt" });
      Object.defineProperty(navigator, "permissions", { value: { query: async () => permission } });
      Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition(_success, fail) {
        permission.state = "denied";
        if (changeFirst) permission.dispatchEvent(new Event("change"));
        fail({ code: 1 });
        if (!changeFirst) permission.dispatchEvent(new Event("change"));
      } } });
    }, { changeFirst, timestamp: START });
    await mockDashboard(page);
    await initialForecast(page);
    await openPlace(page);
    await page.locator("#detect-location").click();
    await expect(page.locator("#geo-status")).toHaveText("Location access was denied. Search for a city instead.");
    await expect(page.locator("#detect-location")).toBeEnabled();
  });
}

test("typing a city supersedes detection before a result is selected", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition(success) {
      window.finish = () => success({ coords: { latitude: 42.36, longitude: -71.06 }, timestamp: Date.now() });
    } } });
  });
  const requests = await mockDashboard(page);
  const input = await openPlace(page);
  await page.locator("#detect-location").click();
  await input.fill("London");
  await expect(cityOptions(page)).toHaveCount(2);
  await page.evaluate(() => window.finish());
  await expect(input).toHaveValue("London");
  await expect(cityOptions(page).first()).toBeVisible();
  expect(requests.some(({ latitude }) => latitude === 42.36)).toBe(false);
});

test("a failed manual refresh retries the network even with a warm cache", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let calls = 0;
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "open-meteo" || ++calls === 1) return false;
    await route.fulfill({ status: 503, json: {}, headers: { "Access-Control-Allow-Origin": "*" } });
    return true;
  } });
  await initialForecast(page);
  await page.locator("#refresh").click();
  const row = readingRow(page, "open-meteo");
  await expect(row).toHaveAttribute("data-status", "stale");
  await page.clock.fastForward(3_000);
  await expect.poll(() => calls).toBe(3);
  await expect(row).toHaveAttribute("data-status", "stale");
});

test("switching off mid-retry allows an immediate reload on re-enable", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let calls = 0;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    calls++;
    if (calls === 2) await held;
    if (calls > 1) return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  } });
  try {
    const row = readingRow(page, "met-norway");
    await expect(row).toHaveAttribute("data-status", "unavailable");
    await page.clock.fastForward(3_000);
    await expect.poll(() => calls).toBe(2);
    await toggleSource(page, "MET Norway", false);
    release();
    await toggleSource(page, "MET Norway", true);
    await expect(row).toHaveAttribute("data-status", "ok");
    expect(calls).toBe(3);
  } finally {
    release();
  }
});

test("waking with expired forecasts shows loading until the providers answer", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let sleeping = false;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (!sleeping) return false;
    await held;
    if (source === "open-meteo") return false;
    await route.fulfill({ json: { ...fixture(source), retrievedAt: START + 7 * HOUR } });
    return true;
  } });
  try {
    await initialForecast(page);
    sleeping = true;
    await page.clock.fastForward(7 * HOUR);
    await expect(page.locator("#now-condition")).toHaveText("Loading forecast");
    await expect(page.locator("#empty")).toBeHidden();
    release();
    await initialForecast(page);
  } finally {
    release();
  }
});

test("hidden hours and a due retry coalesce on return without moving a chosen hour", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let fail = true;
  const requests = await mockDashboard(page, { fixedTime: false, forecast: async (route, source) => {
    if (!fail || source !== "open-meteo") return false;
    await route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": "*" } });
    return true;
  } });
  await expectReporting(page, 2);
  await expect(readingRow(page, "open-meteo")).toHaveAttribute("data-status", "unavailable");
  await page.locator("#hour-on").click();
  const selected = await page.locator("#hour").textContent();
  const hide = (hidden) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await hide(true);
  fail = false;
  await page.clock.fastForward(10_000);
  await page.clock.fastForward(3 * HOUR);
  expect(requests).toHaveLength(3);
  await hide(false);
  await initialForecast(page);
  await expect(page.locator("#refresh")).toHaveAttribute("aria-busy", "false");
  expect(requests).toHaveLength(6);
  await expect(page.locator("#hour")).toHaveText(selected);
});

test("metric changes leave the calendar and closed picker alone and scrubbing skips equal readings", async ({ page }) => {
  await mockDashboard(page);
  await initialForecast(page);
  const changes = await page.evaluate(() => {
    const observe = (selector) => {
      const observer = new MutationObserver(() => {});
      observer.observe(document.querySelector(selector), { subtree: true, attributes: true, childList: true });
      return () => observer.takeRecords().length;
    };
    const days = observe("#day-strip");
    const picker = observe("#sources");
    const wind = document.querySelector('[data-metric="wind"]');
    wind.click();
    const dashboard = observe("#main");
    wind.click();
    const repeat = dashboard();
    const rows = observe("#detail-rows");
    document.querySelector("#hour-on").click();
    return { days: days(), picker: picker(), repeat, rows: rows() };
  });
  expect(changes).toEqual({ days: 0, picker: 0, repeat: 0, rows: 0 });
});

test("only the changed precipitation lane is replaced on refresh", async ({ page }) => {
  let change = false;
  await mockDashboard(page, { forecast: async (route, source) => {
    if (!change || source !== "open-meteo") return false;
    const data = openMeteoFixture(fixture(source));
    data.hourly.weather_code[1] = 61;
    await route.fulfill({ json: data, headers: { "Access-Control-Allow-Origin": "*" } });
    return true;
  } });
  await initialForecast(page);
  await metric(page, "Precipitation").click();
  const lanes = page.locator(".lane");
  await expect(lanes).toHaveCount(3);
  await lanes.evaluateAll((nodes) => { window.originalLanes = nodes; });
  for (change of [false, true]) {
    await page.locator("#refresh").click();
    await expect(page.locator("#refresh")).toHaveAttribute("aria-busy", "false");
    expect(await lanes.evaluateAll((nodes) => nodes.filter((node) =>
      !window.originalLanes.includes(node)).map((node) => node.dataset.source))).toEqual(change ? ["open-meteo"] : []);
  }
});

test("an open tab refreshes hourly and retires expired data during an outage", async ({ page }) => {
  await page.clock.install({ time: START + 15_000 });
  let down = false;
  const requests = await mockDashboard(page, { fixedTime: false, forecast: async (route) => {
    if (down) await route.fulfill({ status: 503, json: {} });
    return down;
  } });
  await initialForecast(page);
  down = true;
  await page.clock.fastForward(HOUR);
  await expect(page.locator('#detail-rows [data-status="stale"]')).toHaveCount(3);
  expect(requests.length).toBeGreaterThanOrEqual(6);
  await page.clock.fastForward(6 * HOUR);
  await expect(page.locator('#detail-rows [data-status="unavailable"]')).toHaveCount(3);
  await expect(page.locator("#now-temperature")).toBeEmpty();
});

for (const manual of [false, true]) {
  test(`late current-hour data respects ${manual ? "a manual selection" : "the automatic selection"}`, async ({ page }) => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await mockDashboard(page, { forecast: async (route, source) => {
      if (source !== "met-norway") {
        await held;
        return false;
      }
      const data = fixture(source);
      data.rows.shift();
      await route.fulfill({ json: data });
      return true;
    } });
    try {
      await expect(page.locator("#hour")).toContainText("10 AM PST");
      if (manual) await page.locator("#hour-on").click();
      release();
      await initialForecast(page);
      await expect(page.locator("#hour")).toContainText(manual ? "11 AM PST" : "9 AM PST");
    } finally {
      release();
    }
  });
}

test("fractional-offset midnight updates Today and narrow precipitation labels stay separate", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.clock.install({ time: START + HOUR + 15_000 });
  await page.addInitScript(() => localStorage.setItem("skylens.preferences.v1", JSON.stringify({
    location: { name: "Delhi", country: "India", countryCode: "IN", region: "", timezone: "Asia/Kolkata", latitude: 28.65, longitude: 77.2 },
  })));
  await mockDashboard(page, { fixedTime: false });
  await expectReporting(page, 2);
  const first = page.locator("#days .day").first();
  await expect(first).toHaveAttribute("data-day", "2026-11-22");
  await page.clock.fastForward(35 * 60_000);
  await expect(first).toHaveAttribute("data-day", "2026-11-23");
  await metric(page, "Precipitation").click();
  const bounds = await page.locator("#strip-hours span:visible").evaluateAll(labels => labels.map(label => label.getBoundingClientRect()));
  expect(bounds.length).toBeGreaterThan(1);
  for (let i = 1; i < bounds.length; i++) expect(bounds[i].left).toBeGreaterThan(bounds[i - 1].right);
});

test("a ten-day forecast offers desktop navigation only when it overflows", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    const data = fixture(source);
    data.rows = Array.from({ length: 225 }, (_, i) => ({ ...data.rows[0], t: START + i * HOUR }));
    await route.fulfill({ json: data });
    return true;
  } });
  await initialForecast(page);
  await expect(page.locator("#days .day")).toHaveCount(10);
  await page.locator("#days-on").click();
  await expect(page.locator("#days-on")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("#days .day").last()).toBeInViewport({ ratio: .99 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("#days-on")).toBeHidden();
});

test("six-hour outlooks are marked separately from hourly precipitation", async ({ page }) => {
  await mockDashboard(page, { forecast: async (route, source) => {
    if (source !== "met-norway") return false;
    const data = fixture(source);
    data.rows = [{ ...data.rows[0], condition: "snow", conditionHours: 6 }];
    await route.fulfill({ json: data });
    return true;
  } });
  await initialForecast(page);
  await expect(page.locator("#now dt").first()).toHaveText("Precip.");
  await expect(page.locator("thead th").nth(3)).toContainText("Precip.");
  await expect(readingRow(page, "met-norway").locator(".sky-period")).toBeVisible();
  await metric(page, "Precipitation").click();
  const strip = page.locator('.lane[data-source="met-norway"] .strip');
  await expect(strip).toHaveAttribute("aria-label", "6-hour outlook: Snow, 9 AM to 3 PM");
  await expect(page.locator("#verdict-title")).toHaveText("Dry");
});
