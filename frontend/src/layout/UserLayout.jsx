import { useEffect } from "react";
import { useOutlet, useLocation } from "react-router-dom";
import { CustomerServiceAvailabilityProvider } from "../myapp/services/useCustomerServices.js";
import GlassWorkspace from "./workspace/GlassWorkspace";
import { useAuth } from "../myapp/auth/useAuth.js";
import { getKycStatus } from "../myapp/kyc/kycApi.js";
import { approvedKycFromProfile, interpretKycStatus } from "../myapp/kyc/utils/kycFlow";
import { isCustomerKycPath } from "../myapp/kyc/utils/kycAccess";
import { useReadApi } from "../hooks/useReadApi.js";
import { getSessionRevision, getSessionTag } from "../api/sessionState.js";
import { getDashboardOverview } from "../myapp/dashboard/dashboardApi.js";
import { isOverviewPage, mapDashboardOverview, overviewKind } from "../myapp/dashboard/dashboardOverview.js";
import { getCustomerWalletSummary } from "../myapp/wallet/walletApi.js";
import { mapWalletSummary } from "../myapp/wallet/walletStatement.js";
import "../components/workspace/customer-dashboard.css";
import "../components/workspace/customer-dashboard-appearance.css";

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

  // Wallet and dashboard share balance semantics, not analytics payloads.
  // Switching routes cancels the prior read and starts the appropriate one.
  const kind = overviewKind(pathname);
  const overviewEnabled = Boolean(sessionTag) && sessionTag === getSessionTag() &&
    customerKycApproved && !kycResult.failed && isOverviewPage(pathname);
  const summary = useReadApi({
    key: ["customer-overview", sessionTag, getSessionRevision(), kind],
    enabled: overviewEnabled,
    load: async ({ signal }) => kind === "wallet"
      ? mapWalletSummary(await getCustomerWalletSummary(signal))
      : mapDashboardOverview(await getDashboardOverview(signal)),
  });
  const { refresh, replaceData } = summary;

  useEffect(() => {
    if (!overviewEnabled) return;
    function revalidateSummary() {
      // A transaction-history denial must not leave a cached balance visible.
      replaceData(undefined);
      void refresh();
    }
    window.addEventListener("payteam:customer-activity-denied", revalidateSummary);
    return () => window.removeEventListener("payteam:customer-activity-denied", revalidateSummary);
  }, [overviewEnabled, refresh, replaceData]);

  // Resolve the matched route now. The exiting animation must retain its
  // previous route element rather than render a live Outlet for the next URL.
  const outlet = useOutlet({ ...kycResult, summary });

  return (
    <CustomerServiceAvailabilityProvider approved={customerKycApproved && !kycResult.failed && !kycResult.loading} sessionTag={sessionTag} userId={user?.id} prefetch={overviewEnabled}>
      <GlassWorkspace customerKycApproved={customerKycApproved}>
        {outlet}
      </GlassWorkspace>
    </CustomerServiceAvailabilityProvider>
  );
}

export default UserLayout;
