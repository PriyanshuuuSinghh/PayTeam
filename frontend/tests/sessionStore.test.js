import test from "node:test";
import assert from "node:assert/strict";
import { store, replaceSession } from "../src/store/index.js";

test("session replacement clears previous user and session metadata", () => {
  store.dispatch(
    replaceSession({
      status: "authenticated",
      user: { id: 10, role_id: 2 },
      session: { tag: "test-only", expiresAt: 1000 },
    }),
  );
  assert.equal(store.getState().auth.user.id, 10);
  store.dispatch(replaceSession({ status: "anonymous" }));
  assert.deepEqual(store.getState().auth, { status: "anonymous" });
  store.dispatch(replaceSession({ status: "checking" }));
});
