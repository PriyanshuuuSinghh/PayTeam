import { toast } from "sonner";
import { store, replaceSession } from "../../store/index.js";
import { getCurrentUser, logoutBrowser, reportActivity } from "./authApi.js";
import {
  clearLegacyBrowserData,
  getSessionRevision,
  getSessionTag,
  SESSION_SIGNAL,
  setSessionTag,
} from "../../api/sessionState.js";

const profileFields = [
  "id",
  "name",
  "email",
  "mobile",
  "address",
  "role_id",
  "role_name",
  "kyc",
];

let verification = null;
let loggingOut = false;
const REPORT_INTERVAL = 30_000;
const WARNING_MS = 30_000;
const IDLE_MS = 300_000;
const WARNING_ID = "payteam-idle-warning";

let activityChannel;
let expiryTimer;
let reportTimer;
let pendingInputAt = 0;
let lastReportAt = 0;
let idleDeadline = 0;
let trackedTag = null;
let started = false;
function getSessionSnapshot() {
  return store.getState().auth;
}

function publish(next) {
  store.dispatch(replaceSession(next));
}

function publicProfile(profile) {
  return Object.fromEntries(
    profileFields.map((field) => [field, profile[field]]),
  );
}

function signalSessionChange() {
  try {
    localStorage.setItem(SESSION_SIGNAL, crypto.randomUUID());
  } catch {
    // The server still verifies credentials on protected requests.
  }
}

function clearSession(status = "anonymous") {
  resetActivity();
  verification = null;
  setSessionTag(null);
  publish({ status });
}

function resetActivity() {
  clearTimeout(expiryTimer);
  clearTimeout(reportTimer);
  reportTimer = undefined;
  pendingInputAt = 0;
  lastReportAt = 0;
  idleDeadline = 0;
  trackedTag = null;
  toast.dismiss(WARNING_ID);
}

function setDeadline(tag, deadline) {
  const session = getSessionSnapshot().session;
  if (!started || !session || session.tag !== tag || !Number.isFinite(deadline))
    return;
  if (trackedTag !== tag) resetActivity();
  trackedTag = tag;
  idleDeadline = Math.min(session.expiresAt, Math.max(idleDeadline, deadline));
  scheduleExpiry();
}

function scheduleExpiry() {
  clearTimeout(expiryTimer);
  if (!started || !trackedTag || loggingOut) return;
  const remaining = idleDeadline - Date.now();
  if (remaining <= 0) {
    // Another tab may have renewed the session while this tab was asleep.
    // Clear local access and check /me without renewing or deleting anything.
    invalidateSession();
    return;
  }

  if (remaining > WARNING_MS) {
    toast.dismiss(WARNING_ID);
    expiryTimer = setTimeout(scheduleExpiry, remaining - WARNING_MS);
    return;
  }

  const seconds = Math.ceil(remaining / 1000);
  const hardLimit = idleDeadline === getSessionSnapshot().session?.expiresAt;
  const message = hardLimit
    ? `Session ends in ${seconds}s. Sign in again to continue.`
    : `Signing out in ${seconds}s. Interact with the page to stay signed in.`;
  toast.warning(message, { id: WARNING_ID, duration: Infinity });
  expiryTimer = setTimeout(scheduleExpiry, Math.min(1000, remaining));
}

async function flushActivity() {
  clearTimeout(reportTimer);
  reportTimer = undefined;
  if (!pendingInputAt || !trackedTag || loggingOut) return;
  const now = Date.now();
  const ageMs = now - pendingInputAt;
  pendingInputAt = 0;
  if (now >= idleDeadline || ageMs < 0 || ageMs >= IDLE_MS) return;

  const tag = trackedTag;
  const revision = getSessionRevision();
  lastReportAt = now;
  try {
    const deadline = await reportActivity(ageMs);
    if (revision !== getSessionRevision() || tag !== trackedTag || loggingOut)
      return;
    setDeadline(tag, deadline);
    activityChannel?.postMessage({ tag, deadline });
  } catch {
    // Axios handles authentication failures. Keep the last confirmed
    // deadline and the rate limit during transport failures.
  }
}

export function onUserActivity(event) {
  if (!event?.isTrusted || document.hidden || !trackedTag || loggingOut) return;
  const now = Date.now();
  if (now >= idleDeadline) {
    invalidateSession();
    return;
  }
  pendingInputAt = now;
  const wait = lastReportAt + REPORT_INTERVAL - now;
  if (
    wait <= 0 ||
    (idleDeadline - now <= WARNING_MS && now - lastReportAt >= 1000)
  ) {
    void flushActivity();
  } else if (reportTimer === undefined) {
    // Include the final input even if the user stops before the next interval.
    reportTimer = setTimeout(flushActivity, wait);
  }
}

export function verifySession(invalidationCode) {
  if (loggingOut) return Promise.resolve(null);
  if (verification) return verification;

  const revision = getSessionRevision();

  const request = Promise.resolve().then(async () => {
    try {
      const { data, session } = await getCurrentUser({ restoreSession: true });
      if (revision !== getSessionRevision()) return null;

      if (
        !data?.id ||
        typeof session?.tag !== "string" ||
        !Number.isFinite(session.expiresAt) ||
        !Number.isFinite(session.idleExpiresAt)
      ) {
        throw new Error("Invalid browser session response");
      }

      if (Math.min(session.expiresAt, session.idleExpiresAt) <= Date.now()) {
        clearSession();
        return null;
      }

      const user = publicProfile(data);
      setSessionTag(session.tag);
      publish({ status: "authenticated", user, session });
      setDeadline(session.tag, session.idleExpiresAt);
      return user;
    } catch (error) {
      if (revision === getSessionRevision()) {
        const denied = [401, 403].includes(error.response?.status);
        const replaced =
          error.response?.data?.code === "SESSION_REPLACED" ||
          invalidationCode === "SESSION_REPLACED";
        clearSession(denied ? "anonymous" : "unavailable");
        if (denied && replaced) {
          toast.info(
            "You were signed out because your account was signed in on another device.",
            {
              id: "payteam-session-replaced",
            },
          );
        }
      }
      return null;
    } finally {
      if (verification === request) verification = null;
    }
  });

  verification = request;
  return request;
}

function invalidateSession(event) {
  if (loggingOut) return;
  clearSession("checking");
  void verifySession(event?.detail?.code);
}

export function acceptLogin() {
  clearSession("checking");
  signalSessionChange();
  return verifySession();
}

export async function logout() {
  if (loggingOut) return;
  loggingOut = true;

  try {
    await logoutBrowser();
    clearSession();
    signalSessionChange();
    window.location.replace("/login");
  } catch {
    toast.error(
      "Could not confirm sign-out. Check your connection and try again.",
    );
  } finally {
    loggingOut = false;
    scheduleExpiry();
  }
}

export function updateSessionUser(fields, tag, revision) {
  const state = getSessionSnapshot();
  if (
    !tag ||
    tag !== state.session?.tag ||
    tag !== getSessionTag() ||
    revision !== getSessionRevision()
  ) {
    return;
  }

  publish({
    ...state,
    user: publicProfile({ ...state.user, ...fields }),
  });
}

export function startSession() {
  started = true;
  if (typeof BroadcastChannel === "function") {
    activityChannel = new BroadcastChannel("payteam-idle");
    activityChannel.onmessage = ({ data }) =>
      setDeadline(data?.tag, data?.deadline);
  }

  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      clearLegacyBrowserData(window[storageName]);
    } catch {
      // Browser storage may be disabled.
    }
  }

  function recheck() {
    if (document.hidden) {
      void flushActivity();
      return;
    }
    if (getSessionSnapshot().status === "anonymous") return;
    if (trackedTag && Date.now() >= idleDeadline) {
      invalidateSession();
      return;
    }
    // A healthy session already has an expiry timer. Focus/visibility
    // should only retry a failed session check, not reload the profile.
    if (getSessionSnapshot().status === "unavailable") {
      void verifySession();
    }
  }

  function onStorage(event) {
    if (event.key === SESSION_SIGNAL) invalidateSession();
  }

  function onPageShow(event) {
    if (event.persisted) invalidateSession();
  }

  function onOnline() {
    if (getSessionSnapshot().status === "unavailable") void verifySession();
  }

  function onSecurityCheck() {
    void verifySession();
  }

  const events = [
    ["focus", recheck],
    ["pageshow", onPageShow],
    ["pagehide", flushActivity],
    ["online", onOnline],
    ["storage", onStorage],
    ["payteam:session-check", onSecurityCheck],
    ["payteam:session-invalidated", invalidateSession],
  ];

  for (const [event, handler] of events) {
    window.addEventListener(event, handler);
  }
  document.addEventListener("visibilitychange", recheck);

  void verifySession();
  scheduleExpiry();

  return () => {
    started = false;
    resetActivity();
    activityChannel?.close();
    activityChannel = undefined;

    for (const [event, handler] of events) {
      window.removeEventListener(event, handler);
    }
    document.removeEventListener("visibilitychange", recheck);
  };
}
