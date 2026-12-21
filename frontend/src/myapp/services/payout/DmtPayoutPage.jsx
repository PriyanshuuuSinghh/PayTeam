import { useEffect, useRef, useState } from "react";

import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/useAuth.js";
import DmtLayout from "./DmtLayout";
import RecipientLookup from "./recipient/RecipientLookup";
import DmtRecipientForm from "./recipient/DmtRecipientForm";
import useRecipient from "./recipient/useRecipient";
import RecipientBanks from "./bank/RecipientBanks";
import BankVerificationDialog from "./bank/BankVerificationDialog";
import useBankVerification from "./bank/useBankVerification";
import PayoutTransferDialog from "./transfer/PayoutTransferDialog";
import usePayoutTransfer from "./transfer/usePayoutTransfer";
import { dmtError } from "./utils/dmtErrors.js";
import "../add-money/addMoney.css";
import "./payout.css";

const field = "pt-pay-payout-field w-full rounded-xl px-3 py-2.5";
const primary = "pt-pay-primary";
export default function DmtPayoutPage() {
  const { sessionTag, user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [focusRequest, setFocusRequest] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const rowTrigger = useRef(null);
  const recipientTrigger = useRef(null);
  const addBankTrigger = useRef(null);
  const mobileInput = useRef(null);
  const banksHeading = useRef(null);
  const bankSearchInput = useRef(null);
  const savedAction = useRef(null);
  const focused = useRef(null);
  const requestFocus = (target) => setFocusRequest({ target });

  // All three workflows share a single synchronous lock, including before React renders busy.

  async function run(
    work,
    onFailure = (failure) => setError(dmtError(failure)),
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (failure) {
      onFailure(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const recipient = useRecipient({
    user,
    sessionTag,
    params,
    setParams,
    run,
    setError,
    setNotice,
    requestFocus,
    pending,
    onLookup() {
      transfer.openBank("");
      banks.resetBank();
    },
    onClear() {
      banks.resetBank(true);
      transfer.resetSelection();
    },
  });
  const banks = useBankVerification({
    recipient,
    sessionTag,
    run,
    busy,
    setError,
    setNotice,
    requestFocus,
  });
  const transfer = usePayoutTransfer({
    recipient,
    rows: banks.rows,
    sessionTag,
    user,
    params,
    setParams,
    navigate,
    run,
    setError,
    setNotice,
  });
  const {
    recipientId,
    loading,
    snapshot,
    recipientStep,
    searched,
    registering,
    restricted,
    editingRecipient,
    kycReason,
    setRevision,
  } = recipient;
  const { verifying, verifiedDetails } = banks;
  const { selected } = transfer;
  const step = selected ? "Review" : recipientStep ? "Recipient" : "Bank";
  useEffect(() => {
    if (
      !focusRequest ||
      focused.current === focusRequest ||
      busy ||
      loading ||
      verifiedDetails
    )
      return;
    const frame = requestAnimationFrame(() => {
      const { target } = focusRequest;
      const destination =
        target === "recipient"
          ? mobileInput.current
          : savedAction.current?.disabled
            ? banksHeading.current
            : (savedAction.current ?? banksHeading.current);
      destination?.focus({ preventScroll: true });
      destination?.scrollIntoView({ block: "nearest" });
      if (document.activeElement === destination)
        focused.current = focusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, busy, loading, recipientId, verifiedDetails]);

  function handleBankAction(action, bank, trigger) {
    setError("");
    setNotice("");
    banks.setVerificationError("");
    rowTrigger.current = trigger;
    if (action === "Pay now") transfer.openBank(bank.id);
    else banks.handleBankAction(action, bank);
  }

  return (
    <DmtLayout
      step={step}
      kycReason={!loading && !editingRecipient ? kycReason : null}
    >
      {recipientStep && !loading && (
        <RecipientLookup
          recipient={recipient}
          busy={busy}
          error={error}
          mobileInput={mobileInput}
          recipientTrigger={recipientTrigger}
          onBack={() => {
            recipient.setEditingRecipient(false);
            setError("");
            requestFocus("banks");
          }}
        />
      )}
      {loading && (
        <p className="ptg-panel" role="status">
          Loading saved banks…
        </p>
      )}
      {error && !verifying && !selected && !verifiedDetails && (
        <p className="ptg-panel" role="alert">
          {error}
        </p>
      )}
      {notice && !selected && (
        <p className="text-sm font-medium" role="status">
          {notice}
        </p>
      )}
      {snapshot?.error && !loading && (
        <div className="ptg-panel space-y-2">
          <p role="alert">{dmtError(snapshot.error)}</p>
          <button
            className="ptg-pill"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            Retry loading saved banks
          </button>
        </div>
      )}

      {!recipientStep && (
        <RecipientBanks
          recipient={recipient}
          banks={banks}
          busy={busy}
          primary={primary}
          banksHeading={banksHeading}
          addBankTrigger={addBankTrigger}
          focusRequest={focusRequest}
          savedAction={savedAction}
          onAction={handleBankAction}
          onChangeRecipient={() => {
            recipient.setEditingRecipient(true);
            setError("");
            setNotice("");
            banks.setVerificationError("");
            requestFocus("recipient");
          }}
        />
      )}
      {selected && (
        <PayoutTransferDialog
          transfer={transfer}
          busy={busy}
          error={error}
          notice={notice}
          rowTrigger={rowTrigger}
          primary={primary}
          field={field}
        />
      )}
      <BankVerificationDialog
        banks={banks}
        recipient={recipient}
        busy={busy}
        error={error}
        primary={primary}
        field={field}
        rowTrigger={rowTrigger}
        addBankTrigger={addBankTrigger}
        bankSearchInput={bankSearchInput}
        onChangeRecipient={() => {
          banks.closeBankPanel();
          banks.setBankError("");
          recipient.setEditingRecipient(true);
          setError("");
          requestFocus("recipient");
        }}
      />
      {!restricted && registering && searched && (
        <DmtRecipientForm
          key={searched}
          mobile={searched}
          {...recipient.registration}
          onClose={() => {
            if (!busy) recipient.registration.onClose();
          }}
          busy={busy}
          field={field}
          primary={primary}
          returnFocusRef={recipientTrigger}
        />
      )}
    </DmtLayout>
  );
}
