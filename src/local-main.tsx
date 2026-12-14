import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { indexedDbRecords } from "./credentials/store";
import { safeBrowserStorage } from "./settings/browser-storage";
import { folderMemory } from "./source/folder-memory";
import { folderPicker } from "./source/folder-picker";
import { FileListFolderSource, filesFromFolderDrop } from "./source/file-list-folder";
import type { LocalFolderOpen, LocalFolderSelection } from "./source/local-folder-open";
import { LocaleProvider } from "./i18n/LocaleProvider";
import { LocalRoot } from "./ui/LocalRoot";
import { ThemeProvider } from "./ui/ThemeProvider";
import "./ui/shared/tokens.css";
import "./ui/shared/components.css";
import "./ui/data-sources.css";
import "./ui/styles.css";

// Composition root of the local folder document (local/index.html). It names no network source:
// the document's policy blocks every connection, so it reads folders and nothing else.

function fileListFolder(selection: LocalFolderSelection): Promise<LocalFolderOpen> {
  const open = (selected: readonly File[] | FileList) => {
    const name = selected[0]?.webkitRelativePath.split("/")[0] ?? "";
    return { source: new FileListFolderSource(selected), name, snapshot: true as const };
  };
  return selection.kind === "files"
    ? Promise.resolve(open(selection.files))
    : filesFromFolderDrop(selection.dataTransfer).then(open);
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root element");
const storage = safeBrowserStorage();
const folders = folderMemory(indexedDbRecords("agent-collab-viewer-folder"));

createRoot(root).render(
  <StrictMode>
    <LocaleProvider storage={storage}>
      <ThemeProvider storage={storage}>
        <LocalRoot
          storage={storage}
          folderMemory={folders}
          openLocalFolder={folderPicker(folders)}
          openLocalFileList={fileListFolder}
          sourcesUrl={import.meta.env.BASE_URL}
          navigate={(url) => {
            window.location.assign(url);
          }}
        />
      </ThemeProvider>
    </LocaleProvider>
  </StrictMode>,
);
