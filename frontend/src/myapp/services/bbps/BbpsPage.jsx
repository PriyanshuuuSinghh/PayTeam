import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { CreditCard, Search } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { customerPanelMotion } from "../../dashboard/customerPageMotion.js";
import { BbpsAccountSummary, BbpsBillDetails, BbpsNotice, BbpsQuoteDetails } from "./BbpsPresentation.jsx";
import "./bbps.css";
import api from "../../../api/axios";
import { getSessionRevision } from "../../../api/sessionState.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { createBbpsAttempt, definiteBbpsRejection, validBbpsReceipt, canReviewBbpsAmount, normalizeBbpsAmount, bbpsInvoicePath } from "./bbpsPaymentView.js";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";

const field = "pt-bbps-field";
const button = "pt-bbps-primary";
const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

function Logo({ operator }) {
  const [failed, setFailed] = useState(false);
  // Only the exact provider logo directory is allowed by the SPA's CSP.
  let url;
  try {
    const parsed = new URL(operator.operator_image);
    if (
      parsed.origin === "https://inspay.in" &&
      parsed.pathname.startsWith("/uploads/brands/") &&
      !parsed.username &&
      !parsed.password
    )
      url = parsed.href;
  } catch {
    /* The provider can omit a logo. */
  }
  return url && !failed ? (
    <img
      className="pt-bbps-logo-img"
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  ) : (
    <CreditCard
      className="pt-bbps-logo-fallback"
      aria-hidden="true"
    />
  );
}

function safeError(error) {
  // Never display raw transport data or provider payloads.
  return (
    {
      BBPS_FETCH_RATE_LIMIT: "Please wait before fetching another bill.",
      BBPS_OPERATOR_INVALID:
        "This issuer is no longer available. Refresh the list.",
      BBPS_SCHEME_INACTIVE: "BBPS is not enabled for your scheme.",
      BBPS_PRICING_REQUIRED: "Credit card pricing has not been configured yet.",
      BBPS_PRICING_INVALID: "Credit card pricing is currently unavailable.",
      FINANCIAL_KYC_REQUIRED: "Complete KYC approval before using BBPS.",
    }[error?.response?.data?.code] ||
    "BBPS is temporarily unavailable. Please try again later."
  );
}

export default function BbpsPage() {
  const { user, sessionTag } = useAuth();
  const navigate = useNavigate();
  const kyc = useOutletContext();
  const approved = !kyc?.failed && kyc?.data?.view === "approved";
  const catalogue = useReadApi({
    cacheMs: 30000,
    reuseInFlight: true,
    key: ["bbps-operators", user?.id, sessionTag],
    enabled: Boolean(user?.id && sessionTag && approved),
    load: async ({ signal }) =>
      (await api.get("/bbps/operators", { signal, timeout: 70000 })).data.data
        .operators,
  });
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const [mobile, setMobile] = useState("");
  const [card, setCard] = useState("");
  const [result, setResult] = useState(null);
  const [amount, setAmount] = useState("");
  const [expired, setExpired] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(false), 15000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  useEffect(() => {
    if (!result?.expiresAt) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(result.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [result?.expiresAt]);
  const [error, setError] = useState(null);
  const reduced = useReducedMotion();
  const [busy, setBusy] = useState(false);
  const request = useRef(null);
  const attempt = useRef(null);
  const [uncertain, setUncertain] = useState(false);
  const [pan, setPan] = useState("");
  const [action, setAction] = useState(null);

  useEffect(() => {
    setSelected(null);
    setMobile("");
    setCard("");
    setResult(null);
    setAmount("");
    setError(null);
    setBusy(false);
    setPan("");
    setUncertain(false);
    setAction(null);
    attempt.current = null;
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [user?.id, sessionTag, approved]);

  const operators = catalogue.data ?? [];
  const visible = operators.filter((operator) =>
    operator.operator_name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const showFetch = !uncertain && (!result || expired || !result.paymentAvailable || !result.paymentLimits);
  const canFetch =
    showFetch && !cooldown &&
    approved &&
    !catalogue.failed && !catalogue.fetching &&
    selected &&
    operators.some((operator) => operator.opcode === selected.opcode) &&
    /^\d{10}$/.test(mobile) &&
    /^\d{4}$/.test(card) &&
    !busy && !uncertain;

  async function fetchBill(event) {
    event.preventDefault();
    if (!canFetch || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    setBusy(true);
    setCooldown(true);
    setPan("");
    setError(null);
    try {
      const response = await api.post(
        "/bbps/bill-fetch",
        {
          opcode: selected.opcode,
          mobile,
          card,
        },
        { signal: controller.signal, timeout: 70000 },
      );
      if (!controller.signal.aborted && revision === getSessionRevision()) {
        const fetched = response.data.data;
        setExpired(false);
        setResult({ ...fetched, quote: null });
        setAmount("");
      }
    } catch (error) {
      if (!controller.signal.aborted && revision === getSessionRevision())
        setError({ code: error?.response?.data?.code, message: safeError(error), stage: "fetch" });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const reviewed = Boolean(result?.quote && normalizeBbpsAmount(amount) === result.quote.billAmount);
  const canReview = approved && !expired && result?.paymentAvailable &&
    canReviewBbpsAmount(amount, result.paymentLimits) && !busy && !uncertain;
  async function reviewAmount() {
    if (!canReview || request.current || attempt.current) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    const enquiryId = result.enquiryId;
    const selectedAmount = normalizeBbpsAmount(amount);
    setBusy(true);
    setAction("quote");
    setError(null);
    try {
      const response = await api.post("/bbps/quote", { enquiryId, amount: selectedAmount },
        { signal: controller.signal });
      if (controller.signal.aborted || revision !== getSessionRevision()) return;
      const quoted = response.data.data;
      if (quoted?.quote?.billAmount !== selectedAmount) throw new Error("Unrecognized quote");
      setResult(previous => previous?.enquiryId === enquiryId
        ? { ...previous, quote: quoted.quote, panRequired: quoted.panRequired } : previous);
    } catch (error) {
      if (!controller.signal.aborted && revision === getSessionRevision()) {
        const code = error?.response?.data?.code;
        if (code === "BBPS_ENQUIRY_EXPIRED" || code === "BBPS_QUOTE_CHANGED") setExpired(true);
        setError({ code, message: definiteBbpsRejection(code) || safeError(error), stage: "review" });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        setAction(null);
      }
    }
  }

  async function pay() {
    if (!approved || request.current || (expired && !attempt.current)) return;
    const recovering = Boolean(attempt.current);
    if (!recovering) {
      const next = createBbpsAttempt({
        result, amount, opcode: selected?.opcode, mobile, card, pan,
        key: globalThis.crypto?.randomUUID?.(),
      });
      if (!next) {
        setExpired(true);
        setError({ code: "BBPS_ENQUIRY_EXPIRED", message: "Payment details are unavailable or expired. Fetch the bill again.", stage: "pay" });
        return;
      }
      attempt.current = next;
    }
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    const current = () => !controller.signal.aborted && revision === getSessionRevision();
    setBusy(true);
    setAction("pay");
    setError(null);
    try {
      const { key, body } = attempt.current;
      const response = await api.post("/bbps/bill-pay", body, {
        headers: { "Idempotency-Key": key },
        signal: controller.signal, timeout: 70000,
      });
      if (!current()) return;
      const order = response.data.data;
      if (!validBbpsReceipt(order, null, result.quote)) throw new Error("Unrecognized receipt");
      navigate(bbpsInvoicePath(order.orderId), { replace: true });
      setUncertain(false);
      setPan("");
      setResult(null);
      setMobile("");
      setCard("");
      attempt.current = null;
    } catch (error) {
      if (!current()) return;
      const rejection = !recovering && definiteBbpsRejection(error?.response?.data?.code);
      if (rejection) {
        attempt.current = null;
        if (error.response.data.code === "BBPS_INSUFFICIENT_WALLET") {
          setResult(previous => ({ ...previous, quote: null, panRequired: false }));
        } else {
          setExpired(true);
        }
        setPan("");
        setError({ code: error.response.data.code, message: rejection, stage: "pay" });
      } else {
        setUncertain(true);
        setError({ code: "PAYMENT_OUTCOME_UNKNOWN", message: "Do not submit another payment for this bill. Check transaction history or recover the same payment.", stage: "pay" });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        setAction(null);
      }
    }
  }

  function choose(operator) {
    if (request.current || attempt.current) return;
    setPan("");
    setSelected(operator);
    setMobile("");
    setCard("");
    setResult(null);
    setAmount("");
    setError(null);
  }

  function editDetails() {
    if (busy || uncertain || request.current || attempt.current) return;
    setResult(null);
    setAmount("");
    setPan("");
    setError(null);
  }

  const amountInvalid = Boolean(amount && result?.paymentLimits && !canReviewBbpsAmount(amount, result.paymentLimits));

  return (
    <section className="pt-bbps">
      <header className="pt-bbps-header">
        <SeamlessBack to="/user/dashboard" label="Back to dashboard" />
        <h1>Credit Card Bill Payment</h1>
        <Link className="ptg-pill" to="/user/reports/bbps">Transaction history</Link>
      </header>
      {!approved ? (
        <div className="ptg-panel pt-bbps-state">
          <p>{kyc?.loading ? "Checking KYC status…" : "BBPS requires approved KYC."}</p>
          {!kyc?.loading && <Link to="/kyc" className="ptg-pill">View KYC</Link>}
        </div>
      ) : catalogue.loading && !uncertain ? (
        <p className="ptg-panel pt-bbps-state" role="status">Loading credit card issuers…</p>
      ) : catalogue.failed && !uncertain ? (
        <div className="ptg-panel pt-bbps-state">
          <BbpsNotice notice={{ message: safeError(catalogue.error) }} />
          <button type="button" className="ptg-pill" onClick={() => catalogue.refresh()} disabled={catalogue.fetching}>Try again</button>
        </div>
      ) : !selected ? (
        <motion.div key="issuers" {...customerPanelMotion(reduced)} className="ptg-panel pt-bbps-catalogue">
          <h2>Select your credit card issuer</h2>
          <label className="pt-bbps-search">
            <Search aria-hidden="true" size={18} />
            <input className={field} value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search banks" aria-label="Search credit card issuers" />
          </label>
          <div className="pt-bbps-issuers">
            {visible.map((operator) => (
              <button type="button" key={operator.opcode} onClick={() => choose(operator)} className="pt-bbps-issuer">
                <span className="pt-bbps-logo"><Logo operator={operator} /></span>
                <span>{operator.operator_name}</span>
              </button>
            ))}
          </div>
          {!visible.length && <p role="status" className="pt-bbps-empty">{operators.length ? "No credit card issuers match your search." : "No credit card issuers are currently available."}</p>}
        </motion.div>
      ) : (
        <motion.div key="bill" {...customerPanelMotion(reduced)} className="ptg-panel pt-bbps-form-card" aria-busy={busy}>
          <div className="pt-bbps-bank-head">
            <span className="pt-bbps-logo"><Logo key={selected.opcode} operator={selected} /></span>
            <h2>{selected.operator_name}</h2>
            <button type="button" className="ptg-pill" disabled={busy || uncertain} onClick={() => choose(null)}>Change bank</button>
          </div>
          <form className="pt-bbps-form" onSubmit={fetchBill}>
            {result ? (
              <BbpsAccountSummary mobile={mobile} card={card} disabled={busy || uncertain} onEdit={editDetails} />
            ) : (
              <>
                <label className="pt-bbps-label">
                  <span>Registered mobile number</span>
                  <input className={field} inputMode="numeric" autoComplete="off" maxLength={10}
                    placeholder="10-digit mobile number" value={mobile} required disabled={busy || uncertain}
                    onChange={(e) => {
                      setMobile(e.target.value.replace(/\D/g, ""));
                      setResult(null);
                      setError(null);
                    }} />
                </label>
                <label className="pt-bbps-label">
                  <span>Last four credit card digits</span>
                  <input className={field} inputMode="numeric" autoComplete="off" maxLength={4}
                    placeholder="Last four digits" value={card} required disabled={busy || uncertain}
                    onChange={(e) => {
                      setCard(e.target.value.replace(/\D/g, ""));
                      setResult(null);
                      setError(null);
                    }} />
                </label>
              </>
            )}
            {result && <BbpsBillDetails bill={result.bill} />}
            {showFetch && (
              <>
                {result && expired && !["BBPS_ENQUIRY_EXPIRED", "BBPS_QUOTE_CHANGED"].includes(error?.code) && <BbpsNotice notice={{ code: "BBPS_ENQUIRY_EXPIRED", message: "Bill enquiry expired. Fetch the bill again to get a fresh quote." }} />}
                {result && !expired && (!result.paymentAvailable || !result.paymentLimits) && (
                  Number(result.bill.billAmount) === 0
                    ? <p className="pt-bbps-muted" role="status">No outstanding bill amount was returned.</p>
                    : <BbpsNotice notice={{ message: "Bill fetched. Payment is currently unavailable; no wallet balance has been debited." }} />
                )}
                {error && (!expired || error.stage === "fetch" || error.code !== "BBPS_INSUFFICIENT_WALLET") && <BbpsNotice notice={error} />}
                <button type="submit" className={button} disabled={!canFetch}>
                  {busy && !action ? "Fetching bill…" : cooldown ? "Please wait before fetching again" : result ? "Fetch bill again" : "Fetch bill"}
                </button>
              </>
            )}
            {result && (!expired || uncertain) && result.paymentAvailable && result.paymentLimits && (
              <div className="pt-bbps-payment">
                <label className="pt-bbps-label">
                  <span>Payment amount (₹)</span>
                  <input className={field} inputMode="decimal" placeholder="Enter amount" maxLength={8}
                    autoComplete="off" value={amount} disabled={busy || uncertain} aria-invalid={amountInvalid}
                    aria-describedby={amountInvalid ? "bbps-amount-range bbps-amount-error" : "bbps-amount-range"}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setPan("");
                      setResult(previous => ({ ...previous, quote: null, panRequired: false }));
                      setError(null);
                    }} />
                  <span className="pt-bbps-muted" id="bbps-amount-range">
                    {money.format(result.paymentLimits.minimum)} – {money.format(result.paymentLimits.maximum)}
                  </span>
                </label>
                {amountInvalid && <div id="bbps-amount-error"><BbpsNotice notice={{ message: "Enter an amount within the range shown, with up to two decimal places." }} /></div>}
                {!reviewed ? (
                  <>
                    {error && <BbpsNotice notice={error} />}
                    <button type="button" className={button} disabled={!canReview} onClick={reviewAmount}>
                      {action === "quote" ? "Calculating charges…" : "Review payment amount"}
                    </button>
                  </>
                ) : (
                  <>
                    <BbpsQuoteDetails quote={result.quote} />
                    {result.panRequired && !uncertain && (
                      <label className="pt-bbps-label">
                        <span>PAN (required for this payment amount)</span>
                        <input className={field} autoComplete="off" maxLength={10} value={pan} disabled={busy}
                          onChange={(e) => setPan(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
                      </label>
                    )}
                    {error && <BbpsNotice notice={error} />}
                    <button type="button" className={button}
                      disabled={busy || (!uncertain && result.panRequired && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan))}
                      onClick={pay}>
                      {action === "pay" ? "Checking payment…" : uncertain ? "Recover same payment" : "Confirm and pay " + money.format(result.quote.customerPayable)}
                    </button>
                  </>
                )}
              </div>
            )}
          </form>
        </motion.div>
      )}
    </section>
  );
}
