// Bounded, memory-only read snapshots. An invalidation makes earlier requests
// ineligible to populate the cache, even if their network response arrives late.
export function createReadCache({ now = Date.now, limit = 48 } = {}) {
  let generation = 0;
  const entries = new Map();
  const pending = new Map();

  function invalidate() {
    generation++;
    entries.clear();
    pending.clear();
  }

  function peek(key, maxAge) {
    const entry = entries.get(key);
    if (!entry || now() - entry.updatedAt >= maxAge) return undefined;
    return entry;
  }

  function save(key, data, updatedAt, version) {
    if (version !== generation || data === undefined) return;
    entries.delete(key);
    entries.set(key, { data, updatedAt });
    while (entries.size > limit) entries.delete(entries.keys().next().value);
  }

  // Separate subscriber signals prevent one unmount from canceling another
  // page's request. The last subscriber cancels the underlying network work.
  function read(key, load, signal, { share = true } = {}) {
    if (signal.aborted) return Promise.reject(signal.reason);
    const version = generation;
    let request = share ? pending.get(key) : undefined;
    if (!request) {
      const controller = new AbortController();
      request = { controller, count: 0, done: false };
      const current = request;
      if (share) pending.set(key, current);
      current.promise = Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return load(controller.signal);
      }).then(data => {
        if (!controller.signal.aborted) save(key, data, now(), version);
        return data;
      }).catch(error => {
        if (!controller.signal.aborted && version === generation) entries.delete(key);
        throw error;
      }).finally(() => {
        current.done = true;
        if (pending.get(key) === current) pending.delete(key);
      });
    }
    const current = request;
    current.count++;
    return new Promise((resolve, reject) => {
      const release = () => {
        signal.removeEventListener("abort", abort);
        current.count--;
        if (!current.count && !current.done) {
          if (pending.get(key) === current) pending.delete(key);
          current.controller.abort();
        }
      };
      const abort = () => {
        release();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      current.promise.then(data => {
        if (signal.aborted) return;
        release();
        resolve(data);
      }, error => {
        if (signal.aborted) return;
        release();
        reject(error);
      });
    });
  }

  return { peek, save, read, invalidate, version: () => generation,
    remove: key => entries.delete(key) };
}

export const sharedReadCache = createReadCache();
