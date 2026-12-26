import api from "../../api/axios";

export async function getDashboardOverview(signal) {
  const response = await api.get("/payments/dashboard/overview", { signal });
  return response.data.data;
}

export async function getDashboardSection(section, signal) {
  const response = await api.get("/payments/dashboard/overview", {
    params: { section },
    timeout: 4000,
    signal,
  });
  return response.data.data;
}
