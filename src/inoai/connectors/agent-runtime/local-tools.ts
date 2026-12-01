import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { secretValue } from "../../conversation/prompt-context.js";
import { unifiedDiff } from "./unified-diff.js";

// The IP-0010 local tool layer: tool definitions, the per-call policy, safe reads, write previews, and the M7 write
// re-checks. The shell runner lives in local-shell.ts. This module reads no configuration: the caller passes the
// working folder, the runtime home path, and the policy.

/** Tool policy for one Turn. A missing policy must be treated as `read-only` by the caller, never as `chat`. */
export type ToolPolicy = { mode: "chat" } | { mode: "task"; writeRoot: string } | { mode: "read-only" };

export type ToolContext = { workingFolder: string; runtimeHomePath: string; policy: ToolPolicy };

/** A write or edit waiting for owner approval. `previousHash` is the sha256 hex of the current file, or null if absent. */
export type WritePreview = {
  kind: "write" | "edit";
  path: string;
  realPath: string;
  previousHash: string | null;
  diff: string;
  content: string;
};

export type ShellPreview = { kind: "shell"; command: string; cwd: string };

export type ToolPreview = WritePreview | ShellPreview;

export type ToolDecision =
  | { kind: "result"; content: string }
  | { kind: "needs-approval"; preview: ToolPreview }
  | { kind: "refused"; content: string };

export const toolText = {
  invalidArguments: "Refused: invalid arguments.",
  unknownTool: "Refused: unknown tool.",
  outsideProject: "Refused: path is outside the project folder.",
  protectedPath: "Refused: path is protected.",
  notFound: "Refused: path does not exist.",
  notRegularFile: "Refused: not a regular file.",
  notDirectory: "Refused: not a directory.",
  binaryFile: "Refused: binary file.",
  tooLarge: "Refused: file is too large.",
  unsafeFile: "Refused: the file is a link or has more than one hard link.",
  writeNotAllowed: "Refused: file changes are not allowed in this mode.",
  shellNotAllowed: "Refused: shell commands are not allowed in this mode.",
  taskWriteOutside: "Refused: a Task Run may change files only inside its output folder.",
  resultFile: "Refused: result.md is written by inoai.",
  editNoMatch: "Refused: old_string matches no text. It must match exactly once. Text shown as [redacted] cannot be matched.",
  editManyMatches: "Refused: old_string matches more than once. Add context so it matches exactly once.",
  changedAfterPreview: "Refused: the file changed after the preview.",
  commandMentionsProtected: "Refused: the command mentions a protected path.",
  failed: "Error: the tool failed.",
  noChange: "No change: the new content is the same as the current content.",
} as const;

const readLineCap = 2_000;
const readByteCap = 64 * 1024;
const readFileLimit = 8 * 1024 * 1024;
const changeFileLimit = 1024 * 1024;
const listEntryCap = 500;
const searchMatchCap = 200;
const searchFileLimit = 1024 * 1024;
const searchLineLimit = 500;
const binaryProbeBytes = 8 * 1024;

const pathProperty = { type: "string", description: "File path. Relative paths resolve against the project folder." };

/** The OpenAI `tools` definitions, in a fixed order. */
export const localToolDefinitions = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file. Returns at most 2000 lines and 64 KB; a cut result says so.",
      parameters: {
        type: "object",
        properties: {
          path: pathProperty,
          offset: { type: "integer", minimum: 1, description: "First line to return, 1-based. Default 1." },
          limit: { type: "integer", minimum: 1, maximum: readLineCap, description: "Number of lines to return. Default and maximum 2000." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List a folder. Folders end with /, symbolic links with @. Returns at most 500 entries.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Folder path. Default is the project folder." } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Search text files for a pattern. Returns at most 200 matches as path:line: text. Skips binary files and files over 1 MB.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Text to find, or a JavaScript regular expression when regex is true." },
          regex: { type: "boolean", description: "Treat pattern as a regular expression. Default false." },
          path: { type: "string", description: "Folder or file to search. Default is the project folder." },
          glob: { type: "string", description: "Only search files whose path matches this glob, for example **/*.ts or *.md." },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or replace a whole file. Missing parent folders are created. The owner may need to approve the change.",
      parameters: {
        type: "object",
        properties: { path: pathProperty, content: { type: "string", description: "The full new file content." } },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace one exact text match in a file. old_string must match exactly once. The owner may need to approve the change.",
      parameters: {
        type: "object",
        properties: {
          path: pathProperty,
          old_string: { type: "string", description: "Exact text to replace. It must occur exactly once." },
          new_string: { type: "string", description: "Replacement text." },
        },
        required: ["path", "old_string", "new_string"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "Run a shell command in the project folder with /bin/sh. The owner must approve it. 120 s timeout; output is capped at 32 KB.",
      parameters: {
        type: "object",
        properties: { command: { type: "string", description: "The exact command to run." } },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
] as const;

/** Replaces every value-shaped secret (`secretValue`) with `[redacted]`. Applied to every tool result. */
export function maskSecretValues(text: string): string {
  return text.replace(new RegExp(secretValue.source, `${secretValue.flags.replace("g", "")}g`), "[redacted]");
}

/**
 * The fail-closed shell mention rule (M2): true when the command text mentions `.env`, `.inoai-connect`, `.robin-`,
 * `.git/`, or the runtime home path (as given or as its real path). Case is ignored. This is a guard against obvious
 * mistakes, not a sandbox.
 */
export async function commandMentionsProtectedPath(command: string, runtimeHomePath: string): Promise<boolean> {
  const text = command.toLowerCase();
  const homes = [resolve(runtimeHomePath), await realpath(runtimeHomePath).catch(() => resolve(runtimeHomePath))];
  return [".env", ".inoai-connect", ".robin-", ".git/", ...homes.map((home) => home.toLowerCase())].some((needle) => text.includes(needle));
}

function inside(child: string, root: string): boolean {
  return child === root || child.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function protectedName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith(".inoai-connect") || lower.startsWith(".robin-") || lower === ".git" || lower === ".env" || lower.startsWith(".env.");
}

function hasProtectedSegment(real: string, base: string): boolean {
  return relative(base, real).split(sep).some((segment) => segment !== "" && protectedName(segment));
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}

/** realpath of the path, or of its nearest existing parent with the missing names appended. */
async function realOrNearest(path: string): Promise<string> {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = await realpath(current);
      return missing.length ? join(real, ...missing.reverse()) : real;
    } catch (error) {
      const parent = dirname(current);
      if ((errorCode(error) !== "ENOENT" && errorCode(error) !== "ENOTDIR") || parent === current) throw error;
      missing.push(basename(current));
      current = parent;
    }
  }
}

type Roots = { working: string; realWorking: string; realHome: string; realWriteRoot?: string; writeRoot?: string };

async function resolveRoots(context: ToolContext): Promise<Roots> {
  const realWorking = await realpath(context.workingFolder);
  const realHome = await realOrNearest(resolve(context.runtimeHomePath));
  if (context.policy.mode !== "task") return { working: resolve(context.workingFolder), realWorking, realHome };
  const writeRoot = resolve(context.policy.writeRoot);
  return { working: resolve(context.workingFolder), realWorking, realHome, writeRoot, realWriteRoot: await realpath(writeRoot) };
}

type Resolved = { ok: true; real: string; display: string } | { ok: false; text: string };

/** True for a path inside the runtime home, except inside the Task write root (B1). */
function skippedHomePath(roots: Roots, real: string): boolean {
  return inside(real, roots.realHome) && !(roots.realWriteRoot !== undefined && inside(real, roots.realWriteRoot));
}

function displayPath(roots: Roots, real: string): string {
  if (inside(real, roots.realWorking) && real !== roots.realWorking) return relative(roots.realWorking, real);
  return real === roots.realWorking ? "." : real;
}

/** Resolves a path for reading: inside the Task write root (B1), or inside the working folder and not protected. */
async function resolveForRead(roots: Roots, raw: string): Promise<Resolved> {
  const real = await realOrNearest(resolve(roots.working, raw));
  if (roots.realWriteRoot && inside(real, roots.realWriteRoot)) {
    return hasProtectedSegment(real, roots.realWriteRoot) ? { ok: false, text: toolText.protectedPath } : { ok: true, real, display: displayPath(roots, real) };
  }
  if (!inside(real, roots.realWorking)) return { ok: false, text: toolText.outsideProject };
  if (hasProtectedSegment(real, roots.realWorking) || inside(real, roots.realHome)) return { ok: false, text: toolText.protectedPath };
  return { ok: true, real, display: displayPath(roots, real) };
}

/**
 * Resolves a Task-mode write target (B1). The given path must lie under the write root lexically; every level below
 * the root is checked with lstat and a symlink is refused, as `writeTaskRunResult` does. `result.md` is refused.
 */
async function resolveForTaskWrite(roots: Roots, raw: string): Promise<Resolved> {
  const absolute = resolve(roots.working, raw);
  const realWriteRoot = roots.realWriteRoot as string;
  const rel = [roots.writeRoot as string, realWriteRoot]
    .map((root) => relative(root, absolute))
    .find((candidate) => candidate !== "" && !candidate.startsWith("..") && !isAbsolute(candidate));
  if (rel === undefined) {
    const real = await realOrNearest(absolute).catch(() => absolute);
    return { ok: false, text: inside(real, roots.realWorking) || inside(real, realWriteRoot) ? toolText.taskWriteOutside : toolText.outsideProject };
  }
  const segments = rel.split(sep);
  if (segments.some(protectedName)) return { ok: false, text: toolText.protectedPath };
  if (segments.length === 1 && segments[0].toLowerCase() === "result.md") return { ok: false, text: toolText.resultFile };
  let current = realWriteRoot;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    let info;
    try { info = await lstat(current); } catch (error) {
      if (errorCode(error) === "ENOENT") break;
      throw error;
    }
    if (info.isSymbolicLink()) return { ok: false, text: toolText.unsafeFile };
    if (index < segments.length - 1 && !info.isDirectory()) return { ok: false, text: toolText.notDirectory };
  }
  const real = join(realWriteRoot, ...segments);
  return { ok: true, real, display: displayPath(roots, real) };
}

type FileRead = { ok: true; bytes: Buffer; nlink: number } | { ok: false; text: string };

/**
 * Opens with O_RDONLY|O_NONBLOCK|O_NOFOLLOW (M6), so a FIFO cannot block the open, then requires fstat to report a
 * regular file of at most `limit` bytes.
 */
async function readRegularFile(real: string, limit: number): Promise<FileRead> {
  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, text: toolText.notFound };
    if (code === "ELOOP" || code === "EMLINK") return { ok: false, text: toolText.unsafeFile };
    if (code === "EISDIR") return { ok: false, text: toolText.notRegularFile };
    return { ok: false, text: toolText.failed };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, text: toolText.notRegularFile };
    if (info.size > limit) return { ok: false, text: toolText.tooLarge };
    const buffer = Buffer.alloc(info.size);
    let total = 0;
    while (total < info.size) {
      const { bytesRead } = await handle.read(buffer, total, info.size - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    return { ok: true, bytes: buffer.subarray(0, total), nlink: info.nlink };
  } finally { await handle.close(); }
}

function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, binaryProbeBytes).includes(0);
}

function hashOf(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Args = Record<string, unknown>;

function parseArgs(raw: string): Args | undefined {
  try {
    const value: unknown = JSON.parse(raw === "" ? "{}" : raw);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Args : undefined;
  } catch { return undefined; }
}

function stringArg(args: Args, name: string, options: { optional?: boolean; allowEmpty?: boolean } = {}): string | undefined | null {
  const value = args[name];
  if (value === undefined) return options.optional ? undefined : null;
  if (typeof value !== "string" || value.includes("\0") || (!options.allowEmpty && value === "")) return null;
  return value;
}

function positiveIntArg(args: Args, name: string): number | undefined | null {
  const value = args[name];
  if (value === undefined) return undefined;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

async function readFileTool(roots: Roots, args: Args): Promise<ToolDecision> {
  const path = stringArg(args, "path");
  const offset = positiveIntArg(args, "offset");
  const limit = positiveIntArg(args, "limit");
  if (path === null || path === undefined || offset === null || limit === null) return { kind: "refused", content: toolText.invalidArguments };
  const target = await resolveForRead(roots, path);
  if (!target.ok) return { kind: "refused", content: target.text };
  const file = await readRegularFile(target.real, readFileLimit);
  if (!file.ok) return { kind: "refused", content: file.text };
  if (isBinary(file.bytes)) return { kind: "refused", content: toolText.binaryFile };
  const text = file.bytes.toString("utf8");
  if (text === "") return { kind: "result", content: "(empty file)" };
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const first = offset ?? 1;
  if (first > lines.length) return { kind: "result", content: `(no lines: the file has ${lines.length} lines)` };
  const wanted = Math.min(limit ?? readLineCap, readLineCap);
  const out: string[] = [];
  let bytes = 0;
  let byteCut = false;
  for (let index = first - 1; index < lines.length && out.length < wanted; index++) {
    const size = Buffer.byteLength(lines[index]) + 1;
    if (bytes + size > readByteCap) {
      if (out.length === 0) out.push(Buffer.from(lines[index]).subarray(0, readByteCap).toString("utf8"));
      byteCut = true;
      break;
    }
    out.push(lines[index]);
    bytes += size;
  }
  const last = first + out.length - 1;
  let content = out.join("\n");
  if (byteCut || last < lines.length) {
    content += `\n[Truncated: showing lines ${first}-${last} of ${lines.length}${byteCut ? " (64 KB limit)" : ""}. Use offset to read more.]`;
  }
  return { kind: "result", content };
}

async function listDirTool(roots: Roots, args: Args): Promise<ToolDecision> {
  const path = stringArg(args, "path", { optional: true });
  if (path === null) return { kind: "refused", content: toolText.invalidArguments };
  const target = await resolveForRead(roots, path ?? ".");
  if (!target.ok) return { kind: "refused", content: target.text };
  let entries;
  try { entries = await readdir(target.real, { withFileTypes: true }); } catch (error) {
    const code = errorCode(error);
    return { kind: "refused", content: code === "ENOENT" ? toolText.notFound : code === "ENOTDIR" ? toolText.notDirectory : toolText.failed };
  }
  const names = entries
    .filter((entry) => !protectedName(entry.name) && !skippedHomePath(roots, join(target.real, entry.name)))
    .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : entry.isSymbolicLink() ? "@" : ""}`)
    .sort();
  if (names.length === 0) return { kind: "result", content: "(empty folder)" };
  const shown = names.slice(0, listEntryCap);
  const note = names.length > listEntryCap ? `\n[Truncated: showing ${listEntryCap} of ${names.length} entries.]` : "";
  return { kind: "result", content: `${shown.join("\n")}${note}` };
}

function globToRegExp(glob: string): RegExp {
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

async function searchFilesTool(roots: Roots, args: Args): Promise<ToolDecision> {
  const pattern = stringArg(args, "pattern");
  const path = stringArg(args, "path", { optional: true });
  const glob = stringArg(args, "glob", { optional: true });
  const regex = args.regex;
  if (pattern === null || pattern === undefined || path === null || glob === null || (regex !== undefined && typeof regex !== "boolean")) {
    return { kind: "refused", content: toolText.invalidArguments };
  }
  let matcher: (line: string) => boolean;
  if (regex === true) {
    let expression: RegExp;
    try { expression = new RegExp(pattern); } catch { return { kind: "refused", content: toolText.invalidArguments }; }
    matcher = (line) => expression.test(line);
  } else matcher = (line) => line.includes(pattern);
  const globMatcher = glob === undefined ? undefined : globToRegExp(glob);
  const target = await resolveForRead(roots, path ?? ".");
  if (!target.ok) return { kind: "refused", content: target.text };
  let rootInfo;
  try { rootInfo = await lstat(target.real); } catch { return { kind: "refused", content: toolText.notFound }; }
  const matches: string[] = [];
  let capped = false;
  const searchFile = async (real: string, relativeName: string): Promise<void> => {
    if (globMatcher && !(glob?.includes("/") ? globMatcher.test(relativeName) : globMatcher.test(basename(relativeName)))) return;
    const file = await readRegularFile(real, searchFileLimit);
    if (!file.ok || isBinary(file.bytes)) return;
    const lines = file.bytes.toString("utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      if (!matcher(line)) continue;
      if (matches.length >= searchMatchCap) { capped = true; return; }
      const shown = line.length > searchLineLimit ? `${line.slice(0, searchLineLimit)}…` : line;
      matches.push(`${displayPath(roots, real)}:${index + 1}: ${shown}`);
    }
  };
  if (rootInfo.isFile()) await searchFile(target.real, basename(target.real));
  else if (rootInfo.isDirectory()) {
    const stack: Array<{ real: string; rel: string }> = [{ real: target.real, rel: "" }];
    while (stack.length && !capped) {
      const folder = stack.pop() as { real: string; rel: string };
      let entries;
      try { entries = await readdir(folder.real, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const subfolders: Array<{ real: string; rel: string }> = [];
      for (const entry of entries) {
        if (capped) break;
        const real = join(folder.real, entry.name);
        const rel = folder.rel ? `${folder.rel}/${entry.name}` : entry.name;
        if (protectedName(entry.name) || skippedHomePath(roots, real)) continue;
        if (entry.isDirectory()) subfolders.push({ real, rel });
        else if (entry.isFile()) await searchFile(real, rel);
      }
      stack.push(...subfolders.reverse());
    }
  } else return { kind: "refused", content: toolText.notRegularFile };
  if (matches.length === 0) return { kind: "result", content: "No matches." };
  return { kind: "result", content: `${matches.join("\n")}${capped ? `\n[Truncated: stopped after ${searchMatchCap} matches.]` : ""}` };
}

/** Builds a write preview: reads the current file safely (or notes it is absent) and computes the full diff. */
async function buildWritePreview(kind: "write" | "edit", real: string, display: string, next: (current: string | null) => string | ToolDecision): Promise<WritePreview | ToolDecision> {
  let current: string | null = null;
  let previousHash: string | null = null;
  let exists = true;
  try { await lstat(real); } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    exists = false;
  }
  if (exists) {
    const file = await readRegularFile(real, changeFileLimit);
    if (!file.ok) return { kind: "refused", content: file.text };
    if (file.nlink !== 1) return { kind: "refused", content: toolText.unsafeFile };
    if (isBinary(file.bytes)) return { kind: "refused", content: toolText.binaryFile };
    current = file.bytes.toString("utf8");
    previousHash = hashOf(file.bytes);
  }
  const content = next(current);
  if (typeof content !== "string") return content;
  if (current === content) return { kind: "result", content: toolText.noChange };
  return { kind, path: display, realPath: real, previousHash, diff: unifiedDiff(display, current, content), content };
}

function editContent(oldString: string, newString: string): (current: string | null) => string | ToolDecision {
  return (current) => {
    if (current === null) return { kind: "refused", content: toolText.notFound };
    const first = current.indexOf(oldString);
    if (first < 0) return { kind: "refused", content: toolText.editNoMatch };
    if (current.indexOf(oldString, first + 1) >= 0) return { kind: "refused", content: toolText.editManyMatches };
    return current.slice(0, first) + newString + current.slice(first + oldString.length);
  };
}

async function changeTool(roots: Roots, policy: ToolPolicy, kind: "write" | "edit", args: Args): Promise<ToolDecision> {
  if (policy.mode === "read-only") return { kind: "refused", content: toolText.writeNotAllowed };
  const path = stringArg(args, "path");
  if (path === null || path === undefined) return { kind: "refused", content: toolText.invalidArguments };
  let next: (current: string | null) => string | ToolDecision;
  if (kind === "write") {
    const content = stringArg(args, "content", { allowEmpty: true });
    if (content === null || content === undefined) return { kind: "refused", content: toolText.invalidArguments };
    next = () => content;
  } else {
    const oldString = stringArg(args, "old_string");
    const newString = stringArg(args, "new_string", { allowEmpty: true });
    if (oldString === null || oldString === undefined || newString === null || newString === undefined) return { kind: "refused", content: toolText.invalidArguments };
    next = editContent(oldString, newString);
  }
  const target = policy.mode === "task" ? await resolveForTaskWrite(roots, path) : await resolveForRead(roots, path);
  if (!target.ok) return { kind: "refused", content: target.text };
  const preview = await buildWritePreview(kind, target.real, target.display, next);
  if (!("realPath" in preview)) return preview;
  if (policy.mode === "chat") return { kind: "needs-approval", preview };
  return { kind: "result", content: await executeApprovedWrite(preview) };
}

/**
 * Decides one tool call. Reads run now. In `chat` mode, writes, edits, and shell commands return a preview that needs
 * owner approval. In `task` mode, writes and edits inside `writeRoot` run now and everything else that changes state is
 * refused. In `read-only` mode, only reads run. Every returned text is fixed or masked with `secretValue`.
 */
export async function decideToolCall(context: ToolContext, toolName: string, rawArguments: string): Promise<ToolDecision> {
  const args = parseArgs(rawArguments);
  if (args === undefined) return { kind: "refused", content: toolText.invalidArguments };
  let decision: ToolDecision;
  try {
    const roots = await resolveRoots(context);
    switch (toolName) {
      case "read_file": decision = await readFileTool(roots, args); break;
      case "list_dir": decision = await listDirTool(roots, args); break;
      case "search_files": decision = await searchFilesTool(roots, args); break;
      case "write_file": decision = await changeTool(roots, context.policy, "write", args); break;
      case "edit_file": decision = await changeTool(roots, context.policy, "edit", args); break;
      case "run_shell": decision = await shellDecision(roots, context, args); break;
      default: decision = { kind: "refused", content: toolText.unknownTool };
    }
  } catch {
    decision = { kind: "refused", content: toolText.failed };
  }
  if (decision.kind === "needs-approval") return decision;
  return decision.kind === "result" ? { kind: "result", content: maskSecretValues(decision.content) } : { kind: "refused", content: maskSecretValues(decision.content) };
}

async function shellDecision(roots: Roots, context: ToolContext, args: Args): Promise<ToolDecision> {
  if (context.policy.mode !== "chat") return { kind: "refused", content: toolText.shellNotAllowed };
  const command = stringArg(args, "command");
  if (command === null || command === undefined || command.trim() === "") return { kind: "refused", content: toolText.invalidArguments };
  if (await commandMentionsProtectedPath(command, context.runtimeHomePath)) return { kind: "refused", content: toolText.commandMentionsProtected };
  return { kind: "needs-approval", preview: { kind: "shell", command, cwd: roots.realWorking } };
}

/**
 * Applies a write or edit preview after approval (or at once for a Task-mode write) with the M7 re-checks: the real
 * path must be unchanged, the file is opened with O_NOFOLLOW, it must be a regular file with one link, and its content
 * hash must equal the preview hash (or the file must still be absent). Returns fixed, masked text.
 */
export async function executeApprovedWrite(preview: WritePreview): Promise<string> {
  try {
    if (await realOrNearest(preview.realPath) !== preview.realPath) return toolText.changedAfterPreview;
    if (preview.previousHash === null) {
      const folder = dirname(preview.realPath);
      await mkdir(folder, { recursive: true });
      if (await realpath(folder) !== folder) return toolText.changedAfterPreview;
      let handle;
      try {
        handle = await open(preview.realPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      } catch (error) {
        return errorCode(error) === "EEXIST" || errorCode(error) === "ELOOP" ? toolText.changedAfterPreview : toolText.failed;
      }
      try { await handle.writeFile(preview.content, "utf8"); } finally { await handle.close(); }
    } else {
      let handle;
      try {
        handle = await open(preview.realPath, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      } catch (error) {
        return ["ENOENT", "ELOOP", "EMLINK", "ENOTDIR", "EISDIR"].includes(errorCode(error) ?? "") ? toolText.changedAfterPreview : toolText.failed;
      }
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || info.size > changeFileLimit) return toolText.changedAfterPreview;
        const buffer = Buffer.alloc(info.size);
        let total = 0;
        while (total < info.size) {
          const { bytesRead } = await handle.read(buffer, total, info.size - total, total);
          if (bytesRead === 0) break;
          total += bytesRead;
        }
        if (hashOf(buffer.subarray(0, total)) !== preview.previousHash) return toolText.changedAfterPreview;
        await handle.truncate(0);
        await handle.write(Buffer.from(preview.content, "utf8"), 0, Buffer.byteLength(preview.content), 0);
      } finally { await handle.close(); }
    }
    return maskSecretValues(`${preview.kind === "write" ? "Wrote" : "Edited"} ${preview.path}.`);
  } catch {
    return toolText.failed;
  }
}
