const PAYIN_OPERATOR_CODES = Object.freeze([
  "UPI",
  "VISA",
  "RUPAY",
  "MASTERCARD",
  "CORPORATE",
]);
const SERVICE_CATALOGUE = Object.freeze([
  {
    id: "Silver 1",
    provider: "Nixa Silver 1",
    gateway: "SILVER_PG_1",
    operators: PAYIN_OPERATOR_CODES,
  },
  { id: "DYNAMICQR", provider: null },
  { id: "QRMTB", provider: null },
  { id: "PREPAID", provider: null },
  { id: "POSFUNDREQUEST", provider: null },
  { id: "Premium 2", provider: null },
  { id: "Premium 4", provider: null },
  {
    id: "Diamond 3",
    provider: "Nixa Silver 2",
    gateway: "SILVER_PG_2",
    operators: PAYIN_OPERATOR_CODES,
  },
  { id: "RUPAYUPI", provider: null },
  { id: "UPIPAYOUT", provider: null },
  { id: "POSTPAID", provider: null },
  { id: "NIXAPOS", provider: null },
  {
    id: "Diamond 4",
    provider: "Nixa Premium 3 / NixaSoft Premium PG 3",
    gateway: "PREMIUM_PG_3",
    operators: PAYIN_OPERATOR_CODES,
  },
  {
    id: "Silver 2",
    provider: "Nixa Silver 3",
    gateway: "SILVER_PG_3",
    operators: PAYIN_OPERATOR_CODES,
  },
  { id: "Silver 3", provider: null },
  { id: "Payout", provider: null },
  { id: "CREDITCARD", provider: null },
  { id: "DTH", provider: null },
  { id: "NIXACFPG5", provider: null },
  { id: "Premium 5", provider: "Nixa Premium 4", gateway: "PREMIUM_PG_4" },
  { id: "Diamond 2", provider: null },
  { id: "Silver 4", provider: "Nixa Silver 4", gateway: "SILVER_PG_4" },
  { id: "MTB", provider: null },
  { id: "BBPS", provider: "Inspay", operators: ["CREDIT_CARD"] },
  { id: "BBPS_2", provider: "NixaSoft", operators: ["CREDIT_CARD"] },
  { id: "BBPSI", provider: null },
  { id: "NIXAPREMlUM2", provider: null },
  {
    id: "Silver 5",
    provider: "Nixa Silver 5",
    gateway: "SILVER_PG_5",
    operators: PAYIN_OPERATOR_CODES,
  },
  { id: "Platinum 2", provider: "Pinlab Yana Grocery" },
]);

const SERVICE_BY_ID = new Map(
  SERVICE_CATALOGUE.map((service) => [service.id, service]),
);
function getServiceDefinition(serviceId) {
  return SERVICE_BY_ID.get(serviceId) || null;
}
function hasStandardPayinOperators(serviceId) {
  return getServiceDefinition(serviceId)?.operators === PAYIN_OPERATOR_CODES;
}

function validateServiceOperator(serviceId, operator) {
  const service = getServiceDefinition(serviceId);
  if (!service) return false;
  return (
    Array.isArray(service.operators) && service.operators.includes(operator)
  );
}

export {
  PAYIN_OPERATOR_CODES,
  SERVICE_CATALOGUE,
  getServiceDefinition,
  validateServiceOperator,
  hasStandardPayinOperators,
};
