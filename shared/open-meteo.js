import { readJson, reading, validRows } from "./forecast.js";
import { anySignal, createConcurrencyLimiter, createRequestCache } from "./request-cache.js";
import { HOUR } from "./weather.js";

export const OPEN_METEO_ORIGIN = "https://api.open-meteo.com";
const forecasts = createRequestCache({ capacity: 64 });
const limitOpenMeteo = createConcurrencyLimiter(6);
const FORECAST_TTL = 5 * 60_000;
const REQUEST_TIMEOUT = 10_000;
const QUEUE_WAIT = 45_000;

// The quota is shared across models. Only the dashboard schedules retries. Once the
// wait ends, let one request test the quota before releasing the rest of the queue.
let cooldown;
let probe;

export function allowOpenMeteoProbe() {
  if (cooldown) cooldown.until = 0;
}

function recordLimit(response) {
  const error = new Error("Open-Meteo limit reached");
  error.rateLimited = true;
  const header = response.headers.get("Retry-After");
  const now = Date.now();
  const delay = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - now;
  if (delay > 2000 && delay < 25 * HOUR) {
    error.retryAt = now + delay;
    error.daily = response.headers.get("X-RateLimit-Window") === "86400";
  }
  // Ends before the dashboard's first retry (2 s). Late answers from the same burst don't extend it,
  // or that retry would be turned away without asking.
  const until = error.retryAt ?? now + 1500;
  if (!cooldown || cooldown.until <= now || error.retryAt && until >= cooldown.until) cooldown = { until, error };
  return cooldown.error;
}

async function request(url, signal) {
  while (probe) await probe;
  signal.throwIfAborted();
  if (cooldown?.until > Date.now()) throw cooldown.error;
  const checking = cooldown;
  let release;
  if (checking) probe = new Promise((resolve) => { release = resolve; });
  try {
    const response = await fetch(url, {
      signal: anySignal([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "manual",
    });
    if (response.status === 429) {
      const error = recordLimit(response);
      await response.body?.cancel();
      throw error;
    }
    if (checking === cooldown) cooldown = undefined;
    return response;
  } catch (error) {
    // Any other failure says nothing about the quota. Don't make the queue time out one by one.
    if (checking === cooldown && !error?.rateLimited && !signal.aborted) cooldown = undefined;
    throw error;
  } finally {
    if (checking) {
      probe = undefined;
      release();
    }
  }
}

async function outsideDomain(response) {
  try {
    return (await readJson(response))?.reason === "No data is available for this location";
  } catch {
    return false;
  }
}

function wmoCondition(code) {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partlyCloudy";
  if (code === 3) return "cloudy";
  if ([45, 48].includes(code)) return "fog";
  if ([51, 53, 55].includes(code)) return "drizzle";
  if ([56, 57, 66, 67].includes(code)) return "freezingRain";
  if ([61, 63, 65, 80, 81, 82].includes(code)) return "rain";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if (code === 95) return "thunder";
  // Thunderstorms with hail; models outside Central Europe report them as plain thunderstorms.
  if (code === 96 || code === 99) return "hail";
  return null;
}

export function normalizeOpenMeteo(data) {
  const hourly = data?.hourly;
  if (!Array.isArray(hourly?.time)) return [];
  // Precipitation probability, snowfall and the weather code cover the hour ending at each
  // timestamp, so each row takes them from the next timestamp: the hour that begins at its time.
  return hourly.time.map((time, i) => {
    const next = hourly.time[i + 1] === time + HOUR / 1000 ? i + 1 : null;
    return reading(Number.isInteger(time) ? time * 1000 : NaN, {
      temp: hourly.temperature_2m?.[i],
      rain: next === null ? null : hourly.precipitation_probability?.[next],
      snowfall: next === null ? null : hourly.snowfall?.[next],
      wind: hourly.wind_speed_10m?.[i],
      humidity: hourly.relative_humidity_2m?.[i],
      condition: next === null ? null : wmoCondition(hourly.weather_code?.[next]),
      night: hourly.is_day?.[i] === 0,
    });
  });
}

export async function fetchOpenMeteo({ latitude, longitude }, signal, source = { id: "open-meteo" }, { fresh = false } = {}) {
  const url = new URL("/v1/forecast", OPEN_METEO_ORIGIN);
  url.search = new URLSearchParams({
    latitude, longitude, timezone: "GMT", timeformat: "unixtime", forecast_days: "16", past_days: "1",
    ...(source.model && { models: source.model }),
    temperature_unit: "celsius", wind_speed_unit: "kmh",
    hourly: "temperature_2m,precipitation_probability,snowfall,wind_speed_10m,relative_humidity_2m,weather_code,is_day",
  });
  return forecasts(`${source.id}|${url.href}`, (shared) => {
    const queuedSignal = anySignal([shared, AbortSignal.timeout(QUEUE_WAIT)]);
    return limitOpenMeteo(async () => {
      const response = await request(url, shared);
      if (response.status === 400 && source.model && await outsideDomain(response)) {
        // Regional models answer with an error for places beyond their domain.
        return {
          value: { source: source.id, status: "unsupported", rows: [], retrievedAt: Date.now(), stale: false },
          expiresAt: Date.now() + FORECAST_TTL,
        };
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Open-Meteo forecast unavailable");
      }
      const data = await readJson(response);
      const retrievedAt = Date.now();
      const rows = validRows(normalizeOpenMeteo(data), retrievedAt);
      if (!rows.length) throw new Error("Open-Meteo forecast contains no usable hours");
      return {
        value: { source: source.id, status: "ok", rows, retrievedAt, stale: false },
        expiresAt: Date.now() + FORECAST_TTL,
      };
    }, { signal: queuedSignal, priority: !source.model });
  }, { signal, fresh });
}
