import { useRef, useState } from "react";
import FormDialog from "../../../../components/workspace/FormDialog";

export default function DmtRecipientForm({
  mobile,
  values,
  fieldErrors = {},
  onChange,
  onClose,
  onSave,
  error,
  busy,
  field,
  primary,
  returnFocusRef,
}) {
  const nameRef = useRef(null);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const set = (key) => (event) =>
    onChange((current) => ({ ...current, mobile, [key]: event.target.value }));
  return (
    <FormDialog
      title="Register recipient"
      drawer
      close={onClose}
      returnFocusRef={returnFocusRef}
      initialFocusRef={nameRef}
    >
      <form
        className="flex min-h-full flex-col gap-4 p-5 sm:p-7"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          const valuesFromForm = new FormData(event.currentTarget);
          onSave({
            recipientNumber: mobile,
            fullName: valuesFromForm.get("fullName"),
            city: valuesFromForm.get("city"),
            dateOfBirth: valuesFromForm.get("dateOfBirth"),
          });
        }}
      >
        <header className="space-y-1">
          <h2 className="text-xl font-semibold">Register recipient</h2>
          <p className="text-sm text-[var(--payteam-muted)]">
            Add the details needed to save this recipient.
          </p>
        </header>
        <label className="block text-sm font-semibold">
          Mobile number
          <input className={field} type="tel" value={mobile} readOnly />
        </label>
        <label className="block text-sm font-semibold">
          Full name <span aria-hidden="true">*</span>
          <input
            ref={nameRef}
            className={field}
            name="fullName"
            value={values.fullName}
            onChange={set("fullName")}
            maxLength={120}
            autoComplete="name"
            required
            disabled={busy}
            aria-invalid={Boolean(fieldErrors.fullName)}
            aria-describedby={
              fieldErrors.fullName ? "dmt-name-error" : undefined
            }
          />
        </label>
        {fieldErrors.fullName && (
          <p id="dmt-name-error" className="text-sm" role="alert">
            {fieldErrors.fullName}
          </p>
        )}
        <label className="block text-sm font-semibold">
          City <span aria-hidden="true">*</span>
          <input
            className={field}
            name="city"
            value={values.city}
            onChange={set("city")}
            maxLength={100}
            autoComplete="address-level2"
            required
            disabled={busy}
            aria-invalid={Boolean(fieldErrors.city)}
            aria-describedby={fieldErrors.city ? "dmt-city-error" : undefined}
          />
        </label>
        {fieldErrors.city && (
          <p id="dmt-city-error" className="text-sm" role="alert">
            {fieldErrors.city}
          </p>
        )}
        <label className="block text-sm font-semibold">
          Date of birth <span aria-hidden="true">*</span>
          <input
            className={field}
            name="dateOfBirth"
            type="date"
            min="1000-01-01"
            max={today}
            value={values.dateOfBirth}
            onChange={set("dateOfBirth")}
            required
            disabled={busy}
            aria-invalid={Boolean(fieldErrors.dateOfBirth)}
            aria-describedby={
              fieldErrors.dateOfBirth ? "dmt-dob-error" : undefined
            }
          />
        </label>
        {fieldErrors.dateOfBirth && (
          <p id="dmt-dob-error" className="text-sm" role="alert">
            {fieldErrors.dateOfBirth}
          </p>
        )}
        <p className="text-xs text-[var(--payteam-muted)]">
          All three recipient details are required.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="sticky bottom-0 mt-auto flex flex-wrap gap-2 bg-[var(--payteam-field)] py-3">
          <button type="submit" className={primary} disabled={busy}>
            {busy ? "Saving recipient…" : "Register recipient"}
          </button>
          <button
            type="button"
            className="ptg-pill"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
