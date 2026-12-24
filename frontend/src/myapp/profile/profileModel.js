export const accountUpdatePath = "/user/support?intent=account-update";

const monthFormat = new Intl.DateTimeFormat("en-IN", {
  month: "long", year: "numeric", timeZone: "Asia/Kolkata",
});

export function memberSince(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return "Not available";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? monthFormat.format(date) : "Not available";
}

export function profileInitials(name) {
  const words = typeof name === "string" ? name.trim().split(/\s+/).filter(Boolean) : [];
  return words.length ? (words[0][0] + (words.length > 1 ? words.at(-1)[0] : "")).toUpperCase() : "U";
}

export function profileAddress(profile) {
  return [profile?.address, profile?.city, profile?.state, typeof profile?.pincode === "number" ? String(profile.pincode) : profile?.pincode]
    .filter(value => typeof value === "string" && value.trim())
    .map(value => value.trim()).join(", ") || "Not provided";
}

export function profileKyc(kyc) {
  if (kyc == null) return { status: "not-started", label: "KYC not started", tone: "neutral", completed: 0, rows: [], canContinue: true };
  const status = typeof kyc.status === "string" ? kyc.status.trim().toLowerCase() : "";
  const states = {
    approved: ["KYC approved", "success"], completed: ["KYC approved", "success"], verified: ["KYC approved", "success"],
    pending: ["KYC in progress", "warning"], submitted: ["Under review", "warning"],
    under_review: ["Under review", "warning"], rejected: ["KYC rejected", "danger"],
  };
  const [label, tone] = Object.hasOwn(states, status) ? states[status] : ["KYC status unavailable", "neutral"];
  const approved = tone === "success";
  const steps = Array.isArray(kyc.completedSteps)
    ? new Set(kyc.completedSteps.map(Number).filter(step => Number.isInteger(step) && step >= 1 && step <= 7))
    : null;
  const count = kyc.steps_completed == null || kyc.steps_completed === "" ? null : Number(kyc.steps_completed);
  const completed = steps ? steps.size : Number.isInteger(count) && count >= 0 && count <= 7 ? count : null;
  const progress = ids => steps ? (ids.every(id => steps.has(id)) ? "Completed" : "Incomplete") : "Not confirmed";
  return {
    status, label, tone, completed,
    canContinue: status === "pending" || status === "rejected",
    rows: [
      ["Account information", progress([1])],
      ["Identity and address verification", progress([2, 3])],
      ["Application review", approved ? "Approved" : ["submitted", "under_review"].includes(status) ? "Under review" : status === "rejected" ? "Rejected" : status === "pending" ? "Not submitted" : "Not confirmed"],
    ],
  };
}
