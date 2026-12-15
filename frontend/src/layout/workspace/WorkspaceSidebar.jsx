import { useCallback, useEffect, useRef } from "react";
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
  const dockFrame = useRef(0);
  const dockIcons = useRef(new Set());

  const resetDock = useCallback(() => {
    if (dockFrame.current) cancelAnimationFrame(dockFrame.current);
    dockFrame.current = 0;
    for (const icon of dockIcons.current) {
      icon.style.removeProperty("--pt-dock-scale");
      icon.style.removeProperty("--pt-dock-shift");
    }
    dockIcons.current.clear();
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(hover: hover) and (pointer: fine)");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener("change", resetDock);
    motion.addEventListener("change", resetDock);
    window.addEventListener("blur", resetDock);
    return () => {
      resetDock();
      media.removeEventListener("change", resetDock);
      motion.removeEventListener("change", resetDock);
      window.removeEventListener("blur", resetDock);
    };
  }, [collapsed, reduced, resetDock]);

  function moveDock(event) {
    const sidebar = event.currentTarget;
    const nav = event.target.closest("nav");
    if (
      !collapsed || reduced || event.pointerType !== "mouse" ||
      !nav || !sidebar.contains(nav) ||
      sidebar.closest("[data-ptg-sidebar-transition]") ||
      !window.matchMedia("(hover: hover) and (pointer: fine)").matches
    ) {
      resetDock();
      return;
    }

    const pointerY = event.clientY;
    if (dockFrame.current) cancelAnimationFrame(dockFrame.current);
    dockFrame.current = requestAnimationFrame(() => {
      dockFrame.current = 0;
      if (!sidebar.isConnected || sidebar.closest("[data-ptg-sidebar-transition]")) {
        resetDock();
        return;
      }
      // Read stationary icon wrappers first; only their SVG children transform.
      // Measuring the scaled SVG would create feedback and cursor jitter.
      const updates = [];
      for (const icon of nav.querySelectorAll(".gw-nav-icon")) {
        const rect = icon.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const distance = Math.abs(pointerY - rect.top - rect.height / 2);
        const influence = Math.max(0, 1 - distance / 85);
        const scale = 1 + 0.20 * Math.pow(influence, 1.8);
        updates.push([icon, scale]);
      }
      // Batch writes after reads; no state changes or layout animation on hover.
      const nextIcons = new Set(updates.map(([icon]) => icon));
      for (const icon of dockIcons.current) {
        if (!nextIcons.has(icon)) {
          icon.style.removeProperty("--pt-dock-scale");
          icon.style.removeProperty("--pt-dock-shift");
        }
      }
      for (const [icon, scale] of updates) {
        icon.style.setProperty("--pt-dock-scale", scale.toFixed(4));
      }
      dockIcons.current = nextIcons;
    });
  }

  function toggleSidebar(event) {
    resetDock();
    const toggle = () => setCollapsed((value) => !value);
    const frame = event.currentTarget.closest(admin ? ".gw-admin-shell" : ".gw-frame");

    if (
      !frame ||
      reduced ||
      !document.startViewTransition ||
      !window.matchMedia("(min-width: 901px)").matches ||
      document.hidden
    ) {
      toggle();
      return;
    }

    // Capture the sidebar, content and moving toolbar controls, not the whole viewport.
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
    <aside
      className="gw-sidebar"
      data-pt-dock={collapsed ? "" : undefined}
      onPointerMove={moveDock}
      onPointerLeave={resetDock}
      onPointerCancel={resetDock}
      onScrollCapture={resetDock}
    >
      <div className={admin ? "gw-admin-sidebar-top" : "gw-customer-sidebar-top"}>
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
