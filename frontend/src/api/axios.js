import axios from "axios";
import { sharedReadCache } from "../hooks/readCache.js";

const changesData = config => config && !["get", "head", "options"].includes(config.method) && config.url !== "/auth/activity";
import { getSessionTag, getSessionRevision } from "./sessionState";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "/api",
  withCredentials: true,
  timeout: 15000,
});

const publicAuth = new Set([
  "/auth/login",
  "/auth/login/verify-otp",
  "/auth/login/resend-otp",
  "/auth/register",
  "/auth/register/verify-otp",
  "/auth/register/resend-otp",
  "/auth/forgot-password",
  "/auth/forgot-password/verify-otp",
  "/auth/reset-password",
]);

api.interceptors.request.use(
  (config) => {
    config.payteamSessionRevision = getSessionRevision();
    if (changesData(config)) sharedReadCache.invalidate();

    if (!["get", "head", "options"].includes(config.method)) {
      config.headers.set("X-PayTeam-Browser", "1");
    }

    const tag = getSessionTag();

    if (tag && !config.payteamRestoreSession && !publicAuth.has(config.url)) {
      config.headers.set("X-PayTeam-Session", tag);
    }

    return config;
  },
  (error) => {
    throw error;
  },
  { synchronous: true },
);

function rejectStale(config) {
  if (
    config?.payteamSessionRevision !== undefined &&
    config.payteamSessionRevision !== getSessionRevision()
  ) {
    throw new axios.CanceledError("Browser session changed");
  }
}

api.interceptors.response.use(
  (response) => {
    rejectStale(response.config);
    if (changesData(response.config)) sharedReadCache.invalidate();
    return response;
  },
  (error) => {
    rejectStale(error.config);
    if (changesData(error.config) || [401, 403].includes(error.response?.status)) sharedReadCache.invalidate();
    const url = error.config?.url;

    if (url && !publicAuth.has(url) && !["/auth/me", "/auth/logout"].includes(url)) {
      const code = error.response?.data?.code;
      if (url === "/payments/customer/activity" && error.response?.status === 403) {
        window.dispatchEvent(new Event("payteam:customer-activity-denied"));
      }
      if (error.response?.status === 401 || code === "SESSION_CHANGED") {
        window.dispatchEvent(
          new CustomEvent("payteam:session-invalidated", { detail: { code } }),
        );
      } else if (
        error.response?.status === 403 &&
        (code === "PG5_CUSTOMER_INELIGIBLE" || window.location.pathname.startsWith("/admin"))
      ) {
        // A denied financial read can mean the previously confirmed KYC
        // profile is stale. Revalidate once through the existing session flow.
        window.dispatchEvent(new Event("payteam:session-check"));
      }
    }

    return Promise.reject(error);
  },
);

export default api;
