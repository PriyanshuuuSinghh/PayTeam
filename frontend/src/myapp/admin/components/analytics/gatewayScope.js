// Keep this display catalogue aligned with the server's reporting catalogue.
// It is not a statement about checkout availability.
export const analyticsGateways = Object.freeze([
  "SILVER_PG_1", "SILVER_PG_2", "SILVER_PG_3", "SILVER_PG_5", "PREMIUM_PG_3",
]);
export const supportsGatewayFilter = view => ["overview","transactions","settlements"].includes(view);
export const selectedGateway = (view,code) =>
  supportsGatewayFilter(view) && analyticsGateways.includes(code) ? code : null;
export function gatewayLabel(code) {
  return typeof code==="string" ? code.replaceAll("_"," ").replace(/^SILVER/,"Silver").replace(/^PREMIUM/,"Premium") : "All PGs";
}
