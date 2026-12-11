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
  id: "13",
  bankName: "Punjab Fixture Bank",
  ifsc: "PUNB0000123",
  maskedAccount: "ending in 6789",
  accountHolderName: "Entered Name",
};
const quote = {
  id: "fixture-preview",
  fingerprint: "fixture-fingerprint",
  mode: "NEFT",
  enteredAmountPaise: "10000",
  transferAmountPaise: "7900",
  slabChargePaise: "2100",
  previewTotalPaise: "10000",
  expiresAt: "2090-01-01T00:00:00Z",
};

async function journey(width, verificationAvailable, submissionEnabled, registrationRace, resume) {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const element = (selector) => document.querySelector(selector);
  const button = (label) =>
    [...(element("dialog[open]") ?? document).querySelectorAll("button")].find(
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
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    return input;
  };
  async function addBankFlow(recipientNumber, expectedInitialRows) {
    await wait(
      () => element("h2")?.textContent === "Saved bank accounts",
      "saved bank accounts list",
    );
    check(
      document.querySelector('li[aria-current="step"]')?.textContent.includes("Bank account"),
      "Bank account step was not active",
    );
    check(
      element("#root").textContent.includes(recipientNumber),
      "Recipient number missing from context strip",
    );
    check(element("#root").scrollWidth <= innerWidth, "Saved bank list overflowed the viewport");
    check(
      document.querySelectorAll("[data-bank-id]").length === expectedInitialRows,
      "Unexpected saved bank rows",
    );
    check(
      !element("#root").textContent.includes("000123456789"),
      "Full account number appeared in the list",
    );
    await click("Add bank");
    let drawer = await wait(
      () => element('dialog[aria-label="Add bank"][open]'),
      "Add bank drawer",
    );
    check(
      drawer.textContent.includes(recipientNumber),
      "Add bank drawer lost the selected recipient context",
    );
    check(
      drawer.textContent.includes(expectedInitialRows ? "Other Customer" : "Fixture Recipient"),
      "Recipient name was missing",
    );
    check(document.activeElement?.name === "bankSearch", "Add bank did not focus bank search");
    check(
      Math.round(drawer.getBoundingClientRect().right) === width,
      "Add bank drawer was not right-aligned",
    );
    if (expectedInitialRows === 1) {
      await click("Change recipient");
      await wait(
        () => !element('dialog[aria-label="Add bank"][open]') && element('input[name="number"]'),
        "changing recipient closes the Add bank drawer",
      );
      const recipientInput = element('input[name="number"]');
      check(
        recipientInput.value === "9777777777",
        "Change recipient lost the selected mobile number",
      );
      recipientInput.form.requestSubmit();
      await wait(
        () =>
          element("h2")?.textContent === "Saved bank accounts" &&
          element("#root").textContent.includes("Other Customer"),
        "recipient reload after leaving Add bank",
      );
      await click("Add bank");
      drawer = await wait(
        () => element('dialog[aria-label="Add bank"][open]'),
        "Add bank drawer reopened",
      );
      await click("Cancel");
      await wait(
        () => !element('dialog[aria-label="Add bank"][open]'),
        "Cancel closes Add bank drawer",
      );
      check(
        document.activeElement?.textContent.trim() === "Add bank",
        "Cancel did not return focus to Add bank",
      );
      await click("Add bank");
      drawer = await wait(
        () => element('dialog[aria-label="Add bank"][open]'),
        "Add bank drawer reopened after Cancel",
      );
      check(
        !element("#root").textContent.includes("No banks saved"),
        "Cancel created a bank record",
      );
    }
    const search = await fill('input[name="bankSearch"]', "fail");
    search.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: "fail", inputType: "insertText" }),
    );
    check(search.value === "fail" && !search.disabled, "Bank search did not accept the new query");
    await visible("Searching banks");
    await visible("The bank catalogue is temporarily unavailable.");
    await click("Retry search");
    await visible("No matching banks");
    await fill('input[name="bankSearch"]', "slow");
    await new Promise((resolve) => setTimeout(resolve, 240));
    await fill('input[name="bankSearch"]', "pUnB");
    await wait(() => drawer.querySelector('[role="option"]'), "case-insensitive IFSC suggestion");
    await new Promise((resolve) => setTimeout(resolve, 400));
    check(
      !drawer.textContent.includes("Slow Stale Bank"),
      "Stale search results replaced current suggestions",
    );
    check(
      drawer.querySelectorAll('[role="option"]').length === 20,
      "Catalogue first page did not respect its limit",
    );
    await click("Load more banks");
    await wait(
      () => drawer.querySelectorAll('[role="option"]').length === 40,
      "catalogue second page",
    );
    await click("Load more banks");
    await wait(
      () => drawer.querySelectorAll('[role="option"]').length === 41,
      "catalogue third page",
    );
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await wait(() => search.hasAttribute("aria-activedescendant"), "keyboard suggestion focus");
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    const ifsc = await wait(
      () => drawer.querySelector("input[readonly]"),
      "selected catalogue IFSC",
    );
    check(ifsc.value === "PUNB0000123", "Selected bank did not populate its locked IFSC");
    await fill('input[name="bankSearch"]', "nothing matches");
    check(
      drawer.querySelector("input[readonly]").value === "",
      "Editing the search retained the previous IFSC",
    );
    await visible("No matching banks");
    const saveButton = () =>
      [...drawer.querySelectorAll("button")].find(
        (node) => node.textContent.trim() === "Save bank",
      );
    check(saveButton()?.disabled, "Save remained enabled without a catalogue selection");
    await fill('input[name="bankSearch"]', "PUNB");
    await wait(
      () => drawer.querySelector('[role="option"]'),
      "bank suggestion after changing selection",
    );
    const searchAgain = drawer.querySelector('input[name="bankSearch"]');
    searchAgain.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await wait(() => !drawer.querySelector('[role="listbox"]'), "Escape closes bank suggestions");
    searchAgain.blur();
    searchAgain.focus();
    await wait(() => drawer.querySelector('[role="option"]'), "bank suggestions reopen on focus");
    searchAgain.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await wait(
      () => searchAgain.hasAttribute("aria-activedescendant"),
      "keyboard suggestion focus after selection reset",
    );
    searchAgain.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await wait(
      () => drawer.querySelector("input[readonly]")?.value === "PUNB0000123",
      "reselected global IFSC",
    );
    await fill('input[name="accountHolderName"]', "Entered Name");
    await fill('input[name="accountNumber"]', "000123456789");
    await fill('input[name="accountNumberConfirmation"]', "000123456788");
    await visible("Account numbers do not match.");
    const save = saveButton;
    check(save()?.disabled, "Mismatched account numbers allowed saving");
    await fill('input[name="accountNumberConfirmation"]', "000123456789");
    await wait(() => !save()?.disabled, "valid bank details enable saving");
    save().click();
    save().click();
    if (width === 390) {
      await visible("Retry with the same details.");
      check(
        drawer.querySelector('input[name="accountNumber"]').value === "000123456789" &&
          drawer.querySelector('input[name="accountHolderName"]').value === "Entered Name",
        "Failed save discarded entered details",
      );
      await click("Save bank");
    }
    await visible("Provisional: Entered Name");
    check(
      !element('dialog[aria-label="Add bank"][open]'),
      "Successful save did not close the drawer",
    );
    check(
      !element("#root").textContent.includes("000123456789"),
      "Full account number remained visible after save",
    );
    check(
      !document.querySelector('input[name="accountNumber"]'),
      "Account number input remained mounted after save",
    );
    check(
      document.querySelectorAll("[data-bank-id]").length === expectedInitialRows + 1,
      "Saved account was duplicated or omitted",
    );
    check(
      [...document.querySelectorAll("[data-bank-id]")].some((row) =>
        row.textContent.includes("ending in 6789"),
      ),
      "Saved masked account missing",
    );
    check(element("#root").scrollWidth <= innerWidth, "Saved bank list overflowed after save");
    if (width === 1280) {
      await click("Add bank");
      await fill('input[name="bankSearch"]', "pUnJaB");
      (
        await wait(() => element('dialog[open] [role="option"]'), "mixed-case bank name suggestion")
      ).click();
      await fill('input[name="accountHolderName"]', "Entered Name");
      await fill('input[name="accountNumber"]', "000123456789");
      await fill('input[name="accountNumberConfirmation"]', "000123456789");
      await click("Save bank");
      await wait(() => !element("dialog[open]"), "reused bank save closed the panel");
      check(
        document.querySelectorAll('[data-bank-id="13"]').length === 1,
        "Reusing a saved destination duplicated the row",
      );
    }
  }
  const row = (id) => element(`[data-bank-id="${id}"]`);
  const rowAction = (id, label) =>
    [...(row(id)?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent.trim() === label && !node.disabled,
    );
  const inRow = (id, status) =>
    wait(() => row(id)?.textContent.includes(status), `${status} on bank ${id}`);
  const clickRow = async (id, label) =>
    (await wait(() => rowAction(id, label), `${label} on bank ${id}`)).click();
  const reviewPanel = () => element('dialog[aria-label="Review verified bank details"][open]');
  const openVerification = async (id) => {
    await clickRow(id, "Verify bank");
    await wait(
      () => element('dialog[aria-label="Verify bank"][open]'),
      "verification charge drawer",
    );
  };
  const submit = async (id) => {
    await openVerification(id);
    await click("Submit bank verification");
  };
  const offer = async ({ entered, waived }) => {
    const panel = await wait(reviewPanel, "verification confirmation drawer");
    check(
      panel.textContent.includes(entered) && panel.textContent.includes("Provider Holder"),
      "Offer must show both names",
    );
    check(
      panel.textContent.includes("PUNB0000123") && !panel.textContent.includes("PUNB0000456"),
      "Offer changed the global IFSC",
    );
    check(
      panel.textContent.includes("ending in") && !panel.textContent.includes("000123456789"),
      "Offer exposed the full account number",
    );
    check(
      panel.textContent.includes(
        waived ? "Development fee waiver applies" : "Account Verify wallet charge on confirmation",
      ),
      "Wrong fee disclosure",
    );
    check(
      Math.round(panel.getBoundingClientRect().right) === width &&
        panel.scrollWidth <= panel.clientWidth,
      "Offer drawer alignment or overflow",
    );
    check(
      document.activeElement === panel.querySelector("h2"),
      "Offer heading did not receive focus",
    );
    return panel;
  };
  async function confirmBank(waived) {
    await submit("13");
    await offer({ entered: "Entered Name", waived });
    check(!rowAction("13", "Pay now"), "Pay now available before acceptance");
    const confirm = button("Confirm bank details");
    confirm.click();
    confirm.click();
    if (!waived) {
      await visible("DMT is temporarily unavailable. Try again.");
      check(reviewPanel() && !rowAction("13", "Pay now"), "Failed acceptance advanced the bank");
      await click("Check status");
      await clickRow("13", "Review verified details");
      await offer({ entered: "Entered Name", waived });
      const retry = button("Confirm bank details");
      retry.click();
      retry.click();
    }
    await inRow("13", "Provider Holder");
    await wait(() => rowAction("13", "Pay now"), "Pay now after acceptance");
    check(!reviewPanel(), "Confirmation stayed open after acceptance");
    check(!row("13").textContent.includes("Entered Name"), "The row kept the provisional name");
  }
  try {
    check(innerWidth === width, "Unexpected fixture viewport");
    if (resume === "saved") {
      let retried = false;
      await wait(() => {
        const retry = button("Retry loading saved banks");
        if (retry && !retried) {
          retried = true;
          retry.click();
        }
        return row("13");
      }, "saved bank restored after refresh");
      check(
        document.querySelectorAll('[data-bank-id="13"]').length === 1 &&
          row("13").textContent.includes("Unverified"),
        "The saved bank was duplicated or verified after refresh",
      );
      check(
        !element("#root").textContent.includes("000123456789"),
        "Full account number appeared after refresh",
      );
      await confirmBank(false);
      await clickRow("13", "Pay now");
      const payout = await wait(
        () => element('dialog[aria-label="Prepare payout"][open]'),
        "payout preparation",
      );
      await fill('select[name="mode"]', "NEFT");
      await fill('input[name="amount"]', "100");
      await click("Preview payout charges");
      await wait(() => payout.textContent.includes("Review payout preview"), "payout review");
      await click("Recheck preview");
      await visible("Preview is current.");
      await click("Back to saved banks");
      sessionStorage.setItem("dmt-refresh-check", "verified");
      location.reload();
      return new Promise(() => {});
    }
    if (resume === "verified") {
      await inRow("13", "Provider Holder");
      check(rowAction("13", "Pay now"), "Accepted state was lost after refresh");
      await fetch("/__newsession", { method: "POST" });
      sessionStorage.clear();
      sessionStorage.setItem("dmt-refresh-check", "new-session");
      location.assign("/user/payments/dmt");
      return new Promise(() => {});
    }
    if (resume === "new-session") {
      const mobile = await fill('input[name="number"]', "9888888888");
      mobile.form.requestSubmit();
      await inRow("13", "Provider Holder");
      check(rowAction("13", "Pay now"), "Accepted state was lost in the new session");
      return "pass";
    }
    const entry = await wait(() => element('a[href="/user/payments/dmt"]'), "Payout link");
    check(
      entry.textContent.trim() === "Payout" && entry.parentElement.contains(button("Add Money")),
      "Wallet action placement",
    );
    entry.click();
    await wait(() => location.pathname === "/user/payments/dmt", "DMT navigation");
    await visible("Send money");
    await new Promise((resolve) => setTimeout(resolve, 700));
    await fill('input[name="number"]', "123");
    await click("Continue");
    await visible("Enter a valid 10-digit Indian mobile number.");
    const number = await fill('input[name="number"]', "9888888888");
    if (width === 390) {
      number.form.requestSubmit();
      await fill('input[name="number"]', "9777777777");
      await new Promise((resolve) => setTimeout(resolve, 350));
      check(
        element("h2")?.textContent !== "Saved bank accounts" &&
          !element('dialog[aria-label="Register recipient"][open]'),
        "A stale lookup replaced the newly entered number",
      );
      await fill('input[name="number"]', "9888888888");
      number.form.requestSubmit();
    } else {
      number.form.requestSubmit();
      await visible("Finding banks");
      check(
        document.querySelector('button[type="submit"]')?.disabled,
        "Continue was not disabled while lookup was pending",
      );
    }
    if (width === 1280) {
      const registration = await wait(
        () => element('dialog[aria-label="Register recipient"][open]'),
        "same-page registration",
      );
      check(
        registration.querySelector("input[readonly]").value === "+919888888888",
        "Registration lost the normalized number",
      );
      check(
        document.activeElement?.name === "fullName",
        "Drawer did not focus its first editable field",
      );
      check(
        !button("Add Bank") && !registration.querySelector('input[name="aadhaar"]'),
        "Add Bank or Aadhaar exposed before registration",
      );
      if (!registrationRace) {
        await fill('input[name="fullName"]', "Fixture Recipient");
        registration.dispatchEvent(new Event("cancel", { cancelable: true }));
        await wait(
          () => !element('dialog[aria-label="Register recipient"][open]'),
          "Escape closes registration drawer",
        );
        check(
          document.activeElement?.textContent.trim() === "Continue",
          "Closing drawer did not restore focus",
        );
        await click("Continue");
        await wait(
          () => element('dialog[aria-label="Register recipient"][open]'),
          "registration drawer reopened",
        );
        check(
          element('input[name="fullName"]').value === "Fixture Recipient",
          "Closing and reopening discarded unsent details",
        );
      }
      await fill('input[name="fullName"]', "Fixture Recipient");
      await fill('input[name="city"]', "Pune");
      await fill('input[name="dateOfBirth"]', "1994-03-20");
      if (registrationRace) await click("Register recipient");
      else {
        const register = button("Register recipient");
        register.click();
        register.click();
        await visible("Enter a valid recipient full name.");
        check(
          element('input[name="fullName"]').value === "Fixture Recipient",
          "Validation failure discarded recipient details",
        );
        await click("Register recipient");
        await visible("DMT is temporarily unavailable. Try again.");
        check(
          element('input[name="city"]').value === "Pune" &&
            element('input[name="dateOfBirth"]').value === "1994-03-20",
          "Network failure discarded recipient details",
        );
        await click("Register recipient");
      }
      await visible("No banks saved yet");
      check(
        !element('dialog[aria-label="Register recipient"][open]'),
        "Registration drawer stayed open after success or race recovery",
      );
      check(
        location.search.includes("recipient=9"),
        "Registration did not preserve recipient URL state",
      );
      await addBankFlow("+919888888888", 0);
      sessionStorage.setItem("dmt-refresh-check", "saved");
      location.reload();
      await new Promise(() => {});
      return "pass";
    } else {
      await visible("ending in 4321");
      check(
        !element('dialog[aria-label="Register recipient"][open]'),
        "Registered recipient was asked to register again",
      );
      check(
        element("h2")?.textContent === "Saved bank accounts",
        "Found recipient did not open the bank-account step",
      );
      check(
        element("#root").textContent.includes("Accepted Holder"),
        "Verified list row omitted the accepted holder name",
      );
      check(
        element("#root").textContent.includes("Provisional: Provisional Holder"),
        "Unverified list row did not mark its holder provisional",
      );
      check(button("Pay now"), "Payout-eligible saved-bank action was missing");
      if (verificationAvailable && submissionEnabled)
        check(button("Verify bank"), "Verification-eligible bank action was missing");
      else
        check(
          !button("Verify bank") &&
            element("#root").textContent.includes(
              verificationAvailable
                ? "Live bank verification is unavailable"
                : "Bank verification is unavailable",
            ),
          "Unavailable verification was still offered as an action or lacked an explanation",
        );
      check(
        element("#root").textContent.includes("Outcome unknown") &&
          element("#root").textContent.includes("provider result could not be confirmed"),
        "Unknown state lacked a meaningful explanation",
      );
      check(
        [...document.querySelectorAll("[data-bank-id]")].filter((row) =>
          row.textContent.includes("ending in 4321"),
        ).length === 2,
        "Distinct banks sharing the same last four digits were collapsed",
      );
      if (verificationAvailable && submissionEnabled) {
        await submit("11");
        const panel = await offer({ entered: "Provisional Holder", waived: true });
        panel.dispatchEvent(new Event("cancel", { cancelable: true }));
        await wait(() => !reviewPanel(), "Escape closes verification confirmation");
        await clickRow("11", "Review verified details");
        await offer({ entered: "Provisional Holder", waived: true });
        await click("Not my account");
        await inRow("11", "Declined");
        check(!rowAction("11", "Pay now"), "Declined bank exposed Pay now");

        await submit("15");
        await inRow("15", "Verification failed");
        await submit("16");
        await inRow("16", "timeout");
        await submit("17");
        await offer({ entered: "Provisional Holder", waived: true });
        await click("Confirm bank details");
        await visible("verification offer expired");
        await inRow("17", "Evidence unavailable");
        check(!reviewPanel() && !rowAction("17", "Pay now"), "Expired offer remained actionable");

        await openVerification("18");
        await visible("Insufficient MAIN wallet balance");
        check(
          !button("Submit bank verification"),
          "Insufficient fee funds still allowed submission",
        );
        await click("Cancel");
        await openVerification("19");
        await visible("inactive or unavailable under your current DMT scheme");
        await click("Cancel");
        await clickRow("21", "Check status");
        await inRow("21", "Pending");

        await submit("22");
        await wait(() => !button("Cancel"), "request in flight");
        history.pushState({}, "", "?recipient=10");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await inRow("20", "Other Recipient Bank");
        await wait(() => button("Add bank"), "stale operation settled");
        check(
          !reviewPanel() && !row("22"),
          "Late result opened an offer for the previous recipient",
        );
        history.back();
        await wait(
          () => rowAction("22", "Review verified details"),
          "previous recipient's saved offer",
        );
        check(!reviewPanel(), "Navigating back reopened a stale offer");
      }
      if (width === 390) {
        await click("Change recipient");
        await fill('input[name="number"]', "9777777777");
        document.querySelector('input[name="number"]').form.requestSubmit();
        await wait(
          () => element("h2")?.textContent === "Saved bank accounts",
          "changed recipient bank list",
        );
        check(
          element("#root").textContent.includes("+919777777777") &&
            element("#root").textContent.includes("Other Customer"),
          "Changed recipient context was not loaded",
        );
        check(
          !element("#root").textContent.includes("Punjab Fixture Bank") &&
            document.querySelectorAll("[data-bank-id]").length === 1,
          "Rows from the previous recipient remained on screen",
        );
        await addBankFlow("+919777777777", 1);
        if (verificationAvailable && submissionEnabled) await confirmBank(true);
      }
      return "pass";
    }
  } catch (error) {
    const headings = [...document.querySelectorAll("#root h1,#root h2")].map((node) =>
      node.textContent.trim(),
    );
    const search = document.querySelector('input[name="bankSearch"]');
    return `${error.message} at ${location.pathname} (${headings.join(", ")}) [search=${search?.dataset.query}, open=${search?.dataset.searchOpen}, disabled=${search?.disabled}]`;
  }
}

async function run(
  width,
  verificationAvailable = true,
  submissionEnabled = verificationAvailable,
  registrationRace = false,
) {
  let registrations = 0,
    saveRequests = 0,
    saves = 0,
    recipientReads = 0,
    failedSearches = 0;
  let decisions = 0,
    debits = 0,
    session = 1,
    authReads = 0,
    previews = 0,
    reviews = 0;
  const restoredSessions = new Set();
  const submissions = [];
  const attempts = new Map();
  const accepted = new Set();
  const requests = [];
  let lastPath = "waiting for browser";
  const bankQueries = [];
  const existingRecipient = width === 390;
  const recipientDetails = {
    fullName: "Fixture Recipient",
    city: "Pune",
    dateOfBirth: "1994-03-20",
  };
  const otherRecipientDetails = {
    fullName: "Other Customer",
    city: "Delhi",
    dateOfBirth: "1988-01-01",
  };
  let registered = existingRecipient;
  let activeRecipientId = "9";
  const savedRecipientIds = new Set();
  let report;
  const done = new Promise((resolve) => {
    report = resolve;
  });
  const script = `<script>(async()=>{const resume=sessionStorage.getItem("dmt-refresh-check");sessionStorage.removeItem("dmt-refresh-check");const result=await (${journey.toString()})(${width},${verificationAvailable},${submissionEnabled},${registrationRace},resume);await fetch("/__result",{method:"POST",body:result})})()</script>`;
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
      if (path === "/__newsession" && req.method === "POST") {
        session++;
        res.end();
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
      if (req.method === "POST" && path === "/api/dmt/recipients/lookup")
        await new Promise((resolve) => setTimeout(resolve, 250));
      const recipient = () => {
        const forOther = activeRecipientId === "10";
        const details = forOther ? otherRecipientDetails : recipientDetails;
        const otherBanks = forOther
          ? [
              {
                id: "20",
                bankName: "Other Recipient Bank",
                ifsc: "OTHR0000123",
                maskedAccount: "ending in 4321",
                accountHolderName: "Other Holder",
                status: "NOT_VERIFIED",
                attempt: null,
              },
            ]
          : existingRecipient
            ? [
                {
                  id: "11",
                  bankName: "Punjab Fixture Bank",
                  ifsc: "PUNB0000123",
                  maskedAccount: "ending in 4321",
                  accountHolderName: "Provisional Holder",
                  status: "NOT_VERIFIED",
                  attempt: null,
                },
                {
                  id: "12",
                  bankName: "Punjab Fixture Bank Branch",
                  ifsc: "PUNB0000456",
                  maskedAccount: "ending in 4321",
                  accountHolderName: "Unknown Holder",
                  status: "NOT_VERIFIED",
                  attempt: { status: "UNKNOWN" },
                },
                ...["15", "16", "17", "18", "19", "21", "22"].map((id) => ({
                  ...bank,
                  id,
                  maskedAccount: "ending in 7777",
                  accountHolderName: "Provisional Holder",
                  status: "NOT_VERIFIED",
                  attempt: id === "21" ? { id: "121", status: "PENDING" } : null,
                })),
              ]
            : [];
        const verifiedBanks =
          !forOther && existingRecipient
            ? [
                {
                  id: "14",
                  bankName: "Verified Fixture Bank",
                  ifsc: "VFYD0000123",
                  maskedAccount: "ending in 9999",
                  accountHolderName: "Accepted Holder",
                },
              ]
            : [];
        if (savedRecipientIds.has(activeRecipientId))
          otherBanks.push({ ...bank, status: "NOT_VERIFIED", attempt: null });
        for (let index = otherBanks.length - 1; index >= 0; index--) {
          const row = otherBanks[index];
          if (accepted.has(row.id)) {
            otherBanks.splice(index, 1);
            verifiedBanks.push({ ...row, accountHolderName: "Provider Holder" });
          } else if (attempts.has(row.id)) row.attempt = attempts.get(row.id);
        }
        return {
          recipientId: registered || forOther ? activeRecipientId : null,
          ...(registered || forOther ? { recipientDetails: details } : {}),
          capabilities,
          verifiedBanks,
          otherBanks,
        };
      };
      let data;
      switch (`${req.method} ${path}`) {
        case "GET /api/auth/me":
          authReads++;
          restoredSessions.add(session);
          data = {
            data: { id: "42", name: "Fixture Customer", role_id: 2, kyc: { status: "approved" } },
            session: { tag: "fixture-session-" + session, expiresAt: Date.now() + 300000 },
          };
          break;
        case "GET /api/kyc/status":
          data = { data: { hasCase: true, status: "approved" } };
          break;
        case "GET /api/payments/add-money/overview":
          data = { data: { balance: 0, transactions: [] } };
          break;
        case "POST /api/dmt/recipients/lookup":
          assert.ok(["+919888888888", "+919777777777"].includes(input.recipientNumber));
          activeRecipientId = input.recipientNumber === "+919777777777" ? "10" : "9";
          data = { data: recipient() };
          break;
        case "POST /api/dmt/recipients":
          assert.deepEqual(input, { recipientNumber: "+919888888888", ...recipientDetails });
          registrations++;
          if (registrationRace && registrations === 1) {
            registered = true;
            res.statusCode = 409;
            data = { code: "DMT_RECIPIENT_ALREADY_REGISTERED" };
          } else if (registrations === 1) {
            res.statusCode = 400;
            data = { code: "DMT_RECIPIENT_NAME_INVALID" };
          } else if (registrations === 2) {
            res.statusCode = 503;
            data = { code: "TEMPORARY_FAILURE" };
          } else {
            registered = true;
            data = { data: recipient() };
          }
          break;
        case "GET /api/dmt/recipients/9":
        case "GET /api/dmt/recipients/10":
          activeRecipientId = path.endsWith("/10") ? "10" : "9";
          recipientReads++;
          if (recipientReads === 1 && width === 1280) {
            res.statusCode = 503;
            data = { code: "TEMPORARY_FAILURE" };
          } else data = { data: recipient() };
          break;
        case "GET /api/dmt/banks":
          {
            const q = String(url.searchParams.get("q") ?? "").toLowerCase();
            const offset = Number(url.searchParams.get("offset") ?? 0);
            const limit = Number(url.searchParams.get("limit") ?? 20);
            bankQueries.push({ q, offset, limit });
            if (q === "fail" && ++failedSearches === 1) {
              res.statusCode = 503;
              data = { code: "DMT_BANK_CATALOGUE_UNAVAILABLE" };
              break;
            }
            if (q === "slow") {
              await new Promise((resolve) => setTimeout(resolve, 500));
              data = {
                data: {
                  items: [{ id: "slow", name: "Slow Stale Bank", ifsc: "SLOW0000123" }],
                  offset,
                  limit,
                  total: 1,
                },
              };
              break;
            }
            const catalogue = Array.from({ length: 41 }, (_, index) => ({
              id: String(index + 1).padStart(2, "0"),
              name: index === 0 ? bank.bankName : `Punjab Fixture Bank ${index + 1}`,
              ifsc: index === 0 ? bank.ifsc : `PUNB0${String(index + 100000).slice(-6)}`,
            }));
            const items =
              q === "fail"
                ? []
                : catalogue.filter((item) => `${item.name} ${item.ifsc}`.toLowerCase().includes(q));
            data = {
              data: {
                items: items.slice(offset, offset + limit),
                offset,
                limit,
                total: items.length,
              },
            };
          }
          break;
        case "POST /api/dmt/banks":
          saveRequests++;
          assert.ok(registered);
          assert.deepEqual(input, {
            recipientId: activeRecipientId,
            bankId: "01",
            accountHolderName: "Entered Name",
            accountNumber: "000123456789",
            accountNumberConfirmation: "000123456789",
          });
          if (width === 390 && saveRequests === 1) {
            res.statusCode = 503;
            data = { code: "PAYMENT_CAPABILITY_UNAVAILABLE" };
          } else {
            if (!savedRecipientIds.has(activeRecipientId)) saves++;
            savedRecipientIds.add(activeRecipientId);
            data = { data: { bank: { id: bank.id }, recipient: recipient() } };
          }
          break;
        case "GET /api/dmt/verification-fees/11":
        case "GET /api/dmt/verification-fees/13":
        case "GET /api/dmt/verification-fees/15":
        case "GET /api/dmt/verification-fees/16":
        case "GET /api/dmt/verification-fees/17":
        case "GET /api/dmt/verification-fees/18":
        case "GET /api/dmt/verification-fees/19":
        case "GET /api/dmt/verification-fees/22":
          assert.ok(verificationAvailable && submissionEnabled);
          if (path.endsWith("/19")) {
            res.statusCode = 409;
            data = { code: "DMT_VERIFICATION_SCHEME_UNAVAILABLE" };
          } else
            data = {
              data: {
                chargePaise: "400",
                schemeVersionId: "8",
                feeWaived: existingRecipient,
                sufficientFunds: !path.endsWith("/18"),
              },
            };
          break;
        case "POST /api/dmt/verification-requests": {
          const id = input.beneficiaryId;
          assert.ok(verificationAvailable && submissionEnabled);
          assert.ok(["11", "13", "15", "16", "17", "22"].includes(id));
          assert.deepEqual(input, {
            beneficiaryId: id,
            expectedChargePaise: "400",
            expectedSchemeVersionId: "8",
            expectedFeeWaived: existingRecipient,
          });
          assert.ok(!attempts.has(id), "Duplicate provider submission");
          submissions.push(id);
          if (id === "22") await new Promise((resolve) => setTimeout(resolve, 700));
          const status = id === "15" ? "FAILED" : id === "16" ? "UNKNOWN" : "AWAITING_ACCEPTANCE";
          const attemptId = String(100 + Number(id));
          attempts.set(id, {
            id: attemptId,
            status,
            ...(status === "AWAITING_ACCEPTANCE"
              ? {
                  verifiedAccountHolderName: "Provider Holder",
                  verificationChargePaise: "400",
                  feeWaived: existingRecipient,
                }
              : {}),
          });
          data = { data: { attemptId } };
          break;
        }
        case "POST /api/dmt/verification-decisions": {
          const id = input.beneficiaryId;
          const attempt = attempts.get(id);
          assert.ok(["11", "13", "17"].includes(id));
          assert.equal(attempt.status, "AWAITING_ACCEPTANCE");
          assert.deepEqual(input, {
            beneficiaryId: id,
            attemptId: attempt.id,
            decision: id === "11" ? "decline" : "accept",
          });
          decisions++;
          if (id === "17") {
            attempts.set(id, { id: attempt.id, status: "EVIDENCE_UNAVAILABLE" });
            res.statusCode = 409;
            data = { code: "DMT_VERIFICATION_UNAVAILABLE" };
          } else if (id === "11") {
            attempts.set(id, { id: attempt.id, status: "DECLINED" });
            data = { data: { status: "DECLINED" } };
          } else if (!existingRecipient && decisions === 1) {
            res.statusCode = 503;
            data = { code: "PAYMENT_CAPABILITY_UNAVAILABLE" };
          } else {
            assert.ok(!accepted.has(id), "Duplicate acceptance");
            accepted.add(id);
            if (!existingRecipient) debits++;
            data = { data: { status: "VERIFIED" } };
          }
          break;
        }
        case "GET /api/dmt/recipients/9/banks/13/destination":
          assert.ok(accepted.has("13"));
          data = {
            data: {
              beneficiaryId: "13",
              bankName: bank.bankName,
              ifsc: bank.ifsc,
              accountNumber: "000123456789",
              accountHolderName: "Provider Holder",
              evidenceId: "1",
            },
          };
          break;
        case "POST /api/dmt/payout-preview":
          assert.deepEqual(input, {
            recipientId: "9",
            beneficiaryId: "13",
            mode: "NEFT",
            amount: "100",
          });
          previews++;
          data = { data: quote };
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
    } catch (error) {
      res.statusCode = 500;
      res.end();
      report(`Unexpected fixture request ${lastPath}: ${error.message}`);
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
    assert.equal(
      result,
      "pass",
      `${requests.slice(-12).join(", ")} | searches=${JSON.stringify(bankQueries)}`,
    );
    assert.equal(registrations, existingRecipient ? 0 : registrationRace ? 1 : 3);
    assert.equal(saveRequests, 2);
    assert.equal(saves, 1);
    assert.equal(
      requests.filter((request) => request === "POST /api/dmt/recipients/lookup").length,
      existingRecipient ? 4 : 3,
    );
    assert.equal(
      requests.filter((request) => request === "POST /api/dmt/recipients").length,
      existingRecipient ? 0 : registrationRace ? 1 : 3,
    );
    assert.ok(bankQueries.some(({ q, offset }) => q === "punb" && offset === 0));
    assert.ok(
      bankQueries.some(({ offset }) => offset === 20),
      "The catalogue next-page offset was not requested",
    );
    assert.ok(
      bankQueries.some(({ offset }) => offset === 40),
      "The catalogue third-page offset was skipped",
    );
    if (width === 1280) {
      assert.ok(
        recipientReads >= 5,
        "Recipient was not reloaded after save, verification and acceptance",
      );
      assert.ok(authReads >= 3, "New auth session was not loaded");
      assert.deepEqual([...restoredSessions], [1, 2]);
      assert.deepEqual(submissions, ["13"]);
      assert.equal(decisions, 2);
      assert.equal(debits, 1);
      assert.equal(previews, 1);
      assert.equal(reviews, 1);
    } else {
      assert.deepEqual(
        submissions,
        verificationAvailable && submissionEnabled ? ["11", "15", "16", "17", "22", "13"] : [],
      );
      assert.equal(decisions, verificationAvailable && submissionEnabled ? 3 : 0);
      assert.equal(debits, 0);
    }
    console.log(
      `DMT journey passed at ${width}px (scheme ${verificationAvailable ? "active" : "inactive"}, live submission ${submissionEnabled ? "enabled" : "disabled"})`,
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
await run(1280, true, true, true);
