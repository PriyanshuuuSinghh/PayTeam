import { Link } from "react-router-dom";
import { LogOut, Menu, Moon, Search, Sun, UserRound } from "lucide-react";
import CustomerAccountMenu from "../../components/workspace/CustomerAccountMenu";

export function WorkspaceBrand({ admin, verification = false }) {
  const content = (
    <>
      <span className="gw-logo">
        <img src="/payteam-mark.svg" alt="" />
      </span>
      <span>
        <strong>PayTeam</strong>
        <small>
          {admin ? "Admin workspace" : "Payments for everyday life"}
        </small>
      </span>
    </>
  );

  if (verification) return <div className="gw-brand">{content}</div>;

  return (
    <Link
      className="gw-brand"
      to={admin ? "/admin/dashboard" : "/user/dashboard"}
      aria-label="PayTeam dashboard"
    >
      {content}
    </Link>
  );
}

export default function WorkspaceHeader({
  admin,
  customerKycPage,
  userName,
  theme,
  toggleTheme,
  logout,
  openMenu,
  openSearch,
}) {
  if (customerKycPage) {
    return (
      <header
        className="gw-header gw-kyc-branding"
        aria-label="Verification workspace"
      >
        <WorkspaceBrand admin={admin} verification />
        <div className="gw-actions">
          <button
            type="button"
            className="gw-round"
            onClick={toggleTheme}
            aria-label={
              theme === "dark"
                ? "Switch to light theme"
                : "Switch to dark theme"
            }
          >
            {theme === "dark" ? <Sun /> : <Moon />}
          </button>
          <button type="button" className="gw-kyc-sign-out" onClick={logout}>
            <LogOut size={18} aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>
    );
  }

  const searchHint = admin
    ? "Find a customer directory, service or page…"
    : "Find a service, payment or page…";

  return (
    <header
      className={admin ? "gw-admin-tools" : "gw-customer-tools"}
      aria-label="Workspace utilities"
    >
      <button
        type="button"
        className="gw-round gw-menu"
        aria-label="Open navigation"
        onClick={openMenu}
      >
        <Menu />
      </button>
      <WorkspaceBrand admin={admin} />
      <button
        type="button"
        className="gw-search"
        aria-label={"Search workspace. " + searchHint}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={openSearch}
      >
        <Search size={20} aria-hidden="true" />
        <span>Search workspace...</span>
        <kbd aria-hidden="true">Ctrl + K</kbd>
      </button>
      {admin ? (
        <Link
          className="gw-round gw-admin-profile"
          to="/admin/profile"
          aria-label="My profile"
          title="My profile"
        >
          <UserRound />
        </Link>
      ) : (
        <CustomerAccountMenu
          name={userName}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSignOut={logout}
        />
      )}
    </header>
  );
}
