import { Router } from "express";
import { createCallbackThrottle } from "../../shared/callbackThrottle.js";
import { createMysqlPaymentRepository } from "../../mysqlPayment.repository.js";
import { reportAmount } from "../providers/nixasoft/dmtNixasoftPayout.js";

export function createDmtCallbackRouter({
  repository = createMysqlPaymentRepository(),
  throttle = createCallbackThrottle("dmt"),
  env = process.env,
} = {}) {
  const router = Router();
  router.post("/", async (req, res, next) => {
    if (env.NIXASOFT_DMT_STATUS_CHECK_ENABLED !== "true")
      return res.sendStatus(404);
    try {
      await throttle();
      const { type, status, requestId, amount } = req.body ?? {};
      const decimal = reportAmount(
        typeof amount === "number" ? String(amount) : amount,
      );
      if (
        type !== "payout" ||
        !["SUCCESS", "FAILED", "PENDING"].includes(status) ||
        typeof requestId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(requestId) ||
        !decimal
      )
        return res.sendStatus(400);
      // No signature. Discard all claimed evidence and acknowledge unknown IDs identically.
      await repository.scheduleDmtStatusCheck(requestId, decimal);
      return res.sendStatus(200);
    } catch (error) {
      return next(error);
    }
  });
  return router;
}
