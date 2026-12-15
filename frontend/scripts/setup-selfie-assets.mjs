// Run from the frontend after installing the pinned MediaPipe package.
// Downloads only the public model; no customer images or credentials are involved.
import {
  readFile,
  writeFile,
  mkdir,
  cp,
  stat,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const VERSION = "0.10.32";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sdkRoot = dirname(
  fileURLToPath(import.meta.resolve("@mediapipe/tasks-vision")),
);
const metadata = JSON.parse(
  await readFile(join(sdkRoot, "package.json"), "utf8"),
);
if (metadata.version !== VERSION)
  throw new Error(
    `Expected @mediapipe/tasks-vision@${VERSION}; install the pinned version first.`,
  );
const output = join(root, "public", "models", "selfie");
const wasm = join(output, `wasm-${VERSION}`);
await mkdir(output, { recursive: true });
for (const name of [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
]) {
  if (!(await stat(join(sdkRoot, "wasm", name))).size)
    throw new Error(`Missing MediaPipe runtime: ${name}`);
}
await cp(join(sdkRoot, "wasm"), wasm, { recursive: true, force: true });
const model = join(output, "blaze-face-short-range-v1.tflite");
const valid = (bytes) =>
  bytes.length >= 1024 &&
  bytes.length <= 5 * 1024 * 1024 &&
  bytes.subarray(4, 8).toString("ascii") === "TFL3";
let existing;
try {
  existing = await readFile(model);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (!existing || !valid(existing)) {
  const response = await fetch(MODEL_URL, {
    signal: AbortSignal.timeout(60000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(`Model download failed (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes))
    throw new Error("Downloaded file is not a valid TFLite model container.");
  const temp = `${model}.${process.pid}.tmp`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, model);
  } finally {
    await rm(temp, { force: true });
  }
}
console.log(
  "Selfie detector assets ready in public/models/selfie. Review upstream license/notice requirements before redistribution.",
);
