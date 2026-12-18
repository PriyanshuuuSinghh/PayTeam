import { SERVICE_OPTIONS_PAGE_SIZE } from "../schemeConfig.js";

const labels = {
  configured: "Gateway configured",
  unavailable: "Gateway unavailable",
  unregistered: "Gateway registration incomplete",
  unverified: "Gateway mapping unverified",
  managed_separately: "Uses separate Add Money configuration",
  pricing_only: "Scheme pricing available",
};

const gatewayReasons = {
  gateway_disabled: "Gateway disabled in the catalogue",
  checkout_paused: "Checkout paused",
  routes_disabled: "Pay-in routes disabled",
  checkout_policy: "Check checkout limits and payment methods",
  settlement_delay: "Check T+1 settlement delay",
  provider_configuration: "Check gateway settings and credentials",
};

const fetchLabels = {
  disabled: "Bill fetch disabled",
  provider_configuration: "Check Inspay credentials and timeout",
  binding_secret: "Check bill fetch binding secret",
  configured: "Bill fetch configured",
};

export function serviceAvailabilityLabel(item, schemeActive) {
  if (!schemeActive) return "Scheme inactive";
  if (Number(item.catalogueStatus) !== 1)
    return item.serviceCode === "BBPS"
      ? "BBPS inactive · open Global service availability in Scheme Manager"
      : "Catalogue inactive";
  if (item.publishedStatus == null) return "Pricing not published";
  if (item.liveStatus == null) return "Service switch missing";
  if (Number(item.liveStatus) !== 1) return "Disabled in this scheme";
  return item.integration?.gatewayCode || item.integration?.fetchStatus
    ? integrationLabel(item.integration)
    : "Published pricing";
}

export function integrationLabel(integration) {
  if (integration?.activationReady) return "Ready for gateway configuration review";
  if (integration?.pricingPreparationAllowed)
    return "Ready for pricing setup · checkout disabled";
  if (integration?.fetchStatus) {
    const fetch = fetchLabels[integration.fetchStatus] ?? "Check bill fetch settings";
    return fetch + (integration.paymentConfigured ? " · Payments configured" : " · Payments disabled");
  }
  if (integration?.reason && gatewayReasons[integration.reason])
    return gatewayReasons[integration.reason];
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
