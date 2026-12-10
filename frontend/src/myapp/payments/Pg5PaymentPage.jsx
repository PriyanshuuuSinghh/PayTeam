import { getSessionTag } from "../../api/sessionState";
import { Component, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../myapp/auth/useAuth.js";
import { getPaymentOverview, getPaymentGateways, previewPayment, initiatePayment, getPayment, verifyPayment } from "./pg5Api";
import { isRoundAmount, nearbyAmounts, withinAmountLimits } from "./pg5AmountOptions";
import { invoiceStatus, invoiceSettlement, invoicePath, invoiceIsFinal, invoiceCanVerify, invoiceDocument, gatewayName } from "./pg5Invoice";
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
// Decorative placeholders only: no names, rates or actionable payment controls.
function GatewaySkeletonCards() {
  return <>
    <span className="ptg-sr" role="status">Checking payment gateway availability and published charges.</span>
    <div className="pt-pay-card-grid pt-pay-skeleton-grid" aria-hidden="true">
      {Array.from({ length: 3 }, (_, index) => (
        <article key={index} className="pt-pay-gateway-card pt-pay-skeleton-card">
          <div className="pt-pay-gateway-select">
            <span className="pt-pay-placeholder pt-pay-skeleton-icon" />
            <span className="pt-pay-card-name">
              <span className="pt-pay-placeholder pt-pay-skeleton-title" />
              <span className="pt-pay-skeleton-chips"><span className="pt-pay-placeholder" /><span className="pt-pay-placeholder" /></span>
            </span>
          </div>
          <div className="pt-pay-card-rates">
            <span className="pt-pay-placeholder pt-pay-skeleton-subtitle" />
            <div className="pt-pay-operator-table">
              <table><thead><tr>{Array.from({ length: 4 }, (_, cell) => <th key={cell}><span className="pt-pay-placeholder" /></th>)}</tr></thead>
                <tbody>{Array.from({ length: 5 }, (_, row) => <tr key={row}>{Array.from({ length: 4 }, (_, cell) => <td key={cell}><span className="pt-pay-placeholder" /></td>)}</tr>)}</tbody>
              </table>
            </div>
          </div>
          <div className="pt-pay-placeholder pt-pay-skeleton-cta" />
        </article>
      ))}
    </div>
  </>;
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
  if (code === "PG5_RECONCILIATION_REQUIRED") {
    const messages = {
      IP_RESTRICTION: "The payment gateway rejected the server IP. Contact support to check its IP allowlist.",
      AUTH_REJECTED: "The gateway rejected its API authentication. Contact support.",
      RETURN_URL_REJECTED: "The gateway rejected the configured return URL. Contact support.",
      AMOUNT_REJECTED: "The gateway rejected this amount. Check the allowed limits.",
      SERVICE_REJECTED: "The payment gateway rejected the service request.",
      MOBILE_REJECTED: "The gateway rejected the registered mobile number.",
      EMAIL_REJECTED: "The gateway rejected the registered email address.",
      CERT_HAS_EXPIRED: "The gateway has an expired TLS certificate. Contact support.",
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The gateway TLS certificate could not be verified.",
      SELF_SIGNED_CERT_IN_CHAIN: "The gateway TLS certificate could not be verified.",
      REFERENCE_REJECTED: "The gateway rejected the payment reference.",
      TIMEOUT: "The gateway did not respond in time.", ETIMEDOUT: "The gateway connection timed out.",
      UND_ERR_CONNECT_TIMEOUT: "The gateway connection timed out.", ECONNREFUSED: "The gateway refused the network connection.", ECONNRESET: "The gateway connection was interrupted.", ENOTFOUND: "The gateway hostname could not be resolved.", EAI_AGAIN: "The gateway hostname could not be resolved.", UND_ERR_SOCKET: "The gateway connection was interrupted.", NON_JSON_RESPONSE: "The gateway returned an unreadable response.", NETWORK_OR_REDIRECT: "The gateway network connection failed."
    };
    const reason = error.response?.data?.reason;
    const message = Object.hasOwn(messages, reason) ? messages[reason] : "The gateway could not confirm checkout creation.";
    return message + " Your reference is saved. Check its status before retrying.";
  }
  if (code === "PG5_INITIATION_IN_PROGRESS") return "The provider may still be processing this request. Verify again shortly.";
  if (error?.response?.status === 429) return "Please wait before checking again.";
  if (error?.response?.status === 404 || error?.response?.status === 503) return "Payment service is currently unavailable or the order could not be confirmed.";
  if (error?.response?.status === 403) return "An eligible account with approved KYC is required.";
  if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT") return "The API request timed out. If a payment reference is not confirmed, recover the same attempt before paying again.";
  if (error?.code === "ERR_NETWORK") return "The payment API could not be reached. Check your connection and recover any saved attempt before retrying.";
  return "The request could not be confirmed. Retry the same payment attempt if one exists.";
};
// PayTeam independent checkout recovery: do not overwrite a prior order's idempotency key.
function readAttempts(key) {
  if (!key) return [];
  const attempts = new Map();
  const add = raw => {
    try { const value = JSON.parse(raw || "null"); if (value && typeof value.key === "string" && value.key) attempts.set(value.key, value); } catch { /* ignore malformed legacy record */ }
  };
  add(localStorage.getItem(key));
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (name?.startsWith(key + ":saved:")) add(localStorage.getItem(name));
  }
  return [...attempts.values()].sort((a,b) => (b.savedAt || 0) - (a.savedAt || 0));
}
function readAttempt(key, reference = null) {
  const attempts = readAttempts(key);
  return reference ? attempts.find(item => item.requestId === reference) ?? null : attempts.find(item => !item.requestId) ?? attempts[0] ?? null;
}
function rememberAttempt(key, next, target) {
  if (!key) throw new Error("Customer unavailable");
  if (next) localStorage.setItem(key + ":saved:" + next.key, JSON.stringify({ ...next, savedAt: Date.now() }));
  else if (target) localStorage.removeItem(key + ":saved:" + target.key);
  // Migrate/remove the legacy pointer only for the same attempt; unrelated attempts remain recoverable.
  let legacy;
  try { legacy = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* malformed legacy record */ }
  if (legacy?.key && legacy.key === (next || target)?.key) localStorage.removeItem(key);
}
function defaultLoading(gateway) {
  return gateway?.modes.some(mode => mode.settlementType === "INSTANT") ? "INSTANT" : gateway?.modes.some(mode => mode.settlementType === "T_PLUS_1") ? "T_PLUS_1" : "";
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
function InvoiceDetails({ rows }) {
  return <dl className="pt-receipt-details">{rows.map(([label,value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
function PaymentInvoice({ data, customer }) {
  const doc = invoiceDocument(data, customer);
  return <article className="pt-receipt" aria-label="Payment invoice">
    <header className="pt-receipt-heading">
      <div className="pt-receipt-brand"><img src="/payteam-mark.svg" alt="" width="44" height="44"/><div><strong>PayTeam</strong><small>Payments for everyday life</small></div></div>
      <div className="pt-receipt-title"><h2>Payment Invoice</h2><p>{doc.date}</p></div>
    </header>
    <div className="pt-receipt-columns">
      <section><h3>Customer details</h3><InvoiceDetails rows={doc.account}/></section>
      <section><h3>Payment details</h3><InvoiceDetails rows={doc.details}/></section>
    </div>
    <div className="pt-receipt-table-wrap"><table className="pt-receipt-table">
      <thead><tr><th scope="col">Transaction ID</th><th scope="col">Amount</th><th scope="col">Reference No.</th><th scope="col">Status</th></tr></thead>
      <tbody><tr><td>{doc.gatewayId}</td><td>{doc.amount}</td><td>{doc.reference}</td><td><span className="pt-pay-status" data-status={doc.status}>{doc.status}</span></td></tr></tbody>
    </table></div>
    {doc.charges.length > 0 && <div className="pt-receipt-charges"><InvoiceDetails rows={doc.charges}/></div>}
    <div className="pt-receipt-total" data-status={doc.status}><strong>{doc.totalLabel}</strong><strong>{doc.amount}</strong></div>
    <div className="pt-receipt-settlement"><span>Wallet settlement</span><strong>{doc.settlement}</strong></div>
    {doc.notice && <p className="pt-receipt-notice" role="status">{doc.notice}</p>}
    <footer>{doc.footer}</footer>
  </article>;
}
async function downloadReceipt(data, customer) {
  const { jsPDF } = await import("jspdf");
  const doc = invoiceDocument(data, customer);
  const pdf = new jsPDF({unit:"mm",format:"a4"});
  const text = value => String(value).replaceAll("₹","INR ").replaceAll("·"," / ").replace(/[–—]/g,"-");
  const left = 17, width = 176;
  let y = 23;
  const ensure = height => { if (y + height > 280) { pdf.addPage(); y = 20; } };
  const write = (value,x,at,max=width,style="normal",size=10) => {
    pdf.setFont("helvetica",style); pdf.setFontSize(size); pdf.setTextColor(20,35,55);
    const lines=pdf.splitTextToSize(text(value),max); pdf.text(lines,x,at); return lines.length * size * 0.42;
  };
  const line = () => { pdf.setDrawColor(224,229,236); pdf.line(left,y,left+width,y); y+=8; };
  pdf.setFillColor(15,118,110); pdf.roundedRect(left,y-8,13,13,3,3,"F");
  pdf.setTextColor(255,255,255);pdf.setFont("helvetica","bold");pdf.setFontSize(19);pdf.text("P.",left+2,y+1);
  write("PayTeam",left+17,y,65,"bold",20);
  write("Payments for everyday life",left+17,y+6,72,"normal",9);
  write("Payment Invoice",117,y,76,"bold",18); write(doc.date,117,y+6,76,"normal",9);
  y+=17; line();
  const columns = [[left,doc.account,"Customer details"],[108,doc.details,"Payment details"]];
  const top = y;
  let end = top;
  for (const [x,rows,title] of columns) {
    let at=top;
    write(title,x,at,85,"bold",12); at+=8;
    for(const [label,value] of rows) { at+=write(label+": "+value,x,at,84)+2; }
    end=Math.max(end,at);
  }
  y=end+5;
  const headers=["Transaction ID","Amount","Reference No.","Status"];
  const values=[doc.gatewayId,doc.amount,doc.reference,doc.status];
  const widths=[57,32,64,23];
  pdf.setFont("helvetica","normal");pdf.setFontSize(9);
  const height=Math.max(...values.map((value,index)=>pdf.splitTextToSize(text(value),widths[index]-6).length))*4+9;
  ensure(height+13);
  pdf.setFillColor(241,245,249);pdf.rect(left,y,width,11,"F");
  let x=left;
  for(let j=0;j<headers.length;j++){write(headers[j],x+3,y+7,widths[j]-6,"bold",9);x+=widths[j];}
  y+=11;x=left;
  for(let j=0;j<values.length;j++){write(values[j],x+3,y+6,widths[j]-6,"normal",9);x+=widths[j];}
  pdf.setDrawColor(224,229,236);pdf.rect(left,y-11,width,height+11);y+=height+9;
  for(const [label,value] of doc.charges){
    ensure(9);write(label,left,y,110);write(value,138,y,55,"bold");y+=7;
  }
  ensure(22);pdf.setFillColor(...(doc.status==="SUCCESS"?[232,247,238]:[241,245,249]));pdf.roundedRect(left,y,width,14,2,2,"F");
  write(doc.totalLabel,left+4,y+9,110,"bold",12);write(doc.amount,135,y+9,54,"bold",12);y+=22;
  ensure(20);y+=write("Wallet settlement: "+doc.settlement,left,y)+4;
  if(doc.notice){const lines=pdf.splitTextToSize(text(doc.notice),width);ensure(lines.length*5+5);y+=write(doc.notice,left,y)+4;}
  ensure(13);line();write(doc.footer,left,y,width,"normal",10);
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
    {owner ? <PaymentWorkspace key={owner} owner={owner} customer={user} /> : <section className="ptg-panel pt-pay-invoice" role="status">Loading your payment account…</section>}
  </PaymentViewBoundary>;
}
function PaymentWorkspace({ owner, customer }) {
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
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const stepHeading = useRef(null);
  const paymentWorkspace = useRef(null);
  const previousStep = useRef(null);
  const selectedGateway = gateways?.find(item => item.gatewayCode === gatewayCode && item.available !== false);
  const selectedMode = selectedGateway?.modes.find(mode => mode.settlementType === settlementType);
  const [suggestions, setSuggestions] = useState([]);
  const [quote, setQuote] = useState(null);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [payIntent, setPayIntent] = useState(null);
  const payIntentRef = useRef(null);
  const [chargesOpen, setChargesOpen] = useState(false);
  const [previewState, setPreviewState] = useState({ key: null, status: "idle", message: "" });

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
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  current.current = { owner, token: getSessionTag(), requestId };
  const sameSession = session => mounted.current && current.current.owner === session.owner && current.current.token === session.token &&
    getSessionTag() === session.token && current.current.requestId === session.requestId;
  function remember(next, target = readAttempt(key, requestId)) {
    rememberAttempt(key, next, target);
    setAttempt(readAttempt(key, requestId));
  }
  useEffect(() => { setAttempt(key ? readAttempt(key, requestId) : null); }, [key, requestId]);
  useEffect(() => {
    setRatesRefreshing(false);
    setRatesNotice("");
    if (!owner || requestId || history || invoiceRoute) return;
    const controller = new AbortController();
    const session = current.current;
    const active = () => !controller.signal.aborted && sameSession(session);
    let inFlight = false;
    let completedAt = 0;
    setGateways(null);
    async function load(force = false) {
      if (!active() || inFlight || lock.current ||
          (!force && Date.now() - completedAt < 500)) return;
      inFlight = true;
      ratesBusy.current = true;
      setRatesRefreshing(true);
      try {
        const items = await getPaymentGateways(controller.signal);
        if (!Array.isArray(items)) throw new Error("Invalid gateway list");
        if (!active()) return;
        const previous = latestRates.current;
        const change = publishedSelectionChange(previous.gateways, items, previous.gatewayCode, previous.settlementType);
        setGateways(items);
        if (change) {
          setQuote(null);
          if (change === "gateway" || change === "mode") {
            if (change === "gateway") setGatewayCode("");
            setSettlementType(change === "gateway" ? "" : defaultLoading(items.find(item => item.gatewayCode === previous.gatewayCode)));
            setAmount("");
            setSuggestions([]);
          } else {
            const mode = items.find(item => item.gatewayCode === previous.gatewayCode)?.modes.find(item => item.settlementType === previous.settlementType);
            setSuggestions(mode ? nearbyAmounts(previous.amount, Math.random, mode) : []);
          }
          setRatesNotice("Published pricing or availability changed. Review the latest charges before paying.");
        } else {
          setRatesNotice(previousNotice => previousNotice.startsWith("Could not") ? "" : previousNotice);
        }
      } catch (failure) {
        if (active()) {
          // PayTeam distinguish gateway load failure from a successful empty list.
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
          } catch (failure) {
            if (active()) setError(failure?.response?.data?.code === "PG5_INITIATION_IN_PROGRESS" ? "" : errorText(failure));
            return;
          }
        }
        // A deferred check has not contacted the provider. Try once when the
        // server's recovery window has elapsed rather than losing the first check.
        firstRead = Boolean(value.verificationRetryAfterSeconds > 0);
        if (!active() || lock.current) return;
        setData(previous => value.status === "INITIATED" && previous?.request_id === requestId && previous.providerLookup === "NOT_FOUND" && !value.providerLookup
          ? { ...value, providerLookup: "NOT_FOUND" } : value);
        setError("");
        if (invoiceIsFinal(value) && readAttempt(key, requestId)?.requestId === requestId) remember(null);
        again = invoiceCanVerify(value) || invoiceStatus(value) === "PENDING" || value.settlementStatus === "AWAITING_RELEASE" || value.settlementStatus === "AWAITING_FUNDS";
      } catch (failure) { if (active()) setError(errorText(failure)); }
      finally { if (active() && again) timer = setTimeout(load, 15000); }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); controller.abort(); };
  }, [owner, requestId, history, invoiceRoute]);
  function updateAmount(value) { clearPayIntent(); setAmount(value); setSuggestions(selectedMode ? nearbyAmounts(value, Math.random, selectedMode) : []); setQuote(null); setError(""); }
  function chooseGateway(value) {
    if (lock.current || ratesBusy.current) return;
    const gateway = gateways?.find(item => item.gatewayCode === value && item.available !== false && item.modes.length);
    if (!gateway) return;
    setRecoveryDismissed(true);
    if (value !== gatewayCode || defaultLoading(gateway) !== settlementType) {
      setGatewayCode(value); setSettlementType(defaultLoading(gateway)); setAmount(""); setSuggestions([]);
    }
    setQuote(null); setError(""); setChoosingGateway(false);
  }
  function editGateway() {
    if (lock.current || ratesBusy.current) return;
    clearPayIntent(); setQuote(null); setError(""); setChoosingGateway(true);
  }
  function chooseSettlement(value) { clearPayIntent(); setSettlementType(value); setAmount(""); setSuggestions([]); setQuote(null); setError(""); }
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
        if (reloadRates) setQuote(null);
      }
    }
    finally {
      lock.current = false;
      setBusy(false);
      if (reloadRates) void refreshRates.current?.();
    }
  }
  const submitPayment = (savedAttempt = null) => {
    if (lock.current || ratesBusy.current || !owner || (!savedAttempt && !quoteReady)) return;
    // Create/recover the order first, then open its validated checkout in this tab.
    // The invoice is shown on provider return, not before opening checkout.
    return action(async session => {
      let next = savedAttempt;
      if (!next) {
        const unresolved = readAttempts(key).find(item => !item.requestId);
        if (unresolved) { setAttempt(unresolved); setError("A previous request has no confirmed reference. Choose Change gateway, then Recover previous payment to avoid a duplicate payment."); return; }
        const similar = readAttempts(key).find(item => item.gatewayCode === gatewayCode && Number(item.amount) === Number(amount));
        if (similar && !window.confirm("A previous payment for this amount is still saved. If money was debited, check that payment first. Start a separate payment?")) return;
        if (!quoteReady) return;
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
          // Keep the committed reference, but do not display an invoice when no checkout link was issued.
          setError(errorText(failure));
          return;
        }
        if (sameSession(session) && ["PG5_PREVIEW_STALE", "PG5_PRICING_CHANGED", "PG5_POLICY_UNAVAILABLE", "PG5_AMOUNT_LIMIT", "PG5_METHOD_PRICING_INCOMPLETE", "PG5_UNIFORM_PRICING_MISMATCH", "PG5_INSTANT_FUNDING_UNAVAILABLE", "PG5_RATE_LIMITED"].includes(failure?.response?.data?.code)) { if (!savedAttempt && !next.requestId) remember(null, next); setQuote(null); }
        throw failure;
      }
      if (!sameSession(session)) return;
      if (typeof value?.request_id !== "string" || !/^[A-Za-z0-9._:-]{8,64}$/.test(value.request_id)) throw new Error("Missing payment reference");
      remember({ ...next, requestId: value.request_id, checkoutIssued: value.checkoutIssued === true });
      if (value.status === "PENDING" && value.payment_url && !value.reconciliation_required) {
        const url = new URL(value.payment_url);
        if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Invalid checkout URL");
        // PG3 local returns may omit the reference; recover it only from this tab.
        try { sessionStorage.setItem(key + ":return", value.request_id); } catch { /* history fallback */ }
        window.location.assign(url.toString());
        return;
      }
      if (invoiceIsFinal(value)) remember(null, next);
      if (requestId === value.request_id) setData(value);
      setError(value.status === "FAILED" ? (value.initiationReason ? errorText({ response: { data: { code: "PG5_RECONCILIATION_REQUIRED", reason: value.initiationReason } } }) : "The gateway rejected checkout creation. No checkout link was issued. Check transaction history for the saved reference.") : invoiceIsFinal(value) ? "This payment has already ended. Check its status in transaction history." : "No usable checkout link was returned. Check the saved payment before retrying. No new invoice was generated.");
    });
  };
  const refresh = () => action(async session => {
    const value = await verifyPayment(requestId);
    if (!sameSession(session)) return;
    setData(value);
    if (invoiceIsFinal(value) && readAttempt(key, requestId)?.requestId === requestId) remember(null);
  });
  function startSeparatePayment() {
    if (lock.current) return;
    navigate(route);
  }
  const amountAllowed = withinAmountLimits(amount, selectedMode);
  const minimumAmount = selectedMode ? Math.max(100, Number(selectedMode.minimum)).toFixed(2) : null;
  const validSuggestions = suggestions.filter(value => withinAmountLimits(value, selectedMode));
  const title = requestId ? "Payment invoice" : history ? "Transaction history" : "Add Money";
  const matchingInvoice = data?.request_id === requestId ? data : null;
  const showTopup = !invoiceRoute && !requestId && !history;
  // Keep the existing validated pricing phase; expose only two visual steps.
  const flowStep = paymentFlowStep({ choosingGateway, selectedGateway, selectedMode, quote });
  const step = flowStep === 1 ? 1 : 2;
  const sessionTag = getSessionTag();
  const previewSelectionKey = JSON.stringify([gatewayCode, settlementType, amount, selectedMode ?? null]);
  const quoteReady = flowStep === 3 && amountAllowed && !isRoundAmount(amount) &&
    previewState.status === "ready" && previewState.key === previewSelectionKey && previewState.sessionTag === sessionTag &&
    quote.gatewayCode === gatewayCode && typeof quote.amount === "string" &&
    withinAmountLimits(quote.amount, selectedMode) && Number(quote.amount) === Number(amount) &&
    typeof quote.pricingFingerprint === "string" && /^[a-f0-9]{64}$/.test(quote.pricingFingerprint);
  const locked = busy || ratesRefreshing;
  const previewEligible = Boolean(showTopup && step === 2 && selectedMode && amountAllowed && !isRoundAmount(amount));
  const previewFailed = previewState.key === previewSelectionKey && previewState.status === "error";
  const chargesVisible = Boolean(quoteReady && chargesOpen);
  const waitingToPay = payIntent?.key === previewSelectionKey && payIntent?.sessionTag === sessionTag;
  function clearPayIntent() { payIntentRef.current = null; setPayIntent(null); }
  function pay() {
    if (lock.current || ratesBusy.current || !previewEligible || payIntentRef.current) return;
    if (quoteReady) { void submitPayment(); return; }
    const intent = { key: previewSelectionKey, sessionTag };
    payIntentRef.current = intent; setPayIntent(intent);
    if (previewFailed) { setPreviewState({ key: previewSelectionKey, status: "pending", message: "" }); setPreviewRetry(n => n + 1); }
  }
  function recover() {
    const saved = readAttempt(key, requestId);
    if (saved) void submitPayment(saved);
  }
  useEffect(() => {
    if (!payIntentRef.current) return;
    if (!waitingToPay || !previewEligible || ratesRefreshing || previewFailed) { clearPayIntent(); return; }
    if (quoteReady && !locked) {
      clearPayIntent();
      // A click made before the quote is ready accepts only the rates already displayed.
      // If those changed, leave the new quote visible and require a fresh explicit click.
      const canonical = value => JSON.stringify([...value].map(({ operator, charge, instantCharge, coinsMultiplier }) => ({ code: operator.code, charge, instantCharge, coinsMultiplier })).sort((a,b) => a.code.localeCompare(b.code)));
      if (!Array.isArray(quote.publishedRateRules) || canonical(quote.publishedRateRules) !== canonical(selectedMode.methods)) {
        setError("Published charges changed or could not be matched. Review the latest charges, then click Pay again.");
        return;
      }
      void submitPayment();
    }
  }, [waitingToPay, previewEligible, ratesRefreshing, previewFailed, quoteReady, locked, previewSelectionKey, sessionTag]);
  useEffect(() => { setChargesOpen(false); }, [previewSelectionKey, sessionTag, quoteReady]);
  const previewMessage = !selectedMode ? "Choose a loading type to continue." : !amountAllowed ? "Enter an amount within the permitted limits." : isRoundAmount(amount) ? "Choose a non-round amount from the suggestions." : previewFailed ? previewState.message : "Calculating the latest charges…";
  // Only the current selection may publish a server quote. Never create a
  // payment automatically. Debounce typing and respect the preview cooldown.
  useEffect(() => {
    if (!previewEligible || quoteReady || locked || !sessionTag) return;
    const controller = new AbortController();
    const session = current.current;
    const selection = previewSelectionKey;
    const active = () => {
      const latest = latestRates.current;
      const mode = latest.gateways?.find(item => item.gatewayCode === latest.gatewayCode && item.available !== false)?.modes.find(item => item.settlementType === latest.settlementType);
      return !controller.signal.aborted && sameSession(session) && !lock.current && !ratesBusy.current &&
        selection === JSON.stringify([latest.gatewayCode, latest.settlementType, latest.amount, mode ?? null]);
    };
    setPreviewState({ key: selection, status: "pending", message: "" });
    let retryTimer;
    async function fetchQuote(retried = false) {
      if (!active()) return;
      try {
        const value = await previewPayment(amount, settlementType, controller.signal, gatewayCode);
        if (!active()) return;
        if (value?.gatewayCode !== gatewayCode || value?.settlementType !== settlementType ||
            typeof value.amount !== "string" || !withinAmountLimits(value.amount, selectedMode) ||
            Number(value.amount) !== Number(amount) || typeof value.pricingFingerprint !== "string" ||
            !/^[a-f0-9]{64}$/.test(value.pricingFingerprint) || !Array.isArray(value.methods) || !value.methods.length) {
          throw new Error("Invalid pricing preview");
        }
        setQuote(value); setRatesNotice("");
        setPreviewState({ key: selection, status: "ready", message: "", sessionTag });
      } catch (failure) {
        if (!active()) return;
        // A superseded preview may already have consumed the one-second Redis cooldown.
        if (!retried && failure?.response?.status === 429) {
          retryTimer = setTimeout(() => { void fetchQuote(true); }, 1050);
          return;
        }
        setQuote(null);
        setPreviewState({ key: selection, status: "error", message: errorText(failure) });
      }
    }
    const timer = setTimeout(() => { void fetchQuote(); }, 250);
    return () => { clearTimeout(timer); clearTimeout(retryTimer); controller.abort(); };
  }, [previewEligible, quoteReady, locked, sessionTag, previewSelectionKey, previewRetry, key]);
  useEffect(() => {
    if (!showTopup) { previousStep.current = null; return; }
    const changed = previousStep.current !== null && previousStep.current !== step;
    previousStep.current = step;
    if (!changed) return;
    // The dashboard scrolls inside the workspace. Reset both the workspace
    // and any outer scroll container when entering a new payment step.
    const frame = paymentWorkspace.current?.closest(".gw-main");
    if (frame) frame.scrollTop = 0;
    else paymentWorkspace.current?.scrollIntoView({ block: "start", behavior: "instant" });
    stepHeading.current?.focus({ preventScroll: true });
  }, [showTopup, step]);
  return <div ref={paymentWorkspace} className={`pt-pay-workspace${showTopup ? " pt-pay-wizard" : ""}`} data-step={showTopup ? step : undefined}>
    {!history && <h1 className="ptg-sr">{requestId ? "Payment details" : "Add Money"}</h1>}
    {history && <header className="ptg-panel pt-pay-header">
      <div><Link className="pt-pay-back" to="/user/dashboard">← Dashboard</Link>
        <div className="pt-pay-eyebrow">PAYTEAM / WALLET</div><h1>{title}</h1>
        <p>{requestId ? "Track your payment and wallet settlement." : history ? "Review your previous wallet payments across gateways." : "Add funds to your wallet with published charges."}</p></div>
      <nav aria-label="Payment navigation" className="pt-pay-actions">
        {!history && <Link className="ptg-pill" to={route + "?history=1"}>Transaction history</Link>}
        {history && <Link className="ptg-pill" to={route}>Add Money</Link>}
      </nav>
    </header>}
    {error && !(showTopup && step === 2) && <div className="pt-pay-alert" role="alert">{error}</div>}
    {requestId ? <section className="pt-pay-invoice pt-payment-invoice pt-pay-receipt-shell" aria-busy={busy}>
      {matchingInvoice ? <>
        {data.checkoutIssued === true ? <PaymentInvoice data={data} customer={customer}/> : <section className="ptg-panel pt-pay-recovery" aria-label="Payment attempt status">
          <h2>Payment attempt status</h2>
          <p>No checkout link was confirmed. This is a status record, not a payment invoice.</p>
          <div className="pt-pay-reference"><span>Transaction reference</span><strong>{requestId}</strong></div>
          <div className="pt-pay-reference"><span>Status</span><strong>{invoiceStatus(data)}</strong></div>
          <p className="pt-pay-muted">{invoiceSettlement(data)}. If money was debited, verify this attempt before paying again.</p>
        </section>}
        <div className="pt-pay-actions">
          {invoiceCanVerify(data) && <button type="button" className="pt-pay-primary" disabled={busy} onClick={refresh}>{busy ? "Checking…" : "Verify payment"}</button>}
          {invoiceCanVerify(data) && attempt?.requestId === requestId && data.canResumeCheckout === true && !data.reconciliation_required && <button type="button" className="ptg-pill" disabled={busy} onClick={recover}>Resume checkout</button>}
          {data.checkoutIssued === true && <><button type="button" className="ptg-pill" disabled={busy} onClick={() => action(() => downloadReceipt(data, customer))}>Download invoice</button>
          <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button></>}
          <button type="button" className="ptg-pill" disabled={busy} onClick={startSeparatePayment}>Back to Add Money</button>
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
          <td>{invoiceSettlement(row)}</td><td><Link className="pt-pay-back" to={invoicePath(row.request_id)}>{row.checkoutIssued === true ? "View invoice" : "Check status"}</Link></td>
        </tr>)}</tbody></table></div> : <p className="pt-pay-muted">No Add Money transactions yet.</p>}
      </> : <p role="status">{error ? "History unavailable." : "Loading history…"}</p>}
    </section> : <>
      <nav className="pt-pay-wizard-progress" aria-label="Payment progress">
        <ol>{["Choose gateway", "Amount & pay"].map((label,index) =>
          <li key={label} aria-current={step === index + 1 ? "step" : undefined} data-active={step === index + 1} data-complete={step > index + 1}>
            <span className="pt-pay-wizard-number" aria-hidden="true">{step > index + 1 ? "✓" : index + 1}</span>
            <span>{label}</span>
          </li>)}</ol>
      </nav>
      {ratesNotice && <p className="pt-pay-note" role="status">{ratesNotice}</p>}
      {step === 1 ? (
      <section key="gateway-step" className="ptg-panel pt-pay-gateway-panel pt-pay-step-enter" aria-label="Payment gateways" aria-busy={gateways === null || ratesRefreshing}>
        <div className="pt-pay-gateway-heading">
          <div><h2 ref={stepHeading} tabIndex={-1}>Choose a payment gateway</h2><p className="pt-pay-muted">Compare published charges and choose a service to continue.</p></div>
          <div className="pt-pay-gateway-tools">
            {attempt && (!recoveryDismissed || !attempt.requestId) && (attempt.requestId ? (
              <Link className="pt-pay-recovery-link" to={invoicePath(attempt.requestId)} title="Check or resume your previous payment">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                Previous payment <span aria-hidden="true">↗</span>
              </Link>
            ) : (
              <button type="button" className="pt-pay-recovery-link" disabled={locked} onClick={recover} title="Recover the request before starting another payment">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                {busy ? "Checking…" : "Recover previous payment"}
              </button>
            ))}
            <button type="button" className="pt-pay-refresh-link" disabled={busy || ratesRefreshing} onClick={() => refreshRates.current?.()}>{gateways === null ? "Checking availability…" : ratesRefreshing ? "Refreshing…" : "Refresh charges"}</button>
          </div>
        </div>
        {gateways === null ? <GatewaySkeletonCards /> : !gateways.length ? <p className="pt-pay-muted" role="status">{ratesNotice.startsWith("Could not") ? "Could not load gateways. Use Refresh charges to retry." : "No payment gateway is currently available for your scheme."}</p> :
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
      ) : (
        <section key="combined-step" className="ptg-panel pt-pay-checkout-panel pt-pay-amount-step pt-pay-refined-step" aria-label="Amount and payment review" aria-busy={locked}>
          <header className="pt-pay-refined-header">
            <div className="pt-pay-selected-heading">
              <span className="pt-pay-muted">Selected gateway</span>
              <h2 ref={stepHeading} tabIndex={-1}>{selectedGateway.name}</h2>
            </div>
            <button type="button" className="ptg-pill pt-pay-refined-change" disabled={locked} onClick={editGateway}>Change gateway</button>
          </header>
          <div className="pt-pay-refined-main">
            <div className="pt-pay-refined-entry">
              <fieldset className="pt-pay-compact-fields" disabled={busy || ratesRefreshing || !selectedGateway}>
          <div className="pt-pay-compact-field">
            <div className="pt-pay-field-label" id="pg5-loading-label">Loading type</div>
            <div className="pt-pay-compact-modes" role="group" aria-labelledby="pg5-loading-label">
              {[{ id: "INSTANT", name: "Instant", description: "Service + instant charge" }, { id: "T_PLUS_1", name: "T+1", description: "Service charge only" }].map(option =>
                <button key={option.id} type="button" disabled={!selectedGateway?.modes.some(mode => mode.settlementType === option.id)} aria-pressed={settlementType === option.id}
                  onClick={() => { if (settlementType !== option.id) chooseSettlement(option.id); }}><strong>{option.name}</strong><small>{option.description}</small></button>)}
            </div>
          </div>
          <div className="pt-pay-compact-field">
            <label htmlFor="pg5-amount" className="pt-pay-field-label">Amount (INR)</label>
            <div className="pt-pay-input"><span aria-hidden="true">₹</span><input id="pg5-amount" disabled={!selectedMode} inputMode="decimal" value={amount} onChange={event => updateAmount(event.target.value)} placeholder="0.00" aria-describedby="pt-pay-limits" aria-invalid={Boolean(amount && !amountAllowed)}/></div>
            <p id="pt-pay-limits" className="pt-pay-muted">{selectedMode ? "Minimum ₹" + minimumAmount + " · Maximum ₹" + selectedMode.maximum : "Select a loading type to enter an amount."}</p>
            {amount && !amountAllowed && <p className="pt-pay-muted" role="status">{selectedMode && Number(amount) < Number(minimumAmount) ? `Minimum amount required is ₹${minimumAmount}.` : "Enter an amount within the permitted range."}</p>}
            {selectedMode && amountAllowed && isRoundAmount(amount) && <div className="pt-pay-compact-field">
              <span className="pt-pay-field-label">Select one amount</span>
              {validSuggestions.length ? <div className="pt-pay-compact-options">{validSuggestions.map(value => <button key={value} type="button" onClick={() => updateAmount(value)}>₹{value}</button>)}</div> :
                <p className="pt-pay-muted">Enter a different non-round amount.</p>}
            </div>}
          </div>
        </fieldset>
            </div>
            <section className="pt-pay-refined-summary" aria-label="Payment summary">
              <h3>Payment summary</h3>
              {error && <div className="pt-pay-alert" role="alert">{error}</div>}
              <div className="pt-pay-refined-total"><span>{quoteReady ? "Final payable" : "Requested amount"}</span><strong>{quoteReady ? "₹" + quote.amount : previewEligible ? "₹" + Number(amount).toFixed(2) : "—"}</strong></div>
              <div className="pt-pay-quote-status-row">
                <p id="pt-pay-quote-status" className="pt-pay-refined-status" role="status">{quoteReady ? "Latest charges calculated. View fees before paying." : previewEligible && !previewFailed ? "Checking current charges. Pay will wait for the verified quote." : previewMessage}</p>
                <button type="button" className="ptg-pill pt-pay-charges-toggle" disabled={!quoteReady} aria-expanded={chargesVisible} aria-controls="pt-pay-review-disclosure" onClick={() => setChargesOpen(open => !open)}>
                  {chargesVisible ? "Hide charges" : "View charges"}
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                </button>
              </div>
              {(selectedMode?.verificationPending || (quoteReady && quote.verificationPending)) && <p id="pt-pay-review-warning" className="pt-pay-test-disclosure" role="status">Development test only — do not complete a real payment. Payment-method verification is not configured.</p>}
              {previewEligible && !quoteReady && previewFailed && <button type="button" className="ptg-pill pt-pay-refined-retry" disabled={locked} onClick={() => setPreviewRetry(n => n + 1)}>Retry charges</button>}
              <button type="button" className="pt-pay-primary pt-pay-review-pay" aria-describedby={(selectedMode?.verificationPending || (quoteReady && quote.verificationPending)) ? "pt-pay-review-warning pt-pay-quote-status" : "pt-pay-quote-status"} disabled={locked || !previewEligible || waitingToPay} onClick={pay}>{busy ? "Opening checkout…" : waitingToPay ? "Checking charges…" : previewEligible ? "Pay ₹" + Number(amount).toFixed(2) : "Pay now"}<span aria-hidden="true">→</span></button>
              <span className="pt-pay-secure-inline">Secure checkout</span>
            </section>
          </div>
          <section className="pt-pay-charges-reveal" id="pt-pay-review-disclosure" aria-label="Payment method charges" data-open={chargesVisible} aria-hidden={!chargesVisible} inert={!chargesVisible}>
            <div className="pt-pay-charges-clip">
              <div className="pt-pay-refined-charges">
                <div className="pt-pay-refined-charges-title"><h3>Payment method charges</h3><span className="pt-pay-muted">Latest server quote</span></div>
                {quoteReady && <ReviewAmounts data={quote}/>}
              </div>
            </div>
          </section>
        </section>
      )}

    </>}
  </div>;
}
