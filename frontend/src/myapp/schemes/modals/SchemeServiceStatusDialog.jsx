import FormDialog from "../../../components/workspace/FormDialog";
import SchemePublicationChanges from "../components/SchemePublicationChanges";
import { useSchemeAvailabilityReview } from "../hooks/useSchemeAvailabilityReview.js";

export default function SchemeServiceStatusDialog({
  schemeId,
  dialog,
  close,
  returnFocusRef,
}) {
  const { service } = dialog;
  const {
    publishing,
    snapshot,
    error,
    busy,
    submit,
    reloadSnapshot,
    requestClose,
  } = useSchemeAvailabilityReview({ schemeId, dialog, close });
  const action = snapshot?.status === 1 ? "Disable" : "Enable";
  const separate = snapshot?.integration?.status === "managed_separately";
  const title = publishing
    ? "Review scheme publication"
    : `Change ${service.name} availability`;

  return (
    <FormDialog
      title={title}
      wide={publishing}
      close={requestClose}
      returnFocusRef={returnFocusRef}
    >
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">{title}</h2>
        {!publishing && (
          <p className="text-sm">
            {snapshot && (
              <strong>
                {action} {service.name}?{" "}
              </strong>
            )}
            Saving changes the draft. Customers see the change only after
            publication.
          </p>
        )}
        {publishing && snapshot && (
          <SchemePublicationChanges review={snapshot} />
        )}
        {!snapshot && !error && (
          <p role="status">
            Loading {publishing ? "publication review" : "saved status"}…
          </p>
        )}
        {separate && (
          <p role="status">Add Money availability is managed separately.</p>
        )}
        {error && (
          <p role="alert" className="scheme-feedback scheme-feedback--error">
            {error}
          </p>
        )}
        <div className="scheme-form__actions">
          <button
            type="button"
            autoFocus
            className="scheme-button scheme-button--secondary"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          {error && (
            <button
              type="button"
              className="scheme-button scheme-button--secondary"
              onClick={reloadSnapshot}
            >
              Reload {publishing ? "review" : "status"}
            </button>
          )}
          <button
            type="button"
            className="scheme-button scheme-button--primary"
            disabled={
              busy ||
              Boolean(error) ||
              (publishing
                ? !snapshot?.token || Boolean(snapshot.blocker)
                : !snapshot?.revision || separate)
            }
            onClick={submit}
          >
            {publishing
              ? "Confirm publication"
              : `Save ${action.toLowerCase()} to draft`}
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
