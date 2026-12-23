export function canSubmitDmtReconciliation(row, fields) {
  return Boolean(
    row?.source === "WALLET" && row.reconciliationAvailable &&
    ["PENDING", "UNKNOWN"].includes(row.status) &&
    fields?.checked === true &&
    fields.requestId === row.requestId &&
    ["SUCCESS", "FAILED"].includes(fields.status) &&
    /^[A-Za-z0-9._:/-]{8,128}$/.test(fields.evidenceReference?.trim() || "") &&
    (fields.status === "FAILED" ||
      /^[A-Za-z0-9_-]{4,64}$/.test(fields.utr?.trim() || "")),
  );
}
