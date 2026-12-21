import { ArrowUpRight, Landmark } from "lucide-react";
import FormDialog from "../../../../components/workspace/FormDialog";
import PayoutAmountForm from "./PayoutAmountForm";
import PayoutReview from "./PayoutReview";

export default function PayoutTransferDialog({
  transfer,
  busy,
  field,
  primary,
  rowTrigger,
  error,
  notice,
}) {
  const { selected, payout, destination, selectedBadge, editAmount, close } =
    transfer;
  return (
    <FormDialog
      title="Prepare payout"
      wide
      returnFocusRef={rowTrigger}
      close={() => {
        if (!busy) close();
      }}
    >
      <div
        className={
          payout
            ? "ptg-dialog-inner space-y-4"
            : "ptg-dialog-inner pt-pay-payout-prepare"
        }
      >
        <header
          className={
            payout
              ? "!mb-0 flex flex-wrap items-center justify-between gap-2 border-b border-current/15 pb-3"
              : "pt-pay-payout-dialog-heading"
          }
        >
          {!payout && (
            <span className="pt-pay-payout-account-icon" aria-hidden="true">
              <ArrowUpRight size={24} strokeWidth={1.7} />
            </span>
          )}
          <div>
            <h2>{payout ? "Confirm transfer" : "Prepare payout"}</h2>
            {payout && (
              <p className="!mb-0 text-sm">
                {selected.bankName || "Saved bank"} · ending in{" "}
                {selected.maskedAccount?.slice(-4)} · {payout.review.mode}
              </p>
            )}
          </div>
          {payout && (
            <button
              className="ptg-pill"
              type="button"
              disabled={busy}
              onClick={editAmount}
            >
              Edit amount or mode
            </button>
          )}
        </header>
        {!payout && (
          <section
            className="pt-pay-payout-dialog-bank"
            aria-label="Selected bank"
          >
            <div className="pt-pay-payout-account-heading">
              <span className="pt-pay-payout-account-icon" aria-hidden="true">
                <Landmark size={22} strokeWidth={1.7} />
              </span>
              <div className="min-w-0">
                <h3>{selected.bankName || "Saved bank"}</h3>
                <p className="pt-pay-payout-detail-label">
                  {selected.maskedAccount}
                </p>
              </div>
              <span className="ptg-status" data-status={selectedBadge.tone}>
                {selectedBadge.label}
              </span>
            </div>
            <dl className="pt-pay-payout-account-details">
              <div>
                <dt>Account holder</dt>
                <dd>{selected.accountHolderName || "Not provided"}</dd>
              </div>
              <div>
                <dt>IFSC code</dt>
                <dd>{selected.ifsc || "Unavailable"}</dd>
              </div>
            </dl>
          </section>
        )}
        {(destination?.bankId !== selected.id || !destination.details) && (
          <p role={destination?.error ? "alert" : "status"}>
            {destination?.error || "Loading verified destination…"}
          </p>
        )}

        <PayoutAmountForm
          transfer={transfer}
          busy={busy}
          field={field}
          primary={primary}
        />
        {payout && (
          <PayoutReview
            transfer={transfer}
            busy={busy}
            field={field}
            primary={primary}
          />
        )}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
    </FormDialog>
  );
}
