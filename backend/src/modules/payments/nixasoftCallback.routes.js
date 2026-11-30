import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "./mysqlPayment.repository.js";
import { createNixasoftCallbackService } from "./nixasoftCallback.service.js";
import { createNixasoftCallbackIpAuthenticator } from "./nixasoftCallbackIpAuth.js";

function createNixasoftCallbackRouter({ repository = createMysqlPaymentRepository(), authenticateCallback, env = process.env } = {}) {
  const router = Router();
  // An explicitly supplied authenticator (including null) always wins. When
  // omitted, build the environment-configured IP verifier; no configuration
  // returns null and the callback service fails closed.
  const verifier = authenticateCallback === undefined
    ? createNixasoftCallbackIpAuthenticator({ env })
    : authenticateCallback;
  const callbacks = createNixasoftCallbackService({ repository, authenticateCallback: verifier });
  router.post("/payments", asyncHandler(async (req, res) => {
    // Use the actual socket peer only. Forwarded-IP headers are never passed
    // to the verifier because the proxy topology is not confirmed.
    const result = await callbacks.receive(req.body, { peerIp: req.socket?.remoteAddress || null });
    return res.status(202).json({ success: true, data: result });
  }));
  return router;
}

export { createNixasoftCallbackRouter };
