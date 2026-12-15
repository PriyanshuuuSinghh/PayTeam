import { Outlet } from "react-router-dom";
import GlassWorkspace from "./workspace/GlassWorkspace";
import AdminPageBoundary from "../myapp/admin/AdminPageBoundary";
import "../myapp/admin/components/adminDashboardGlass.css";
import "../myapp/admin/components/adminDashboardPremium.css";

export function AdminLayout() {
  return (
    <GlassWorkspace admin>
      <AdminPageBoundary>
        <Outlet />
      </AdminPageBoundary>
    </GlassWorkspace>
  );
}

export default AdminLayout;
