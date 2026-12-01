import { useState } from "react";
import { schemeManagerError, writeSchemeManager } from "../services/schemeManagerApi";

function inr(paise) {
  const digits = String(paise).padStart(3, "0");
  return `₹${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export default function SchemePricingSimulator({ serviceId, operators }) {
  const [operatorId, setOperatorId] = useState(operators[0]?.id ?? "");
  const [customerId, setCustomerId] = useState(""); const [amount, setAmount] = useState("");
  const [result, setResult] = useState(null); const [error, setError] = useState(null); const [busy, setBusy] = useState(false);
  async function simulate(event) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setResult(null); setError(null);
    try { setResult(await writeSchemeManager("POST", "/pricing/preview", { customerId, serviceId, operatorId, amount })); }
    catch (failure) { setError(schemeManagerError(failure)); } finally { setBusy(false); }
  }
  return <section className="scheme-manager__surface min-w-0 space-y-4 p-5">
    <div><h2 className="text-lg font-semibold">Pricing Simulator</h2><p className="scheme-manager__muted text-sm">Uses the backend pricing engine and the customer’s effective published scheme.</p></div>
    <form className="grid gap-3" onSubmit={simulate}>
      <label className="scheme-field">Customer ID<input inputMode="numeric" required pattern="[1-9][0-9]{0,19}" value={customerId} disabled={busy}
        onChange={(event) => { setCustomerId(event.target.value); setResult(null); setError(null); }} /></label>
      <label className="scheme-field">Operator<select value={operatorId} disabled={busy} onChange={event => {
        setOperatorId(event.target.value); setResult(null); setError(null);
      }}>{operators.map(operator => <option key={operator.id} value={operator.id}>{operator.name}</option>)}</select></label>
      <label className="scheme-field">Transaction amount (₹)<input inputMode="decimal" required value={amount} disabled={busy}
        onChange={(event) => { setAmount(event.target.value); setResult(null); setError(null); }} /></label>
      <button className="scheme-button scheme-button--secondary" type="submit" disabled={busy}>{busy ? "Calculating…" : "Calculate Pricing"}</button>
    </form>
    {error && <div className="scheme-feedback scheme-feedback--error" role="alert">{error}</div>}
    {result && <div role="status" className="space-y-2"><p className="scheme-manager__muted text-xs">{result.scheme.name} · Version {result.version.number}{result.source === "default" ? " · Default fallback" : ""}</p>
      <dl className="scheme-summary-grid"><div><dt>Transaction amount</dt><dd>{inr(result.amountPaise)}</dd></div><div><dt>Service charge</dt><dd>{inr(result.chargePaise)}</dd></div>
        <div><dt>Commission (separate)</dt><dd>{inr(result.commissionPaise)}</dd></div>
        <div><dt>Instant charge (separate)</dt><dd>{inr(result.instantChargePaise)}</dd></div>
        <div><dt>Total payable</dt><dd>{inr(result.payablePaise)}</dd></div><div><dt>Coins earned</dt><dd>{result.coinsEarned ?? "0.000000"}</dd></div></dl>
      <p className="scheme-manager__muted text-xs">Commission and instant charge are calculated separately; neither changes total payable in this preview.</p>
      {result.cashbackPaise !== "0" && <p className="text-sm">Historical cashback: {inr(result.cashbackPaise)}</p>}</div>}
  </section>;
}
