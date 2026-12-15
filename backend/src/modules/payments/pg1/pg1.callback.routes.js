import { Router } from "express";
import pool from "../../../config/db.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiError from "../../../utils/ApiError.js";
import { parsePg1Callback, recordPg1Callback } from "./pg1.callback.js";

export function createPg1CallbackRouter({ db = pool, env = process.env } = {}) {
  const router = Router();
  // Separate from customer JWT routes. No wallet writes or provider calls in receipt.
  router.post(
    "/silver-1",
    asyncHandler(async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (env.PAYTEAM_PG1_CALLBACK_PRICING !== "true")
        throw new ApiError(503, "Callback unavailable");
      await recordPg1Callback(db, parsePg1Callback(req.body));
      res.status(200).json({ success: true });
    }),
  );
  return router;
}
