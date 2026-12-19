import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  ClipboardCheck,
  History,
  Landmark,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldCheck,
  Smartphone,
  UserRound,
} from "lucide-react";
import { getSessionTag } from "../../../api/sessionState.js";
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

const field = "pt-pay-payout-field w-full rounded-xl px-3 py-2.5";
const primary = "pt-pay-primary";
const progressIcons = [UserRound, Landmark, ClipboardCheck];

// Only the current authenticated session's recent lookups are kept in memory.
// No recipient-history endpoint or additional persistent PII storage is needed.
let recentRecipientCache = null;

function rememberRecentRecipient(userId, sessionTag, recipient, number) {
  if (
    !userId ||
    !sessionTag ||
    sessionTag !== getSessionTag() ||
    !recipient?.recipientId ||
    !/^\+91[6-9]\d{9}$/.test(number ?? "")
  ) {
    return null;
  }
  const current =
    recentRecipientCache?.userId === userId &&
    recentRecipientCache?.sessionTag === sessionTag
      ? recentRecipientCache.items
      : [];
  const fullName = recipient.recipientDetails?.fullName;
  const name = (typeof fullName === "string" && fullName.trim()) || "Recipient";
  const entry = { id: recipient.recipientId, name, number };
  recentRecipientCache = {
    userId,
    sessionTag,
    items: [
      entry,
      ...current.filter((item) => item.id !== entry.id && item.number !== number),
    ].slice(0, 3),
  };
  return recentRecipientCache;
}

function recentRecipientInitials(name) {
  const words = name.trim().split(/\s+/);
  return (words[0][0] + (words.length > 1 ? words.at(-1)[0] : "")).toUpperCase();
}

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
  const [recentRecipientState, setRecentRecipientState] = useState(
    () => recentRecipientCache,
  );
  const recentRecipients =
    recentRecipientState?.userId === user?.id &&
    recentRecipientState?.sessionTag === sessionTag &&
    sessionTag &&
    sessionTag === getSessionTag()
      ? recentRecipientState.items
      : [];
  useEffect(() => {
    if (
      recentRecipientCache?.userId !== user?.id ||
      recentRecipientCache?.sessionTag !== sessionTag
    ) {
      recentRecipientCache = null;
    }
    setRecentRecipientState(recentRecipientCache);
  }, [user?.id, sessionTag]);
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
  const kycReason = data?.capabilities?.financialKycReason;
  const restricted = Boolean(kycReason);
  const previewModes = data?.capabilities?.previewModes ?? [];
  const payoutModes = data?.capabilities?.payoutModes ?? [];
  const submissionEnabled =
    data?.capabilities?.verificationRequests === "SUBMISSION";
  const verificationAvailable =
    data?.capabilities?.verificationAvailable === true;
  const selected =
    !loading && !restricted && data?.verifiedBanks.find((bank) => bank.id === bankId);
  // The raw verified-bank payload can omit status. Use the same normalized row
  // that the saved-bank cards display, without changing payout eligibility.
  const selectedBadge = selected
    ? dmtStatusBadge(rows.find((bank) => bank.id === selected.id) ?? selected)
    : null;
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
          email: payoutEmail,
          location: payoutLocation,
          recipientNumber: searched,
          verifiedDestination:
            destination?.bankId === selected.id && Boolean(destination.details),
        })
      : "";
  const panel = !restricted && bankPanel?.context === context ? bankPanel : null;
  const addingBank = panel?.step === "add";
  const offer =
    panel?.step === "acceptance" && panel.revision === revision ? panel : null;
  const verifying =
    panel?.step === "verification" &&
    !loading &&
    data?.otherBanks.find((bank) => bank.id === panel.bankId);
  const removingBank =
    !restricted && !loading &&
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
          const quote = await quoteDmtPayout(payout.terms, reviewed);
          if (quote.fundingMode !== "WALLET")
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
        navigate(dmtInvoicePath(result.payoutId));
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
          dmtInvoicePath(previous.payoutId),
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
    const recent = rememberRecentRecipient(
      user?.id,
      sessionTag,
      value,
      recipientNumber,
    );
    if (recent) setRecentRecipientState(recent);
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
    findRecipient(mobile);
  }

  function findRecipient(input) {
    const number = normalizeRecipientNumber(input);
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
        setRegistering(!result.recipientId && !result.capabilities?.financialKycReason);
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
            const StepIcon = progressIcons[index];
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
                  {complete ? <Check size={18} /> : <StepIcon size={18} />}
                </span>
                <span>{label}</span>
              </li>
            );
          })}
        </ol>
      </nav>
      {restricted && !loading && !editingRecipient && (
        <div className="rounded-xl border border-current/20 bg-[var(--payteam-field)] p-4 text-sm" role="status">
          <p className="font-semibold">Complete KYC to send money</p>
          <p className="mt-1">
            {kycReason === "REVERIFICATION_REQUIRED"
              ? "Contact support to verify your identity again."
              : kycReason === "BANK_VERIFICATION_REQUIRED"
                ? "Verify your own bank account in KYC before sending money."
                : kycReason === "AGREEMENT_REQUIRED"
                  ? "Contact support to review and accept the current customer agreement."
                  : "Contact support to review your KYC."}
          </p>
          <p className="mt-1">You can still look up recipients and view saved accounts.</p>
        </div>
      )}
      {recipientStep && !loading && (
        <section className="ptg-panel pt-pay-gateway-panel pt-pay-step-enter pt-pay-payout-card">
          <div className="pt-pay-gateway-heading">
            <div className="pt-pay-payout-intro">
              <h2>Find recipient</h2>
              <p className="pt-pay-muted">
                Enter the recipient's mobile number to find their saved bank accounts.
              </p>
            </div>
          </div>
          <form
            className="pt-pay-payout-form"
            onSubmit={lookup}
            aria-busy={busy}
          >
            <fieldset>
              <label className="block text-sm font-semibold" htmlFor="dmt-recipient-mobile">
                Mobile Number
              </label>
              <div className="pt-pay-input">
                <Smartphone
                  className="pt-pay-payout-phone-icon"
                  size={19}
                  aria-hidden="true"
                />
                <span className="pt-pay-payout-prefix" aria-hidden="true">
                  +91
                </span>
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
                  aria-describedby={
                    mobileError ? "dmt-mobile-error" : "dmt-mobile-hint"
                  }
                />
                {!mobileError && normalizeRecipientNumber(mobile) && (
                  <Check
                    className="pt-pay-payout-valid-icon"
                    size={19}
                    aria-hidden="true"
                  />
                )}
              </div>
              <p
                id="dmt-mobile-hint"
                className="pt-pay-payout-hint"
                aria-live="polite"
              >
                {!mobileError && normalizeRecipientNumber(mobile)
                  ? "Valid mobile number"
                  : "Enter a 10-digit Indian mobile number"}
              </p>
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
                  {busy ? "Finding banks…" : "Find recipient"}
                  {busy ? (
                    <LoaderCircle
                      className="pt-pay-payout-spinner"
                      size={17}
                      aria-hidden="true"
                    />
                  ) : (
                    <ArrowRight size={17} aria-hidden="true" />
                  )}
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
      {recipientStep && !loading && !registering && recentRecipients.length > 0 && (
        <section
          className="pt-pay-payout-recent"
          aria-labelledby="dmt-recent-recipients-heading"
        >
          <h2 id="dmt-recent-recipients-heading">
            <History size={15} aria-hidden="true" />
            Recent recipients
          </h2>
          <ul className="pt-pay-payout-recent-list">
            {recentRecipients.map((recipient) => (
              <li key={recipient.id}>
                <button
                  type="button"
                  className="pt-pay-payout-recent-row"
                  disabled={busy}
                  onClick={() => {
                    if (pending.current) return;
                    const number = recipient.number.slice(3);
                    setMobile(number);
                    findRecipient(number);
                  }}
                >
                  <span
                    className="pt-pay-payout-recent-initials"
                    aria-hidden="true"
                  >
                    {recentRecipientInitials(recipient.name)}
                  </span>
                  <span className="pt-pay-payout-recent-details">
                    <span className="pt-pay-payout-recent-name">
                      {recipient.name}
                    </span>
                    <span className="pt-pay-payout-recent-number">
                      +91 {recipient.number.slice(3, 5)}XXXXXX{recipient.number.slice(-2)}
                    </span>
                  </span>
                  <ChevronRight size={17} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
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
        <section className="ptg-panel pt-pay-payout-banks pt-pay-step-enter space-y-4">
          <div
            className="pt-pay-payout-recipient"
            aria-label="Selected recipient"
          >
            <span className="pt-pay-payout-account-icon" aria-hidden="true">
              <UserRound size={23} strokeWidth={1.7} />
            </span>
            <div className="pt-pay-payout-recipient-details">
              <p className="pt-pay-payout-detail-label">Recipient</p>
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
              className="ptg-pill pt-pay-payout-change"
              aria-label="Change recipient"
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
              <Pencil size={14} aria-hidden="true" />
              Change
            </button>
          </div>
          <header className="pt-pay-payout-bank-heading">
            <div>
              <h2
                ref={banksHeading}
                tabIndex={-1}
                className="text-xl font-semibold"
              >
                Saved bank accounts
              </h2>
              <p className="pt-pay-payout-detail-label">
                {rows.length} saved {rows.length === 1 ? "account" : "accounts"}
              </p>
            </div>
            <button
              ref={addBankTrigger}
              className={`${primary} pt-pay-payout-add-bank`}
              type="button"
              disabled={busy || loading || restricted}
              onClick={() => {
                setBankError("");
                setError("");
                setNotice("");
                setVerificationError("");
                setBankPanel({ context, step: "add" });
              }}
            >
              <Plus size={17} aria-hidden="true" />
              Add bank
            </button>
          </header>
          {verificationError && !verifying && !verifiedDetails && (
            <p role="alert" className="text-[var(--payteam-error)]">
              {verificationError}
            </p>
          )}
          {rows.length ? (
            restricted ? (
            <div className="dmt-bank-table-wrap">
              <table className="dmt-bank-table">
                <thead>
                  <tr>
                    <th scope="col">Bank &amp; account</th>
                    {!restricted && (
                      <>
                        <th scope="col">Account holder</th>
                        <th scope="col">IFSC</th>
                      </>
                    )}
                    <th scope="col">Status</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((bank) => {
                    const proposedAction = restricted ? null : bankRowAction(bank);
                    const canVerify =
                      verificationAvailable && submissionEnabled;
                    const action =
                      ["Verify bank", "Verify again"].includes(
                        proposedAction,
                      ) && !canVerify
                        ? null
                        : proposedAction;
                    const { label, tone } = restricted && bank.status !== "VERIFIED"
                      ? { label: "Saved", tone: "Pending" }
                      : dmtStatusBadge(bank);
                    const holder = bank.accountHolderName
                      ? bank.status === "VERIFIED"
                        ? bank.accountHolderName
                        : `Provisional: ${bank.accountHolderName}`
                      : "Not provided";
                    const explanation =
                      !restricted && !action && bank.status !== "VERIFIED"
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
                        {!restricted && (
                          <>
                            <td data-label="Account holder">{holder}</td>
                            <td data-label="IFSC">{bank.ifsc || "Unavailable"}</td>
                          </>
                        )}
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
                            {restricted ? (
                              <span className="text-sm text-[var(--payteam-muted)]">KYC required</span>
                            ) : action ? (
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
                            {!restricted && bank.status === "NOT_VERIFIED" &&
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
            <ul
              className="pt-pay-payout-account-grid"
              aria-label="Saved bank accounts"
            >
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
                  <li
                    key={bank.id}
                    data-bank-id={bank.id}
                    className="pt-pay-payout-account"
                  >
                    <div className="pt-pay-payout-account-heading">
                      <span
                        className="pt-pay-payout-account-icon"
                        aria-hidden="true"
                      >
                        <Landmark size={24} strokeWidth={1.7} />
                      </span>
                      <div className="min-w-0">
                        <h3>{bank.bankName || "Saved bank"}</h3>
                        <p className="pt-pay-payout-detail-label">
                          {bank.maskedAccount}
                        </p>
                      </div>
                      <span className="ptg-status" data-status={tone}>
                        {bank.status === "VERIFIED" && (
                          <ShieldCheck size={14} aria-hidden="true" />
                        )}
                        {label}
                      </span>
                    </div>
                    <dl className="pt-pay-payout-account-details">
                      <div>
                        <dt>Account holder</dt>
                        <dd>{holder}</dd>
                      </div>
                      <div>
                        <dt>IFSC code</dt>
                        <dd>{bank.ifsc || "Unavailable"}</dd>
                      </div>
                    </dl>
                    {explanation && (
                      <p className="pt-pay-payout-detail-label">{explanation}</p>
                    )}
                    <div className="pt-pay-payout-bank-actions">
                      {action ? (
                        <button
                          ref={
                            bank.id === focusRequest?.target
                              ? savedAction
                              : undefined
                          }
                          className={
                            ["Pay now", "Verify bank", "Verify again"].includes(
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
                          {action === "Pay now" && (
                            <ArrowRight size={16} aria-hidden="true" />
                          )}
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
                  </li>
                );
              })}
            </ul>
            )
          ) : (
            <p
              className="rounded-xl border border-dashed border-current/25 p-5 text-sm"
              role="status"
            >
              {restricted ? "No saved bank accounts for this recipient." : "No banks saved yet. Add a bank account to continue."}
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
          <div
            className={payout ? "ptg-dialog-inner space-y-4" : "ptg-dialog-inner pt-pay-payout-prepare"}
          >
            <header
              className={payout
                ? "!mb-0 flex flex-wrap items-center justify-between gap-2 border-b border-current/15 pb-3"
                : "pt-pay-payout-dialog-heading"}
            >
              {!payout && (
                <span className="pt-pay-payout-account-icon" aria-hidden="true">
                  <ArrowUpRight size={24} strokeWidth={1.7} />
                </span>
              )}
              <div>
                <h2>{payout ? "Confirm transfer" : "Prepare payout"}</h2>
                {payout && (
                  <p className="!mb-0 text-sm">
                    {selected.bankName || "Saved bank"} · ending in{" "}
                    {selected.maskedAccount?.slice(-4)} · {payout.review.mode}
                  </p>
                )}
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
            {!payout && (
              <section
                className="pt-pay-payout-dialog-bank"
                aria-label="Selected bank"
              >
                <div className="pt-pay-payout-account-heading">
                  <span className="pt-pay-payout-account-icon" aria-hidden="true">
                    <Landmark size={22} strokeWidth={1.7} />
                  </span>
                  <div className="min-w-0">
                    <h3>{selected.bankName || "Saved bank"}</h3>
                    <p className="pt-pay-payout-detail-label">
                      {selected.maskedAccount}
                    </p>
                  </div>
                  <span
                    className="ptg-status"
                    data-status={selectedBadge.tone}
                  >
                    {selectedBadge.label}
                  </span>
                </div>
                <dl className="pt-pay-payout-account-details">
                  <div>
                    <dt>Account holder</dt>
                    <dd>{selected.accountHolderName || "Not provided"}</dd>
                  </div>
                  <div>
                    <dt>IFSC code</dt>
                    <dd>{selected.ifsc || "Unavailable"}</dd>
                  </div>
                </dl>
              </section>
            )}
            {(destination?.bankId !== selected.id || !destination.details) && (
              <p role={destination?.error ? "alert" : "status"}>
                {destination?.error || "Loading verified destination…"}
              </p>
            )}
            <form
              className={payout ? "hidden" : "pt-pay-payout-prepare-form"}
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
              <label className="pt-pay-payout-dialog-field">
                <span>Payment mode</span>
                <span className="pt-pay-payout-icon-field">
                  <ArrowDownUp size={17} aria-hidden="true" />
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
                      Choose payment mode
                    </option>
                    {previewModes.map((mode) => (
                      <option key={mode} value={mode}>
                        {mode}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <label className="pt-pay-payout-dialog-field">
                <span>Total amount to debit (INR)</span>
                <span className="pt-pay-payout-icon-field pt-pay-payout-amount-field">
                  <span className="pt-pay-payout-rupee" aria-hidden="true">
                    ₹
                  </span>
                  <input
                    className={field}
                    name="amount"
                    inputMode="decimal"
                    required
                    maxLength={13}
                    disabled={busy}
                    pattern="(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?"
                    placeholder="0.00"
                    title="Enter an INR amount with up to two decimal places"
                    onChange={() => {
                      setPayout(null);
                      setActiveAttemptKey(null);
                    }}
                  />
                </span>
              </label>
              {!previewModes.length && (
                <p role="status">The server has no preview modes available.</p>
              )}
              <div className="pt-pay-payout-dialog-actions">
                <button
                  className="ptg-pill"
                  type="button"
                  aria-label="Back to saved banks"
                  disabled={busy}
                  onClick={() => {
                    selectBankForReview("");
                    setPayout(null);
                    setError("");
                  }}
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  Back
                </button>
                <button
                  className={primary}
                  type="submit"
                  disabled={
                    busy ||
                    !previewModes.length ||
                    destination?.bankId !== selected.id ||
                    !destination.details
                  }
                >
                  {busy ? "Checking…" : "Preview charges"}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>
            </form>
            {payout && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.9fr)]">
                <div className="space-y-4">
                  <section
                    className="pt-pay-payout-raised rounded-2xl p-4"
                    aria-label="Transfer amounts"
                  >
                    <p className="!mb-2 text-sm font-semibold">
                      Transfer summary
                    </p>
                    <dl className="divide-y divide-current/15">
                      {dmtReviewCharges(payout.review).map(({ label, amount }, index) => (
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
                        className="pt-pay-payout-raised rounded-2xl p-4"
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
                  <div className="pt-pay-payout-raised space-y-3 rounded-2xl p-4">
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
                  ? `Your wallet will be debited ${formatDmtPaise(verificationFee.fee.chargePaise)} if you accept.`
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
      {!restricted && registering && searched && (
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
