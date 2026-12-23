import { pg5WorkerDiagnostic } from "../src/modules/payments/payin/pg5Diagnostics.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedKycRows } from "../src/modules/kyc/productionKyc.fixture.js";
import { createHash } from "node:crypto";
import { createSilverPg5Provider } from "../src/modules/payments/payin/providers/pg5.provider.js";
import { createSilverPg1Provider } from "../src/modules/payments/payin/providers/pg1.provider.js";
import { createSilverPg2Provider } from "../src/modules/payments/payin/providers/pg2.provider.js";
import { createSilverPg3Provider } from "../src/modules/payments/payin/providers/pg3.provider.js";
import { createPayinRepository } from "../src/modules/payments/payin/payin.repository.js";
import { buildPg5Calculation } from "../src/modules/payments/payin/payinPricing.js";
import { createPayinLifecycle } from "../src/modules/payments/payin/payinLifecycle.service.js";
import { createPayinService } from "../src/modules/payments/payin/payin.service.js";
import { getPayinGateway } from "../src/modules/payments/payin/payinGateways.js";
import { hashIdempotencyPayload } from "../src/modules/payments/paymentIdempotency.js";

const env = { NIXASOFT_SILVER_PG_5_ENABLED: "true", NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-unit-token",
  NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.example", NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.example/return",
  NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "synthetic-pg5-service" };
const productionPolicyEnv = { PAYTEAM_SILVER_PG5_ROUTES_ENABLED:"true", PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED:"true",
  PAYTEAM_PG5_MIN_AMOUNT:"10", PAYTEAM_PG5_MAX_AMOUNT:"5000", PAYTEAM_PG5_T1_MIN_DELAY_HOURS:"24", PAYTEAM_PG5_PROVIDER_MODE_MAP:'{"UPI":"UPI"}' };
const userId = "52", requestId = "PG5-test-order-0001", idempotencyKey = "PG5-idem-key-0001", orderId = "PROVIDER-ORDER-1";
const input = { userId, amount: "100.00", idempotencyKey };
const formatStoredAmount = value => `${BigInt(value)/100n}.${String(BigInt(value)%100n).padStart(2,"0")}`;
const customer = { schemeId: "7", name: "Test Customer", email: "test@example.com", mobile: "+919999999999" };
const pricingRow = { versionId: "9", versionNumber: 1, serviceCode: "Silver 5", operatorCode: "PG5_CHECKOUT",
  approved: 1, configured: 1, charge: { type: "flat", value: "8.00" }, cashback: { type: "disabled" },
  commission: { type: "percentage", value: "2.00" }, instantCharge: null, coinsMultiplier: "0.5000" };
const calculation = buildPg5Calculation("7", "31", "32", pricingRow, "100.00");
const evidence = { status: "SUCCESS", requestId, orderId, amount: "100.00", utr: "UTR-TEST", paymentMode: "UPI", charges: "3.00", settlementAmount: "97.00" };

// In-memory SQL test double. It checks the repository's SQL parameters, not real
// InnoDB locking or schema installation. Transactions are serialized for tests.
function fixture({ verified = () => true, activePayoutReservations = [], startingBalance = "10.00", eligible = true, pricingEligible = true, gatewayAvailable = true, initiation = "PENDING", status = "SUCCESS", failAt = null, providerError = false, settings = env, calculationOverride = {}, owner = userId, paymentMode = "UPI", availableFunding = "100000", elapsedSeconds = 86400, policyEnv = productionPolicyEnv, hostedOperators = null, differingRates = false, operatorRates = {}, settlementAmount = undefined, statusDetails = {}, statusHttpError = null, gatewayCode = "SILVER_PG_5" } = {}) {
  const serviceCode = gatewayCode === "SILVER_PG_1" ? "Silver 1" : gatewayCode === "SILVER_PG_2" ? "Diamond 3" : gatewayCode === "SILVER_PG_3" ? "Silver 2" : "Silver 5";
  const endpoint = gatewayCode === "SILVER_PG_1" ? "nixa-silver-1" : gatewayCode === "SILVER_PG_2" ? "nixa-silver-2" : gatewayCode === "SILVER_PG_3" ? "nixa-silver-3" : "nixa-silver-5";
  let state = { payment: null, balance: startingBalance, ledger: [], points: [], coins: [], events: [], availableFunding, fundingEvents: [] };
  let tail = Promise.resolve();
  const trace = [], network = [];
  const row = () => state.payment ? { ...state.payment, checkout_issued: Number(state.events.some(e => e[2] === "PENDING" && e[3] === "PG5_INITIATION_RESPONSE")) } : null;
  async function execute(sql, args = []) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    trace.push({ sql: normalized, args });
    if (normalized.startsWith("SELECT decision.reason")) return [[{ review: null }]];
    if (normalized.startsWith("SELECT v.verification_type AS kind")) {
      assert.equal(args[0], state.payment?.user_id ?? owner);
      return verified() ? verifiedKycRows() : [[]];
    }
    if (normalized.startsWith("SELECT CAST(w.mainbalance AS CHAR) AS balance")) {
      assert.deepEqual(args.slice(0, 2), [gatewayCode, "PG5_HOSTED_METHODS_V2"]);
      assert.match(normalized, /p\.user_id\s*=\s*u\.id/);
      assert.match(normalized, /p\.status\s*=\s*'SUCCESS'/);
      assert.match(normalized, /p\.reconciliation_required\s*=\s*0/);
      assert.match(normalized, /=\s*'T_PLUS_1'/);
      assert.match(normalized, /IN\s*\('AWAITING_FUNDS'\s*,\s*'AWAITING_RELEASE'\)/);
      if (args[2] !== owner) return [[]];
      const p = state.payment;
      const outstanding = p?.status === "SUCCESS" && !Number(p.reconciliation_required) &&
        p.calculation_snapshot?.policy === "PG5_HOSTED_METHODS_V2" && p.calculation_snapshot?.settlementType === "T_PLUS_1" &&
        p.provider_response?.source === "check-status" && p.provider_response?.status === "SUCCESS" && ["AWAITING_FUNDS", "AWAITING_RELEASE"].includes(p.provider_response?.settlementStatus);
      return [[{ balance: state.balance, settlementPaise: outstanding ? p.wallet_credit_paise : "0" }]];
    }
    if (normalized.includes("ORDER BY id DESC LIMIT 20")) return [state.payment?.user_id === args[0] && state.payment?.gateway_code === args[1] ? [row()] : []];
    if (failAt === "status-update" && (normalized.startsWith("UPDATE payment_transactions SET status = ?, provider_response") || normalized.startsWith("UPDATE payment_transactions SET status='SUCCESS', provider_response="))) {
      throw Object.assign(Error("synthetic private status update failure"), { code: "ER_LOCK_DEADLOCK" });
    }
    if (normalized.includes("FROM payout_reservations")) return [activePayoutReservations.map(amount_paise => ({ amount_paise }))];
    if (failAt === "ledger" && normalized.startsWith("INSERT INTO wallet_ledger_entries")) throw Error("synthetic DB failure");
    if (failAt === "coin-ledger" && normalized.startsWith("INSERT INTO coin_ledger_entries")) throw Error("synthetic coin-ledger failure");
    if (normalized.startsWith("SELECT u.name")) return [eligible && args[0] === owner ? [{ ...customer }] : []];
    if (normalized.startsWith("SELECT CAST(service.id AS CHAR) AS serviceId")) {
      if (normalized.includes("op.code <> 'PG5_CHECKOUT'")) {
        const deferred = normalized.includes("AND op.code IN (?, ?, ?, ?, ?)");
        assert.deepEqual(args, [serviceCode, gatewayCode, endpoint, "7", ...(deferred ? ["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"] : [])]);
        if (deferred) assert.ok(!normalized.includes("mapping.status = 1"));
        assert.match(normalized, /op.code <> 'PG5_CHECKOUT'/);
        return [pricingEligible ? (hostedOperators ?? [{ serviceId:"31", operatorId:"32", operatorCode:"UPI", operatorName:"UPI" }]) : []];
      }
      assert.deepEqual(args, ["Silver 5", "PG5_CHECKOUT", "SILVER_PG_5", "7"]);
      assert.match(normalized, /g.callback_auth_confirmed = 1/);
      assert.match(normalized, /FOR SHARE$/);
      return [pricingEligible ? [{ serviceId: "31", operatorId: "32" }] : []];
    }
    if (normalized.startsWith("SELECT CAST(version.id AS CHAR) AS versionId")) {
      if (normalized.includes("mapping.operator_id IN (")) {
        const operators = hostedOperators ?? [{ operatorId: "32", operatorCode: "UPI" }];
        assert.deepEqual(args, ["31", ...operators.map(op => op.operatorId), "7"]);
        assert.match(normalized, /FOR SHARE$/);
        return [operators.map(op => ({ ...pricingRow, serviceCode, operatorId: op.operatorId,
          operatorCode: op.operatorCode, instantCharge: { type: "percentage", value: "1" },
          ...(hostedOperators && policyEnv.APP_ENV === "development" ? { approved: 0, commission: { type: "disabled" } } : {}),
          ...(differingRates && op.operatorId === "33" ? { charge: { type: "flat", value: "7.00" } } : {}),
          ...operatorRates[op.operatorCode] }))];
      }
      if (hostedOperators && trace.some(item => item.sql?.includes("op.code <> 'PG5_CHECKOUT'"))) {
        const op=hostedOperators.find(item=>item.operatorId===args[1]);
        assert.ok(op);
        return [[{...pricingRow,serviceCode,operatorCode:op.operatorCode,instantCharge:{type:"percentage",value:"1"},...(policyEnv.APP_ENV === "development" ? {approved:0,commission:{type:"disabled"}} : {}),...(differingRates && op.operatorId==="33" ? {charge:{type:"flat",value:"7.00"}} : {})}]];
      }
      assert.deepEqual(args, ["31", "32", "7"]);
      assert.match(normalized, /LIMIT 2 FOR SHARE$/);
      return [[{ ...pricingRow, serviceCode, ...(trace.some(item => item.sql?.includes("op.code <> 'PG5_CHECKOUT'")) ? {operatorCode:"UPI", instantCharge:{type:"percentage",value:"1"}} : {}) }]];
    }
    if (normalized.startsWith("SELECT CAST(p.id AS CHAR) AS id")) {
      assert.equal(args[0],gatewayCode); assert.equal(args[2],"PG5_HOSTED_METHODS_V2"); assert.equal(args[3],"PG5_PROVIDER_SETTLED_V1");
      assert.match(normalized,/ORDER BY p.id LIMIT 10$/);
      const p=state.payment;
      if(!p || BigInt(p.id)<=BigInt(args[1]) || p.calculation_snapshot?.fundingPolicy!==args[3]) return [[]];
      const release=normalized.includes("INTERVAL 24 HOUR");
      const eligible=release ? p.status==="SUCCESS" && !Number(p.reconciliation_required) && p.provider_response?.settlementStatus==="AWAITING_RELEASE" && elapsedSeconds>=86400 : p.status==="PENDING";
      return [eligible ? [{id:p.id,userId:p.user_id,requestId:p.request_id}] : []];
    }
    if (normalized.includes("TIMESTAMPDIFF(SECOND, completed_at, UTC_TIMESTAMP(3))")) {
      return [state.payment?.request_id === args[0] && state.payment.gateway_code === args[1] ? [{ ...row(), elapsedSeconds }] : []];
    }
    if (normalized.startsWith("SELECT CAST(id AS CHAR) AS id")) {
      const byKey = normalized.includes("AND idempotency_key = ?");
      return [state.payment && args[0] === state.payment.user_id && args[1] === (byKey ? state.payment.idempotency_key : state.payment.request_id) ? [row()] : []];
    }
    if (normalized.startsWith("INSERT INTO payment_transactions")) {
      if (state.payment) throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
      assert.equal(args.length, 15);
      const [reference, key, hash, owner, schemeId, version, gateway, requested, payable, credit, cashback, points, coins] = args;
      assert.equal(schemeId, "7"); assert.equal(version, "9");
      state.payment = { id: "1", user_id: owner, request_id: reference, idempotency_key: key, idempotency_payload_hash: hash,
        gateway_code: gateway, requested_amount_paise: requested, payable_amount_paise: payable, wallet_credit_paise: credit,
        cashback_paise: cashback, reward_points: points, coins_earned: coins, status: "INITIATED", currency: "INR", provider_order_id: null,
        payment_link: null, reconciliation_required: 1, calculation_snapshot: JSON.parse(args[14]), provider_response: null };
      assert.equal(JSON.parse(args[14]).schemeVersion.id, "9");
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith("INSERT INTO payment_state_events")) { state.events.push(args); return [{ affectedRows: 1 }]; }
    if (normalized.startsWith("UPDATE payment_transactions SET status = ?, provider_request_id")) {
      Object.assign(state.payment, { status: args[0], provider_order_id: args[2], payment_link: args[3], reconciliation_required: 0 });
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith("UPDATE payment_transactions SET status='PENDING', provider_request_id=")) {
      Object.assign(state.payment, { status: "PENDING", provider_order_id: args[1] });
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith("UPDATE payment_transactions SET reconciliation_required = 1")) {
      if (state.payment && (["INITIATED", "PENDING"].includes(state.payment.status) || normalized.includes("WHERE id = CAST"))) state.payment.reconciliation_required = 1;
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith("SELECT CAST(available_paise AS CHAR)")) return [[{availablePaise:state.availableFunding}]];
    if (normalized.startsWith("UPDATE pg5_instant_funding")) {state.availableFunding=args[0];return [{affectedRows:1}];}
    if (normalized.startsWith("INSERT INTO pg5_funding_events")) {
      if(state.fundingEvents.some(e=>e[4]===args[4]))throw Object.assign(Error("duplicate"),{code:"ER_DUP_ENTRY"});
      state.fundingEvents.push(args);return [{affectedRows:1}];
    }
    if (normalized.startsWith("SELECT CAST(amount_paise AS CHAR) AS amount FROM pg5_funding_events")) return [state.fundingEvents.filter(e=>e[4]===args[1]&&e[2]==="RESERVE").map(e=>({amount:e[3]}))];
    if (normalized.startsWith("UPDATE payment_transactions SET status='SUCCESS', provider_response=")) {
      Object.assign(state.payment,{status:"SUCCESS",provider_response:JSON.parse(args[0]),reconciliation_required:args[1],wallet_credit_paise:args[2],coins_earned:args[3],utr:args[4],payment_method:args[5],payment_link:null});return [{affectedRows:1}];
    }
    if (normalized.startsWith("SELECT CAST(mainbalance AS CHAR)")) return [[{ mainbalance: state.balance }]];
    if (normalized.startsWith("INSERT INTO wallet_ledger_entries")) { state.ledger.push(args); return [{ affectedRows: 1 }]; }
    if (normalized.startsWith("INSERT INTO reward_ledger_entries")) { state.points.push(args); return [{ affectedRows: 1 }]; }
    if (normalized.startsWith("INSERT INTO coin_ledger_entries")) { state.coins.push(args); return [{ affectedRows: 1 }]; }
    if (normalized.startsWith("UPDATE user_wallets SET mainbalance")) { state.balance = args[0]; return [{ affectedRows: 1 }]; }
    if (normalized.startsWith("UPDATE payment_transactions SET provider_response=? WHERE")) {
      state.payment.provider_response=JSON.parse(args[0]);return [{affectedRows:1}];
    }
    if (normalized.startsWith("UPDATE payment_transactions SET provider_response = ?, reconciliation_required = 1")) {
      Object.assign(state.payment, { provider_response: JSON.parse(args[0]), reconciliation_required: 1 });
      return [{affectedRows:1}];
    }
    if (normalized.startsWith("UPDATE payment_transactions SET status = ?, provider_response")) {
      const reconciliation = normalized.includes("reconciliation_required = ?") ? args[2] : 0;
      Object.assign(state.payment, { status: args[0], reconciliation_required: reconciliation });
      return [{ affectedRows: 1 }];
    }
    throw Error(`Unexpected SQL: ${normalized}`);
  }
  const db = { execute, async getConnection() {
    let release, snapshot;
    const waiting = tail; tail = new Promise(resolve => { release = resolve; }); await waiting;
    return { execute, async beginTransaction() { snapshot = structuredClone(state); trace.push({ sql: "BEGIN" }); },
      async commit() { trace.push({ sql: "COMMIT" }); }, async rollback() { state = snapshot; trace.push({ sql: "ROLLBACK" }); }, release, destroy: release };
  } };
  const repository = createPayinRepository(db,{env:policyEnv,gatewayCode});
  const calculator = { async calculate(args) {
    if (args.context.settlementType !== undefined) return repository.calculate(args);
    assert.deepEqual(args, { customerId: userId, serviceCode: "ADD_MONEY", requestedAmount: "100.00", context: { gatewayCode: "SILVER_PG_5" } });
    return { ...calculation, ...calculationOverride, selectedGateway: { ...calculation.selectedGateway, operationallyAvailable: gatewayAvailable } };
  } };
  const provider = (gatewayCode === "SILVER_PG_1" ? createSilverPg1Provider : gatewayCode === "SILVER_PG_2" ? createSilverPg2Provider : gatewayCode === "SILVER_PG_3" ? createSilverPg3Provider : createSilverPg5Provider)({ env: settings, fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body); network.push({ url, body });
    if (url.endsWith(endpoint)) {
      assert.equal(state.payment.status, "INITIATED");
      assert.ok(trace.some(item => item.sql === "COMMIT"), "initiation must follow a committed transaction");
      if (providerError) throw Error("synthetic network timeout");
      return new Response(JSON.stringify({ statuscode: initiation === "FAILED" ? "TXF" : "TXN", order_id: orderId,
        amount: body.amount, payment_link: initiation === "FAILED" ? "" : "https://checkout.example/pay/1" }));
    }
    assert.equal(url, "https://api.nixasoft.in/api/service/check-status");
    if (statusHttpError) return new Response(JSON.stringify(statusHttpError.body), { status: statusHttpError.status });
    if (providerError === true) return new Response(JSON.stringify({ status: "ERR", message: "Transaction not found" }), { status: 404 });
    return new Response(JSON.stringify({ ...evidence, amount: formatStoredAmount(state.payment.payable_amount_paise), status, service: gatewayCode === "SILVER_PG_1" ? settings.NIXASOFT_SILVER_PG_1_STATUS_SERVICE : gatewayCode === "SILVER_PG_2" ? settings.NIXASOFT_SILVER_PG_2_STATUS_SERVICE : gatewayCode === "SILVER_PG_3" ? "Silver-3" : env.NIXASOFT_SILVER_PG_5_STATUS_SERVICE,
      mode: paymentMode, ...statusDetails, settlement_amount: settlementAmount === undefined ? (state.payment.calculation_snapshot.fundingPolicy ? formatStoredAmount(state.payment.payable_amount_paise) : "97.00") : settlementAmount }));
  } });
  const service = createPayinLifecycle({ repository, calculator, provider, requestId: () => requestId,
    env: { ...settings, ...policyEnv }, gatewayCode });
  return { service, repository, provider, db, network, trace, state: () => state };
}

test("persists an eligible scheme-priced order before calling PG5; TXN remains pending", async () => {
  const f = fixture();
  const result = await f.service.initiate(input);
  assert.equal(result.status, "PENDING"); assert.equal(result.amount, "100.00"); assert.equal(result.payment_url, "https://checkout.example/pay/1");
  assert.equal(result.providerOrderId, orderId); assert.equal(result.bankReference, null);
  assert.equal(result.walletCredit, "92.00"); assert.equal(result.cashback, "0.00");
  assert.equal(result.coinsEarned, "50.000000");
  assert.deepEqual(f.network[0].body, { beneficiaryName: customer.name, mobileNumber: customer.mobile.slice(3), emailId: customer.email,
    amount: "100.00", redirectUrl: `${env.NIXASOFT_ADD_MONEY_REDIRECT_URL}?requestId=${requestId}`, requestId });
  assert.equal(f.state().balance, "10.00"); assert.equal(f.state().ledger.length, 0); assert.equal(f.state().coins.length, 0);
  assert.deepEqual(f.state().events.map(e => e[2]), ["INITIATED", "PENDING"]);
  assert.ok(!JSON.stringify(f.state()).includes(customer.email));
});
test("ineligible customer, changed scheme, or unavailable PG stops before any provider request", async () => {
  for (const [opts, code] of [[{ eligible: false }, "PG5_CUSTOMER_INELIGIBLE"], [{ pricingEligible: false }, "PG5_PRICING_CHANGED"], [{ gatewayAvailable: false }, "PG5_UNAVAILABLE"], [{ settings: { ...env, NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "" } }, "PG5_UNAVAILABLE"]]) {
    const f = fixture(opts); await assert.rejects(f.service.initiate(input), { code }); assert.equal(f.network.length, 0); assert.equal(f.state().payment, null);
  }
});
test("rejects added-on charges, inconsistent net credit and zero net credit before calling PG5", async () => {
  for (const calculationOverride of [{ totalCustomerPayable: "108.00" }, { netMainWalletCredit: "100.00" },
    { netMainWalletCredit: "0.00", totalCharges: "100.00" }]) {
    const f = fixture({ calculationOverride });
    await assert.rejects(f.service.initiate(input), { code: "PG5_PRICING_CHANGED" });
    assert.equal(f.network.length, 0); assert.equal(f.state().payment, null);
  }
});
test("repeated and concurrent identical keys do not create another provider order", async () => {
  const f = fixture();
  const [first, second] = await Promise.all([f.service.initiate(input), f.service.initiate(input)]);
  assert.equal([first, second].filter(x => x.replayed).length, 1); assert.equal(f.network.length, 1);
  const replay = await f.service.initiate({ ...input, amount: "100" }); assert.equal(replay.replayed, true); assert.equal(f.network.length, 1);
  await assert.rejects(f.service.initiate({ ...input, amount: "101.00" }), { code: "IDEMPOTENCY_KEY_REUSED" });
});
test("ambiguous network outcome retains INITIATED and never automatically re-sends the order", async () => {
  const f = fixture({ providerError: true });
  await assert.rejects(f.service.initiate(input), { code: "PG5_RECONCILIATION_REQUIRED", paymentRequestId: requestId });
  const replay = await f.service.initiate(input); assert.equal(replay.status, "INITIATED"); assert.equal(replay.reconciliation_required, true); assert.equal(replay.payment_url, null);
  f.state().payment.created_at = new Date();
  const waiting = await f.service.refresh({ userId, requestId });
  assert.equal(waiting.status, "INITIATED");
  assert.ok(waiting.verificationRetryAfterSeconds > 0);
  assert.equal(waiting.payment_url, null); assert.equal(waiting.providerOrderId, null);
  assert.equal(f.network.length, 1);
  assert.equal(f.state().ledger.length, 0);
  f.state().payment.created_at = new Date(Date.now() - 180000);
  const checked = await f.service.refresh({ userId, requestId });
  assert.equal(checked.status, "INITIATED"); assert.equal(checked.providerLookup, "NOT_FOUND");
  assert.equal(f.state().payment.status, "INITIATED"); assert.equal(f.state().ledger.length, 0);
  assert.equal(f.network.length, 2); assert.equal(f.network.filter(call => call.url.endsWith("nixa-silver-5")).length, 1);
});
test("ambiguous initiation with a real matching provider order is recovered and credited once", async () => {
  const f = fixture({ providerError: "response_lost" });
  await assert.rejects(f.service.initiate(input), { code: "PG5_RECONCILIATION_REQUIRED" });
  f.state().payment.created_at = new Date(Date.now() - 180000);
  const result = await f.service.refresh({ userId, requestId });
  assert.equal(result.status, "SUCCESS"); assert.equal(f.state().payment.provider_order_id, orderId);
  await f.service.refresh({ userId, requestId });
  assert.equal(f.state().ledger.length, 1); assert.equal(f.network.length, 2);
});
test("confirmed initiation TXF is terminal and never credits the wallet", async () => {
  const f = fixture({ initiation: "FAILED" }); const result = await f.service.initiate(input);
  assert.equal(result.status, "FAILED"); assert.equal(result.payment_url, null); assert.equal(f.state().ledger.length, 0);
  assert.equal(result.providerOrderId, orderId);
  assert.equal((await f.service.refresh({ userId, requestId })).status, "FAILED"); assert.equal(f.network.length, 1);
});
test("status lookup is owner scoped, no browser supplied amount or order ID is used", async () => {
  const f = fixture(); await f.service.initiate(input);
  await assert.rejects(f.service.getStatus({ userId: "99", requestId }), { code: "PG5_NOT_FOUND" });
  await assert.rejects(f.service.refresh({ userId: "99", requestId }), { code: "PG5_NOT_FOUND" });
  assert.equal((await f.service.getStatus({ userId, requestId })).payment_url, null); assert.equal(f.network.length, 1);
  await f.service.refresh({ userId, requestId, amount: "9999", orderId: "spoof" });
  assert.deepEqual(f.network[1].body, { requestId });
});
test("eligibility changes allow status recovery but hold success until a fresh authorized credit", async () => {
  for (const status of ["PENDING", "FAILED", "SUCCESS"]) {
    let approved = true;
    const f = fixture({ status, verified: () => approved });
    await f.service.initiate(input);
    approved = false;
    const check = () => f.service.refresh({ userId, requestId });
    if (status === "SUCCESS") {
      await assert.rejects(check(), { code: "FINANCIAL_KYC_REQUIRED" });
      assert.equal(f.state().payment.status, "PENDING");
      assert.equal(f.state().payment.reconciliation_required, 1);
    } else {
      assert.equal((await check()).status, status);
    }
    assert.equal(f.network.length, 2);
    assert.equal(f.state().ledger.length, 0);
    assert.equal(f.state().balance, "10.00");
    if (status === "SUCCESS") {
      approved = true;
      assert.equal((await check()).status, "SUCCESS");
      await check();
      assert.equal(f.state().ledger.length, 1);
    }
  }
});

test("only verified success posts shared scheme wallet credit and coins once", async () => {
  const f = fixture(); await f.service.initiate(input);
  const [a, b] = await Promise.all([f.service.refresh({ userId, requestId }), f.service.refresh({ userId, requestId })]);
  assert.equal(a.status, "SUCCESS"); assert.equal(b.status, "SUCCESS"); assert.equal(f.state().balance, "102.00");
  assert.equal(f.network.length, 2, "one checkout and one shared status request");
  assert.equal(f.network.filter(call => call.url.endsWith("check-status")).length, 1);
  assert.deepEqual(f.state().ledger.map(x => x.slice(1, 5)), [["CREDIT", "92.00", "10.00", "102.00"]]);
  assert.equal(f.state().ledger[0][6], createHash("sha256").update(`${requestId}:add-money`).digest("hex"));
  assert.equal(f.state().points.length, 0);
  assert.equal(f.state().coins.length, 1); assert.equal(f.state().coins[0][2], "50.000000");
  assert.deepEqual(f.state().events.map(x => x[2]), ["INITIATED", "PENDING", "SUCCESS"]);
  await f.service.refresh({ userId, requestId }); assert.equal(f.state().ledger.length, 1); assert.equal(f.state().coins.length, 1);
});
test("pending and failed status checks make no wallet writes", async () => {
  for (const status of ["PENDING", "FAILED"]) {
    const f = fixture({ status }); await f.service.initiate(input);
    assert.equal((await f.service.refresh({ userId, requestId })).status, status); assert.equal(f.state().ledger.length, 0); assert.equal(f.state().coins.length, 0); assert.equal(f.state().balance, "10.00");
  }
});
test("unknown provider status remains unresolved; no credit", async () => {
  const f = fixture({ status: "TXN" }); await f.service.initiate(input);
  await assert.rejects(f.service.refresh({ userId, requestId }), { code: "PG5_RECONCILIATION_REQUIRED" });
  assert.equal(f.state().payment.status, "PENDING"); assert.equal(f.state().payment.reconciliation_required, 1); assert.equal(f.state().ledger.length, 0); assert.equal(f.state().coins.length, 0);
});
test("repository rejects mismatched evidence under lock", async () => {
  const f = fixture(); await f.service.initiate(input);
  await assert.rejects(f.repository.applyVerifiedStatus(userId, requestId, { ...evidence, amount: "1.00" }), { code: "PG5_EVIDENCE_MISMATCH" });
  assert.equal(f.state().payment.status, "PENDING"); assert.equal(f.state().ledger.length, 0);
});
test("ledger failure rolls back all wallet effects and leaves reconciliation required", async () => {
  const f = fixture({ failAt: "ledger" }); await f.service.initiate(input);
  await assert.rejects(f.service.refresh({ userId, requestId }), { code: "PG5_RECONCILIATION_REQUIRED" });
  assert.equal(f.state().payment.status, "PENDING"); assert.equal(f.state().payment.reconciliation_required, 1);
  assert.equal(f.state().ledger.length, 0); assert.equal(f.state().points.length, 0); assert.equal(f.state().coins.length, 0); assert.equal(f.state().balance, "10.00");
  assert.ok(f.trace.some(x => x.sql === "ROLLBACK"));
});
test("conflicting final evidence cannot reverse or duplicate a posted credit", async () => {
  const f = fixture(); await f.service.initiate(input); await f.service.refresh({ userId, requestId });
  const result = await f.repository.applyVerifiedStatus(userId, requestId, { ...evidence, status: "FAILED" });
  assert.equal(result.status, "SUCCESS"); assert.equal(result.reconciliation_required, 1); assert.equal(f.state().ledger.length, 1); assert.equal(f.state().balance, "102.00");
  assert.equal(f.state().coins.length, 1);
});

test("coin-ledger failure rolls back verified settlement atomically", async () => {
  const f = fixture({ failAt: "coin-ledger" }); await f.service.initiate(input);
  await assert.rejects(f.service.refresh({ userId, requestId }), { code: "PG5_RECONCILIATION_REQUIRED" });
  assert.equal(f.state().payment.status, "PENDING");
  assert.equal(f.state().balance, "10.00");
  assert.equal(f.state().ledger.length, 0);
  assert.equal(f.state().points.length, 0);
  assert.equal(f.state().coins.length, 0);
});

test("PG5 uses shared rate, gross-inclusive deduction and coin multiplier; historical commission is ignored", () => {
  const result = buildPg5Calculation("7", "31", "32", { ...pricingRow,
    charge: { type: "percentage", value: "1.5" }, commission: { type: "percentage", value: "2" },
  }, "1000.00");
  assert.equal(result.totalCustomerPayable, "1000.00");
  assert.equal(result.totalCharges, "15.00");
  assert.equal(result.netMainWalletCredit, "985.00");
  assert.equal(result.coinsEarned, "500.000000");
  assert.deepEqual(result.commission, { amount: "0.00", treatment: "NOT_SETTLED" });
});

test("PG5 supports shared slab/flat rates and blocks unapproved instant and cashback fees", () => {
  const slab = { type: "slab", slabs: [{ upTo: "500", type: "flat", value: "5" },
    { upTo: null, type: "percentage", value: "1.5" }] };
  assert.equal(buildPg5Calculation("7", "31", "32", { ...pricingRow, charge: slab }, "1000").netMainWalletCredit, "985.00");
  for (const change of [{ instantCharge: { type: "flat", value: "1" } }, { cashback: { type: "flat", value: "1" } }]) {
    assert.throws(() => buildPg5Calculation("7", "31", "32", { ...pricingRow, ...change }, "100"), { code: "PG5_PRICING_POLICY_UNCONFIRMED" });
  }
  assert.throws(() => buildPg5Calculation("7", "31", "32", { ...pricingRow, approved: 0 }, "100"), { code: "PG5_PRICING_CHANGED" });
  assert.throws(() => buildPg5Calculation("7", "31", "32", { ...pricingRow, charge: { type: "flat", value: "100" } }, "100"), { code: "PG5_PRICING_CHANGED" });
});

test("already-created legacy transactions retain stored cashback and reward settlement", async () => {
  const f = fixture(); await f.service.initiate(input);
  // Simulate a historical persisted payment from before the pricing transition.
  f.state().payment.cashback_paise = "200";
  f.state().payment.reward_points = "20";
  const result = await f.service.refresh({ userId, requestId });
  assert.equal(result.status, "SUCCESS");
  assert.equal(f.state().balance, "104.00");
  assert.equal(f.state().ledger.length, 2);
  assert.equal(f.state().points[0][2], "20");
  assert.equal(f.state().coins.length, 1);
});

 test("PG5 preview is read-only and stale accepted pricing cannot initiate a payment", async () => {
  const f = fixture();
  const quote = await f.service.preview({ userId, amount: "100" });
  assert.equal(quote.amount, "100.00");
  assert.equal(quote.serviceCharge, "8.00");
  assert.equal(quote.walletCredit, "92.00");
  assert.equal(quote.coinsEarned, "50.000000");
  assert.match(quote.pricingFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(f.state().payment, null);
  assert.equal(f.network.length, 0);
  await assert.rejects(f.service.initiate({ ...input, pricingFingerprint: "0".repeat(64) }), { code: "PG5_PREVIEW_STALE" });
  assert.equal(f.state().payment, null);
  assert.equal(f.network.length, 0);
  const payment = await f.service.initiate({ ...input, pricingFingerprint: quote.pricingFingerprint });
  assert.equal(payment.status, "PENDING");
  assert.equal(payment.totalDeductions, "8.00");
  assert.equal(f.network.length, 1);
});


test("provider-settled instant checkout needs no prefunding, settles exact mapped fee once and produces a paid invoice", async () => {
  const f=fixture({availableFunding:"0"});
  const delayed=await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  const instant=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  assert.equal(delayed.methods[0].serviceCharge,"8.00");
  assert.equal(delayed.methods[0].instantCharge,"0.00");
  assert.equal(instant.methods[0].instantCharge,"0.11");
  assert.equal(instant.methods[0].walletCredit,"2.89");
  assert.notEqual(delayed.pricingFingerprint,instant.pricingFingerprint);
  const selection={userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:instant.pricingFingerprint};
  await assert.rejects(f.service.initiate({...selection,pricingFingerprint:delayed.pricingFingerprint}),{code:"PG5_PREVIEW_STALE"});
  assert.equal(f.network.length,0);
  const created=await f.service.initiate(selection);
  assert.equal(created.status,"PENDING"); assert.equal(created.walletCredit,null);
  assert.equal(f.network[0].body.amount,"11.00");
  assert.equal(f.state().availableFunding,"0");
  assert.equal(f.state().fundingEvents.length,0);
  assert.equal(f.state().balance,"10.00");
  const result=await f.service.refresh({userId,requestId});
  assert.equal(result.status,"SUCCESS"); assert.equal(result.settlementStatus,"SETTLED");
  assert.equal(result.walletCredit,"2.89"); assert.equal(result.walletCredited,true);
  assert.equal(f.state().balance,"12.89"); assert.equal(f.state().ledger.length,1); assert.equal(f.state().coins.length,1);
  const again=await f.service.refresh({userId,requestId}); assert.equal(again.settlementStatus,"SETTLED");
  assert.equal(f.network.length,2); assert.equal(f.state().ledger.length,1);
});

test("verified T+1 payment is successful on invoice without premature wallet credit",async()=>{
  const f=fixture(); const quote=await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  const created=await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.equal(created.status,"PENDING");
  assert.equal((await f.service.overview({userId})).settlementBalance,"0.00");
  const result=await f.service.refresh({userId,requestId});
  assert.equal(result.status,"SUCCESS"); assert.equal(result.settlementStatus,"AWAITING_RELEASE"); assert.equal(result.walletCredited,false);
  assert.equal(result.providerOrderId,orderId); assert.equal(result.bankReference,"UTR-TEST");
  assert.equal(result.walletCredit,"3.00"); assert.equal(f.state().balance,"10.00"); assert.equal(f.state().ledger.length,0);
  const wallets=await f.service.overview({userId});
  assert.equal(wallets.balance,"10.00"); assert.equal(wallets.settlementBalance,"3.00");
  await assert.rejects(f.service.overview({userId:"999"}),{code:"PG5_CUSTOMER_INELIGIBLE"});
});

test("confirmed failure does not move funds or credit the wallet",async()=>{
  const f=fixture({status:"FAILED"}); const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  const result=await f.service.refresh({userId,requestId});
  assert.equal(result.status,"FAILED"); assert.equal(f.state().availableFunding,"100000"); assert.equal(f.state().ledger.length,0); assert.equal(f.state().fundingEvents.length,0);
});


test("a different eligible customer can initiate production checkout without an environment user ID", async () => {
  const owner = "99", f = fixture({ owner });
  const quote = await f.service.preview({userId:owner,amount:"101.00",settlementType:"T_PLUS_1"});
  const created = await f.service.initiate({userId:owner,amount:"101.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.equal(created.status,"PENDING"); assert.equal(f.state().payment.user_id,owner);
  assert.equal(f.network[0].body.amount,"101.00");
  await assert.rejects(f.service.getStatus({userId,requestId}),{code:"PG5_NOT_FOUND"});
});

test("unmapped method or insufficient/missing settlement stays pending; no wallet or coin credit",async()=>{
  for (const options of [{paymentMode:"UNMAPPED"},{settlementAmount:"2.88"},{settlementAmount:"11.01"},{settlementAmount:null}]) {
    const f=fixture(options); const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
    await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
    await assert.rejects(f.service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
    const result=await f.service.getStatus({userId,requestId});
    assert.equal(result.status,"PENDING"); assert.equal(result.reconciliation_required,true);
    assert.equal(f.state().balance,"10.00"); assert.equal(f.state().ledger.length,0); assert.equal(f.state().coins.length,0);
  }
});

test("PENDING settlement amount is not proof of success; no wallet credit",async()=>{
  const f=fixture({availableFunding:"0",status:"PENDING"});
  const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  const pending = await f.service.refresh({userId,requestId});
  assert.equal(pending.status,"PENDING");
  assert.equal(pending.reconciliation_required,false);
  assert.equal(pending.canResumeCheckout,true);
  assert.equal(f.state().balance,"10.00"); assert.equal(f.state().ledger.length,0); assert.equal(f.state().fundingEvents.length,0);
});

test("T+1 releases automatically only after 24 hours; concurrent release posts wallet and coins once",async()=>{
  for (const elapsedSeconds of [86399,86400]) {
    const f=fixture({elapsedSeconds}); const quote=await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
    await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
    await f.service.refresh({userId,requestId});
    assert.equal((await f.service.overview({userId})).settlementBalance,"3.00");
    const results=await Promise.all([f.repository.releaseProviderT1({requestId}),f.repository.releaseProviderT1({requestId})]);
    if(elapsedSeconds<86400) {
      assert.deepEqual(results,[false,false]); assert.equal(f.state().ledger.length,0); continue;
    }
    assert.equal(results.filter(Boolean).length,1);
    assert.equal(f.state().balance,"13.00"); assert.equal(f.state().ledger.length,1);assert.equal(f.state().coins.length,1);
    const wallets=await f.service.overview({userId});
    assert.equal(wallets.balance,"13.00"); assert.equal(wallets.settlementBalance,"0.00");
    const invoice=await f.service.getStatus({userId,requestId});assert.equal(invoice.walletCredited,true);
    assert.equal(await f.repository.releaseProviderT1({requestId}),false);
    assert.equal(f.state().ledger.length,1);assert.equal(f.state().coins.length,1);assert.equal(f.state().fundingEvents.length,0);
  }
});

test("worker queries only marked pending orders or due provider-confirmed T+1 rows",async()=>{
  const f=fixture(); const quote=await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.deepEqual(await f.repository.listProviderSettlementJobs("verify"),[{id:"1",userId,requestId}]);
  assert.deepEqual(await f.repository.listProviderSettlementJobs("verify","1"),[]);
  assert.deepEqual(await f.repository.listProviderSettlementJobs("release"),[]);
  await f.service.refresh({userId,requestId});
  assert.deepEqual(await f.repository.listProviderSettlementJobs("verify"),[]);
  assert.equal((await f.repository.listProviderSettlementJobs("release")).length,1);
  await f.repository.releaseProviderT1({requestId});
  assert.deepEqual(await f.repository.listProviderSettlementJobs("release"),[]);
});

test("retired funding snapshots remain historical, never post or release money", async () => {
  for (const settlementType of ["INSTANT", "T_PLUS_1"]) {
    for (const status of ["SUCCESS", "FAILED", "PENDING"]) {
      const f = fixture({status});
      const quote = await f.service.preview({userId,amount:"11.00",settlementType});
      const input = {userId,amount:"11.00",settlementType,idempotencyKey,pricingFingerprint:quote.pricingFingerprint};
      await f.service.initiate(input);
      const state = f.state();
      delete state.payment.calculation_snapshot.fundingPolicy;
      if (settlementType === "INSTANT") state.payment.calculation_snapshot.reservedPaise = "289";
      assert.equal((await f.service.initiate(input)).payment_url, null);
      await assert.rejects(f.service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
      assert.equal(f.state().payment.status,"PENDING");
      assert.equal(f.state().payment.reconciliation_required,1);
      assert.equal(f.state().balance,"10.00");
      assert.equal(f.state().ledger.length,0);
      assert.equal(f.state().coins.length,0);
      assert.equal(await f.repository.releaseProviderT1({requestId}),false);
      assert.ok(!f.trace.some(({sql}) => /pg5_instant_funding|pg5_funding_events/.test(sql)));
    }
  }
});

test("existing historical successful T+1 remains readable but cannot be released automatically", async () => {
  const f = fixture();
  const quote = await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  await f.service.refresh({userId,requestId});
  delete f.state().payment.calculation_snapshot.fundingPolicy;
  f.state().payment.provider_response.settlementStatus = "AWAITING_FUNDS";
  assert.equal((await f.service.getStatus({userId,requestId})).settlementStatus,"AWAITING_FUNDS");
  assert.equal(await f.repository.releaseProviderT1({requestId}),false);
  assert.equal(f.state().ledger.length,0);
  assert.equal(f.state().balance,"10.00");
});

test("provider-settled orders do not access retired funding tables",async()=>{
  const f=fixture({availableFunding:"10000"});
  const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.equal((await f.service.refresh({userId,requestId})).settlementStatus,"SETTLED");
  assert.equal(f.state().balance,"12.89");
  assert.ok(!f.trace.some(({sql}) => /pg5_instant_funding|pg5_funding_events/.test(sql)));
});

const uniformPolicyEnv={...productionPolicyEnv,PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED:"false",PAYTEAM_PG5_PROVIDER_MODE_MAP:"{}",PAYTEAM_PG5_UNIFORM_OPERATOR_CODES:"CREDIT_CARD,DEBIT_CARD"};
const cardOperators=[{serviceId:"31",operatorId:"32",operatorCode:"CREDIT_CARD",operatorName:"Credit Card"},{serviceId:"31",operatorId:"33",operatorCode:"DEBIT_CARD",operatorName:"Debit Card"}];
test("uniform card pricing opens hosted checkout and settles the exact verified amount without guessing the method",async()=>{
  const f=fixture({policyEnv:uniformPolicyEnv,hostedOperators:cardOperators,paymentMode:"PROVIDER_UNKNOWN_CARD_CODE"});
  const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  assert.equal(quote.uniformPricing,true); assert.equal(quote.methods.length,2);
  const pending=await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.equal(pending.status,"PENDING"); assert.equal(pending.payment_url,"https://checkout.example/pay/1");
  assert.equal(f.state().ledger.length,0);
  const result=await f.service.refresh({userId,requestId});
  assert.equal(result.status,"SUCCESS"); assert.equal(result.settlementStatus,"SETTLED");
  assert.equal(result.paymentMethod,"PROVIDER_UNKNOWN_CARD_CODE"); assert.equal(result.walletCredit,"2.89");
  await f.service.refresh({userId,requestId}); assert.equal(f.state().ledger.length,1); assert.equal(f.state().coins.length,1);
});
test("different card rates cannot initiate under unconfirmed uniform policy",async()=>{
  const f=fixture({policyEnv:uniformPolicyEnv,hostedOperators:cardOperators,differingRates:true});
  await assert.rejects(f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"}),{code:"PG5_UNIFORM_PRICING_MISMATCH"});
  assert.equal(f.network.length,0); assert.equal(f.state().payment,null);
});
test("uniform T+1 awaits its holding period and does not post premature credit",async()=>{
  const f=fixture({policyEnv:uniformPolicyEnv,hostedOperators:cardOperators,paymentMode:"UNKNOWN_CARD_TYPE",availableFunding:"0"});
  const quote=await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  const result=await f.service.refresh({userId,requestId});
  assert.equal(result.status,"SUCCESS"); assert.equal(result.settlementStatus,"AWAITING_RELEASE"); assert.equal(result.walletCredit,"3.00");
  assert.equal(f.state().ledger.length,0);
});

const pg3Settings = { ...env, NIXASOFT_SILVER_PG_3_ENABLED:"true", NIXASOFT_SILVER_PG_3_API_TOKEN:"synthetic-pg3-token", NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS:"checkout.example" };
const pg3Policy = { PAYTEAM_PG3_CHECKOUT_METHODS_CONFIRMED:"true", PAYTEAM_PG3_MIN_AMOUNT:"10", PAYTEAM_PG3_MAX_AMOUNT:"5000", PAYTEAM_PG3_T1_MIN_DELAY_HOURS:"24", PAYTEAM_PG3_PROVIDER_MODE_MAP:'{"UPI":"UPI"}' };
test("published offers are readable when KYC evidence is missing but preview and checkout remain blocked", async () => {
  const f = fixture({ gatewayCode: "SILVER_PG_3", settings: pg3Settings, policyEnv: pg3Policy, verified: () => false });
  const offers = await f.repository.listOffers(userId);
  assert.deepEqual(offers.map(option => option.settlementType), ["T_PLUS_1", "INSTANT"]);
  const selection = { userId, amount: "11.00", settlementType: "INSTANT" };
  await assert.rejects(f.service.preview(selection), { code: "FINANCIAL_KYC_REQUIRED" });
  await assert.rejects(f.service.initiate({ ...selection, idempotencyKey, pricingFingerprint: "a".repeat(64) }),
    { code: "FINANCIAL_KYC_REQUIRED" });
  assert.equal(f.network.length, 0);
  assert.equal(f.state().payment, null);
});

test("a verified T+1 obligation survives a KYC hold and releases only once after eligibility returns", async () => {
  let approved = true;
  const f = fixture({ verified: () => approved, policyEnv: uniformPolicyEnv, hostedOperators: cardOperators,
    paymentMode: "UNKNOWN_CARD_TYPE", availableFunding: "0" });
  const selection = { userId, amount: "11.00", settlementType: "T_PLUS_1" };
  const quote = await f.service.preview(selection);
  await f.service.initiate({ ...selection, idempotencyKey, pricingFingerprint: quote.pricingFingerprint });
  approved = false;
  const result = await f.service.refresh({ userId, requestId });
  assert.equal(result.settlementStatus, "AWAITING_RELEASE");
  await assert.rejects(f.repository.releaseProviderT1({ requestId }), { code: "FINANCIAL_KYC_REQUIRED" });
  assert.equal(f.state().ledger.length, 0);
  approved = true;
  assert.equal(await f.repository.releaseProviderT1({ requestId }), true);
  assert.equal(await f.repository.releaseProviderT1({ requestId }), false);
  assert.equal(f.state().ledger.length, 1);
});

test("Silver 2 uses its own gateway and published scheme rates; instant credits only verified settlement", async () => {
  for (const status of ["PENDING", "SUCCESS"]) {
    const f = fixture({ gatewayCode:"SILVER_PG_3", settings:pg3Settings, policyEnv:pg3Policy, status, availableFunding:"0" });
    const offers = await f.repository.listOffers(userId);
    assert.equal(offers.length, 2);
    assert.equal(offers[0].methods[0].charge.value,"8.00");
    const quote = await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
    const created = await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
    assert.equal(created.gateway,"SILVER_PG_3"); assert.equal(created.status,"PENDING");
    assert.ok(f.network[0].url.endsWith("nixa-silver-3"));
    assert.ok(f.network[0].body.redirectUrl); assert.equal(f.network[0].body.redirect_url,undefined);
    assert.equal(f.state().ledger.length,0);
    const verified = await f.service.refresh({userId,requestId});
    assert.equal(verified.status,status);
    if (status === "SUCCESS") {
      assert.equal(verified.walletCredit,"2.89"); assert.equal(verified.walletCredited,true);
      await f.service.refresh({userId,requestId}); assert.equal(f.state().ledger.length,1); assert.equal(f.state().coins.length,1);
    } else { assert.equal(f.state().ledger.length,0); assert.equal(f.state().balance,"10.00"); }
    assert.equal(f.state().fundingEvents.length,0);
  }
});
test("Silver 2 T+1 releases exactly once after confirmed settlement", async () => {
  const f = fixture({ gatewayCode:"SILVER_PG_3", settings:pg3Settings, policyEnv:pg3Policy, availableFunding:"0" });
  const quote = await f.service.preview({userId,amount:"11.00",settlementType:"T_PLUS_1"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"T_PLUS_1",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  const verified = await f.service.refresh({userId,requestId});
  assert.equal(verified.settlementStatus,"AWAITING_RELEASE"); assert.equal(f.state().ledger.length,0);
  assert.deepEqual(await Promise.all([f.repository.releaseProviderT1({requestId}),f.repository.releaseProviderT1({requestId})]),[true,false]);
  assert.equal(f.state().ledger.length,1); assert.equal(f.state().coins.length,1); assert.equal(f.state().balance,"13.00");
});

test("Silver 5 development checkout uses all five published rates, keeps TXN pending, and never credits an unconfirmed method", async () => {
  const codes = ["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"];
  const operators = codes.map((code,index)=>({serviceId:"31",operatorId:String(32+index),operatorCode:code,operatorName:code}));
  const settings = {...uniformPolicyEnv,APP_ENV:"development",NODE_ENV:"development"};
  const f = fixture({policyEnv:settings,hostedOperators:operators,differingRates:true,paymentMode:"PROVIDER_VISA"});
  const offers = await f.repository.listOffers(userId);
  assert.equal(offers.length,2);
  assert.equal(offers[0].verificationPending,true);
  assert.deepEqual(offers[0].methods.map(method=>method.operator.code),codes);
  assert.equal(offers[0].methods[0].charge.value,"8.00");
  assert.equal(offers[0].methods[1].charge.value,"7.00");
  const quote = await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  assert.equal(quote.verificationPending,true);
  assert.equal(quote.methods.length,5);
  const pending=await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  assert.equal(pending.status,"PENDING");
  assert.equal(pending.payment_url,"https://checkout.example/pay/1");
  assert.equal(pending.verificationPending,true);
  assert.equal(f.network.length,1);
  assert.equal(f.state().payment.calculation_snapshot.deferredMethodVerification,true);
  assert.deepEqual(f.state().payment.calculation_snapshot.modeMappings,[]);
  await assert.rejects(f.service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
  assert.equal(f.state().payment.status,"PENDING");
  assert.equal(f.state().ledger.length,0);
  assert.equal(f.state().coins.length,0);
  assert.equal(f.state().balance,"10.00");
  // Simulate later provider confirmation of an exact complete mode map. The
  // recorded quote, not current scheme pricing, determines the credit.
  settings.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED="true";
  settings.PAYTEAM_PG5_UNIFORM_OPERATOR_CODES="";
  settings.PAYTEAM_PG5_PROVIDER_MODE_MAP=JSON.stringify(Object.fromEntries(codes.map(code=>["PROVIDER_"+code,code])));
  const verified=await f.service.refresh({userId,requestId});
  assert.equal(verified.status,"SUCCESS");
  assert.equal(verified.paymentMethod,"VISA");
  assert.equal(verified.walletCredit,"3.89");
  await f.service.refresh({userId,requestId});
  assert.equal(f.state().ledger.length,1);
  assert.equal(f.state().coins.length,1);
});
test("Silver 5 development cutover requires all five and is unavailable in production", async () => {
  const codes = ["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"];
  const operators = codes.map((code,index)=>({serviceId:"31",operatorId:String(32+index),operatorCode:code,operatorName:code}));
  const incomplete=fixture({policyEnv:{...uniformPolicyEnv,APP_ENV:"development",NODE_ENV:"development"},hostedOperators:operators.slice(0,4)});
  assert.deepEqual(await incomplete.repository.listOffers(userId),[]);
  await assert.rejects(incomplete.service.preview({userId,amount:"11.00",settlementType:"INSTANT"}),{code:"PG5_METHOD_PRICING_INCOMPLETE"});
  assert.equal(incomplete.network.length,0);
  const production=fixture({policyEnv:{...uniformPolicyEnv,APP_ENV:"production",NODE_ENV:"production"},hostedOperators:cardOperators});
  await assert.rejects(production.service.preview({userId,amount:"11.00",settlementType:"INSTANT"}),{code:"PG5_POLICY_UNAVAILABLE"});
  assert.equal(production.network.length,0);
});

test("paused Premium never creates or resumes checkout, even with a previously saved order", async () => {
  let row = null;
  const repository = {
    async findByKey() { return row; },
    async findOwned() { return row; },
    async customerFor() { assert.fail("Paused gateway must not start pricing"); }
  };
  const provider = { async assertReady() { assert.fail("Paused gateway must not initiate"); } };
  const service = createPayinLifecycle({ repository, provider, gatewayCode:"PREMIUM_PG_3", env:{} });
  const request = {userId,amount:"11.00",idempotencyKey,settlementType:"INSTANT",pricingFingerprint:"a".repeat(64)};
  await assert.rejects(service.initiate(request),{code:"PG5_UNAVAILABLE"});
  row = { id:"1",user_id:userId,request_id:requestId,gateway_code:"PREMIUM_PG_3",status:"PENDING",
    payable_amount_paise:"1100",requested_amount_paise:"1100",currency:"INR",payment_link:"https://checkout.example/pay/1",
    reconciliation_required:0,calculation_snapshot:{policy:"PG5_HOSTED_METHODS_V2",settlementType:"INSTANT",methods:[]},
    idempotency_payload_hash:hashIdempotencyPayload({operation:"PG5_HOSTED_METHODS_V2",requestedAmount:"11.00",currency:"INR",
      gatewayCode:"PREMIUM_PG_3",settlementType:"INSTANT",pricingFingerprint:request.pricingFingerprint}) };
  const replay = await service.initiate(request);
  assert.equal(replay.status,"PENDING");
  assert.equal(replay.payment_url,null);
  assert.equal(replay.canResumeCheckout,false);
  assert.equal((await service.getStatus({userId,requestId})).canResumeCheckout,false);
});

async function productionOrder(t, settlementType, elapsedSeconds = 86400) {
  const previous = process.env;
  process.env = { ...previous, APP_ENV: "production", NODE_ENV: "production",
    PAYTEAM_LIVE_KYC_ENABLED: "false", BANK_ACCOUNT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
  t.after(() => { process.env = previous; });
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const hostedOperators = codes.map((code, i) => ({
    serviceId: "31", operatorId: String(32 + i), operatorCode: code, operatorName: code,
  }));
  const policy = { ...productionPolicyEnv, APP_ENV: "production", NODE_ENV: "production",
    NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "true",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(Object.fromEntries(codes.map(code => [code, code]))) };
  const f = fixture({ policyEnv: policy, hostedOperators, elapsedSeconds });
  const order = { userId, amount: "101.00", settlementType };
  const quote = await f.service.preview(order);
  await f.service.initiate({ ...order, idempotencyKey, pricingFingerprint: quote.pricingFingerprint });
  const restart = () => {
    const repository = createPayinRepository(f.db, { env: policy });
    return { repository, service: createPayinLifecycle({ repository, provider: f.provider, env: policy }) };
  };
  return { ...f, policy, restart };
}

test("production settlement approval is required before wallet and Coins credit", async t => {
  const f = await productionOrder(t, "INSTANT");
  const { policy } = f;
  policy.NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED="false";
  await assert.rejects(f.restart().service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
  assert.equal(f.state().payment.status,"PENDING");
  assert.equal(f.state().ledger.length,0);
  assert.equal(f.state().coins.length,0);
  policy.NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED="true";
  const result=await f.restart().service.refresh({userId,requestId});
  assert.equal(result.status,"SUCCESS");
  assert.equal(f.state().ledger.length,1);
  assert.equal(f.state().coins.length,1);
});
test("production T+1 release waits for approved settlement contract and survives restart", async t => {
  const f = await productionOrder(t, "T_PLUS_1");
  const { policy } = f;
  await f.service.refresh({userId,requestId});
  policy.NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED="false";
  await assert.rejects(f.repository.releaseProviderT1({requestId}),{code:"PG5_POLICY_UNAVAILABLE"});
  assert.equal(f.state().ledger.length,0);
  assert.equal(f.state().coins.length,0);
  policy.NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED="true";
  const results = await Promise.all([f.restart(), f.restart()].map(
    worker => worker.repository.releaseProviderT1({ requestId })));
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(f.state().ledger.length,1);
  assert.equal(f.state().coins.length,1);
});

test("production rejects unsigned or altered orders before status lookup and under lock", async t => {
  const f = await productionOrder(t, "INSTANT");
  const original = structuredClone(f.state().payment);
  for (const mutate of [
    p => delete p.calculation_snapshot.productionProof,
    p => p.calculation_snapshot.methods[0].walletCredit = "99.99",
    p => p.payable_amount_paise = "20000",
    p => p.user_id = "53",
  ]) {
    const p = f.state().payment = structuredClone(original);
    mutate(p);
    const { service, repository } = f.restart();
    await assert.rejects(service.refresh({ userId: p.user_id, requestId }), { code: "PG5_RECOVERY_REVIEW" });
    await assert.rejects(repository.applyVerifiedStatus(p.user_id, requestId, evidence), { code: "PG5_RECOVERY_REVIEW" });
  }
  assert.equal(f.network.length, 1);
  assert.equal(f.state().ledger.length, 0);
});

test("restart recovers an uncertain initiation by status only and credits once", async t => {
  const f = await productionOrder(t, "INSTANT");
  Object.assign(f.state().payment, { status: "INITIATED", created_at: new Date(Date.now() - 180000),
    provider_order_id: null, payment_link: null, reconciliation_required: 1 });
  await Promise.all([f.restart(), f.restart()].map(worker => worker.service.refresh({userId, requestId})));
  assert.equal(f.state().payment.status, "SUCCESS");
  assert.equal(f.state().ledger.length, 1);
  assert.equal(f.state().coins.length, 1);
  assert.ok(f.network.slice(1).every(call => call.url.endsWith("/check-status")));
});

for (const elapsed of [86399, 86400]) {
  test("production T+1 protects deadline and verified release evidence at " + elapsed, async t => {
    const f = await productionOrder(t, "T_PLUS_1", elapsed);
    await f.service.refresh({ userId, requestId });
    const { repository } = f.restart();
    if (elapsed < 86400) {
      assert.equal(await repository.releaseProviderT1({ requestId }), false);
    } else {
      const original = structuredClone(f.state().payment);
      for (const mutate of [
        p => delete p.calculation_snapshot.productionProof,
        p => delete p.provider_response.releaseProof,
        p => p.provider_response.settlementAmount = "100.95",
        p => p.wallet_credit_paise = "9999",
      ]) {
        f.state().payment = structuredClone(original);
        mutate(f.state().payment);
        await assert.rejects(repository.releaseProviderT1({ requestId }), { code: "PG5_RECOVERY_REVIEW" });
      }
    }
    assert.equal(f.state().ledger.length, 0);
    assert.equal(f.state().payment.provider_response.settlementStatus, "AWAITING_RELEASE");
  });
}

test("Silver 1 shares the five-operator lifecycle with immutable pricing and real provider ID", async()=>{
  const codes=["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"];
  const operators=codes.map((code,index)=>({serviceId:"31",operatorId:String(32+index),operatorCode:code,operatorName:code}));
  const settings={...env,NIXASOFT_SILVER_PG_1_ENABLED:"true",NIXASOFT_SILVER_PG_1_API_TOKEN:"synthetic-pg1-token",
    NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS:"checkout.example",NIXASOFT_SILVER_PG_1_STATUS_SERVICE:"synthetic-pg1-service"};
  const policy={PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED:"false",PAYTEAM_PG1_UNIFORM_OPERATOR_CODES:codes.join(","),PAYTEAM_PG1_PROVIDER_MODE_MAP:"{}",
    PAYTEAM_PG1_MIN_AMOUNT:"1000",PAYTEAM_PG1_MAX_AMOUNT:"5000",PAYTEAM_PG1_T1_MIN_DELAY_HOURS:"24"};
  for(const status of ["PENDING","FAILED","SUCCESS"]){
    const f=fixture({gatewayCode:"SILVER_PG_1",settings,policyEnv:policy,hostedOperators:operators,status});
    const offers=await f.repository.listOffers(userId);assert.equal(offers.length,2);assert.equal(offers[0].methods.length,5);
    const quote=await f.service.preview({userId,amount:"1001.00",settlementType:"INSTANT"});
    const request={userId,amount:"1001.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint};
    const created=await f.service.initiate(request);
    assert.equal(created.gateway,"SILVER_PG_1");assert.equal(created.providerOrderId,orderId);assert.equal(created.status,"PENDING");
    assert.ok(f.network[0].url.endsWith("/nixa-silver-1"));assert.equal(f.network[0].body.redirectUrl,env.NIXASOFT_ADD_MONEY_REDIRECT_URL);
    assert.equal((await f.service.initiate(request)).replayed,true);assert.equal(f.network.length,1);
    assert.equal(f.state().ledger.length,0);
    const result=await f.service.refresh({userId,requestId});
    assert.equal(result.status,status);assert.equal(result.providerOrderId,orderId);
    assert.equal(f.state().ledger.length,status==="SUCCESS"?1:0);assert.equal(f.state().coins.length,status==="SUCCESS"?1:0);
    if(status==="SUCCESS"){await f.service.refresh({userId,requestId});assert.equal(f.state().ledger.length,1);}
  }
});

// These identifiers are synthetic test values, never production provider mappings.
test("Silver 1 and Silver 2 independently price the verified operator and reject unknown modes", async () => {
  const codes = ["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"];
  const operators = codes.map((code,index)=>({serviceId:"31",operatorId:String(32+index),operatorCode:code,operatorName:code}));
  for (const number of [1,2]) {
    const gatewayCode = "SILVER_PG_" + number;
    const settings = {...env, ["NIXASOFT_"+gatewayCode+"_ENABLED"]:"true",
      ["NIXASOFT_"+gatewayCode+"_API_TOKEN"]:"synthetic-token",
      ["NIXASOFT_"+gatewayCode+"_CHECKOUT_ALLOWED_HOSTS"]:"checkout.example",
      ["NIXASOFT_"+gatewayCode+"_STATUS_SERVICE"]:"synthetic-status"};
    const prefix = "PAYTEAM_PG"+number+"_";
    const policyEnv = {[prefix+"CHECKOUT_METHODS_CONFIRMED"]:"true", [prefix+"PROVIDER_MODE_MAP"]:JSON.stringify(Object.fromEntries(codes.map(code=>["synthetic-"+code,code]))),
      [prefix+"MIN_AMOUNT"]:"100", [prefix+"MAX_AMOUNT"]:"5000", [prefix+"T1_MIN_DELAY_HOURS"]:"24"};
    for (const paymentMode of ["synthetic-UPI","synthetic-VISA","unrecognized"]) {
      const f = fixture({gatewayCode,settings,policyEnv,hostedOperators:operators,differingRates:true,paymentMode});
      const quote=await f.service.preview({userId,amount:"1001.00",settlementType:"INSTANT"});
      await f.service.initiate({userId,amount:"1001.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
      if (paymentMode === "unrecognized") {
        await assert.rejects(f.service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
        assert.equal(f.state().ledger.length,0); assert.equal(f.state().coins.length,0);
      } else {
        const expected=quote.methods.find(method=>method.operator.code===paymentMode.slice("synthetic-".length));
        const paid=await f.service.refresh({userId,requestId});
        assert.equal(paid.status,"SUCCESS"); assert.equal(paid.walletCredit,expected.walletCredit);
        assert.equal(paid.coinsEarned,expected.coinsEarned); assert.equal(paid.paymentMethod,expected.operator.name);
        await f.service.refresh({userId,requestId});
        assert.equal(f.state().ledger.length,1); assert.equal(f.state().coins.length,1);
      }
    }
  }
});


test("synthetic Silver status responses select immutable prices without maps and reject ambiguous evidence", async () => {
  // Exercise the existing PG1 contract. These fixtures are not provider observations.
  const instruments = [
    ["UPI", "UPI", {}],
    ...["VISA", "RUPAY", "MASTERCARD"].map(network =>
      [network, "CARD", { payment_mode: "CARD", network, subtype: "consumer" }]),
    ["CORPORATE", "CARD", { payment_mode: "CARD", network: "VISA", subtype: "business" }],
    ["CORPORATE", "CARD", { payment_mode: "CARD", network: "RUPAY", subtype: "commercial" }],
    // As in PG1, null and absent payment_mode allow a verified standalone
    // UPI mode. An explicitly empty field is incomplete instrument evidence.
    ["UPI", "UPI", { payment_mode: null, network: null, subtype: null }],
    ["UPI", "UPI", { payment_mode: "UPI" }],
    [null, "UPI", { payment_mode: "" }],
    [null, "UPI", { payment_mode: " " }],
    [null, "UPI", { payment_mode: null, subtype: "consumer" }],
    [null, "UPI", { payment_mode: "CARD", network: "VISA", subtype: "consumer" }],
    [null, "UPI", { network: "VISA" }],
    [null, "CARD", { network: "VISA", subtype: "consumer" }],
    [null, "CARD", { payment_mode: "", network: "VISA", subtype: "consumer" }],
    [null, "CARD", { payment_mode: null, network: "VISA", subtype: "consumer" }],
    [null, "CARD", { payment_mode: "CARD", network: null, subtype: "consumer" }],
    [null, "CARD", { payment_mode: "CARD", network: "", subtype: "consumer" }],
    [null, "CARD", { payment_mode: "CARD", network: "VISA", subtype: null }],
    [null, "CARD", { payment_mode: "CARD", network: "VISA", subtype: "" }],
    [null, "CARD", { payment_mode: "CARD", network: "VISA" }],
    [null, "VISA", { payment_mode: "CARD", network: "RUPAY", subtype: "consumer" }],
    [null, "UPI", { charges: "2.00" }],
  ];
  const hostedOperators = instruments.slice(0, 5).map(([code], i) => ({
    serviceId: "31", operatorId: String(32 + i), operatorCode: code, operatorName: code,
  }));
  for (const number of [1, 2, 5]) {
    const gatewayCode = "SILVER_PG_" + number;
    const provider = "NIXASOFT_" + gatewayCode + "_";
    const prefix = "PAYTEAM_PG" + number + "_";
    const settings = {
      ...env, [provider + "ENABLED"]: "true", [provider + "API_TOKEN"]: "synthetic-token",
      [provider + "CHECKOUT_ALLOWED_HOSTS"]: "checkout.example",
      [provider + "STATUS_SERVICE"]: number === 2 ? "Silver-3" : env.NIXASOFT_SILVER_PG_5_STATUS_SERVICE,
    };
    for (const [code, paymentMode, details] of instruments) {
      const policyEnv = {
        [provider + "SETTLEMENT_CONFIRMED"]: "true",
        [prefix + "CHECKOUT_METHODS_CONFIRMED"]: "true",
        [prefix + "MIN_AMOUNT"]: "100", [prefix + "MAX_AMOUNT"]: "5000",
        ...(number === 1 ? { PAYTEAM_PG1_CALLBACK_PRICING: "true", PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED: "true",
          PAYTEAM_PG1_CORPORATE_SUBTYPES: "business,commercial" } : { [prefix + "STATUS_METHODS_CONFIRMED"]: "true" }),
      };
      const settlementType = details.subtype === "commercial" ? "T_PLUS_1" : "INSTANT";
      const statusDetails = { charges: "1.00", ...details };
      if (code === "VISA") {
        policyEnv[prefix + "PAYOUT_CLEARING"] = JSON.stringify({
          field: "clearing_status", value: "CLEARED", revision: "fixture-1", operators: ["VISA"],
        });
      }
      const f = fixture({ gatewayCode, settings, policyEnv, hostedOperators, differingRates: true,
        paymentMode, settlementAmount: "1000.00", statusDetails });
      const input = { userId, amount: "1001.00", settlementType };
      const quote = await f.service.preview(input);
      await f.service.initiate({ ...input, idempotencyKey, pricingFingerprint: quote.pricingFingerprint });
      assert.equal(f.state().payment.calculation_snapshot.callbackOperatorPricing, true);
      delete policyEnv[prefix + "STATUS_METHODS_CONFIRMED"];
      if (!code) {
        await assert.rejects(f.service.refresh({ userId, requestId }), { code: "PG5_RECONCILIATION_REQUIRED" });
        assert.equal(f.state().payment.status, "PENDING");
        assert.equal(f.repository.awaitingClearing(f.state().payment), false);
        assert.equal(f.state().ledger.length, 0);
        assert.equal(f.state().coins.length, 0);
        // A subsequent PENDING response cannot erase the uncertainty or
        // expose the saved checkout again after a possibly completed payment.
        await f.repository.applyVerifiedStatus(userId, requestId, {
          ...evidence, amount: input.amount, status: "PENDING",
        });
        const held = await f.service.getStatus({ userId, requestId });
        assert.equal(held.reconciliation_required, true);
        assert.equal(held.canResumeCheckout, false);
        const replay = await f.service.initiate({
          ...input, idempotencyKey, pricingFingerprint: quote.pricingFingerprint,
        });
        assert.equal(replay.payment_url, null);
        assert.equal(replay.canResumeCheckout, false);
        assert.equal(f.state().ledger.length, 0);
        assert.equal(f.state().coins.length, 0);
        continue;
      }
      const paid = await f.service.refresh({ userId, requestId });
      assert.equal(paid.paymentMethod, code);
      assert.equal(paid.walletCredit, quote.methods.find(m => m.operator.code === code).walletCredit);
      if (settlementType === "T_PLUS_1") {
        assert.equal(f.state().ledger.length, 0);
        assert.equal(await f.repository.releaseProviderT1({ requestId }), true);
      }
      if (code === "VISA") {
        // Same order, amount, UTR and generic mode. A changed instrument must
        // still block qualification of the previously posted principal.
        assert.equal(f.repository.awaitingClearing(f.state().payment), true);
        Object.assign(statusDetails, { clearing_status: "CLEARED", network: "RUPAY" });
        await assert.rejects(f.service.refresh({ userId, requestId }), {
          code: "PG5_RECONCILIATION_REQUIRED", verificationCause: "PG5_EVIDENCE_MISMATCH",
        });
        assert.equal(f.repository.awaitingClearing(f.state().payment), true);
      } else {
        await f.service.refresh({ userId, requestId });
      }
      assert.equal(f.state().ledger.length, 1);
    }
  }
});

test("Silver 1 trusted status evidence chooses original card pricing and settles exactly once", async () => {
  const codes=["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"];
  const hostedOperators=codes.map((code,i)=>({serviceId:"31",operatorId:String(32+i),operatorCode:code,operatorName:code}));
  const settings={...env,NIXASOFT_SILVER_PG_1_ENABLED:"true",NIXASOFT_SILVER_PG_1_API_TOKEN:"synthetic-token",
    NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS:"checkout.example",NIXASOFT_SILVER_PG_1_STATUS_SERVICE:"Silver-1"};
  const policyEnv={PAYTEAM_PG1_CALLBACK_PRICING:"true",PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED:"true",
    PAYTEAM_PG1_CORPORATE_SUBTYPES:"business,commercial",PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED:"true",
    PAYTEAM_PG1_PROVIDER_MODE_MAP:"{}",
    NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED:"true",PAYTEAM_PG1_MIN_AMOUNT:"100",PAYTEAM_PG1_MAX_AMOUNT:"5000",PAYTEAM_PG1_T1_MIN_DELAY_HOURS:"24"};
  for (const [settlementType,expectedStatus] of [["INSTANT","SETTLED"],["T_PLUS_1","AWAITING_RELEASE"]]) {
    const statusDetails={};
    const f=fixture({gatewayCode:"SILVER_PG_1",settings,policyEnv,hostedOperators,differingRates:true,
      paymentMode:"CARD",settlementAmount:"998.00",statusDetails});
    const quote=await f.service.preview({userId,amount:"1001.00",settlementType});
    assert.notEqual(quote.methods[0].walletCredit,quote.methods[1].walletCredit);
    const order=await f.service.initiate({userId,amount:"1001.00",settlementType,idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
    assert.equal(order.status,"PENDING");
    assert.equal(f.state().payment.calculation_snapshot.callbackOperatorPricing,true);
    await assert.rejects(f.service.refresh({userId,requestId}),{code:"PG5_RECONCILIATION_REQUIRED"});
    assert.equal(f.state().ledger.length,0);assert.equal(f.state().coins.length,0);
    Object.assign(statusDetails,{payment_mode:"CARD",network:"VISA",subtype:"consumer"});
    const paid=await f.service.refresh({userId,requestId});
    assert.equal(paid.status,"SUCCESS");assert.equal(paid.paymentMethod,"VISA");assert.equal(paid.settlementStatus,expectedStatus);
    assert.equal(paid.walletCredit,quote.methods[1].walletCredit);
    assert.equal(paid.coinsEarned,quote.methods[1].coinsEarned);
    if(settlementType==="T_PLUS_1") {
      assert.equal(f.state().ledger.length,0);
      assert.equal(await f.repository.releaseProviderT1({requestId}),true);
      assert.equal(await f.repository.releaseProviderT1({requestId}),false);
    }
    await f.service.refresh({userId,requestId});
    assert.equal(f.state().ledger.length,1);assert.equal(f.state().coins.length,1);
  }
});


test("status HTTP rejection retains safe diagnostics without changing payment or wallet outcome", async () => {
  const f=fixture({statusHttpError:{status:403,body:{status:"ERR",message:"IP address not whitelisted",privateValue:"sensitive"}}});
  await f.service.initiate(input);
  await assert.rejects(f.service.refresh({userId,requestId}),error=>{
    assert.equal(error.code,"PG5_RECONCILIATION_REQUIRED");
    assert.equal(error.verificationStage,"provider_status");
    assert.equal(error.verificationCause,"PG5_PROVIDER_OUTCOME_UNKNOWN");
    assert.deepEqual(error.verificationDiagnostic,{reason:"IP_RESTRICTION",httpStatus:403,providerStatus:"ERR"});
    assert.equal(Object.keys(error).includes("verificationDiagnostic"),false);
    return true;
  });
  assert.equal(f.state().payment.status,"PENDING");
  assert.equal(f.state().ledger.length,0);
});

test("verified status update failure rolls back credit and preserves its diagnostic stage", async () => {
  const f = fixture({ failAt: "status-update" });
  await f.service.initiate(input);
  await assert.rejects(f.service.refresh({ userId, requestId }), error => {
    assert.equal(error.code, "PG5_RECONCILIATION_REQUIRED");
    const diagnostic = pg5WorkerDiagnostic("verify", "verify_payment", error, requestId);
    assert.equal(diagnostic.stage, "verify_status_update");
    assert.equal(diagnostic.code, "ER_LOCK_DEADLOCK");
    assert.ok(!JSON.stringify(diagnostic).includes("synthetic private"));
    return true;
  });
  assert.equal(f.state().balance, "10.00");
  assert.equal(f.state().payment.status, "PENDING");
  assert.deepEqual(f.state().ledger, []);
});

test("pay-in credit leaves wallet capacity to refund active payout reservations", async () => {
  const f = fixture({ startingBalance: "9999999999999800.00", activePayoutReservations: ["15000"] });
  await f.service.initiate(input);
  await assert.rejects(f.service.refresh({ userId, requestId }), { code: "PG5_RECONCILIATION_REQUIRED" });
  assert.equal(f.state().balance, "9999999999999800.00");
  assert.equal(f.state().payment.status, "PENDING");
  assert.deepEqual(f.state().ledger, []);
});

// PayTeam checkout issuance regression
 test("issued checkout remains invoice-eligible after settlement; rejected or uncertain checkout does not", async () => {
   const issued = fixture();
   assert.equal((await issued.service.initiate(input)).checkoutIssued, true);
   assert.equal((await issued.service.refresh({ userId, requestId })).checkoutIssued, true);
   issued.state().payment.payment_link = null;
   assert.equal((await issued.service.getStatus({ userId, requestId })).checkoutIssued, true);
   const rejected = fixture({ initiation: "FAILED" });
   assert.equal((await rejected.service.initiate(input)).checkoutIssued, false);
   const uncertain = fixture({ providerError: true });
   await assert.rejects(uncertain.service.initiate(input), { code: "PG5_RECONCILIATION_REQUIRED" });
   assert.equal((await uncertain.service.getStatus({ userId, requestId })).checkoutIssued, false);
 });

 test("hosted preview reads five published operator prices in one locked query", async () => {
  const hostedOperators = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"].map((operatorCode, i) => ({
    serviceId: "31", operatorId: String(32 + i), operatorCode, operatorName: operatorCode,
  }));
  const f = fixture({ hostedOperators, policyEnv: { ...productionPolicyEnv,
    PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(Object.fromEntries(hostedOperators.map(op => [op.operatorCode, op.operatorCode]))) } });
  const preview = await f.service.preview({ userId, amount: "101.00", settlementType: "INSTANT" });
  assert.equal(preview.methods.length, 5);
  const reads = f.trace.filter(item => item.sql.includes("FROM scheme_versions AS version"));
  assert.equal(reads.length, 1);
  assert.match(reads[0].sql, /FOR SHARE$/);
  assert.deepEqual(reads[0].args, ["31", "32", "33", "34", "35", "36", "7"]);
});

 test("pay-in dispatcher reads the owned payment once and rejects foreign rows", async () => {
  const f = fixture();
  await f.service.initiate(input);
  const contexts = new Map([["SILVER_PG_5", { gateway: getPayinGateway("SILVER_PG_5"), repository: f.repository, service: f.service }]]);
  const dispatcher = createPayinService(f.db, { contexts });
  const before = f.trace.length;
  assert.equal((await dispatcher.getStatus({ userId, requestId })).status, "PENDING");
  assert.equal(f.trace.length - before, 1);
  assert.match(f.trace.at(-1).sql, /WHERE user_id=.*request_id=\? LIMIT 1/);
  await assert.rejects(dispatcher.getStatus({ userId: "99", requestId }), { code: "PG5_NOT_FOUND" });
  await assert.rejects(f.service.getStatus({ userId: "99", requestId }, f.state().payment), { code: "PG5_NOT_FOUND" });
  assert.equal(f.network.length, 1);
});

 test("legacy order under reconciliation cannot return a checkout URL on replay", async () => {
  const f = fixture();
  await f.service.initiate(input);
  f.state().payment.reconciliation_required = 1;
  const replay = await f.service.initiate(input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.payment_url, null);
  assert.equal(replay.reconciliation_required, true);
  assert.equal(f.network.length, 1);
});


// These mode strings deliberately exist only in synthetic test fixtures.
// No network calls, hosted database writes or real payments are made.
test("all four Silver gateways settle each of the five distinct operator prices for Instant and T+1", async () => {
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const hostedOperators = codes.map((code, i) => ({
    serviceId: "31",
    operatorId: String(32 + i),
    operatorCode: code,
    operatorName: code,
  }));
  const operatorRates = Object.fromEntries(codes.map((code, i) => [code, {
    charge: { type: "flat", value: String(i + 1) },
    instantCharge: { type: "percentage", value: "1" },
    coinsMultiplier: ((i + 1) / 10).toFixed(4),
  }]));
  for (const number of [1, 2, 3, 5]) {
    const gatewayCode = "SILVER_PG_" + number;
    const settings = {
      ...env,
      ["NIXASOFT_" + gatewayCode + "_ENABLED"]: "true",
      ["NIXASOFT_" + gatewayCode + "_API_TOKEN"]: "synthetic-token",
      ["NIXASOFT_" + gatewayCode + "_CHECKOUT_ALLOWED_HOSTS"]: "checkout.example",
      ...(number === 5 ? {} : { ["NIXASOFT_" + gatewayCode + "_STATUS_SERVICE"]: "synthetic-status" }),
    };
    const prefix = "PAYTEAM_PG" + number + "_";
    const policyEnv = {
      [prefix + "CHECKOUT_METHODS_CONFIRMED"]: "true",
      [prefix + "PROVIDER_MODE_MAP"]: JSON.stringify(Object.fromEntries(codes.map(code => ["synthetic-" + code, code]))),
      [prefix + "MIN_AMOUNT"]: "100",
      [prefix + "MAX_AMOUNT"]: "5000",
      [prefix + "T1_MIN_DELAY_HOURS"]: "24",
    };
    for (const settlementType of ["INSTANT", "T_PLUS_1"]) {
      for (const [index, code] of codes.entries()) {
        const f = fixture({
          gatewayCode, settings, policyEnv, hostedOperators, operatorRates,
          paymentMode: "synthetic-" + code,
          settlementAmount: "1000.00",
          // Historical PG2/5 maps used only mode. Exercise an extra field
          // that would be invalid for a new status-priced order.
          statusDetails: { charges: "1.00", ...([2, 5].includes(number) ? { network: {} } : {}) },
        });
        const amount = "1001.00";
        const quote = await f.service.preview({ userId, amount, settlementType });
        const selected = quote.methods.find(method => method.operator.code === code);
        const serviceFeePaise = BigInt(index + 1) * 100n;
        const instantFeePaise = settlementType === "INSTANT" ? 1001n : 0n;
        const expectedCreditPaise = 100100n - serviceFeePaise - instantFeePaise;
        assert.equal(selected.serviceCharge, formatStoredAmount(serviceFeePaise));
        assert.equal(selected.instantCharge, formatStoredAmount(instantFeePaise));
        assert.equal(selected.walletCredit, formatStoredAmount(expectedCreditPaise));
        assert.equal(selected.coinsEarned, (1001 * (index + 1) / 10).toFixed(6));
        const created = await f.service.initiate({ userId, amount, settlementType, idempotencyKey, pricingFingerprint: quote.pricingFingerprint });
        assert.equal(created.status, "PENDING");
        assert.equal(f.state().ledger.length, 0);
        const paid = await f.service.refresh({ userId, requestId });
        assert.equal(paid.status, "SUCCESS");
        assert.equal(paid.paymentMethod, code);
        assert.equal(paid.walletCredit, selected.walletCredit);
        assert.equal(paid.coinsEarned, selected.coinsEarned);
        if (settlementType === "T_PLUS_1") {
          assert.equal(f.state().ledger.length, 0);
          assert.equal(f.state().coins.length, 0);
          assert.equal(await f.repository.releaseProviderT1({ requestId }), true);
          assert.equal(await f.repository.releaseProviderT1({ requestId }), false);
        }
        await f.service.refresh({ userId, requestId });
        assert.equal(f.state().ledger.length, 1);
        assert.equal(f.state().coins.length, 1);
        assert.equal(f.state().balance, formatStoredAmount(1000n + expectedCreditPaise));
      }
    }
  }
});


test("production cannot start obsolete single-operator Silver 5 orders", async () => {
  const f = fixture({ policyEnv: { ...productionPolicyEnv, APP_ENV: "production", NODE_ENV: "production" } });
  await assert.rejects(f.service.preview({ userId, amount: "100.00" }), { code: "SETTLEMENT_TYPE_REQUIRED" });
  await assert.rejects(f.service.initiate(input), { code: "SETTLEMENT_TYPE_REQUIRED" });
  await assert.rejects(f.repository.calculate({ customerId: userId, serviceCode: "ADD_MONEY", requestedAmount: "100.00", context: { gatewayCode: "SILVER_PG_5" } }), { code: "PG5_PRICING_CHANGED" });
  assert.equal(f.network.length, 0);
  assert.equal(f.state().payment, null);
});

test("normal admin verification still settles once through existing engine, and does not report stored status as freshly verified", async () => {
  const f=fixture();
  const quote=await f.service.preview({userId,amount:"11.00",settlementType:"INSTANT"});
  await f.service.initiate({userId,amount:"11.00",settlementType:"INSTANT",idempotencyKey,pricingFingerprint:quote.pricingFingerprint});
  const result=await f.service.refreshForReconciliation({userId,requestId});
  assert.equal(result.verificationResult,"VERIFIED");
  assert.equal(result.providerStatus,"SUCCESS");
  assert.equal(result.status,"SUCCESS");
  assert.equal(f.state().ledger.length,1);
  const repeated=await f.service.refreshForReconciliation({userId,requestId});
  assert.equal(repeated.verificationResult,"NOT_CHECKED");
  assert.equal(repeated.providerStatus,null);
  assert.equal(f.state().ledger.length,1);
  assert.equal(f.network.length,2);
});
