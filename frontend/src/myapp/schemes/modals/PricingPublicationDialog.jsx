import FormDialog from "../../../components/workspace/FormDialog";
import { VersionChanges } from "../components/SchemePublicationChanges";
import { schemeManagerError } from "../utils/schemeErrors.js";
export default function PricingPublicationDialog({
  review,
  retry,
  error,
  errorNotice,
  busy,
  disabled,
  requestClose,
  close,
  publish,
}) {
  return (
    <FormDialog title="Review scheme publication" wide close={requestClose}>
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">Review scheme publication</h2>
        {review.fetching && !review.data && (
          <p role="status">Loading publication review…</p>
        )}
        {review.failed && (
          <div role="alert">
            {schemeManagerError(review.error)}{" "}
            {!retry && (
              <button
                className="underline"
                type="button"
                onClick={() => review.refresh()}
              >
                Retry review
              </button>
            )}
          </div>
        )}
        {review.data && (
          <>
            <VersionChanges review={review.data} />
            {review.data.gatewayActivation && (
              <p className="scheme-manager__muted text-sm">
                Publishing activates Silver 1 in the configured environment when
                all affected schemes are ready. Unverified payments cannot
                credit wallets.
              </p>
            )}
            {review.data.operatorTransition && (
              <p className="scheme-manager__muted text-sm">
                The five standard methods will replace previous methods
                automatically when provider configuration and all affected
                published schemes are ready. Until then, current checkout
                methods are preserved.
              </p>
            )}
            {review.data.cashbackTransitions?.length > 0 && (
              <ul className="list-disc pl-5 text-sm">
                {review.data.cashbackTransitions.map((row) => (
                  <li key={`${row.serviceId}:${row.operatorId}`}>
                    {row.serviceName} / {row.operatorName} (
                    {row.versions
                      .map((version) =>
                        version === "draft" ? "saved changes" : version,
                      )
                      .join(", ")}
                    )
                  </li>
                ))}
              </ul>
            )}
            {review.data.blocker && (
              <p
                role="alert"
                className="scheme-feedback scheme-feedback--error"
              >
                {review.data.blocker}
              </p>
            )}
          </>
        )}
        {errorNotice}
        <div className="scheme-form__actions">
          <button
            className="scheme-button scheme-button--secondary"
            type="button"
            disabled={busy}
            onClick={close}
          >
            Close
          </button>
          <button
            className="scheme-button scheme-button--primary"
            type="button"
            disabled={
              disabled ||
              error?.stale ||
              review.failed ||
              review.fetching ||
              !review.data?.token
            }
            onClick={publish}
          >
            Confirm publication
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
