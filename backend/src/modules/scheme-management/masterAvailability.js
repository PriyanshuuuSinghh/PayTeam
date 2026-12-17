import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import { write } from "./schemeManagementContext.js";
import { requireDefaultScheme } from "./schemeResolution.js";
import { parseId } from "./schemeManagement.validator.js";
import { directServices, payinProfiles } from "./serviceRegistry.js";

const supported = [
  ...directServices,
  ...payinProfiles.map((profile) => profile.service),
];
const fields = `CAST(id AS CHAR) AS id, code, name, status,
  CAST(catalogue_revision AS CHAR) AS revision`;

export function listMasterServices() {
  return write(async (connection) => {
    const [rows] = await connection.execute(
      `SELECT ${fields} FROM services WHERE code IN (${supported.map(() => "?").join(",")})
       ORDER BY display_order, id`,
      supported,
    );
    return rows;
  });
}

export function setMasterService(rawId, body, actor) {
  const id = parseId(rawId, "service");
  if (
    !body ||
    Object.keys(body).length !== 2 ||
    ![0, 1].includes(body.status) ||
    typeof body.revision !== "string" ||
    !/^(0|[1-9]\d{0,19})$/.test(body.revision)
  )
    throw new ApiError(
      400,
      "Provide the requested status and current revision.",
    );
  return write(async (connection) => {
    // Global changes are recorded in the current Default Scheme's audit log.
    const schemeId = await requireDefaultScheme(connection);
    const [[row]] = await connection.execute(
      `SELECT ${fields} FROM services WHERE id=CAST(? AS UNSIGNED) FOR UPDATE`,
      [id],
    );
    if (!row || !supported.includes(row.code))
      throw new ApiError(404, "Unsupported service");
    if (row.revision !== body.revision || row.status === body.status)
      throw new ApiError(409, "Global status changed. Refresh and try again.");
    await connection.execute(
      "UPDATE services SET status=?, catalogue_revision=catalogue_revision+1 WHERE id=CAST(? AS UNSIGNED)",
      [body.status, id],
    );
    const after = {
      ...row,
      status: body.status,
      revision: String(BigInt(row.revision) + 1n),
    };
    await model.appendAudit(connection, {
      schemeId,
      actor,
      action: "GLOBAL_SERVICE_STATUS_CHANGED",
      before: row,
      after,
    });
    return after;
  });
}
