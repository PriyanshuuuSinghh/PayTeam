import assert from "node:assert/strict";
import test from "node:test";
import { subscribeAdminRead, refreshAdminData } from "../src/hooks/adminRefresh.js";

test("a write refreshes only mounted readers in the requested groups", async () => {
  const calls = [];
  const unsubscribeSchemes = subscribeAdminRead("schemes", async () => {
    calls.push("schemes");
    return { data: "confirmed" };
  });
  const unsubscribeCustomers = subscribeAdminRead("customers", async () => {
    calls.push("customers");
  });

  try {
    assert.deepEqual(await refreshAdminData("schemes", "schemes"), [
      { data: "confirmed" },
    ]);
    assert.deepEqual(calls, ["schemes"]);
  } finally {
    unsubscribeSchemes();
    unsubscribeCustomers();
  }

  assert.deepEqual(await refreshAdminData("schemes", "customers"), []);
});

test("a failed post-write read is reported without resending the mutation", async () => {
  const error = new Error("read failed");
  const unsubscribe = subscribeAdminRead("kyc", async () => ({ error }));
  try {
    assert.deepEqual(await refreshAdminData("kyc"), [{ error }]);
  } finally {
    unsubscribe();
  }
});
