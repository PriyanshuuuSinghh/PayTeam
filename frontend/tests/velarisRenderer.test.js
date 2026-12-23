import test from "node:test";
import assert from "node:assert/strict";
import {
  VELARIS_PRESETS,
  selectWorkspacePreset,
  getVelarisConfig,
  fallbackStyle,
  renderSize,
} from "../src/components/common/velarisRenderer.js";

test("auth, onboarding and dashboard presets progressively reduce movement and intensity", () => {
  const presets = ["auth", "kyc", "customer", "admin", "quiet"].map(
    (key) => VELARIS_PRESETS[key],
  );
  for (let i = 1; i < presets.length; i++) {
    for (const property of ["intensity", "speed", "fps", "maxPixels"])
      assert.ok(presets[i][property] < presets[i - 1][property]);
  }
});
test("workspace routing preserves onboarding and uses quiet financial views", () => {
  assert.equal(selectWorkspacePreset("/user/kyc/bank", { kyc: true }), "kyc");
  assert.equal(selectWorkspacePreset("/admin/kyc", { admin: true }), "admin");
  assert.equal(
    selectWorkspacePreset("/admin/dashboard", { admin: true }),
    "admin",
  );
  assert.equal(selectWorkspacePreset("/user/dashboard"), "customer");
  for (const path of [
    "/admin/analytics",
    "/admin/reports/pg",
    "/admin/wallet",
    "/user/payments/invoice",
  ])
    assert.equal(selectWorkspacePreset(path), "quiet");
});
test("light and dark palettes have four colors and static fallback", () => {
  for (const theme of ["light", "dark"])
    for (const preset of Object.keys(VELARIS_PRESETS)) {
      const config = getVelarisConfig(preset, theme);
      assert.equal(config.colors.length, 4);
      assert.match(fallbackStyle(config), /^radial-gradient/);
      assert.ok(fallbackStyle(config).endsWith(config.bg));
    }
});
test("render pixel budget is bounded without increasing small canvas sizes", () => {
  assert.deepEqual(renderSize(100, 50, 200000), [100, 50]);
  for (const [w, h] of [
    [3840, 2160],
    [1920, 1080],
    [1280, 720],
    [360, 800],
  ])
    for (const { maxPixels } of Object.values(VELARIS_PRESETS)) {
      const [x, y] = renderSize(w, h, maxPixels);
      assert.ok(x * y <= maxPixels);
      assert.ok(x <= w && y <= h);
      assert.ok(Math.abs(x / y - w / h) < 0.02);
    }
});

test("renderer coalesces resize, retains GPU resources on preset changes and cleans up safely", async () => {
  const { mountVelaris } = await import("../src/components/common/velarisRenderer.js");
  const saved = Object.fromEntries(
    [
      "window",
      "document",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "ResizeObserver",
    ].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );
  const frames = new Map();
  let next = 0,
    draws = 0,
    deletes = 0,
    contexts = 0,
    viewports = 0,
    resizeWrites = 0;
  let resizeCallback, disconnected = false;
  const operations = [];
  const target = () => new EventTarget();
  const media = new Map();
  const doc = Object.assign(target(), { hidden: false });
  const win = Object.assign(target(), {
    matchMedia(q) {
      if (!media.has(q))
        media.set(q, Object.assign(target(), { matches: false }));
      return media.get(q);
    },
  });
  const gl = new Proxy(
    {
      isContextLost: () => false,
      createShader: () => ({}),
      createProgram: () => ({}),
      createBuffer: () => ({}),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getAttribLocation: () => 0,
      getUniformLocation: () => ({}),
      drawArrays: () => { draws++; operations.push("draw"); },
      viewport: () => viewports++,
      deleteBuffer: () => deletes++,
      deleteProgram: () => deletes++,
      deleteShader: () => deletes++,
    },
    {
      get(o, k) {
        return k in o
          ? o[k]
          : typeof k === "string" && /^[A-Z_]+$/.test(k)
            ? 1
            : () => {};
      },
    },
  );
  const canvas = Object.assign(target(), {
    style: {},
    clientWidth: 1000,
    clientHeight: 700,
    getContext: () => { contexts++; return gl; },
  });
  for (const dimension of ["width", "height"]) {
    let value = 0;
    Object.defineProperty(canvas, dimension, {
      get: () => value,
      set: (next) => { value = next; resizeWrites++; operations.push(dimension); },
    });
  }
  const globals = {
    window: win,
    document: doc,
    requestAnimationFrame: (fn) => {
      frames.set(++next, fn);
      return next;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
    ResizeObserver: class {
      constructor(callback) { resizeCallback = callback; }
      observe() {}
      disconnect() { disconnected = true; }
    },
  };
  for (const [k, v] of Object.entries(globals))
    Object.defineProperty(globalThis, k, {
      value: v,
      configurable: true,
      writable: true,
    });
  let renderer;
  function tick(now) {
    const batch = [...frames.values()];
    frames.clear();
    batch.forEach((fn) => fn(now));
  }
  try {
    renderer = mountVelaris(canvas, getVelarisConfig("admin", "light"));
    assert.equal(frames.size, 1);
    tick(0);
    tick(16);
    assert.equal(draws, 1);
    tick(80);
    assert.equal(draws, 2);
    assert.equal(viewports, 1);
    assert.equal(resizeWrites, 2);

    // Same-size notifications must not force a repaint or reset the buffer.
    resizeCallback();
    tick(96);
    assert.equal(draws, 2);
    assert.equal(viewports, 1);

    // Rapid resize callbacks must never clear the visible buffer. The next
    // animation frame applies only the final dimensions and draws immediately.
    operations.length = 0;
    canvas.clientWidth = 900;
    resizeCallback();
    canvas.clientWidth = 700;
    canvas.clientHeight = 500;
    resizeCallback();
    assert.deepEqual(operations, []);
    assert.equal(canvas.style.opacity, "1");
    tick(112);
    assert.deepEqual(operations, ["width", "height", "draw"]);
    assert.deepEqual([canvas.width, canvas.height], renderSize(700, 500, 230000));
    assert.equal(viewports, 2);
    assert.equal(draws, 3);

    // Changing route preset/theme updates uniforms without releasing resources
    // or making the canvas transparent.
    renderer.updateConfig(getVelarisConfig("quiet", "dark"));
    assert.equal(contexts, 1);
    assert.equal(deletes, 0);
    assert.equal(canvas.style.opacity, "1");
    assert.equal(frames.size, 1);
    tick(128);
    assert.equal(draws, 4);
    assert.equal(viewports, 3);
    assert.deepEqual([canvas.width, canvas.height], renderSize(700, 500, 200000));
    assert.equal(contexts, 1);

    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(frames.size, 0);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(frames.size, 1);
    tick(160);
    const reduce = media.get("(prefers-reduced-motion: reduce)");
    reduce.matches = true;
    reduce.dispatchEvent(new Event("change"));
    assert.equal(frames.size, 0);
    assert.equal(canvas.style.opacity, "0");
    assert.equal(deletes, 4);
    reduce.matches = false;
    reduce.dispatchEvent(new Event("change"));
    assert.equal(frames.size, 1);
    tick(200);
    renderer.dispose();
    renderer = null;
    assert.equal(disconnected, true);
    assert.equal(frames.size, 0);
    assert.equal(deletes, 8);
    assert.equal(canvas.style.opacity, "0");
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(frames.size, 0);
  } finally {
    renderer?.dispose();
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
});
