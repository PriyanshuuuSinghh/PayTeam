import { useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, Pencil, ShieldCheck } from "lucide-react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { getCurrentUser } from "../../auth/authApi.js";
import { useAuth } from "../../auth/useAuth.js";
import AdminAccountOtpDialog from "../components/AdminAccountOtpDialog";
import { Button, Details, Notice, ReadState } from "./OperationsUI";

export default function SettingsAccount() {
  const { user, isAdmin, sessionTag, updateUser } = useAuth();
  const [purpose, setPurpose] = useState(null);
  const [notice, setNotice] = useState("");
  const profile = useReadApi({
    key: ["settings-admin-profile", sessionTag],
    enabled: isAdmin && Boolean(sessionTag),
    group: "customers",
    load: async ({ signal }) => {
      const response = await getCurrentUser({ signal });
      const record = response?.data?.data ?? response?.data ?? response;
      if (
        Number(record?.role_id) !== 1 ||
        String(record.id) !== String(user?.id)
      )
        throw new Error("Unable to verify your admin profile.");
      return record;
    },
  });

  async function onSaved({ sessionsRevoked }) {
    // Use the existing session invalidation and authoritative profile reload,
    // identical to the established AdminProfile OTP flow.
    if (sessionsRevoked) {
      window.dispatchEvent(new Event("payteam:session-invalidated"));
      return;
    }
    const result = await profile.refresh();
    if (result.data && !result.error && !result.aborted) {
      updateUser(result.data);
      setNotice("Account details updated.");
    }
  }

  return (
    <ReadState result={profile}>
      {(record) => (
        <div className="settings-account-grid">
          <section className="pt-panel settings-panel">
            <div className="settings-panel-heading settings-heading-row">
              <h2>Admin profile</h2>
              <Button
                onClick={() => {
                  setNotice("");
                  setPurpose("profile");
                }}
              >
                <Pencil size={16} aria-hidden="true" /> Edit details
              </Button>
            </div>
            <Details
              items={[
                ["Name", record.name || "Not provided"],
                ["Admin ID", `#${record.id}`],
                ["Registered email", record.email || "Not provided"],
                ["Registered mobile", record.mobile || "Not provided"],
              ]}
            />
            <Notice>{notice}</Notice>
          </section>
          <section className="pt-panel settings-panel">
            <div className="settings-panel-heading">
              <ShieldCheck size={20} aria-hidden="true" />
              <h2>Password &amp; security</h2>
            </div>
            <div className="settings-account-action">
              <div>
                <strong>Change password</strong>
                <p className="ops-muted">
                  Verify with your current password and registered mobile.
                </p>
              </div>
              <Button onClick={() => setPurpose("password")}>
                <KeyRound size={16} aria-hidden="true" /> Change password
              </Button>
            </div>
            <div className="settings-account-action">
              <div>
                <strong>Password recovery</strong>
                <p className="ops-muted">
                  Request a recovery code for your account.
                </p>
              </div>
              <Link className="pt-button" to="/forgot-password">
                Reset password
              </Link>
            </div>
          </section>
          {purpose && (
            <AdminAccountOtpDialog
              purpose={purpose}
              profile={record}
              onClose={() => setPurpose(null)}
              onSaved={onSaved}
            />
          )}
        </div>
      )}
    </ReadState>
  );
}
