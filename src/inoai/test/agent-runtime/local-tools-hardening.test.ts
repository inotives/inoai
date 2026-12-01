import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import test from "node:test";

import { runShellCommand } from "../../connectors/agent-runtime/local-shell.js";
import {
  compileGlob,
  decideToolCall,
  executeApprovedWrite,
  localToolDefinitions,
  maskSecretValues,
  RegexSearch,
  toolText,
  type ToolContext,
  type ToolDecision,
  type WritePreview,
} from "../../connectors/agent-runtime/local-tools.js";

// T-0008: tool layer hardening (regex worker, glob bounds, masking before caps, atomic writes, minor fixes).

type Fixture = { project: string; home: string; cleanup: () => Promise<void> };

async function fixture(): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), "inoai-local-tools-hardening-"));
  const project = join(base, "project");
  const home = join(project, ".inoai-connect");
  await mkdir(home, { recursive: true });
  return { project, home, cleanup: () => rm(base, { recursive: true, force: true }) };
}

function chat(f: Fixture): ToolContext {
  return { workingFolder: f.project, runtimeHomePath: f.home, policy: { mode: "chat" } };
}

function call(ctx: ToolContext, name: string, args: unknown, signal?: AbortSignal): Promise<ToolDecision> {
  return decideToolCall(ctx, name, JSON.stringify(args), { signal });
}

function content(decision: ToolDecision): string {
  assert.notEqual(decision.kind, "needs-approval");
  return (decision as { content: string }).content;
}

function writePreview(decision: ToolDecision): WritePreview {
  assert.equal(decision.kind, "needs-approval");
  return (decision as { preview: WritePreview }).preview;
}

async function tempFiles(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => name.startsWith(".inoai-write-"));
}

test("a catastrophic regex is refused within 3 s and the event loop stays responsive", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), `${"a".repeat(39)}!\n`);
    let timerDelay = Number.POSITIVE_INFINITY;
    const timerStart = performance.now();
    const timer = new Promise<void>((resolve) => setTimeout(() => { timerDelay = performance.now() - timerStart; resolve(); }, 100));
    const started = performance.now();
    const decision = await call(chat(f), "search_files", { pattern: "^(a+)+$", regex: true });
    const elapsed = performance.now() - started;
    await timer;
    assert.deepEqual(decision, { kind: "refused", content: toolText.searchTooSlow });
    assert.ok(elapsed < 3_000, `took ${elapsed} ms`);
    assert.ok(timerDelay < 300, `the 100 ms timer fired after ${timerDelay} ms`);
  } finally { await f.cleanup(); }
});

test("an abort signal stops a running regex search", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), `${"a".repeat(39)}!\n`);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const started = performance.now();
    assert.deepEqual(await call(chat(f), "search_files", { pattern: "^(a+)+$", regex: true }, controller.signal), { kind: "refused", content: toolText.searchCancelled });
    assert.ok(performance.now() - started < 1_000);
  } finally { await f.cleanup(); }
});

test("a regex search tests only the first 4 KB of a long line and says so", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), `${"x".repeat(5_000)}needle\nshort needle\n`);
    const ctx = chat(f);
    const note = "[Note: lines longer than 4 KB were tested only on their first 4 KB.]";
    assert.equal(content(await call(ctx, "search_files", { pattern: "needle", regex: true })), `a.txt:2: short needle\n${note}`);
    assert.equal(content(await call(ctx, "search_files", { pattern: "x{4097}", regex: true })), `No matches.\n${note}`);
    assert.equal(content(await call(ctx, "search_files", { pattern: "^x+$", regex: true })), `a.txt:1: ${"x".repeat(500)}…\n${note}`);
    // A literal search tests the whole line and adds no note.
    assert.equal(content(await call(ctx, "search_files", { pattern: "short" })), "a.txt:2: short needle");
    assert.equal(content(await call(ctx, "search_files", { pattern: "^short", regex: true, path: "a.txt" })), `a.txt:2: short needle\n${note}`);
  } finally { await f.cleanup(); }
});

test("globs keep their meaning, collapse repeated ** segments, and are bounded", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.project, "d", "e"), { recursive: true });
    await writeFile(join(f.project, "top.ts"), "hit\n");
    await writeFile(join(f.project, "d", "e", "deep.ts"), "hit\n");
    await writeFile(join(f.project, "d", "note.md"), "hit\n");
    await writeFile(join(f.project, `${"a".repeat(200)}.txt`), "hit\n");
    const ctx = chat(f);
    const search = (glob: string) => call(ctx, "search_files", { pattern: "hit", glob });
    assert.equal(content(await search("**/*.ts")), ["top.ts:1: hit", `${join("d", "e", "deep.ts")}:1: hit`].join("\n"));
    assert.equal(content(await search("*.md")), `${join("d", "note.md")}:1: hit`);
    assert.equal(content(await search("d/*.ts")), "No matches.");
    assert.equal(content(await search("d/**/deep.?s")), `${join("d", "e", "deep.ts")}:1: hit`);
    assert.equal(content(await search("d/**")), [`${join("d", "note.md")}:1: hit`, `${join("d", "e", "deep.ts")}:1: hit`].join("\n"));

    let started = performance.now();
    assert.equal(content(await search(`${"**/".repeat(80)}deep.ts`)), `${join("d", "e", "deep.ts")}:1: hit`);
    assert.ok(performance.now() - started < 1_000);
    started = performance.now();
    assert.equal(content(await search(`${"*a".repeat(120)}b`)), "No matches.");
    assert.ok(performance.now() - started < 1_000);
    started = performance.now();
    assert.deepEqual(await search(`${"**/".repeat(100)}x`), { kind: "refused", content: toolText.globTooLong });
    assert.deepEqual(await search("*".repeat(257)), { kind: "refused", content: toolText.globTooLong });
    assert.ok(performance.now() - started < 1_000);
  } finally { await f.cleanup(); }
});

test("the Bearer scheme is masked in any case, and a long eyJ- run is masked in linear time", () => {
  for (const text of ["Authorization: bearer abcdefghijklmnop", "Authorization: BEARER abcdefghijklmnop", "Authorization: BeArEr abcdefghijklmnop"]) {
    assert.equal(maskSecretValues(text), "Authorization: [redacted]");
  }
  const run = "eyJ-".repeat(8_192);
  let started = performance.now();
  assert.equal(maskSecretValues(run), run);
  assert.ok(performance.now() - started < 50, `took ${performance.now() - started} ms`);
  const dotted = `${"eyJ-".repeat(4_096)}.${"eyJ-".repeat(4_096)}.abcdefghij`;
  started = performance.now();
  assert.equal(maskSecretValues(dotted), "[redacted]");
  assert.ok(performance.now() - started < 50, `took ${performance.now() - started} ms`);
});

test("a secret that crosses the read_file 64 KB cap or the shell 32 KB cap is masked", { timeout: 15_000 }, async () => {
  const f = await fixture();
  try {
    // The cut falls 4 characters into the bearer value: too short for secretValue after the cut.
    await writeFile(join(f.project, "wide.txt"), `${"x".repeat(65_524)} Bearer abcdefghijklmnop\nnext\n`);
    const ctx = chat(f);
    const wide = content(await call(ctx, "read_file", { path: "wide.txt" }));
    assert.ok(!/bearer|abcd/i.test(wide));
    assert.match(wide, /\[redacted\]/);
    // A PEM block keeps its line count, so later line numbers do not move.
    await writeFile(join(f.project, "key.txt"), "-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----\nafter\n");
    assert.equal(content(await call(ctx, "read_file", { path: "key.txt", offset: 4 })), "after");
    assert.equal(content(await call(ctx, "search_files", { pattern: "MII" })), "No matches.");
    assert.equal(content(await call(ctx, "search_files", { pattern: "after" })), "key.txt:4: after");

    const output = await runShellCommand({ kind: "shell", command: "head -c 32758 /dev/zero | tr '\\0' x; echo ' Bearer abcdefghijklmnop'", cwd: f.project });
    assert.match(output, /^Exit code: 0\n/);
    assert.ok(!/bearer|abcd/i.test(output));
    assert.match(output, /\n\[Output truncated at 32 KB\.\]$/);
  } finally { await f.cleanup(); }
});

test("a write that fails after the temp write leaves the target unchanged and no temp file", async () => {
  const f = await fixture();
  try {
    const ctx = chat(f);
    const target = join(f.project, "a.txt");
    await writeFile(target, "original\n");
    const stale = writePreview(await call(ctx, "edit_file", { path: "a.txt", old_string: "original", new_string: "x" }));
    await writeFile(target, "changed\n");
    assert.equal(await executeApprovedWrite(stale), toolText.changedAfterPreview);
    assert.equal(await readFile(target, "utf8"), "changed\n");
    assert.deepEqual(await tempFiles(f.project), []);

    const fresh = writePreview(await call(ctx, "write_file", { path: "new.txt", content: "mine\n" }));
    await writeFile(join(f.project, "new.txt"), "someone else\n");
    assert.equal(await executeApprovedWrite(fresh), toolText.changedAfterPreview);
    assert.equal(await readFile(join(f.project, "new.txt"), "utf8"), "someone else\n");
    assert.deepEqual(await tempFiles(f.project), []);
  } finally { await f.cleanup(); }
});

test("a large write writes every byte and keeps the file mode", async () => {
  const f = await fixture();
  const umask = process.umask(0o077);
  try {
    const ctx = chat(f);
    const large = "0123456789abcdef\n".repeat(200_000);
    const create = writePreview(await call(ctx, "write_file", { path: "big.txt", content: large }));
    assert.equal(await executeApprovedWrite(create), "Wrote big.txt.");
    assert.equal(await readFile(join(f.project, "big.txt"), "utf8"), large);
    assert.equal((await stat(join(f.project, "big.txt"))).mode & 0o777, 0o644);
    assert.equal((await stat(join(f.project, "big.txt"))).nlink, 1);

    await writeFile(join(f.project, "private.txt"), "a\n", { mode: 0o600 });
    const edit = writePreview(await call(ctx, "edit_file", { path: "private.txt", old_string: "a", new_string: "b" }));
    assert.equal(await executeApprovedWrite(edit), "Edited private.txt.");
    assert.equal(await readFile(join(f.project, "private.txt"), "utf8"), "b\n");
    assert.equal((await stat(join(f.project, "private.txt"))).mode & 0o777, 0o600);
    assert.deepEqual(await tempFiles(f.project), []);
  } finally {
    process.umask(umask);
    await f.cleanup();
  }
});

test("the list_dir schema has no required path, and a path ending in / is refused for changes", async () => {
  const listDir = localToolDefinitions.find((tool) => tool.function.name === "list_dir");
  assert.ok(listDir);
  assert.equal("required" in listDir.function.parameters, false);
  const f = await fixture();
  try {
    await writeFile(join(f.project, "a.txt"), "a\n");
    const ctx = chat(f);
    assert.equal(content(await call(ctx, "list_dir", {})), "a.txt");
    assert.deepEqual(await call(ctx, "write_file", { path: "newdir/", content: "x" }), { kind: "refused", content: toolText.pathIsFolder });
    assert.deepEqual(await call(ctx, "edit_file", { path: "a.txt/", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.pathIsFolder });
    assert.deepEqual((await readdir(f.project)).sort(), [".inoai-connect", "a.txt"]);
  } finally { await f.cleanup(); }
});

// The glob meaning before T-0008 (globToRegExp at 5717ac8), kept here as the reference for compileGlob.
function oldGlobToRegExp(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      index++;
      if (glob[index + 1] === "/") { index++; source += "(?:.*/)?"; } else source += ".*";
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[\\^$.+()|[\]{}]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

test("compileGlob does not over-match after **/", () => {
  assert.equal(compileGlob("src/**/foo.ts")("src/barfoo.ts"), false);
  assert.equal(compileGlob("src/**/foo.ts")("src/foo.ts"), true);
  assert.equal(compileGlob("src/**/foo.ts")("src/a/b/foo.ts"), true);
  assert.equal(compileGlob("**/a")("xa"), false);
  assert.equal(compileGlob("**/a")("x/ba"), false);
  assert.equal(compileGlob("**/a")("a"), true);
  assert.equal(compileGlob("**/a")("x/y/a"), true);
  assert.equal(compileGlob("**/")("abc"), false);
  assert.equal(compileGlob("**/")("abc/"), true);
});

test("compileGlob keeps the old globToRegExp meaning", () => {
  const globs = ["**", "**/", "a/**", "**/a", "a/**/b", "?", "*", "a?c", "*.ts", "**/*.ts", "a/*/b", "**/**/a", "a/**/**", "**/**",
    "[a]", "(a)", "a+", "a$", "a\\b", "^a", "a.b", "{a}", "a|b", "*[*", "**(/)", "?+?"];
  const names = ["", "a", "b", "ab", "abc", "a/b", "a/c/b", "a/b/c", "x/a", "xa", "x/ba", "a/", "/a", "a.ts", "d/e/a.ts", "a/x/y/b",
    "[a]", "(a)", "a+", "aa", "a$", "a\\b", "^a", "a.b", "axb", "{a}", "a|b", "x[y", "x[/", "(/)", "x(/)", "a+a", "///"];
  for (const glob of globs) {
    const expected = oldGlobToRegExp(glob);
    const matcher = compileGlob(glob);
    for (const name of names) assert.equal(matcher(name), expected.test(name), `${glob} vs ${JSON.stringify(name)}`);
  }
  // Seeded fuzz over a small alphabet, so every token kind meets every other.
  let seed = 12345;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  const pick = (alphabet: string, length: number) => Array.from({ length }, () => alphabet[random(alphabet.length)]).join("");
  for (let round = 0; round < 20_000; round++) {
    const glob = pick("ab/*?.", random(9));
    const name = pick("ab/.", random(9));
    assert.equal(compileGlob(glob)(name), oldGlobToRegExp(glob).test(name), `${glob} vs ${JSON.stringify(name)}`);
  }
});

test("a read-only target and a setuid target are refused at preview and before the rename", async () => {
  const f = await fixture();
  try {
    const ctx = chat(f);
    const readOnly = join(f.project, "ro.txt");
    await writeFile(readOnly, "a\n");
    await chmod(readOnly, 0o444);
    assert.deepEqual(await call(ctx, "write_file", { path: "ro.txt", content: "x" }), { kind: "refused", content: toolText.readOnlyOrSpecial });
    assert.deepEqual(await call(ctx, "edit_file", { path: "ro.txt", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.readOnlyOrSpecial });

    const setuid = join(f.project, "suid.txt");
    await writeFile(setuid, "a\n");
    await chmod(setuid, 0o4755);
    assert.equal((await stat(setuid)).mode & 0o4000, 0o4000);
    assert.deepEqual(await call(ctx, "edit_file", { path: "suid.txt", old_string: "a", new_string: "b" }), { kind: "refused", content: toolText.readOnlyOrSpecial });

    // A mode change after the preview is caught by the re-checks before the rename.
    const target = join(f.project, "late.txt");
    await writeFile(target, "a\n");
    const toReadOnly = writePreview(await call(ctx, "edit_file", { path: "late.txt", old_string: "a", new_string: "b" }));
    await chmod(target, 0o444);
    assert.equal(await executeApprovedWrite(toReadOnly), toolText.readOnlyOrSpecial);
    await chmod(target, 0o644);
    const toSetgid = writePreview(await call(ctx, "edit_file", { path: "late.txt", old_string: "a", new_string: "b" }));
    await chmod(target, 0o2644);
    if (((await stat(target)).mode & 0o2000) !== 0) assert.equal(await executeApprovedWrite(toSetgid), toolText.readOnlyOrSpecial);
    await chmod(target, 0o644);
    assert.equal(await readFile(target, "utf8"), "a\n");
    assert.equal(await readFile(readOnly, "utf8"), "a\n");
    assert.equal(await readFile(setuid, "utf8"), "a\n");
    assert.deepEqual(await tempFiles(f.project), []);
  } finally { await f.cleanup(); }
});

test("a regex worker error between files is recorded, not thrown, and the next match fails closed", async () => {
  const search = new RegexSearch("a");
  try {
    assert.deepEqual(await search.match("a\nb\na", 10), { found: [0, 2], longLine: false });
    // Without the persistent listener, emitting `error` with no listener would throw here.
    (search as unknown as { worker: { emit: (event: string, error: Error) => boolean } }).worker.emit("error", new Error("worker failed"));
    assert.equal(await search.match("a", 10), "failed");
  } finally { search.end(); }
});
