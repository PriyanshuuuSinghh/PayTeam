import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChartNoAxesCombined,
  Search,
  UserRound,
} from "lucide-react";
import { useAuth } from "../../myapp/auth/useAuth.js";
import { useTheme } from "../../context/ThemeContext";
import { isCustomerKycPath } from "../../myapp/kyc/utils/kycAccess";
import { adminNavigationGroups } from "../../menu-items/admin.js";
import { customerLinks } from "../../menu-items/customer.js";
import { services } from "../../myapp/services/serviceCatalog.js";
import { customerReportPages } from "../../myapp/reports/reportPages";
import Velaris from "../../components/common/Velaris";
import { selectWorkspacePreset } from "../../components/common/velarisRenderer";
import WorkspaceDialog from "./WorkspaceDialog";
import WorkspaceHeader from "./WorkspaceHeader";
import WorkspaceNavigation from "./WorkspaceNavigation";
import WorkspaceSidebar, { AdminSignOut } from "./WorkspaceSidebar";
import "@fontsource-variable/manrope";
import "../../components/workspace/workspace.css";
import "../../components/workspace/workspace-pages.css";

export default function GlassWorkspace({
  admin = false,
  permittedRoles = [],
  customerKycApproved = false,
  children,
}) {
  const { user, logout, adminLogout } = useAuth();
  const location = useLocation();
  const navigationType = useNavigationType();
  const reduced = useReducedMotion();
  const mainRef = useRef(null);
  const positions = useRef(new Map());
  const previousPath = useRef("");
  const { theme, toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [dialog, setDialog] = useState("");
  const [search, setSearch] = useState("");
  const base = admin ? "/admin" : "/user";
  const links = admin ? [] : customerLinks;
  const adminPath = location.pathname.toLowerCase().replace(/\/+$/, "");
  const overview = location.pathname === base + "/dashboard";
  const customerKycPage = !admin && isCustomerKycPath(location.pathname);
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  // The checkout steps share the existing workspace back navigation.
  const paymentParams = new URLSearchParams(location.search);
  const compactPaymentNavigation =
    !admin &&
    ((normalizedPath === "/user/payments/add-money" &&
      !paymentParams.get("requestId") &&
      paymentParams.get("history") !== "1") ||
      normalizedPath === "/user/payments/invoice");
  const backDestination = admin
    ? normalizedPath.startsWith("/admin/users/")
      ? "/admin/users"
      : normalizedPath.startsWith("/admin/reports/")
        ? "/admin/reports"
        : ["/admin/dashboard", "/admin/schemes", "/admin"].includes(
              normalizedPath,
            ) || normalizedPath.startsWith("/admin/schemes/")
          ? null
          : normalizedPath.startsWith("/admin/")
            ? "/admin/dashboard"
            : null
    : ["/user/dashboard", "/dashboard"].includes(normalizedPath) ||
        normalizedPath === "/user/reports" ||
        normalizedPath.startsWith("/user/reports/")
      ? null
      : "/user/dashboard";
  const searchItems =
    customerKycPage || dialog !== "search"
      ? []
      : admin
        ? [
            ...adminNavigationGroups.flatMap(({ items }) =>
              items.map(({ label, path, icon, unavailable }) => ({
                label,
                to: path,
                icon,
                locked: unavailable,
              })),
            ),
            {
              label: "Reports",
              to: "/admin/reports",
              icon: ChartNoAxesCombined,
            },
            { label: "My profile", to: "/admin/profile", icon: UserRound },
          ]
        : [
            ...links.filter((link) => link.to !== "/user/reports"),
            ...customerReportPages.map((page) => ({
              ...page,
              icon: ChartNoAxesCombined,
            })),
            ...services
              .filter(({ name }) => name !== "Wallet")
              .map(({ name, icon }) => ({
                label: name,
                to: base + "/dashboard#service-" + encodeURIComponent(name),
                icon,
                locked: true,
              })),
          ];
  const results = searchItems.filter((item) =>
    item.label.toLowerCase().includes(search.trim().toLowerCase()),
  );
  function openSearch() {
    if (customerKycPage) return;
    setSearch("");
    setDialog("search");
  }
  useEffect(() => {
    if (customerKycPage) {
      setDialog("");
      setSearch("");
      return;
    }
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearch("");
        setDialog("search");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [customerKycPage]);
  useEffect(() => {
    if (!location.hash) return;
    const timer = window.setTimeout(() => {
      const node = document.getElementById(
        decodeURIComponent(location.hash.slice(1)),
      );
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
  const closeDialog = () => setDialog("");

  function navigation(drawer = false) {
    return (
      <WorkspaceNavigation
        admin={admin}
        drawer={drawer}
        collapsed={collapsed}
        customerKycApproved={customerKycApproved}
        permittedRoles={permittedRoles}
        close={closeDialog}
      />
    );
  }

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
          {navigation()}
        </WorkspaceSidebar>
      )}
      <WorkspaceHeader
        admin={admin}
        customerKycPage={customerKycPage}
        userName={user?.name}
        theme={theme}
        toggleTheme={toggleTheme}
        logout={logout}
        openMenu={() => setDialog("nav")}
        openSearch={openSearch}
      />
      <main className="gw-main" id="workspace-main" ref={mainRef}>
        {admin ? (
          <div className={overview ? "gw-overview" : "gw-internal"}>
            {!customerKycPage && backDestination && (
              <Link className="gw-page-back group" to={backDestination}>
                <span className="gw-page-back__label">Back</span>
                <span className="gw-page-back__icon" aria-hidden="true">
                  <ArrowLeft size={16} />
                </span>
              </Link>
            )}
            {children}
            {adminPath === "/admin/profile" && (
              <section
                className="gw-panel gw-admin-appearance"
                aria-label="Appearance"
              >
                <div>
                  <h2>Appearance</h2>
                  <p>Current theme: {theme === "dark" ? "Dark" : "Light"}</p>
                </div>
                <button type="button" className="gw-chip" onClick={toggleTheme}>
                  {theme === "dark"
                    ? "Switch to light theme"
                    : "Switch to dark theme"}
                </button>
              </section>
            )}
          </div>
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              className={overview ? "gw-overview" : "gw-internal"}
              initial={reduced ? false : { opacity: 0, filter: "blur(3px)" }}
              animate={{
                opacity: 1,
                filter: "none",
                transition: { duration: 0.32 },
              }}
              exit={{
                opacity: 0,
                transition: { duration: reduced ? 0 : 0.14 },
              }}
              style={{ filter: "none" }}
            >
              {!customerKycPage &&
                backDestination &&
                (compactPaymentNavigation ? (
                  <nav
                    className="gw-payment-toolbar"
                    aria-label="Payment navigation"
                  >
                    <Link className="gw-page-back group" to={backDestination}>
                      <span className="gw-page-back__label">Back</span>
                      <span className="gw-page-back__icon" aria-hidden="true">
                        <ArrowLeft size={16} />
                      </span>
                    </Link>
                    <Link className="ptg-pill" to="/user/transactions">
                      Transaction history
                    </Link>
                  </nav>
                ) : (
                  <Link className="gw-page-back group" to={backDestination}>
                    <span className="gw-page-back__label">Back</span>
                    <span className="gw-page-back__icon" aria-hidden="true">
                      <ArrowLeft size={16} />
                    </span>
                  </Link>
                ))}
              {children}
            </motion.div>
          </AnimatePresence>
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
              : "gw gw-customer-floating") + " pt-live-gradient-host"
        }
        data-theme={theme}
      >
        <Velaris
          preset={selectWorkspacePreset(location.pathname, {
            admin,
            kyc: customerKycPage,
          })}
          theme={theme}
        />
        {admin ? (
          workspace
        ) : (
          <div
            className={
              customerKycPage
                ? "gw-frame gw-kyc-frame"
                : "gw-frame" + compactClass
            }
          >
            {workspace}
          </div>
        )}
        {!customerKycPage && (
          <AnimatePresence>
            {dialog === "nav" && (
              <WorkspaceDialog
                key="nav"
                title="Navigation"
                drawer
                close={() => setDialog("")}
              >
                {navigation(true)}
                {admin && (
                  <div className="gw-admin-sidebar-footer">
                    <AdminSignOut logout={adminLogout} />
                  </div>
                )}
              </WorkspaceDialog>
            )}
            {dialog === "search" && (
              <WorkspaceDialog
                key="search"
                title="Search workspace"
                close={() => setDialog("")}
              >
                <label className="gw-search-input">
                  <Search size={18} />
                  <input
                    autoFocus
                    aria-label="Search pages and services"
                    placeholder="Search pages and services"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <div className="gw-results">
                  {results.map(({ label, to, icon: Icon, locked }) => (
                    <Link to={to} key={label} onClick={() => setDialog("")}>
                      <Icon size={17} />
                      {label}
                      <small>
                        {locked ? "Unavailable" : <ArrowUpRight size={14} />}
                      </small>
                    </Link>
                  ))}
                  {!results.length && <p>No matching pages or services.</p>}
                </div>
              </WorkspaceDialog>
            )}
          </AnimatePresence>
        )}
      </div>
    </MotionConfig>
  );
}
