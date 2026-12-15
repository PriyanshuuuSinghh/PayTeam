import { Router } from "express";
import { requireActiveAdmin } from "../../middlewares/auth.middleware.js";
import { rateLimit } from "../../middlewares/authRateLimit.middleware.js";
import ApiError from "../../utils/ApiError.js";
import asyncHandler from "../../utils/asyncHandler.js";
import { validateUpdateUser } from "../users/update-user/update-user.validator.js";
import { validateChangePassword } from "./auth.validator.js";
import {
  requestCode,
  resendCode,
  verifyCode,
} from "./adminAccountOtp.service.js";

const router = Router();
const challengePattern = /^[A-Za-z0-9_-]{43}$/;
const invalidRequest = () =>
  new ApiError(400, "Invalid admin verification request.", "VALIDATION_ERROR");
const allowed = [requireActiveAdmin, rateLimit("adminAccountOtp")];

function input(req, keys) {
  const body = req.body;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(body, key))
  )
    throw invalidRequest();
  if (
    keys.includes("challengeId") &&
    (typeof body.challengeId !== "string" ||
      !challengePattern.test(body.challengeId))
  )
    throw invalidRequest();
  if (
    keys.includes("otp") &&
    (typeof body.otp !== "string" || !/^\d{6}$/.test(body.otp))
  )
    throw invalidRequest();
  return body;
}

function validateChanges(purpose, body) {
  const validator =
    purpose === "profile" ? validateUpdateUser : validateChangePassword;
  const request = { body };
  validator(request, null, (error) => {
    if (error) throw error;
  });
  return request.validatedBody;
}

const account = (req) => ({ id: req.user.id, version: req.authVersion });
const reply = (res, data) =>
  res.set("Cache-Control", "no-store").json({ success: true, data });

router.post(
  "/:purpose(profile|password)/request",
  ...allowed,
  asyncHandler(async (req, res) => {
    const { purpose } = req.params;
    const changes = validateChanges(purpose, input(req, ["changes"]).changes);
    return reply(res, await requestCode(account(req), purpose, changes));
  }),
);

router.post(
  "/:purpose(profile|password)/resend",
  ...allowed,
  asyncHandler(async (req, res) => {
    return reply(
      res,
      await resendCode(
        account(req),
        req.params.purpose,
        input(req, ["challengeId"]).challengeId,
      ),
    );
  }),
);

router.post(
  "/:purpose(profile|password)/verify",
  ...allowed,
  asyncHandler(async (req, res) => {
    const { purpose } = req.params;
    const { challengeId, otp, changes } = input(req, [
      "challengeId",
      "otp",
      "changes",
    ]);
    return reply(
      res,
      await verifyCode(account(req), purpose, {
        challengeId,
        otp,
        changes: validateChanges(purpose, changes),
      }),
    );
  }),
);

export default router;
