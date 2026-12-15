import React, { useCallback, useEffect, useState } from "react";
import { useReadApi } from "../../hooks/useReadApi.js";
import {
  Link,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  User,
  Mail,
  Phone,
  Store,
  MapPin,
  ShieldCheck,
  Building,
  KeyRound,
  Pencil,
} from "lucide-react";
import { getCurrentUser } from "../../myapp/auth/authApi.js";
import { fetchBackendUserById } from "../../myapp/admin/services/adminApi";
import { getRoleMeta, isAdminRole } from "../../constants/roles";
import { useAuth } from "../../myapp/auth/useAuth.js";
import PasswordUpdateForm from "../../myapp/auth/components/PasswordUpdateForm";
import AdminAccountOtpDialog from "../../myapp/admin/components/AdminAccountOtpDialog";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";

function responseData(response) {
  return response?.data?.data || response?.data || response;
}

export function AdminProfile({ targetUserId }) {
  const resource = useReadApi({
    key: ["profile", targetUserId ?? "me"],
    load: async ({ signal }) =>
      responseData(
        targetUserId
          ? await fetchBackendUserById(targetUserId, { signal })
          : await getCurrentUser(),
      ),
    group: "customers",
  });
  return <UserProfile targetUserId={targetUserId} resource={resource} />;
}

export default function UserProfile({ targetUserId, resource }) {
  const params = useParams();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const id = targetUserId || params.id;
  const { user: authenticatedUser, verifySession } = useAuth();
  const [localProfile, setProfile] = useState(null);
  const [localLoading, setLoading] = useState(true);
  const [localError, setError] = useState("");
  const usingCache = Boolean(resource);
  const profile = usingCache ? resource.data : localProfile;
  const loading = usingCache ? resource.loading : localLoading;
  const error = usingCache
    ? resource.error &&
      (resource.error.response?.data?.message || "Could not load this profile.")
    : localError;
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [adminAction, setAdminAction] = useState(null);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = id
        ? await fetchBackendUserById(id)
        : await getCurrentUser();
      setProfile(responseData(response));
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message || "Could not load this profile.",
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (!usingCache) loadProfile();
  }, [loadProfile, usingCache]);

  if (loading)
    return (
      <div className="max-w-4xl mx-auto bg-white rounded-2xl p-6 border border-slate-200 text-sm text-slate-500">
        Loading profile…
      </div>
    );
  if (error || !profile)
    return (
      <div
        role="alert"
        className="max-w-4xl mx-auto bg-white rounded-2xl p-6 border border-rose-200 text-sm text-rose-700"
      >
        {error || "Profile not found."}
      </div>
    );

  const roleMeta = getRoleMeta(profile) || {
    name: profile.role_name || "Partner",
  };
  const status = String(profile.kyc?.status || "Not started").toLowerCase();
  const ownProfile =
    !id || String(authenticatedUser?.id) === String(profile.id);
  const admin = Number(authenticatedUser?.role_id) === 1;
  const ownAdmin = ownProfile && admin && Number(profile.role_id) === 1;
  function adminChangeSaved({ sessionsRevoked }) {
    if (sessionsRevoked) {
      window.dispatchEvent(new Event("payteam:session-invalidated"));
      return;
    }
    if (resource) void resource.refresh();
    else void loadProfile();
    void verifySession();
  }
  const directoryBase = location.pathname.startsWith("/admin/users/")
    ? "/admin/users"
    : location.pathname.startsWith("/user/team/")
      ? "/user/team"
      : "";
  const directoryRoleId = searchParams.get("roleId");
  const directoryHref = directoryBase
    ? `${directoryBase}${directoryRoleId ? `?roleId=${encodeURIComponent(directoryRoleId)}` : ""}`
    : "";

  const details = [
    [Mail, "Email Address", profile.email],
    [Phone, "Mobile Number", profile.mobile],
    [Store, "Business / Shop", profile.shopname],
    [MapPin, "Operating Address", profile.address],
    [
      Building,
      "City / State",
      [profile.city, profile.state, profile.pincode].filter(Boolean).join(", "),
    ],
    [User, "Parent / Sponsor", profile.parent_name],
    [Building, "Company", profile.company_name],
    [
      Building,
      "Account Created",
      profile.created_at
        ? new Date(profile.created_at).toLocaleDateString()
        : null,
    ],
  ];

  return (
    <div className="admin-glass-workview space-y-6 max-w-4xl mx-auto">
      <div>
        {directoryHref && (
          <Link
            to={directoryHref}
            className="inline-block text-xs font-semibold text-blue-700 hover:text-blue-900 mb-3"
          >
            Back to directory
          </Link>
        )}
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          {ownProfile ? "My Account Profile" : "User Profile"}
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          Profile details from your PayTeam account
        </p>
      </div>

      <div className="admin-glass-card bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-slate-100 gap-4">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white font-extrabold text-2xl flex items-center justify-center shadow-sm">
              {profile.name?.charAt(0)?.toUpperCase() || "U"}
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {profile.name || "PayTeam User"}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono">
                {isAdminRole(profile) ? "Account" : "Customer"} ID: #
                {profile.id} · {roleMeta.name}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Account: {profile.status || "Unavailable"}
              </p>
            </div>
          </div>
          {!isAdminRole(profile) && (
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 bg-blue-50 border border-blue-200 rounded-xl text-xs font-semibold text-blue-700">
              <ShieldCheck className="w-4 h-4" /> KYC:{" "}
              {status.replaceAll("_", " ")}
              {profile.kyc?.steps_completed !== undefined && (
                <span>· {profile.kyc.steps_completed} steps</span>
              )}
            </div>
          )}
          {ownAdmin && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setAdminAction("profile")}
            >
              <Pencil aria-hidden="true" /> Edit details
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 text-xs">
          {details.map(([Icon, label, value]) => (
            <div key={label} className="space-y-1">
              <span className="text-slate-400 font-medium flex items-center gap-1.5">
                <Icon className="w-3.5 h-3.5" />
                {label}
              </span>
              <span className="font-semibold text-slate-800 text-sm block">
                {value || "Not provided"}
              </span>
            </div>
          ))}
          {!isAdminRole(profile) && (
            <div className="space-y-1">
              <span className="text-slate-400 font-medium flex items-center gap-1.5">
                <Building className="w-3.5 h-3.5" />
                Business Constitution
              </span>
              <span className="font-semibold text-slate-800 text-sm block">
                {profile.kyc?.business_type || "Not provided"}
              </span>
            </div>
          )}
        </div>
      </div>

      {ownAdmin && (
        <section className="admin-glass-card bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Password &amp; security
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Verify with your current password and registered mobile.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setAdminAction("password")}
          >
            <KeyRound aria-hidden="true" /> Change password
          </Button>
        </section>
      )}
      {ownProfile && !ownAdmin && <PasswordUpdateForm />}
      {ownAdmin && adminAction && (
        <AdminAccountOtpDialog
          purpose={adminAction}
          profile={profile}
          onClose={() => setAdminAction(null)}
          onSaved={adminChangeSaved}
        />
      )}
      {!ownProfile && admin && Number(profile.role_id) !== 1 && (
        <div className="admin-glass-card bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
          <Button
            type="button"
            onClick={() => setResetDialogOpen(true)}
            className="bg-blue-600 text-white hover:bg-blue-700"
          >
            <KeyRound className="w-4 h-4" /> Reset Password
          </Button>
        </div>
      )}

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Reset User Password</DialogTitle>
            <DialogDescription>
              Set a new password for this account.
            </DialogDescription>
          </DialogHeader>
          <PasswordUpdateForm
            targetUserId={profile.id}
            compact
            onSuccess={() => setResetDialogOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
