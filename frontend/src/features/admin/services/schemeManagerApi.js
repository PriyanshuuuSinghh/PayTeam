import api from "../../../api/axios";

const root = "/admin/schemes";
const MAX_ID = "18446744073709551615";

export function schemeQueryId(value) {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) &&
    (value.length < MAX_ID.length || value <= MAX_ID) ? value : null;
}

export async function readSchemeManager(path, signal) {
  const { data } = await api.get(root + path, { signal });
  return data.data;
}

export async function writeSchemeManager(method, path, body) {
  const { data } = await api.request({ method, url: root + path, data: body });
  return data.data;
}

export function schemeManagerError(error) {
  if (error.response?.data?.code === "SCHEME_SERVICE_SCHEMA_NOT_READY") {
    return "Scheme services are unavailable until the database schema upgrade is applied.";
  }
  if (error.response?.status === 404 && !error.response?.data?.code) return "Scheme Manager is unavailable.";
  return error.response?.data?.message || "Scheme Manager could not complete the request.";
}
