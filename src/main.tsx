import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import type { Secret } from "./credentials/secret";
import { BrowserEncryptedStore, indexedDbRecords, MemoryStore } from "./credentials/store";
import { demoFiles } from "./demo/fixtures";
import type { ViewerSettings } from "./settings/model";
import { FixtureSource } from "./source/fixture";
import { folderMemory } from "./source/folder-memory";
import { folderPicker } from "./source/folder-picker";
import { safeBrowserStorage } from "./settings/browser-storage";
import { GitHubSource } from "./source/github";
import { CachedDemoSource } from "./source/cached-demo";
import { HostedSnapshotSource } from "./source/hosted-snapshot";
import { readHostedSnapshot } from "./settings/demo-snapshot";
import type { MessageSource } from "./source/types";
import { Root } from "./ui/Root";
import { LocaleProvider } from "./i18n/LocaleProvider";
import { ThemeProvider } from "./ui/ThemeProvider";
import "./ui/shared/tokens.css";
import "./ui/shared/components.css";
import "./ui/data-sources.css";
import "./ui/styles.css";

// Composition root: the only module that picks concrete providers and stores.

function createSource(settings: ViewerSettings, token: Secret): MessageSource {
  switch (settings.platform) {
    case "github": {
      const [owner = "", repo = ""] = settings.repository.split("/");
      return new GitHubSource({
        apiBase: settings.endpoint,
        owner,
        repo,
        branch: settings.branch === "" ? null : settings.branch,
        token,
      });
    }
    case "gitlab":
      throw new Error("GitLab support is not available yet.");
  }
}

function createLiveDemoSource(token: Secret | null): MessageSource {
  const source = new GitHubSource({
    apiBase: "https://api.github.com",
    owner: "sympoies",
    repo: "agent-collab-demo",
    branch: null,
    token,
  });
  let storage: Pick<Storage, "getItem" | "setItem"> | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Public demo blob caching is optional.
  }
  return new CachedDemoSource(source, storage);
}

// The folder a reader picks is remembered on this origin for the local folder document (folder-memory.ts).
const folders = folderMemory(indexedDbRecords("agent-collab-viewer-folder"));

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root element");
const storage = safeBrowserStorage();

// A deployment that serves a snapshot next to the app (docs/getting-started.md) opens it directly.
const hosted = (await readHostedSnapshot()) === null ? null : () => new HostedSnapshotSource();

createRoot(root).render(
  <StrictMode>
    <LocaleProvider storage={storage}>
      <ThemeProvider storage={storage}>
        <Root
          storage={storage}
          stores={{
            memory: new MemoryStore(),
            "browser-encrypted": new BrowserEncryptedStore(indexedDbRecords()),
          }}
          createSource={createSource}
          createDemoSource={() => new FixtureSource(demoFiles)}
          createLiveDemoSource={createLiveDemoSource}
          openLocalFolder={folderPicker(folders)}
          folderMemory={folders}
          forgetStored={() => {
            storage.forget();
          }}
          createHostedSource={hosted}
          navigate={(url) => {
            window.location.assign(url);
          }}
        />
      </ThemeProvider>
    </LocaleProvider>
  </StrictMode>,
);
