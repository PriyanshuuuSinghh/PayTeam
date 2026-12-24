import test from "node:test";
import assert from "node:assert/strict";
import {
  selectSupportTab,
  supportTab,
  supportTabCount,
  supportFilterCount,
  supportFilters,
  supportLabel,
  customerConversationState,
} from "../src/myapp/admin/operations/supportModel.js";

test("support inbox tabs preserve filters and today uses the resolution day instead of ticket creation range", () => {
  const filters = {
    ...supportFilters(),
    from: "2026-12-01",
    to: "2026-12-10",
    category: "PAYMENT",
    priority: "HIGH",
    search: "customer",
    page: "4",
  };
  const today = selectSupportTab(filters, "today");
  assert.deepEqual(today, {
    ...filters,
    from: "",
    to: "",
    status: "RESOLVED",
    resolvedToday: "1",
    page: "1",
  });
  assert.equal(supportTab(today), "today");
  assert.deepEqual(selectSupportTab(today, "today"), today);
  assert.equal(selectSupportTab(today, "RESOLVED").resolvedToday, "0");
  assert.equal(selectSupportTab(filters, "OPEN").from, filters.from);
  assert.equal(selectSupportTab(filters, "all").status, "all");
  assert.equal(supportFilters().from, "");
  assert.equal(supportLabel("RESOLVED"), "Resolved");
  assert.equal(supportFilterCount(filters), 3);
  assert.equal(supportFilterCount(today), 2);
  assert.equal(supportFilterCount(supportFilters()), 0);
});

test("inbox counts use all matching statuses rather than the selected status or current page", () => {
  const data = {
    summary: { OPEN: 7, RESOLVED: 4, IN_PROGRESS: 3 },
    resolvedToday: 2,
    total: 7,
  };
  assert.equal(supportTabCount(data, "all"), 14);
  assert.equal(supportTabCount(data, "RESOLVED"), 4);
  assert.equal(supportTabCount(data, "WAITING_CUSTOMER"), 0);
  assert.equal(supportTabCount(data, "today"), 2);
  assert.equal(supportTabCount(null, "all"), null);
});

test("customer conversation follows the latest public message and allows optional details", () => {
  const customer = { authorRole: "CUSTOMER", visibility: "PUBLIC" };
  const admin = { authorRole: "ADMIN", visibility: "PUBLIC" };
  const internal = { authorRole: "ADMIN", visibility: "INTERNAL" };
  const record = (status, messages) => ({ status, messages });
  const opened = record("OPEN", [customer]);
  assert.equal(customerConversationState(opened), "waiting");
  assert.equal(customerConversationState(opened, true), "details");
  assert.equal(
    customerConversationState(record("IN_PROGRESS", [customer, internal])),
    "waiting",
  );
  const replied = record("WAITING_CUSTOMER", [customer, admin, internal]);
  assert.equal(customerConversationState(replied), "reply");
  assert.equal(customerConversationState(replied, true), "reply");
  const followUp = record("OPEN", [customer, admin, customer, internal]);
  assert.equal(customerConversationState(followUp), "waiting");
  assert.equal(customerConversationState(followUp, true), "details");
  assert.equal(
    customerConversationState(record("RESOLVED", [customer, admin]), true),
    "resolved",
  );
  assert.equal(customerConversationState(record("OPEN", [admin])), "reply");
});
