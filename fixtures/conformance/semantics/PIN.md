# Pinned semantics fixtures

Vendored copy of `conformance/semantics/` from
[sympoies/agent-collab-template](https://github.com/sympoies/agent-collab-template) at commit
`6ea48d425bdd4b8d4e6ad90a0f00cd44e58db5bf` (format version 1). `README.md` and the JSON files
are unchanged copies; `tests/semantics-conformance.test.ts` runs every JSON file here.

## What the viewer checks

- `question_states`: compared with `deriveQuestionStates`, using the mapping in `README.md`
  (state and progress).
- `open_sections.unanswered`, `open_sections.concluded`: compared with the derived question
  states.
- `open_sections.overdue`: compared with the timeline's overdue messages (today's local date).

`owed`, `open_sections.awaiting_ack` and `open_sections.undecided` are not compared: the viewer
does not derive them. It shows the command line tool's own `open.md` for those.

## Bumping the pin

1. Pick the template commit and copy its `conformance/semantics/` files over this directory
   (keep this file).
2. Update the commit above.
3. Run `pnpm test`. A failure is a real disagreement: fix the viewer, or report it on the
   template repository if the expected value looks wrong. Do not edit the vendored files here.
