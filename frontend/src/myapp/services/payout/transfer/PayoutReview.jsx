import SeamlessBack from "../../../../layout/workspace/SeamlessBack";
import { dmtReviewCharges, formatDmtPaise } from "../utils/dmtFormatters.js";

export default function PayoutReview({ transfer, busy, field, primary }) {
  const {
    selected,
    payout,
    payoutProgress,
    payoutEmail,
    changeEmail,
    payoutModes,
    destination,
    payoutBlock,
    previousAttemptBlocksPay,
    checkPreviousPayout,
    refreshPreview,
    refreshBlocked,
    submitPayout,
    close,
  } = transfer;
  const { payoutLocation, locationError, locating, locatePayout } =
    transfer.location;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.9fr)]">
      <div className="space-y-4">
        <section
          className="pt-pay-payout-raised rounded-2xl p-4"
          aria-label="Transfer amounts"
        >
          <p className="!mb-2 text-sm font-semibold">Transfer summary</p>
          <dl className="divide-y divide-current/15">
            {dmtReviewCharges(payout.review).map(({ label, amount }, index) => (
              <div
                key={label}
                className={`flex justify-between gap-4 py-2 ${index === 0 || label === "Bank receives" ? "font-semibold" : "text-sm"}`}
              >
                <dt>
                  {index === 0
                    ? "Total amount"
                    : label === "DMT slab charge"
                      ? "Service charge"
                      : label}
                </dt>
                <dd className="whitespace-nowrap">{amount}</dd>
              </div>
            ))}
          </dl>
        </section>
        {destination?.bankId === selected.id && destination.details && (
          <section
            className="pt-pay-payout-raised rounded-2xl p-4"
            aria-label="Verified bank details"
          >
            <p className="!mb-2 text-sm font-semibold">Receiving account</p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              <dt>Account holder</dt>
              <dd className="font-semibold">
                {destination.details.accountHolderName}
              </dd>
              <dt>Account number</dt>
              <dd className="break-all font-semibold">
                {destination.details.accountNumber}
              </dd>
              <dt>IFSC</dt>
              <dd>{destination.details.ifsc}</dd>
            </dl>
          </section>
        )}
        <p className="!mb-0 text-xs">
          Review the receiving account before paying. A submitted transfer
          cannot be edited.
        </p>
      </div>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            Preview expires at{" "}
            {new Date(payout.review.expiresAt).toLocaleTimeString()}
          </span>
          <button
            className="ptg-pill"
            type="button"
            disabled={busy || refreshBlocked}
            onClick={refreshPreview}
          >
            {busy ? "Rechecking…" : "Refresh preview"}
          </button>
        </div>
        <div className="pt-pay-payout-raised space-y-3 rounded-2xl p-4">
          {payoutModes.includes(payout.terms.mode) ? (
            <>
              <label className="block">
                Recipient email address
                <input
                  className={field}
                  type="email"
                  autoComplete="off"
                  maxLength={254}
                  value={payoutEmail}
                  onChange={(event) => changeEmail(event.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <button
                  className="ptg-pill"
                  type="button"
                  disabled={busy || locating}
                  onClick={locatePayout}
                >
                  {locating
                    ? "Getting location…"
                    : payoutLocation
                      ? "Location ready · update"
                      : "Confirm location"}
                </button>
              </div>
              {locationError && (
                <p role="alert" className="text-sm">
                  {locationError}
                </p>
              )}
              {payoutBlock && (
                <p className="text-sm" role="status">
                  {payoutBlock}
                </p>
              )}
              {refreshBlocked && (
                <button
                  className="ptg-pill"
                  type="button"
                  disabled={busy}
                  onClick={checkPreviousPayout}
                >
                  View earlier payout
                </button>
              )}
            </>
          ) : (
            <p role="status">
              Payout initiation is unavailable for this mode. The preview does
              not send money.
            </p>
          )}
        </div>
      </div>
      <footer className="sticky bottom-[-20px] z-10 -mx-5 flex flex-wrap items-center justify-between gap-3 border-t border-current/15 bg-[var(--payteam-field)] px-5 py-3 shadow-[0_-8px_22px_#17294514] lg:col-span-2">
        <SeamlessBack label="Back to banks" disabled={busy} onClick={close} />
        {payoutModes.includes(payout.terms.mode) && (
          <button
            className={primary}
            type="button"
            disabled={busy || locating || previousAttemptBlocksPay}
            onClick={submitPayout}
          >
            {busy
              ? "Submitting payout…"
              : `Pay ${formatDmtPaise(payout.review.previewTotalPaise)}`}
          </button>
        )}
        {payoutProgress && (
          <p
            className="basis-full text-sm font-medium"
            role="status"
            aria-live="polite"
          >
            {payoutProgress}
          </p>
        )}
      </footer>
    </div>
  );
}
