import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { getCurrentUser } from "../api/auth.api";
import { isAdminRole, isNormalUserRole } from "../constants/roles";

/**
 * PayTeam Canonical Authentication Context
 *
 * Single source of truth for authentication state.
 * - Validates JWT via GET /api/auth/me on every mount and tab focus.
 * - Never trusts role data stored only in localStorage.
 * - Clears all session data on logout or token invalidation.
 */

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const verifyingRef = useRef(null);

  /**
   * Clear all auth session data and reset state.
   */
  const clearSession = useCallback(() => {
    verifyingRef.current = null;
    localStorage.removeItem("accessToken");
    localStorage.removeItem("user");
    localStorage.removeItem("adminUser");
    setUser(null);
    setIsAuthenticated(false);
    setIsLoading(false);
  }, []);

  /**
   * Verify the current JWT via GET /api/auth/me and update auth state.
   */
  const verifySession = useCallback(async () => {
    const token = localStorage.getItem("accessToken");
    if (token && verifyingRef.current?.token === token) return null;
    if (!token) {
      setUser(null);
      setIsAuthenticated(false);
      setIsLoading(false);
      verifyingRef.current = null;
      return null;
    }
    const request = { token };
    verifyingRef.current = request;

    try {
      const res = await getCurrentUser(token);
      if (verifyingRef.current !== request || localStorage.getItem("accessToken") !== token) return null;
      const verifiedUser = res?.data || res;

      if (verifiedUser && verifiedUser.id) {
        const existing = (() => {
          try { return JSON.parse(localStorage.getItem("user") || "{}"); } catch { return {}; }
        })();
        const merged = String(existing?.id) === String(verifiedUser.id) ? { ...existing, ...verifiedUser } : verifiedUser;
        localStorage.setItem("user", JSON.stringify(merged));

        if (isAdminRole(verifiedUser)) {
          localStorage.setItem("adminUser", JSON.stringify(merged));
        } else {
          // Non-admin logged in: clear stale adminUser to prevent cross-contamination
          localStorage.removeItem("adminUser");
        }

        setUser(merged);
        setIsAuthenticated(true);
        setIsLoading(false);
        return merged;
      } else {
        clearSession();
        return null;
      }
    } catch (err) {
      const currentToken = localStorage.getItem("accessToken");
      if (verifyingRef.current !== request || (currentToken && currentToken !== token)) return null;
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        clearSession();
      } else if (window.location.pathname.startsWith("/admin")) {
        // The admin guard owns verification and retry. A network error does not invalidate the credential.
        setUser(null);
        setIsAuthenticated(false);
      } else {
        // Network error: use cached data temporarily
        const cached = (() => {
          try { return JSON.parse(localStorage.getItem("user") || "null"); } catch { return null; }
        })();
        if (cached && cached.id) {
          setUser(cached);
          setIsAuthenticated(true);
        } else {
          clearSession();
        }
      }
      setIsLoading(false);
      return null;
    } finally {
      if (verifyingRef.current === request) verifyingRef.current = null;
    }
  }, [clearSession]);

  const logout = useCallback(() => {
    clearSession();
    window.location.href = "/login";
  }, [clearSession]);

  const adminLogout = useCallback(() => {
    clearSession();
    window.location.href = "/login";
  }, [clearSession]);

  /**
   * Update user state reactively after external mutations (e.g., KYC name sync).
   */
  const updateUser = useCallback((updatedFields) => {
    setUser((prev) => {
      if (!prev) return prev;
      const merged = { ...prev, ...updatedFields };
      localStorage.setItem("user", JSON.stringify(merged));
      if (isAdminRole(merged)) {
        localStorage.setItem("adminUser", JSON.stringify(merged));
      }
      return merged;
    });
  }, []);

  // Verify session on initial mount
  useEffect(() => {
    verifySession();
  }, [verifySession]);

  // Re-verify on tab focus / visibility change (handles multi-tab account switching)
  useEffect(() => {
    const handleFocus = () => {
      const token = localStorage.getItem("accessToken");
      if (!token && isAuthenticated) {
        clearSession();
      } else if (token) {
        verifySession();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        handleFocus();
      }
    };

    // Listen for user update events from other components (e.g., KYC name sync)
    const handleUserUpdate = (e) => {
      if (e?.detail) {
        setUser((prev) => {
          if (!prev) return prev;
          return { ...prev, ...e.detail };
        });
      }
    };

    window.addEventListener("focus", handleFocus);
    const handleStorage = (event) => { if (!event.key || event.key === "accessToken") handleFocus(); };
    window.addEventListener("storage", handleStorage);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("payteam:user_updated", handleUserUpdate);

    return () => {
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("storage", handleStorage);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("payteam:user_updated", handleUserUpdate);
    };
  }, [isAuthenticated, clearSession, verifySession]);

  const value = {
    user,
    isLoading,
    isAuthenticated,
    isAdmin: user ? isAdminRole(user) : false,
    isNormalUser: user ? isNormalUserRole(user) : false,
    verifySession,
    updateUser,
    logout,
    adminLogout,
    clearSession,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }
  return ctx;
}

export default AuthContext;
