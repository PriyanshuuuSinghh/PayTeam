import ApiError from "../../../utils/ApiError.js";

// Only provider initiation can establish an outage. Customer validation,
// failed card payments and historical status lookups never change availability.
export function gatewayOutage(details) {
  return (details?.reason === "SERVICE_REJECTED" &&
    (details.httpStatus === 403 || ["ERR", "ERROR", "TXF"].includes(details.providerStatus))) ||
    [502, 503, 504].includes(details?.httpStatus) ||
    ["CERT_HAS_EXPIRED", "ENOTFOUND", "ECONNREFUSED"].includes(details?.reason);
}

export function createGatewayHealth(getClient, prefix) {
  const key = code => `${prefix()}:payin:outage:${code}`;
  const blocked = () => new ApiError(503, "Gateway temporarily unavailable", [], "PG5_UNAVAILABLE");
  async function available(code) {
    try {
      return (await (await getClient()).get(key(code))) === null;
    } catch {
      return false;
    }
  }
  return {
    available,
    async requireAvailable(code) {
      if (!(await available(code))) throw blocked();
    },
    async observe(code, details) {
      if (!gatewayOutage(details)) return;
      try {
        // Expiry allows a new customer attempt. No synthetic orders or retries.
        await (await getClient()).set(key(code), "1", { EX: 300 });
      } catch {
        console.error("[PayTeam gateway health] could not store outage", { gatewayCode: code });
      }
    },
  };
}
