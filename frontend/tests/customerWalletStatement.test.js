import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { walletMovement, mapWalletStatement, mapWalletSummary, formatWalletCoins, movementInvoice } from "../src/myapp/wallet/walletStatement.js";

const row = { id: "3", source: "bbps", entryType: "ADJUSTMENT", amount: "100.00", balanceBefore: "9999999999999999.99", balanceAfter: "9999999999999999.98", createdAt: "2026-12-23T00:00:00Z" };

test("signed ledger movements use exact before and after paise, not entry type or nominal amount", () => {
  assert.deepEqual(walletMovement(row), { direction: "out", formatted: "−₹0.01", label: "Bill Payments (BBPS)" });
  assert.deepEqual(walletMovement({ ...row, balanceBefore: row.balanceAfter, balanceAfter: row.balanceBefore, movementReason: "BBPS_REFUND" }), { direction: "in", formatted: "+₹0.01", label: "Bill payment refund" });
  assert.equal(walletMovement({ ...row, balanceAfter: row.balanceBefore }).formatted, "₹0.00");
  assert.equal(walletMovement({ ...row, source: "payout", movementReason: "PAYOUT_RELEASE", balanceBefore: "0.00", balanceAfter: "1.23" }).label, "Bank transfer release");
});

test("wallet summary and statement reject malformed financial data and preserve exact coins", () => {
  assert.equal(formatWalletCoins("999999999999999999.123400"), "9,99,99,99,99,99,99,99,999.1234");
  assert.equal(formatWalletCoins(null), "—");
  assert.deepEqual(mapWalletSummary({ balance: "0.00", settlementBalance: "0.00", coinsCredited: "0" }), { balance: "0.00", settlementBalance: "0.00", coinsCredited: "0" });
  assert.throws(() => mapWalletSummary({ balance: "0.00", coinsCredited: "0" }));
  assert.throws(() => mapWalletStatement({ items: [{ ...row, balanceAfter: 0 }], nextCursor: null }));
  assert.throws(() => mapWalletStatement({ items: [row], nextCursor: "4" }));
  assert.equal(mapWalletStatement({ items: [row], nextCursor: "3" }).items[0], row);
});

test("invoice links require verified transaction references", () => {
  assert.equal(movementInvoice(row), null);
  assert.match(movementInvoice({ ...row, transactionReference: "e829f027-347e-4a40-a2a8-9473f0a091c2" }), /bbps\/invoice\?orderId=/);
  assert.equal(movementInvoice({ ...row, source: "payout", transactionReference: "payout-123", payoutId: "9" }), "/user/payments/dmt/invoice?payoutId=9");
  assert.equal(movementInvoice({ ...row, source: "verification", transactionReference: "ref-123" }), null);
});

test("wallet statement and detail popup render exact amounts, labels, and safe routes", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { WalletStatementTable, WalletStatementDetails } = await server.ssrLoadModule("/src/myapp/wallet/WalletStatementPage.jsx");
    const render = (Component, props) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Component, props)));
    const table = render(WalletStatementTable, { page: { items: [row] }, onView() {} });
    assert.match(table, /−₹0\.01/);
    assert.match(table, /data-direction="out"/);
    assert.match(table, /Bill Payments \(BBPS\)/);
    assert.match(table, /View wallet entry 3/);
    assert.match(render(WalletStatementTable, { page: { items: [] }, filtered: true }), /No matching wallet entries/);
    const details = render(WalletStatementDetails, { row });
    assert.match(details, /Balance before/);
    assert.match(details, /Balance after/);
    assert.match(details, /Recorded amount/);
    assert.doesNotMatch(details, /\/invoice/);
  } finally { await server.close(); }
});
