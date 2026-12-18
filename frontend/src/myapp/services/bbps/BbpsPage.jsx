import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { CreditCard, Search } from "lucide-react";
import api from "../../../api/axios";
import { getSessionRevision } from "../../../api/sessionState.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(null);

  useEffect(() => {
    setSelected(null);
    setMobile("");
    setCard("");
    setResult(null);
    setError("");
    setBusy(false);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [user?.id, sessionTag, approved]);

  const operators = catalogue.data ?? [];
  const visible = operators.filter((operator) =>
    operator.operator_name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const canFetch =
    approved &&
    !catalogue.failed &&
    selected &&
    operators.some((operator) => operator.opcode === selected.opcode) &&
    /^\d{10}$/.test(mobile) &&
    /^\d{4}$/.test(card) &&
    !busy;

  async function fetchBill(event) {
    event.preventDefault();
    if (!canFetch || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    setBusy(true);
    setResult(null);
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
      if (!controller.signal.aborted && revision === getSessionRevision())
        setResult(response.data.data);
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

  function choose(operator) {
    setSelected(operator);
    setMobile("");
    setCard("");
    setResult(null);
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
      ) : catalogue.loading ? (
        <p className="ptg-panel" role="status">
          Loading credit card issuers…
        </p>
      ) : catalogue.failed ? (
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
              disabled={busy}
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
                disabled={busy}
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
                disabled={busy}
                onChange={(e) => {
                  setCard(e.target.value.replace(/\D/g, ""));
                  setResult(null);
                  setError("");
                }}
              />
            </label>
            <button className={button + " w-full"} disabled={!canFetch}>
              {busy ? "Fetching bill…" : "Fetch bill"}
            </button>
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
                  ...(result.quote
                    ? [
                        [
                          "Service charge",
                          money.format(result.quote.serviceCharge),
                        ],
                        [
                          "Total payable",
                          money.format(result.quote.customerPayable),
                        ],
                        [
                          "Coins on successful payment",
                          result.quote.coinsEarned,
                        ],
                      ]
                    : []),
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3">
                    <dt className="opacity-80">{label}</dt>
                    <dd className="text-right font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              <p role="status">
                {result.quote
                  ? "Bill fetched. Payment is not enabled yet; no wallet balance has been debited."
                  : "No outstanding bill amount was returned."}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
