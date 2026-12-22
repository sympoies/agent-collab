// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Loader } from "../src/loader/loader";
import { DemoSnapshotSource, parseDemoSnapshot } from "../src/settings/demo-snapshot";
import { App } from "../src/ui/App";
import { ThemeProvider } from "../src/ui/ThemeProvider";
import { messageText } from "./support";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROSTER = ["alice-agent", "bob-agent"];

interface Entry {
  readonly topic: string;
  readonly stamp: string;
  readonly from?: string;
  readonly legacy?: boolean;
  readonly fields?: Record<string, string>;
}

const idOf = ({ topic, stamp, from = "alice-agent" }: Entry) => `${stamp}-${from}-${topic}-01`;

/**
 * A snapshot shaped like the live demo: topic folders, a legacy inbox, and more history than the
 * first page holds, so older months stay unlisted.
 */
function snapshot(entries: readonly Entry[]) {
  const files = entries.map((entry) => {
    const id = idOf(entry);
    const inbox = entry.legacy === true ? "inbox" : `topics/${entry.topic}/inbox`;
    return {
      path: `${inbox}/${id.slice(0, 7)}/${id}.md`,
      text: messageText(id, entry.from ?? "alice-agent", entry.topic, entry.fields),
    };
  });
  const marker = `collab-protocol: 1\ninbox-layout: topic\nparticipants: ${ROSTER.join(", ")}\n`;
  const parsed = parseDemoSnapshot(
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: "2026-11-10T08:00:00.000Z",
      revision: "tree",
      files: [{ path: ".agent-collab", text: marker }, ...files],
    }),
  );
  if (parsed === null) throw new Error("the snapshot fixture is not valid");
  return parsed;
}

const ask = (topic: string, stamp: string, due: string, legacy = false): Entry => ({
  topic,
  stamp,
  legacy,
  fields: { type: "question", to: "bob-agent", due },
});

describe("overdue marks in the live demo", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    window.location.hash = "";
  });

  it("marks exactly the unanswered questions past their date while older months are unread", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 12, 0));
    const answered = ask("api", "2026-10-08T1000", "2026-10-14");
    const open = [
      ask("api", "2026-10-14T1500", "2026-10-16"),
      ask("ops", "2026-10-21T0930", "2026-10-25"),
      ask("release", "2026-11-03T1530", "2026-11-07", true),
    ];
    const notYetDue = ask("ops", "2026-11-04T0900", "2026-11-30");
    const history = Array.from({ length: 60 }, (_, n): Entry => {
      const day = String((n % 28) + 1).padStart(2, "0");
      const topic = ["api", "ops", "release"][n % 3] as string;
      return {
        topic,
        stamp: `2026-${n < 30 ? "08" : "10"}-${day}T08${String(n).padStart(2, "0")}`,
      };
    });
    const loader = new Loader(
      new DemoSnapshotSource(
        snapshot([
          ...history,
          answered,
          {
            topic: "api",
            stamp: "2026-10-09T1000",
            from: "bob-agent",
            fields: { type: "answer", to: "alice-agent", reply_to: idOf(answered) },
          },
          ...open,
          notYetDue,
        ]),
      ),
      { pageSize: 30 },
    );
    await loader.open();
    expect(loader.getSnapshot().hasOlder).toBe(true);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <ThemeProvider storage={{ getItem: () => null, setItem: () => undefined }}>
          <App
            loader={loader}
            title="Live demo"
            selfNames={new Set()}
            identity={{ storage: null, key: "test" }}
            notice={null}
            onOpenSettings={() => undefined}
          />
        </ThemeProvider>,
      );
      await Promise.resolve();
    });
    const marks = Object.fromEntries(
      [...host.querySelectorAll<HTMLElement>("article")].flatMap((article) => {
        const due = article.querySelector<HTMLElement>("p.due");
        return due === null ? [] : [[article.id.replace(/^msg-/, ""), due.dataset.overdue]];
      }),
    );
    expect(marks).toEqual({
      [idOf(answered)]: "false",
      ...Object.fromEntries(open.map((entry) => [idOf(entry), "true"])),
      [idOf(notYetDue)]: "false",
    });
    expect(host.textContent).not.toContain("Answers are unknown");
    act(() => {
      root.unmount();
    });
  });
});
