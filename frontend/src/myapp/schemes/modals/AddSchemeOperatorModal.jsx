import { useRef } from "react";
import FormDialog from "../../../components/workspace/FormDialog";
import { useSchemeOperators } from "../hooks/useSchemeOperators.js";

export default function AddSchemeOperatorModal({
  schemeId,
  uuid,
  onPendingChange,
  close,
  onAdded,
  returnFocusRef,
}) {
  const input = useRef(null);
  const { name, setName, error, setError, busy, submit, dismiss } =
    useSchemeOperators({
      schemeId,
      uuid,
      onPendingChange,
      close,
      onAdded,
      focusName: () => input.current?.focus(),
    });

  return (
    <FormDialog
      title="Add Operator"
      returnFocusRef={returnFocusRef}
      close={dismiss}
    >
      <form
        className="scheme-manager__surface scheme-service-modal"
        onSubmit={submit}
      >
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
          <p
            id="operator-name-error"
            role="alert"
            className="scheme-create-modal__error"
          >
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
