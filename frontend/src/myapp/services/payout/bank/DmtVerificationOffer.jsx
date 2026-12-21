import { useRef } from "react";
import FormDialog from "../../../../components/workspace/FormDialog";
import { formatDmtPaise } from "../utils/dmtFormatters";

export default function DmtVerificationOffer({
  bank,
  primary,
  busy,
  error,
  returnFocusRef,
  onDecision,
  onCheckStatus,
  onClose,
}) {
  const heading = useRef(null);
  const { verifiedAccountHolderName, verificationChargePaise, feeWaived } =
    bank.attempt;

  return (
    <FormDialog
      title="Review verified bank details"
      drawer
      initialFocusRef={heading}
      returnFocusRef={returnFocusRef}
      close={onClose}
    >
      <div className="ptg-dialog-inner space-y-5" aria-busy={busy}>
        <header className="flex items-start justify-between gap-3">
          <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
            Review verified bank details
          </h2>
          <button
            type="button"
            className="ptg-pill"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </header>
        <dl className="grid grid-cols-2 gap-4 rounded-xl border border-current/15 p-4">
          <div className="col-span-2">
            <dt className="text-sm text-[var(--payteam-muted)]">Bank name</dt>
            <dd className="break-words font-semibold">
              {bank.bankName || "Saved bank"}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-[var(--payteam-muted)]">Global IFSC</dt>
            <dd className="break-words font-semibold">
              {bank.ifsc || "Unavailable"}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-[var(--payteam-muted)]">
              Account number
            </dt>
            <dd className="break-words font-semibold">{bank.maskedAccount}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-sm text-[var(--payteam-muted)]">
              Name you entered
            </dt>
            <dd className="break-words font-semibold">
              {bank.accountHolderName || "Unavailable"}
            </dd>
          </div>
        </dl>
        <dl className="rounded-xl border border-current/15 bg-[var(--payteam-field)] p-4">
          <dt className="text-sm font-medium">
            Account holder name returned by the bank
          </dt>
          <dd className="mt-1 break-words text-xl font-semibold">
            {verifiedAccountHolderName}
          </dd>
        </dl>
        {verificationChargePaise != null && (
          <p className="text-sm">
            {feeWaived
              ? "This historical verification requires a new request. Original price "
              : "Account Verify wallet charge on confirmation "}
            <strong>{formatDmtPaise(verificationChargePaise)}</strong>.
          </p>
        )}
        {error && (
          <div className="space-y-2">
            <p role="alert" className="text-[var(--payteam-error)]">
              {error}
            </p>
            <button
              className="ptg-pill"
              type="button"
              disabled={busy}
              onClick={onCheckStatus}
            >
              Check status
            </button>
          </div>
        )}
        <div className="grid gap-2">
          <button
            className={primary}
            type="button"
            disabled={busy || feeWaived}
            onClick={() => onDecision("accept")}
          >
            Confirm bank details
          </button>
          <button
            className="ptg-pill"
            type="button"
            disabled={busy}
            onClick={() => onDecision("decline")}
          >
            Not my account
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
