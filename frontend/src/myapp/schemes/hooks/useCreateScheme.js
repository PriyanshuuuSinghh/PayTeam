import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { getSessionTag } from "../../../api/sessionState";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { createScheme } from "../schemeApi.js";
import {
  schemeCreationFailure,
  validateSchemeCreation,
} from "../utils/schemeCreationForm.js";

export function useCreateScheme({ onClose, onCreated }) {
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
      (historyAction === "POP" ||
        currentLocation.pathname !== nextLocation.pathname),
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
    requestAnimationFrame(() =>
      (notice?.retry ? retryRef : nameRef).current?.focus(),
    );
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

  return {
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
  };
}
