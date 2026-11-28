import { useState } from "react";

const control = "admin-glass-control rounded-xl border px-3 py-2";
const emptySlab = () => ({ upTo: "", type: "flat", value: "" });

function RateValue({ label, type, value, onChange }) {
  return <label className="grid gap-1">
    <span>{label} {type === "percentage" ? "(%)" : "(₹)"}</span>
    <input className={control} inputMode="decimal" required value={value}
      onChange={(event) => onChange(event.target.value)} />
  </label>;
}

function RuleFields({ label, rule, onChange }) {
  const updateSlab = (index, fields) => onChange({
    ...rule, slabs: rule.slabs.map((slab, slot) => slot === index ? { ...slab, ...fields } : slab),
  });
  return <fieldset className="admin-glass-workview-toolbar grid min-w-0 gap-3 rounded-xl border p-3">
    <legend className="px-1 font-semibold">{label}</legend>
    <label className="grid gap-1">Rate type
      <select className={control} required value={rule.type}
        onChange={(event) => {
          const type = event.target.value;
          onChange(type === "slab" ? { type, slabs: [emptySlab(), emptySlab()] } :
            type === "disabled" ? { type } : { type, value: "" });
        }}>
        <option value="">Select rate type</option><option value="disabled">Disabled</option>
        <option value="flat">Flat</option><option value="percentage">Percentage</option><option value="slab">Slabs</option>
      </select>
    </label>
    {(rule.type === "flat" || rule.type === "percentage") &&
      <RateValue label={label} type={rule.type} value={rule.value} onChange={(value) => onChange({ ...rule, value })} />}
    {rule.type === "slab" && <>
      <p className="text-xs">Each rate applies to the full amount in its range. Limits are inclusive and the last range is open-ended.</p>
      {rule.slabs.map((slab, index) => {
        const last = index === rule.slabs.length - 1;
        return <div key={index} className="grid gap-2 rounded-lg border p-2">
          <div className="flex items-center justify-between gap-2">
            <strong>Slab {index + 1}</strong>
            {rule.slabs.length > 2 && <button type="button" className="gw-chip"
              onClick={() => onChange({ ...rule, slabs: rule.slabs.filter((_, slot) => slot !== index) })}>Remove slab {index + 1}</button>}
          </div>
          {last ? <p className="text-xs">No upper limit</p> : <label className="grid gap-1">Up to (₹)
            <input className={control} inputMode="decimal" required value={slab.upTo ?? ""}
              onChange={(event) => updateSlab(index, { upTo: event.target.value })} />
          </label>}
          <label className="grid gap-1">Slab rate type
            <select className={control} value={slab.type} onChange={(event) => updateSlab(index, { type: event.target.value, value: "" })}>
              <option value="flat">Flat</option><option value="percentage">Percentage</option>
            </select>
          </label>
          <RateValue label={`Slab ${index + 1} ${label.toLowerCase()}`} type={slab.type} value={slab.value}
            onChange={(value) => updateSlab(index, { value })} />
        </div>;
      })}
      <button type="button" className="gw-chip justify-self-start" disabled={rule.slabs.length >= 20}
        onClick={() => onChange({ ...rule, slabs: [...rule.slabs.slice(0, -1), emptySlab(), rule.slabs.at(-1)] })}>Add slab</button>
    </>}
    {["flat", "percentage", "slab"].includes(rule.type) && <div className="grid gap-2 sm:grid-cols-2">
      {["minimum", "maximum"].map((field) => <label className="grid gap-1 capitalize" key={field}>
        {field} (₹)
        <input className={control} inputMode="decimal" value={rule[field] ?? ""}
          onChange={(event) => onChange({ ...rule, [field]: event.target.value })} />
      </label>)}
    </div>}
  </fieldset>;
}

function formatRate({ type, value }) {
  return type === "flat" ? `₹${value}` : `${value}%`;
}

function RuleSummary({ label, rule }) {
  return <div>
    <h4 className="font-semibold">{label}</h4>
    {!rule ? <p>Not configured</p> : rule.type === "disabled" ? <p>Disabled</p> :
      rule.type === "slab" ? <ol className="list-inside list-decimal">
        {rule.slabs.map((slab) => <li key={slab.upTo ?? "last"}>
          {slab.upTo === null ? "Above the last limit" : `Up to ₹${slab.upTo}`} · {formatRate(slab)}
        </li>)}
      </ol> : <p>{formatRate(rule)}</p>}
    {rule?.minimum !== undefined && <p>Minimum ₹{rule.minimum}</p>}
    {rule?.maximum !== undefined && <p>Maximum ₹{rule.maximum}</p>}
  </div>;
}

function payload(rule) {
  const { minimum, maximum, ...fields } = rule;
  return {
    ...fields,
    ...(minimum ? { minimum } : {}),
    ...(maximum ? { maximum } : {}),
    ...(rule.type === "slab" ? {
      slabs: rule.slabs.map((slab, index) => ({ ...slab, upTo: index === rule.slabs.length - 1 ? null : slab.upTo })),
    } : {}),
  };
}

export default function SchemePricingEditor({ operator, editable, busy, onSave }) {
  const [charge, setCharge] = useState(operator.pricing?.charge ?? { type: "" });
  const [cashback, setCashback] = useState(operator.pricing?.cashback ?? { type: "" });
  return <section className="gw-panel min-w-0 space-y-3">
    <h3 className="text-base font-semibold">{operator.name} pricing</h3>
    {!editable ? <div className="grid gap-3 sm:grid-cols-2">
      <RuleSummary label="Charge" rule={operator.pricing?.charge} />
      <RuleSummary label="Cashback" rule={operator.pricing?.cashback} />
    </div> : <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      onSave({ charge: payload(charge), cashback: payload(cashback) });
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 md:grid-cols-2">
        <RuleFields label="Charge" rule={charge} onChange={setCharge} />
        <RuleFields label="Cashback" rule={cashback} onChange={setCashback} />
      </fieldset>
      <button className="gw-chip justify-self-start" type="submit" disabled={busy}>Save pricing</button>
    </form>}
  </section>;
}
