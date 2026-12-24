// Keep the existing boolean availability contract; expose only safe display
// states for a rejected individual read. No provider details leave the server.
const unavailableCodes = new Set([
  "BBPS_SCHEME_INACTIVE", "BBPS_PRICING_REQUIRED", "BBPS_PRICING_INVALID",
  "PG5_CUSTOMER_INELIGIBLE", "FINANCIAL_KYC_REQUIRED",
]);

// The offer list has already been resolved for eligibility. Project only public
// names, settlement modes and validated amount bounds; do not expose pricing
// rules or call the gateway/pricing engine a second time.
function addMoneyOptions(offers) {
  if (!Array.isArray(offers)) return [];
  const money = value => typeof value === "string" && /^\d{1,10}\.\d{2}$/.test(value);
  return offers.flatMap(offer => {
    if (offer?.available !== true || typeof offer.gatewayCode !== "string" ||
        typeof offer.name !== "string" || !Array.isArray(offer.modes)) return [];
    const modes = offer.modes.flatMap(mode => {
      if (!["INSTANT", "T_PLUS_1"].includes(mode?.settlementType) ||
          !money(mode.minimum) || !money(mode.maximum) ||
          BigInt(mode.minimum.replace(".", "")) > BigInt(mode.maximum.replace(".", ""))) return [];
      return [{ settlementType: mode.settlementType, minimum: mode.minimum, maximum: mode.maximum }];
    });
    return modes.length ? [{ gatewayCode: offer.gatewayCode, name: offer.name, modes }] : [];
  });
}

export function projectCustomerServiceAvailability({ money, bill, transfer }) {
  const flags = {
    addMoney: Boolean(money.value?.length),
    bbps: Boolean(bill.value),
    payout: transfer.value === true,
  };
  const state = (result, available) => {
    if (available) return "available";
    if (result.status === "rejected" && !unavailableCodes.has(result.reason?.code)) return "error";
    return "unavailable";
  };
  return {
    ...flags,
    addMoneyOptions: addMoneyOptions(money.value),
    serviceStates: {
      addMoney: state(money, flags.addMoney),
      bbps: state(bill, flags.bbps),
      payout: state(transfer, flags.payout),
    },
  };
}
