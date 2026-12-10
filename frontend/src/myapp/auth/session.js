import { toast } from "sonner";
import { getCurrentUser, logoutBrowser } from "./authApi.js";
import {
  clearLegacyBrowserData,
  getSessionRevision,
  getSessionTag,
  SESSION_SIGNAL,
  setSessionTag,
} from "../../api/sessionState.js";

const profileFields = [
  "id", "name", "email", "mobile", "address", "role_id", "role_name", "kyc",
];

let state = { status: "checking" };
let verification = null;
let loggingOut = false;
let lastVerificationAt = 0;
let expiryTimer;
let started = false;
const listeners = new Set();

export function getSessionSnapshot() {
  return state;
}

export function subscribeToSession(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next) {
  state = next;
  for (const listener of listeners) listener();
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
  clearTimeout(expiryTimer);
  verification = null;
  setSessionTag(null);
  publish({ status });
}

function scheduleExpiry() {
  clearTimeout(expiryTimer);
  if (!started || !state.session) return;

  const remaining = state.session.expiresAt - Date.now();
  expiryTimer = setTimeout(() => {
    if (state.session?.expiresAt > Date.now()) {
      scheduleExpiry();
      return;
    }
    invalidateSession();
  }, Math.min(Math.max(0, remaining), 2_147_483_647));
}

export function verifySession() {
  if (loggingOut) return Promise.resolve(null);
  if (verification) return verification;

  const revision = getSessionRevision();
  lastVerificationAt = Date.now();

  const request = Promise.resolve().then(async () => {
    try {
      const { data, session } = await getCurrentUser({ restoreSession: true });
      if (revision !== getSessionRevision()) return null;

      if (
        !data?.id ||
        typeof session?.tag !== "string" ||
        !Number.isFinite(session.expiresAt)
      ) {
        throw new Error("Invalid browser session response");
      }

      if (session.expiresAt <= Date.now()) {
        clearSession();
        return null;
      }

      const user = publicProfile(data);
      setSessionTag(session.tag);
      publish({ status: "authenticated", user, session });
      scheduleExpiry();
      return user;
    } catch (error) {
      if (revision === getSessionRevision()) {
        const denied = [401, 403].includes(error.response?.status);
        clearSession(denied ? "anonymous" : "unavailable");
      }
      return null;
    } finally {
      if (verification === request) verification = null;
    }
  });

  verification = request;
  return request;
}

function invalidateSession() {
  if (loggingOut) return;
  clearSession("checking");
  void verifySession();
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
    toast.error("Could not confirm sign-out. Check your connection and try again.");
  } finally {
    loggingOut = false;
    scheduleExpiry();
  }
}

export function updateSessionUser(fields, tag, revision) {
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

  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      clearLegacyBrowserData(window[storageName]);
    } catch {
      // Browser storage may be disabled.
    }
  }

  function recheck() {
    if (document.hidden || state.status === "anonymous") return;
    if (Date.now() - lastVerificationAt >= 60_000) {
      void verifySession();
    }
  }

  function onStorage(event) {
    if (event.key === SESSION_SIGNAL) invalidateSession();
  }

  function onPageShow(event) {
    if (event.persisted) void verifySession();
  }

  function onOnline() {
    if (state.status === "unavailable") void verifySession();
  }

  function onSecurityCheck() {
    void verifySession();
  }

  const events = [
    ["focus", recheck],
    ["pageshow", onPageShow],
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
    clearTimeout(expiryTimer);

    for (const [event, handler] of events) {
      window.removeEventListener(event, handler);
    }
    document.removeEventListener("visibilitychange", recheck);
  };
}
