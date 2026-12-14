// What the main page and the local folder document share when a folder is picked, remembered and
// opened. The main page only picks and remembers; the local document opens (src/ui/LocalRoot.tsx).

import {
  EMPTY_PREFERENCES,
  writePreferences,
  type PreferenceStorage,
} from "../identity/preferences";
import { writeViewState } from "../identity/view-state";
import { Loader, SetupError } from "../loader/loader";
import { TopicSession } from "../loader/topic-session";
import type { MessageRef } from "../i18n/translate";
import type { FolderMemory, RememberedFolder } from "../source/folder-memory";
import type { LocalFolderOpen } from "../source/local-folder-open";
import { SourceError, type MessageSource } from "../source/types";

/**
 * Reads a source's layout before showing it: a repository in the topic layout opens as a topic
 * list and loads no message yet, any other loads its newest page at once, so the error of an
 * unreadable repository reaches the caller before a viewer is shown.
 */
export async function openRepository(
  source: MessageSource,
): Promise<{ readonly loader: Loader; readonly session: TopicSession }> {
  const loader = new Loader(source);
  const session = new TopicSession(source);
  await session.open();
  if (session.inboxLayout !== "topic") await loader.openWithHead(session.currentHead);
  return { loader, session };
}

/** A failure to pick a folder: a cancelled picker and a refused folder reject alike. */
export function pickFailure(error: unknown): MessageRef {
  // Cancelling and a refused sensitive folder both reject; the reason is never shown. A page the
  // browser does not trust with folders is told apart from a cancelled picker.
  if (error instanceof DOMException && error.name === "SecurityError")
    return { key: "local.blocked" };
  if (error instanceof SourceError && error.kind === "too-large") return { key: "local.tooLarge" };
  return { key: "local.noFolder" };
}

/** A folder that was picked or remembered but cannot be read as a clone. */
export function readFailure(error: unknown): MessageRef {
  return error instanceof SetupError
    ? { key: "local.notClone" }
    : error instanceof SourceError && error.kind === "too-large"
      ? { key: "local.tooLarge" }
      : { key: "local.unreadable" };
}

/** How long the page waits for the remembered folder before it opens as if none were kept. */
export const FOLDER_LOAD_MS = 2000;

/** The remembered folder, or null when the store says none or does not answer in time. */
export function loadWithin(memory: FolderMemory, ms: number): Promise<RememberedFolder | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, ms);
    void memory.load().then(
      (found) => {
        clearTimeout(timer);
        resolve(found);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** A remembered folder opens like a picked one; asking for it again is the reader's choice. */
export const reopened = (found: RememberedFolder): LocalFolderOpen => ({
  ...found.open(),
  remember: () => Promise.resolve(),
});

/**
 * Whether the local document opens the remembered folder without a click: it was the last viewer
 * and the browser still grants read permission. Never prompts.
 */
export async function opensOnLoad(found: RememberedFolder | null): Promise<boolean> {
  return found?.active === true && (await found.permission()) === "granted";
}

/**
 * Forgets the folder record and, with it, the choices made in that folder. Another tab may have
 * replaced the record since this page loaded it: only the folder that was deleted is reset.
 */
export async function forgetFolder(
  memory: FolderMemory,
  storage: PreferenceStorage | null,
  name: string,
): Promise<boolean> {
  if (!(await memory.forget(name))) return false;
  writePreferences(storage, `local:${name}`, EMPTY_PREFERENCES);
  writeViewState(storage, `local:${name}`, { view: "chat", topic: null, conversation: false });
  return true;
}
