import { Outlet, useLocation } from "react-router-dom";
import GlassWorkspace from "./workspace/GlassWorkspace";
import { useAuth } from "../myapp/auth/useAuth.js";
import { getKycStatus } from "../myapp/kyc/kycApi.js";
import { interpretKycStatus } from "../myapp/kyc/utils/kycFlow";
import { isCustomerKycPath } from "../myapp/kyc/utils/kycAccess";
import { useReadApi } from "../hooks/useReadApi.js";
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
  // Read once on entry; recheck when navigating or explicitly refreshing.
  const kycResult = useReadApi({
    key: ["customer-kyc", user?.id, pathname],
    enabled: Boolean(user?.id) && !isCustomerKycPath(pathname),
    load: ({ signal }) => loadKyc(signal, user.id),
  });
  // Preserve the last confirmed status during a refresh or transient error.
  // This is navigation visibility only; payment and KYC guards are unchanged.
  const customerKycApproved = kycResult.data
    ? kycResult.data.view === "approved"
    : ["approved", "completed", "verified"].includes(
        String(user?.kyc?.status || "").toLowerCase(),
      );

  return (
    <GlassWorkspace customerKycApproved={customerKycApproved}>
      <Outlet context={kycResult} />
    </GlassWorkspace>
  );
}

export default UserLayout;
