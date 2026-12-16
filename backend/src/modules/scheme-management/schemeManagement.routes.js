import { Router } from "express";
import { requireActiveAdmin } from "../../middlewares/auth.middleware.js";
import * as controller from "./schemeManagement.controller.js";

const router = Router();
router.use(requireActiveAdmin);
router.get("/", controller.listSchemes);
router.post("/", controller.createScheme);
router.post("/pricing/preview", controller.simulatePricing);
router.get("/assignment-options", controller.listAssignmentOptions);
router.put("/customers/assignments", controller.assignCustomers);
router.put("/customers/:userId/assignment", controller.assignCustomer);
router.get(
  "/customers/:userId/assignment-history",
  controller.listAssignmentHistory,
);
router.get("/customers/:userId/resolution", controller.getCustomerResolution);
router.get("/:schemeId", controller.getScheme);
router.patch("/:schemeId", controller.updateScheme);
router.get("/:schemeId/customers", controller.listAssignedCustomers);
router.get("/:schemeId/audit", controller.listAuditEvents);
router.get("/:schemeId/services", controller.listServiceIdentities);
router.post("/:schemeId/services", controller.addSchemeService);
router.get("/:schemeId/service-options", controller.listEligibleServices);
router.get("/:schemeId/services/sync", controller.listMissingServices);
router.post("/:schemeId/services/sync", controller.syncServices);
router.get("/:schemeId/services/:uuid", controller.getSchemeService);
router.put(
  "/:schemeId/services/:uuid/availability",
  controller.setServiceAvailability,
);
router.post(
  "/:schemeId/services/:uuid/operators",
  controller.addSchemeServiceOperator,
);
router.post("/:schemeId/services/:uuid/draft", controller.prepareServiceDraft);
router.put(
  "/:schemeId/services/:uuid/pricing-draft",
  controller.savePricingWorkspace,
);
router.post("/:schemeId/activate", controller.activateScheme);
router.post("/:schemeId/deactivate", controller.deactivateScheme);
router.put("/:schemeId/default", controller.replaceDefault);
router.get("/:schemeId/versions", controller.listVersions);
router.post("/:schemeId/versions", controller.createDraft);
router.get("/:schemeId/versions/:versionId", controller.getVersion);
router.post("/:schemeId/versions/:versionId/clone", controller.cloneVersion);
router.post(
  "/:schemeId/versions/:versionId/publish",
  controller.publishVersion,
);
router.get(
  "/:schemeId/versions/:versionId/publication-review",
  controller.getPublicationReview,
);
router.get("/:schemeId/versions/:versionId/services", controller.listServices);
router.put(
  "/:schemeId/versions/:versionId/services/:serviceId",
  controller.configureService,
);
router.get(
  "/:schemeId/versions/:versionId/services/:serviceId/operators",
  controller.listPricingOperators,
);
router.put(
  "/:schemeId/versions/:versionId/services/:serviceId/operators/:operatorId/pricing",
  controller.configurePricing,
);
router.get(
  "/:schemeId/versions/:versionId/add-money/:serviceCode",
  controller.getAddMoneyConfiguration,
);
router.put(
  "/:schemeId/versions/:versionId/add-money/:serviceCode",
  controller.setAddMoneyConfiguration,
);
router.post(
  "/customers/:userId/add-money-calculation",
  controller.calculateAddMoney,
);

export default router;
