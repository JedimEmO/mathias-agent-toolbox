---
name: adversarial-plan-review
description: Use when the user asks for a plan, design or implementation approach to be reviewed, red-teamed or agreed with another agent or model before it is built, such as Codex, Claude or another agent CLI, or when continuing such a review. Covers writing the plan as a file, briefing the peer read-only, resuming its thread across rounds, and ruling on its findings. Not for ordinary planning when nobody asked for a second model, and not for routine review of a finished diff.
---

# Adversarial plan review

A plan written and checked by one model shares that model's blind spots.
A second agent on another harness finds what the first missed,
but only when it is briefed to break the plan, not to approve it,
and only when the host still makes the decisions.

The cycle is short: write the plan, brief the peer, run it, rule on what it found.
One review per plan is the default; a second round is the exception.

## Roles

You, the host, own the plan and every ruling on it.
The peer audits: it reads the code, attacks the plan, and says what breaks.
The user owns the product, so the peer's agreement is never the user's approval.
A finding that changes scope, cost, or behaviour the user would notice goes to the user.

The peer's job is to keep the plan sound and on track with the larger goal.
It is not a gate on every line.
Asked to gate, it keeps finding smaller things, and each round costs a rebuild and an hour.

## 1. Write the plan first

The plan is a file, so the peer reads exactly what you mean and later rounds can refer to it.
Keep a slice to about one page, and split it when it grows.

- The problem, with its evidence: a log line, a measurement, a failing case.
- The decisions, each with its reason.
- The changes per file or component, and what the plan leaves alone.
- The small tests: unit tests, a command, one case by hand.
- The real test, with its expected outcome written before it runs.
- The questions you want the peer's view on.

Each revision gets a new file name, `plan.md`, then `plan-2.md`.
A file someone has reviewed is never rewritten in place.

## 2. Brief the peer

`references/brief.md` has the templates and an example. The parts that matter:

- Point at files; do not paste them. The peer reads the repository itself, read-only.
- Match the scope to the question. A design question gets the whole design and its spec;
  a narrow brief gets a narrow review.
- Ask it to break the plan: failure scenarios with concrete inputs and order of events,
  ownership and lifecycle, concurrency, partial failure, and what the tests would not catch.
  When the work touches security, authorization, migrations or data integrity, name those too.
- Ask for the verdict first, then findings, each with a `file:line` or plan section,
  the failure it causes, and a change concrete enough to apply without another round.
- Ask it to mark each finding as a blocker or a follow-up, and to leave out praise.
- Name your open questions, so it answers them and not only what it noticed.
- Never put a secret in a brief; it goes to another vendor's service.

## 3. Run it

`scripts/peer.mjs` is in this skill's directory, written `<skill-dir>` below.
It sends the brief to another harness read-only, waits for the answer, and saves it.
It needs Node.js on Linux or macOS, and the peer's CLI, logged in.

```bash
node <skill-dir>/scripts/peer.mjs --peer codex --thread retries --cwd . \
  --brief review/brief-1.md --out review/answer-1.md
```

It prints where the answer is and its first line, which should be the verdict.
Run it in the background when the harness allows; a careful review takes 5 to 30 minutes.
For `codex` and `claude` it returns once the peer's turn has finished, even if the process lingers.
It refuses to overwrite an earlier round's answer, so give each round its own file name.

Use the peer the user named. Otherwise choose one on another model than yours:
from Claude ask `codex`, from Codex ask `claude`.
`--peer cmd` takes any CLI that reads the brief on stdin and prints the answer, and must exit.
The script cannot make that CLI read-only; the command has to.
`references/harnesses.md` has each harness's flags, and how read-only is enforced.

A thread is one conversation with the peer, named with `--thread` and kept in `peer-threads.json` next to `--out`.
Later calls with the same name resume it, so the peer remembers what it said and what you decided.
Use one thread per design.
When the script says a thread cannot be resumed, or the peer is a `cmd` with no memory,
pass `--new` with a brief that points at the earlier briefs, answers and rulings.

Keep the brief and answer of every round as files, numbered by round.
They are the record of what was agreed.

## 4. Rule on the findings

Read every finding, and check its claim against the code before acting on it.
The peer is often right and sometimes confidently wrong.
Then give each finding one ruling:

- Take it as written.
- Take a simpler version, and say what it is and why it is enough.
- Defer it as a follow-up, named, with where it will be done.
- Reject it, with the reason you checked.

Write the rulings into the next revision of the plan, under a section named after the round.
Then build it when building is already agreed; a request to discuss a design ends with the agreed plan.

Do not forward the peer's list unread to an implementer, and do not start a round to settle
what you can decide yourself. Both turn the review into a relay.

## 5. Rounds

One review of the plan is the default.
A second round is for rulings that changed the design, whatever the verdict's wording.
Send the new revision and your rulings, and ask whether they close the blockers
and whether the revision brings in a failure of its own; the rest is not reviewed again.

Stop at two rounds. Running out of rounds is not agreement.
A blocker you accept after the last round, you fix, and you test the fix yourself.
A blocker you dispute stops that part of the plan, and goes to the user
with both positions in a few lines and your recommendation.
The user can ask for another round.

After the build, review the code yourself, and fix small, clear defects without a round.
Send code to the peer only when the design changed during the build,
or when a change can lose data, crash, race, or weaken security.
Then ask whether the plan's points were done, not for a fresh design review.

## Pitfalls

- A brief that asks whether the plan is fine gets a yes. Ask what breaks.
- Several small rounds on one change cost more than the change. Rule, fix, move on.
- Read-only has to be enforced by the harness, not asked for in the brief.
  An approval can lift Codex's sandbox, and inherited MCP servers, rules and hooks act outside it;
  the script turns all of them off, for Claude too.
- A wrapper around a CLI can stay alive after it has answered.
  Waiting for the process to exit can then wait all night; wait for the answer.
- The peer sees only what the brief points at. Missing context reads as a flaw, and the finding is noise.
