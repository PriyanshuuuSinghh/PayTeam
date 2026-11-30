export function schemeReadKey(path) {
  const schemeId = /^\/(\d+)(?:[/?]|$)/.exec(path || "")?.[1];
  return ["schemes", schemeId ?? "list", path];
}

export const isSchemeCustomerList = ([namespace, , path]) =>
  namespace === "schemes" && /^\/\d+\/customers(?:[/?]|$)/.test(path ?? "");

export const affectsSchemeCreation = ([namespace, scope, path]) =>
  namespace === "schemes" && scope === "list" && typeof path === "string" &&
  new URLSearchParams(path).get("status") !== "active";

export function affectsServiceAssignment(schemeId, [namespace, scope, path]) {
  if (namespace !== "schemes" || scope !== schemeId || typeof path !== "string") return false;
  const [route, search] = path.split("?");
  return /^\/(?:\d+)\/(?:services|versions|audit|service-options)$/.test(route) ||
    (/^\/\d+\/services\/[^/]+$/.test(route) && !new URLSearchParams(search).has("version"));
}

export function affectsSchemeRead(writePath, key) {
  const [namespace, scope, path] = key;
  const lifecycle = /\/(?:default|activate|deactivate)$/.test(writePath);
  if (namespace === "scheme-assignment-options" || namespace === "scheme-assignment-resolution") return lifecycle;
  if (namespace !== "schemes" || !path) return false;
  const [, schemeId] = schemeReadKey(writePath);
  if (!writePath) return scope === "list";
  if (writePath.endsWith("/default")) return scope === "list" || /^\/\d+$/.test(path) || path.includes("/services") || isSchemeCustomerList(key) || (scope === schemeId && path.includes("/audit"));
  if (/\/(?:activate|deactivate)$/.test(writePath)) return scope === "list" || scope === schemeId;
  if (scope !== schemeId) return false;
  // Draft writes affect versioned service reads and audit history, not the scheme directory.
  return /^\/\d+\/(?:services|versions|audit|service-options)(?:[/?]|$)/.test(path);
}
