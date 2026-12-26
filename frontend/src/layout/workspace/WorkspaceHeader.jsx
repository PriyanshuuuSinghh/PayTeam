import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowUpRight, LogOut, Menu, Moon, RefreshCw, Search, Sun, UserRound, X } from "lucide-react";
import { useCustomerServiceAvailability, useCustomerServices } from "../../myapp/services/useCustomerServices.js";
import { buildWorkspaceSearchItems, filterWorkspaceSearchItems } from "./workspaceSearch.js";
import CustomerAccountMenu from "../../components/workspace/CustomerAccountMenu";

export function WorkspaceBrand({ admin, verification = false }) {
  const content = (
    <>
      <span className="gw-logo">
        <img src="/payteam-mark.svg" alt="" />
      </span>
      <span>
        <strong>PayTeam</strong>
        <small>{admin ? "Admin workspace" : "Payments for everyday life"}</small>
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

const WorkspaceSearch = memo(function WorkspaceSearch({ admin, customerKycApproved }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const input = useRef(null);
  const location = useLocation();
  const term = query.trim().toLowerCase();
  const available = useCustomerServices(!admin && customerKycApproved && open);
  const items = useMemo(
    () => buildWorkspaceSearchItems({ admin, customerKycApproved, available }),
    [admin, customerKycApproved, available],
  );
  const results = useMemo(() => filterWorkspaceSearchItems(items, term), [items, term]);
  const visible = open && Boolean(term);

  useEffect(() => {
    setQuery("");
    setOpen(false);
  }, [location.key]);

  useEffect(() => {
    function onKey(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        input.current?.focus();
      }
    }
    function onPointer(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  return (
    <div
      ref={root}
      className="gw-search gw-inline-search"
      role="search"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          input.current?.focus();
          setOpen(false);
        }
      }}
    >
      <Search size={20} aria-hidden="true" />
      <input
        ref={input}
        type="text"
        aria-label="Search workspace pages and services"
        aria-keyshortcuts="Control+K Meta+K"
        aria-controls={visible ? "gw-search-results" : undefined}
        placeholder="Search workspace..."
        autoComplete="off"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={event => {
          setQuery(event.target.value);
          setOpen(true);
        }}
      />
      {query ? (
        <button type="button" className="gw-search-clear" aria-label="Clear search" onClick={() => {
          setQuery("");
          input.current?.focus();
        }}>
          <X size={16} />
        </button>
      ) : <kbd aria-hidden="true">Ctrl + K</kbd>}
      {visible && (
        <div id="gw-search-results" className="gw-results gw-inline-results" aria-label="Search results">
          {results.map(({ label, to, icon: Icon, locked }) => (
            <Link key={to} to={to} onClick={() => {
              setQuery("");
              setOpen(false);
            }}>
              {Icon && <Icon size={17} aria-hidden="true" />}
              {label}
              <small>{locked ? "Unavailable" : <ArrowUpRight size={14} />}</small>
            </Link>
          ))}
          {!results.length && <p role="status">No matching pages or services.</p>}
        </div>
      )}
    </div>
  );
});

function DashboardRefreshButton({ summary }) {
  const availability = useCustomerServiceAvailability(true);
  const busy = summary.fetching || availability.fetching;
  const failed = summary.failed || ["error", "kyc"].includes(availability.status);
  const label = busy ? "Refreshing dashboard" : failed ? "Retry dashboard" : "Refresh dashboard";
  const confirmed = summary.updatedAt
    ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", timeStyle: "medium" }).format(new Date(summary.updatedAt))
    : null;
  return (
    <button
      type="button"
      className="gw-round ptg-dashboard-toolbar-refresh"
      data-refresh-state={busy ? "loading" : failed ? "error" : "ready"}
      aria-label={label}
      aria-busy={busy}
      disabled={busy}
      title={confirmed ? label + " · Last confirmed " + confirmed + " IST" : label}
      onClick={() => { void Promise.all([summary.refresh(), availability.refresh(true)]); }}
    >
      <RefreshCw aria-hidden="true" />
    </button>
  );
}

function WorkspaceHeader({
  admin,
  customerKycPage,
  userName,
  sessionTag,
  theme,
  toggleTheme,
  logout,
  openMenu,
  customerKycApproved,
  dashboardRefresh,
}) {
  if (customerKycPage) {
    return (
      <header className="gw-header gw-kyc-branding" aria-label="Verification workspace">
        <WorkspaceBrand admin={admin} verification />
        <div className="gw-actions">
          <button
            type="button"
            className="gw-round"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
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
      <WorkspaceSearch admin={admin} customerKycApproved={customerKycApproved} />
      {!admin && dashboardRefresh && <DashboardRefreshButton summary={dashboardRefresh} />}
      <CustomerAccountMenu
        admin={admin}
        name={userName}
        sessionTag={sessionTag}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSignOut={logout}
      />
    </header>
  );
}

export default memo(WorkspaceHeader);
