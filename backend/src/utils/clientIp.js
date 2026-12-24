import { isIP } from "node:net";

// Normalize equivalent representations so audit records and IP rate-limit
// buckets use the same address. Do not resolve hostnames or query third parties.
export function normalizeClientIp(value) {
  if (typeof value !== "string" || value.includes("%")) return null;
  if (isIP(value) === 4) return value;
  if (isIP(value) !== 6) return null;
  try {
    const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
    if (!mapped) return canonical;
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  } catch {
    return null;
  }
}

export function configureTrustedProxies(app, env = process.env) {
  const values = (env.PAYTEAM_TRUSTED_PROXIES || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const addresses = values.map(normalizeClientIp);
  if (addresses.some(address => !address)) {
    throw new Error("PAYTEAM_TRUSTED_PROXIES must contain exact IP addresses");
  }
  // Express walks X-Forwarded-For right to left from the socket, stopping at
  // the first untrusted address. Without an explicit allowlist all headers
  // are ignored. Never use a fixed hop count or trust every proxy.
  app.set("trust proxy", addresses.length ? [...new Set(addresses)] : false);
}

export function getClientIp(req) {
  // req.ip is computed by Express using the configured trust policy. If the
  // selected address is malformed, fall back to the observed socket address.
  return normalizeClientIp(req.ip) || normalizeClientIp(req.socket?.remoteAddress);
}
