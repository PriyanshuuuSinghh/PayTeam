import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { CreditCard, Search } from "lucide-react";
import api from "../../../api/axios";
import { getSessionRevision } from "../../../api/sessionState.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { createBbpsAttempt, definiteBbpsRejection, validBbpsReceipt, canReviewBbpsAmount, normalizeBbpsAmount } from "./bbpsPaymentView.js";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";

const field =
  "w-full rounded-xl border border-current/20 bg-[var(--payteam-field)] px-3 py-2.5";
const button =
  "rounded-xl bg-[var(--payteam-action)] px-4 py-2.5 font-semibold text-white disabled:opacity-60";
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
      className="h-10 w-10 object-contain rounded-lg bg-white"
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  ) : (
    <CreditCard
      className="h-10 w-10 p-2 rounded-lg border border-current/15"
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
  const kyc = useOutletContext();
  const approved = !kyc?.failed && kyc?.data?.view === "approved";
  const catalogue = useReadApi({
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(null);
  const attempt = useRef(null);
  const [uncertain, setUncertain] = useState(false);
  const [pan, setPan] = useState("");
  const [receipt, setReceipt] = useState(null);
  const [action, setAction] = useState(null);

  useEffect(() => {
    setSelected(null);
    setMobile("");
    setCard("");
    setResult(null);
    setAmount("");
    setError("");
    setBusy(false);
    setPan("");
    setReceipt(null);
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
    !catalogue.failed &&
    selected &&
    operators.some((operator) => operator.opcode === selected.opcode) &&
    /^\d{10}$/.test(mobile) &&
    /^\d{4}$/.test(card) &&
    !busy && !uncertain && !receipt;

  async function fetchBill(event) {
    event.preventDefault();
    if (!canFetch || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    setBusy(true);
    setCooldown(true);
    setPan("");
    setError("");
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
        setError(safeError(error));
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
    setError("");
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
        setError(definiteBbpsRejection(code) || safeError(error));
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
    if (!approved || request.current || receipt || (expired && !attempt.current)) return;
    const recovering = Boolean(attempt.current);
    if (!recovering) {
      const next = createBbpsAttempt({
        result, amount, opcode: selected?.opcode, mobile, card, pan,
        key: globalThis.crypto?.randomUUID?.(),
      });
      if (!next) {
        setError("Payment details are unavailable or expired. Fetch the bill again.");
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
    setError("");
    try {
      const { key, body } = attempt.current;
      const response = await api.post("/bbps/bill-pay", body, {
        headers: { "Idempotency-Key": key },
        signal: controller.signal, timeout: 70000,
      });
      if (!current()) return;
      const order = response.data.data;
      if (!validBbpsReceipt(order, null, result.quote)) throw new Error("Unrecognized receipt");
      setReceipt(order);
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
        setError(rejection);
      } else {
        setUncertain(true);
        setError("Payment outcome is not confirmed. Check transaction history or recover the same payment. Do not start another payment for this bill.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        setAction(null);
      }
    }
  }

  async function refreshReceipt() {
    if (!approved || request.current || !["PENDING", "FAILED"].includes(receipt?.status)) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    setBusy(true);
    setAction("status");
    setError("");
    try {
      const response = await api.post(
        "/bbps/orders/" + encodeURIComponent(receipt.orderId) + "/status", {},
        { signal: controller.signal, timeout: 70000 },
      );
      if (controller.signal.aborted || revision !== getSessionRevision()) return;
      if (!validBbpsReceipt(response.data.data, receipt.orderId, receipt)) throw new Error("Unrecognized receipt");
      setReceipt(response.data.data);
    } catch {
      if (!controller.signal.aborted && revision === getSessionRevision())
        setError("Status could not be refreshed. The last confirmed status is shown.");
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
    setReceipt(null);
    setPan("");
    setSelected(operator);
    setMobile("");
    setCard("");
    setResult(null);
    setAmount("");
    setError("");
  }

  return (
    <section className="max-w-5xl mx-auto space-y-4">
      <header className="flex flex-wrap items-center gap-3">
        <SeamlessBack to="/user/dashboard" label="Back to dashboard" />
        <div className="flex-1">
          <h1 className="text-2xl font-semibold">BBPS</h1>
          <p className="opacity-75">Credit card bill payment</p>
        </div>
        <Link className="ptg-pill" to="/user/reports/bbps">
          Transaction history
        </Link>
      </header>
      {!approved ? (
        <div className="ptg-panel space-y-3">
          <p>
            {kyc?.loading
              ? "Checking KYC status…"
              : "BBPS requires approved KYC."}
          </p>
          {!kyc?.loading && (
            <Link to="/kyc" className="ptg-pill">
              View KYC
            </Link>
          )}
        </div>
      ) : receipt ? (
        <div className="ptg-panel space-y-4 max-w-2xl mx-auto">
          <h2 className="text-lg font-semibold">
            {receipt.status === "SUCCESS" ? "Payment successful" : receipt.status === "FAILED" ? "Payment failed" : receipt.status === "REFUNDED" ? "Payment refunded" : "Payment pending"}
          </h2>
          <p role="status">
            {receipt.status === "SUCCESS"
              ? "Your credit card bill payment has been confirmed."
              : receipt.status === "FAILED"
                ? "Inspay confirmed the payment failed. Your full original debit is awaiting admin refund."
                : receipt.status === "REFUNDED"
                  ? "Your full original debit has been refunded to your main wallet."
                  : "Your wallet debit is recorded. The bill payment is awaiting provider confirmation. Do not pay this bill again while it is pending."}
          </p>
          <dl className="space-y-2">
            {[
              ["PayTeam reference", receipt.orderId],
              ["Payment amount", money.format(receipt.billAmount)],
              ["Service charge", money.format(receipt.serviceCharge)],
              [receipt.status === "REFUNDED" ? "Main wallet refunded" : "Main wallet debited", money.format(receipt.customerPayable)],
              ...(receipt.bankReference ? [["Bank reference", receipt.bankReference]] : []),
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="opacity-80">{label}</dt>
                <dd className="text-right font-medium break-all">{value}</dd>
              </div>
            ))}
          </dl>
          {error && <p role="alert">{error}</p>}
          <div className="flex flex-wrap gap-3">
            {["PENDING", "FAILED"].includes(receipt.status) ? (
              <button className={button} disabled={busy} onClick={refreshReceipt}>
                {action === "status" ? "Checking status…" : "Check payment status"}
              </button>
            ) : (
              <button className={button} onClick={() => choose(null)}>Make another payment</button>
            )}
            <Link className="ptg-pill" to="/user/reports/bbps">Transaction history</Link>
          </div>
        </div>
      ) : catalogue.loading && !uncertain ? (
        <p className="ptg-panel" role="status">
          Loading credit card issuers…
        </p>
      ) : catalogue.failed && !uncertain ? (
        <div className="ptg-panel space-y-3" role="alert">
          <p>{safeError(catalogue.error)}</p>
          <button
            className="ptg-pill"
            onClick={() => catalogue.refresh()}
            disabled={catalogue.fetching}
          >
            Try again
          </button>
        </div>
      ) : !selected ? (
        <div className="ptg-panel space-y-4">
          <h2 className="text-lg font-semibold">
            Select your credit card issuer
          </h2>
          <label className="flex items-center gap-2">
            <Search aria-hidden="true" size={18} />
            <input
              className={field}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search banks"
              aria-label="Search credit card issuers"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {visible.map((operator) => (
              <button
                type="button"
                key={operator.opcode}
                onClick={() => choose(operator)}
                className="flex items-center gap-3 text-left rounded-xl border border-current/15 p-3 hover:border-[var(--payteam-focus)]"
              >
                <Logo operator={operator} />
                <span className="font-medium">{operator.operator_name}</span>
              </button>
            ))}
          </div>
          {!visible.length && (
            <p role="status">No credit card issuers match your search.</p>
          )}
        </div>
      ) : (
        <div className="ptg-panel space-y-5 max-w-2xl mx-auto">
          <div className="flex items-center gap-3">
            <Logo key={selected.opcode} operator={selected} />
            <h2 className="font-semibold flex-1">{selected.operator_name}</h2>
            <button
              type="button"
              className="ptg-pill"
              disabled={busy || uncertain}
              onClick={() => choose(null)}
            >
              Change
            </button>
          </div>
          <form className="space-y-4" onSubmit={fetchBill}>
            <label className="block space-y-1">
              <span>Registered mobile number</span>
              <input
                className={field}
                inputMode="numeric"
                autoComplete="off"
                maxLength={10}
                placeholder="10-digit mobile number"
                value={mobile}
                required
                disabled={busy || uncertain}
                onChange={(e) => {
                  setMobile(e.target.value.replace(/\D/g, ""));
                  setResult(null);
                  setError("");
                }}
              />
            </label>
            <label className="block space-y-1">
              <span>Last four credit card digits</span>
              <input
                className={field}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                placeholder="Last four digits"
                value={card}
                required
                disabled={busy || uncertain}
                onChange={(e) => {
                  setCard(e.target.value.replace(/\D/g, ""));
                  setResult(null);
                  setError("");
                }}
              />
            </label>
            {showFetch && (
              <button type="submit" className={button + " w-full"} disabled={!canFetch}>
                {busy && !action ? "Fetching bill…" : cooldown ? "Please wait before fetching again" : "Fetch bill"}
              </button>
            )}
          </form>
          {error && <p role="alert">{error}</p>}
          {result && (
            <div className="space-y-3 border-t border-current/15 pt-4">
              <h3 className="font-semibold">Bill details</h3>
              <dl className="space-y-2">
                {[
                  ["Cardholder", result.bill.customerName],
                  ["Bill date", result.bill.billDate],
                  ["Due date", result.bill.billDueDate],
                  ["Total bill", money.format(result.bill.billAmount)],
                  ["Minimum due", money.format(result.bill.minimumDue)],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3">
                    <dt className="opacity-80">{label}</dt>
                    <dd className="text-right font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              {expired && !uncertain ? (
                !error && <p role="status">Fetch the bill again to get a fresh quote.</p>
              ) : !result.paymentAvailable || !result.paymentLimits ? (
                <p role="status">
                  {Number(result.bill.billAmount) === 0
                    ? "No outstanding bill amount was returned."
                    : "Bill fetched. Payment is currently unavailable; no wallet balance has been debited."}
                </p>
              ) : (
                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span>Payment amount (₹)</span>
                    <input
                      className={field}
                      inputMode="decimal"
                      placeholder="Enter amount"
                      maxLength={8}
                      autoComplete="off"
                      value={amount}
                      disabled={busy || uncertain}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        setPan("");
                        setResult(previous => ({ ...previous, quote: null, panRequired: false }));
                        setError("");
                      }}
                    />
                    <span className="text-sm opacity-75">
                      {money.format(result.paymentLimits.minimum)} – {money.format(result.paymentLimits.maximum)}
                    </span>
                  </label>
                  {amount && !canReviewBbpsAmount(amount, result.paymentLimits) && (
                    <p role="alert">Enter an amount within the range shown, with up to two decimal places.</p>
                  )}
                  {!reviewed ? (
                    <button type="button" className={button + " w-full"}
                      disabled={!canReview} onClick={reviewAmount}>
                      {action === "quote" ? "Calculating charges…" : "Review payment amount"}
                    </button>
                  ) : (
                    <>
                      <dl className="space-y-2">
                        {[
                          ["Service charge", money.format(result.quote.serviceCharge)],
                          ["Total payable", money.format(result.quote.customerPayable)],
                          ["Coins on successful payment", result.quote.coinsEarned.replace(/\.?0+$/, "") || "0"],
                        ].map(([label, value]) => (
                          <div key={label} className="flex justify-between gap-3">
                            <dt className="opacity-80">{label}</dt>
                            <dd className="text-right font-medium">{value}</dd>
                          </div>
                        ))}
                      </dl>
                        {result.panRequired && !uncertain && (
                          <label className="block space-y-1">
                            <span>PAN (required for this payment amount)</span>
                            <input
                              className={field}
                              autoComplete="off"
                              maxLength={10}
                              value={pan}
                              disabled={busy}
                              onChange={(e) => setPan(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                            />
                          </label>
                        )}
                        <button
                          type="button"
                          className={button + " w-full"}
                          disabled={busy || (!uncertain && result.panRequired && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan))}
                          onClick={pay}
                        >
                          {action === "pay" ? "Checking payment…" : uncertain ? "Recover same payment" : "Confirm and pay " + money.format(result.quote.customerPayable)}
                        </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
