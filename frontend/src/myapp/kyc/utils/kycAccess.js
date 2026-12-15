// Dashboard access is not permission to use financial services.
const dashboardStatuses = new Set([
  "submitted",
  "under_review",
  "approved",
  "completed",
  "verified",
]);

export function canOpenCustomerDashboard(user) {
  return dashboardStatuses.has(
    String(user?.kyc?.status || "")
      .trim()
      .toLowerCase(),
  );
}

export function isCustomerKycPath(pathname) {
  const path = String(pathname || "")
    .toLowerCase()
    .replace(/\/+$/, "");
  return (
    path === "/kyc" || path === "/user/kyc" || path.startsWith("/user/kyc/")
  );
}
