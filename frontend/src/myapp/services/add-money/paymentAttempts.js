// One saved idempotency key per checkout attempt, scoped to the customer.
// Never overwrite another order when recovering an uncertain payment.

function parseAttempt(raw) {
  try {
    const value = JSON.parse(raw || "null");
    return value && typeof value.key === "string" && value.key ? value : null;
  } catch {
    // Ignore malformed legacy data, not storage access failures.
    return null;
  }
}

function savedAttemptKey(ownerKey, attemptKey) {
  return ownerKey + ":saved:" + attemptKey;
}

export function readAttempts(key, storage) {
  if (!key) return [];
  storage ??= localStorage;
  const attempts = new Map();

  function add(raw) {
    const attempt = parseAttempt(raw);
    if (attempt) attempts.set(attempt.key, attempt);
  }

  add(storage.getItem(key));
  for (let index = 0; index < storage.length; index++) {
    const name = storage.key(index);
    if (name?.startsWith(key + ":saved:")) {
      add(storage.getItem(name));
    }
  }

  return [...attempts.values()].sort(
    (a, b) => (b.savedAt || 0) - (a.savedAt || 0),
  );
}

export function readAttempt(key, reference = null, storage) {
  const attempts = readAttempts(key, storage);
  if (reference) {
    return attempts.find((item) => item.requestId === reference) ?? null;
  }

  return attempts.find((item) => !item.requestId) ?? attempts[0] ?? null;
}

export function rememberAttempt(key, next, target, storage) {
  if (!key) throw new Error("Customer unavailable");
  storage ??= localStorage;

  if (next) {
    storage.setItem(
      savedAttemptKey(key, next.key),
      JSON.stringify({ ...next, savedAt: Date.now() }),
    );
  } else if (target) {
    storage.removeItem(savedAttemptKey(key, target.key));
  }

  // Remove the legacy pointer only if it describes this same attempt.
  const legacy = parseAttempt(storage.getItem(key));
  if (legacy?.key && legacy.key === (next || target)?.key) {
    storage.removeItem(key);
  }
}
