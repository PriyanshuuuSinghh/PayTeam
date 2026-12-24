import api from "../../api/axios";

async function read(path, options) {
  const response = await api.get(`/auth/customer-settings/${path}`, options);
  if (response.data?.success !== true || !response.data?.data) {
    throw new Error("Invalid customer settings response");
  }
  return response.data.data;
}

export const loginHistory = (page, signal) => read("login-history", { params: { page }, signal });
export const currentSession = (signal) => read("current-session", { signal });
export const legalDocuments = (signal) => read("legal", { signal });
