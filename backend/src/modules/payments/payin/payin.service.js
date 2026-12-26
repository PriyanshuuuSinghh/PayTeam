import { createGatewayHealth } from "./gatewayHealth.js";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import ApiError from "../../../utils/ApiError.js";
import { isDeepStrictEqual } from "node:util";
import { gatewayCodes, getPayinGateway, gatewayReady, withPayinMinimum } from "./payinGateways.js";
import { createPayinRepository, paymentProjectionFields } from "./payin.repository.js";
import { createPayinLifecycle, projectPayment } from "./payinLifecycle.service.js";
import { coinsCreditedSql, decimalCoins } from "../shared/customerDashboard.js";
import { createCustomerActivityReader } from "../shared/customerActivity.js";
import { createPayinSettlementWorker } from "./settlementWorker.js";

// API and worker contexts in this process share only in-flight verification promises.
const gatewayHealth = createGatewayHealth(getRedisClient, () => getRedisConfig().keyPrefix);
const verificationByDatabase = new WeakMap();

function createPayinContexts(db, { env = process.env, verifyPayoutClearingEvidence, health = gatewayHealth } = {}) {
  env = withPayinMinimum(env);
  if (!verificationByDatabase.has(db)) verificationByDatabase.set(db, new Map());
  const inFlightVerification = verificationByDatabase.get(db);
  return new Map(gatewayCodes.map(code => {
    const gateway = getPayinGateway(code);
    const repository = createPayinRepository(db, { env, verifyPayoutClearingEvidence, gatewayCode: code, overviewAcrossGateways: code === "SILVER_PG_5" });
    const provider = gateway.provider({ env });
    const service = createPayinLifecycle({ repository, provider, env, gatewayCode: code, health, inFlightVerification });
    return [code, { repository, service, gateway, provider }];
  }));
}
// Only disclose standard rates as payable when the actual hosted policy uses
// them, or its explicit uniform pricing applies the very same rules to every method.
export function applicableStandardRates(published, live) {
  if (!published.length || !live.length) return [];
  const rules = ({ operator, ...rest }) => rest;
  return live.flatMap(mode => {
    const standard = published.find(item => item.settlementType === mode.settlementType);
    if (!standard || standard.methods.length !== 5 || !mode.methods.length) return [];
    const identical = mode.uniformPricing === true &&
      mode.methods.every(method => isDeepStrictEqual(rules(method), rules(mode.methods[0]))) &&
      standard.methods.every(method => isDeepStrictEqual(rules(method), rules(mode.methods[0])));
    const exact = mode.methods.length === 5 && standard.methods.every(method => {
      const match = mode.methods.find(item => item.operator.code === method.operator.code);
      return match && isDeepStrictEqual(rules(method), rules(match));
    });
    return identical || exact ? [{ ...mode, methods: standard.methods }] : [];
  });
}
function createPayinService(db, { env = process.env, verifyPayoutClearingEvidence, health = gatewayHealth, contexts = createPayinContexts(db, { env, verifyPayoutClearingEvidence, health }) } = {}) {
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
    const [[row]] = await db.execute(`SELECT ${paymentProjectionFields} FROM payment_transactions
      WHERE user_id=CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id=? LIMIT 1`, [userId, requestId]);
    const selected = row && contexts.get(row.gateway_code);
    if (!selected) throw notFound();
    return { selected, row };
  }
  const readActivity = createCustomerActivityReader({ db, gatewayCodes, paymentFields: paymentProjectionFields, projectPayment, authorize: userId => context().repository.readCustomer(userId) });
  return Object.freeze({
    activity: readActivity,
    async dashboardBalances({ userId }) {
      validateOwner(userId);
      const { repository } = context();
      await repository.readCustomer(userId);
      return repository.walletBalances(userId);
    },
    async walletSummary({ userId }) {
      validateOwner(userId);
      const { repository } = context();
      await repository.readCustomer(userId);
      const [balances, [[rewards]]] = await Promise.all([
        repository.walletBalances(userId),
        db.execute(`SELECT ${coinsCreditedSql(gatewayCodes.map(() => "?").join(","))} AS coinsCredited`, [userId, ...gatewayCodes]),
      ]);
      return { ...balances, coinsCredited: decimalCoins(rewards.coinsCredited) };
    },
    async listGateways({ userId }) {
      validateOwner(userId);
      await context().repository.customerFor(userId);
      const ready = gatewayCodes.filter(code => gatewayReady(code, withPayinMinimum(env)));
      const readOffer = async code => {
        if (!(await health.available(code))) return null;
        const selected = context(code);
        const modes = await selected.repository.listOffers(userId);
        if (modes.length) {
          const live = modes;
          // A non-uniform mode with fewer/more than five methods can never
          // produce the complete standard display. Avoid the extra SQL read.
          const complete = live.every(mode => mode.methods.length === 5);
          const displayPossible = live.every(mode => mode.methods.length === 5 || mode.uniformPricing === true);
          const standard = complete ? live : displayPossible ? await selected.repository.listPublishedStandardRates(userId) : [];
          const applicable = applicableStandardRates(standard, live);
          return {
            gatewayCode: code, name: selected.gateway.displayName ?? selected.gateway.service,
            modes: live, available: true,
            // Keep the quote and actual payment policy untouched. A five-row
            // display is permitted only if every listed rule is truly applicable.
            displayModes: applicable.length === live.length ? applicable : [],
          };
        }
        return null;
      };
      const offers = [];
      for (let i = 0; i < ready.length; i += 2) {
        const batch = await Promise.allSettled(ready.slice(i, i + 2).map(readOffer));
        const failure = batch.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
        offers.push(...batch.map(result => result.value).filter(Boolean));
      }
      return offers;
    },
    async preview({ gatewayCode, ...input }) {
      const selected = context(gatewayCode);
      if (!gatewayReady(selected.gateway.code, withPayinMinimum(env))) throw unavailable();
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
    async getStatus(input) {
      const { selected, row } = await ownedContext(input.userId, input.requestId);
      return selected.service.getStatus(input, row);
    },
    async refreshForReconciliation(input) {
      const { selected, row } = await ownedContext(input.userId, input.requestId);
      return selected.service.refreshForReconciliation(input, row);
    },
    async refresh(input) {
      const { selected, row } = await ownedContext(input.userId, input.requestId);
      return selected.service.refresh(input, row);
    },
  });
}
function createPayinWorker(db, { env = process.env, verifyPayoutClearingEvidence } = {}) {
  // Each gateway has its own cursor and provider token. The same worker factory
  // and atomic settlement functions are used. Outstanding orders keep being
  // reconciled even when their gateway is disabled for new payments.
  const workers = [...createPayinContexts(db, { env, verifyPayoutClearingEvidence }).values()].map(({ repository, service, gateway, provider }) => createPayinSettlementWorker({ repository, service, gatewayCode: gateway.code, canVerify: () => provider.canVerify?.() !== false && provider.statusConfigured() }));
  return { start() { for (const worker of workers) worker.start(); }, async stop() { await Promise.all(workers.map(worker => worker.stop())); } };
}
export { createPayinService, createPayinWorker };
