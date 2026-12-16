import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getSessionTag } from "../../../api/sessionState";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { getPublicationReview, publishSchemeVersion } from "../schemeApi.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemeAvailabilityReview({ schemeId, dialog, close }) {
  const { versionId } = dialog;
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    getPublicationReview(schemeId, versionId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setSnapshot(data);
      },
      (failure) => {
        if (!controller.signal.aborted) setError(schemeManagerError(failure));
      },
    );
    return () => controller.abort();
  }, [schemeId, versionId, reload]);

  async function submit() {
    if (pending.current || !snapshot?.token || snapshot.blocker || error) return;
    pending.current = true;
    setBusy(true);
    const session = getSessionTag();
    try {
      const result = await publishSchemeVersion(schemeId, versionId, snapshot.token);
      if (getSessionTag() !== session) return;
      if (result?.status !== "published") throw new Error("The publication could not be confirmed.");
      await refreshAdminData("schemes");
      if (getSessionTag() !== session) return;
      close();
      toast.success("Scheme pricing published.");
      if (result.operatorWarnings?.length)
        toast.info("Prices are published. Some provider mappings are still pending.");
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
  return { snapshot, error, busy, submit, reloadSnapshot, requestClose };
}
