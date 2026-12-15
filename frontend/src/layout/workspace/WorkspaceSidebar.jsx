import { flushSync } from "react-dom";
import { useReducedMotion } from "motion/react";
import { LogOut, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { WorkspaceBrand } from "./WorkspaceHeader";

export function AdminSignOut({ logout }) {
  return (
    <button
      type="button"
      className="gw-chip gw-admin-sign-out"
      aria-label="Sign out"
      title="Sign out"
      onClick={logout}
    >
      <LogOut size={18} aria-hidden="true" />
      <span className="gw-nav-label">Sign Out</span>
    </button>
  );
}

export default function WorkspaceSidebar({
  admin,
  collapsed,
  setCollapsed,
  logout,
  children,
}) {
  const reduced = useReducedMotion();
  const collapseLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  function toggleSidebar(event) {
    const toggle = () => setCollapsed((value) => !value);
    const frame = event.currentTarget.closest(".gw-frame");

    if (
      admin ||
      !frame ||
      reduced ||
      !document.startViewTransition ||
      !window.matchMedia("(min-width: 901px)").matches ||
      document.hidden
    ) {
      toggle();
      return;
    }

    // Animate only the two affected regions, never the whole viewport.
    if (frame.hasAttribute("data-ptg-sidebar-transition")) return;
    frame.setAttribute("data-ptg-sidebar-transition", "");
    const cleanup = () => frame.removeAttribute("data-ptg-sidebar-transition");

    try {
      const transition = document.startViewTransition(() => {
        if (frame.isConnected) flushSync(toggle);
      });
      transition.ready.catch(() => {});
      transition.finished.then(cleanup, cleanup);
    } catch {
      cleanup();
      toggle();
    }
  }

  return (
    <aside className="gw-sidebar">
      <div
        className={admin ? "gw-admin-sidebar-top" : "gw-customer-sidebar-top"}
      >
        <WorkspaceBrand admin={admin} />
        <button
          type="button"
          className={
            admin ? "gw-chip gw-admin-collapse" : "gw-chip gw-customer-collapse"
          }
          aria-label={collapseLabel}
          title={collapseLabel}
          aria-expanded={!collapsed}
          aria-controls={
            admin ? "admin-sidebar-navigation" : "customer-sidebar-navigation"
          }
          onClick={toggleSidebar}
        >
          {collapsed ? (
            <PanelLeftOpen size={18} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={18} aria-hidden="true" />
          )}
        </button>
      </div>
      {children}
      {admin && (
        <div className="gw-admin-sidebar-footer">
          <AdminSignOut logout={logout} />
        </div>
      )}
    </aside>
  );
}
