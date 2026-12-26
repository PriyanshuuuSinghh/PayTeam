import assert from "node:assert/strict";
import test from "node:test";
import { createReadCache, sharedReadCache } from "../src/hooks/readCache.js";
import { getSessionRevision, setSessionTag } from "../src/api/sessionState.js";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test("shared read uses one network request; removing one observer does not abort its sibling", async () => {
  const cache = createReadCache();
  const first = new AbortController(), second = new AbortController();
  const work = deferred();
  let calls = 0, network;
  const load = signal => { ++calls; network = signal; return work.promise; };
  const a = cache.read("r", load, first.signal);
  const b = cache.read("r", load, second.signal);
  await Promise.resolve();
  const aborted = assert.rejects(a, { name: "AbortError" });
  first.abort();
  await aborted;
  assert.equal(calls, 1);
  assert.equal(network.aborted, false);
  work.resolve({ total: 4 });
  assert.deepEqual(await b, { total: 4 });
  assert.deepEqual(cache.peek("r", 1000).data, { total: 4 });
});

test("last observer cancels network and cannot populate cache with late data", async () => {
  const cache = createReadCache();
  const owner = new AbortController(), work = deferred();
  let network;
  const result = cache.read("r", signal => { network = signal; return work.promise; }, owner.signal);
  await Promise.resolve();
  const aborted = assert.rejects(result, { name: "AbortError" });
  owner.abort();
  await aborted;
  assert.equal(network.aborted, true);
  work.resolve("late");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cache.peek("r", 1000), undefined);
});

test("session or mutation invalidation prevents old read from repopulating cache", async () => {
  const cache = createReadCache();
  const work = deferred();
  const signal = new AbortController().signal;
  const old = cache.read("wallet-log", () => work.promise, signal);
  cache.invalidate();
  const current = cache.read("wallet-log", async () => "current", signal);
  await current;
  work.resolve("old");
  assert.equal(await old, "old");
  assert.equal(cache.peek("wallet-log", 1000).data, "current");
});

test("snapshots are bounded and expire; unsuccessful responses are not cached", async () => {
  let now = 100;
  const cache = createReadCache({ now: () => now, limit: 2 });
  const signal = new AbortController().signal;
  for (const key of ["one", "two", "three"]) await cache.read(key, async () => key, signal);
  assert.equal(cache.peek("one", 100), undefined);
  assert.equal(cache.peek("two", 100).data, "two");
  now = 200;
  assert.equal(cache.peek("three", 100), undefined);
  await assert.rejects(cache.read("two", async () => { throw new Error("unavailable"); }, signal), /unavailable/);
  assert.equal(cache.peek("two", 1000), undefined);
});

test("changing the authenticated browser session purges all read snapshots", async () => {
  setSessionTag("first");
  const key = JSON.stringify([getSessionRevision(), "report"]);
  await sharedReadCache.read(key, async () => "private", new AbortController().signal);
  assert.equal(sharedReadCache.peek(key, 1000).data, "private");
  setSessionTag("second");
  assert.equal(sharedReadCache.peek(key, 1000), undefined);
  setSessionTag(null);
});
