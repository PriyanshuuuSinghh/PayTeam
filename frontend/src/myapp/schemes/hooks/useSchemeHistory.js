import { getSchemeAudit, getSchemeVersions } from "../schemeApi.js";
import { SCHEME_PAGE_SIZE } from "../schemeConfig.js";
import { useSchemeRead } from "./useSchemeRead.js";

export function useSchemeVersions(schemeId, offset) {
  return useSchemeRead(["versions", schemeId, offset], (signal) =>
    getSchemeVersions(schemeId, { limit: SCHEME_PAGE_SIZE, offset }, signal),
  );
}

export function useSchemeAudit(schemeId, offset) {
  return useSchemeRead(["audit", schemeId, offset], (signal) =>
    getSchemeAudit(schemeId, { limit: SCHEME_PAGE_SIZE, offset }, signal),
  );
}
