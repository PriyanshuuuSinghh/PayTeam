import api from "../../../api/axios";
const base = "/payments";
const unwrap = response => response.data.data;
export const getDashboardOverview = signal => api.get(base + "/dashboard/overview", { signal }).then(unwrap);
export const getCustomerActivity = (kind, before, signal) => api.get(base + "/customer/activity", { params: { kind, ...(before === undefined ? {} : { before }) }, signal }).then(unwrap);
export const getTransactionHistory = (offset, signal, payoutsOnly) =>
  api.get(base + (payoutsOnly ? "/customer/activity/payouts" : "/transactions"), { params: { offset }, signal }).then(unwrap);
