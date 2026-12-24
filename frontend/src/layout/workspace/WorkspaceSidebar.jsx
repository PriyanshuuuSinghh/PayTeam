import { memo, useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useReducedMotion } from "motion/react";
import { LogOut, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { WorkspaceBrand } from "./WorkspaceHeader";
import { dockScale, applyDockScales } from "./dockMotion.js";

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

function WorkspaceSidebar({
  admin,
  collapsed,
  setCollapsed,
  logout,
  children,
}) {
  const reduced = useReducedMotion();
  const collapseLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const dockFrame = useRef(0);
  const dockIcons = useRef(new Map());
  const latestPointer = useRef(null);
  const hoverMedia = useRef(null);

  const resetDock = useCallback(() => {
    if (dockFrame.current) cancelAnimationFrame(dockFrame.current);
    dockFrame.current = 0;
    latestPointer.current = null;
    for (const icon of dockIcons.current.keys()) {
      icon.style.removeProperty("--pt-dock-scale");
      icon.style.removeProperty("--pt-dock-shift");
    }
    dockIcons.current.clear();
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(hover: hover) and (pointer: fine)");
    hoverMedia.current = media;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener("change", resetDock);
    motion.addEventListener("change", resetDock);
    window.addEventListener("blur", resetDock);
    return () => {
      resetDock();
      hoverMedia.current = null;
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
      !hoverMedia.current?.matches
    ) {
      resetDock();
      return;
    }

    // Keep only the latest pointer sample; never cancel and requeue the same frame.
    latestPointer.current = { sidebar, nav, pointerY: event.clientY };
    if (dockFrame.current) return;
    dockFrame.current = requestAnimationFrame(() => {
      dockFrame.current = 0;
      const point = latestPointer.current;
      if (!point) return;
      const { sidebar, nav, pointerY } = point;
      if (!sidebar.isConnected || !nav.isConnected || sidebar.closest("[data-ptg-sidebar-transition]")) {
        resetDock();
        return;
      }
      // Read stationary icon wrappers first; only their SVG children transform.
      // Measuring the scaled SVG would create feedback and cursor jitter.
      const updates = [];
      for (const icon of nav.querySelectorAll(".gw-nav-icon")) {
        const rect = icon.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        updates.push([icon, dockScale(pointerY, rect)]);
      }
      // Batch writes after reads; no state changes or layout animation on hover.
      dockIcons.current = applyDockScales(dockIcons.current, updates);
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

export default memo(WorkspaceSidebar);
