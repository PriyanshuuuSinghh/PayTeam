import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";

const GATEWAY = "SILVER_PG_5";
const MAX_WALLET_PAISE = 999999999999999999n;
const TERMINAL = new Set(["SUCCESS", "FAILED", "REVERSED"]);
const fields = `CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS user_id,
  request_id, idempotency_payload_hash, gateway_code, status, provider_order_id, payment_link,
  CAST(requested_amount_paise AS CHAR) AS requested_amount_paise,
  CAST(payable_amount_paise AS CHAR) AS payable_amount_paise,
  CAST(wallet_credit_paise AS CHAR) AS wallet_credit_paise,
  CAST(cashback_paise AS CHAR) AS cashback_paise, CAST(reward_points AS CHAR) AS reward_points,
  CAST(coins_earned AS CHAR) AS coins_earned,
  reconciliation_required, currency, created_at, updated_at`;
const unavailable = () => new ApiError(503, "Payment requires reconciliation", [], "PG5_RECONCILIATION_REQUIRED");
const denied = () => new ApiError(403, "An active customer with approved KYC, an assigned scheme and a wallet is required", [], "PG5_CUSTOMER_INELIGIBLE");
const pricingChanged = () => new ApiError(409, "Payment eligibility or pricing changed; request a new quote", [], "PG5_PRICING_CHANGED");
const mismatch = () => new ApiError(409, "Payment evidence does not match the stored transaction", [], "PG5_EVIDENCE_MISMATCH");

function unsigned(value) {
  if (!/^\d+$/.test(String(value ?? ""))) throw unavailable();
  return BigInt(value);
}
function formatPaise(value) {
  const n = unsigned(value);
  return `${n / 100n}.${String(n % 100n).padStart(2, "0")}`;
}
function decimalPaise(value) {
  if (typeof value !== "string" || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value)) throw unavailable();
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}
function decimalCoins(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,31})(?:\.\d{1,6})?$/.test(value)) throw unavailable();
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(6, "0")}`;
}
function coinsArePositive(value) { return BigInt(value.replace(".", "")) > 0n; }
const digest = (value) => createHash("sha256").update(value).digest("hex");

function createSilverPg5Repository(db) {
  async function transaction(work) {
    const connection = await db.getConnection();
    let reusable = true;
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch { reusable = false; connection.destroy(); }
      throw error;
    } finally { if (reusable) connection.release(); }
  }

  async function customerFor(userId, connection = db, lock = false) {
    const [rows] = await connection.execute(`SELECT u.name, u.email, u.mobile, CAST(u.scheme_id AS CHAR) AS schemeId
      FROM users u JOIN roles r ON r.id = u.role_id AND r.slug = 'US'
      JOIN kyc_cases k ON k.user_id = u.id AND k.status = 'approved'
      JOIN user_wallets w ON w.user_id = u.id
      WHERE u.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND u.status = 'active' AND u.scheme_id IS NOT NULL${lock ? " FOR SHARE" : ""}`, [userId]);
    if (rows.length !== 1) throw denied();
    return rows[0];
  }

  async function findByKey(userId, key) {
    // Do not filter gateway here: the DB's unique user/key constraint covers all gateways.
    const [[row]] = await db.execute(`SELECT ${fields} FROM payment_transactions WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND idempotency_key = ?`, [userId, key]);
    return row ?? null;
  }
  async function findOwned(userId, requestId, connection = db, lock = false) {
    const [[row]] = await connection.execute(`SELECT ${fields} FROM payment_transactions
      WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id = ? AND gateway_code = ?${lock ? " FOR UPDATE" : ""}`, [userId, requestId, GATEWAY]);
    return row ?? null;
  }
  async function requireOwned(userId, requestId, connection, lock = false) {
    const row = await findOwned(userId, requestId, connection, lock);
    if (!row) throw new ApiError(404, "Payment not found", [], "PG5_NOT_FOUND");
    return row;
  }
  async function stateEvent(connection, id, previous, next, reason, metadata = null) {
    await connection.execute(`INSERT INTO payment_state_events (payment_id, previous_state, new_state, reason, metadata)
      VALUES (?, ?, ?, ?, ?)`, [id, previous, next, reason, metadata === null ? null : JSON.stringify(metadata)]);
  }

  async function create({ userId, requestId, key, payloadHash, calculation }) {
    try {
      return await transaction(async (connection) => {
        const customer = await customerFor(userId, connection, true);
        if (customer.schemeId !== String(calculation.scheme.id)) throw pricingChanged();
        // Recheck the exact immutable published pricing version and active eligibility
        // while creating the order, rather than trusting an earlier preview.
        const [eligible] = await connection.execute(`SELECT c.id FROM schemes s
          JOIN scheme_versions v ON v.scheme_id = s.id AND v.status = 'published'
          JOIN scheme_services ss ON ss.scheme_version_id = v.id AND ss.status = 1
          JOIN services service ON service.id = ss.service_id AND service.status = 1 AND service.code = 'ADD_MONEY'
          JOIN scheme_add_money_configurations c ON c.scheme_version_id = v.id AND c.service_code = service.code
          JOIN scheme_gateway_eligibility e ON e.scheme_version_id = v.id AND e.service_code = service.code AND e.eligible = 1
          JOIN payment_gateway_configs g ON g.gateway_code = e.gateway_code
          WHERE s.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND s.status = 1
            AND v.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND c.id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND c.revision = ? AND c.enabled = 1
            AND c.currency = 'INR' AND c.effective_from <= UTC_TIMESTAMP(3)
            AND (c.effective_to IS NULL OR c.effective_to > UTC_TIMESTAMP(3))
            AND g.gateway_code = ? AND g.endpoint_suffix = 'nixa-silver-5' AND g.enabled = 1
            AND g.callback_auth_confirmed = 1 FOR SHARE`, [customer.schemeId, calculation.schemeVersion.id,
          calculation.schemeVersion.configurationReference, calculation.schemeVersion.revision, GATEWAY]);
        if (eligible.length !== 1) throw pricingChanged();
        const requested = decimalPaise(calculation.requestedAmount);
        const payable = decimalPaise(calculation.totalCustomerPayable);
        const credit = decimalPaise(calculation.netMainWalletCredit);
        const cashback = decimalPaise(calculation.cashback.amount);
        const points = unsigned(calculation.rewardPoints);
        const coins = decimalCoins(calculation.coinsEarned ?? "0");
        const deductions = decimalPaise(calculation.totalCharges) + decimalPaise(calculation.totalTaxes);
        if (requested <= 0n || payable !== requested || credit <= 0n || credit + deductions !== requested ||
            credit + cashback > MAX_WALLET_PAISE || points > 18446744073709551615n) throw pricingChanged();
        await connection.execute(`INSERT INTO payment_transactions
          (request_id, idempotency_key, idempotency_payload_hash, user_id, scheme_id, scheme_version_id,
           gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise, cashback_paise,
           reward_points, coins_earned, currency, status, charge_snapshot, calculation_snapshot, reconciliation_required)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'INITIATED', ?, ?, 1)`,
        [requestId, key, payloadHash, userId, customer.schemeId, calculation.schemeVersion.id, GATEWAY,
          requested.toString(), payable.toString(), credit.toString(), cashback.toString(), points.toString(), coins,
          JSON.stringify({ charges: calculation.charges, taxes: calculation.taxes, totalCharges: calculation.totalCharges, totalTaxes: calculation.totalTaxes }),
          JSON.stringify(calculation)]);
        const payment = await requireOwned(userId, requestId, connection);
        await stateEvent(connection, payment.id, null, "INITIATED", "PG5_ORDER_CREATED");
        return { created: true, payment, customer: { name: customer.name, email: customer.email, mobile: customer.mobile } };
      });
    } catch (error) {
      if (error.code !== "ER_DUP_ENTRY") throw error;
      // Only a matching persisted idempotency row may be replayed. A collision on
      // another unique constraint is not an authorization to send another order.
      const payment = await findByKey(userId, key);
      if (!payment) throw error;
      return { created: false, payment };
    }
  }

  async function saveInitiation(userId, requestId, evidence) {
    return transaction(async (connection) => {
      const row = await requireOwned(userId, requestId, connection, true);
      if (row.status !== "INITIATED" || row.provider_order_id !== null || evidence.requestId !== row.request_id ||
          evidence.amount !== formatPaise(row.payable_amount_paise) || !["PENDING", "FAILED"].includes(evidence.status) ||
          typeof evidence.orderId !== "string" || !evidence.orderId ||
          (evidence.status === "PENDING" ? !evidence.paymentUrl : evidence.paymentUrl !== null)) throw mismatch();
      const next = evidence.status;
      await connection.execute(`UPDATE payment_transactions SET status = ?, provider_request_id = ?, provider_order_id = ?,
        payment_link = ?, provider_response = ?, reconciliation_required = 0,
        pending_at = CASE WHEN ? = 'PENDING' THEN UTC_TIMESTAMP(3) ELSE NULL END,
        completed_at = CASE WHEN ? = 'FAILED' THEN UTC_TIMESTAMP(3) ELSE NULL END,
        failure_reason = CASE WHEN ? = 'FAILED' THEN 'PG5_INITIATION_REJECTED' ELSE NULL END
        WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)`, [next, requestId, evidence.orderId, evidence.paymentUrl,
        JSON.stringify({ source: "initiation", statuscode: next === "PENDING" ? "TXN" : "TXF" }), next, next, next, row.id]);
      await stateEvent(connection, row.id, row.status, next, "PG5_INITIATION_RESPONSE");
      return requireOwned(userId, requestId, connection);
    });
  }

  async function markUncertain(userId, requestId) {
    await db.execute(`UPDATE payment_transactions SET reconciliation_required = 1
      WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) AND request_id = ? AND gateway_code = ? AND status IN ('INITIATED', 'PENDING')`, [userId, requestId, GATEWAY]);
  }

  async function applyVerifiedStatus(userId, requestId, evidence) {
    return transaction(async (connection) => {
      const row = await requireOwned(userId, requestId, connection, true);
      if (!row.provider_order_id || evidence.requestId !== row.request_id || evidence.orderId !== row.provider_order_id ||
          evidence.amount !== formatPaise(row.payable_amount_paise) || !["SUCCESS", "PENDING", "FAILED"].includes(evidence.status)) throw mismatch();
      if (TERMINAL.has(row.status)) {
        if (row.status !== evidence.status && evidence.status !== "PENDING") {
          // Conflicting final outcomes need reconciliation, never a second posting.
          await connection.execute("UPDATE payment_transactions SET reconciliation_required = 1 WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)", [row.id]);
          return requireOwned(userId, requestId, connection);
        }
        return row;
      }
      if (row.status !== "PENDING") throw unavailable();
      const next = evidence.status;
      const safeEvidence = { source: "check-status", status: next, amount: evidence.amount,
        charges: evidence.charges ?? null, settlementAmount: evidence.settlementAmount ?? null };
      if (next === "SUCCESS") await creditWallet(connection, row, evidence);
      await connection.execute(`UPDATE payment_transactions SET status = ?, provider_response = ?, reconciliation_required = 0,
        utr = ?, payment_method = ?, completed_at = CASE WHEN ? IN ('SUCCESS', 'FAILED') THEN UTC_TIMESTAMP(3) ELSE NULL END,
        failure_reason = CASE WHEN ? = 'FAILED' THEN 'PG5_PAYMENT_FAILED' ELSE NULL END WHERE id = CAST(CAST(? AS CHAR) AS UNSIGNED)`,
        [next, JSON.stringify(safeEvidence), evidence.utr ?? null, evidence.paymentMode ?? null, next, next, row.id]);
      if (row.status !== next) await stateEvent(connection, row.id, row.status, next, "PG5_VERIFIED_STATUS", safeEvidence);
      return requireOwned(userId, requestId, connection);
    });
  }

  async function creditWallet(connection, row, evidence) {
    // Payment lock (already held) + wallet lock + immutable ledger keys + single
    // DB transaction prevent concurrent or repeated verification from double crediting.
    const [[wallet]] = await connection.execute("SELECT CAST(mainbalance AS CHAR) AS mainbalance FROM user_wallets WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED) FOR UPDATE", [row.user_id]);
    if (!wallet) throw unavailable();
    let balance = decimalPaise(wallet.mainbalance);
    const credit = unsigned(row.wallet_credit_paise);
    const cashback = unsigned(row.cashback_paise);
    const points = unsigned(row.reward_points);
    const coins = decimalCoins(row.coins_earned ?? "0");
    if (credit + cashback <= 0n || balance + credit + cashback > MAX_WALLET_PAISE) throw unavailable();
    for (const [type, amount, suffix] of [["CREDIT", credit, "add-money"], ["CASHBACK", cashback, "cashback"]]) {
      if (amount === 0n) continue;
      const next = balance + amount;
      await connection.execute(`INSERT INTO wallet_ledger_entries
        (user_id, wallet_balance_type, entry_type, amount, balance_before, balance_after, payment_id, idempotency_key, reason, provider_reference)
        VALUES (?, 'MAIN', ?, ?, ?, ?, ?, ?, 'ADD_MONEY_SETTLEMENT', ?)`,
        [row.user_id, type, formatPaise(amount), formatPaise(balance), formatPaise(next), row.id, digest(`${row.request_id}:${suffix}`), evidence.utr ?? null]);
      balance = next;
    }
    if (points > 0n) await connection.execute(`INSERT INTO reward_ledger_entries
      (user_id, payment_id, entry_type, points, idempotency_key, reason) VALUES (?, ?, 'CREDIT', ?, ?, 'ADD_MONEY_SETTLEMENT')`,
      [row.user_id, row.id, points.toString(), digest(`${row.request_id}:reward-points`)]);
    if (coinsArePositive(coins)) await connection.execute(`INSERT INTO coin_ledger_entries
      (user_id, payment_id, entry_type, coins, idempotency_key, reason)
      VALUES (?, ?, 'CREDIT', ?, ?, 'ADD_MONEY_SETTLEMENT')`,
    [row.user_id, row.id, coins, digest(`${row.request_id}:coins`)]);
    const [updated] = await connection.execute("UPDATE user_wallets SET mainbalance = ? WHERE user_id = CAST(CAST(? AS CHAR) AS UNSIGNED)", [formatPaise(balance), row.user_id]);
    if (updated.affectedRows !== 1) throw unavailable();
  }

  return Object.freeze({ customerFor, findByKey, findOwned, create, saveInitiation, markUncertain, applyVerifiedStatus });
}
export { createSilverPg5Repository, formatPaise };
