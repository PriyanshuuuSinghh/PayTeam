import { CheckCircle2, Clock3, Coins, RefreshCcw, TriangleAlert, XCircle } from "lucide-react";
import { Link } from "react-router-dom";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const billDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });

export function formatBbpsBillDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value || "Not available";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? billDate.format(date) : value;
}

export function formatBbpsCoins(value) {
  // Trim decimal trailing zeros only; never truncate an integer ending in zero.
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return "Not confirmed";
  const [whole, fraction = ""] = value.split(".");
  const decimal = fraction.replace(/0+$/, "");
  return new Intl.NumberFormat("en-IN").format(BigInt(whole)) + (decimal ? "." + decimal : "");
}

export function BbpsNotice({ notice }) {
  if (!notice) return null;
  const { code, message } = notice;
  const wallet = code === "BBPS_INSUFFICIENT_WALLET";
  const uncertain = code === "PAYMENT_OUTCOME_UNKNOWN";
  const warning = uncertain || code === "BBPS_ENQUIRY_EXPIRED" || code === "BBPS_QUOTE_CHANGED";
  return (
    <div className="pt-bbps-notice" data-tone={warning ? "warning" : "danger"} role="alert">
      <TriangleAlert size={21} aria-hidden="true" />
      <div>
        {wallet && <strong>Insufficient wallet balance</strong>}
        {uncertain && <strong>Payment outcome not confirmed</strong>}
        <p>{wallet ? "Choose a lower amount or add funds." : message}</p>
      </div>
      {wallet && <Link to="/user/payments/add-money" className="pt-bbps-inline-link">Add money</Link>}
      {uncertain && <Link to="/user/reports/bbps" className="pt-bbps-inline-link">Transaction history</Link>}
    </div>
  );
}

export function BbpsAccountSummary({ mobile, card, disabled, onEdit }) {
  return (
    <div className="pt-bbps-account-summary">
      <span>Mobile: <strong>••••••{mobile.slice(-4)}</strong></span>
      <span>Card: <strong>•••• {card}</strong></span>
      <button type="button" className="pt-bbps-inline-link" onClick={onEdit} disabled={disabled}>Edit details</button>
    </div>
  );
}

function Detail({ label, children, className }) {
  return <div className={className}><dt>{label}</dt><dd>{children}</dd></div>;
}

export function BbpsBillDetails({ bill }) {
  return (
    <section className="pt-bbps-bill">
      <h3>Bill details</h3>
      <dl className="pt-bbps-details">
        <Detail label="Total bill" className="pt-bbps-total-bill">{money.format(bill.billAmount)}</Detail>
        <Detail label="Minimum due">{money.format(bill.minimumDue)}</Detail>
        <Detail label="Due date">{formatBbpsBillDate(bill.billDueDate)}</Detail>
        <Detail label="Bill date">{formatBbpsBillDate(bill.billDate)}</Detail>
        <Detail label="Cardholder">{bill.customerName || "Not available"}</Detail>
      </dl>
    </section>
  );
}

export function BbpsQuoteDetails({ quote }) {
  return (
    <dl className="pt-bbps-details pt-bbps-quote">
      <Detail label="Bill payment">{money.format(quote.billAmount)}</Detail>
      <Detail label="Service charge">{money.format(quote.serviceCharge)}</Detail>
      <Detail label="Total payable" className="pt-bbps-payable">{money.format(quote.customerPayable)}</Detail>
      <Detail label={<><Coins size={17} aria-hidden="true" /> Coins on successful payment</>}>{formatBbpsCoins(quote.coinsEarned)}</Detail>
    </dl>
  );
}

const outcomes = {
  SUCCESS: ["Payment successful", "success", CheckCircle2],
  PENDING: ["Confirmation pending", "warning", Clock3],
  FAILED: ["Payment failed", "danger", XCircle],
  REFUNDED: ["Refunded", "refund", RefreshCcw],
};

export function BbpsReceiptBanner({ doc }) {
  const outcome = Object.hasOwn(outcomes, doc.status) ? outcomes[doc.status] : null;
  if (!outcome) return null;
  const [title, tone, Icon] = outcome;
  return (
    <div className="pt-bbps-outcome" data-tone={tone} role="status">
      <Icon size={27} aria-hidden="true" />
      <div><strong>{title}</strong><p>{doc.settlement}</p></div>
      {doc.notice && <p className="pt-bbps-outcome-notice">{doc.notice}</p>}
    </div>
  );
}
