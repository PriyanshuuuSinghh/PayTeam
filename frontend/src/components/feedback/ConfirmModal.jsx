import FormDialog from "../workspace/FormDialog";

export default function ConfirmModal({
  title,
  description,
  confirmLabel = "Confirm",
  busy = false,
  tone = "primary",
  onConfirm,
  onCancel,
}) {
  return (
    <FormDialog
      title={title}
      close={() => {
        if (!busy) onCancel();
      }}
    >
      <div className="admin-glass-menu admin-glass-modal grid gap-5 rounded-2xl border p-6">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-2 text-sm text-slate-600">{description}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className={`scheme-button ${tone === "danger" ? "scheme-button--danger" : "scheme-button--primary"}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "Processing…" : confirmLabel}
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
