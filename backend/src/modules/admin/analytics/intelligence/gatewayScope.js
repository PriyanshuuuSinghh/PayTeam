// Reporting catalogue mirrors the current pay-in registry. A paused or
// unconfigured gateway still has a historical analytics row.
export const ANALYTICS_GATEWAYS = Object.freeze([
  "SILVER_PG_1", "SILVER_PG_2", "SILVER_PG_3", "SILVER_PG_5", "PREMIUM_PG_3",
]);
const scopedViews = new Set(["overview","transactions","payments","settlements","financials","explore"]);
export const validGatewayScope = (view,gateway) =>
  scopedViews.has(view) && ANALYTICS_GATEWAYS.includes(gateway);
