const attemptStorageKey = (userId) => `payteam.dmt.payout-attempt.${userId}`;
export const storageFailure =
  "Payout request could not be saved in this browser. Enable session storage and try again.";

export function storedPayoutAttempt(userId) {
  try {
    return userId
      ? JSON.parse(sessionStorage.getItem(attemptStorageKey(userId)))
      : null;
  } catch {
    return null;
  }
}

export function rememberPayoutAttempt(userId, key, recipientId, bankId) {
  const record = { key, recipientId, bankId };
  try {
    sessionStorage.setItem(attemptStorageKey(userId), JSON.stringify(record));
  } catch {
    throw new Error(storageFailure);
  }
  return record;
}

export function clearPayoutAttempt(userId) {
  sessionStorage.removeItem(attemptStorageKey(userId));
}
