import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { readFileSync } from "node:fs";

const financials = {
  balance: "24580.00",
  settlementBalance: "8500.00",
  transactionCount: 999,
  monthTransactionCount: 128,
  monthSpent: "42850.00",
  savings: "1245.00",
  coinsCredited: "1234567890123456.123456",
  trend: Array.from({ length: 7 }, (_, i) => ({
    label: String(i + 1),
    amount: i * 100,
  })),
  categories: [42000, 100, 750],
  transactions: Array.from({ length: 6 }, (_, i) => ({
    id: "ADD_MONEY:" + i,
    date: "23 Dec 2026",
    service:
      i === 1 ? "Payout" : i === 2 ? "Credit card bill payment" : "Add Money",
    description: "Record-" + i,
    invoiceUrl: "/user/payments/invoice?requestId=record-" + i,
    amount: "100.00",
    status: i === 0 ? "Pending" : "Successful",
  })),
};
const props = {
  financials,
  kyc: { status: "approved" },
  available: { addMoney: true, payout: true, bbps: true },
  refresh: { updatedAt: 100000, retry() {} },
};
test("customer dashboard renders approved hierarchy, real data, and guarded service links", async (t) => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { DashboardContent } = await server.ssrLoadModule(
      "/src/pages/user/UserDashboard.jsx",
    );
    const render = (overrides = {}) =>
      renderToStaticMarkup(
        createElement(
          MemoryRouter,
          null,
          createElement(DashboardContent, { ...props, ...overrides }),
        ),
      );
    await t.test(
      "wallet, metrics, services, five transactions and charts appear in order",
      () => {
        const markup = render();
        const headings = [
          "Main Wallet",
          "Total Coins Earned",
          "Monthly Transactions",
          "Spent This Month",
          "Quick Services",
          "Recent Transactions",
          "Monthly Spending",
          "Transaction Activity",
        ];
        assert.ok(
          headings.every(
            (value, i) =>
              markup.includes(value) &&
              (!i || markup.indexOf(value) > markup.indexOf(headings[i - 1])),
          ),
        );
        assert.match(markup, /₹24,580\.00/);
        assert.match(markup, /₹8,500\.00/);
        assert.match(markup, /1,23,45,67,89,01,23,456\.123456/);
        assert.match(markup, /aria-label="128"/);
        assert.doesNotMatch(
          markup,
          /₹1,245\.00|>999<|Total Savings|Available to spend/,
        );
        assert.equal((markup.match(/class="ptg-recent-row"/g) || []).length, 5);
        assert.match(
          markup,
          /class="ptg-dashboard-top"[\s\S]*class="ptg-dashboard-body"[\s\S]*class="ptg-dashboard-primary"[\s\S]*class="ptg-dashboard-analytics"/,
        );
        assert.match(markup, /<table class="ptg-recent-table">/);
        for (const heading of ["Service", "Date", "Amount", "Status"])
          assert.ok(markup.includes(`<th scope="col">${heading}</th>`));
        assert.equal((markup.match(/class="num"/g) || []).length, 5);
        assert.match(markup, /href="\/user\/coins"/);
        assert.match(markup, /View history/);
        assert.match(markup, /<img[^>]*customer-wallet-ribbon\.webp/);
        assert.doesNotMatch(markup, /<canvas\b/);
        const artwork = readFileSync(
          new URL(
            "../public/decorations/customer-wallet-ribbon.webp",
            import.meta.url,
          ),
        );
        assert.equal(artwork.toString("ascii", 8, 12), "WEBP");
        assert.ok(artwork.length < 100_000);
        assert.match(markup, /BBPS<\/span><strong>₹750\.00/);
        assert.match(markup, /Verification fees<\/span><strong>₹100\.00/);
        assert.equal(
          (markup.match(/class="ptg-activity-bar"/g) || []).length,
          7,
        );
        assert.match(
          markup,
          /aria-label="View Bank Transfer transaction Record-1"/,
        );
        assert.match(
          markup,
          /aria-label="View Credit Card Bill transaction Record-2"/,
        );
        assert.match(markup, /requestId=record-4/);
        assert.doesNotMatch(markup, /requestId=record-5/);
        assert.match(markup, /href="\/user\/reports"/);
        assert.doesNotMatch(markup, /href="\/user\/(?:payments\/)?transactions"/);
        for (const path of ["add-money", "dmt", "bbps"])
          assert.ok(markup.includes('href="/user/payments/' + path + '"'));
      },
    );
    await t.test(
      "Quick Services always shows eight catalogue tiles and enables only backend-eligible routes",
      () => {
        const markup = render({
          available: { addMoney: false, payout: false, bbps: true },
        });
        assert.doesNotMatch(markup, /href="\/user\/payments\/(add-money|dmt)"/);
        assert.match(markup, /href="\/user\/payments\/bbps"/);
        assert.match(markup, /href="\/user\/services"/);
        assert.match(markup, /View All Services/);
        assert.doesNotMatch(markup, /ptg-wallet-actions|id="service-(Wallet|FASTag)"/);
        assert.equal((markup.match(/data-service-state="unavailable"/g) || []).length, 7);
        assert.equal((markup.match(/data-service-state="available"/g) || []).length, 1);
        assert.match(markup, /id="service-Add Money" aria-disabled="true"/);
        assert.match(markup, /id="service-Mobile recharge" aria-disabled="true"/);
        const unavailableBbps = render({
          available: { addMoney: true, payout: true, bbps: false },
        });
        assert.match(unavailableBbps, /data-service-state="available" id="service-Add Money" href="\/user\/payments\/add-money"/);
        assert.match(unavailableBbps, /data-service-state="available" id="service-Payout" href="\/user\/payments\/dmt"/);
        assert.match(unavailableBbps, /id="service-BBPS" aria-disabled="true"/);
        assert.doesNotMatch(unavailableBbps, /href="\/user\/payments\/bbps"/);
        assert.equal((unavailableBbps.match(/data-service-state="unavailable"/g) || []).length, 6);
        assert.equal((unavailableBbps.match(/data-service-state="available"/g) || []).length, 2);
        // The classic icon palette follows the existing service order, regardless of availability.
        assert.deepEqual(
          Array.from(unavailableBbps.matchAll(/data-service-color="([^"]+)"/g), match => match[1]),
          ["aqua", "green", "violet", "green", "violet", "amber", "aqua", "aqua"],
        );
        const noFlags = render({ available: {} });
        assert.equal((noFlags.match(/data-service-state="unavailable"/g) || []).length, 8);
        assert.doesNotMatch(noFlags, /data-service-state="available"|href="\/user\/payments\/(?:add-money|dmt|bbps)"/);
        const all = render();
        assert.equal((all.match(/data-service-state="available"/g) || []).length, 3);
        assert.equal((all.match(/data-service-state="unavailable"/g) || []).length, 5);
      },
    );
    await t.test(
      "unapproved KYC cannot show financial snapshots or service routes",
      () => {
        for (const status of ["submitted", "rejected", "loading", "error"]) {
          const markup = render({ kyc: { status } });
          assert.doesNotMatch(
            markup,
            /24,580|8,500|Record-0|href="\/user\/payments\//,
          );
          assert.match(markup, /Balance unavailable/);
          assert.doesNotMatch(markup, /href="\/user\/coins"/);
          assert.equal((markup.match(/data-service-state="unavailable"/g) || []).length, 8);
        }
      },
    );
    await t.test("initial skeletons do not display fictional balances or unavailable errors", () => {
      const markup = render({
        financials: undefined,
        available: {},
        balancesLoading: true,
        analyticsLoading: true,
        servicesLoading: true,
        refresh: { loading: true },
      });
      assert.match(markup, /ptg-skeleton-value/);
      assert.match(markup, /ptg-skeleton-ring/);
      assert.match(markup, /ptg-skeleton-plot/);
      assert.doesNotMatch(markup, /Balance unavailable|Transaction history unavailable|₹0\.00|Welcome back/);
      assert.doesNotMatch(markup, /href="\/user\/payments\//);
    });
    await t.test(
      "zero and unavailable differ; refreshed failures stay visible",
      () => {
        const zero = render({
          financials: {
            ...financials,
            balance: "0.00",
            monthSpent: "0.00",
            monthTransactionCount: 0,
            coinsCredited: "0.000000",
            categories: [0, 0, 0],
            transactions: [],
          },
        });
        assert.match(zero, /aria-label="₹0\.00"/);
        assert.match(zero, /aria-label="0"/);
        assert.match(zero, /No transactions yet/);
        assert.match(zero, /aria-label="Monthly spending ₹0\.00"/);
        const missing = render({
          financials: undefined,
          refresh: { failed: true, retry() {} },
        });
        assert.match(missing, /Transaction history unavailable/);
        assert.match(missing, /Dashboard data unavailable/);
        assert.doesNotMatch(missing, /₹0\.00|class="num"/);
      },
    );
  } finally {
    await server.close();
  }
});

test("customer ribbon pauses offscreen and in hidden tabs, then cleans up", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  const saved = Object.fromEntries(
    ["IntersectionObserver", "document"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  try {
    const { mountWalletArtworkMotion } = await server.ssrLoadModule(
      "/src/components/common/walletArtworkMotion.js",
    );
    let intersection,
      visibility,
      disconnected = false;
    const element = { dataset: {}, parentElement: {} };
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      value: class {
        constructor(callback) {
          intersection = callback;
        }
        observe(target) {
          assert.equal(target, element.parentElement);
        }
        disconnect() {
          disconnected = true;
        }
      },
    });
    const doc = {
      hidden: false,
      addEventListener(event, callback) {
        assert.equal(event, "visibilitychange");
        visibility = callback;
      },
      removeEventListener(event, callback) {
        assert.equal(event, "visibilitychange");
        assert.equal(callback, visibility);
        visibility = undefined;
      },
    };
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: doc,
    });
    const dispose = mountWalletArtworkMotion(element);
    assert.equal(element.dataset.moving, "false");
    intersection([{ isIntersecting: true }]);
    assert.equal(element.dataset.moving, "true");
    doc.hidden = true;
    visibility();
    assert.equal(element.dataset.moving, "false");
    doc.hidden = false;
    visibility();
    assert.equal(element.dataset.moving, "true");
    intersection([{ isIntersecting: false }]);
    assert.equal(element.dataset.moving, "false");
    dispose();
    assert.equal(disconnected, true);
    assert.equal(visibility, undefined);
    assert.equal(element.dataset.moving, undefined);
    intersection([{ isIntersecting: true }]);
    assert.equal(element.dataset.moving, undefined);
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    await server.close();
  }
});
