// Keep the backend's existing 20 MiB limit. Leave room for final container data.
export const MAX_VIDEO_SIZE = 20 * 1024 * 1024;
export const STOP_VIDEO_SIZE = 18 * 1024 * 1024;
export const RECORDING_OPTIONS = {
  videoBitsPerSecond: 1_500_000,
  audioBitsPerSecond: 96_000,
};

export function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

export function createRecordingAttempt() {
  return {
    stream: null,
    recorder: null,
    chunks: [],
    bytes: 0,
    timer: null,
    stopTimer: null,
    cancelPreview: null,
    detachTracks: null,
    stopping: false,
    startedAt: 0,
  };
}

// Invalidate the attempt in the caller BEFORE disposing; late callbacks cannot
// affect the next recording. Stop data callbacks before releasing devices.
export function disposeRecordingAttempt(attempt) {
  if (!attempt) return;
  clearInterval(attempt.timer);
  clearTimeout(attempt.stopTimer);
  attempt.cancelPreview?.();
  attempt.detachTracks?.();
  const recorder = attempt.recorder;
  if (recorder) {
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    if (recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        /* Device may already be gone. */
      }
    }
  }
  try {
    stopStream(attempt.stream);
  } finally {
    attempt.chunks = [];
    const unlock = attempt.releaseCamera;
    attempt.releaseCamera = null;
    unlock?.();
  }
}

export function waitForCameraPreview(attempt, getVideo, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let attachedVideo;
    let playing = false;
    let poll;
    let timeout;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timeout);
      attempt.cancelPreview = null;
      if (error) reject(error);
      else resolve();
    };
    attempt.cancelPreview = () =>
      finish(new Error("Camera initialization cancelled."));
    const check = () => {
      if (settled) return;
      const video = getVideo();
      if (!video) return;
      if (video !== attachedVideo) {
        attachedVideo = video;
        playing = false;
        try {
          video.srcObject = attempt.stream;
          Promise.resolve(video.play())
            .then(() => {
              if (!settled && attachedVideo === video) {
                playing = true;
                check();
              }
            })
            .catch(() => {
              if (attachedVideo === video)
                finish(
                  new Error(
                    "Unable to play the camera preview. Check camera access and try again.",
                  ),
                );
            });
        } catch (error) {
          finish(error);
        }
        return;
      }
      if (
        playing &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      )
        finish();
    };
    poll = setInterval(check, 75);
    timeout = setTimeout(
      () =>
        finish(
          new Error(
            "Camera preview timed out. Check that your camera is available and try again.",
          ),
        ),
      timeoutMs,
    );
    check();
  });
}

export function createMediaRecorder(stream, Recorder = MediaRecorder) {
  const candidates = [
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp9,opus",
    "video/webm",
    "video/mp4",
  ];
  const probe =
    typeof document !== "undefined" ? document.createElement("video") : null;
  for (const mimeType of candidates) {
    if (
      !Recorder.isTypeSupported(mimeType) ||
      (probe && !probe.canPlayType(mimeType))
    )
      continue;
    try {
      return new Recorder(stream, { mimeType, ...RECORDING_OPTIONS });
    } catch {
      /* Some browsers advertise a codec they cannot initialize. */
    }
  }
  throw new Error(
    "No compatible video recording format is available in this browser.",
  );
}

export function appendRecordingChunk(attempt, chunk) {
  if (chunk?.size) {
    attempt.chunks.push(chunk);
    attempt.bytes += chunk.size;
  }
  return attempt.bytes >= STOP_VIDEO_SIZE;
}

export function finalizeRecording(attempt) {
  const mimeType = (
    attempt.recorder?.mimeType ||
    attempt.chunks.find((chunk) => chunk.type)?.type ||
    ""
  )
    .split(";")[0]
    .trim()
    .toLowerCase();
  const extensions = {
    "video/webm": "webm",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
  };
  const blob = new Blob(attempt.chunks, { type: mimeType });
  if (!blob.size)
    throw new Error("No video data was captured. Please record again.");
  if (blob.size > MAX_VIDEO_SIZE)
    throw new Error(
      `Recording is ${(blob.size / 1024 / 1024).toFixed(2)} MB; the maximum is 20 MB. Please record again.`,
    );
  if (!extensions[mimeType])
    throw new Error(
      "The recorded video format is not supported. Please try another supported browser.",
    );
  return new File(
    [blob],
    `payteam-video-kyc-${Date.now()}.${extensions[mimeType]}`,
    {
      type: mimeType,
      lastModified: Date.now(),
    },
  );
}
