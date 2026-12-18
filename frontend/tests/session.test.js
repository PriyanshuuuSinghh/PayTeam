import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { SESSION_SIGNAL } from "../src/api/sessionState.js";

// Exercise the real session controller without a DOM, HTTP server or Redis.
test("healthy sessions do not refetch the profile on focus or visibility", async (t) => {
  const start = 1_800_000_000_000;
  const idleMs = 300_000;
  const session = {
    tag: "test-session",
    expiresAt: start + 3_600_000,
    idleExpiresAt: start + idleMs,
  };
  let auth = { status: "checking" };
  let reads = 0;
  let reports = 0;
  let unavailable = false;
  let replaced = false;
  const warnings = [];
  const storage = { removeItem() {}, setItem() {} };
  const browser = Object.assign(new EventTarget(), {
    localStorage: storage, sessionStorage: storage,
  });
  const document = Object.assign(new EventTarget(), { hidden: false });
  const bridge = {
    store: {
      getState: () => ({ auth }),
      dispatch: (next) => { auth = next; },
    },
    replaceSession: (next) => next,
    toast: { dismiss() {}, warning(message) { warnings.push(message); }, info() {}, error() {} },
    async getCurrentUser() {
      reads++;
      if (unavailable) throw Object.assign(new Error("Unavailable"), { response: { status: 503 } });
      if (replaced || Date.now() >= session.idleExpiresAt)
        throw Object.assign(new Error("Unauthorized"), {
          response: { status: 401, data: { code: replaced ? "SESSION_REPLACED" : "UNAUTHORIZED" } },
        });
      return { data: { id: 1 }, session: { ...session } };
    },
    async reportActivity(ageMs) {
      reports++;
      session.idleExpiresAt = Math.min(session.expiresAt, Date.now() - ageMs + idleMs);
      return session.idleExpiresAt;
    },
    async logoutBrowser() {},
  };
  const globals = { window: browser, document, localStorage: storage, BroadcastChannel: undefined, __payteamSessionTest: bridge };
  const original = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  let stop;
  t.after(() => {
    stop?.();
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });

  const target = new URL("../src/myapp/auth/session.js", import.meta.url).href;
  const modules = {
    sonner: "export const { toast } = globalThis.__payteamSessionTest;",
    "../../store/index.js": "export const { store, replaceSession } = globalThis.__payteamSessionTest;",
    "./authApi.js": "export const { getCurrentUser, reportActivity, logoutBrowser } = globalThis.__payteamSessionTest;",
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === target && Object.hasOwn(modules, specifier))
        return { url: "data:text/javascript," + encodeURIComponent(modules[specifier]), shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  let controller;
  try { controller = await import("../src/myapp/auth/session.js"); }
  finally { hooks.deregister(); }

  stop = controller.startSession();
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  await settle();
  assert.equal(auth.status, "authenticated");
  assert.equal(reads, 1);

  t.mock.timers.tick(61_000);
  browser.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.equal(reads, 1);
  assert.equal(reports, 0);

  controller.onUserActivity({ isTrusted: true });
  await settle();
  assert.equal(reports, 1);
  assert.equal(reads, 1);
  assert.equal(session.idleExpiresAt, Date.now() + idleMs);

  // Explicit security events still check the server.
  browser.dispatchEvent(Object.assign(new Event("storage"), { key: SESSION_SIGNAL }));
  await settle();
  assert.equal(reads, 2);
  assert.equal(auth.status, "authenticated");

  unavailable = true;
  browser.dispatchEvent(new Event("payteam:session-invalidated"));
  await settle();
  assert.equal(auth.status, "unavailable");
  assert.equal(reads, 3);
  unavailable = false;
  browser.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(reads, 4);
  assert.equal(auth.status, "authenticated");

  t.mock.timers.tick(idleMs - 30_000);
  assert.ok(warnings.length > 0);
  assert.equal(reads, 4);
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(reads, 5);
  assert.equal(auth.status, "anonymous");
  browser.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(reads, 5);

  // Restore a session and verify that a replacement still signs this tab out.
  session.idleExpiresAt = Date.now() + idleMs;
  await controller.acceptLogin();
  assert.equal(auth.status, "authenticated");
  replaced = true;
  browser.dispatchEvent(new Event("payteam:session-invalidated"));
  await settle();
  assert.equal(auth.status, "anonymous");
  assert.equal(reads, 7);
});
