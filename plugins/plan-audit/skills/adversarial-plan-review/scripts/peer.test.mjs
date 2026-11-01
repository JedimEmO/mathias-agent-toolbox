// Tests for peer.mjs against fake codex and claude binaries. Run: node --test peer.test.mjs
// They never call a real model.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PEER = path.join(path.dirname(new URL(import.meta.url).pathname), "peer.mjs");

// A fake CLI is a shell script named codex or claude on PATH that prints the given body.
function setup(fakes = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peer-test-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const [name, body] of Object.entries(fakes)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, "brief.md"), "Review the plan.\n");
  return { dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
}

function peer(t, args, input = {}) {
  return spawnSync("node", [PEER, "--brief", path.join(t.dir, "brief.md"), ...args], {
    env: t.env, encoding: "utf8", cwd: t.dir, timeout: 60_000, ...input,
  });
}

const codexOk = (id, text) => `cat >/dev/null
echo '{"type":"thread.started","thread_id":"${id}"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"${text}"}}'
echo '{"type":"turn.completed"}'`;

test("codex answer is saved and its thread resumed", () => {
  const t = setup({ codex: `echo "$@" > "$(dirname "$0")/../args"; ${codexOk("T1", "Agree.")}` });
  const out = path.join(t.dir, "a1.md");
  let r = peer(t, ["--peer", "codex", "--thread", "x", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(out, "utf8"), "Agree.\n");
  const args = fs.readFileSync(path.join(t.dir, "args"), "utf8");
  for (const flag of ["--ignore-user-config", "--ignore-rules", 'sandbox_mode="read-only"', 'approval_policy="never"']) {
    assert.ok(args.includes(flag), `missing ${flag}`);
  }
  r = peer(t, ["--peer", "codex", "--thread", "x", "--out", path.join(t.dir, "a2.md")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(t.dir, "args"), "utf8"), /^exec resume .* T1 -$/m);
  assert.match(r.stdout, /\(resumed\)/);
});

test("codex commentary followed by a failed turn is not an answer", () => {
  const t = setup({ codex: `cat >/dev/null
echo '{"type":"thread.started","thread_id":"T"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Looking..."}}'
echo '{"type":"turn.failed","error":{"message":"overloaded"}}'` });
  const r = peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(path.join(t.dir, "a.md")));
  assert.match(fs.readFileSync(path.join(t.dir, "a.md.err"), "utf8"), /overloaded/);
});

test("a non-string message does not crash the reader", () => {
  const t = setup({ codex: `cat >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","text":["a"]}}'
echo '{"type":"turn.completed"}'` });
  const r = peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /TypeError/);
});

test("claude: pretty JSON is read, and an error result is a failure", () => {
  const t = setup({ claude: `cat >/dev/null; printf '{\\n  "type": "result",\\n  "subtype": "success",\\n  "is_error": false,\\n  "result": "Agree.",\\n  "session_id": "S1"\\n}\\n'` });
  let r = peer(t, ["--peer", "claude", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(t.dir, "bin", "claude"),
    `#!/bin/sh\ncat >/dev/null; echo '{"type":"result","subtype":"success","is_error":true,"result":"API Error: overloaded","session_id":"S2"}'\n`);
  r = peer(t, ["--peer", "claude", "--new", "--out", path.join(t.dir, "b.md")]);
  assert.equal(r.status, 1);
  assert.ok(!fs.existsSync(path.join(t.dir, "b.md")));
});

test("claude runs with only the read tools, no MCP and no hooks", () => {
  const t = setup({ claude: `echo "$@" > "$(dirname "$0")/../args"; cat >/dev/null; echo '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"S"}'` });
  const r = peer(t, ["--peer", "claude", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 0, r.stderr);
  const args = fs.readFileSync(path.join(t.dir, "args"), "utf8");
  for (const flag of ["--tools Read,Glob,Grep", "--strict-mcp-config", "disableAllHooks", "--permission-mode dontAsk"]) {
    assert.ok(args.includes(flag), `missing ${flag}`);
  }
});

test("a resume that returns another session leaves the thread alone", () => {
  const t = setup({ codex: codexOk("T1", "One.") });
  assert.equal(peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a1.md")]).status, 0);
  fs.writeFileSync(path.join(t.dir, "bin", "codex"), `#!/bin/sh\n${codexOk("T2", "Two.")}\n`);
  const r = peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a2.md")]);
  assert.equal(r.status, 3);
  const threads = JSON.parse(fs.readFileSync(path.join(t.dir, "peer-threads.json"), "utf8"));
  assert.equal(threads.plan.session, "T1");
});

test("a lingering process after a finished turn still gives the answer", { timeout: 40_000 }, () => {
  const t = setup({ codex: `${codexOk("T", "Done.")}\nsleep 120` });
  const started = Date.now();
  const r = peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a.md"), "--timeout", "1"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 30_000);
});

test("the timeout ends the whole process tree", { timeout: 30_000 }, () => {
  const t = setup();
  const marker = path.join(t.dir, "survived");
  const started = Date.now();
  const r = peer(t, ["--peer", "cmd", "--cmd", `(sleep 4; touch ${marker}) & sleep 300`,
    "--out", path.join(t.dir, "a.md"), "--timeout", "0.02"]);
  assert.equal(r.status, 2);
  assert.ok(Date.now() - started < 15_000);
  spawnSync("sleep", ["5"]);
  assert.ok(!fs.existsSync(marker), "a grandchild outlived the timeout");
});

test("a child that exits without reading a large brief is a failure, not a crash", () => {
  const t = setup();
  fs.writeFileSync(path.join(t.dir, "brief.md"), "x".repeat(200 * 1024));
  const r = peer(t, ["--peer", "cmd", "--cmd", "exit 7", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /EPIPE|Unhandled/);
});

test("bad paths are refused before the peer runs", () => {
  const t = setup({ codex: `touch "$(dirname "$0")/../ran"; ${codexOk("T", "x")}` });
  const brief = path.join(t.dir, "brief.md");
  assert.equal(peer(t, ["--out", brief]).status, 64);
  fs.writeFileSync(path.join(t.dir, "old.md"), "earlier round\n");
  assert.equal(peer(t, ["--out", path.join(t.dir, "old.md")]).status, 64);
  fs.writeFileSync(brief, "x".repeat(300 * 1024));
  assert.equal(peer(t, ["--out", path.join(t.dir, "a.md")]).status, 64);
  assert.equal(peer(t, ["--out", path.join(t.dir, "a.md"), "--timeout", "Infinity"]).status, 64);
  assert.ok(!fs.existsSync(path.join(t.dir, "ran")));
});

test("a malformed registry is not overwritten", () => {
  const t = setup({ codex: codexOk("T", "x") });
  fs.writeFileSync(path.join(t.dir, "peer-threads.json"), "{not json");
  const r = peer(t, ["--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 1);
  assert.equal(fs.readFileSync(path.join(t.dir, "peer-threads.json"), "utf8"), "{not json");
});

test("two threads saved at once both survive, and one thread runs once at a time", async () => {
  const t = setup({ codex: `sleep 1; ${codexOk("T$$", "x")}` });
  const run = (thread, out) => new Promise((resolve) => {
    const child = spawn("node", [PEER, "--brief", path.join(t.dir, "brief.md"), "--thread", thread,
      "--out", path.join(t.dir, out)], { env: t.env, cwd: t.dir });
    child.on("close", resolve);
  });
  const codes = await Promise.all([run("a", "a.md"), run("b", "b.md"), run("a", "a2.md")]);
  const threads = JSON.parse(fs.readFileSync(path.join(t.dir, "peer-threads.json"), "utf8"));
  assert.deepEqual(Object.keys(threads).sort(), ["a", "b"]);
  assert.deepEqual(codes.sort(), [0, 0, 3]);
});

const claudeOk = `echo '{"type":"result","subtype":"success","is_error":false,"result":"Agree.","session_id":"S"}'`;

test("claude: a result followed by a lingering process still gives the answer", { timeout: 40_000 }, () => {
  const t = setup({ claude: `cat >/dev/null; ${claudeOk}; sleep 120` });
  const started = Date.now();
  const r = peer(t, ["--peer", "claude", "--out", path.join(t.dir, "a.md"), "--timeout", "1"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 30_000);
});

test("an answer followed by a nonzero exit is a failure", () => {
  const t = setup({ codex: `${codexOk("T", "Agree.")}; exit 7`, claude: `cat >/dev/null; ${claudeOk}; exit 7` });
  assert.equal(peer(t, ["--peer", "codex", "--out", path.join(t.dir, "a.md")]).status, 1);
  assert.equal(peer(t, ["--peer", "claude", "--out", path.join(t.dir, "b.md")]).status, 1);
  assert.match(fs.readFileSync(path.join(t.dir, "b.md.err"), "utf8"), /exit 7 after the answer/);
});

test("claude output that is JSON but not an object is a failure, not a crash", () => {
  const t = setup({ claude: "cat >/dev/null; echo null" });
  const r = peer(t, ["--peer", "claude", "--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /TypeError/);
});

test("the timeout ends the group after its leader has exited", { timeout: 30_000 }, () => {
  const t = setup();
  const marker = path.join(t.dir, "survived");
  const r = peer(t, ["--peer", "cmd", "--cmd", `(sleep 4; touch ${marker}) & exit 0`,
    "--out", path.join(t.dir, "a.md"), "--timeout", "0.02"]);
  assert.equal(r.status, 2);
  spawnSync("sleep", ["5"]);
  assert.ok(!fs.existsSync(marker), "a descendant outlived its exited leader");
});

test("a peer that ignores SIGTERM is killed", { timeout: 30_000 }, () => {
  const t = setup();
  const pidFile = path.join(t.dir, "pid");
  const started = Date.now();
  const r = peer(t, ["--peer", "cmd", "--cmd", `trap '' TERM; echo $$ > ${pidFile}; sleep 300`,
    "--out", path.join(t.dir, "a.md"), "--timeout", "0.02"]);
  assert.equal(r.status, 2);
  assert.ok(Date.now() - started < 15_000);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(pid, 0), "the peer is still running");
});

test("too much output ends the peer, with and without newlines", { timeout: 30_000 }, () => {
  const t = setup();
  for (const [cmd, out] of [["yes", "a.md"], ["tr '\\0' x < /dev/zero", "b.md"]]) {
    const r = peer(t, ["--peer", "cmd", "--cmd", cmd, "--out", path.join(t.dir, out)]);
    assert.equal(r.status, 1, r.stderr);
    assert.match(fs.readFileSync(path.join(t.dir, `${out}.err`), "utf8"), /bytes of output/);
  }
});

test("a lock left by a dead run is reported, not taken over", () => {
  const t = setup({ codex: codexOk("T", "x") });
  const lock = path.join(t.dir, "peer-threads.json.lock-plan");
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "pid"), "999999");
  const r = peer(t, ["--out", path.join(t.dir, "a.md")]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /no longer running/);
});

test("two threads writing one answer file: only one runs", async () => {
  const t = setup({ codex: `sleep 1; ${codexOk("T$$", "x")}` });
  const run = (thread) => new Promise((resolve) => {
    const child = spawn("node", [PEER, "--brief", path.join(t.dir, "brief.md"), "--thread", thread,
      "--out", path.join(t.dir, "same.md")], { env: t.env, cwd: t.dir });
    child.on("close", resolve);
  });
  const codes = await Promise.all([run("a"), run("b")]);
  assert.deepEqual(codes.sort(), [0, 3]);
});
