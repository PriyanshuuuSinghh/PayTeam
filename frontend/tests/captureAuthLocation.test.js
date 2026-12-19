import assert from "node:assert/strict";
import { test } from "node:test";
import { captureAuthLocation, createLocationContext } from "../src/myapp/auth/captureAuthLocation.js";

test("authentication location is approximate and permission is optional", async () => {
  const geolocation = { getCurrentPosition(success) { success({ coords: { latitude: 22.567891, longitude: 72.923456, accuracy: 12 } }); } };
  assert.deepEqual(await captureAuthLocation({ geolocation }), { latitude: 22.57, longitude: 72.92, accuracy: 1000 });
  assert.equal(await captureAuthLocation({ geolocation: null }), null);
  assert.equal(await captureAuthLocation({ geolocation: { getCurrentPosition(_success, error) { error(); } } }), null);
});

test("a slow permission prompt never holds up authentication indefinitely", async () => {
  assert.equal(await captureAuthLocation({ geolocation: { getCurrentPosition() {} }, timeout: 5 }), null);
});

test("invalid coordinates and browser errors leave the request free of location fields", async () => {
  for (const geolocation of [
    { getCurrentPosition() { throw new Error("Access denied"); } },
    { getCurrentPosition(accept) { accept(null); } },
    { getCurrentPosition(accept) { accept({ coords: { latitude: 91, longitude: 0 } }); } },
  ]) {
    const context = createLocationContext({ geolocation });
    assert.deepEqual(await context.capture(), {});
  }
});

test("late permission applies only to its own OTP and never changes the first request", async () => {
  let allow;
  const geolocation = { getCurrentPosition(callback) { allow = callback; } };
  const context = createLocationContext({ geolocation, waitMs: 1 });
  const fields = await context.capture();
  const firstRequest = { ...fields };
  context.bind("current", fields);
  assert.deepEqual(context.read("current"), {});
  allow({ coords: { latitude: 0, longitude: -16.129, accuracy: 12 } });
  await Promise.resolve();
  assert.deepEqual(firstRequest, {});
  assert.deepEqual(context.read("other"), {});
  const expected = { location: { latitude: 0, longitude: -16.13, accuracy: 1000 } };
  assert.deepEqual(context.read("current"), expected);
  context.clear("other");
  assert.deepEqual(context.read("current"), expected);
  context.clear("current");
  assert.deepEqual(context.read("current"), {});
});

test("an older result cannot overwrite a newer attempt or a denied location", async () => {
  const pending = [];
  const geolocation = { getCurrentPosition(allow, deny) { pending.push({ allow, deny }); } };
  const context = createLocationContext({ geolocation, waitMs: 1 });
  context.bind("first", await context.capture());
  context.bind("next", await context.capture());
  pending[1].deny();
  pending[0].allow({ coords: { latitude: 20, longitude: 60 } });
  await Promise.resolve();
  assert.deepEqual(context.read("first"), {});
  assert.deepEqual(context.read("next"), {});
});

test("immediate fixes expire after five minutes without refresh on resend", async t => {
  const geolocation = { getCurrentPosition(accept) { accept({ coords: { latitude: 12, longitude: 34 } }); } };
  const context = createLocationContext({ geolocation });
  const fields = await context.capture();
  assert.equal(fields.location.latitude, 12);
  const start = Date.now();
  const clock = t.mock.method(Date, "now", () => start);
  context.bind("active", fields);
  clock.mock.mockImplementation(() => start + 299_999);
  assert.deepEqual(context.read("active"), fields);
  clock.mock.mockImplementation(() => start + 300_000);
  assert.deepEqual(context.read("active"), {});
});
