import { useId, useState } from "react";
import DmtBankSelector from "./DmtBankSelector";
import { dmtBankFieldErrors } from "./dmtJourney";

export default function DmtBankForm({ onSave, onBack, field, primary, busy, error, headingRef }) {
  const id = useId();
  const [bank, setBank] = useState(null);
  const [holder, setHolder] = useState("");
  const [account, setAccount] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [touched, setTouched] = useState({});
  const details = { bankId: bank?.id, accountHolderName: holder.normalize("NFKC").trim(),
    accountNumber: account.trim(), accountNumberConfirmation: confirmation.trim() };
  const errors = dmtBankFieldErrors(details);
  const [blockedField, blocker] = Object.entries(errors)[0] ?? [];
  const showError = name => Boolean(errors[name] && (touched[name] || (name === "accountNumberConfirmation" && confirmation)));
  const inlineBlocker = blockedField && showError(blockedField);
  const inputs = [
    { name: "accountHolderName", label: "Account holder name", value: holder, change: setHolder, maxLength: 120 },
    { name: "accountNumber", label: "Account number", value: account, change: setAccount, maxLength: 18 },
    { name: "accountNumberConfirmation", label: "Confirm account number", value: confirmation, change: setConfirmation, maxLength: 18 },
  ];

  return <section className="ptg-panel space-y-4" aria-labelledby={`${id}-title`}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="text-xl font-semibold">Add a bank account</h2>
        <p className="text-sm text-[var(--payteam-muted)]">Choose the bank, then enter the recipient’s account details.</p>
      </div>
      <button className="ptg-pill" type="button" disabled={busy} onClick={onBack}>Back to saved banks</button>
    </header>
    <DmtBankSelector selected={bank} onSelect={setBank} field={field} disabled={busy} />
    <form className="space-y-4 border-t border-current/15 pt-4" aria-busy={busy} onSubmit={event => {
      event.preventDefault();
      if (!blocker && !busy) onSave(details);
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {inputs.map(({ name, label, value, change, maxLength }, index) => {
          const invalid = showError(name);
          const help = index === 0 ? `${id}-holder-help` : undefined;
          return <div key={name} className={index === 0 ? "sm:col-span-2" : ""}>
            <label className="block text-sm font-semibold" htmlFor={`${id}-${name}`}>{label}</label>
            <input id={`${id}-${name}`} name={name} className={field} value={value} maxLength={maxLength}
              type={index === 0 ? "text" : "password"} inputMode={index === 0 ? undefined : "numeric"}
              autoComplete="off" disabled={busy} required aria-invalid={invalid || undefined}
              aria-describedby={[help, invalid ? `${id}-${name}-error` : undefined].filter(Boolean).join(" ") || undefined}
              onChange={event => change(event.target.value)} onBlur={() => setTouched(previous => ({ ...previous, [name]: true }))} />
            {index === 0 && <p id={help} className="text-sm text-[var(--payteam-muted)]">
              The entered name is provisional. Accepting the provider’s verified name replaces it.
            </p>}
            {invalid && <p id={`${id}-${name}-error`} className="mt-1 text-sm text-[var(--payteam-error)]" aria-live="polite">{errors[name]}</p>}
          </div>;
        })}
      </div>
      {error && <p role="alert" className="text-sm font-medium text-[var(--payteam-error)]">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={primary} disabled={busy || Boolean(blocker)}
          aria-describedby={blocker ? (inlineBlocker ? `${id}-${blockedField}-error` : `${id}-blocker`) : undefined}>
          {busy ? "Saving bank…" : "Save bank and continue"}
        </button>
        {blocker && !inlineBlocker && <p id={`${id}-blocker`} className="text-sm text-[var(--payteam-muted)]">{blocker}</p>}
      </div>
    </form>
  </section>;
}
