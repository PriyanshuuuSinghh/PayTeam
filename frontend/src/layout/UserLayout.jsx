import { Outlet, useLocation } from "react-router-dom";
import GlassWorkspace from "../components/workspace/GlassWorkspace";
import { useAuth } from "../myapp/auth/useAuth.js";
import { getKycStatus } from "../myapp/kyc/kycApi.js";
import { interpretKycStatus } from "../myapp/kyc/utils/kycFlow";
import { isCustomerKycPath } from "../myapp/kyc/utils/kycAccess";
import { useDashboardMetric } from "../hooks/useDashboardMetric";
import "../components/workspace/customer-dashboard.css";

async function loadKyc(signal, customerId) {
  // The KYC wizard already loads its own authoritative status.
  if (!customerId) return null;
  const { data } = await getKycStatus(signal);
  return interpretKycStatus(data);
}

export function UserLayout() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  // Keep the status poll alive while navigating between customer pages.
  const kycResult = useDashboardMetric(loadKyc, 60000, {
    params: isCustomerKycPath(pathname) ? null : user?.id,
    refreshVersion: pathname,
  });
  // Preserve the last confirmed status during a refresh or transient error.
  // This is navigation visibility only; payment and KYC guards are unchanged.
  const customerKycApproved = kycResult.data
    ? kycResult.data.view === "approved"
    : ["approved", "completed", "verified"].includes(
        String(user?.kyc?.status || "").toLowerCase()
      );

  return (
    <GlassWorkspace customerKycApproved={customerKycApproved}>
      <Outlet context={kycResult} />
    </GlassWorkspace>
  );
}

export default UserLayout;
