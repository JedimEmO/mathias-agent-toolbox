# Harnesses

How `scripts/peer.mjs` runs each peer, so you can run it by hand or add another.
Every peer runs headless with the brief on stdin, and cannot write, run commands or reach tools.
`scripts/peer.test.mjs` checks the script against fake CLIs: `node --test peer.test.mjs`.

The peer runs in its own process group. A timeout, an interrupt, or a finished turn whose process lingers
ends the whole group, with SIGKILL when SIGTERM is ignored; this needs Linux or macOS.
A run holds a lock on its thread and on its answer file. A lock left by a run that died is reported, not taken over;
remove it once you know no run is left.

## Codex

```bash
codex exec --json --skip-git-repo-check --ignore-user-config --ignore-rules \
  -c 'sandbox_mode="read-only"' -c 'approval_policy="never"' --disable apps ... -
codex exec resume <the same flags> <thread-id> -
```

The `--disable` list is apps, hooks, plugins, remote_plugin, browser_use, browser_use_external,
computer_use, in_app_browser, image_generation and multi_agent.

Each setting closes a separate way out.

- The sandbox keeps the peer's shell commands from writing.
- `approval_policy="never"` matters when `~/.codex/config.toml` has `approval_policy = "on-request"`:
  an approval, from an automatic reviewer as much as a person, lifts the sandbox for one command.
- `--ignore-rules` drops command rules, since an allowed prefix runs outside the sandbox.
- `--ignore-user-config` drops the user's MCP servers, profiles and plugins,
  which act outside the sandbox. It keeps the login. It also drops the user's default model, so pass `--model` to choose one.
- Features that are on by default still add tools: apps can edit pages, hooks run commands,
  browser and computer use act on the machine. The `--disable` list turns them off.
  Subagent tools may still be listed; a subagent runs under the same sandbox.

`codex exec resume` has no `-s` flag, so the sandbox is set with `-c` in both calls.
A project's own `.codex/` configuration is not covered; review in a checkout you trust.

The thread id is in the first JSON event, `{"type":"thread.started","thread_id":...}`.
The answer is the last `agent_message` before `turn.completed`; a `turn.failed` is a failure,
even after a message, and even with exit code 0.

The Codex plugin for Claude Code has its own companion script, `codex-companion.mjs task`.
Its process can stay alive after it has written the answer, so wait for the answer, never for the process.

## Claude Code

```bash
claude -p --output-format json --tools Read,Glob,Grep \
  --strict-mcp-config --mcp-config '{"mcpServers":{}}' \
  --settings '{"disableAllHooks":true}' --disable-slash-commands --permission-mode dontAsk
```

A resume adds `--resume <session-id>`.
The peer has the three read tools and nothing else: no shell, no MCP servers, no skills, no hooks.
`dontAsk` refuses anything that would need a permission instead of waiting for one.
Hooks from managed settings still run; they are an administrator's, and the script cannot turn them off.
`--bare` would turn off more, but it ignores OAuth logins and needs an API key.

The output is one JSON document. It is an answer only when `type` is `result`,
`subtype` is `success` and `is_error` is false; `result` holds the answer and `session_id` the thread.

## Any other CLI

`--peer cmd --cmd "<command>"` runs the command in a shell, writes the brief to its stdin,
and takes stdout as the answer once the command exits with 0. It has no thread,
so each round's brief must carry the earlier rounds.

The script cannot make such a CLI read-only. Find the CLI's own read-only or sandbox mode
in its `--help`, check it with a brief that asks it to write a file, and put it in the command.
Prefer a CLI that reads stdin or a prompt file; a whole brief in one argument can exceed the system's limit.
An answer printed on stderr is not read; wrap such a CLI so the answer reaches stdout.

## Adding a harness

An adapter in `peer.mjs` returns the command, its arguments, and a reader for stdout
that reports the answer, the thread id, whether the turn finished, and any failure.
Add one when a CLI can resume a session by id and report a finished turn; otherwise `--peer cmd` is enough.
Add a test with a fake CLI to `peer.test.mjs` with it.
