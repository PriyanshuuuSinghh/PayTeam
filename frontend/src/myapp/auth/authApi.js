import api from "../../api/axios";

/**
 * Shared Backend Authentication API Service
 * Exclusively uses real backend endpoints:
 * - POST /api/auth/login
 * - GET /api/auth/me
 * - POST /api/auth/forgot-password
 * - POST /api/auth/reset-password
 */

export const registerCustomer = async (details) => {
  const response = await api.post("/auth/register", details);
  return response.data;
};

export const getCurrentUser = async ({ restoreSession = false, signal } = {}) =>
  (await api.get("/auth/me", { payteamRestoreSession: restoreSession, signal })).data;

export const requestLoginOtp = async ({ identifier, password }) => {
  const { data: response } = await api.post("/auth/login", { identifier, password });
  const challenge = response?.data;
  if (
    !response?.success ||
    challenge?.otpRequired !== true ||
    !challenge.loginToken
  ) {
    throw new Error("Invalid login challenge");
  }
  return challenge;
};

export const verifyLoginOtp = async ({ loginToken, otp }) => {
  const response = await api.post("/auth/login/verify-otp", {
    loginToken,
    otp,
  });
  if (!response.data?.success)
    throw new Error(response.data?.message || "OTP verification failed");
};

export async function reportActivity(ageMs) {
  const response = await api.post("/auth/activity", { ageMs });
  return response.data.data.idleExpiresAt;
}

export const logoutBrowser = async () => {
  const response = await api.post("/auth/logout");
  if (response.status !== 204) throw new Error("Server did not confirm logout");
};

export const resendLoginOtp = async (loginToken) => {
  const response = await api.post("/auth/login/resend-otp", { loginToken });
  if (!response.data?.success || !response.data?.data?.loginToken)
    throw new Error(response.data?.message || "OTP resend failed");
  return response.data.data;
};

export const forgotPassword = async (identifier) => {
  const response = await api.post("/auth/forgot-password", {
    identifier,
  });

  return response.data;
};

export const resetPassword = async ({ token, otp, password }) => {
  const response = await api.post("/auth/reset-password", {
    token,
    otp,
    password,
  });

  return response.data;
};

export const changePassword = async ({
  currentPassword,
  newPassword,
  confirmPassword,
}) => {
  const response = await api.post("/auth/change-password", {
    currentPassword,
    newPassword,
    confirmPassword,
  });
  if (response.data?.success)
    window.dispatchEvent(new Event("payteam:session-invalidated"));
  return response.data;
};

export default {
  registerCustomer,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  requestLoginOtp,
  forgotPassword,
  resetPassword,
  changePassword,
};


// Admin self-service changes require a separate OTP challenge.
export async function requestAdminAccountOtp(purpose, payload) {
  const { data } = await api.post(`/auth/admin-account/${purpose}/request`, payload);
  return data.data;
}

export async function resendAdminAccountOtp(purpose, payload) {
  const { data } = await api.post(`/auth/admin-account/${purpose}/resend`, payload);
  return data.data;
}

export async function verifyAdminAccountOtp(purpose, payload) {
  const { data } = await api.post(`/auth/admin-account/${purpose}/verify`, payload);
  return data.data;
}
