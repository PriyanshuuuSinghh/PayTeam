import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { decideVerification, lookupRecipient, previewDmtPayout, readRecipient, recordVerification, registerRecipient, reviewDmtPayout, saveBank } from "./dmtApi";
import { bankRowAction, dmtBankRows, dmtBankSaveError, dmtError, dmtReviewCharges, dmtStatusBadge, verificationStatus } from "./dmtJourney";
import DmtBankForm from "./DmtBankForm";
import DmtRecipientForm from "./DmtRecipientForm";
import FormDialog from "../../components/workspace/FormDialog";

const field = "w-full rounded-xl border border-current/20 bg-[var(--payteam-field)] px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--payteam-focus)]";
const primary = "rounded-xl bg-[var(--payteam-action)] px-4 py-2.5 font-semibold text-white hover:bg-[var(--payteam-action-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60";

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
        recipientNumber: previous?.recipientId === recipientId && previous?.sessionTag === sessionTag ? previous.recipientNumber : undefined })); },
      error => { if (!controller.signal.aborted) setLoaded(previous => ({ recipientId, sessionTag, revision, error,
        recipientNumber: previous?.recipientId === recipientId && previous?.sessionTag === sessionTag ? previous.recipientNumber : undefined })); },
    );
    return () => controller.abort();
  }, [recipientId, sessionTag, revision]);
  const [bankId, selectBank] = useState("");
  const [addingBank, setAddingBank] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [editingRecipient, setEditingRecipient] = useState(false);
  const [focusRequest, setFocusRequest] = useState(null);
  const [bankError, setBankError] = useState("");
  const [payout, setPayout] = useState(null);
  const [verify, setVerify] = useState(null);
  const [reviewId, setReviewId] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const rowTrigger = useRef(null);
  const recipientTrigger = useRef(null);
  const addBankTrigger = useRef(null);
  const mobileInput = useRef(null);
  const banksHeading = useRef(null);
  const formHeading = useRef(null);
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
  const verifying = !loading && data?.otherBanks.find(bank => bank.id === verify);
  const verifiedDetails = !loading && data?.otherBanks.find(bank => bank.id === reviewId && bank.attempt?.status === "AWAITING_ACCEPTANCE");
  const recipientStep = editingRecipient || !data?.recipientId;
  const step = selected ? "Review" : recipientStep ? "Recipient" : "Bank";
  const requestFocus = target => setFocusRequest({ target });

  useEffect(() => {
    if (!focusRequest || focused.current === focusRequest || busy || loading) return;
    const frame = requestAnimationFrame(() => {
      const { target } = focusRequest;
      const destination = target === "recipient" ? mobileInput.current : target === "form" ? formHeading.current :
        (savedAction.current?.disabled ? banksHeading.current : savedAction.current ?? banksHeading.current);
      destination?.focus({ preventScroll: true });
      destination?.scrollIntoView({ block: "nearest" });
      if (document.activeElement === destination) focused.current = focusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, busy, loading, recipientId]);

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
    responseSnapshot.current = response;
    setLoaded(response);
    if (value.recipientId !== recipientId) setParams(value.recipientId ? { recipient: value.recipientId } : {});
  }

  function lookup(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const number = String(new FormData(form).get("number")).trim();
    void run(async () => {
      const result = await lookupRecipient(number);
      selectBank("");
      setAddingBank(false);
      setRegistering(!result.recipientId);
      setRegistrationError("");
      setEditingRecipient(false);
      setBankError("");
      setPayout(null);
      setVerify(null);
      setReviewId(null);
      showRecipient(result, number);
      if (result.recipientId) requestFocus("banks");
    });
  }

  function register(details) {
    setRegistrationError("");
    void run(async () => {
      const recipient = await registerRecipient(details);
      setRegistering(false);
      showRecipient(recipient, details.recipientNumber);
      requestFocus("banks");
      setNotice("Recipient registered. You can add a bank now.");
    }, failure => setRegistrationError(dmtError(failure)));
  }

  function add(details) {
    setBankError("");
    void run(async () => {
      const saved = await saveBank({
        recipientId,
        ...details,
      });
      setAddingBank(false);
      showRecipient(saved.recipient, searched);
      requestFocus(saved.bank.id);
      setNotice("Bank saved. Check its verification status below.");
    }, failure => setBankError(dmtBankSaveError(failure)));
  }

  return <div className="mx-auto w-full max-w-3xl space-y-4">
    <header className="space-y-3">
      <Link to="/user/dashboard" className="inline-flex text-sm font-semibold text-[var(--payteam-link)]">Back to dashboard</Link>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">DMT payout</h1>
      <ol aria-label="Payout steps" className="flex flex-wrap gap-2 text-sm font-semibold">
        {["Recipient", "Bank", "Review"].map((label, index) => <li key={label} aria-current={step === label ? "step" : undefined}
          className={step === label ? "rounded-full bg-[var(--payteam-action)] px-3 py-1 text-white" : "rounded-full border border-current/20 px-3 py-1"}>
          {index + 1}. {label}
        </li>)}
      </ol>
    </header>
    {recipientStep && !loading && <section className="ptg-panel space-y-4">
      <h2 className="text-xl font-semibold sm:text-2xl">Who are you sending money to?</h2>
      <p className="text-sm text-[var(--payteam-muted)]">Enter a recipient’s mobile number to find banks you saved under it in your PayTeam account.</p>
      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={lookup}>
        <label className="block w-full max-w-sm font-semibold">Recipient mobile number
          <input ref={mobileInput} className={field} name="number" type="tel" autoComplete="off" placeholder="Enter mobile number"
            maxLength={20} required disabled={busy} />
        </label>
        <button ref={recipientTrigger} className={primary} type="submit" disabled={busy}>{busy ? "Finding banks…" : "Submit"}</button>
      </form>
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
    {!recipientStep && !addingBank && <section className="ptg-panel space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 ref={banksHeading} tabIndex={-1} className="text-xl font-semibold">Choose a bank account</h2>
          <p className="text-sm text-[var(--payteam-muted)]">{searched ? `Recipient mobile ${searched}` : "Saved banks for this recipient."}</p>
        </div>
        <button className="ptg-pill" type="button" disabled={busy} onClick={() => {
          setEditingRecipient(true); setError(""); setNotice(""); requestFocus("recipient");
        }}>Change recipient</button>
      </header>
      {data.recipientDetails ? <dl className="grid gap-2 rounded-xl border border-current/15 p-3 text-sm sm:grid-cols-3">
        <div><dt>Full name</dt><dd className="font-semibold">{data.recipientDetails.fullName}</dd></div>
        <div><dt>City</dt><dd className="font-semibold">{data.recipientDetails.city}</dd></div>
        <div><dt>Date of birth</dt><dd className="font-semibold">{data.recipientDetails.dateOfBirth}</dd></div>
      </dl> : <p className="text-sm">This number was saved before recipient details were collected.
        {searched && <button className="ptg-pill ml-2" type="button" onClick={event => {
          recipientTrigger.current = event.currentTarget;
          setRegistrationError(""); setRegistering(true);
        }}>Add recipient details</button>}
      </p>}
      {rows.some(bank => bankRowAction(bank) === "Verify bank") && (!verificationAvailable || !submissionEnabled) &&
        <p className="text-sm text-[var(--payteam-muted)]">{verificationAvailable
          ? "Live bank verification is unavailable. You can record a request."
          : "Bank verification is unavailable under your current DMT scheme. You can still save banks."}</p>}
      {rows.length ? <ul className="grid gap-3">
        {rows.map(bank => {
          const action = bankRowAction(bank);
          const { label, tone } = dmtStatusBadge(bank);
          return <li key={bank.id} className="flex flex-col gap-3 rounded-xl border border-current/15 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1"><BankDetails bank={bank} />
              <span className="ptg-status" data-status={tone}>{label}</span>
              {bank.status !== "VERIFIED" && <p>{verificationStatus(bank)}</p>}
            </div>
            {action && <button ref={bank.id === focusRequest?.target ? savedAction : undefined} className={action === "Pay now"
              ? "self-start rounded-xl bg-[var(--payteam-success-action)] px-4 py-2 font-semibold text-white disabled:opacity-60"
              : action === "Verify bank" ? primary : "ptg-pill self-start"} type="button"
              disabled={busy || loading || (action === "Verify bank" && !verificationAvailable)}
            onClick={event => {
              setError("");
              setNotice("");
              if (action === "Check status") { setRevision(n => n + 1); return; }
              rowTrigger.current = event.currentTarget;
              if (action === "Pay now") { selectBank(bank.id); setPayout(null); }
              else if (action === "Review verified details") setReviewId(bank.id);
              else setVerify(bank.id);
            }}>{action}</button>}
          </li>;
        })}
      </ul> : <p>No banks saved for this number. Add one to continue.</p>}
      <div className="flex flex-wrap gap-2">
        <button ref={addBankTrigger} className={rows.length ? "ptg-pill" : primary} type="button" disabled={busy || loading}
          onClick={() => { setBankError(""); setError(""); setNotice(""); setAddingBank(true); requestFocus("form"); }}>Add Bank</button>
        {recipientId && <button className="ptg-pill" type="button" disabled={busy || loading}
          onClick={() => { setError(""); setRevision(n => n + 1); }}>Refresh bank status</button>}
      </div>
    </section>}
    {selected && <FormDialog title="Prepare payout" returnFocusRef={rowTrigger}
      close={() => { if (!busy) { selectBank(""); setError(""); } }}>
      <div className="ptg-dialog-inner space-y-3">
      <h2 className="text-lg font-semibold">Prepare payout</h2>
      <BankDetails bank={selected} />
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
        <button className="ptg-pill" type="submit" disabled={busy || !previewModes.length}>{busy ? "Checking…" : "Preview payout charges"}</button>
      </form>
      {payout && <div className="space-y-1">
        <h3 className="font-semibold">Review payout preview</h3>
        <p>Preview mode {payout.review.mode}</p>
        <dl className="divide-y divide-current/15">
          {dmtReviewCharges(payout.review).map(({ label, amount }) =>
            <div key={label} className="flex flex-wrap justify-between gap-x-4 py-2"><dt>{label}</dt><dd>{amount}</dd></div>)}
        </dl>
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
      </div>}
      <p>Mode availability, transfer limits, instant charges, tax and the final payable amount are unavailable. Sending money is disabled.</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className="ptg-pill" type="button" disabled={busy} onClick={() => { selectBank(""); setError(""); }}>Back to saved banks</button>
      </div>
    </FormDialog>}
    {verifying && <FormDialog title="Verify bank" returnFocusRef={rowTrigger}
      close={() => { if (!busy) { setVerify(null); setError(""); } }}>
      <div className="ptg-dialog-inner space-y-3">
        <h2 className="text-lg font-semibold">Verify bank</h2>
        <BankDetails bank={verifying} />
        <p>You can request verification for this saved account and IFSC. No fee is charged on bank save or verification.</p>
        {!submissionEnabled && <p>Live verification is unavailable. This request can only record a blocked attempt.</p>}
        {error && <p role="alert">{error}</p>}
        <button type="button" className="ptg-pill" disabled={busy || !verificationAvailable} onClick={() => void run(async () => {
          if (!verificationAvailable) return;
          await recordVerification(verifying.id);
          setVerify(null);
          setReviewId(verifying.id);
          setNotice(submissionEnabled ? "Check the saved bank’s verification result below." : "Verification request recorded. No fee was charged.");
          setRevision(n => n + 1);
        })}>{submissionEnabled ? (busy ? "Verifying…" : "Submit bank verification") :
          (busy ? "Recording…" : "Record verification request")}</button>
        <button type="button" className="ptg-pill" disabled={busy} onClick={() => { setVerify(null); setError(""); }}>Cancel</button>
      </div>
    </FormDialog>}
    {verifiedDetails && <FormDialog title="Review verified bank details" returnFocusRef={rowTrigger}
      close={() => { if (!busy) { setReviewId(null); setError(""); } }}>
      <div className="ptg-dialog-inner space-y-3">
        <h2 className="text-lg font-semibold">Review verified bank details</h2>
        <BankDetails bank={{ ...verifiedDetails, status: "AWAITING_ACCEPTANCE",
          accountHolderName: verifiedDetails.attempt.verifiedAccountHolderName }} />
        <p>Accepting marks the bank verified and replaces the entered holder name with the name shown here. No money will be sent.</p>
        {error && <p role="alert">{error}</p>}
        {["accept", "decline"].map(decision => <button key={decision} type="button" className="ptg-pill" disabled={busy}
          onClick={() => void run(async () => {
            await decideVerification(verifiedDetails.id, verifiedDetails.attempt.id, decision);
            setReviewId(null);
            setNotice(decision === "accept" ? "Verified bank details accepted." : "Verified bank details declined.");
            setRevision(n => n + 1);
          })}>{decision === "accept" ? "OK" : "Decline"}</button>)}
      </div>
    </FormDialog>}
    {registering && searched && <DmtRecipientForm key={searched} mobile={searched} onSave={register}
      onClose={() => { if (!busy) setRegistering(false); }} busy={busy} error={registrationError}
      field={field} primary={primary} returnFocusRef={recipientTrigger} />}
    {data && addingBank && recipientId && <FormDialog title="Add Bank" wide returnFocusRef={addBankTrigger}
      close={() => { if (!busy) setAddingBank(false); }}>
      <DmtBankForm key={recipientId} onSave={add} field={field} primary={primary}
        busy={busy || loading} error={bankError} headingRef={formHeading} onBack={() => setAddingBank(false)} />
    </FormDialog>}
  </div>;
}
