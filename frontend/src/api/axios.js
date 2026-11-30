import axios from "axios";
import { isCurrentRequestCredential } from "./sessionState";

/**
 * Centralized PayTeam Axios Client
 * - Manages baseURL and default headers
 * - Automatically attaches Bearer JWT token to authorized endpoints
 * - Handles 401 Unauthorized (session expired) and 403 Forbidden responses
 */
const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "http://localhost:3000/api",
  headers: {
    "Content-Type": "application/json",
  },
  timeout: 15000,
});

function hasChangedAdminCredential(config) {
  return config?.payteamAdminCredential &&
    !isCurrentRequestCredential(config.payteamAdminCredential, localStorage.getItem("accessToken"));
}

// Request Interceptor: Attach JWT Access Token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("accessToken");
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    if (window.location.pathname.startsWith("/admin/") && config.headers.Authorization === `Bearer ${token}` && token) {
      config.payteamAdminCredential = config.headers.Authorization;
    }
    return config;
  },
  (error) => { throw error; },
  { synchronous: true }
);

// Response Interceptor: Global 401 / 403 Error Handling & Session Expiry
api.interceptors.response.use(
  (response) => {
    if (hasChangedAdminCredential(response.config)) throw new axios.CanceledError("Admin session changed");
    return response;
  },
  (error) => {
    if (hasChangedAdminCredential(error.config)) return Promise.reject(new axios.CanceledError("Admin session changed"));
    const status = error.response?.status;
    const url = error.config?.url || "";
    const authorization = error.config?.headers?.get?.("Authorization") ?? error.config?.headers?.Authorization;
    const current = isCurrentRequestCredential(authorization, localStorage.getItem("accessToken"));

    const isPublicAuthRoute =
      url.includes("/auth/login") ||
      url.includes("/auth/register") ||
      url.includes("/auth/forgot-password") ||
      url.includes("/auth/reset-password");

    // Handle token expiry / invalid token on protected endpoints
    if (status === 401 && !isPublicAuthRoute && current) {
      localStorage.removeItem("accessToken");
      localStorage.removeItem("user");
      localStorage.removeItem("adminUser");

      // Redirect user to the corresponding login entry point
      if (typeof window !== "undefined") {
        const path = window.location.pathname;
        if (path.startsWith("/admin")) {
          window.location.href = "/login?session=expired";
        } else if (!path.includes("/login")) {
          window.location.href = "/login?session=expired";
        }
      }
    }

    if (status === 403) {
      console.warn("PayTeam API 403 Forbidden:", url);
      if (current && window.location.pathname.startsWith("/admin")) {
        window.dispatchEvent(new Event("payteam:admin-permission-check"));
      }
    }

    return Promise.reject(error);
  }
);

export default api;
