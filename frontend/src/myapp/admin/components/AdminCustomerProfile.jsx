import { useMemo, useRef, useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { Link } from "react-router-dom";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";
import {
  BadgeCheck,
  CalendarDays,
  Camera,
  CheckCircle2,
  Edit3,
  CreditCard,
  Eye,
  FileCheck2,
  KeyRound,
  Landmark,
  LockKeyhole,
  ShieldCheck,
  Video,
  Wallet,
} from "lucide-react";
import {
  fetchBackendUserById,
  updateBackendUser,
  setBackendUserStatus,
} from "../services/adminApi";
import {
  getAdminKycDetails,
  getAdminKycDocument,
  getAdminUserSelfie,
} from "../services/adminKycApi";
import PasswordUpdateForm from "../../auth/components/PasswordUpdateForm";
import { getCustomerSchemeResolution } from "../../schemes/schemeApi.js";
import SchemeAssignmentModal from "../../schemes/modals/SchemeAssignmentModal";

const formatDateTime = (value) => {
  if (!value) return "Not available";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Not available"
    : parsed.toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      });
};
const formatCurrency = (amount) => {
  if (
    amount === null ||
    amount === undefined ||
    amount === "" ||
    !Number.isFinite(Number(amount))
  )
    return "Unavailable";
  return Number(amount).toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};
const formatDate = (value) => {
  if (!value) return "Not available";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Not available"
    : parsed.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
};
const titleCase = (value) =>
  String(value || "Not available")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
const panel =
  "relative isolate min-w-0 overflow-hidden rounded-[24px] border border-white/90 bg-gradient-to-br from-white/90 via-white/75 to-blue-50/70 shadow-[0_14px_36px_rgba(42,91,165,0.09)] backdrop-blur-2xl";
const eyebrow =
  "text-[10px] font-extrabold uppercase tracking-[0.14em] text-blue-500/90";
const label = "text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500";
const value = "mt-1.5 break-words text-[13px] font-bold text-slate-900";
const softButton =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-white/90 bg-white/75 px-3.5 py-2.5 text-xs font-bold text-slate-700 shadow-[0_5px_16px_rgba(54,102,174,0.08)] backdrop-blur-xl transition hover:border-blue-200 hover:bg-blue-50/90 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const mainButton =
  "customer-profile-save inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-500 to-blue-700 px-4 py-2.5 text-xs font-bold text-white shadow-[0_9px_22px_rgba(37,99,235,0.25)] ring-1 ring-white/35 transition hover:from-blue-600 hover:to-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const profileActionButton =
  "customer-profile-action inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/95 bg-gradient-to-br from-white/95 via-blue-50/90 to-blue-100/80 px-4 py-2.5 text-xs font-extrabold text-blue-900 shadow-[inset_0_1px_1px_rgba(255,255,255,0.95),0_7px_18px_rgba(45,91,157,0.16)] backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-blue-200 hover:from-white hover:to-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";

function StatusPill({ status }) {
  const state = String(status || "unknown").toLowerCase();
  const good = ["active", "verified", "approved", "completed"].includes(state);
  const pending = ["pending", "submitted", "under_review"].includes(state);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold ${good ? "border-emerald-200 bg-emerald-50 text-emerald-700" : pending ? "border-amber-200 bg-amber-50 text-amber-700" : "border-slate-200 bg-slate-100 text-slate-600"}`}
    >
      <span
        className={`size-1.5 rounded-full ${good ? "bg-emerald-500" : pending ? "bg-amber-500" : "bg-slate-400"}`}
      />
      {titleCase(status)}
    </span>
  );
}

function SectionLink({ id, icon: Icon, children, active, onSelect }) {
  return (
    <button
      type="button"
      role="tab"
      id={`profile-tab-${id}`}
      aria-selected={active}
      aria-controls={`profile-panel-${id}`}
      onClick={() => onSelect(id)}
      className={`!inline-flex !w-auto !flex-none shrink-0 whitespace-nowrap items-center gap-2 rounded-xl border px-5 py-3 text-xs font-extrabold transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${active ? "!border-blue-200 !bg-gradient-to-r !from-blue-600 !to-blue-700 !text-white !shadow-[0_8px_20px_rgba(37,99,235,0.30)]" : "!border-transparent !bg-transparent !text-slate-700 hover:!border-blue-200 hover:!bg-blue-50/90 hover:!text-blue-800"}`}
    >
      <Icon className="size-4" aria-hidden="true" />
      {children}
    </button>
  );
}

function WalletMetric({ title, amount, icon: Icon, tone }) {
  return (
    <div className="relative isolate overflow-hidden rounded-[22px] border border-white/95 bg-gradient-to-br from-white/90 via-blue-50/75 to-blue-100/50 p-5 shadow-[0_10px_26px_rgba(48,100,177,0.10)] backdrop-blur-2xl">
      <div className="flex items-center justify-between gap-2">
        <span
          className={`grid size-11 place-items-center rounded-2xl border border-white/80 shadow-sm ${tone}`}
        >
          <Icon className="size-5" />
        </span>
        <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-slate-400">
          Wallet
        </span>
      </div>
      <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">
        {title}
      </p>
      <p className="mt-1 text-[22px] font-extrabold tracking-tight text-slate-900">
        {amount}
      </p>
    </div>
  );
}

export default function AdminCustomerProfile({ userId }) {
  const [schemeModalOpen, setSchemeModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState("");
  const [editForm, setEditForm] = useState({});
  const statusPending = useRef(false);
  const editPending = useRef(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [statusError, setStatusError] = useState(null);
  const [savingProfile, setSavingProfile] = useState(false);

  async function changeAccountStatus(status) {
    if (statusPending.current) return;
    statusPending.current = true;
    setUpdatingStatus(true);
    setStatusError(null);

    try {
      await setBackendUserStatus(userId, status);
      await profileQuery.refresh();
    } catch (error) {
      setStatusError(error);
    } finally {
      statusPending.current = false;
      setUpdatingStatus(false);
    }
  }

  async function saveProfile(fields) {
    if (editPending.current) return;
    editPending.current = true;
    setSavingProfile(true);

    try {
      await updateBackendUser(userId, fields);
      await profileQuery.refresh();
      setEditing(false);
      setEditError("");
    } catch (error) {
      setEditError(
        error?.response?.data?.message || "Unable to update customer details.",
      );
    } finally {
      editPending.current = false;
      setSavingProfile(false);
    }
  }
  const profileQuery = useReadApi({
    key: ["admin-directory", "profile", userId],
    load: async ({ signal }) =>
      (await fetchBackendUserById(userId, { signal })).data,
    enabled: Boolean(userId),
  });
  const schemeQuery = useReadApi({
    key: ["scheme-assignment-resolution", String(userId)],
    load: ({ signal }) => getCustomerSchemeResolution(userId, signal),
    enabled: Boolean(userId),
  });
  const selfieQuery = useReadApi({
    key: ["admin-customer-selfie", String(userId)],
    load: ({ signal }) => getAdminUserSelfie(userId, signal),
    enabled: Boolean(userId),
  });
  const kycDetailsQuery = useReadApi({
    key: [
      "admin-customer-kyc-details",
      String(profileQuery.data?.kyc?.case_id || ""),
    ],
    load: ({ signal }) =>
      getAdminKycDetails(profileQuery.data.kyc.case_id, signal),
    enabled: activeTab === "kyc" && Boolean(profileQuery.data?.kyc?.case_id),
  });
  const profile = profileQuery.data;
  const initials = useMemo(
    () =>
      (profile?.name || "U")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase(),
    [profile?.name],
  );

  if (profileQuery.loading)
    return (
      <div
        role="status"
        className="mx-auto max-w-6xl rounded-2xl border border-white bg-white/75 p-8 text-sm text-slate-600 shadow-sm"
      >
        Loading customer profile…
      </div>
    );
  if (profileQuery.failed || !profile)
    return (
      <div
        className="mx-auto max-w-4xl rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800"
        role="alert"
      >
        <h1 className="font-bold">Unable to load customer profile</h1>
        <p className="mt-1">
          {profileQuery.error?.response?.data?.message ||
            "The customer record could not be loaded."}
        </p>
        <div className="mt-4">
          <SeamlessBack to="/admin/users" label="Back to customers" />
        </div>
      </div>
    );

  const kycStatus = profile.kyc?.status || "not_started";
  const openKycDocument = async (asset) => {
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const result = await getAdminKycDocument(
        kycDetailsQuery.data.application.case_id,
        asset.id,
      );
      if (!result?.documentUrl || !/^https:\/\//i.test(result.documentUrl)) {
        throw new Error("Secure document link is unavailable.");
      }
      if (tab) tab.location.replace(result.documentUrl);
      else
        throw new Error(
          "Your browser blocked the document tab. Allow popups and try again.",
        );
    } catch (error) {
      tab?.close();
      window.alert(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to open this document.",
      );
    }
  };

  return (
    <main className="relative mx-auto w-full max-w-[1500px] space-y-5 rounded-[28px] bg-gradient-to-br from-[#f8fbff]/85 via-[#edf5ff]/70 to-[#e6f0ff]/80 px-3 py-4 text-slate-900 sm:space-y-6 sm:px-5 sm:py-5">
      {/* Page heading */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <SeamlessBack to="/admin/users" label="Back to customers" />
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.13em] text-slate-400">
              Customer management
            </p>
            <h1 className="mt-0.5 text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
              User profile
            </h1>
          </div>
        </div>
        <div className="text-right">
          <p className={label}>Customer ID</p>
          <p className="mt-1 text-sm font-extrabold text-slate-700">
            #{profile.id}
          </p>
        </div>
      </div>

      {/* Customer identity hero */}
      <section className="relative isolate overflow-hidden rounded-[28px] border border-white/95 bg-gradient-to-br from-white/95 via-[#edf5ff]/90 to-[#dcecff]/85 p-5 shadow-[0_18px_44px_rgba(45,99,176,0.13)] backdrop-blur-2xl sm:p-7">
        <div
          aria-hidden="true"
          className="absolute -right-20 -top-28 -z-10 size-80 rounded-full bg-blue-300/35 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute bottom-[-120px] left-[35%] -z-10 size-64 rounded-full bg-sky-200/35 blur-3xl"
        />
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
                  onError={(event) => {
                    event.currentTarget.style.display = "none";
                  }}
                />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-xl font-extrabold tracking-tight text-slate-950 sm:text-[26px]">
                {profile.name || "Customer"}
              </h2>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-2xl border border-white/90 bg-white/70 px-4 py-3 shadow-[0_7px_18px_rgba(45,91,157,0.08)] backdrop-blur-xl">
              <p className={label}>Account status</p>
              <div className="mt-1.5">
                <StatusPill status={profile.status} />
              </div>
            </div>
            <div className="rounded-2xl border border-white/90 bg-white/65 px-4 py-3 shadow-[0_7px_18px_rgba(45,91,157,0.07)] backdrop-blur-xl">
              <p className={label}>KYC verification</p>
              <div className="mt-1.5">
                <StatusPill status={kycStatus} />
              </div>
            </div>
            <div className="rounded-2xl border border-white bg-white/75 px-4 py-3 shadow-sm">
              <p className={label}>Member since</p>
              <p className="mt-1.5 text-xs font-extrabold text-slate-800">
                {formatDate(profile.created_at)}
              </p>
            </div>
            <button
              type="button"
              className={profileActionButton}
              onClick={() => {
                setEditForm({
                  mobile: profile.mobile || "",
                  email: profile.email || "",
                  shopname: profile.shopname || "",
                  address: profile.address || "",
                  city: profile.city || "",
                  state: profile.state || "",
                  pincode: profile.pincode || "",
                });
                setEditError("");
                setEditing(true);
              }}
            >
              <Edit3 className="size-4" /> Edit details
            </button>
          </div>
        </div>
      </section>

      {/* Horizontal tabs: only the selected panel is rendered. */}
      <div className="sticky top-2 z-20 rounded-[22px] border border-white/95 bg-white/75 p-1.5 shadow-[0_12px_28px_rgba(48,95,163,0.10)] backdrop-blur-2xl">
        <nav
          aria-label="Customer profile sections"
          role="tablist"
          className="!flex !flex-row !flex-nowrap items-center gap-1 overflow-x-auto"
        >
          <SectionLink
            id="overview"
            icon={Eye}
            active={activeTab === "overview"}
            onSelect={setActiveTab}
          >
            Overview
          </SectionLink>
          <SectionLink
            id="scheme"
            icon={BadgeCheck}
            active={activeTab === "scheme"}
            onSelect={setActiveTab}
          >
            Scheme
          </SectionLink>
          <SectionLink
            id="kyc"
            icon={FileCheck2}
            active={activeTab === "kyc"}
            onSelect={setActiveTab}
          >
            KYC documents
          </SectionLink>
          <SectionLink
            id="security"
            icon={ShieldCheck}
            active={activeTab === "security"}
            onSelect={setActiveTab}
          >
            Security
          </SectionLink>
          <SectionLink
            id="wallet"
            icon={Wallet}
            active={activeTab === "wallet"}
            onSelect={setActiveTab}
          >
            Wallet
          </SectionLink>
          <SectionLink
            id="activity"
            icon={CalendarDays}
            active={activeTab === "activity"}
            onSelect={setActiveTab}
          >
            Activity
          </SectionLink>
        </nav>
      </div>

      <div
        role="tabpanel"
        id={`profile-panel-${activeTab}`}
        aria-labelledby={`profile-tab-${activeTab}`}
        className="min-w-0"
      >
        {activeTab === "overview" && (
          <section
            id="profile-overview"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="mb-5 flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-2xl border border-white bg-gradient-to-br from-blue-50 to-blue-100 text-blue-700 shadow-sm">
                <Eye className="size-5" />
              </span>
              <div>
                <h2 className="text-lg font-extrabold tracking-tight">
                  Overview
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Complete profile and account information of the customer
                </p>
              </div>
            </div>
            <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {[
                ["Full Name", profile.name],
                ["Mobile Number", profile.mobile],
                ["Email Address", profile.email],
                ["Customer ID", `#${profile.id}`],
                ["Member Since", formatDate(profile.created_at)],
                ["City", profile.city],
                ["State", profile.state],
                [
                  "Main Wallet Balance",
                  formatCurrency(profile.main_wallet_balance),
                ],
                ["Last Activity", formatDateTime(profile.last_login_at)],
              ].map(([title, content]) => (
                <div
                  key={title}
                  className="flex min-h-[66px] min-w-0 items-center gap-3 rounded-2xl border border-white/95 bg-white/65 px-4 py-3 shadow-[0_5px_16px_rgba(45,91,157,0.06)] backdrop-blur-lg"
                >
                  <div className="min-w-0">
                    <dt className="text-[10px] font-semibold text-slate-500">
                      {title}
                    </dt>
                    <dd className="mt-1 break-words text-[13px] font-extrabold text-slate-900">
                      {content || "Not provided"}
                    </dd>
                  </div>
                </div>
              ))}
            </dl>
          </section>
        )}
        {activeTab === "scheme" && (
          <section
            id="profile-scheme"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl border border-white bg-gradient-to-br from-emerald-50 to-emerald-100 text-emerald-700 shadow-sm">
                  <BadgeCheck className="size-5" />
                </span>
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight">
                    Scheme
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Assigned schemes and benefits for this customer
                  </p>
                </div>
              </div>
              <button
                type="button"
                className={`${mainButton} min-h-11 px-5`}
                onClick={() => setSchemeModalOpen(true)}
              >
                <span aria-hidden="true" className="text-base leading-none">
                  +
                </span>{" "}
                Assign Scheme
              </button>
            </div>
            {schemeQuery.loading ? (
              <p role="status" className="mt-6 text-xs text-slate-500">
                Loading scheme information…
              </p>
            ) : schemeQuery.failed ? (
              <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
                Scheme assignment information is currently unavailable.
              </div>
            ) : (
              <div className="mt-6 overflow-x-auto rounded-2xl border border-blue-100/80 bg-white/55">
                <table className="w-full min-w-[850px] border-collapse text-left">
                  <thead className="bg-blue-50/85 text-[11px] font-extrabold text-slate-700">
                    <tr>
                      <th className="px-4 py-4">#</th>
                      <th className="px-4 py-4">Scheme Name</th>
                      <th className="px-4 py-4">Scheme Type</th>
                      <th className="px-4 py-4">Status</th>
                      <th className="px-4 py-4">Assigned On</th>
                      <th className="px-4 py-4">Valid Till</th>
                      <th className="px-4 py-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-blue-100/80 text-xs text-slate-800">
                    {schemeQuery.data?.effectiveScheme ? (
                      <tr className="transition hover:bg-blue-50/45">
                        <td className="px-4 py-5 font-semibold">1</td>
                        <td className="px-4 py-5">
                          <span className="font-extrabold">
                            {schemeQuery.data.effectiveScheme.name}
                          </span>
                          {schemeQuery.data.source === "default" && (
                            <span className="ml-2 rounded-full border border-blue-200 bg-blue-50 px-2 py-1 text-[9px] font-bold text-blue-700">
                              Default scheme
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-5 text-slate-500">
                          Not specified
                        </td>
                        <td className="px-4 py-5">
                          <StatusPill
                            status={
                              schemeQuery.data.effectiveScheme.status === 1
                                ? "active"
                                : "inactive"
                            }
                          />
                        </td>
                        <td className="px-4 py-5 text-slate-600">
                          Not available
                        </td>
                        <td className="px-4 py-5 text-slate-600">
                          Not available
                        </td>
                        <td className="px-4 py-5 text-right">
                          <button
                            type="button"
                            className={softButton}
                            onClick={() => setSchemeModalOpen(true)}
                          >
                            Manage
                          </button>
                        </td>
                      </tr>
                    ) : (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-4 py-10 text-center text-xs text-slate-500"
                        >
                          No effective scheme is currently available for this
                          customer.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
        {activeTab === "kyc" && (
          <section
            id="profile-kyc"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={eyebrow}>Identity verification</p>
                <h2 className="mt-1 text-lg font-extrabold tracking-tight">
                  KYC documents
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Uploaded customer evidence and verification details.
                </p>
              </div>
              <span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
                <FileCheck2 className="size-5" />
              </span>
            </div>
            <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg">
              <div>
                <p className={label}>Current KYC status</p>
                <div className="mt-2">
                  <StatusPill status={kycStatus} />
                </div>
              </div>
              <div className="text-right">
                <p className={label}>Steps completed</p>
                <p className="mt-1 text-xl font-extrabold text-slate-800">
                  {profile.kyc?.steps_completed ?? "—"}
                </p>
              </div>
            </div>
            {kycDetailsQuery.loading && (
              <p role="status" className="mt-5 text-xs text-slate-500">
                Loading KYC documents…
              </p>
            )}
            {kycDetailsQuery.failed && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800"
              >
                KYC document details are currently unavailable.{" "}
                <Link
                  to={`/admin/kyc?userId=${encodeURIComponent(profile.id)}`}
                  className="ml-1 font-extrabold underline"
                >
                  Open KYC workspace
                </Link>
              </div>
            )}
            {!profile.kyc?.case_id && !kycDetailsQuery.loading && (
              <div className="mt-4 rounded-xl border border-dashed border-blue-200 bg-white/55 p-5 text-center text-xs text-slate-600">
                No KYC case is linked to this customer yet.
              </div>
            )}
            {kycDetailsQuery.data && (
              <div className="mt-5 space-y-5">
                <section>
                  <h3 className="mb-3 text-sm font-extrabold text-slate-900">
                    Uploaded media
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {[
                      ["selfie", "Selfie", Camera],
                      ["consent_video", "Video", Video],
                    ].map(([type, title, Icon]) => {
                      const asset = (kycDetailsQuery.data.media || []).find(
                        (item) =>
                          item.asset_type === type &&
                          ["uploaded", "verified"].includes(item.status),
                      );
                      return (
                        <article
                          key={type}
                          className="rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm"
                        >
                          <div className="flex items-center gap-3">
                            <span className="grid size-10 place-items-center rounded-xl bg-blue-50 text-blue-700">
                              <Icon className="size-5" />
                            </span>
                            <div className="min-w-0">
                              <h4 className="text-xs font-extrabold text-slate-900">
                                {title}
                              </h4>
                              <p className="mt-1 text-[10px] text-slate-500">
                                {asset
                                  ? `${asset.mime_type} · ${asset.status}`
                                  : "Not uploaded"}
                              </p>
                            </div>
                          </div>
                          {asset && (
                            <button
                              type="button"
                              className={`${softButton} mt-3 w-full`}
                              onClick={() => openKycDocument(asset)}
                            >
                              <Eye className="size-3.5" />
                              View securely
                            </button>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
                <section>
                  <h3 className="mb-3 text-sm font-extrabold text-slate-900">
                    Identity documents
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      ["aadhaar", "Aadhaar"],
                      ["pan", "PAN"],
                    ].map(([type, title]) => {
                      const records = (
                        kycDetailsQuery.data.verifications || []
                      ).filter((item) => item.verification_type === type);
                      const item =
                        records.findLast(
                          (record) => record.status === "verified",
                        ) || records.at(-1);
                      return (
                        <article
                          key={type}
                          className="rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <h4 className="text-xs font-extrabold text-slate-900">
                              {title}
                            </h4>
                            {item?.status ? (
                              <StatusPill status={item.status} />
                            ) : (
                              <span className="text-[10px] text-slate-500">
                                Not verified
                              </span>
                            )}
                          </div>
                          <p className="mt-2 text-xs font-semibold text-slate-700">
                            {item?.masked_identifier ||
                              "No document identifier available"}
                          </p>
                          {item?.verified_name && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Name: {item.verified_name}
                            </p>
                          )}
                          {item?.verified_at && (
                            <p className="mt-1 text-[10px] text-slate-400">
                              Verified {formatDateTime(item.verified_at)}
                            </p>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
                <section>
                  <h3 className="mb-3 text-sm font-extrabold text-slate-900">
                    Bank details
                  </h3>
                  {kycDetailsQuery.data.bankAccount ? (
                    <div className="rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
                            <Landmark className="size-5" />
                          </span>
                          <div>
                            <h4 className="text-xs font-extrabold text-slate-900">
                              {kycDetailsQuery.data.bankAccount.bank_name ||
                                "Bank name unavailable"}
                            </h4>
                            <p className="mt-1 text-[11px] text-slate-500">
                              Account ending{" "}
                              {kycDetailsQuery.data.bankAccount
                                .account_number_last4 || "—"}
                            </p>
                          </div>
                        </div>
                        <StatusPill
                          status={
                            kycDetailsQuery.data.bankAccount.verification_status
                          }
                        />
                      </div>
                      <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                        <p>
                          <span className="text-slate-500">
                            Account holder:{" "}
                          </span>
                          <strong>
                            {kycDetailsQuery.data.bankAccount
                              .account_holder_name || "Not available"}
                          </strong>
                        </p>
                        <p>
                          <span className="text-slate-500">IFSC: </span>
                          <strong>
                            {kycDetailsQuery.data.bankAccount.ifsc_code ||
                              "Not available"}
                          </strong>
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-blue-200 bg-white/55 p-4 text-xs text-slate-500">
                      Bank details not submitted.
                    </div>
                  )}
                </section>
                <p className="text-[10px] leading-5 text-slate-400">
                  Sensitive identity and bank information is limited to masked
                  identifiers and safe account metadata. Uploaded files are
                  opened using temporary secure links.
                </p>
              </div>
            )}
          </section>
        )}
        {activeTab === "security" && (
          <section
            id="profile-security"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={eyebrow}>Account protection</p>
                <h2 className="mt-1 text-lg font-extrabold tracking-tight">
                  Security
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Manage customer credentials securely.
                </p>
              </div>
              <span className="grid size-10 place-items-center rounded-xl bg-violet-50 text-violet-700">
                <ShieldCheck className="size-5" />
              </span>
            </div>
            <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-white/90 bg-white/65 p-4 shadow-sm backdrop-blur-lg">
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-slate-800">
                  Password reset
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Set a new password for this customer.
                </p>
              </div>
              <button
                type="button"
                className={softButton}
                onClick={() => setPasswordOpen((open) => !open)}
              >
                <KeyRound className="size-4" />
                {passwordOpen ? "Close" : "Reset"}
              </button>
            </div>
            {passwordOpen && (
              <div className="mt-4 rounded-2xl border border-white/90 bg-white/75 p-4 shadow-sm backdrop-blur-lg">
                <PasswordUpdateForm targetUserId={profile.id} compact />
              </div>
            )}
            <p className="mt-3 text-[10px] leading-5 text-slate-400">
              Existing passwords are never displayed. Additional session
              controls are not exposed by the current API.
            </p>
            <div
              className={`mt-5 flex flex-col justify-between gap-4 rounded-2xl border p-4 shadow-sm backdrop-blur-lg sm:flex-row sm:items-center ${profile.status === "active" ? "border-rose-200/90 bg-gradient-to-br from-rose-50/85 to-white/75" : "border-emerald-200/90 bg-gradient-to-br from-emerald-50/85 to-white/75"}`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className={`grid size-10 shrink-0 place-items-center rounded-xl border border-white/90 bg-white/75 shadow-sm ${profile.status === "active" ? "text-rose-600" : "text-emerald-700"}`}
                >
                  <LockKeyhole className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-slate-900">
                    Account actions
                  </p>
                  <p className="mt-1 max-w-3xl text-[11px] leading-5 text-slate-600">
                    Manage this customer’s account status. Deactivation blocks
                    sign-in; customer, KYC, wallet and transaction records are
                    retained.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border bg-white/80 px-4 py-2.5 text-xs font-extrabold shadow-[0_6px_18px_rgba(45,91,157,0.10)] backdrop-blur-xl transition focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${profile.status === "active" ? "border-rose-300 text-rose-700 hover:border-rose-400 hover:bg-rose-50 focus-visible:outline-rose-600" : "border-emerald-300 text-emerald-700 hover:border-emerald-400 hover:bg-emerald-50 focus-visible:outline-emerald-600"}`}
                disabled={updatingStatus || profile.status === "blocked"}
                onClick={() => {
                  const nextStatus =
                    profile.status === "active" ? "inactive" : "active";
                  const action =
                    nextStatus === "inactive" ? "deactivate" : "reactivate";
                  if (
                    window.confirm(
                      `Are you sure you want to ${action} ${profile.name || "this customer"}? ${nextStatus === "inactive" ? "They will be signed out and unable to sign in until reactivated." : "They will be able to sign in again."}`,
                    )
                  )
                    changeAccountStatus(nextStatus);
                }}
              >
                {updatingStatus
                  ? "Updating…"
                  : profile.status === "active"
                    ? "Deactivate account"
                    : profile.status === "inactive"
                      ? "Reactivate account"
                      : "Account blocked"}
              </button>
            </div>
            {Boolean(statusError) && (
              <p
                role="alert"
                className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
              >
                {statusError?.response?.data?.message ||
                  "Unable to update account status."}
              </p>
            )}
          </section>
        )}
        {activeTab === "wallet" && (
          <section
            id="profile-wallet"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className={eyebrow}>Funds and controls</p>
                <h2 className="mt-1 text-lg font-extrabold tracking-tight">
                  Wallet management
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Review wallet funds and apply controlled restrictions.
                </p>
              </div>
              <span className="grid size-10 place-items-center rounded-xl bg-cyan-50 text-cyan-700">
                <Wallet className="size-5" />
              </span>
            </div>
            <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
              <WalletMetric
                title="Wallet balance"
                amount="Unavailable"
                icon={Wallet}
                tone="bg-blue-50 text-blue-700"
              />
              <WalletMetric
                title="Locked amount"
                amount="Unavailable"
                icon={LockKeyhole}
                tone="bg-amber-50 text-amber-700"
              />
              <WalletMetric
                title="Available balance"
                amount="Unavailable"
                icon={CreditCard}
                tone="bg-emerald-50 text-emerald-700"
              />
            </div>
            <div className="mt-4 flex flex-col justify-between gap-3 rounded-2xl border border-amber-100 bg-gradient-to-br from-amber-50/85 to-white/75 p-4 shadow-sm backdrop-blur-lg sm:flex-row sm:items-center">
              <div>
                <p className="text-xs font-extrabold text-amber-900">
                  Wallet lock service is not connected
                </p>
                <p className="mt-1 max-w-3xl text-[11px] leading-5 text-amber-800">
                  The current project does not expose wallet balance or
                  lock/release endpoints for an individual customer. These
                  controls remain disabled until the backend contract and
                  authorization rules are implemented.
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" className={softButton} disabled>
                  <LockKeyhole className="size-4" />
                  Lock amount
                </button>
                <button type="button" className={softButton} disabled>
                  <CheckCircle2 className="size-4" />
                  Release
                </button>
              </div>
            </div>
          </section>
        )}
        {activeTab === "activity" && (
          <section
            id="profile-activity"
            className={`${panel} scroll-mt-24 p-5 sm:p-6`}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className={eyebrow}>Audit trail</p>
                <h2 className="mt-1 text-lg font-extrabold tracking-tight">
                  Recent activity
                </h2>
              </div>
              <CalendarDays className="size-5 text-blue-600" />
            </div>
            <div className="mt-4 flex flex-col items-center justify-center rounded-2xl border border-dashed border-blue-200/80 bg-white/55 px-4 py-7 backdrop-blur-lg text-center">
              <CalendarDays className="size-6 text-slate-300" />
              <p className="mt-2 text-xs font-bold text-slate-700">
                Activity history unavailable
              </p>
              <p className="mt-1 max-w-md text-[11px] leading-5 text-slate-500">
                A customer-specific audit-history endpoint is not currently
                exposed to this page.
              </p>
            </div>
          </section>
        )}
      </div>

      {editing && (
        <div
          className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-slate-950/45 p-4 backdrop-blur-sm"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingProfile)
              setEditing(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-customer-title"
            className="my-6 w-full max-w-2xl rounded-3xl border border-white/80 bg-gradient-to-br from-white/98 to-blue-50/95 p-5 shadow-2xl backdrop-blur-2xl sm:p-7"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={eyebrow}>Customer management</p>
                <h2
                  id="edit-customer-title"
                  className="mt-1 text-xl font-extrabold"
                >
                  Edit customer details
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Changes are saved to the customer record.
                </p>
              </div>
              <button
                type="button"
                className={softButton}
                onClick={() => setEditing(false)}
                disabled={savingProfile}
              >
                Close
              </button>
            </div>
            <form
              className="mt-5 grid gap-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                const editableFields = [
                  "mobile",
                  "email",
                  "shopname",
                  "address",
                  "city",
                  "state",
                  "pincode",
                ];
                const fields = Object.fromEntries(
                  editableFields
                    .filter(
                      (key) =>
                        typeof editForm[key] === "string" &&
                        editForm[key] !== (profile[key] ?? ""),
                    )
                    .map((key) => [key, editForm[key].trim()]),
                );
                if (!Object.keys(fields).length) {
                  setEditing(false);
                  return;
                }
                saveProfile(fields);
              }}
            >
              {Object.entries({
                mobile: "Mobile number",
                email: "Email address",
                shopname: "Shop / outlet",
                address: "Address",
                city: "City",
                state: "State",
                pincode: "Pincode",
              }).map(([key, title]) => (
                <label
                  key={key}
                  className="grid gap-1.5 text-xs font-bold text-slate-600"
                >
                  {title}
                  <input
                    value={editForm[key] ?? ""}
                    onChange={(event) =>
                      setEditForm((prev) => ({
                        ...prev,
                        [key]: event.target.value,
                      }))
                    }
                    maxLength={
                      key === "address" ? 255 : key === "shopname" ? 150 : 254
                    }
                    className="min-h-11 rounded-xl border border-blue-100 bg-white/75 px-3 text-sm font-medium text-slate-800 shadow-inner outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-200"
                  />
                </label>
              ))}
              {editError && (
                <p
                  role="alert"
                  className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"
                >
                  {editError}
                </p>
              )}
              <div className="mt-2 flex justify-end gap-2 sm:col-span-2">
                <button
                  type="button"
                  className={softButton}
                  onClick={() => setEditing(false)}
                  disabled={savingProfile}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={mainButton}
                  disabled={savingProfile}
                >
                  {savingProfile ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {schemeModalOpen && (
        <SchemeAssignmentModal
          customers={[{ id: profile.id, name: profile.name }]}
          onClose={() => setSchemeModalOpen(false)}
          onAssigned={() => {
            setSchemeModalOpen(false);
            void schemeQuery.refresh();
          }}
        />
      )}
    </main>
  );
}
