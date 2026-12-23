import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMobirouteLoginSender,
  createMobirouteOtpSender,
} from "../src/modules/auth/mobirouteLoginSms.js";
import recoveryDelivery from "../src/modules/auth/recoveryDelivery.js";

const env = {
  MOBIROUTE_API_URL: "https://sms.example.test/domestic/sendsms/bulksms.php",
  MOBIROUTE_USERNAME: "login-user",
  MOBIROUTE_PASSWORD: "synthetic&password",
  MOBIROUTE_API_KEY: "unused-v2-key",
  MOBIROUTE_TYPE: "TEXT",
  MOBIROUTE_SENDER_ID: "SENDER",
  MOBIROUTE_ENTITY_ID: "entity",
  MOBIROUTE_TEMPLATE_ID: "template",
  MOBIROUTE_OTP_TEMPLATE: "Your code is {{OTP}}.\n\nPayTeam",
};
const message = { mobile: "09876543210", otp: "000123" };

test("recovery requires its own approved template with one code and one HTTPS reset link", async () => {
  const resetUrl = "https://app.example.test/reset-password?token=fixture";
  const options = {
    purpose: "recovery",
    env: {
      ...env,
      MOBIROUTE_RECOVERY_TEMPLATE_ID: "recovery-id",
      MOBIROUTE_RECOVERY_OTP_TEMPLATE: "Open {{RESET_URL}}\n\nCode {{OTP}}",
    },
    fetchImpl: async (url) => {
      assert.equal(url.searchParams.get("templateId"), "recovery-id");
      assert.equal(
        url.searchParams.get("message"),
        `Open ${resetUrl}\n\nCode 000123`,
      );
      return new Response("SUCCESS|fixture-reference");
    },
  };
  await createMobirouteOtpSender(options)({ ...message, resetUrl });
  await assert.rejects(
    createMobirouteOtpSender(options)({
      ...message,
      resetUrl: resetUrl.replace("https:", "http:"),
    }),
    /Invalid recovery SMS reset link/,
  );
  for (const template of [
    "Code {{OTP}}",
    "{{OTP}} {{RESET_URL}} {{RESET_URL}}",
  ]) {
    assert.throws(
      () =>
        createMobirouteOtpSender({
          ...options,
          env: { ...options.env, MOBIROUTE_RECOVERY_OTP_TEMPLATE: template },
        }),
      /exactly one \{\{RESET_URL\}\}/,
    );
  }
});

test("explicit mobile recovery settings use MobiRoute in development without a console fallback", async (t) => {
  const settings = {
    ...env,
    APP_ENV: "development",
    NODE_ENV: "development",
    AUTH_RECOVERY_BASE_URL: "https://app.example.test",
    MOBIROUTE_RECOVERY_TEMPLATE_ID: "recovery-id",
    MOBIROUTE_RECOVERY_OTP_TEMPLATE: "Reset here: {{RESET_URL}}. Code: {{OTP}}",
  };
  for (const [name, value] of Object.entries(settings)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const log = t.mock.method(console, "info", () => {});
  const request = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.searchParams.get("templateId"), "recovery-id");
    assert.equal(
      url.searchParams.get("message"),
      "Reset here: https://app.example.test/reset-password?token=fixture. Code: 000123",
    );
    return new Response("SUCCESS|fixture-reference");
  });
  const payload = {
    type: "mobile",
    destination: message.mobile,
    token: "fixture",
    otp: message.otp,
  };
  assert.equal(recoveryDelivery.isConfigured("mobile"), true);
  assert.equal(recoveryDelivery.usesDevelopmentConsole("mobile"), false);
  await recoveryDelivery.sendPasswordReset(payload);
  process.env.MOBIROUTE_RECOVERY_OTP_TEMPLATE = "";
  assert.equal(recoveryDelivery.isConfigured("mobile"), false);
  assert.equal(recoveryDelivery.usesDevelopmentConsole("mobile"), false);
  await assert.rejects(
    recoveryDelivery.sendPasswordReset(payload),
    /delivery is not configured/,
  );
  assert.equal(request.mock.callCount(), 1);
  assert.equal(log.mock.callCount(), 0);
});

test("sends the encoded v1 GET request with the exact configured template", async () => {
  const send = createMobirouteLoginSender({
    env,
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        username: "login-user",
        password: "synthetic&password",
        type: "TEXT",
        sender: "SENDER",
        entityId: "entity",
        templateId: "template",
        mobile: "919876543210",
        message: "Your code is 000123.\n\nPayTeam",
      });
      return new Response("SUCCESS|ref<br />");
    },
  });
  await send(message);
});

test("fails closed on provider errors, missing reference, and HTTP failures", async () => {
  for (const [body, status] of [
    ["ERR_PARAMETER", 200],
    ["SUCCESS|", 200],
    ["SUCCESS|ref", 502],
  ]) {
    const send = createMobirouteLoginSender({
      env,
      fetchImpl: async () => new Response(body, { status }),
    });
    await assert.rejects(send(message), {
      message: "MobiRoute did not confirm login SMS acceptance",
    });
  }
  assert.throws(
    () =>
      createMobirouteLoginSender({
        env: { ...env, MOBIROUTE_OTP_TEMPLATE: "Invalid" },
      }),
    /exactly one/,
  );
  assert.throws(
    () =>
      createMobirouteLoginSender({
        env: {
          ...env,
          MOBIROUTE_API_URL: env.MOBIROUTE_API_URL.replace("https:", "http:"),
        },
      }),
    /HTTPS/,
  );
});

test("recovery can use the existing OTP-only MobiRoute template without sending its browser challenge", async (t) => {
  for (const [name, value] of Object.entries({ ...env, APP_ENV: "production", NODE_ENV: "production" })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const log = t.mock.method(console, "info", () => {});
  const request = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.searchParams.get("templateId"), env.MOBIROUTE_TEMPLATE_ID);
    assert.equal(url.searchParams.get("message"), "Your code is 000123.\n\nPayTeam");
    assert.equal(url.search.includes("private-challenge"), false);
    return new Response("SUCCESS|fixture");
  });
  assert.equal(recoveryDelivery.isConfigured("mobile"), true);
  await recoveryDelivery.sendPasswordReset({ type: "mobile", destination: message.mobile, otp: message.otp, token: "private-challenge" });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(log.mock.callCount(), 0);
});
