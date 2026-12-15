import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import { useAdminDashboard } from "../../myapp/admin/hooks/useAdminDashboard";
import { loadAdminUserTable } from "../../myapp/admin/adminPageLoaders";
import { schemeQueryId } from "../../myapp/schemes/utils/schemeValidation.js";

const AdminUserTable = lazy(loadAdminUserTable);
const AddAgentModal = lazy(() =>
  import("../../myapp/admin/modals/AddAgentModal").then((module) => ({
    default: module.AddAgentModal,
  })),
);

export default function AdminDashboardPage() {
  const { setPermittedRoles } = useOutletContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get("search") || "";
  const [searchInput, setSearchInput] = useState(urlSearch);
  const previousUrlSearch = useRef(urlSearch);
  const preferredSchemeId = schemeQueryId(searchParams.get("assignScheme"));
  const schemeReturnParams = new URLSearchParams();
  const versionId = schemeQueryId(searchParams.get("fromVersion"));
  if (versionId) schemeReturnParams.set("version", versionId);
  const requestedRoleId = searchParams.get("roleId") || "";
  const requestedPage = Math.max(
    1,
    Number.parseInt(searchParams.get("page") || "1", 10) || 1,
  );
  const showRoles = searchParams.get("roles") === "1";
  const customerMetric = searchParams.get("customers");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const metricParams = useMemo(() => {
    if (customerMetric === "active") return { customers: "active" };
    if (customerMetric === "signups" && from && to)
      return { customers: "signups", from, to };
    return null;
  }, [customerMetric, from, to]);
  const {
    // Navigation
    getCurrentRoleTitle,
    permittedRoles,
    // Real Data & Stats
    filteredMembers,
    directoryPagination,
    directorySummary,
    isLoadingUsers,
    isRefreshingUsers,
    lastUserLoad,
    userLoadError,
    loadUsers,

    // Modals
    addAgentModalOpen,
    setAddAgentModalOpen,

    // Actions
    handleOnboardAgent,
    handleToggleUserStatus,
    handleExportCSV,
  } = useAdminDashboard({
    showRoles,
    requestedRoleId,
    metricParams,
    search: searchParams.get("search") || "",
    status: searchParams.get("status") || "All",
    page: requestedPage,
  });

  const selectedRole = permittedRoles.find(
    (role) => String(role.id) === requestedRoleId,
  );
  const directoryRoleId = selectedRole ? String(selectedRole.id) : "";
  const directoryKey = metricParams
    ? new URLSearchParams(metricParams).toString()
    : directoryRoleId;
  const defaultDirectory = !requestedRoleId && !metricParams;
  const metricTitle =
    customerMetric === "active" ? "Active Customers" : "New Customer Signups";
  const customerStats = useMemo(() => {
    if (!directorySummary) return null;
    return [
      { label: "Total Customers", value: directorySummary.total },
      { label: "Active Customers", value: directorySummary.active },
      { label: "KYC Under Review", value: directorySummary.underReview },
      { label: "KYC Verified", value: directorySummary.verified },
    ];
  }, [directorySummary]);
  const previousDirectoryRef = useRef(directoryRoleId);

  useEffect(() => {
    setPermittedRoles(permittedRoles);
  }, [setPermittedRoles, permittedRoles]);

  useEffect(() => {
    if (previousUrlSearch.current !== urlSearch) {
      previousUrlSearch.current = urlSearch;
      setSearchInput(urlSearch);
    }
  }, [urlSearch]);

  useEffect(() => {
    const normalized = searchInput.trim();
    const current = searchParams.get("search") || "";
    if (normalized === current) return undefined;
    const timer = window.setTimeout(() => {
      setSearchParams(
        (currentParams) => {
          const next = new URLSearchParams(currentParams);
          if (normalized) next.set("search", normalized);
          else next.delete("search");
          next.delete("page");
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, searchParams, setSearchParams]);

  useEffect(() => {
    if (previousDirectoryRef.current !== directoryRoleId)
      setAddAgentModalOpen(false);
    previousDirectoryRef.current = directoryRoleId;
  }, [directoryRoleId, setAddAgentModalOpen]);

  function filter(key, value) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value && value !== "All") next.set(key, value);
        else next.delete(key);
        if (key === "status") next.delete("page");
        return next;
      },
      { replace: true },
    );
  }

  return (
    <>
      <Suspense
        fallback={
          <p role="status" className="gw-panel">
            Loading admin page…
          </p>
        }
      >
        <>
          <AdminUserTable
            key={preferredSchemeId || "directory"}
            preferredSchemeId={preferredSchemeId}
            schemeManagerReturn={
              preferredSchemeId
                ? `/admin/schemes/${preferredSchemeId}/services${schemeReturnParams.size ? `?${schemeReturnParams}` : ""}`
                : null
            }
            getCurrentRoleTitle={
              metricParams
                ? () => metricTitle
                : defaultDirectory
                  ? () => "Customers"
                  : getCurrentRoleTitle
            }
            memberSearch={searchInput}
            setMemberSearch={setSearchInput}
            statusFilter={searchParams.get("status") || "All"}
            setStatusFilter={(value) => filter("status", value)}
            filteredMembers={
              lastUserLoad?.roleId !== directoryKey
                ? []
                : defaultDirectory
                  ? filteredMembers.filter(
                      (member) => Number(member.role_id) === 2,
                    )
                  : directoryKey
                    ? filteredMembers
                    : []
            }
            handleExportCSV={handleExportCSV}
            onToggleUserStatus={handleToggleUserStatus}
            onRefresh={loadUsers}
            isRefreshing={isRefreshingUsers}
            isLoadingUsers={
              (defaultDirectory || Boolean(directoryKey)) && isLoadingUsers
            }
            loadError={
              userLoadError?.roleId === directoryKey
                ? userLoadError.message
                : undefined
            }
            selectedRoleId={metricParams ? "" : directoryRoleId}
            metricView={Boolean(metricParams) || defaultDirectory}
            customerStats={customerStats}
            directoryPagination={defaultDirectory ? directoryPagination : null}
            onPageChange={(nextPage) =>
              filter("page", nextPage > 1 ? String(nextPage) : "")
            }
          />
        </>
      </Suspense>
      {/* Add New Agent Modal */}
      {addAgentModalOpen && (
        <Suspense fallback={null}>
          <AddAgentModal
            addAgentModalOpen={addAgentModalOpen}
            setAddAgentModalOpen={setAddAgentModalOpen}
            handleOnboardAgent={handleOnboardAgent}
            selectedRole={selectedRole?.slug || ""}
          />
        </Suspense>
      )}
    </>
  );
}
