import assert from "node:assert/strict";
import test from "node:test";
import {
  createDmtNixasoftPayout,
  parseAuthenticatedPayoutCallback,
} from "../src/modules/payments/payout/providers/nixasoft/dmtNixasoftPayout.js";

const command = {
  amount: "100.00",
  mobileNumber: "7005081183",
  requestId: "payout_1234",
  accountNumber: "7211000100211350",
  ifscCode: "PUNB0244200",
  beneficiaryName: "Actual Holder",
  bankName: "PUNJAB NATIONAL BANK",
  transferMode: "IMPS",
  emailId: "recipient@example.com",
  latitude: "22.307159",
  longitude: "73.181221",
};
const data = {
  requestId: command.requestId,
  apiTxnId: "NEXAGVZB6PKH8M",
  utr: "",
  amount: command.amount,
  charge: "10.00",
  accountNumber: command.accountNumber,
  ifscCode: command.ifscCode,
};
const client = (fetchImpl) =>
  createDmtNixasoftPayout({ token: "synthetic-token", fetchImpl });

test("sends the exact payout contract to the v2 endpoint once; TXP remains pending", async () => {
  let calls = 0;
  const result = await client(async (url, options) => {
    calls++;
    assert.equal(url, "https://api.nixasoft.in/api/v2/service/payout");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apiToken, "synthetic-token");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), command);
    return Response.json({ statuscode: "TXP", data });
  }).initiate(command);
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    status: "PENDING",
    requestId: command.requestId,
    providerReference: data.apiTxnId,
  });
  assert.doesNotMatch(
    JSON.stringify(result),
    new RegExp(command.accountNumber),
  );
});

test("requires matching identity and definitive evidence before mapping a final outcome", async () => {
  const cases = [
    [{ statuscode: "TXF", data }, "FAILED"],
    [{ statuscode: "TXF", data: { ...data, utr: "UTR123456" } }, "UNKNOWN"],
    [{ statuscode: "TXN", data: { ...data, utr: "UTR123456" } }, "SUCCESS"],
    [{ statuscode: "TXN", data }, "UNKNOWN"],
    [{ statuscode: "TXP", data: { ...data, requestId: "other" } }, "UNKNOWN"],
    [{ statuscode: "TXF", data: { ...data, amount: "101.00" } }, "UNKNOWN"],
    [
      {
        statuscode: "TXN",
        data: { ...data, accountNumber: "7211000100211351", utr: "UTR123456" },
      },
      "UNKNOWN",
    ],
    [
      {
        statuscode: "TXN",
        data: { ...data, accountNumber: "********1351", utr: "UTR123456" },
      },
      "UNKNOWN",
    ],
    [
      {
        statuscode: "TXN",
        data: { ...data, ifscCode: "PUNB0244201", utr: "UTR123456" },
      },
      "UNKNOWN",
    ],
    [{ statuscode: "ERR", message: "IP address mismatch" }, "UNKNOWN"],
  ];
  for (const [body, expected] of cases) {
    assert.equal(
      (await client(() => Response.json(body)).initiate(command)).status,
      expected,
    );
  }
});

test("provider diagnostics omit payloads and transport error contents", async t => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  await client(() => { throw new Error(command.emailId); }).initiate(command);
  await client(() => Response.json(command, { status: 503 })).initiate(command);
  await client(() => new Response(command.accountNumber)).initiate(command);
  assert.equal(logs.length, 3);
  for (const field of [...Object.values(command), "synthetic-token"])
    assert.ok(!JSON.stringify(logs).includes(field));
});

test("does not retry a timeout or treat HTTP errors as definitive failures", async () => {
  let calls = 0;
  const result = await client(() => {
    calls++;
    throw new Error("network timeout");
  }).initiate(command);
  assert.deepEqual(result, { status: "UNKNOWN", requestId: command.requestId });
  assert.equal(calls, 1);
  assert.equal(
    (
      await client(() =>
        Response.json({ statuscode: "TXF", data }, { status: 503 }),
      ).initiate(command)
    ).status,
    "UNKNOWN",
  );
});

test("rejects missing beneficiary email, location, token, or malformed amount before dispatch", async () => {
  let calls = 0;
  const adapter = client(() => {
    calls++;
    return Response.json({ statuscode: "TXP", data });
  });
  for (const update of [
    { emailId: "" },
    { latitude: "91" },
    { amount: "100" },
    { transferMode: "UPI" },
  ]) {
    await assert.rejects(
      adapter.initiate({ ...command, ...update }),
      /invalid/,
    );
  }
  assert.equal(calls, 0);
  assert.throws(() => createDmtNixasoftPayout({ token: "" }), /configuration/);
});

test("authenticated callbacks must match the stored request and principal", () => {
  const expected = { requestId: command.requestId, amount: command.amount };
  const callback = {
    type: "payout",
    requestId: command.requestId,
    amount: command.amount,
    status: "SUCCESS",
    orderId: "ORDER_1",
    utr: "UTR123456",
    charge: "10.00",
  };
  assert.deepEqual(parseAuthenticatedPayoutCallback(callback, expected), {
    requestId: expected.requestId,
    amount: expected.amount,
    status: "SUCCESS",
    orderId: "ORDER_1",
    utr: "UTR123456",
  });
  for (const changed of [
    { type: "funding" },
    { requestId: "another" },
    { amount: "101.00" },
    { status: "SUCCESS", utr: "" },
    { status: "SUCCESS", utr: null },
    { status: "REFUNDED" },
  ]) {
    assert.throws(() =>
      parseAuthenticatedPayoutCallback({ ...callback, ...changed }, expected),
    );
  }
  assert.deepEqual(
    parseAuthenticatedPayoutCallback(
      { ...callback, status: "PENDING", utr: "" },
      expected,
    ),
    {
      requestId: expected.requestId,
      amount: expected.amount,
      status: "PENDING",
      orderId: "ORDER_1",
    },
  );
});
