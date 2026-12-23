import { label } from "./model.js";

// Match the existing publish contract. The server remains the authority for
// recipient eligibility, authorization, idempotency and delivery.
export const notificationSeverities = [
  ["INFO", "Information"],
  ["IMPORTANT", "Important"],
  ["URGENT", "Urgent"],
];

export const audienceLabel = (notification) =>
  notification.customerId
    ? `Customer #${notification.customerId}`
    : label(notification.audience);

const maxCustomerId = 18446744073709551615n;
// eslint-disable-next-line no-control-regex -- Reject control characters per the publish API.
const invalidText = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export function notificationPayload({
  clientKey,
  title,
  message,
  audience,
  customer,
  severity = "INFO",
}) {
  const subject = title.trim();
  const body = message.trim();
  const customerId = audience === "CUSTOMER" ? customer.trim() : null;
  if (
    !subject ||
    [...subject].length > 120 ||
    invalidText.test(subject) ||
    !body ||
    [...body].length > 1000 ||
    invalidText.test(body) ||
    !["CUSTOMER", "ALL_ACTIVE"].includes(audience) ||
    !notificationSeverities.some(([value]) => value === severity) ||
    (customerId !== null &&
      (!/^[1-9]\d{0,19}$/.test(customerId) ||
        BigInt(customerId) > maxCustomerId))
  )
    return null;
  return {
    clientKey,
    title: subject,
    body,
    severity,
    audience,
    customerId,
  };
}

// MySQL can return COUNT(*) as a string. Fail closed for invalid/inconsistent
// counts rather than displaying a fabricated read percentage.
export function notificationReadProgress(readCount, recipientCount) {
  const count = (value) => {
    if (
      typeof value !== "number" &&
      !(typeof value === "string" && /^\d+$/.test(value))
    )
      return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
  };
  const read = count(readCount),
    total = count(recipientCount);
  if (read === null || total === null || read > total) return null;
  return {
    read,
    total,
    percent: total === 0 ? 0 : Number((BigInt(read) * 100n) / BigInt(total)),
  };
}
