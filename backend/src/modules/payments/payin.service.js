import ApiError from "../../utils/ApiError.js";
import { isDeepStrictEqual } from "node:util";
import { gatewayCodes, getPayinGateway, gatewayReady } from "./payinGateways.js";
import { createSilverPg5Repository } from "./shared/payin.repository.js";
import { createSilverPg5Service } from "./shared/payinLifecycle.service.js";
import { createPg5SettlementWorker } from "./shared/settlementWorker.js";

// The existing PG5 factory is a gateway-scoped shared lifecycle, not a second engine.
function createPayinContexts(db, { env = process.env } = {}) {
  return new Map(gatewayCodes.map(code => {
    const gateway = getPayinGateway(code);
    const repository = createSilverPg5Repository(db, { env, gatewayCode: code, overviewAcrossGateways: code === "SILVER_PG_5" });
    const service = createSilverPg5Service({ repository, provider: gateway.provider({ env }), env, gatewayCode: code });
    return [code, { repository, service, gateway }];
  }));
}
// Compare the disclosed pricing rules, not display order or loading limits.
function samePublishedRates(published, live) {
  if (!published.length || published.length !== live.length) return false;
  const signature = ({ methods }) => methods.map(({ operator, ...rules }) => ({ code: operator.code, ...rules }))
    .sort((a, b) => a.code.localeCompare(b.code));
  return published.every(mode => {
    const match = live.find(item => item.settlementType === mode.settlementType);
    return match && isDeepStrictEqual(signature(mode), signature(match));
  });
}
function createPayinService(db, { env = process.env, contexts = createPayinContexts(db, { env }) } = {}) {
  const unsupported = () => new ApiError(400, "Unsupported payment gateway", [], "PAYIN_GATEWAY_INVALID");
  const unavailable = () => new ApiError(503, "Payment gateway is unavailable", [], "PG5_UNAVAILABLE");
  const notFound = () => new ApiError(404, "Payment not found", [], "PG5_NOT_FOUND");
  function context(code = "SILVER_PG_5") {
    const selected = contexts.get(code);
    if (!selected) throw unsupported();
    return selected;
  }
  function validateOwner(userId) {
    if (typeof userId !== "string" || !/^[1-9]\d{0,19}$/.test(userId) || BigInt(userId) > 18446744073709551615n) throw new ApiError(401, "Authentication required");
  }
  async function ownedContext(userId, requestId) {
    validateOwner(userId);
    if (typeof requestId !== "string" || !/^[A-Za-z0-9._:-]{8,64}$/.test(requestId)) throw new ApiError(400, "Invalid payment reference");
    const [[row]] = await db.execute("SELECT gateway_code FROM payment_transactions WHERE user_id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id=? LIMIT 1", [userId, requestId]);
    const selected = row && contexts.get(row.gateway_code);
    if (!selected) throw notFound();
    return selected;
  }
  return Object.freeze({
    async listGateways({ userId }) {
      validateOwner(userId);
      // Explicitly enforce customer eligibility even if all gateways are disabled.
      await context().repository.customerFor(userId);
      const offers = [];
      for (const code of gatewayCodes) {
        const ready = gatewayReady(code, env);
        const preparing = !ready && code === "PREMIUM_PG_3" && env.NIXASOFT_PREMIUM_PG3_ENABLED === "false";
        if (!ready && !preparing) continue;
        const selected = context(code);
        const modes = await selected.repository.listOffers(userId, { preparationOnly: preparing });
        const publishedModes = await selected.repository.listPublishedStandardRates(userId, { preparationOnly: preparing });
        if (modes.length || publishedModes.length) {
          const available = !preparing && modes.length > 0;
          const publishedRatesActive = available && samePublishedRates(publishedModes, modes);
          offers.push({ gatewayCode: code, name: selected.gateway.displayName ?? selected.gateway.service, modes,
            available, ...(publishedModes.length ? { publishedModes, publishedRatesActive } : {}) });
        }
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
    overview(input) { return context().service.overview(input); },
    async getStatus(input) { return (await ownedContext(input.userId, input.requestId)).service.getStatus(input); },
    async refresh(input) { return (await ownedContext(input.userId, input.requestId)).service.refresh(input); },
  });
}
function createPayinWorker(db, { env = process.env } = {}) {
  // Each gateway has its own cursor and provider token. The same worker factory
  // and atomic settlement functions are used. Outstanding orders keep being
  // reconciled even when their gateway is disabled for new payments.
  const workers = [...createPayinContexts(db, { env }).values()].map(({ repository, service }) => createPg5SettlementWorker({ repository, service }));
  return { start() { for (const worker of workers) worker.start(); }, async stop() { await Promise.all(workers.map(worker => worker.stop())); } };
}
export { createPayinService, createPayinWorker };
