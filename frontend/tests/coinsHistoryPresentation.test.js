import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const credit = {
  id: "coin_23", entryType: "CREDIT", sourceType: "PAYIN", requestId: "payment-fixture-23",
  title: "Add Money Reward", amount: "1001.00", coins: "25.125001", balanceAfter: "125.125001",
  status: "CLAIMED", createdAt: "2026-12-24T10:30:00.000Z",
};
const reversal = {
  ...credit, id: "coin_24", sourceType: "BBPS", entryType: "DEBIT", requestId: "bbps-fixture-24",
  title: "BBPS Reward", coins: "5.000000", balanceAfter: "120.125001", status: "REVERSED",
};

test("Coins history renders confirmed rewards, reversal, receipt links and unavailable state", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { CoinsHistoryContent } = await server.ssrLoadModule("/src/myapp/coins/CoinsHistoryPage.jsx");
    const render = (result, pageNumber = 1) => renderToStaticMarkup(createElement(MemoryRouter, null,
      createElement(CoinsHistoryContent, { result, pageNumber })));
    const data = { totalCoinsBalance: "120.125001", items: [reversal, credit], nextCursor: "23" };
    const markup = render({ data });
    assert.match(markup, /aria-label="120\.125001"/);
    assert.match(markup, /href="\/user\/payments\/invoice\?requestId=payment-fixture-23"/);
    assert.match(markup, /href="\/user\/payments\/bbps\/invoice\?orderId=bbps-fixture-24"/);
    assert.match(markup, /data-status="CLAIMED">Claimed/);
    assert.match(markup, /data-status="REVERSED">Reversed/);
    assert.match(markup, /−5<\/dd>/);
    assert.match(markup, /\+25\.125001<\/dd>/);
    assert.match(markup, /Page 1 · 2 records/);
    assert.match(render({ data: { ...data, totalCoinsBalance: "0.000000", items: [], nextCursor: null } }), /No rewards yet/);
    const failed = render({ failed: true });
    assert.match(failed, /Coins history is unavailable/);
    assert.doesNotMatch(failed, /aria-label="0"|No rewards yet/);
    assert.match(render({ data, failed: true }, 2), /last confirmed Coins history/);
    assert.match(render({ loading: true, fetching: true }), /Loading rewards/);
  } finally { await server.close(); }
});
