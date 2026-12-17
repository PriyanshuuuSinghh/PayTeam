import assert from "node:assert/strict";
import test from "node:test";
import {
  getSessionTag,
  getSessionRevision,
  setSessionTag,
  clearLegacyBrowserData,
} from "../src/api/sessionState.js";

test("switching browser sessions invalidates late responses and legacy credential storage", () => {
  setSessionTag("old");
  const oldRequest = getSessionRevision();
  setSessionTag("new");
  assert.notEqual(getSessionRevision(), oldRequest);
  assert.equal(getSessionTag(), "new");
  const activeRequest = getSessionRevision();
  setSessionTag("new");
  assert.equal(getSessionRevision(), activeRequest);
  setSessionTag(null);
  assert.notEqual(getSessionRevision(), activeRequest);
  const storage = new Map([
    ["accessToken", "token"],
    ["user", "{}"],
    ["adminUser", "{}"],
    ["theme", "dark"],
  ]);
  clearLegacyBrowserData({ removeItem: (key) => storage.delete(key) });
  assert.deepEqual([...storage], [["theme", "dark"]]);
});
