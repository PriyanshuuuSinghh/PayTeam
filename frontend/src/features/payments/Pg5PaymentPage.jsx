import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { getPaymentOverview, getPaymentGateways, previewPayment, initiatePayment, getPayment, verifyPayment } from "./pg5Api";
import { isRoundAmount, nearbyAmounts, withinAmountLimits } from "./pg5AmountOptions";
import { invoiceStatus, invoiceSettlement, invoicePath, invoiceIsFinal, invoiceCanVerify, invoiceLines, gatewayName } from "./pg5Invoice";
import { publishedSelectionChange, watchPublishedRates } from "./publishedRates.js";
import "./pg5Payment.css";

const route = "/user/payments/add-money";

function formatRate(rule) {
  if (!rule || rule.type === "disabled") return "None";
  const amount = item => item.type === "percentage" ? item.value + "%" : "₹" + item.value;
  const base = rule.type === "slab" ? rule.slabs.map(item => (item.upTo == null ? "Above last slab" : "Up to ₹" + item.upTo) + ": " + amount(item)).join("; ") : amount(rule);
  return base + (rule.minimum != null ? " · min ₹" + rule.minimum : "") + (rule.maximum != null ? " · max ₹" + rule.maximum : "");
}
function GatewayRates({ gateway, modes = gateway.modes, indicative = false }) {
  const t1 = modes.find(mode => mode.settlementType === "T_PLUS_1");
  const instant = modes.find(mode => mode.settlementType === "INSTANT");
  const operators = new Map();
  for (const mode of modes) {
    for (const method of mode.methods) operators.set(method.operator.code, method.operator);
  }
  const find = (mode, code) => mode?.methods.find(method => method.operator.code === code);
  const coins = method => method?.coinsMultiplier == null ? "—" : `${method.coinsMultiplier}×`;
  const combined = (first, second) => first === second ? first : `T+1: ${first} / Instant: ${second}`;
  return <div className="pt-pay-operator-table">
    <table aria-label={`${gateway.name} ${indicative ? "published future rates" : "current checkout charges"}`}>
      <thead><tr><th scope="col">Operator</th><th scope="col">Service charge</th><th scope="col">Instant charge</th><th scope="col">Coins multiplier</th></tr></thead>
      <tbody>{[...operators.values()].map(operator => {
        const standard = find(t1, operator.code);
        const fast = find(instant, operator.code);
        return <tr key={operator.code}>
          <th scope="row">{operator.name}</th>
          <td>{combined(standard ? formatRate(standard.charge) : "—", fast ? formatRate(fast.charge) : "—")}</td>
          <td>{fast ? formatRate(fast.instantCharge) : "—"}</td>
          <td>{combined(coins(standard), coins(fast))}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="pt-pay-muted">T+1: service charge only. Instant: service charge plus instant charge. — means not offered. {indicative ? "These rates are not yet available for checkout." : "Exact deductions are confirmed before payment."}</p>
  </div>;
}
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
    <p className="font-medium">{quote ? "Payable amount" : "Original quoted amount"}: ₹{data.amount} · {data.settlementType === "INSTANT" ? "Instant" : "T+1"}</p>
    <p className="pt-pay-muted">{quote ? (data.uniformPricing ? "The same charges and Coins apply to every available checkout method." : "Choose your payment method on the secure checkout. Its listed charges apply.") : "Original pricing estimates; not confirmation of payment or wallet credit."}</p>
    {(data.uniformPricing ? data.methods.slice(0,1) : data.methods).map(method => <div key={method.operator.id} className="pt-pay-rate">
      <strong>{data.uniformPricing ? "All checkout methods" : method.operator.name}</strong>
      <div className="flex justify-between gap-3"><span>Service charge</span><span>₹{method.serviceCharge}</span></div>
      {data.settlementType === "INSTANT" && <div className="flex justify-between gap-3"><span>Instant charge</span><span>₹{method.instantCharge}</span></div>}
      {method.totalCharges != null && <div className="flex justify-between gap-3"><span>Total deductions</span><span>₹{method.totalCharges}</span></div>}
      <div className="pt-pay-credit"><span>{quote ? "Expected wallet credit" : "Quoted wallet credit"}</span><strong>₹{method.walletCredit}</strong></div>
      <div className="flex justify-between gap-3"><span>{quote ? "Expected Coins" : "Quoted Coins"}</span><span>{method.coinsEarned}</span></div>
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
    {!quote && data.cashback != null && data.cashback !== "0.00" && <div className="flex justify-between gap-4"><dt>Cashback</dt><dd>₹{data.cashback}</dd></div>}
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
function PaymentWindow({ number, title, description, complete, active, children }) {
  return <section className="ptg-panel pt-pay-form pt-pay-window" data-active={active} data-complete={complete}>
    <div className="pt-pay-window-heading">
      <span className="pt-pay-step-number" aria-hidden="true">{complete ? "✓" : number}</span>
      <div><h2>{title}</h2><p>{description}</p></div>
      <span className="pt-pay-window-state">{complete ? "Selected" : active ? "Current step" : "Upcoming"}</span>
    </div>
    {children}
  </section>;
}
export default function Pg5PaymentPage() {
  const { user } = useAuth();
  const owner = user?.id == null ? null : String(user.id);
  return <PaymentWorkspace key={owner ?? "anonymous"} owner={owner} />;
}
function PaymentWorkspace({ owner }) {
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
  const selectedGateway = gateways?.find(item => item.gatewayCode === gatewayCode && item.available !== false);
  const selectedMode = selectedGateway?.modes.find(mode => mode.settlementType === settlementType);
  const [suggestions, setSuggestions] = useState([]);
  const [quote, setQuote] = useState(null);
  const [data, setData] = useState(null);
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(null);
  const lock = useRef(false);
  const ratesBusy = useRef(false);
  const refreshRates = useRef(null);
  const latestRates = useRef(null);
  const [ratesRefreshing, setRatesRefreshing] = useState(false);
  const [ratesNotice, setRatesNotice] = useState("");
  latestRates.current = { gateways, gatewayCode, settlementType, amount };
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
    setRatesRefreshing(false);
    setRatesNotice("");
    if (!owner || requestId || history || invoiceRoute || readAttempt(key)) return;
    const controller = new AbortController();
    const session = current.current;
    const active = () => !controller.signal.aborted && sameSession(session);
    let inFlight = false;
    let completedAt = 0;
    setGateways(null);
    async function load(force = false) {
      if (!active() || inFlight || lock.current || readAttempt(key) ||
          (!force && Date.now() - completedAt < 500)) return;
      inFlight = true;
      ratesBusy.current = true;
      setRatesRefreshing(true);
      try {
        const items = await getPaymentGateways(controller.signal);
        if (!Array.isArray(items)) throw new Error("Invalid gateway list");
        if (!active() || readAttempt(key)) return;
        const previous = latestRates.current;
        const change = publishedSelectionChange(previous.gateways, items, previous.gatewayCode, previous.settlementType);
        setGateways(items);
        if (change) {
          setQuote(null);
          if (change === "gateway" || change === "mode") {
            if (change === "gateway") setGatewayCode("");
            setSettlementType("");
            setAmount("");
            setSuggestions([]);
          } else {
            const mode = items.find(item => item.gatewayCode === previous.gatewayCode)?.modes.find(item => item.settlementType === previous.settlementType);
            setSuggestions(nearbyAmounts(previous.amount, Math.random, mode ?? {}));
          }
          setRatesNotice("Published pricing or availability changed. Review the latest charges before paying.");
        } else {
          setRatesNotice(previousNotice => previousNotice.startsWith("Could not") ? "" : previousNotice);
        }
      } catch (failure) {
        if (active()) {
          setGateways([]);
          setQuote(null);
          setRatesNotice("Could not refresh published charges. Refresh charges to try again.");
        }
      } finally {
        inFlight = false;
        completedAt = Date.now();
        if (active()) {
          ratesBusy.current = false;
          setRatesRefreshing(false);
        }
      }
    }
    refreshRates.current = () => load(true);
    const stop = watchPublishedRates(window, document, () => { void load(); });
    void load(true);
    return () => {
      stop();
      controller.abort();
      refreshRates.current = null;
      ratesBusy.current = false;
    };
  }, [owner, key, requestId, history, invoiceRoute]);
  useEffect(() => {
    if (!owner) return;
    if (requestId && !invoiceRoute) {
      navigate(invoicePath(requestId), { replace: true });
    } else if (!requestId && !history) {
      if (invoiceRoute) {
        // A bare provider return must never select a different order from shared localStorage.
        let returned = null;
        try { returned = sessionStorage.getItem(key + ":return"); } catch { /* history fallback */ }
        if (returned && /^[A-Za-z0-9._:-]{8,64}$/.test(returned)) navigate(invoicePath(returned), { replace: true });
        else navigate(route + "?history=1", { replace: true });
      } else {
        const saved = readAttempt(key)?.requestId;
        if (saved) navigate(invoicePath(saved), { replace: true });
      }
    }
    if (requestId && invoiceRoute) {
      try {
        if (sessionStorage.getItem(key + ":return") === requestId) sessionStorage.removeItem(key + ":return");
      } catch { /* URL already carries the reference */ }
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
  function updateAmount(value) { setAmount(value); setSuggestions(nearbyAmounts(value, Math.random, selectedMode ?? {})); setQuote(null); setError(""); }
  function chooseGateway(value) { setGatewayCode(value); setSettlementType(""); setAmount(""); setSuggestions([]); setQuote(null); setError(""); }
  function chooseSettlement(value) { setSettlementType(value); setAmount(""); setSuggestions([]); setQuote(null); setError(""); }
  async function action(work) {
    if (lock.current || ratesBusy.current || !owner) return;
    lock.current = true; setBusy(true); setError("");
    const session = current.current;
    let reloadRates = false;
    try { await work(session); }
    catch (failure) {
      if (sameSession(session)) {
        setError(errorText(failure));
        reloadRates = ["PG5_PREVIEW_STALE", "PG5_PRICING_CHANGED", "PG5_POLICY_UNAVAILABLE", "PG5_AMOUNT_LIMIT", "PG5_METHOD_PRICING_INCOMPLETE", "PG5_UNIFORM_PRICING_MISMATCH", "PG5_INSTANT_FUNDING_UNAVAILABLE", "PG5_UNAVAILABLE"].includes(failure?.response?.data?.code);
      }
    }
    finally {
      lock.current = false;
      setBusy(false);
      if (reloadRates) void refreshRates.current?.();
    }
  }
  const review = () => action(async session => {
    const value = await previewPayment(amount, settlementType, undefined, gatewayCode);
    if (sameSession(session)) { setQuote(value); setRatesNotice(""); }
  });
  const pay = () => {
    if (lock.current || !owner || (!readAttempt(key) && !quote)) return;
    // Create/recover the order first, then open its validated checkout in this tab.
    // The invoice is shown on provider return, not before opening checkout.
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
        const payload = failure?.response?.data;
        if (sameSession(session) && payload?.code === "PG5_RECONCILIATION_REQUIRED" &&
            typeof payload.requestId === "string" && /^[A-Za-z0-9._:-]{8,64}$/.test(payload.requestId)) {
          remember({ ...next, requestId: payload.requestId });
          // Do not present a failed checkout launch as a completed handoff.
          setError("Checkout could not be opened. The existing order is saved; view its invoice to verify the outcome. Do not pay again for this order.");
          return;
        }
        if (sameSession(session) && ["PG5_PREVIEW_STALE", "PG5_PRICING_CHANGED", "PG5_POLICY_UNAVAILABLE", "PG5_AMOUNT_LIMIT", "PG5_METHOD_PRICING_INCOMPLETE", "PG5_UNIFORM_PRICING_MISMATCH", "PG5_INSTANT_FUNDING_UNAVAILABLE"].includes(failure?.response?.data?.code)) { remember(null); setQuote(null); }
        throw failure;
      }
      if (!sameSession(session)) return;
      if (typeof value?.request_id !== "string" || !/^[A-Za-z0-9._:-]{8,64}$/.test(value.request_id)) throw new Error("Missing payment reference");
      remember({ ...next, requestId: value.request_id });
      if (value.status === "PENDING" && value.payment_url && !value.reconciliation_required) {
        const url = new URL(value.payment_url);
        if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Invalid checkout URL");
        // PG3 local returns may omit the reference; recover it only from this tab.
        try { sessionStorage.setItem(key + ":return", value.request_id); } catch { /* history fallback */ }
        window.location.assign(url.toString());
        return;
      }
      if (value.status === "INITIATED" || value.reconciliation_required) {
        setError("Checkout is not available for this order. View its invoice to verify the outcome; do not pay again for this order.");
        return;
      }
      // Terminal results or previously created orders without a usable link are
      // visible in the owner-scoped invoice; never create a replacement here.
      navigate(invoicePath(value.request_id), { replace: true });
    });
  };
  const refresh = () => action(async session => {
    const value = await verifyPayment(requestId);
    if (!sameSession(session)) return;
    setData(value);
    if (invoiceIsFinal(value) && readAttempt(key)?.requestId === requestId) remember(null);
  });
  function startSeparatePayment() {
    if (lock.current || !data || data.request_id !== requestId) return;
    const saved = readAttempt(key);
    if (saved && saved.requestId !== requestId) { setError("Another payment attempt is active. Recover that attempt first."); return; }
    if (invoiceStatus(data) === "PENDING" && !window.confirm("Start a separate payment? This does not cancel or retry the existing order. If money was debited, verify this invoice instead of paying it again.")) return;
    // Only dismiss the local navigation pointer. The original server order and
    // idempotency key remain intact and available in transaction history.
    if (saved) remember(null);
    setAmount(""); setGatewayCode(""); setSettlementType(""); setSuggestions([]); setQuote(null); setData(null);
    navigate(route);
  }
  const amountAllowed = withinAmountLimits(amount, selectedMode);
  const stage = quote ? 4 : selectedMode ? 3 : selectedGateway ? 2 : 1;
  const title = requestId ? "Payment invoice" : history ? "Transaction history" : "Add Money";
  const matchingInvoice = data?.request_id === requestId ? data : null;
  return <div className="pt-pay-workspace">
    <header className="ptg-panel pt-pay-header">
      <div><Link className="pt-pay-back" to="/user/dashboard">← Dashboard</Link>
        <div className="pt-pay-eyebrow">PAYTEAM / WALLET</div><h1>{title}</h1>
        <p>{requestId ? "Track your payment and wallet settlement." : history ? "Review your previous wallet payments across gateways." : "Add funds to your wallet in four simple steps."}</p></div>
      <nav aria-label="Payment navigation" className="pt-pay-actions">
        {!history && <Link className="ptg-pill" to={route + "?history=1"}>Transaction history</Link>}
        {history && <Link className="ptg-pill" to={route}>Add Money</Link>}
      </nav>
    </header>
    {error && <div className="pt-pay-alert" role="alert">{error}</div>}
    {requestId ? <section className="ptg-panel pt-payment-invoice pt-pay-invoice" aria-busy={busy}>
      {matchingInvoice ? <>
        <div className="pt-pay-invoice-top">
          <div><div className="pt-pay-eyebrow">PAYMENT INVOICE</div><h2>₹{data.amount}</h2><p>{gatewayName(data.gateway)} · {data.createdAt ? new Date(data.createdAt).toLocaleString() : "Date unavailable"}</p></div>
          <span className="pt-pay-status" data-status={invoiceStatus(data)} role="status">{invoiceStatus(data)}</span>
        </div>
        <div className="pt-pay-reference"><span>Transaction reference</span><strong>{data.request_id}</strong></div>
        <div className="pt-pay-settlement"><span>Wallet settlement</span><strong>{invoiceSettlement(data)}</strong></div>
        {invoiceStatus(data) === "SUCCESS" && data.settlementType === "T_PLUS_1" && ["AWAITING_FUNDS", "AWAITING_RELEASE"].includes(data.settlementStatus) && !data.reconciliation_required && data.walletCredit != null &&
          <p className="pt-pay-note">Settlement Wallet: ₹{data.walletCredit}. {data.settlementStatus === "AWAITING_RELEASE" ? "Automatically released after the 24-hour holding period." : "Available to spend after settlement confirmation."}</p>}
        {invoiceStatus(data) === "PENDING" && <p className="pt-pay-note">{data.providerStatus === "SUCCESS" || data.status === "SUCCESS" ? "Provider payment confirmed. Wallet settlement is still pending." : data.status === "INITIATED" ? "Checkout creation is not confirmed. Keep this reference and verify the existing order." : "Awaiting provider confirmation. Closing or cancelling checkout does not confirm failure."}</p>}
        {data.reconciliation_required && <p className="pt-pay-note">This transaction requires verification or reconciliation. Do not pay again for this order.</p>}
        {data.providerLookup === "NOT_FOUND" && <p className="pt-pay-note" role="status">The provider cannot locate this order yet. Keep its reference; no payment or credit has been confirmed.</p>}
        <div className="pt-pay-breakdown"><h3>Payment breakdown</h3><Amounts data={data}/></div>
        <div className="pt-pay-actions">
          {invoiceCanVerify(data) && <button type="button" className="pt-pay-primary" disabled={busy} onClick={refresh}>{busy ? "Checking…" : "Verify payment"}</button>}
          {invoiceCanVerify(data) && attempt?.requestId === requestId && data.canResumeCheckout === true && !data.reconciliation_required && <button type="button" className="ptg-pill" disabled={busy} onClick={pay}>Resume checkout</button>}
          <button type="button" className="ptg-pill" disabled={busy} onClick={() => action(() => downloadReceipt(data))}>Download invoice</button>
          <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button>
          <button type="button" className="ptg-pill" disabled={busy} onClick={startSeparatePayment}>Start separate payment</button>
        </div>
      </> : <p role="status">{error ? "Payment not confirmed. Check the reference or return to history." : "Loading payment…"}</p>}
    </section> : history ? <section className="ptg-panel pt-pay-history" aria-busy={!overview && !error}>
      {overview ? <>
        <div className="pt-pay-wallets">
          <div className="pt-pay-wallet-main"><span>Main Wallet</span><strong>{overview.balance == null ? "—" : "₹" + overview.balance}</strong><small>Available to spend</small></div>
          <div className="pt-pay-wallet-other"><span>Settlement Wallet</span><strong>{overview.settlementBalance == null ? "—" : "₹" + overview.settlementBalance}</strong><small>T+1 · not yet spendable</small></div>
        </div>
        <h2>Recent payments</h2>
        {overview.transactions.length ? <div className="pt-pay-table"><table><thead><tr><th>Transaction</th><th>Amount</th><th>Payment</th><th>Settlement</th><th>Invoice</th></tr></thead><tbody>{overview.transactions.map(row => <tr key={row.transactionId}>
          <td><strong>{gatewayName(row.gateway)}</strong><small>{row.createdAt ? new Date(row.createdAt).toLocaleString() : row.request_id}</small></td>
          <td>₹{row.amount}</td><td><span className="pt-pay-status" data-status={invoiceStatus(row)}>{invoiceStatus(row)}</span></td>
          <td>{invoiceSettlement(row)}</td><td><Link className="pt-pay-back" to={invoicePath(row.request_id)}>View invoice</Link></td>
        </tr>)}</tbody></table></div> : <p className="pt-pay-muted">No Add Money transactions yet.</p>}
      </> : <p role="status">{error ? "History unavailable." : "Loading history…"}</p>}
    </section> : attempt ? <section className="ptg-panel pt-pay-recovery">
      <div className="pt-pay-eyebrow">EXISTING PAYMENT</div><h2>Recover your payment</h2>
      <p>{attempt.requestId ? "This order is saved. View its invoice to check payment status before making another payment." : "There is an existing payment attempt for ₹" + attempt.amount + ". Recover its reference before creating another order. Retrying uses the same payment key."}</p>
      {attempt.requestId ? <Link className="pt-pay-primary" to={invoicePath(attempt.requestId)}>View existing payment</Link> : <button type="button" className="pt-pay-primary" disabled={busy} onClick={pay}>{busy ? "Checking…" : "Recover existing payment"}</button>}
    </section> : <div className="pt-pay-window-flow">
      <ol className="pt-pay-progress" aria-label="Payment progress">
        {["Gateway", "Loading type", "Amount", "Review & pay"].map((label,i)=><li key={label} data-active={stage===i+1} data-done={stage>i+1} aria-current={stage===i+1?"step":undefined}><span aria-hidden="true">{stage>i+1?"✓":i+1}</span><span className="pt-pay-progress-label">{label}</span></li>)}
      </ol>
      <div className="pt-pay-grid">
        <div className="pt-pay-windows">
          <PaymentWindow number="01" title="Choose a payment gateway" description="Select an available gateway for your scheme." active={stage===1} complete={stage>1}>
            {ratesNotice && <p className="pt-pay-note" role="status">{ratesNotice}</p>}
            <button type="button" className="ptg-pill" disabled={busy || ratesRefreshing} onClick={() => refreshRates.current?.()}>{ratesRefreshing ? "Refreshing charges…" : "Refresh charges"}</button>
            <fieldset disabled={busy} aria-label="Payment gateway">
              {gateways === null ? <p role="status" className="pt-pay-muted">Loading eligible gateways…</p> : gateways.length === 0 ? <p role="status" className="pt-pay-note">No payment gateway is currently available for your scheme.</p> : <div className="pt-pay-gateway-list">{gateways.map(gateway => <div key={gateway.gatewayCode} className="pt-pay-gateway" data-selected={gatewayCode===gateway.gatewayCode}>
                <button type="button" className="pt-pay-choice pt-pay-gateway-choice" disabled={gateway.available === false} aria-pressed={gateway.available !== false && gatewayCode===gateway.gatewayCode} onClick={()=>{if(gatewayCode!==gateway.gatewayCode) chooseGateway(gateway.gatewayCode);}}>
                  <span className="pt-pay-gateway-symbol" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h3"/></svg></span>
                  <span className="pt-pay-choice-copy"><strong>{gateway.name}</strong><small>{gateway.available === false ? "Temporarily unavailable" : gateway.modes.map(mode=>mode.settlementType==="INSTANT"?"Instant":"T+1").join(" · ")}</small></span>
                  <span className="pt-pay-radio" aria-hidden="true"/>
                </button>
                <details className="pt-pay-rate-disclosure"><summary>{gateway.publishedModes?.length ? "View published charges" : gateway.available === false ? "View indicative charges" : "View current checkout charges"}</summary>
                  {gateway.available === false ? <p className="pt-pay-muted">Checkout is not available yet.</p> :
                    gateway.publishedModes?.length && !gateway.publishedRatesActive ? <p className="pt-pay-muted">New published rates — not yet applied to checkout. Current checkout charges are shown separately below.</p> : null}
                  <GatewayRates gateway={gateway} modes={gateway.publishedModes?.length ? gateway.publishedModes : gateway.modes}
                    indicative={gateway.available === false || Boolean(gateway.publishedModes?.length && !gateway.publishedRatesActive)}/>
                </details>
                {gateway.available !== false && gateway.publishedModes?.length > 0 && !gateway.publishedRatesActive &&
                  <details className="pt-pay-rate-disclosure"><summary>View current checkout charges</summary><GatewayRates gateway={gateway}/></details>}
              </div>)}</div>}
            </fieldset>
          </PaymentWindow>
          <PaymentWindow number="02" title="Choose wallet loading type" description="Decide when funds should become available." active={stage===2} complete={stage>2}>
            {selectedGateway ? <fieldset disabled={busy} aria-label="Wallet loading type"><div className="pt-pay-choices">
              {[{id:"T_PLUS_1",name:"T+1",label:"Standard settlement",detail:"Service charge only. 24-hour holding period after verified success."},{id:"INSTANT",name:"Instant",label:"Faster wallet loading",detail:"Service + instant charge. Credit after verified payment and settlement."}].filter(option=>selectedGateway.modes.some(mode=>mode.settlementType===option.id)).map(option=><button key={option.id} type="button" className="pt-pay-choice pt-pay-mode-choice" aria-pressed={settlementType===option.id} onClick={()=>{if(settlementType!==option.id) chooseSettlement(option.id);}}>
                <span className="pt-pay-choice-top"><span className="pt-pay-mode-symbol" aria-hidden="true">{option.id==="INSTANT"?<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/></svg>:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>}</span><span className="pt-pay-radio" aria-hidden="true"/></span>
                <strong>{option.name}</strong><span className="pt-pay-mode-label">{option.label}</span><small>{option.detail}</small></button>)}
            </div></fieldset> : <p className="pt-pay-locked">Select a gateway to see its available loading types.</p>}
          </PaymentWindow>
          <PaymentWindow number="03" title="Enter payment amount" description="Choose the exact amount to pay at checkout." active={stage===3} complete={stage>3}>
            {selectedMode ? <fieldset disabled={busy} aria-label="Payment amount">
              <label htmlFor="pg5-amount" className="pt-pay-field-label">Amount (INR)</label>
              <div className="pt-pay-input"><span aria-hidden="true">₹</span><input id="pg5-amount" inputMode="decimal" value={amount} onChange={event=>updateAmount(event.target.value)} placeholder="0.00" aria-describedby="pt-pay-limits" aria-invalid={Boolean(amount&&!amountAllowed)}/></div>
              <p id="pt-pay-limits" className="pt-pay-muted">Allowed range: ₹{selectedMode.minimum} – ₹{selectedMode.maximum}</p>
              <div className="pt-pay-actions pt-pay-quick-amounts" aria-label="Quick amounts">{[100,500,1000,2000,5000,10000].filter(value=>withinAmountLimits(String(value),selectedMode)).map(value=><button key={value} type="button" className="ptg-pill" aria-pressed={amount===String(value)} onClick={()=>updateAmount(String(value))}>₹{value}</button>)}</div>
              {amount&&!amountAllowed && <p className="pt-pay-note">Enter a valid amount within the permitted range.</p>}
              {isRoundAmount(amount) && <div className="pt-pay-note pt-pay-suggestions"><strong>Choose a nearby exact amount</strong><p>{suggestions.length?"Select one of the non-round amounts below to continue.":"No nearby option is within the limits. Enter a different non-round amount."}</p><div className="pt-pay-actions">{suggestions.map(value=><button key={value} type="button" className="ptg-pill" onClick={()=>updateAmount(value)}>₹{value}</button>)}</div></div>}
            </fieldset> : <p className="pt-pay-locked">Select a loading type to see the permitted amount range.</p>}
          </PaymentWindow>
        </div>
        <aside className="ptg-panel pt-pay-summary" aria-busy={busy} aria-label="Payment review">
          <div className="pt-pay-window-heading"><span className="pt-pay-step-number" aria-hidden="true">04</span><div><h2>Review &amp; pay</h2><p>Confirm before secure checkout.</p></div></div>
          <div className="pt-pay-total"><span>{quote?"Amount payable":"Selected amount"}</span><strong>₹{quote?.amount??(amountAllowed?amount:"0.00")}</strong><small>{quote?"Confirmed quote · deductions below":"Enter an eligible amount"}</small></div>
          <dl className="pt-pay-selection-summary"><div><dt>Gateway</dt><dd>{selectedGateway?.name??"Not selected"}</dd></div><div><dt>Loading type</dt><dd>{selectedMode?(settlementType==="INSTANT"?"Instant":"T+1"):"Not selected"}</dd></div></dl>
          {quote ? <Amounts data={quote} quote/> : <div className="pt-pay-summary-placeholder"><strong>Payment breakdown</strong><p>Service charge, {settlementType==="INSTANT"?"instant charge, ":""}wallet credit and Coins will appear after you review your amount.</p></div>}
          {quote ? <button type="button" className="pt-pay-primary pt-pay-cta" disabled={busy || ratesRefreshing || !selectedMode} onClick={pay}>{busy?"Preparing checkout…":"Pay ₹"+quote.amount}<span aria-hidden="true">→</span></button> : <button type="button" className="pt-pay-primary pt-pay-cta" disabled={busy||ratesRefreshing||!amountAllowed||isRoundAmount(amount)} onClick={review}>{busy?"Checking pricing…":!selectedGateway?"Choose a gateway":!selectedMode?"Choose loading type":"Review charges"}<span aria-hidden="true">→</span></button>}
          <div className="pt-pay-security"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6l8-3Z"/><path d="m9 12 2 2 4-4"/></svg><p>Server-calculated charges. Payment and wallet credit are verified independently of the browser return.</p></div>
        </aside>
      </div>
    </div>}
  </div>;
}
