import { matchPath, Navigate, useLocation } from "react-router-dom";
import SchemeAuditPage from "./pages/SchemeAuditPage";
import SchemeCustomersPage from "./pages/SchemeCustomersPage";
import SchemeDetailsPage from "./pages/SchemeDetailsPage";
import SchemeListPage from "./pages/SchemeListPage";
import SchemePricingPage from "./pages/SchemePricingPage";
import SchemeServicesPage from "./pages/SchemeServicesPage";
import SchemeVersionsPage from "./pages/SchemeVersionsPage";
import { schemeQueryId } from "./utils/schemeValidation.js";
import "./schemeManager.css";

const secondaryPages = {
  customers: SchemeCustomersPage,
  default: SchemeDetailsPage,
  versions: SchemeVersionsPage,
  audit: SchemeAuditPage,
};

export default function AdminSchemeManager() {
  const { pathname, search, state } = useLocation();
  const pricing = matchPath(
    "/admin/schemes/:schemeId/services/:uuid/operators/:operatorId/pricing",
    pathname,
  );
  const operators = matchPath(
    "/admin/schemes/:schemeId/services/:uuid",
    pathname,
  );
  const services = matchPath("/admin/schemes/:schemeId/services", pathname);
  const secondary = matchPath("/admin/schemes/:schemeId/:section", pathname);
  let page;
  if (pathname === "/admin/schemes") page = <SchemeListPage />;
  else if (matchPath("/admin/schemes/create", pathname)) {
    const params = new URLSearchParams(search);
    params.set("create", "1");
    page = (
      <Navigate
        to={{ pathname: "/admin/schemes", search: `?${params}` }}
        replace
      />
    );
  } else if (pricing) {
    const { schemeId, uuid, operatorId } = pricing.params;
    page = (
      <Navigate
        replace
        state={state}
        to={{
          pathname: `/admin/schemes/${schemeId}/services/${uuid}`,
          search,
          hash: `#operator-${schemeQueryId(operatorId) ?? ""}`,
        }}
      />
    );
  } else if (operators)
    page = <SchemePricingPage key={pathname} {...operators.params} />;
  else if (services)
    page = <SchemeServicesPage key={pathname} {...services.params} />;
  else if (
    secondary &&
    Object.hasOwn(secondaryPages, secondary.params.section)
  ) {
    const Page = secondaryPages[secondary.params.section];
    page = <Page key={pathname} schemeId={secondary.params.schemeId} />;
  } else page = <Navigate to="/admin/schemes" replace />;
  return (
    <main className="scheme-manager admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">
      {page}
    </main>
  );
}
