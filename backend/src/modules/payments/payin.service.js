import ApiError from "../../utils/ApiError.js";
import { isDeepStrictEqual } from "node:util";
import {
  gatewayCodes,
  getPayinGateway,
  gatewayReady,
  withPayinMinimum,
} from "./payinGateways.js";
import {
  createSilverPg5Repository,
  paymentProjectionFields,
} from "./shared/payin.repository.js";
import {
  createSilverPg5Service,
  projectPayment,
} from "./shared/payinLifecycle.service.js";
import { createCustomerActivityReader } from "./shared/customerActivity.js";
import { createPg5SettlementWorker } from "./shared/settlementWorker.js";

// The existing PG5 factory is a gateway-scoped shared lifecycle, not a second engine.
function createPayinContexts(db, { env = process.env } = {}) {
  env = withPayinMinimum(env);
  return new Map(
    gatewayCodes.map((code) => {
      const gateway = getPayinGateway(code);
      const repository = createSilverPg5Repository(db, {
        env,
        gatewayCode: code,
        overviewAcrossGateways: code === "SILVER_PG_5",
      });
      const provider = gateway.provider({ env });
      const service = createSilverPg5Service({
        repository,
        provider,
        env,
        gatewayCode: code,
      });
      return [code, { repository, service, gateway, provider }];
    }),
  );
}
// Only disclose standard rates as payable when the actual hosted policy uses
// them, or its explicit uniform pricing applies the very same rules to every method.
export function applicableStandardRates(published, live) {
  if (!published.length || !live.length) return [];
  const rules = ({ operator, ...rest }) => rest;
  return live.flatMap((mode) => {
    const standard = published.find(
      (item) => item.settlementType === mode.settlementType,
    );
    if (!standard || standard.methods.length !== 5 || !mode.methods.length)
      return [];
    const identical =
      mode.uniformPricing === true &&
      mode.methods.every((method) =>
        isDeepStrictEqual(rules(method), rules(mode.methods[0])),
      ) &&
      standard.methods.every((method) =>
        isDeepStrictEqual(rules(method), rules(mode.methods[0])),
      );
    const exact =
      mode.methods.length === 5 &&
      standard.methods.every((method) => {
        const match = mode.methods.find(
          (item) => item.operator.code === method.operator.code,
        );
        return match && isDeepStrictEqual(rules(method), rules(match));
      });
    return identical || exact ? [{ ...mode, methods: standard.methods }] : [];
  });
}
function createPayinService(
  db,
  { env = process.env, contexts = createPayinContexts(db, { env }) } = {},
) {
  const unsupported = () =>
    new ApiError(
      400,
      "Unsupported payment gateway",
      [],
      "PAYIN_GATEWAY_INVALID",
    );
  const unavailable = () =>
    new ApiError(503, "Payment gateway is unavailable", [], "PG5_UNAVAILABLE");
  const notFound = () =>
    new ApiError(404, "Payment not found", [], "PG5_NOT_FOUND");
  function context(code = "SILVER_PG_5") {
    const selected = contexts.get(code);
    if (!selected) throw unsupported();
    return selected;
  }
  function validateOwner(userId) {
    if (
      typeof userId !== "string" ||
      !/^[1-9]\d{0,19}$/.test(userId) ||
      BigInt(userId) > 18446744073709551615n
    )
      throw new ApiError(401, "Authentication required");
  }
  async function ownedContext(userId, requestId) {
    validateOwner(userId);
    if (
      typeof requestId !== "string" ||
      !/^[A-Za-z0-9._:-]{8,64}$/.test(requestId)
    )
      throw new ApiError(400, "Invalid payment reference");
    const [[row]] = await db.execute(
      "SELECT gateway_code FROM payment_transactions WHERE user_id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id=? LIMIT 1",
      [userId, requestId],
    );
    const selected = row && contexts.get(row.gateway_code);
    if (!selected) throw notFound();
    return selected;
  }
  const readActivity = createCustomerActivityReader({
    db,
    gatewayCodes,
    paymentFields: paymentProjectionFields,
    projectPayment,
    authorize: (userId) => context().repository.customerFor(userId),
  });
  return Object.freeze({
    activity: readActivity,
    async listGateways({ userId }) {
      validateOwner(userId);
      // Explicitly enforce customer eligibility even if all gateways are disabled.
      await context().repository.customerFor(userId);
      // PayTeam bounded offer reads: only two gateways at once on the shared pool.
      const ready = gatewayCodes.filter((code) => gatewayReady(code, env));
      const readOffer = async (code) => {
        const selected = context(code);
        const modes = await selected.repository.listOffers(userId);
        if (modes.length) {
          const live = modes;
          const standard = live.every((mode) => mode.methods.length === 5)
            ? live
            : await selected.repository.listPublishedStandardRates(userId);
          const applicable = applicableStandardRates(standard, live);
          return {
            gatewayCode: code,
            name: selected.gateway.displayName ?? selected.gateway.service,
            modes: live,
            available: true,
            // Keep the quote and actual payment policy untouched. A five-row
            // display is permitted only if every listed rule is truly applicable.
            displayModes: applicable.length === live.length ? applicable : [],
          };
        }
        return null;
      };
      const offers = [];
      for (let i = 0; i < ready.length; i += 2) {
        const batch = await Promise.allSettled(
          ready.slice(i, i + 2).map(readOffer),
        );
        const failure = batch.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
        offers.push(...batch.map((result) => result.value).filter(Boolean));
      }
      return offers;
    },
    async preview({ gatewayCode, ...input }) {
      const selected = context(gatewayCode);
      if (!gatewayReady(selected.gateway.code, env)) throw unavailable();
      const quote = await selected.service.preview(input);
      return { ...quote, gatewayCode: selected.gateway.code };
    },
    async initiate({ gatewayCode, ...input }) {
      const selected = context(gatewayCode);
      // Existing idempotent replays remain accessible when new initiation is disabled.
      // The lifecycle first checks idempotency and, for new orders, revalidates
      // published pricing, provider configuration and the gateway database row.
      return selected.service.initiate(input);
    },
    overview(input) {
      return context().service.overview(input);
    },
    async getStatus(input) {
      return (
        await ownedContext(input.userId, input.requestId)
      ).service.getStatus(input);
    },
    async refresh(input) {
      return (
        await ownedContext(input.userId, input.requestId)
      ).service.refresh(input);
    },
  });
}
function createPayinWorker(db, { env = process.env } = {}) {
  // Each gateway has its own cursor and provider token. The same worker factory
  // and atomic settlement functions are used. Outstanding orders keep being
  // reconciled even when their gateway is disabled for new payments.
  const workers = [...createPayinContexts(db, { env }).values()].map(
    ({ repository, service, gateway, provider }) =>
      createPg5SettlementWorker({
        repository,
        service,
        gatewayCode: gateway.code,
        canVerify: () => provider.canVerify?.() !== false,
      }),
  );
  return {
    start() {
      for (const worker of workers) worker.start();
    },
    async stop() {
      await Promise.all(workers.map((worker) => worker.stop()));
    },
  };
}
export { createPayinService, createPayinWorker };
