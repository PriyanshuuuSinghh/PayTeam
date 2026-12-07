import { Component, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { getPaymentOverview, getPaymentGateways, previewPayment, initiatePayment, getPayment, verifyPayment } from "./pg5Api";
import { isRoundAmount, nearbyAmounts, withinAmountLimits } from "./pg5AmountOptions";
import { invoiceStatus, invoiceSettlement, invoicePath, invoiceIsFinal, invoiceCanVerify, invoiceLines, gatewayName } from "./pg5Invoice";
import { applicableDisplayModes, publishedSelectionChange, watchPublishedRates, paymentFlowStep } from "./publishedRates.js";
import "./pg5Payment.css";

const route = "/user/payments/add-money";

function formatRate(rule) {
  if (!rule || rule.type === "disabled") return "None";
  const rate = value => String(value).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
  const amount = item => item.type === "percentage" ? rate(item.value) + "%" : "₹" + item.value;
  const base = rule.type === "slab" ? rule.slabs.map(item => (item.upTo == null ? "Above last slab" : "Up to ₹" + item.upTo) + ": " + amount(item)).join("; ") : amount(rule);
  return base + (rule.minimum != null ? " · min ₹" + rule.minimum : "") + (rule.maximum != null ? " · max ₹" + rule.maximum : "");
}
function GatewayRates({ gateway }) {
  const modes = applicableDisplayModes(gateway);
  if (!modes.length) return <p className="pt-pay-muted">Applicable charges are shown in the payment review.</p>;
  const t1 = modes.find(mode => mode.settlementType === "T_PLUS_1");
  const instant = modes.find(mode => mode.settlementType === "INSTANT");
  const operators = new Map();
  for (const mode of modes) {
    for (const method of mode.methods) operators.set(method.operator.code, method.operator);
  }
  const find = (mode, code) => mode?.methods.find(method => method.operator.code === code);
  const coins = method => method?.coinsMultiplier == null ? "—" : `${String(method.coinsMultiplier).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "")}×`;
  const combined = (first, second) => first === second ? first : `T+1: ${first} / Instant: ${second}`;
  return <div className="pt-pay-operator-table">
    <table aria-label={`${gateway.name} published charges`}>
      <thead><tr><th scope="col">Operator</th><th scope="col">Service charge</th><th scope="col">Instant charge</th><th scope="col">Coins</th></tr></thead>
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
// The provider chooses the actual method on its hosted page. Review the
// original server-calculated amounts without creating a second pricing engine.
function ReviewAmounts({ data }) {
  const methods = Array.isArray(data.methods) ? data.methods : [];
  if (!methods.length) return <Amounts data={data} quote/>;
  if (data.uniformPricing) {
    const method = methods[0];
    return <><p className="pt-pay-muted">These amounts apply regardless of the payment method selected at checkout.</p><dl className="pt-pay-card-summary"><div><dt>Service charge</dt><dd>₹{method.serviceCharge}</dd></div>{data.settlementType === "INSTANT" && <div><dt>Instant charge</dt><dd>₹{method.instantCharge}</dd></div>}<div><dt>Wallet credit</dt><dd>₹{method.walletCredit}</dd></div><div><dt>Coins</dt><dd>{method.coinsEarned}</dd></div></dl></>;
  }
  const order = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const sorted = [...methods].sort((a,b) => {
    const rank = item => { const i = order.indexOf(item.operator.code); return i < 0 ? order.length : i; };
    return rank(a) - rank(b);
  });
  return <>
    <p className="pt-pay-muted">Your payment method determines the exact deductions and wallet credit.</p>
    <div className="pt-pay-operator-table pt-pay-review-table">
      <table aria-label="Quoted charges by payment method">
        <thead><tr><th scope="col">Operator</th><th scope="col">Service charge</th>{data.settlementType === "INSTANT" && <th scope="col">Instant charge</th>}<th scope="col">Wallet credit</th><th scope="col">Coins</th></tr></thead>
        <tbody>{sorted.map(method => <tr key={method.operator.code}>
          <th scope="row">{method.operator.name}</th><td>₹{method.serviceCharge}</td>{data.settlementType === "INSTANT" && <td>₹{method.instantCharge}</td>}<td>₹{method.walletCredit}</td><td>{method.coinsEarned}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>;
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
// Keep a rendering failure local to the payment route, rather than unmounting
// the entire dashboard. Retrying the view never creates another payment.
class PaymentViewBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <section className="ptg-panel pt-pay-invoice" role="alert">
      <h2>Unable to display payment details</h2>
      <p>Your existing transaction is preserved. Reload this page or open transaction history. Do not create a replacement payment for this order.</p>
      <div className="pt-pay-actions"><button type="button" className="pt-pay-primary" onClick={() => window.location.reload()}>Reload payment</button>
        <Link className="ptg-pill" to={route + "?history=1"}>Transaction history</Link></div>
    </section>;
    return this.props.children;
  }
}
export default function Pg5PaymentPage() {
  const { user } = useAuth();
  const owner = user?.id == null ? null : String(user.id);
  const location = useLocation();
  return <PaymentViewBoundary key={location.pathname + location.search}>
    {owner ? <PaymentWorkspace key={owner} owner={owner} /> : <section className="ptg-panel pt-pay-invoice" role="status">Loading your payment account…</section>}
  </PaymentViewBoundary>;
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
  const [choosingGateway, setChoosingGateway] = useState(true);
  const stepHeading = useRef(null);
  const paymentWorkspace = useRef(null);
  const previousStep = useRef(null);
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
        if (!value || value.request_id !== requestId || typeof value.status !== "string") throw new Error("Invalid invoice response");
        // Do one immediate provider verification on entry. Afterwards read only the
        // persisted status; the backend worker continues checking without this page.
        if (firstRead && invoiceCanVerify(value)) {
          firstRead = false;
          setData(value);
          try {
            const verified = await verifyPayment(requestId, controller.signal);
            if (!verified || verified.request_id !== requestId || typeof verified.status !== "string") throw new Error("Invalid verification response");
            value = verified;
          } catch (failure) { if (active()) setError(errorText(failure)); return; }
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
  function chooseGateway(value) {
    if (lock.current || ratesBusy.current) return;
    if (!gateways?.some(item => item.gatewayCode === value && item.available !== false && item.modes.length)) return;
    if (value !== gatewayCode) {
      setGatewayCode(value); setSettlementType(""); setAmount(""); setSuggestions([]);
    }
    setQuote(null); setError(""); setChoosingGateway(false);
  }
  function editGateway() {
    if (lock.current || ratesBusy.current || readAttempt(key)) return;
    setQuote(null); setError(""); setChoosingGateway(true);
  }
  function editAmount() {
    if (lock.current || ratesBusy.current || readAttempt(key)) return;
    setQuote(null); setError("");
  }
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
        if (reloadRates && !readAttempt(key)) setQuote(null);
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
    setAmount(""); setGatewayCode(""); setSettlementType(""); setSuggestions([]); setQuote(null); setData(null); setChoosingGateway(true);
    navigate(route);
  }
  const amountAllowed = withinAmountLimits(amount, selectedMode);
  const title = requestId ? "Payment invoice" : history ? "Transaction history" : "Add Money";
  const matchingInvoice = data?.request_id === requestId ? data : null;
  const showTopup = !invoiceRoute && !requestId && !history && !attempt;
  const step = paymentFlowStep({ choosingGateway, selectedGateway, selectedMode, quote });
  const locked = busy || ratesRefreshing;
  useEffect(() => {
    if (!showTopup) { previousStep.current = null; return; }
    const changed = previousStep.current !== null && previousStep.current !== step;
    previousStep.current = step;
    if (!changed) return;
    // The dashboard scrolls inside the workspace. Reset both the workspace
    // and any outer scroll container when entering a new payment step.
    const frame = paymentWorkspace.current?.closest(".gw-main");
    if (frame) frame.scrollTop = 0;
    paymentWorkspace.current?.scrollIntoView({ block: "start", behavior: "instant" });
    stepHeading.current?.focus({ preventScroll: true });
  }, [showTopup, step]);
  return <div ref={paymentWorkspace} className={`pt-pay-workspace${showTopup ? " pt-pay-wizard" : ""}`} data-step={showTopup ? step : undefined}>
    <header className="ptg-panel pt-pay-header">
      <div><Link className="pt-pay-back" to="/user/dashboard">← Dashboard</Link>
        <div className="pt-pay-eyebrow">PAYTEAM / WALLET</div><h1>{title}</h1>
        <p>{requestId ? "Track your payment and wallet settlement." : history ? "Review your previous wallet payments across gateways." : "Add funds to your wallet with published charges."}</p></div>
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
        {data.verificationPending && <p className="pt-pay-note">Payment method verification is pending. Wallet credit will require verified provider evidence.</p>}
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
      </> : <div className="pt-pay-breakdown">
        <p role="status">{error ? "Payment details could not be loaded. Your transaction reference is preserved." : "Loading payment…"}</p>
        <div className="pt-pay-reference"><span>Transaction reference</span><strong>{requestId}</strong></div>
        {error && <div className="pt-pay-actions"><button type="button" className="pt-pay-primary" onClick={() => window.location.reload()}>Retry</button><Link className="ptg-pill" to={route + "?history=1"}>Transaction history</Link></div>}
      </div>}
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
    </section> : <>
      <nav className="pt-pay-wizard-progress" aria-label="Payment progress">
        <ol>{["Choose gateway", "Loading type & amount", "Review & pay"].map((label,index) =>
          <li key={label} aria-current={step === index + 1 ? "step" : undefined} data-active={step === index + 1} data-complete={step > index + 1}>
            <span className="pt-pay-wizard-number" aria-hidden="true">{step > index + 1 ? "✓" : index + 1}</span>
            <span>{label}</span>
          </li>)}</ol>
      </nav>
      {ratesNotice && <p className="pt-pay-note" role="status">{ratesNotice}</p>}
      {step === 1 ? (
      <section key="gateway-step" className="ptg-panel pt-pay-gateway-panel pt-pay-step-enter" aria-label="Payment gateways" aria-busy={ratesRefreshing}>
        <div className="pt-pay-gateway-heading">
          <div><h2 ref={stepHeading} tabIndex={-1}>Choose a payment gateway</h2><p className="pt-pay-muted">Compare published charges and choose a service to continue.</p></div>
          <button type="button" className="pt-pay-refresh-link" disabled={busy || ratesRefreshing} onClick={() => refreshRates.current?.()}>{ratesRefreshing ? "Refreshing…" : "Refresh charges"}</button>
        </div>
        {gateways === null ? <p className="pt-pay-muted" role="status">Loading payment gateways…</p> : !gateways.length ? <p className="pt-pay-muted" role="status">No payment gateway is currently available for your scheme.</p> :
          <div className="pt-pay-card-grid" role="group" aria-label="Select payment gateway">
            {gateways.map(gateway => {
              const available = gateway.available !== false && gateway.modes.length > 0;
              const selected = available && gatewayCode === gateway.gatewayCode;
              return <article key={gateway.gatewayCode} className="pt-pay-gateway-card" data-selected={selected} data-available={available}>
                <div className="pt-pay-gateway-select" style={{cursor:"default"}}>
                  <span className="pt-pay-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h3"/></svg></span>
                  <span className="pt-pay-card-name"><strong>{gateway.name}</strong>
                    <span className="pt-pay-mode-chips">{available ? gateway.modes.map(mode => <span key={mode.settlementType} data-instant={mode.settlementType === "INSTANT"}>{mode.settlementType === "INSTANT" ? "Instant" : "T+1"}</span>) : <small>Temporarily unavailable</small>}</span>
                  </span>
                  {selected && <span className="pt-pay-card-radio" aria-label="Previously selected">✓</span>}
                </div>
                {available ? <div className="pt-pay-card-rates"><h3>{applicableDisplayModes(gateway).length ? "Published charges" : "Payment charges"}</h3><GatewayRates gateway={gateway}/></div> :
                  <div className="pt-pay-card-unavailable">Payments are currently unavailable.</div>}
                {available && <button type="button" className="pt-pay-primary pt-pay-select-service" disabled={locked} onClick={() => chooseGateway(gateway.gatewayCode)} aria-label={"Select " + gateway.name}>Select gateway <span aria-hidden="true">→</span></button>}
              </article>;
            })}
          </div>}
        {gateways?.some(gateway => gateway.available !== false && gateway.modes.length) && <p className="pt-pay-muted pt-pay-card-footnote">T+1: service charge only. Instant: service charge + instant charge.</p>}
      </section>
      ) : step === 2 ? (
        <section key="amount-step" className="ptg-panel pt-pay-checkout-panel pt-pay-amount-step pt-pay-step-enter" aria-label="Loading type and amount" aria-busy={locked}>
          <div className="pt-pay-wizard-backline">
            <button type="button" className="pt-pay-refresh-link" disabled={locked} onClick={editGateway}>← Change gateway</button>
            <span className="pt-pay-muted">Step 2 of 3</span>
          </div>
          <div className="pt-pay-selected-heading"><span className="pt-pay-muted">Selected gateway</span>
            <h2 ref={stepHeading} tabIndex={-1}>{selectedGateway.name}</h2>
            <p className="pt-pay-muted">Choose how to load your wallet and enter the amount.</p>
          </div>
        <fieldset className="pt-pay-compact-fields" disabled={busy || ratesRefreshing || !selectedGateway}>
          <div className="pt-pay-compact-field">
            <div className="pt-pay-field-label" id="pg5-loading-label">Loading type</div>
            <div className="pt-pay-compact-modes" role="group" aria-labelledby="pg5-loading-label">
              {[{ id: "T_PLUS_1", name: "T+1", description: "Service charge only" }, { id: "INSTANT", name: "Instant", description: "Service + instant charge" }].map(option =>
                <button key={option.id} type="button" disabled={!selectedGateway?.modes.some(mode => mode.settlementType === option.id)} aria-pressed={settlementType === option.id}
                  onClick={() => { if (settlementType !== option.id) chooseSettlement(option.id); }}><strong>{option.name}</strong><small>{option.description}</small></button>)}
            </div>
          </div>
          <div className="pt-pay-compact-field">
            <label htmlFor="pg5-amount" className="pt-pay-field-label">Amount (INR)</label>
            <div className="pt-pay-input"><span aria-hidden="true">₹</span><input id="pg5-amount" disabled={!selectedMode} inputMode="decimal" value={amount} onChange={event => updateAmount(event.target.value)} placeholder="0.00" aria-describedby="pt-pay-limits" aria-invalid={Boolean(amount && !amountAllowed)}/></div>
            <p id="pt-pay-limits" className="pt-pay-muted">{selectedMode ? "₹" + selectedMode.minimum + " – ₹" + selectedMode.maximum : "Select a loading type to enter an amount."}</p>
            {amount && !amountAllowed && <p className="pt-pay-muted" role="status">Enter an amount within the permitted range.</p>}
            {selectedMode && isRoundAmount(amount) && <div className="pt-pay-compact-field">
              <span className="pt-pay-field-label">Select one amount</span>
              {suggestions.length ? <div className="pt-pay-compact-options">{suggestions.map(value => <button key={value} type="button" onClick={() => updateAmount(value)}>₹{value}</button>)}</div> :
                <p className="pt-pay-muted">Enter a different non-round amount.</p>}
            </div>}
          </div>
        </fieldset>
          <div className="pt-pay-compact-total"><span>Final payable</span><strong>{selectedMode && amountAllowed && !isRoundAmount(amount) ? "₹" + amount : "—"}</strong></div>
          <button type="button" className="pt-pay-primary pt-pay-compact-pay" disabled={locked || !selectedMode || !amountAllowed || isRoundAmount(amount)} onClick={review}>{busy ? "Checking charges…" : "Review charges →"}</button>
        </section>
      ) : (
        <section key="review-step" className="ptg-panel pt-pay-checkout-panel pt-pay-review-step pt-pay-step-enter" aria-label="Review payment" aria-busy={locked}>
          <div className="pt-pay-wizard-backline">
            <button type="button" className="pt-pay-refresh-link" disabled={locked} onClick={editAmount}>← Edit amount</button>
            <span className="pt-pay-muted">Step 3 of 3</span>
          </div>
          <div className="pt-pay-selected-heading">
            <h2 ref={stepHeading} tabIndex={-1}>Review your payment</h2>
            <p className="pt-pay-muted">Confirm your selection and continue to secure checkout.</p>
          </div>
          <div className="pt-pay-review-hero">
            <div className="pt-pay-review-identity">
              <span className="pt-pay-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h3"/></svg></span>
              <div><span className="pt-pay-muted">Selected gateway</span><strong>{selectedGateway.name}</strong>
                <span className="pt-pay-review-mode">{settlementType === "INSTANT" ? "Instant loading" : "T+1 loading"}</span></div>
            </div>
            <div className="pt-pay-review-action">
              <button type="button" className="pt-pay-primary pt-pay-review-pay" aria-describedby={selectedMode.verificationPending ? "pt-pay-review-warning pt-pay-review-disclosure" : "pt-pay-review-disclosure"} disabled={locked || !selectedMode || !quote || !amountAllowed || isRoundAmount(amount)} onClick={pay}>{busy ? "Opening checkout…" : "Pay now · ₹" + quote.amount}<span aria-hidden="true">→</span></button>
              <span className="pt-pay-secure-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6l8-3Z"/><path d="m9 12 2 2 4-4"/></svg> Secure checkout</span>
            </div>
          </div>
          {selectedMode.verificationPending && <p id="pt-pay-review-warning" className="pt-pay-note pt-pay-review-warning" role="status">Development checkout only. Do not complete a real payment until method verification is configured.</p>}
          <p id="pt-pay-review-disclosure" className="pt-pay-muted">{quote.uniformPricing ? "The same deductions apply to every checkout method." : "Charges and wallet credit depend on the payment method chosen at checkout."}</p>
          <details className="pt-pay-review-disclosure" key={quote.pricingFingerprint ?? quote.amount}>
            <summary>
              <span className="pt-pay-disclosure-symbol" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg></span>
              <span className="pt-pay-disclosure-copy"><strong>View payment charges</strong><small>Service fees, wallet credit and Coins</small></span>
              <svg className="pt-pay-disclosure-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </summary>
            <div className="pt-pay-disclosure-body"><ReviewAmounts data={quote}/></div>
          </details>
        </section>
      )}

    </>}
  </div>;
}
