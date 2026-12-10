import assert from "node:assert/strict";
import test from "node:test";
import { QueryObserver } from "@tanstack/react-query";
import { createAdminQueryClient } from "../../../../src/features/admin/adminQueryClient.js";
import { getKycReviewDay } from "../../../../src/features/admin/hooks/useKycReviewDay.js";

test("the KYC day changes at Asia/Kolkata midnight, including year rollover", () => {
  const midnight = Date.parse("2026-12-31T18:30:00.000Z");
  assert.deepEqual(getKycReviewDay(midnight - 1), { start: midnight - 86_400_000, end: midnight });
  assert.deepEqual(getKycReviewDay(midnight), { start: midnight, end: midnight + 86_400_000 });
});

test("previous-day list and summary requests cannot overwrite the new reporting day", async () => {
  const midnight = Date.parse("2026-12-31T18:30:00.000Z");
  const yesterday = getKycReviewDay(midnight - 1).start;
  const today = getKycReviewDay(midnight).start;
  const client = createAdminQueryClient();
  for (const prefix of [["admin-kyc", "list", "reviewed-today", 2], ["admin-metric", "kyc-review-summary"]]) {
    let release, oldSignal;
    const observer = new QueryObserver(client, {
      queryKey: [...prefix, yesterday],
      queryFn: ({ signal }) => {
        oldSignal = signal;
        return new Promise((resolve) => { release = resolve; });
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      observer.setOptions({ queryKey: [...prefix, today], queryFn: async () => "new day" });
      await observer.refetch();
      release("old day");
      await Promise.resolve();
      assert.equal(oldSignal.aborted, true);
      assert.equal(observer.getCurrentResult().data, "new day");
      assert.equal(client.getQueryData([...prefix, yesterday]), undefined);
    } finally {
      unsubscribe();
    }
  }
  client.clear();
});
