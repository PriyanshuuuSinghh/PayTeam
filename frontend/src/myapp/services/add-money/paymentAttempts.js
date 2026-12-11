// PayTeam independent checkout recovery: do not overwrite a prior order's idempotency key.
export function readAttempts(key) {
  if (!key) return [];
  const attempts = new Map();
  const add = raw => {
    try { const value = JSON.parse(raw || "null"); if (value && typeof value.key === "string" && value.key) attempts.set(value.key, value); } catch { /* ignore malformed legacy record */ }
  };
  add(localStorage.getItem(key));
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (name?.startsWith(key + ":saved:")) add(localStorage.getItem(name));
  }
  return [...attempts.values()].sort((a,b) => (b.savedAt || 0) - (a.savedAt || 0));
}
export function readAttempt(key, reference = null) {
  const attempts = readAttempts(key);
  return reference ? attempts.find(item => item.requestId === reference) ?? null : attempts.find(item => !item.requestId) ?? attempts[0] ?? null;
}
export function rememberAttempt(key, next, target) {
  if (!key) throw new Error("Customer unavailable");
  if (next) localStorage.setItem(key + ":saved:" + next.key, JSON.stringify({ ...next, savedAt: Date.now() }));
  else if (target) localStorage.removeItem(key + ":saved:" + target.key);
  // Migrate/remove the legacy pointer only for the same attempt; unrelated attempts remain recoverable.
  let legacy;
  try { legacy = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* malformed legacy record */ }
  if (legacy?.key && legacy.key === (next || target)?.key) localStorage.removeItem(key);
}
