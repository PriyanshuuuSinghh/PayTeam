import { Router } from "express";
import pool from "../../../config/db.js";
import { createCallbackThrottle } from "../shared/callbackThrottle.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiError from "../../../utils/ApiError.js";
import { parsePayinCallback, recordPayinCallback } from "./payinCallback.js";
import { isProductionPaymentRuntime } from "./checkoutPolicy.js";

export function createPayinCallbackThrottle(options) {
  return createCallbackThrottle("payin", options);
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
