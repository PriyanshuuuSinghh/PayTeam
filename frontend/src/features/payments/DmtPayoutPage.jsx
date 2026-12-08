import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { decideVerification, lookupRecipient, previewDmtPayout, quoteVerificationFee, readRecipient, readVerifiedBankDestination, recordVerification, registerRecipient, reviewDmtPayout, saveBank } from "./dmtApi";
import { bankRowAction, dmtBankRows, dmtBankSaveError, dmtError, dmtReviewCharges, dmtStatusBadge, formatDmtPaise, verificationOffer, verificationStatus } from "./dmtJourney";
import DmtBankForm from "./DmtBankForm";
import DmtVerificationOffer from "./DmtVerificationOffer";
import DmtRecipientForm from "./DmtRecipientForm";
import FormDialog from "../../components/workspace/FormDialog";

const field = "w-full rounded-xl border border-current/20 bg-[var(--payteam-field)] px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--payteam-focus)]";
const primary = "rounded-xl bg-[var(--payteam-action)] px-4 py-2.5 font-semibold text-white hover:bg-[var(--payteam-action-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60";

function normalizeRecipientNumber(value) {
  const digits = String(value ?? "").replace(/[\s()-]/g, "");
  return /^([6-9]\d{9})$/.test(digits) ? `+91${digits}` : "";
}

function rememberedRecipientNumber(id) {
  try { return id ? sessionStorage.getItem(`payteam.dmt.recipient.${id}`) || undefined : undefined; }
  catch { return undefined; }
}

function rememberRecipientNumber(id, number) {
  if (!id || !number) return;
  try { sessionStorage.setItem(`payteam.dmt.recipient.${id}`, number); } catch { /* The saved record remains usable without this display hint. */ }
}

function BankDetails({ bank }) {
  return <div>
    <p className="font-medium">{bank.bankName || "Saved bank"} · {bank.maskedAccount}</p>
    <p>IFSC {bank.ifsc || "unavailable"}</p>
    {bank.accountHolderName && <p>{bank.status === "NOT_VERIFIED" ? "Entered holder" : "Account holder"} {bank.accountHolderName}</p>}
  </div>;
}

export default function DmtPayoutPage() {
  const { sessionTag } = useAuth();
  const [params, setParams] = useSearchParams();
  const recipientId = params.get("recipient");
  const [loaded, setLoaded] = useState(null);
  const [revision, setRevision] = useState(0);
  const responseSnapshot = useRef(null);
  const context = useMemo(() => ({ recipientId, sessionTag }), [recipientId, sessionTag]);
  const bankContext = useRef(null);
  useLayoutEffect(() => {
    bankContext.current = context;
    return () => { bankContext.current = null; };
  }, [context]);
  useEffect(() => {
    if (!recipientId) return;
    const response = responseSnapshot.current;
    if (response?.recipientId === recipientId && response.sessionTag === sessionTag && response.revision === revision) {
      responseSnapshot.current = null;
      return;
    }
    const controller = new AbortController();
    readRecipient(recipientId, controller.signal).then(
      data => { if (!controller.signal.aborted) setLoaded(previous => ({ recipientId, sessionTag, revision, data,
        recipientNumber: previous?.recipientId === recipientId && previous?.sessionTag === sessionTag ? previous.recipientNumber : rememberedRecipientNumber(recipientId) })); },
      error => { if (!controller.signal.aborted) setLoaded(previous => ({ recipientId, sessionTag, revision, error,
        recipientNumber: previous?.recipientId === recipientId && previous?.sessionTag === sessionTag ? previous.recipientNumber : undefined })); },
    );
    return () => controller.abort();
  }, [recipientId, sessionTag, revision]);
  const [bankId, selectBank] = useState(() => params.get("bank") ?? "");
  const [bankPanel, setBankPanel] = useState(null);
  const [registering, setRegistering] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [registrationFieldErrors, setRegistrationFieldErrors] = useState({});
  const [registrationValues, setRegistrationValues] = useState({ fullName: "", city: "", dateOfBirth: "" });
  const [mobile, setMobile] = useState("");
  const [mobileError, setMobileError] = useState("");
  const [editingRecipient, setEditingRecipient] = useState(false);
  const [focusRequest, setFocusRequest] = useState(null);
  const [bankError, setBankError] = useState("");
  const [payout, setPayout] = useState(null);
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
  const snapshot = loaded?.recipientId === recipientId && loaded?.sessionTag === sessionTag ? loaded : null;
  const loading = Boolean(recipientId && snapshot?.revision !== revision);
  const data = snapshot?.data;
  const searched = snapshot?.recipientNumber;
  const rows = dmtBankRows(data);
  const previewModes = data?.capabilities?.previewModes ?? [];
  const submissionEnabled = data?.capabilities?.verificationRequests === "SUBMISSION";
  const verificationAvailable = data?.capabilities?.verificationAvailable === true;
  const selected = !loading && data?.verifiedBanks.find(bank => bank.id === bankId);
  const panel = bankPanel?.context === context ? bankPanel : null;
  const addingBank = panel?.step === "add";
  const offer = panel?.step === "acceptance" && panel.revision === revision ? panel : null;
  const verifying = panel?.step === "verification" && !loading && data?.otherBanks.find(bank => bank.id === panel.bankId);
  const verifiedDetails = offer && !loading && data?.otherBanks.find(bank => bank.id === offer.bankId &&
    verificationOffer(bank)?.id === offer.attemptId);
  const verificationError = verificationFeedback?.context === context ? verificationFeedback.error : "";
  const setVerificationError = error => setVerificationFeedback(error ? { context, error } : null);
  const verifyingId = verifying?.id;
  useEffect(() => {
    if (!verifyingId || !submissionEnabled || !verificationAvailable) return;
    const controller = new AbortController();
    quoteVerificationFee(verifyingId, controller.signal).then(
      fee => { if (!controller.signal.aborted) setVerificationFee({ bankId: verifyingId, fee }); },
      failure => { if (!controller.signal.aborted) setVerificationFee({ bankId: verifyingId, error: dmtError(failure) }); },
    );
    return () => controller.abort();
  }, [verifyingId, submissionEnabled, verificationAvailable, context, feeRevision]);
  const recipientStep = editingRecipient || !data?.recipientId;
  useEffect(() => {
    if (!recipientId || !selected) { setDestination(null); return; }
    const controller = new AbortController();
    setDestination(null);
    readVerifiedBankDestination(recipientId, selected.id, controller.signal).then(
      details => { if (!controller.signal.aborted) setDestination({ bankId: selected.id, details }); },
      failure => { if (!controller.signal.aborted) setDestination({ bankId: selected.id, error: dmtError(failure) }); },
    );
    return () => controller.abort();
  }, [recipientId, selected?.id, sessionTag, revision]);
  const step = selected ? "Review" : recipientStep ? "Recipient" : "Bank";
  const requestFocus = target => setFocusRequest({ target });
  function selectBankForReview(id) {
    selectBank(id);
    setParams(current => {
      const next = new URLSearchParams(current);
      if (id) next.set("bank", id);
      else next.delete("bank");
      return next;
    }, { replace: !id });
  }

  useEffect(() => {
    if (!focusRequest || focused.current === focusRequest || busy || loading || verifiedDetails) return;
    const frame = requestAnimationFrame(() => {
      const { target } = focusRequest;
      const destination = target === "recipient" ? mobileInput.current :
        (savedAction.current?.disabled ? banksHeading.current : savedAction.current ?? banksHeading.current);
      destination?.focus({ preventScroll: true });
      destination?.scrollIntoView({ block: "nearest" });
      if (document.activeElement === destination) focused.current = focusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, busy, loading, recipientId, verifiedDetails]);

  async function run(work, onFailure = failure => setError(dmtError(failure))) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try { await work(); }
    catch (failure) { onFailure(failure); }
    finally { pending.current = false; setBusy(false); }
  }

  function showRecipient(value, recipientNumber) {
    const nextRevision = revision + 1;
    setRevision(nextRevision);
    const response = { recipientId: value.recipientId, sessionTag, revision: nextRevision, data: value,
      recipientNumber };
    rememberRecipientNumber(value.recipientId, recipientNumber);
    responseSnapshot.current = response;
    setLoaded(response);
    if (value.recipientId !== recipientId || (!value.recipientId && recipientId)) setParams(value.recipientId ? { recipient: value.recipientId } : {});
  }

  function lookup(event) {
    event.preventDefault();
    const number = normalizeRecipientNumber(mobile);
    if (!number) { setMobileError("Enter a valid 10-digit Indian mobile number."); return; }
    setMobileError("");
    const sequence = ++lookupSequence.current;
    void run(async () => {
      const result = await lookupRecipient(number);
      if (sequence !== lookupSequence.current) return;
      selectBankForReview("");
      setBankPanel(null);
      setRegistering(!result.recipientId);
      if (!result.recipientId) setRegistrationValues(current => current.mobile === number ? current : { fullName: "", city: "", dateOfBirth: "", mobile: number });
      setRegistrationError("");
      setRegistrationFieldErrors({});
      setEditingRecipient(false);
      setBankError("");
      setPayout(null);
      showRecipient(result, number);
      if (result.recipientId) requestFocus("banks");
    }, failure => { if (sequence === lookupSequence.current) setError(dmtError(failure)); });
  }

  function register(details) {
    setRegistrationError("");
    setRegistrationFieldErrors({});
    void run(async () => {
      let recipient;
      try { recipient = await registerRecipient(details); }
      catch (failure) {
        if (failure?.response?.data?.code !== "DMT_RECIPIENT_ALREADY_REGISTERED") throw failure;
        recipient = await lookupRecipient(details.recipientNumber);
        if (!recipient?.recipientId) throw failure;
      }
      setRegistering(false);
      showRecipient(recipient, details.recipientNumber);
      requestFocus("banks");
      setNotice("Recipient registered. You can add a bank now.");
    }, failure => {
      const code = failure?.response?.data?.code;
      const fieldName = code === "DMT_RECIPIENT_NAME_INVALID" ? "fullName" :
        code === "DMT_RECIPIENT_CITY_INVALID" ? "city" : code === "DMT_RECIPIENT_DOB_INVALID" ? "dateOfBirth" : "";
      if (fieldName) setRegistrationFieldErrors({ [fieldName]: dmtError(failure) });
      else setRegistrationError(dmtError(failure));
    });
  }

  function add(details) {
    setBankError("");
    void run(async () => {
      const saved = await saveBank({
        recipientId,
        ...details,
      });
      if (bankContext.current !== context) return;
      setBankPanel(null);
      showRecipient(saved.recipient, searched);
      requestFocus(saved.bank.id);
      setNotice("Bank saved. Check its verification status below.");
    }, failure => {
      if (bankContext.current === context) setBankError(dmtBankSaveError(failure));
    });
  }

  function refreshVerification(bankId, nextOffer = null) {
    setBankPanel(nextOffer && { ...nextOffer, step: "acceptance", context, revision: revision + 1 });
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
    void run(async () => {
      const { attemptId } = await recordVerification(id, verificationFee.fee);
      if (bankContext.current === context) refreshVerification(id, { bankId: id, attemptId });
    }, failure => {
      if (bankContext.current !== context) return;
      const code = failure?.response?.data?.code;
      if (["ACCOUNT_VERIFICATION_QUOTE_CHANGED", "ACCOUNT_VERIFICATION_QUOTE_EXPIRED", "DMT_VERIFICATION_INSUFFICIENT_FUNDS",
        "DMT_VERIFICATION_SCHEME_UNAVAILABLE", "ACCOUNT_VERIFICATION_INELIGIBLE", "NOT_CONFIGURED"].includes(code)) {
        setVerificationFee(null);
        setVerificationError(dmtError(failure));
        return;
      }
      refreshVerification(id);
      setVerificationError(dmtError(failure));
    });
  }

  function resolveVerification(decision) {
    const { bankId: id, attemptId } = offer;
    setVerificationError("");
    void run(async () => {
      const result = await decideVerification(id, attemptId, decision);
      if (bankContext.current !== context) return;
      refreshVerification(id);
      if (decision === "accept" && result?.status === "VERIFIED") setNotice("Verified bank details accepted.");
      else if (decision === "decline" && result?.status === "DECLINED") setNotice("Verified bank details declined.");
      else setVerificationError("The bank verification decision could not be confirmed. Check the saved bank status.");
    }, failure => {
      if (bankContext.current !== context) return;
      const code = failure?.response?.data?.code;
      if (code === "DMT_VERIFICATION_UNAVAILABLE" || code === "NOT_FOUND") refreshVerification(id);
      setVerificationError(dmtError(failure));
    });
  }

  return <div className="mx-auto w-full max-w-3xl space-y-4">
    <header className="space-y-3">
      <Link to="/user/dashboard" className="inline-flex text-sm font-semibold text-[var(--payteam-link)]">Back to dashboard</Link>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Send money</h1>
      <ol aria-label="Payout steps" className="flex flex-wrap gap-2 text-sm font-semibold">
        {["Recipient", "Bank account", "Review"].map((label, index) => <li key={label} aria-current={(step === "Bank" ? "Bank account" : step) === label ? "step" : undefined}
          className={(step === "Bank" ? "Bank account" : step) === label ? "rounded-full bg-[var(--payteam-action)] px-3 py-1 text-white" : "rounded-full border border-current/20 px-3 py-1"}>
          {index + 1}. {label}
        </li>)}
      </ol>
    </header>
    {recipientStep && !loading && <section className="ptg-panel space-y-4">
      <p className="text-sm text-[var(--payteam-muted)]">This number finds banks saved by your PayTeam account.</p>
      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={lookup}>
        <label className="block w-full max-w-sm font-semibold">Recipient mobile number
          <input ref={mobileInput} className={field} name="number" type="tel" autoComplete="tel-national" placeholder="10-digit mobile number"
            maxLength={20} value={mobile} onChange={event => { const value = event.target.value; setMobile(value); setMobileError(""); lookupSequence.current++; setError(""); setNotice(""); setLoaded(null); setRegistrationValues({ fullName: "", city: "", dateOfBirth: "" }); setRegistering(false); setRegistrationError(""); setRegistrationFieldErrors({}); setBankError(""); selectBank(""); setParams(current => { const next = new URLSearchParams(current); next.delete("recipient"); next.delete("bank"); return next; }, { replace: true }); setBankPanel(null); setVerificationFee(null); setPayout(null); setDestination(null); }} aria-invalid={Boolean(mobileError)} aria-describedby={mobileError ? "dmt-mobile-error" : undefined} />
        </label>
        <button ref={recipientTrigger} className={primary} type="submit" disabled={busy}>{busy ? "Finding banks…" : "Continue"}</button>
      </form>
      {mobileError && <p id="dmt-mobile-error" role="alert">{mobileError}</p>}
      {error && <div role="alert" className="space-y-2"><p>{error}</p><button className="ptg-pill" type="button" disabled={busy} onClick={() => { const form = mobileInput.current?.form; form?.requestSubmit(); }}>Retry</button></div>}
      {editingRecipient && data && <button className="ptg-pill" type="button" disabled={busy}
        onClick={() => { setEditingRecipient(false); setError(""); requestFocus("banks"); }}>Back to saved banks</button>}
    </section>}
    {loading && <p className="ptg-panel" role="status">Loading saved banks…</p>}
    {error && !verifying && !selected && !verifiedDetails && <p className="ptg-panel" role="alert">{error}</p>}
    {notice && !selected && <p className="text-sm font-medium" role="status">{notice}</p>}
    {snapshot?.error && !loading && <div className="ptg-panel space-y-2">
      <p role="alert">{dmtError(snapshot.error)}</p>
      <button className="ptg-pill" type="button" onClick={() => setRevision(value => value + 1)}>Retry loading saved banks</button>
    </div>}
    {!recipientStep && <section className="ptg-panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-current/15 bg-[var(--payteam-field)] p-3" aria-label="Selected recipient">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--payteam-muted)]">Recipient</p>
          <p className="break-words font-semibold">{searched || "Mobile unavailable"}</p>
          {data.recipientDetails && <p className="text-sm text-[var(--payteam-muted)]">
            {data.recipientDetails.fullName}{data.recipientDetails.city ? ` · ${data.recipientDetails.city}` : ""}
          </p>}
        </div>
        <button className="ptg-pill shrink-0" type="button" disabled={busy} onClick={() => {
          setEditingRecipient(true); setError(""); setNotice(""); setVerificationError(""); requestFocus("recipient");
        }}>Change recipient</button>
      </div>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={banksHeading} tabIndex={-1} className="text-xl font-semibold">Saved bank accounts</h2>
        <button ref={addBankTrigger} className={primary} type="button" disabled={busy || loading}
          onClick={() => { setBankError(""); setError(""); setNotice(""); setVerificationError(""); setBankPanel({ context, step: "add" }); }}>Add bank</button>
      </header>
      {verificationError && !verifying && !verifiedDetails && <p role="alert" className="text-[var(--payteam-error)]">{verificationError}</p>}
      {rows.length ? <div className="dmt-bank-table-wrap">
        <table className="dmt-bank-table">
          <thead><tr><th scope="col">Bank &amp; account</th><th scope="col">Account holder</th><th scope="col">IFSC</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
          <tbody>
        {rows.map(bank => {
          const proposedAction = bankRowAction(bank);
          const canVerify = verificationAvailable && submissionEnabled;
          const action = proposedAction === "Verify bank" && !canVerify ? null : proposedAction;
          const { label, tone } = dmtStatusBadge(bank);
          const holder = bank.accountHolderName
            ? bank.status === "VERIFIED" ? bank.accountHolderName : `Provisional: ${bank.accountHolderName}`
            : "Not provided";
          const explanation = !action && bank.status !== "VERIFIED"
            ? proposedAction === "Verify bank" && !canVerify
              ? verificationAvailable ? "Live bank verification is unavailable right now." : "Bank verification is unavailable under this DMT scheme."
              : verificationStatus(bank)
            : "";
          return <tr key={bank.id} data-bank-id={bank.id}>
            <td data-label="Bank & account"><span className="dmt-bank-primary">{bank.bankName || "Saved bank"}</span>
              <span className="dmt-bank-secondary">{bank.maskedAccount}</span></td>
            <td data-label="Account holder">{holder}</td>
            <td data-label="IFSC">{bank.ifsc || "Unavailable"}</td>
            <td data-label="Status"><span className="ptg-status" data-status={tone}>{label}</span>
              {explanation && <span className="dmt-bank-secondary">{explanation}</span>}</td>
            <td data-label="Action">{action ? <button ref={bank.id === focusRequest?.target ? savedAction : undefined}
              className={action === "Pay now" ? "rounded-xl bg-[var(--payteam-success-action)] px-3 py-2 font-semibold text-white disabled:opacity-60"
                : action === "Verify bank" ? primary : "ptg-pill"} type="button" disabled={busy || loading}
              onClick={event => {
                setError(""); setNotice(""); setVerificationError(""); rowTrigger.current = event.currentTarget;
                if (action === "Pay now") { selectBankForReview(bank.id); setPayout(null); }
                else if (action === "Review verified details") setBankPanel({ context, step: "acceptance", revision, bankId: bank.id, attemptId: bank.attempt.id });
                else if (action === "Check status") refreshVerification(bank.id);
                else { setVerificationFee(null); setBankPanel({ context, step: "verification", bankId: bank.id }); }
              }}>{action}</button> : <span aria-label="No action available">—</span>}</td>
          </tr>;
        })}
          </tbody>
        </table>
      </div> : <p className="rounded-xl border border-dashed border-current/25 p-5 text-sm" role="status">No banks saved yet. Add a bank account to continue.</p>}
    </section>}
    {selected && <FormDialog title="Prepare payout" returnFocusRef={rowTrigger}
      close={() => { if (!busy) { selectBankForReview(""); setPayout(null); setError(""); } }}>
      <div className="ptg-dialog-inner space-y-3">
      <h2 className="text-lg font-semibold">Prepare payout</h2>
      <BankDetails bank={selected} />
      {destination?.bankId !== selected.id || !destination.details
        ? <p role={destination?.error ? "alert" : "status"}>{destination?.error || "Loading verified destination…"}</p>
        : !payout && <p className="text-sm">Verified holder and full account details will appear in the payout review.</p>}
      <form className={payout ? "hidden" : "space-y-2"} key={selected.id} onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const terms = { recipientId, beneficiaryId: selected.id, amount: String(values.get("amount")), mode: String(values.get("mode")) };
        setPayout(null);
        void run(async () => setPayout({ terms, review: await previewDmtPayout(terms) }));
      }}>
        <label className="block">Payment mode
          <select className={field} name="mode" defaultValue="" required disabled={busy} onChange={() => setPayout(null)}>
            <option value="" disabled>Choose a mode for the preview</option>
            {previewModes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
          </select>
        </label>
        <label className="block">Payout amount (INR)
          <input className={field} name="amount" inputMode="decimal" required maxLength={13} disabled={busy}
            pattern="(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?" title="Enter an INR amount with up to two decimal places"
            onChange={() => setPayout(null)} />
        </label>
        {!previewModes.length && <p role="status">The server has no preview modes available.</p>}
        <button className="ptg-pill" type="submit" disabled={busy || !previewModes.length || destination?.bankId !== selected.id || !destination.details}>{busy ? "Checking…" : "Preview payout charges"}</button>
      </form>
      {payout && <div className="space-y-1">
        <h3 className="font-semibold">Review payout preview</h3>
        <p>Preview mode {payout.review.mode}</p>
        <dl className="divide-y divide-current/15">
          {dmtReviewCharges(payout.review).map(({ label, amount }) =>
            <div key={label} className="flex flex-wrap justify-between gap-x-4 py-2"><dt>{label}</dt><dd>{amount}</dd></div>)}
        </dl>
        {destination?.bankId === selected.id && destination.details && <dl className="rounded-xl border border-current/15 p-3">
          <dt>Verified account holder</dt><dd className="font-semibold">{destination.details.accountHolderName}</dd>
          <dt>Full account number</dt><dd className="font-semibold break-all">{destination.details.accountNumber}</dd>
          <dt>IFSC</dt><dd>{destination.details.ifsc}</dd>
        </dl>}
        <p className="text-sm">This is a review preview based on the published DMT charges. It does not send a transfer.</p>
        <p>Expires at {new Date(payout.review.expiresAt).toLocaleTimeString()}</p>
        <button className="ptg-pill" type="button" disabled={busy} onClick={() => void run(async () => {
          try {
            const review = await reviewDmtPayout(payout.terms, payout.review);
            setPayout({ terms: payout.terms, review });
            setNotice("Preview is current.");
          } catch (failure) {
            setPayout(null);
            throw failure;
          }
        })}>{busy ? "Rechecking…" : "Recheck preview"}</button>
        <button className="ptg-pill" type="button" disabled={busy} onClick={() => { setPayout(null); setNotice(""); }}>Edit mode or amount</button>
        <div className="space-y-2 rounded-xl border border-current/15 p-3">
          <button className={primary} type="button" disabled aria-describedby="dmt-payout-disabled">Pay</button>
          <p id="dmt-payout-disabled" className="text-sm" role="status">
            Payout initiation not enabled yet. This preview cannot send a transfer.
          </p>
        </div>
      </div>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className="ptg-pill" type="button" disabled={busy} onClick={() => { selectBankForReview(""); setPayout(null); setError(""); }}>Back to saved banks</button>
      </div>
    </FormDialog>}
    {verifying && <FormDialog title="Verify bank" drawer returnFocusRef={rowTrigger} close={closeBankPanel}>
      <div className="ptg-dialog-inner space-y-3">
        <h2 className="text-lg font-semibold">Verify bank</h2>
        <BankDetails bank={verifying} />
        <p>Saving a bank is free. Your wallet is charged once only if verification succeeds and you accept the returned name.</p>
        {submissionEnabled && verificationAvailable && <p role={verificationFee?.error ? "alert" : "status"}>
          {verificationFee?.bankId === verifying.id && verificationFee.fee
            ? verificationFee.fee.feeWaived
              ? `Development fee waiver: the published Account Verify price is ${formatDmtPaise(verificationFee.fee.chargePaise)}, but no wallet amount will be deducted for this bank.`
              : `Account Verify charge: ${formatDmtPaise(verificationFee.fee.chargePaise)}. This is the complete wallet debit if you accept.`
            : verificationFee?.error || (verificationError ? "" : "Checking the current verification charge…")}
        </p>}
        {verificationFee?.fee && !verificationFee.fee.sufficientFunds &&
          <p role="alert">Insufficient MAIN wallet balance for bank verification. Add funds before submitting.</p>}
        {!submissionEnabled && <p>Live verification is unavailable. No verification request will be sent.</p>}
        {verificationError && <p role="alert">{verificationError}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy || !verificationAvailable || !submissionEnabled ||
            verificationFee?.bankId !== verifying.id || !verificationFee.fee?.sufficientFunds}
          onClick={submitVerification}>{busy ? "Verifying…" : "Submit bank verification"}</button>
          {(verificationError || verificationFee?.error || verificationFee?.fee?.sufficientFunds === false) &&
            <button type="button" className="ptg-pill" disabled={busy} onClick={() => {
              setVerificationError(""); setVerificationFee(null); setFeeRevision(value => value + 1);
            }}>Recheck verification charge</button>}
          <button type="button" className="ptg-pill" disabled={busy} onClick={closeBankPanel}>Cancel</button>
        </div>
      </div>
    </FormDialog>}
    {verifiedDetails && <DmtVerificationOffer bank={verifiedDetails} primary={primary} busy={busy}
      error={verificationError} returnFocusRef={rowTrigger} onDecision={resolveVerification}
      onCheckStatus={() => refreshVerification(verifiedDetails.id)} onClose={closeBankPanel} />}
    {registering && searched && <DmtRecipientForm key={searched} mobile={searched} values={registrationValues} fieldErrors={registrationFieldErrors} onChange={setRegistrationValues} onSave={register}
      onClose={() => { if (!busy) setRegistering(false); }} busy={busy} error={registrationError}
      field={field} primary={primary} returnFocusRef={recipientTrigger} />}
    {data && addingBank && recipientId && <FormDialog title="Add bank" drawer returnFocusRef={addBankTrigger} initialFocusRef={bankSearchInput}
      close={closeBankPanel}>
      <DmtBankForm key={recipientId} onSave={add} field={field} primary={primary}
        recipientNumber={searched || rememberedRecipientNumber(recipientId)} recipientDetails={data.recipientDetails}
        busy={busy || loading} error={bankError} bankSearchRef={bankSearchInput} onBack={closeBankPanel}
        onChangeRecipient={() => { closeBankPanel(); setBankError(""); setEditingRecipient(true); setError(""); requestFocus("recipient"); }} />
    </FormDialog>}
  </div>;
}
