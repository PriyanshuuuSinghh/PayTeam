import api from "../../../api/axios";
export { schemeManagerError } from "./schemeManagerErrors.js";

const root = "/admin/schemes";
const MAX_ID = "18446744073709551615";

export function schemeQueryId(value) {
  return typeof value === "string" &&
    /^[1-9]\d{0,19}$/.test(value) &&
    (value.length < MAX_ID.length || value <= MAX_ID)
    ? value
    : null;
}

export async function readSchemeManager(path, signal) {
  const { data } = await api.get(root + path, { signal });
  return data.data;
}

export async function writeSchemeManager(method, path, body) {
  const { data } = await api.request({ method, url: root + path, data: body });
  return data.data;
}

export async function createScheme(fields, key) {
  const { data } = await api.post(root, fields, { headers: { "Idempotency-Key": key } });
  if (data?.success !== true || !schemeQueryId(data.data?.id)) {
    throw new Error("Scheme creation could not be confirmed.");
  }
  return data.data;
}

export async function assignSchemeService(schemeId, serviceId) {
  const { data } = await api.post(`${root}/${schemeId}/services`, { serviceId });
  if (
    data?.success !== true ||
    data.data?.serviceId !== serviceId ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(data.data.uuid)
  ) {
    throw new Error("Service assignment could not be confirmed.");
  }
  return data.data;
}
