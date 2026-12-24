import api from "../../api/axios";

export async function getCustomerActivity(kind, before, signal, filters = {}) {
  const params = { kind };
  if (kind === "ledger") {
    for (const key of ["direction", "source", "from", "to"]) {
      if (filters[key]) params[key] = filters[key];
    }
  }
  if (before !== undefined) {
    params.before = before;
  }

  const response = await api.get("/payments/customer/activity", {
    params,
    signal,
  });
  return response.data.data;
}

export async function getCustomerWalletSummary(signal) {
  const response = await api.get("/payments/customer/wallet-summary", { signal });
  return response.data.data;
}
