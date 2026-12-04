import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { getPaymentOverview, getPaymentGateways, previewPayment, initiatePayment, getPayment, verifyPayment } from "./pg5Api";
import { isRoundAmount, nearbyAmounts } from "./pg5AmountOptions";
import { invoiceStatus, invoiceSettlement, invoicePath, invoiceIsFinal, invoiceCanVerify, invoiceLines, gatewayName } from "./pg5Invoice";

const route = "/user/payments/add-money";

function formatRate(rule) {
  if (!rule || rule.type === "disabled") return "None";
  const amount = item => item.type === "percentage" ? item.value + "%" : "₹" + item.value;
  const base = rule.type === "slab" ? rule.slabs.map(item => (item.upTo == null ? "Above last slab" : "Up to ₹" + item.upTo) + ": " + amount(item)).join("; ") : amount(rule);
  return base + (rule.minimum != null ? " · min ₹" + rule.minimum : "") + (rule.maximum != null ? " · max ₹" + rule.maximum : "");
}
function RateList({ mode }) {
  return <div className="space-y-2 text-sm">{mode.methods.map(method => <div key={method.operator.id} className="rounded-lg border border-slate-400/30 p-2">
    <strong>{method.operator.name}</strong>
    <div className="flex justify-between gap-3"><span>Service charge</span><span>{formatRate(method.charge)}</span></div>
    {mode.settlementType === "INSTANT" && <div className="flex justify-between gap-3"><span>Instant charge</span><span>{formatRate(method.instantCharge)}</span></div>}
    <div className="flex justify-between gap-3"><span>Coins multiplier</span><span>{method.coinsMultiplier}×</span></div>
  </div>)}</div>;
}
const validAmount = value => /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value) && Number(value) > 0;
const errorText = error => {
  const code = error?.response?.data?.code;
  if (code === "PG5_POLICY_UNAVAILABLE") return "Payment configuration is temporarily unavailable.";
  if (code === "PG5_AMOUNT_LIMIT") return "Choose an amount within the permitted transaction limits.";
  if (code === "PG5_INSTANT_FUNDING_UNAVAILABLE") return "Instant loading is currently unavailable. Choose T+1 instead.";
  if (code === "PG5_METHOD_PRICING_INCOMPLETE" || code === "PG5_UNIFORM_PRICING_MISMATCH") return "Payment method pricing is temporarily unavailable.";
  if (code === "PG5_NON_ROUND_AMOUNT_REQUIRED") return "Choose one of the nearby payment amounts first.";
  if (code === "PG5_PREVIEW_STALE" || code === "PG5_PRICING_CHANGED") return "Pricing or eligibility changed. Review a fresh preview before paying.";
  if (code === "PG5_RECONCILIATION_REQUIRED") return "The payment outcome is not confirmed. Check the existing order; do not pay again.";
  if (code === "PG5_INITIATION_IN_PROGRESS") return "The provider may still be processing this request. Verify again shortly.";
  if (error?.response?.status === 429) return "Please wait before checking again.";
  if (error?.response?.status === 404 || error?.response?.status === 503) return "Payment service is currently unavailable or the order could not be confirmed.";
  if (error?.response?.status === 403) return "An eligible account with approved KYC is required.";
  return "The request could not be confirmed. Retry the same payment attempt if one exists.";
};
function readAttempt(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function Amounts({ data, quote = false }) {
  if (data.methods) return <div className="space-y-3">
    <p className="font-medium">Exact amount: ₹{data.amount} · {data.settlementType === "INSTANT" ? "Instant" : "T+1"}</p>
    <p className="text-sm">{data.uniformPricing ? "The same charges and coins apply to any payment method offered on the secure checkout." : "Choose your payment method on the secure checkout. The corresponding listed charges will apply."}</p>
    {(data.uniformPricing ? data.methods.slice(0,1) : data.methods).map(method => <div key={method.operator.id} className="rounded-xl border border-slate-400/40 p-3 space-y-2 text-sm">
      <strong>{data.uniformPricing ? "All checkout methods" : method.operator.name}</strong>
      <div className="flex justify-between"><span>Service charge</span><span>₹{method.serviceCharge}</span></div>
      {data.settlementType === "INSTANT" && <div className="flex justify-between"><span>Instant charge</span><span>₹{method.instantCharge}</span></div>}
      <div className="flex justify-between"><span>Expected wallet credit</span><strong>₹{method.walletCredit}</strong></div>
      <div className="flex justify-between"><span>Expected coins</span><span>{method.coinsEarned}</span></div>
    </div>)}
  </div>;
  return <dl className="space-y-2 text-sm">
    <div className="flex justify-between gap-4"><dt>{!quote && invoiceStatus(data) === "SUCCESS" ? "Amount paid" : "Requested amount"}</dt><dd>₹{data.amount}</dd></div>
    {data.paymentMethod && <div className="flex justify-between gap-4"><dt>Payment method</dt><dd>{data.paymentMethod}</dd></div>}
    {data.settlementType && <div className="flex justify-between gap-4"><dt>Wallet loading</dt><dd>{data.settlementType === "INSTANT" ? "Instant" : "T+1"}</dd></div>}
    {data.serviceCharge != null && <div className="flex justify-between gap-4"><dt>Service charge</dt><dd>₹{data.serviceCharge}</dd></div>}
    {data.settlementType === "INSTANT" && data.instantCharge != null && <div className="flex justify-between gap-4"><dt>Instant charge</dt><dd>₹{data.instantCharge}</dd></div>}
    {data.totalDeductions != null && <div className="flex justify-between gap-4"><dt>Total deductions</dt><dd>₹{data.totalDeductions}</dd></div>}
    <div className="flex justify-between gap-4"><dt>{quote || invoiceSettlement(data) !== "Wallet credited" ? "Expected wallet credit" : "Wallet credit"}</dt><dd className="font-semibold">{data.walletCredit == null ? "Not confirmed" : "₹" + data.walletCredit}</dd></div>
    <div className="flex justify-between gap-4"><dt>{quote || invoiceSettlement(data) !== "Wallet credited" ? "Expected coins" : "Coins earned"}</dt><dd>{data.coinsEarned ?? "Not confirmed"}</dd></div>
    {!quote && data.cashback !== "0.00" && <div className="flex justify-between gap-4"><dt>Cashback</dt><dd>₹{data.cashback}</dd></div>}
  </dl>;
}
async function downloadReceipt(data) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF();
  pdf.setFontSize(20); pdf.text("PayTeam payment invoice", 18, 24);
  pdf.setFontSize(11);
  let y = 40;
  for (const line of invoiceLines(data)) {
    const lines = pdf.splitTextToSize(line, 174);
    if (y + lines.length * 6 > 275) { pdf.addPage(); y = 24; }
    pdf.text(lines, 18, y); y += lines.length * 6 + 3;
  }
  pdf.save("PayTeam-" + data.request_id.replace(/[^A-Za-z0-9_-]/g, "_") + ".pdf");
}
export default function Pg5PaymentPage() {
  const { user } = useAuth();
  const owner = user?.id == null ? null : String(user.id);
  const key = owner ? "payteam:pg5:attempt:" + owner : null;
  const [params] = useSearchParams();
  const location = useLocation();
  const invoiceRoute = location.pathname === "/user/payments/invoice";
  const requestId = params.get("requestId");
  const history = !requestId && params.get("history") === "1";
  const navigate = useNavigate();
  const [amount, setAmount] = useState("");
  const [settlementType, setSettlementType] = useState("");
  const [gateways, setGateways] = useState(null);
  const [gatewayCode, setGatewayCode] = useState("");
  const selectedGateway = gateways?.find(item => item.gatewayCode === gatewayCode);
  const selectedMode = selectedGateway?.modes.find(mode => mode.settlementType === settlementType);
  const [suggestions, setSuggestions] = useState([]);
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
    if (!owner || requestId || history || invoiceRoute || readAttempt(key)) return;
    const controller = new AbortController();
    const session = current.current;
    setGateways(null);
    getPaymentGateways(controller.signal).then(items => { if (!Array.isArray(items)) throw new Error("Invalid gateway list"); if (!controller.signal.aborted && sameSession(session)) setGateways(items); }).catch(failure => { if (!controller.signal.aborted && sameSession(session)) { setGateways([]); setError(errorText(failure)); } });
    return () => controller.abort();
  }, [owner, key, requestId, history, invoiceRoute]);
  useEffect(() => {
    if (!owner) return;
    if (requestId && !invoiceRoute) {
      navigate(invoicePath(requestId), { replace: true });
    } else if (!requestId && !history) {
      const saved = readAttempt(key)?.requestId;
      if (saved) navigate(invoicePath(saved), { replace: true });
      else if (invoiceRoute) navigate(route + "?history=1", { replace: true });
    }
  }, [owner, key, requestId, invoiceRoute, history, navigate]);
  useEffect(() => {
    setData(null); setOverview(null); setError("");
    if (!owner || (requestId && !invoiceRoute) || (invoiceRoute && !requestId)) return;
    const controller = new AbortController();
    const session = current.current;
    let timer, stopped = false, firstRead = true;
    const active = () => !stopped && sameSession(session);
    async function load() {
      if (!active()) return;
      let again = Boolean(requestId || history);
      try {
        if (lock.current || document.visibilityState === "hidden") return;
        if (!requestId) {
          if (history) { const value = await getPaymentOverview(controller.signal); if (active()) { setOverview(value); setError(""); } }
          return;
        }
        let value = await getPayment(requestId, controller.signal);
        if (!active() || lock.current) return;
        // Do one immediate provider verification on entry. Afterwards read only the
        // persisted status; the backend worker continues checking without this page.
        if (firstRead && invoiceCanVerify(value)) {
          firstRead = false;
          setData(value);
          try { value = await verifyPayment(requestId, controller.signal); }
          catch (failure) { if (active()) setError(errorText(failure)); return; }
        }
        firstRead = false;
        if (!active() || lock.current) return;
        setData(previous => value.status === "INITIATED" && previous?.request_id === requestId && previous.providerLookup === "NOT_FOUND" && !value.providerLookup
          ? { ...value, providerLookup: "NOT_FOUND" } : value);
        setError("");
        if (invoiceIsFinal(value) && readAttempt(key)?.requestId === requestId) remember(null);
        again = invoiceCanVerify(value) || invoiceStatus(value) === "PENDING" || value.settlementStatus === "AWAITING_RELEASE" || value.settlementStatus === "AWAITING_FUNDS";
      } catch (failure) { if (active()) setError(errorText(failure)); }
      finally { if (active() && again) timer = setTimeout(load, 15000); }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); controller.abort(); };
  }, [owner, requestId, history, invoiceRoute]);
  function updateAmount(value) { setAmount(value); setSuggestions(nearbyAmounts(value)); setQuote(null); setError(""); }
  function chooseGateway(value) { setGatewayCode(value); setSettlementType(""); setAmount(""); setSuggestions([]); setQuote(null); setError(""); }
  function chooseSettlement(value) { setSettlementType(value); setAmount(""); setSuggestions([]); setQuote(null); setError(""); }
  async function action(work) {
    if (lock.current || !owner) return;
    lock.current = true; setBusy(true); setError("");
    const session = current.current;
    try { await work(session); }
    catch (failure) { if (sameSession(session)) setError(errorText(failure)); }
    finally { lock.current = false; setBusy(false); }
  }
  const review = () => action(async session => {
    const value = await previewPayment(amount, settlementType, undefined, gatewayCode);
    if (sameSession(session)) setQuote(value);
  });
  const pay = () => {
    if (lock.current || !owner || (!readAttempt(key) && !quote)) return;
    // Open synchronously from the user gesture, before the asynchronous order request.
    // The parent becomes the invoice, so closing the checkout tab cannot lose it.
    let checkoutTab = null, handedOff = false;
    try { checkoutTab = window.open("about:blank", "_blank"); if (checkoutTab) { checkoutTab.opener = null; checkoutTab.document.title = "Preparing secure checkout"; checkoutTab.document.body.textContent = "Preparing your secure PayTeam checkout…"; } } catch { checkoutTab?.close(); checkoutTab = null; }
    return action(async session => {
    let next = readAttempt(key);
    if (next?.requestId && next.requestId !== requestId) { navigate(invoicePath(next.requestId)); return; }
    if (!next) {
      if (!quote) return;
      next = { amount: quote.amount, settlementType: quote.settlementType, gatewayCode: quote.gatewayCode ?? gatewayCode, pricingFingerprint: quote.pricingFingerprint, key: crypto.randomUUID() };
      // Persist before sending; a timeout must retain the exact same idempotency key.
      remember(next);
    }
    if (!next.settlementType) { setError("This attempt uses the retired pricing flow. Check its transaction history; do not create a replacement payment."); return; }
    let value;
    try { value = await initiatePayment(next); }
    catch (failure) {
      if (sameSession(session) && ["PG5_PREVIEW_STALE", "PG5_PRICING_CHANGED", "PG5_POLICY_UNAVAILABLE", "PG5_AMOUNT_LIMIT", "PG5_METHOD_PRICING_INCOMPLETE", "PG5_UNIFORM_PRICING_MISMATCH", "PG5_INSTANT_FUNDING_UNAVAILABLE"].includes(failure?.response?.data?.code)) { remember(null); setQuote(null); }
      throw failure;
    }
    if (!sameSession(session)) return;
    if (typeof value?.request_id !== "string") throw new Error("Missing payment reference");
    remember({ ...next, requestId: value.request_id });
    if (value.status === "PENDING" && value.payment_url) {
      const url = new URL(value.payment_url);
      if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Invalid checkout URL");
      if (checkoutTab) {
        navigate(invoicePath(value.request_id), { replace: true });
        if (!checkoutTab.closed) { checkoutTab.location.replace(url.toString()); handedOff = true; }
      } else {
        // Popup blockers: same-tab provider return and saved invoice pointer remain available.
        window.location.assign(url.toString());
      }
    } else navigate(invoicePath(value.request_id), { replace: true });
    }).finally(() => { if (!handedOff && checkoutTab && !checkoutTab.closed) checkoutTab.close(); });
  };
  const refresh = () => action(async session => {
    const value = await verifyPayment(requestId);
    if (!sameSession(session)) return;
    setData(value);
    if (invoiceIsFinal(value) && readAttempt(key)?.requestId === requestId) remember(null);
  });
  function startSeparatePayment() {
    if (lock.current || data?.status !== "INITIATED" || data?.providerLookup !== "NOT_FOUND" ||
        readAttempt(key)?.requestId !== requestId) return;
    if (!window.confirm("The provider cannot locate this order. Its outcome is still unconfirmed. Continue only if no checkout opened and no money was debited. The old order stays in history; do not pay it again.")) return;
    // Only dismiss the local navigation pointer; keep the original server order
    // and its idempotency key intact. A new order requires a new explicit quote/pay.
    remember(null);
    setAmount(""); setSettlementType(""); setSuggestions([]); setQuote(null); setData(null);
    navigate(route);
  }
  return <div className="ptg-dashboard space-y-4">
    <Link className="ptg-pill" to="/user/dashboard">Back to dashboard</Link>
    {requestId && <style>{"@media print { body * { visibility: hidden !important; } .pt-payment-invoice, .pt-payment-invoice * { visibility: visible !important; } .pt-payment-invoice { position: absolute !important; inset: 0 auto auto 0 !important; width: 100% !important; max-width: none !important; color: black !important; background: white !important; box-shadow: none !important; } .pt-payment-invoice button, .pt-payment-invoice a, .pt-payment-invoice button *, .pt-payment-invoice a * { visibility: hidden !important; } }"}</style>}
    <section className={`ptg-panel p-5 space-y-4 ${requestId ? "pt-payment-invoice max-w-2xl" : "max-w-4xl"}`} aria-busy={busy}>
      <h1 className="text-xl font-semibold">{requestId ? "Payment invoice" : history ? "Recent Add Money transactions" : "Add Money"}</h1>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {requestId ? <>{data?.request_id === requestId ? <>
        <p className="text-sm break-all">Reference: {data.request_id}</p>
        <p className="text-sm">Gateway: {gatewayName(data.gateway)}</p>
        {data.createdAt && <p className="text-sm">Created: {new Date(data.createdAt).toLocaleString()}</p>}
        <p role="status" className="font-semibold">Payment: {invoiceStatus(data)}</p>
        <p className="text-sm">Settlement: {invoiceSettlement(data)}</p>
        {invoiceStatus(data) === "SUCCESS" && data.settlementType === "T_PLUS_1" && ["AWAITING_FUNDS", "AWAITING_RELEASE"].includes(data.settlementStatus) && !data.reconciliation_required && data.walletCredit != null &&
          <p className="text-sm">Settlement Wallet: ₹{data.walletCredit} from this payment. {data.settlementStatus === "AWAITING_RELEASE" ? "Automatically released after the 24-hour holding period." : "Available to spend only after legacy settlement confirmation."}</p>}
        {invoiceStatus(data) === "PENDING" && <p>{data.providerStatus === "SUCCESS" || data.status === "SUCCESS" ? "Payment confirmed by provider; wallet settlement is still pending." : "Payment is awaiting Nixasoft confirmation. Closing or cancelling checkout does not confirm failure."}</p>}
        {data.reconciliation_required && <p className="text-sm">This transaction requires verification or reconciliation. Do not pay again for this order.</p>}
        {data.providerLookup === "NOT_FOUND" && <p role="status">The provider cannot locate this order yet. No payment or wallet credit has been confirmed. Keep this reference for reconciliation.</p>}
        {data.providerLookup === "NOT_FOUND" && data.status === "INITIATED" && attempt?.requestId === requestId &&
          <button type="button" className="ptg-pill" disabled={busy} onClick={startSeparatePayment}>Start a separate payment</button>}
        <Amounts data={data} />
        {invoiceCanVerify(data) && <button type="button" className="ptg-pill" disabled={busy} onClick={refresh}>Verify payment</button>}
        {invoiceCanVerify(data) && attempt?.requestId === requestId && data.canResumeCheckout === true && !data.reconciliation_required && <button type="button" className="ptg-pill" disabled={busy} onClick={pay}>Resume checkout</button>}
        <div className="flex flex-wrap gap-3">
          <button type="button" className="ptg-pill" disabled={busy} onClick={() => action(() => downloadReceipt(data))}>Download invoice</button>
          <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button>
        </div>
      </> : <p role="status">{error ? "Payment not confirmed." : "Loading payment…"}</p>}</> : history ? <>
        {overview ? <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-400/40 p-3"><p className="text-sm">Main Wallet</p><strong>{overview.balance == null ? "—" : "₹" + overview.balance}</strong><p className="text-xs">Available to spend</p></div>
            <div className="rounded-xl border border-slate-400/40 p-3"><p className="text-sm">Settlement Wallet</p><strong>{overview.settlementBalance == null ? "—" : "₹" + overview.settlementBalance}</strong><p className="text-xs">T+1 · not yet spendable</p></div>
          </div>
          {overview.transactions.length ? <div className="space-y-2">{overview.transactions.map(row => <Link key={row.transactionId} className="ptg-pill flex justify-between gap-2" to={invoicePath(row.request_id)}><span>{gatewayName(row.gateway)} · ₹{row.amount}</span><span>{invoiceStatus(row)} · {invoiceSettlement(row)}</span></Link>)}</div> : <p>No Add Money transactions yet.</p>}
        </> : <p>{error ? "History unavailable." : "Loading history…"}</p>}
      </> : attempt ? <>
        <p>There is an existing payment attempt for ₹{attempt.amount}. Check it before creating another order.</p>
        <button type="button" className="ptg-pill" disabled={busy} onClick={pay}>{busy ? "Checking…" : "Resume existing payment"}</button>
      </> : <>
        <fieldset className="space-y-3"><legend className="font-medium">Available payment gateways</legend>
          {gateways === null ? <p role="status">Loading eligible gateways and rates…</p> : gateways.length === 0 ? <p role="status">No payment gateway is currently available for your scheme.</p> : <div className="grid gap-3 md:grid-cols-2">{gateways.map(gateway => {
            const rates = gateway.modes.find(mode => mode.settlementType === "T_PLUS_1") ?? gateway.modes[0];
            return <div key={gateway.gatewayCode} className={"rounded-xl border p-4 space-y-3 " + (gatewayCode === gateway.gatewayCode ? "border-blue-600 bg-blue-500/10" : "border-slate-400/40")}>
              <strong>{gateway.name}</strong><p className="text-xs">{rates.settlementType === "T_PLUS_1" ? "T+1" : "Instant"} published scheme rates</p>
              <RateList mode={rates}/>
              <button type="button" className="ptg-pill" disabled={busy} aria-pressed={gatewayCode === gateway.gatewayCode} onClick={() => chooseGateway(gateway.gatewayCode)}>{gatewayCode === gateway.gatewayCode ? "Selected" : "Select"}</button>
            </div>;
          })}</div>}
        </fieldset>
        {selectedGateway && <fieldset className="space-y-2"><legend className="font-medium">Choose wallet loading type</legend>
          <div className="grid gap-3 sm:grid-cols-2">{[{id:"INSTANT",name:"Instant",detail:"Service + instant charge · spendable after provider success"},{id:"T_PLUS_1",name:"T+1",detail:"Service charge only · 24 hours after provider success"}].filter(option => selectedGateway.modes.some(mode => mode.settlementType === option.id)).map(option =>
            <button key={option.id} type="button" disabled={busy} aria-pressed={settlementType === option.id}
              onClick={() => chooseSettlement(option.id)} className={`rounded-xl border p-4 text-left ${settlementType === option.id ? "border-blue-600 bg-blue-500/10" : "border-slate-400/40"}`}>
              <strong className="block">{option.name}</strong><span className="text-xs">{option.detail}</span></button>)}</div>
        </fieldset>}
        {selectedMode && <>
        <RateList mode={selectedMode}/>
        <p className="text-xs">Permitted amount: ₹{selectedMode.minimum} – ₹{selectedMode.maximum}</p>
        <label className="block text-sm font-medium" htmlFor="pg5-amount">Enter amount (₹)</label>
        <input id="pg5-amount" inputMode="decimal" value={amount} disabled={busy} onChange={event => updateAmount(event.target.value)} className="w-full rounded-xl border border-slate-400 bg-transparent p-3" placeholder="1000.00" />
        <div className="flex flex-wrap gap-2">{[100,500,1000,2000].map(value => <button key={value} type="button" className="ptg-pill" disabled={busy} onClick={() => updateAmount(String(value))}>₹{value}</button>)}</div>
        {isRoundAmount(amount) && <div className="space-y-2"><p className="text-sm">Choose a nearby exact amount:</p><div className="flex flex-wrap gap-2">{suggestions.map(value => <button key={value} type="button" disabled={busy} className="ptg-pill" onClick={() => updateAmount(value)}>₹{value}</button>)}</div></div>}
        {quote ? <><Amounts data={quote} quote/>
          <button type="button" className="ptg-add-money" disabled={busy} onClick={pay}>{busy ? "Creating payment…" : "Pay ₹" + quote.amount}</button></> :
          <button type="button" className="ptg-pill" disabled={busy || !validAmount(amount) || isRoundAmount(amount)} onClick={review}>{busy ? "Checking pricing…" : "Review charges"}</button>}
        </>}
        <p className="text-xs">Charges are calculated by PayTeam’s server. Wallet credit follows verified payment and your selected settlement type.</p>
      </>}
      <Link className="ptg-pill" to={history ? route : route + "?history=1"}>{history ? "Add Money" : "View recent transactions"}</Link>
    </section>
  </div>;
}
