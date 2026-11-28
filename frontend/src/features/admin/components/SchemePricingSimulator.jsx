import { useState } from "react";
import { schemeManagerError, writeSchemeManager } from "../services/schemeManagerApi";

const control = "admin-glass-control rounded-xl border px-3 py-2";

function inr(paise) {
  const digits = paise.padStart(3, "0");
  return `₹${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export default function SchemePricingSimulator({ serviceId, operatorId }) {
  const [customerId, setCustomerId] = useState("");
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function simulate(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(await writeSchemeManager("POST", "/pricing/preview", { customerId, serviceId, operatorId, amount }));
    } catch (failure) {
      setError(schemeManagerError(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section className="gw-panel min-w-0 space-y-3">
    <h3 className="text-base font-semibold">Pricing simulator</h3>
    <p className="text-sm">Uses the customer’s effective published scheme for this service and operator.</p>
    <form className="flex flex-wrap items-end gap-3" onSubmit={simulate}>
      <label className="grid gap-1">Customer ID
        <input className={control} inputMode="numeric" required pattern="[1-9][0-9]{0,19}" value={customerId}
          disabled={busy} onChange={(event) => { setCustomerId(event.target.value); setResult(null); setError(null); }} />
      </label>
      <label className="grid gap-1">Amount (₹)
        <input className={control} inputMode="decimal" required value={amount}
          disabled={busy} onChange={(event) => { setAmount(event.target.value); setResult(null); setError(null); }} />
      </label>
      <button className="gw-chip" type="submit" disabled={busy}>{busy ? "Simulating…" : "Simulate pricing"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status" className="space-y-2">
      <p>{result.scheme.name} · Version {result.version.number}{result.source === "default" ? " · Default fallback" : ""}</p>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div><dt>Amount</dt><dd>{inr(result.amountPaise)}</dd></div>
        <div><dt>Charge</dt><dd>{inr(result.chargePaise)}</dd></div>
        <div><dt>Cashback</dt><dd>{inr(result.cashbackPaise)}</dd></div>
        <div><dt>Payable</dt><dd className="font-semibold">{inr(result.payablePaise)}</dd></div>
      </dl>
    </div>}
  </section>;
}
