import { useRef, useState } from "react";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { getSchemeById, setDefaultScheme } from "../schemeApi.js";
import { schemeManagerError } from "../utils/schemeErrors.js";
import { useSchemeRead } from "./useSchemeRead.js";

export function useSchemeDetails(schemeId) {
  return useSchemeRead(["detail", schemeId], (signal) =>
    getSchemeById(schemeId, signal),
  );
}

export function useDefaultScheme(schemeId) {
  const scheme = useSchemeDetails(schemeId);
  const [feedback, setFeedback] = useState(null);
  const [confirmDefault, setConfirmDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const pendingDefault = useRef(false);

  async function makeDefault() {
    if (pendingDefault.current) return;
    pendingDefault.current = true;
    setBusy(true);
    try {
      await setDefaultScheme(schemeId);
      await refreshAdminData("schemes", "scheme-assignments");
      setConfirmDefault(false);
      setFeedback({ message: "Default scheme updated atomically." });
    } catch (error) {
      setConfirmDefault(false);
      setFeedback({ error: true, message: schemeManagerError(error) });
    } finally {
      pendingDefault.current = false;
      setBusy(false);
    }
  }

  return {
    scheme,
    feedback,
    clearFeedback: () => setFeedback(null),
    confirmDefault,
    setConfirmDefault,
    busy,
    makeDefault,
  };
}
