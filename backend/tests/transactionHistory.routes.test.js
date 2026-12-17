import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import authService from "../src/modules/auth/auth.service.js";
import {
  getAuthConfig,
  JWT_AUDIENCE,
  JWT_ISSUER,
} from "../src/config/auth.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { createTransactionHistoryRouter } from "../src/modules/payments/shared/transactionHistory.routes.js";

test("transaction history only returns the signed-in customer's records", async (t) => {
  t.mock.method(authService, "getCurrentUser", async (id) => ({
    role_id: id === "1" ? 1 : 2,
  }));
  const calls = [];
  const app = express();
  app.use(
    "/api/payments/transactions",
    createTransactionHistoryRouter({
      list: (input) => {
        calls.push(input);
        return { items: [], nextOffset: null };
      },
    }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/payments/transactions`;
  const request = (suffix, id) =>
    fetch(base + suffix, {
      headers: id
        ? {
            Authorization: `Bearer ${jwt.sign(
              { ver: 0 },
              getAuthConfig().secret,
              {
                subject: id,
                issuer: JWT_ISSUER,
                audience: JWT_AUDIENCE,
                expiresIn: "5m",
              },
            )}`,
          }
        : {},
    });
  assert.equal((await request("", null)).status, 401);
  assert.equal((await request("", "1")).status, 403);
  assert.equal((await request("?offset=-1", "2")).status, 400);
  assert.equal((await request("?offset=1&offset=2", "2")).status, 400);
  const response = await request("?offset=20", "2");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(calls, [{ userId: "2", offset: 20 }]);
});
