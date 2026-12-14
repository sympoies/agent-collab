import { hasDemoQuery } from "./demo-query";
// Switches between the settings screen and the viewer. Secrets go straight from
// the credential store into the message source; they are never kept in React state.

import { useEffect, useRef, useState } from "react";

import type { Secret } from "../credentials/secret";
import { Loader } from "../loader/loader";
import { TopicSession } from "../loader/topic-session";
import {
  DEFAULT_DRAFT,
  draftFromSettings,
  loadSettings,
  type CredentialStorage,
  type DraftErrors,
  type SettingsDraft,
  type ViewerSettings,
} from "../settings/model";
import {
  apply,
  removeCredentials,
  restore,
  storedEndpoints,
  type OpenSettings,
  type SettingsDeps,
} from "../settings/session";
import {
  checkLive,
  LIVE_DEMO_POLL_INTERVAL_MS,
  LiveCheckGate,
  openLiveDemo,
  type StaticDemoView,
} from "../settings/live-demo";
import { DEMO_REPOSITORY } from "../settings/live-demo";
import { repositoryWebUrl } from "../settings/repository-web-url";
import { demoFiles } from "../demo/fixtures";
import type { MessageRef } from "../i18n/translate";
import type { MessageSource } from "../source/types";
import { LanguageSwitcher, useLocale } from "../i18n/LocaleProvider";
import { errorText, say } from "./errorText";
import { App, type AppProps, type SourceIndicator } from "./App";
import {
  readPreferences,
  withDefaultDisplayNames,
  writePreferences,
} from "../identity/preferences";
import type { FolderMemory, RememberedFolder } from "../source/folder-memory";
import type { LocalFolderOpen } from "../source/local-folder-open";
import { localDocumentUrl } from "../local-document";
import {
  FOLDER_LOAD_MS,
  forgetFolder,
  loadWithin,
  openRepository,
  pickFailure,
} from "./local-folder-flow";
import { RememberedFolderSection } from "./remembered-folder";
import { readLastSource, writeLastSource } from "../settings/last-source";
import { DataSources, ForgetSection } from "./DataSources";
import { SettingsView } from "./SettingsView";
import { ThemeToggle } from "./ThemeProvider";

export interface RootProps extends SettingsDeps {
  readonly createSource: (settings: ViewerSettings, token: Secret) => MessageSource;
  readonly createDemoSource: () => MessageSource;
  /** The live demo source; the token, when there is one, is only sent to the API host. */
  readonly createLiveDemoSource: (token: Secret | null) => MessageSource;
  /** Opens the browser's folder picker; null when the browser has none. Needs a user gesture. */
  readonly openLocalFolder: (() => Promise<LocalFolderOpen>) | null;
  /** Moves the reader to another document of this viewer; the default leaves the page. */
  readonly navigate?: (url: string) => void;
  /** Removes what the viewer keeps in browser storage (Settings: "Forget what this browser remembers"). */
  readonly forgetStored?: () => void;
  /** The folder this browser remembers between visits; absent when it remembers none. */
  readonly folderMemory?: FolderMemory;
  /** Reads the snapshot this deployment serves next to the app; null when it serves none. */
  readonly createHostedSource?: (() => MessageSource) | null;
}

interface ViewerScreen {
  readonly kind: "viewer";
  /** Distinct per opened viewer, so reopening the same repository starts fresh. */
  readonly id: number;
  readonly loader: Loader;
  readonly title: AppProps["title"];
  readonly selfNames: ReadonlySet<string>;
  /** Setup-provided display names stay available if browser identity storage is blocked. */
  readonly initialDisplayNames: Readonly<Record<string, string>>;
  readonly identity: AppProps["identity"];
  readonly notice: string | MessageRef | null;
  readonly pollIntervalMs: number | undefined;
  /** The static demo copy on screen, or null for every other viewer, live demo included. */
  readonly liveDemo: StaticDemoView | null;
  /** Names the source when it is not a repository, such as a local folder. */
  readonly source: SourceIndicator | null;
  /** The public demo, in any copy; its rate limit notices offer a token. */
  readonly demo: boolean;
  /** The API limit is why a static demo copy stays on screen. */
  readonly limitHit: boolean;
  /** The viewer reads with a token. */
  readonly signedIn: boolean;
  /** The open view and topic are kept across a reload (hosted snapshot and local folder). */
  readonly rememberView: boolean;
  /** A GitHub repository from the reader's settings, which a reload reopens. */
  readonly github: boolean;
  /** The browser page for a GitHub repository; null for every other source. */
  readonly repositoryUrl: string | null;
  /** The source to check for the topic layout first; null for the demos, which are flat. */
  readonly topicSource: MessageSource | null;
  /** A topic session already opened on `topicSource`, when the root checked the layout. */
  readonly initialTopicSession: TopicSession | null;
}

/** The demos neither read nor write browser storage, so identity choices last for the view. */
const MEMORY_ONLY = { storage: null, key: "demo" } as const;

/**
 * The hosted snapshot is a real repository's data, so the reader's choices are kept for this
 * deployment (origin and base path, which tell two deployments on one origin apart), like those
 * of a GitHub repository; the demos keep nothing.
 */
const hostedIdentityKey = () => `hosted:${window.location.origin}${import.meta.env.BASE_URL}`;

type Screen =
  | { readonly kind: "welcome" }
  | {
      readonly kind: "settings";
      readonly draft: SettingsDraft;
      readonly storedEndpoints: Readonly<Record<CredentialStorage, string | null>>;
      /** The viewer to return to on cancel. */
      readonly back: ViewerScreen | null;
      /** Scroll to the token section and focus its field. */
      readonly focusToken: boolean;
      /** Why the saved repository could not be reopened. */
      readonly message: string | MessageRef | null;
      /** Existing connections expose settings that are not needed during first-run setup. */
      readonly showAdvanced: boolean;
    }
  | ViewerScreen;

export function Root(props: RootProps) {
  const { t, formatDateTime } = useLocale();
  const { createSource, createDemoSource, createLiveDemoSource, openLocalFolder } = props;
  const navigate =
    props.navigate ??
    ((url: string) => {
      window.location.assign(url);
    });
  const createHostedSource = props.createHostedSource ?? null;
  const folderMemory = props.folderMemory ?? null;
  const [remembered, setRemembered] = useState<RememberedFolder | null>(null);
  /** Remounts the GitHub form, so what was forgotten does not stay in its fields. */
  const [formKey, setFormKey] = useState(0);
  const [screen, setScreen] = useState<Screen>({ kind: "welcome" });
  const [openingHosted, setOpeningHosted] = useState(false);
  const hostedOpeningCount = useRef(0);
  const viewers = useRef(0);
  const navigation = useRef(0);
  // Page-session state of the public demo: API requests are spaced across every
  // open and check, and a live copy once read replaces the static copies for good.
  const [liveGate] = useState(() => new LiveCheckGate());
  const liveLoader = useRef<Loader | null>(null);
  /** Whether the cached live copy was read with a token. */
  const liveSignedIn = useRef(false);
  /** Why a folder could not be opened, shown on the welcome screen. */
  const [localMessage, setLocalMessage] = useState<MessageRef | null>(null);
  /** Why Reopen failed; shown with the remembered folder, apart from the other folder messages. */
  const [reopenMessage, setReopenMessage] = useState<MessageRef | null>(null);

  const viewer = (
    loader: Loader,
    title: AppProps["title"],
    selfNames: readonly string[],
    identity: ViewerScreen["identity"],
    notice: string | MessageRef | null = null,
    pollIntervalMs?: number,
    liveDemo: StaticDemoView | null = null,
    source: SourceIndicator | null = null,
    extras: Partial<
      Pick<
        ViewerScreen,
        | "demo"
        | "limitHit"
        | "signedIn"
        | "rememberView"
        | "github"
        | "repositoryUrl"
        | "topicSource"
        | "initialTopicSession"
        | "initialDisplayNames"
      >
    > = {},
  ): ViewerScreen => {
    viewers.current += 1;
    return {
      kind: "viewer",
      id: viewers.current,
      loader,
      title,
      selfNames: new Set(selfNames),
      initialDisplayNames: extras.initialDisplayNames ?? {},
      identity,
      notice,
      pollIntervalMs,
      liveDemo,
      source,
      demo: extras.demo ?? false,
      limitHit: extras.limitHit ?? false,
      signedIn: extras.signedIn ?? false,
      rememberView: extras.rememberView ?? false,
      github: extras.github ?? false,
      repositoryUrl: extras.repositoryUrl ?? null,
      topicSource: extras.topicSource ?? null,
      initialTopicSession: extras.initialTopicSession ?? null,
    };
  };

  const open = (
    { settings, token, setupDisplayNames }: OpenSettings,
    notice: string | MessageRef | null = null,
    prepared?: {
      readonly source: MessageSource;
      readonly loader: Loader;
      readonly session: TopicSession;
    },
  ) => {
    const source = prepared?.source ?? createSource(settings, token);
    return viewer(
      prepared?.loader ?? new Loader(source),
      settings.repository,
      settings.selfNames,
      {
        storage: props.storage,
        key: `${settings.platform}:${settings.endpoint}/${settings.repository}`,
      },
      notice,
      undefined,
      null,
      null,
      {
        signedIn: true,
        initialDisplayNames: setupDisplayNames ?? {},
        github: true,
        repositoryUrl: repositoryWebUrl(settings.platform, settings.endpoint, settings.repository),
        topicSource: source,
        ...(prepared === undefined ? {} : { initialTopicSession: prepared.session }),
      },
    );
  };

  /**
   * The token the user saved this page session for the public API, kept in memory only so the demo
   * can use it for its live copy. Reloading forgets it; nothing here reads a credential store, so
   * a slow or locked store never delays the demo.
   */
  const sessionToken = useRef<Secret | null>(null);
  /** Counts changes of the demo token, so a request that started under another token is dropped. */
  const tokenGeneration = useRef(0);
  /**
   * Sets the demo token (null for none). Whenever it changes, including to null, the cached live
   * copy goes with it: that copy was read with the old token and must not outlive it.
   */
  const changeToken = (next: Secret | null) => {
    const current = sessionToken.current;
    if (
      current === next ||
      (current !== null && next !== null && current.reveal() === next.reveal())
    ) {
      return;
    }
    sessionToken.current = next;
    tokenGeneration.current += 1;
    liveLoader.current = null;
    liveSignedIn.current = false;
    if (next !== null) liveGate.reset();
  };
  const rememberToken = ({ settings, token }: OpenSettings) => {
    changeToken(
      settings.credentialStorage === "memory" && settings.endpoint === DEFAULT_DRAFT.endpoint
        ? token
        : null,
    );
  };
  const demoToken = () => sessionToken.current;

  const showSettings = async (
    back: ViewerScreen | null,
    options: {
      readonly focusToken?: boolean;
      readonly demo?: boolean;
      readonly message?: string | MessageRef;
    } = {},
  ) => {
    const operation = ++navigation.current;
    const settings = loadSettings(props.storage);
    let draft = settings === null ? DEFAULT_DRAFT : draftFromSettings(settings);
    // From the demo, the token is for the demo repository unless a repository is already set up.
    if (options.demo === true && draft.repository === "") {
      draft = { ...draft, repository: DEMO_REPOSITORY };
    }
    const stored = await storedEndpoints(props);
    if (operation !== navigation.current) return;
    setScreen({
      kind: "settings",
      draft,
      storedEndpoints: stored,
      back,
      focusToken: options.focusToken === true,
      message: options.message ?? null,
      showAdvanced: settings !== null || back?.github === true,
    });
  };

  const openSavedRepository = async () => {
    const operation = ++navigation.current;
    try {
      const opened = await restore(props);
      if (operation !== navigation.current) return;
      if (opened === null) await showSettings(null);
      else {
        rememberToken(opened);
        setScreen(open(opened));
      }
    } catch {
      if (operation !== navigation.current) return;
      await showSettings(null);
    }
  };

  const liveViewer = (
    loader: Loader,
    notice: string | MessageRef,
    signedIn = false,
  ): ViewerScreen =>
    viewer(
      loader,
      { key: "app.liveDemoTitle" },
      [],
      MEMORY_ONLY,
      notice,
      LIVE_DEMO_POLL_INTERVAL_MS,
      null,
      null,
      { demo: true, signedIn },
    );

  const showLiveDemo = async (offline = false): Promise<void> => {
    const operation = ++navigation.current;
    if (liveLoader.current !== null) {
      setScreen(liveViewer(liveLoader.current, { key: "live.showingLive" }, liveSignedIn.current));
      return;
    }
    const token = demoToken();
    const generation = tokenGeneration.current;
    const result = await openLiveDemo(
      () => createLiveDemoSource(token),
      demoFiles,
      liveGate,
      {
        t,
        formatDateTime,
      },
      undefined,
      !offline,
    );
    // The token may have been removed or replaced while this ran; its result is then dropped, and
    // so is the block it recorded: that limit belonged to another identity's budget.
    if (generation !== tokenGeneration.current) {
      liveGate.reset();
      return;
    }
    if (result.view.kind === "live") {
      liveLoader.current = result.loader;
      liveSignedIn.current = token !== null;
    }
    if (operation !== navigation.current) return;
    setScreen(
      result.view.kind === "live"
        ? liveViewer(result.loader, result.banner, token !== null)
        : viewer(
            result.loader,
            { key: "app.liveDemoTitle" },
            [],
            MEMORY_ONLY,
            result.banner,
            LIVE_DEMO_POLL_INTERVAL_MS,
            result.view,
            { label: "bar.hostedSnapshot" },
            { demo: true, limitHit: result.rateLimited },
          ),
    );
  };

  const checkLiveNow = async (current: ViewerScreen): Promise<void> => {
    if (current.liveDemo === null) return;
    const token = demoToken();
    const generation = tokenGeneration.current;
    const result = await checkLive(() => createLiveDemoSource(token), current.liveDemo, liveGate, {
      t,
      formatDateTime,
    });
    if (generation !== tokenGeneration.current) {
      liveGate.reset();
      return;
    }
    if (result.loader !== null) {
      liveLoader.current = result.loader;
      liveSignedIn.current = token !== null;
    }
    const next =
      result.loader === null
        ? { ...current, notice: result.notice, limitHit: result.rateLimited }
        : liveViewer(result.loader, result.notice, token !== null);
    // Leave a viewer the user has since navigated away from alone.
    setScreen((previous) =>
      previous.kind === "viewer" && previous.id === current.id ? next : previous,
    );
  };

  const forgetToken = () => {
    changeToken(null);
  };

  /** Forgets the token everywhere and returns to the welcome screen, anonymous again. */
  const removeToken = async (current: ViewerScreen): Promise<void> => {
    const operation = ++navigation.current;
    try {
      await removeCredentials(props);
    } catch {
      setScreen((previous) =>
        previous.kind === "viewer" && previous.id === current.id
          ? { ...previous, notice: { key: "settings.removeFailed" } }
          : previous,
      );
      return;
    }
    forgetToken();
    // The token is gone: a reload must not try to reopen the repository it opened.
    writeLastSource(props.storage, "other");
    if (operation === navigation.current) setScreen({ kind: "welcome" });
  };

  /** Moves the reader to the local folder document, which opens the folder this browser remembers. */
  const goToLocalDocument = (): void => {
    navigate(localDocumentUrl(import.meta.env.BASE_URL));
  };

  /**
   * Picks a local folder, remembers it and moves to the local folder document, which opens it.
   * The picker is called first, straight from the click, because it needs the user gesture. Where
   * the browser has no picker, the document itself offers a choice of files.
   */
  const chooseLocalFolder = async (): Promise<void> => {
    if (openLocalFolder === null) {
      goToLocalDocument();
      return;
    }
    const operation = ++navigation.current;
    let opened: LocalFolderOpen;
    try {
      opened = await openLocalFolder();
    } catch (error) {
      if (operation === navigation.current) setLocalMessage(pickFailure(error));
      return;
    }
    if (operation !== navigation.current) return;
    setLocalMessage(null);
    setReopenMessage(null);
    // The handle is stored before the page moves on, so the document can open it.
    await opened.remember?.();
    goToLocalDocument();
  };

  /** Opens the snapshot this deployment serves; the welcome screen shows why when it fails. */
  const showHosted = async (): Promise<void> => {
    if (createHostedSource === null) return;
    const operation = ++navigation.current;
    hostedOpeningCount.current += 1;
    setOpeningHosted(true);
    const source = createHostedSource();
    try {
      const { loader, session } = await openRepository(source);
      if (operation !== navigation.current) return;
      setLocalMessage(null);
      setScreen(
        viewer(
          loader,
          { key: "app.hostedTitle" },
          [],
          { storage: props.storage, key: hostedIdentityKey() },
          null,
          undefined,
          null,
          {
            label: "bar.hostedSnapshot",
            pointInTime: {
              generatedAt: () => source.snapshotTime?.() ?? null,
              checkedAt: () => source.checkedAt?.() ?? null,
            },
          },
          { topicSource: source, initialTopicSession: session, rememberView: true },
        ),
      );
    } catch {
      if (operation === navigation.current) setLocalMessage({ key: "hosted.unreadable" });
    } finally {
      hostedOpeningCount.current = Math.max(0, hostedOpeningCount.current - 1);
      setOpeningHosted(hostedOpeningCount.current > 0);
    }
  };

  /**
   * After a reload: the saved repository, read before the viewer is shown so a bad token or a
   * missing repository lands on Settings with the usual error instead of a blank screen.
   */
  const reopenGithub = async (): Promise<void> => {
    const operation = ++navigation.current;
    const refuse = async (message: string | MessageRef) => {
      if (operation !== navigation.current) return;
      await showSettings(null, { message });
    };
    try {
      const opened = await restore(props);
      if (opened === null) {
        await refuse({ key: "settings.reopenMissing" });
        return;
      }
      const source = createSource(opened.settings, opened.token);
      const { loader, session } = await openRepository(source);
      if (operation !== navigation.current) return;
      rememberToken(opened);
      setScreen(open(opened, null, { source, loader, session }));
    } catch (error) {
      await refuse(errorText(error, t, formatDateTime));
    }
  };

  // A deployment that serves a snapshot goes straight to it; the welcome screen stays reachable
  // through its button when the snapshot cannot be read.
  useEffect(() => {
    void (async () => {
      if (hasDemoQuery(window.location.search)) {
        try {
          await showLiveDemo(true);
        } catch {
          setLocalMessage({ key: "error.unexpected" });
        }
        return;
      }
      const found = folderMemory === null ? null : await loadWithin(folderMemory, FOLDER_LOAD_MS);
      setRemembered(found);
      // The reader last had a GitHub repository open: reopen it with the token saved for it.
      if (readLastSource(props.storage) === "github") {
        await reopenGithub();
        return;
      }
      await showHosted();
    })();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mark what the reader is looking at, for the next reload. The demos write nothing.
  useEffect(() => {
    if (screen.kind === "viewer" && (screen.github || screen.rememberView)) {
      writeLastSource(props.storage, screen.github ? "github" : "other");
    }
    // The storage prop is fixed for the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // A viewer of another source is now the last one shown, so the local folder document does not
  // open the remembered folder by itself. The demos keep nothing.
  useEffect(() => {
    if (folderMemory !== null && screen.kind === "viewer" && !screen.demo)
      void folderMemory.setActive(false, null);
  }, [folderMemory, screen]);

  /** The click on Reopen: the permission may need a prompt, which needs this gesture. */
  const reopenRemembered = async (found: RememberedFolder): Promise<void> => {
    let permission = await found.permission();
    if (permission !== "granted") permission = await found.request();
    if (permission !== "granted") {
      setReopenMessage({ key: "local.reopenDenied", params: { name: found.name } });
      return;
    }
    await folderMemory?.setActive(true, found.name);
    goToLocalDocument();
  };

  const openOfflineDemo = () => {
    setScreen(
      viewer(
        new Loader(createDemoSource()),
        { key: "app.demoTitle" },
        ["alice-agent"],
        MEMORY_ONLY,
      ),
    );
  };

  /** Forgets the saved repository and token, the remembered folder and every stored choice. */
  const forgetEverything = async (): Promise<void> => {
    const operation = ++navigation.current;
    let failed = false;
    try {
      await removeCredentials(props);
    } catch {
      failed = true;
    }
    forgetToken();
    // The record that is stored now, which another tab may have replaced since this page loaded.
    const stored = (await folderMemory?.load()) ?? null;
    if (stored !== null && !(await folderMemory?.forget(stored.name))) failed = true;
    props.forgetStored?.();
    setRemembered(null);
    setReopenMessage(null);
    setLocalMessage(null);
    // Nothing is left to go back to: the open session read with what was just forgotten.
    if (operation === navigation.current) {
      setFormKey((count) => count + 1);
      await showSettings(null);
    }
    if (failed) throw new Error("Something remembered could not be removed.");
  };

  /** Forgets the folder handle and, with it, the choices made in that folder. */
  const forgetRemembered = async (found: RememberedFolder): Promise<void> => {
    if (folderMemory !== null) await forgetFolder(folderMemory, props.storage, found.name);
    setRemembered((await folderMemory?.load()) ?? null);
    setReopenMessage(null);
  };

  const rememberedFolder = remembered !== null && (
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
  );

  const save = async (draft: SettingsDraft): Promise<DraftErrors | null> => {
    const operation = ++navigation.current;
    const result = await apply(props, draft);
    if (operation !== navigation.current) return null;
    if (!result.ok) return result.errors;
    rememberToken(result.open);
    const setupDisplayNames = result.open.setupDisplayNames ?? {};
    if (Object.keys(setupDisplayNames).length > 0) {
      const identityKey = `${result.open.settings.platform}:${result.open.settings.endpoint}/${result.open.settings.repository}`;
      const preferences = readPreferences(props.storage, identityKey);
      writePreferences(
        props.storage,
        identityKey,
        withDefaultDisplayNames(preferences, setupDisplayNames),
      );
    }
    setScreen(open(result.open, result.warning === null ? null : { key: result.warning }));
    return null;
  };

  const returnFromSettings = (back: ViewerScreen | null): void => {
    navigation.current += 1;
    if (back !== null) {
      setScreen(
        back.liveDemo !== null && liveLoader.current !== null
          ? liveViewer(liveLoader.current, { key: "live.showingLive" }, liveSignedIn.current)
          : back,
      );
    } else if (createHostedSource !== null) {
      void showHosted();
    } else {
      setLocalMessage(null);
      setScreen({ kind: "welcome" });
    }
  };

  switch (screen.kind) {
    case "welcome":
      return (
        <>
          <div className="app settings">
            <header className="bar settings-bar">
              <h1>{t("app.title")}</h1>
              <div className="bar-actions">
                <LanguageSwitcher />
                <ThemeToggle />
              </div>
            </header>
            {createHostedSource !== null && (
              <>
                <h2>{t("welcome.hostedHeading")}</h2>
                <button
                  type="button"
                  onClick={() => {
                    void showHosted();
                  }}
                >
                  {t("welcome.openHosted")}
                </button>
              </>
            )}
            {openingHosted && (
              <p className="hosted-opening" role="status" aria-busy="true">
                {t("opening.loading")}
              </p>
            )}
            <h2>{t("welcome.demoHeading")}</h2>
            <button
              type="button"
              onClick={() => {
                void showLiveDemo();
              }}
            >
              {t("welcome.openLiveDemo")}
            </button>
            <p className="note">{t("welcome.limits")}</p>
            <button
              type="button"
              onClick={() => {
                void chooseLocalFolder();
              }}
            >
              {t("welcome.openLocal")}
            </button>
            {openLocalFolder === null && (
              <p className="local-unsupported note">{t("welcome.localUnsupported")}</p>
            )}
            {rememberedFolder}
            {localMessage !== null && (
              <p className="error" role="alert">
                {say(localMessage, t)}
              </p>
            )}
            <h2>{t("welcome.connectHeading")}</h2>
            <button type="button" onClick={() => void openSavedRepository()}>
              {t("welcome.openSaved")}
            </button>
            <button
              type="button"
              onClick={() => {
                void showSettings(null);
              }}
            >
              {t("welcome.openAnother")}
            </button>
          </div>
        </>
      );
    case "settings": {
      const back = screen.back;
      return (
        <div className="app">
          <header className="bar settings-bar">
            <div className="settings-bar-title">
              <button
                type="button"
                onClick={() => {
                  returnFromSettings(back);
                }}
              >
                {t("settings.back")}
              </button>
              <h1>{t("app.settingsTitle")}</h1>
            </div>
            <div className="bar-actions">
              <LanguageSwitcher />
              <ThemeToggle />
            </div>
          </header>
          {openingHosted && (
            <p className="hosted-opening" role="status" aria-busy="true">
              {t("opening.loading")}
            </p>
          )}
          <h2 className="settings-title">{t("settings.title")}</h2>
          {screen.message !== null && (
            <p className="error" role="alert">
              {say(screen.message, t)}
            </p>
          )}
          <DataSources
            hosted={createHostedSource === null ? null : () => void showHosted()}
            local={{
              pickFolder: () => {
                void chooseLocalFolder();
              },
              unsupported: openLocalFolder === null,
              message: localMessage,
              remembered: rememberedFolder,
            }}
            onLiveDemo={() => {
              void showLiveDemo();
            }}
            onOfflineDemo={openOfflineDemo}
          />
          <SettingsView
            key={formKey}
            initial={screen.draft}
            storedEndpoints={screen.storedEndpoints}
            onSave={save}
            onRemoveCredentials={async () => {
              const operation = ++navigation.current;
              await removeCredentials(props);
              forgetToken();
              writeLastSource(props.storage, "other");
              if (operation !== navigation.current) return;
              await showSettings(null);
            }}
            onCancel={
              back === null
                ? null
                : () => {
                    returnFromSettings(back);
                  }
            }
            showAdvanced={screen.showAdvanced}
            focusToken={screen.focusToken}
          />
          <ForgetSection onForget={forgetEverything} />
        </div>
      );
    }
    case "viewer":
      return (
        <>
          <App
            key={screen.id}
            loader={screen.loader}
            {...(screen.topicSource === null ? {} : { topicSource: screen.topicSource })}
            {...(screen.initialTopicSession === null
              ? {}
              : { initialTopicSession: screen.initialTopicSession })}
            title={screen.title}
            {...(screen.repositoryUrl === null ? {} : { titleLink: screen.repositoryUrl })}
            selfNames={screen.selfNames}
            initialDisplayNames={screen.initialDisplayNames}
            identity={screen.identity}
            rememberView={screen.rememberView}
            notice={screen.notice}
            {...(screen.pollIntervalMs === undefined
              ? {}
              : { pollIntervalMs: screen.pollIntervalMs })}
            onOpenSettings={() => {
              void showSettings(screen);
            }}
            {...(screen.source === null ? {} : { source: screen.source })}
            onPickLocalFolder={() => {
              void chooseLocalFolder();
            }}
            {...(screen.liveDemo === null ? {} : { onCheckLiveNow: () => checkLiveNow(screen) })}
            {...(screen.demo && !screen.signedIn
              ? {
                  onUseToken: () => {
                    void showSettings(screen, { focusToken: true, demo: true });
                  },
                }
              : {})}
            limitHit={screen.limitHit}
            {...(screen.signedIn
              ? {
                  signedIn: {
                    onRemove: () => {
                      void removeToken(screen);
                    },
                  },
                }
              : {})}
          />
        </>
      );
  }
}
