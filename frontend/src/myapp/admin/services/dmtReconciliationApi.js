import api from "../../../api/axios";

export async function fetchDmtReconciliationQueue(offset = 0, signal) {
  const { data } = await api.get("/admin/dmt-payouts/reconciliation-queue", {
    params: { offset },
    signal,
  });
  if (data?.success !== true || !Array.isArray(data?.data?.requests))
    throw new Error("Payout queue is unavailable");
  return data.data;
}

export async function submitDmtReconciliation(row, details) {
  if (row.source !== "WALLET") throw new Error("Historical payouts are read-only");
  const prefix = "/admin/dmt-funded-payouts";
  const { data } = await api.post(
    `${prefix}/${encodeURIComponent(row.requestId)}/reconcile`,
    {
      amount: row.amount,
      status: details.status,
      evidenceReference: details.evidenceReference.trim(),
      ...(details.status === "SUCCESS" ? { utr: details.utr.trim() } : {}),
    },
  );
  if (data?.success !== true || data?.data?.status !== details.status)
    throw new Error("Payout outcome was not confirmed");
  return data.data;
}
