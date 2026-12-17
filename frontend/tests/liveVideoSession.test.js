import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_VIDEO_SIZE,
  STOP_VIDEO_SIZE,
  RECORDING_OPTIONS,
  createRecordingAttempt,
  disposeRecordingAttempt,
  waitForCameraPreview,
  createMediaRecorder,
  appendRecordingChunk,
  finalizeRecording,
} from "../src/myapp/kyc/utils/liveVideoSession.js";

const chunk = (bytes, type = "video/webm") =>
  new Blob([new Uint8Array(bytes)], { type });
const attemptWith = (bytes, mimeType = "video/webm;codecs=vp8,opus") => {
  const attempt = createRecordingAttempt();
  attempt.recorder = { mimeType };
  appendRecordingChunk(attempt, chunk(bytes));
  return attempt;
};

test("14.79 MiB is accepted; file MIME and extension match backend", () => {
  const bytes = Math.round(14.79 * 1024 * 1024);
  const file = finalizeRecording(attemptWith(bytes));
  assert.equal(file.size, bytes);
  assert.equal(file.type, "video/webm");
  assert.match(file.name, /\.webm$/);
});

test("soft threshold leaves finalization headroom and accepts the exact hard limit", () => {
  const a = createRecordingAttempt();
  a.recorder = { mimeType: "video/webm" };
  assert.equal(appendRecordingChunk(a, chunk(STOP_VIDEO_SIZE - 1)), false);
  assert.equal(appendRecordingChunk(a, chunk(1)), true);
  appendRecordingChunk(a, chunk(MAX_VIDEO_SIZE - STOP_VIDEO_SIZE));
  assert.equal(finalizeRecording(a).size, MAX_VIDEO_SIZE);
});

test("late final chunk cannot bypass the hard size limit", () => {
  const a = attemptWith(MAX_VIDEO_SIZE);
  appendRecordingChunk(a, chunk(1));
  assert.throws(() => finalizeRecording(a), /maximum is 20 MB/);
});

test("empty and unsupported formats are rejected", () => {
  assert.throws(
    () => finalizeRecording(createRecordingAttempt()),
    /No video data/,
  );
  assert.throws(
    () => finalizeRecording(attemptWith(5, "video/unknown")),
    /not supported/,
  );
});

test("each attempt has independent chunks; disposing an old attempt releases only its tracks", () => {
  const a = attemptWith(100);
  const b = attemptWith(200);
  let stopped = 0;
  a.stream = {
    getTracks: () => [{ stop: () => stopped++ }, { stop: () => stopped++ }],
  };
  let callbackCleared = false;
  a.recorder = {
    state: "recording",
    ondataavailable() {},
    stop() {
      callbackCleared = this.ondataavailable === null && this.onstop === null;
    },
  };
  disposeRecordingAttempt(a);
  assert.equal(stopped, 2);
  assert.ok(callbackCleared);
  assert.equal(a.chunks.length, 0);
  assert.equal(finalizeRecording(b).size, 200);
});

test("preview waits for the mounted element and decoded camera frame", async () => {
  const a = createRecordingAttempt();
  a.stream = {};
  let video = null;
  let plays = 0;
  const pending = waitForCameraPreview(a, () => video, 1000);
  video = {
    readyState: 2,
    videoWidth: 1280,
    videoHeight: 720,
    play: async () => {
      plays++;
    },
  };
  await pending;
  assert.equal(video.srcObject, a.stream);
  assert.equal(plays, 1);
  assert.equal(a.cancelPreview, null);
});

test("preview rejection, timeout, and cancellation do not leave timers running", async () => {
  const a = createRecordingAttempt();
  await assert.rejects(
    waitForCameraPreview(
      a,
      () => ({
        play: async () => {
          throw Error("blocked");
        },
      }),
      200,
    ),
    /Unable to play/,
  );
  const b = createRecordingAttempt();
  await assert.rejects(
    waitForCameraPreview(b, () => null, 20),
    /timed out/,
  );
  const c = createRecordingAttempt();
  const p = waitForCameraPreview(c, () => null, 1000);
  c.cancelPreview();
  await assert.rejects(p, /cancelled/);
  assert.equal(c.cancelPreview, null);
});

test("recorder uses bounded bitrate and falls back when first supported codec fails to initialize", () => {
  class Recorder {
    static isTypeSupported() {
      return true;
    }
    constructor(stream, options) {
      if (options.mimeType.includes("vp8")) throw Error("Unavailable encoder");
      this.options = options;
    }
  }
  const recorder = createMediaRecorder({}, Recorder);
  assert.match(recorder.options.mimeType, /vp9/);
  assert.equal(
    recorder.options.videoBitsPerSecond,
    RECORDING_OPTIONS.videoBitsPerSecond,
  );
  assert.equal(
    recorder.options.audioBitsPerSecond,
    RECORDING_OPTIONS.audioBitsPerSecond,
  );
});
