import { useState, useMemo, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { refreshAdminQueries } from '../adminQueryClient';
import { toast } from 'sonner';
import {
  fetchBackendUsers,
  fetchBackendDescendantRoles,
  createBackendUser,
  updateBackendUser
} from '../services/adminApi';

const noRows = [];

export function useAdminDashboard({ showRoles, requestedRoleId, metricParams, search: memberSearch, status: statusFilter }) {
  const client = useQueryClient();
  const roles = useQuery({
    queryKey: ['admin-directory', 'roles'],
    queryFn: async ({ signal }) => {
      const response = await fetchBackendDescendantRoles({ signal });
      return Array.isArray(response?.data) ? response.data : [];
    },
    enabled: showRoles || Boolean(requestedRoleId),
  });
  const permittedRoles = roles.data ?? noRows;
  const selected = permittedRoles.find(role => String(role.id) === requestedRoleId);
  const selectedRoleId = selected ? String(selected.id) : '';
  const key = metricParams ? new URLSearchParams(metricParams).toString() : selectedRoleId;
  const directory = useQuery({
    queryKey: ['admin-directory', 'users', key],
    enabled: !requestedRoleId || Boolean(selectedRoleId || metricParams),
    queryFn: async ({ signal }) => {
      const response = await fetchBackendUsers(metricParams ?? (selectedRoleId ? { roleId: selectedRoleId } : {}), { signal });
      if (!Array.isArray(response?.data)) throw new Error('Invalid directory response');
      return response.data;
    },
  });
  const users = directory.data ?? noRows;
  const [actionModalUser, setActionModalUser] = useState(null);
  const [addAgentModalOpen, setAddAgentModalOpen] = useState(false);

  const getCurrentRoleTitle = () => selected?.name || 'All Users';

  // Filtered members list based on real backend data
  const filteredMembers = useMemo(() => {
    // The default customer directory is chronological: older accounts first,
    // newly created accounts last. Role-specific and metric views retain API order.
    const directoryUsers = !requestedRoleId && !metricParams
      ? [...users].sort((a, b) => {
          const createdA = Date.parse(a.created_at || "");
          const createdB = Date.parse(b.created_at || "");
          if (Number.isFinite(createdA) && Number.isFinite(createdB) && createdA !== createdB) {
            return createdA - createdB;
          }
          const idA = Number(a.id);
          const idB = Number(b.id);
          return Number.isFinite(idA) && Number.isFinite(idB) ? idA - idB : 0;
        })
      : users;

    return directoryUsers.filter((u) => {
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
        statusFilter === 'All'
          ? true
          : statusFilter === 'Active'
          ? u.status === 'active'
          : u.status !== 'active';

      return searchMatch && statusMatch;
    });
  }, [users, memberSearch, statusFilter, requestedRoleId, metricParams]);

  // Real backend user creation
  const handleOnboardAgent = useCallback(
    async (agentData) => {
      try {
        const payload = {
          name: agentData.name.trim(),
          email: agentData.email.trim().toLowerCase(),
          mobile: agentData.mobile.trim(),
          role: agentData.role, // role slug (e.g. 'RT', 'DT', 'MD', 'CNF', 'SH', 'NSM', 'SA')
          password: agentData.password,
          shopname: agentData.shopname?.trim() || null,
          city: agentData.city?.trim() || null,
          state: agentData.state?.trim() || null,
          address: agentData.address?.trim() || null,
          pincode: agentData.pincode ? String(agentData.pincode).trim() : null,
        };

        const res = await createBackendUser(payload);
        if (res && res.data) {
          await refreshAdminQueries(client, { queryKey: ['admin-directory', 'users'] });
          toast.success("User created successfully.");
          return res.data;
        }
      } catch (err) {
        if (err.code === 'ERR_CANCELED') return;
        const errMsg =
          err.response?.data?.message || err.message || 'Failed to onboard agent';
        toast.error(errMsg);
      }
    },
    [client]
  );

  // Real backend user details update
  const handleUpdateMemberDetails = useCallback(
    async (userId, updatedFields) => {
      try {
        const res = await updateBackendUser(userId, updatedFields);
        if (res && res.data) {
          await refreshAdminQueries(client, { queryKey: ['admin-directory', 'users'] });
          void refreshAdminQueries(client, { queryKey: ['admin-directory', 'profile', String(userId)], exact: true });
          toast.success("User profile updated successfully.");
          setActionModalUser(null);
        }
      } catch (err) {
        if (err.code === 'ERR_CANCELED') return;
        const errMsg =
          err.response?.data?.message || err.message || 'Failed to update agent details';
        throw new Error(errMsg);
      }
    },
    [client]
  );

  // Export Real Users to CSV
  const handleExportCSV = useCallback(
    (filename, dataRows) => {
      if (!dataRows || !dataRows.length) {
        toast.error('No user data available to export');
        return;
      }
      const keys = ['id', 'name', 'email', 'mobile', 'role_name', 'shopname', 'city', 'state', 'status'];
      const headers = ['ID', 'Name', 'Email', 'Mobile', 'Role', 'Shop Name', 'City', 'State', 'Status'];

      const rows = dataRows.map((u) =>
        keys
          .map((k) => `"${String(u[k] || '').replace(/"/g, '""')}"`)
          .join(',')
      );

      const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows].join('\n');
      const encodedUri = encodeURI(csvContent);
      const link = document.createElement('a');
      link.setAttribute('href', encodedUri);
      link.setAttribute('download', `${filename}_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success(`Exported ${filename}.csv with ${dataRows.length} real records`);
    },
    []
  );

  return {
    // Navigation
    permittedRoles,
    selectedRoleId,
    rolesUnavailable: roles.isError,
    getCurrentRoleTitle,

    // Real Data & Stats
    filteredMembers,
    directoryUsers: users,
    isLoadingUsers: directory.isLoading,
    lastUserLoad: directory.data ? { roleId: key } : null,
    userLoadError: directory.error ? {
      roleId: key, message: directory.error.response?.data?.message || 'Unable to load users. Please try again.',
    } : null,
    loadUsers: directory.refetch,

    // Modals
    actionModalUser,
    setActionModalUser,
    addAgentModalOpen,
    setAddAgentModalOpen,

    // Actions backed by real Backend APIs
    handleOnboardAgent,
    handleUpdateMemberDetails,
    handleExportCSV,
  };
}

export default useAdminDashboard;
