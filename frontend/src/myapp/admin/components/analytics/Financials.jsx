import { useId, useState } from "react";
import { Card, Stat, Bars, money, number } from "./Primitives.jsx";
import { simulateFee } from "./model.js";

function RateField({ label, value, onChange }) {
  const inputId = useId();
  const bps = Number(value);
  const valid = value !== "" && Number.isInteger(bps) && bps >= 0 && bps <= 10000;
  const sliderValue = valid ? bps : 0;

  return (
    <div className="ai-rate-field">
      <div className="ai-rate-heading">
        <label htmlFor={inputId}>{label} (bps)</label>
        <b>{valid ? (bps / 100).toFixed(2) + "%" : "—"}</b>
      </div>
      <input
        id={inputId} type="number" min="0" max="10000" step="1" value={value}
        onChange={e => onChange(e.target.value)}
      />
      <input
        type="range" min="0" max={Math.max(300, sliderValue)} step="1"
        value={sliderValue} aria-label={label + " slider"}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
}

function Simulator({ posted }) {
  const [volume, setVolume] = useState(null);
  const [charge, setCharge] = useState("100");
  const [cost, setCost] = useState("50");
  const raw = volume ?? (BigInt(posted) / 100n + "." + String(BigInt(posted) % 100n).padStart(2, "0"));
  const valid = /^\d{1,18}(\.\d{0,2})?$/.test(raw);
  const [rupee, decimal = ""] = raw.split(".");
  const inputPaise = valid ? (BigInt(rupee) * 100n + BigInt(decimal.padEnd(2, "0"))).toString() : "";
  const result = charge !== "" && cost !== "" ? simulateFee(inputPaise, Number(charge), Number(cost)) : null;

  return (
    <Card title="Scheme pricing simulator" detail="Explore how assumed rates affect estimated contribution. No live scheme is changed.">
      <div className="ai-simulate">
        <label>
          Principal volume (₹)
          <input type="text" inputMode="decimal" value={raw} onChange={e => setVolume(e.target.value)}/>
        </label>
        <button type="button" className="ai-button" onClick={() => setVolume(null)}>Use posted principal</button>
      </div>
      <div className="ai-simulate">
        <RateField label="Assumed customer charge" value={charge} onChange={setCharge}/>
        <RateField label="Assumed provider cost" value={cost} onChange={setCost}/>
      </div>
      <small className="ai-note">100 basis points (bps) = 1%. Both rates are assumptions, not configured scheme rates.</small>
      {result ? (
        <div className="ai-sim-results">
          <div><span>Estimated charge</span><strong>{money(result.charge)}</strong></div>
          <div><span>Estimated cost</span><strong>{money(result.cost)}</strong></div>
          <div className="ai-contribution" data-negative={result.difference < 0n}>
            <span>Estimated contribution</span><strong>{money(result.difference)}</strong>
          </div>
        </div>
      ) : (
        <p role="status">Enter a valid amount and whole basis points from 0 to 10,000.</p>
      )}
      <small className="ai-note">Percentage-only estimate, not actual profit. Taxes, cashback, fixed fees, tiered pricing and other expenses are not included.</small>
    </Card>
  );
}

export function Financials({data}) {
  return <>
    <div className="ai-stats"><Stat accent title="Posted MAIN credits" value={data.postedPrincipalPaise} currency detail="Add Money settlement credits · selected posting period"/><Stat title="Awaiting release" value={data.awaitingPrincipalPaise} currency detail={number(data.awaitingCount)+" confirmed T+1 attempts · live backlog"}/><Stat title="Aged 24h or more" value={data.aged24hPrincipalPaise} currency detail="Elapsed age, not a contractual SLA breach"/><Stat title="Needs classification" value={data.unclassifiedCount} detail={number(data.reconciliationCount)+" flagged separately · live backlog"}/></div>
    <div className="ai-grid"><Card title="Settlement ageing" detail="Live successful T+1 attempts awaiting original MAIN credit"><Bars rows={data.buckets} valueKey="amountPaise" currency/><small className="ai-note">Excludes flagged or inconsistent records. Selected dates do not filter the live backlog.</small></Card><Simulator posted={data.postedPrincipalPaise}/></div>
  </>;
}
