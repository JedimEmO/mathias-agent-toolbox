#!/usr/bin/env node
// Send a brief to another agent harness, read-only, and save its answer.
// Standard library only; POSIX only. Run with --help for usage.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const USAGE = `Usage: peer.mjs --brief FILE --out FILE [options]

Sends the brief to another agent, read-only, waits for its answer,
and writes it to --out.

Options:
  --peer codex|claude|cmd   The agent to ask (default: codex)
  --thread NAME             A named conversation; later calls resume it (default: plan)
  --new                     Start the thread again instead of resuming it
  --cwd DIR                 The directory the peer reads (default: current).
                            --brief and --out are resolved from where you run this.
  --model MODEL             Passed to the peer's own --model
  --cmd "COMMAND"           For --peer cmd: a shell command that reads the brief on
                            stdin and prints the answer on stdout. It has no thread,
                            and read-only is the command's own job, not this script's.
  --timeout MINUTES         Stop the peer after this long (default: 30, at most 1440)
  --force                   Replace an existing --out

Threads are kept in peer-threads.json next to --out.
Exit codes: 0 answered, 1 the peer failed, 2 timed out, 3 the thread is busy
or cannot be resumed, 64 bad usage, 130/143 interrupted.`;

const MAX_BRIEF = 256 * 1024;
const MAX_OUTPUT = 16 * 1024 * 1024;
const MAX_STDERR = 1024 * 1024;
const GRACE_MS = 15_000;
const KILL_WAIT_MS = 5_000;

function fail(message, code = 64) {
  console.error(`peer.mjs: ${message}${code === 64 ? `\n\n${USAGE}` : ""}`);
  process.exit(code);
}

if (process.platform === "win32") fail("needs POSIX process groups; run it under WSL", 1);

function parseArgs(argv) {
  const opts = { peer: "codex", thread: "plan", cwd: process.cwd(), timeout: 30, new: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`${arg} needs a value`);
      return argv[++i];
    };
    switch (arg) {
      case "--brief": opts.brief = path.resolve(value()); break;
      case "--out": opts.out = path.resolve(value()); break;
      case "--peer": opts.peer = value(); break;
      case "--thread": opts.thread = value(); break;
      case "--new": opts.new = true; break;
      case "--force": opts.force = true; break;
      case "--cwd": opts.cwd = path.resolve(value()); break;
      case "--model": opts.model = value(); break;
      case "--cmd": opts.cmd = value(); break;
      case "--timeout": opts.timeout = Number(value()); break;
      case "-h": case "--help": console.log(USAGE); process.exit(0);
      default: fail(`unknown option ${arg}`);
    }
  }
  if (!opts.brief || !opts.out) fail("--brief and --out are required");
  if (!["codex", "claude", "cmd"].includes(opts.peer)) fail(`unknown peer ${opts.peer}`);
  if (opts.peer === "cmd" && !opts.cmd) fail("--peer cmd needs --cmd");
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(opts.thread)) fail("--thread takes letters, digits, '.', '_' and '-'");
  if (!Number.isFinite(opts.timeout) || opts.timeout <= 0 || opts.timeout > 1440) {
    fail("--timeout must be a number of minutes above 0 and at most 1440");
  }
  return opts;
}

function checkPaths(opts) {
  let size;
  try {
    size = fs.statSync(opts.brief).size;
  } catch {
    fail(`cannot read the brief ${opts.brief}`);
  }
  if (size > MAX_BRIEF) fail(`the brief is ${size} bytes; point at files instead of pasting them (limit ${MAX_BRIEF})`);
  if (!fs.statSync(opts.cwd, { throwIfNoEntry: false })?.isDirectory()) fail(`--cwd ${opts.cwd} is not a directory`);
  const registry = path.join(path.dirname(opts.out), "peer-threads.json");
  if (opts.out === opts.brief || opts.out === registry) fail("--out must differ from the brief and from peer-threads.json");
  if (fs.existsSync(opts.out) && !opts.force) fail(`${opts.out} exists; use a new round's file name, or --force`);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  return registry;
}

// A lock is a directory holding its owner's pid. A lock left by a run that died is not
// taken over, since two runs could then both take it; the message says how to clear it.
const held = new Set();

function takeLock(dir) {
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  fs.writeFileSync(path.join(dir, "pid"), String(process.pid));
  held.add(dir);
  return true;
}

function lockOwner(dir) {
  let pid = 0;
  try { pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8")); } catch {}
  let alive = false;
  try { if (pid > 0) { process.kill(pid, 0); alive = true; } } catch (e) { alive = e.code === "EPERM"; }
  return alive ? `run ${pid}` : `a run that is no longer running (pid ${pid || "unknown"}); remove ${dir} to clear it`;
}

function releaseLock(dir) {
  if (!held.has(dir)) return;
  held.delete(dir);
  try {
    if (fs.readFileSync(path.join(dir, "pid"), "utf8") === String(process.pid)) fs.rmSync(dir, { recursive: true });
  } catch {}
}

function waitLock(dir) {
  const until = Date.now() + 10_000;
  while (!takeLock(dir)) {
    if (Date.now() > until) throw new Error(`${dir} is held by ${lockOwner(dir)}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

function readRegistry(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new Error(`${file} is not a thread registry; fix or move it`);
}

function writeAtomic(file, text, { replace = true } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    if (replace) {
      fs.renameSync(tmp, file);
    } else {
      fs.linkSync(tmp, file); // fails if another run wrote the file meanwhile
      fs.rmSync(tmp);
    }
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function saveThread(file, thread, record) {
  const lock = `${file}.lock`;
  waitLock(lock);
  try {
    const threads = readRegistry(file);
    threads[thread] = record;
    writeAtomic(file, `${JSON.stringify(threads, null, 2)}\n`);
  } finally {
    releaseLock(lock);
  }
}

function newState() {
  return { session: null, text: "", finished: false, error: null };
}

// Each adapter gives the command and a reader that sees stdout line by line.
// The reader reports the answer, the session, whether the turn has finished, and any failure.
const adapters = {
  codex(opts, session) {
    // Isolation: no user config and no command rules; features that add tools acting
    // outside the sandbox are off; the sandbox is read-only, with no approvals to lift it.
    const common = [
      "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
      "-c", 'sandbox_mode="read-only"', "-c", 'approval_policy="never"',
    ];
    for (const feature of [
      "apps", "hooks", "plugins", "remote_plugin", "browser_use", "browser_use_external",
      "computer_use", "in_app_browser", "image_generation", "multi_agent",
    ]) common.push("--disable", feature);
    if (opts.model) common.push("-m", opts.model);
    const state = newState();
    return {
      command: "codex",
      args: session ? ["exec", "resume", ...common, session, "-"] : ["exec", ...common, "-"],
      state,
      line(line) {
        if (!line.trim().startsWith("{")) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (!event || typeof event !== "object") return;
        if (event.type === "thread.started" && typeof event.thread_id === "string") state.session = event.thread_id;
        if (event.type === "item.completed" && event.item?.type === "agent_message") {
          if (typeof event.item.text === "string") state.text = event.item.text;
        }
        if (event.type === "turn.completed") state.finished = true;
        if (event.type === "turn.failed") state.error = String(event.error?.message ?? "turn failed");
      },
      end() {},
    };
  },

  claude(opts, session) {
    // Isolation: only the read tools, no MCP servers, no hooks, no skills or commands,
    // and anything not allowed is refused instead of asked.
    const args = [
      "-p", "--output-format", "json",
      "--tools", "Read,Glob,Grep",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--settings", '{"disableAllHooks":true}',
      "--disable-slash-commands",
      "--permission-mode", "dontAsk",
    ];
    if (opts.model) args.push("--model", opts.model);
    if (session) args.push("--resume", session);
    const state = newState();
    let buffer = "";
    let done = false;
    // The result is one JSON document; it is complete once it parses.
    const tryResult = () => {
      let result;
      try { result = JSON.parse(buffer); } catch { return false; }
      done = true;
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        state.error = "the output was JSON, but not a result";
        return true;
      }
      if (typeof result.session_id === "string") state.session = result.session_id;
      if (result.type !== "result" || result.is_error || result.subtype !== "success") {
        state.error = `claude reported ${result.subtype ?? "an error"}: ${String(result.result ?? "").slice(0, 300)}`;
      } else if (typeof result.result === "string") {
        state.text = result.result;
        state.finished = true;
      }
      return true;
    };
    return {
      command: "claude",
      args,
      state,
      line(line) {
        if (done) return;
        buffer += `${line}\n`;
        if (line.trim().endsWith("}")) tryResult();
      },
      end() {
        if (!done && !tryResult()) state.error = "the output was not one JSON document";
      },
    };
  },

  cmd(opts) {
    const state = newState();
    let buffer = "";
    return {
      command: process.env.SHELL || "/bin/sh",
      args: ["-c", opts.cmd],
      state,
      line(line) { buffer += `${line}\n`; },
      end(exit) {
        state.text = buffer.trim();
        state.finished = exit.code === 0;
      },
    };
  },
};

// The peer runs in its own process group, which is ended as a whole, leader gone or not.
let activeGroup = null;

function groupAlive(pgid) {
  try { process.kill(-pgid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

async function endGroup(pgid) {
  if (!pgid || !groupAlive(pgid)) return;
  try { process.kill(-pgid, "SIGTERM"); } catch {}
  const until = Date.now() + KILL_WAIT_MS;
  while (groupAlive(pgid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (groupAlive(pgid)) {
    try { process.kill(-pgid, "SIGKILL"); } catch {}
  }
}

function run(adapter, input, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(adapter.command, adapter.args, { cwd, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const pgid = child.pid;
    activeGroup = pgid;
    let stdout = "";
    let stderr = "";
    let pending = "";
    let bytes = 0;
    let why = null; // set when this script ends the peer: "timeout", "finished" or "overflow"
    let settled = false;
    let graceTimer = null;
    let exit = { code: null, signal: null };

    const read = (fn) => {
      try { fn(); } catch (error) { adapter.state.error ??= `could not read the output: ${error.message}`; }
    };
    const settle = async () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      await endGroup(pgid);
      activeGroup = null;
      if (why !== "overflow") {
        if (pending) read(() => adapter.line(pending));
        read(() => adapter.end(exit));
      }
      resolve({ exit, why, stdout, stderr });
    };
    const endBy = (reason) => {
      why ??= reason;
      settle();
    };
    const timer = setTimeout(() => endBy("timeout"), timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (settled || why) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_OUTPUT) return endBy("overflow");
      stdout += chunk;
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) read(() => adapter.line(line));
      // A finished turn is the answer, even if the process lingers after it.
      if (adapter.state.finished && !graceTimer) graceTimer = setTimeout(() => endBy("finished"), GRACE_MS);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > MAX_STDERR) stderr = stderr.slice(-MAX_STDERR);
    });
    child.stdin.on("error", (error) => {
      stderr += `\nwriting the brief failed: ${error.message}\n`;
    });
    child.on("error", (error) => {
      stderr += `\n${error.message}\n`;
      exit = { code: 127, signal: null };
      settle();
    });
    child.on("exit", (code, signal) => { exit = { code, signal }; });
    child.on("close", (code, signal) => {
      exit = { code, signal };
      settle();
    });
    child.stdin.end(input);
  });
}

const opts = parseArgs(process.argv.slice(2));
const registryFile = checkPaths(opts);
const brief = fs.readFileSync(opts.brief, "utf8");

const threadLock = `${registryFile}.lock-${opts.thread}`;
const outLock = `${opts.out}.lock`;
if (!takeLock(threadLock)) fail(`thread ${opts.thread} is held by ${lockOwner(threadLock)}`, 3);
if (!takeLock(outLock)) {
  releaseLock(threadLock);
  fail(`${opts.out} is being written by ${lockOwner(outLock)}`, 3);
}
const releaseAll = () => { for (const dir of [...held]) releaseLock(dir); };

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, async () => {
    await endGroup(activeGroup);
    releaseAll();
    process.exit(code);
  });
}

let exitCode;
try {
  exitCode = await main();
} catch (error) {
  console.error(`peer.mjs: ${error.message}`);
  exitCode = 1;
} finally {
  releaseAll();
}
process.exit(exitCode);

async function main() {
  const known = readRegistry(registryFile)[opts.thread];
  let session = null;
  if (!opts.new && opts.peer !== "cmd" && known?.peer === opts.peer) {
    if (known.cwd && known.cwd !== opts.cwd) {
      console.error(`peer.mjs: thread ${opts.thread} was started in ${known.cwd}; use that --cwd, or --new`);
      return 3;
    }
    session = known.session;
  }

  const adapter = adapters[opts.peer](opts, session);
  const started = Date.now();
  const result = await run(adapter, brief, opts.cwd, opts.timeout * 60_000);
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  const { state } = adapter;
  const errFile = `${opts.out}.err`;
  const keep = (why) => {
    const partial = state.text ? `\n--- partial answer ---\n${state.text}\n` : "";
    writeAtomic(errFile, `${why}\n--- stderr ---\n${result.stderr}${partial}\n--- stdout ---\n${result.stdout}`);
  };

  if (session && state.session && state.session !== session) {
    keep(`asked to resume ${session}, got ${state.session}`);
    console.error(`peer.mjs: ${opts.peer} started a different session instead of resuming ${session}; the thread is unchanged. Details: ${errFile}`);
    return 3;
  }

  // The peer exited by itself with success, or this script ended it after a finished turn.
  const exitedWell = result.why === "finished" || (!result.why && result.exit.code === 0);
  if (!exitedWell || !state.finished || state.error || !state.text.trim()) {
    const exitText = result.exit.signal ? `signal ${result.exit.signal}` : `exit ${result.exit.code}`;
    const why = result.why === "timeout" ? `no finished answer within ${opts.timeout} min`
      : result.why === "overflow" ? `more than ${MAX_OUTPUT} bytes of output`
      : state.error ?? (state.finished ? `${exitText} after the answer` : `${exitText} without a finished answer`);
    keep(why);
    if (session && !result.why) {
      console.error(`peer.mjs: thread ${opts.thread} could not be resumed (${why}). ` +
        `Start it again with --new and a brief that carries the earlier rounds. Details: ${errFile}`);
      return 3;
    }
    console.error(`peer.mjs: ${opts.peer}: ${why}. Details: ${errFile}`);
    return result.why === "timeout" ? 2 : 1;
  }

  try {
    writeAtomic(opts.out, `${state.text.trim()}\n`, { replace: opts.force });
  } catch (error) {
    keep(`could not write ${opts.out}: ${error.message}`);
    console.error(`peer.mjs: could not write ${opts.out} (${error.code ?? error.message}); the answer is in ${errFile}`);
    return 1;
  }
  if (state.session) {
    saveThread(registryFile, opts.thread, {
      peer: opts.peer, session: state.session, cwd: opts.cwd, updated: new Date().toISOString(),
    });
  }

  const firstLine = state.text.trim().split("\n").find((line) => line.trim()) ?? "";
  console.log(`${opts.peer} answered in ${minutes} min${session ? " (resumed)" : ""}: ${opts.out}`);
  console.log(`thread ${opts.thread}: ${state.session ?? "not resumable"}`);
  console.log(`first line: ${firstLine}`);
  return 0;
}
