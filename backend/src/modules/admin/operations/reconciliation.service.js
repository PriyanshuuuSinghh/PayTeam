import { rows, transaction } from "./repository.js";
import { choice, fields, invalid, listQuery, text } from "./validation.js";
import { createStatusCheckCapability } from "./statusCheck.service.js";

// These are current transaction states, not inferred provider outcomes.
// Text from independently defined tables uses one explicit collation.
const comparable = (column) =>
  `CONVERT(${column} USING utf8mb4) COLLATE utf8mb4_0900_ai_ci`;
const queue = `(
 SELECT 'PG' AS service, 'PG' AS source, p.id, p.user_id,
   ${comparable("p.request_id")} AS request_id, ${comparable("p.gateway_code")} AS gateway,
   ${comparable("p.status")} AS status, p.payable_amount_paise AS amount_paise,
   NULL AS held_paise, ${comparable("p.provider_order_id")} AS provider_reference,
   ${comparable("p.utr")} AS utr, p.initiated_at AS created_at,
   p.reconciliation_required AS flagged
 FROM payment_transactions p
 WHERE p.reconciliation_required=1 OR p.status IN ('INITIATED','PENDING')
 UNION ALL
 SELECT 'DMT','WALLET',p.id,p.user_id,
   ${comparable("p.request_id")},NULL,${comparable("p.status")},p.amount_paise,
   CASE WHEN r.state='HELD' THEN r.amount_paise ELSE NULL END,
   ${comparable("p.provider_reference")},${comparable("p.provider_utr")},p.created_at,
   p.reconciliation_required
 FROM payouts p
 JOIN dmt_payout_dispatch_details d ON d.payout_id=p.id AND d.user_id=p.user_id
 LEFT JOIN payout_reservations r ON r.payout_id=p.id AND r.user_id=p.user_id
 WHERE p.reconciliation_required=1 OR p.status IN ('PENDING','UNKNOWN')
 UNION ALL
 SELECT 'BBPS','BBPS',b.id,b.user_id,${comparable("b.request_id")},NULL,${comparable("b.status")},
   b.payable_paise,NULL,${comparable("b.provider_reference")},NULL,b.created_at,0
 FROM bbps_orders b WHERE b.status='PENDING'
 UNION ALL
 SELECT 'DMT_TEST','DEVELOPMENT_TEST',p.id,p.user_id,${comparable("p.request_id")},NULL,
   ${comparable("p.status")},p.amount_paise,NULL,${comparable("p.provider_reference")},
   ${comparable("p.utr")},p.created_at,p.reconciliation_required
 FROM dmt_dev_unfunded_payouts p
 WHERE p.status IN ('PENDING','UNKNOWN') OR p.reconciliation_required=1
) q JOIN users u ON u.id=q.user_id`;

const history = `dmt_payout_admin_reconciliations a
 JOIN payouts p ON p.id=a.payout_id
 JOIN users u ON u.id=p.user_id`;
const rupees = (value) => {
  const n = BigInt(value);
  return `${n / 100n}.${String(n % 100n).padStart(2, "0")}`;
};

export function createReconciliationService(
  pool,
  { canCheck = createStatusCheckCapability() } = {},
) {
  return {
    async list(query) {
      fields(query, ["view", "service", "state", "search", "page", "pageSize"]);
      const view = choice(query.view ?? "queue", ["queue", "history"], "view");
      const service = choice(
        query.service ?? "all",
        ["all", "PG", "DMT", "BBPS", "DMT_TEST"],
        "service",
      );
      const state = choice(
        query.state ?? "all",
        ["all", "flagged", "awaiting"],
        "state",
      );
      const q = listQuery({ page: query.page, pageSize: query.pageSize }, []);
      q.search = text(query.search, 255, "Search", true);
      const predicates = [],
        params = [];
      const recorded = view === "history";
      if (recorded) {
        // Only durable funded-DMT admin outcome records constitute this history.
        if (!["all", "DMT"].includes(service) || state !== "all")
          throw invalid("Recorded resolutions only support funded DMT history");
        if (q.search) {
          predicates.push(
            "(p.request_id=? OR CAST(p.user_id AS CHAR)=? OR a.evidence_reference=?)",
          );
          params.push(q.search, q.search, q.search);
        }
      } else {
        if (service === "all") predicates.push("q.service<>'DMT_TEST'");
        else {
          predicates.push("q.service=?");
          params.push(service);
        }
        if (q.search) {
          predicates.push(
            "(q.request_id=? OR CAST(q.user_id AS CHAR)=? OR q.provider_reference=?)",
          );
          params.push(q.search, q.search, q.search);
        }
      }
      const where = predicates.length
        ? " WHERE " + predicates.join(" AND ")
        : "";
      const from = `FROM ${recorded ? history : queue}${where}`;
      return transaction(pool, async (db) => {
        const [stats] = await rows(
          db,
          `SELECT COUNT(*) AS total,
          ${recorded ? "0 AS flagged, 0 AS awaiting" : "COALESCE(SUM(q.flagged=1),0) AS flagged, COALESCE(SUM(q.flagged=0),0) AS awaiting"}
          ${from}`,
          params,
        );
        const condition =
          state === "all"
            ? ""
            : ` AND q.flagged=${state === "flagged" ? 1 : 0}`;
        const records = await rows(
          db,
          recorded
            ? `SELECT
          CONCAT('DMT:',p.id) AS id,'DMT' AS service,'WALLET' AS source,
          p.request_id AS requestId,CAST(p.user_id AS CHAR) AS customerId,u.name AS customerName,
          a.status,CAST(p.amount_paise AS CHAR) AS amountPaise,
          p.provider_reference AS providerReference,a.utr,a.created_at AS createdAt,
          a.evidence_reference AS evidenceReference,CAST(a.admin_user_id AS CHAR) AS adminId,
          0 AS flagged
          ${from} ORDER BY a.created_at DESC,p.id DESC LIMIT ? OFFSET ?`
            : `SELECT CONCAT(q.service,':',q.id) AS id,q.service,q.source,q.request_id AS requestId,
          CAST(q.user_id AS CHAR) AS customerId,u.name AS customerName,q.gateway,q.status,
          CAST(q.amount_paise AS CHAR) AS amountPaise,CAST(q.held_paise AS CHAR) AS heldPaise,
          q.provider_reference AS providerReference,q.utr,q.created_at AS createdAt,q.flagged
          ${from}${condition} ORDER BY q.flagged DESC,q.created_at ASC,q.id ASC,q.service ASC LIMIT ? OFFSET ?`,
          [...params, q.pageSize, q.offset],
        );
        const summary = {
          total: Number(stats.total),
          flagged: Number(stats.flagged),
          awaiting: Number(stats.awaiting),
        };
        return {
          rows: records.map((row) => ({
            ...row,
            flagged: Number(row.flagged) === 1,
            statusCheckAvailable: !recorded && canCheck(row),
            amount: rupees(row.amountPaise),
          })),
          summary,
          total: state === "all" ? summary.total : summary[state],
          page: q.page,
          pageSize: q.pageSize,
        };
      });
    },
  };
}
