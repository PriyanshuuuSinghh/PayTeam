import FormDialog from "../../../../components/workspace/FormDialog";
import { formatDmtPaise } from "../utils/dmtFormatters.js";
import { rememberedRecipientNumber } from "../recipient/recipientStorage.js";
import BankDetails from "./BankDetails";
import DmtVerificationOffer from "./DmtVerificationOffer";
import DmtBankForm from "./DmtBankForm";

export default function BankVerificationDialog({
  banks,
  recipient,
  busy,
  error,
  primary,
  field,
  rowTrigger,
  addBankTrigger,
  bankSearchInput,
  onChangeRecipient,
}) {
  const { data, recipientId, searched, loading } = recipient;
  const {
    removingBank,
    setRemovingBankId,
    removeUnknownBank,
    verifying,
    verifiedDetails,
    verificationError,
    verificationFee,
    submissionEnabled,
    verificationAvailable,
    closeBankPanel,
    submitVerification,
    resolveVerification,
    refreshVerification,
    recheckFee,
    addingBank,
    bankError,
    add,
  } = banks;
  return (
    <>
      {removingBank && (
        <FormDialog
          title="Remove saved bank"
          returnFocusRef={rowTrigger}
          close={() => {
            if (!busy) setRemovingBankId(null);
          }}
        >
          <div className="ptg-dialog-inner space-y-3">
            <h2>Remove saved bank?</h2>
            <BankDetails bank={removingBank} />
            <p>
              This hides the bank from your saved list and keeps the earlier
              verification record. Choose Verify again instead if you want to
              use this same account; removing it does not reset verification.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className={primary}
                type="button"
                disabled={busy}
                onClick={removeUnknownBank}
              >
                {busy ? "Removing…" : "Remove bank"}
              </button>
              <button
                className="ptg-pill"
                type="button"
                disabled={busy}
                onClick={() => setRemovingBankId(null)}
              >
                Keep bank
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </div>
        </FormDialog>
      )}
      {verifying && (
        <FormDialog
          title="Verify bank"
          drawer
          returnFocusRef={rowTrigger}
          close={closeBankPanel}
        >
          <div className="ptg-dialog-inner space-y-3">
            <h2 className="text-lg font-semibold">Verify bank</h2>
            <BankDetails bank={verifying} />
            <p>
              {verifying.attempt?.status === "UNKNOWN"
                ? "The earlier result could not be confirmed. This sends a new verification request. Your PayTeam wallet is charged only if you accept a verified result."
                : "Saving a bank is free. Your wallet is charged once only if verification succeeds and you accept the returned name."}
            </p>
            {submissionEnabled && verificationAvailable && (
              <p role={verificationFee?.error ? "alert" : "status"}>
                {verificationFee?.bankId === verifying.id && verificationFee.fee
                  ? `Your wallet will be debited ${formatDmtPaise(verificationFee.fee.chargePaise)} if you accept.`
                  : verificationFee?.error ||
                    (verificationError
                      ? ""
                      : "Checking the current verification charge…")}
              </p>
            )}
            {verificationFee?.fee && !verificationFee.fee.sufficientFunds && (
              <p role="alert">
                Insufficient MAIN wallet balance for bank verification. Add
                funds before submitting.
              </p>
            )}
            {!submissionEnabled && (
              <p>
                Live verification is unavailable. No verification request will
                be sent.
              </p>
            )}
            {verificationError && <p role="alert">{verificationError}</p>}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primary}
                disabled={
                  busy ||
                  !verificationAvailable ||
                  !submissionEnabled ||
                  verificationFee?.bankId !== verifying.id ||
                  !verificationFee.fee?.sufficientFunds
                }
                onClick={submitVerification}
              >
                {busy
                  ? "Verifying…"
                  : verifying.attempt?.status === "UNKNOWN"
                    ? "Verify again"
                    : "Submit bank verification"}
              </button>
              {(verificationError ||
                verificationFee?.error ||
                verificationFee?.fee?.sufficientFunds === false) && (
                <button
                  type="button"
                  className="ptg-pill"
                  disabled={busy}
                  onClick={recheckFee}
                >
                  Recheck verification charge
                </button>
              )}
              <button
                type="button"
                className="ptg-pill"
                disabled={busy}
                onClick={closeBankPanel}
              >
                Cancel
              </button>
            </div>
          </div>
        </FormDialog>
      )}
      {verifiedDetails && (
        <DmtVerificationOffer
          bank={verifiedDetails}
          primary={primary}
          busy={busy}
          error={verificationError}
          returnFocusRef={rowTrigger}
          onDecision={resolveVerification}
          onCheckStatus={() => refreshVerification(verifiedDetails.id)}
          onClose={closeBankPanel}
        />
      )}
      {data && addingBank && recipientId && (
        <FormDialog
          title="Add bank"
          drawer
          returnFocusRef={addBankTrigger}
          initialFocusRef={bankSearchInput}
          close={closeBankPanel}
        >
          <DmtBankForm
            key={recipientId}
            onSave={add}
            field={field}
            primary={primary}
            recipientNumber={searched || rememberedRecipientNumber(recipientId)}
            recipientDetails={data.recipientDetails}
            busy={busy || loading}
            error={bankError}
            bankSearchRef={bankSearchInput}
            onBack={closeBankPanel}
            onChangeRecipient={onChangeRecipient}
          />
        </FormDialog>
      )}
    </>
  );
}
