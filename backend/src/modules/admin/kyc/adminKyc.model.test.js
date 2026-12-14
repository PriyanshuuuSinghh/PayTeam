
  import assert from "node:assert/strict";
  import { test } from "node:test";

  import pool from "../../../config/db.js";
import { getKolkataDayWindow } from "../../../utils/metricRecordWindow.js";
import {
  findKycApplications,
  countKycApplications,
  rejectKycCase,
} from "./adminKyc.model.js";
import adminKycModel from "./adminKyc.model.js";

test("Kolkata day windows advance at local midnight, including across the year boundary", () => {
  const midnight = Date.parse("2026-12-31T18:30:00Z") / 1000;
  assert.deepEqual(getKolkataDayWindow(midnight - 1), { start: midnight - 86400, end: midnight });
  assert.deepEqual(getKolkataDayWindow(midnight), { start: midnight, end: midnight + 86400 });
});

test("selfie lookup reads only eligible assets from the latest case and detects ambiguity", async (t) => {
  const rows = [{ id: 16 }, { id: 17 }];
  const execute = t.mock.method(pool, "execute", async (sql, params) => {
    assert.match(sql, /SELECT id FROM kyc_cases/);
    assert.match(sql, /WHERE user_id = \?/);
    assert.match(sql, /ORDER BY created_at DESC, id DESC/);
    assert.match(sql, /asset_type = 'selfie'/);
    assert.match(sql, /status IN \('uploaded', 'verified'\)/);
    assert.match(sql, /LIMIT 2/);
    assert.deepEqual(params, [52]);
    return [rows];
  });
  assert.deepEqual(await adminKycModel.findActiveSelfiesByUserId(52), rows);
  assert.equal(execute.mock.callCount(), 1);
});

test("review summary uses decision history and derives totals from numeric breakdowns", async (t) => {
  const mock = t.mock.method(pool, "execute", async (sql, params) => {
    assert.match(sql, /FROM kyc_status_history/);
    assert.match(sql, /created_at >= FROM_UNIXTIME\(\?\) AND created_at < FROM_UNIXTIME\(\?\)/);
    assert.match(sql, /PARTITION BY case_id ORDER BY created_at DESC, id DESC/);
    assert.doesNotMatch(sql, /updated_at/i);
    assert.deepEqual(params, ["submitted", "under_review", 10, 20, "submitted", "under_review", "submitted", "under_review"]);
    return [[{ new_submissions: "12", in_review: "3", approved_today: "4", rejected_today: "5" }]];
  });
  assert.deepEqual(await adminKycModel.getKycReviewSummary(["submitted", "under_review"], { start: 10, end: 20 }), {
    awaitingReview: 15, newSubmissions: 12, inReview: 3, reviewedToday: { total: 9, approved: 4, rejected: 5 },
  });
  assert.equal(mock.mock.callCount(), 1);
});

test("Reviewed today rows and count share the summary's ranked decision history", async (t) => {
  const statuses = ["submitted", "under_review"];
  const decisionWindow = { start: 10, end: 20 };
  const calls = [];
  t.mock.method(pool, "execute", async (sql, params) => {
    calls.push({ sql, params });
    return [[{ total: 0 }]];
  });
  await adminKycModel.getKycReviewSummary(statuses, decisionWindow);
  await findKycApplications({ statuses, filters: { decisionWindow }, limit: 10, offset: 20 });
  await countKycApplications(statuses, { decisionWindow });
  const [summary, list, count] = calls;
  const cte = summary.sql.split("\n     SELECT COUNT")[0];
  assert.ok(list.sql.startsWith(cte));
  assert.ok(count.sql.startsWith(cte));
  assert.match(list.sql, /d\.new_status AS decision_status/);
  assert.match(list.sql, /ORDER BY kc\.submitted_at DESC, kc\.id DESC/);
  const scope = count.sql.split("SELECT COUNT(*) AS total ")[1];
  assert.ok(list.sql.includes(scope));
  assert.deepEqual(count.params, [...statuses, 10, 20]);
  assert.deepEqual(list.params, [...count.params, 10, 20]);
});

test("KYC cohort list and count share the customer, date and completed-step filters", async (t) => {
  const calls = [];
  t.mock.method(pool, "execute", async (sql, params) => {
    calls.push(params);
    assert.match(sql, /UNIX_TIMESTAMP\(kc\.created_at\) >= \? AND UNIX_TIMESTAMP\(kc\.created_at\) < \?/);
    assert.match(sql, /cr\.slug = 'US'/);
    assert.match(sql, /ks\.status = 'completed' AND ks\.step_number <= \?\) = \?/);
    return sql.includes("AS total") ? [[{ total: 0 }]] : [[]];
  });
  const statuses = ["pending", "submitted"];
  const filters = { window: { start: 10, end: 20 }, step: 3 };
  await findKycApplications({ statuses, limit: 10, offset: 0, filters });
  await countKycApplications(statuses, filters);
  assert.deepEqual(calls, [
    ["pending", "submitted", 10, 20, 3, 3, 10, 0],
    ["pending", "submitted", 10, 20, 3, 3],
  ]);
});

  test("adminKyc.model: fetches applications with status and pagination filters", async () => {
    const originalExecute = pool.execute;

    try {
      let capturedSql = "";
      let capturedParams = [];

      pool.execute = async (sql, params) => {
        capturedSql = sql;
        capturedParams = params;

        return [
          [
            {
              case_id: 1,
              user_id: 10,
              name: "Test User",
              email: "test@example.com",
              kyc_status: "submitted",
            },
          ],
          [],
        ];
      };

      const result = await findKycApplications({
        statuses: ["submitted", "under_review"],
        limit: 10,
        offset: 20,
      });

      assert.match(capturedSql, /WHERE kc\.status IN \(\?, \?\)/);
      assert.match(capturedSql, /LIMIT \? OFFSET \?/);
      assert.deepEqual(capturedParams, [
        "submitted",
        "under_review",
        10,
        20,
      ]);

      assert.equal(result.length, 1);
      assert.equal(result[0].case_id, 1);

      // The list query must not select sensitive identity or bank details.
      assert.doesNotMatch(capturedSql, /aadhaar_number|pan_number|account_number/i);
    } finally {
      pool.execute = originalExecute;
    }
  });

  test("adminKyc.model: counts applications for the requested statuses", async () => {
    const originalExecute = pool.execute;

    try {
      let capturedSql = "";
      let capturedParams = [];

      pool.execute = async (sql, params) => {
        capturedSql = sql;
        capturedParams = params;

        return [[{ total: 25 }], []];
      };

      const result = await countKycApplications([
        "submitted",
        "under_review",
      ]);

      assert.match(capturedSql, /SELECT COUNT\(\*\) AS total/);
      assert.match(capturedSql, /WHERE kc\.status IN \(\?, \?\)/);
      assert.deepEqual(capturedParams, ["submitted", "under_review"]);
      assert.equal(result, 25);
    } finally {
      pool.execute = originalExecute;
    }
  });

  test("adminKyc.model: rejects an empty status array when fetching applications", async () => {
    await assert.rejects(
      findKycApplications({
        statuses: [],
        limit: 10,
        offset: 0,
      }),
      /At least one KYC status is required/,
    );
  });

  test("adminKyc.model: rejects an empty status array when counting applications", async () => {
    await assert.rejects(
      countKycApplications([]),
      /At least one KYC status is required/,
    );
  });

//
// ADMIN KYC REJECTION MODEL TESTS
//

test(
  "adminKyc.model: rejects a case using parameterized SQL",
  async () => {
    let capturedSql = "";
    let capturedParams = [];

    const connection = {
      execute: async (sql, params) => {
        capturedSql = sql;
        capturedParams = params;

        return [{ affectedRows: 1 }];
      },
    };

    const result = await rejectKycCase(
      connection,
      14,
      "Video KYC recording is unclear",
    );

    assert.equal(result, true);

    assert.match(
      capturedSql,
      /UPDATE kyc_cases/,
    );

    assert.match(
      capturedSql,
      /status = 'rejected'/,
    );

    assert.match(
      capturedSql,
      /rejection_reason = \?/,
    );

    assert.match(
      capturedSql,
      /status IN \('submitted', 'under_review'\)/,
    );

    assert.deepEqual(capturedParams, [
      "Video KYC recording is unclear",
      14,
    ]);
  },
);

test(
  "adminKyc.model: reports failure when no KYC row was updated",
  async () => {
    const connection = {
      execute: async () => [
        { affectedRows: 0 },
      ],
    };

    const result = await rejectKycCase(
      connection,
      14,
      "Invalid KYC media",
    );

    assert.equal(result, false);
  },
);
