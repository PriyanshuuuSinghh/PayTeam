import { useId, useState } from "react";
import { CreditCard, Landmark, Plus, UserRound } from "lucide-react";
import DmtBankSelector from "./DmtBankSelector";
import { dmtBankFieldErrors } from "../utils/dmtValidation";

export default function DmtBankForm({
  onSave,
  onBack,
  onChangeRecipient,
  recipientNumber,
  recipientDetails,
  bankSearchRef,
  field,
  primary,
  busy,
  error,
}) {
  const id = useId();
  const [bank, setBank] = useState(null);
  const [holder, setHolder] = useState("");
  const [account, setAccount] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [touched, setTouched] = useState({});
  const details = {
    bankId: bank?.id,
    accountHolderName: holder.normalize("NFKC").trim(),
    accountNumber: account.trim(),
    accountNumberConfirmation: confirmation.trim(),
  };
  const errors = dmtBankFieldErrors(details);
  const [blockedField, blocker] = Object.entries(errors)[0] ?? [];
  const showError = (name) =>
    Boolean(
      errors[name] &&
      (touched[name] || (name === "accountNumberConfirmation" && confirmation)),
    );
  const inlineBlocker = blockedField && showError(blockedField);
  const inputs = [
    {
      name: "accountHolderName",
      label: "Account holder name",
      value: holder,
      change: setHolder,
      maxLength: 120,
    },
    {
      name: "accountNumber",
      label: "Bank account number",
      value: account,
      change: setAccount,
      maxLength: 18,
    },
    {
      name: "accountNumberConfirmation",
      label: "Confirm bank account number",
      value: confirmation,
      change: setConfirmation,
      maxLength: 18,
    },
  ];

  return (
    <section
      className="ptg-dialog-inner pt-pay-payout-add-drawer"
      aria-labelledby={`${id}-title`}
    >
      <header className="pt-pay-payout-dialog-heading">
        <span className="pt-pay-payout-account-icon" aria-hidden="true">
          <Landmark size={24} strokeWidth={1.7} />
        </span>
        <h2 id={`${id}-title`} className="text-xl font-semibold">
          Add bank
        </h2>
      </header>
      <div className="pt-pay-payout-drawer-recipient">
        <span className="pt-pay-payout-account-icon" aria-hidden="true">
          <UserRound size={20} />
        </span>
        <div className="pt-pay-payout-recipient-details">
          <p className="pt-pay-payout-detail-label">Adding bank to</p>
          {recipientDetails && (
            <p className="break-words font-semibold">
              {recipientDetails.fullName}
            </p>
          )}
          <p className="break-words text-sm">
            {recipientNumber || "Mobile unavailable"}
          </p>
        </div>
        <button
          className="ptg-pill pt-pay-payout-change"
          aria-label="Change recipient"
          type="button"
          disabled={busy}
          onClick={onChangeRecipient}
        >
          Change
        </button>
      </div>
      <section className="pt-pay-payout-dialog-section">
        <h3>Bank details</h3>
        <DmtBankSelector
          selected={bank}
          onSelect={setBank}
          field={field}
          disabled={busy}
          inputRef={bankSearchRef}
        />
      </section>
      <form
        className="pt-pay-payout-drawer-form"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocker && !busy) onSave(details);
        }}
      >
        <h3>Account details</h3>
        <div className="pt-pay-payout-drawer-fields">
          {inputs.map(({ name, label, value, change, maxLength }, index) => {
            const invalid = showError(name);
            return (
              <div key={name} className="pt-pay-payout-dialog-field">
                <label
                  className="block text-sm font-semibold"
                  htmlFor={`${id}-${name}`}
                >
                  {label}
                </label>
                <div className="pt-pay-payout-icon-field">
                  {index === 0 ? (
                    <UserRound size={17} aria-hidden="true" />
                  ) : (
                    <CreditCard size={17} aria-hidden="true" />
                  )}
                  <input
                    id={`${id}-${name}`}
                    name={name}
                    className={field}
                    value={value}
                    maxLength={maxLength}
                    type={index === 0 ? "text" : "password"}
                    placeholder={
                      index === 0
                        ? "Enter account holder name"
                        : index === 1
                          ? "Enter account number"
                          : "Re-enter account number"
                    }
                    inputMode={index === 0 ? undefined : "numeric"}
                    autoComplete="off"
                    disabled={busy}
                    required
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? `${id}-${name}-error` : undefined}
                    onChange={(event) => change(event.target.value)}
                    onBlur={() =>
                      setTouched((previous) => ({ ...previous, [name]: true }))
                    }
                  />
                </div>
                {invalid && (
                  <p
                    id={`${id}-${name}-error`}
                    className="pt-pay-payout-dialog-error"
                    aria-live="polite"
                  >
                    {errors[name]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        {error && (
          <p
            role="alert"
            className="text-sm font-medium text-[var(--payteam-error)]"
          >
            {error}
          </p>
        )}
        <div className="pt-pay-payout-drawer-footer">
          <div className="pt-pay-payout-dialog-actions">
            <button
              type="button"
              className="ptg-pill"
              disabled={busy}
              onClick={onBack}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={primary}
              disabled={busy || Boolean(blocker)}
              aria-describedby={
                blocker
                  ? inlineBlocker
                    ? `${id}-${blockedField}-error`
                    : `${id}-blocker`
                  : undefined
              }
            >
              <Plus size={16} aria-hidden="true" />
              {busy ? "Saving bank…" : "Save bank"}
            </button>
          </div>
          {blocker && !inlineBlocker && (
            <p
              id={`${id}-blocker`}
              className={
                blockedField === "bankId" ? "sr-only" : "pt-pay-payout-dialog-help"
              }
            >
              {blocker}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}
