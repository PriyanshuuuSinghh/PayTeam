import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { errorHandler } from "../../middlewares/error.middleware.js";
import { createNixasoftCallbackRouter } from "./nixasoftCallback.routes.js";

const event = {
  status: "SUCCESS",
  requestId: "request-12345678",
  orderId: "provider-order-1",
  amount: "108.00",
};

function repository() {
  const events = [];
  const settlements = [];
  return {
    events,
    settlements,
    async findAddMoneyCallbackContext(requestId) {
      return {
        id: "7",
        request_id: requestId,
        gateway_code: "SILVER_PG_5",
        provider_order_id: event.orderId,
        payable_amount_paise: "10800",
        status: "PENDING",
        callbackAuthConfirmed: true,
      };
    },
    async recordAddMoneyCallbackEvent(input) { events.push(input); return { duplicate: false }; },
    async processAddMoneyCallbackAtomically(input) { settlements.push(input); return { duplicate: false, status: "SUCCESS", settled: true, credited: true }; },
  };
}

async function withRouter({ env, repo }, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/webhooks/nixasoft", createNixasoftCallbackRouter({ repository: repo, env }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ base });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("webhook route ignores forwarded headers and rejects a spoofed source IP before settlement", async () => {
  const repo = repository();
  await withRouter({
    repo,
    env: {
      APP_ENV: "test",
      NIXASOFT_CALLBACK_PROFILE: "sandbox",
      NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX: "8.8.8.8",
    },
  }, async ({ base }) => {
    const response = await fetch(`${base}/api/webhooks/nixasoft/payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "8.8.8.8",
        "X-Real-IP": "8.8.8.8",
        Forwarded: "for=8.8.8.8",
      },
      body: JSON.stringify(event),
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "PAYMENT_CALLBACK_AUTH_UNAVAILABLE");
  });
  assert.equal(repo.settlements.length, 0);
  assert.equal(repo.events.length, 1);
  assert.equal(repo.events[0].processingStatus, "REJECTED_AUTH");
});

test("webhook route fails closed when callback IP configuration is absent", async () => {
  const repo = repository();
  await withRouter({ repo, env: { APP_ENV: "test" } }, async ({ base }) => {
    const response = await fetch(`${base}/api/webhooks/nixasoft/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "PAYMENT_CALLBACK_AUTH_UNAVAILABLE");
  });
  assert.equal(repo.settlements.length, 0);
  assert.equal(repo.events[0].processingStatus, "REJECTED_AUTH");
});

test("webhook route keeps an explicitly supplied authenticator authoritative", async () => {
  const repo = repository();
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/webhooks/nixasoft", createNixasoftCallbackRouter({
    repository: repo,
    env: { APP_ENV: "test" },
    authenticateCallback: async (context) => { calls.push(context); return true; },
  }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/nixasoft/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "8.8.8.8" },
      body: JSON.stringify(event),
    });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).data.settled, true);
    assert.equal(calls.length, 1);
    assert.notEqual(calls[0].peerIp, "8.8.8.8");
    assert.equal(calls[0].headers, undefined);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
