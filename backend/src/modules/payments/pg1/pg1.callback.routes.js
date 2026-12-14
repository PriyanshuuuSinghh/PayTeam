import { Router } from "express";
import pool from "../../../config/db.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiError from "../../../utils/ApiError.js";
import { parsePg1Callback, recordPg1Callback } from "./pg1.callback.js";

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

export function createPg1CallbackThrottle({
  getClient = getRedisClient,
  getPrefix = () => getRedisConfig().keyPrefix,
} = {}) {
  return async () => {
    let count;
    try {
      const redis = await getClient();
      count = await redis.eval(COUNT_RECEIPT, {
        keys: [getPrefix() + ":payin:pg1:callback:receipts"],
        arguments: [String(CALLBACK_WINDOW_SECONDS)],
      });
    } catch {
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        "PG1_CALLBACK_UNAVAILABLE",
      );
    }
    if (!Number.isSafeInteger(count) || count < 1)
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        "PG1_CALLBACK_UNAVAILABLE",
      );
    if (count > CALLBACK_LIMIT)
      throw new ApiError(
        429,
        "Too many callback requests",
        [],
        "PG1_CALLBACK_RATE_LIMITED",
      );
  };
}

export function createPg1CallbackRouter({
  db = pool,
  env = process.env,
  throttle = createPg1CallbackThrottle(),
} = {}) {
  const router = Router();
  // Separate from customer JWT routes. No wallet writes or provider calls in receipt.
  router.post(
    "/silver-1",
    asyncHandler(async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (env.PAYTEAM_PG1_CALLBACK_PRICING !== "true")
        throw new ApiError(503, "Callback unavailable");
      // Independent check-status verification remains available even if receipts
      // are throttled or Redis is unavailable. Never acknowledge a dropped hint.
      await throttle();
      await recordPg1Callback(db, parsePg1Callback(req.body));
      res.status(200).json({ success: true });
    }),
  );
  return router;
}
