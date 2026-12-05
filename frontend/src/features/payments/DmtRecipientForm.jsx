import FormDialog from "../../components/workspace/FormDialog";

export default function DmtRecipientForm({ mobile, onClose, onSave, error, busy, field, primary, returnFocusRef }) {
  return <FormDialog title="Register recipient" close={onClose} returnFocusRef={returnFocusRef}>
    <form className="ptg-dialog-inner space-y-3" aria-busy={busy} onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      onSave({ recipientNumber: mobile, fullName: values.get("fullName"), city: values.get("city"), dateOfBirth: values.get("dateOfBirth") });
    }}>
      <h2>Register recipient</h2>
      <p>Save these recipient details in your PayTeam account.</p>
      <label className="block text-sm font-semibold">Recipient mobile number
        <input className={field} type="tel" value={mobile} readOnly />
      </label>
      <label className="block text-sm font-semibold">Full name
        <input className={field} name="fullName" maxLength={120} required disabled={busy} />
      </label>
      <label className="block text-sm font-semibold">City
        <input className={field} name="city" maxLength={100} required disabled={busy} />
      </label>
      <label className="block text-sm font-semibold">Date of birth
        <input className={field} name="dateOfBirth" type="date" min="1000-01-01" required disabled={busy} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy}>{busy ? "Saving recipient…" : "Register recipient"}</button>
        <button type="button" className="ptg-pill" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  </FormDialog>;
}
