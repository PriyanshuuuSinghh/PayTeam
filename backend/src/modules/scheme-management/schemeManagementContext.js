import ApiError from "../../utils/ApiError.js";
import model from "./schemeManagement.model.js";
import { serviceIntegration, verifiedGatewayCode } from "./serviceIntegration.js";

async function database(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (
      error.code === "ER_NO_SUCH_TABLE" &&
      /\.scheme_service_identities['`]/i.test(error.sqlMessage ?? error.message)
    ) {
      throw new ApiError(
        503,
        "Scheme service identity schema is not ready",
        "SCHEME_SERVICE_SCHEMA_NOT_READY",
      );
    }
    if (error.code === "ER_DUP_ENTRY")
      throw new ApiError(409, "A scheme with that code or name already exists");
    throw new ApiError(
      503,
      "Scheme management is temporarily unavailable",
      "SERVICE_UNAVAILABLE",
    );
  }
}

function write(work) {
  return database(() => model.transaction(work));
}

async function requireScheme(id, connection, lock) {
  const scheme = await model.findScheme(id, connection, lock);
  if (!scheme) throw new ApiError(404, "Scheme not found");
  return scheme;
}

async function requireVersion(schemeId, versionId, connection, lock) {
  const version = await model.findVersion(
    schemeId,
    versionId,
    connection,
    lock,
  );
  if (!version) throw new ApiError(404, "Scheme version not found");
  return version;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function requireIdentity(schemeId, uuid, connection) {
  if (!UUID.test(uuid)) throw new ApiError(400, "Invalid service UUID");
  const identity = await model.findServiceIdentity(
    schemeId,
    uuid.toLowerCase(),
    connection,
  );
  if (!identity)
    throw new ApiError(404, "Service does not belong to this scheme");
  return identity;
}

async function getCurrentVersions(schemeId, connection) {
  const { selected: draft, published } = await model.findWorkspaceVersions(
    schemeId,
    null,
    connection,
  );
  return {
    draft:
      draft && (!published || draft.versionNumber > published.versionNumber)
        ? draft
        : null,
    published,
  };
}

async function readServiceIntegration(serviceCode, connection) {
  const code = verifiedGatewayCode(serviceCode);
  const gateway =
    code &&
    (connection
      ? await model.findPaymentGateway(connection, code)
      : (await model.listPaymentGateways([code]))[0]);
  return serviceIntegration(serviceCode, gateway);
}

// Preserve historical API workflows for old records. Newly created custom
// schemes inherit their catalogue; the Default Scheme provisions future services.
async function requireManualCatalogueAccess(connection, scheme) {
  if (scheme.isDefault !== 1 && await model.createdFromTemplate(connection, scheme.id))
    throw new ApiError(409, "Services and operators come from the Default Scheme. Configure their pricing instead.", [], "SCHEME_TEMPLATE_CATALOGUE_LOCKED");
}

export { UUID, database, write, requireScheme, requireVersion, requireIdentity, getCurrentVersions, readServiceIntegration, requireManualCatalogueAccess };
