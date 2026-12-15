import { getPasswordConfig } from "../../config/auth.js";
import {
  isValidMobile,
  normalizeMobile,
} from "../../utils/validationHelper.js";

export function validateAdminInput(input) {
  const { name, email, mobile, companyName, password } = input ?? {};
  if (!name || !email || !mobile || !companyName || !password) {
    throw new Error("All fields are required");
  }
  if (
    [name, email, mobile, companyName, password].some(
      (value) => typeof value !== "string",
    )
  ) {
    throw new Error("All fields must be strings");
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > 255 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new Error("Invalid email address");
  }
  const normalizedMobile = normalizeMobile(mobile);
  if (!isValidMobile(normalizedMobile)) {
    throw new Error("Invalid mobile number");
  }

  const { passwordMinLength } = getPasswordConfig();
  if (password.length < passwordMinLength) {
    throw new Error(
      `Password must be at least ${passwordMinLength} characters`,
    );
  }
  if (Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("Password must not exceed 72 bytes");
  }

  const normalizedName = name.trim();
  const normalizedCompany = companyName.trim();
  if (
    !normalizedName ||
    normalizedName.length > 100 ||
    !normalizedCompany ||
    normalizedCompany.length > 150
  ) {
    throw new Error("Invalid name or company name length");
  }

  return {
    name: normalizedName,
    email: normalizedEmail,
    mobile: normalizedMobile,
    companyName: normalizedCompany,
    password,
  };
}
