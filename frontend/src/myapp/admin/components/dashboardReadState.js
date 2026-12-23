// Explain the failure without exposing provider or database details.
export function dashboardErrorMessage(error) {
  const status = error?.response?.status;
  if (status === 401 || status === 403) return "Dashboard access was denied.";
  if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT")
    return "The dashboard request timed out.";
  if (["Invalid dashboard summary response", "Invalid dashboard activity response"].includes(error?.message))
    return "The dashboard response could not be verified.";
  if (status >= 500) return "The dashboard server could not complete the request.";
  if (error?.code === "ERR_NETWORK") return "The dashboard server could not be reached.";
  return "Could not refresh dashboard.";
}
