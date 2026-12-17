import assert from "node:assert/strict";
import test from "node:test";
import { createLatestRead } from "../src/hooks/latestRead.js";

test("a replaced read cannot overwrite a newer result", async () => {
  const reader = createLatestRead();
  const values = [];
  let resolveOld;
  let oldSignal;
  const old = reader.run(
    (signal) => {
      oldSignal = signal;
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    },
    (result) => values.push(result.data),
  );
  await Promise.resolve();

  await reader.run(
    async () => "new",
    (result) => values.push(result.data),
  );
  resolveOld("old");

  assert.deepEqual(await old, { aborted: true });
  assert.equal(oldSignal.aborted, true);
  assert.deepEqual(values, ["new"]);
});

test("leaving a page cancels a pending read and ignores a late response", async () => {
  const reader = createLatestRead();
  let resolve;
  let signal;
  const read = reader.run(
    (value) => {
      signal = value;
      return new Promise((done) => {
        resolve = done;
      });
    },
    () => assert.fail("Disposed result must not be committed"),
  );
  await Promise.resolve();

  reader.cancel();
  resolve("late");
  assert.deepEqual(await read, { aborted: true });
  assert.equal(signal.aborted, true);
});

test("a periodic refresh does not overlap a read already in flight", async () => {
  const reader = createLatestRead();
  let resolve;
  const first = reader.run(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
    () => {},
  );
  await Promise.resolve();
  const second = reader.run(
    () => assert.fail("Duplicate request"),
    () => {},
    { replace: false },
  );
  assert.equal(second, first);
  resolve(42);
  assert.deepEqual(await second, { data: 42 });
});

test("a failed read reports the error without an automatic retry", async () => {
  const reader = createLatestRead();
  const failure = new Error("unavailable");
  let calls = 0;
  const result = await reader.run(
    async () => {
      calls += 1;
      throw failure;
    },
    (value) => assert.equal(value.error, failure),
  );
  assert.equal(result.error, failure);
  assert.equal(calls, 1);
});


test("a setup cleaned up before dispatch does not send a duplicate request", async () => {
  const reader = createLatestRead();
  let requests = 0;
  const values = [];
  const load = async () => { requests++; return "confirmed"; };
  const first = reader.run(load, () => assert.fail("Disposed setup must not commit"));
  // StrictMode can replay an effect's setup and cleanup before the read starts.
  reader.cancel();
  const second = reader.run(load, result => values.push(result.data));
  assert.deepEqual(await first, { aborted: true });
  assert.deepEqual(await second, { data: "confirmed" });
  assert.equal(requests, 1);
  assert.deepEqual(values, ["confirmed"]);
});
