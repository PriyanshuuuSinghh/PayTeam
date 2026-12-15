import { useEffect, useState } from "react";
import { UserRound } from "lucide-react";
import { getAdminKycDocument } from "../services/adminKycApi";
import { getKycSelfiePreviewUrl } from "./kycSelfiePreview";

export default function KycSelfieAvatar({ caseId, assetId, name }) {
  const [url, setUrl] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const initials = name
    ?.trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();

  useEffect(() => {
    if (assetId == null) return;
    const controller = new AbortController();
    void getAdminKycDocument(caseId, assetId, controller.signal).then(
      (document) => {
        if (!controller.signal.aborted)
          setUrl(getKycSelfiePreviewUrl(document, caseId, assetId));
      },
      () => {},
    );
    return () => controller.abort();
  }, [caseId, assetId]);

  return (
    <span
      aria-hidden="true"
      className="relative grid size-[52px] shrink-0 place-items-center overflow-hidden rounded-full bg-teal-50 text-xs font-bold text-teal-800"
    >
      {initials || <UserRound className="size-5" />}
      {url && (
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          className={`absolute inset-0 size-full object-cover ${loaded ? "" : "opacity-0"}`}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            setUrl(null);
          }}
        />
      )}
    </span>
  );
}
