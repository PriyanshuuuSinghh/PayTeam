import bcrypt from "bcryptjs";
import { normalizeMobile } from "../../utils/validationHelper.js";
import { getPasswordConfig } from "../../config/auth.js";
import { withBootstrapTransaction, claimBootstrap, adminExists, findOrCreateCompany, accountExists, insertAdmin } from "./adminBootstrap.repository.js";

async function createAdmin(adminInput) {
  try {
    return await withBootstrapTransaction(async (connection) => {
      // The primary key serializes provisioning and keeps it consumed even if the Admin is deleted.
      try {
        await claimBootstrap(connection);
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        const consumed = new Error("Admin bootstrap has already been used");
        consumed.statusCode = 409;
        throw consumed;
      }

      const normalizedMobile = normalizeMobile(adminInput.mobile);
      if (await adminExists(connection)) {
        const error = new Error("An Admin account already exists");
        error.statusCode = 409;
        throw error;
      }

      const companyId = await findOrCreateCompany(connection, adminInput.companyName);
      if (await accountExists(connection, adminInput.email, normalizedMobile)) {
        const error = new Error("Email or mobile already in use");
        error.statusCode = 409;
        throw error;
      }

      // Validate password before hashing
      const passwordConfig = getPasswordConfig();
      if (
        typeof adminInput.password !== "string" ||
        adminInput.password.length < passwordConfig.passwordMinLength ||
        Buffer.byteLength(adminInput.password, "utf8") > 72
      ) {
        const error = new Error(
          typeof adminInput.password !== "string" || !adminInput.password
            ? "Password is required"
            : adminInput.password.length < passwordConfig.passwordMinLength
              ? `Password must be at least ${passwordConfig.passwordMinLength} characters`
              : "Password must not exceed 72 bytes",
        );
        error.statusCode = 400;
        throw error;
      }

      // Hash Admin password using configured salt rounds
      const passwordHash = await bcrypt.hash(
        adminInput.password,
        passwordConfig.bcryptSaltRounds,
      );

      const id = await insertAdmin(connection, {
        name: adminInput.name, email: adminInput.email, mobile: normalizedMobile, companyId, passwordHash,
      });
      return {
        id,
        name: adminInput.name,
        email: adminInput.email,
        companyId,
        roleId: 1,
        status: "active",
      };
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      error.statusCode = 409;
      error.message = "An account with this email or mobile already exists";
    }

    throw error;
  }
}

const adminService = {
  createAdmin,
};

export { createAdmin };
export default adminService;
