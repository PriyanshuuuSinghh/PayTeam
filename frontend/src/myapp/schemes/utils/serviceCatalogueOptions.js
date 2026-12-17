import { SERVICE_OPTIONS_PAGE_SIZE } from "../schemeConfig.js";

const labels = {
  configured: "Gateway configured",
  unavailable: "Gateway unavailable",
  unregistered: "Gateway registration incomplete",
  unverified: "Gateway mapping unverified",
  managed_separately: "Uses separate Add Money configuration",
  pricing_only: "Scheme pricing available",
};

export function integrationLabel(integration) {
  if (integration?.activationReady) return "Ready for gateway configuration review";
  if (integration?.pricingPreparationAllowed)
    return "Ready for pricing setup · checkout disabled";
  return labels[integration?.status] ?? labels.unverified;
}

export function serviceOptionsQuery({ offset, search }) {
  return new URLSearchParams({
    view: "catalogue",
    limit: SERVICE_OPTIONS_PAGE_SIZE,
    offset,
    search: search.trim(),
  });
}

export function assignmentOutcomeUnknown(error) {
  const status = error.response?.status;
  return !status || status === 408 || status >= 500;
}
