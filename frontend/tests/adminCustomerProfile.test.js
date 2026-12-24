import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { readFileSync } from "node:fs";

test("admin customer profile renders all six sections using existing customer data", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { ProfileTabs, ProfileTabContent } = await server.ssrLoadModule(
      "/src/myapp/admin/components/AdminCustomerProfile.jsx",
    );
    const profile = {
      id: 33,
      name: "Sample Customer",
      mobile: "+919800000021",
      email: "sample@example.com",
      city: "Anand",
      state: "Gujarat",
      created_at: "2026-12-16T05:00:00Z",
      status: "active",
      kyc: { status: "approved", steps_completed: 7, case_id: "case-33" },
      wallet: {
        main_wallet: "1234.56",
        pg_wallet: "10.01",
        settlement_wallet: "20.00",
      },
    };
    const noop = () => {};
    const props = {
      profile,
      mainBalance: profile.wallet.main_wallet,
      kycStatus: "approved",
      schemeQuery: {
        data: {
          effectiveScheme: { name: "Standard", status: 1 },
          source: "default",
        },
      },
      kycDetailsQuery: {
        data: {
          media: [
            {
              asset_type: "selfie",
              id: "asset",
              status: "uploaded",
              mime_type: "image/jpeg",
            },
          ],
          verifications: [
            {
              verification_type: "aadhaar",
              status: "verified",
              masked_identifier: "••••1234",
            },
          ],
          bankAccount: {
            bank_name: "Example Bank",
            account_number_last4: "1234",
            verification_status: "verified",
          },
        },
      },
      profileQuery: { refresh: noop },
      onViewWallet: noop,
      onManageScheme: noop,
      onTogglePassword: noop,
      changeAccountStatus: noop,
      openKycDocument: noop,
    };
    const render = (Component, overrides) =>
      renderToStaticMarkup(
        createElement(MemoryRouter, null, createElement(Component, overrides)),
      );
    const cases = {
      overview: [
        "Contact &amp; personal details",
        "Sample Customer",
        "sample@example.com",
        "View wallet",
        "₹1,234.56",
        "Account details",
        "Account status",
        "KYC verification",
        'data-tone="success">Active</span>',
        "lucide-user-round-check",
        'data-tone="success">Approved</span>',
      ],
      scheme: ["Standard", "Default scheme", "Assign Scheme", "Manage"],
      kyc: ["KYC documents", "View securely", "••••1234", "Example Bank"],
      security: ["Password reset", "Deactivate account"],
      wallet: [
        "Main wallet balance",
        "₹1,234.56",
        "₹10.01",
        "₹20.00",
        "Refresh balances",
      ],
      activity: [
        "Last recorded sign-in",
        "Not available",
        "Activity history unavailable",
      ],
    };
    for (const [activeTab, expected] of Object.entries(cases)) {
      const tabs = render(ProfileTabs, { activeTab, onSelect: noop });
      // The workspace styles every nav as a sidebar grid. A tablist must
      // not use that element, or its horizontal layout will be overridden.
      assert.match(
        tabs,
        /^<div[^>]*role="tablist"[^>]*aria-orientation="horizontal"/,
      );
      assert.equal((tabs.match(/role="tab"/g) || []).length, 6);
      assert.equal(
        (tabs.match(/class="pt-admin-profile-tab-pill"/g) || []).length,
        1,
      );
      assert.match(
        tabs,
        new RegExp(
          `id="profile-tab-${activeTab}"[^>]*aria-selected="true"[^>]*><span[^>]*class="pt-admin-profile-tab-pill"`,
        ),
      );
      assert.equal((tabs.match(/aria-selected="true"/g) || []).length, 1);
      assert.match(
        tabs,
        new RegExp(`id="profile-tab-${activeTab}" aria-selected="true"`),
      );
      const html = render(ProfileTabContent, { ...props, activeTab });
      assert.match(html, new RegExp(`id="profile-panel-${activeTab}"`));
      for (const item of expected)
        assert.ok(html.includes(item), `${activeTab}: ${item}`);
      if (["overview", "wallet"].includes(activeTab))
        assert.match(html, /customer-wallet-ribbon.webp/);
    }
    const restricted = render(ProfileTabContent, {
      ...props,
      activeTab: "overview",
      profile: { ...profile, status: "blocked" },
      kycStatus: "under_review",
    });
    assert.match(restricted, /lucide-user-round-x/);
    assert.doesNotMatch(restricted, /lucide-user-round-check/);
    assert.match(restricted, /data-tone="error">Blocked<\/span>/);
    assert.match(restricted, /data-tone="pending">Under Review<\/span>/);
    assert.doesNotMatch(restricted, /data-tone="success"/);
    const unknown = render(ProfileTabContent, {
      ...props,
      activeTab: "overview",
      profile: { ...profile, status: null, kyc: null },
      kycStatus: undefined,
    });
    assert.doesNotMatch(unknown, /lucide-user-round-(check|x)/);
    assert.match(unknown, /data-tone="neutral">Not available<\/span>/i);
    assert.match(unknown, /data-tone="neutral">Not Started<\/span>/);
    const empty = render(ProfileTabContent, {
      ...props,
      activeTab: "wallet",
      profile: {},
      mainBalance: null,
    });
    assert.equal((empty.match(/Unavailable/g) || []).length, 3);
    assert.doesNotMatch(empty, /₹0\.00/);
    const load = render(ProfileTabContent, {
      ...props,
      activeTab: "scheme",
      schemeQuery: { loading: true },
    });
    assert.match(load, /Loading scheme information/);
    const error = render(ProfileTabContent, {
      ...props,
      activeTab: "kyc",
      kycDetailsQuery: { failed: true },
    });
    assert.match(error, /KYC document details are currently unavailable/);
    assert.doesNotMatch(error, /View securely/);
    const blocked = render(ProfileTabContent, {
      ...props,
      activeTab: "security",
      profile: { ...profile, status: "blocked" },
    });
    assert.match(blocked, /disabled="">Account blocked/);
    const pending = render(ProfileTabContent, {
      ...props,
      activeTab: "wallet",
      profileQuery: { fetching: true },
    });
    assert.match(pending, /disabled="">.*Refreshing…/s);
  } finally {
    await server.close();
  }
});

test("profile UI keeps responsive and reduced-motion styles scoped to the route", () => {
  const css = readFileSync(
    new URL(
      "../src/myapp/admin/components/adminCustomerProfile.css",
      import.meta.url,
    ),
    "utf8",
  );
  const jsx = readFileSync(
    new URL(
      "../src/myapp/admin/components/AdminCustomerProfile.jsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    css,
    /\.pt-admin-profile-tabs\s*\{[^}]*display:\s*flex;[^}]*flex-flow:\s*row nowrap;[^}]*min-width:\s*0;[^}]*overflow-x:\s*auto;/,
  );
  assert.match(
    css,
    /\.pt-admin-profile-tabs\s*\{[^}]*border-radius:[^}]*background:/,
  );
  assert.match(
    css,
    /\.pt-admin-profile-tab-pill\s*\{[^}]*pointer-events:\s*none/,
  );
  assert.doesNotMatch(
    css,
    /\.pt-admin-profile-tabs > button\[role="tab"\]::after/,
  );
  assert.match(jsx, /layoutScroll/);
  assert.match(jsx, /layoutId=\{[^}]*reducedMotion\s*\?/s);
  assert.match(jsx, /useReducedMotion\(\)/);
  assert.match(jsx, /duration: reducedMotion \? 0 : 0\.325/);
  assert.match(css, /@container admin-profile/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /data-moving="true"/);
  assert.match(jsx, /statusPending\.current/);
  assert.match(jsx, /editPending\.current/);
  assert.match(jsx, /setBackendUserStatus\(userId, status\)/);
  assert.match(jsx, /updateBackendUser\(userId, fields\)/);
  assert.match(jsx, /getAdminKycDocument\(/);
  assert.match(jsx, /schemeQuery\.refresh\(\)/);
  assert.match(jsx, /setActiveTab\("wallet"\)/);
});
