import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  archiveUnknownBank,
  decideVerification,
  quoteVerificationFee,
  recordVerification,
  saveBank,
} from "../dmtApi.js";
import { dmtBankSaveError, dmtError } from "../utils/dmtErrors.js";
import { dmtBankRows, verificationOffer } from "./bankVerificationRules.js";

export default function useBankVerification({
  recipient,
  sessionTag,
  run,
  busy,
  setError,
  setNotice,
  requestFocus,
}) {
  const {
    recipientId,
    restricted,
    loading,
    data,
    revision,
    setRevision,
    showRecipient,
    searched,
  } = recipient;
  const context = useMemo(
    () => ({ recipientId, sessionTag }),
    [recipientId, sessionTag],
  );
  const bankContext = useRef(null);
  useLayoutEffect(() => {
    bankContext.current = context;
    return () => {
      bankContext.current = null;
    };
  }, [context]);
  const [bankPanel, setBankPanel] = useState(null);
  const [removingBankId, setRemovingBankId] = useState(null);
  const [bankError, setBankError] = useState("");
  const [verificationFee, setVerificationFee] = useState(null);
  const [feeRevision, setFeeRevision] = useState(0);
  const [verificationFeedback, setVerificationFeedback] = useState(null);
  const rows = dmtBankRows(data);
  const submissionEnabled =
    data?.capabilities?.verificationRequests === "SUBMISSION";
  const verificationAvailable =
    data?.capabilities?.verificationAvailable === true;
  const panel =
    !restricted && bankPanel?.context === context ? bankPanel : null;
  const addingBank = panel?.step === "add";
  const offer =
    panel?.step === "acceptance" && panel.revision === revision ? panel : null;
  const verifying =
    panel?.step === "verification" &&
    !loading &&
    data?.otherBanks.find((bank) => bank.id === panel.bankId);
  const removingBank =
    !restricted &&
    !loading &&
    data?.otherBanks.find(
      (bank) =>
        bank.id === removingBankId && bank.attempt?.status === "UNKNOWN",
    );
  const verifiedDetails =
    offer &&
    !loading &&
    data?.otherBanks.find(
      (bank) =>
        bank.id === offer.bankId &&
        verificationOffer(bank)?.id === offer.attemptId,
    );
  const verificationError =
    verificationFeedback?.context === context ? verificationFeedback.error : "";
  const setVerificationError = (error) =>
    setVerificationFeedback(error ? { context, error } : null);
  const verifyingId = verifying?.id;
  useEffect(() => {
    if (!verifyingId || !submissionEnabled || !verificationAvailable) return;
    const controller = new AbortController();
    quoteVerificationFee(verifyingId, controller.signal).then(
      (fee) => {
        if (!controller.signal.aborted)
          setVerificationFee({ bankId: verifyingId, fee });
      },
      (failure) => {
        if (!controller.signal.aborted)
          setVerificationFee({ bankId: verifyingId, error: dmtError(failure) });
      },
    );
    return () => controller.abort();
  }, [
    verifyingId,
    submissionEnabled,
    verificationAvailable,
    context,
    feeRevision,
  ]);
  function add(details) {
    setBankError("");
    void run(
      async () => {
        const saved = await saveBank({
          recipientId,
          ...details,
        });
        if (bankContext.current !== context) return;
        setBankPanel(null);
        showRecipient(saved.recipient, searched);
        requestFocus(saved.bank.id);
        setNotice("Bank saved. Check its verification status below.");
      },
      (failure) => {
        if (bankContext.current === context)
          setBankError(dmtBankSaveError(failure));
      },
    );
  }

  function refreshVerification(bankId, nextOffer = null) {
    setBankPanel(
      nextOffer && {
        ...nextOffer,
        step: "acceptance",
        context,
        revision: revision + 1,
      },
    );
    setVerificationError("");
    requestFocus(bankId);
    setRevision(revision + 1);
  }

  function closeBankPanel() {
    if (busy) return;
    setBankPanel(null);
    setVerificationError("");
  }

  function submitVerification() {
    const id = verifying.id;
    setVerificationError("");
    void run(
      async () => {
        const { attemptId } = await recordVerification(
          id,
          verificationFee.fee,
          verifying.attempt?.status === "UNKNOWN",
        );
        if (bankContext.current === context)
          refreshVerification(id, { bankId: id, attemptId });
      },
      (failure) => {
        if (bankContext.current !== context) return;
        const code = failure?.response?.data?.code;
        if (
          [
            "ACCOUNT_VERIFICATION_QUOTE_CHANGED",
            "ACCOUNT_VERIFICATION_QUOTE_EXPIRED",
            "DMT_VERIFICATION_INSUFFICIENT_FUNDS",
            "DMT_VERIFICATION_SCHEME_UNAVAILABLE",
            "ACCOUNT_VERIFICATION_INELIGIBLE",
            "NOT_CONFIGURED",
          ].includes(code)
        ) {
          setVerificationFee(null);
          setVerificationError(dmtError(failure));
          return;
        }
        refreshVerification(id);
        setVerificationError(dmtError(failure));
      },
    );
  }

  function removeUnknownBank() {
    if (!removingBank) return;
    const id = removingBank.id;
    void run(async () => {
      const recipient = await archiveUnknownBank(recipientId, id);
      if (bankContext.current !== context) return;
      setRemovingBankId(null);
      showRecipient(recipient, searched);
      requestFocus("banks");
      setNotice(
        "Bank removed from your saved list. The earlier verification record remains on file.",
      );
    });
  }

  function resolveVerification(decision) {
    const { bankId: id, attemptId } = offer;
    setVerificationError("");
    void run(
      async () => {
        const result = await decideVerification(id, attemptId, decision);
        if (bankContext.current !== context) return;
        refreshVerification(id);
        if (decision === "accept" && result?.status === "VERIFIED")
          setNotice("Verified bank details accepted.");
        else if (decision === "decline" && result?.status === "DECLINED")
          setNotice("Verified bank details declined.");
        else
          setVerificationError(
            "The bank verification decision could not be confirmed. Check the saved bank status.",
          );
      },
      (failure) => {
        if (bankContext.current !== context) return;
        const code = failure?.response?.data?.code;
        if (code === "DMT_VERIFICATION_UNAVAILABLE" || code === "NOT_FOUND")
          refreshVerification(id);
        setVerificationError(dmtError(failure));
      },
    );
  }

  function resetBank(clearFee = false) {
    setBankError("");
    setBankPanel(null);
    if (clearFee) setVerificationFee(null);
  }
  function openAddBank() {
    setBankError("");
    setError("");
    setNotice("");
    setVerificationError("");
    setBankPanel({ context, step: "add" });
  }
  function handleBankAction(action, bank) {
    if (action === "Review verified details")
      setBankPanel({
        context,
        step: "acceptance",
        revision,
        bankId: bank.id,
        attemptId: bank.attempt.id,
      });
    else if (action === "Check status") refreshVerification(bank.id);
    else {
      setVerificationFee(null);
      setBankPanel({
        context,
        step: "verification",
        bankId: bank.id,
      });
    }
  }
  function recheckFee() {
    setVerificationError("");
    setVerificationFee(null);
    setFeeRevision((value) => value + 1);
  }
  return {
    rows,
    addingBank,
    bankError,
    setBankError,
    add,
    openAddBank,
    resetBank,
    handleBankAction,
    removingBank,
    setRemovingBankId,
    removeUnknownBank,
    verifying,
    verifiedDetails,
    verificationError,
    setVerificationError,
    verificationFee,
    submissionEnabled,
    verificationAvailable,
    closeBankPanel,
    submitVerification,
    resolveVerification,
    refreshVerification,
    recheckFee,
  };
}
