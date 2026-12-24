import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { readFileSync } from "node:fs";
import { customerLinks } from "../src/menu-items/customer.js";
import { createServiceAvailabilityReader } from "../src/myapp/services/serviceAvailabilityReader.js";
import { buildWorkspaceSearchItems } from "../src/layout/workspace/workspaceSearch.js";
import { eligiblePaymentServices, customerServiceCatalog, isCatalogServiceAvailable } from "../src/myapp/services/customerServiceCatalog.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("service eligibility fails closed and keeps nonpayment shortcuts outside wallet payment actions", () => {
  assert.deepEqual(eligiblePaymentServices({ addMoney: true, payout: "true", bbps: false }, true).map(x => x.key), ["addMoney"]);
  assert.deepEqual(eligiblePaymentServices({ addMoney: true }, false), []);
  assert.deepEqual(eligiblePaymentServices(null, true), []);
  const wallet = customerServiceCatalog.find(({ key }) => key === "Wallet");
  assert.equal(isCatalogServiceAvailable(wallet, {}, true), true);
  assert.equal(isCatalogServiceAvailable(wallet, {}, false), false);
  const recharge = customerServiceCatalog.find(({ key }) => key === "Mobile recharge");
  assert.equal(isCatalogServiceAvailable(recharge, { "Mobile recharge": true }, true), false);
});

test("directory renders full catalogue with guarded payment links and both wallet views share the card", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { CustomerServicesContent } = await server.ssrLoadModule("/src/myapp/services/CustomerServicesPage.jsx");
    const { default: Card } = await server.ssrLoadModule("/src/myapp/wallet/CustomerWalletCard.jsx");
    const render = (Component, props, path = "/user/services") => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Component, props)));
    const directory = render(CustomerServicesContent, { approved: true, available: { addMoney: true, payout: true, bbps: false } });
    assert.equal((directory.match(/data-service-state=/g) || []).length, customerServiceCatalog.length);
    assert.match(directory, /id="service-BBPS"[^>]*data-service-state="unavailable"/);
    assert.match(directory, /id="service-Mobile recharge"[^>]*data-service-state="unavailable"/);
    assert.doesNotMatch(directory, /href="\/user\/payments\/bbps"/);
    assert.match(directory, /href="\/user\/payments\/add-money"/);
    assert.doesNotMatch(directory, /href="\/user\/payments\/dmt"/);
    const payout = render(CustomerServicesContent, { approved: true, available: { addMoney: true, payout: true, bbps: false } }, "/user/services#service-Payout");
    assert.match(payout, /href="\/user\/payments\/dmt"/);
    const wallet = render(CustomerServicesContent, { approved: true, available: {} }, "/user/services#service-Wallet");
    assert.match(wallet, /href="\/user\/wallet"/);
    const blocked = render(CustomerServicesContent, { approved: false, available: { addMoney: true, payout: true, bbps: true } });
    assert.doesNotMatch(blocked, /href="\/user\/(?:payments\/|wallet")/);
    // Simulate a slow availability request and a balance response arriving
    // first. The same two controls must already exist without navigation URLs.
    let resolveAvailability, calls = 0;
    const response = new Promise(resolve => { resolveAvailability = resolve; });
    const reader = createServiceAvailabilityReader({ load: () => { calls++; return response; }, isCurrent: () => true });
    const prefetch = reader.refresh();
    const unsubscribe = reader.subscribe(() => {});
    const renderWallet = balance => render(Card, { balance, settlementBalance: balance == null ? null : "0.00", approved: true, available: reader.getSnapshot().flags });
    for (const markup of [renderWallet(null), renderWallet("77.00")]) {
      assert.equal((markup.match(/class="ptg-wallet-action-slot"/g) || []).length, 2);
      for (const action of ["addMoney", "payout"]) {
        assert.match(markup, new RegExp('<button[^>]*disabled=""[^>]*class="ptg-add-money ptg-wallet-action-' + action + '"'));
      }
      assert.doesNotMatch(markup, /href="\/user\/payments\//);
    }
    await Promise.resolve();
    assert.equal(calls, 1);
    resolveAvailability({ addMoney: true, payout: true, bbps: false });
    await prefetch;
    const ready = renderWallet("77.00");
    assert.equal((ready.match(/class="ptg-wallet-action-slot"/g) || []).length, 2);
    assert.match(ready, /href="\/user\/payments\/add-money"/);
    assert.match(ready, /href="\/user\/payments\/dmt"/);
    assert.doesNotMatch(ready, /<button[^>]*class="ptg-add-money/);
    unsubscribe();
    const restricted = render(Card, { approved: true, available: { addMoney: false, payout: false } });
    assert.doesNotMatch(restricted, /ptg-wallet-actions|href="\/user\/payments\//);
    const unknownKyc = render(Card, { approved: false, available: {} });
    assert.doesNotMatch(unknownKyc, /ptg-wallet-actions|href="\/user\/payments\//);
    const malformed = render(Card, { approved: true, available: { addMoney: "true", payout: false } });
    assert.doesNotMatch(malformed, /ptg-wallet-actions|href="\/user\/payments\//);
    const card = render(Card, { balance: "77.00", settlementBalance: "0.00", approved: true, available: { addMoney: true } });
    assert.match(card, /customer-wallet-ribbon\.webp/);
    assert.match(card, /aria-label="₹77\.00"/);
    assert.match(card, /aria-label="₹0\.00"/);
    assert.match(card, /href="\/user\/payments\/add-money"/);
    assert.doesNotMatch(card, /href="\/user\/payments\/dmt"/);
    const denied = render(Card, { balance: "77.00", settlementBalance: "0.00", approved: false, available: { addMoney: true, payout: true } });
    assert.doesNotMatch(denied, /₹77\.00|₹0\.00|href="\/user\/payments\//);
    for (const page of ["../src/pages/user/UserDashboard.jsx", "../src/myapp/wallet/WalletStatementPage.jsx"]) {
      assert.match(read(page), /import CustomerWalletCard from /);
      assert.match(read(page), /<CustomerWalletCard\b/);
    }
    assert.match(read("../src/routes/AppRoutes.jsx"), /path="\/user\/services"[\s\S]*?<CustomerServicesPage \/>/);
  } finally {
    await server.close();
  }
});

test("Services appears once in navigation and search, including for KYC-pending customers", async () => {
  assert.deepEqual(customerLinks.filter(({ to }) => to === "/user/services").map(({ label }) => label), ["Services"]);
  for (const approved of [true, false]) {
    const items = buildWorkspaceSearchItems({ admin: false, customerKycApproved: approved, available: { bbps: false } });
    assert.deepEqual(items.filter(({ to }) => to === "/user/services").map(({ label }) => label), ["All Services"]);
  }
  assert.ok(!buildWorkspaceSearchItems({ admin: true }).some(({ to }) => to === "/user/services"));
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { default: Navigation } = await server.ssrLoadModule("/src/layout/workspace/WorkspaceNavigation.jsx");
    for (const drawer of [false, true]) {
      for (const path of ["/user/services", "/user/services#service-DTH"]) {
        const markup = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Navigation, { admin: false, drawer, customerKycApproved: true })));
        assert.match(markup, /title="Services" aria-label="Services" aria-current="page" href="\/user\/services"/);
      }
    }
  } finally {
    await server.close();
  }
});
