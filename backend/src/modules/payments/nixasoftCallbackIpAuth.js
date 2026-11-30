import ipaddr from "ipaddr.js";

const PROFILE_ENV = "NIXASOFT_CALLBACK_PROFILE";
const SANDBOX_ALLOWLIST_ENV = "NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX";
const PRODUCTION_ALLOWLIST_ENV = "NIXASOFT_CALLBACK_IP_ALLOWLIST_PRODUCTION";

const PROFILE_TO_ALLOWLIST_ENV = Object.freeze({
  sandbox: SANDBOX_ALLOWLIST_ENV,
  production: PRODUCTION_ALLOWLIST_ENV,
});

export const CALLBACK_IP_ENV_KEYS = Object.freeze({
  profile: PROFILE_ENV,
  sandboxAllowlist: SANDBOX_ALLOWLIST_ENV,
  productionAllowlist: PRODUCTION_ALLOWLIST_ENV,
});

function configError(message) {
  const error = new Error(message);
  error.code = "NIXASOFT_CALLBACK_CONFIG_INVALID";
  return error;
}

function rawValue(env, name) {
  const value = env?.[name];
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw configError(`${name} must be a string`);
  return value.trim();
}

function addressBits(address) {
  return address.kind() === "ipv4" ? 32 : 128;
}

function addressToBigInt(address) {
  let value = 0n;
  for (const byte of address.toByteArray()) value = (value << 8n) | BigInt(byte);
  return value;
}

function addressRange(address, bits) {
  const total = addressBits(address);
  if (!Number.isInteger(bits) || bits < 0 || bits > total) {
    throw configError("CIDR prefix length is outside the supported range");
  }
  const hostBits = BigInt(total - bits);
  const allOnes = (1n << BigInt(total)) - 1n;
  const networkMask = hostBits === 0n ? allOnes : (allOnes << hostBits) & allOnes;
  const start = addressToBigInt(address) & networkMask;
  const end = start | ((1n << hostBits) - 1n);
  return { kind: address.kind(), start, end, bits };
}

function rangesOverlap(left, right) {
  return left.kind === right.kind && left.start <= right.end && right.start <= left.end;
}

const BLOCKED_NETWORKS = Object.freeze([
  // IPv4 special-purpose, private, shared, documentation, benchmarking and multicast space.
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  // IPv6 unspecified/loopback/mapped/protocol-assignment/documentation/ULA/link-local/multicast space.
  "::/128",
  "::1/128",
  "::ffff:0:0/96",
  "64:ff9b::/96",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
].map((cidr) => {
  const [address, bits] = ipaddr.parseCIDR(cidr);
  return addressRange(address, bits);
}));

function validateProviderSourceAddress(address, bits, variableName, position) {
  if (address.kind() === "ipv6" && typeof address.isIPv4MappedAddress === "function" && address.isIPv4MappedAddress()) {
    throw configError(`${variableName} entry ${position} uses an IPv4-mapped IPv6 address`);
  }
  if (typeof address.range === "function" && address.range() !== "unicast") {
    throw configError(`${variableName} entry ${position} is not a public unicast address`);
  }
  const range = addressRange(address, bits === null ? addressBits(address) : bits);
  if (bits !== null && range.start !== addressToBigInt(address)) {
    throw configError(`${variableName} entry ${position} must use the canonical network address for its CIDR`);
  }
  if (BLOCKED_NETWORKS.some((blocked) => rangesOverlap(range, blocked))) {
    throw configError(`${variableName} entry ${position} overlaps a non-routable or special-purpose range`);
  }
}

/**
 * Parse a comma-separated provider allowlist. Exact addresses and canonical
 * CIDR network addresses are accepted; empty, malformed, duplicate, mapped,
 * non-public, and special-purpose entries are rejected.
 */
function parseCallbackIpAllowlist(raw, variableName) {
  if (typeof raw !== "string" || !raw.trim()) return Object.freeze([]);
  const seen = new Set();
  const entries = raw.split(",").map((part, index) => {
    const position = index + 1;
    const entry = part.trim();
    if (!entry) throw configError(`${variableName} entry ${position} is empty`);
    if (/\s/.test(entry)) throw configError(`${variableName} entry ${position} contains whitespace`);

    let address;
    let bits = null;
    try {
      if (entry.includes("/")) {
        [address, bits] = ipaddr.parseCIDR(entry);
      } else {
        address = ipaddr.parse(entry);
      }
    } catch {
      throw configError(`${variableName} entry ${position} is not a valid IP address or CIDR range`);
    }
    validateProviderSourceAddress(address, bits, variableName, position);

    const canonical = bits === null ? address.toString() : `${address.toString()}/${bits}`;
    if (seen.has(canonical)) throw configError(`${variableName} contains a duplicate entry`);
    seen.add(canonical);
    return Object.freeze({ kind: address.kind(), address, bits, canonical });
  });
  return Object.freeze(entries);
}

function appEnvironment(env) {
  const value = rawValue(env, "APP_ENV") || rawValue(env, "NODE_ENV") || "development";
  return value.toLowerCase();
}

/**
 * Resolve the active callback IP allowlist configuration.
 *
 * An absent profile disables verification. A present but empty active
 * allowlist also disables verification, so callbacks remain fail-closed.
 * Malformed or ambiguous configuration throws NIXASOFT_CALLBACK_CONFIG_INVALID
 * instead of silently disabling a security control.
 */
function readCallbackIpAuthConfig(env = process.env) {
  const profile = rawValue(env, PROFILE_ENV).toLowerCase();
  const sandboxRaw = rawValue(env, SANDBOX_ALLOWLIST_ENV);
  const productionRaw = rawValue(env, PRODUCTION_ALLOWLIST_ENV);

  if (!profile && (sandboxRaw || productionRaw)) {
    throw configError(`${PROFILE_ENV} must be set when a callback allowlist is configured`);
  }
  if (!profile) return Object.freeze({ enabled: false, reason: `${PROFILE_ENV} is not set` });
  if (!Object.hasOwn(PROFILE_TO_ALLOWLIST_ENV, profile)) {
    throw configError(`${PROFILE_ENV} must be sandbox or production`);
  }

  if (appEnvironment(env) === "production" && profile !== "production") {
    throw configError(`${PROFILE_ENV}=sandbox is not permitted when APP_ENV=production`);
  }

  const activeVariable = PROFILE_TO_ALLOWLIST_ENV[profile];
  const inactiveVariable = PROFILE_TO_ALLOWLIST_ENV[profile === "sandbox" ? "production" : "sandbox"];
  const activeRaw = profile === "sandbox" ? sandboxRaw : productionRaw;
  const inactiveRaw = profile === "sandbox" ? productionRaw : sandboxRaw;

  if (inactiveRaw) {
    throw configError(`${inactiveVariable} must be empty when ${PROFILE_ENV}=${profile}`);
  }
  if (!activeRaw) return Object.freeze({ enabled: false, reason: `${activeVariable} is not set` });

  const entries = parseCallbackIpAllowlist(activeRaw, activeVariable);
  if (!entries.length) return Object.freeze({ enabled: false, reason: `${activeVariable} is empty` });

  return Object.freeze({
    enabled: true,
    profile,
    variable: activeVariable,
    entries,
    peerSource: "socket",
  });
}

function normalizePeerAddress(peerIp) {
  if (typeof peerIp !== "string" || !peerIp.trim()) return null;
  try {
    const address = ipaddr.process(peerIp.trim());
    if (address.kind() === "ipv6" && typeof address.isIPv4MappedAddress === "function" && address.isIPv4MappedAddress()) {
      return null;
    }
    return address;
  } catch {
    return null;
  }
}

function peerIpIsAllowed(config, peerIp) {
  if (!config?.enabled) return false;
  const address = normalizePeerAddress(peerIp);
  if (!address) return false;
  return config.entries.some((entry) => (
    entry.kind === address.kind()
    && (entry.bits === null
      ? entry.address.toString() === address.toString()
      : address.match([entry.address, entry.bits]) === true)
  ));
}

function callbackAuthConfirmed(transaction) {
  return transaction?.callbackAuthConfirmed === true || Number(transaction?.callbackAuthConfirmed) === 1;
}

/**
 * Build the existing callback-authenticator boundary from environment config.
 * Returns null when verification is not explicitly configured; the callback
 * service already fails closed in that case. Forwarded-IP headers are never
 * accepted: the caller must supply the actual socket peer address.
 */
function createNixasoftCallbackIpAuthenticator({ env = process.env } = {}) {
  const config = readCallbackIpAuthConfig(env);
  if (!config.enabled) return null;
  const authenticate = async ({ peerIp, transaction } = {}) => (
    peerIpIsAllowed(config, peerIp) && callbackAuthConfirmed(transaction)
  );
  return Object.freeze(authenticate);
}

/**
 * Compose independent authenticators for future mechanisms. Every supplied
 * authenticator must return strict true. This helper does not implement or
 * assume any signature, token, or secret-header scheme.
 */
function requireAllCallbackAuthenticators(...authenticators) {
  const list = authenticators.flat();
  if (!list.length) return null;
  if (list.some((authenticator) => typeof authenticator !== "function")) {
    throw configError("Callback authenticators must be functions");
  }
  const combined = async (context) => {
    for (const authenticate of list) {
      if (await authenticate(context) !== true) return false;
    }
    return true;
  };
  return Object.freeze(combined);
}

export {
  parseCallbackIpAllowlist,
  readCallbackIpAuthConfig,
  peerIpIsAllowed,
  createNixasoftCallbackIpAuthenticator,
  requireAllCallbackAuthenticators,
};
