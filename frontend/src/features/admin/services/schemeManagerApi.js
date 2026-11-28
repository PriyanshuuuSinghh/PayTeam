import api from "../../../api/axios";

const root = "/admin/schemes";

export async function readSchemeManager(path, signal) {
  const { data } = await api.get(root + path, { signal });
  return data.data;
}

export async function writeSchemeManager(method, path, body) {
  const { data } = await api.request({ method, url: root + path, data: body });
  return data.data;
}

export function schemeManagerError(error) {
  if (error.response?.status === 404 && !error.response?.data?.code) return "Scheme Manager is unavailable.";
  return error.response?.data?.message || "Scheme Manager could not complete the request.";
}
