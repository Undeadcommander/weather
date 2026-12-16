export function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(list);

  // Fallback for browsers without AbortSignal.any (Safari < 17.4, Chrome < 116).
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
  }
  const listeners = list.map((signal) => {
    const onAbort = () => {
      for (const [s, fn] of listeners) s.removeEventListener("abort", fn);
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    return [signal, onAbort];
  });
  return controller.signal;
}

export function createConcurrencyLimiter(limit) {
  let active = 0;
  const queue = [];

  function drain() {
    while (active < limit && queue.length) {
      const next = queue.shift();
      next();
    }
  }

  return function schedule(task, { signal, priority = false } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const run = () => {
      active++;
      return Promise.resolve().then(task).finally(() => {
        active--;
        drain();
      });
    };
    if (active < limit) return run();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        reject(signal.reason);
      };
      const entry = () => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) {
          reject(signal.reason);
          drain();
          return;
        }
        run().then(resolve, reject);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (priority) queue.unshift(entry);
      else queue.push(entry);
    });
  };
}

export function createRequestCache({ capacity = 64 } = {}) {
  const entries = new Map();
  const inFlight = new Map();

  return function get(key, load, { signal, fresh = false } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);

    if (!fresh) {
      const entry = entries.get(key);
      if (entry) {
        if (entry.expiresAt > Date.now()) {
          entries.delete(key);
          entries.set(key, entry);
          return Promise.resolve(entry.value);
        }
        entries.delete(key);
      }
    }

    // A fresh request never joins one already running: that one may predate whatever made the caller
    // ask for fresh data.
    let job = fresh ? undefined : inFlight.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { promise: null, controller, waiters: 0, settled: false };
      job.promise = Promise.resolve()
        .then(() => load(controller.signal))
        .then(({ value, expiresAt }) => {
          // Only the current request for this key may cache; a superseded or abandoned one must not
          // overwrite newer data.
          if (expiresAt > Date.now() && inFlight.get(key) === job) {
            entries.delete(key);
            entries.set(key, { value, expiresAt });
            if (entries.size > capacity) entries.delete(entries.keys().next().value);
          }
          return value;
        })
        .finally(() => {
          job.settled = true;
          if (inFlight.get(key) === job) inFlight.delete(key);
        });
      // Prevent unhandled rejection when all callers abort and abandon the job.
      job.promise.catch(() => {});
      inFlight.set(key, job);
    }

    job.waiters++;
    if (!signal) return job.promise;

    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        job.waiters--;
        if (job.waiters === 0 && !job.settled) {
          if (inFlight.get(key) === job) inFlight.delete(key);
          job.controller.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      job.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };
}
