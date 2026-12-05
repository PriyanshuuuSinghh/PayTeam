// Compare only the selected offer; other services may change independently.
export function publishedSelectionChange(previous, next, gatewayCode, settlementType) {
  if (!gatewayCode) return null;
  const findGateway = list => list?.find(item => item.gatewayCode === gatewayCode && item.available !== false);
  const after = findGateway(next);
  if (!after) return "gateway";
  if (!settlementType) return null;
  const afterMode = after.modes.find(mode => mode.settlementType === settlementType);
  if (!afterMode) return "mode";
  const beforeMode = findGateway(previous)?.modes.find(mode => mode.settlementType === settlementType);
  return JSON.stringify(beforeMode) === JSON.stringify(afterMode) ? null : "rates";
}

// No polling: refresh when the customer returns to the page.
export function watchPublishedRates(windowTarget, documentTarget, refresh) {
  function onReturn() {
    if (documentTarget.visibilityState !== "hidden") refresh();
  }
  windowTarget.addEventListener("focus", onReturn);
  documentTarget.addEventListener("visibilitychange", onReturn);
  windowTarget.addEventListener("pageshow", onReturn);
  return () => {
    windowTarget.removeEventListener("focus", onReturn);
    documentTarget.removeEventListener("visibilitychange", onReturn);
    windowTarget.removeEventListener("pageshow", onReturn);
  };
}

// Presentation only: collapse genuinely uniform legacy methods, without
// renaming a payment method or fabricating a five-operator rate table.
const standardOperatorCodes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
export function applicableDisplayModes(gateway) {
  if (gateway.available === false) return [];
  const modes = gateway.modes ?? [];
  const legacy = modes.some(mode => mode.methods.some(method => !standardOperatorCodes.includes(method.operator.code)));
  const signature = ({ operator, ...rules }) => JSON.stringify(rules);
  if (legacy && modes.length && modes.every(mode => mode.uniformPricing === true &&
      mode.methods.length && mode.methods.every(method => signature(method) === signature(mode.methods[0])))) {
    return modes.map(mode => ({ ...mode, methods: [{ ...mode.methods[0],
      operator: { code: "ALL_CHECKOUT_METHODS", name: "All payment methods" } }] }));
  }
  return modes.map(mode => ({ ...mode, methods: [...mode.methods].sort((a, b) => {
    const rank = method => {
      const index = standardOperatorCodes.indexOf(method.operator.code);
      return index < 0 ? standardOperatorCodes.length : index;
    };
    return rank(a) - rank(b);
  }) }));
}
