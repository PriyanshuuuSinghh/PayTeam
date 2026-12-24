import { useId, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { formatMoney } from "../../../components/workspace/format.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { Link } from "react-router-dom";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";
import {
  BadgeCheck,
  CalendarDays,
  Camera,
  RefreshCw,
  Edit3,
  ChevronRight,
  Activity,
  UserRoundCheck,
  UserRoundX,
  IdCard,
  Layers,
  Mail,
  MapPin,
  Phone,
  Shield,
  UserRound,
  Eye,
  FileCheck2,
  KeyRound,
  Landmark,
  LockKeyhole,
  ShieldCheck,
  Video,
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
import WalletRibbon from "../../dashboard/WalletRibbon.jsx";
import "./adminCustomerProfile.css";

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
const panel = "pt-admin-profile-panel";
const label = "text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500";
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

const profileTabs = [
  ["overview", "Overview"],
  ["scheme", "Scheme"],
  ["kyc", "KYC documents"],
  ["security", "Security"],
  ["wallet", "Wallet"],
  ["activity", "Activity"],
];

export function ProfileTabs({ activeTab, onSelect }) {
  const reducedMotion = useReducedMotion();
  const pillId = useId();
  function handleKeyDown(event, index) {
    const count = profileTabs.length;
    const next = {
      ArrowLeft: (index + count - 1) % count,
      ArrowRight: (index + 1) % count,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const id = profileTabs[next][0];
    onSelect(id);
    event.currentTarget.parentElement
      .querySelectorAll('[role="tab"]')
      [next]?.focus();
  }

  return (
    <motion.div
      layoutScroll
      aria-label="Customer profile sections"
      role="tablist"
      aria-orientation="horizontal"
      className="pt-admin-profile-tabs"
    >
      {profileTabs.map(([id, title], index) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`profile-tab-${id}`}
          aria-selected={activeTab === id}
          aria-controls={`profile-panel-${id}`}
          tabIndex={activeTab === id ? 0 : -1}
          onClick={() => onSelect(id)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {activeTab === id && (
            <motion.span
              aria-hidden="true"
              className="pt-admin-profile-tab-pill"
              layoutId={
                reducedMotion
                  ? undefined
                  : `customer-profile-selection-${pillId}`
              }
              initial={false}
              transition={{
                duration: reducedMotion ? 0 : 0.325,
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          )}
          <span className="pt-admin-profile-tab-label">{title}</span>
        </button>
      ))}
    </motion.div>
  );
}

function DetailRows({ rows }) {
  return (
    <dl className="pt-admin-profile-rows">
      {rows.map(([title, value, Icon]) => (
        <div key={title}>
          <dt>
            {Icon && <Icon size={17} aria-hidden="true" />}
            {title}
          </dt>
          <dd>{value || "Not provided"}</dd>
        </div>
      ))}
    </dl>
  );
}

function StatusText({ status }) {
  const state = String(status || "").toLowerCase();
  const tone = ["active", "approved", "verified", "completed"].includes(state)
    ? "success"
    : ["pending", "submitted", "under_review"].includes(state)
      ? "pending"
      : ["blocked", "rejected", "failed"].includes(state)
        ? "error"
        : "neutral";

  return (
    <span className="pt-admin-profile-status" data-tone={tone}>
      {titleCase(status)}
    </span>
  );
}

export function WalletMetric({ title, amount, primary = false, onView }) {
  return (
    <section
      className={
        primary
          ? `pt-admin-profile-wallet${onView ? " pt-admin-profile-wallet-with-action" : ""}`
          : "pt-admin-profile-panel pt-admin-profile-wallet-secondary"
      }
    >
      {primary && <WalletRibbon />}
      <div className="pt-admin-profile-wallet-content">
        <h2>{title}</h2>
        <p>{formatMoney(amount) ?? "Unavailable"}</p>
      </div>
      {onView && (
        <button
          type="button"
          className="pt-admin-profile-wallet-link"
          onClick={onView}
        >
          View wallet <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

export function ProfileOverview({
  profile,
  mainBalance,
  kycStatus,
  onViewWallet,
}) {
  const accountStatus = String(profile.status ?? "").toLowerCase();
  const AccountStatusIcon =
    accountStatus === "active"
      ? UserRoundCheck
      : ["inactive", "blocked"].includes(accountStatus)
        ? UserRoundX
        : UserRound;
  return (
    <div id="profile-overview" className="pt-admin-profile-overview">
      <section className={panel}>
        <h2 className="pt-admin-profile-panel-heading">
          Contact &amp; personal details
        </h2>
        <DetailRows
          rows={[
            ["Full name", profile.name, UserRound],
            ["Mobile number", profile.mobile, Phone],
            ["Email address", profile.email, Mail],
            ["City", profile.city, MapPin],
            ["State", profile.state, Layers],
          ]}
        />
      </section>
      <div className="pt-admin-profile-summary">
        <WalletMetric
          title="Main wallet balance"
          amount={mainBalance}
          primary
          onView={onViewWallet}
        />
        <section className={panel}>
          <h2 className="pt-admin-profile-panel-heading">Account details</h2>
          <DetailRows
            rows={[
              ["Customer ID", `#${profile.id}`, IdCard],
              ["Member since", formatDate(profile.created_at), CalendarDays],
              [
                "Last activity",
                formatDateTime(profile.last_login_at),
                Activity,
              ],
              [
                "Account status",
                <StatusText key="account-status" status={profile.status} />,
                AccountStatusIcon,
              ],
              [
                "KYC verification",
                <StatusText
                  key="kyc-status"
                  status={kycStatus ?? profile.kyc?.status ?? "not_started"}
                />,
                Shield,
              ],
            ]}
          />
        </section>
      </div>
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

  const mainBalance =
    profile.wallet?.main_wallet ?? profile.main_wallet_balance;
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
    <main className="pt-admin-profile">
      <div className="pt-admin-profile-breadcrumb">
        <SeamlessBack to="/admin/users" label="Back to customers" />
        <Link to="/admin/users">Customers</Link>
        <span aria-hidden="true">/</span>
        <span>Customer #{profile.id}</span>
      </div>

      <header className="pt-admin-profile-header">
        <div className="pt-admin-profile-identity">
          <div className="pt-admin-profile-avatar">
            {initials}
            {selfieQuery.data?.documentUrl && (
              <img
                key={selfieQuery.data.documentUrl}
                src={selfieQuery.data.documentUrl}
                alt={`${profile.name || "Customer"} profile`}
                referrerPolicy="no-referrer"
                decoding="async"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
            )}
          </div>
          <div className="min-w-0">
            <h1>{profile.name || "Customer"}</h1>
            <p>
              Customer #{profile.id} · Member since{" "}
              {formatDate(profile.created_at)}
            </p>
          </div>
        </div>
        <div className="pt-admin-profile-header-actions">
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
      </header>

      <ProfileTabs activeTab={activeTab} onSelect={setActiveTab} />

      <ProfileTabContent
        key={activeTab}
        activeTab={activeTab}
        profile={profile}
        mainBalance={mainBalance}
        kycStatus={kycStatus}
        schemeQuery={schemeQuery}
        kycDetailsQuery={kycDetailsQuery}
        profileQuery={profileQuery}
        passwordOpen={passwordOpen}
        updatingStatus={updatingStatus}
        statusError={statusError}
        changeAccountStatus={changeAccountStatus}
        openKycDocument={openKycDocument}
        onTogglePassword={() => setPasswordOpen((open) => !open)}
        onManageScheme={() => setSchemeModalOpen(true)}
        onViewWallet={() => {
          setActiveTab("wallet");
          document.getElementById("profile-tab-wallet")?.focus();
        }}
      />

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

/** Presentational tab content: API reads and mutation guards remain in the route. */
export function ProfileTabContent({
  activeTab,
  profile,
  mainBalance,
  kycStatus,
  schemeQuery,
  kycDetailsQuery,
  profileQuery,
  passwordOpen,
  updatingStatus,
  statusError,
  changeAccountStatus,
  openKycDocument,
  onTogglePassword,
  onManageScheme,
  onViewWallet,
}) {
  return (
    <div
      key={activeTab}
      role="tabpanel"
      id={`profile-panel-${activeTab}`}
      aria-labelledby={`profile-tab-${activeTab}`}
      tabIndex={0}
      className="pt-admin-profile-tab-content"
    >
      {activeTab === "overview" && (
        <ProfileOverview
          profile={profile}
          mainBalance={mainBalance}
          kycStatus={kycStatus}
          onViewWallet={onViewWallet}
        />
      )}
      {activeTab === "scheme" && (
        <section id="profile-scheme" className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl border border-white bg-gradient-to-br from-emerald-50 to-emerald-100 text-emerald-700 shadow-sm">
                <BadgeCheck className="size-5" />
              </span>
              <div>
                <h2 className="text-xl font-semibold tracking-tight">Scheme</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Effective scheme for this customer
                </p>
              </div>
            </div>
            <button
              type="button"
              className={`${mainButton} min-h-11 px-5`}
              onClick={onManageScheme}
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
              <table className="w-full min-w-[430px] border-collapse text-left">
                <thead className="bg-blue-50/85 text-[11px] font-extrabold text-slate-700">
                  <tr>
                    <th className="px-4 py-4">Scheme Name</th>

                    <th className="px-4 py-4">Status</th>

                    <th className="px-4 py-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-100/80 text-xs text-slate-800">
                  {schemeQuery.data?.effectiveScheme ? (
                    <tr className="transition hover:bg-blue-50/45">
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
                      <td className="px-4 py-5">
                        <StatusPill
                          status={
                            schemeQuery.data.effectiveScheme.status === 1
                              ? "active"
                              : "inactive"
                          }
                        />
                      </td>
                      <td className="px-4 py-5 text-right">
                        <button
                          type="button"
                          className={softButton}
                          onClick={onManageScheme}
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr>
                      <td
                        colSpan={3}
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
        <section id="profile-kyc" className={panel}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="mt-1 text-xl font-semibold tracking-tight">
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
          <div className="mt-4 flex items-center justify-between pt-admin-profile-inset p-4">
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
                        className="pt-admin-profile-inset p-4"
                      >
                        <div className="flex items-center gap-3">
                          <span className="grid size-10 place-items-center rounded-xl bg-blue-50 text-blue-700">
                            <Icon className="size-5" />
                          </span>
                          <div className="min-w-0">
                            <h4 className="text-sm font-semibold text-slate-900">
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
                            className={`${softButton} mt-3`}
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
                        className="pt-admin-profile-inset p-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <h4 className="text-sm font-semibold text-slate-900">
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
                  <div className="pt-admin-profile-inset p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
                          <Landmark className="size-5" />
                        </span>
                        <div>
                          <h4 className="text-sm font-semibold text-slate-900">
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
                        <span className="text-slate-500">Account holder: </span>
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
                identifiers and safe account metadata. Uploaded files are opened
                using temporary secure links.
              </p>
            </div>
          )}
        </section>
      )}
      {activeTab === "security" && (
        <section id="profile-security" className={panel}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="mt-1 text-xl font-semibold tracking-tight">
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
          <div className="mt-4 flex items-center justify-between gap-3 pt-admin-profile-inset p-4">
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
              onClick={onTogglePassword}
            >
              <KeyRound className="size-4" />
              {passwordOpen ? "Close" : "Reset"}
            </button>
          </div>
          {passwordOpen && (
            <div className="mt-4 pt-admin-profile-inset p-4">
              <PasswordUpdateForm targetUserId={profile.id} compact />
            </div>
          )}
          <p className="mt-3 text-[10px] leading-5 text-slate-400">
            Existing passwords are never displayed.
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
        <section id="profile-wallet">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="mt-1 text-xl font-semibold tracking-tight">
                Wallet balances
              </h2>
            </div>
            <button
              type="button"
              className={softButton}
              onClick={() => profileQuery.refresh()}
              disabled={profileQuery.fetching}
            >
              <RefreshCw
                className={`size-4 ${profileQuery.fetching ? "animate-spin" : ""}`}
              />
              {profileQuery.fetching ? "Refreshing…" : "Refresh balances"}
            </button>
          </div>
          <div className="pt-admin-profile-wallet-grid">
            <WalletMetric
              title="Main wallet balance"
              amount={mainBalance}
              primary
            />
            <WalletMetric
              title="PG Wallet"
              amount={profile.wallet?.pg_wallet}
            />
            <WalletMetric
              title="Settlement Wallet"
              amount={profile.wallet?.settlement_wallet}
            />
          </div>
          <p className="mt-4 text-sm text-slate-600">
            Settlement Wallet shows verified T+1 payments awaiting release.
          </p>
        </section>
      )}
      {activeTab === "activity" && (
        <section id="profile-activity" className={panel}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="mt-1 text-xl font-semibold tracking-tight">
                Recent activity
              </h2>
            </div>
            <CalendarDays className="size-5 text-blue-600" />
          </div>
          <DetailRows
            rows={[
              ["Last recorded sign-in", formatDateTime(profile.last_login_at)],
            ]}
          />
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
  );
}
