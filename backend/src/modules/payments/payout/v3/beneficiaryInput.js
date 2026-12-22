import ApiError from "../../../../utils/ApiError.js";
import { recipientId } from "./recipientInput.js";

function invalid(field) {
  throw new ApiError(
    400,
    `Invalid beneficiary field: ${field}`,
    [],
    "INVALID_BENEFICIARY",
  );
}

function requiredText(value, field, maxLength) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    /\p{Cc}/u.test(value) ||
    Array.from(value.trim()).length > maxLength
  ) {
    invalid(field);
  }

  return value.trim();
}

export function beneficiaryInput(body) {
  const fields = [
    "recipientId",
    "beneficiaryName",
    "accountNumber",
    "ifscCode",
    "bankName",
    "emailId",
  ];

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !fields.includes(key))
  ) {
    invalid("request body");
  }

  const id = recipientId(body.recipientId);

  const beneficiaryName = requiredText(
    body.beneficiaryName,
    "beneficiaryName",
    255,
  );

  const accountNumber = requiredText(body.accountNumber, "accountNumber", 64);

  if (!/^[0-9]+$/.test(accountNumber)) {
    invalid("accountNumber");
  }

  const ifscCode = requiredText(body.ifscCode, "ifscCode", 11).toUpperCase();

  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)) {
    invalid("ifscCode");
  }

  const bankName = requiredText(body.bankName, "bankName", 255);

  if (!/^[A-Za-z ]+$/.test(bankName)) {
    invalid("bankName");
  }

  const emailId = requiredText(body.emailId, "emailId", 255);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId)) {
    invalid("emailId");
  }

  return {
    recipientId: id,
    beneficiaryName,
    accountNumber,
    ifscCode,
    bankName,
    emailId,
  };
}
