import { Building2, CheckCircle2, Pencil, RefreshCw } from "lucide-react";
import { KycDisclosure, KycUnavailable } from "../components/KycDisclosure";

export function Step4BankDetails({
  enabled,
  disclosure,
  formData,
  onChange,
  isVerified,
  busy,
  preview,
  error,
  onVerify,
  onEdit,
}) {
  if (!enabled && !isVerified)
    return <KycUnavailable title="Bank verification" />;
  const result = isVerified
    ? {
        accountHolderName: formData.accountHolderName,
        bankName: formData.bankName,
        ifscCode: formData.ifscCode,
        maskedNumber: formData.accountNumber,
      }
    : preview
      ? { ...preview, maskedNumber: `••••••••${preview.accountNumberLast4}` }
      : null;
  const account = formData.accountNumber || "";
  const confirmation = formData.confirmAccountNumber || "";
  const ifsc = (formData.ifscCode || "").trim().toUpperCase();
  const valid =
    /^\d{9,18}$/.test(account) &&
    account === confirmation &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc);
  return (
    <section className="pk-verification" aria-live="polite">
      <span className="pk-verification-icon">
        {result ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <Building2 aria-hidden="true" />
        )}
      </span>
      <h3>{result ? "Bank account verified" : "Verify your bank account"}</h3>
      <p>
        {isVerified
          ? "Your verified bank details have been saved."
          : preview
            ? "Check the account-holder name and bank details before continuing. Your account has not been saved yet."
            : "Enter the account number and IFSC for account verification."}
      </p>
      {result ? (
        <>
          <div className="pk-panel pk-upload w-full text-left">
            <h4>Verification successful</h4>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <dt>Account holder</dt>
                <dd className="font-semibold break-words">
                  {result.accountHolderName || "Not available"}
                </dd>
              </div>
              <div>
                <dt>Bank name</dt>
                <dd className="font-semibold break-words">
                  {result.bankName || "Not available"}
                </dd>
              </div>
              <div>
                <dt>Account number</dt>
                <dd className="font-semibold">
                  {result.maskedNumber || "Number hidden"}
                </dd>
              </div>
              <div>
                <dt>IFSC</dt>
                <dd className="font-semibold">
                  {result.ifscCode || "Not available"}
                </dd>
              </div>
            </dl>
          </div>
          {!isVerified && (
            <button
              type="button"
              className="pk-secondary"
              disabled={busy}
              onClick={onEdit}
            >
              <Pencil size={16} /> Edit bank details
            </button>
          )}
          <p>
            {isVerified
              ? "Click Continue to Step 5 when you are ready."
              : "If these details are correct, click Continue to Step 5 to save them."}
          </p>
        </>
      ) : (
        <>
          <div className="pk-fields">
            <label className="pk-field">
              Account number
              <input
                inputMode="numeric"
                autoComplete="off"
                maxLength={18}
                value={account}
                onChange={(e) =>
                  onChange("accountNumber", e.target.value.replace(/\D/g, ""))
                }
                disabled={busy}
              />
            </label>
            <label className="pk-field">
              Confirm account number
              <input
                inputMode="numeric"
                autoComplete="off"
                maxLength={18}
                value={confirmation}
                onChange={(e) =>
                  onChange(
                    "confirmAccountNumber",
                    e.target.value.replace(/\D/g, ""),
                  )
                }
                disabled={busy}
              />
            </label>
            <label className="pk-field">
              IFSC code
              <input
                autoComplete="off"
                maxLength={11}
                value={formData.ifscCode || ""}
                onChange={(e) =>
                  onChange("ifscCode", e.target.value.toUpperCase())
                }
                disabled={busy}
              />
            </label>
          </div>
          {confirmation && account !== confirmation && (
            <p className="pk-error">Account numbers do not match.</p>
          )}
          <KycDisclosure
            text={disclosure}
            checked={formData.bankConsent}
            onChange={(v) => onChange("bankConsent", v)}
            disabled={busy}
          />
          <button
            type="button"
            className="pk-primary"
            disabled={busy || !valid || !formData.bankConsent}
            onClick={onVerify}
          >
            {busy ? (
              <>
                <RefreshCw size={16} className="animate-spin" /> Verifying…
              </>
            ) : (
              "Verify Bank Account"
            )}
          </button>
        </>
      )}
      {error && (
        <p className="pk-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
export default Step4BankDetails;
