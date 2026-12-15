import api from "../../../api/axios";

const root = "/admin/kyc";

export async function getKycReviewSummary(signal) {
  const { data } = await api.get(`${root}/review-summary`, { signal });
  const summary = data?.data;
  const counts = [
    summary?.awaitingReview,
    summary?.newSubmissions,
    summary?.inReview,
    summary?.reviewedToday?.total,
    summary?.reviewedToday?.approved,
    summary?.reviewedToday?.rejected,
  ];
  if (!counts.every((count) => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error("Invalid KYC review summary");
  }
  return summary;
}

export async function getKycQueueSummary(signal) {
  const { data } = await api.get(`${root}/queue-summary`, { signal });
  const summary = data?.data;
  if (!Number.isInteger(summary?.total) || !summary.distribution) {
    throw new Error("Invalid KYC queue summary");
  }
  return summary;
}

export async function listAdminKycApplications(params = {}, signal) {
  const { data } = await api.get(root, { params, signal });
  return data.data;
}

export async function getAdminKycDetails(caseId, signal) {
  const { data } = await api.get(`${root}/${caseId}`, { signal });
  return data.data;
}

export async function getAdminUserSelfie(userId, signal) {
  const { data } = await api.get(`${root}/users/${userId}/selfie`, { signal });
  return data.data;
}

export async function getAdminKycDocument(caseId, assetId, signal) {
  const { data } = await api.get(`${root}/${caseId}/documents/${assetId}`, {
    signal,
  });
  return data.data;
}

export async function approveAdminKyc(caseId) {
  const { data } = await api.patch(`${root}/${caseId}/approve`);
  return data.data;
}

export async function rejectAdminKyc(caseId, rejectionReason) {
  const { data } = await api.patch(`${root}/${caseId}/reject`, {
    rejectionReason,
  });
  return data.data;
}
