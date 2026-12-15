import api from "../../../api/axios";

const post = (path, data) =>
  api.post("/dmt" + path, data).then((response) => response.data.data);
export const lookupRecipient = (recipientNumber) =>
  post("/recipients/lookup", { recipientNumber });
export const registerRecipient = (details) => post("/recipients", details);
export const readRecipient = (id, signal) =>
  api
    .get("/dmt/recipients/" + encodeURIComponent(id), { signal })
    .then((r) => r.data.data);
export const readVerifiedBankDestination = (
  recipientId,
  beneficiaryId,
  signal,
) =>
  api
    .get(
      `/dmt/recipients/${encodeURIComponent(recipientId)}/banks/${encodeURIComponent(beneficiaryId)}/destination`,
      { signal },
    )
    .then((r) => r.data.data);
export const saveBank = (details) => post("/banks", details);
export const archiveUnknownBank = (recipientId, bankId) =>
  api
    .delete(
      `/dmt/recipients/${encodeURIComponent(recipientId)}/banks/${encodeURIComponent(bankId)}`,
    )
    .then((r) => r.data.data);
export const searchBanks = (q, offset, signal) =>
  api
    .get("/dmt/banks", { params: { q, offset, limit: 20 }, signal })
    .then((r) => r.data.data);
export const quoteVerificationFee = (beneficiaryId, signal) =>
  api
    .get("/dmt/verification-fees/" + encodeURIComponent(beneficiaryId), {
      signal,
    })
    .then((r) => r.data.data);
export const recordVerification = (
  beneficiaryId,
  { chargePaise, schemeVersionId, feeWaived },
  retryUnknown = false,
) =>
  post("/verification-requests", {
    beneficiaryId,
    expectedChargePaise: chargePaise,
    expectedSchemeVersionId: schemeVersionId,
    expectedFeeWaived: feeWaived,
    ...(retryUnknown ? { retryUnknown: true } : {}),
  });
export const decideVerification = (beneficiaryId, attemptId, decision) =>
  post("/verification-decisions", { beneficiaryId, attemptId, decision });
export const previewDmtPayout = (terms) => post("/payout-preview", terms);
export const reviewDmtPayout = (terms, { id, fingerprint }) =>
  post("/payout-preview/review", { ...terms, id, fingerprint });
export const quoteDmtPayout = (
  terms,
  { id, fingerprint },
  fundingMode = "WALLET",
) => post("/payout-quotes", { ...terms, id, fingerprint, fundingMode });
export const payDmtPayout = (details, idempotencyKey) =>
  api
    .post("/dmt/payout-pay", details, {
      headers: { "Idempotency-Key": idempotencyKey },
    })
    .then((response) => response.data.data);
export const readDmtPayoutAttempt = (key, signal) =>
  api
    .get("/dmt/payout-attempts/" + encodeURIComponent(key), { signal })
    .then((response) => response.data.data);
export const readDmtPayout = (payoutId, signal, developmentUnfunded = false) =>
  api
    .get(
      (developmentUnfunded ? "/dmt/dev-payouts/" : "/payments/payouts/") +
        encodeURIComponent(payoutId),
      { signal },
    )
    .then((r) => r.data.data);
