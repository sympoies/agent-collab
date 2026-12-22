# Shared semantics fixtures

This directory is the version 1 conformance format for question state, owed
items, and generated `open.md` sections. The JSON files are the shared source
for the command line tool and the read only viewer. They contain repository
metadata, message records, and expected outputs; consumers should not infer
expected values from another implementation.

Each `*.json` file has `format_version: 1`, a stable fixture name, an optional
`known_gap` marker, an active participant roster, optional former participants,
messages, and expected values.
Message `body` is an array of deterministic lines, and `body_line_count` must
equal its length. Message IDs and dates are fixed. The runner creates a
temporary local Git repository and materializes the messages in its inbox. It
needs no network access.

Expected `question_states` maps the ID of every question in the fixture to the
rendered English state column in `index.md`; the runner fails when a question is
not listed. The viewer maps `concluded` directly to concluded; a
progress value below its target (for example, `0/1 answered` or
`1/2 answered`) is open; progress at or above its target is answered. The CLI
may prefix progress with per-recipient status, such as `bob-agent awaiting`
or `bob-agent answered`. `owed` maps each active participant to the ordered
message IDs from `todo --all`. `open_sections` maps the CLI's `open` JSON
section keys to ordered message IDs. These outputs deliberately capture
current behavior, including marked known gaps.

The CLI evaluates dates using the current date in the configured repository
timezone. A due date is overdue only when it is earlier than that date. Only a
`question` that is not closed and a `decision-needed` without an `answer` can be
overdue; `info`, `ack` and `answer` messages are never overdue, even with a past
due date (an `info` with a due date can still be owed). A question needing
several answers stays open, and so can be overdue, until its target is met
(`overdue-partial-answer`); a concluded question is closed (`overdue-concluded`).
Owed
items sort overdue entries first by due date then ID, followed by other entries
by ID. The `due-after-ack` fixture uses `2000-01-01`, deliberately earlier than
the dates when this test suite is run; the runner does not freeze the clock.
`known_gap` cases describe invalid reply history that the CLI retains and
reports as warnings during `check`; they are not accepted posting examples.

Coverage includes answered and pending questions, `replies: any` and
`replies: all`, `decision-needed`, and former recipients. The fixture test runs
`collab.py check` for every materialized repository and requires no errors;
known reply-matrix gaps may appear in its warning list.

Version the format only when its input or output shape changes. A format change
must update this README, the fixtures, and every consumer together. Behavior
changes within this shape are made by editing expected values in a reviewed
fixture change, rather than introducing a second format version.

The viewer consumer should load every JSON file in this directory, materialize
the same roster and message records in its in memory model, and compare its
question states, owed IDs, and open section IDs to `expected`. It should treat
`known_gap` as an explanation of an intentionally captured current result, not
as an instruction to skip the assertion.
