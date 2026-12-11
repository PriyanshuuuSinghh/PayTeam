import { useMemo, useState } from "react";
import { Outlet } from "react-router-dom";
import GlassWorkspace from "../components/workspace/GlassWorkspace";
import AdminPageBoundary from "../myapp/admin/AdminPageBoundary";
import "../myapp/admin/components/adminDashboardGlass.css";
import "../myapp/admin/components/adminDashboardPremium.css";

export function AdminLayout() {
  const [permittedRoles, setPermittedRoles] = useState([]);
  const outletContext = useMemo(() => ({ setPermittedRoles }), []);

  return (
    <GlassWorkspace admin permittedRoles={permittedRoles}>
      <AdminPageBoundary>
        <Outlet context={outletContext} />
      </AdminPageBoundary>
    </GlassWorkspace>
  );
}

export default AdminLayout;
