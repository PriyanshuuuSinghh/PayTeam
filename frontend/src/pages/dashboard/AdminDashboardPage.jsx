import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { useAdminDashboard } from '../../features/admin/hooks/useAdminDashboard';
import { loadAdminUserTable } from '../../features/admin/adminPageLoaders';
import { schemeQueryId } from '../../features/admin/services/schemeManagerApi';

const AdminUserTable = lazy(loadAdminUserTable);
const ActionModal = lazy(() => import('../../features/admin/modals/ActionModal').then(module => ({ default: module.ActionModal })));
const AddAgentModal = lazy(() => import('../../features/admin/modals/AddAgentModal').then(module => ({ default: module.AddAgentModal })));

export default function AdminDashboardPage() {
  const { setPermittedRoles } = useOutletContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const preferredSchemeId = schemeQueryId(searchParams.get('assignScheme'));
  const schemeReturnParams = new URLSearchParams();
  const versionId = schemeQueryId(searchParams.get('fromVersion'));
  if (versionId) schemeReturnParams.set('version', versionId);
  const requestedRoleId = searchParams.get('roleId') || '';
  const showRoles = searchParams.get('roles') === '1';
  const customerMetric = searchParams.get('customers');
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  const metricParams = useMemo(() => {
    if (customerMetric === 'active') return { customers: 'active' };
    if (customerMetric === 'signups' && from && to) return { customers: 'signups', from, to };
    return null;
  }, [customerMetric, from, to]);
  const {
    // Navigation
    getCurrentRoleTitle,
    permittedRoles,
    // Real Data & Stats
    filteredMembers,
    directoryUsers,
    isLoadingUsers,
    lastUserLoad,
    userLoadError,
    loadUsers,

    // Modals
    actionModalUser,
    setActionModalUser,
    addAgentModalOpen,
    setAddAgentModalOpen,

    // Actions
    handleOnboardAgent,
    handleUpdateMemberDetails,
    handleExportCSV,
  } = useAdminDashboard({ showRoles, requestedRoleId, metricParams, search: searchParams.get('search') || '', status: searchParams.get('status') || 'All' });

  const selectedRole = permittedRoles.find((role) => String(role.id) === requestedRoleId);
  const directoryRoleId = selectedRole ? String(selectedRole.id) : '';
  const directoryKey = metricParams ? new URLSearchParams(metricParams).toString() : directoryRoleId;
  const defaultDirectory = !requestedRoleId && !metricParams;
  const metricTitle = customerMetric === 'active' ? 'Active Customers' : 'New Customer Signups';
  const customerStats = useMemo(() => {
    const customers = (directoryUsers || []).filter(member => Number(member.role_id) === 2);
    const isVerified = member => ['verified', 'completed', 'approved'].includes(
      String(member.kyc?.status || '').toLowerCase()
    );
    const isUnderReview = member => ['submitted', 'under_review'].includes(
      String(member.kyc?.status || '').toLowerCase()
    );

    return [
      { label: 'Total Customers', value: customers.length },
      { label: 'Active Customers', value: customers.filter(member => String(member.status || '').toLowerCase() === 'active').length },
      { label: 'KYC Under Review', value: customers.filter(isUnderReview).length },
      { label: 'KYC Verified', value: customers.filter(isVerified).length },
    ];
  }, [directoryUsers]);
  const previousDirectoryRef = useRef(directoryRoleId);

  useEffect(() => {
    setPermittedRoles(permittedRoles);
  }, [setPermittedRoles, permittedRoles]);

  useEffect(() => {
    if (previousDirectoryRef.current !== directoryRoleId) setAddAgentModalOpen(false);
    previousDirectoryRef.current = directoryRoleId;
  }, [directoryRoleId, setAddAgentModalOpen]);

  function filter(key, value) {
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      if (value && value !== 'All') next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  }

  return (
    <>
      <Suspense fallback={<p role="status" className="gw-panel">Loading admin page…</p>}>
          <><AdminUserTable
              key={preferredSchemeId || 'directory'}
              preferredSchemeId={preferredSchemeId}
              schemeManagerReturn={preferredSchemeId ? `/admin/schemes/${preferredSchemeId}/services${schemeReturnParams.size ? `?${schemeReturnParams}` : ''}` : null}
              getCurrentRoleTitle={metricParams ? () => metricTitle : defaultDirectory ? () => "Customers" : getCurrentRoleTitle}
              memberSearch={searchParams.get('search') || ''}
              setMemberSearch={(value) => filter('search', value)}
              statusFilter={searchParams.get('status') || 'All'}
              setStatusFilter={(value) => filter('status', value)}
              filteredMembers={lastUserLoad?.roleId !== directoryKey ? [] : defaultDirectory ? filteredMembers.filter(member => Number(member.role_id) === 2) : directoryKey ? filteredMembers : []}
              handleExportCSV={handleExportCSV}
              setActionModalUser={setActionModalUser}
              onRefresh={loadUsers}
              isRefreshing={isLoadingUsers}
              isLoadingUsers={(defaultDirectory || Boolean(directoryKey)) && isLoadingUsers}
              loadError={userLoadError?.roleId === directoryKey ? userLoadError.message : undefined}
              selectedRoleId={metricParams ? '' : directoryRoleId}
              metricView={Boolean(metricParams) || defaultDirectory}
              customerStats={defaultDirectory && lastUserLoad?.roleId === directoryKey ? customerStats : null}
            /></>

      </Suspense>
      {actionModalUser && <Suspense fallback={null}><ActionModal
        actionModalUser={actionModalUser}
        setActionModalUser={setActionModalUser}
        handleUpdateMemberDetails={handleUpdateMemberDetails}
      /></Suspense>}

      {/* Add New Agent Modal */}
      {addAgentModalOpen && <Suspense fallback={null}><AddAgentModal
        addAgentModalOpen={addAgentModalOpen}
        setAddAgentModalOpen={setAddAgentModalOpen}
        handleOnboardAgent={handleOnboardAgent}
        selectedRole={selectedRole?.slug || ""}
      /></Suspense>}
    </>
  );
}
