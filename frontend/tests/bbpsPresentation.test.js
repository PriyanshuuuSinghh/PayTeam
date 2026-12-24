import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { bbpsInvoiceDocument } from "../src/myapp/services/bbps/bbpsPaymentView.js";

test("BBPS presentation masks account details, preserves exact quotes, and displays safe contextual notices and invoice outcomes", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { BbpsAccountSummary, BbpsBillDetails, BbpsQuoteDetails, BbpsNotice, BbpsReceiptBanner, formatBbpsCoins, formatBbpsBillDate } =
      await server.ssrLoadModule("/src/myapp/services/bbps/BbpsPresentation.jsx");
    const { ReceiptDocument } = await server.ssrLoadModule("/src/myapp/services/add-money/PaymentInvoice.jsx");
    const render = (Component, props) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Component, props)));
    const account = render(BbpsAccountSummary, { mobile: "9999991234", card: "0042", disabled: true });
    assert.match(account, /••••••1234/);
    assert.match(account, /•••• 0042/);
    assert.doesNotMatch(account, /9999991234/);
    assert.match(account, /disabled=""/);
    const bill = render(BbpsBillDetails, { bill: { billAmount: "41683.89", minimumDue: "2595.71", billDate: "2026-12-22", billDueDate: "2027-01-11", customerName: "Sample customer" } });
    assert.match(bill, /41,683\.89/);
    assert.match(bill, /2,595\.71/);
    assert.match(bill, /11 Jan 2027/);
    assert.equal(formatBbpsBillDate("2027-02-30"), "2027-02-30");
    for (const [value, expected] of [["1500", "1,500"], ["1500.000000", "1,500"], ["12.340000", "12.34"], ["0.000000", "0"], ["100000000000000001.0001", "1,00,00,00,00,00,00,00,001.0001"]]) {
      assert.equal(formatBbpsCoins(value), expected);
    }
    assert.equal(formatBbpsCoins(undefined), "Not confirmed");
    const quote = { billAmount: "1500.00", serviceCharge: "75.00", customerPayable: "1575.00", coinsEarned: "1500.000000" };
    const pricing = render(BbpsQuoteDetails, { quote });
    for (const text of ["1,500.00", "75.00", "1,575.00", "Coins on successful payment", "1,500"]) assert.ok(pricing.includes(text), text);
    const shortage = render(BbpsNotice, { notice: { code: "BBPS_INSUFFICIENT_WALLET", message: "Insufficient available main wallet balance." } });
    assert.match(shortage, /role="alert"/);
    assert.match(shortage, /Insufficient wallet balance/);
    assert.match(shortage, /href="\/user\/payments\/add-money"/);
    const uncertain = render(BbpsNotice, { notice: { code: "PAYMENT_OUTCOME_UNKNOWN", message: "Do not submit another payment for this bill." } });
    assert.match(uncertain, /data-tone="warning"/);
    assert.match(uncertain, /href="\/user\/reports\/bbps"/);
    assert.doesNotMatch(uncertain, /add-money/);
    const expiry = render(BbpsNotice, { notice: { code: "BBPS_ENQUIRY_EXPIRED", message: "Fetch the bill again." } });
    assert.match(expiry, /data-tone="warning"/);
    for (const [status, headline] of [["SUCCESS", "Payment successful"], ["PENDING", "Confirmation pending"], ["FAILED", "Payment failed"], ["REFUNDED", "Refunded"]]) {
      const doc = bbpsInvoiceDocument({ ...quote, orderId: "12345678-1234-4123-8123-123456789abc", status, coinsCredited: status === "SUCCESS" ? "1500.000000" : "0.000000", createdAt: "2026-12-24T00:00:00Z" });
      const banner = createElement(BbpsReceiptBanner, { doc });
      const html = render(ReceiptDocument, { doc, outcomeBanner: banner });
      assert.ok(html.includes(headline));
      assert.match(html, /12345678-1234-4123-8123-123456789abc/);
      if (status !== "SUCCESS") {
        assert.ok(html.includes(doc.notice));
        assert.equal(html.includes("Payment successful"), false);
        assert.match(html, /not proof of a successful bill payment/);
        // Ordinary shared receipt still renders the original notice.
        assert.match(render(ReceiptDocument, { doc }), /pt-receipt-notice/);
      }
    }
  } finally {
    await server.close();
  }
});
