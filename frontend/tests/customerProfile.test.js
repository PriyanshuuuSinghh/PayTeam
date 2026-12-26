import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Provider } from "react-redux";
import { createServer } from "vite";
import { accountUpdatePath, memberSince, profileAddress, profileInitials, profileKyc } from "../src/myapp/profile/profileModel.js";

test("profile formats only available customer data, including IST membership month", () => {
  assert.equal(profileInitials("Mayur Sanjeev Jawale"), "MJ");
  assert.equal(profileInitials("  Mayur  "), "M");
  assert.equal(profileInitials(null), "U");
  assert.equal(memberSince("2026-11-30T20:00:00.000Z"), "December 2026");
  assert.equal(memberSince(null), "Not available");
  assert.equal(memberSince("not a date"), "Not available");
  assert.equal(profileAddress({ address: "  A street ", city: "Vadodara", state: "Gujarat", pincode: "390001" }), "A street, Vadodara, Gujarat, 390001");
  assert.equal(profileAddress({}), "Not provided");
  assert.equal(accountUpdatePath, "/user/support?intent=account-update");
});

test("KYC presentation follows backend status and never invents completed steps", () => {
  const approved = profileKyc({ status: "approved", completedSteps: [1, 2, 3, 4, 5, 6, 7] });
  assert.equal(approved.label, "KYC approved");
  assert.equal(approved.completed, 7);
  assert.equal(approved.canContinue, false);
  assert.deepEqual(approved.rows.map(row => row[1]), ["Completed", "Completed", "Approved"]);
  assert.equal(profileKyc({ status: "approved" }).completed, null);
  assert.equal(profileKyc({ status: "approved" }).rows[0][1], "Not confirmed");
  assert.equal(profileKyc({ status: "pending", completedSteps: [1, 1, 2, 9, "bad"], steps_completed: 7 }).completed, 2);
  assert.equal(profileKyc({ status: "pending" }).canContinue, true);
  assert.equal(profileKyc({ status: "submitted" }).canContinue, false);
  assert.equal(profileKyc({ status: "under_review" }).label, "Under review");
  assert.equal(profileKyc({ status: "rejected" }).canContinue, true);
  assert.equal(profileKyc(null).label, "KYC not started");
  assert.equal(profileKyc({ status: "unknown", steps_completed: 9 }).completed, null);
  assert.equal(profileKyc({ status: "constructor" }).label, "KYC status unavailable");
});

test("customer profile, identity modal and account-update ticket render the approved flow", async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" });
  try {
    const { default: Profile, ProfileKycDetails } = await server.ssrLoadModule("/src/myapp/profile/CustomerProfileView.jsx");
    const { TicketCreate, CustomerSupportPage } = await server.ssrLoadModule("/src/myapp/admin/operations/SupportPage.jsx");
    const { default: UserSettings } = await server.ssrLoadModule("/src/pages/user/UserSettings.jsx");
    const { store } = await server.ssrLoadModule("/src/store/index.js");
    const profile = {
      id: "34", name: "Mayur Sanjeev Jawale", mobile: "+919800000021", email: "mayur@example.com",
      city: "Vadodara", state: "Gujarat", status: "active", created_at: "2026-12-15T00:00:00Z",
      shopname: "Private shop name",
      kyc: { status: "approved", completedSteps: [1, 2, 3, 4, 5, 6, 7] },
    };
    const noop = () => {};
    const render = (Component, props) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Component, props)));
    const html = render(Profile, { resource: { data: profile, refresh: noop } });
    for (const expected of ["Mayur Sanjeev Jawale", "Customer ID #34", "December 2026", "KYC approved", "Personal information", "Manage account", "Account settings", "Update account details", "Copy customer ID", "Refresh profile", "customer-wallet-ribbon.webp"]) {
      assert.ok(html.includes(expected), expected);
    }
    assert.doesNotMatch(html, /pt-profile-photo-image/);
    const photo = render(Profile, {
      resource: { data: profile, refresh: noop },
      selfieResource: { data: { documentUrl: "https://example.test/private-selfie" }, refresh: noop },
    });
    assert.match(photo, /src="https:\/\/example.test\/private-selfie"/);
    assert.match(photo, /class="pt-profile-photo-image"/);
    assert.match(photo, /referrerPolicy="no-referrer"/i);
    assert.match(photo, /class="pt-profile-avatar"[^>]*>MJ/);
    assert.match(html, /href="\/user\/settings"/);
    assert.match(html, /href="\/user\/support\?intent=account-update"/);
    assert.doesNotMatch(html, /Business information|Private shop name|Current password|<textarea/);
    assert.match(render(Profile, { resource: { loading: true, refresh: noop } }), /Loading profile/);
    const failure = render(Profile, { resource: { data: profile, error: new Error("forbidden"), refresh: noop } });
    assert.match(failure, /Try again/);
    assert.doesNotMatch(failure, /Mayur Sanjeev Jawale/);
    const modal = render(ProfileKycDetails, { kyc: profile.kyc, close: noop });
    assert.match(modal, /Identity verification/);
    assert.match(modal, /7 of 7 steps completed/);
    assert.match(modal, /<progress[^>]*max="7"[^>]*value="7"/);
    assert.match(modal, /Application review/);
    assert.doesNotMatch(modal, /Continue KYC|href="\/kyc"|gw-drawer/);
    assert.match(render(ProfileKycDetails, { kyc: null, close: noop }), /Start KYC/);

    const update = render(TicketCreate, { admin: false, accountUpdate: true, close: noop, done: noop });
    assert.match(update, /<option value="ACCOUNT" selected="">Account<\/option>/);
    assert.match(update, /value="Update account details"/);
    assert.match(update, /Describe which account details you want to update/);
    assert.match(update, /Send message/);
    assert.doesNotMatch(update, /Your transaction reference|Find customer/);
    const regular = render(TicketCreate, { admin: false, close: noop, done: noop });
    assert.match(regular, /Your transaction reference/);
    assert.doesNotMatch(regular, /value="Update account details"/);
    const admin = render(TicketCreate, { admin: true, accountUpdate: true, close: noop, done: noop });
    assert.match(admin, /Find customer/);
    assert.doesNotMatch(admin, /value="Update account details"/);
    const renderRoute = (Component, path) => renderToStaticMarkup(
      createElement(Provider, { store }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(Component))),
    );
    const route = renderRoute(CustomerSupportPage, accountUpdatePath);
    assert.match(route, /New support ticket/);
    assert.match(route, /value="Update account details"/);
    assert.doesNotMatch(renderRoute(CustomerSupportPage, "/user/support"), /value="Update account details"/);
    const settings = renderRoute(UserSettings, "/user/settings");
    assert.match(settings, /Change password/);
    assert.match(settings, /Password recovery/);
    assert.match(settings, /href="\/user\/profile"/);
    assert.doesNotMatch(settings, /type="password"/);
  } finally {
    await server.close();
  }
});
