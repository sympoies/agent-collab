// The local folder document (local/index.html, docs/design/local-source.md): the folder screen
// (picker or file fallback, the remembered folder) and the viewer of an opened folder. Nothing here
// reads the network; the policy of this document blocks it (docs/design.md, section 6).

import { useEffect, useRef, useState } from "react";

import { LanguageSwitcher, useLocale } from "../i18n/LocaleProvider";
import type { MessageRef } from "../i18n/translate";
import type { PreferenceStorage } from "../identity/preferences";
import type { Loader } from "../loader/loader";
import type { TopicSession } from "../loader/topic-session";
import type { FolderMemory, RememberedFolder } from "../source/folder-memory";
import type { LocalFolderOpen, LocalFolderSelection } from "../source/local-folder-open";
import type { MessageSource } from "../source/types";
import { App, type SourceIndicator } from "./App";
import { say } from "./errorText";
import {
  FOLDER_LOAD_MS,
  forgetFolder,
  loadWithin,
  opensOnLoad,
  openRepository,
  pickFailure,
  readFailure,
  reopened,
} from "./local-folder-flow";
import { RememberedFolderSection } from "./remembered-folder";
import { SharedCard, SharedLink } from "./shared/components";
import { ThemeToggle } from "./ThemeProvider";

export interface LocalRootProps {
  /** Identity choices and the view kept for each folder, by its name. */
  readonly storage: PreferenceStorage;
  readonly folderMemory: FolderMemory;
  /** The browser's folder picker; null where the browser has none. Needs a user gesture. */
  readonly openLocalFolder: (() => Promise<LocalFolderOpen>) | null;
  /** Reads a folder chosen from a directory input or dropped on this page. */
  readonly openLocalFileList: (selection: LocalFolderSelection) => Promise<LocalFolderOpen>;
  /** The main page, which lists the other sources. */
  readonly sourcesUrl: string;
  readonly navigate: (url: string) => void;
}

interface ViewerScreen {
  readonly kind: "viewer";
  /** Distinct per opened folder, so opening another starts a fresh viewer. */
  readonly id: number;
  readonly loader: Loader;
  readonly session: TopicSession;
  readonly source: MessageSource;
  readonly name: string;
  readonly snapshot: boolean;
  readonly snapshotNotice: MessageRef | null;
}

type Screen = { readonly kind: "folder" } | ViewerScreen;

type OpenResult = "opened" | "failed" | "superseded";

const NO_NAMES: ReadonlySet<string> = new Set();

export function LocalRoot(props: LocalRootProps) {
  const { t } = useLocale();
  const { storage, folderMemory, openLocalFolder, openLocalFileList, sourcesUrl, navigate } = props;
  const [screen, setScreen] = useState<Screen>({ kind: "folder" });
  const [remembered, setRemembered] = useState<RememberedFolder | null>(null);
  const [opening, setOpening] = useState(false);
  /** Why a folder could not be opened; shown on the folder screen or as the viewer's notice. */
  const [message, setMessage] = useState<MessageRef | null>(null);
  /** Why Reopen failed; shown with the remembered folder. */
  const [reopenMessage, setReopenMessage] = useState<MessageRef | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Counts each open, so an older one that finishes late cannot replace a newer choice. */
  const navigation = useRef(0);
  const viewers = useRef(0);

  const goToSources = () => {
    navigate(sourcesUrl);
  };

  /** Opens a folder. The picker is called first, straight from the click, because it needs the gesture. */
  const openFolder = async (open: () => Promise<LocalFolderOpen>): Promise<OpenResult> => {
    const operation = ++navigation.current;
    let opened: LocalFolderOpen;
    try {
      opened = await open();
    } catch (error) {
      if (operation !== navigation.current) return "superseded";
      setMessage(pickFailure(error));
      return "failed";
    }
    let prepared: Awaited<ReturnType<typeof openRepository>>;
    try {
      prepared = await openRepository(opened.source);
    } catch (error) {
      if (operation !== navigation.current) return "superseded";
      setMessage(readFailure(error));
      return "failed";
    }
    if (operation !== navigation.current) return "superseded";
    setMessage(null);
    setReopenMessage(null);
    viewers.current += 1;
    const snapshot = opened.snapshot === true;
    setScreen({
      kind: "viewer",
      id: viewers.current,
      loader: prepared.loader,
      session: prepared.session,
      source: opened.source,
      name: opened.name,
      snapshot,
      snapshotNotice: snapshot
        ? {
            key:
              opened.source.participantsKnown === false
                ? "local.snapshotNoticeRosterUnknown"
                : "local.snapshotNotice",
          }
        : null,
    });
    // A folder that can be remembered becomes the one this page returns to on the next load.
    if (opened.remember !== undefined) {
      await opened.remember();
      await folderMemory.setActive(true, opened.name);
      setRemembered(await folderMemory.load());
    }
    return "opened";
  };

  // Once, on mount: the last folder viewed opens by itself when the browser still grants access.
  useEffect(() => {
    void (async () => {
      const found = await loadWithin(folderMemory, FOLDER_LOAD_MS);
      setRemembered(found);
      if (found === null || !(await opensOnLoad(found))) return;
      setOpening(true);
      const result = await openFolder(() => Promise.resolve(reopened(found)));
      setOpening(false);
      // A folder that was deleted or moved must not keep the reader from the folder screen on
      // every load; the message stays on screen.
      if (result === "failed") await folderMemory.setActive(false, found.name);
    })();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseFolder = (): void => {
    if (openLocalFolder !== null) void openFolder(openLocalFolder);
    else fileInput.current?.click();
  };

  const reopenRemembered = async (found: RememberedFolder): Promise<void> => {
    // The permission may need a prompt, which needs this click.
    let permission = await found.permission();
    if (permission !== "granted") permission = await found.request();
    if (permission !== "granted") {
      setReopenMessage({ key: "local.reopenDenied", params: { name: found.name } });
      return;
    }
    await openFolder(() => Promise.resolve(reopened(found)));
  };

  const forgetRemembered = async (found: RememberedFolder): Promise<void> => {
    await forgetFolder(folderMemory, storage, found.name);
    setRemembered(await folderMemory.load());
    setReopenMessage(null);
  };

  const folderInput = (
    <input
      key={fileInputKey}
      ref={fileInput}
      type="file"
      multiple
      hidden
      aria-label={t("welcome.openLocalFiles")}
      {...({ webkitdirectory: "" } as Record<string, string>)}
      onChange={(event) => {
        const files = event.currentTarget.files;
        if (files !== null && files.length > 0) {
          void openFolder(() => openLocalFileList({ kind: "files", files }));
          // Replace the native input after a selection so WebKit does not reuse stale
          // directory-picker state when the reader chooses another folder.
          setFileInputKey((key) => key + 1);
        }
        event.currentTarget.value = "";
      }}
    />
  );

  const back = (
    <SharedLink
      href={sourcesUrl}
      onClick={(event) => {
        event.preventDefault();
        goToSources();
      }}
    >
      {t("local.backToSources")}
    </SharedLink>
  );

  if (screen.kind === "viewer") {
    const indicator: SourceIndicator = {
      label: "bar.localFolder",
      ...(screen.snapshot ? { actionLabel: "bar.localFolderSnapshot" as const } : {}),
    };
    return (
      <>
        {folderInput}
        <App
          key={screen.id}
          loader={screen.loader}
          topicSource={screen.source}
          initialTopicSession={screen.session}
          title={{ key: "app.localTitle", params: { name: screen.name } }}
          selfNames={NO_NAMES}
          identity={{ storage, key: `local:${screen.name}` }}
          notice={message ?? screen.snapshotNotice}
          rememberView
          source={indicator}
          onPickLocalFolder={chooseFolder}
          onOpenSettings={goToSources}
        />
      </>
    );
  }

  return (
    <>
      {folderInput}
      <div
        className="app settings"
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          void openFolder(() =>
            openLocalFileList({ kind: "drop", dataTransfer: event.dataTransfer }),
          );
        }}
      >
        <header className="bar settings-bar">
          <h1>{t("sources.localTitle")}</h1>
          <div className="bar-actions">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </header>
        <p className="note">{back}</p>
        {opening && (
          <p className="hosted-opening" role="status" aria-busy="true">
            {t("opening.loading")}
          </p>
        )}
        <SharedCard className="source-card">
          <p className="note">{t("sources.localText")}</p>
          {openLocalFolder !== null ? (
            <button type="button" onClick={chooseFolder}>
              {t("welcome.openLocal")}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  fileInput.current?.click();
                }}
              >
                {t("welcome.openLocalFiles")}
              </button>
              <p className="local-unsupported note">{t("welcome.localUnsupported")}</p>
              <p className="note">{t("welcome.localDrop")}</p>
            </>
          )}
          {message !== null && (
            <p className="error" role="alert">
              {say(message, t)}
            </p>
          )}
          {remembered !== null && (
            <RememberedFolderSection
              folder={remembered}
              reopenMessage={reopenMessage}
              onReopen={() => {
                void reopenRemembered(remembered);
              }}
              onForget={() => {
                void forgetRemembered(remembered);
              }}
            />
          )}
        </SharedCard>
      </div>
    </>
  );
}
