import { useState } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, CalendarDays, CheckCircle2, Copy, Pencil, RefreshCw, Settings, ShieldCheck, SlidersHorizontal, UserRound } from "lucide-react";
import { toast } from "sonner";
import ProfilePhotoImage from "../../components/common/ProfilePhotoImage.jsx";
import WorkspaceDialog from "../../layout/workspace/WorkspaceDialog.jsx";
import WalletRibbon from "../dashboard/WalletRibbon.jsx";
import { customerPanelMotion } from "../dashboard/customerPageMotion.js";
import { accountUpdatePath, memberSince, profileAddress, profileInitials, profileKyc } from "./profileModel.js";
import "./customerProfile.css";

export function ProfileKycDetails({ kyc, close }) {
  const state = profileKyc(kyc);
  return (
    <WorkspaceDialog title="Identity verification" drawer={false} close={close}>
      <div className="pt-profile-verification">
        <div className="pt-profile-verification-head">
          <span className="pt-profile-icon" data-tone={state.tone}><ShieldCheck aria-hidden="true" /></span>
          <div>
            <span className="pt-profile-badge" data-tone={state.tone}>{state.label}</span>
            {state.tone === "success" && <p>Your identity verification is complete.</p>}
          </div>
        </div>
        {state.completed !== null && (
          <div className="pt-profile-progress">
            <strong>{state.completed} of 7 steps completed</strong>
            <progress max={7} value={state.completed} aria-label="KYC steps completed" />
          </div>
        )}
        {state.rows.length > 0 && (
          <dl className="pt-profile-verification-rows">
            {state.rows.map(([name, result]) => (
              <div key={name}>
                <dt>{["Completed", "Approved"].includes(result) && <CheckCircle2 aria-hidden="true" size={18} />}{name}</dt>
                <dd><span className="pt-profile-badge" data-tone={["Completed", "Approved"].includes(result) ? "success" : result === "Rejected" ? "danger" : "neutral"}>{result}</span></dd>
              </div>
            ))}
          </dl>
        )}
        <div className="pt-profile-dialog-actions">
          {state.canContinue && <Link to="/kyc" className="pt-profile-action" onClick={close}>{state.status === "not-started" ? "Start KYC" : state.status === "rejected" ? "View application" : "Continue KYC"} <ArrowRight size={16} aria-hidden="true" /></Link>}
          <button type="button" className="pt-profile-primary" onClick={close}>Done</button>
        </div>
      </div>
    </WorkspaceDialog>
  );
}

export default function CustomerProfileView({ resource, selfieResource }) {
  const reduced = useReducedMotion();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { data: profile, fetching, loading, error, refresh } = resource;
  async function copyCustomerId() {
    if (profile?.id == null) return;
    try {
      await navigator.clipboard.writeText(String(profile.id));
      toast.success("Customer ID copied");
    } catch {
      toast.error("Could not copy customer ID.");
    }
  }
  const kyc = profileKyc(profile?.kyc);
  const active = String(profile?.status || "").toLowerCase() === "active";
  return (
    <div className="pt-customer-profile">
      <header className="pt-profile-heading">
        <h1>Profile</h1>
        <button type="button" className="pt-profile-refresh" onClick={() => { void refresh(); void selfieResource?.refresh(); }} disabled={fetching} aria-label="Refresh profile" title="Refresh profile">
          <RefreshCw size={19} aria-hidden="true" />
        </button>
      </header>
      {loading ? (
        <section className="ptg-panel pt-profile-state" role="status" aria-busy="true">Loading profile…</section>
      ) : error || !profile ? (
        <section className="ptg-panel pt-profile-state" role="alert">
          <p>Could not load your profile.</p>
          <button type="button" className="pt-profile-action" onClick={() => void refresh()} disabled={fetching}>Try again</button>
        </section>
      ) : (
        <div className="pt-profile-layout" aria-busy={fetching}>
          <motion.section {...customerPanelMotion(reduced, 0)} className="ptg-panel pt-profile-account" aria-label="Account overview">
            <div className="pt-profile-cover"><WalletRibbon /></div>
            <div className="pt-profile-account-body">
              <div className="pt-profile-avatar" aria-hidden="true">
                {profileInitials(profile.name)}
                <ProfilePhotoImage key={profile.id} url={selfieResource?.data?.documentUrl} onRetry={selfieResource?.refresh} />
              </div>
              <h2>{profile.name || "PayTeam customer"}</h2>
              <div className="pt-profile-id">
                <span>Customer ID {profile.id == null ? "—" : `#${profile.id}`}</span>
                {profile.id != null && <button type="button" onClick={copyCustomerId} aria-label="Copy customer ID" title="Copy customer ID"><Copy size={17} aria-hidden="true" /></button>}
              </div>
              <span className="pt-profile-badge" data-tone={active ? "success" : "neutral"}>{active ? "Active" : profile.status || "Status unavailable"}</span>
              <div className="pt-profile-member">
                <CalendarDays size={23} aria-hidden="true" />
                <div><span>Member since</span><strong>{memberSince(profile.created_at)}</strong></div>
              </div>
              <div className="pt-profile-kyc-row">
                <span className="pt-profile-icon" data-tone={kyc.tone}><ShieldCheck aria-hidden="true" /></span>
                <strong data-tone={kyc.tone}>{kyc.label}</strong>
                <button type="button" className="pt-profile-link" onClick={() => setDetailsOpen(true)}>View details <ArrowRight size={16} aria-hidden="true" /></button>
              </div>
            </div>
          </motion.section>
          <div className="pt-profile-right">
            <motion.section {...customerPanelMotion(reduced, 1)} className="ptg-panel pt-profile-section">
              <h2><span className="pt-profile-icon"><UserRound aria-hidden="true" /></span>Personal information</h2>
              <dl className="pt-profile-fields">
                {[
                  ["Mobile number", profile.mobile || "Not provided"],
                  ["Email address", profile.email || "Not provided"],
                  ["Address", profileAddress(profile)],
                ].map(([label, value]) => (
                  <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            </motion.section>
            <motion.section {...customerPanelMotion(reduced, 2)} className="ptg-panel pt-profile-section">
              <h2><span className="pt-profile-icon"><Settings aria-hidden="true" /></span>Manage account</h2>
              <div className="pt-profile-actions">
                <Link className="pt-profile-action" to="/user/settings"><span className="pt-profile-icon"><SlidersHorizontal aria-hidden="true" /></span><span>Account settings</span><ArrowRight size={18} aria-hidden="true" /></Link>
                <Link className="pt-profile-action" to={accountUpdatePath}><span className="pt-profile-icon"><Pencil aria-hidden="true" /></span><span>Update account details</span><ArrowRight size={18} aria-hidden="true" /></Link>
              </div>
            </motion.section>
          </div>
          {detailsOpen && <ProfileKycDetails kyc={profile.kyc} close={() => setDetailsOpen(false)} />}
        </div>
      )}
    </div>
  );
}
