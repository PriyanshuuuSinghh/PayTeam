import { ArrowDownUp, ArrowLeft, ArrowRight } from "lucide-react";

export default function PayoutAmountForm({ transfer, busy, field, primary }) {
  const {
    payout,
    selected,
    previewModes,
    destination,
    resetPreview,
    preview,
    close,
  } = transfer;
  return (
    <form
      className={payout ? "hidden" : "pt-pay-payout-prepare-form"}
      key={selected.id}
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        preview(String(values.get("amount")), String(values.get("mode")));
      }}
    >
      <label className="pt-pay-payout-dialog-field">
        <span>Payment mode</span>
        <span className="pt-pay-payout-icon-field">
          <ArrowDownUp size={17} aria-hidden="true" />
          <select
            className={field}
            name="mode"
            defaultValue=""
            required
            disabled={busy}
            onChange={resetPreview}
          >
            <option value="" disabled>
              Choose payment mode
            </option>
            {previewModes.map((mode) => (
              <option key={mode} value={mode}>
                {mode}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label className="pt-pay-payout-dialog-field">
        <span>Total amount to debit (INR)</span>
        <span className="pt-pay-payout-icon-field pt-pay-payout-amount-field">
          <span className="pt-pay-payout-rupee" aria-hidden="true">
            ₹
          </span>
          <input
            className={field}
            name="amount"
            inputMode="decimal"
            required
            maxLength={13}
            disabled={busy}
            pattern="(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?"
            placeholder="0.00"
            title="Enter an INR amount with up to two decimal places"
            onChange={resetPreview}
          />
        </span>
      </label>
      {!previewModes.length && (
        <p role="status">The server has no preview modes available.</p>
      )}
      <div className="pt-pay-payout-dialog-actions">
        <button
          className="ptg-pill"
          type="button"
          aria-label="Back to saved banks"
          disabled={busy}
          onClick={close}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Back
        </button>
        <button
          className={primary}
          type="submit"
          disabled={
            busy ||
            !previewModes.length ||
            destination?.bankId !== selected.id ||
            !destination.details
          }
        >
          {busy ? "Checking…" : "Preview charges"}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
