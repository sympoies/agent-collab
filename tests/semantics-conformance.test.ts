// Shared semantics conformance fixtures (format version 1) from the template repository, vendored
// in fixtures/conformance/semantics/ (pin and bump steps in PIN.md there). The viewer must agree
// with the command line tool on every fixture, including the ones marked `known_gap`.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseMessageFile } from "../src/message/parse";
import { deriveQuestionStates, type QuestionStatus } from "../src/message/questions";
import { buildReceipts } from "../src/message/receipts";
import type { Message } from "../src/message/types";
import { buildRows } from "../src/ui/timeline";

const DIR = join(import.meta.dirname, "../fixtures/conformance/semantics");

interface FixtureMessage {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly reply_to: string;
  readonly replies?: string;
  readonly needs: string;
  readonly due: string;
  readonly topic: string;
  readonly body: readonly string[];
  readonly body_line_count: number;
}

interface Fixture {
  readonly format_version: number;
  readonly name: string;
  readonly known_gap?: string;
  readonly roster: readonly string[];
  readonly former_participants?: readonly string[];
  readonly messages: readonly FixtureMessage[];
  readonly expected: {
    readonly question_states: Readonly<Record<string, string>>;
    readonly owed: Readonly<Record<string, readonly string[]>>;
    readonly open_sections: Readonly<Record<string, readonly string[]>>;
  };
}

const FILES = readdirSync(DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();

function load(file: string): Fixture {
  return JSON.parse(readFileSync(join(DIR, file), "utf8")) as Fixture;
}

/** Write the record as a message file and read it back through the viewer's own parser. */
function materialize(record: FixtureMessage): Message {
  const text = [
    "---",
    `id: ${record.id}`,
    `from: ${record.from}`,
    `to: ${record.to}`,
    `topic: ${record.topic}`,
    `type: ${record.type}`,
    `reply_to: ${record.reply_to}`,
    ...(record.replies === undefined ? [] : [`replies: ${record.replies}`]),
    "refs:",
    `needs: ${record.needs}`,
    `due: ${record.due}`,
    "---",
    ...record.body,
  ].join("\n");
  const parsed = parseMessageFile(`inbox/${record.id.slice(0, 7)}/${record.id}.md`, text);
  if (parsed.kind !== "message") throw new Error(`${record.id}: ${parsed.errors.join("; ")}`);
  return parsed.message;
}

interface Expected {
  readonly state: QuestionStatus;
  readonly progress: { readonly answered: number; readonly target: number } | null;
}

/**
 * Fixture README mapping: "concluded" is concluded; otherwise the trailing "N/M answered" (the CLI
 * may prefix per-recipient status) is open below its target and answered at or above it.
 */
function expectedState(rendered: string): Expected {
  if (rendered === "concluded") return { state: "concluded", progress: null };
  const match = /(\d+)\/(\d+) answered\)?$/.exec(rendered);
  if (match === null) throw new Error(`unrecognised question state: ${rendered}`);
  const answered = Number(match[1]);
  const target = Number(match[2]);
  return { state: answered < target ? "open" : "answered", progress: { answered, target } };
}

function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function derive(fixture: Fixture) {
  const messages = fixture.messages.map(materialize);
  const states = deriveQuestionStates(messages, fixture.roster, fixture.former_participants ?? [], {
    rosterKnown: true,
    incompleteTopics: {},
  });
  return { messages, states };
}

describe("semantics conformance fixtures", () => {
  it("vendors format version 1 fixtures", () => {
    expect(FILES.length).toBeGreaterThan(0);
    for (const file of FILES) {
      const fixture = load(file);
      expect(fixture.format_version, file).toBe(1);
      expect(`${fixture.name}.json`).toBe(file);
      for (const record of fixture.messages) {
        expect(record.body.length, record.id).toBe(record.body_line_count);
      }
    }
  });

  describe.each(FILES)("%s", (file) => {
    const fixture = load(file);
    const { messages, states } = derive(fixture);

    // known_gap fixtures keep every assertion: they pin the current result for invalid history.
    it("question states match", () => {
      const actual = Object.fromEntries(
        states.map((item) => [
          item.question.id,
          {
            state: item.state,
            progress: item.state === "concluded" ? null : item.progress,
          },
        ]),
      );
      const expected = Object.fromEntries(
        Object.entries(fixture.expected.question_states).map(([id, rendered]) => [
          id,
          expectedState(rendered),
        ]),
      );
      expect(actual).toEqual(expected);
    });

    it("unanswered and concluded open sections match the question states", () => {
      const ids = (state: QuestionStatus) =>
        states
          .filter((item) => item.state === state)
          .map((item) => item.question.id)
          .sort();
      expect(ids("open")).toEqual(fixture.expected.open_sections.unanswered);
      expect(ids("concluded")).toEqual(fixture.expected.open_sections.concluded);
    });

    it("overdue open section matches the timeline's overdue messages", () => {
      const rows = buildRows(
        messages.map((message) => ({ kind: "message" as const, message })),
        {
          viewer: null,
          topic: null,
          today: localDate(new Date()),
          fresh: new Set(),
          receipts: buildReceipts(
            messages,
            fixture.roster,
            fixture.former_participants ?? [],
            states,
          ),
        },
      );
      const overdue = rows
        .flatMap((row) => (row.kind === "group" ? row.messages : []))
        .filter((view) => view.overdue)
        .map((view) => view.message.id)
        .sort();
      expect(overdue).toEqual(fixture.expected.open_sections.overdue);
    });
  });

  it("a question to a former participant only is answered at 0/0", () => {
    // Edge case called out in sympoies/agent-collab#134: no eligible answerer remains, so the
    // target is 0 and the question counts as answered rather than staying open forever.
    const { states } = derive(load("former-recipient.json"));
    expect(states).toHaveLength(1);
    expect(states[0]?.eligibleAnswerers).toEqual([]);
    expect(states[0]?.progress).toEqual({ answered: 0, target: 0 });
    expect(states[0]?.state).toBe("answered");
  });
});
