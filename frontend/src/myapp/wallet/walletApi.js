import api from "../../api/axios";

export async function getCustomerActivity(kind, before, signal) {
  const params = { kind };
  if (before !== undefined) {
    params.before = before;
  }

  const response = await api.get("/payments/customer/activity", {
    params,
    signal,
  });
  return response.data.data;
}
