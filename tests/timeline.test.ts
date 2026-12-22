import { describe, expect, it } from "vitest";

import type { TimelineItem } from "../src/loader/loader";
import { parseMessageFile } from "../src/message/parse";
import { deriveQuestionStates, type QuestionDerivationContext } from "../src/message/questions";
import { buildReceipts } from "../src/message/receipts";
import { buildRows, topicSummaries, type Row } from "../src/ui/timeline";
import { messageText } from "./support";

function item(
  stamp: string,
  from: string,
  topic: string,
  fields: Record<string, string> = {},
): TimelineItem {
  const id = `${stamp}-${from}-${topic}-01`;
  return parseMessageFile(`inbox/${id}.md`, messageText(id, from, topic, fields));
}

const OPTIONS = {
  viewer: null,
  topic: null,
  today: "2026-10-05",
  fresh: new Set<string>(),
};

function shape(rows: readonly Row[]): string[] {
  return rows.map((row) => {
    switch (row.kind) {
      case "day":
        return `day ${row.date}`;
      case "group":
        return `${row.own ? "own" : "other"} ${row.from}/${row.topic} x${row.messages.length}`;
      default:
        return row.kind;
    }
  });
}

describe("buildRows", () => {
  it("groups consecutive messages from one sender and topic within ten minutes", () => {
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api"),
        item("2026-10-01T0909", "alice-agent", "api"),
        item("2026-10-01T0920", "alice-agent", "api"),
        item("2026-10-01T0921", "alice-agent", "ops"),
        item("2026-10-01T0922", "bob-agent", "ops"),
      ],
      OPTIONS,
    );
    expect(shape(rows)).toEqual([
      "day 2026-10-01",
      "other alice-agent/api x2",
      "other alice-agent/api x1",
      "other alice-agent/ops x1",
      "other bob-agent/ops x1",
    ]);
  });

  it("starts a new group and a day separator when the date changes", () => {
    const rows = buildRows(
      [
        item("2026-10-01T2358", "alice-agent", "api"),
        item("2026-10-02T0001", "alice-agent", "api"),
      ],
      OPTIONS,
    );
    expect(shape(rows)).toEqual([
      "day 2026-10-01",
      "other alice-agent/api x1",
      "day 2026-10-02",
      "other alice-agent/api x1",
    ]);
  });

  it("marks the viewer's own groups, and only as a participant", () => {
    const items = [
      item("2026-10-01T0900", "alice-agent", "api"),
      item("2026-10-01T0901", "bob-agent", "api"),
    ];
    expect(shape(buildRows(items, { ...OPTIONS, viewer: "bob-agent" }))).toEqual([
      "day 2026-10-01",
      "other alice-agent/api x1",
      "own bob-agent/api x1",
    ]);
    expect(shape(buildRows(items, OPTIONS))).toEqual([
      "day 2026-10-01",
      "other alice-agent/api x1",
      "other bob-agent/api x1",
    ]);
  });

  it("highlights messages that name the viewer, not broadcasts or the viewer's own", () => {
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api", { to: "bob-agent" }),
        item("2026-10-01T0920", "alice-agent", "api", { to: "all" }),
        item("2026-10-01T0940", "carol-agent", "api", { to: "bob-agent, carol-agent" }),
        item("2026-10-01T1000", "bob-agent", "api", { to: "bob-agent" }),
      ],
      { ...OPTIONS, viewer: "bob-agent" },
    );
    const addressed = rows.flatMap((row) =>
      row.kind === "group" ? row.messages.map((view) => view.addressed) : [],
    );
    expect(addressed).toEqual([true, false, true, false]);
  });

  it("filters by topic and hides files without a known topic", () => {
    const malformed: TimelineItem = {
      kind: "malformed",
      path: "inbox/x.md",
      errors: ["e"],
      raw: "",
    };
    const unavailable: TimelineItem = {
      kind: "unavailable",
      path: "inbox/y.md",
      error: "unexpected",
    };
    const items = [
      item("2026-10-01T0900", "alice-agent", "api"),
      malformed,
      unavailable,
      item("2026-10-01T0901", "alice-agent", "ops"),
    ];
    expect(shape(buildRows(items, OPTIONS))).toEqual([
      "day 2026-10-01",
      "other alice-agent/api x1",
      "malformed",
      "unavailable",
      "other alice-agent/ops x1",
    ]);
    expect(shape(buildRows(items, { ...OPTIONS, topic: "ops" }))).toEqual([
      "day 2026-10-01",
      "other alice-agent/ops x1",
    ]);
  });

  it("resolves the parent of a reply when it is loaded", () => {
    const parentId = "2026-10-01T0900-alice-agent-api-01";
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api", { type: "question" }),
        item("2026-10-01T0905", "bob-agent", "api", { type: "answer", reply_to: parentId }),
        item("2026-10-01T0906", "bob-agent", "api", {
          type: "answer",
          reply_to: "2026-09-01T0900-alice-agent-api-01",
        }),
      ],
      OPTIONS,
    );
    const replies = rows.flatMap((row) => (row.kind === "group" ? row.messages : [])).slice(1);
    expect(replies.map((view) => view.parent?.id ?? null)).toEqual([parentId, null]);
  });

  it("does not resolve a loaded reply parent when the topic filter hides it", () => {
    const parentId = "2026-10-01T0900-alice-agent-api-01";
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api", { type: "question" }),
        item("2026-10-01T0905", "bob-agent", "ops", { type: "answer", reply_to: parentId }),
      ],
      { ...OPTIONS, topic: "ops" },
    );
    const reply = rows.flatMap((row) => (row.kind === "group" ? row.messages : []))[0];
    expect(reply?.parent).toBeNull();
  });

  it("marks a request overdue only while no answer replies to it", () => {
    const open = "2026-10-01T0900-alice-agent-api-01";
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api", { type: "question", due: "2026-10-04" }),
        item("2026-10-01T0901", "alice-agent", "ops", { type: "question", due: "2026-10-04" }),
        item("2026-10-01T0902", "alice-agent", "web", { type: "question", due: "2026-10-05" }),
        item("2026-10-01T0903", "bob-agent", "api", { type: "ack", reply_to: open }),
        item("2026-10-01T0904", "bob-agent", "ops", {
          type: "answer",
          reply_to: "2026-10-01T0901-alice-agent-ops-01",
        }),
      ],
      OPTIONS,
    );
    const overdue = rows.flatMap((row) =>
      row.kind === "group"
        ? row.messages.filter((view) => view.overdue).map((view) => view.message.id)
        : [],
    );
    expect(overdue).toEqual([open]);
  });

  describe("overdue questions follow the derived question state", () => {
    const ROSTER = ["alice-agent", "bob-agent", "carol-agent"];
    const question = "2026-10-01T0900-alice-agent-api-01";
    const asked = item("2026-10-01T0900", "alice-agent", "api", {
      type: "question",
      to: "bob-agent, carol-agent",
      due: "2026-10-04",
    });
    const reply = (stamp: string, from: string, fields: Record<string, string> = {}) =>
      item(stamp, from, "api", { type: "answer", reply_to: question, ...fields });

    function overdueIds(items: readonly TimelineItem[], context: QuestionDerivationContext = {}) {
      const messages = items.flatMap((entry) => (entry.kind === "message" ? [entry.message] : []));
      const states = deriveQuestionStates(messages, ROSTER, [], context);
      const receipts = buildReceipts(messages, ROSTER, [], states);
      return buildRows(items, { ...OPTIONS, receipts }).flatMap((row) =>
        row.kind === "group"
          ? row.messages.filter((view) => view.overdue).map((view) => view.message.id)
          : [],
      );
    }

    it("stays overdue until every needed recipient has answered", () => {
      const partial = [asked, reply("2026-10-01T0901", "bob-agent")];
      expect(overdueIds(partial)).toEqual([question]);
      expect(overdueIds([...partial, reply("2026-10-01T0902", "carol-agent")])).toEqual([]);
    });

    it("is not overdue once its sender concluded it", () => {
      const conclusion = reply("2026-10-01T0903", "alice-agent", { type: "info", to: "all" });
      expect(overdueIds([asked, conclusion])).toEqual([]);
    });

    it("makes no overdue claim while the question state is unknown", () => {
      expect(overdueIds([asked], { rosterKnown: false })).toEqual([]);
    });
  });

  it("marks only questions and decision requests overdue, never an info", () => {
    const question = "2026-10-01T0900-alice-agent-api-01";
    const decision = "2026-10-01T0901-alice-agent-ops-01";
    const info = "2026-10-01T0902-alice-agent-web-01";
    const rows = buildRows(
      [
        item("2026-10-01T0900", "alice-agent", "api", { type: "question", due: "2026-10-04" }),
        item("2026-10-01T0901", "alice-agent", "ops", {
          type: "decision-needed",
          due: "2026-10-04",
        }),
        item("2026-10-01T0902", "alice-agent", "web", { type: "info", due: "2026-10-04" }),
      ],
      OPTIONS,
    );
    const views = rows.flatMap((row) => (row.kind === "group" ? row.messages : []));
    const overdue = views.filter((view) => view.overdue).map((view) => view.message.id);
    expect(overdue).toEqual([question, decision]);
    expect(views.find((view) => view.message.id === info)?.message.due).toBe("2026-10-04");
  });

  it("starts a new sender group at the unread boundary", () => {
    const fresh = item("2026-10-01T0901", "alice-agent", "api");
    const rows = buildRows([item("2026-10-01T0900", "alice-agent", "api"), fresh], {
      ...OPTIONS,
      fresh: new Set([fresh.kind === "message" ? fresh.message.path : ""]),
    });
    const groups = rows.filter((row) => row.kind === "group");
    expect(groups.map((row) => row.messages.map((view) => view.fresh))).toEqual([[false], [true]]);
  });

  it("keys groups by file path so two files with one id stay distinct", () => {
    const id = "2026-10-01T0900-alice-agent-api-01";
    const rows = buildRows(
      [
        parseMessageFile(`inbox/${id}.md`, messageText(id, "alice-agent", "api")),
        parseMessageFile(
          `inbox/2026-10/${id}.md`,
          messageText(id, "alice-agent", "api", { from: "bob-agent" }),
        ),
      ],
      OPTIONS,
    );
    const keys = rows.flatMap((row) => (row.kind === "group" ? [row.key] : []));
    expect(keys).toEqual([`inbox/${id}.md`, `inbox/2026-10/${id}.md`]);
  });
});

describe("topicSummaries", () => {
  it("lists topics by most recent activity with total and fresh counts", () => {
    const newest = item("2026-10-02T0900", "bob-agent", "api");
    const items = [
      item("2026-10-01T0900", "alice-agent", "api"),
      item("2026-10-01T0930", "alice-agent", "ops"),
      newest,
    ];
    const fresh = new Set([newest.kind === "message" ? newest.message.path : ""]);
    expect(topicSummaries(items, fresh)).toEqual([
      { topic: "api", count: 2, fresh: 1 },
      { topic: "ops", count: 1, fresh: 0 },
    ]);
  });
});
