import { useRef, useState } from "react";
import "./profilePhoto.css";

// The parent supplies the initials; a failed private image must never hide them.
// Retry signing at most once per failed load cycle (no background polling).
export default function ProfilePhotoImage({ url, onRetry, lazy = false }) {
  const [failedUrl, setFailedUrl] = useState(null);
  const retried = useRef(false);
  if (!url || failedUrl === url) return null;
  return (
    <img
      key={url}
      src={url}
      alt=""
      className="pt-profile-photo-image"
      referrerPolicy="no-referrer"
      decoding="async"
      loading={lazy ? "lazy" : undefined}
      onLoad={() => { retried.current = false; }}
      onError={() => {
        setFailedUrl(url);
        if (!retried.current && onRetry) {
          retried.current = true;
          void onRetry();
        }
      }}
    />
  );
}
