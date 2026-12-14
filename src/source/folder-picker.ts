// The browser's folder picker as an opener for the local folder document and the main page. It
// returns null where the browser has none (Firefox, Safari, insecure pages). It must be called
// straight from a click. A folder that opened is remembered on this origin (folder-memory.ts; the
// accepted same-origin risk is in docs/design/local-source.md).

import type { FolderMemory } from "./folder-memory";
import type { LocalFolderOpen } from "./local-folder-open";
import { LocalFolderSource, type LocalDirectoryHandle } from "./local-folder";

export function folderPicker(folders: FolderMemory): (() => Promise<LocalFolderOpen>) | null {
  const picker = (
    window as { showDirectoryPicker?: (options: { mode: "read" }) => Promise<LocalDirectoryHandle> }
  ).showDirectoryPicker;
  if (typeof picker !== "function") return null;
  return async () => {
    const handle = await picker.call(window, { mode: "read" });
    return {
      source: new LocalFolderSource(handle),
      name: handle.name,
      remember: () => folders.save(handle),
    };
  };
}
