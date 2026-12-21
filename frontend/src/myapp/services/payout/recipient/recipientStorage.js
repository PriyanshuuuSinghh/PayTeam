import { getSessionTag } from "../../../../api/sessionState.js";

// Only the current authenticated session's recent lookups are kept in memory.
// No recipient-history endpoint or additional persistent PII storage is needed.
let recentRecipientCache = null;

export function rememberRecentRecipient(userId, sessionTag, recipient, number) {
  if (
    !userId ||
    !sessionTag ||
    sessionTag !== getSessionTag() ||
    !recipient?.recipientId ||
    !/^\+91[6-9]\d{9}$/.test(number ?? "")
  ) {
    return null;
  }
  const current =
    recentRecipientCache?.userId === userId &&
    recentRecipientCache?.sessionTag === sessionTag
      ? recentRecipientCache.items
      : [];
  const fullName = recipient.recipientDetails?.fullName;
  const name = (typeof fullName === "string" && fullName.trim()) || "Recipient";
  const entry = { id: recipient.recipientId, name, number };
  recentRecipientCache = {
    userId,
    sessionTag,
    items: [
      entry,
      ...current.filter(
        (item) => item.id !== entry.id && item.number !== number,
      ),
    ].slice(0, 3),
  };
  return recentRecipientCache;
}

export function readRecentRecipients(userId, sessionTag) {
  return recentRecipientCache?.userId === userId &&
    recentRecipientCache?.sessionTag === sessionTag &&
    sessionTag &&
    sessionTag === getSessionTag()
    ? recentRecipientCache.items
    : [];
}

export function syncRecipientSession(userId, sessionTag) {
  if (
    recentRecipientCache?.userId !== userId ||
    recentRecipientCache?.sessionTag !== sessionTag
  )
    recentRecipientCache = null;
}

export function rememberedRecipientNumber(id) {
  try {
    return id
      ? sessionStorage.getItem(`payteam.dmt.recipient.${id}`) || undefined
      : undefined;
  } catch {
    return undefined;
  }
}

export function rememberRecipientNumber(id, number) {
  if (!id || !number) return;
  try {
    sessionStorage.setItem(`payteam.dmt.recipient.${id}`, number);
  } catch {
    /* The saved record remains usable without this display hint. */
  }
}
