import FormDialog from "../../../components/workspace/FormDialog";
import SchemePublicationChanges from "../components/SchemePublicationChanges";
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
        {review.data && <SchemePublicationChanges review={review.data} />}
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
