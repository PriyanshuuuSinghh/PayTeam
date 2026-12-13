import { useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import GlassWorkspace from "./workspace/GlassWorkspace";
import { useAuth } from "../myapp/auth/useAuth.js";
import { getKycStatus } from "../myapp/kyc/kycApi.js";
import { approvedKycFromProfile, interpretKycStatus } from "../myapp/kyc/utils/kycFlow";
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
  const { user, sessionTag, updateUser, verifySession } = useAuth();
  const { pathname } = useLocation();
  const approvedKyc = approvedKycFromProfile(user?.kyc);
  const profileApproved = Boolean(approvedKyc);

  // Only customers without confirmed approval need workspace status reads.
  // The KYC wizard loads its own status; payment endpoints enforce eligibility.
  const statusResult = useReadApi({
    key: ["customer-kyc", sessionTag, user?.id, pathname],
    enabled: Boolean(user?.id) && !profileApproved && !isCustomerKycPath(pathname),
    load: ({ signal }) => loadKyc(signal, user.id),
  });

  // If admin approval is discovered during review, reuse it on later pages.
  useEffect(() => {
    const state = statusResult.data;
    if (profileApproved || statusResult.failed || state?.view !== "approved") return;
    updateUser({
      kyc: {
        ...user?.kyc,
        status: state.status,
        completedSteps: state.completedSteps,
        steps_completed: state.completedSteps.length,
        currentStep: state.currentStep,
      },
    });
  }, [profileApproved, statusResult.data, statusResult.failed, updateUser, user?.kyc]);

  const kycResult = approvedKyc
    ? { ...statusResult, data: approvedKyc, refresh: verifySession }
    : statusResult;
  const customerKycApproved = kycResult.data?.view === "approved";

  return (
    <GlassWorkspace customerKycApproved={customerKycApproved}>
      <Outlet context={kycResult} />
    </GlassWorkspace>
  );
}

export default UserLayout;
