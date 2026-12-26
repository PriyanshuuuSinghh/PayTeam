import { sharedReadCache } from "./readCache.js";

// Only mounted readers are registered. No response data is stored here.
const groups = new Map();

export function subscribeAdminRead(group, refresh) {
  if (!group) return () => {};

  let readers = groups.get(group);
  if (!readers) {
    readers = new Set();
    groups.set(group, readers);
  }

  readers.add(refresh);
  return () => {
    readers.delete(refresh);
    if (!readers.size && groups.get(group) === readers) {
      groups.delete(group);
    }
  };
}

export function refreshAdminData(...affectedGroups) {
  sharedReadCache.invalidate();
  const readers = new Set();
  for (const group of affectedGroups) {
    for (const refresh of groups.get(group) ?? []) {
      readers.add(refresh);
    }
  }

  return Promise.all([...readers].map((refresh) => refresh()));
}
