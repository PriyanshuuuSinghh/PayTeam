import api from "../../api/axios";

export const getKycCapabilities = async (signal) => {
  const response = await api.get("/kyc/capabilities", { signal });
  return response.data;
};

// Status
export const getKycStatus = async (signal, { includeSubmission = false } = {}) => {
  const response = await api.get("/kyc/status", {
    signal,
    ...(includeSubmission ? { params: { includeSubmission: "true" } } : {}),
  });
  return response.data;
};

// Step 1: Basic Details
export const saveBasicDetails = async (data) => {
  const response = await api.put("/kyc/basic-details", data);
  return response.data;
};

export const requestBasicDetailsOtp = async () => {
  const response = await api.post("/kyc/basic-details/request-otp", {});
  return response.data;
};

export const verifyBasicDetailsOtp = async (otp) => {
  const response = await api.post("/kyc/basic-details/verify-otp", { otp });
  return response.data;
};

// Step 2 & 3: Aadhaar / PAN Verification
export const getVerifiedAadhaarDetails = async (signal) => {
  const response = await api.get("/kyc/aadhaar/details", { signal });
  return response.data;
};

export const initiateAadhaarVerification = async (consent = true, consentVersion) => {
  const response = await api.post("/kyc/digilocker/aadhaar/initiate", {
    consent,
  }, { headers: { "X-KYC-Consent-Version": consentVersion } });
  return response.data;
};

export const getAadhaarVerificationStatus = async (sessionId) => {
  const params = sessionId ? { sessionId } : {};
  const response = await api.get("/kyc/digilocker/aadhaar/status", { params });
  return response.data;
};

export const verifyPanDetails = async ({ panNumber, name, dob, consent = true, consentVersion }) => {
  const response = await api.post(
    "/kyc/pan/verify",
    { panNumber, name, dob, consent },
    { timeout: 180000, headers: { "X-KYC-Consent-Version": consentVersion } }
  );
  return response.data;
};

export const initiatePanVerification = async (consent = true) => {
  const response = await api.post(
    "/kyc/digilocker/pan/initiate",
    { consent },
    { timeout: 180000 }
  );
  return response.data;
};

// Step 4: Bank Details
export const verifyBankDetails = async (bankData, consentVersion) => {
  const response = await api.post("/kyc/bank-details/verify", bankData, {
    timeout: 35000, headers: { "X-KYC-Consent-Version": consentVersion },
  });
  return response.data;
};

export const confirmBankDetails = async (previewToken, consentVersion) => {
  const response = await api.post("/kyc/bank-details/confirm", { previewToken }, {
    headers: { "X-KYC-Consent-Version": consentVersion },
  });
  return response.data;
};

export const saveBankDetails = async (bankData, consentVersion) => {
  const response = await api.put("/kyc/bank-details", bankData, { headers: { "X-KYC-Consent-Version": consentVersion } });
  return response.data;
};

export const getBankDetails = async (signal) => {
  const response = await api.get("/kyc/bank-details", { signal });
  return response.data;
};

// Merchant rejected-KYC restart (authenticated account only).
export const restartRejectedKyc = async () => {
  const response = await api.post("/kyc/media/restart", {});
  return response.data;
};

// Step 5: Media Uploads

export const uploadKycMedia = async (file, assetType, consentVersion) => {
  const formData = new FormData();

  formData.append("file", file);
  formData.append("assetType", assetType);

  const response = await api.post("/kyc/media/upload", formData, {
    headers: {
      "Content-Type": "multipart/form-data",
      "X-KYC-Consent-Version": consentVersion,
    },
    timeout: 180000,
  });

  return response.data;
};


// Restore individually uploaded media after a reload (no asset URLs).
export const getMediaUploadStatus = async (signal) => {
  const response = await api.get("/kyc/media/status", { signal });
  return response.data;
};

// Step 6: Agreements
export const getAgreementDetails = async () => {
  const response = await api.get("/kyc/agreement");
  return response.data;
};

export const acceptAgreement = async ({
  accepted = true,
  agreementCode,
  agreementVersion,
} = {}) => {
  const response = await api.post("/kyc/agreement/accept", {
    accepted,
    ...(agreementCode ? { agreementCode } : {}),
    ...(agreementVersion ? { agreementVersion } : {}),
  });
  return response.data;
};

// Step 7: Final Submission
export const getSubmissionStatus = async (signal) => {
  const response = await api.get("/kyc/submission-status", { signal });
  return response.data;
};

export const submitKycApplication = async ({
  confirm = true,
  notes = "",
} = {}) => {
  const response = await api.post("/kyc/submit", { confirm, notes });
  return response.data;
};
