// The unread badge of a topic row and the description a reader hears: the exact count while it
// reads short, "99+" past ninety-nine, and a lower bound as "N+" while the index lists only part
// of the ids. The dot stays for a topic whose ids never loaded.

import type { Unread } from "../identity/topic-preferences";
import type { Translate } from "../i18n/LocaleProvider";

/** The badge text: the exact count to 99, "99+" from 100, the bound as "N+", else the dot. */
export function unreadBadgeText(unread: Unread): string {
  if (unread.count === null) {
    if (unread.atLeast === undefined) return "•";
    return unread.atLeast >= 100 ? "99+" : `${String(unread.atLeast)}+`;
  }
  return unread.count >= 100 ? "99+" : String(unread.count);
}

/** The accessible description of the badge: how many messages are waiting, or that they are. */
export function unreadDescription(unread: Unread, t: Translate): string {
  if (unread.count === null) {
    if (unread.atLeast === undefined) return t("topic.unreadUnknown");
    return t("topic.atLeastUnread", { count: unread.atLeast });
  }
  if (unread.count >= 100) return t("topic.moreThan99Unread");
  return t("topic.unread", { count: unread.count });
}
