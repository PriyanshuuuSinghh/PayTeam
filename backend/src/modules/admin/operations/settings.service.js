import {
  audit,
  history,
  mustFind,
  one,
  rows,
  transaction,
  withActor,
} from "./repository.js";
import { expectedRevision, fields, invalid, text } from "./validation.js";
const columns = `support_email AS supportEmail,support_phone AS supportPhone,support_hours AS supportHours,
 support_notice AS supportNotice,revision,updated_at AS updatedAt`;
async function read(db, lock = false) {
  return mustFind(
    await one(
      db,
      `SELECT ${columns} FROM ops_platform_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`,
    ),
  );
}
export function validateSettings(body) {
  fields(body, [
    "revision",
    "supportEmail",
    "supportPhone",
    "supportHours",
    "supportNotice",
  ]);
  if (
    ![
      "revision",
      "supportEmail",
      "supportPhone",
      "supportHours",
      "supportNotice",
    ].every((name) => Object.hasOwn(body, name))
  )
    throw invalid("All settings fields are required");
  const supportEmail = text(body.supportEmail, 254, "Support email", true),
    supportPhone = text(body.supportPhone, 24, "Support phone", true),
    supportHours = text(body.supportHours, 160, "Support hours", true),
    supportNotice = text(body.supportNotice, 500, "Support notice", true);
  if (supportEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(supportEmail))
    throw invalid("Invalid support email");
  if (
    supportPhone &&
    (!/^\+?[\d ()-]{7,24}$/.test(supportPhone) ||
      supportPhone.replace(/\D/g, "").length < 7)
  )
    throw invalid("Invalid support phone");
  return { supportEmail, supportPhone, supportHours, supportNotice };
}
export function createSettingsService(pool) {
  return {
    async detail(admin) {
      return transaction(pool, async (db) => {
        const settings = await read(db);
        if (!admin) {
          const { supportEmail, supportPhone, supportHours, supportNotice } =
            settings;
          return { supportEmail, supportPhone, supportHours, supportNotice };
        }
        return { ...settings, history: await history(db, "SETTINGS", "1") };
      });
    },
    async update(subject, body) {
      const settings = validateSettings(body);
      return withActor(pool, subject, true, async (db, actor) => {
        const current = await read(db, true);
        expectedRevision(current, body.revision);
        const changed = Object.keys(settings).filter(
          (k) => settings[k] !== current[k],
        );
        if (!changed.length)
          return { ...current, history: await history(db, "SETTINGS", "1") };
        await rows(
          db,
          `UPDATE ops_platform_settings SET support_email=?,support_phone=?,support_hours=?,support_notice=?,
          updated_by=?,revision=revision+1,updated_at=UTC_TIMESTAMP(3) WHERE id=1`,
          [
            settings.supportEmail,
            settings.supportPhone,
            settings.supportHours,
            settings.supportNotice,
            actor,
          ],
        );
        await audit(db, {
          type: "SETTINGS",
          entity: "1",
          actor,
          action: "SUPPORT_SETTINGS_UPDATED",
          note: changed.join(", "),
        });
        return {
          ...(await read(db)),
          history: await history(db, "SETTINGS", "1"),
        };
      });
    },
  };
}
