// Compare only the selected offer; other services may change independently.
export function publishedSelectionChange(previous, next, gatewayCode, settlementType) {
  if (!gatewayCode) return null;
  const findGateway = (list) =>
    list?.find((item) => item.gatewayCode === gatewayCode && item.available !== false);
  const after = findGateway(next);
  if (!after) return "gateway";
  if (!settlementType) return null;
  const afterMode = after.modes.find((mode) => mode.settlementType === settlementType);
  if (!afterMode) return "mode";
  const beforeMode = findGateway(previous)?.modes.find(
    (mode) => mode.settlementType === settlementType,
  );
  return JSON.stringify(beforeMode) === JSON.stringify(afterMode) ? null : "rates";
}

// Only display the five standard operator rows when the API has established
// that their published pricing matches the actual checkout. Never synthesize rows.
const standardOperatorCodes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
export function applicableDisplayModes(gateway) {
  if (gateway.available === false) return [];
  return (gateway.displayModes ?? gateway.modes ?? []).flatMap((mode) => {
    if (
      mode.methods.length !== 5 ||
      standardOperatorCodes.some(
        (code) => mode.methods.filter((method) => method.operator.code === code).length !== 1,
      )
    )
      return [];
    return [
      {
        ...mode,
        methods: standardOperatorCodes.map((code) =>
          mode.methods.find((method) => method.operator.code === code),
        ),
      },
    ];
  });
}

// Derive the visible screen from validated selections and the current quote.
// A withdrawn offer cannot leave a customer on a stale payment review.
export function paymentFlowStep({ choosingGateway, selectedGateway, selectedMode, quote }) {
  if (
    choosingGateway ||
    !selectedGateway ||
    selectedGateway.available === false ||
    !selectedGateway.modes?.length
  )
    return 1;
  if (
    !selectedMode ||
    !quote ||
    quote.settlementType !== selectedMode.settlementType ||
    (quote.gatewayCode != null && quote.gatewayCode !== selectedGateway.gatewayCode)
  )
    return 2;
  return 3;
}

// Compare the actual rules accepted by the user, independent of operator order.
export function publishedQuoteMatches(quote, mode) {
  const canonical = (value) =>
    JSON.stringify(value.map(({ operator, charge, instantCharge, coinsMultiplier }) => ({
      code: operator.code, charge, instantCharge, coinsMultiplier,
    })).sort((a, b) => a.code.localeCompare(b.code)));
  return Array.isArray(quote?.publishedRateRules) && Array.isArray(mode?.methods) &&
    quote.publishedRateRules.length > 0 && canonical(quote.publishedRateRules) === canonical(mode.methods);
}
