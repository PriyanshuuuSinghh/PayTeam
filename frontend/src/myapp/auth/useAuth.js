import { useCallback, useSyncExternalStore } from "react";
import { getSessionRevision } from "../../api/sessionState.js";
import { isAdminRole, isNormalUserRole } from "../../constants/roles.js";
import {
  acceptLogin,
  getSessionSnapshot,
  logout,
  subscribeToSession,
  updateSessionUser,
  verifySession,
} from "./session.js";

export function useAuth() {
  const { user, status, session } = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
  );
  const sessionTag = session?.tag;
  const revision = getSessionRevision();

  const updateUser = useCallback(
    (fields) => updateSessionUser(fields, sessionTag, revision),
    [sessionTag, revision],
  );

  return {
    user,
    status,
    sessionTag,
    isLoading: status === "checking",
    isAuthenticated: status === "authenticated",
    isAdmin: isAdminRole(user),
    isNormalUser: isNormalUserRole(user),
    verifySession,
    acceptLogin,
    updateUser,
    logout,
    adminLogout: logout,
  };
}
