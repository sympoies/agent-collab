// The viewer's browser storage, guarded: storage that is blocked or throws falls back to memory for
// the page session, and forgetting clears what the viewer keeps (settings/forget-stored.ts).

import { forgetStored, isForgettable } from "./forget-stored";

export function safeBrowserStorage(): Pick<Storage, "getItem" | "setItem"> & { forget(): void } {
  const fallback = new Map<string, string>();
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Storage can be unavailable in sandboxed or privacy-restricted contexts.
  }

  return {
    /** Forgets the viewer's keys in the browser's storage and in the in-memory fallback. */
    forget() {
      for (const key of [...fallback.keys()]) if (isForgettable(key)) fallback.delete(key);
      if (storage !== null) forgetStored(storage);
    },
    getItem(key) {
      if (fallback.has(key)) return fallback.get(key) ?? null;
      if (storage !== null) {
        try {
          return storage.getItem(key);
        } catch {
          return fallback.get(key) ?? null;
        }
      }
      return fallback.get(key) ?? null;
    },
    setItem(key, value) {
      if (storage !== null) {
        try {
          storage.setItem(key, value);
          fallback.delete(key);
          return;
        } catch {
          // Keep this key usable in memory without disabling other settings.
        }
      }
      fallback.set(key, value);
    },
  };
}
