import { Check, Lock } from "lucide-react";

export function KycStepper({ steps, currentStep, completedSteps = [], onSelectStep, lockedBeforeStep = 1, isSubmitted }) {
  return (
    <aside className="pk-panel pk-stepper" aria-label="KYC verification steps">
      <h2 className="pk-stepper-title">KYC Verification</h2>
      <ol className="pk-step-list">
        {steps.map((step) => {
          const done = completedSteps.includes(step.id);
          const current = !isSubmitted && step.id === currentStep;
          const allowed = !isSubmitted && step.id >= lockedBeforeStep && steps.filter((item) => item.id < step.id).every((item) => completedSteps.includes(item.id));
          const Icon = done ? Check : allowed ? step.icon : Lock;
          return (
            <li key={step.id} className="pk-step-list-item">
              <button type="button" className={`pk-step-nav${current ? " pk-current" : ""}${done ? " pk-done" : ""}`} disabled={!allowed} aria-current={current ? "step" : undefined} aria-label={`${step.name}, ${done ? "completed" : current ? "current step" : allowed ? "available" : "locked"}`} onClick={() => onSelectStep(step.id)}>
                <span className="pk-step-nav-icon">{done ? <Check size={17}/> : <span>{step.id}</span>}</span>
                <span className="pk-step-nav-label">{step.name}</span>
                {!done && !allowed && <Lock className="pk-step-lock" size={13}/>}
              </button>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

export default KycStepper;
