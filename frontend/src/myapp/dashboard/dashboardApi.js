import api from "../../api/axios";

export async function getDashboardOverview(signal) {
  const response = await api.get("/payments/dashboard/overview", { signal });
  return response.data.data;
}
