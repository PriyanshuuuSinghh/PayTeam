import { useMemo, useCallback } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { toast } from "sonner";
import {
  fetchBackendUsers,
  setBackendUserStatus,
} from "../services/adminApi";

const noRows = [];

export function useAdminDashboard({
  metricParams,
  search: memberSearch,
  status: statusFilter,
  page = 1,
}) {
  const key = metricParams ? new URLSearchParams(metricParams).toString() : "";
  const isCustomerDirectory = !metricParams;
  const normalizedStatus =
    statusFilter === "Active" ? "active" : statusFilter === "Inactive" ? "inactive" : "";
  const directoryParams =
    metricParams ?? {
      customers: "directory",
      page,
      pageSize: 20,
      ...(memberSearch.trim() ? { search: memberSearch.trim() } : {}),
      ...(normalizedStatus ? { status: normalizedStatus } : {}),
    };
  const directory = useReadApi({
    key: [
      "admin-directory",
      "users",
      key,
      isCustomerDirectory ? page : null,
      isCustomerDirectory ? 20 : null,
      isCustomerDirectory ? memberSearch.trim() : null,
      isCustomerDirectory ? normalizedStatus : null,
    ],
    group: "customers",
    load: async ({ signal }) => {
      const params = isCustomerDirectory
        ? { ...directoryParams, includeSelfies: "1" }
        : directoryParams;
      const response = await fetchBackendUsers(params, { signal });
      if (Array.isArray(response?.data)) return { items: response.data, pagination: null };
      if (!Array.isArray(response?.data?.items) || !response.data.pagination) {
        throw new Error("Invalid directory response");
      }
      return response.data;
    },
  });
  const users = directory.data?.items ?? noRows;
  const refreshDirectory = directory.refresh;
  // Filtered members list based on real backend data
  const filteredMembers = useMemo(() => {
    // The customer directory is filtered and deterministically sorted by the backend.
    // Metric views retain their existing client-side filtering behavior.
    if (isCustomerDirectory) return users;

    return users.filter((u) => {
      // Search matching: name, mobile, email, shopname, id
      const q = memberSearch.toLowerCase().trim();
      const searchMatch =
        !q ||
        (u.name && u.name.toLowerCase().includes(q)) ||
        (u.mobile && u.mobile.includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        (u.shopname && u.shopname.toLowerCase().includes(q)) ||
        String(u.id).includes(q);

      // Status matching: 'active' / 'inactive'
      const statusMatch =
        statusFilter === "All"
          ? true
          : statusFilter === "Active"
            ? u.status === "active"
            : u.status !== "active";

      return searchMatch && statusMatch;
    });
  }, [users, memberSearch, statusFilter, isCustomerDirectory]);

  const handleToggleUserStatus = useCallback(
    async (user) => {
      const nextStatus = user.status === "active" ? "inactive" : "active";
      try {
        await setBackendUserStatus(user.id, nextStatus);
        await refreshDirectory();
        toast.success(`${user.name || "Customer"} is now ${nextStatus}.`);
      } catch (error) {
        toast.error(
          error.response?.data?.message || error.message || "Unable to update customer status.",
        );
      }
    },
    [refreshDirectory],
  );

  // Export the complete filtered customer directory, not only the currently loaded page.
  const handleExportCSV = useCallback(
    async (filename, dataRows) => {
      try {
        let exportRows = dataRows || [];
        if (isCustomerDirectory && directory.data?.pagination) {
          const { totalPages } = directory.data.pagination;
          exportRows = [];
          for (let exportPage = 1; exportPage <= totalPages; exportPage += 1) {
            const response = await fetchBackendUsers({
              ...directoryParams,
              page: exportPage,
              pageSize: 20,
            });
            if (!Array.isArray(response?.data?.items)) {
              throw new Error("Unable to load all customer pages for export");
            }
            exportRows.push(...response.data.items);
          }
        }

        if (!exportRows.length) {
          toast.error("No user data available to export");
          return;
        }
        const keys = [
          "id",
          "name",
          "email",
          "mobile",
          "role_name",
          "shopname",
          "city",
          "state",
          "status",
        ];
        const headers = [
          "ID",
          "Name",
          "Email",
          "Mobile",
          "Role",
          "Shop Name",
          "City",
          "State",
          "Status",
        ];
        const rows = exportRows.map((u) =>
          keys.map((k) => `"${String(u[k] || "").replace(/"/g, '""')}"`).join(","),
        );
        const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows].join("\n");
        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `${filename}_${new Date().toISOString().slice(0, 10)}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        toast.success(`Exported ${filename}.csv with ${exportRows.length} real records`);
      } catch (err) {
        toast.error(err.message || "Failed to export customer directory");
      }
    },
    [directory.data, directoryParams, isCustomerDirectory],
  );

  return {
    // Real Data & Stats
    filteredMembers,
    directoryUsers: users,
    directoryPagination: directory.data?.pagination ?? null,
    directorySummary: directory.data?.summary ?? null,
    isLoadingUsers: directory.loading,
    isRefreshingUsers: directory.fetching,
    lastUserLoad: directory.data ? { roleId: key } : null,
    userLoadError: directory.error
      ? {
          roleId: key,
          message:
            directory.error.response?.data?.message || "Unable to load users. Please try again.",
        }
      : null,
    loadUsers: directory.refresh,

    handleToggleUserStatus,
    handleExportCSV,
  };
}

export default useAdminDashboard;
