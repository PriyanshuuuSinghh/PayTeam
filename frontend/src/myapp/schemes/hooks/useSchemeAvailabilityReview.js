import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getSessionTag } from "../../../api/sessionState";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import {
  getPublicationReview,
  getSchemeService,
  publishSchemeVersion,
  savePricingDraft,
} from "../schemeApi.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemeAvailabilityReview({ schemeId, dialog, close }) {
  const { service, versionId } = dialog;
  const publishing = Boolean(versionId);
  const uuid = service?.uuid;
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const read = publishing
      ? getPublicationReview(schemeId, versionId, controller.signal)
      : getSchemeService(schemeId, uuid, null, controller.signal);
    read.then(
      (data) => {
        if (!controller.signal.aborted) setSnapshot(data);
      },
      (failure) => {
        if (!controller.signal.aborted) setError(schemeManagerError(failure));
      },
    );
    return () => controller.abort();
  }, [publishing, schemeId, versionId, uuid, reload]);

  async function submit() {
    if (pending.current || !snapshot || error) return;
    pending.current = true;
    setBusy(true);
    const session = getSessionTag();
    try {
      const result = publishing
        ? await publishSchemeVersion(schemeId, versionId, snapshot.token)
        : await savePricingDraft(schemeId, uuid, {
            revision: snapshot.revision,
            rows: [],
            status: snapshot.status === 1 ? 0 : 1,
          });
      if (getSessionTag() !== session) return;
      if (
        publishing
          ? result?.status !== "published"
          : !result?.revision || result.uuid !== uuid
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

  function reloadSnapshot() {
    setSnapshot(null);
    setError(null);
    setReload((value) => value + 1);
  }

  function requestClose() {
    if (!pending.current) close();
  }

  return {
    publishing,
    snapshot,
    error,
    busy,
    submit,
    reloadSnapshot,
    requestClose,
  };
}
