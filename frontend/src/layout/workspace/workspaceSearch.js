import { ChartNoAxesCombined, UserRound } from "lucide-react";
import { adminNavigationGroups } from "../../menu-items/admin.js";
import { customerLinks } from "../../menu-items/customer.js";
import { customerServiceCatalog, isCatalogServiceAvailable, serviceTileId } from "../../myapp/services/customerServiceCatalog.js";
import { customerReportPages } from "../../myapp/reports/reportPages.js";

// Keep the merged service availability and KYC policy as part of the memo key.
export function buildWorkspaceSearchItems({ admin, customerKycApproved, available = {} }) {
  return admin
    ? [
        ...adminNavigationGroups.flatMap(({ items }) =>
          items.flatMap(({ label, path, icon, unavailable, children }) => [
            { label, to: path, icon, locked: unavailable },
            ...(children || []).map(child => ({
              label: child.label, to: child.path, icon, locked: unavailable,
            })),
          ]),
        ),
        { label: "My profile", to: "/admin/profile", icon: UserRound },
      ]
    : [
        ...customerLinks
          .filter(link => link.to !== "/user/reports" && (!customerKycApproved || link.to !== "/kyc"))
          .map(link => link.to === "/user/services" ? { ...link, label: "All Services" } : link),
        ...customerReportPages.map(page => ({ ...page, icon: ChartNoAxesCombined })),
        ...customerServiceCatalog.filter(service => !service.workspaceShortcut).map(service => {
          const usable = isCatalogServiceAvailable(service, available, customerKycApproved);
          return {
            label: service.name,
            keywords: service.keywords,
            to: usable ? service.to : "/user/services#" + encodeURIComponent(serviceTileId(service)),
            icon: service.icon,
            locked: !usable,
          };
        }),
      ];
}

export function filterWorkspaceSearchItems(items, term) {
  if (!term) return [];
  // Preserve the first matching label per route, without repeated array scans.
  const seen = new Set();
  return items.filter(item => {
    if (![item.label, ...(item.keywords ?? [])].some(value => value.toLowerCase().includes(term)) || seen.has(item.to)) return false;
    seen.add(item.to);
    return true;
  });
}
