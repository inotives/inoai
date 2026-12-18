import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runShellCommand } from "../../connectors/agent-runtime/local-shell.js";
import {
  decideToolCall,
  executeApprovedWrite,
  localToolDefinitions,
  maskSecretValues,
  toolText,
  type ShellPreview,
  type ToolContext,
  type ToolDecision,
  type ToolPolicy,
  type WritePreview,
} from "../../connectors/agent-runtime/local-tools.js";
import { unifiedDiff } from "../../connectors/agent-runtime/unified-diff.js";
import { secretValue } from "../../conversation/prompt-context.js";

type Fixture = { project: string; home: string; writeRoot: string; outside: string; cleanup: () => Promise<void> };

async function fixture(): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), "inoai-local-tools-"));
  const project = join(base, "project");
  const home = join(project, ".inoai-connect");
  const writeRoot = join(home, "results", "1", "2");
  const outside = join(base, "outside");
  await mkdir(writeRoot, { recursive: true });
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "outside needle\n");
  return { project, home, writeRoot, outside, cleanup: () => rm(base, { recursive: true, force: true }) };
}

function context(f: Fixture, policy: ToolPolicy): ToolContext {
  return { workingFolder: f.project, runtimeHomePath: f.home, policy };
}

const chat: ToolPolicy = { mode: "chat" };
const readOnly: ToolPolicy = { mode: "read-only" };

function call(ctx: ToolContext, name: string, args: unknown): Promise<ToolDecision> {
  return decideToolCall(ctx, name, JSON.stringify(args));
}

function content(decision: ToolDecision): string {
  assert.notEqual(decision.kind, "needs-approval");
  return (decision as { content: string }).content;
}

function writePreview(decision: ToolDecision): WritePreview {
  assert.equal(decision.kind, "needs-approval");
  const preview = (decision as { preview: WritePreview }).preview;
  assert.ok(preview.kind === "write" || preview.kind === "edit");
  return preview;
}

test("tool definitions keep a fixed order", () => {
  assert.deepEqual(localToolDefinitions.map((tool) => tool.function.name), ["read_file", "list_dir", "search_files", "write_file", "edit_file", "run_shell"]);
  for (const tool of localToolDefinitions) assert.equal(tool.type, "function");
});

test("invalid JSON arguments and unknown tools are refused with fixed text", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await decideToolCall(context(f, chat), "read_file", "{not json"), { kind: "refused", content: toolText.invalidArguments });
    assert.deepEqual(await decideToolCall(context(f, chat), "read_file", "[]"), { kind: "refused", content: toolText.invalidArguments });
    assert.deepEqual(await call(context(f, chat), "read_file", { path: 3 }), { kind: "refused", content: toolText.invalidArguments });
    assert.deepEqual(await call(context(f, chat), "delete_everything", {}), { kind: "refused", content: toolText.unknownTool });
  } finally { await f.cleanup(); }
});

test("path escapes via .., an absolute path, and a symlink are refused", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "ok.txt"), "inside\n");
    await symlink(join(f.outside, "secret.txt"), join(f.project, "escape.txt"));
    await symlink(f.outside, join(f.project, "escape-dir"));
    const ctx = context(f, chat);
    assert.equal(content(await call(ctx, "read_file", { path: "ok.txt" })), "inside");
    assert.equal(content(await call(ctx, "read_file", { path: join(f.project, "ok.txt") })), "inside");
    for (const path of ["../outside/secret.txt", join(f.outside, "secret.txt"), "escape.txt", "escape-dir/secret.txt"]) {
      assert.deepEqual(await call(ctx, "read_file", { path }), { kind: "refused", content: toolText.outsideProject }, path);
    }
    assert.deepEqual(await call(ctx, "list_dir", { path: "escape-dir" }), { kind: "refused", content: toolText.outsideProject });
    assert.deepEqual(await call(ctx, "write_file", { path: "../outside/new.txt", content: "x" }), { kind: "refused", content: toolText.outsideProject });
    assert.deepEqual(await call(ctx, "write_file", { path: "escape-dir/new.txt", content: "x" }), { kind: "refused", content: toolText.outsideProject });
    assert.equal(content(await call(ctx, "search_files", { pattern: "needle" })), "No matches.");
  } finally { await f.cleanup(); }
});

test("protected paths are refused for reads and skipped by list and search", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.home, "agent.md"), "needle home\n");
    await mkdir(join(f.project, ".robin-x"));
    await writeFile(join(f.project, ".robin-x", "a.txt"), "needle robin\n");
    await mkdir(join(f.project, ".inoai-connect-two"));
    await writeFile(join(f.project, ".inoai-connect-two", "a.txt"), "needle other home\n");
    await mkdir(join(f.project, "inoai-connect-other"));
    await writeFile(join(f.project, "inoai-connect-other", "a.txt"), "needle visible home\n");
    await writeFile(join(f.project, ".env"), "KEY=needle\n");
    await writeFile(join(f.project, ".env.local"), "KEY=needle\n");
    await mkdir(join(f.project, ".git"));
    await writeFile(join(f.project, ".git", "config"), "needle git\n");
    await mkdir(join(f.project, "sub"));
    await writeFile(join(f.project, "sub", ".env"), "KEY=needle\n");
    await symlink(join(f.project, ".env"), join(f.project, "env-link"));
    await writeFile(join(f.project, "visible.txt"), "needle visible\n");
    const ctx = context(f, chat);
    for (const path of [".inoai-connect/agent.md", f.home, ".robin-x/a.txt", ".inoai-connect-two/a.txt", "inoai-connect-other/a.txt", "INOAI-CONNECT-OTHER/a.txt", ".env", ".env.local", ".git/config", "sub/.env", "env-link", ".ENV"]) {
      assert.deepEqual(await call(ctx, "read_file", { path }), { kind: "refused", content: toolText.protectedPath }, path);
    }
    assert.deepEqual(await call(ctx, "list_dir", { path: ".git" }), { kind: "refused", content: toolText.protectedPath });
    assert.deepEqual(await call(ctx, "write_file", { path: ".env", content: "x" }), { kind: "refused", content: toolText.protectedPath });
    assert.deepEqual(await call(ctx, "write_file", { path: "inoai-connect-other/b.txt", content: "x" }), { kind: "refused", content: toolText.protectedPath });
    assert.deepEqual(await call(ctx, "edit_file", { path: "inoai-connect-other/a.txt", old_string: "needle", new_string: "x" }), { kind: "refused", content: toolText.protectedPath });
    assert.deepEqual(await call(ctx, "edit_file", { path: ".git/config", old_string: "needle", new_string: "x" }), { kind: "refused", content: toolText.protectedPath });
    assert.equal(content(await call(ctx, "list_dir", { path: "." })), ["env-link@", "sub/", "visible.txt"].join("\n"));
    assert.equal(content(await call(ctx, "list_dir", { path: "sub" })), "(empty folder)");
    assert.equal(content(await call(ctx, "search_files", { pattern: "needle" })), "visible.txt:1: needle visible");
  } finally { await f.cleanup(); }
});

test("a FIFO is refused without hanging, and search skips it", { timeout: 10_000 }, async () => {
  const f = await fixture();
  try {
    execFileSync("mkfifo", [join(f.project, "pipe")]);
    await writeFile(join(f.project, "a.txt"), "needle\n");
    const ctx = context(f, chat);
    assert.deepEqual(await call(ctx, "read_file", { path: "pipe" }), { kind: "refused", content: toolText.notRegularFile });
    assert.deepEqual(await call(ctx, "search_files", { pattern: "needle", path: "pipe" }), { kind: "refused", content: toolText.notRegularFile });
    assert.equal(content(await call(ctx, "search_files", { pattern: "needle" })), "a.txt:1: needle");
    assert.deepEqual(await call(ctx, "edit_file", { path: "pipe", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.notRegularFile });
  } finally { await f.cleanup(); }
});

test("binary files are refused for reads and skipped by search", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "bin.dat"), Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]));
    await writeFile(join(f.project, "big.txt"), `needle\n${"x".repeat(1024 * 1024)}`);
    await writeFile(join(f.project, "text.txt"), "needle\n");
    const ctx = context(f, chat);
    assert.deepEqual(await call(ctx, "read_file", { path: "bin.dat" }), { kind: "refused", content: toolText.binaryFile });
    assert.equal(content(await call(ctx, "search_files", { pattern: "needle" })), "text.txt:1: needle");
  } finally { await f.cleanup(); }
});

test("caps cut results and say so", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "lines.txt"), Array.from({ length: 2_500 }, (_, index) => `line ${index + 1}`).join("\n"));
    await writeFile(join(f.project, "wide.txt"), Array.from({ length: 10 }, () => "w".repeat(10_000)).join("\n"));
    await mkdir(join(f.project, "many"));
    for (let index = 0; index < 510; index++) await writeFile(join(f.project, "many", `f${String(index).padStart(3, "0")}.txt`), "");
    await writeFile(join(f.project, "matches.txt"), Array.from({ length: 250 }, () => "hit").join("\n"));
    const ctx = context(f, chat);

    const lines = content(await call(ctx, "read_file", { path: "lines.txt" }));
    assert.equal(lines.split("\n").length, 2_001);
    assert.match(lines, /\n\[Truncated: showing lines 1-2000 of 2500\. Use offset to read more\.\]$/);
    const tail = content(await call(ctx, "read_file", { path: "lines.txt", offset: 2_499 }));
    assert.equal(tail, "line 2499\nline 2500");
    const wide = content(await call(ctx, "read_file", { path: "wide.txt" }));
    assert.match(wide, /\[Truncated: showing lines 1-6 of 10 \(64 KB limit\)\. Use offset to read more\.\]$/);
    assert.ok(Buffer.byteLength(wide) <= 64 * 1024 + 200);

    const list = content(await call(ctx, "list_dir", { path: "many" }));
    assert.equal(list.split("\n").length, 501);
    assert.match(list, /\[Truncated: showing 500 of 510 entries\.\]$/);

    const search = content(await call(ctx, "search_files", { pattern: "hit", glob: "*.txt" }));
    assert.equal(search.split("\n").length, 201);
    assert.match(search, /\[Truncated: stopped after 200 matches\.\]$/);
    assert.equal(content(await call(ctx, "search_files", { pattern: "^hit$", regex: true, glob: "*.md" })), "No matches.");
    assert.deepEqual(await call(ctx, "search_files", { pattern: "(", regex: true }), { kind: "refused", content: toolText.invalidArguments });
  } finally { await f.cleanup(); }
});

test("edit_file needs exactly one match", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), "one two two\n");
    const ctx = context(f, chat);
    assert.deepEqual(await call(ctx, "edit_file", { path: "a.txt", old_string: "three", new_string: "x" }), { kind: "refused", content: toolText.editNoMatch });
    assert.deepEqual(await call(ctx, "edit_file", { path: "a.txt", old_string: "two", new_string: "x" }), { kind: "refused", content: toolText.editManyMatches });
    assert.deepEqual(await call(ctx, "edit_file", { path: "missing.txt", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.notFound });
    const preview = writePreview(await call(ctx, "edit_file", { path: "a.txt", old_string: "one", new_string: "1" }));
    assert.equal(preview.kind, "edit");
    assert.equal(preview.content, "1 two two\n");
    assert.equal(preview.diff, "--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,1 @@\n-one two two\n+1 two two\n");
  } finally { await f.cleanup(); }
});

test("task mode writes inside writeRoot without approval and refuses result.md, symlinks, outside writes, and shell", async () => {
  const f = await fixture();
  try {
    const ctx = context(f, { mode: "task", writeRoot: f.writeRoot });
    await writeFile(join(f.project, "src.txt"), "source\n");
    assert.deepEqual(await call(ctx, "write_file", { path: join(f.writeRoot, "notes", "out.txt"), content: "hello\n" }), { kind: "result", content: `Wrote ${join(".inoai-connect", "results", "1", "2", "notes", "out.txt")}.` });
    assert.equal(await readFile(join(f.writeRoot, "notes", "out.txt"), "utf8"), "hello\n");
    assert.equal(content(await call(ctx, "edit_file", { path: join(f.writeRoot, "notes", "out.txt"), old_string: "hello", new_string: "bye" })).startsWith("Edited "), true);
    assert.equal(await readFile(join(f.writeRoot, "notes", "out.txt"), "utf8"), "bye\n");
    assert.equal(content(await call(ctx, "read_file", { path: join(f.writeRoot, "notes", "out.txt") })), "bye");
    assert.equal(content(await call(ctx, "list_dir", { path: f.writeRoot })), "notes/");
    assert.equal(content(await call(ctx, "read_file", { path: "src.txt" })), "source");

    assert.deepEqual(await call(ctx, "write_file", { path: join(f.writeRoot, "result.md"), content: "x" }), { kind: "refused", content: toolText.resultFile });
    await writeFile(join(f.writeRoot, "target.txt"), "t\n");
    await symlink(join(f.writeRoot, "target.txt"), join(f.writeRoot, "alias.txt"));
    assert.deepEqual(await call(ctx, "write_file", { path: join(f.writeRoot, "alias.txt"), content: "x" }), { kind: "refused", content: toolText.unsafeFile });
    await symlink(f.outside, join(f.writeRoot, "out-dir"));
    assert.deepEqual(await call(ctx, "write_file", { path: join(f.writeRoot, "out-dir", "x.txt"), content: "x" }), { kind: "refused", content: toolText.unsafeFile });
    assert.equal(await readFile(join(f.writeRoot, "target.txt"), "utf8"), "t\n");

    assert.deepEqual(await call(ctx, "write_file", { path: "src.txt", content: "x" }), { kind: "refused", content: toolText.taskWriteOutside });
    assert.deepEqual(await call(ctx, "write_file", { path: join(f.home, "agent.md"), content: "x" }), { kind: "refused", content: toolText.taskWriteOutside });
    assert.deepEqual(await call(ctx, "write_file", { path: join(f.outside, "x.txt"), content: "x" }), { kind: "refused", content: toolText.outsideProject });
    assert.deepEqual(await call(ctx, "run_shell", { command: "echo hi" }), { kind: "refused", content: toolText.shellNotAllowed });
  } finally { await f.cleanup(); }
});

test("read-only mode refuses writes, edits, and shell, and still reads", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), "a\n");
    const ctx = context(f, readOnly);
    assert.equal(content(await call(ctx, "read_file", { path: "a.txt" })), "a");
    assert.deepEqual(await call(ctx, "write_file", { path: "b.txt", content: "x" }), { kind: "refused", content: toolText.writeNotAllowed });
    assert.deepEqual(await call(ctx, "edit_file", { path: "a.txt", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.writeNotAllowed });
    assert.deepEqual(await call(ctx, "run_shell", { command: "echo hi" }), { kind: "refused", content: toolText.shellNotAllowed });
  } finally { await f.cleanup(); }
});

test("chat mode returns needs-approval for writes and shell, and an approved write runs once", async () => {
  const f = await fixture();
  try {
    const ctx = context(f, chat);
    const create = writePreview(await call(ctx, "write_file", { path: "dir/new.txt", content: "a\nb\n" }));
    assert.equal(create.previousHash, null);
    assert.equal(create.diff, "--- /dev/null\n+++ b/dir/new.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n");
    assert.equal(await executeApprovedWrite(create), `Wrote ${join("dir", "new.txt")}.`);
    assert.equal(await readFile(join(f.project, "dir", "new.txt"), "utf8"), "a\nb\n");
    assert.equal(await executeApprovedWrite(create), toolText.changedAfterPreview);

    const replace = writePreview(await call(ctx, "write_file", { path: "dir/new.txt", content: "a\nc\n" }));
    assert.match(replace.previousHash ?? "", /^[0-9a-f]{64}$/);
    assert.equal(replace.diff, "--- a/dir/new.txt\n+++ b/dir/new.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
    assert.equal(await executeApprovedWrite(replace), `Wrote ${join("dir", "new.txt")}.`);
    assert.equal(await readFile(join(f.project, "dir", "new.txt"), "utf8"), "a\nc\n");
    assert.deepEqual(await call(ctx, "write_file", { path: "dir/new.txt", content: "a\nc\n" }), { kind: "result", content: toolText.noChange });

    const shell = await call(ctx, "run_shell", { command: "ls -la" });
    assert.equal(shell.kind, "needs-approval");
    const preview = (shell as { preview: ShellPreview }).preview;
    assert.equal(preview.kind, "shell");
    assert.equal(preview.command, "ls -la");
    assert.equal(preview.cwd, execFileSync("realpath", [f.project], { encoding: "utf8" }).trim());
  } finally { await f.cleanup(); }
});

test("M7: a hard-linked target, a symlink swap after preview, and a changed hash are refused", async () => {
  const f = await fixture();
  try {
    const ctx = context(f, chat);
    const target = join(f.project, "a.txt");
    await writeFile(target, "original\n");

    await link(target, join(f.project, "hard.txt"));
    assert.deepEqual(await call(ctx, "edit_file", { path: "a.txt", old_string: "original", new_string: "x" }), { kind: "refused", content: toolText.unsafeFile });
    await rm(join(f.project, "hard.txt"));

    const linked = writePreview(await call(ctx, "edit_file", { path: "a.txt", old_string: "original", new_string: "x" }));
    await link(target, join(f.outside, "hard.txt"));
    assert.equal(await executeApprovedWrite(linked), toolText.changedAfterPreview);
    await rm(join(f.outside, "hard.txt"));
    assert.equal(await readFile(target, "utf8"), "original\n");

    const swapped = writePreview(await call(ctx, "write_file", { path: "a.txt", content: "x" }));
    await rm(target);
    await symlink(join(f.outside, "secret.txt"), target);
    assert.equal(await executeApprovedWrite(swapped), toolText.changedAfterPreview);
    assert.equal(await readFile(join(f.outside, "secret.txt"), "utf8"), "outside needle\n");
    await rm(target);
    await writeFile(target, "original\n");

    const stale = writePreview(await call(ctx, "edit_file", { path: "a.txt", old_string: "original", new_string: "x" }));
    await writeFile(target, "original changed\n");
    assert.equal(await executeApprovedWrite(stale), toolText.changedAfterPreview);
    assert.equal(await readFile(target, "utf8"), "original changed\n");

    const fresh = writePreview(await call(ctx, "write_file", { path: "new.txt", content: "x" }));
    await writeFile(join(f.project, "new.txt"), "someone else\n");
    assert.equal(await executeApprovedWrite(fresh), toolText.changedAfterPreview);
    assert.equal(await readFile(join(f.project, "new.txt"), "utf8"), "someone else\n");
  } finally { await f.cleanup(); }
});

test("secretValue masks value-shaped secrets but not ordinary code", async () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----";
  const cases = [
    "Authorization: Bearer abcdefghijklmnop123",
    "key=sk-proj-abcdefghijklmnop",
    "ghp_abcdefghijklmnopqrstuvwxyz0123",
    jwt,
    pem,
  ];
  for (const text of cases) {
    assert.ok(secretValue.test(text), text);
    assert.ok(!maskSecretValues(text).includes(text.slice(-8)), text);
    assert.match(maskSecretValues(text), /\[redacted\]/);
  }
  assert.equal(maskSecretValues(`before\n${pem}\nafter`), "before\n[redacted]\nafter");
  assert.equal(maskSecretValues("-----BEGIN PRIVATE KEY-----\nabc\nno end"), "[redacted]");
  for (const text of ["const token = x", "password: hunter", "Bearer ${token}", "task-runner", "api_key = load()"]) {
    assert.equal(secretValue.test(text), false, text);
    assert.equal(maskSecretValues(text), text);
  }

  const f = await fixture();
  try {
    await writeFile(join(f.project, "config.ts"), `const token = x;\nconst auth = "Bearer abcdefghijklmnop123";\n`);
    assert.equal(content(await call(context(f, chat), "read_file", { path: "config.ts" })), `const token = x;\nconst auth = "[redacted]";`);
  } finally { await f.cleanup(); }
});

test("unifiedDiff handles a missing final newline and separate hunks", () => {
  assert.equal(unifiedDiff("a", "x", "x\n"), "--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-x\n\\ No newline at end of file\n+x\n");
  const before = Array.from({ length: 20 }, (_, index) => `l${index}`).join("\n") + "\n";
  const after = before.replace("l1\n", "L1\n").replace("l18\n", "L18\n");
  assert.equal(
    unifiedDiff("f", before, after),
    "--- a/f\n+++ b/f\n@@ -1,5 +1,5 @@\n l0\n-l1\n+L1\n l2\n l3\n l4\n@@ -16,5 +16,5 @@\n l15\n l16\n l17\n-l18\n+L18\n l19\n",
  );
  assert.equal(unifiedDiff("f", "same", "same"), "");
});

test("shell runs with a minimal env, masks output, and refuses commands that mention protected paths", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, ".env"), "INOAI_FILE_SECRET=from-dot-env\n");
    process.env.INOAI_TEST_LEAK = "leaked-value";
    const ctx = context(f, chat);
    const decision = await call(ctx, "run_shell", { command: "env; echo Bearer abcdefghijklmnop123" });
    const preview = (decision as { preview: ShellPreview }).preview;
    const output = await runShellCommand(preview);
    delete process.env.INOAI_TEST_LEAK;
    assert.match(output, /^Exit code: 0\n/);
    const names = output.split("\n").slice(1).filter((line) => /^[A-Z_]+=/.test(line)).map((line) => line.split("=")[0]).sort();
    assert.deepEqual(names.filter((name) => name !== "PWD" && name !== "SHLVL" && name !== "_" && name !== "OLDPWD"), ["HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
    assert.match(output, /\nTERM=dumb\n/);
    assert.ok(!output.includes("leaked-value"));
    assert.ok(!output.includes("from-dot-env"));
    assert.ok(output.includes("[redacted]"));

    for (const command of ["cat .env", "cat .ENV.local", "ls .inoai-connect", "ls inoai-connect-other", "cat INOAI-CONNECT-x/.env", "ls .robin-x", "cat .git/config", `ls ${f.home}`]) {
      assert.deepEqual(await call(ctx, "run_shell", { command }), { kind: "refused", content: toolText.commandMentionsProtected }, command);
    }
  } finally { await f.cleanup(); }
});

test("shell timeout kills a background child and returns", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    const started = Date.now();
    const output = await runShellCommand({ kind: "shell", command: "sleep 600 & echo $!; sleep 600", cwd: f.project }, { timeoutMs: 300, killGraceMs: 300, drainMs: 300 });
    assert.ok(Date.now() - started < 5_000);
    assert.match(output, /^Exit: timed out after 0 s; the process group was stopped\.\n\d+/);
    const pid = Number(output.split("\n")[1]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.throws(() => process.kill(pid, 0), (error: NodeJS.ErrnoException) => error.code === "ESRCH");
  } finally { await f.cleanup(); }
});

test("shell settles after the drain deadline when a background child holds the pipe", { timeout: 15_000 }, async () => {
  const f = await fixture();
  let pid = 0;
  try {
    const started = Date.now();
    const output = await runShellCommand({ kind: "shell", command: "sleep 600 & echo $!", cwd: f.project }, { drainMs: 200 });
    assert.ok(Date.now() - started < 5_000);
    assert.match(output, /^Exit code: 0\n\d+/);
    pid = Number(output.split("\n")[1]);
  } finally {
    if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    await f.cleanup();
  }
});

test("shell output is capped at 32 KB and cancel stops the group", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    const output = await runShellCommand({ kind: "shell", command: "yes x | head -c 100000", cwd: f.project });
    assert.match(output, /^Exit code: 0\n/);
    assert.match(output, /\n\[Output truncated at 32 KB\.\]$/);
    assert.ok(Buffer.byteLength(output) <= 32 * 1024 + 100);

    const controller = new AbortController();
    const pending = runShellCommand({ kind: "shell", command: "sleep 600", cwd: f.project }, { signal: controller.signal, killGraceMs: 200, drainMs: 200 });
    setTimeout(() => controller.abort(), 100);
    assert.match(await pending, /^Exit: cancelled; the process group was stopped\./);
  } finally { await f.cleanup(); }
});
