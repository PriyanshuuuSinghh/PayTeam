import { useRef, useState } from "react";
import { toast } from "sonner";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import {
  assignCustomerSchemes,
  getAssignedSchemeCustomers,
  getAssignmentCustomer,
  getCustomerSchemeResolution,
  getSchemeAssignmentOptions,
  getSchemeById,
} from "../schemeApi.js";
import { SCHEME_PAGE_SIZE } from "../schemeConfig.js";
import { schemeQueryId } from "../utils/schemeValidation.js";
import { useSchemeRead } from "./useSchemeRead.js";

const activeSchemePage = (scheme) => ({
  items: scheme.status === 1 ? [scheme] : [],
});

export function useAssignedSchemeCustomers(schemeId, offset) {
  return useSchemeRead(["customers", schemeId, offset], (signal) =>
    getAssignedSchemeCustomers(
      schemeId,
      { limit: SCHEME_PAGE_SIZE, offset },
      signal,
    ),
  );
}

export function useCustomerSchemeLookup() {
  const [customerId, setCustomerId] = useState(null);
  const [validation, setValidation] = useState("");
  const assignment = useReadApi({
    key: ["scheme-assignment-resolution", customerId],
    load: ({ signal }) => getCustomerSchemeResolution(customerId, signal),
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const profile = useReadApi({
    key: ["admin-directory", "profile", customerId],
    load: ({ signal }) => getAssignmentCustomer(customerId, signal),
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const error = assignment.error ?? profile.error;
  const resolution = error ? null : assignment.data;
  const member = error ? null : profile.data;

  function lookUpCustomer(event) {
    event.preventDefault();
    const id = schemeQueryId(
      new FormData(event.currentTarget).get("customerId").trim(),
    );
    setValidation(id ? "" : "Enter a valid customer ID.");
    if (id && customerId === id) {
      void assignment.refresh();
      void profile.refresh();
    } else setCustomerId(id);
  }

  return {
    customerId,
    validation,
    error,
    resolution,
    member,
    lookUpCustomer,
    loading: assignment.loading || profile.loading,
  };
}

export function useSchemeAssignments({
  customers,
  preferredSchemeId,
  onAssigned,
}) {
  const customerId = customers.length === 1 ? String(customers[0].id) : null;
  const [offset, setOffset] = useState(0);
  const [schemeId, setSchemeId] = useState(preferredSchemeId ?? "");
  const [savingError, setSavingError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const options = useReadApi({
    key: ["assignment-options", preferredSchemeId, offset],
    load: async ({ signal }) =>
      preferredSchemeId
        ? activeSchemePage(await getSchemeById(preferredSchemeId, signal))
        : getSchemeAssignmentOptions(offset, signal),
    group: "scheme-assignments",
  });
  const current = useReadApi({
    key: ["assignment-resolution", customerId],
    load: ({ signal }) => getCustomerSchemeResolution(customerId, signal),
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const page = options.failed ? null : options.data;
  const resolution = current.failed ? null : current.data;
  const loadingError =
    options.failed &&
    (options.error.response?.status === 404
      ? "Scheme assignments are unavailable."
      : "Unable to load active schemes.");

  function changePage(nextOffset) {
    setSchemeId("");
    setOffset(nextOffset);
  }

  async function submit(event) {
    event.preventDefault();
    if (
      options.fetching ||
      !page?.items.some((scheme) => scheme.id === schemeId) ||
      savingRef.current
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setSavingError("");
    try {
      const ids = new Set(customers.map(({ id }) => String(id)));
      const changed = await assignCustomerSchemes([...ids], schemeId);
      if (changed)
        void refreshAdminData("schemes", "scheme-assignments", "customers");
      toast.success(
        changed
          ? `Scheme assigned to ${changed} ${changed === 1 ? "customer" : "customers"}.`
          : "The selected scheme was already assigned.",
      );
      onAssigned();
    } catch (error) {
      setSavingError(
        error.response?.data?.message ||
          "Unable to save the assignment. Verify the current assignment before retrying.",
      );
      savingRef.current = false;
      setSaving(false);
    }
  }

  const pagination = page?.pagination;

  return {
    customerId,
    offset,
    schemeId,
    setSchemeId,
    savingError,
    saving,
    page,
    resolution,
    resolutionFailed: current.failed,
    loadingError,
    pagination,
    changePage,
    submit,
  };
}
