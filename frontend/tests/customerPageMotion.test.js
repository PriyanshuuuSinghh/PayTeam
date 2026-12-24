import assert from "node:assert/strict";
import test from "node:test";
import { customerPanelMotion, walletActionMotion } from "../src/myapp/dashboard/customerPageMotion.js";

test("financial page entrance is short, visible throughout and has a bounded stagger", () => {
  const first = customerPanelMotion(false);
  const panels = Array.from({ length: 9 }, (_, order) => customerPanelMotion(false, order));
  assert.ok(first.initial.opacity > 0);
  assert.deepEqual(first.animate, { opacity: 1, y: 0 });
  assert.ok(panels[1].transition.delay < panels[3].transition.delay);
  assert.equal(panels[6].transition.delay, panels[8].transition.delay);
  assert.ok(panels.at(-1).transition.delay + first.transition.duration < 0.6);
});

test("wallet controls remain visible before the first balance and settle without waiting for the digit animation", () => {
  const pending = walletActionMotion(false, false, 0);
  const ready = walletActionMotion(false, true, 0);
  const next = walletActionMotion(false, true, 1);
  assert.ok(pending.initial.opacity > 0);
  assert.equal(pending.animate.opacity, 1);
  assert.ok(pending.animate.y > ready.animate.y);
  assert.deepEqual(ready.animate, { opacity: 1, y: 0 });
  assert.ok(next.transition.delay + next.transition.duration < 0.5);
  // A subsequent amount update uses the same final target, not another entrance.
  assert.deepEqual(walletActionMotion(false, true, 0), ready);
});

test("reduced-motion users receive the final position immediately", () => {
  for (const motion of [customerPanelMotion(true, 7), walletActionMotion(true, false, 1), walletActionMotion(true, true, 1)]) {
    assert.equal(motion.initial, false);
    assert.deepEqual(motion.animate, { opacity: 1, y: 0 });
    assert.equal(motion.transition.delay, 0);
    assert.equal(motion.transition.duration, 0);
  }
});
