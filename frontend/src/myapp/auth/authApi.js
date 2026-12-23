import api from "../../api/axios";
import { createLocationContext } from "./captureAuthLocation.js";

const loginLocation = createLocationContext();
const registrationLocation = createLocationContext();

/**
 * Shared Backend Authentication API Service
 * Exclusively uses real backend endpoints:
 * - POST /api/auth/login
 * - GET /api/auth/me
 * - POST /api/auth/forgot-password
 * - POST /api/auth/reset-password
 */

function readRegistrationChallenge(response) {
  const challenge = response.data?.data;
  if (response.status !== 200 || response.data?.success !== true ||
      challenge?.otpRequired !== true ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge.registrationToken || "") ||
      !Number.isFinite(challenge.expiresIn) || challenge.expiresIn <= 0 ||
      !Number.isFinite(challenge.resendAfter) || challenge.resendAfter < 0) {
    throw new Error("Invalid registration challenge");
  }
  return challenge;
}

export const registerCustomer = async (details) => {
  const locationFields = await registrationLocation.capture();
  const challenge = readRegistrationChallenge(await api.post("/auth/register", {
    ...details, ...locationFields,
  }));
  registrationLocation.bind(challenge.registrationToken, locationFields);
  return challenge;
};

export const verifyRegistrationOtp = async ({ registrationToken, otp }) => {
  const response = await api.post("/auth/register/verify-otp", {
    registrationToken, otp, ...registrationLocation.read(registrationToken),
  });
  if (response.status !== 201 || response.data?.success !== true || !response.data?.data?.id) {
    throw new Error("Account creation was not confirmed");
  }
  registrationLocation.clear(registrationToken);
  return response.data.data;
};

export const resendRegistrationOtp = async (registrationToken) =>
  readRegistrationChallenge(await api.post("/auth/register/resend-otp", {
    registrationToken, ...registrationLocation.read(registrationToken),
  }));

export const getCurrentUser = async ({ restoreSession = false, signal } = {}) =>
  (await api.get("/auth/me", { payteamRestoreSession: restoreSession, signal })).data;

export const requestLoginOtp = async ({ identifier, password }) => {
  const locationFields = await loginLocation.capture();
  const { data: response } = await api.post("/auth/login", {
    identifier, password, ...locationFields,
  });
  const challenge = response?.data;
  if (
    !response?.success ||
    challenge?.otpRequired !== true ||
    !challenge.loginToken
  ) {
    throw new Error("Invalid login challenge");
  }
  loginLocation.bind(challenge.loginToken, locationFields);
  return challenge;
};

export const verifyLoginOtp = async ({ loginToken, otp }) => {
  const response = await api.post("/auth/login/verify-otp", {
    loginToken,
    otp,
    ...loginLocation.read(loginToken),
  });
  if (!response.data?.success)
    throw new Error(response.data?.message || "OTP verification failed");
  loginLocation.clear(loginToken);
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
  const response = await api.post("/auth/login/resend-otp", {
    loginToken, ...loginLocation.read(loginToken),
  });
  if (!response.data?.success || !response.data?.data?.loginToken)
    throw new Error(response.data?.message || "OTP resend failed");
  return response.data.data;
};

export const forgotPassword = async (identifier) => {
  const response = await api.post("/auth/forgot-password", {
    identifier,
  }, { timeout: 25000 });

  return response.data;
};

export const verifyRecoveryOtp = async ({ token, otp }) => {
  const response = await api.post("/auth/forgot-password/verify-otp", { token, otp });
  return response.data;
};

export const resetPassword = async ({ token, otp, password }) => {
  const response = await api.post("/auth/reset-password", {
    token,
    otp,
    password,
  });

  if (response.data?.success === true)
    window.dispatchEvent(new Event("payteam:session-invalidated"));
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
  verifyRegistrationOtp,
  resendRegistrationOtp,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  requestLoginOtp,
  forgotPassword,
  verifyRecoveryOtp,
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
