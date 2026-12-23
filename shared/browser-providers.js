import { findLocations, getForecast } from "../server/providers.js";
import { anySignal, createRequestCache } from "./request-cache.js";

const forecasts = createRequestCache({ capacity: 64 });
const hourlyUrls = new Map();
const locations = createRequestCache({ capacity: 50 });
// On 2G, connecting to a provider alone can take 4 seconds.
const REQUEST_TIMEOUT = 10_000;

function browserFetcher(signal) {
  return (url, options) => fetch(url, {
    signal: anySignal([signal, options?.signal]),
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "strict-origin",
  });
}

// Cached until the provider's own expiry, even on an explicit refresh (MET Norway's terms require it).
export async function fetchBrowserForecast(source, { latitude, longitude }, signal) {
  if (!["met-norway", "nws"].includes(source)) throw new RangeError("Unknown forecast source");
  const point = { latitude: latitude.toFixed(4), longitude: longitude.toFixed(4) };
  const key = `${source}:${point.latitude}:${point.longitude}`;
  return forecasts(key, async (shared) => {
    const now = Date.now();
    const result = await getForecast(source, point, { fetcher: browserFetcher(shared), now, hourlyUrls, timeout: REQUEST_TIMEOUT });
    return {
      value: { source, status: result.status, rows: result.rows, retrievedAt: now, stale: false },
      expiresAt: result.expiresAt,
    };
  }, { signal });
}

export function findBrowserLocations(query, signal, { fresh = false } = {}) {
  return locations(query.trim().replace(/\s+/g, " ").toLowerCase(), async (shared) => ({
    value: await findLocations(query, { fetcher: browserFetcher(shared), timeout: REQUEST_TIMEOUT }),
    expiresAt: Date.now() + 60 * 60_000,
  }), { signal, fresh });
}
