import { useCallback, useEffect, useRef } from "react";
import { useOutlet, useLocation } from "react-router-dom";
import { CustomerServiceAvailabilityProvider } from "../myapp/services/useCustomerServices.js";
import GlassWorkspace from "./workspace/GlassWorkspace";
import { useAuth } from "../myapp/auth/useAuth.js";
import { getKycStatus } from "../myapp/kyc/kycApi.js";
import { approvedKycFromProfile, interpretKycStatus } from "../myapp/kyc/utils/kycFlow";
import { isCustomerKycPath } from "../myapp/kyc/utils/kycAccess";
import { useReadApi } from "../hooks/useReadApi.js";
import { getSessionRevision, getSessionTag } from "../api/sessionState.js";
import { getDashboardSection } from "../myapp/dashboard/dashboardApi.js";
import { combineDashboardReads, dashboardReadDenied, retryDashboardRead } from "../myapp/dashboard/dashboardRead.js";
import { useDashboardReveal } from "../myapp/dashboard/useDashboardReveal.js";
import { isOverviewPage, mapDashboardAnalytics, mapDashboardBalances, overviewKind } from "../myapp/dashboard/dashboardOverview.js";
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
  const revision = getSessionRevision();
  const dashboardEnabled = overviewEnabled && kind === "dashboard";
  const wallet = useReadApi({
    key: ["customer-overview", sessionTag, revision, "wallet"],
    enabled: overviewEnabled && kind === "wallet",
    load: async ({ signal }) => mapWalletSummary(await getCustomerWalletSummary(signal)),
  });
  const balances = useReadApi({
    key: ["dashboard-balances", sessionTag, revision, user?.id],
    enabled: dashboardEnabled,
    reuseInFlight: true,
    retainMs: 30_000,
    load: async ({ signal }) => mapDashboardBalances(
      await retryDashboardRead(() => getDashboardSection("balances", signal), signal),
    ),
  });
  const analytics = useReadApi({
    key: ["dashboard-analytics", sessionTag, revision, user?.id],
    enabled: dashboardEnabled,
    reuseInFlight: true,
    retainMs: 30_000,
    load: async ({ signal }) => mapDashboardAnalytics(
      await retryDashboardRead(() => getDashboardSection("analytics", signal), signal),
    ),
  });
  const refreshDashboard = useCallback(() => Promise.all([
    balances.refresh(), analytics.refresh(),
  ]), [balances.refresh, analytics.refresh]);
  const { refresh: refreshWallet, replaceData: replaceWallet } = wallet;
  const { replaceData: replaceBalances } = balances;
  const { replaceData: replaceAnalytics } = analytics;
  const balancesDenied = dashboardReadDenied(balances);
  const analyticsDenied = dashboardReadDenied(analytics);

  // A denial in either sibling invalidates the other cached financial read.
  useEffect(() => {
    if (balances.fetching || analytics.fetching) return;
    if (balancesDenied && !analyticsDenied && analytics.data !== undefined)
      replaceAnalytics(undefined);
    if (analyticsDenied && !balancesDenied && balances.data !== undefined)
      replaceBalances(undefined);
  }, [balancesDenied, analyticsDenied, balances.fetching, analytics.fetching,
      balances.data, analytics.data, replaceAnalytics, replaceBalances]);

  useEffect(() => {
    function revalidateSummary() {
      // Clear retained dashboard data even when the denial happened on another route.
      replaceWallet(undefined);
      replaceBalances(undefined);
      replaceAnalytics(undefined);
      if (!overviewEnabled) return;
      if (kind === "wallet") void refreshWallet();
      else void refreshDashboard();
    }
    window.addEventListener("payteam:customer-activity-denied", revalidateSummary);
    return () => window.removeEventListener("payteam:customer-activity-denied", revalidateSummary);
  }, [overviewEnabled, kind, replaceWallet, refreshWallet, replaceBalances, replaceAnalytics, refreshDashboard]);

  // Recheck after reconnect/focus without polling, request storms or auth retries.
  const lastRecovery = useRef(0);
  const dashboardSummary = combineDashboardReads(balances, analytics);
  // Start the reveal deadline in the layout, where the requests are enabled.
  // Route chunk loading, sibling response timing and service availability do
  // not move that deadline. Valid retained snapshots bypass the cold gate.
  const revealReleased = useDashboardReveal({
    enabled: dashboardEnabled,
    scope: JSON.stringify([revision, user?.id]),
    summary: dashboardSummary,
  });
  useEffect(() => {
    if (!dashboardEnabled || balancesDenied || analyticsDenied) return;
    const recover = () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || dashboardSummary.fetching ||
          now - lastRecovery.current < 10_000 ||
          (!dashboardSummary.failed && dashboardSummary.updatedAt &&
            now - dashboardSummary.updatedAt < 30_000)) return;
      lastRecovery.current = now;
      void refreshDashboard();
    };
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
    document.addEventListener("visibilitychange", recover);
    return () => {
      window.removeEventListener("online", recover);
      window.removeEventListener("focus", recover);
      document.removeEventListener("visibilitychange", recover);
    };
  }, [dashboardEnabled, balancesDenied, analyticsDenied, dashboardSummary.fetching,
      dashboardSummary.failed, dashboardSummary.updatedAt, refreshDashboard]);

  const summary = kind === "dashboard"
    ? { ...dashboardSummary, revealReleased, refresh: refreshDashboard }
    : wallet;

  // Resolve the matched route and its current owner-scoped data together.
  const outlet = useOutlet({ ...kycResult, summary });

  return (
    <CustomerServiceAvailabilityProvider approved={customerKycApproved && !kycResult.failed && !kycResult.loading} sessionTag={sessionTag} userId={user?.id} prefetch={overviewEnabled}>
      <GlassWorkspace
        customerKycApproved={customerKycApproved}
        dashboardRefresh={dashboardEnabled ? {
          refresh: refreshDashboard,
          fetching: dashboardSummary.fetching,
          failed: dashboardSummary.failed,
          updatedAt: dashboardSummary.updatedAt,
        } : null}
      >
        {outlet}
      </GlassWorkspace>
    </CustomerServiceAvailabilityProvider>
  );
}

export default UserLayout;
