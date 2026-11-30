export function isCurrentRequestCredential(authorization, currentToken) {
  return (authorization || "") === (currentToken ? `Bearer ${currentToken}` : "");
}

// This is a revalidation hint. The backend still verifies the token and role.
export function tokenExpiry(token) {
  try {
    const payload = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    const { exp } = JSON.parse(atob(payload));
    return Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}
