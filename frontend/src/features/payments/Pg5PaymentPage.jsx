import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { getPaymentOverview, previewPayment, initiatePayment, getPayment, verifyPayment } from "./pg5Api";

const route = "/user/payments/add-money";
const terminal = status => ["SUCCESS", "FAILED", "REVERSED"].includes(status);
const validAmount = value => /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value) && Number(value) > 0;
const errorText = error => {
  const code = error?.response?.data?.code;
  if (code === "PG5_PREVIEW_STALE" || code === "PG5_PRICING_CHANGED") return "Pricing or eligibility changed. Review a fresh preview before paying.";
  if (code === "PG5_RECONCILIATION_REQUIRED") return "The payment outcome is not confirmed. Check the existing order; do not pay again.";
  if (error?.response?.status === 429) return "Please wait before checking again.";
  if (error?.response?.status === 404 || error?.response?.status === 503) return "Payment service is currently unavailable or the order could not be confirmed.";
  if (error?.response?.status === 403) return "An eligible account with approved KYC is required.";
  return "The request could not be confirmed. Retry the same payment attempt if one exists.";
};
function readAttempt(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function Amounts({ data, quote = false }) {
  return <dl className="space-y-2 text-sm">
    <div className="flex justify-between gap-4"><dt>Amount paid{quote ? " (proposed)" : " / requested"}</dt><dd>₹{data.amount}</dd></div>
    <div className="flex justify-between gap-4"><dt>{quote ? "Service charge" : "Total deductions"}</dt><dd>₹{quote ? data.serviceCharge : data.totalDeductions}</dd></div>
    {quote && <div className="flex justify-between gap-4"><dt>Instant charge</dt><dd>₹{data.instantCharge}</dd></div>}
    <div className="flex justify-between gap-4"><dt>{quote || data.status !== "SUCCESS" ? "Expected wallet credit" : "Wallet credit"}</dt><dd className="font-semibold">₹{data.walletCredit}</dd></div>
    <div className="flex justify-between gap-4"><dt>{quote || data.status !== "SUCCESS" ? "Expected coins" : "Coins earned"}</dt><dd>{data.coinsEarned}</dd></div>
    {!quote && data.cashback !== "0.00" && <div className="flex justify-between gap-4"><dt>Cashback</dt><dd>₹{data.cashback}</dd></div>}
  </dl>;
}
async function downloadReceipt(data) {
  if (data.status !== "SUCCESS") return;
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF();
  pdf.setFontSize(20); pdf.text("PayTeam payment receipt", 18, 24);
  pdf.setFontSize(11);
  const rows = ["Status: SUCCESS (verified)", "Reference: " + data.request_id,
    "Amount paid: INR " + data.amount, "Deductions: INR " + data.totalDeductions,
    "Wallet credit: INR " + data.walletCredit, "Coins earned: " + data.coinsEarned,
    "Cashback: INR " + data.cashback, "Payment gateway: Silver PG 5"];
  rows.forEach((line, index) => pdf.text(line, 18, 40 + index * 9));
  pdf.save("PayTeam-" + data.request_id.replace(/[^A-Za-z0-9_-]/g, "_") + ".pdf");
}
export default function Pg5PaymentPage() {
  const { user } = useAuth();
  const owner = user?.id == null ? null : String(user.id);
  const key = owner ? "payteam:pg5:attempt:" + owner : null;
  const [params] = useSearchParams();
  const requestId = params.get("requestId");
  const history = params.get("history") === "1";
  const navigate = useNavigate();
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState(null);
  const [data, setData] = useState(null);
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(null);
  const lock = useRef(false);
  const current = useRef(null);
  current.current = { owner, token: localStorage.getItem("accessToken"), requestId };
  const sameSession = session => current.current.owner === session.owner && current.current.token === session.token &&
    localStorage.getItem("accessToken") === session.token && current.current.requestId === session.requestId;
  function remember(next) {
    if (!key) throw new Error("Customer unavailable");
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
    setAttempt(next);
  }
  useEffect(() => { setAttempt(key ? readAttempt(key) : null); }, [key, requestId]);
  useEffect(() => {
    setData(null); setOverview(null); setError("");
    if (!owner) return;
    const controller = new AbortController();
    const session = current.current;
    let timer, wake, stopped = false;
    const active = () => !stopped && sameSession(session);
    async function load() {
      try {
        if (!requestId) {
          if (history) { const value = await getPaymentOverview(controller.signal); if (active()) setOverview(value); }
          return;
        }
        let value = await getPayment(requestId, controller.signal);
        if (!active()) return;
        setData(value);
        if (terminal(value.status)) {
          if (readAttempt(key)?.requestId === requestId) remember(null);
          return;
        }
        // Bounded provider checks; the server validates status and settles atomically.
        for (let i = 0; i < 3 && value.status === "PENDING" && active(); i++) {
          await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, 12000); });
          if (!active()) return;
          try { value = await verifyPayment(requestId, controller.signal); }
          catch (failure) { if (active()) setError(errorText(failure)); return; }
          if (!active()) return;
          setData(value); setError("");
          if (terminal(value.status)) { if (readAttempt(key)?.requestId === requestId) remember(null); return; }
        }
      } catch (failure) { if (active()) setError(errorText(failure)); }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); wake?.(); controller.abort(); };
  }, [owner, requestId, history]);
  function updateAmount(value) { setAmount(value); setQuote(null); setError(""); }
  async function action(work) {
    if (lock.current || !owner) return;
    lock.current = true; setBusy(true); setError("");
    const session = current.current;
    try { await work(session); }
    catch (failure) { if (sameSession(session)) setError(errorText(failure)); }
    finally { lock.current = false; setBusy(false); }
  }
  const review = () => action(async session => {
    const value = await previewPayment(amount);
    if (sameSession(session)) setQuote(value);
  });
  const pay = () => action(async session => {
    let next = readAttempt(key);
    if (next?.requestId && next.requestId !== requestId) { navigate(route + "?requestId=" + encodeURIComponent(next.requestId)); return; }
    if (!next) {
      if (!quote) return;
      next = { amount: quote.amount, pricingFingerprint: quote.pricingFingerprint, key: crypto.randomUUID() };
      // Persist before sending; a timeout must retain the exact same idempotency key.
      remember(next);
    }
    let value;
    try { value = await initiatePayment(next); }
    catch (failure) {
      if (sameSession(session) && ["PG5_PREVIEW_STALE", "PG5_PRICING_CHANGED"].includes(failure?.response?.data?.code)) { remember(null); setQuote(null); }
      throw failure;
    }
    if (!sameSession(session)) return;
    if (typeof value?.request_id !== "string") throw new Error("Missing payment reference");
    remember({ ...next, requestId: value.request_id });
    if (value.status === "PENDING" && value.payment_url) {
      const url = new URL(value.payment_url);
      if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Invalid checkout URL");
      window.location.assign(url.toString());
    } else navigate(route + "?requestId=" + encodeURIComponent(value.request_id));
  });
  const refresh = () => action(async session => {
    const value = await verifyPayment(requestId);
    if (!sameSession(session)) return;
    setData(value);
    if (terminal(value.status) && readAttempt(key)?.requestId === requestId) remember(null);
  });
  return <div className="ptg-dashboard space-y-4">
    <Link className="ptg-pill" to="/user/dashboard">Back to dashboard</Link>
    <section className="ptg-panel p-5 space-y-4 max-w-2xl" aria-busy={busy}>
      <h1 className="text-xl font-semibold">{requestId ? "Payment status" : history ? "Recent Add Money transactions" : "Add Money"}</h1>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {requestId ? <>{data?.request_id === requestId ? <>
        <p className="text-sm break-all">Reference: {data.request_id}</p>
        <p role="status" className="font-semibold">{data.reconciliation_required ? "Verification required" : data.status === "SUCCESS" ? "Payment successful" : data.status === "FAILED" ? "Payment failed" : data.status}</p>
        <Amounts data={data} />
        {data.status !== "SUCCESS" && <p>No new credit is shown as completed until the backend verifies success.</p>}
        {!terminal(data.status) && <button type="button" className="ptg-pill" disabled={busy || data.status === "INITIATED"} onClick={refresh}>Verify payment</button>}
        {data.status === "PENDING" && attempt?.requestId === requestId && !data.reconciliation_required && <button type="button" className="ptg-pill" disabled={busy} onClick={pay}>Resume checkout</button>}
        {data.status === "SUCCESS" && !data.reconciliation_required && <div className="flex flex-wrap gap-3">
          <button type="button" className="ptg-pill" disabled={busy} onClick={() => action(() => downloadReceipt(data))}>Download receipt</button>
          <button type="button" className="ptg-pill" onClick={() => window.print()}>Print receipt</button>
        </div>}
      </> : <p role="status">{error ? "Payment not confirmed." : "Loading payment…"}</p>}</> : history ? <>
        {overview ? <><p>Wallet balance: ₹{overview.balance}</p>{overview.transactions.length ? <div className="space-y-2">{overview.transactions.map(row => <Link key={row.transactionId} className="ptg-pill flex justify-between gap-2" to={route + "?requestId=" + encodeURIComponent(row.request_id)}><span>₹{row.amount}</span><span>{row.status}</span></Link>)}</div> : <p>No Add Money transactions yet.</p>}</> : <p>{error ? "History unavailable." : "Loading history…"}</p>}
      </> : attempt ? <>
        <p>There is an existing payment attempt for ₹{attempt.amount}. Check it before creating another order.</p>
        <button type="button" className="ptg-pill" disabled={busy} onClick={pay}>{busy ? "Checking…" : "Resume existing payment"}</button>
      </> : <>
        <label className="block text-sm font-medium" htmlFor="pg5-amount">Enter amount (₹)</label>
        <input id="pg5-amount" inputMode="decimal" value={amount} disabled={busy} onChange={event => updateAmount(event.target.value)} className="w-full rounded-xl border border-slate-400 bg-transparent p-3" placeholder="1000.00" />
        <div className="flex flex-wrap gap-2">{[100,500,1000,2000].map(value => <button key={value} type="button" className="ptg-pill" disabled={busy} onClick={() => updateAmount(String(value))}>₹{value}</button>)}</div>
        {quote ? <><Amounts data={quote} quote/><button type="button" className="ptg-add-money" disabled={busy} onClick={pay}>{busy ? "Creating payment…" : "Pay ₹" + quote.amount}</button></> : <button type="button" className="ptg-pill" disabled={busy || !validAmount(amount)} onClick={review}>{busy ? "Checking pricing…" : "Review charges"}</button>}
        <p className="text-xs">Charges and availability are calculated by PayTeam's server. No money is credited until the provider confirms success.</p>
      </>}
      <Link className="ptg-pill" to={history ? route : route + "?history=1"}>{history ? "Add Money" : "View recent transactions"}</Link>
    </section>
  </div>;
}
