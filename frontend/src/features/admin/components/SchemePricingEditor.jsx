import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

const emptySlab = () => ({ upTo: "", type: "flat", value: "" });
const initialRule = (rule, cashback = false) => rule ?? { type: cashback ? "disabled" : "" };

function Field({ label, children, className = "" }) {
  return <label className={`scheme-field ${className}`}>{label}{children}</label>;
}

function RateValue({ type, value, onChange }) {
  return <Field label={type === "percentage" ? "Percentage value (%)" : "Fixed amount (₹)"}>
    <input inputMode="decimal" required value={value ?? ""} onChange={(event) => onChange(event.target.value)} />
  </Field>;
}

function validateRule(rule, label) {
  if (!rule.type) return `Select a ${label.toLowerCase()} type.`;
  if (rule.minimum && rule.maximum && Number(rule.minimum) > Number(rule.maximum)) return `${label} minimum cannot exceed its maximum.`;
  if (rule.type !== "slab") return null;
  let previous = 0;
  for (let index = 0; index < rule.slabs.length - 1; index += 1) {
    const current = Number(rule.slabs[index].upTo);
    if (!Number.isFinite(current) || current <= previous) return `${label} slab limits must be positive and increasing without overlap.`;
    previous = current;
  }
  return null;
}

function RuleFields({ title, description, rule, onChange, cashback }) {
  function updateSlab(index, fields) {
    onChange({ ...rule, slabs: rule.slabs.map((slab, slot) => slot === index ? { ...slab, ...fields } : slab) });
  }
  return <fieldset className="scheme-manager__surface scheme-rule space-y-4">
    <legend className="px-1 text-lg font-semibold">{title}</legend>
    <p className="scheme-manager__muted text-sm">{description}</p>
    <Field label={`${title} type`}><select required value={rule.type} onChange={(event) => {
      const type = event.target.value;
      onChange(type === "slab" ? { type, slabs: [emptySlab(), emptySlab()] } : type === "disabled" ? { type } : { type, value: "" });
    }}>
      <option value="">Select type</option>
      {cashback && <option value="disabled">No cashback</option>}
      {!cashback && <option value="disabled">No service charge</option>}
      <option value="flat">Flat amount</option><option value="percentage">Percentage</option><option value="slab">Slab based</option>
    </select></Field>
    {["flat", "percentage"].includes(rule.type) && <RateValue type={rule.type} value={rule.value} onChange={(value) => onChange({ ...rule, value })} />}
    {rule.type === "slab" && <div className="space-y-3">
      <p className="scheme-manager__muted text-xs">Ranges are consecutive and inclusive. The final slab has no upper limit.</p>
      {rule.slabs.map((slab, index) => <div className="scheme-slab" key={index}>
        <Field label={`Slab ${index + 1} upper limit (₹)`}>{index === rule.slabs.length - 1 ?
          <input value="No upper limit" disabled /> : <input inputMode="decimal" required value={slab.upTo ?? ""} onChange={(event) => updateSlab(index, { upTo: event.target.value })} />}</Field>
        <Field label="Charge type"><select value={slab.type} onChange={(event) => updateSlab(index, { type: event.target.value, value: "" })}>
          <option value="flat">Flat amount</option><option value="percentage">Percentage</option></select></Field>
        <RateValue type={slab.type} value={slab.value} onChange={(value) => updateSlab(index, { value })} />
        <button type="button" className="scheme-button scheme-button--secondary" aria-label={`Remove slab ${index + 1}`}
          disabled={rule.slabs.length <= 2} onClick={() => onChange({ ...rule, slabs: rule.slabs.filter((_, slot) => slot !== index) })}><Trash2 size={15} /></button>
      </div>)}
      <button type="button" className="scheme-button scheme-button--secondary" disabled={rule.slabs.length >= 20}
        onClick={() => onChange({ ...rule, slabs: [...rule.slabs.slice(0, -1), emptySlab(), rule.slabs.at(-1)] })}><Plus size={15} /> Add slab</button>
    </div>}
    {["flat", "percentage", "slab"].includes(rule.type) && <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Minimum limit (₹)"><input inputMode="decimal" value={rule.minimum ?? ""} onChange={(event) => onChange({ ...rule, minimum: event.target.value })} /></Field>
      <Field label="Maximum limit (₹)"><input inputMode="decimal" value={rule.maximum ?? ""} onChange={(event) => onChange({ ...rule, maximum: event.target.value })} /></Field>
    </div>}
  </fieldset>;
}

function payload(rule) {
  const { minimum, maximum, ...fields } = rule;
  return { ...fields, ...(minimum !== "" && minimum !== undefined ? { minimum } : {}), ...(maximum !== "" && maximum !== undefined ? { maximum } : {}),
    ...(rule.type === "slab" ? { slabs: rule.slabs.map((slab, index) => ({ ...slab, upTo: index === rule.slabs.length - 1 ? null : slab.upTo })) } : {}) };
}

function Summary({ label, rule }) {
  const text = !rule ? "Not configured" : rule.type === "disabled" ? "None" : rule.type === "slab" ? `${rule.slabs.length} pricing slabs` : rule.type === "flat" ? `₹${rule.value}` : `${rule.value}%`;
  return <div><dt>{label}</dt><dd>{text}</dd></div>;
}

export default function SchemePricingEditor({ operator, editable, busy, onSave, onDirtyChange }) {
  const starting = useMemo(() => ({ charge: initialRule(operator.pricing?.charge), cashback: initialRule(operator.pricing?.cashback, true) }), [operator]);
  const [charge, setCharge] = useState(starting.charge); const [cashback, setCashback] = useState(starting.cashback); const [baseline, setBaseline] = useState(JSON.stringify(starting)); const [validation, setValidation] = useState("");
  const dirty = JSON.stringify({ charge, cashback }) !== baseline;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  if (!editable) return <section className="scheme-manager__surface p-5 space-y-4"><div><h2 className="text-lg font-semibold">Current published configuration</h2>
    <p className="scheme-manager__muted text-sm">Published pricing is immutable. Use Edit Pricing from the operator page to create a draft.</p></div>
    <dl className="scheme-summary-grid"><Summary label="Service charge" rule={operator.pricing?.charge} /><Summary label="Cashback" rule={operator.pricing?.cashback} /></dl></section>;

  async function submit(event) {
    event.preventDefault();
    const message = validateRule(charge, "Service charge") || validateRule(cashback, "Cashback");
    if (message) { setValidation(message); return; }
    setValidation("");
    if (await onSave({ charge: payload(charge), cashback: payload(cashback) })) setBaseline(JSON.stringify({ charge, cashback }));
  }

  return <form className="space-y-4" onSubmit={submit}>
    <RuleFields title="Service Charges" description="Configure what the customer pays in addition to the transaction amount." rule={charge} onChange={setCharge} />
    <RuleFields title="Cashback" description="Cashback is earned separately and is never deducted from the customer payable amount." rule={cashback} onChange={setCashback} cashback />
    {validation && <div className="scheme-feedback scheme-feedback--error" role="alert">{validation}</div>}
    <div className="scheme-manager__surface flex flex-wrap items-center justify-between gap-3 p-4">
      <span className="scheme-manager__muted text-sm">{dirty ? "You have unsaved changes." : "Draft is up to date."}</span>
      <button className="scheme-button scheme-button--primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save Configuration"}</button>
    </div>
  </form>;
}
