import api from "../../api/axios";
import { useReadApi } from "../../hooks/useReadApi.js";

export async function getOwnProfileSelfie(signal) {
  const { data } = await api.get("/auth/customer-profile/selfie", { signal });
  return data.data;
}

// Scope temporary URLs to this session and keep them out of persisted auth state.
export function useOwnProfileSelfie(sessionTag, enabled = true) {
  return useReadApi({
    key: ["own-profile-selfie", sessionTag],
    enabled: Boolean(sessionTag) && enabled,
    load: ({ signal }) => getOwnProfileSelfie(signal),
    reuseInFlight: true,
  });
}
