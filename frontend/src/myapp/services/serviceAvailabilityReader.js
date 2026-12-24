const keys = ["addMoney", "payout", "bbps"];
const noFlags = Object.freeze({});
const noOptions = Object.freeze([]);
const validAmount = value => typeof value === "string" && /^\d{1,10}\.\d{2}$/.test(value);

function mapAddMoneyOptions(data, available) {
  if (!available || !Array.isArray(data)) return noOptions;
  return data.flatMap(offer => {
    if (typeof offer?.gatewayCode !== "string" || typeof offer.name !== "string" || !Array.isArray(offer.modes)) return [];
    const modes = offer.modes.filter(mode => ["INSTANT", "T_PLUS_1"].includes(mode?.settlementType) &&
      validAmount(mode.minimum) && validAmount(mode.maximum) &&
      BigInt(mode.minimum.replace(".", "")) <= BigInt(mode.maximum.replace(".", "")));
    return modes.length ? [{ gatewayCode: offer.gatewayCode, name: offer.name, modes: modes.map(({ settlementType, minimum, maximum }) => ({ settlementType, minimum, maximum })) }] : [];
  });
}
export const idleAvailability = Object.freeze({ flags: noFlags, serviceStates: noFlags, addMoneyOptions: noOptions, status: "idle", fetching: false });

export function mapServiceAvailability(data) {
  if (!data || !keys.every(key => typeof data[key] === "boolean"))
    throw new Error("Invalid service availability response");
  const flags = Object.freeze(Object.fromEntries(keys.map(key => [key, data[key]])));
  const serviceStates = Object.freeze(Object.fromEntries(keys.map(key => [
    key, flags[key] ? "available" : data.serviceStates?.[key] === "error" ? "error" : "unavailable",
  ])));
  return { flags, serviceStates, addMoneyOptions: mapAddMoneyOptions(data.addMoneyOptions, flags.addMoney) };
}

// One in-memory reader per approved workspace session. Subscribers share reads,
// including during route transitions, without retaining data across sessions.
export function createServiceAvailabilityReader({ load, isCurrent, now = Date.now, reuseMs = 15_000 }) {
  let snapshot = idleAvailability;
  let active = null;
  let updatedAt = 0;
  const listeners = new Set();
  const publish = next => {
    snapshot = Object.freeze(next);
    listeners.forEach(listener => listener());
  };
  const getSnapshot = () => isCurrent() ? snapshot : idleAvailability;
  function invalidate(status = "idle") {
    const old = active;
    active = null;
    old?.controller.abort();
    updatedAt = 0;
    publish(status === "idle" ? idleAvailability : { ...idleAvailability, status });
  }
  function refresh(force = false) {
    if (!isCurrent()) return Promise.resolve();
    if (active) return active.promise;
    if (!force && snapshot.status === "ready" && now() - updatedAt < reuseMs) return Promise.resolve();
    const request = { controller: new AbortController() };
    active = request;
    request.promise = Promise.resolve().then(async () => {
      try {
        if (!isCurrent() || request.controller.signal.aborted) return;
        const next = mapServiceAvailability(await load(request.controller.signal));
        if (active !== request || !isCurrent()) return;
        const flags = keys.every(key => snapshot.flags[key] === next.flags[key]) ? snapshot.flags : next.flags;
        updatedAt = now();
        publish({ ...next, flags, status: "ready", fetching: false });
      } catch (error) {
        if (active !== request || !isCurrent()) return;
        const status = error?.response?.data?.code === "FINANCIAL_KYC_REQUIRED" &&
          error?.response?.status === 403 ? "kyc" : "error";
        updatedAt = 0;
        publish({ ...idleAvailability, status });
      } finally {
        if (active === request) active = null;
      }
    });
    publish({ ...snapshot, fetching: true });
    return request.promise;
  }
  function subscribe(listener) {
    listeners.add(listener);
    void refresh();
    return () => listeners.delete(listener);
  }
  return {
    subscribe, getSnapshot, refresh, invalidate,
    refreshObserved: () => listeners.size ? refresh(true) : Promise.resolve(),
  };
}
