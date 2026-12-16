import api from "../../../api/axios";

export async function readSecurityLogs(mode, params, signal) {
  const endpoint = mode === "admin" ? "/admin/activity-logs" : "/admin/login-logs";
  const { data } = await api.get(endpoint, { params, signal });
  const result = data?.data;
  if (!Array.isArray(result?.rows) || !["total", "successful", "failed", "suspicious"].every(key =>
    Number.isSafeInteger(result.stats?.[key]) && result.stats[key] >= 0)) throw new Error("Invalid security logs response");
  return result;
}

export async function readSecurityLogHealth(signal) {
  const { data } = await api.get("/admin/security-logs/health", { signal });
  const health = data?.data;
  const counters = ["saved", "failed", "timedOut", "saturated", "metadataUnavailable", "inFlight", "queued"];
  if (!health?.monitor || !["available", "unavailable", "unknown"].includes(health.storage) ||
      typeof health.retention?.status !== "string" ||
      !counters.every(key => Number.isSafeInteger(health.monitor[key]) && health.monitor[key] >= 0)) {
    throw new Error("Invalid audit health response");
  }
  return health;
}
