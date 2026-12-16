import FormDialog from "../../../components/workspace/FormDialog";
import SchemePublicationChanges from "../components/SchemePublicationChanges";
import { useSchemeAvailabilityReview } from "../hooks/useSchemeAvailabilityReview.js";

export default function SchemeServiceStatusDialog({
  schemeId,
  dialog,
  close,
  returnFocusRef,
}) {
  const { snapshot, error, busy, submit, reloadSnapshot, requestClose } =
    useSchemeAvailabilityReview({ schemeId, dialog, close });
  return (
    <FormDialog title="Review scheme publication" wide close={requestClose} returnFocusRef={returnFocusRef}>
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">Review scheme publication</h2>
        {snapshot && <SchemePublicationChanges review={snapshot} />}
        {!snapshot && !error && <p role="status">Loading publication review…</p>}
        {error && <p role="alert" className="scheme-feedback scheme-feedback--error">{error}</p>}
        <div className="scheme-form__actions">
          <button type="button" className="scheme-button scheme-button--secondary" disabled={busy} onClick={close}>Cancel</button>
          {error && <button type="button" className="scheme-button scheme-button--secondary" disabled={busy} onClick={reloadSnapshot}>Reload review</button>}
          <button type="button" className="scheme-button scheme-button--primary"
            disabled={busy || Boolean(error) || !snapshot?.token || Boolean(snapshot.blocker)}
            onClick={submit}>Confirm publication</button>
        </div>
      </div>
    </FormDialog>
  );
}
