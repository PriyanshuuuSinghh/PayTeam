import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const createdAt = "2026-12-23 12:51:00";
const customer = {
  id: "1",
  authorRole: "CUSTOMER",
  visibility: "PUBLIC",
  body: "Payment not credited",
  createdAt,
};
const reply = {
  id: "2",
  authorRole: "ADMIN",
  visibility: "PUBLIC",
  body: "Please confirm the amount",
  createdAt,
};
const internal = {
  id: "3",
  authorRole: "ADMIN",
  visibility: "INTERNAL",
  body: "Private note",
  createdAt,
};
const record = {
  id: "1042",
  revision: 1,
  customerId: "34",
  subject: "Wallet payment",
  category: "PAYMENT",
  status: "OPEN",
  priority: "NORMAL",
  createdAt,
  messages: [customer],
  history: [],
};

test("customer ticket creation and conversation have distinct send, wait, reply and resolved presentations; admin remains unchanged", async () => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false },
    appType: "custom",
  });
  try {
    const { TicketCreate, TicketConversation } = await server.ssrLoadModule(
      "/src/myapp/admin/operations/SupportPage.jsx",
    );
    const noop = () => {};
    const render = (Component, props) =>
      renderToStaticMarkup(
        createElement(MemoryRouter, null, createElement(Component, props)),
      );
    const create = (admin) =>
      render(TicketCreate, { admin, close: noop, done: noop });
    assert.match(create(false), /type="submit"[^>]*>Send message<\/button>/);
    assert.doesNotMatch(
      create(false),
      /Send reply|Submit ticket|Find customer/,
    );
    assert.match(create(true), /Submit ticket/);
    assert.match(create(true), /Find customer/);

    const view = (overrides = {}, props = {}) =>
      render(TicketConversation, {
        record: { ...record, ...overrides },
        admin: false,
        mutation: { busy: false, error: "", run: noop, clear: noop },
        done: noop,
        close: noop,
        ...props,
      });
    const submitted = view({}, { showConfirmation: true });
    assert.match(submitted, /Ticket submitted successfully/);
    assert.match(submitted, /Awaiting response from PayTeam support/);
    assert.match(submitted, /<strong>You<\/strong>/);
    assert.match(submitted, /Add more details/);
    assert.match(submitted, />Close<\/button>/);
    assert.doesNotMatch(
      submitted,
      /<textarea|Send reply|Send message|<strong>Customer<\/strong>/,
    );
    const reopened = view({ messages: [customer, internal] });
    assert.doesNotMatch(
      reopened,
      /Ticket submitted successfully|Private note|<textarea|Send reply/,
    );
    assert.match(reopened, /Awaiting response from PayTeam support/);

    const answered = view({
      status: "WAITING_CUSTOMER",
      messages: [customer, reply, internal],
    });
    assert.match(answered, /PayTeam support/);
    assert.match(answered, /Please confirm the amount/);
    assert.match(answered, /<textarea/);
    assert.match(answered, /<button[^>]*disabled=""[^>]*>Send reply<\/button>/);
    assert.doesNotMatch(
      answered,
      /Awaiting response|Add more details|Private note|Send message/,
    );

    const afterReply = view({
      messages: [customer, reply, { ...customer, id: "4", body: "123 rupees" }],
    });
    assert.match(afterReply, /123 rupees/);
    assert.match(afterReply, /Awaiting response/);
    assert.doesNotMatch(afterReply, /<textarea|Send reply/);
    const resolved = view({ status: "RESOLVED", messages: [customer, reply] });
    assert.doesNotMatch(
      resolved,
      /<textarea|Send reply|Add more details|Awaiting response/,
    );
    assert.match(resolved, /Please confirm the amount/);

    const admin = view({ messages: [customer, internal] }, { admin: true });
    assert.match(admin, /<strong>Customer<\/strong>/);
    assert.match(admin, /Internal admin note/);
    assert.match(admin, /Private note/);
    assert.match(admin, /Send reply/);
    assert.match(admin, /Reply type/);
    assert.match(admin, /Ticket management/);
    assert.doesNotMatch(
      admin,
      /Awaiting response|Add more details|<strong>You<\/strong>/,
    );
    const adminResolved = view({ status: "RESOLVED" }, { admin: true });
    assert.doesNotMatch(adminResolved, /Send reply|Reply type/);
    assert.match(adminResolved, /Ticket management/);
  } finally {
    await server.close();
  }
});
