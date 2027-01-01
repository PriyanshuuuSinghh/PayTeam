// Keep the server's posted ledger and cursor as the source of truth.
const coins = (value) => typeof value === "string" && /^-?\d+(?:\.\d{1,6})?$/.test(value);
const validCursor = (value) => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);

export function validateCoinsHistory(data) {
  if (!data || !coins(data.totalCoinsBalance) || !Array.isArray(data.items) ||
      !(data.nextCursor === null || validCursor(data.nextCursor))) {
    throw new Error("Invalid Coins history response");
  }
  for (const row of data.items) {
    if (!row || typeof row.id !== "string" || !/^coin_[1-9]\d*$/.test(row.id) ||
        !["PAYIN", "BBPS"].includes(row.sourceType) ||
        !["CREDIT", "DEBIT"].includes(row.entryType) ||
        !["CREDITED", "CLAIMED", "REVERSED"].includes(row.status) ||
        typeof row.requestId !== "string" || !row.requestId ||
        typeof row.amount !== "string" || !/^\d+\.\d{2}$/.test(row.amount) ||
        !coins(row.coins) || row.coins.startsWith("-") || !coins(row.balanceAfter) ||
        typeof row.title !== "string" || !row.title ||
        typeof row.createdAt !== "string" || !Number.isFinite(Date.parse(row.createdAt))) {
      throw new Error("Invalid Coins history entry");
    }
  }
  return data;
}
