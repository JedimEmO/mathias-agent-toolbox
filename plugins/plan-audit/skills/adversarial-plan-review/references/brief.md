# Briefs

A brief tells the peer what to read, what to attack, and what shape the answer takes.
It is short, because the peer reads the files itself.

## The first round

```markdown
Round 1, plan review for <slice or feature>.

Read <plans/plan.md>, the plan. Its spec is <docs/spec.md>, sections <...>.
The code it changes is <src/...>; the larger goal it serves is <docs/roadmap.md>.

Your role is to keep this plan sound and on track with that goal, and to break it before we build it.
Try in particular:
- the order of events where two writers, threads or retries meet;
- who owns each piece of state, and what happens when the owner is gone;
- partial failure: a step that runs, then the process stops;
- what the planned tests would not catch.

My open questions:
1. <a decision you are unsure of, with the alternative>
2. <...>

Answer with the verdict first: agree, agree with small changes, or changes needed.
Then each finding: where (file:line or plan section), the failure with concrete inputs,
and a change concrete enough to apply without another round. Mark each a blocker or a follow-up.
Answer the open questions. No praise, no summary of the plan.
```

Notice the parts doing the work.
The role sets the bar, so the peer does not grade style.
The attack list points it at the failures plans usually hide.
The answer shape gives you findings you can rule on one by one.

## A second round

```markdown
Round 2. The revision is <plans/plan-2.md>; its section "Round 1 review" has my ruling
on each of your findings: taken, simplified, deferred or rejected, with the reason.
Check whether the revision closes your blockers, whether a simplification leaves a failure open,
and whether the changed parts bring in a failure of their own. Leave the unchanged parts alone.
Verdict first: agree, or the blockers still open, with file:line.
```

## Starting a thread again

A peer with no memory of the earlier rounds, a `--new` thread or a `--peer cmd`,
needs a brief that carries them:

```markdown
Round 2, a fresh review of a plan already reviewed once.
The first brief was <review/brief-1.md>, the answer <review/answer-1.md>,
and my rulings on it are in <plans/plan-2.md>, section "Round 1 review".
Read them first, then review the revision as the second round asks: ...
```

## After the build, when it is needed

```markdown
The plan <plans/plan-2.md> is built; the change is <the diff or commit range>.
The design changed in one place: <what and why>.
Check that each point of the plan's review section was done, and look for a crash,
data loss or race the change brings in. Verdict first: ship, or blockers with file:line.
```

## A worked example

A plan moves a job queue's retry state from memory to the database.

```markdown
Round 1, plan review for durable retries.

Read plans/retries.md. The queue is src/queue/; the worker loop is src/queue/worker.rs.
The larger goal is in docs/roadmap.md, section "Jobs survive restarts".

Your role is to keep this plan sound and on track with that goal, and to break it before we build it.
Try in particular:
- two workers claiming one job after a restart;
- a job that runs, then the process stops before the retry row is written;
- the migration on a database with jobs in flight.

My open questions:
1. Claim with SELECT ... FOR UPDATE SKIP LOCKED, or a lease column with an expiry?
2. Is a retry count per job enough, or do we need the history of attempts?

Answer with the verdict first ...
```
