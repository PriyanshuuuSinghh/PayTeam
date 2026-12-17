import { Router } from "express";
import pool from "../../../config/db.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiError from "../../../utils/ApiError.js";
import { parsePayinCallback, recordPayinCallback } from "./payinCallback.js";
import { isProductionPaymentRuntime } from "./checkoutPolicy.js";

// The callback is only an untrusted hint. Bound aggregate receipt work across
// API instances without assuming provider IPs or proxy headers. This is a
// provisional development limit, not a provider authentication contract.
const CALLBACK_WINDOW_SECONDS = 60;
const CALLBACK_LIMIT = 600;
const COUNT_RECEIPT = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return count
`;

export function createPayinCallbackThrottle({
  getClient = getRedisClient,
  getPrefix = () => getRedisConfig().keyPrefix,
} = {}) {
  return async () => {
    let count;
    try {
      const redis = await getClient();
      count = await redis.eval(COUNT_RECEIPT, {
        keys: [getPrefix() + ":payin:callback:receipts"],
        arguments: [String(CALLBACK_WINDOW_SECONDS)],
      });
    } catch {
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        "PAYIN_CALLBACK_UNAVAILABLE",
      );
    }
    if (!Number.isSafeInteger(count) || count < 1)
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        "PAYIN_CALLBACK_UNAVAILABLE",
      );
    if (count > CALLBACK_LIMIT)
      throw new ApiError(
        429,
        "Too many callback requests",
        [],
        "PAYIN_CALLBACK_RATE_LIMITED",
      );
  };
}

export function createPayinCallbackRouter({
  db = pool,
  env = process.env,
  throttle = createPayinCallbackThrottle(),
} = {}) {
  const router = Router();
  // Separate from customer JWT routes. No wallet writes or provider calls in receipt.
  const receive = (legacySilver1 = false) =>
    asyncHandler(async (req, res) => {
      res.set("Cache-Control", "no-store");
      // No provider authentication contract has been confirmed. Never open an
      // unsigned public production receiver via either legacy or shared flag.
      if (
        isProductionPaymentRuntime(env) ||
        (env.PAYTEAM_PAYIN_CALLBACKS_ENABLED !== "true" &&
          !(legacySilver1 && env.PAYTEAM_PG1_CALLBACK_PRICING === "true"))
      )
        throw new ApiError(503, "Callback unavailable");
      // Independent check-status verification remains available even if receipts
      // are throttled or Redis is unavailable. Never acknowledge a dropped hint.
      await throttle();
      await recordPayinCallback(db, parsePayinCallback(req.body), legacySilver1);
      res.status(200).json({ success: true });
    });
  router.post("/nixasoft", receive());
  router.post("/silver-1", receive(true));
  return router;
}
