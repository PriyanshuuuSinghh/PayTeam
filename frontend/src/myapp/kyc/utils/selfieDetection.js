// Starting thresholds for development; calibrate across real cameras and lighting.
export const SELFIE_MAX_BYTES = 5 * 1024 * 1024;
export const DETECTION_INTERVAL_MS = 200;
export const STABLE_MS = 1000;
export const MAX_FRAME_GAP_MS = 550;
const fail = (reason) => ({ ok: false, reason });

// MediaPipe reports pixel-space boxes and normalized eye/nose/mouth keypoints.
export function assessFaceGeometry(detections, width, height) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    Math.min(width, height) < 240
  )
    return fail("resolution");
  if (!Array.isArray(detections) || !detections.length) return fail("no_face");
  if (detections.length !== 1) return fail("multiple_faces");
  const face = detections[0];
  const score = face?.categories?.[0]?.score;
  if (!Number.isFinite(score) || score < 0.8) return fail("confidence");
  const box = face.boundingBox;
  if (
    !box ||
    ![box.originX, box.originY, box.width, box.height].every(Number.isFinite) ||
    box.width <= 0 ||
    box.height <= 0
  )
    return fail("position");
  const { originX: x, originY: y, width: w, height: h } = box;
  const short = Math.min(width, height);
  if (w < short * 0.28 || h < short * 0.32) return fail("too_far");
  if (w > short * 0.86 || h > short * 0.88) return fail("too_close");
  if (
    x < width * 0.015 ||
    y < height * 0.015 ||
    x + w > width * 0.985 ||
    y + h > height * 0.985 ||
    Math.abs(x + w / 2 - width / 2) > width * 0.16 ||
    Math.abs(y + h / 2 - height / 2) > height * 0.16
  )
    return fail("position");
  const points = face.keypoints;
  if (
    !Array.isArray(points) ||
    points.length < 4 ||
    points
      .slice(0, 4)
      .some(
        (p) =>
          !Number.isFinite(p?.x) ||
          !Number.isFinite(p?.y) ||
          p.x < 0 ||
          p.x > 1 ||
          p.y < 0 ||
          p.y > 1,
      )
  )
    return fail("pose");
  const [eyeA, eyeB, nose, mouth] = points
    .slice(0, 4)
    .map((p) => ({ x: p.x * width, y: p.y * height }));
  const dx = Math.abs(eyeA.x - eyeB.x);
  const eyeY = (eyeA.y + eyeB.y) / 2;
  const eyeX = (eyeA.x + eyeB.x) / 2;
  if (
    dx < w * 0.23 ||
    Math.abs(eyeA.y - eyeB.y) > dx * 0.35 ||
    Math.abs(nose.x - eyeX) > dx * 0.55 ||
    nose.y < eyeY - h * 0.05 ||
    mouth.y <= nose.y
  )
    return fail("pose");
  return { ok: true, box };
}

// Fixed-size face crop; luminance and Laplacian variance are heuristics, not biometric proof.
export function assessFacePixels({ data, width, height }) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 3 ||
    height < 3 ||
    data?.length !== width * height * 4
  )
    return fail("quality_unavailable");
  const gray = new Float32Array(width * height);
  let sum = 0,
    dark = 0,
    bright = 0;
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4;
    const v = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    gray[i] = v;
    sum += v;
    if (v < 25) dark++;
    if (v > 240) bright++;
  }
  const mean = sum / gray.length;
  if (mean < 45 || dark / gray.length > 0.65) return fail("dark");
  if (mean > 220 || bright / gray.length > 0.65) return fail("bright");
  let lapSum = 0,
    lapSquares = 0,
    count = 0;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap =
        gray[i - 1] +
        gray[i + 1] +
        gray[i - width] +
        gray[i + width] -
        4 * gray[i];
      lapSum += lap;
      lapSquares += lap * lap;
      count++;
    }
  if (lapSquares / count - (lapSum / count) ** 2 < 45) return fail("blur");
  return { ok: true };
}

export function inspectSelfieFrame(detector, image, width, height, cropCanvas) {
  const result = assessFaceGeometry(
    detector.detect(image).detections,
    width,
    height,
  );
  if (!result.ok) return result;
  const { originX, originY, width: w, height: h } = result.box;
  const context = cropCanvas.getContext("2d", { willReadFrequently: true });
  if (!context) return fail("quality_unavailable");
  // Inspect central face area rather than background lighting and edges.
  context.drawImage(
    image,
    originX + w * 0.12,
    originY + h * 0.12,
    w * 0.76,
    h * 0.76,
    0,
    0,
    cropCanvas.width,
    cropCanvas.height,
  );
  return assessFacePixels(
    context.getImageData(0, 0, cropCanvas.width, cropCanvas.height),
  );
}

export function createStabilityGate() {
  let first = null,
    last = null,
    count = 0;
  function reset() {
    first = last = null;
    count = 0;
  }
  return {
    reset,
    observe(ok, now) {
      if (!ok || !Number.isFinite(now)) {
        reset();
        return false;
      }
      if (last === null || now <= last || now - last > MAX_FRAME_GAP_MS) {
        reset();
        first = now;
      }
      last = now;
      count++;
      return this.ready(now);
    },
    ready(now) {
      return (
        first !== null &&
        Number.isFinite(now) &&
        now >= last &&
        now - last <= MAX_FRAME_GAP_MS &&
        last - first >= STABLE_MS &&
        count >= 4
      );
    },
  };
}

// Ref-backed exclusive lease prevents double-click races even before React rerenders.
export function createCameraLease(onChange = () => {}) {
  let current = null;
  return {
    acquire(owner) {
      if (current !== null) return null;
      const token = { owner };
      current = token;
      onChange(owner);
      return () => {
        if (current === token) {
          current = null;
          onChange(null);
        }
      };
    },
  };
}

export function isValidSelfieBlob(blob) {
  return (
    blob?.type === "image/jpeg" &&
    Number.isInteger(blob.size) &&
    blob.size > 0 &&
    blob.size <= SELFIE_MAX_BYTES
  );
}
