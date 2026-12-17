import { Router } from "express";
import {
  getRuntimeEnvironment,
  isDevelopmentEnvironment,
} from "../../../config/env.js";
import ApiError from "../../../utils/ApiError.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { parsePaise } from "../money.js";
import { createCallbackThrottle } from "../shared/callbackThrottle.js";
import { createBbpsOrdersRepository } from "./bbpsOrders.repository.js";
import { createBbpsPaymentService } from "./bbpsPayment.service.js";
import { createInspayClient, inspayConfigured } from "./inspay.client.js";

const fields = new Set([
  "orderid",
  "status",
  "amount",
  "mobile",
  "opid",
  "utr",
  "dr_amount",
]);
const invalid = () =>
  new ApiError(400, "Invalid callback", [], "BBPS_CALLBACK_INVALID");
const unavailable = () =>
  new ApiError(503, "Callback unavailable", [], "BBPS_CALLBACK_UNAVAILABLE");

function parseNotification(url) {
  if (url.length > 2048) throw invalid();
  // Parse the raw query once so repeated keys cannot be silently collapsed.
  const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
  const data = Object.create(null);
  for (const [key, value] of query) {
    if (
      !fields.has(key) ||
      key in data ||
      value.length > 128 ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw invalid();
    data[key] = value;
  }
  if (
    !/^[A-Za-z0-9_-]{1,64}$/.test(data.orderid ?? "") ||
    !["Success", "Failure"].includes(data.status) ||
    !/^\d{10}$/.test(data.mobile ?? "") ||
    !data.amount ||
    data.amount !== data.amount.trim()
  )
    throw invalid();

  // Discard all unsigned metadata, including dr_amount and the claimed result.
  try {
    return { orderId: data.orderid, amountPaise: parsePaise(data.amount) };
  } catch {
    throw invalid();
  }
}

export function createBbpsCallbackRouter({
  env = process.env,
  repository = createBbpsOrdersRepository(),
  client = createInspayClient({ env }),
  throttle = createCallbackThrottle("bbps"),
} = {}) {
  const router = Router();
  const service = createBbpsPaymentService({ repository, client, env });
  router.all(
    "/inspay",
    asyncHandler(async (req, res) => {
      res.set("Cache-Control", "no-store");
      // Express also dispatches HEAD to GET handlers. Only GET may claim a check.
      if (req.method !== "GET") return res.set("Allow", "GET").sendStatus(405);
      if (
        env.BBPS_CALLBACK_ENABLED !== "true" ||
        env.BBPS_STATUS_ENABLED !== "true" ||
        !(
          isDevelopmentEnvironment(env) || getRuntimeEnvironment(env) === "test"
        ) ||
        !inspayConfigured(env)
      )
        throw unavailable();

      const { orderId, amountPaise } = parseNotification(req.originalUrl);
      await throttle();
      try {
        await service.reconcileReference(orderId, amountPaise, () => {
          res.status(200).type("text/plain").end("OK");
        });
      } catch {
        throw unavailable();
      }
    }),
  );
  return router;
}
