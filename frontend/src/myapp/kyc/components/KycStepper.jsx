import { Check, Lock } from "lucide-react";

export function KycStepper({
  title = "Complete your KYC",
  steps,
  currentStep,
  completedSteps = [],
  onSelectStep,
  lockedBeforeStep = 1,
  isSubmitted,
}) {
  const completedCount = steps.filter((step) =>
    completedSteps.includes(step.id),
  ).length;
  const progress = steps.length
    ? Math.round((completedCount / steps.length) * 100)
    : 0;

  return (
    <aside className="pk-panel pk-stepper" aria-label="KYC verification steps">
      <h1 className="pk-stepper-title">{title}</h1>
      <div className="pk-progress-head">
        <h2>Verification progress</h2>
        <div className="pk-progress-summary">
          <p>
            {completedCount} of {steps.length} completed
          </p>
          <span aria-hidden="true">{progress}%</span>
        </div>
        <div
          className="pk-progress"
          role="progressbar"
          aria-label="KYC verification progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-valuetext={`${completedCount} of ${steps.length} completed`}
        >
          <span style={{ transform: `scaleX(${progress / 100})` }} />
        </div>
      </div>
      <ol className="pk-step-list">
        {steps.map((step) => {
          const done = completedSteps.includes(step.id);
          const current = !isSubmitted && step.id === currentStep;
          const allowed =
            !isSubmitted &&
            step.id >= lockedBeforeStep &&
            steps
              .filter((item) => item.id < step.id)
              .every((item) => completedSteps.includes(item.id));
          return (
            <li key={step.id} className="pk-step-list-item">
              <button
                type="button"
                className={`pk-step-nav${current ? " pk-current" : ""}${done ? " pk-done" : ""}`}
                disabled={!allowed}
                aria-current={current ? "step" : undefined}
                aria-label={`${step.name}, ${done ? "completed" : current ? "current step" : allowed ? "available" : "locked"}`}
                onClick={() => onSelectStep(step.id)}
              >
                <span className="pk-step-nav-icon">
                  {done ? <Check size={17} /> : <span>{step.id}</span>}
                </span>
                <span className="pk-step-nav-label">{step.name}</span>
                {!done && !allowed && (
                  <Lock className="pk-step-lock" size={13} />
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

export default KycStepper;
