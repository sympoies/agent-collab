import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Loader } from "../loader/loader";
import { Poller } from "../loader/poller";
import { sameTopics, sortTopicSummaries } from "../loader/topic-activity";
import { TopicSession } from "../loader/topic-session";
import { loadAttention, type Attention } from "../loader/attention";
import {
  DEFAULT_QUESTIONS,
  readViewState,
  writeViewState,
  type QuestionsViewState,
  type ViewName,
} from "../identity/view-state";
import {
  applyFilter,
  filterIsCurrent,
  questionTree,
  type QuestionFilter,
} from "../message/question-filter";
import {
  colorOrder,
  EMPTY_PREFERENCES,
  readPreferences,
  resetProfile,
  resolveViewer,
  withColor,
  withDefaultDisplayNames,
  withDisplayName,
  withViewingAs,
  writePreferences,
  type IdentityPreferences,
  type PreferenceStorage,
} from "../identity/preferences";
import { deriveQuestionStates } from "../message/questions";
import { buildReceipts, groupQuestions } from "../message/receipts";
import type { Message } from "../message/types";
import type { TopicSummary } from "../message/topic-layout";
import {
  markSeen,
  legacyUnreadDigest,
  readTopicPreferences,
  toggleTopic,
  unreadOf,
  writeTopicPreferences,
  type TopicList as PreferenceList,
  type TopicPreferences,
  type Unread,
} from "../identity/topic-preferences";
import { SourceError, type MessageSource } from "../source/types";
import { FilesView, type AttachmentContext } from "./Attachments";
import { ChatView } from "./ChatView";
import type { MessageKey } from "../i18n/catalog";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageRef, Params } from "../i18n/translate";
import { buildPeople, personSlot } from "./people";
import { errorText, say } from "./errorText";
import { IconButton } from "./IconButton";
import { RefreshIcon } from "./icons";
import { localDate, relativeTime } from "./relativeTime";
import { readHintDismissed, writeHintDismissed } from "../identity/hint";
import { Toolbar, useNarrow } from "./Toolbar";
import { RangeBar } from "./RangeBar";
import { IdentityButton, IdentityHint } from "./IdentityButton";
import { ProfilePanel } from "./ProfilePanel";
import { QuestionsView } from "./QuestionsView";
import { jumpInPage, useInPageLinks } from "./in-page-jump";
import { usePhoneHistory } from "./phone-history";
import { TopicBar } from "./TopicBar";
import {
  readQuestionExpansionChoices,
  saveQuestionExpansionChoices,
  updateQuestionExpansionChoices,
  type QuestionExpansionChoices,
} from "./question-expansion";
import { useFollowLatest, type DateLanding } from "./follow-latest";
import { TopicList } from "./TopicList";
import { TopicStateCue } from "./TopicStateCue";
import { TopicPreferencesMenu, type TopicPreferenceFlags } from "./TopicPreferencesMenu";
import { unreadBadgeText, unreadDescription } from "./unread-badge";
import { AttentionView } from "./AttentionView";
import { mergeRosterSnapshot, useMergedSnapshot } from "./merged-snapshot";
import { mapLimit } from "../source/map-limit";
import { useTopicDigests } from "./useTopicDigests";
import { buildRows, topicSummaries } from "./timeline";

/** Topics the All view reads at once, like the topic activity reads. */
const ALL_CONCURRENCY = 4;
const ATTENTION_ITEM_PAGE_LIMIT = 5;

/** Names a source that is not a repository, so it is always visible which data is shown. */
export interface SourceIndicator {
  readonly label: MessageKey;
  /** The action that returns to a source that cannot be refreshed live. */
  readonly actionLabel?: MessageKey;
  /** Shown as experimental until the source is released. */
  readonly experimental: boolean;
  /**
   * The data is a copy made at a time, not the source's current state: when it was generated, and
   * when it was last fetched successfully. Both can change without the data changing.
   */
  readonly pointInTime?: {
    readonly generatedAt: () => Date | null;
    readonly checkedAt: () => Date | null;
  };
}

/** A snapshot generated longer ago than this probably stopped being refreshed. */
export const SNAPSHOT_STALE_MS = 10 * 60_000;

/** The current time, refreshed every half minute while `active`, for relative texts. */
function useNow(active: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [active]);
  return now;
}

/**
 * When a served snapshot was generated, with a warning when that is long ago (the script that
 * refreshes it may have stopped) and, while a fetch is failing, when the last one succeeded.
 */
function SnapshotTimes({
  generatedAt,
  checkedAt,
  failing,
  now,
}: {
  readonly generatedAt: Date | null;
  readonly checkedAt: Date | null;
  readonly failing: boolean;
  readonly now: Date;
}) {
  const { t, formatDateTime } = useLocale();
  if (generatedAt === null) return null;
  return (
    <>
      <span
        className="last-changed"
        title={t("source.generatedTitle", { date: formatDateTime(generatedAt) })}
      >
        {t("source.generated", { time: relativeTime(generatedAt, now, t) })}
      </span>
      {now.getTime() - generatedAt.getTime() > SNAPSHOT_STALE_MS && (
        <span className="snapshot-warning">{t("source.stale")}</span>
      )}
      {failing && checkedAt !== null && (
        <span className="snapshot-warning">
          {t("source.lastCheck", { time: relativeTime(checkedAt, now, t) })}
        </span>
      )}
    </>
  );
}

export interface AppProps {
  readonly loader: Loader;
  /**
   * The source the loader reads. With it the viewer checks the repository layout first: a
   * repository in the topic layout opens as a topic list and reads a topic's messages on demand.
   */
  readonly topicSource?: MessageSource;
  /** The topic session a caller already opened on `topicSource`, so the layout is not read twice. */
  readonly initialTopicSession?: TopicSession;
  /** A repository name, or a catalog message for a fixed title. */
  readonly title: string | { readonly key: MessageKey; readonly params?: Params };
  /** The repository page to link from the title; absent for snapshots, folders, and demos. */
  readonly titleLink?: string;
  /** Configured own names; the first participant among them is the default "Viewing as". */
  readonly selfNames: ReadonlySet<string>;
  /** Display-name defaults received from setup, retained in memory if storage is unavailable. */
  readonly initialDisplayNames?: Readonly<Record<string, string>>;
  /** Where identity preferences live; null keeps them in memory for this view only. */
  readonly identity: { readonly storage: PreferenceStorage | null; readonly key: string };
  /** A one-off message from opening the viewer, such as a settings warning. */
  readonly notice: string | MessageRef | null;
  readonly pollIntervalMs?: number;
  readonly onCheckLiveNow?: () => Promise<void>;
  /** The source when it is not a repository; its last-changed time is shown beside it. */
  readonly source?: SourceIndicator;
  /** Chooses another local folder; omitted when the browser cannot open folders. */
  readonly onPickLocalFolder?: () => void;
  readonly onOpenSettings: () => void;
  /**
   * Keep the open view and topic across a reload. Set for a hosted snapshot and a local folder
   * only; a GitHub repository and the demos start on All and write nothing.
   */
  readonly rememberView?: boolean;
  /** Opens the token section of Settings; offered when the API limit is the problem. */
  readonly onUseToken?: () => void;
  /** The API limit is why a static copy stays on screen (live demo notices). */
  readonly limitHit?: boolean;
  /** The viewer reads with a token: shows the higher-limit banner and a way to remove it. */
  readonly signedIn?: { readonly onRemove: () => void };
}

/** The toolbar controls that can hold focus across a remount. */
type ToolbarControl = "primary" | "identity" | "more";

/** Which toolbar control an element belongs to; the More menu's items count as More. */
function toolbarControlKind(element: HTMLElement): ToolbarControl | null {
  if (element.closest(".overflow-menu") !== null) return "more";
  const bar = element.closest(".bar-actions");
  if (bar === null) return null;
  if (element.classList.contains("identity-button")) return "identity";
  if (bar.firstElementChild === element) return "primary";
  return null;
}

export function App({
  loader,
  topicSource,
  initialTopicSession,
  title,
  titleLink,
  selfNames,
  initialDisplayNames = {},
  identity,
  notice,
  pollIntervalMs,
  onOpenSettings,
  rememberView = false,
  onCheckLiveNow,
  source,
  onPickLocalFolder,
  onUseToken,
  limitHit = false,
  signedIn,
}: AppProps) {
  const { t, formatDateTime } = useLocale();
  const [topicSession] = useState<TopicSession | null>(
    () => initialTopicSession ?? (topicSource === undefined ? null : new TopicSession(topicSource)),
  );
  const [discovered, setDiscovered] = useState(initialTopicSession !== undefined);
  const discoveryReady = topicSession === null || discovered;
  const [topicList, setTopicList] = useState<readonly TopicSummary[]>(
    () => initialTopicSession?.topics() ?? [],
  );
  const [topicLayout, setTopicLayout] = useState(initialTopicSession?.inboxLayout === "topic");
  // Counts reads of the topic list, so a failed activity read is tried again after each one.
  const [topicSyncs, setTopicSyncs] = useState(0);
  // The view and topic the reader had before a reload; a topic that is gone is dropped.
  const [saved] = useState(() => {
    const state = readViewState(rememberView ? identity.storage : null, identity.key);
    const known = initialTopicSession?.topics().some((summary) => summary.name === state.topic);
    // A topic that is gone falls back to the list, not to a screen of a different view.
    return state.topic === null || known === true
      ? state
      : { view: state.view, topic: null, conversation: false };
  });
  const [openedTopics, setOpenedTopics] = useState<readonly string[]>(
    saved.topic === null ? [] : [saved.topic],
  );
  const [closedOpen, setClosedOpen] = useState(false);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  // What is loaded: the topics opened so far in the topic layout, the one loader otherwise.
  // The topics the All view has read so far. Only a topic that was read is registered with the
  // session, so a refresh never opens (and reads a first page of) a topic nobody asked for.
  const [allRead, setAllRead] = useState<ReadonlySet<string>>(() => new Set());
  // Search scope includes only topics whose first page read has completed successfully.
  const [searchRead, setSearchRead] = useState<ReadonlySet<string>>(() => new Set());
  const searchLoadedNow = useRef(new Set<string>());
  const rememberSearchLoaded = useCallback((name: string) => {
    searchLoadedNow.current.add(name);
    setSearchRead((current) => {
      if (current.has(name)) return current;
      return new Set(current).add(name);
    });
  }, []);
  const [searchLoadRequest, setSearchLoadRequest] = useState(0);
  const allNames = useMemo(
    () => topicList.filter((summary) => summary.status !== "closed").map((summary) => summary.name),
    [topicList],
  );
  const loadedTopics = useMemo(
    () => [...new Set([...openedTopics, ...allRead, ...searchRead])],
    [allRead, openedTopics, searchRead],
  );
  const openedLoaders = useMemo(
    () =>
      topicLayout && topicSession !== null
        ? loadedTopics.map((name) => topicSession.loader(name))
        : [loader],
    [loadedTopics, loader, topicLayout, topicSession],
  );
  const loadedSnapshot = useMergedSnapshot(openedLoaders);
  const rosterSnapshot = topicSession?.rosterSnapshot;
  const snapshot = useMemo(
    () =>
      topicLayout && rosterSnapshot !== undefined
        ? mergeRosterSnapshot(loadedSnapshot, rosterSnapshot)
        : loadedSnapshot,
    [loadedSnapshot, rosterSnapshot, topicLayout],
  );
  // The budget the API reported with its latest response; null until a response carried one.
  const reported = signedIn === undefined ? null : loader.rateLimit();
  // Only a plausible budget is shown: whole numbers, and no more left than the limit.
  const budget =
    reported !== null &&
    Number.isSafeInteger(reported.limit) &&
    Number.isSafeInteger(reported.remaining) &&
    reported.limit > 0 &&
    reported.remaining >= 0 &&
    reported.remaining <= reported.limit
      ? reported
      : null;
  const pollerRef = useRef<Poller | null>(null);
  // On a phone, a reload returns to the screen that was open (the list when none was).
  const [mobileConversation, setMobileConversation] = useState(
    () => saved.conversation && window.matchMedia("(max-width: 720px)").matches,
  );
  const [topic, setTopic] = useState<string | null>(saved.topic);
  const [view, setView] = useState<ViewName>(saved.view);
  // The Questions node of the list: expanded or not, and the filter of the Questions page.
  const [questionsNode, setQuestionsNode] = useState<QuestionsViewState>(
    saved.questions ?? DEFAULT_QUESTIONS,
  );
  useEffect(() => {
    if (rememberView) {
      writeViewState(identity.storage, identity.key, {
        view,
        topic,
        conversation: mobileConversation,
        questions: questionsNode,
      });
    }
  }, [
    identity.key,
    identity.storage,
    mobileConversation,
    questionsNode,
    rememberView,
    topic,
    view,
  ]);
  const [filesTopic, setFilesTopic] = useState<string | null>(null);
  const [questionExpansions, setQuestionExpansions] = useState<QuestionExpansionChoices>(() =>
    readQuestionExpansionChoices(identity.storage, identity.key),
  );
  const now = useNow(
    (source !== undefined && (source.pointInTime !== undefined || snapshot.lastChanged !== null)) ||
      view === "questions",
  );
  const pendingJump = useRef<string | null>(null);
  usePhoneHistory(mobileConversation, setMobileConversation);
  useInPageLinks();
  // State, not a ref: the pane renders once the topics are known, and landing waits for it.
  const [messagePane, setMessagePane] = useState<HTMLElement | null>(null);
  const [dateLanding, setDateLanding] = useState<DateLanding | null>(null);
  const conversationHeading = useRef<HTMLHeadingElement | null>(null);
  const lastTopicButton = useRef<HTMLButtonElement | null>(null);
  const announcedMessages = useRef<Set<string>>(new Set());
  const announcedCount = useRef(0);
  const [arrivalAnnouncement, setArrivalAnnouncement] = useState("");
  const [busy, setBusy] = useState(true);
  // Files scope is independent of the last chat topic, so its paging controls must follow the
  // displayed topic when a scope is selected. All uses the current chat topic's loader when one
  // is selected, and has no single loader otherwise.
  const pagingTopic = view === "files" ? filesTopic : topic;
  const selectedLoader = useMemo(
    () =>
      view === "attention"
        ? null
        : !topicLayout
          ? loader
          : pagingTopic !== null && topicSession !== null && openedTopics.includes(pagingTopic)
            ? topicSession.loader(pagingTopic)
            : null,
    [loader, openedTopics, pagingTopic, topicLayout, topicSession, view],
  );
  const pagedLoaders = useMemo(
    () => (selectedLoader === null ? [] : [selectedLoader]),
    [selectedLoader],
  );
  const paging = useMergedSnapshot(pagedLoaders);
  const filesHasOlder =
    view === "files" && filesTopic === null && topicLayout && topicSession !== null
      ? loadedTopics.some((name) => topicSession.loader(name).getSnapshot().hasOlder)
      : paging.hasOlder;
  const [checkingLive, setCheckingLive] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // A restored topic still has to read its first page.
  useEffect(() => {
    const restoredTopic = saved.topic;
    if (restoredTopic === null || topicSession === null) return;
    topicSession
      .loader(restoredTopic)
      .openWithHead(topicSession.currentHead)
      .then(() => {
        rememberSearchLoaded(restoredTopic);
      })
      .catch((reason: unknown) => {
        setError(reason);
      });
  }, [rememberSearchLoaded, saved.topic, topicSession]);
  const [readyRetryAt, setReadyRetryAt] = useState<Date | null>(null);
  const [preferences, setPreferences] = useState<IdentityPreferences>(() =>
    withDefaultDisplayNames(
      identity.storage === null
        ? EMPTY_PREFERENCES
        : readPreferences(identity.storage, identity.key),
      initialDisplayNames,
    ),
  );
  const [topicPreferences, setTopicPreferences] = useState<TopicPreferences>(() =>
    readTopicPreferences(identity.storage, identity.key),
  );
  const [attentionResult, setAttentionResult] = useState<{
    readonly key: string;
    readonly value: Attention;
    readonly updatedAt: Date;
  } | null>(null);
  const [attentionAll, setAttentionAll] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(() =>
    readHintDismissed(identity.storage, identity.key),
  );
  const dismissHint = () => {
    setHintDismissed(true);
    writeHintDismissed(identity.storage, identity.key);
  };

  // The panel is an overlay: Escape or a click outside closes it and focus goes back to the
  // control that opens it (the icon button, or the More button on a phone).
  const restoreProfileFocus = useRef(false);
  const closeProfile = () => {
    restoreProfileFocus.current = true;
    setProfileOpen(false);
  };
  // Focus goes back after the panel is gone: while a phone sheet is open the rest of the page is
  // inert, which cannot take focus.
  useEffect(() => {
    if (profileOpen || !restoreProfileFocus.current) return;
    restoreProfileFocus.current = false;
    (
      document.querySelector<HTMLElement>(".bar-actions [aria-controls=profile-panel]") ??
      document.querySelector<HTMLElement>(".bar-actions [aria-haspopup=menu]")
    )?.focus();
  }, [profileOpen]);
  const narrow = useNarrow();
  const sheetOpen = profileOpen && narrow;
  // The phone sheet covers the whole screen: nothing behind it may take focus.
  useEffect(() => {
    if (!sheetOpen) return;
    const behind = [
      ...document.querySelectorAll<HTMLElement>(
        ".app-shell > :not(header), .app-shell > header > :not(#profile-panel)",
      ),
    ];
    for (const element of behind) element.inert = true;
    return () => {
      for (const element of behind) element.inert = false;
    };
  }, [sheetOpen]);
  useEffect(() => {
    if (!profileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeProfile();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("#profile-panel") === null &&
        target.closest(".bar-actions") === null
      ) {
        setProfileOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [profileOpen]);

  const updatePreferences = (next: IdentityPreferences) => {
    setPreferences(next);
    writePreferences(identity.storage, identity.key, next);
  };

  const updateTopicPreferences = (next: TopicPreferences) => {
    setTopicPreferences(next);
    writeTopicPreferences(identity.storage, identity.key, next);
  };

  const changeTopicPreference = (name: string, list: PreferenceList, on: boolean) => {
    updateTopicPreferences(toggleTopic(topicPreferences, list, name, on));
  };

  const topicPreferenceFlags = (name: string): TopicPreferenceFlags => ({
    follow: topicPreferences.follow.includes(name),
    mute: topicPreferences.mute.includes(name),
    pin: topicPreferences.pin.includes(name),
    hide: topicPreferences.hide.includes(name),
  });

  const showError = (reason: unknown) => {
    setError(reason);
  };

  const run = (
    operation: () => Promise<unknown>,
    minimumIntervalMs = 0,
    operationKey = "manual",
  ) => {
    setBusy(true);
    const poller = pollerRef.current;
    const result =
      poller === null
        ? operation().then(() => true)
        : operationKey === "refresh"
          ? poller.refreshNow(minimumIntervalMs)
          : poller.runOperation(operation, minimumIntervalMs, operationKey);
    result
      .then((ran) => {
        if (ran && poller === null) setError(null);
        if (!ran) {
          setError({ key: minimumIntervalMs > 0 ? "refresh.demoInterval" : "refresh.busy" });
        }
      })
      .catch((reason: unknown) => {
        showError(reason);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  /**
   * Reads the repository layout and, in the topic layout, the topic list again. The first call
   * after a failed discovery starts over, so the poller's retries finish the discovery too.
   */
  const syncTopics = useCallback(async (): Promise<unknown> => {
    if (topicSession === null) return undefined;
    try {
      return await topicSession.refresh();
    } finally {
      // A loader that failed to refresh still leaves the list as the latest listing read it.
      if (topicSession.currentHead !== null) {
        const latest = topicSession.topics();
        setTopicList((known) => (sameTopics(known, latest) ? known : latest));
        setTopicSyncs((count) => count + 1);
        setTopicLayout(topicSession.inboxLayout === "topic");
        setDiscovered(true);
      }
    }
  }, [topicSession]);
  // A repository that is not in the topic layout is polled through its own loader.
  const syncing = topicSession !== null && (!discovered || topicLayout);

  useEffect(() => {
    const poller = new Poller(() => (syncing ? syncTopics() : loader.refresh()), {
      visible: () => document.visibilityState === "visible",
      ...(pollIntervalMs === undefined ? {} : { visibleIntervalMs: pollIntervalMs }),
      rateLimit: () => loader.rateLimit(),
      onError: showError,
    });
    pollerRef.current = poller;
    const onVisibility = () => {
      poller.visibilityChanged();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const head = topicSession?.currentHead ?? null;
    const first = () =>
      !syncing
        ? head === null
          ? loader.open()
          : loader.openWithHead(head)
        : discovered
          ? Promise.resolve()
          : syncTopics();
    poller.start(() =>
      first().finally(() => {
        setBusy(false);
      }),
    );
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
      pollerRef.current = null;
    };
  }, [discovered, loader, pollIntervalMs, syncTopics, syncing, topicSession]);

  const topics = useMemo(
    () => topicSummaries(snapshot.items, snapshot.fresh),
    [snapshot.items, snapshot.fresh],
  );
  const digests = useTopicDigests(
    topicLayout ? topicSession : null,
    topicList,
    topic,
    closedOpen,
    topicSyncs,
    setError,
  );
  const availableTopics = useMemo<TopicSummary[]>(
    () =>
      topicLayout
        ? [...topicList]
        : topics.map((summary) => ({
            name: summary.topic,
            title: null,
            status: "legacy",
            folder: false,
          })),
    [topicLayout, topicList, topics],
  );
  const unreadCounts = useMemo(() => {
    const counts = new Map<string, Unread>();
    const messages = snapshot.items.flatMap((item) =>
      item.kind === "message" ? [item.message] : [],
    );
    for (const summary of availableTopics) {
      const digest = topicLayout
        ? digests.get(summary.name)
        : legacyUnreadDigest(messages, summary.name, !snapshot.hasOlder);
      if (digest === undefined || digest === null) continue;
      const unread = unreadOf(topicPreferences, summary.name, digest);
      if (unread.unread) counts.set(summary.name, unread);
    }
    return counts;
  }, [availableTopics, digests, snapshot.hasOlder, snapshot.items, topicLayout, topicPreferences]);
  const sortedTopics = useMemo(
    () =>
      sortTopicSummaries(topicList, digests).sort(
        (left, right) =>
          Number(topicPreferences.pin.includes(right.name)) -
          Number(topicPreferences.pin.includes(left.name)),
      ),
    [digests, topicList, topicPreferences.pin],
  );
  // The list does not reorder under the pointer or the keyboard focus: a new order waits until the
  // reader leaves it.
  const [listHeld, setListHeld] = useState({ pointer: false, focus: false });
  const [listedTopics, setListedTopics] = useState(sortedTopics);
  if (!listHeld.pointer && !listHeld.focus && listedTopics !== sortedTopics) {
    setListedTopics(sortedTopics);
  }
  const visibleTopicNames = useMemo(() => new Set(topicPreferences.hide), [topicPreferences.hide]);
  const listedVisibleTopics = useMemo(
    () => listedTopics.filter((summary) => !visibleTopicNames.has(summary.name)),
    [listedTopics, visibleTopicNames],
  );
  const visibleLegacyTopics = useMemo(
    () =>
      [...topics]
        .filter((summary) => !visibleTopicNames.has(summary.topic))
        .sort(
          (left, right) =>
            Number(topicPreferences.pin.includes(right.topic)) -
            Number(topicPreferences.pin.includes(left.topic)),
        ),
    [topicPreferences.pin, topics, visibleTopicNames],
  );
  const hiddenTopics = useMemo(
    () => availableTopics.filter((summary) => visibleTopicNames.has(summary.name)),
    [availableTopics, visibleTopicNames],
  );
  // All, Questions, and Files in All-topics scope read every open topic in the background (at most
  // four at a time), plus any closed topic the viewer opened. Until every one is read the view says
  // how many are, so a partial list is never taken for the whole. On a phone it waits for the
  // conversation pane, so the topic list stays free of reads.
  const showingAll =
    topicLayout &&
    ((view === "chat" && topic === null) ||
      view === "questions" ||
      (view === "files" && filesTopic === null));
  const allSession = showingAll && (!narrow || mobileConversation) ? topicSession : null;
  const allKey = allNames.join("\n");
  const allReadNow = useRef(allRead);
  useEffect(() => {
    if (allSession === null) return;
    const stopped = new AbortController();
    // A call, so the check after an await is not narrowed by the one before it.
    const isStopped = () => stopped.signal.aborted;
    const names = allKey === "" ? [] : allKey.split("\n");
    void mapLimit(
      names.filter((name) => !allReadNow.current.has(name)),
      ALL_CONCURRENCY,
      async (name) => {
        if (isStopped()) return;
        try {
          await allSession.loader(name).openWithHead(allSession.currentHead);
          allReadNow.current = new Set(allReadNow.current).add(name);
          rememberSearchLoaded(name);
          setAllRead(allReadNow.current);
        } catch (reason) {
          // Left unread: the count keeps saying so, and the next sync of the topic list tries again.
          if (!isStopped()) setError(reason);
        }
      },
    );
    return () => {
      stopped.abort();
    };
  }, [allKey, allSession, rememberSearchLoaded, topicSyncs]);
  const allTotal = allNames.length;
  const allDone = allNames.filter((name) => allRead.has(name)).length;
  const allLoading = showingAll && allDone < allTotal;
  // The open-question count is known only once every open topic has been read, whatever view is
  // shown: a single topic or Attention view leaves the others unread, and their questions are missing.
  const countKnown = !topicLayout || allDone >= allTotal;
  const searchInFlight = useRef(new Set<string>());
  const searchAllKey = allNames.join("\n");
  useEffect(() => {
    if (topicSession === null || searchLoadRequest === 0) return;
    const names = searchAllKey === "" ? [] : searchAllKey.split("\n");
    const pending = names.filter(
      (name) => !searchLoadedNow.current.has(name) && !searchInFlight.current.has(name),
    );
    for (const name of pending) searchInFlight.current.add(name);
    void mapLimit(pending, ALL_CONCURRENCY, async (name) => {
      try {
        await topicSession.loader(name).openWithHead(topicSession.currentHead);
        rememberSearchLoaded(name);
      } catch (reason) {
        setError(reason);
      } finally {
        searchInFlight.current.delete(name);
      }
    });
  }, [rememberSearchLoaded, searchAllKey, searchLoadRequest, topicSession]);
  const closedHidden = topicList.some(
    (summary) => summary.status === "closed" && !loadedTopics.includes(summary.name),
  );
  const openTopic = (summary: TopicSummary, button: HTMLButtonElement) => {
    if (topicSession === null) return;
    setOpenedTopics((previous) =>
      previous.includes(summary.name) ? previous : [...previous, summary.name],
    );
    setBusy(true);
    topicSession
      .loader(summary.name)
      .openWithHead(topicSession.currentHead)
      .then(() => {
        rememberSearchLoaded(summary.name);
      })
      .catch(showError)
      .finally(() => {
        setBusy(false);
      });
    pendingJump.current = null;
    setView("chat");
    setTopic(summary.name);
    lastTopicButton.current = button;
    setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
  };
  const openAttentionItem = (name: string, id: string) => {
    if (topicLayout && topicSession !== null) {
      const selectedLoader = topicSession.loader(name);
      setBusy(true);
      void (async () => {
        await selectedLoader.openWithHead(topicSession.currentHead);
        const hasTarget = () =>
          selectedLoader
            .getSnapshot()
            .items.some((item) => item.kind === "message" && item.message.id === id);
        if (!hasTarget()) {
          await selectedLoader.jumpTo(id.slice(0, 10));
        }
        let olderPages = 0;
        while (
          !hasTarget() &&
          selectedLoader.getSnapshot().hasOlder &&
          olderPages < ATTENTION_ITEM_PAGE_LIMIT
        ) {
          const oldestId = selectedLoader
            .getSnapshot()
            .items.reduce<string | null>((oldest, item) => {
              if (item.kind !== "message") return oldest;
              return oldest === null || item.message.id < oldest ? item.message.id : oldest;
            }, null);
          if (oldestId !== null && oldestId < id) break;
          await selectedLoader.loadOlder();
          olderPages += 1;
        }
        if (!hasTarget()) {
          showError({ key: "attention.itemUnavailable" });
          return;
        }
        setOpenedTopics((previous) => (previous.includes(name) ? previous : [...previous, name]));
        rememberSearchLoaded(name);
        pendingJump.current = id;
        setView("chat");
        setTopic(name);
        setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
      })()
        .catch(showError)
        .finally(() => {
          setBusy(false);
        });
      return;
    }
    pendingJump.current = id;
    setView("chat");
    setTopic(name);
    setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
  };
  const openAttentionMessage = (message: Message) => {
    if (topicLayout && topicSession !== null) {
      setOpenedTopics((previous) =>
        previous.includes(message.topic) ? previous : [...previous, message.topic],
      );
      void topicSession
        .loader(message.topic)
        .openWithHead(topicSession.currentHead)
        .then(() => {
          rememberSearchLoaded(message.topic);
          pendingJump.current = message.id;
          setView("chat");
          setTopic(message.topic);
          setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
        })
        .catch(showError);
    } else {
      jumpToMessage(message, message.topic);
    }
  };
  const order = useMemo(
    () =>
      colorOrder(
        snapshot.participants,
        snapshot.formerParticipants,
        snapshot.items.flatMap((item) => (item.kind === "message" ? [item.message.from] : [])),
      ),
    [snapshot.participants, snapshot.formerParticipants, snapshot.items],
  );
  const viewingAsParticipants = snapshot.rosterKnown ? snapshot.participants : order;
  const viewer = useMemo(
    () => resolveViewer(preferences, viewingAsParticipants, [...selfNames]),
    [preferences, selfNames, viewingAsParticipants],
  );
  const attentionKey = JSON.stringify([
    topicLayout,
    viewer,
    topicPreferences.follow,
    topicPreferences.mute,
    attentionAll,
    topicSyncs,
    availableTopics.map((summary) => [summary.name, summary.status]),
    snapshot.items.flatMap((item) => (item.kind === "message" ? [item.message.id] : [])),
  ]);
  const attention = attentionResult?.key === attentionKey ? attentionResult.value : null;
  const attentionUpdatedAt =
    attentionResult?.key === attentionKey ? attentionResult.updatedAt : null;
  const attentionLoading = view === "attention" && attention === null;
  useEffect(() => {
    if (view !== "attention") return;
    let active = true;
    const load = async () => {
      await Promise.resolve();
      try {
        let result: Attention;
        if (topicLayout && topicSession !== null) {
          result = await loadAttention(topicSession, {
            viewer,
            preferences: topicPreferences,
            all: attentionAll,
          });
        } else {
          const known = new Set(availableTopics.map((summary) => summary.name));
          const followed = topicPreferences.follow.filter((name) => known.has(name));
          result = {
            rows: [],
            messages: snapshot.items.flatMap((item) =>
              item.kind === "message" &&
              followed.includes(item.message.topic) &&
              viewer !== null &&
              item.message.to.includes(viewer)
                ? [{ topic: item.message.topic, message: item.message }]
                : [],
            ),
            covered: [],
            skipped: [],
            withoutOpenFile: availableTopics.map((summary) => summary.name),
            followed,
          };
        }
        if (active) setAttentionResult({ key: attentionKey, value: result, updatedAt: new Date() });
      } catch (reason) {
        if (active) {
          setError(reason);
          setAttentionResult({
            key: attentionKey,
            updatedAt: new Date(),
            value: {
              rows: [],
              messages: [],
              covered: [],
              skipped: [],
              withoutOpenFile: [],
              followed: [],
            },
          });
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [
    attentionKey,
    attentionAll,
    availableTopics,
    snapshot.items,
    topicLayout,
    topicPreferences,
    topicSession,
    view,
    viewer,
  ]);
  useEffect(() => {
    if (view !== "chat" || topic === null) return;
    const messages = snapshot.items.flatMap((item) =>
      item.kind === "message" && item.message.topic === topic ? [item.message] : [],
    );
    const newestTime = messages.reduce<string | null>(
      (latest, message) =>
        latest === null || message.id.slice(0, 13) > latest ? message.id.slice(0, 13) : latest,
      null,
    );
    if (newestTime === null) return;
    const newest = messages.find((message) => message.id.slice(0, 13) === newestTime)?.id;
    if (newest === undefined) return;
    const visibleIds = messages
      .filter((message) => message.id.slice(0, 13) === newestTime)
      .map((message) => message.id);
    const timer = window.setTimeout(() => {
      setTopicPreferences((current) => {
        const next = markSeen(current, topic, newest, visibleIds);
        if (next !== current) writeTopicPreferences(identity.storage, identity.key, next);
        return next;
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [identity.key, identity.storage, snapshot.items, topic, view]);
  const people = useMemo(
    () => buildPeople(order, preferences, viewer),
    [order, preferences, viewer],
  );
  // Nothing saved and no configured own name is a participant: ask once who the viewer is.
  const showIdentityHint =
    snapshot.rosterKnown &&
    snapshot.participants.length > 0 &&
    preferences.viewingAs === undefined &&
    viewer === null &&
    !hintDismissed &&
    !profileOpen;
  const messages = useMemo(
    () => snapshot.items.flatMap((item) => (item.kind === "message" ? [item.message] : [])),
    [snapshot.items],
  );
  // The loaded messages of the loader that pages the chat.
  const pagedMessages = useMemo(
    () => paging.items.flatMap((item) => (item.kind === "message" ? [item.message] : [])),
    [paging.items],
  );
  const questionStates = useMemo(
    () =>
      deriveQuestionStates(messages, snapshot.participants, snapshot.formerParticipants, {
        rosterKnown: snapshot.rosterKnown,
        incompleteTopics: snapshot.incompleteTopics,
      }),
    [
      messages,
      snapshot.participants,
      snapshot.formerParticipants,
      snapshot.rosterKnown,
      snapshot.incompleteTopics,
    ],
  );
  const receipts = useMemo(
    () =>
      buildReceipts(messages, snapshot.participants, snapshot.formerParticipants, questionStates),
    [messages, snapshot.participants, snapshot.formerParticipants, questionStates],
  );
  const questionGroups = useMemo(
    () => groupQuestions(questionStates, viewer),
    [questionStates, viewer],
  );
  const isKnown = useCallback((name: string) => people.has(name), [people]);
  const tree = useMemo(() => questionTree(questionGroups, isKnown), [questionGroups, isKnown]);
  // A saved person who no longer owes an answer shows the unfiltered page; the choice is kept.
  const activeFilter: QuestionFilter | null =
    questionsNode.filter !== null && filterIsCurrent(questionsNode.filter, tree)
      ? questionsNode.filter
      : null;
  // The filter rows read as selected only while the Questions page is the one shown.
  const pressedFilter = view === "questions" ? activeFilter : null;
  // Only questions with a known state have filters; until then the node has nothing to expand.
  const hasQuestionFilters = tree.open + tree.answered > 0;
  const shownGroups = useMemo(
    () => applyFilter(questionGroups, activeFilter, isKnown),
    [questionGroups, activeFilter, isKnown],
  );
  const rows = useMemo(
    () =>
      buildRows(snapshot.items, {
        viewer,
        topic,
        today: localDate(new Date()),
        fresh: snapshot.fresh,
        receipts,
      }),
    [snapshot.items, snapshot.fresh, viewer, topic, receipts],
  );
  // Before the effect below consumes a pending jump: a message opened by link keeps its place.
  useFollowLatest(
    messagePane,
    // A list page lands at its top, and so does a new filter of it.
    view === "chat"
      ? `chat:${topic ?? "all"}`
      : view === "questions"
        ? `questions:${JSON.stringify(activeFilter)}`
        : view,
    mobileConversation,
    rows,
    pendingJump,
    dateLanding,
  );
  const showMessage = (id: string) => {
    jumpInPage(`msg-${id}`);
    // The activated chip may be gone (another topic) or keep focus on itself; either way the
    // reader lands on the message, which has already been scrolled to.
    document.getElementById(`msg-${id}`)?.focus({ preventScroll: true });
  };
  /** Shows a message in the chat, in `nextTopic` (null shows every topic). */
  const jumpToMessage = (target: Message, nextTopic: string | null) => {
    const sameView = view === "chat" && topic === nextTopic;
    setView("chat");
    setTopic(nextTopic);
    // Without a state change nothing re-renders, so a jump is shown now or dropped, never kept.
    if (!sameView) pendingJump.current = target.id;
    else if (document.getElementById(`msg-${target.id}`) !== null) showMessage(target.id);
  };
  const openQuestion = (question: Message) => {
    jumpToMessage(question, question.topic);
  };
  const changeQuestionExpansion = (id: string, expanded: boolean) => {
    const next = updateQuestionExpansionChoices(questionExpansions, id, expanded);
    setQuestionExpansions(next);
    saveQuestionExpansionChoices(identity.storage, identity.key, next);
  };
  useEffect(() => {
    const id = pendingJump.current;
    if (id === null || view !== "chat") return;
    // The jump is consumed by the render it caused, whether or not its target is on screen.
    pendingJump.current = null;
    if (document.getElementById(`msg-${id}`) !== null) showMessage(id);
  }, [view, rows]);
  const attachments = useMemo<AttachmentContext>(
    () => ({
      reader: (selectedLoader ?? openedLoaders[0] ?? loader).attachments,
      loadedIds: new Set(messages.map((message) => message.id)),
      onJump: (id) => {
        const target = messages.find((message) => message.id === id);
        // A message of another topic needs that topic; "All" shows every message.
        if (target !== undefined) {
          jumpToMessage(target, topic === null || topic === target.topic ? topic : target.topic);
        }
      },
    }),
    // jumpToMessage reads the current view and topic through the closure it is created in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loader, messages, openedLoaders, selectedLoader, topic, view],
  );
  useEffect(() => {
    const fresh = [...snapshot.fresh].filter((path) => !announcedMessages.current.has(path));
    for (const path of snapshot.fresh) announcedMessages.current.add(path);
    const messages = new Map<string, Message>();
    for (const item of snapshot.items) {
      if (item.kind === "message") messages.set(item.message.path, item.message);
    }
    const arrivals = fresh.filter((path) => {
      const message = messages.get(path);
      return message !== undefined && !topicPreferences.mute.includes(message.topic);
    });
    if (arrivals.length > 0) {
      announcedCount.current += arrivals.length;
      setArrivalAnnouncement(
        t("arrival.announce", { count: arrivals.length, total: announcedCount.current }),
      );
    }
  }, [snapshot.fresh, snapshot.items, t, topicPreferences.mute]);
  // The first render is a load or a reload, not a navigation: nothing moves focus then, since a
  // script focus with no earlier touch or key would draw a focus ring on the heading.
  const shown = useRef(mobileConversation);
  useEffect(() => {
    if (shown.current === mobileConversation) return;
    shown.current = mobileConversation;
    const timer = window.setTimeout(() => {
      if (mobileConversation) {
        conversationHeading.current?.focus({ preventScroll: true });
      } else {
        lastTopicButton.current?.focus();
      }
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [mobileConversation]);
  const retryAt =
    error instanceof SourceError && error.kind === "rate-limited" ? error.retryAt : null;
  useEffect(() => {
    if (retryAt === null) return;
    const timer = setTimeout(
      () => {
        setReadyRetryAt(retryAt);
      },
      Math.max(0, retryAt.getTime() - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [retryAt]);
  /** Opens the Questions page with `filter` (null shows every question) and expands the node. */
  const openQuestions = (filter: QuestionFilter | null, button: HTMLButtonElement) => {
    pendingJump.current = null;
    setView("questions");
    setQuestionsNode({ open: true, filter });
    lastTopicButton.current = button;
    setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
  };
  const filterLabel = (filter: QuestionFilter): string =>
    filter.kind === "open"
      ? t("questions.filterOpen")
      : filter.kind === "answered"
        ? t("questions.filterAnswered")
        : t("questions.filterOpenFor", {
            name: people.has(filter.person) ? people.label(filter.person) : filter.person,
          });
  const retryingAfterLimit = retryAt !== null && readyRetryAt?.getTime() !== retryAt.getTime();

  const range =
    view !== "questions" && selectedLoader !== null ? (
      <RangeBar
        messages={pagedMessages}
        jumpedTo={paging.jumpedTo}
        disabled={busy || retryingAfterLimit}
        onJump={(date) => {
          run(
            async () => {
              await selectedLoader.jumpTo(date);
              setDateLanding({ date });
            },
            0,
            "jump",
          );
        }}
      />
    ) : null;

  // On a phone conversation the toolbar joins the topic bar, so the global header takes no row.
  const phoneConversation = narrow && mobileConversation;

  // Moving the toolbar remounts it, and the focused control leaves the document with it. Remember
  // which toolbar control had focus, then give focus to the matching control in the new place
  // when the width threshold itself moved the toolbar.
  const toolbarFocus = useRef<{ kind: ToolbarControl; element: HTMLElement } | null>(null);
  const prevNarrow = useRef(narrow);
  useEffect(() => {
    const remember = (event: FocusEvent) => {
      const target = event.target;
      toolbarFocus.current = null;
      if (!(target instanceof HTMLElement)) return;
      const kind = toolbarControlKind(target);
      if (kind !== null) toolbarFocus.current = { kind, element: target };
    };
    document.addEventListener("focusin", remember);
    return () => {
      document.removeEventListener("focusin", remember);
    };
  }, []);
  useLayoutEffect(() => {
    const crossed = prevNarrow.current !== narrow;
    prevNarrow.current = narrow;
    const last = toolbarFocus.current;
    toolbarFocus.current = null;
    if (!crossed || last === null || last.element.isConnected) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const bar = document.querySelector<HTMLElement>(".bar-actions");
    if (bar === null) return;
    const identity = bar.querySelector<HTMLElement>(".identity-button");
    const more = bar.querySelector<HTMLElement>("[aria-haspopup=menu]");
    const target =
      last.kind === "primary"
        ? bar.firstElementChild
        : last.kind === "more" && narrow
          ? more
          : identity;
    if (target instanceof HTMLElement) target.focus();
  }, [narrow, phoneConversation]);

  const toolbar = (
    <Toolbar
      primary={
        onCheckLiveNow === undefined ? (
          <IconButton
            label={t("bar.refresh")}
            disabled={busy || retryingAfterLimit}
            aria-busy={busy}
            onClick={() => {
              run(
                () => (syncing ? syncTopics() : loader.refresh()),
                pollIntervalMs ?? 0,
                "refresh",
              );
            }}
          >
            <RefreshIcon />
          </IconButton>
        ) : (
          <IconButton
            label={t("bar.checkLive")}
            disabled={checkingLive}
            aria-busy={checkingLive}
            onClick={() => {
              setCheckingLive(true);
              void onCheckLiveNow().finally(() => {
                setCheckingLive(false);
              });
            }}
          >
            <RefreshIcon />
          </IconButton>
        )
      }
      identity={
        <IdentityButton
          viewer={viewer}
          people={people}
          open={profileOpen}
          onToggle={() => {
            if (!profileOpen) dismissHint();
            setProfileOpen(!profileOpen);
          }}
          hint={showIdentityHint}
        />
      }
      onPickLocalFolder={onPickLocalFolder}
      {...(source?.actionLabel === undefined ? {} : { localFolderActionLabel: source.actionLabel })}
      onOpenSettings={onOpenSettings}
    />
  );

  return (
    <div
      className="app app-shell"
      data-mobile-view={mobileConversation ? "conversation" : "topics"}
    >
      <header className="bar">
        <h1>
          {titleLink === undefined ? (
            typeof title === "string" ? (
              title
            ) : (
              t(title.key, title.params)
            )
          ) : (
            <a href={titleLink}>{typeof title === "string" ? title : t(title.key, title.params)}</a>
          )}
        </h1>
        {source !== undefined && (
          <p className="source-indicator">
            <span className="source-label">
              {t(source.label)}
              {source.experimental && ` · ${t("source.experimental")}`}
            </span>
            {source.pointInTime !== undefined ? (
              <SnapshotTimes
                generatedAt={source.pointInTime.generatedAt()}
                checkedAt={source.pointInTime.checkedAt()}
                failing={error !== null}
                now={now}
              />
            ) : snapshot.lastChanged === null ? (
              <span className="last-changed">{t("source.noChange")}</span>
            ) : (
              <span
                className="last-changed"
                title={t("source.lastChangeTitle", { date: formatDateTime(snapshot.lastChanged) })}
              >
                {snapshot.lastChangedBy === null
                  ? t("source.lastChange", { time: relativeTime(snapshot.lastChanged, now, t) })
                  : t("source.lastChangeBy", {
                      time: relativeTime(snapshot.lastChanged, now, t),
                      name: people.label(snapshot.lastChangedBy),
                    })}
              </span>
            )}
          </p>
        )}
        {!phoneConversation && toolbar}
        {profileOpen && (
          <div id="profile-panel">
            <ProfilePanel
              order={order}
              preferences={preferences}
              people={people}
              viewer={viewer}
              viewingAsOptions={viewingAsParticipants}
              onViewingAs={(person) => {
                updatePreferences(withViewingAs(preferences, person));
              }}
              onColor={(person, slot) => {
                updatePreferences(withColor(preferences, person, slot));
              }}
              onDisplayName={(person, name) => {
                updatePreferences(withDisplayName(preferences, person, name));
              }}
              onReset={() => {
                updatePreferences(resetProfile(preferences));
              }}
              onClose={closeProfile}
            />
          </div>
        )}
      </header>
      {showIdentityHint && <IdentityHint onDismiss={dismissHint} />}
      {notice !== null && (
        <p className="notice" role="status">
          {say(notice, t)}
        </p>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {errorText(error, t, formatDateTime)}
        </p>
      )}
      {onUseToken !== undefined &&
        signedIn === undefined &&
        (limitHit || (error instanceof SourceError && error.kind === "rate-limited")) && (
          <p className="notice-action">
            <button type="button" onClick={onUseToken}>
              {t("notice.useToken")}
            </button>
          </p>
        )}
      {signedIn !== undefined && (
        <p className="notice signed-in">
          {t("signedIn.banner")}
          {budget !== null && (
            <> {t("signedIn.remaining", { remaining: budget.remaining, limit: budget.limit })}</>
          )}{" "}
          <button type="button" onClick={signedIn.onRemove}>
            {t("signedIn.remove")}
          </button>
        </p>
      )}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {arrivalAnnouncement}
      </p>
      {!discoveryReady ? (
        <main className="topic-discovery">
          <h2>{t("heading.opening")}</h2>
          <p>{t(error === null ? "opening.loading" : "opening.retry")}</p>
        </main>
      ) : (
        <div
          className="workspace"
          data-mobile-view={mobileConversation ? "conversation" : "topics"}
        >
          <div className="pane-frame topics-frame">
            <aside className="topics-pane">
              <nav
                className="topics"
                aria-label={t("nav.topics")}
                onPointerEnter={() => {
                  setListHeld((held) => ({ ...held, pointer: true }));
                }}
                onPointerLeave={() => {
                  setListHeld((held) => ({ ...held, pointer: false }));
                }}
                onFocus={() => {
                  setListHeld((held) => ({ ...held, focus: true }));
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setListHeld((held) => ({ ...held, focus: false }));
                  }
                }}
              >
                <button
                  type="button"
                  aria-pressed={view === "chat" && topic === null}
                  onClick={(event) => {
                    pendingJump.current = null;
                    setView("chat");
                    setTopic(null);
                    lastTopicButton.current = event.currentTarget;
                    setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
                  }}
                >
                  {t("nav.all")}
                </button>
                <button
                  type="button"
                  aria-expanded={hasQuestionFilters ? questionsNode.open : undefined}
                  aria-controls={
                    hasQuestionFilters && questionsNode.open ? "questions-tree" : undefined
                  }
                  aria-current={view === "questions" && activeFilter === null ? "page" : undefined}
                  className={hasQuestionFilters ? "tree-node" : undefined}
                  onClick={(event) => {
                    // Pressing the row of the page that is open collapses or expands the node;
                    // any other press opens the page with every question and expands it.
                    const pageShown = !narrow || mobileConversation;
                    if (view === "questions" && activeFilter === null && pageShown) {
                      setQuestionsNode({ ...questionsNode, open: !questionsNode.open });
                      return;
                    }
                    openQuestions(null, event.currentTarget);
                  }}
                >
                  <span>{t("nav.questions")}</span>
                  {/* The count is known once the open topics are read; until then it is omitted,
                      not shown as 0 (a phone list reads no topic before one is opened). */}
                  {countKnown && (
                    <span className="count">
                      {t("nav.questionsOpen", { count: questionGroups.open.length })}
                    </span>
                  )}
                </button>
                {hasQuestionFilters && questionsNode.open && (
                  <div
                    id="questions-tree"
                    className="questions-tree"
                    role="group"
                    aria-label={t("questions.filters")}
                  >
                    <button
                      type="button"
                      aria-pressed={pressedFilter?.kind === "open"}
                      onClick={(event) => {
                        openQuestions({ kind: "open" }, event.currentTarget);
                      }}
                    >
                      <span>{t("questions.open")}</span>
                      <span className="count">{tree.open}</span>
                    </button>
                    {tree.people.map((entry) => (
                      <button
                        key={entry.name}
                        type="button"
                        className="tree-child"
                        aria-pressed={
                          pressedFilter?.kind === "person" && pressedFilter.person === entry.name
                        }
                        onClick={(event) => {
                          openQuestions(
                            { kind: "person", person: entry.name },
                            event.currentTarget,
                          );
                        }}
                      >
                        <span
                          {...(people.has(entry.name)
                            ? { className: "tree-name", ...personSlot(people.slot(entry.name)) }
                            : { className: "tree-name" })}
                        >
                          {people.has(entry.name) ? people.label(entry.name) : entry.name}
                        </span>
                        <span className="count">{entry.count}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-pressed={pressedFilter?.kind === "answered"}
                      onClick={(event) => {
                        openQuestions({ kind: "answered" }, event.currentTarget);
                      }}
                    >
                      <span>{t("questions.answered")}</span>
                      <span className="count">{tree.answered}</span>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  aria-pressed={view === "files"}
                  onClick={(event) => {
                    pendingJump.current = null;
                    setView("files");
                    lastTopicButton.current = event.currentTarget;
                    setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
                  }}
                >
                  <span>{t("nav.files")}</span>
                </button>
                {topicSession !== null && (
                  <button
                    type="button"
                    aria-pressed={view === "attention"}
                    aria-current={view === "attention" ? "page" : undefined}
                    onClick={(event) => {
                      pendingJump.current = null;
                      setAttentionAll(false);
                      setView("attention");
                      lastTopicButton.current = event.currentTarget;
                      setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
                    }}
                  >
                    <span>{t("nav.attention")}</span>
                  </button>
                )}
                <h2 className="topics-heading">{t("nav.topics")}</h2>
                {topicLayout ? (
                  <TopicList
                    topics={listedVisibleTopics}
                    loadedTopics={searchRead}
                    pinnedTopics={new Set(topicPreferences.pin)}
                    preferenceFlags={topicPreferenceFlags}
                    unreadCounts={unreadCounts}
                    onTogglePreference={changeTopicPreference}
                    onLoadAll={() => {
                      setSearchLoadRequest((request) => request + 1);
                    }}
                    selected={topic}
                    pressed={view === "chat" ? topic : null}
                    closedOpen={closedOpen}
                    onClosedOpenChange={setClosedOpen}
                    onSelect={openTopic}
                  />
                ) : (
                  visibleLegacyTopics.flatMap((summary) => {
                    const unread = unreadCounts.get(summary.topic);
                    return [
                      <button
                        key={summary.topic}
                        type="button"
                        className="topic-entry-button"
                        aria-pressed={view === "chat" && topic === summary.topic}
                        aria-description={
                          unread === undefined ? undefined : unreadDescription(unread, t)
                        }
                        title={t("topic.label", { topic: summary.topic })}
                        onClick={(event) => {
                          pendingJump.current = null;
                          setView("chat");
                          setTopic(summary.topic);
                          lastTopicButton.current = event.currentTarget;
                          setMobileConversation(window.matchMedia("(max-width: 720px)").matches);
                        }}
                      >
                        <span className="topic-name">
                          {t("topic.label", { topic: summary.topic })}
                        </span>
                        <TopicStateCue flags={topicPreferenceFlags(summary.topic)} />
                        <span className="count">{summary.count}</span>
                        {unread !== undefined && (
                          <span
                            className="count"
                            data-count={unreadBadgeText(unread)}
                            aria-hidden="true"
                          />
                        )}
                        {summary.fresh > 0 && (
                          <span className="fresh">{t("nav.fresh", { count: summary.fresh })}</span>
                        )}
                      </button>,
                      <TopicPreferencesMenu
                        key={`${summary.topic}:preferences`}
                        topic={summary.topic}
                        flags={topicPreferenceFlags(summary.topic)}
                        onToggle={(list, on) => {
                          changeTopicPreference(summary.topic, list, on);
                        }}
                      />,
                    ];
                  })
                )}
                {hiddenTopics.length > 0 && (
                  <details
                    className="hidden-topics"
                    open={hiddenOpen}
                    onToggle={(event) => {
                      setHiddenOpen(event.currentTarget.open);
                    }}
                  >
                    <summary>{t("topic.hiddenCount", { count: hiddenTopics.length })}</summary>
                    {hiddenTopics.map((summary) => (
                      <div key={summary.name} className="hidden-topic-row">
                        <button
                          type="button"
                          onClick={(event) => {
                            if (topicLayout) {
                              openTopic(summary, event.currentTarget);
                            } else {
                              pendingJump.current = null;
                              setView("chat");
                              setTopic(summary.name);
                              lastTopicButton.current = event.currentTarget;
                              setMobileConversation(
                                window.matchMedia("(max-width: 720px)").matches,
                              );
                            }
                          }}
                        >
                          {t("topic.label", { topic: summary.name })}
                        </button>
                        <button
                          type="button"
                          className="hidden-topic-restore"
                          onClick={() => {
                            changeTopicPreference(summary.name, "hide", false);
                          }}
                        >
                          {t("topic.restore", { topic: summary.name })}
                        </button>
                        <TopicPreferencesMenu
                          topic={summary.name}
                          flags={topicPreferenceFlags(summary.name)}
                          onToggle={(list, on) => {
                            changeTopicPreference(summary.name, list, on);
                          }}
                        />
                      </div>
                    ))}
                  </details>
                )}
              </nav>
            </aside>
          </div>
          <div
            className="pane-frame conversation-frame"
            data-mobile-view={mobileConversation ? "conversation" : "topics"}
          >
            <main
              className="conversation"
              aria-labelledby="conversation-heading"
              tabIndex={0}
              ref={setMessagePane}
            >
              <TopicBar
                toolbar={phoneConversation ? toolbar : null}
                className={
                  view === "questions" || view === "files" || view === "attention"
                    ? "content-column-bar"
                    : undefined
                }
                headingClass={
                  view === "questions" || view === "files" || view === "attention"
                    ? "content-column-heading"
                    : topicLayout && topic !== null
                      ? "topic-heading"
                      : undefined
                }
                headingRef={conversationHeading}
                onBack={() => {
                  setMobileConversation(false);
                }}
                menu={narrow && view === "chat" ? range : null}
                heading={
                  <>
                    {view === "questions"
                      ? t("heading.questions")
                      : view === "attention"
                        ? t("heading.attention")
                        : view === "files"
                          ? filesTopic === null
                            ? t("heading.files")
                            : t("heading.filesIn", { topic: filesTopic })
                          : topic === null
                            ? t("heading.all")
                            : `#${topic}`}
                  </>
                }
              />
              {topicLayout && view === "chat" && loadedTopics.length === 0 && (
                <p className="topic-prompt">{t("topic.selectPrompt")}</p>
              )}
              {showingAll && (allLoading || closedHidden) && (
                <p className="all-status" role="status">
                  {allLoading
                    ? t("all.loading", { done: allDone, total: allTotal })
                    : t("all.closedNote")}
                </p>
              )}
              {view === "questions" && (
                <QuestionsView
                  groups={shownGroups}
                  filter={
                    activeFilter === null
                      ? null
                      : {
                          label: filterLabel(activeFilter),
                          onClear: () => {
                            setQuestionsNode({ open: questionsNode.open, filter: null });
                          },
                        }
                  }
                  people={people}
                  now={now}
                  rosterKnown={snapshot.rosterKnown}
                  expansionChoices={questionExpansions}
                  onExpansionChange={changeQuestionExpansion}
                  onOpen={openQuestion}
                />
              )}
              {view === "attention" && (
                <AttentionView
                  attention={attention}
                  updatedAt={attentionUpdatedAt}
                  loading={attentionLoading}
                  topicCount={availableTopics.filter((summary) => summary.status === "open").length}
                  legacy={!topicLayout}
                  hasFollowed={topicPreferences.follow.length > 0}
                  onLoadAll={() => {
                    setAttentionAll(true);
                  }}
                  onOpenItem={openAttentionItem}
                  onOpenMessage={openAttentionMessage}
                />
              )}
              {(!narrow || view === "files") && range}
              {view !== "questions" && selectedLoader !== null && paging.hasOlder && (
                <button
                  type="button"
                  className="older"
                  disabled={busy || retryingAfterLimit}
                  onClick={() => {
                    run(() => selectedLoader.loadOlder(), 0, "load-older");
                  }}
                >
                  {t("nav.loadOlder")}
                </button>
              )}
              {view === "files" && (
                <FilesView
                  messages={messages}
                  context={attachments}
                  people={people}
                  selectedTopic={topic}
                  scope={filesTopic}
                  onScopeChange={setFilesTopic}
                  hasOlder={filesHasOlder}
                />
              )}
              {view === "chat" && (
                <ChatView
                  rows={rows}
                  showTopic={topic === null}
                  loading={allLoading}
                  people={people}
                  attachments={attachments}
                  earlier={{
                    // Ids start with their timestamp, so a parent that sorts before the oldest loaded
                    // message is older than the loaded range.
                    beforeId: paging.hasOlder ? (pagedMessages[0]?.id ?? null) : null,
                    disabled: busy || retryingAfterLimit,
                    onLoad: () => {
                      if (selectedLoader !== null) {
                        run(() => selectedLoader.loadOlder(), 0, "load-older");
                      }
                    },
                  }}
                />
              )}
            </main>
            {view === "chat" && (
              <a
                className="jump-to-latest"
                data-mobile-view={mobileConversation ? "conversation" : "topics"}
                href="#latest-message"
              >
                {t("nav.jumpLatest")}
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
