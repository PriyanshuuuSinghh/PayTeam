export function schemeManagerError(error) {
  if (error.response?.data?.code === "SCHEME_SERVICE_SCHEMA_NOT_READY") {
    return "Scheme services are unavailable until the database schema upgrade is applied.";
  }
  if (error.response?.status === 404 && !error.response?.data?.code) {
    const detail =
      error.response?.data?.message ||
      "Scheme Manager API route was not found.";
    return `${detail} Check that ADMIN_SCHEME_MANAGEMENT_ENABLED is true and restart the backend.`;
  }
  return (
    error.response?.data?.message ||
    "Scheme Manager could not complete the request."
  );
}
