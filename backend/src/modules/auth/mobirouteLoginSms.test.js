import assert from "node:assert/strict";
import { test } from "node:test";
import { createMobirouteLoginSender } from "./mobirouteLoginSms.js";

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

test("sends the encoded v1 GET request with the exact configured template", async () => {
  const send = createMobirouteLoginSender({ env, fetchImpl: async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      username: "login-user", password: "synthetic&password", type: "TEXT", sender: "SENDER",
      entityId: "entity", templateId: "template", mobile: "919876543210",
      message: "Your code is 000123.\n\nPayTeam",
    });
    return new Response("SUCCESS|ref<br />");
  } });
  await send(message);
});

test("fails closed on provider errors, missing reference, and HTTP failures", async () => {
  for (const [body, status] of [["ERR_PARAMETER", 200], ["SUCCESS|", 200], ["SUCCESS|ref", 502]]) {
    const send = createMobirouteLoginSender({ env, fetchImpl: async () => new Response(body, { status }) });
    await assert.rejects(send(message), { message: "MobiRoute did not confirm login SMS acceptance" });
  }
  assert.throws(() => createMobirouteLoginSender({ env: { ...env, MOBIROUTE_OTP_TEMPLATE: "Invalid" } }), /exactly one/);
  assert.throws(() => createMobirouteLoginSender({ env: { ...env, MOBIROUTE_API_URL: env.MOBIROUTE_API_URL.replace("https:", "http:") } }), /HTTPS/);
});
