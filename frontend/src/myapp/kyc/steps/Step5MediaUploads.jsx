import { useRef, useState } from "react";
import { ImagePlus, CheckCircle2, Loader2, Upload } from "lucide-react";
import { KycDisclosure, KycUnavailable } from "../components/KycDisclosure";
import LiveVideoKycRecorder from "../components/LiveVideoKycRecorder";
import LiveSelfieCapture from "../components/LiveSelfieCapture";
import { createCameraLease } from "../utils/selfieDetection";

const PHOTO_FIELDS = [
  {
    key: "shop",
    type: "shop_image",
    field: "shopPhotoFile",
    title: "Shop photo",
    Icon: ImagePlus,
  },
];

function PhotoUploadCard({ title, Icon, state, file, busy, onSelect }) {
  const inputRef = useRef(null);
  const uploaded = state?.status === "uploaded";
  const uploading = state?.status === "uploading";

  return (
    <article className="pk-panel pk-upload">
      <div className="flex items-center gap-3">
        <span className="pk-step-icon shrink-0" aria-hidden="true">
          <Icon size={21} />
        </span>
        <div className="min-w-0 flex-1">
          <h4>{title}</h4>
          <p>JPEG, PNG or WebP · up to 5 MB</p>
        </div>
      </div>
      {uploaded ? (
        <div
          role="status"
          className="flex min-h-11 items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-[var(--pk-ink)]"
        >
          <CheckCircle2
            size={19}
            className="shrink-0 !text-emerald-600"
            aria-hidden="true"
          />
          <span className="min-w-0">
            Photo uploaded successfully
            {file?.name && (
              <span className="block break-all text-xs font-normal">
                {file.name}
              </span>
            )}
          </span>
        </div>
      ) : (
        <>
          <input
            ref={inputRef}
            type="file"
            hidden
            className="hidden"
            aria-label={`Select ${title.toLowerCase()}`}
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(event) => {
              const selected = event.target.files?.[0];
              event.target.value = "";
              if (selected && !busy) onSelect(selected);
            }}
          />
          <button
            type="button"
            className="pk-primary justify-self-start"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            aria-label={
              uploading
                ? `Uploading ${title.toLowerCase()}`
                : `Select ${title.toLowerCase()}`
            }
          >
            {uploading ? (
              <Loader2 size={17} className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload size={17} aria-hidden="true" />
            )}
            {uploading
              ? "Uploading…"
              : state?.status === "failed"
                ? "Retry photo upload"
                : "Select photo"}
          </button>
          {uploading && (
            <p role="status" className="break-all">
              {state.name || "Uploading photo…"}
            </p>
          )}
        </>
      )}
      {!uploaded && state?.error && (
        <p role="alert" className="pk-error">
          {state.error}
        </p>
      )}
    </article>
  );
}

export function Step5MediaUploads({
  enabled,
  disclosure,
  retention,
  videoConsentScript,
  formData,
  onChange,
  onFileUpload,
  onNext,
  isSavingStep,
  uploadStates = {},
}) {
  const [cameraOwner, setCameraOwner] = useState(null);
  const cameraLease = useRef(null);
  if (!cameraLease.current)
    cameraLease.current = createCameraLease(setCameraOwner);
  const allUploaded = ["selfie", "video", "shop"].every(
    (key) => uploadStates[key]?.status === "uploaded",
  );
  const busy =
    isSavingStep ||
    Object.values(uploadStates).some((v) => v.status === "uploading");
  const mediaBusy = busy || cameraOwner !== null;
  if (!enabled && !allUploaded)
    return <KycUnavailable title="Media collection" />;

  return (
    <section className="space-y-4">
      <header className="pk-section-head">
        <h3>Photos and live video</h3>
        <p>
          Capture a clear live selfie, upload your shop photo, and record your
          consent video.
        </p>
      </header>
      {enabled && (
        <KycDisclosure
          text={disclosure}
          retention={retention}
          checked={formData.mediaConsent}
          onChange={(v) => onChange("mediaConsent", v)}
          disabled={mediaBusy}
        />
      )}
      {enabled && formData.mediaConsent && (
        <div className="pk-media-grid">
          <LiveSelfieCapture
            uploadState={uploadStates.selfie}
            onUpload={onFileUpload}
            busy={busy || cameraOwner === "video"}
            acquireCamera={cameraLease.current.acquire}
          />
          {PHOTO_FIELDS.map(({ key, type, field, title, Icon }) => (
            <PhotoUploadCard
              key={key}
              title={title}
              Icon={Icon}
              state={uploadStates[key]}
              file={formData[field]}
              busy={mediaBusy}
              onSelect={(file) => onFileUpload(file, type, field)}
            />
          ))}
          <div className="pk-media-video mx-auto w-full max-w-[760px] space-y-3">
            <div className="pk-panel pk-agreement-text">
              <strong>Read this consent statement during recording</strong>
              {"\n\n"}
              {videoConsentScript}
            </div>
            <LiveVideoKycRecorder
              uploadState={uploadStates.video}
              onUpload={onFileUpload}
              busy={busy || cameraOwner === "selfie"}
              acquireCamera={cameraLease.current.acquire}
            />
          </div>
        </div>
      )}
      {!formData.mediaConsent && allUploaded && (
        <p>
          <CheckCircle2 size={16} className="inline" /> All required media
          uploaded.
        </p>
      )}
      <div className="pk-step-actions !justify-end">
        <button
          type="button"
          className="pk-primary"
          onClick={onNext}
          disabled={!allUploaded || mediaBusy}
        >
          Continue to Step 6
        </button>
      </div>
    </section>
  );
}
export default Step5MediaUploads;
