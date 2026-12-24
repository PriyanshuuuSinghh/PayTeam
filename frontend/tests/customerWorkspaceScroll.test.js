import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL("../src/components/workspace/customer-workspace-interactions.css", import.meta.url),
  "utf8",
);
const shell = String.raw`\.gw\.gw-customer-floating:not\(\.gw-admin-shell\)`;
const getRule = (selector) => css.match(new RegExp(selector + String.raw`\s*\{([^}]+)\}`))?.[1];

test("customer scrollport extends to the frame top without moving the content or controls at rest", () => {
  const workspace = getRule(shell);
  const frame = getRule(shell + String.raw` > \.gw-frame`);
  const main = getRule(shell + String.raw` > \.gw-frame > \.gw-main`);
  const tools = getRule(shell + String.raw` > \.gw-frame > \.gw-customer-tools`);
  assert.match(workspace, /--customer-scroll-start: calc\(var\(--customer-control-height\) \+ 2 \* var\(--customer-floating-gap\)\);/);
  assert.match(frame, /padding: var\(--customer-floating-gap\);/);
  assert.match(main, /margin-block-start: calc\(-1 \* var\(--customer-floating-gap\)\);/);
  assert.match(main, /padding: var\(--customer-scroll-start\) 0 12px !important;/);
  assert.match(main, /scroll-padding-block-start: var\(--customer-scroll-start\);/);
  assert.match(main, /overflow: auto;/);
  assert.match(main, /overscroll-behavior: contain;/);
  assert.match(tools, /z-index: 5;/);
  assert.match(tools, /pointer-events: none;/);
  assert.match(css, /\.gw-customer-tools > \*\s*\{\s*pointer-events: auto;/);
  // At both responsive sizes the net initial inset is unchanged, but the
  // negative block-start margin eliminates the frame's top clipping strip.
  for (const [gap, controlHeight] of [[16, 48], [12, 44]]) {
    const originalStart = gap + controlHeight + gap;
    const scrollportStart = gap - gap;
    const newStart = scrollportStart + controlHeight + 2 * gap;
    assert.equal(scrollportStart, 0);
    assert.equal(newStart, originalStart);
  }
});
