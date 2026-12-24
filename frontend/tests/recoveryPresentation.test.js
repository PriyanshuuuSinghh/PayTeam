import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const noop = () => {};
const defaultProps = {
  step: "request", identifier: "customer@example.invalid", setIdentifier: noop,
  otp: "", setOtp: noop, password: "", setPassword: noop,
  confirmation: "", setConfirmation: noop, error: null, dismissError: noop,
  busy: false, remaining: 0, otpRemaining: 300,
  requestRecovery: noop, submitOtp: noop, submitReset: noop, restart: noop,
};
const html = (element) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, element));
const buttons = (markup) => [...markup.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => button);
const buttonNamed = (markup, name) => {
  const button = buttons(markup).find((candidate) => candidate.includes(name));
  assert.ok(button, `Missing ${name} button`);
  return button;
};

test("recovery steps use a single glass card and preserve OTP and reset interaction guards", async (t) => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, ws: false }, appType: "custom",
  });
  try {
    const { default: Steps } = await server.ssrLoadModule("/src/pages/auth/RecoverySteps.jsx");
    const { AuthShell } = await server.ssrLoadModule("/src/pages/auth/AuthShell.jsx");
    const { ForgotPasswordPage } = await server.ssrLoadModule("/src/pages/auth/ForgotPasswordPage.jsx");
    const render = (props) => html(createElement(AuthShell, { mode: "recovery" },
      createElement(Steps, { ...defaultProps, ...props })));

    await t.test("initial route renders one centered form, no artwork and no OTP dialog", () => {
      const markup = html(createElement(ForgotPasswordPage));
      assert.match(markup, /pt-recovery-shell/);
      assert.equal((markup.match(/<form\b/g) || []).length, 1);
      assert.equal((markup.match(/pt-form-content pt-recovery-card/g) || []).length, 1);
      assert.match(markup, /Forgot password\?/);
      assert.match(markup, /If your account is eligible/);
      assert.match(markup, /background-auth-light-wide\.webp/);
      assert.doesNotMatch(markup, /<dialog\b|pt-visual|recovery-otp|new-password/);
      assert.doesNotMatch(buttonNamed(markup, "Send OTP"), /\bdisabled=/);
      const cooldown = render({ remaining: 12 });
      assert.match(buttonNamed(cooldown, "Try again in 12s"), /\bdisabled=/);
    });

    await t.test("OTP screen retains numeric one-time-code input, six cells and a single submission form", () => {
      const markup = render({ step: "otp", otp: "012345", remaining: 25, otpRemaining: 270 });
      assert.equal((markup.match(/<form\b/g) || []).length, 1);
      assert.equal((markup.match(/class="pt-otp-cell /g) || []).length, 6);
      assert.match(markup, /id="recovery-otp"/);
      assert.match(markup, /inputMode="numeric"/i);
      assert.match(markup, /autoComplete="one-time-code"/i);
      assert.match(markup, /value="012345"/);
      assert.match(markup, /4:30/);
      assert.doesNotMatch(markup, /<dialog\b|forgot-identifier|new-password|customer@example\.invalid/);
      assert.doesNotMatch(buttonNamed(markup, "Verify OTP"), /\bdisabled=/);
      assert.match(buttonNamed(markup, "Resend code in 25s"), /\bdisabled=/);
      assert.match(markup, /Change email or mobile number/);
    });

    await t.test("incomplete, expired and in-flight OTPs cannot be submitted; expired codes can be resent", () => {
      const incomplete = render({ step: "otp", otp: "12345" });
      assert.match(buttonNamed(incomplete, "Verify OTP"), /\bdisabled=/);
      const expired = render({ step: "otp", otp: "123456", otpRemaining: 0, remaining: 0 });
      assert.match(expired, /Code expired/);
      assert.match(buttonNamed(expired, "Verify OTP"), /\bdisabled=/);
      assert.doesNotMatch(buttonNamed(expired, "Resend code"), /\bdisabled=/);
      const busy = render({ step: "otp", otp: "123456", busy: true });
      for (const name of ["Please wait", "Resend code", "Change email or mobile number"])
        assert.match(buttonNamed(busy, name), /\bdisabled=/);
      const linkRecovery = render({ step: "otp", otp: "", identifier: "" });
      assert.doesNotMatch(linkRecovery, /Resend code/);
      assert.match(linkRecovery, /Request a new code/);
    });

    await t.test("reset form shows both password inputs and retains deadline and resend controls", () => {
      const markup = render({ step: "reset", otp: "123456", otpRemaining: 61 });
      assert.equal((markup.match(/<form\b/g) || []).length, 1);
      assert.equal((markup.match(/type="password"/g) || []).length, 2);
      assert.equal((markup.match(/autoComplete="new-password"/gi) || []).length, 2);
      assert.match(markup, /Verification expires in 1:01/);
      assert.doesNotMatch(markup, /<dialog\b|recovery-otp|forgot-identifier/);
      assert.doesNotMatch(buttonNamed(markup, "Reset password"), /\bdisabled=/);
      const expired = render({ step: "reset", otpRemaining: 0 });
      assert.match(buttonNamed(expired, "Reset password"), /\bdisabled=/);
      assert.match(expired, /Verification expired/);
      assert.doesNotMatch(buttonNamed(expired, "Resend code"), /\bdisabled=/);
      assert.match(expired, /Start over/);
    });

    await t.test("success only shows sign-in, and errors stay visible on the active form", () => {
      const success = render({ step: "success" });
      assert.match(success, /Password updated!/);
      assert.match(success, /href="\/login"/);
      assert.equal((success.match(/href="\/login"/g) || []).length, 1);
      assert.doesNotMatch(success, /<form\b|recovery-otp|new-password/);
      const error = render({ step: "otp", error: { type: "VALIDATION_ERROR", title: "Check your details", message: "Invalid code" } });
      assert.match(error, /role="alert"/);
      assert.match(error, /Invalid code/);
    });

    await t.test("login and registration continue to use their original split glass shells", () => {
      for (const mode of ["login", "register"]) {
        const markup = html(createElement(AuthShell, { mode, verification: true }, "Fixture"));
        assert.match(markup, /pt-visual/);
        assert.match(markup, /Payments for everyday life/);
        assert.match(markup, /background-kyc-light-wide\.webp/);
        assert.doesNotMatch(markup, /pt-recovery-shell/);
      }
    });
  } finally {
    await server.close();
  }
});
