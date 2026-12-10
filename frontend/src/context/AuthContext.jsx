import { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import { getCurrentUser, logoutBrowser } from "../myapp/auth/authApi.js";
import { clearLegacyBrowserData, getSessionRevision, getSessionTag, SESSION_SIGNAL, setSessionTag } from "../api/sessionState";
import { isAdminRole, isNormalUserRole } from "../constants/roles";

const AuthContext = createContext(null);
const profileFields = ["id", "name", "email", "mobile", "address", "role_id", "role_name", "kyc"];

function inMemoryProfile(profile) {
  return Object.fromEntries(profileFields.map(field => [field, profile[field]]));
}

function signalSessionChange() {
  // This value only notifies other tabs. It carries no session data.
  try { localStorage.setItem(SESSION_SIGNAL, crypto.randomUUID()); } catch { /* Focus still revalidates. */ }
}

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: "checking" });
  const verifying = useRef(null);
  const loggingOut = useRef(false);
  const lastVerificationAt = useRef(0);
  const clearSession = useCallback((status = "anonymous") => {
    verifying.current = null;
    setSessionTag(null);
    setState({ status });
  }, []);

  const verifySession = useCallback(() => {
    if (loggingOut.current) return Promise.resolve(null);
    if (verifying.current) return verifying.current;
    const revision = getSessionRevision();
    lastVerificationAt.current = Date.now();
    const request = (async () => {
      try {
        const { data, session } = await getCurrentUser({ restoreSession: true });
        if (revision !== getSessionRevision()) return null;
        if (!data?.id || typeof session?.tag !== "string" || !Number.isFinite(session.expiresAt)) {
          throw new Error("Invalid browser session response");
        }
        if (session.expiresAt <= Date.now()) {
          clearSession();
          return null;
        }
        const user = inMemoryProfile(data);
        setSessionTag(session.tag);
        setState({ status: "authenticated", user, session });
        return user;
      } catch (error) {
        if (revision === getSessionRevision()) {
          clearSession([401, 403].includes(error.response?.status) ? "anonymous" : "unavailable");
        }
        return null;
      } finally {
        if (verifying.current === request) verifying.current = null;
      }
    })();
    verifying.current = request;
    return request;
  }, [clearSession]);

  const acceptLogin = useCallback(() => {
    clearSession("checking");
    signalSessionChange();
    return verifySession();
  }, [clearSession, verifySession]);

  const logout = useCallback(async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      await logoutBrowser();
      clearSession();
      signalSessionChange();
      window.location.replace("/login");
    } catch {
      toast.error("Could not confirm sign-out. Check your connection and try again.");
    } finally {
      loggingOut.current = false;
    }
  }, [clearSession]);

  const currentTag = state.session?.tag;
  const updateUser = useCallback(fields => {
    if (!currentTag || getSessionTag() !== currentTag) return;
    setState(previous => previous.session?.tag === currentTag
      ? { ...previous, user: inMemoryProfile({ ...previous.user, ...fields }) }
      : previous);
  }, [currentTag]);

  useEffect(() => {
    for (const storageName of ["localStorage", "sessionStorage"]) {
      try {
        clearLegacyBrowserData(window[storageName]);
      } catch {
        // Browser storage may be disabled.
      }
    }
    void verifySession();
  }, [verifySession]);

  useEffect(() => {
    const recheck = () => {
      if (document.hidden) return;
      if (Date.now() - lastVerificationAt.current >= 60_000) {
        void verifySession();
      }
    };

    const invalidate = () => {
      if (loggingOut.current) return;
      clearSession("checking");
      void verifySession();
    };

    const storage = (event) => {
      if (event.key === SESSION_SIGNAL) invalidate();
    };

    const onPageShow = (event) => {
      if (event.persisted) void verifySession();
    };

    const onOnline = () => {
      if (state.status === "unavailable") void verifySession();
    };

    const onSecurityCheck = () => {
      void verifySession();
    };

    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    window.addEventListener("storage", storage);
    window.addEventListener("payteam:session-check", onSecurityCheck);
    window.addEventListener("payteam:session-invalidated", invalidate);
    document.addEventListener("visibilitychange", recheck);

    return () => {
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage", storage);
      window.removeEventListener("payteam:session-check", onSecurityCheck);
      window.removeEventListener("payteam:session-invalidated", invalidate);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [state.status, clearSession, verifySession]);

  useEffect(() => {
    if (!state.session) return;
    const timer = setTimeout(() => {
      clearSession("checking");
      void verifySession();
    }, Math.max(0, state.session.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [state.session, clearSession, verifySession]);

  const { user, status, session } = state;
  return (
    <AuthContext.Provider value={{
      user,
      status,
      sessionTag: session?.tag,
      isLoading: status === "checking",
      isAuthenticated: status === "authenticated",
      isAdmin: isAdminRole(user),
      isNormalUser: isNormalUserRole(user),
      verifySession,
      acceptLogin,
      updateUser,
      logout,
      adminLogout: logout,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

export default AuthContext;
