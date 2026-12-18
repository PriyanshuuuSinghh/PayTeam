import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessFaceGeometry,
  assessFacePixels,
  createStabilityGate,
  createCameraLease,
  isValidSelfieBlob,
  SELFIE_MAX_BYTES,
  inspectSelfieFrame,
} from "../src/myapp/kyc/utils/selfieDetection.js";
const W = 640,
  H = 480;
const face = {
  categories: [{ score: 0.95 }],
  boundingBox: { originX: 210, originY: 100, width: 220, height: 280 },
  keypoints: [
    { x: 0.44, y: 0.4 },
    { x: 0.56, y: 0.4 },
    { x: 0.5, y: 0.52 },
    { x: 0.5, y: 0.63 },
  ],
};
const geometry = (faces) => assessFaceGeometry(faces, W, H);
test("accepts one clear centered face and rejects no face, extra faces and weak confidence", () => {
  assert.equal(geometry([face]).ok, true);
  assert.equal(geometry([]).reason, "no_face");
  assert.equal(geometry([face, face]).reason, "multiple_faces");
  assert.equal(
    geometry([{ ...face, categories: [{ score: 0.79 }] }]).reason,
    "confidence",
  );
});
test("rejects small, cropped, oversized, off-center and tilted faces", () => {
  for (const [box, reason] of [
    [{ width: 80, height: 100 }, "too_far"],
    [{ originX: 0 }, "position"],
    [{ height: 460 }, "too_close"],
    [{ originX: 410 }, "position"],
  ]) {
    assert.equal(
      geometry([{ ...face, boundingBox: { ...face.boundingBox, ...box } }])
        .reason,
      reason,
    );
  }
  assert.equal(
    geometry([
      {
        ...face,
        keypoints: [
          { x: 0.44, y: 0.32 },
          { x: 0.56, y: 0.48 },
          { x: 0.5, y: 0.52 },
          { x: 0.5, y: 0.63 },
        ],
      },
    ]).reason,
    "pose",
  );
  assert.equal(assessFaceGeometry([face], 100, 100).reason, "resolution");
});
function pixels(value) {
  const width = 96,
    height = 96,
    data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4,
        v = value(x, y);
      data.set([v, v, v, 255], i);
    }
  return { data, width, height };
}
test("distinguishes dark, overexposed, flat/blurred and detailed samples", () => {
  assert.equal(assessFacePixels(pixels(() => 10)).reason, "dark");
  assert.equal(assessFacePixels(pixels(() => 250)).reason, "bright");
  assert.equal(assessFacePixels(pixels(() => 110)).reason, "blur");
  assert.equal(
    assessFacePixels(pixels((x, y) => ((x + y) % 2 ? 80 : 160))).ok,
    true,
  );
});
test("requires stable fresh observations, resets on a bad frame and on gaps", () => {
  const gate = createStabilityGate();
  for (let i = 0; i < 5; i++) assert.equal(gate.observe(true, i * 200), false);
  assert.equal(gate.observe(true, 1000), true);
  assert.equal(gate.ready(1600), false);
  assert.equal(gate.observe(true, 1700), false);
  assert.equal(gate.observe(false, 1900), false);
  assert.equal(gate.ready(1900), false);
  assert.equal(gate.observe(true, 2100), false);
});
test("camera ownership is exclusive and stale releases cannot unlock another attempt", () => {
  const states = [],
    lock = createCameraLease((x) => states.push(x));
  const release = lock.acquire("selfie");
  assert.equal(lock.acquire("video"), null);
  release();
  const releaseVideo = lock.acquire("video");
  release();
  assert.equal(lock.acquire("selfie"), null);
  releaseVideo();
  assert.deepEqual(states, ["selfie", null, "video", null]);
});
test("accepts only nonempty JPEG files within the existing 5 MiB limit", () => {
  assert.equal(
    isValidSelfieBlob({ type: "image/jpeg", size: SELFIE_MAX_BYTES }),
    true,
  );
  for (const blob of [
    { type: "image/jpeg", size: 0 },
    { type: "image/jpeg", size: SELFIE_MAX_BYTES + 1 },
    { type: "image/png", size: 100 },
    null,
  ])
    assert.equal(isValidSelfieBlob(blob), false);
});
test("final frame inspection does not trust earlier camera results", () => {
  let draws = 0;
  const crop = {
    width: 96,
    height: 96,
    getContext: () => ({
      drawImage() {
        draws++;
      },
      getImageData() {
        return pixels(() => 10);
      },
    }),
  };
  assert.equal(
    inspectSelfieFrame({ detect: () => ({ detections: [] }) }, {}, W, H, crop)
      .reason,
    "no_face",
  );
  assert.equal(draws, 0);
  assert.equal(
    inspectSelfieFrame(
      { detect: () => ({ detections: [face] }) },
      {},
      W,
      H,
      crop,
    ).reason,
    "dark",
  );
  assert.equal(draws, 1);
});

import {
  createRecordingAttempt,
  disposeRecordingAttempt,
} from "../src/myapp/kyc/utils/liveVideoSession.js";
test("camera disposal releases ownership exactly once after stopping tracks", () => {
  const calls = [],
    attempt = createRecordingAttempt();
  const lock = createCameraLease((owner) => calls.push(owner));
  attempt.releaseCamera = lock.acquire("video");
  attempt.stream = { getTracks: () => [{ stop: () => calls.push("stopped") }] };
  disposeRecordingAttempt(attempt);
  const unlock = lock.acquire("selfie");
  assert.ok(unlock);
  disposeRecordingAttempt(attempt);
  assert.equal(lock.acquire("video"), null);
  unlock();
  assert.deepEqual(calls, [
    "video",
    "stopped",
    null,
    "selfie",
    "stopped",
    null,
  ]);
});
