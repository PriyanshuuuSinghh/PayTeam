import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";
import { useAuth } from "../../auth/useAuth.js";
import {
  archiveUnknownBank,
  decideVerification,
  lookupRecipient,
  payDmtPayout,
  previewDmtPayout,
  quoteDmtPayout,
  quoteVerificationFee,
  readDmtPayoutAttempt,
  readRecipient,
  readVerifiedBankDestination,
  recordVerification,
  registerRecipient,
  reviewDmtPayout,
  saveBank,
} from "./dmtApi";
import { dmtInvoicePath } from "./dmtInvoice";
import {
  bankRowAction,
  dmtBankRows,
  dmtBankSaveError,
  dmtError,
  dmtReviewCharges,
  dmtStatusBadge,
  formatDmtPaise,
  payoutSubmissionBlock,
  verificationOffer,
  verificationStatus,
} from "./dmtJourney";
import DmtBankForm from "./DmtBankForm";
import DmtVerificationOffer from "./DmtVerificationOffer";
import DmtRecipientForm from "./DmtRecipientForm";
import FormDialog from "../../../components/workspace/FormDialog";
import "../add-money/addMoney.css";
import "./payout.css";

const field =
  "w-full rounded-xl border border-current/20 bg-[var(--payteam-field)] px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--payteam-focus)]";
const primary =
  "rounded-xl bg-[var(--payteam-action)] px-4 py-2.5 font-semibold text-white hover:bg-[var(--payteam-action-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60";

function normalizeRecipientNumber(value) {
  const digits = String(value ?? "").replace(/[\s()-]/g, "");
  return /^([6-9]\d{9})$/.test(digits) ? `+91${digits}` : "";
}

function rememberedRecipientNumber(id) {
  try {
    return id
      ? sessionStorage.getItem(`payteam.dmt.recipient.${id}`) || undefined
      : undefined;
  } catch {
    return undefined;
  }
}

function rememberRecipientNumber(id, number) {
  if (!id || !number) return;
  try {
    sessionStorage.setItem(`payteam.dmt.recipient.${id}`, number);
  } catch {
    /* The saved record remains usable without this display hint. */
  }
}

const attemptStorageKey = (userId) => `payteam.dmt.payout-attempt.${userId}`;
function storedPayoutAttempt(userId) {
  try {
    return userId
      ? JSON.parse(sessionStorage.getItem(attemptStorageKey(userId)))
      : null;
  } catch {
    return null;
  }
}

function BankDetails({ bank }) {
  return (
    <div>
      <p className="font-medium">
        {bank.bankName || "Saved bank"} · {bank.maskedAccount}
      </p>
      <p>IFSC {bank.ifsc || "unavailable"}</p>
      {bank.accountHolderName && (
        <p>
          {bank.status === "NOT_VERIFIED" ? "Entered holder" : "Account holder"}{" "}
          {bank.accountHolderName}
        </p>
      )}
    </div>
  );
}

export default function DmtPayoutPage() {
  const { sessionTag, user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const recipientId = params.get("recipient");
  const [loaded, setLoaded] = useState(null);
  const [revision, setRevision] = useState(0);
  const responseSnapshot = useRef(null);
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
  useEffect(() => {
    if (!recipientId) return;
    const response = responseSnapshot.current;
    if (
      response?.recipientId === recipientId &&
      response.sessionTag === sessionTag &&
      response.revision === revision
    ) {
      responseSnapshot.current = null;
      return;
    }
    const controller = new AbortController();
    readRecipient(recipientId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setLoaded((previous) => ({
            recipientId,
            sessionTag,
            revision,
            data,
            recipientNumber:
              previous?.recipientId === recipientId &&
              previous?.sessionTag === sessionTag
                ? previous.recipientNumber
                : rememberedRecipientNumber(recipientId),
          }));
      },
      (error) => {
        if (!controller.signal.aborted)
          setLoaded((previous) => ({
            recipientId,
            sessionTag,
            revision,
            error,
            recipientNumber:
              previous?.recipientId === recipientId &&
              previous?.sessionTag === sessionTag
                ? previous.recipientNumber
                : undefined,
          }));
      },
    );
    return () => controller.abort();
  }, [recipientId, sessionTag, revision]);
  const [bankId, selectBank] = useState(() => params.get("bank") ?? "");
  const [bankPanel, setBankPanel] = useState(null);
  const [removingBankId, setRemovingBankId] = useState(null);
  const [registering, setRegistering] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [registrationFieldErrors, setRegistrationFieldErrors] = useState({});
  const [registrationValues, setRegistrationValues] = useState({
    fullName: "",
    city: "",
    dateOfBirth: "",
  });
  const [mobile, setMobile] = useState("");
  const [mobileError, setMobileError] = useState("");
  const [fundingMode, setFundingMode] = useState("WALLET");
  const [editingRecipient, setEditingRecipient] = useState(false);
  const [focusRequest, setFocusRequest] = useState(null);
  const [bankError, setBankError] = useState("");
  const [payout, setPayout] = useState(null);
  const [payoutProgress, setPayoutProgress] = useState("");
  const [payoutEmail, setPayoutEmail] = useState("");
  const emailValue = payoutEmail;
  const [payoutLocation, setPayoutLocation] = useState(null);
  const [locationError, setLocationError] = useState("");
  const [locating, setLocating] = useState(false);
  const payoutAttempt = useRef(null);
  const [activeAttemptKey, setActiveAttemptKey] = useState(null);
  const [priorAttempt, setPriorAttempt] = useState(() =>
    storedPayoutAttempt(user?.id),
  );
  useEffect(() => {
    setPriorAttempt(storedPayoutAttempt(user?.id));
  }, [user?.id]);
  const [destination, setDestination] = useState(null);
  const [verificationFee, setVerificationFee] = useState(null);
  const [feeRevision, setFeeRevision] = useState(0);
  const [verificationFeedback, setVerificationFeedback] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const lookupSequence = useRef(0);
  const rowTrigger = useRef(null);
  const recipientTrigger = useRef(null);
  const addBankTrigger = useRef(null);
  const mobileInput = useRef(null);
  const banksHeading = useRef(null);
  const bankSearchInput = useRef(null);
  const savedAction = useRef(null);
  const focused = useRef(null);
  const snapshot =
    loaded?.recipientId === recipientId && loaded?.sessionTag === sessionTag
      ? loaded
      : null;
  const loading = Boolean(recipientId && snapshot?.revision !== revision);
  const data = snapshot?.data;
  const searched = snapshot?.recipientNumber;
  const rows = dmtBankRows(data);
  const previewModes = data?.capabilities?.previewModes ?? [];
  const payoutModes = data?.capabilities?.payoutModes ?? [];
  const submissionEnabled =
    data?.capabilities?.verificationRequests === "SUBMISSION";
  const verificationAvailable =
    data?.capabilities?.verificationAvailable === true;
  const selected =
    !loading && data?.verifiedBanks.find((bank) => bank.id === bankId);
  const relevantAttempt =
    priorAttempt?.recipientId === recipientId &&
    String(priorAttempt?.bankId) === String(selected?.id)
      ? priorAttempt
      : null;
  const previousAttemptBlocksPay = Boolean(
    relevantAttempt && relevantAttempt.key !== activeAttemptKey,
  );
  const payoutBlock =
    payout && selected
      ? payoutSubmissionBlock({
          modeAvailable: payoutModes.includes(payout.terms.mode),
          previousAttempt: previousAttemptBlocksPay,
          fundingMode,
          developmentAvailable: Boolean(
            data?.capabilities?.developmentUnfunded,
          ),
          email: payoutEmail,
          location: payoutLocation,
          recipientNumber: searched,
          verifiedDestination:
            destination?.bankId === selected.id && Boolean(destination.details),
        })
      : "";
  const panel = bankPanel?.context === context ? bankPanel : null;
  const addingBank = panel?.step === "add";
  const offer =
    panel?.step === "acceptance" && panel.revision === revision ? panel : null;
  const verifying =
    panel?.step === "verification" &&
    !loading &&
    data?.otherBanks.find((bank) => bank.id === panel.bankId);
  const removingBank =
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
  const recipientStep = editingRecipient || !data?.recipientId;
  useEffect(() => {
    if (!recipientId || !selected) {
      setDestination(null);
      return;
    }
    const controller = new AbortController();
    setDestination(null);
    readVerifiedBankDestination(
      recipientId,
      selected.id,
      controller.signal,
    ).then(
      (details) => {
        if (!controller.signal.aborted)
          setDestination({ bankId: selected.id, details });
      },
      (failure) => {
        if (!controller.signal.aborted)
          setDestination({ bankId: selected.id, error: dmtError(failure) });
      },
    );
    return () => controller.abort();
  }, [recipientId, selected?.id, sessionTag, revision]);
  const step = selected ? "Review" : recipientStep ? "Recipient" : "Bank";
  const requestFocus = (target) => setFocusRequest({ target });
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

  function locatePayout() {
    if (!navigator.geolocation) {
      setLocationError("Location is unavailable in this browser.");
      return;
    }
    setLocating(true);
    setLocationError("");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setPayoutLocation({
          latitude: position.coords.latitude.toFixed(8),
          longitude: position.coords.longitude.toFixed(8),
        });
        setLocating(false);
      },
      () => {
        setLocationError(
          "Location permission is required to initiate this payout.",
        );
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 },
    );
  }

  function submitPayout() {
    if (!payout || !selected) return;
    if (payoutBlock) {
      setError(payoutBlock);
      return;
    }
    void run(
      async () => {
        setPayoutProgress("Rechecking the bank, amount and charges…");
        let attempt = payoutAttempt.current;
        if (!attempt || attempt.previewId !== payout.review.id) {
          const reviewed = await reviewDmtPayout(payout.terms, payout.review);
          setPayoutProgress("Preparing the payout request…");
          const quote = await quoteDmtPayout(
            payout.terms,
            reviewed,
            fundingMode,
          );
          if (quote.fundingMode !== fundingMode)
            throw new Error("Payout funding choice changed. Review again.");
          attempt = {
            previewId: payout.review.id,
            quote,
            key: activeAttemptKey || crypto.randomUUID(),
          };
          try {
            sessionStorage.setItem(
              attemptStorageKey(user.id),
              JSON.stringify({
                key: attempt.key,
                recipientId,
                bankId: selected.id,
              }),
            );
          } catch {
            throw new Error(
              "Payout request could not be saved in this browser. Enable session storage and try again.",
            );
          }
          payoutAttempt.current = attempt;
          setActiveAttemptKey(attempt.key);
          const remembered = {
            key: attempt.key,
            recipientId,
            bankId: selected.id,
          };
          setPriorAttempt(remembered);
        }
        setPayoutProgress(
          "Sending the payout request. Keep this page open while PayTeam checks its status…",
        );
        const result = await payDmtPayout(
          {
            quoteId: attempt.quote.id,
            fingerprint: attempt.quote.fingerprint,
            mode: payout.terms.mode,
            recipientNumber: searched.slice(3),
            emailId: emailValue.trim(),
            ...payoutLocation,
          },
          attempt.key,
        );
        if (!result?.payoutId) throw new Error("Payout reference missing");
        if (["SUCCESS", "FAILED", "CANCELLED"].includes(result.status)) {
          sessionStorage.removeItem(attemptStorageKey(user.id));
          setPriorAttempt(null);
        }
        setPayoutProgress("Payout recorded. Opening its status…");
        navigate(dmtInvoicePath(result.payoutId, result.developmentUnfunded));
      },
      (failure) => {
        setPayoutProgress("");
        const code = failure?.response?.data?.code;
        if (
          [
            "DMT_PREVIEW_CHANGED",
            "DMT_PREVIEW_EXPIRED",
            "PAYOUT_QUOTE_CHANGED",
            "PAYOUT_QUOTE_EXPIRED",
          ].includes(code)
        ) {
          payoutAttempt.current = null;
          setActiveAttemptKey(null);
          setPayout(null);
        }
        if (
          [
            "DMT_PREVIEW_CHANGED",
            "DMT_PREVIEW_EXPIRED",
            "PAYOUT_QUOTE_CHANGED",
            "PAYOUT_QUOTE_EXPIRED",
            "PAYOUT_INSUFFICIENT_FUNDS",
            "PAYOUT_ELIGIBILITY_INSUFFICIENT",
            "PAYOUT_LIMIT_EXCEEDED",
            "PAYOUT_POLICY_BLOCKED",
            "DMT_TRANSFER_BELOW_MINIMUM",
            "DMT_BANK_UNVERIFIED",
          ].includes(code) &&
          user?.id
        ) {
          sessionStorage.removeItem(attemptStorageKey(user.id));
          setPriorAttempt(null);
        }
        setError(
          failure?.message ===
            "Payout request could not be saved in this browser. Enable session storage and try again."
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
        const previous = await readDmtPayoutAttempt(priorAttempt.key);
        if (!previous?.payoutId)
          throw new Error("Payout reference unavailable");
        if (["SUCCESS", "FAILED", "CANCELLED"].includes(previous.status)) {
          sessionStorage.removeItem(attemptStorageKey(user.id));
          setPriorAttempt(null);
        }
        navigate(
          dmtInvoicePath(previous.payoutId, previous.developmentUnfunded),
        );
      },
      (failure) => {
        if (
          failure?.response?.status === 404 &&
          failure?.response?.data?.code === "NOT_FOUND" &&
          priorAttempt.recipientId === recipientId &&
          priorAttempt.bankId === selected?.id
        ) {
          setActiveAttemptKey(priorAttempt.key);
          setError(
            "No payout was recorded for this request key. You can retry Pay for this bank; PayTeam will reuse the same key.",
          );
        } else {
          setError(
            "PayTeam could not confirm the earlier payout. Open its original bank or contact support before starting another transfer.",
          );
        }
      },
    );
  }

  useEffect(() => {
    if (
      !focusRequest ||
      focused.current === focusRequest ||
      busy ||
      loading ||
      verifiedDetails
    )
      return;
    const frame = requestAnimationFrame(() => {
      const { target } = focusRequest;
      const destination =
        target === "recipient"
          ? mobileInput.current
          : savedAction.current?.disabled
            ? banksHeading.current
            : (savedAction.current ?? banksHeading.current);
      destination?.focus({ preventScroll: true });
      destination?.scrollIntoView({ block: "nearest" });
      if (document.activeElement === destination)
        focused.current = focusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, busy, loading, recipientId, verifiedDetails]);

  async function run(
    work,
    onFailure = (failure) => setError(dmtError(failure)),
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (failure) {
      onFailure(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function showRecipient(value, recipientNumber) {
    const nextRevision = revision + 1;
    setRevision(nextRevision);
    const response = {
      recipientId: value.recipientId,
      sessionTag,
      revision: nextRevision,
      data: value,
      recipientNumber,
    };
    rememberRecipientNumber(value.recipientId, recipientNumber);
    responseSnapshot.current = response;
    setLoaded(response);
    if (
      value.recipientId !== recipientId ||
      (!value.recipientId && recipientId)
    )
      setParams(value.recipientId ? { recipient: value.recipientId } : {});
  }

  function lookup(event) {
    event.preventDefault();
    const number = normalizeRecipientNumber(mobile);
    if (!number) {
      setMobileError("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    setMobileError("");
    const sequence = ++lookupSequence.current;
    void run(
      async () => {
        const result = await lookupRecipient(number);
        if (sequence !== lookupSequence.current) return;
        selectBankForReview("");
        setBankPanel(null);
        setRegistering(!result.recipientId);
        if (!result.recipientId)
          setRegistrationValues((current) =>
            current.mobile === number
              ? current
              : { fullName: "", city: "", dateOfBirth: "", mobile: number },
          );
        setRegistrationError("");
        setRegistrationFieldErrors({});
        setEditingRecipient(false);
        setBankError("");
        setPayout(null);
        showRecipient(result, number);
        if (result.recipientId) requestFocus("banks");
      },
      (failure) => {
        if (sequence === lookupSequence.current) setError(dmtError(failure));
      },
    );
  }

  function register(details) {
    setRegistrationError("");
    setRegistrationFieldErrors({});
    void run(
      async () => {
        let recipient;
        try {
          recipient = await registerRecipient(details);
        } catch (failure) {
          if (
            failure?.response?.data?.code !== "DMT_RECIPIENT_ALREADY_REGISTERED"
          )
            throw failure;
          recipient = await lookupRecipient(details.recipientNumber);
          if (!recipient?.recipientId) throw failure;
        }
        setRegistering(false);
        showRecipient(recipient, details.recipientNumber);
        requestFocus("banks");
        setNotice("Recipient registered. You can add a bank now.");
      },
      (failure) => {
        const code = failure?.response?.data?.code;
        const fieldName =
          code === "DMT_RECIPIENT_NAME_INVALID"
            ? "fullName"
            : code === "DMT_RECIPIENT_CITY_INVALID"
              ? "city"
              : code === "DMT_RECIPIENT_DOB_INVALID"
                ? "dateOfBirth"
                : "";
        if (fieldName)
          setRegistrationFieldErrors({ [fieldName]: dmtError(failure) });
        else setRegistrationError(dmtError(failure));
      },
    );
  }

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

  return (
    <div className="pt-pay-workspace pt-pay-wizard pt-pay-payout" data-step={step}>
      <header className="pt-pay-payout-heading">
        <SeamlessBack to="/user/dashboard" label="Back to dashboard" />
        <div>
          <div className="pt-pay-eyebrow">PAYTEAM / PAYOUT</div>
          <h1>Payout</h1>
          <p>Send money to a saved recipient using their mobile number.</p>
        </div>
      </header>
      <nav className="pt-pay-wizard-progress" aria-label="Payout progress">
        <ol>
          {["Recipient", "Bank account", "Review"].map((label, index) => {
            const currentStep = step === "Bank" ? "Bank account" : step;
            const active = currentStep === label;
            const complete =
              ["Recipient", "Bank account", "Review"].indexOf(currentStep) > index;
            return (
              <li
                key={label}
                aria-current={active ? "step" : undefined}
                data-active={active}
                data-complete={complete}
              >
                <span className="pt-pay-wizard-number" aria-hidden="true">
                  {complete ? "✓" : index + 1}
                </span>
                <span>{label}</span>
              </li>
            );
          })}
        </ol>
      </nav>
      {recipientStep && !loading && (
        <section className="ptg-panel pt-pay-gateway-panel pt-pay-step-enter pt-pay-payout-card">
          <div className="pt-pay-gateway-heading">
            <div>
              <h2>Recipient</h2>
              <p className="pt-pay-muted">
                Enter the recipient's mobile number to find their saved bank accounts.
              </p>
            </div>
          </div>
          <form className="pt-pay-payout-form" onSubmit={lookup}>
            <fieldset>
              <label className="block text-sm font-semibold" htmlFor="dmt-recipient-mobile">
                Mobile Number
              </label>
              <div className="pt-pay-input">
                <input
                  id="dmt-recipient-mobile"
                  ref={mobileInput}
                  name="number"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="Enter mobile number"
                  maxLength={20}
                  value={mobile}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMobile(value);
                    setMobileError("");
                    lookupSequence.current++;
                    setError("");
                    setNotice("");
                    setLoaded(null);
                    setRegistrationValues({
                      fullName: "",
                      city: "",
                      dateOfBirth: "",
                    });
                    setRegistering(false);
                    setRegistrationError("");
                    setRegistrationFieldErrors({});
                    setBankError("");
                    selectBank("");
                    setParams(
                      (current) => {
                        const next = new URLSearchParams(current);
                        next.delete("recipient");
                        next.delete("bank");
                        return next;
                      },
                      { replace: true },
                    );
                    setBankPanel(null);
                    setVerificationFee(null);
                    setPayout(null);
                    setDestination(null);
                }}
                  aria-invalid={Boolean(mobileError)}
                  aria-describedby={mobileError ? "dmt-mobile-error" : undefined}
                />
              </div>
              <div className="pt-pay-payout-actions">
                <button
                  type="button"
                  className="ptg-pill pt-pay-payout-clear"
                  disabled={busy || !mobile}
                  onClick={() => {
                    setMobile("");
                    setMobileError("");
                    setError("");
                    setNotice("");
                    setLoaded(null);
                    setRegistrationValues({
                      fullName: "",
                      city: "",
                      dateOfBirth: "",
                    });
                    setRegistering(false);
                    setRegistrationError("");
                    setRegistrationFieldErrors({});
                    setBankError("");
                    selectBank("");
                    setParams(
                      (current) => {
                        const next = new URLSearchParams(current);
                        next.delete("recipient");
                        next.delete("bank");
                        return next;
                      },
                      { replace: true },
                    );
                    setBankPanel(null);
                    setVerificationFee(null);
                    setPayout(null);
                    setDestination(null);
                  }}
                >
                  Clear
                </button>
                <button
                  ref={recipientTrigger}
                  className="pt-pay-primary pt-pay-payout-submit"
                  type="submit"
                  disabled={busy}
                >
                  {busy ? "Finding banks…" : "Submit"}
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </fieldset>
          </form>
          {mobileError && (
            <p id="dmt-mobile-error" role="alert">
              {mobileError}
            </p>
          )}
          {error && (
            <div role="alert" className="space-y-2">
              <p>{error}</p>
              <button
                className="ptg-pill"
                type="button"
                disabled={busy}
                onClick={() => {
                  const form = mobileInput.current?.form;
                  form?.requestSubmit();
                }}
              >
                Retry
              </button>
            </div>
          )}
          {editingRecipient && data && (
            <SeamlessBack
              label="Back to saved banks"
              disabled={busy}
              onClick={() => {
                setEditingRecipient(false);
                setError("");
                requestFocus("banks");
              }}
            />
          )}
        </section>
      )}
      {loading && (
        <p className="ptg-panel" role="status">
          Loading saved banks…
        </p>
      )}
      {error && !verifying && !selected && !verifiedDetails && (
        <p className="ptg-panel" role="alert">
          {error}
        </p>
      )}
      {notice && !selected && (
        <p className="text-sm font-medium" role="status">
          {notice}
        </p>
      )}
      {snapshot?.error && !loading && (
        <div className="ptg-panel space-y-2">
          <p role="alert">{dmtError(snapshot.error)}</p>
          <button
            className="ptg-pill"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            Retry loading saved banks
          </button>
        </div>
      )}
      {!recipientStep && (
        <section className="ptg-panel space-y-4">
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-current/15 bg-[var(--payteam-field)] p-3"
            aria-label="Selected recipient"
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--payteam-muted)]">
                Recipient
              </p>
              <p className="break-words font-semibold">
                {searched || "Mobile unavailable"}
              </p>
              {data.recipientDetails && (
                <p className="text-sm text-[var(--payteam-muted)]">
                  {data.recipientDetails.fullName}
                  {data.recipientDetails.city
                    ? ` · ${data.recipientDetails.city}`
                    : ""}
                </p>
              )}
            </div>
            <button
              className="ptg-pill shrink-0"
              type="button"
              disabled={busy}
              onClick={() => {
                setEditingRecipient(true);
                setError("");
                setNotice("");
                setVerificationError("");
                requestFocus("recipient");
              }}
            >
              Change recipient
            </button>
          </div>
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h2
              ref={banksHeading}
              tabIndex={-1}
              className="text-xl font-semibold"
            >
              Saved bank accounts
            </h2>
            <button
              ref={addBankTrigger}
              className={primary}
              type="button"
              disabled={busy || loading}
              onClick={() => {
                setBankError("");
                setError("");
                setNotice("");
                setVerificationError("");
                setBankPanel({ context, step: "add" });
              }}
            >
              Add bank
            </button>
          </header>
          {verificationError && !verifying && !verifiedDetails && (
            <p role="alert" className="text-[var(--payteam-error)]">
              {verificationError}
            </p>
          )}
          {rows.length ? (
            <div className="dmt-bank-table-wrap">
              <table className="dmt-bank-table">
                <thead>
                  <tr>
                    <th scope="col">Bank &amp; account</th>
                    <th scope="col">Account holder</th>
                    <th scope="col">IFSC</th>
                    <th scope="col">Status</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((bank) => {
                    const proposedAction = bankRowAction(bank);
                    const canVerify =
                      verificationAvailable && submissionEnabled;
                    const action =
                      ["Verify bank", "Verify again"].includes(
                        proposedAction,
                      ) && !canVerify
                        ? null
                        : proposedAction;
                    const { label, tone } = dmtStatusBadge(bank);
                    const holder = bank.accountHolderName
                      ? bank.status === "VERIFIED"
                        ? bank.accountHolderName
                        : `Provisional: ${bank.accountHolderName}`
                      : "Not provided";
                    const explanation =
                      !action && bank.status !== "VERIFIED"
                        ? proposedAction === "Verify bank" && !canVerify
                          ? verificationAvailable
                            ? "Live bank verification is unavailable right now."
                            : "Bank verification is unavailable under this DMT scheme."
                          : verificationStatus(bank)
                        : "";
                    return (
                      <tr key={bank.id} data-bank-id={bank.id}>
                        <td data-label="Bank & account">
                          <span className="dmt-bank-primary">
                            {bank.bankName || "Saved bank"}
                          </span>
                          <span className="dmt-bank-secondary">
                            {bank.maskedAccount}
                          </span>
                        </td>
                        <td data-label="Account holder">{holder}</td>
                        <td data-label="IFSC">{bank.ifsc || "Unavailable"}</td>
                        <td data-label="Status">
                          <span className="ptg-status" data-status={tone}>
                            {label}
                          </span>
                          {explanation && (
                            <span className="dmt-bank-secondary">
                              {explanation}
                            </span>
                          )}
                        </td>
                        <td data-label="Action">
                          <div className="flex flex-wrap gap-2">
                            {action ? (
                              <button
                                ref={
                                  bank.id === focusRequest?.target
                                    ? savedAction
                                    : undefined
                                }
                                className={
                                  action === "Pay now"
                                    ? "rounded-xl bg-[var(--payteam-success-action)] px-3 py-2 font-semibold text-white disabled:opacity-60"
                                    : ["Verify bank", "Verify again"].includes(
                                          action,
                                        )
                                      ? primary
                                      : "ptg-pill"
                                }
                                type="button"
                                disabled={busy || loading}
                                onClick={(event) => {
                                  setError("");
                                  setNotice("");
                                  setVerificationError("");
                                  rowTrigger.current = event.currentTarget;
                                  if (action === "Pay now") {
                                    selectBankForReview(bank.id);
                                    setPayout(null);
                                  } else if (
                                    action === "Review verified details"
                                  )
                                    setBankPanel({
                                      context,
                                      step: "acceptance",
                                      revision,
                                      bankId: bank.id,
                                      attemptId: bank.attempt.id,
                                    });
                                  else if (action === "Check status")
                                    refreshVerification(bank.id);
                                  else {
                                    setVerificationFee(null);
                                    setBankPanel({
                                      context,
                                      step: "verification",
                                      bankId: bank.id,
                                    });
                                  }
                                }}
                              >
                                {action}
                              </button>
                            ) : (
                              bank.attempt?.status !== "UNKNOWN" && (
                                <span aria-label="No action available">—</span>
                              )
                            )}
                            {bank.status === "NOT_VERIFIED" &&
                              bank.attempt?.status === "UNKNOWN" && (
                                <button
                                  className="ptg-pill"
                                  type="button"
                                  disabled={busy || loading}
                                  onClick={() => setRemovingBankId(bank.id)}
                                >
                                  Remove bank
                                </button>
                              )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p
              className="rounded-xl border border-dashed border-current/25 p-5 text-sm"
              role="status"
            >
              No banks saved yet. Add a bank account to continue.
            </p>
          )}
        </section>
      )}
      {selected && (
        <FormDialog
          title="Prepare payout"
          wide
          returnFocusRef={rowTrigger}
          close={() => {
            if (!busy) {
              selectBankForReview("");
              setPayout(null);
              setError("");
            }
          }}
        >
          <div className="ptg-dialog-inner space-y-4">
            <header className="!mb-0 flex flex-wrap items-center justify-between gap-2 border-b border-current/15 pb-3">
              <div>
                <h2>{payout ? "Confirm transfer" : "Prepare payout"}</h2>
                <p className="!mb-0 text-sm">
                  {selected.bankName || "Saved bank"} · ending in{" "}
                  {selected.maskedAccount?.slice(-4)}
                  {payout ? ` · ${payout.review.mode}` : ""}
                </p>
              </div>
              {payout && (
                <button
                  className="ptg-pill"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setPayout(null);
                    setActiveAttemptKey(null);
                    setNotice("");
                  }}
                >
                  Edit amount or mode
                </button>
              )}
            </header>
            {!payout && <BankDetails bank={selected} />}
            {destination?.bankId !== selected.id || !destination.details ? (
              <p role={destination?.error ? "alert" : "status"}>
                {destination?.error || "Loading verified destination…"}
              </p>
            ) : (
              !payout && (
                <p className="text-sm">
                  Verified holder and full account details will appear in the
                  payout review.
                </p>
              )
            )}
            <form
              className={payout ? "hidden" : "space-y-2"}
              key={selected.id}
              onSubmit={(event) => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                const terms = {
                  recipientId,
                  beneficiaryId: selected.id,
                  amount: String(values.get("amount")),
                  mode: String(values.get("mode")),
                };
                setPayout(null);
                void run(async () =>
                  setPayout({ terms, review: await previewDmtPayout(terms) }),
                );
              }}
            >
              <label className="block">
                Payment mode
                <select
                  className={field}
                  name="mode"
                  defaultValue=""
                  required
                  disabled={busy}
                  onChange={() => {
                    setPayout(null);
                    setActiveAttemptKey(null);
                  }}
                >
                  <option value="" disabled>
                    Choose a mode for the preview
                  </option>
                  {previewModes.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Total amount to debit (INR)
                <input
                  className={field}
                  name="amount"
                  inputMode="decimal"
                  required
                  maxLength={13}
                  disabled={busy}
                  pattern="(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?"
                  title="Enter an INR amount with up to two decimal places"
                  onChange={() => {
                    setPayout(null);
                    setActiveAttemptKey(null);
                  }}
                />
              </label>
              {!previewModes.length && (
                <p role="status">The server has no preview modes available.</p>
              )}
              <button
                className="ptg-pill"
                type="submit"
                disabled={
                  busy ||
                  !previewModes.length ||
                  destination?.bankId !== selected.id ||
                  !destination.details
                }
              >
                {busy ? "Checking…" : "Preview payout charges"}
              </button>
            </form>
            {payout && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.9fr)]">
                <div className="space-y-4">
                  <section
                    className="rounded-2xl border border-current/15 bg-white/30 p-4"
                    aria-label="Transfer amounts"
                  >
                    <p className="!mb-2 text-sm font-semibold">
                      Transfer summary
                    </p>
                    <dl className="divide-y divide-current/15">
                      {dmtReviewCharges(
                        payout.review,
                        fundingMode === "DEVELOPMENT_TEST",
                      ).map(({ label, amount }, index) => (
                        <div
                          key={label}
                          className={`flex justify-between gap-4 py-2 ${index === 0 || label === "Bank receives" ? "font-semibold" : "text-sm"}`}
                        >
                          <dt>
                            {index === 0
                              ? "Total amount"
                              : label === "DMT slab charge"
                                ? "Service charge"
                                : label}
                          </dt>
                          <dd className="whitespace-nowrap">{amount}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                  {destination?.bankId === selected.id &&
                    destination.details && (
                      <section
                        className="rounded-2xl border border-current/15 p-4"
                        aria-label="Verified bank details"
                      >
                        <p className="!mb-2 text-sm font-semibold">
                          Receiving account
                        </p>
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                          <dt>Account holder</dt>
                          <dd className="font-semibold">
                            {destination.details.accountHolderName}
                          </dd>
                          <dt>Account number</dt>
                          <dd className="break-all font-semibold">
                            {destination.details.accountNumber}
                          </dd>
                          <dt>IFSC</dt>
                          <dd>{destination.details.ifsc}</dd>
                        </dl>
                      </section>
                    )}
                  <p className="!mb-0 text-xs">
                    Review the receiving account before paying. A submitted
                    transfer cannot be edited.
                  </p>
                </div>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      Quote expires at{" "}
                      {new Date(payout.review.expiresAt).toLocaleTimeString()}
                    </span>
                    <button
                      className="ptg-pill"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          try {
                            const review = await reviewDmtPayout(
                              payout.terms,
                              payout.review,
                            );
                            setPayout({ terms: payout.terms, review });
                            setNotice("Preview is current.");
                          } catch (failure) {
                            setPayout(null);
                            throw failure;
                          }
                        })
                      }
                    >
                      {busy ? "Rechecking…" : "Refresh quote"}
                    </button>
                  </div>
                  <div className="space-y-3 rounded-2xl border border-current/15 p-4">
                    {data?.capabilities?.developmentUnfunded && (
                      <details
                        className="rounded-xl border border-current/15 p-3 text-sm"
                        open={fundingMode === "DEVELOPMENT_TEST"}
                      >
                        <summary className="cursor-pointer font-semibold">
                          Development payout settings
                        </summary>
                        <label className="mt-2 flex items-start gap-3">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={fundingMode === "DEVELOPMENT_TEST"}
                            disabled={busy}
                            onChange={(event) => {
                              setFundingMode(
                                event.target.checked
                                  ? "DEVELOPMENT_TEST"
                                  : "WALLET",
                              );
                              payoutAttempt.current = null;
                              setActiveAttemptKey(null);
                              setError("");
                            }}
                          />
                          <span>
                            Use development payout{" "}
                            <small className="block">
                              No PayTeam wallet debit. This calls the configured
                              NixaSoft payout endpoint and may send real
                              merchant funds; it does not select a provider
                              sandbox.
                            </small>
                          </span>
                        </label>
                      </details>
                    )}
                    {fundingMode === "DEVELOPMENT_TEST" &&
                      !data?.capabilities?.developmentUnfunded && (
                        <p role="alert">
                          Provider test is unavailable. Select wallet payout to
                          continue.
                        </p>
                      )}
                    {payoutModes.includes(payout.terms.mode) ? (
                      <>
                        <label className="block">
                          Recipient email address
                          <input
                            className={field}
                            type="email"
                            autoComplete="off"
                            maxLength={254}
                            value={emailValue}
                            onChange={(event) => {
                              setPayoutEmail(event.target.value);
                              setError("");
                            }}
                            disabled={busy}
                          />
                        </label>
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <button
                            className="ptg-pill"
                            type="button"
                            disabled={busy || locating}
                            onClick={locatePayout}
                          >
                            {locating
                              ? "Getting location…"
                              : payoutLocation
                                ? "Location ready · update"
                                : "Confirm location"}
                          </button>
                        </div>
                        {locationError && (
                          <p role="alert" className="text-sm">
                            {locationError}
                          </p>
                        )}
                        {payoutBlock && (
                          <p className="text-sm" role="status">
                            {payoutBlock}
                          </p>
                        )}
                        {previousAttemptBlocksPay && (
                          <button
                            className="ptg-pill"
                            type="button"
                            disabled={busy}
                            onClick={checkPreviousPayout}
                          >
                            View earlier payout
                          </button>
                        )}
                      </>
                    ) : (
                      <p role="status">
                        Payout initiation is unavailable for this mode. The
                        preview does not send money.
                      </p>
                    )}
                  </div>
                </div>
                <footer className="sticky bottom-[-20px] z-10 -mx-5 flex flex-wrap items-center justify-between gap-3 border-t border-current/15 bg-[var(--payteam-field)] px-5 py-3 shadow-[0_-8px_22px_#17294514] lg:col-span-2">
                  <SeamlessBack
                    label="Back to banks"
                    disabled={busy}
                    onClick={() => {
                      selectBankForReview("");
                      setPayout(null);
                      setError("");
                    }}
                  />
                  {payoutModes.includes(payout.terms.mode) && (
                    <button
                      className={primary}
                      type="button"
                      disabled={busy || locating || previousAttemptBlocksPay}
                      onClick={submitPayout}
                    >
                      {busy
                        ? "Submitting payout…"
                        : `Pay ${formatDmtPaise(payout.review.previewTotalPaise)}`}
                    </button>
                  )}
                  {payoutProgress && (
                    <p
                      className="basis-full text-sm font-medium"
                      role="status"
                      aria-live="polite"
                    >
                      {payoutProgress}
                    </p>
                  )}
                </footer>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            {notice && <p role="status">{notice}</p>}
            {!payout && (
              <SeamlessBack
                label="Back to saved banks"
                disabled={busy}
                onClick={() => {
                  selectBankForReview("");
                  setPayout(null);
                  setError("");
                }}
              />
            )}
          </div>
        </FormDialog>
      )}
      {removingBank && (
        <FormDialog
          title="Remove saved bank"
          returnFocusRef={rowTrigger}
          close={() => {
            if (!busy) setRemovingBankId(null);
          }}
        >
          <div className="ptg-dialog-inner space-y-3">
            <h2>Remove saved bank?</h2>
            <BankDetails bank={removingBank} />
            <p>
              This hides the bank from your saved list and keeps the earlier
              verification record. Choose Verify again instead if you want to
              use this same account; removing it does not reset verification.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className={primary}
                type="button"
                disabled={busy}
                onClick={removeUnknownBank}
              >
                {busy ? "Removing…" : "Remove bank"}
              </button>
              <button
                className="ptg-pill"
                type="button"
                disabled={busy}
                onClick={() => setRemovingBankId(null)}
              >
                Keep bank
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </div>
        </FormDialog>
      )}
      {verifying && (
        <FormDialog
          title="Verify bank"
          drawer
          returnFocusRef={rowTrigger}
          close={closeBankPanel}
        >
          <div className="ptg-dialog-inner space-y-3">
            <h2 className="text-lg font-semibold">Verify bank</h2>
            <BankDetails bank={verifying} />
            <p>
              {verifying.attempt?.status === "UNKNOWN"
                ? "The earlier result could not be confirmed. This sends a new verification request. Your PayTeam wallet is charged only if you accept a verified result."
                : "Saving a bank is free. Your wallet is charged once only if verification succeeds and you accept the returned name."}
            </p>
            {submissionEnabled && verificationAvailable && (
              <p role={verificationFee?.error ? "alert" : "status"}>
                {verificationFee?.bankId === verifying.id && verificationFee.fee
                  ? verificationFee.fee.feeWaived
                    ? `Development fee waiver: the published Account Verify price is ${formatDmtPaise(verificationFee.fee.chargePaise)}, but no wallet amount will be deducted for this bank.`
                    : `Account Verify charge: ${formatDmtPaise(verificationFee.fee.chargePaise)}. This is the complete wallet debit if you accept.`
                  : verificationFee?.error ||
                    (verificationError
                      ? ""
                      : "Checking the current verification charge…")}
              </p>
            )}
            {verificationFee?.fee && !verificationFee.fee.sufficientFunds && (
              <p role="alert">
                Insufficient MAIN wallet balance for bank verification. Add
                funds before submitting.
              </p>
            )}
            {!submissionEnabled && (
              <p>
                Live verification is unavailable. No verification request will
                be sent.
              </p>
            )}
            {verificationError && <p role="alert">{verificationError}</p>}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primary}
                disabled={
                  busy ||
                  !verificationAvailable ||
                  !submissionEnabled ||
                  verificationFee?.bankId !== verifying.id ||
                  !verificationFee.fee?.sufficientFunds
                }
                onClick={submitVerification}
              >
                {busy
                  ? "Verifying…"
                  : verifying.attempt?.status === "UNKNOWN"
                    ? "Verify again"
                    : "Submit bank verification"}
              </button>
              {(verificationError ||
                verificationFee?.error ||
                verificationFee?.fee?.sufficientFunds === false) && (
                <button
                  type="button"
                  className="ptg-pill"
                  disabled={busy}
                  onClick={() => {
                    setVerificationError("");
                    setVerificationFee(null);
                    setFeeRevision((value) => value + 1);
                  }}
                >
                  Recheck verification charge
                </button>
              )}
              <button
                type="button"
                className="ptg-pill"
                disabled={busy}
                onClick={closeBankPanel}
              >
                Cancel
              </button>
            </div>
          </div>
        </FormDialog>
      )}
      {verifiedDetails && (
        <DmtVerificationOffer
          bank={verifiedDetails}
          primary={primary}
          busy={busy}
          error={verificationError}
          returnFocusRef={rowTrigger}
          onDecision={resolveVerification}
          onCheckStatus={() => refreshVerification(verifiedDetails.id)}
          onClose={closeBankPanel}
        />
      )}
      {registering && searched && (
        <DmtRecipientForm
          key={searched}
          mobile={searched}
          values={registrationValues}
          fieldErrors={registrationFieldErrors}
          onChange={setRegistrationValues}
          onSave={register}
          onClose={() => {
            if (!busy) setRegistering(false);
          }}
          busy={busy}
          error={registrationError}
          field={field}
          primary={primary}
          returnFocusRef={recipientTrigger}
        />
      )}
      {data && addingBank && recipientId && (
        <FormDialog
          title="Add bank"
          drawer
          returnFocusRef={addBankTrigger}
          initialFocusRef={bankSearchInput}
          close={closeBankPanel}
        >
          <DmtBankForm
            key={recipientId}
            onSave={add}
            field={field}
            primary={primary}
            recipientNumber={searched || rememberedRecipientNumber(recipientId)}
            recipientDetails={data.recipientDetails}
            busy={busy || loading}
            error={bankError}
            bankSearchRef={bankSearchInput}
            onBack={closeBankPanel}
            onChangeRecipient={() => {
              closeBankPanel();
              setBankError("");
              setEditingRecipient(true);
              setError("");
              requestFocus("recipient");
            }}
          />
        </FormDialog>
      )}
    </div>
  );
}
