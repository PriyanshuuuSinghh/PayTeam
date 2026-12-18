import { useId } from "react";
import FormDialog from "../../../components/workspace/FormDialog";
import { useCreateScheme } from "../hooks/useCreateScheme.js";

export default function CreateSchemeModal({
  onClose,
  onCreated,
  returnFocusRef,
}) {
  const id = useId();

  const {
    nameRef,
    descriptionRef,
    retryRef,
    keepEditingRef,
    messageRef,
    name,
    setName,
    description,
    setDescription,
    notice,
    setNotice,
    busy,
    discarding,
    close,
    keepEditing,
    requestClose,
    submit,
  } = useCreateScheme({ onClose, onCreated });

  return (
    <FormDialog
      title="Create Scheme"
      close={requestClose}
      returnFocusRef={returnFocusRef}
    >
      <div className="scheme-manager__surface scheme-create-modal">
        <h2 className="text-lg font-semibold">Create Scheme</h2>
        {discarding && (
          <section aria-labelledby={`${id}-discard`}>
            <h3 id={`${id}-discard`} className="font-semibold">
              Discard this form?
            </h3>
            <p className="scheme-manager__muted text-sm">
              {notice?.retry
                ? "The request may already have created the scheme. You can return to the form to retry and check."
                : "Your unsaved details will be lost."}
            </p>
            <div className="scheme-form__actions mt-4">
              <button
                ref={keepEditingRef}
                type="button"
                className="scheme-button scheme-button--secondary"
                onClick={keepEditing}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="scheme-button scheme-button--danger"
                onClick={close}
              >
                Discard
              </button>
            </div>
          </section>
        )}
        {!discarding && (
          <form className="grid gap-4" noValidate onSubmit={submit}>
            <p className="scheme-manager__muted text-sm">
              Services and published prices are copied from the Default Scheme.
              BBPS inherits its availability from the Default Scheme. Enable pay-in and payout services separately. Publish pricing before assigning customers.
            </p>
            <div className="scheme-field">
              <label htmlFor={`${id}-name`}>Scheme name</label>
              <input
                id={`${id}-name`}
                ref={nameRef}
                name="name"
                value={name}
                required
                autoFocus
                maxLength={300}
                readOnly={busy || notice?.retry}
                aria-invalid={Boolean(notice?.fields?.name)}
                aria-describedby={
                  notice?.fields?.name ? `${id}-name-error` : undefined
                }
                onChange={(event) => {
                  setName(event.target.value);
                  setNotice(null);
                }}
              />
              {notice?.fields?.name && (
                <span
                  id={`${id}-name-error`}
                  className="scheme-create-modal__error"
                  role="alert"
                >
                  {notice.fields.name}
                </span>
              )}
            </div>
            <div className="scheme-field">
              <label htmlFor={`${id}-desc`}>
                Description{" "}
                <span className="scheme-manager__muted font-normal">
                  (optional)
                </span>
              </label>
              <textarea
                id={`${id}-desc`}
                ref={descriptionRef}
                name="description"
                value={description}
                rows={3}
                maxLength={1000}
                readOnly={busy || notice?.retry}
                aria-invalid={Boolean(notice?.fields?.description)}
                aria-describedby={
                  notice?.fields?.description ? `${id}-desc-error` : undefined
                }
                onChange={(event) => {
                  setDescription(event.target.value);
                  setNotice(null);
                }}
              />
              {notice?.fields?.description && (
                <span
                  id={`${id}-desc-error`}
                  className="scheme-create-modal__error"
                  role="alert"
                >
                  {notice.fields.description}
                </span>
              )}
            </div>
            {notice?.message && (
              <p
                ref={messageRef}
                tabIndex={-1}
                className="scheme-feedback scheme-feedback--error"
                role="alert"
              >
                {notice.message}
              </p>
            )}
            {busy && (
              <p className="scheme-manager__muted text-sm" role="status">
                Creating scheme…
              </p>
            )}
            <div className="scheme-form__actions">
              <button
                type="button"
                className="scheme-button scheme-button--secondary"
                disabled={busy}
                onClick={requestClose}
              >
                Cancel
              </button>
              <button
                ref={retryRef}
                type="submit"
                className="scheme-button scheme-button--primary"
                disabled={busy}
              >
                {notice?.retry ? "Retry creation" : "Create Scheme"}
              </button>
            </div>
          </form>
        )}
      </div>
    </FormDialog>
  );
}
