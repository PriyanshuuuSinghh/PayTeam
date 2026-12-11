import ApiError from "../../../utils/ApiError.js";
import { conflict, unavailable } from "../payment.errors.js";

export function createLegacyPaymentSchemeRepository({ db, transaction }) {
  async function findSchemeConfiguration({ userId, serviceCode, operator }) {
    const [rows] = await db.execute(
      `SELECT s.id AS schemeId, c.id AS configurationId, c.configuration_version AS configurationVersion,
              c.service_charge_type AS serviceChargeType, CAST(c.service_charge_value AS CHAR) AS serviceChargeValue,
              c.instant_charge_type AS instantChargeType, CAST(c.instant_charge_value AS CHAR) AS instantChargeValue
         FROM users u
         LEFT JOIN scheme_assignments sa ON sa.user_id = u.id
         JOIN schemes s ON s.id = COALESCE(sa.scheme_id,
           (SELECT d.id FROM schemes d WHERE d.is_default = 1 AND d.status = 'ACTIVE' LIMIT 1))
         JOIN service_operators so ON so.service_code = ? AND so.operator_code = ? AND so.status = 'ACTIVE'
         JOIN scheme_operator_configurations c ON c.scheme_id = s.id
              AND c.service_operator_id = so.id AND c.is_current = 1
        WHERE u.id = ? AND u.status = 'active' AND s.status = 'ACTIVE'
        LIMIT 1`,
      [serviceCode, operator, userId],
    );
    const row = rows[0];
    if (!row) return null;
    const result = {
      schemeId: row.schemeId,
      configurationId: row.configurationId,
      configurationVersion: row.configurationVersion,
      serviceCharge: {
        type: row.serviceChargeType,
        value: row.serviceChargeValue,
      },
      instantCharge:
        row.instantChargeType === null
          ? null
          : { type: row.instantChargeType, value: row.instantChargeValue },
    };
    return result;
  }

  return Object.freeze({
    async listAvailableSchemesForUser(userId) {
      const [rows] = await db.execute(
        `SELECT s.id, s.name, s.is_default AS isDefault
           FROM users u LEFT JOIN scheme_assignments sa ON sa.user_id = u.id
           JOIN schemes s ON s.id = COALESCE(sa.scheme_id,
             (SELECT d.id FROM schemes d WHERE d.is_default = 1 AND d.status = 'ACTIVE' LIMIT 1))
          WHERE u.id = ? AND u.status = 'active' AND s.status = 'ACTIVE'`,
        [userId],
      );
      return rows;
    },
    async listAllSchemes() {
      const [rows] = await db.execute(
        "SELECT id, name, is_default AS isDefault FROM schemes ORDER BY id",
      );
      return rows;
    },
    async createScheme({ name, isDefault }) {
      try {
        return await transaction(async (connection) => {
          const [control] = await connection.execute(
            "SELECT id FROM scheme_control WHERE id = 1 FOR UPDATE",
          );
          if (!control.length)
            throw unavailable("Scheme default control is not initialized");
          if (isDefault)
            await connection.execute(
              "UPDATE schemes SET is_default = 0 WHERE is_default = 1",
            );
          const [result] = await connection.execute(
            "INSERT INTO schemes (name, is_default) VALUES (?, ?)",
            [name, isDefault ? 1 : 0],
          );
          const [rows] = await connection.execute(
            "SELECT id, name, is_default AS isDefault FROM schemes WHERE id = ?",
            [result.insertId],
          );
          return rows[0];
        });
      } catch (error) {
        if (error.code === "ER_DUP_ENTRY")
          throw conflict(
            "A scheme with that name already exists",
            "SCHEME_NAME_CONFLICT",
          );
        throw error;
      }
    },
    async renameScheme(schemeId, name) {
      try {
        const [result] = await db.execute(
          "UPDATE schemes SET name = ? WHERE id = ?",
          [name, schemeId],
        );
        if (!result.affectedRows) {
          const [existing] = await db.execute(
            "SELECT id FROM schemes WHERE id = ?",
            [schemeId],
          );
          if (!existing.length) return null;
        }
        const [rows] = await db.execute(
          "SELECT id, name, is_default AS isDefault FROM schemes WHERE id = ?",
          [schemeId],
        );
        return rows[0] || null;
      } catch (error) {
        if (error.code === "ER_DUP_ENTRY")
          throw conflict(
            "A scheme with that name already exists",
            "SCHEME_NAME_CONFLICT",
          );
        throw error;
      }
    },
    async setDefaultScheme(schemeId) {
      return transaction(async (connection) => {
        const [control] = await connection.execute(
          "SELECT id FROM scheme_control WHERE id = 1 FOR UPDATE",
        );
        if (!control.length)
          throw unavailable("Scheme default control is not initialized");
        const [target] = await connection.execute(
          "SELECT id FROM schemes WHERE id = ? AND status = 'ACTIVE' FOR UPDATE",
          [schemeId],
        );
        if (!target.length) return null;
        await connection.execute(
          "UPDATE schemes SET is_default = 0 WHERE is_default = 1",
        );
        await connection.execute(
          "UPDATE schemes SET is_default = 1 WHERE id = ?",
          [schemeId],
        );
        const [rows] = await connection.execute(
          "SELECT id, name, is_default AS isDefault FROM schemes WHERE id = ?",
          [schemeId],
        );
        return rows[0];
      });
    },
    async assignScheme({ actorId, userId, schemeId }) {
      return transaction(async (connection) => {
        const [actorRows] = await connection.execute(
          "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND r.slug = 'AD' AND u.status = 'active' FOR UPDATE",
          [actorId],
        );
        if (!actorRows.length)
          throw new ApiError(
            403,
            "Only an active administrator can assign schemes",
            [],
            "FORBIDDEN",
          );
        const [targetRows] = await connection.execute(
          "SELECT id FROM users WHERE id = ? AND status = 'active' FOR UPDATE",
          [userId],
        );
        const [schemeRows] = await connection.execute(
          "SELECT id FROM schemes WHERE id = ? AND status = 'ACTIVE' FOR UPDATE",
          [schemeId],
        );
        if (!targetRows.length || !schemeRows.length) return null;
        const [currentRows] = await connection.execute(
          "SELECT scheme_id FROM scheme_assignments WHERE user_id = ? FOR UPDATE",
          [userId],
        );
        const oldSchemeId = currentRows[0]?.scheme_id ?? null;
        await connection.execute(
          `INSERT INTO scheme_assignments (user_id, scheme_id, assigned_by) VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE scheme_id = VALUES(scheme_id), assigned_by = VALUES(assigned_by), updated_at = CURRENT_TIMESTAMP`,
          [userId, schemeId, actorId],
        );
        await connection.execute(
          "INSERT INTO scheme_assignment_history (user_id, old_scheme_id, new_scheme_id, changed_by) VALUES (?, ?, ?, ?)",
          [userId, oldSchemeId, schemeId, actorId],
        );
        return { userId, schemeId, assignedBy: actorId };
      });
    },
    async findAssignedScheme(userId) {
      const [rows] = await db.execute(
        `SELECT s.id, s.name, s.is_default AS isDefault
           FROM users u LEFT JOIN scheme_assignments sa ON sa.user_id = u.id
           JOIN schemes s ON s.id = COALESCE(sa.scheme_id,
             (SELECT d.id FROM schemes d WHERE d.is_default = 1 AND d.status = 'ACTIVE' LIMIT 1))
          WHERE u.id = ? AND u.status = 'active' AND s.status = 'ACTIVE'
          LIMIT 1`,
        [userId],
      );
      return rows[0] || null;
    },
    async findSafeConfigurationForUser(args) {
      return findSchemeConfiguration(args);
    },
    async setApplicableConfiguration({
      schemeId,
      serviceCode,
      operator,
      configuration,
      createdBy,
    }) {
      return transaction(async (connection) => {
        const [scheme] = await connection.execute(
          "SELECT id FROM schemes WHERE id = ? AND status = 'ACTIVE' FOR UPDATE",
          [schemeId],
        );
        if (!scheme.length) return null;
        const [mapping] = await connection.execute(
          "SELECT id FROM service_operators WHERE service_code = ? AND operator_code = ? AND status = 'ACTIVE' FOR UPDATE",
          [serviceCode, operator],
        );
        if (!mapping.length) return null;
        const [current] = await connection.execute(
          "SELECT id, configuration_version FROM scheme_operator_configurations WHERE scheme_id = ? AND service_operator_id = ? AND is_current = 1 FOR UPDATE",
          [schemeId, mapping[0].id],
        );
        const nextVersion = Number(current[0]?.configuration_version || 0) + 1;
        if (current[0])
          await connection.execute(
            "UPDATE scheme_operator_configurations SET is_current = 0, effective_to = CURRENT_TIMESTAMP WHERE id = ?",
            [current[0].id],
          );
        const [created] = await connection.execute(
          `INSERT INTO scheme_operator_configurations
             (scheme_id, service_operator_id, configuration_version, service_charge_type, service_charge_value,
              instant_charge_type, instant_charge_value, is_current, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          [
            schemeId,
            mapping[0].id,
            nextVersion,
            configuration.serviceCharge.type,
            configuration.serviceCharge.value,
            configuration.instantCharge?.type || null,
            configuration.instantCharge?.value || null,
            createdBy,
          ],
        );
        return {
          schemeId,
          serviceCode,
          operator,
          configurationId: created.insertId,
          configurationVersion: nextVersion,
          configuration,
        };
      });
    },
  });
}
