import { Router } from "express";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { createProductContracts } from "./productContracts.service.js";
import { createPaymentStatusService } from "./paymentStatus.service.js";

export function createPayoutReceiptRouter(products = createProductContracts(createMysqlPaymentRepository())) {
  const router = Router();
  router.get("/payouts/:payoutId", requireAuth, asyncHandler(async (req, res) => {
    const data = await products.getPayout({
      actorId: req.user.id,
      payoutId: req.params.payoutId,
    });
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, data, "Success"));
  }));
  return router;
}

function createPaymentRouter({
  repository = createMysqlPaymentRepository(),
  billProvider,
} = {}) {
  const router = Router();
  const products = createProductContracts(repository, { billProvider });
  const paymentStatus = createPaymentStatusService(repository);
  const send = (fn, status = 200, message = "Success") =>
    asyncHandler(async (req, res) =>
      res.status(status).json(new ApiResponse(status, await fn(req), message)),
    );
  const sendIdempotentCreate = (fn, message) =>
    asyncHandler(async (req, res) => {
      const data = await fn(req);
      const status = data.replayed ? 200 : 201;
      return res
        .status(status)
        .json(
          new ApiResponse(
            status,
            data,
            data.replayed ? "Existing transaction" : message,
          ),
        );
    });

  router.get(
    "/:requestId",
    requireAuth,
    send((req) => paymentStatus.getStatus(req.user.id, req.params.requestId)),
  );
  router.post(
    "/payouts",
    requireAuth,
    sendIdempotentCreate(
      (req) =>
        products.createPayout({
          actorId: req.user.id,
          beneficiaryId: req.body?.beneficiaryId,
          amount: req.body?.amount,
          idempotencyKey: req.get("Idempotency-Key"),
        }),
      "Payout request accepted",
    ),
  );
  router.get(
    "/payouts/beneficiaries",
    requireAuth,
    send((req) => products.listBeneficiaries({ actorId: req.user.id })),
  );
  router.post(
    "/payouts/beneficiaries",
    requireAuth,
    send(
      (req) =>
        products.createBeneficiary({
          actorId: req.user.id,
          providerPayload: req.body,
        }),
      201,
    ),
  );
  router.post(
    "/payouts/beneficiaries/:beneficiaryId/verify",
    requireAuth,
    send((req) =>
      products.verifyBeneficiary({
        actorId: req.user.id,
        beneficiaryId: req.params.beneficiaryId,
      }),
    ),
  );
  router.use(createPayoutReceiptRouter(products));
  router.post(
    "/credit-card-bill-2/enquiries",
    requireAuth,
    sendIdempotentCreate(
      (req) =>
        products.createBillEnquiry({
          actorId: req.user.id,
          customerReference: req.body?.customerReference,
          idempotencyKey: req.get("Idempotency-Key"),
        }),
      "Bill enquiry accepted",
    ),
  );
  router.get(
    "/credit-card-bill-2/enquiries/:enquiryId",
    requireAuth,
    send((req) =>
      products.getBillEnquiry({
        actorId: req.user.id,
        enquiryId: req.params.enquiryId,
      }),
    ),
  );
  router.post(
    "/credit-card-bill-2/payments",
    requireAuth,
    sendIdempotentCreate(
      (req) =>
        products.createBillPayment({
          actorId: req.user.id,
          enquiryId: req.body?.enquiryId,
          idempotencyKey: req.get("Idempotency-Key"),
        }),
      "Bill payment accepted",
    ),
  );
  router.get(
    "/credit-card-bill-2/payments/:paymentId",
    requireAuth,
    send((req) =>
      products.getBillPayment({
        actorId: req.user.id,
        paymentId: req.params.paymentId,
      }),
    ),
  );

  return router;
}

export { createPaymentRouter };
export default createPaymentRouter();
