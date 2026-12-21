import { useState, useEffect, useRef } from "react";
import {
  lookupRecipient,
  readRecipient,
  registerRecipient,
} from "../dmtApi.js";
import { normalizeRecipientNumber } from "../utils/dmtValidation.js";
import { dmtError } from "../utils/dmtErrors.js";
import {
  readRecentRecipients,
  rememberRecentRecipient,
  rememberRecipientNumber,
  rememberedRecipientNumber,
  syncRecipientSession,
} from "./recipientStorage.js";

export default function useRecipient({
  user,
  sessionTag,
  params,
  setParams,
  run,
  setError,
  setNotice,
  requestFocus,
  pending,
  onLookup,
  onClear,
}) {
  const recentRecipients = readRecentRecipients(user?.id, sessionTag);
  useEffect(() => {
    syncRecipientSession(user?.id, sessionTag);
  }, [user?.id, sessionTag]);

  const recipientId = params.get("recipient");
  const [loaded, setLoaded] = useState(null);
  const [revision, setRevision] = useState(0);
  const responseSnapshot = useRef(null);
  useEffect(() => {
    if (!recipientId) return;
    const response = responseSnapshot.current;
    if (
      response?.recipientId === recipientId &&
      response.sessionTag === sessionTag &&
      response.revision === revision
    ) {
      responseSnapshot.current = null;
      return;
    }
    const controller = new AbortController();
    readRecipient(recipientId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setLoaded((previous) => ({
            recipientId,
            sessionTag,
            revision,
            data,
            recipientNumber:
              previous?.recipientId === recipientId &&
              previous?.sessionTag === sessionTag
                ? previous.recipientNumber
                : rememberedRecipientNumber(recipientId),
          }));
      },
      (error) => {
        if (!controller.signal.aborted)
          setLoaded((previous) => ({
            recipientId,
            sessionTag,
            revision,
            error,
            recipientNumber:
              previous?.recipientId === recipientId &&
              previous?.sessionTag === sessionTag
                ? previous.recipientNumber
                : undefined,
          }));
      },
    );
    return () => controller.abort();
  }, [recipientId, sessionTag, revision]);
  const [registering, setRegistering] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [registrationFieldErrors, setRegistrationFieldErrors] = useState({});
  const [registrationValues, setRegistrationValues] = useState({
    fullName: "",
    city: "",
    dateOfBirth: "",
  });
  const [mobile, setMobile] = useState("");
  const [mobileError, setMobileError] = useState("");
  const [editingRecipient, setEditingRecipient] = useState(false);
  const lookupSequence = useRef(0);
  const snapshot =
    loaded?.recipientId === recipientId && loaded?.sessionTag === sessionTag
      ? loaded
      : null;
  const loading = Boolean(recipientId && snapshot?.revision !== revision);
  const data = snapshot?.data;
  const searched = snapshot?.recipientNumber;
  const kycReason = data?.capabilities?.financialKycReason;
  const restricted = Boolean(kycReason);
  const recipientStep = editingRecipient || !data?.recipientId;
  function showRecipient(value, recipientNumber) {
    const nextRevision = revision + 1;
    setRevision(nextRevision);
    const response = {
      recipientId: value.recipientId,
      sessionTag,
      revision: nextRevision,
      data: value,
      recipientNumber,
    };
    rememberRecipientNumber(value.recipientId, recipientNumber);
    rememberRecentRecipient(user?.id, sessionTag, value, recipientNumber);
    responseSnapshot.current = response;
    setLoaded(response);
    if (
      value.recipientId !== recipientId ||
      (!value.recipientId && recipientId)
    )
      setParams(value.recipientId ? { recipient: value.recipientId } : {});
  }

  function lookup(event) {
    event.preventDefault();
    findRecipient(mobile);
  }

  function findRecipient(input) {
    const number = normalizeRecipientNumber(input);
    if (!number) {
      setMobileError("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    setMobileError("");
    const sequence = ++lookupSequence.current;
    void run(
      async () => {
        const result = await lookupRecipient(number);
        if (sequence !== lookupSequence.current) return;
        onLookup();
        setRegistering(
          !result.recipientId && !result.capabilities?.financialKycReason,
        );
        if (!result.recipientId)
          setRegistrationValues((current) =>
            current.mobile === number
              ? current
              : { fullName: "", city: "", dateOfBirth: "", mobile: number },
          );
        setRegistrationError("");
        setRegistrationFieldErrors({});
        setEditingRecipient(false);
        showRecipient(result, number);
        if (result.recipientId) requestFocus("banks");
      },
      (failure) => {
        if (sequence === lookupSequence.current) setError(dmtError(failure));
      },
    );
  }

  function register(details) {
    setRegistrationError("");
    setRegistrationFieldErrors({});
    void run(
      async () => {
        let recipient;
        try {
          recipient = await registerRecipient(details);
        } catch (failure) {
          if (
            failure?.response?.data?.code !== "DMT_RECIPIENT_ALREADY_REGISTERED"
          )
            throw failure;
          recipient = await lookupRecipient(details.recipientNumber);
          if (!recipient?.recipientId) throw failure;
        }
        setRegistering(false);
        showRecipient(recipient, details.recipientNumber);
        requestFocus("banks");
        setNotice("Recipient registered. You can add a bank now.");
      },
      (failure) => {
        const code = failure?.response?.data?.code;
        const fieldName =
          code === "DMT_RECIPIENT_NAME_INVALID"
            ? "fullName"
            : code === "DMT_RECIPIENT_CITY_INVALID"
              ? "city"
              : code === "DMT_RECIPIENT_DOB_INVALID"
                ? "dateOfBirth"
                : "";
        if (fieldName)
          setRegistrationFieldErrors({ [fieldName]: dmtError(failure) });
        else setRegistrationError(dmtError(failure));
      },
    );
  }

  function changeMobile(value, invalidate = true) {
    setMobile(value);
    setMobileError("");
    if (invalidate) lookupSequence.current++;
    setError("");
    setNotice("");
    setLoaded(null);
    setRegistrationValues({
      fullName: "",
      city: "",
      dateOfBirth: "",
    });
    setRegistering(false);
    setRegistrationError("");
    setRegistrationFieldErrors({});
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("recipient");
        next.delete("bank");
        return next;
      },
      { replace: true },
    );

    onClear();
  }
  function selectRecent(number) {
    if (pending.current) return;
    setMobile(number);
    findRecipient(number);
  }
  return {
    recipientId,
    data,
    snapshot,
    revision,
    setRevision,
    loading,
    searched,
    showRecipient,
    restricted,
    kycReason,
    recipientStep,
    editingRecipient,
    setEditingRecipient,
    registering,
    recentRecipients,
    selectRecent,
    lookup,
    changeMobile,
    mobile,
    mobileError,
    registration: {
      values: registrationValues,
      fieldErrors: registrationFieldErrors,
      onChange: setRegistrationValues,
      onSave: register,
      error: registrationError,
      onClose: () => setRegistering(false),
    },
  };
}
