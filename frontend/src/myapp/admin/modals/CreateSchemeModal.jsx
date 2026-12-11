import { getSessionTag } from "../../../api/sessionState";
import { useEffect, useId, useRef, useState } from "react";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { useBlocker } from "react-router-dom";
import FormDialog from "../../../components/workspace/FormDialog";
import { schemeCreationFailure, validateSchemeCreation } from "../services/schemeCreationForm";
import { createScheme } from "../services/schemeManagerApi";

export default function CreateSchemeModal({ onClose, onCreated, returnFocusRef }) {
  const id = useId();
  const nameRef = useRef(null);
  const descriptionRef = useRef(null);
  const retryRef = useRef(null);
  const keepEditingRef = useRef(null);
  const messageRef = useRef(null);
  const pending = useRef(false);
  const allowLeave = useRef(false);
  const attempt = useRef(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [credential] = useState(() => getSessionTag());
  const [notice, setNotice] = useState(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = Boolean(name || description);
  const [busy, setBusy] = useState(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation, historyAction }) =>
      !allowLeave.current &&
      getSessionTag() === credential &&
      (dirty || pending.current) &&
      (historyAction === "POP" || currentLocation.pathname !== nextLocation.pathname),
  );
  const blocked = blocker.state === "blocked";
  const discarding = confirmDiscard || (blocked && !busy);

  useEffect(() => {
    if (!dirty && !busy) return;
    const beforeUnload = (event) => {
      if (allowLeave.current || getSessionTag() !== credential) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, busy, credential]);

  useEffect(() => {
    if (blocked && busy) blocker.reset();
  }, [blocked, busy, blocker]);

  useEffect(() => {
    if (discarding) keepEditingRef.current?.focus();
    else if (!busy) {
      if (notice?.retry) retryRef.current?.focus();
      else if (notice?.fields?.name) nameRef.current?.focus();
      else if (notice?.fields?.description) descriptionRef.current?.focus();
      else if (notice?.message) messageRef.current?.focus();
    }
  }, [busy, discarding, notice]);

  function close() {
    allowLeave.current = true;
    if (blocked) {
      onClose({ navigating: true });
      blocker.proceed();
    } else onClose();
  }

  function keepEditing() {
    setConfirmDiscard(false);
    if (blocked) blocker.reset();
    requestAnimationFrame(() => (notice?.retry ? retryRef : nameRef).current?.focus());
  }

  function requestClose() {
    if (pending.current) return;
    if (discarding) keepEditing();
    else if (dirty) setConfirmDiscard(true);
    else close();
  }

  async function submit(event) {
    event.preventDefault();
    if (pending.current || discarding) return;
    if (!attempt.current) {
      const { fields, errors } = validateSchemeCreation(name, description);
      if (Object.keys(errors).length) {
        setNotice({ fields: errors });
        return;
      }
      attempt.current = { fields, key: crypto.randomUUID() };
    }
    pending.current = true;
    setBusy(true);
    setNotice(null);

    try {
      const { fields, key } = attempt.current;
      const created = await createScheme(fields, key);
      if (getSessionTag() !== credential) return;
      void refreshAdminData("schemes");
      allowLeave.current = true;
      onCreated(created);
    } catch (error) {
      const failure = schemeCreationFailure(error);
      if (!failure.retry) attempt.current = null;
      setNotice(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <FormDialog title="Create Scheme" close={requestClose} returnFocusRef={returnFocusRef}>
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
              <button type="button" className="scheme-button scheme-button--danger" onClick={close}>
                Discard
              </button>
            </div>
          </section>
        )}
        {!discarding && (
          <form className="grid gap-4" noValidate onSubmit={submit}>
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
                aria-describedby={notice?.fields?.name ? `${id}-name-error` : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setNotice(null);
                }}
              />
              {notice?.fields?.name && (
                <span id={`${id}-name-error`} className="scheme-create-modal__error" role="alert">
                  {notice.fields.name}
                </span>
              )}
            </div>
            <div className="scheme-field">
              <label htmlFor={`${id}-desc`}>
                Description <span className="scheme-manager__muted font-normal">(optional)</span>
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
                aria-describedby={notice?.fields?.description ? `${id}-desc-error` : undefined}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setNotice(null);
                }}
              />
              {notice?.fields?.description && (
                <span id={`${id}-desc-error`} className="scheme-create-modal__error" role="alert">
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
