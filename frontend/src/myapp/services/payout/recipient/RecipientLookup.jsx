import { Smartphone, Check, LoaderCircle, ArrowRight } from "lucide-react";
import SeamlessBack from "../../../../layout/workspace/SeamlessBack";
import { normalizeRecipientNumber } from "../utils/dmtValidation.js";
import RecentRecipients from "./RecentRecipients";

export default function RecipientLookup({
  recipient,
  busy,
  error,
  mobileInput,
  recipientTrigger,
  onBack,
}) {
  const {
    mobile,
    mobileError,
    editingRecipient,
    data,
    lookup,
    changeMobile,
    registering,
    recentRecipients,
    selectRecent,
  } = recipient;
  return (
    <>
      <section className="ptg-panel pt-pay-gateway-panel pt-pay-step-enter pt-pay-payout-card">
        <div className="pt-pay-gateway-heading">
          <div className="pt-pay-payout-intro">
            <h2>Find recipient</h2>
            <p className="pt-pay-muted">
              Enter the recipient's mobile number to find their saved bank
              accounts.
            </p>
          </div>
        </div>
        <form className="pt-pay-payout-form" onSubmit={lookup} aria-busy={busy}>
          <fieldset>
            <label
              className="block text-sm font-semibold"
              htmlFor="dmt-recipient-mobile"
            >
              Mobile Number
            </label>
            <div className="pt-pay-input">
              <Smartphone
                className="pt-pay-payout-phone-icon"
                size={19}
                aria-hidden="true"
              />
              <span className="pt-pay-payout-prefix" aria-hidden="true">
                +91
              </span>
              <input
                id="dmt-recipient-mobile"
                ref={mobileInput}
                name="number"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="Enter mobile number"
                maxLength={20}
                value={mobile}
                onChange={(event) => changeMobile(event.target.value)}
                aria-invalid={Boolean(mobileError)}
                aria-describedby={
                  mobileError ? "dmt-mobile-error" : "dmt-mobile-hint"
                }
              />
              {!mobileError && normalizeRecipientNumber(mobile) && (
                <Check
                  className="pt-pay-payout-valid-icon"
                  size={19}
                  aria-hidden="true"
                />
              )}
            </div>
            <p
              id="dmt-mobile-hint"
              className="pt-pay-payout-hint"
              aria-live="polite"
            >
              {!mobileError && normalizeRecipientNumber(mobile)
                ? "Valid mobile number"
                : "Enter a 10-digit Indian mobile number"}
            </p>
            <div className="pt-pay-payout-actions">
              <button
                type="button"
                className="ptg-pill pt-pay-payout-clear"
                disabled={busy || !mobile}
                onClick={() => changeMobile("", false)}
              >
                Clear
              </button>
              <button
                ref={recipientTrigger}
                className="pt-pay-primary pt-pay-payout-submit"
                type="submit"
                disabled={busy}
              >
                {busy ? "Finding banks…" : "Find recipient"}
                {busy ? (
                  <LoaderCircle
                    className="pt-pay-payout-spinner"
                    size={17}
                    aria-hidden="true"
                  />
                ) : (
                  <ArrowRight size={17} aria-hidden="true" />
                )}
              </button>
            </div>
          </fieldset>
        </form>
        {mobileError && (
          <p id="dmt-mobile-error" role="alert">
            {mobileError}
          </p>
        )}
        {error && (
          <div role="alert" className="space-y-2">
            <p>{error}</p>
            <button
              className="ptg-pill"
              type="button"
              disabled={busy}
              onClick={() => {
                const form = mobileInput.current?.form;
                form?.requestSubmit();
              }}
            >
              Retry
            </button>
          </div>
        )}
        {editingRecipient && data && (
          <SeamlessBack
            label="Back to saved banks"
            disabled={busy}
            onClick={onBack}
          />
        )}
      </section>

      {!registering && recentRecipients.length > 0 && (
        <RecentRecipients
          recentRecipients={recentRecipients}
          busy={busy}
          onSelect={selectRecent}
        />
      )}
    </>
  );
}
