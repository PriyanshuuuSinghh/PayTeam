import {
  UserRound,
  Pencil,
  Plus,
  Landmark,
  ShieldCheck,
  ArrowRight,
} from "lucide-react";
import {
  bankRowAction,
  dmtStatusBadge,
  verificationStatus,
} from "./bankVerificationRules.js";

function RestrictedBanks({ rows }) {
  return (
    <div className="dmt-bank-table-wrap">
      <table className="dmt-bank-table">
        <thead>
          <tr>
            <th scope="col">Bank &amp; account</th>
            <th scope="col">Status</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((bank) => {
            const { label, tone } =
              bank.status !== "VERIFIED"
                ? { label: "Saved", tone: "Pending" }
                : dmtStatusBadge(bank);
            return (
              <tr key={bank.id} data-bank-id={bank.id}>
                <td data-label="Bank & account">
                  <span className="dmt-bank-primary">
                    {bank.bankName || "Saved bank"}
                  </span>
                  <span className="dmt-bank-secondary">
                    {bank.maskedAccount}
                  </span>
                </td>
                <td data-label="Status">
                  <span className="ptg-status" data-status={tone}>
                    {label}
                  </span>
                </td>
                <td data-label="Action">
                  <div className="flex flex-wrap gap-2">
                    <span className="text-sm text-[var(--payteam-muted)]">
                      KYC required
                    </span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function RecipientBanks({
  recipient,
  banks,
  busy,
  focusRequest,
  banksHeading,
  addBankTrigger,
  savedAction,
  onChangeRecipient,
  onAction,
  primary,
}) {
  const { data, loading, restricted, searched } = recipient;
  const {
    rows,
    verificationAvailable,
    submissionEnabled,
    verificationError,
    verifying,
    verifiedDetails,
    setRemovingBankId,
    openAddBank,
  } = banks;
  return (
    <section className="ptg-panel pt-pay-payout-banks pt-pay-step-enter space-y-4">
      <div className="pt-pay-payout-recipient" aria-label="Selected recipient">
        <span className="pt-pay-payout-account-icon" aria-hidden="true">
          <UserRound size={23} strokeWidth={1.7} />
        </span>
        <div className="pt-pay-payout-recipient-details">
          <p className="pt-pay-payout-detail-label">Recipient</p>
          <p className="break-words font-semibold">
            {searched || "Mobile unavailable"}
          </p>
          {data.recipientDetails && (
            <p className="text-sm text-[var(--payteam-muted)]">
              {data.recipientDetails.fullName}
              {data.recipientDetails.city
                ? ` · ${data.recipientDetails.city}`
                : ""}
            </p>
          )}
        </div>
        <button
          className="ptg-pill pt-pay-payout-change"
          aria-label="Change recipient"
          type="button"
          disabled={busy}
          onClick={onChangeRecipient}
        >
          <Pencil size={14} aria-hidden="true" />
          Change
        </button>
      </div>
      <header className="pt-pay-payout-bank-heading">
        <div>
          <h2
            ref={banksHeading}
            tabIndex={-1}
            className="text-xl font-semibold"
          >
            Saved bank accounts
          </h2>
          <p className="pt-pay-payout-detail-label">
            {rows.length} saved {rows.length === 1 ? "account" : "accounts"}
          </p>
        </div>
        <button
          ref={addBankTrigger}
          className={`${primary} pt-pay-payout-add-bank`}
          type="button"
          disabled={busy || loading || restricted}
          onClick={openAddBank}
        >
          <Plus size={17} aria-hidden="true" />
          Add bank
        </button>
      </header>
      {verificationError && !verifying && !verifiedDetails && (
        <p role="alert" className="text-[var(--payteam-error)]">
          {verificationError}
        </p>
      )}
      {rows.length ? (
        restricted ? (
          <RestrictedBanks rows={rows} />
        ) : (
          <ul
            className="pt-pay-payout-account-grid"
            aria-label="Saved bank accounts"
          >
            {rows.map((bank) => {
              const proposedAction = bankRowAction(bank);
              const canVerify = verificationAvailable && submissionEnabled;
              const action =
                ["Verify bank", "Verify again"].includes(proposedAction) &&
                !canVerify
                  ? null
                  : proposedAction;
              const { label, tone } = dmtStatusBadge(bank);
              const holder = bank.accountHolderName
                ? bank.status === "VERIFIED"
                  ? bank.accountHolderName
                  : `Provisional: ${bank.accountHolderName}`
                : "Not provided";
              const explanation =
                !action && bank.status !== "VERIFIED"
                  ? proposedAction === "Verify bank" && !canVerify
                    ? verificationAvailable
                      ? "Live bank verification is unavailable right now."
                      : "Bank verification is unavailable under this DMT scheme."
                    : verificationStatus(bank)
                  : "";
              return (
                <li
                  key={bank.id}
                  data-bank-id={bank.id}
                  className="pt-pay-payout-account"
                >
                  <div className="pt-pay-payout-account-heading">
                    <span
                      className="pt-pay-payout-account-icon"
                      aria-hidden="true"
                    >
                      <Landmark size={24} strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0">
                      <h3>{bank.bankName || "Saved bank"}</h3>
                      <p className="pt-pay-payout-detail-label">
                        {bank.maskedAccount}
                      </p>
                    </div>
                    <span className="ptg-status" data-status={tone}>
                      {bank.status === "VERIFIED" && (
                        <ShieldCheck size={14} aria-hidden="true" />
                      )}
                      {label}
                    </span>
                  </div>
                  <dl className="pt-pay-payout-account-details">
                    <div>
                      <dt>Account holder</dt>
                      <dd>{holder}</dd>
                    </div>
                    <div>
                      <dt>IFSC code</dt>
                      <dd>{bank.ifsc || "Unavailable"}</dd>
                    </div>
                  </dl>
                  {explanation && (
                    <p className="pt-pay-payout-detail-label">{explanation}</p>
                  )}
                  <div className="pt-pay-payout-bank-actions">
                    {action ? (
                      <button
                        ref={
                          bank.id === focusRequest?.target
                            ? savedAction
                            : undefined
                        }
                        className={
                          ["Pay now", "Verify bank", "Verify again"].includes(
                            action,
                          )
                            ? primary
                            : "ptg-pill"
                        }
                        type="button"
                        disabled={busy || loading}
                        onClick={(event) =>
                          onAction(action, bank, event.currentTarget)
                        }
                      >
                        {action}
                        {action === "Pay now" && (
                          <ArrowRight size={16} aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      bank.attempt?.status !== "UNKNOWN" && (
                        <span aria-label="No action available">—</span>
                      )
                    )}
                    {bank.status === "NOT_VERIFIED" &&
                      bank.attempt?.status === "UNKNOWN" && (
                        <button
                          className="ptg-pill"
                          type="button"
                          disabled={busy || loading}
                          onClick={() => setRemovingBankId(bank.id)}
                        >
                          Remove bank
                        </button>
                      )}
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <p
          className="rounded-xl border border-dashed border-current/25 p-5 text-sm"
          role="status"
        >
          {restricted
            ? "No saved bank accounts for this recipient."
            : "No banks saved yet. Add a bank account to continue."}
        </p>
      )}
    </section>
  );
}
