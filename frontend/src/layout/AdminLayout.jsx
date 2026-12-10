import { useEffect, useMemo, useState } from "react";
import { Outlet } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import GlassWorkspace from "../components/workspace/GlassWorkspace";
import AdminPageBoundary from "../myapp/admin/AdminPageBoundary";
import { createAdminQueryClient } from "../myapp/admin/adminQueryClient";
import "../myapp/admin/components/adminDashboardGlass.css";
import "../myapp/admin/components/adminDashboardPremium.css";

/**
 * Admin Layout component
 * Exclusively provides the admin shell for authorized Admin users.
 */
export function AdminLayout() {
  const [permittedRoles, setPermittedRoles] = useState([]);
  const [queryClient] = useState(createAdminQueryClient);
  const outletContext = useMemo(() => ({ setPermittedRoles }), []);
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <QueryClientProvider client={queryClient}>
      <GlassWorkspace admin permittedRoles={permittedRoles}>
        <AdminPageBoundary>
          <Outlet context={outletContext} />
        </AdminPageBoundary>
      </GlassWorkspace>
    </QueryClientProvider>
  );
}

export default AdminLayout;
