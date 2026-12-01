import { useEffect, useRef, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { isAdminRole } from "../constants/roles";
import { getCurrentUser } from "../api/auth.api";
import { tokenExpiry } from "../api/sessionState";
import RouteSkeleton from "./RouteSkeleton";

export function AdminProtectedRoute() {
  const location = useLocation();
  const [session, setSession] = useState({ status: "checking" });
  const [attempt, setAttempt] = useState(0);
  const verified = useRef(null);
  const epoch = useRef(0);

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    let pendingToken;
    let expiryTimer;
    const reset = (status) => {
      verified.current = null;
      setSession({ status });
    };

    async function verify() {
      const token = localStorage.getItem("accessToken");
      if (!token) {
        sequence++;
        pendingToken = undefined;
        reset("expired");
        return;
      }
      if (token === pendingToken) return;
      pendingToken = token;
      const request = ++sequence;
      const expires = tokenExpiry(token);
      const previous = verified.current;
      const sameSession = previous?.token === token && (expires == null || Date.now() < expires);
      if (!sameSession && previous) reset("checking");
      try {
        const response = await getCurrentUser(token);
        if (!alive || request !== sequence || localStorage.getItem("accessToken") !== token) return;
        const user = response?.data ?? response;
        if (!user?.id || !isAdminRole(user)) { reset("denied"); return; }
        const prior = verified.current;
        if (prior?.token !== token || prior?.id !== String(user.id)) {
          const confirmed = { status: "verified", token, id: String(user.id), epoch: ++epoch.current };
          verified.current = confirmed;
          setSession(confirmed);
        }
        if (expires != null && expires > Date.now()) {
          clearTimeout(expiryTimer);
          expiryTimer = setTimeout(verify, Math.min(2_147_000_000, Math.max(0, expires - Date.now())));
        }
      } catch (error) {
        if (!alive || request !== sequence) return;
        const status = error.response?.status;
        if (status === 401 || status === 403) reset(status === 403 ? "denied" : "expired");
        else if (!sameSession) reset("unavailable");
      } finally {
        if (request === sequence) pendingToken = undefined;
      }
    }

    const onVisible = () => { if (!document.hidden) verify(); };
    const onStorage = (event) => { if (!event.key || event.key === "accessToken") verify(); };
    verify();
    const timer = setInterval(onVisible, 60_000);
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("storage", onStorage);
    window.addEventListener("payteam:admin-permission-check", verify);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      clearTimeout(expiryTimer);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("payteam:admin-permission-check", verify);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [attempt]);

  if (session.status === "expired" || session.status === "denied") {
    return <Navigate to={session.status === "expired" ? "/login?session=expired" : "/login"} state={{ from: location }} replace />;
  }
  if (session.status === "verified" && session.token === localStorage.getItem("accessToken")) {
    return <Outlet key={session.epoch} />;
  }
  if (session.status === "unavailable") {
    return <section className="p-6" role="alert">
      <p>Cannot verify the admin session. Check your connection and try again.</p>
      <button className="underline" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button>
    </section>;
  }
  return <RouteSkeleton fullPage variant="admin" message="Verifying admin session..." />;
}

export default AdminProtectedRoute;
