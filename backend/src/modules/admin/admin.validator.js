import { getPasswordConfig } from "../../config/auth.js";
import {
  isValidMobile,
  normalizeMobile,
} from "../../utils/validationHelper.js";

export class AdminInputError extends Error {}

export const adminFields = {
  name(value) {
    const name = value.trim();
    if (!name || name.length > 100) {
      throw new AdminInputError("Admin name must be 1 to 100 characters");
    }
    return name;
  },

  email(value) {
    const email = value.trim().toLowerCase();
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AdminInputError("Invalid email address");
    }
    return email;
  },

  mobile(value) {
    const mobile = normalizeMobile(value);
    if (!isValidMobile(mobile)) {
      throw new AdminInputError("Invalid mobile number");
    }
    return mobile;
  },

  companyName(value) {
    const company = value.trim();
    if (!company || company.length > 150) {
      throw new AdminInputError("Company name must be 1 to 150 characters");
    }
    return company;
  },

  password(value) {
    const { passwordMinLength } = getPasswordConfig();
    if (value.length < passwordMinLength) {
      throw new AdminInputError(
        `Password must be at least ${passwordMinLength} characters`,
      );
    }
    if (Buffer.byteLength(value, "utf8") > 72) {
      throw new AdminInputError("Password must not exceed 72 bytes");
    }
    return value;
  },
};

export function validateAdminInput(input) {
  const { name, email, mobile, companyName, password } = input ?? {};
  if (!name || !email || !mobile || !companyName || !password) {
    throw new AdminInputError("All fields are required");
  }
  if (
    [name, email, mobile, companyName, password].some(
      (value) => typeof value !== "string",
    )
  ) {
    throw new AdminInputError("All fields must be strings");
  }

  return {
    name: adminFields.name(name),
    email: adminFields.email(email),
    mobile: adminFields.mobile(mobile),
    companyName: adminFields.companyName(companyName),
    password: adminFields.password(password),
  };
}
