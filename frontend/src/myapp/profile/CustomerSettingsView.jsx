import { useState } from "react";
import {
  Activity, ArrowLeft, ChevronLeft, ChevronRight, Clock3, FileText, KeyRound,
  Laptop, LockKeyhole, Moon, ShieldCheck, SlidersHorizontal, Sun, Monitor,
} from "lucide-react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import WorkspaceDialog from "../../layout/workspace/WorkspaceDialog.jsx";
import PasswordUpdateForm from "../auth/components/PasswordUpdateForm";
import { useAuth } from "../auth/useAuth.js";
import { useTheme } from "../../context/ThemeContext";
import { useReadApi } from "../../hooks/useReadApi.js";
import { customerPanelMotion } from "../dashboard/customerPageMotion.js";
import { loginHistory, currentSession, legalDocuments } from "./customerSettingsApi.js";
import "./customerProfile.css";
import "./customerSettings.css";

const themeLabels = { light: "Light", dark: "Dark", system: "System" };
const titles = {
  password: "Change password", recovery: "Password recovery", appearance: "Appearance",
  history: "Login history", session: "Current session", privacy: "Privacy policy",
  terms: "Terms & conditions",
};

function SettingsRow({ icon: Icon, title, description, onClick }) {
  return (
    <button type="button" className="pt-settings-row" onClick={onClick}>
      <span className="pt-settings-icon"><Icon aria-hidden="true" /></span>
      <span className="pt-settings-label"><strong>{title}</strong>{description && <small>{description}</small>}</span>
      <ChevronRight className="pt-settings-chevron" aria-hidden="true" />
    </button>
  );
}

function SettingsSection({ title, icon: Icon, children, order, reduced }) {
  return (
    <motion.section {...customerPanelMotion(reduced, order)} className="ptg-panel pt-settings-section">
      <h2><span className="pt-settings-icon"><Icon aria-hidden="true" /></span>{title}</h2>
      <div className="pt-settings-rows">{children}</div>
    </motion.section>
  );
}

function ReadState({ resource, children }) {
  if (resource.error) return <div className="pt-settings-state" role="alert">
    <p>Could not load this information.</p>
    <button type="button" className="pt-profile-action" onClick={resource.refresh}>Try again</button>
  </div>;
  if (resource.loading || !resource.data) return <p className="pt-settings-state" role="status">Loading…</p>;
  return children(resource.data);
}

const loginTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
});
export function formatLoginTime(value) {
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.getTime()) ? loginTime.format(date) : "Not available";
}

export function LoginHistoryContent({ resource, setPage }) {
  return <ReadState resource={resource}>{data => <>
    <p className="pt-settings-muted">Recent sign-in attempts recorded for your account. All times are in IST.</p>
    {data.rows.length === 0 ? <p className="pt-settings-state">No login history available.</p> :
      <div className="pt-settings-table-wrap">
        <table className="pt-settings-table">
          <thead><tr><th scope="col">Date &amp; time (IST)</th><th scope="col">Device / browser</th><th scope="col">IP address</th><th scope="col">Status</th></tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id}>
            <td>{formatLoginTime(row.createdAt)}</td>
            <td>{row.deviceType || "Unknown"} / {row.browser || "Unknown"}<small>{row.operatingSystem || "Unknown"}</small></td>
            <td>{row.ipAddress || "Not available"}</td>
            <td><span className="pt-profile-badge" data-tone={row.status === "success" ? "success" : row.status === "failed" ? "danger" : undefined}>
              {row.status === "success" ? "Success" : row.status === "failed" ? "Failed" : "Unknown"}
            </span></td>
          </tr>)}</tbody>
        </table>
      </div>}
    <div className="pt-settings-pagination">
      <span>{data.total} recorded attempts</span>
      <div>
        <button type="button" className="pt-profile-action" aria-label="Previous page" disabled={data.page <= 1 || resource.fetching} onClick={() => setPage(data.page - 1)}><ChevronLeft size={18} /></button>
        <span>Page {data.page} of {data.pageCount}</span>
        <button type="button" className="pt-profile-action" aria-label="Next page" disabled={data.page >= data.pageCount || resource.fetching} onClick={() => setPage(data.page + 1)}><ChevronRight size={18} /></button>
      </div>
    </div>
  </>}</ReadState>;
}

function LoginHistory({ sessionTag }) {
  const [page, setPage] = useState(1);
  const resource = useReadApi({ key: ["customer-settings-history", sessionTag, page], load: ({ signal }) => loginHistory(page, signal) });
  return <LoginHistoryContent resource={resource} setPage={setPage} />;
}

export function SessionContent({ resource, logout, busy }) {
  return <>
    <ReadState resource={resource}>{data => <>
      <div className="pt-settings-session-heading"><span className="pt-settings-icon"><Laptop aria-hidden="true" /></span><div><strong>This device</strong><small className="pt-settings-muted">Current authenticated request</small></div></div>
      <dl className="pt-settings-details">
        <div><dt>Device</dt><dd>{data.deviceType || "Unknown"}</dd></div>
        <div><dt>Browser</dt><dd>{data.browser || "Unknown"}</dd></div>
        <div><dt>Operating system</dt><dd>{data.operatingSystem || "Unknown"}</dd></div>
        <div><dt>IP address</dt><dd>{data.ipAddress || "Not available"}</dd></div>
      </dl>
    </>}</ReadState>
    <div className="pt-settings-actions"><button type="button" className="pt-profile-action pt-settings-signout" onClick={logout} disabled={busy}>{busy ? "Signing out…" : "Sign out of this session"}</button></div>
  </>;
}

function CurrentSession({ sessionTag, logout, busy, setBusy }) {
  const resource = useReadApi({ key: ["customer-settings-session", sessionTag], load: ({ signal }) => currentSession(signal) });
  async function signOut() {
    setBusy(true);
    try { await logout(); } finally { setBusy(false); }
  }
  return <SessionContent resource={resource} busy={busy} logout={signOut} />;
}

export function AppearanceContent({ preference, setPreference, close }) {
  const [selected, setSelected] = useState(preference);
  return <>
    <p className="pt-settings-muted">Choose how PayTeam looks on this browser.</p>
    <fieldset className="pt-settings-themes">
      <legend className="sr-only">Theme preference</legend>
      {[[ "light", Sun ], ["dark", Moon], ["system", Monitor]].map(([value, Icon]) => (
        <label className="pt-settings-theme-option" key={value}>
          <input type="radio" name="customer-appearance" value={value} checked={selected === value} onChange={() => setSelected(value)} />
          <span className="pt-settings-theme-preview" data-preview={value} aria-hidden="true"><span /><i /><i /></span>
          <span><Icon size={17} aria-hidden="true" />{themeLabels[value]}</span>
        </label>
      ))}
    </fieldset>
    <div className="pt-settings-actions">
      <button type="button" className="pt-profile-action" onClick={close}>Cancel</button>
      <button type="button" className="pt-profile-primary" disabled={!setPreference} onClick={() => { setPreference(selected); close(); }}>Save changes</button>
    </div>
  </>;
}

function LegalContent({ type, sessionTag }) {
  const resource = useReadApi({ key: ["customer-settings-legal", sessionTag], load: ({ signal }) => legalDocuments(signal) });
  return <ReadState resource={resource}>{data => {
    const url = type === "privacy" ? data.privacyUrl : data.termsUrl;
    return url ? <><p>Read PayTeam’s official {type === "privacy" ? "privacy policy" : "terms and conditions"}.</p>
      <a className="pt-profile-primary pt-settings-legal-link" href={url} target="_blank" rel="noopener noreferrer">Open document</a></> :
      <p className="pt-settings-state">This document has not been made available here yet.</p>;
  }}</ReadState>;
}

export default function CustomerSettingsView() {
  const { sessionTag, logout } = useAuth();
  const theme = useTheme();
  const preference = theme?.themePreference ?? theme?.theme ?? "light";
  const [popup, setPopup] = useState(null);
  const [busy, setBusy] = useState(false);
  const reduced = useReducedMotion();
  const close = () => { if (!busy) setPopup(null); };

  return (
    <div className="pt-customer-profile pt-customer-settings">
      <header className="pt-profile-heading"><h1>Settings</h1></header>
      <Link className="pt-profile-settings-back" to="/user/profile"><ArrowLeft size={17} aria-hidden="true" /> Back to profile</Link>
      <div className="pt-settings-grid">
        <SettingsSection title="Password & security" icon={ShieldCheck} order={0} reduced={reduced}>
          <SettingsRow icon={LockKeyhole} title="Change password" description="Update your account password" onClick={() => setPopup("password")} />
          <SettingsRow icon={KeyRound} title="Password recovery" description="Recover access to your account" onClick={() => setPopup("recovery")} />
        </SettingsSection>
        <SettingsSection title="Preferences" icon={SlidersHorizontal} order={1} reduced={reduced}>
          <SettingsRow icon={Moon} title="Appearance" description={themeLabels[preference]} onClick={() => setPopup("appearance")} />
        </SettingsSection>
        <SettingsSection title="Account activity" icon={Activity} order={2} reduced={reduced}>
          <SettingsRow icon={Clock3} title="Login history" description="Review recent sign-in attempts" onClick={() => setPopup("history")} />
          <SettingsRow icon={Laptop} title="Current session" description="View this device and session" onClick={() => setPopup("session")} />
        </SettingsSection>
        <SettingsSection title="Legal information" icon={FileText} order={3} reduced={reduced}>
          <SettingsRow icon={ShieldCheck} title="Privacy policy" onClick={() => setPopup("privacy")} />
          <SettingsRow icon={FileText} title="Terms & conditions" onClick={() => setPopup("terms")} />
        </SettingsSection>
      </div>
      {popup && <WorkspaceDialog title={titles[popup]} drawer={false} close={close}>
        <div className="pt-settings-popup" data-popup={popup}>
          {popup === "password" && <PasswordUpdateForm compact showHeading={false} onBusyChange={setBusy} onSuccess={() => setPopup(null)} />}
          {popup === "recovery" && <><p>Use PayTeam’s existing password recovery process to securely reset your password.</p><div className="pt-settings-actions"><Link className="pt-profile-primary pt-settings-legal-link" to="/forgot-password">Reset password</Link></div></>}
          {popup === "appearance" && <AppearanceContent preference={preference} setPreference={theme?.setThemePreference} close={close} />}
          {popup === "history" && <LoginHistory sessionTag={sessionTag} />}
          {popup === "session" && <CurrentSession sessionTag={sessionTag} logout={logout} busy={busy} setBusy={setBusy} />}
          {["privacy", "terms"].includes(popup) && <LegalContent type={popup} sessionTag={sessionTag} />}
        </div>
      </WorkspaceDialog>}
    </div>
  );
}
