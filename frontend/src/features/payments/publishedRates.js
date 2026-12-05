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
