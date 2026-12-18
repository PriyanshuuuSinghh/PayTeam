import assert from "node:assert/strict";
import test from "node:test";
import { createLatestRead } from "../src/hooks/latestRead.js";
import { getKycReviewDay } from "../src/myapp/admin/hooks/useKycReviewDay.js";

test("the KYC day changes at Asia/Kolkata midnight, including year rollover", () => {
  const midnight = Date.parse("2026-12-31T18:30:00.000Z");
  assert.deepEqual(getKycReviewDay(midnight - 1), {
    start: midnight - 86_400_000,
    end: midnight,
  });
  assert.deepEqual(getKycReviewDay(midnight), {
    start: midnight,
    end: midnight + 86_400_000,
  });
});

test("a previous-day read cannot overwrite the new reporting day", async () => {
  const reader = createLatestRead();
  const values = [];
  let release;
  let oldSignal;
  const previous = reader.run(
    (signal) => {
      oldSignal = signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    (result) => values.push(result.data),
  );
  await Promise.resolve();

  await reader.run(
    async () => "new day",
    (result) => values.push(result.data),
  );
  release("old day");
  assert.deepEqual(await previous, { aborted: true });
  assert.equal(oldSignal.aborted, true);
  assert.deepEqual(values, ["new day"]);
});
