import { useState } from "react";
import { toast } from "sonner";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import {
  getSchemeService,
  getSchemeServices,
  getMissingSchemeServices,
  syncSchemeServices,
  setServiceAvailability,
} from "../schemeApi.js";
import { SCHEME_PAGE_SIZE } from "../schemeConfig.js";
import { schemeManagerError } from "../utils/schemeErrors.js";
import { useSchemeRead } from "./useSchemeRead.js";

export function useSchemeServices(schemeId, offset) {
  const [pendingStatus, setPendingStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const services = useSchemeRead(["services", schemeId, offset], (signal) =>
    getSchemeServices(schemeId, { limit: SCHEME_PAGE_SIZE, offset }, signal),
  );

  const [syncing, setSyncing] = useState(false);
  const missing = useSchemeRead(
    ["missing-services", schemeId],
    (signal) => getMissingSchemeServices(schemeId, signal),
    services.data?.scheme?.isDefault === 0,
  );

  async function syncServices() {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await syncSchemeServices(schemeId);
      if (!Array.isArray(result?.services))
        throw new Error("Service synchronization could not be confirmed.");
      await refreshAdminData("schemes");
      toast.success(
        result.services.length
          ? `${result.services.length} service(s) copied. Review and publish pricing.`
          : "No new services to sync.",
      );
    } catch (failure) {
      toast.error(schemeManagerError(failure));
    } finally {
      setSyncing(false);
    }
  }

  async function changeStatus(item) {
    if (pendingStatus || item.statusRevision == null) return;
    const next = Number(item.liveStatus) === 1 ? 0 : 1;
    setPendingStatus(item.uuid);
    setStatusError(null);
    try {
      const result = await setServiceAvailability(schemeId, item.uuid, {
        status: next,
        revision: item.statusRevision,
      });
      await refreshAdminData("schemes");
      if (result?.uuid !== item.uuid || result.status !== next)
        throw new Error("Status update could not be confirmed.");
      toast.success(`${item.name} ${next ? "activated" : "deactivated"}.`);
    } catch (failure) {
      setStatusError({ uuid: item.uuid, message: schemeManagerError(failure) });
    } finally {
      setPendingStatus(null);
    }
  }

  return { services, pendingStatus, statusError, changeStatus, missing, syncing, syncServices };
}

export function useSchemeService(schemeId, uuid, version) {
  return useSchemeRead(["service", schemeId, uuid, version], (signal) =>
    getSchemeService(schemeId, uuid, version, signal),
  );
}
