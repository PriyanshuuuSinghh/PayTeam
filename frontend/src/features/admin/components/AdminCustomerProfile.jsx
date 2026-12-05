import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowLeft, ArrowUpRight, BadgeCheck, Building2, CalendarDays, CheckCircle2, Edit3,
  ChevronRight, CircleUserRound, CreditCard, FileCheck2, FileText, KeyRound,
  LockKeyhole, Mail, MapPin, Phone, ShieldCheck, Store, UserRound, Wallet,
} from "lucide-react";
import { fetchBackendUserById, fetchCustomerSchemeResolution, updateBackendUser } from "../services/adminApi";
import { getAdminUserSelfie } from "../services/adminKycApi";
import PasswordUpdateForm from "../../auth/components/PasswordUpdateForm";
import SchemeAssignmentModal from "../modals/SchemeAssignmentModal";

const formatDate = (value) => {
  if (!value) return "Not available";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Not available"
    : parsed.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const titleCase = (value) => String(value || "Not available").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const panel = "relative isolate min-w-0 overflow-hidden rounded-[24px] border border-white/90 bg-gradient-to-br from-white/90 via-white/75 to-blue-50/70 shadow-[0_14px_36px_rgba(42,91,165,0.09)] backdrop-blur-2xl";
const eyebrow = "text-[10px] font-extrabold uppercase tracking-[0.14em] text-blue-500/90";
const label = "text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500";
const value = "mt-1.5 break-words text-[13px] font-bold text-slate-900";
const softButton = "inline-flex items-center justify-center gap-2 rounded-xl border border-white/90 bg-white/75 px-3.5 py-2.5 text-xs font-bold text-slate-700 shadow-[0_5px_16px_rgba(54,102,174,0.08)] backdrop-blur-xl transition hover:border-blue-200 hover:bg-blue-50/90 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const mainButton = "customer-profile-save inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-500 to-blue-700 px-4 py-2.5 text-xs font-bold text-white shadow-[0_9px_22px_rgba(37,99,235,0.25)] ring-1 ring-white/35 transition hover:from-blue-600 hover:to-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const profileActionButton = "customer-profile-action inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/95 bg-gradient-to-br from-white/95 via-blue-50/90 to-blue-100/80 px-4 py-2.5 text-xs font-extrabold text-blue-900 shadow-[inset_0_1px_1px_rgba(255,255,255,0.95),0_7px_18px_rgba(45,91,157,0.16)] backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-blue-200 hover:from-white hover:to-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";

function StatusPill({ status }) {
  const state = String(status || "unknown").toLowerCase();
  const good = ["active", "verified", "approved", "completed"].includes(state);
  const pending = ["pending", "submitted", "under_review"].includes(state);
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold ${good ? "border-emerald-200 bg-emerald-50 text-emerald-700" : pending ? "border-amber-200 bg-amber-50 text-amber-700" : "border-slate-200 bg-slate-100 text-slate-600"}`}>
    <span className={`size-1.5 rounded-full ${good ? "bg-emerald-500" : pending ? "bg-amber-500" : "bg-slate-400"}`} />{titleCase(status)}
  </span>;
}

function Detail({ title, content, icon: Icon }) {
  return <div className="flex min-w-0 items-start gap-3 rounded-2xl border border-white/90 bg-white/55 p-3.5 shadow-[0_5px_16px_rgba(45,91,157,0.045)] backdrop-blur-lg transition hover:bg-white/80 hover:shadow-[0_8px_20px_rgba(45,91,157,0.08)]">
    {Icon && <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl border border-white bg-gradient-to-br from-blue-50 to-blue-100/80 text-blue-600 shadow-sm"><Icon className="size-4" aria-hidden="true" /></span>}
    <div className="min-w-0"><dt className={label}>{title}</dt><dd className={value}>{content || "Not provided"}</dd></div>
  </div>;
}

function SectionLink({ id, icon: Icon, children, active, onSelect }) {
  return <button
    type="button"
    role="tab"
    id={`profile-tab-${id}`}
    aria-selected={active}
    aria-controls={`profile-panel-${id}`}
    onClick={() => onSelect(id)}
    className={`!inline-flex !w-auto !flex-none shrink-0 whitespace-nowrap items-center gap-2 rounded-xl border px-5 py-3 text-xs font-extrabold transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${active ? "!border-blue-200 !bg-gradient-to-r !from-blue-600 !to-blue-700 !text-white !shadow-[0_8px_20px_rgba(37,99,235,0.30)]" : "!border-transparent !bg-transparent !text-slate-700 hover:!border-blue-200 hover:!bg-blue-50/90 hover:!text-blue-800"}`}
  >
    <Icon className="size-4" aria-hidden="true" />{children}
  </button>;
}

function WalletMetric({ title, amount, icon: Icon, tone }) {
  return <div className="relative isolate overflow-hidden rounded-[22px] border border-white/95 bg-gradient-to-br from-white/90 via-blue-50/75 to-blue-100/50 p-5 shadow-[0_10px_26px_rgba(48,100,177,0.10)] backdrop-blur-2xl">
    <div className="flex items-center justify-between gap-2">
      <span className={`grid size-11 place-items-center rounded-2xl border border-white/80 shadow-sm ${tone}`}><Icon className="size-5" /></span>
      <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-slate-400">Wallet</span>
    </div>
    <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">{title}</p>
    <p className="mt-1 text-[22px] font-extrabold tracking-tight text-slate-900">{amount}</p>
  </div>;
}

export default function AdminCustomerProfile({ userId }) {
  const [schemeModalOpen, setSchemeModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState("");
  const [editForm, setEditForm] = useState({});
  const queryClient = useQueryClient();
  const updateProfile = useMutation({
    mutationFn: (fields) => updateBackendUser(userId, fields),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin-directory", "profile", userId] });
      await queryClient.invalidateQueries({ queryKey: ["admin-directory"] });
      setEditing(false);
      setEditError("");
    },
    onError: (error) => setEditError(error?.response?.data?.message || "Unable to update customer details."),
  });
  const profileQuery = useQuery({
    queryKey: ["admin-directory", "profile", userId],
    queryFn: async ({ signal }) => (await fetchBackendUserById(userId, { signal })).data,
    enabled: Boolean(userId),
  });
  const schemeQuery = useQuery({
    queryKey: ["scheme-assignment-resolution", String(userId)],
    queryFn: ({ signal }) => fetchCustomerSchemeResolution(userId, signal),
    enabled: Boolean(userId),
    retry: false,
  });
  const selfieQuery = useQuery({
    queryKey: ["admin-customer-selfie", String(userId)],
    queryFn: ({ signal }) => getAdminUserSelfie(userId, signal),
    enabled: Boolean(userId),
    staleTime: 4 * 60 * 1000,
    retry: false,
  });
  const profile = profileQuery.data;
  const initials = useMemo(
    () => (profile?.name || "U").trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase(),
    [profile?.name],
  );

  if (profileQuery.isPending) return <div role="status" className="mx-auto max-w-6xl rounded-2xl border border-white bg-white/75 p-8 text-sm text-slate-600 shadow-sm">Loading customer profile…</div>;
  if (profileQuery.isError || !profile) return <div className="mx-auto max-w-4xl rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800" role="alert">
    <h1 className="font-bold">Unable to load customer profile</h1>
    <p className="mt-1">{profileQuery.error?.response?.data?.message || "The customer record could not be loaded."}</p>
    <Link to="/admin/users" className="mt-4 inline-flex items-center gap-2 font-semibold underline"><ArrowLeft className="size-4" />Back to customers</Link>
  </div>;

  const kycStatus = profile.kyc?.status || "not_started";
  const basicDetails = [
    ["Full name", profile.name, UserRound],
    ["Mobile number", profile.mobile, Phone],
    ["Email address", profile.email, Mail],
    ["Shop / outlet", profile.shopname, Store],
    ["Location", [profile.city, profile.state, profile.pincode].filter(Boolean).join(", "), MapPin],
    ["Address", profile.address, Building2],
    ["Joined", formatDate(profile.created_at), CalendarDays],
  ];

  return <main className="relative mx-auto w-full max-w-[1500px] space-y-5 rounded-[28px] bg-gradient-to-br from-[#f8fbff]/85 via-[#edf5ff]/70 to-[#e6f0ff]/80 px-3 py-4 text-slate-900 sm:space-y-6 sm:px-5 sm:py-5">
    {/* Page heading */}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <Link to="/admin/users" aria-label="Back to customers" className={softButton}><ArrowLeft className="size-4" />Customers</Link>
        <div><p className="text-[10px] font-bold uppercase tracking-[0.13em] text-slate-400">Customer management</p><h1 className="mt-0.5 text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">User profile</h1></div>
      </div>
      <div className="text-right"><p className={label}>Customer ID</p><p className="mt-1 text-sm font-extrabold text-slate-700">#{profile.id}</p></div>
    </div>

    {/* Customer identity hero */}
    <section className="relative isolate overflow-hidden rounded-[28px] border border-white/95 bg-gradient-to-br from-white/95 via-[#edf5ff]/90 to-[#dcecff]/85 p-5 shadow-[0_18px_44px_rgba(45,99,176,0.13)] backdrop-blur-2xl sm:p-7">
      <div aria-hidden="true" className="absolute -right-20 -top-28 -z-10 size-80 rounded-full bg-blue-300/35 blur-3xl" />
      <div aria-hidden="true" className="absolute bottom-[-120px] left-[35%] -z-10 size-64 rounded-full bg-sky-200/35 blur-3xl" />
      <div className="flex flex-col justify-between gap-6 xl:flex-row xl:items-center">
        <div className="flex min-w-0 items-center gap-4 sm:gap-5">
          <div className="relative grid size-[76px] shrink-0 place-items-center overflow-hidden rounded-[24px] border-[5px] border-white/95 bg-gradient-to-br from-[#1684f8] to-[#5759e8] text-2xl font-black text-white shadow-[0_10px_24px_rgba(37,99,235,0.25)] sm:size-[92px] sm:text-3xl">
            {initials}
            {selfieQuery.data?.documentUrl && (
              <img
                src={selfieQuery.data.documentUrl}
                alt={`${profile.name || "Customer"} profile`}
                referrerPolicy="no-referrer"
                decoding="async"
                className="absolute inset-0 size-full object-cover"
                onError={(event) => { event.currentTarget.style.display = "none"; }}
              />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><h2 className="truncate text-xl font-extrabold tracking-tight text-slate-950 sm:text-[26px]">{profile.name || "Customer"}</h2><StatusPill status={profile.status} /></div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600"><span className="inline-flex items-center gap-1.5"><Phone className="size-3.5" />{profile.mobile || "Mobile not provided"}</span><span className="inline-flex items-center gap-1.5"><Mail className="size-3.5" />{profile.email || "Email not provided"}</span></p>
            <p className="mt-2 text-xs font-semibold text-slate-500">{profile.shopname || "No shop / outlet name"} <span className="px-1.5 text-slate-300">•</span> Customer #{profile.id}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-2xl border border-white/90 bg-white/65 px-4 py-3 shadow-[0_7px_18px_rgba(45,91,157,0.07)] backdrop-blur-xl"><p className={label}>KYC verification</p><div className="mt-1.5"><StatusPill status={kycStatus} /></div></div>
          <div className="rounded-2xl border border-white bg-white/75 px-4 py-3 shadow-sm"><p className={label}>Member since</p><p className="mt-1.5 text-xs font-extrabold text-slate-800">{formatDate(profile.created_at)}</p></div>
          <button type="button" className={profileActionButton} onClick={() => { setEditForm({ mobile: profile.mobile || "", email: profile.email || "", shopname: profile.shopname || "", address: profile.address || "", city: profile.city || "", state: profile.state || "", pincode: profile.pincode || "" }); setEditError(""); setEditing(true); }}><Edit3 className="size-4" /> Edit details</button>
        </div>
      </div>
    </section>

    {/* Horizontal tabs: only the selected panel is rendered. */}
    <div className="sticky top-2 z-20 rounded-[22px] border border-white/95 bg-white/75 p-1.5 shadow-[0_12px_28px_rgba(48,95,163,0.10)] backdrop-blur-2xl">
      <nav aria-label="Customer profile sections" role="tablist" className="!flex !flex-row !flex-nowrap items-center gap-1 overflow-x-auto">
        <SectionLink id="overview" icon={CircleUserRound} active={activeTab === "overview"} onSelect={setActiveTab}>Overview</SectionLink>
        <SectionLink id="scheme" icon={BadgeCheck} active={activeTab === "scheme"} onSelect={setActiveTab}>Scheme</SectionLink>
        <SectionLink id="kyc" icon={FileCheck2} active={activeTab === "kyc"} onSelect={setActiveTab}>KYC documents</SectionLink>
        <SectionLink id="security" icon={ShieldCheck} active={activeTab === "security"} onSelect={setActiveTab}>Security</SectionLink>
        <SectionLink id="wallet" icon={Wallet} active={activeTab === "wallet"} onSelect={setActiveTab}>Wallet</SectionLink>
        <SectionLink id="activity" icon={CalendarDays} active={activeTab === "activity"} onSelect={setActiveTab}>Activity</SectionLink>
      </nav>
    </div>

    <div role="tabpanel" id={`profile-panel-${activeTab}`} aria-labelledby={`profile-tab-${activeTab}`} className="min-w-0">
      {activeTab === "overview" && <div className="grid items-start gap-5 xl:grid-cols-2"><section id="profile-overview" className={`${panel} scroll-mt-24 p-5 sm:p-6`}>
          <div className="mb-5 flex items-center justify-between gap-3"><div><p className={eyebrow}>Customer information</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">Profile details</h2></div><span className="grid size-10 place-items-center rounded-xl bg-blue-50 text-blue-700"><UserRound className="size-5" /></span></div>
          <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-2">{basicDetails.map(([title, content, Icon]) => <Detail key={title} title={title} content={content} icon={Icon} />)}</dl>
        </section>
        <section className={`${panel} p-5 sm:p-6`}>
          <div className="mb-5 flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-2xl border border-white bg-gradient-to-br from-blue-50 to-blue-100 text-blue-600 shadow-sm"><ShieldCheck className="size-5" /></span>
            <div><p className={eyebrow}>Account overview</p><h2 className="mt-1 text-lg font-extrabold tracking-tight text-slate-900">Account status</h2><p className="mt-1 text-xs text-slate-500">Current account and verification status</p></div>
          </div>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg">
              <div className="flex items-center gap-3"><span className="grid size-9 place-items-center rounded-xl bg-blue-50 text-blue-600"><FileCheck2 className="size-4" /></span><span className="text-xs font-extrabold text-slate-800">KYC status</span><StatusPill status={kycStatus} /></div>
              <Link to={`/admin/kyc?userId=${encodeURIComponent(profile.id)}`} className={softButton}>Review KYC <ArrowUpRight className="size-3.5" /></Link>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg">
              <span className="grid size-9 place-items-center rounded-xl bg-emerald-50 text-emerald-600"><CheckCircle2 className="size-4" /></span><span className="text-xs font-extrabold text-slate-800">Account status</span><StatusPill status={profile.status} />
            </div>
          </div>
        </section></div>}
      {activeTab === "scheme" && (<section id="profile-scheme" className={`${panel} scroll-mt-24 p-4 sm:p-5`}>
          <div className="flex items-start justify-between gap-3"><div><p className={eyebrow}>Customer benefits</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">Scheme management</h2><p className="mt-1 text-xs text-slate-500">Assigned plan and scheme eligibility.</p></div><span className="grid size-10 place-items-center rounded-xl bg-indigo-50 text-indigo-700"><BadgeCheck className="size-5" /></span></div>
          {schemeQuery.isPending ? <p role="status" className="mt-5 text-xs text-slate-500">Loading scheme information…</p> : schemeQuery.isError ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">Scheme assignment information is currently unavailable.</div> : <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-white/90 bg-gradient-to-br from-white/85 to-blue-50/80 p-4 shadow-[0_7px_18px_rgba(45,91,157,0.06)] backdrop-blur-lg"><p className={label}>Assigned scheme</p><p className="mt-2 text-sm font-extrabold text-slate-800">{schemeQuery.data?.assignedScheme?.name || "No scheme assigned"}</p></div>
            <div className="rounded-2xl border border-white/90 bg-gradient-to-br from-white/85 to-indigo-50/80 p-4 shadow-[0_7px_18px_rgba(75,78,170,0.06)] backdrop-blur-lg"><p className={label}>Effective scheme</p><p className="mt-2 text-sm font-extrabold text-slate-800">{schemeQuery.data?.effectiveScheme?.name || "Not available"}</p><p className="mt-1 text-[10px] text-slate-500">{schemeQuery.data?.source === "default" ? "Default scheme" : "Customer assignment"}</p></div>
          </div>}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><p className="max-w-sm text-[11px] leading-5 text-slate-500">Assign or change the scheme associated with this customer.</p><button type="button" className={profileActionButton} onClick={() => setSchemeModalOpen(true)}>Manage scheme <ChevronRight className="size-4" /></button></div>
        </section>)}
      {activeTab === "kyc" && (<section id="profile-kyc" className={`${panel} scroll-mt-24 p-5 sm:p-6`}>
          <div className="flex items-start justify-between gap-3"><div><p className={eyebrow}>Identity verification</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">KYC documents</h2><p className="mt-1 text-xs text-slate-500">Verification status and document review.</p></div><span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><FileCheck2 className="size-5" /></span></div>
          <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg"><div><p className={label}>Current KYC status</p><div className="mt-2"><StatusPill status={kycStatus} /></div></div><div className="text-right"><p className={label}>Steps completed</p><p className="mt-1 text-xl font-extrabold text-slate-800">{profile.kyc?.steps_completed ?? "—"}</p></div></div>
          <div className="mt-3 rounded-2xl border border-blue-100/90 bg-gradient-to-br from-blue-50/85 to-white/75 p-4 shadow-sm backdrop-blur-lg"><div className="flex items-start gap-3"><FileText className="mt-0.5 size-5 shrink-0 text-blue-700" /><div><p className="text-xs font-extrabold text-slate-800">Secure document review</p><p className="mt-1 text-[11px] leading-5 text-slate-600">The current profile API does not expose the KYC document list. Use the KYC workspace to view and verify uploaded documents.</p><Link to={`/admin/kyc?userId=${encodeURIComponent(profile.id)}`} className="mt-3 inline-flex items-center gap-1 text-xs font-extrabold text-blue-700 hover:underline">Open KYC workspace <ChevronRight className="size-3.5" /></Link></div></div></div>
        </section>)}
      {activeTab === "security" && (<section id="profile-security" className={`${panel} scroll-mt-24 p-5 sm:p-6`}>
          <div className="flex items-start justify-between gap-3"><div><p className={eyebrow}>Account protection</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">Security</h2><p className="mt-1 text-xs text-slate-500">Manage customer credentials securely.</p></div><span className="grid size-10 place-items-center rounded-xl bg-violet-50 text-violet-700"><ShieldCheck className="size-5" /></span></div>
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg"><div className="min-w-0"><p className="text-xs font-extrabold text-slate-800">Password reset</p><p className="mt-1 text-[11px] text-slate-500">Set a new password for this customer.</p></div><button type="button" className={softButton} onClick={() => setPasswordOpen((open) => !open)}><KeyRound className="size-4" />{passwordOpen ? "Close" : "Reset"}</button></div>
          {passwordOpen && <div className="mt-4 rounded-2xl border border-white/90 bg-white/75 p-4 shadow-sm backdrop-blur-lg"><PasswordUpdateForm targetUserId={profile.id} compact /></div>}
          <p className="mt-3 text-[10px] leading-5 text-slate-400">Existing passwords are never displayed. Additional session controls are not exposed by the current API.</p>
        </section>)}
      {activeTab === "wallet" && (<section id="profile-wallet" className={`${panel} scroll-mt-24 p-5 sm:p-6`}>
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className={eyebrow}>Funds and controls</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">Wallet management</h2><p className="mt-1 text-xs text-slate-500">Review wallet funds and apply controlled restrictions.</p></div><span className="grid size-10 place-items-center rounded-xl bg-cyan-50 text-cyan-700"><Wallet className="size-5" /></span></div>
      <div className="mt-4 grid gap-2.5 sm:grid-cols-3"><WalletMetric title="Wallet balance" amount="Unavailable" icon={Wallet} tone="bg-blue-50 text-blue-700" /><WalletMetric title="Locked amount" amount="Unavailable" icon={LockKeyhole} tone="bg-amber-50 text-amber-700" /><WalletMetric title="Available balance" amount="Unavailable" icon={CreditCard} tone="bg-emerald-50 text-emerald-700" /></div>
      <div className="mt-4 flex flex-col justify-between gap-3 rounded-2xl border border-amber-100 bg-gradient-to-br from-amber-50/85 to-white/75 p-4 shadow-sm backdrop-blur-lg sm:flex-row sm:items-center"><div><p className="text-xs font-extrabold text-amber-900">Wallet lock service is not connected</p><p className="mt-1 max-w-3xl text-[11px] leading-5 text-amber-800">The current project does not expose wallet balance or lock/release endpoints for an individual customer. These controls remain disabled until the backend contract and authorization rules are implemented.</p></div><div className="flex shrink-0 gap-2"><button type="button" className={softButton} disabled><LockKeyhole className="size-4" />Lock amount</button><button type="button" className={softButton} disabled><CheckCircle2 className="size-4" />Release</button></div></div>
    </section>)}
      {activeTab === "activity" && (<section id="profile-activity" className={`${panel} scroll-mt-24 p-5 sm:p-6`}>
      <div className="flex items-center justify-between gap-3"><div><p className={eyebrow}>Audit trail</p><h2 className="mt-1 text-lg font-extrabold tracking-tight">Recent activity</h2></div><CalendarDays className="size-5 text-blue-600" /></div>
      <div className="mt-4 flex flex-col items-center justify-center rounded-2xl border border-dashed border-blue-200/80 bg-white/55 px-4 py-7 backdrop-blur-lg text-center"><CalendarDays className="size-6 text-slate-300" /><p className="mt-2 text-xs font-bold text-slate-700">Activity history unavailable</p><p className="mt-1 max-w-md text-[11px] leading-5 text-slate-500">A customer-specific audit-history endpoint is not currently exposed to this page.</p></div>
    </section>)}
    </div>

    {editing && <div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-slate-950/45 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !updateProfile.isPending) setEditing(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="edit-customer-title" className="my-6 w-full max-w-2xl rounded-3xl border border-white/80 bg-gradient-to-br from-white/98 to-blue-50/95 p-5 shadow-2xl backdrop-blur-2xl sm:p-7">
        <div className="flex items-start justify-between gap-3"><div><p className={eyebrow}>Customer management</p><h2 id="edit-customer-title" className="mt-1 text-xl font-extrabold">Edit customer details</h2><p className="mt-1 text-xs text-slate-500">Changes are saved to the customer record.</p></div><button type="button" className={softButton} onClick={() => setEditing(false)} disabled={updateProfile.isPending}>Close</button></div>
        <form className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); const editableFields = ["mobile", "email", "shopname", "address", "city", "state", "pincode"]; const fields = Object.fromEntries(editableFields.filter((key) => typeof editForm[key] === "string" && editForm[key] !== (profile[key] ?? "")).map((key) => [key, editForm[key].trim()])); if (!Object.keys(fields).length) { setEditing(false); return; } updateProfile.mutate(fields); }}>
          {Object.entries({mobile:"Mobile number",email:"Email address",shopname:"Shop / outlet",address:"Address",city:"City",state:"State",pincode:"Pincode"}).map(([key,title]) => <label key={key} className="grid gap-1.5 text-xs font-bold text-slate-600">{title}<input value={editForm[key] ?? ""} onChange={(event) => setEditForm((prev) => ({...prev,[key]:event.target.value}))} maxLength={key==="address"?255:key==="shopname"?150:254} className="min-h-11 rounded-xl border border-blue-100 bg-white/75 px-3 text-sm font-medium text-slate-800 shadow-inner outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-200" /></label>)}
          {editError && <p role="alert" className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{editError}</p>}
          <div className="mt-2 flex justify-end gap-2 sm:col-span-2"><button type="button" className={softButton} onClick={() => setEditing(false)} disabled={updateProfile.isPending}>Cancel</button><button type="submit" className={mainButton} disabled={updateProfile.isPending}>{updateProfile.isPending ? "Saving…" : "Save changes"}</button></div>
        </form>
      </section>
    </div>}
    {schemeModalOpen && <SchemeAssignmentModal customers={[{ id: profile.id, name: profile.name }]} onClose={() => setSchemeModalOpen(false)} onAssigned={() => { setSchemeModalOpen(false); void schemeQuery.refetch(); }} />}
  </main>;
}
