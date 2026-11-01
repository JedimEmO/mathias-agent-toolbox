# Plan Audit

A plan reviewed by a second agent, on another harness or model, before anyone builds it.

A plan checked by the model that wrote it shares that model's blind spots.
This plugin has the host write the plan as a file, brief a peer to break it,
and rule on each finding itself, so the review sharpens the plan without turning into a relay.

## Install

```
/plugin install plan-audit --marketplace JedimEmO/mathias-agent-toolbox
```

In Codex, open `/plugins`, choose Mathias Agent Toolbox, and install Plan Audit.

## Skills

- adversarial-plan-review: writes the plan, briefs the peer, runs it read-only, and rules on its findings

## Tools

`skills/adversarial-plan-review/scripts/peer.mjs` needs Node.js and the peer's CLI, logged in.
It runs `codex` or `claude` headless, with no way to write, run commands or reach tools,
and resumes one named thread per design across rounds. Any other CLI that reads a prompt on stdin
works too, read-only by its own flags. `scripts/peer.test.mjs` tests the script against fake CLIs.

```bash
node skills/adversarial-plan-review/scripts/peer.mjs --peer codex --thread retries \
  --brief review/brief-1.md --out review/answer-1.md
```
