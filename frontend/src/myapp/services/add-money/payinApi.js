import api from "../../../api/axios";

const base = "/payments";
const unwrap = (response) => response.data.data;

export async function getPaymentOverview(signal) {
  const response = await api.get(base + "/add-money/overview", { signal });
  return unwrap(response);
}

export async function getPaymentGateways(signal) {
  const response = await api.get(base + "/add-money/gateways", { signal });
  return unwrap(response);
}

export async function previewPayment(
  amount,
  settlementType,
  signal,
  gatewayCode,
) {
  const body = {
    amount,
    settlementType,
    ...(gatewayCode ? { gatewayCode } : {}),
  };
  const response = await api.post(base + "/add-money/preview", body, {
    signal,
  });
  return unwrap(response);
}

export async function initiatePayment({
  amount,
  pricingFingerprint,
  settlementType,
  key,
  gatewayCode,
}) {
  const body = {
    amount,
    pricingFingerprint,
    settlementType,
    ...(gatewayCode ? { gatewayCode } : {}),
  };
  const response = await api.post(base + "/add-money", body, {
    headers: { "Idempotency-Key": key },
    timeout: 70000,
  });
  return unwrap(response);
}

export async function getPayment(requestId, signal) {
  const response = await api.get(base + "/" + encodeURIComponent(requestId), {
    signal,
  });
  return unwrap(response);
}

export async function verifyPayment(requestId, signal) {
  const response = await api.post(
    base + "/" + encodeURIComponent(requestId) + "/refresh",
    {},
    { signal, timeout: 70000 },
  );
  return unwrap(response);
}
