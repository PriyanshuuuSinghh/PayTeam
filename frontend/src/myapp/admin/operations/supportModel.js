import { label, filters } from "./model.js";

export const supportStatuses = [
  "OPEN",
  "IN_PROGRESS",
  "WAITING_CUSTOMER",
  "RESOLVED",
];
export const supportCategories = [
  "PAYMENT",
  "PAYOUT",
  "BBPS",
  "REFUND",
  "KYC",
  "WALLET",
  "ACCOUNT",
  "TECHNICAL",
  "OTHER",
];
export const supportPriorities = ["NORMAL", "HIGH", "URGENT"];
export const supportLabel = (value) =>
  ({
    PAYMENT: "Add Money / PG",
    PAYOUT: "Payout / DMT",
    DMT: "Payout / DMT",
    PG: "Add Money / PG",
    KYC: "KYC",
    RESOLVED: "Resolved",
  })[value] ?? label(value);
export const supportOptions = (values) =>
  values.map((value) => [value, supportLabel(value)]);
export const supportFilters = () => ({
  ...filters(),
  from: "",
  to: "",
  category: "all",
  priority: "all",
  resolvedToday: "0",
});
export const supportTabs = [
  ["all", "All tickets"],
  ["OPEN", "Open"],
  ["IN_PROGRESS", "In progress"],
  ["WAITING_CUSTOMER", "Awaiting customer"],
  ["RESOLVED", "Resolved"],
  ["today", "Resolved today"],
];
export const supportTab = (query) =>
  query.resolvedToday === "1" ? "today" : query.status;

export function selectSupportTab(query, tab) {
  const today = tab === "today";
  return {
    ...query,
    ...(today ? { from: "", to: "" } : {}),
    status: today ? "RESOLVED" : tab,
    resolvedToday: today ? "1" : "0",
    page: "1",
  };
}

export function supportTabCount(data, tab) {
  if (!data) return null;
  if (tab === "today") return data.resolvedToday;
  if (tab === "all")
    return Object.values(data.summary).reduce((sum, count) => sum + count, 0);
  return data.summary[tab] || 0;
}

export const supportFilterCount = (query) =>
  Number(Boolean(query.from && query.to)) +
  Number(query.category !== "all") +
  Number(query.priority !== "all");

// Messages are returned in chronological ID order. Only the most recent
// public message determines whose turn it is; internal notes never count.
export function customerConversationState(record, addingDetails = false) {
  if (record.status === "RESOLVED") return "resolved";
  const lastPublic = record.messages.findLast(
    (entry) => entry.visibility === "PUBLIC",
  );
  if (lastPublic?.authorRole === "ADMIN") return "reply";
  return addingDetails ? "details" : "waiting";
}
