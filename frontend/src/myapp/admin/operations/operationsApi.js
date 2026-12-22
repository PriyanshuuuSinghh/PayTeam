import api from "../../../api/axios";
const admin = "/admin/operations",
  customer = "/customer/operations";
const base = (isAdmin) => (isAdmin ? admin : customer);
export async function readOperations(path, params, signal, isAdmin = true) {
  const { data } = await api.get(base(isAdmin) + path, { params, signal });
  if (!data?.success || data.data == null)
    throw new Error("Invalid operations response");
  return data.data;
}
export async function writeOperations(
  path,
  body,
  { isAdmin = true, method = "post" } = {},
) {
  const { data } = await api[method](base(isAdmin) + path, body);
  if (!data?.success || data.data == null)
    throw new Error("Invalid operations response");
  return data.data;
}
