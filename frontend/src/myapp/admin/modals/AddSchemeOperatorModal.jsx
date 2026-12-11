import { useRef, useState } from "react";
import FormDialog from "../../../components/workspace/FormDialog";
import { schemeManagerError, writeSchemeManager } from "../services/schemeManagerApi";

export default function AddSchemeOperatorModal({
  path,
  uuid,
  onPendingChange,
  close,
  onAdded,
  returnFocusRef,
}) {
  const input = useRef(null);
  const pending = useRef(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function addOperator(operatorName) {
    const result = await writeSchemeManager("POST", `${path}/operators`, { name: operatorName });
    if (result?.uuid !== uuid || !result.operatorId || typeof result.added !== "boolean") {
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
      input.current?.focus();
    } finally {
      pending.current = false;
      onPendingChange(false);
      setBusy(false);
    }
  }

  const dismiss = () => {
    if (!pending.current) close();
  };
  return (
    <FormDialog title="Add Operator" returnFocusRef={returnFocusRef} close={dismiss}>
      <form className="scheme-manager__surface scheme-service-modal" onSubmit={submit}>
        <h2 className="text-lg font-semibold">Add Operator</h2>
        <label className="scheme-field">
          Operator Name
          <input
            ref={input}
            autoFocus
            required
            maxLength={128}
            value={name}
            readOnly={busy}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "operator-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setError("");
            }}
          />
        </label>
        {error && (
          <p id="operator-name-error" role="alert" className="scheme-create-modal__error">
            {error}
          </p>
        )}
        <div className="scheme-form__actions">
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            disabled={busy}
            onClick={dismiss}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="scheme-button scheme-button--primary"
            disabled={busy || !name.trim()}
          >
            Add Operator
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
