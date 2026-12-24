import { invalid } from "../../../payment.errors.js";

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const reference = /^[A-Za-z0-9._:/-]{1,128}$/;
const outcomes = ["SUBMITTED", "VERIFIED", "FAILED", "UNKNOWN"];
export const isVerifiedHolderName = (name) =>
  typeof name === "string" &&
  name === name.trim() &&
  /^[\p{L}\p{M}][\p{L}\p{M} .’'&-]{0,149}$/u.test(name);

function exact(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function validIdentity(command) {
  return (
    typeof command?.requestId === "string" &&
    uuid.test(command.requestId) &&
    typeof command.destinationFingerprint === "string" &&
    digest.test(command.destinationFingerprint)
  );
}

function validateResult(command, result) {
  const keys = [
    "requestId",
    "destinationFingerprint",
    "status",
    "providerReference",
  ];
  if (result?.status === "VERIFIED")
    keys.push("evidenceReference", "validUntil", "accountHolderName");
  if (
    !exact(result, keys) ||
    !outcomes.includes(result.status) ||
    result.requestId !== command.requestId ||
    result.destinationFingerprint !== command.destinationFingerprint ||
    (!(
      typeof result.providerReference === "string" &&
      reference.test(result.providerReference)
    ) &&
      !(result.status === "UNKNOWN" && result.providerReference === null)) ||
    (result.status === "VERIFIED" &&
      (!isVerifiedHolderName(result.accountHolderName) ||
        !(
          typeof result.evidenceReference === "string" &&
          reference.test(result.evidenceReference)
        ) ||
        typeof result.validUntil !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(result.validUntil) ||
        !Number.isFinite(Date.parse(result.validUntil)) ||
        new Date(result.validUntil).toISOString() !== result.validUntil ||
        Date.parse(result.validUntil) <= Date.now()))
  ) {
    throw invalid(
      "Account verification adapter returned an invalid outcome",
      "VERIFICATION_ADAPTER_INVALID",
    );
  }
  return Object.fromEntries(keys.map((key) => [key, result[key]]));
}

// Internal normalized contract only. There is no default provider or HTTP implementation.
export function createAccountVerificationProvider(adapter) {
  if (
    typeof adapter?.submit !== "function" ||
    typeof adapter?.status !== "function"
  ) {
    throw invalid(
      "Both verification adapter operations are required",
      "VERIFICATION_ADAPTER_INVALID",
    );
  }
  return Object.freeze({
    async submit(command) {
      if (
        !exact(command, [
          "requestId",
          "destinationFingerprint",
          "accountNumber",
          "ifscCode",
        ]) ||
        !validIdentity(command) ||
        typeof command.accountNumber !== "string" ||
        !/^\d{9,18}$/.test(command.accountNumber) ||
        typeof command.ifscCode !== "string" ||
        !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(command.ifscCode)
      ) {
        throw invalid(
          "Invalid verification submission",
          "VERIFICATION_ADAPTER_INVALID",
        );
      }
      return validateResult(
        command,
        await adapter.submit(Object.freeze({ ...command })),
      );
    },
    async status(command) {
      if (
        !exact(command, [
          "requestId",
          "destinationFingerprint",
          "providerReference",
        ]) ||
        !validIdentity(command) ||
        !(
          command.providerReference === null ||
          (typeof command.providerReference === "string" &&
            reference.test(command.providerReference))
        )
      ) {
        throw invalid(
          "Invalid verification status request",
          "VERIFICATION_ADAPTER_INVALID",
        );
      }
      return validateResult(
        command,
        await adapter.status(Object.freeze({ ...command })),
      );
    },
  });
}
