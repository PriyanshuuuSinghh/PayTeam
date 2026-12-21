import { Check, ClipboardCheck, Landmark, UserRound } from "lucide-react";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";

const progressIcons = [UserRound, Landmark, ClipboardCheck];

export default function DmtLayout({ step, kycReason, children }) {
  return (
    <div
      className="pt-pay-workspace pt-pay-wizard pt-pay-payout"
      data-step={step}
    >
      <header className="pt-pay-payout-heading">
        <SeamlessBack to="/user/dashboard" label="Back to dashboard" />
        <div>
          <div className="pt-pay-eyebrow">PAYTEAM / PAYOUT</div>
          <h1>Payout</h1>
          <p>Send money to a saved recipient using their mobile number.</p>
        </div>
      </header>
      <nav className="pt-pay-wizard-progress" aria-label="Payout progress">
        <ol>
          {["Recipient", "Bank account", "Review"].map((label, index) => {
            const currentStep = step === "Bank" ? "Bank account" : step;
            const active = currentStep === label;
            const StepIcon = progressIcons[index];
            const complete =
              ["Recipient", "Bank account", "Review"].indexOf(currentStep) >
              index;
            return (
              <li
                key={label}
                aria-current={active ? "step" : undefined}
                data-active={active}
                data-complete={complete}
              >
                <span className="pt-pay-wizard-number" aria-hidden="true">
                  {complete ? <Check size={18} /> : <StepIcon size={18} />}
                </span>
                <span>{label}</span>
              </li>
            );
          })}
        </ol>
      </nav>
      {kycReason && (
        <div
          className="rounded-xl border border-current/20 bg-[var(--payteam-field)] p-4 text-sm"
          role="status"
        >
          <p className="font-semibold">Complete KYC to send money</p>
          <p className="mt-1">
            {kycReason === "REVERIFICATION_REQUIRED"
              ? "Contact support to verify your identity again."
              : kycReason === "BANK_VERIFICATION_REQUIRED"
                ? "Verify your own bank account in KYC before sending money."
                : kycReason === "AGREEMENT_REQUIRED"
                  ? "Contact support to review and accept the current customer agreement."
                  : "Contact support to review your KYC."}
          </p>
          <p className="mt-1">
            You can still look up recipients and view saved accounts.
          </p>
        </div>
      )}
      {children}
    </div>
  );
}
