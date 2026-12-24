import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { configureDevProxy } from "../devProxy.js";

test("Vite proxy replaces spoofed forwarding headers with the actual browser connection", () => {
  const proxy = new EventEmitter();
  configureDevProxy(proxy);
  for (const remoteAddress of ["::1", "192.168.1.50", "::ffff:192.168.1.50", undefined]) {
    const headers = new Map([
      ["authorization", "Bearer example"],
      ["cookie", "session=example"],
      ["x-forwarded-for", "203.0.113.99"],
      ["forwarded", "for=203.0.113.99"],
      ["x-real-ip", "203.0.113.99"],
      ["cf-connecting-ip", "203.0.113.99"],
      ["true-client-ip", "203.0.113.99"],
      ["x-forwarded-host", "spoofed.test"],
      ["x-forwarded-proto", "https"],
      ["x-forwarded-port", "443"],
    ]);
    proxy.emit("proxyReq", {
      removeHeader: name => headers.delete(name),
      setHeader: (name, value) => headers.set(name, value),
    }, { socket: { remoteAddress } });
    const expected = [["authorization", "Bearer example"], ["cookie", "session=example"]];
    if (remoteAddress) expected.push(["x-forwarded-for", remoteAddress]);
    assert.deepEqual([...headers], expected);
  }
});

test("real Vite HTTP proxy preserves the connection address, not supplied forwarding headers", async () => {
  const { createServer: createHttpServer } = await import("node:http");
  const { createServer: createViteServer } = await import("vite");
  const { default: config } = await import("../vite.config.js");
  const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  const upstream = createHttpServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.headers));
  });
  await listen(upstream);
  let vite;
  let browserServer;
  try {
    vite = await createViteServer({
      configFile: false,
      appType: "custom",
      server: {
        middlewareMode: true, watch: null, ws: false,
        proxy: {
          "/api": {
            ...config.server.proxy["/api"],
            target: `http://127.0.0.1:${upstream.address().port}`,
          },
        },
      },
    });
    browserServer = createHttpServer(vite.middlewares);
    await listen(browserServer);
    const response = await fetch(`http://127.0.0.1:${browserServer.address().port}/api/test`, {
      headers: {
        "x-forwarded-for": "203.0.113.99",
        "cf-connecting-ip": "203.0.113.99",
        "x-real-ip": "203.0.113.99",
        authorization: "Bearer example",
      },
    });
    const headers = await response.json();
    assert.equal(headers["x-forwarded-for"], "127.0.0.1");
    assert.equal(headers["cf-connecting-ip"], undefined);
    assert.equal(headers["x-real-ip"], undefined);
    assert.equal(headers.authorization, "Bearer example");
  } finally {
    if (browserServer) await close(browserServer);
    if (vite) await vite.close();
    await close(upstream);
  }
});
