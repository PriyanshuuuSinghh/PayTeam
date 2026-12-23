import { isIP } from "node:net";

export function observedIp(value) {
  if (typeof value !== "string") return null;
  const mapped = value.replace(/^::ffff:/i, "");
  if (isIP(mapped) === 4) return mapped;
  if (isIP(value) !== 6) return null;
  try { return new URL(`http://[${value}]/`).hostname.slice(1, -1); }
  catch { return null; }
}

export function deviceDetails(value) {
  const ua = typeof value === "string" ? value.slice(0, 1024) : "";
  const operatingSystem = /Android/i.test(ua) ? "Android"
    : /iPhone|iPad|iPod/i.test(ua) ? "iOS"
    : /Windows/i.test(ua) ? "Windows"
    : /CrOS/i.test(ua) ? "ChromeOS"
    : /Macintosh|Mac OS/i.test(ua) ? "macOS"
    : /Linux/i.test(ua) ? "Linux" : "Unknown";
  const browser = /Edg(?:A|iOS)?\//i.test(ua) ? "Edge"
    : /OPR\/|Opera/i.test(ua) ? "Opera"
    : /SamsungBrowser\//i.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//i.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//i.test(ua) ? "Chrome"
    : /Safari\//i.test(ua) ? "Safari" : "Unknown";
  const deviceType = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))
    ? "Tablet" : /Mobile|iPhone|iPod/i.test(ua) ? "Mobile"
    : operatingSystem !== "Unknown" ? "Desktop" : "Unknown";
  return { deviceType, browser, operatingSystem };
}

export function approximateLocation(value) {
  const empty = { latitude: null, longitude: null, locationAccuracy: null };
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
  const { latitude, longitude, accuracy } = value;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) return empty;
  return {
    latitude: Math.round(latitude * 100) / 100,
    longitude: Math.round(longitude * 100) / 100,
    // Rounding itself reduces precision, regardless of the device claim.
    locationAccuracy: Number.isFinite(accuracy) && accuracy >= 0
      ? Math.max(1000, Math.min(1000000, Math.ceil(accuracy / 100) * 100)) : null,
  };
}

export function authenticationEvent(path, status, code) {
  if (!["/login", "/login/verify-otp", "/login/resend-otp", "/register", "/register/verify-otp", "/register/resend-otp"].includes(path)) return null;
  const eventType = path.startsWith("/register") ? "registration" : "login";
  if (status >= 200 && status < 300) {
    // OTP delivery is recorded separately; it is not a completed login.
    if (path === "/login/verify-otp" && status === 200) return { eventType, stage: "outcome", status: "success", message: "OTP login successful" };
    if (path === "/register/verify-otp" && status === 201) return { eventType, stage: "outcome", status: "success", message: "Registration successful" };
    if (status === 200 && path.endsWith("/resend-otp")) return { eventType, stage: "otp_resend", status: "success", message: "OTP resend accepted" };
    if (status === 200 && ["/login", "/register"].includes(path)) return { eventType, stage: "otp_request", status: "success", message: "OTP request accepted" };
    return null;
  }
  if (status < 400) return null;
  const messages = {
    INVALID_CREDENTIALS: "Invalid credentials",
    INVALID_LOGIN_OTP: "Invalid or expired OTP",
    INVALID_REGISTRATION_OTP: "Invalid or expired registration OTP",
    DUPLICATE_ENTRY: "Account already exists",
    RATE_LIMITED: "Too many attempts",
    VALIDATION_ERROR: "Invalid request",
    SERVICE_UNAVAILABLE: "Authentication unavailable",
    ACCOUNT_BLOCKED: "Account blocked",
  };
  // A rejected password/registration attempt still counts as an outcome.
  // Resends and failures never masquerade as successful authentication.
  const stage = path.endsWith("/resend-otp") ? "otp_resend" : "outcome";
  return { eventType, stage, status: "failed", message: messages[code] || (stage === "otp_resend" ? "OTP resend failed" : "Authentication failed") };
}

// Only known privileged operations are audited. Do not retain arbitrary URLs,
// query strings, request bodies, or secrets in the audit record.
const adminActions = [
  ["PATCH", /^\/api\/admin\/kyc\/([1-9]\d{0,19})\/(approve|reject)$/, m => [`KYC ${m[2].toLowerCase()}`, `case:${m[1]}`]],
  ["PATCH", /^\/api\/users\/([1-9]\d{0,19})\/status$/, m => ["Customer status change", `user:${m[1]}`]],
  ["PATCH", /^\/api\/users\/([1-9]\d{0,19})$/, m => ["Customer profile update", `user:${m[1]}`]],
  ["POST", /^\/api\/users\/([1-9]\d{0,19})\/reset-password$/, m => ["Customer password reset", `user:${m[1]}`]],
  ["POST", /^\/api\/auth\/admin-account\/(profile|password)\/verify$/, m => [`Admin ${m[1].toLowerCase()} update`, null]],
  ["POST", /^\/api\/admin\/schemes\/?$/, () => ["Create scheme", null]],
  ["PUT", /^\/api\/admin\/schemes\/customers\/assignments$/, () => ["Bulk scheme assignment", null]],
  ["PUT", /^\/api\/admin\/schemes\/customers\/([1-9]\d{0,19})\/assignment$/, m => ["Customer scheme assignment", `user:${m[1]}`]],
  ["PATCH", /^\/api\/admin\/schemes\/([1-9]\d{0,19})$/, m => ["Update scheme", `scheme:${m[1]}`]],
  ["POST", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/(activate|deactivate|services|versions)$/, m => [`Scheme ${m[2].toLowerCase()}`, `scheme:${m[1]}`]],
  ["PUT", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/default$/, m => ["Change default scheme", `scheme:${m[1]}`]],
  ["PUT", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/services\/[A-Za-z0-9_-]{1,64}\/(availability|pricing-draft)$/, m => [`Scheme ${m[2].toLowerCase()}`, `scheme:${m[1]}`]],
  ["POST", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/services\/[A-Za-z0-9_-]{1,64}\/(operators|draft)$/, m => [`Scheme ${m[2].toLowerCase()}`, `scheme:${m[1]}`]],
  ["POST", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/versions\/[1-9]\d{0,19}\/(publish|clone)$/, m => [`Scheme version ${m[2].toLowerCase()}`, `scheme:${m[1]}`]],
  ["PUT", /^\/api\/admin\/schemes\/([1-9]\d{0,19})\/versions\/[1-9]\d{0,19}\/(?:services\/[1-9]\d{0,19}(?:\/operators\/[1-9]\d{0,19}\/pricing)?|add-money\/[A-Za-z0-9_-]{1,64})$/, m => ["Scheme pricing or service update", `scheme:${m[1]}`]],
  ["POST", /^\/api\/admin\/payments\/silver-pg5\/([A-Za-z0-9_-]{1,64})\/release-t1$/, m => ["Release T+1 settlement", `request:${m[1]}`]],
  ["POST", /^\/api\/admin\/operations\/reconciliation\/check-status\/(PG|BBPS)\/((?:[A-Za-z0-9._:-]|%3[Aa]){8,64})$/, m => ["Check transaction status", `request:${m[2].replace(/%3a/ig, ":")}`]],
  ["POST", /^\/api\/admin\/dmt-(funded|development)-payouts\/([A-Za-z0-9_-]{1,64})\/reconcile$/, m => [`DMT ${m[1].toLowerCase()} reconciliation`, `request:${m[2]}`]],
];

export function adminAction(method, path) {
  for (const [verb, pattern, describe] of adminActions) {
    const match = method === verb && new RegExp(pattern.source, "i").exec(path);
    if (match) {
      const [action, targetRef] = describe(match);
      return { action, targetRef, method };
    }
  }
  return null;
}

export function riskReason(event, previous, recentFailures) {
  if ((event.stage ?? "outcome") !== "outcome") return null;
  if (event.status === "failed") return recentFailures >= 4 ? "Repeated failures within 10 minutes" : null;
  if (event.eventType !== "login" || !previous) return null;
  const reasons = [];
  if (event.browser !== "Unknown" && event.operatingSystem !== "Unknown" &&
      previous.browser !== "Unknown" && previous.operating_system !== "Unknown" &&
      (event.browser !== previous.browser || event.operatingSystem !== previous.operating_system || event.deviceType !== previous.device_type)) reasons.push("Browser or device changed");
  const coordinates = [event.latitude, event.longitude, previous.latitude, previous.longitude];
  if (coordinates.every(value => value !== null && value !== undefined && Number.isFinite(Number(value))) &&
      event.locationAccuracy != null && previous.location_accuracy != null &&
      Number(event.locationAccuracy) <= 10000 && Number(previous.location_accuracy) <= 10000) {
    const [a, b, c, d] = coordinates.map(value => Number(value) * Math.PI / 180);
    const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2;
    const km = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
    if (km > 500) reasons.push("Reported location changed by over 500 km");
  }
  return reasons.join("; ") || null;
}

function validDate(value) {
  return typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

export function parseLogQuery(query, mode = "login") {
  const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const from = query.from ?? new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10);
  const to = query.to ?? today;
  if (!validDate(from) || !validDate(to) || from > to || to > today ||
      Date.parse(to) - Date.parse(from) > 89 * 86400000) throw new Error("Choose a valid date range of at most 90 days.");
  const page = query.page ?? "1";
  const pageSize = query.pageSize ?? "10";
  if (typeof page !== "string" || !/^[1-9]\d{0,5}$/.test(page) ||
      typeof pageSize !== "string" || !["10", "25", "50", "100"].includes(pageSize)) throw new Error("Invalid pagination.");
  const q = query.q ?? "";
  const status = query.status ?? "all";
  const event = query.event ?? "all";
  const device = query.device ?? "all";
  const risk = query.risk ?? "all";
  const userId = query.userId ?? "";
  const stage = query.stage ?? "outcome";
  const source = query.source ?? "all";
  if (typeof q !== "string" || q.length > 100 || !["all", "success", "failed"].includes(status) ||
      !["all", "login", "registration"].includes(event) || !["all", "Desktop", "Mobile", "Tablet", "Unknown"].includes(device) ||
      !["all", "flagged", "normal"].includes(risk) || typeof userId !== "string" ||
      !["all", "outcome", "otp_request", "otp_resend"].includes(stage) ||
      !["all", "http", "transaction"].includes(source) ||
      (userId && (!/^[1-9]\d{0,19}$/.test(userId) || BigInt(userId) > 18446744073709551615n))) throw new Error("Invalid log filters.");
  if (mode === "admin" && (event !== "all" || device !== "all" || risk !== "all" || userId || stage !== "outcome")) throw new Error("Invalid admin activity filters.");
  if (mode !== "admin" && source !== "all") throw new Error("Invalid authentication log filters.");
  const sqlDate = ms => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  return { from: sqlDate(Date.parse(from) - 19800000), to: sqlDate(Date.parse(to) + 86400000 - 19800000),
    page: Number(page), pageSize: Number(pageSize), q: q.trim(), status, event, device, risk, userId, stage, source };
}
