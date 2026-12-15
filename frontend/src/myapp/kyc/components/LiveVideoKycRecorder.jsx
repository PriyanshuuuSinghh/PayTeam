import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Upload,
  Video,
} from "lucide-react";
import { toast } from "sonner";

import {
  MAX_VIDEO_SIZE,
  createRecordingAttempt,
  disposeRecordingAttempt,
  stopStream,
  waitForCameraPreview,
  createMediaRecorder,
  appendRecordingChunk,
  finalizeRecording,
} from "../utils/liveVideoSession";

const MAX_VIDEO_SIZE_LABEL = "20 MB";

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const remainingSeconds = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainingSeconds}`;
}

export default function LiveVideoKycRecorder({
  uploadState = {},
  onUpload,
  busy = false,
  acquireCamera,
}) {
  const [phase, setPhase] = useState(() =>
    uploadState.status === "uploaded" ? "uploaded" : "idle",
  );
  const [previewUrl, setPreviewUrl] = useState("");
  const [recordedFile, setRecordedFile] = useState(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [cameraError, setCameraError] = useState("");
  const [previewState, setPreviewState] = useState("idle");
  const [sizeNotice, setSizeNotice] = useState(false);
  const liveVideoRef = useRef(null);
  const attemptRef = useRef(null);
  const previewUrlRef = useRef("");
  const uploadRef = useRef(false);
  const mountedRef = useRef(false);

  const isUploading =
    uploadState.status === "uploading" || phase === "uploading";
  const isUploaded = uploadState.status === "uploaded";
  const isFailed = uploadState.status === "failed";

  const releaseAttempt = (attempt) => {
    if (attemptRef.current === attempt) attemptRef.current = null;
    disposeRecordingAttempt(attempt);
  };

  const clearPreview = () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = "";
    setPreviewUrl("");
    setPreviewState("idle");
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const attempt = attemptRef.current;
      attemptRef.current = null;
      disposeRecordingAttempt(attempt);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = "";
    };
  }, []);

  useEffect(() => {
    if (isUploaded) {
      const attempt = attemptRef.current;
      attemptRef.current = null;
      disposeRecordingAttempt(attempt);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = "";
      setPreviewUrl("");
      setRecordedFile(null);
      setPreviewState("idle");
      setPhase("uploaded");
    }
  }, [isUploaded]);

  useEffect(() => {
    if (previewState !== "loading" || !previewUrl || isUploaded) return;
    const timeout = setTimeout(
      () =>
        setPreviewState((previous) =>
          previous === "loading" ? "error" : previous,
        ),
      15000,
    );
    return () => clearTimeout(timeout);
  }, [previewState, previewUrl, isUploaded]);

  const failAttempt = (attempt, message) => {
    if (attemptRef.current !== attempt) return;
    releaseAttempt(attempt);
    setCameraError(message);
    setPhase("error");
  };

  const stopRecording = () => {
    const attempt = attemptRef.current;
    if (!attempt || attempt.stopping || attempt.recorder?.state !== "recording")
      return;
    attempt.stopping = true;
    attempt.stoppedAt = performance.now();
    clearInterval(attempt.timer);
    setPhase("finalizing");
    attempt.stopTimer = setTimeout(
      () =>
        failAttempt(
          attempt,
          "Recording could not be finalized. Please record again.",
        ),
      15000,
    );
    try {
      attempt.recorder.stop();
    } catch {
      failAttempt(
        attempt,
        "Unable to finalize the recording. Please record again.",
      );
    }
  };

  const startRecording = async () => {
    if (attemptRef.current || busy || isUploaded || isUploading) return;
    clearPreview();
    setRecordedFile(null);
    setCameraError("");
    setElapsedSeconds(0);
    setSizeNotice(false);
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setCameraError(
        "Live recording is not supported here. Use a supported browser over HTTPS or localhost.",
      );
      setPhase("error");
      return;
    }
    const unlock = acquireCamera?.("video");
    if (acquireCamera && !unlock) return;
    const attempt = createRecordingAttempt();
    attempt.releaseCamera = unlock;
    attemptRef.current = attempt;
    setPhase("requesting");
    const current = () => mountedRef.current && attemptRef.current === attempt;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: {
          facingMode: "user",
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
      if (!current()) {
        stopStream(stream);
        return;
      }
      attempt.stream = stream;
      if (
        !stream.getVideoTracks().some((track) => track.readyState === "live") ||
        !stream.getAudioTracks().some((track) => track.readyState === "live")
      ) {
        throw new Error("A working camera and microphone are required.");
      }
      const tracks = stream.getTracks();
      const ended = () =>
        failAttempt(
          attempt,
          "Camera or microphone disconnected. Please record again.",
        );
      tracks.forEach((track) => track.addEventListener("ended", ended));
      attempt.detachTracks = () =>
        tracks.forEach((track) => track.removeEventListener("ended", ended));
      setPhase("camera");
      await waitForCameraPreview(attempt, () => liveVideoRef.current);
      if (!current()) return;
      const recorder = createMediaRecorder(stream);
      attempt.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (!current()) return;
        if (
          appendRecordingChunk(attempt, event.data) &&
          recorder.state === "recording" &&
          !attempt.stopping
        ) {
          setSizeNotice(true);
          stopRecording();
        }
      };
      recorder.onerror = () =>
        failAttempt(
          attempt,
          "A recording error occurred. Please record again.",
        );
      recorder.onstop = () => {
        if (!current()) return;
        // A normal stop delivers the last dataavailable event before this event.
        if (!attempt.stopping) {
          failAttempt(
            attempt,
            "Recording ended unexpectedly. Please record again.",
          );
          return;
        }
        try {
          const file = finalizeRecording(attempt);
          const duration = Math.max(
            1,
            Math.round((attempt.stoppedAt - attempt.startedAt) / 1000),
          );
          const url = URL.createObjectURL(file);
          releaseAttempt(attempt);
          previewUrlRef.current = url;
          setRecordedFile(file);
          setElapsedSeconds(duration);
          setPreviewState("loading");
          setPreviewUrl(url);
          setPhase("preview");
        } catch (error) {
          failAttempt(
            attempt,
            error.message || "Unable to read the recording.",
          );
        }
      };
      attempt.startedAt = performance.now();
      recorder.start(1000);
      setPhase("recording");
      attempt.timer = setInterval(() => {
        if (current())
          setElapsedSeconds(
            Math.floor((performance.now() - attempt.startedAt) / 1000),
          );
      }, 250);
    } catch (error) {
      if (!current()) return;
      const denied = ["NotAllowedError", "PermissionDeniedError"].includes(
        error?.name,
      );
      const missing = ["NotFoundError", "DevicesNotFoundError"].includes(
        error?.name,
      );
      failAttempt(
        attempt,
        denied
          ? "Camera or microphone permission was denied. Allow access and try again."
          : missing
            ? "No camera or microphone was found."
            : error?.message ||
              "Unable to access the camera. Please try again.",
      );
    }
  };

  const cancelRecording = () => {
    const attempt = attemptRef.current;
    if (attempt) releaseAttempt(attempt);
    setPhase("idle");
  };

  const retakeRecording = () => {
    if (uploadRef.current || isUploaded) return;
    clearPreview();
    setRecordedFile(null);
    setElapsedSeconds(0);
    setCameraError("");
    setSizeNotice(false);
    setPhase("idle");
  };

  const uploadRecording = async () => {
    if (
      !recordedFile ||
      previewState !== "ready" ||
      uploadRef.current ||
      busy ||
      isUploading ||
      isUploaded
    )
      return;
    if (recordedFile.size > MAX_VIDEO_SIZE) {
      toast.error(`Video must be at most ${MAX_VIDEO_SIZE_LABEL}.`);
      return;
    }
    uploadRef.current = true;
    setPhase("uploading");
    try {
      await onUpload(recordedFile, "consent_video", "videoFile");
    } catch {
      if (mountedRef.current)
        toast.error(
          "Unable to submit the recording. Check its upload status before retrying.",
        );
    } finally {
      uploadRef.current = false;
      if (mountedRef.current)
        setPhase((previous) =>
          previous === "uploading" ? "preview" : previous,
        );
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-blue-50 p-2.5 text-blue-700">
          <Video className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Live Video KYC *
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Record your KYC video now using your camera and microphone. Videos
            selected from your gallery are not accepted here.
          </p>
        </div>
        {isUploaded && (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
        )}
      </div>

      {!isUploaded && phase === "requesting" && (
        <div role="status" className="space-y-2 text-sm">
          <p>Waiting for camera and microphone permission…</p>
          <button
            type="button"
            className="pk-secondary"
            onClick={cancelRecording}
          >
            Cancel
          </button>
        </div>
      )}
      {!isUploaded &&
      (phase === "camera" ||
        phase === "recording" ||
        phase === "finalizing") ? (
        <div className="mx-auto w-full max-w-[560px] space-y-3">
          <div className="relative overflow-hidden rounded-xl bg-slate-950">
            <video
              ref={liveVideoRef}
              autoPlay
              muted
              playsInline
              className="aspect-video w-full object-cover"
            />
            <div
              className={`absolute left-3 top-3 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold text-white ${phase === "recording" ? "bg-rose-600" : "bg-slate-700"}`}
            >
              <span
                className={`h-2 w-2 rounded-full bg-white ${phase === "recording" ? "animate-pulse" : ""}`}
              />
              {phase === "recording"
                ? `REC ${formatDuration(elapsedSeconds)}`
                : phase === "finalizing"
                  ? "Finalizing recording…"
                  : "Starting camera…"}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Camera className="h-4 w-4" /> Front camera active
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Mic className="h-4 w-4" /> Microphone active
            </span>
          </div>
          {phase === "camera" && (
            <button
              type="button"
              className="pk-secondary"
              onClick={cancelRecording}
            >
              Cancel camera
            </button>
          )}
          <button
            type="button"
            onClick={stopRecording}
            disabled={phase !== "recording"}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:opacity-60"
          >
            <Square className="h-4 w-4 fill-current" /> Stop Recording
          </button>
        </div>
      ) : null}

      {(!isUploaded && (phase === "preview" || phase === "uploading")) ||
      (isUploaded && previewUrl) ? (
        <div className="mx-auto w-full max-w-[560px] space-y-3">
          <div className="overflow-hidden rounded-xl bg-slate-950">
            <video
              key={previewUrl}
              src={previewUrl || undefined}
              controls
              playsInline
              preload="auto"
              onLoadedData={(event) => {
                if (
                  previewUrlRef.current === previewUrl &&
                  event.currentTarget.videoWidth > 0 &&
                  event.currentTarget.videoHeight > 0
                )
                  setPreviewState("ready");
              }}
              onCanPlay={(event) => {
                if (
                  previewUrlRef.current === previewUrl &&
                  event.currentTarget.videoWidth > 0 &&
                  event.currentTarget.videoHeight > 0
                )
                  setPreviewState("ready");
              }}
              onError={() => {
                if (previewUrlRef.current === previewUrl)
                  setPreviewState("error");
              }}
              className="aspect-video w-full object-contain"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              {recordedFile
                ? `${(recordedFile.size / (1024 * 1024)).toFixed(2)} MB · ${formatDuration(elapsedSeconds)}`
                : "Recorded video"}
            </span>
            {!isUploaded && previewState === "ready" && (
              <span className="text-emerald-700">
                Preview your recording before submitting
              </span>
            )}
          </div>
          {!isUploaded && previewState === "loading" && (
            <p role="status" className="text-xs">
              Checking recorded video playback…
            </p>
          )}
          {!isUploaded && previewState === "error" && (
            <p role="alert" className="text-xs text-rose-600">
              The recording could not be played. Please retake it before
              submitting.
            </p>
          )}
          {!isUploaded && sizeNotice && (
            <p role="status" className="text-xs">
              Recording stopped near the size limit. Review the full consent
              statement before submitting; retake if incomplete.
            </p>
          )}
          {!isUploaded && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={retakeRecording}
                disabled={isUploading || busy}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className="h-4 w-4" /> Retake Video
              </button>
              <button
                type="button"
                onClick={uploadRecording}
                disabled={
                  isUploading ||
                  busy ||
                  !recordedFile ||
                  previewState !== "ready"
                }
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0a1945] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#13286b] disabled:opacity-50"
              >
                {isUploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                {isUploading
                  ? "Uploading Video…"
                  : isFailed
                    ? "Retry Upload"
                    : "Submit Video KYC"}
              </button>
            </div>
          )}
          {isFailed && (
            <p className="text-xs text-rose-600">
              {uploadState.error || "Upload failed. You can retry the upload."}
            </p>
          )}
        </div>
      ) : null}

      {isUploaded && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-semibold text-[var(--pk-ink)]"
        >
          <CheckCircle2
            className="h-5 w-5 shrink-0 text-emerald-600"
            aria-hidden="true"
          />{" "}
          Video uploaded and confirmed by server.
        </div>
      )}

      {!isUploaded && (phase === "idle" || phase === "error") ? (
        <div className="space-y-3">
          {phase === "error" && cameraError ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-relaxed text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {cameraError}
            </div>
          ) : null}
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-center">
            <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-700">
              <Camera className="h-6 w-6" />
            </div>
            <p className="text-sm font-semibold text-slate-900">
              Ready to record your KYC video?
            </p>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
              Keep your face visible, speak clearly, and read the consent
              statement. Your browser will ask for camera and microphone
              permission.
            </p>
            <button
              type="button"
              onClick={startRecording}
              disabled={busy}
              className="mt-3 inline-flex items-center justify-center gap-2 rounded-xl bg-[#0a1945] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#13286b]"
            >
              <Video className="h-4 w-4" /> Start Live Video KYC
            </button>
          </div>
          <p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <ShieldCheck className="h-4 w-4 text-emerald-600" /> Recording is
            uploaded only after you preview and submit it. Maximum size:{" "}
            {MAX_VIDEO_SIZE_LABEL}.
          </p>
        </div>
      ) : null}
    </section>
  );
}
