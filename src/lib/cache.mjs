const store = new Map();
const MAX_ENTRIES = 400;

/**
 * Small in-memory promise cache with TTL.
 * Concurrent calls for the same key share one upstream request.
 */
export function memo(key, ttlMs, producer) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expiresAt > now) return hit.promise;

  const entry = { expiresAt: now + ttlMs, promise: null };
  entry.promise = Promise.resolve()
    .then(producer)
    .catch((err) => {
      if (store.get(key) === entry) store.delete(key);
      throw err;
    });
  store.set(key, entry);

  if (store.size > MAX_ENTRIES) {
    for (const [k, v] of store) {
      if (v.expiresAt <= now) store.delete(k);
    }
    while (store.size > MAX_ENTRIES) {
      store.delete(store.keys().next().value);
    }
  }
  return entry.promise;
}

export function cacheDeletePrefix(prefix) {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

export function cacheSize() {
  return store.size;
}
