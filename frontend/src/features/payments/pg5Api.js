import api from "../../api/axios";
const base = "/payments";
const unwrap = response => response.data.data;
export const getPaymentOverview = signal => api.get(base + "/add-money/overview", { signal }).then(unwrap);
export const getPaymentGateways = signal => api.get(base + "/add-money/gateways", { signal }).then(unwrap);
export const previewPayment = (amount, settlementType, signal, gatewayCode) => api.post(base + "/add-money/preview", { amount, settlementType, ...(gatewayCode ? { gatewayCode } : {}) }, { signal }).then(unwrap);
export const initiatePayment = ({ amount, pricingFingerprint, settlementType, key, gatewayCode }) => api.post(base + "/add-money", { amount, pricingFingerprint, settlementType, ...(gatewayCode ? { gatewayCode } : {}) }, { headers: { "Idempotency-Key": key }, timeout: 70000 }).then(unwrap);
export const getPayment = (requestId, signal) => api.get(base + "/" + encodeURIComponent(requestId), { signal }).then(unwrap);
export const verifyPayment = (requestId, signal) => api.post(base + "/" + encodeURIComponent(requestId) + "/refresh", {}, { signal, timeout: 70000 }).then(unwrap);
