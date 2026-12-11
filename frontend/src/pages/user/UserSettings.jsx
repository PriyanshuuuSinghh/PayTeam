import { KeyRound } from "lucide-react";
import { Link } from "react-router-dom";
import PasswordUpdateForm from "../../myapp/auth/components/PasswordUpdateForm";
import { useAuth } from "../../myapp/auth/useAuth.js";

export default function UserSettings() {
  const { isAdmin } = useAuth();
  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      <h1>Account settings</h1>
      {isAdmin ? (
        <Link className="gw-chip" to="/admin/profile">
          <KeyRound size={15} />
          Manage password and security
        </Link>
      ) : (
        <PasswordUpdateForm />
      )}
      <section className="gw-panel gw-settings">
        <h2>Password recovery</h2>
        <p>Request a recovery code for your account.</p>
        <Link className="gw-chip" to="/forgot-password">
          <KeyRound size={15} />
          Reset password
        </Link>
      </section>
    </div>
  );
}
