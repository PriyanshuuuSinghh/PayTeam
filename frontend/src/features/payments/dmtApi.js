import api from "../../api/axios";

const post = (path, data) => api.post("/dmt" + path, data).then(response => response.data.data);
export const lookupRecipient = recipientNumber => post("/recipients/lookup", { recipientNumber });
export const registerRecipient = details => post("/recipients", details);
export const readRecipient = (id, signal) => api.get("/dmt/recipients/" + encodeURIComponent(id), { signal }).then(r => r.data.data);
export const readVerifiedBankDestination = (recipientId, beneficiaryId, signal) =>
  api.get(`/dmt/recipients/${encodeURIComponent(recipientId)}/banks/${encodeURIComponent(beneficiaryId)}/destination`, { signal }).then(r => r.data.data);
export const saveBank = details => post("/banks", details);
export const searchBanks = (q, offset, signal) =>
  api.get("/dmt/banks", { params: { q, offset, limit: 20 }, signal }).then(r => r.data.data);
export const quoteVerificationFee = (beneficiaryId, signal) =>
  api.get("/dmt/verification-fees/" + encodeURIComponent(beneficiaryId), { signal }).then(r => r.data.data);
export const recordVerification = (beneficiaryId, { chargePaise, schemeVersionId, feeWaived }) =>
  post("/verification-requests", { beneficiaryId, expectedChargePaise: chargePaise,
    expectedSchemeVersionId: schemeVersionId, expectedFeeWaived: feeWaived });
export const decideVerification = (beneficiaryId, attemptId, decision) =>
  post("/verification-decisions", { beneficiaryId, attemptId, decision });
export const previewDmtPayout = terms => post("/payout-preview", terms);
export const reviewDmtPayout = (terms, { id, fingerprint }) => post("/payout-preview/review", { ...terms, id, fingerprint });
export const readDmtPayout = (payoutId, signal) =>
  api.get("/payments/payouts/" + encodeURIComponent(payoutId), { signal }).then(r => r.data.data);
