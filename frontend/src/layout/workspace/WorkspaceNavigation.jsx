import { Link, useLocation } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { adminNavigationGroups } from "../../menu-items/admin.js";
import { customerLinks } from "../../menu-items/customer.js";
import { customerReportPages } from "../../myapp/reports/reportPages";
import { preloadAdminPage } from "../../myapp/admin/adminPageLoaders";

export default function WorkspaceNavigation({
  admin,
  drawer = false,
  collapsed,
  customerKycApproved,
  permittedRoles,
  close,
}) {
  const location = useLocation();
  const reduced = useReducedMotion();
  const links = customerLinks;
  const adminPath = location.pathname.toLowerCase().replace(/\/+$/, "");
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  const inUsers =
    adminPath === "/admin/users" || adminPath.startsWith("/admin/users/");
  const roleId = new URLSearchParams(location.search).get("roleId");
  const activeRole =
    adminPath === "/admin/users" &&
    permittedRoles.find((role) => String(role.id) === roleId);
  const overview = location.pathname === "/user/dashboard";

  function renderLink({ label, to, icon: Icon, active, selectionId }) {
    const preload = admin ? () => preloadAdminPage(to) : undefined;
    return (
      <Link
        key={to}
        to={to}
        title={label}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onPointerEnter={preload}
        onFocus={preload}
        onClick={close}
      >
        {active && (
          <motion.span
            className="gw-active-pill"
            layoutId={
              drawer
                ? admin
                  ? `admin-drawer-${selectionId || "selection"}`
                  : "drawer-selection"
                : admin
                  ? `admin-workspace-${selectionId || "selection"}`
                  : "workspace-selection"
            }
            transition={{ duration: reduced ? 0 : 0.26 }}
          />
        )}
        {Icon && (
          <span className="gw-nav-icon">
            <Icon size={20} />
          </span>
        )}
        <span className="gw-nav-label">{label}</span>
      </Link>
    );
  }

  if (admin) {
    return (
      <nav
        id={drawer ? undefined : "admin-sidebar-navigation"}
        aria-label="Admin navigation"
        className="gw-admin-nav"
      >
        {adminNavigationGroups.map(({ label, items }) => (
          <div
            className="gw-admin-nav-group"
            role="group"
            aria-label={label || "Overview"}
            key={label || "Overview"}
          >
            {label && <h2 className="gw-admin-nav-heading">{label}</h2>}
            {items.map(({ label: itemLabel, path, icon, children }) => (
              <div className="gw-admin-nav-item" key={path}>
                {renderLink({
                  label: itemLabel,
                  to: path,
                  icon,
                  active:
                    path === "/admin/users"
                      ? inUsers && !activeRole
                      : adminPath === path ||
                        (children?.length > 0 &&
                          adminPath.startsWith(path + "/")),
                  selectionId: children?.length ? `parent-${path}` : undefined,
                })}
                {children?.length > 0 && (
                  <div
                    className="gw-admin-subnav"
                    role="group"
                    aria-label={`${itemLabel} pages`}
                  >
                    {children.map((child) =>
                      renderLink({
                        label: child.label,
                        to: child.path,
                        active: adminPath === child.path,
                        selectionId: `submenu-${path}`,
                      }),
                    )}
                  </div>
                )}
              </div>
            ))}
            {label === "Customer Management" &&
              inUsers &&
              permittedRoles.length > 0 && (
                <div
                  className="gw-admin-role-links"
                  role="group"
                  aria-label="Permitted role directories"
                >
                  {permittedRoles.map((role) =>
                    renderLink({
                      label: `${role.name} directory`,
                      to: `/admin/users?roleId=${encodeURIComponent(role.id)}`,
                      active: activeRole === role,
                    }),
                  )}
                </div>
              )}
          </div>
        ))}
      </nav>
    );
  }

  const visibleLinks = customerKycApproved
    ? links.filter((link) => link.to !== "/kyc")
    : links;
  return (
    <nav
      id={drawer ? undefined : "customer-sidebar-navigation"}
      aria-label="Customer navigation"
    >
      {visibleLinks.map(({ label, to, icon }) => {
        if (to === "/user/reports") {
          const inReports =
            normalizedPath === to || normalizedPath.startsWith(to + "/");
          return (
            <div
              className="gw-customer-report-group"
              key={to}
              data-active={inReports}
            >
              {renderLink({
                label,
                to,
                icon,
                active: inReports && collapsed && !drawer,
              })}
              {inReports && (drawer || !collapsed) && (
                <div
                  className="gw-customer-report-subnav"
                  role="group"
                  aria-label="Report pages"
                >
                  {customerReportPages.map((page) =>
                    renderLink({
                      label: page.label,
                      to: page.to,
                      active: normalizedPath === page.to,
                    }),
                  )}
                </div>
              )}
            </div>
          );
        }
        const [path, hash] = to.split("#");
        const active = hash
          ? overview &&
            (location.hash === "#" + hash ||
              (hash === "services" && location.hash.startsWith("#service-")))
          : (location.pathname === path.split("?")[0] && !location.hash) ||
            (label === "KYC" && location.pathname.startsWith("/user/kyc"));
        return renderLink({ label, to, icon, active });
      })}
    </nav>
  );
}
