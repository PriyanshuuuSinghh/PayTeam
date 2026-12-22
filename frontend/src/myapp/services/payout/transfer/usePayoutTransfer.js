import { useEffect, useRef, useState } from "react";
import {
  payDmtPayout,
  previewDmtPayout,
  readDmtPayoutAttempt,
  readVerifiedBankDestination,
} from "../dmtApi.js";
import { dmtInvoicePath } from "../transaction/dmtInvoice.js";
import { payoutSubmissionBlock } from "../utils/dmtValidation.js";
import { dmtError } from "../utils/dmtErrors.js";
import { dmtStatusBadge } from "../bank/bankVerificationRules.js";
import {
  rememberPayoutAttempt,
  storedPayoutAttempt,
  clearPayoutAttempt,
  storageFailure,
} from "./payoutAttemptStorage.js";
import usePayoutLocation from "./usePayoutLocation.js";

const staleTerms = new Set([
  "DMT_PREVIEW_CHANGED",
  "DMT_PREVIEW_EXPIRED",
  "PAYOUT_QUOTE_CHANGED",
  "PAYOUT_QUOTE_EXPIRED",
]);
const rejectedAttempts = new Set([
  ...staleTerms,
  "PAYOUT_INSUFFICIENT_FUNDS",
  "PAYOUT_ELIGIBILITY_INSUFFICIENT",
  "PAYOUT_LIMIT_EXCEEDED",
  "PAYOUT_POLICY_BLOCKED",
  "DMT_TRANSFER_BELOW_MINIMUM",
  "DMT_BANK_UNVERIFIED",
]);

// The accepted preview survives an uncertain send. Persist only its recovery key and scope.
export async function executePayout({
  payout,
  userId,
  recipientId,
  bankId,
  recipientNumber,
  email,
  location,
  activeAttemptKey,
  attemptRef,
  onPrepared,
  setPayoutProgress,
}) {
  setPayoutProgress("Preparing the payout request…");
  let attempt = attemptRef.current;
  if (!attempt || attempt.previewId !== payout.review.id) {
    attempt = {
      previewId: payout.review.id,
      fingerprint: payout.review.fingerprint,
      key: activeAttemptKey || crypto.randomUUID(),
    };

    const record = rememberPayoutAttempt(
      userId,
      attempt.key,
      recipientId,
      bankId,
    );
    attemptRef.current = attempt;
    onPrepared(record);
  }
  setPayoutProgress(
    "Sending the payout request. Keep this page open while PayTeam checks its status…",
  );
  const result = await payDmtPayout(
    {
      previewId: attempt.previewId,
      fingerprint: attempt.fingerprint,
      mode: payout.terms.mode,
      recipientNumber: recipientNumber.slice(3),
      emailId: email.trim(),
      ...location,
    },
    attempt.key,
  );

  if (!result?.payoutId) throw new Error("Payout reference missing");
  return result;
}

export async function recoverPayout(priorAttempt, recipientId, bankId) {
  try {
    const previous = await readDmtPayoutAttempt(priorAttempt.key);
    if (!previous?.payoutId) throw new Error("Payout reference unavailable");

    return previous;
  } catch (failure) {
    if (
      failure?.response?.status === 404 &&
      failure.response.data?.code === "NOT_FOUND" &&
      priorAttempt.recipientId === recipientId &&
      priorAttempt.bankId === bankId
    )
      return null;
    throw failure;
  }
}

export default function usePayoutTransfer({
  recipient,
  rows,
  sessionTag,
  user,
  params,
  setParams,
  navigate,
  run,
  setError,
  setNotice,
}) {
  const { recipientId, restricted, loading, data, revision, searched } =
    recipient;
  const location = usePayoutLocation();
  const { payoutLocation } = location;
  const [bankId, selectBank] = useState(() => params.get("bank") ?? "");
  const [payout, setPayout] = useState(null);
  const [payoutProgress, setPayoutProgress] = useState("");
  const [payoutEmail, setPayoutEmail] = useState("");
  const payoutAttempt = useRef(null);
  const [activeAttemptKey, setActiveAttemptKey] = useState(null);
  const [priorAttempt, setPriorAttempt] = useState(() =>
    storedPayoutAttempt(user?.id),
  );
  useEffect(() => {
    setPriorAttempt(storedPayoutAttempt(user?.id));
  }, [user?.id]);
  const [destination, setDestination] = useState(null);
  const previewModes = data?.capabilities?.previewModes ?? [];
  const payoutModes = data?.capabilities?.payoutModes ?? [];
  const selected =
    !loading &&
    !restricted &&
    data?.verifiedBanks.find((bank) => bank.id === bankId);
  // The raw verified-bank payload can omit status. Use the same normalized row
  // that the saved-bank cards displ  ay, without changing payout eligibility.
  const selectedBadge = selected
    ? dmtStatusBadge(rows.find((bank) => bank.id === selected.id) ?? selected)
    : null;
  const relevantAttempt =
    priorAttempt?.recipientId === recipientId &&
    String(priorAttempt?.bankId) === String(selected?.id)
      ? priorAttempt
      : null;
  const previousAttemptBlocksPay = Boolean(
    priorAttempt && (!relevantAttempt || relevantAttempt.key !== activeAttemptKey),
  );
  const payoutBlock =
    payout && selected
      ? payoutSubmissionBlock({
          modeAvailable: payoutModes.includes(payout.terms.mode),
          previousAttempt: previousAttemptBlocksPay,
          email: payoutEmail,
          location: payoutLocation,
          recipientNumber: searched,
          verifiedDestination:
            destination?.bankId === selected.id && Boolean(destination.details),
        })
      : "";
  const selectedId = selected?.id;
  useEffect(() => {
    if (!recipientId || !selectedId) {
      setDestination(null);
      return;
    }
    const controller = new AbortController();
    setDestination(null);
    readVerifiedBankDestination(
      recipientId,
      selectedId,
      controller.signal,
    ).then(
      (details) => {
        if (!controller.signal.aborted)
          setDestination({ bankId: selectedId, details });
      },
      (failure) => {
        if (!controller.signal.aborted)
          setDestination({ bankId: selectedId, error: dmtError(failure) });
      },
    );
    return () => controller.abort();
  }, [recipientId, selectedId, sessionTag, revision]);
  function selectBankForReview(id) {
    payoutAttempt.current = null;
    setActiveAttemptKey(null);
    selectBank(id);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("bank", id);
        else next.delete("bank");
        return next;
      },
      { replace: !id },
    );
  }

  function resetSelection() {
    selectBank("");
    setPayout(null);
    setDestination(null);
  }
  function openBank(id) {
    selectBankForReview(id);
    setPayout(null);
  }
  function close() {
    openBank("");
    setError("");
  }
  function resetPreview() {
    setPayout(null);
    setActiveAttemptKey(null);
  }
  function preview(amount, mode) {
    const terms = { recipientId, beneficiaryId: selected.id, amount, mode };
    setPayout(null);
    void run(async () =>
      setPayout({ terms, review: await previewDmtPayout(terms) }),
    );
  }
  function refreshPreview() {
    if (priorAttempt) {
      setError("Check the previous payout before refreshing the preview.");
      return;
    }
    void run(async () => {
      try {
        const review = await previewDmtPayout(payout.terms);
        setPayout({ terms: payout.terms, review });
        setActiveAttemptKey(null);
        payoutAttempt.current = null;
        setNotice("Preview refreshed. Review the updated charges before paying.");
      } catch (failure) {
        setPayout(null);
        throw failure;
      }
    });
  }
  function forgetAttempt() {
    clearPayoutAttempt(user.id);
    setPriorAttempt(null);
  }
  function openReceipt(result) {
    if (["SUCCESS", "FAILED", "CANCELLED"].includes(result.status))
      forgetAttempt();
    navigate(dmtInvoicePath(result.payoutId));
  }

  function submitPayout() {
    if (!payout || !selected) return;
    if (payoutBlock) {
      setError(payoutBlock);
      return;
    }
    void run(
      async () => {
        const result = await executePayout({
          payout,
          userId: user.id,
          recipientId,
          bankId: selected.id,
          recipientNumber: searched,
          email: payoutEmail,
          location: payoutLocation,
          activeAttemptKey,
          attemptRef: payoutAttempt,
          setPayoutProgress,
          onPrepared(record) {
            setActiveAttemptKey(record.key);
            setPriorAttempt(record);
          },
        });

        setPayoutProgress("Payout recorded. Opening its status…");
        openReceipt(result);
      },
      (failure) => {
        setPayoutProgress("");
        const code = failure?.response?.data?.code;

        if (staleTerms.has(code)) {
          payoutAttempt.current = null;
          resetPreview();
        }
        if (rejectedAttempts.has(code) && user?.id) forgetAttempt();
        setError(
          failure?.message === storageFailure
            ? failure.message
            : !failure?.response && payoutAttempt.current
              ? "PayTeam could not confirm the payout result. Check the previous attempt before sending another transfer."
              : dmtError(failure),
        );
      },
    );
  }

  function checkPreviousPayout() {
    if (!priorAttempt) return;
    void run(
      async () => {
        const previous = await recoverPayout(
          priorAttempt,
          recipientId,
          selected?.id,
        );
        if (previous) openReceipt(previous);
        else {
          setActiveAttemptKey(priorAttempt.key);
          setError(
            "No payout was recorded for this request key. You can retry Pay for this bank; PayTeam will reuse the same key.",
          );
        }
      },
      () => {
        setError(
          "PayTeam could not confirm the earlier payout. Open its original bank or contact support before starting another transfer.",
        );
      },
    );
  }

  return {
    selected,
    selectedBadge,
    payout,
    payoutProgress,
    destination,
    previewModes,
    payoutModes,
    previousAttemptBlocksPay,
    payoutBlock,
    payoutEmail,
    location,
    openBank,
    resetSelection,
    close,
    resetPreview,
    preview,
    refreshPreview,
    refreshBlocked: Boolean(priorAttempt),
    checkPreviousPayout,
    submitPayout,
    editAmount() {
      resetPreview();
      setNotice("");
    },
    changeEmail(value) {
      setPayoutEmail(value);
      setError("");
    },
  };
}
