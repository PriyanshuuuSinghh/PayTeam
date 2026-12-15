import { useRef, useState } from "react";
import { addSchemeOperator } from "../schemeApi.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemeOperators({
  schemeId,
  uuid,
  onPendingChange,
  close,
  onAdded,
  focusName,
}) {
  const pending = useRef(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function addOperator(operatorName) {
    const result = await addSchemeOperator(schemeId, uuid, operatorName);
    if (
      result?.uuid !== uuid ||
      !result.operatorId ||
      typeof result.added !== "boolean"
    ) {
      throw new Error("The result could not be confirmed.");
    }
    return result;
  }

  async function submit(event) {
    event.preventDefault();
    if (pending.current || !name.trim()) return;
    pending.current = true;
    onPendingChange(true);
    setBusy(true);
    setError("");
    try {
      const result = await addOperator(name);
      await onAdded(result);
    } catch (failure) {
      const status = failure.response?.status;
      const message = failure.response?.data?.message || failure.message;
      setError(
        !status || status === 408 || status >= 500
          ? `${message || "The result could not be confirmed."} Submit the same name to check the operator link.`
          : schemeManagerError(failure),
      );
      focusName();
    } finally {
      pending.current = false;
      onPendingChange(false);
      setBusy(false);
    }
  }

  const dismiss = () => {
    if (!pending.current) close();
  };

  return { name, setName, error, setError, busy, submit, dismiss };
}
