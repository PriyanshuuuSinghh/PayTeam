import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowUpRight, ChartNoAxesCombined, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, UserRound, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import { isCustomerKycPath } from "../../features/kyc/utils/kycAccess";
import { adminNavigationGroups } from "../../features/admin/adminNavigation";
import { preloadAdminPage } from "../../features/admin/adminPageLoaders";
import { services, workspaceLinks } from "./catalog";
import { customerReportPages } from "../../features/reports/reportPages";
import CustomerAccountMenu from "./CustomerAccountMenu";
import Velaris from "../common/Velaris";
import { selectWorkspacePreset } from "../common/velarisRenderer";
import "@fontsource-variable/manrope";
import "./workspace.css";
import "./workspace-pages.css";

function WorkspaceDialog({ title, close, drawer, children }) {
  const ref = useRef(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const reduced = useReducedMotion();
  return <motion.dialog initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: reduced ? 0 : 4 }} transition={{ duration: reduced ? 0 : .15, ease: [0.2, 0.75, 0.25, 1] }} className={drawer ? "gw-dialog gw-drawer" : "gw-dialog"} ref={ref}
    aria-labelledby={id} onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === ref.current) {
      const rect = ref.current.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
    } }}>
    <div className="gw-dialog-title"><h2 id={id}>{title}</h2><button aria-label="Close dialog" onClick={close}><X size={18}/></button></div>
    {children}
  </motion.dialog>;
}

export default function GlassWorkspace({ admin = false, permittedRoles = [], customerKycApproved = false, children }) {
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
  const links = admin ? [] : workspaceLinks(false);
  const adminPath = location.pathname.toLowerCase().replace(/\/+$/, "");
  const inUsers = adminPath === "/admin/users" || adminPath.startsWith("/admin/users/");
  const roleId = new URLSearchParams(location.search).get("roleId");
  const activeRole = adminPath === "/admin/users" && permittedRoles.find(role => String(role.id) === roleId);
  const searchHint = admin ? "Find a customer directory, service or page…" : "Find a service, payment or page…";
  const overview = location.pathname === base + "/dashboard";
  const customerKycPage = !admin && isCustomerKycPath(location.pathname);
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  // The checkout steps share the existing workspace back navigation.
  const paymentParams = new URLSearchParams(location.search);
  const compactPaymentNavigation = !admin && ((normalizedPath === "/user/payments/add-money"
    && !paymentParams.get("requestId") && paymentParams.get("history") !== "1") || normalizedPath === "/user/payments/invoice");
  const backDestination = admin
    ? (normalizedPath.startsWith("/admin/users/") ? "/admin/users"
      : normalizedPath.startsWith("/admin/reports/") ? "/admin/reports"
      : ["/admin/dashboard", "/admin/schemes", "/admin"].includes(normalizedPath) || normalizedPath.startsWith("/admin/schemes/") ? null
      : normalizedPath.startsWith("/admin/") ? "/admin/dashboard" : null)
    : (["/user/dashboard", "/dashboard"].includes(normalizedPath) || normalizedPath === "/user/reports" || normalizedPath.startsWith("/user/reports/") ? null : "/user/dashboard");
  const searchItems = customerKycPage || dialog !== "search" ? [] : admin ? [
    ...adminNavigationGroups.flatMap(({ items }) => items.map(({ label, path, icon, unavailable }) =>
      ({ label, to: path, icon, locked: unavailable }))),
    { label: "Reports", to: "/admin/reports", icon: ChartNoAxesCombined },
    { label: "My profile", to: "/admin/profile", icon: UserRound },
  ] : [
    ...links.filter(link => link.to !== "/user/reports"),
    ...customerReportPages.map(page => ({ ...page, icon: ChartNoAxesCombined })),
    ...services.filter(({ name }) => name !== "Wallet").map(({ name, icon }) =>
      ({ label: name, to: base + "/dashboard#service-" + encodeURIComponent(name), icon, locked: true })),
  ];
  const results = searchItems.filter(item => item.label.toLowerCase().includes(search.trim().toLowerCase()));
  function openSearch() {
    if (customerKycPage) return;
    setSearch(""); setDialog("search");
  }
  useEffect(() => {
    if (customerKycPage) {
      setDialog("");
      setSearch("");
      return;
    }
    const onKey = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); setSearch(""); setDialog("search");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [customerKycPage]);
  useEffect(() => {
    if (!location.hash) return;
    const timer = window.setTimeout(() => {
      const node = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      node?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduced ? "instant" : "smooth" });
      node?.focus({ preventScroll: true });
    }, 220);
    return () => clearTimeout(timer);
  }, [location.key, location.hash, reduced]);
  useLayoutEffect(() => {
    if (!admin || location.hash) return;
    const panel = mainRef.current;
    if (!panel) return;
    const target = navigationType === "POP" ? positions.current.get(location.key) ?? 0 :
      previousPath.current === location.pathname ? panel.scrollTop : 0;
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
      if (positions.current.size > 40) positions.current.delete(positions.current.keys().next().value);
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
  function nav(drawer) {
    function renderLink({ label, to, icon: Icon, active, selectionId }) {
      const preload = admin ? () => preloadAdminPage(to) : undefined;
      return <Link key={to} to={to} title={label} aria-label={label} aria-current={active ? "page" : undefined}
        onPointerEnter={preload} onFocus={preload} onClick={() => setDialog("")}>
        {active && <motion.span
          className="gw-active-pill"
          layoutId={drawer
            ? (admin ? `admin-drawer-${selectionId || "selection"}` : "drawer-selection")
            : (admin ? `admin-workspace-${selectionId || "selection"}` : "workspace-selection")}
          transition={{ duration: reduced ? 0 : .26 }}
        />}
        {Icon && <span className="gw-nav-icon"><Icon size={20}/></span>}
        <span className="gw-nav-label">{label}</span>
      </Link>;
    }

    if (admin) {
      return <nav id={drawer ? undefined : "admin-sidebar-navigation"} aria-label="Admin navigation" className="gw-admin-nav">{adminNavigationGroups.map(({ label, items }) => (
        <div className="gw-admin-nav-group" role="group" aria-label={label || "Overview"} key={label || "Overview"}>
          {label && <h2 className="gw-admin-nav-heading">{label}</h2>}
          {items.map(({ label: itemLabel, path, icon, children }) => <div className="gw-admin-nav-item" key={path}>
            {renderLink({
              label: itemLabel, to: path, icon,
              active: path === "/admin/users"
                ? inUsers && !activeRole
                : adminPath === path || (children?.length > 0 && adminPath.startsWith(path + "/")),
              selectionId: children?.length ? `parent-${path}` : undefined,
            })}
            {children?.length > 0 && <div className="gw-admin-subnav" role="group" aria-label={`${itemLabel} pages`}>
              {children.map(child => renderLink({
                label: child.label,
                to: child.path,
                active: adminPath === child.path,
                selectionId: `submenu-${path}`,
              }))}
            </div>}
          </div>)}
          {label === "Customer Management" && inUsers && permittedRoles.length > 0 && (
            <div className="gw-admin-role-links" role="group" aria-label="Permitted role directories">
              {permittedRoles.map((role) => renderLink({
                label: `${role.name} directory`,
                to: `/admin/users?roleId=${encodeURIComponent(role.id)}`,
                active: activeRole === role,
              }))}
            </div>
          )}
        </div>
      ))}</nav>;
    }

    const visibleLinks = customerKycApproved ? links.filter(link => link.to !== "/kyc") : links;
    return <nav id={drawer ? undefined : "customer-sidebar-navigation"} aria-label="Customer navigation">{visibleLinks.map(({ label, to, icon }) => {
      if (to === "/user/reports") {
        const inReports = normalizedPath === to || normalizedPath.startsWith(to + "/");
        return <div className="gw-customer-report-group" key={to} data-active={inReports}>
          {renderLink({ label, to, icon, active: inReports && collapsed && !drawer })}
          {inReports && (drawer || !collapsed) && <div className="gw-customer-report-subnav" role="group" aria-label="Report pages">
            {customerReportPages.map(page => renderLink({ label: page.label, to: page.to, active: normalizedPath === page.to }))}
          </div>}
        </div>;
      }
      const [path, hash] = to.split("#");
      const active = hash ? overview && (location.hash === "#" + hash || (hash === "services" && location.hash.startsWith("#service-")))
        : location.pathname === path.split("?")[0] && !location.hash || label === "KYC" && location.pathname.startsWith("/user/kyc");
      return renderLink({ label, to, icon, active });
    })}</nav>;
  }
  const brandContent = <>
    <span className="gw-logo"><img src="/payteam-mark.svg" alt=""/></span>
    <span><strong>PayTeam</strong><small>{admin ? "Admin workspace" : "Payments for everyday life"}</small></span>
  </>;
  const brand = <Link className="gw-brand" to={base + "/dashboard"} aria-label="PayTeam dashboard">{brandContent}</Link>;
  const themeToggle = <button type="button" className="gw-round" onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>{theme === "dark" ? <Sun/> : <Moon/>}</button>;
  const collapseLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const adminSignOut = <button type="button" className="gw-chip gw-admin-sign-out" aria-label="Sign out" title="Sign out" onClick={adminLogout}>
    <LogOut size={18} aria-hidden="true"/><span className="gw-nav-label">Sign Out</span>
  </button>;
  const compactClass = collapsed ? " gw-compact" : "";
  const workspace = <>
      {!customerKycPage && <aside className="gw-sidebar">
        {admin && <div className="gw-admin-sidebar-top">
          {brand}
          <button type="button" className="gw-chip gw-admin-collapse" aria-label={collapseLabel} title={collapseLabel}
            aria-expanded={!collapsed} aria-controls="admin-sidebar-navigation" onClick={() => setCollapsed(value => !value)}>
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true"/> : <PanelLeftClose size={18} aria-hidden="true"/>}
          </button>
        </div>}
        {!admin && <div className="gw-customer-sidebar-top">
          {brand}
          <button type="button" className="gw-chip gw-customer-collapse" aria-label={collapseLabel} title={collapseLabel}
            aria-expanded={!collapsed} aria-controls="customer-sidebar-navigation" onClick={event => {
            // Snapshot the two affected regions, not the whole viewport. The grid
            // changes width once; the browser animates the captured surfaces.
            const frame = event.currentTarget.closest(".gw-frame");
            const toggle = () => setCollapsed(value => !value);
            if (!frame || reduced || !document.startViewTransition ||
                !window.matchMedia("(min-width: 901px)").matches || document.hidden) {
              toggle();
              return;
            }
            if (frame.hasAttribute("data-ptg-sidebar-transition")) return;
            frame.setAttribute("data-ptg-sidebar-transition", "");
            const cleanup = () => frame.removeAttribute("data-ptg-sidebar-transition");
            try {
              const transition = document.startViewTransition(() => {
                if (frame.isConnected) flushSync(toggle);
              });
              // A skipped snapshot still runs the update callback. Never toggle twice.
              transition.ready.catch(() => {});
              transition.finished.then(cleanup, cleanup);
            } catch {
              cleanup();
              toggle();
            }
          }}>
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true"/> : <PanelLeftClose size={18} aria-hidden="true"/>}
          </button>
        </div>}
        {nav(false)}
        {admin && <div className="gw-admin-sidebar-footer">{adminSignOut}</div>}
      </aside>}
      {customerKycPage ? <header className="gw-header gw-kyc-branding" aria-label="Verification workspace">
        <div className="gw-brand">{brandContent}</div>
        <div className="gw-actions">
          {themeToggle}
          <button type="button" className="gw-kyc-sign-out" onClick={logout}>
            <LogOut size={18} aria-hidden="true"/><span>Sign Out</span>
          </button>
        </div>
      </header> : admin ? <header className="gw-admin-tools" aria-label="Workspace utilities">
        <button type="button" className="gw-round gw-menu" aria-label="Open navigation" onClick={() => setDialog("nav")}><Menu/></button>
        {brand}
        <button type="button" className="gw-search" aria-label={"Search workspace. " + searchHint} aria-keyshortcuts="Control+K Meta+K" onClick={openSearch}>
          <Search size={20} aria-hidden="true"/>
          <span>Search workspace...</span>
          <kbd aria-hidden="true">Ctrl + K</kbd>
        </button>
        <Link className="gw-round gw-admin-profile" to="/admin/profile" aria-label="My profile" title="My profile"><UserRound/></Link>
      </header> : <header className="gw-customer-tools" aria-label="Workspace utilities">
        <button type="button" className="gw-round gw-menu" aria-label="Open navigation" onClick={() => setDialog("nav")}><Menu/></button>
        {brand}
        <button type="button" className="gw-search" aria-label={"Search workspace. " + searchHint} aria-keyshortcuts="Control+K Meta+K" onClick={openSearch}>
          <Search size={20} aria-hidden="true"/>
          <span>Search workspace...</span>
          <kbd aria-hidden="true">Ctrl + K</kbd>
        </button>
        <CustomerAccountMenu name={user?.name} theme={theme} onToggleTheme={toggleTheme} onSignOut={logout}/>
      </header>}
      <main className="gw-main" id="workspace-main" ref={mainRef}>
        {admin ? <div className={overview ? "gw-overview" : "gw-internal"}>
          {!customerKycPage && backDestination && <Link className="gw-page-back group" to={backDestination}>
            <span className="gw-page-back__label">Back</span>
            <span className="gw-page-back__icon" aria-hidden="true"><ArrowLeft size={16}/></span>
          </Link>}
          {children}
          {adminPath === "/admin/profile" && <section className="gw-panel gw-admin-appearance" aria-label="Appearance">
            <div><h2>Appearance</h2><p>Current theme: {theme === "dark" ? "Dark" : "Light"}</p></div>
            <button type="button" className="gw-chip" onClick={toggleTheme}>
              {theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            </button>
          </section>}
        </div> :
        <AnimatePresence mode="wait" initial={false}>
        <motion.div key={location.pathname} className={overview ? "gw-overview" : "gw-internal"}
          initial={reduced ? false : { opacity: 0, filter: "blur(3px)" }} animate={{ opacity: 1, filter: "none", transition: { duration: .32 } }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : .14 } }} style={{ filter: "none" }}
        >{!customerKycPage && backDestination && (compactPaymentNavigation ? (
            <nav className="gw-payment-toolbar" aria-label="Payment navigation">
              <Link className="gw-page-back group" to={backDestination}>
                <span className="gw-page-back__label">Back</span>
                <span className="gw-page-back__icon" aria-hidden="true"><ArrowLeft size={16}/></span>
              </Link>
              <Link className="ptg-pill" to="/user/transactions">Transaction history</Link>
            </nav>
          ) : <Link className="gw-page-back group" to={backDestination}>
            <span className="gw-page-back__label">Back</span>
            <span className="gw-page-back__icon" aria-hidden="true"><ArrowLeft size={16}/></span>
          </Link>)}{children}</motion.div></AnimatePresence>}
      </main>
  </>;
  return <MotionConfig reducedMotion="user"><div className={(admin ? "gw gw-admin-shell gw-admin-floating" + compactClass : customerKycPage ? "gw gw-kyc-shell" : "gw gw-customer-floating") + " pt-live-gradient-host"} data-theme={theme}>
    <Velaris preset={selectWorkspacePreset(location.pathname, { admin, kyc: customerKycPage })} theme={theme} />
    {admin ? workspace : <div className={(customerKycPage ? "gw-frame gw-kyc-frame" : "gw-frame" + compactClass)}>{workspace}</div>}
    {!customerKycPage && <AnimatePresence>{dialog === "nav" && <WorkspaceDialog key="nav" title="Navigation" drawer close={() => setDialog("")}>
      {nav(true)}
      {admin && <div className="gw-admin-sidebar-footer">{adminSignOut}</div>}
    </WorkspaceDialog>}
    {dialog === "search" && <WorkspaceDialog key="search" title="Search workspace" close={() => setDialog("")}>
      <label className="gw-search-input"><Search size={18}/><input autoFocus aria-label="Search pages and services" placeholder="Search pages and services" value={search} onChange={event => setSearch(event.target.value)}/></label>
      <div className="gw-results">{results.map(({ label, to, icon: Icon, locked }) => <Link to={to} key={label} onClick={() => setDialog("")}><Icon size={17}/>{label}<small>{locked ? "Unavailable" : <ArrowUpRight size={14}/>}</small></Link>)}
      {!results.length && <p>No matching pages or services.</p>}</div>
    </WorkspaceDialog>}
    </AnimatePresence>}
  </div></MotionConfig>;
}
