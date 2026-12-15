import { useEffect, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import {
  createRecordingAttempt,
  disposeRecordingAttempt,
  stopStream,
  waitForCameraPreview,
} from "../utils/liveVideoSession";
import {
  createStabilityGate,
  DETECTION_INTERVAL_MS,
  inspectSelfieFrame,
  isValidSelfieBlob,
} from "../utils/selfieDetection";

const MESSAGES = {
  resolution: "Use a camera with a higher resolution.",
  no_face: "Position your face inside the guide.",
  multiple_faces: "Only one person should be visible.",
  confidence: "Keep your entire face visible.",
  position: "Center your face inside the guide.",
  too_far: "Move closer to the camera.",
  too_close: "Move slightly away from the camera.",
  pose: "Look straight at the camera, with your head upright.",
  dark: "Move to a well-lit area.",
  bright: "Avoid direct glare or bright light behind you.",
  blur: "Hold still and make sure your camera is focused.",
  quality_unavailable: "Unable to check image quality. Please retry.",
};
const feedback = (result) =>
  MESSAGES[result.reason] || "Adjust your position and try again.";

async function createDetector() {
  // Local, versioned WASM and model assets, prepared before development/build.
  const { FilesetResolver, FaceDetector } =
    await import("@mediapipe/tasks-vision");
  const base = new URL(import.meta.env.BASE_URL, window.location.origin);
  const vision = await FilesetResolver.forVisionTasks(
    new URL("models/selfie/wasm-0.10.32", base).href,
  );
  // Lower detection floor catches additional faces; primary acceptance uses 0.8.
  return FaceDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: new URL(
        "models/selfie/blaze-face-short-range-v1.tflite",
        base,
      ).href,
      delegate: "CPU",
    },
    runningMode: "IMAGE",
    minDetectionConfidence: 0.5,
    minSuppressionThreshold: 0.3,
  });
}

function closeDetector(detector) {
  try {
    detector?.close();
  } catch {
    /* Already closed. */
  }
}
function releaseSelfie(attempt) {
  if (!attempt) return;
  if (attempt.pendingUrl) URL.revokeObjectURL(attempt.pendingUrl);
  attempt.pendingUrl = "";
  closeDetector(attempt.detector);
  attempt.detector = null;
  disposeRecordingAttempt(attempt);
  // Release the captured frame buffers as soon as the attempt ends.
  if (attempt.frame) attempt.frame.width = attempt.frame.height = 0;
  if (attempt.crop) attempt.crop.width = attempt.crop.height = 0;
}
function getFrame(attempt, video) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight)
    throw new Error("Camera frame unavailable.");
  const { videoWidth: w, videoHeight: h } = video;
  // Preserve aspect ratio and avoid allocating very large frames on mobile.
  const scale = Math.min(1, 1280 / Math.max(w, h));
  const width = Math.round(w * scale),
    height = Math.round(h * scale);
  const frame = attempt.frame;
  if (frame.width !== width || frame.height !== height) {
    frame.width = width;
    frame.height = height;
  }
  const ctx = frame.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Camera frame unavailable.");
  ctx.drawImage(video, 0, 0, width, height);
  return frame;
}
const encodeJpeg = (frame) =>
  new Promise((resolve) => frame.toBlob(resolve, "image/jpeg", 0.9));
async function decodePhoto(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export default function LiveSelfieCapture({
  uploadState = {},
  onUpload,
  busy = false,
  acquireCamera,
}) {
  const [phase, setPhase] = useState("idle");
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [aspect, setAspect] = useState({ width: 4, height: 3 });
  const [photo, setPhoto] = useState(null);
  const [preview, setPreview] = useState("");
  const videoRef = useRef(null),
    attemptRef = useRef(null),
    urlRef = useRef(""),
    mounted = useRef(false),
    uploadRef = useRef(false);
  const uploaded = uploadState.status === "uploaded";
  const uploading = phase === "uploading" || uploadState.status === "uploading";
  const cameraVisible = ["starting", "scanning", "capturing"].includes(phase);

  const release = (attempt) => {
    if (attemptRef.current === attempt) attemptRef.current = null;
    releaseSelfie(attempt);
  };
  const clearPhoto = () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = "";
    setPhoto(null);
    setPreview("");
  };
  const fail = (attempt, text) => {
    if (attemptRef.current !== attempt) return;
    release(attempt);
    setReady(false);
    setPhase("error");
    setMessage(text);
  };
  useEffect(() => {
    mounted.current = true;
    const onHidden = () => {
      if (document.hidden && attemptRef.current) {
        const attempt = attemptRef.current;
        attemptRef.current = null;
        releaseSelfie(attempt);
        setReady(false);
        setPhase("idle");
        setMessage(
          "Camera stopped while the page was hidden. Open the camera again.",
        );
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onHidden);
      const attempt = attemptRef.current;
      attemptRef.current = null;
      releaseSelfie(attempt);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = "";
    };
  }, []);
  useEffect(() => {
    if (!uploaded) return;
    const attempt = attemptRef.current;
    attemptRef.current = null;
    releaseSelfie(attempt);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = "";
    setPhoto(null);
    setPreview("");
    setReady(false);
    setMessage("");
    setPhase("idle");
  }, [uploaded]);

  const start = async () => {
    if (
      attemptRef.current ||
      busy ||
      uploading ||
      uploaded ||
      uploadRef.current
    )
      return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase("error");
      setMessage(
        "Camera access requires a supported browser on HTTPS or localhost.",
      );
      return;
    }
    const unlock = acquireCamera?.("selfie");
    if (acquireCamera && !unlock) return;
    clearPhoto();
    setReady(false);
    setMessage("Waiting for camera permission…");
    setPhase("requesting");
    const attempt = createRecordingAttempt();
    attempt.releaseCamera = unlock;
    attempt.gate = createStabilityGate();
    attemptRef.current = attempt;
    const current = () => mounted.current && attemptRef.current === attempt;
    attempt.stopTimer = setTimeout(
      () =>
        fail(attempt, "Camera permission timed out. Open the camera again."),
      45000,
    );
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "user" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      if (!current()) {
        stopStream(stream);
        return;
      }
      clearTimeout(attempt.stopTimer);
      attempt.stream = stream;
      const tracks = stream.getVideoTracks();
      if (!tracks.some((t) => t.readyState === "live"))
        throw new Error("No working camera was found.");
      const ended = () =>
        fail(attempt, "Camera disconnected. Open the camera again.");
      tracks.forEach((t) => t.addEventListener("ended", ended));
      attempt.detachTracks = () =>
        tracks.forEach((t) => t.removeEventListener("ended", ended));
      setPhase("starting");
      setMessage("Starting camera…");
      await waitForCameraPreview(attempt, () => videoRef.current);
      if (!current()) return;
      setAspect({
        width: videoRef.current.videoWidth,
        height: videoRef.current.videoHeight,
      });
      setMessage("Loading local face detection…");
      attempt.stopTimer = setTimeout(
        () =>
          fail(
            attempt,
            "Face detection could not start. Retry or use a supported browser.",
          ),
        30000,
      );
      const detector = await createDetector();
      if (!current()) {
        closeDetector(detector);
        return;
      }
      clearTimeout(attempt.stopTimer);
      attempt.detector = detector;
      attempt.frame = document.createElement("canvas");
      attempt.crop = document.createElement("canvas");
      attempt.crop.width = attempt.crop.height = 96;
      attempt.lastMediaTime = -1;
      attempt.lastFrameAt = performance.now();
      setPhase("scanning");
      setMessage("Position your face inside the guide.");
      const check = () => {
        if (!current() || attempt.capturing) return;
        const video = videoRef.current,
          now = performance.now();
        try {
          if (
            !video ||
            video.readyState < 2 ||
            video.currentTime === attempt.lastMediaTime
          ) {
            if (!attempt.gate.ready(now)) {
              setReady(false);
              setMessage("Waiting for a fresh camera frame…");
            }
            if (now - attempt.lastFrameAt > 5000)
              fail(attempt, "Camera preview stopped. Open the camera again.");
            return;
          }
          attempt.lastMediaTime = video.currentTime;
          attempt.lastFrameAt = now;
          const frame = getFrame(attempt, video);
          const result = inspectSelfieFrame(
            detector,
            frame,
            frame.width,
            frame.height,
            attempt.crop,
          );
          const pass = attempt.gate.observe(result.ok, now);
          setReady(pass);
          setMessage(
            pass
              ? "Clear face detected. Ready to capture."
              : result.ok
                ? "Hold still for a moment…"
                : feedback(result),
          );
        } catch {
          fail(
            attempt,
            "Face quality checks are unavailable. Open the camera again.",
          );
        }
      };
      attempt.timer = setInterval(check, DETECTION_INTERVAL_MS);
      check();
    } catch (error) {
      if (!current()) return;
      fail(
        attempt,
        ["NotAllowedError", "PermissionDeniedError"].includes(error?.name)
          ? "Camera permission denied. Allow access and try again."
          : ["NotFoundError", "DevicesNotFoundError"].includes(error?.name)
            ? "No camera was found."
            : "Unable to initialize the camera or local face detector. Check camera access and model setup, then retry.",
      );
    }
  };

  const cancel = () => {
    if (attemptRef.current) release(attemptRef.current);
    setPhase("idle");
    setReady(false);
    setMessage("");
  };
  const capture = async () => {
    const attempt = attemptRef.current;
    if (
      !attempt ||
      attempt.capturing ||
      busy ||
      document.hidden ||
      !attempt.gate.ready(performance.now())
    )
      return;
    attempt.capturing = true;
    clearInterval(attempt.timer);
    setReady(false);
    setPhase("capturing");
    setMessage("Checking captured selfie…");
    const current = () => mounted.current && attemptRef.current === attempt;
    let temporaryUrl = "";
    attempt.stopTimer = setTimeout(
      () =>
        fail(attempt, "Selfie could not be finalized. Open the camera again."),
      15000,
    );
    try {
      const frame = getFrame(attempt, videoRef.current);
      const frameCheck = inspectSelfieFrame(
        attempt.detector,
        frame,
        frame.width,
        frame.height,
        attempt.crop,
      );
      if (!frameCheck.ok) {
        fail(attempt, feedback(frameCheck));
        return;
      }
      const blob = await encodeJpeg(frame);
      if (!current()) return;
      if (!isValidSelfieBlob(blob)) {
        fail(
          attempt,
          "Unable to capture a valid JPEG within 5 MB. Please try again.",
        );
        return;
      }
      temporaryUrl = URL.createObjectURL(blob);
      attempt.pendingUrl = temporaryUrl;
      const image = await decodePhoto(temporaryUrl);
      if (!current()) return;
      // Check the exact encoded JPEG, not just the live preview or an earlier result.
      const finalCheck = inspectSelfieFrame(
        attempt.detector,
        image,
        image.naturalWidth,
        image.naturalHeight,
        attempt.crop,
      );
      if (!finalCheck.ok) {
        fail(attempt, feedback(finalCheck));
        return;
      }
      const file = new File([blob], `payteam-selfie-${Date.now()}.jpg`, {
        type: "image/jpeg",
      });
      attempt.pendingUrl = "";
      release(attempt);
      urlRef.current = temporaryUrl;
      temporaryUrl = "";
      setPhoto(file);
      setPreview(urlRef.current);
      setPhase("preview");
      setMessage("Face quality checks passed. Review your selfie.");
    } catch {
      if (current())
        fail(
          attempt,
          "Unable to capture or validate the selfie. Open the camera again.",
        );
    } finally {
      if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    }
  };
  const upload = async () => {
    if (
      !isValidSelfieBlob(photo) ||
      !preview ||
      phase !== "preview" ||
      busy ||
      uploaded ||
      uploadRef.current
    )
      return;
    uploadRef.current = true;
    setPhase("uploading");
    try {
      await onUpload(photo, "selfie", "selfieFile");
    } catch {
      if (mounted.current)
        setMessage("Upload failed. Check its status and retry.");
    } finally {
      uploadRef.current = false;
      if (mounted.current)
        setPhase((old) => (old === "uploading" ? "preview" : old));
    }
  };

  return (
    <article className="pk-panel pk-upload space-y-3">
      <div className="flex items-center gap-3">
        <span className="pk-step-icon shrink-0">
          <Camera size={21} />
        </span>
        <div className="min-w-0 flex-1">
          <h4>Live selfie</h4>
          <p>Camera only · One clear face · JPEG up to 5 MB</p>
        </div>
      </div>
      {uploaded ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-semibold"
        >
          <CheckCircle2 size={19} className="shrink-0 text-emerald-600" />
          Selfie uploaded and confirmed by server.
        </div>
      ) : (
        <>
          {cameraVisible && (
            <div
              className="relative overflow-hidden rounded-xl bg-slate-950"
              style={{ aspectRatio: `${aspect.width} / ${aspect.height}` }}
            >
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className="absolute inset-0 h-full w-full object-contain -scale-x-100"
              />
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-2 ${ready ? "border-emerald-400" : "border-amber-300 border-dashed"}`}
                style={{
                  width: `${Math.min(86, (85 * Math.min(aspect.width, aspect.height)) / aspect.width)}%`,
                  height: "88%",
                }}
              />
            </div>
          )}
          {preview && (
            <img
              src={preview}
              alt="Your captured selfie for review"
              className="max-h-72 w-full rounded-xl bg-slate-950 object-contain"
            />
          )}
          {message && (
            <p
              role={phase === "error" ? "alert" : "status"}
              className={
                phase === "error"
                  ? "pk-error"
                  : ready || phase === "preview"
                    ? "text-sm font-medium text-emerald-700"
                    : "text-sm"
              }
            >
              {message}
            </p>
          )}
          {["idle", "error"].includes(phase) && (
            <button
              type="button"
              className="pk-primary"
              disabled={busy}
              onClick={start}
            >
              <Camera size={17} /> Open selfie camera
            </button>
          )}
          {["requesting", "starting", "scanning", "capturing"].includes(
            phase,
          ) && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="pk-primary"
                disabled={phase !== "scanning" || !ready || busy}
                onClick={capture}
              >
                {phase === "capturing" ? (
                  <Loader2 className="animate-spin" size={17} />
                ) : (
                  <Camera size={17} />
                )}{" "}
                Capture selfie
              </button>
              <button type="button" className="pk-secondary" onClick={cancel}>
                Cancel
              </button>
            </div>
          )}
          {["preview", "uploading"].includes(phase) && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="pk-secondary"
                disabled={busy || uploading}
                onClick={start}
              >
                <RefreshCw size={17} /> Retake
              </button>
              <button
                type="button"
                className="pk-primary"
                disabled={busy || uploading || !photo}
                onClick={upload}
              >
                {uploading ? (
                  <Loader2 className="animate-spin" size={17} />
                ) : (
                  <Upload size={17} />
                )}{" "}
                {uploading
                  ? "Uploading…"
                  : uploadState.status === "failed"
                    ? "Retry upload"
                    : "Confirm & upload"}
              </button>
            </div>
          )}
          {uploadState.error && (
            <p role="alert" className="pk-error">
              {uploadState.error}
            </p>
          )}
          <p className="flex items-start gap-1.5 text-xs">
            <ShieldCheck size={16} className="shrink-0" /> Camera checks run on
            your device. Only the confirmed photo is uploaded.
          </p>
        </>
      )}
    </article>
  );
}
