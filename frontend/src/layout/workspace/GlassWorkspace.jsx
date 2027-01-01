import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import SeamlessBack from "./SeamlessBack";
import { useAuth } from "../../myapp/auth/useAuth.js";
import { useTheme } from "../../context/ThemeContext";
import { isCustomerKycPath } from "../../myapp/kyc/utils/kycAccess";
import WorkspaceBackground from "../../components/common/WorkspaceBackground.jsx";
import { selectWorkspaceBackground } from "../../components/common/backgroundPresets.js";
import WorkspaceDialog from "./WorkspaceDialog";
import { paymentReportPath } from "../../myapp/reports/reportPages.js";
import WorkspaceHeader from "./WorkspaceHeader";
import WorkspaceNavigation from "./WorkspaceNavigation";
import WorkspaceSidebar, { AdminSignOut } from "./WorkspaceSidebar";
import "@fontsource-variable/manrope";
import "../../components/workspace/workspace.css";
import "../../components/workspace/workspace-pages.css";

export default function GlassWorkspace({
  admin = false,
  customerKycApproved = false,
  dashboardRefresh = null,
  children,
}) {
  const { user, logout, adminLogout, sessionTag } = useAuth();
  const location = useLocation();
  const navigationType = useNavigationType();
  const reduced = useReducedMotion();
  const mainRef = useRef(null);
  const positions = useRef(new Map());
  const previousPath = useRef("");
  const { theme, toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [dialog, setDialog] = useState("");
  const base = admin ? "/admin" : "/user";
  const adminPath = location.pathname.toLowerCase().replace(/\/+$/, "");
  const overview = location.pathname === base + "/dashboard";
  const customerKycPage = !admin && isCustomerKycPath(location.pathname);
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  // The checkout steps share the existing workspace back navigation.
  const paymentParams = new URLSearchParams(location.search);
  const isPaymentInvoice = [
    "/user/payments/invoice",
    "/user/payments/bbps/invoice",
    "/user/payments/dmt/invoice",
  ].includes(normalizedPath);
  const compactPaymentNavigation =
    !admin &&
    ((normalizedPath === "/user/payments/add-money" &&
      !paymentParams.get("requestId") &&
      paymentParams.get("history") !== "1") ||
      isPaymentInvoice);
  useEffect(() => {
    if (customerKycPage) setDialog("");
  }, [customerKycPage]);
  useEffect(() => {
    if (!location.hash) return;
    const timer = window.setTimeout(() => {
      let target;
      try {
        target = decodeURIComponent(location.hash.slice(1));
      } catch {
        return;
      }
      const node = document.getElementById(target);
      node?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reduced ? "instant" : "smooth",
      });
      node?.focus({ preventScroll: true });
    }, 220);
    return () => clearTimeout(timer);
  }, [location.key, location.hash, reduced]);
  useLayoutEffect(() => {
    if (!admin || location.hash) return;
    const panel = mainRef.current;
    if (!panel) return;
    const target =
      navigationType === "POP"
        ? (positions.current.get(location.key) ?? 0)
        : previousPath.current === location.pathname
          ? panel.scrollTop
          : 0;
    previousPath.current = location.pathname;
    let observer;
    const stopRestoring = () => {
      observer?.disconnect();
      observer = undefined;
    };
    const restore = () => {
      panel.scrollTop = target;
      if (panel.scrollTop >= target) stopRestoring();
    };
    if (target > 0 && panel.firstElementChild) {
      observer = new ResizeObserver(restore);
      observer.observe(panel.firstElementChild);
    }
    restore();
    const remember = () => {
      // Retain the desired position while a route is still showing a shorter loading state.
      if (observer && panel.scrollHeight - panel.clientHeight < target) return;
      positions.current.set(location.key, panel.scrollTop);
      if (positions.current.size > 40)
        positions.current.delete(positions.current.keys().next().value);
    };
    panel.addEventListener("scroll", remember);
    panel.addEventListener("wheel", stopRestoring, { passive: true });
    panel.addEventListener("pointerdown", stopRestoring);
    return () => {
      stopRestoring();
      panel.removeEventListener("scroll", remember);
      panel.removeEventListener("wheel", stopRestoring);
      panel.removeEventListener("pointerdown", stopRestoring);
    };
  }, [admin, location.key, location.pathname, location.hash, navigationType]);
  const closeDialog = useCallback(() => setDialog(""), []);
  const openMenu = useCallback(() => setDialog("nav"), []);

  // Reuse the sidebar subtree across data refreshes and dialog changes.
  const navigation = useMemo(() => (
    <WorkspaceNavigation admin={admin} collapsed={collapsed}
      customerKycApproved={customerKycApproved} close={closeDialog} />
  ), [admin, collapsed, customerKycApproved, closeDialog]);

  const compactClass = collapsed ? " gw-compact" : "";
  const workspace = (
    <>
      {!customerKycPage && (
        <WorkspaceSidebar
          admin={admin}
          collapsed={collapsed}
          setCollapsed={setCollapsed}
          logout={adminLogout}
        >
          {navigation}
        </WorkspaceSidebar>
      )}
      <WorkspaceHeader
        admin={admin}
        customerKycPage={customerKycPage}
        userName={user?.name}
        sessionTag={sessionTag}
        theme={theme}
        toggleTheme={toggleTheme}
        logout={admin ? adminLogout : logout}
        openMenu={openMenu}
        customerKycApproved={customerKycApproved}
        dashboardRefresh={dashboardRefresh}
      />
      <main className="gw-main" id="workspace-main" ref={mainRef}>
        {admin ? (
          <motion.div
            key={location.pathname}
            className={overview ? "gw-overview" : "gw-internal"}
            initial={reduced ? false : { opacity: 0.65 }}
            animate={{ opacity: 1, transition: { duration: reduced ? 0 : 0.38, ease: [0.22, 1, 0.36, 1] } }}
          >
            {children}
            {adminPath === "/admin/profile" && (
              <section className="gw-panel gw-admin-appearance" aria-label="Appearance">
                <div>
                  <h2>Appearance</h2>
                  <p>Current theme: {theme === "dark" ? "Dark" : "Light"}</p>
                </div>
                <button type="button" className="gw-chip" onClick={toggleTheme}>
                  {theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
                </button>
              </section>
            )}
          </motion.div>
        ) : (
          <motion.div
            key={location.pathname}
            className={overview ? "gw-overview" : "gw-internal"}
            initial={reduced || overview ? false : { opacity: 0.65 }}
            animate={{ opacity: 1, transition: { duration: reduced || overview ? 0 : 0.38, ease: [0.22, 1, 0.36, 1] } }}
          >
            {!customerKycPage && compactPaymentNavigation && (
              <nav className="gw-payment-toolbar" aria-label="Payment navigation">
                <SeamlessBack
                  to={isPaymentInvoice ? paymentReportPath(normalizedPath) : "/user/dashboard"}
                  label={isPaymentInvoice ? "Back to reports" : "Back to dashboard"}
                />
                <Link className="ptg-pill" to={paymentReportPath(normalizedPath)}>
                  Reports
                </Link>
              </nav>
            )}
            {children}
          </motion.div>
        )}
      </main>
    </>
  );
  return (
    <MotionConfig reducedMotion="user">
      <div
        className={
          (admin
            ? "gw gw-admin-shell gw-admin-floating" + compactClass
            : customerKycPage
              ? "gw gw-kyc-shell"
              : "gw gw-customer-floating") + " pt-workspace-background-host"
        }
        data-theme={theme}
      >
        <WorkspaceBackground
          preset={selectWorkspaceBackground(location.pathname, { admin, kyc: customerKycPage })}
          theme={theme}
        />
        {admin ? (
          workspace
        ) : (
          <div className={customerKycPage ? "gw-frame gw-kyc-frame" : "gw-frame" + compactClass}>
            {workspace}
          </div>
        )}
        {!customerKycPage && (
          <AnimatePresence>
            {dialog === "nav" && (
              <WorkspaceDialog key="nav" title="Navigation" drawer close={closeDialog}>
                <WorkspaceNavigation admin={admin} drawer collapsed={collapsed}
                  customerKycApproved={customerKycApproved} close={closeDialog} />
                {admin && (
                  <div className="gw-admin-sidebar-footer">
                    <AdminSignOut logout={adminLogout} />
                  </div>
                )}
              </WorkspaceDialog>
            )}
          </AnimatePresence>
        )}
      </div>
    </MotionConfig>
  );
}
