import FormDialog from "../../../components/workspace/FormDialog";

export default function PricingAvailabilityDialog({
  enabled,
  activationBlockers,
  errorNotice,
  busy,
  disabled,
  requestClose,
  close,
  save,
}) {
  return (
    <FormDialog title="Service availability" close={requestClose}>
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">
          {enabled
            ? "Exclude service from pricing publication?"
            : "Include service in pricing publication?"}
        </h2>
        <p className="text-sm">
          Use Active/Inactive on Manage Scheme to control live availability.
          This setting prepares the pricing version for publication; an explicit
          live toggle takes precedence. Provider and pricing checks still apply.
        </p>
        {activationBlockers.length > 0 && (
          <ul className="list-disc pl-5 text-sm">
            {activationBlockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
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
            disabled={disabled || activationBlockers.length > 0}
            onClick={() => save({ status: enabled ? 0 : 1 })}
          >
            {enabled ? "Disable" : "Enable"}
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
