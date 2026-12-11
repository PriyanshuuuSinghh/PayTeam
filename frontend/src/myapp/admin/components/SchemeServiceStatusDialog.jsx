import { useEffect, useRef, useState } from "react";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { toast } from "sonner";
import { getSessionTag } from "../../../api/sessionState";
import FormDialog from "../../../components/workspace/FormDialog";
import {
  readSchemeManager,
  schemeManagerError,
  writeSchemeManager,
} from "../services/schemeManagerApi";
import SchemePublicationChanges from "./SchemePublicationChanges";

export default function SchemeServiceStatusDialog({ schemeId, dialog, close, returnFocusRef }) {
  const { service, versionId } = dialog;
  const publishing = Boolean(versionId);
  const path = publishing
    ? `/${schemeId}/versions/${versionId}`
    : `/${schemeId}/services/${service.uuid}`;
  const readPath = publishing ? `${path}/publication-review` : path;
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    readSchemeManager(readPath, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setSnapshot(data);
      },
      (failure) => {
        if (!controller.signal.aborted) setError(schemeManagerError(failure));
      },
    );
    return () => controller.abort();
  }, [readPath, reload]);

  const action = snapshot?.status === 1 ? "Disable" : "Enable";
  const separate = snapshot?.integration?.status === "managed_separately";
  const title = publishing ? "Review scheme publication" : `Change ${service.name} availability`;
  async function submit() {
    if (pending.current || !snapshot || error) return;
    pending.current = true;
    setBusy(true);
    const session = getSessionTag();
    const url = publishing ? `${path}/publish` : `${path}/pricing-draft`;
    try {
      const result = publishing
        ? await writeSchemeManager("POST", url, { reviewToken: snapshot.token })
        : await writeSchemeManager("PUT", url, {
            revision: snapshot.revision,
            rows: [],
            status: snapshot.status === 1 ? 0 : 1,
          });
      if (getSessionTag() !== session) return;
      if (
        publishing
          ? result?.status !== "published"
          : !result?.revision || result.uuid !== service.uuid
      ) {
        throw new Error("The write could not be confirmed.");
      }
      await refreshAdminData("schemes");
      if (getSessionTag() !== session) return;
      close();
      toast.success(
        publishing
          ? "Scheme published."
          : "Draft status saved. Review and publish to apply it to customers.",
      );
    } catch (failure) {
      if (getSessionTag() === session) setError(schemeManagerError(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={title}
      wide={publishing}
      close={() => {
        if (!pending.current) close();
      }}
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
            Saving changes the draft. Customers see the change only after publication.
          </p>
        )}
        {publishing && snapshot && <SchemePublicationChanges review={snapshot} />}
        {!snapshot && !error && (
          <p role="status">Loading {publishing ? "publication review" : "saved status"}…</p>
        )}
        {separate && <p role="status">Add Money availability is managed separately.</p>}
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
              onClick={() => {
                setSnapshot(null);
                setError(null);
                setReload((value) => value + 1);
              }}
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
            {publishing ? "Confirm publication" : `Save ${action.toLowerCase()} to draft`}
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
