import ApiResponse from "../../utils/ApiResponse.js";
import asyncHandler from "../../utils/asyncHandler.js";
import * as service from "./schemeManagement.service.js";
import { previewPricing } from "./pricingPreview.service.js";

function respond(read, status = 200) {
  return asyncHandler(async (req, res) => {
    const data = await read(req);
    res
      .set("Cache-Control", "no-store")
      .status(status)
      .json(new ApiResponse(status, data));
  });
}

const listSchemes = respond((req) => service.listSchemes(req.query));
const getScheme = respond((req) => service.getScheme(req.params.schemeId));
const createScheme = respond(
  (req) =>
    service.createScheme(req.body, req.user.id, req.get("Idempotency-Key")),
  201,
);
const updateScheme = respond((req) =>
  service.updateScheme(req.params.schemeId, req.body, req.user.id),
);
const listAssignedCustomers = respond((req) =>
  service.listAssignedCustomers(req.params.schemeId, req.query),
);
const listAuditEvents = respond((req) =>
  service.listAuditEvents(req.params.schemeId, req.query),
);
const listServiceIdentities = respond((req) =>
  service.listServiceIdentities(req.params.schemeId, req.query),
);
const setServiceAvailability = respond((req) =>
  service.setServiceAvailability(
    req.params.schemeId,
    req.params.uuid,
    req.body,
    req.user.id,
  ),
);
const listMissingServices = respond((req) =>
  service.synchronizeServices(req.params.schemeId, req.query),
);
const syncServices = respond((req) =>
  service.synchronizeServices(req.params.schemeId, req.body, req.user.id),
);
const listEligibleServices = respond((req) =>
  service.listEligibleServices(req.params.schemeId, req.query),
);
const addSchemeService = respond((req) =>
  service.addSchemeService(req.params.schemeId, req.body, req.user.id),
);
const getSchemeService = respond((req) =>
  service.getSchemeService(
    req.params.schemeId,
    req.params.uuid,
    req.query.version,
  ),
);
const addSchemeServiceOperator = respond((req) =>
  service.addSchemeServiceOperator(
    req.params.schemeId,
    req.params.uuid,
    req.body,
    req.user.id,
  ),
);
const prepareServiceDraft = respond((req) =>
  service.prepareServiceDraft(
    req.params.schemeId,
    req.params.uuid,
    req.body,
    req.user.id,
  ),
);
const savePricingWorkspace = respond((req) =>
  service.savePricingWorkspace(
    req.params.schemeId,
    req.params.uuid,
    req.body,
    req.user.id,
  ),
);
const getPublicationReview = respond((req) =>
  service.getPublicationReview(req.params.schemeId, req.params.versionId),
);
const listVersions = respond((req) =>
  service.listVersions(req.params.schemeId, req.query),
);
const getVersion = respond((req) =>
  service.getVersion(req.params.schemeId, req.params.versionId),
);
const createDraft = respond(
  (req) => service.createDraft(req.params.schemeId, req.user.id, req.body),
  201,
);
const cloneVersion = respond(
  (req) =>
    service.createDraft(
      req.params.schemeId,
      req.user.id,
      req.body,
      req.params.versionId,
    ),
  201,
);
const publishVersion = respond((req) =>
  service.publishVersion(
    req.params.schemeId,
    req.params.versionId,
    req.user.id,
    req.body,
  ),
);
const listServices = respond((req) =>
  service.listServices(req.params.schemeId, req.params.versionId, req.query),
);
const configureService = respond((req) =>
  service.configureService(
    req.params.schemeId,
    req.params.versionId,
    req.params.serviceId,
    req.body,
    req.user.id,
  ),
);
const activateScheme = respond((req) =>
  service.setSchemeStatus(req.params.schemeId, req.user.id, req.body, 1),
);
const deactivateScheme = respond((req) =>
  service.setSchemeStatus(req.params.schemeId, req.user.id, req.body, 0),
);
const replaceDefault = respond((req) =>
  service.replaceDefault(req.params.schemeId, req.user.id, req.body),
);
const getCustomerResolution = respond((req) =>
  service.getCustomerResolution(req.params.userId),
);
const listAssignmentOptions = respond((req) =>
  service.listAssignmentOptions(req.query),
);
const listAssignmentHistory = respond((req) =>
  service.listAssignmentHistory(req.params.userId, req.query),
);
const assignCustomer = respond((req) =>
  service.assignCustomers(req.body, req.user.id, req.params.userId),
);
const assignCustomers = respond((req) =>
  service.assignCustomers(req.body, req.user.id),
);
const listPricingOperators = respond((req) =>
  service.listPricingOperators(
    req.params.schemeId,
    req.params.versionId,
    req.params.serviceId,
  ),
);
const configurePricing = respond((req) =>
  service.configurePricing(
    req.params.schemeId,
    req.params.versionId,
    req.params.serviceId,
    req.params.operatorId,
    req.body,
    req.user.id,
  ),
);
const simulatePricing = respond((req) => previewPricing(req.body));

const getAddMoneyConfiguration = respond((req) =>
  service.getAddMoneyConfiguration(
    req.params.schemeId,
    req.params.versionId,
    req.params.serviceCode,
  ),
);
const setAddMoneyConfiguration = respond((req) =>
  service.setAddMoneyConfiguration(
    req.params.schemeId,
    req.params.versionId,
    req.params.serviceCode,
    req.body,
    req.user.id,
  ),
);
const calculateAddMoney = respond((req) =>
  service.calculateAddMoney(req.params.userId, req.body),
);

export {
  addSchemeServiceOperator,
  savePricingWorkspace,
  getPublicationReview,
  listSchemes,
  getScheme,
  createScheme,
  updateScheme,
  listVersions,
  getVersion,
  createDraft,
  cloneVersion,
  listServices,
  configureService,
  activateScheme,
  deactivateScheme,
  replaceDefault,
  getCustomerResolution,
  listAssignedCustomers,
  listAuditEvents,
  listAssignmentOptions,
  listAssignmentHistory,
  assignCustomer,
  assignCustomers,
  listPricingOperators,
  configurePricing,
  publishVersion,
  simulatePricing,
  listServiceIdentities,
  listMissingServices,
  syncServices,
  setServiceAvailability,
  listEligibleServices,
  addSchemeService,
  getSchemeService,
  prepareServiceDraft,
  getAddMoneyConfiguration,
  setAddMoneyConfiguration,
  calculateAddMoney,
};
