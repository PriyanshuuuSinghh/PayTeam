import { sharedReadCache } from "../hooks/readCache.js";

let sessionTag = null;
let revision = 0;

export function getSessionTag() {
  return sessionTag;
}

export function getSessionRevision() {
  return revision;
}

export function setSessionTag(tag) {
  if (sessionTag !== tag || tag === null) {
    revision++;
    sharedReadCache.invalidate();
  }
  sessionTag = tag;
}

export const SESSION_SIGNAL = "payteam:session-change";

export function clearLegacyBrowserData(storage) {
  for (const key of [
    "accessToken",
    "user",
    "adminUser",
    "aquapay_notifications",
    "aquapay_notif_last_seen",
  ]) {
    storage.removeItem(key);
  }
}
