import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createRateLimiter } from "../src/middlewares/authRateLimit.middleware.js";
import { configureTrustedProxies, getClientIp, normalizeClientIp } from "../src/utils/clientIp.js";

async function withServer(trusted, callback) {
  const app = express();
  configureTrustedProxies(app, { PAYTEAM_TRUSTED_PROXIES: trusted });
  app.get("/", (req, res) => res.json({ ip: getClientIp(req) }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const request = async headers => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { headers });
      return (await res.json()).ip;
    };
    await callback(request);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("direct requests ignore all client-supplied forwarding headers", async () => {
  await withServer("", async request => {
    assert.equal(await request({
      "x-forwarded-for": "203.0.113.7",
      "cf-connecting-ip": "203.0.113.8",
      "x-real-ip": "203.0.113.9",
      forwarded: "for=203.0.113.10",
      "true-client-ip": "203.0.113.11",
    }), "127.0.0.1");
  });
});

test("an exact trusted proxy resolves the nearest untrusted IP, not a spoofed prefix", async () => {
  await withServer("127.0.0.1, 192.0.2.5", async request => {
    assert.equal(await request({
      "x-forwarded-for": "203.0.113.99, 198.51.100.7, 192.0.2.5",
      "cf-connecting-ip": "203.0.113.99",
    }), "198.51.100.7");
    assert.equal(await request({ "x-forwarded-for": "203.0.113.99, 2001:db8::1" }), "2001:db8::1");
    assert.equal(await request({ "x-forwarded-for": "203.0.113.99, invalid" }), "127.0.0.1");
    assert.equal(await request({ "cf-connecting-ip": "203.0.113.99" }), "127.0.0.1");
    assert.equal(await request({ "x-forwarded-for": "127.0.0.1" }), "127.0.0.1");
  });
});

test("a non-allowlisted immediate peer cannot supply a trusted chain", async () => {
  await withServer("192.0.2.5", async request => {
    assert.equal(await request({ "x-forwarded-for": "198.51.100.7, 192.0.2.5" }), "127.0.0.1");
  });
});

test("IP representations normalize identically for logs and rate limits", () => {
  assert.equal(normalizeClientIp("::1"), "::1");
  assert.equal(normalizeClientIp("0:0:0:0:0:0:0:1"), "::1");
  assert.equal(normalizeClientIp("::ffff:192.0.2.128"), "192.0.2.128");
  assert.equal(normalizeClientIp("0:0:0:0:0:ffff:c000:0280"), "192.0.2.128");
  assert.equal(normalizeClientIp("2001:0DB8::0001"), "2001:db8::1");
  for (const value of ["", "localhost", "192.0.2.1:1234", "192.0.2.1, 192.0.2.2", "fe80::1%eth0", null]) {
    assert.equal(normalizeClientIp(value), null);
  }
  assert.equal(getClientIp({ ip: "bad", socket: { remoteAddress: "::1" } }), "::1");
  assert.equal(getClientIp({ headers: { "x-forwarded-for": "192.0.2.1" } }), null);
});

test("proxy configuration rejects wildcards, hop counts, CIDRs and host names", () => {
  for (const value of ["true", "1", "*", "loopback", "127.0.0.0/8", "localhost", "fe80::1%eth0"]) {
    assert.throws(() => configureTrustedProxies(express(), { PAYTEAM_TRUSTED_PROXIES: value }), /exact IP/);
  }
});


test("authentication IP rate-limit buckets cannot be split using mapped IPv6 or spoofed headers", async () => {
  const hashes = [];
  const limiter = createRateLimiter({
    incrementCounter: async hash => { hashes.push(hash); return 1; },
  })("login");
  for (const ip of ["192.0.2.128", "::ffff:192.0.2.128", "0:0:0:0:0:ffff:c000:0280"]) {
    await limiter({
      ip,
      body: {},
      headers: { "x-forwarded-for": "203.0.113.99" },
    }, {}, error => assert.equal(error, undefined));
  }
  assert.equal(hashes.length, 3);
  assert.equal(new Set(hashes).size, 1);
});
