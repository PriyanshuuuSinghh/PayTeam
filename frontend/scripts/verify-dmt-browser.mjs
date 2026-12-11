import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname } from "node:path";

// Run against the built frontend with a local API fixture only.
// BROWSER_BIN identifies an installed Chromium executable.
const browser = process.env.BROWSER_BIN;
assert.ok(browser, "Set BROWSER_BIN to an installed Chromium browser");
const origin = new URL("../dist/", import.meta.url);
const index = await readFile(new URL("index.html", origin), "utf8");
const contentTypes = { ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const bank = {
  id: "12",
  bankName: "Punjab Fixture Bank",
  ifsc: "PUNB0000123",
  maskedAccount: "ending in 6789",
};
const quote = {
  id: "test-preview",
  fingerprint: "test-fingerprint",
  mode: "NEFT",
  enteredAmountPaise: "10000",
  transferAmountPaise: "7500",
  previewTotalPaise: "10000",
  slabChargePaise: "2500",
  firstPayout: true,
  accountVerificationChargePaise: "400",
  expiresAt: "2090-01-01T00:00:00Z",
};

async function journey(width, verificationAvailable, submissionEnabled) {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const element = (selector) => document.querySelector(selector);
  const button = (label) =>
    [...document.querySelectorAll("button")].find(
      (node) => node.textContent.trim() === label && !node.disabled,
    );
  const wait = async (get, label) => {
    for (let i = 0; i < 120; i++) {
      const value = get();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Missing " + label);
  };
  const click = async (label) => (await wait(() => button(label), label)).click();
  const visible = (text) => wait(() => element("#root").textContent.includes(text), text);
  const fill = async (selector, value) => {
    const input = await wait(() => {
      const field = element(selector);
      return field?.matches(":enabled") && field;
    }, selector);
    input.focus();
    const prototype =
      input.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, value);
    input.dispatchEvent(
      new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    return input;
  };
  try {
    check(innerWidth === width, "Unexpected fixture viewport");
    const entry = await wait(() => element('a[href="/user/payments/dmt"]'), "Payout link");
    check(
      entry.textContent.trim() === "Payout" && entry.parentElement.contains(button("Add Money")),
      "Wallet action placement",
    );
    entry.click();
    await wait(() => location.pathname === "/user/payments/dmt", "DMT navigation");
    await visible("Who are you sending money to?");
    await new Promise((resolve) => setTimeout(resolve, 700));
    const number = await fill('input[name="number"]', "9888888888");
    number.form.requestSubmit();
    if (width === 1280) {
      const registration = await wait(
        () => element('dialog[aria-label="Register recipient"][open]'),
        "same-page registration",
      );
      check(
        registration.querySelector("input[readonly]").value === "9888888888",
        "Registration lost the entered number",
      );
      check(
        !button("Add Bank") && !registration.querySelector('input[name="aadhaar"]'),
        "Add Bank or Aadhaar exposed before registration",
      );
      await fill('input[name="fullName"]', "Fixture Recipient");
      await fill('input[name="city"]', "Pune");
      await fill('input[name="dateOfBirth"]', "1994-03-20");
      await click("Register recipient");
      await visible("No banks saved for this number");
    } else {
      await visible("ending in 4321");
      check(
        !element('dialog[aria-label="Register recipient"][open]'),
        "Registered recipient was asked to register again",
      );
      if (verificationAvailable) {
        await click("Verify bank");
        await visible(
          submissionEnabled ? "Submit bank verification" : "can only record a blocked attempt",
        );
        await click("Cancel");
        await wait(() => !element("dialog[open]"), "existing bank verification closed");
      }
    }
    await visible("Fixture Recipient");
    await click("Add Bank");
    check(
      element('dialog[aria-label="Add Bank"][open]') ||
        (await wait(() => element('dialog[aria-label="Add Bank"][open]'), "same-page bank dialog")),
      "Add Bank did not open as a dialog",
    );
    await wait(
      () => document.activeElement?.textContent === "Add a bank account",
      "bank form focus",
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    await fill('input[name="bankSearch"]', "Punjab");
    await wait(() => element('[role="option"]'), "capitalized catalogue result");
    await fill('input[name="bankSearch"]', "punjab");
    await wait(() => element('[role="option"]'), "lowercase catalogue result");
    const search = element('input[name="bankSearch"]');
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await wait(() => search.hasAttribute("aria-activedescendant"), "keyboard selection");
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await wait(() => element("input[readonly]")?.value === "PUNB0000123", "read-only global IFSC");
    await fill('input[name="accountHolderName"]', "Entered Name");
    await fill('input[name="accountNumber"]', "000123456789");
    await fill('input[name="accountNumberConfirmation"]', "000123456788");
    await visible("Account numbers do not match.");
    const save = () =>
      [...document.querySelectorAll("button")].find(
        (node) => node.textContent.trim() === "Save bank and continue",
      );
    check(save().disabled, "Mismatched account numbers allowed saving");
    check(
      element('input[name="accountNumberConfirmation"]').getAttribute("aria-invalid") === "true",
      "Confirmation has no inline error",
    );
    await fill('input[name="accountNumberConfirmation"]', "000123456789");
    await wait(() => !save().disabled, "corrected save is enabled");
    check(
      !element('input[name="accountNumberConfirmation"]').hasAttribute("aria-invalid"),
      "Mismatch remained after correction",
    );
    const submit = save();
    submit.click();
    submit.click();
    if (width === 390) {
      await visible("Retry with the same details.");
      check(
        element("input[readonly]")?.value === "PUNB0000123" &&
          element('input[name="accountHolderName"]').value === "Entered Name" &&
          element('input[name="accountNumberConfirmation"]').value === "000123456789",
        "Failed save discarded details",
      );
      await click("Save bank and continue");
    }
    await visible("ending in 6789");
    if (!verificationAvailable) {
      await visible("Bank verification is unavailable under your current DMT scheme");
      const row = [...document.querySelectorAll("li")].find((item) =>
        item.textContent.includes("ending in 6789"),
      );
      const verify = [...row.querySelectorAll("button")].find(
        (item) => item.textContent.trim() === "Verify bank",
      );
      check(verify.disabled, "Inactive scheme enabled bank verification");
      verify.click();
      check(!element("dialog[open]"), "Inactive scheme opened a verification dialog");
      return "pass";
    }
    await wait(
      () => document.activeElement?.textContent.trim() === "Verify bank",
      "focus on saved bank’s verification action",
    );
    check(
      !element('dialog[aria-label="Add Bank"][open]'),
      "Bank dialog remained open after saving",
    );
    check(!element("#root").textContent.includes("000123456789"), "Full account number displayed");
    await click("Refresh bank status");
    await visible("ending in 6789");
    await wait(() => {
      const row = [...document.querySelectorAll("li")].find((item) =>
        item.textContent.includes("ending in 6789"),
      );
      const action = [...(row?.querySelectorAll("button") ?? [])].find(
        (item) => !item.disabled && item.textContent.trim() === "Verify bank",
      );
      return action;
    }, "newly saved bank verification action").then((action) => action.click());
    if (!submissionEnabled) await visible("can only record a blocked attempt");
    const record = await wait(
      () => button(submissionEnabled ? "Submit bank verification" : "Record verification request"),
      "Request verification",
    );
    record.click();
    record.click();
    if (!submissionEnabled) {
      await visible("Verification request recorded.");
      check(!button("Pay now"), "Blocked attempt enabled payout");
      return "pass";
    }
    if (width === 390) {
      await visible("Pending");
      await click("Check status");
      await visible("Outcome unknown");
      await click("Check status");
    }
    const dialog = () => element('dialog[aria-label="Review verified bank details"][open]');
    const confirmation = await wait(dialog, "verification confirmation");
    check(
      confirmation.textContent.includes("Actual Recipient") &&
        confirmation.textContent.includes("PUNB0000123"),
      "Provider holder or IFSC absent",
    );
    dialog().dispatchEvent(new Event("cancel", { cancelable: true }));
    await wait(() => !dialog(), "dialog close");
    check(!button("Pay now"), "Closing accepted the bank");
    await click("Review verified details");
    await click("Decline");
    await visible("Declined");
    await click("Review verified details");
    await click("OK");
    await click("Pay now");
    const modes = await wait(
      () => element('select[name="mode"] option[value="NEFT"]'),
      "Server mode",
    );
    check(modes.parentElement.options.length === 2, "Frontend invented a mode");
    await fill('select[name="mode"]', "NEFT");
    await fill('input[name="amount"]', "100");
    await click("Preview payout charges");
    await visible("DMT is inactive for your scheme");
    await click("Preview payout charges");
    await visible("Account Verify charge on first successful payout");
    await click("Recheck preview");
    await visible("Preview is current.");
    check(!button("Confirm payout"), "An executable confirmation was exposed");
    await click("Edit mode or amount");
    check(element('input[name="amount"]').value === "100", "Editing lost the amount");
    await click("Back to saved banks");
    element('a[href="/user/dashboard"]').click();
    await click("Add Money");
    await wait(() => location.pathname === "/user/payments/add-money", "Add Money navigation");
    return "pass";
  } catch (error) {
    const headings = [...document.querySelectorAll("#root h1,#root h2")].map((node) =>
      node.textContent.trim(),
    );
    return `${error.message} at ${location.pathname} (${headings.join(", ")})`;
  }
}

async function run(width, verificationAvailable = true, submissionEnabled = verificationAvailable) {
  let reads = 0,
    registrations = 0,
    saveRequests = 0,
    saves = 0,
    attempts = 0,
    previews = 0,
    reviews = 0;
  const decisions = [];
  const requests = [];
  let lastPath = "waiting for browser";
  const bankQueries = [];
  const existingRecipient = width === 390;
  const recipientDetails = {
    fullName: "Fixture Recipient",
    city: "Pune",
    dateOfBirth: "1994-03-20",
  };
  let registered = existingRecipient;
  let saved = false;
  let report;
  const done = new Promise((resolve) => {
    report = resolve;
  });
  const script = `<script>(${journey.toString()})(${width},${verificationAvailable},${submissionEnabled}).then(body=>fetch("/__result",{method:"POST",body}));</script>`;
  const capabilities = {
    verificationRequests: submissionEnabled ? "SUBMISSION" : "RECORD_ONLY",
    verificationAvailable,
    previewModes: ["NEFT"],
  };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const path = url.pathname;
      lastPath = path;
      let body = "";
      for await (const chunk of req) body += chunk;
      if (path === "/__result") {
        res.end();
        report(body);
        return;
      }
      if (path === "/__viewport") {
        res.setHeader("Content-Type", "text/html");
        res.end(
          `<!doctype html><iframe title="PayTeam fixture" src="/user/dashboard" style="width:${width}px;height:900px;border:0"></iframe>`,
        );
        return;
      }
      if (!path.startsWith("/api/")) {
        if (path.startsWith("/assets/")) {
          res.setHeader("Content-Type", contentTypes[extname(path)] ?? "application/octet-stream");
          res.end(await readFile(new URL("." + path, origin)));
        } else {
          res.setHeader("Content-Type", "text/html");
          res.end(index.replace("</body>", script + "</body>"));
        }
        return;
      }
      const input = body ? JSON.parse(body) : {};
      requests.push(
        `${req.method} ${path}${path === "/api/dmt/banks" && url.searchParams.get("q") ? " [query]" : ""}`,
      );
      const recipient = () => {
        if (!saved)
          return {
            recipientId: registered ? "9" : null,
            ...(registered ? { recipientDetails } : {}),
            capabilities,
            otherBanks: existingRecipient
              ? [
                  {
                    ...bank,
                    id: "11",
                    maskedAccount: "ending in 4321",
                    status: "NOT_VERIFIED",
                    attempt: null,
                  },
                ]
              : [],
            verifiedBanks: [],
          };
        const ready = { ...bank, accountHolderName: "Actual Recipient" };
        const pending = {
          ...bank,
          status: "NOT_VERIFIED",
          attempt: attempts
            ? {
                id: "91",
                status: !submissionEnabled
                  ? "BLOCKED"
                  : width === 390 && reads === 1
                    ? "SUBMITTED"
                    : width === 390 && reads === 2
                      ? "UNKNOWN"
                      : "AWAITING_ACCEPTANCE",
                ...(submissionEnabled && (width !== 390 || reads > 2)
                  ? { verifiedAccountHolderName: ready.accountHolderName }
                  : {}),
              }
            : null,
        };
        const accepted = decisions.includes("accept");
        const next = {
          ...pending,
          id: "13",
          maskedAccount: "ending in 3210",
          attempt: { ...pending.attempt, id: "92" },
        };
        return {
          recipientId: "9",
          recipientDetails,
          capabilities,
          verifiedBanks: accepted ? [{ ...ready, id: "13" }] : [],
          otherBanks: decisions.includes("decline")
            ? [
                { ...pending, attempt: { id: "91", status: "DECLINED" } },
                ...(!accepted ? [next] : []),
              ]
            : [pending],
        };
      };
      let data;
      switch (`${req.method} ${path}`) {
        case "GET /api/auth/me":
          data = {
            data: { id: "42", name: "Fixture Customer", role_id: 2, kyc: { status: "approved" } },
            session: { tag: "fixture-session", expiresAt: Date.now() + 300000 },
          };
          break;
        case "GET /api/kyc/status":
          data = { data: { hasCase: true, status: "approved" } };
          break;
        case "GET /api/payments/add-money/overview":
          data = { data: { balance: 0, transactions: [] } };
          break;
        case "POST /api/dmt/recipients/lookup":
          assert.equal(input.recipientNumber, "9888888888");
          data = { data: recipient() };
          break;
        case "POST /api/dmt/recipients":
          assert.deepEqual(input, { recipientNumber: "9888888888", ...recipientDetails });
          registrations++;
          registered = true;
          data = { data: recipient() };
          break;
        case "GET /api/dmt/recipients/9":
          if (attempts) reads++;
          data = { data: recipient() };
          break;
        case "GET /api/dmt/banks":
          bankQueries.push(url.searchParams.get("q"));
          data = {
            data: {
              items:
                url.searchParams.get("q")?.toLowerCase() === "punjab"
                  ? [{ id: "01", name: bank.bankName, ifsc: bank.ifsc }]
                  : [],
              offset: 0,
              limit: 20,
              total: 1,
            },
          };
          break;
        case "POST /api/dmt/banks":
          saveRequests++;
          assert.ok(registered);
          assert.deepEqual(input, {
            recipientId: "9",
            bankId: "01",
            accountHolderName: "Entered Name",
            accountNumber: "000123456789",
            accountNumberConfirmation: "000123456789",
          });
          if (width === 390 && saveRequests === 1) {
            res.statusCode = 503;
            data = { code: "PAYMENT_CAPABILITY_UNAVAILABLE" };
          } else {
            saves++;
            saved = true;
            data = { data: { bank: { id: bank.id }, recipient: recipient() } };
          }
          break;
        case "POST /api/dmt/verification-requests":
          assert.ok(verificationAvailable);
          assert.deepEqual(input, { beneficiaryId: bank.id });
          attempts++;
          data = { data: { attemptId: "91" } };
          break;
        case "POST /api/dmt/verification-decisions":
          assert.deepEqual(
            input,
            decisions.length
              ? { beneficiaryId: "13", attemptId: "92", decision: "accept" }
              : { beneficiaryId: "12", attemptId: "91", decision: "decline" },
          );
          decisions.push(input.decision);
          data = { data: { status: input.decision === "accept" ? "VERIFIED" : "DECLINED" } };
          break;
        case "POST /api/dmt/payout-preview":
          assert.deepEqual(input, {
            recipientId: "9",
            beneficiaryId: "13",
            mode: "NEFT",
            amount: "100",
          });
          if (++previews === 1) {
            res.statusCode = 409;
            data = { code: "DMT_SCHEME_INACTIVE" };
          } else data = { data: quote };
          break;
        case "POST /api/dmt/payout-preview/review":
          assert.deepEqual(input, {
            recipientId: "9",
            beneficiaryId: "13",
            mode: "NEFT",
            amount: "100",
            id: quote.id,
            fingerprint: quote.fingerprint,
          });
          reviews++;
          data = { data: quote };
          break;
        default:
          res.statusCode = 404;
          data = {};
          break;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    } catch {
      res.statusCode = 500;
      res.end();
      report("Unexpected fixture request");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const profile = await mkdtemp(`${tmpdir()}/payteam-dmt-browser-`);
  const chrome = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      `--window-size=${width},900`,
      `--user-data-dir=${profile}`,
      `http://127.0.0.1:${server.address().port}/__viewport`,
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  const timer = setTimeout(() => report("Browser fixture timed out at " + lastPath), 60_000);
  try {
    const result = await Promise.race([
      done,
      once(chrome, "exit").then(([code]) => `Browser exited ${code}`),
    ]);
    assert.equal(result, "pass", requests.slice(-12).join(", "));
    assert.deepEqual(bankQueries, ["Punjab", "punjab"]);
    assert.equal(registrations, existingRecipient ? 0 : 1);
    assert.equal(saveRequests, width === 390 ? 2 : 1);
    assert.equal(
      requests.some((request) => request.includes("/verification-quotes")),
      false,
    );
    assert.deepEqual(
      { saves, attempts, decisions, previews, reviews },
      submissionEnabled
        ? { saves: 1, attempts: 1, decisions: ["decline", "accept"], previews: 2, reviews: 1 }
        : {
            saves: 1,
            attempts: Number(verificationAvailable),
            decisions: [],
            previews: 0,
            reviews: 0,
          },
    );
    console.log(
      `DMT journey passed at ${width}px (${verificationAvailable ? "active" : "inactive"} DMT scheme)`,
    );
  } finally {
    clearTimeout(timer);
    chrome.kill();
    server.closeAllConnections();
    server.close();
  }
}

for (const width of [1280, 390]) await run(width);
await run(390, false);
await run(390, true, false);
