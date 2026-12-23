import { readJson, reading, validRows } from "./forecast.js";
import { anySignal, createConcurrencyLimiter, createRequestCache } from "./request-cache.js";
import { HOUR } from "./weather.js";

export const OPEN_METEO_ORIGIN = "https://api.open-meteo.com";
const forecasts = createRequestCache({ capacity: 64 });
const limitOpenMeteo = createConcurrencyLimiter(6);
const FORECAST_TTL = 5 * 60_000;
const REQUEST_TIMEOUT = 10_000;
// Budget for one request, plus a possible 429 retry, counted from when it gets a slot.
const RUN_DEADLINE = 20_000;
// Separate cap on time spent waiting for a slot, so a slow wave cannot starve later ones of
// their run budget but a hung Open-Meteo still cannot hold the queue indefinitely.
const QUEUE_WAIT = 45_000;

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function rateLimitDelay(retryAfter) {
  if (!retryAfter) return 750 + Math.random() * 500;
  const seconds = Number(retryAfter);
  return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now());
}

// Open-Meteo says how long an hourly or daily limit still lasts. Asking again before then can't help.
function limitError(response) {
  const error = new Error("Open-Meteo limit reached");
  const delay = rateLimitDelay(response.headers.get("Retry-After"));
  if (delay > 2000 && delay < 25 * HOUR) {
    error.retryAt = Date.now() + delay;
    error.daily = response.headers.get("X-RateLimit-Window") === "86400";
  }
  return error;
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
      // The run budget starts at dispatch, so time spent queued for a slot never eats into it.
      const deadlineAt = performance.now() + RUN_DEADLINE;
      const runSignal = anySignal([shared, AbortSignal.timeout(RUN_DEADLINE)]);
      function request() {
        const remaining = deadlineAt - performance.now();
        if (remaining <= 0) throw new DOMException("Open-Meteo deadline exceeded", "TimeoutError");
        const timeout = AbortSignal.timeout(Math.min(REQUEST_TIMEOUT, remaining));
        return fetch(url, {
          signal: anySignal([runSignal, timeout]),
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "manual",
        });
      }
      let response = await request();
      if (response.status === 429) {
        const delay = rateLimitDelay(response.headers.get("Retry-After"));
        if (delay <= 2000 && deadlineAt - performance.now() - delay >= 2500) {
          await response.body?.cancel();
          await sleepAbortable(delay, runSignal);
          response = await request();
        }
      }
      if (response.status === 400 && source.model && await outsideDomain(response)) {
        // Regional models answer with an error for places beyond their domain.
        return {
          value: { source: source.id, status: "unsupported", rows: [], retrievedAt: Date.now(), stale: false },
          expiresAt: Date.now() + FORECAST_TTL,
        };
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw response.status === 429 ? limitError(response) : new Error("Open-Meteo forecast unavailable");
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
