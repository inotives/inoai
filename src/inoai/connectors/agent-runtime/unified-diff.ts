// A small line-based unified diff (IP-0010 approval previews). It trims the common prefix and suffix, then runs an LCS
// on the middle. When the middle is too large for the LCS table, the middle is shown as fully removed and re-added,
// which is still a correct diff, only not minimal.

const contextLines = 3;
const lcsCellLimit = 4_000_000;
const noNewlineMarker = "\u0000no-newline";

type Op = { type: " " | "-" | "+"; line: string };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  else lines[lines.length - 1] += noNewlineMarker;
  return lines;
}

function diffOps(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ops: Op[] = a.slice(0, start).map((line) => ({ type: " ", line }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > lcsCellLimit) {
    ops.push(...midA.map((line): Op => ({ type: "-", line })), ...midB.map((line): Op => ({ type: "+", line })));
  } else {
    const n = midA.length;
    const m = midB.length;
    const table = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * (m + 1) + j] = midA[i] === midB[j]
          ? table[(i + 1) * (m + 1) + j + 1] + 1
          : Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) { ops.push({ type: " ", line: midA[i] }); i++; j++; }
      else if (i < n && (j === m || table[(i + 1) * (m + 1) + j] >= table[i * (m + 1) + j + 1])) { ops.push({ type: "-", line: midA[i] }); i++; }
      else { ops.push({ type: "+", line: midB[j] }); j++; }
    }
  }
  ops.push(...a.slice(endA).map((line): Op => ({ type: " ", line })));
  return ops;
}

function render(op: Op): string[] {
  if (!op.line.endsWith(noNewlineMarker)) return [`${op.type}${op.line}`];
  return [`${op.type}${op.line.slice(0, -noNewlineMarker.length)}`, "\\ No newline at end of file"];
}

/**
 * Returns a unified diff from `oldText` to `newText` with `---`/`+++` headers and `@@` hunks (3 context lines), or ""
 * when the texts are equal. `oldText === null` means a new file: the old side is `/dev/null` and every line is added.
 */
export function unifiedDiff(path: string, oldText: string | null, newText: string): string {
  if (oldText === newText) return "";
  const ops = diffOps(splitLines(oldText ?? ""), splitLines(newText));
  const changes = ops.flatMap((op, index) => (op.type === " " ? [] : [index]));
  if (changes.length === 0) return "";
  const out = [oldText === null ? "--- /dev/null" : `--- a/${path}`, `+++ b/${path}`];
  // Line numbers before each op, 1-based.
  const oldLine: number[] = [];
  const newLine: number[] = [];
  let o = 1;
  let n = 1;
  for (const op of ops) {
    oldLine.push(o);
    newLine.push(n);
    if (op.type !== "+") o++;
    if (op.type !== "-") n++;
  }
  let index = 0;
  while (index < changes.length) {
    const first = changes[index];
    let last = first;
    while (index + 1 < changes.length && changes[index + 1] - last <= 2 * contextLines + 1) last = changes[++index];
    index++;
    const from = Math.max(0, first - contextLines);
    const to = Math.min(ops.length - 1, last + contextLines);
    const hunk = ops.slice(from, to + 1);
    const oldCount = hunk.filter((op) => op.type !== "+").length;
    const newCount = hunk.filter((op) => op.type !== "-").length;
    const oldStart = oldCount === 0 ? oldLine[from] - 1 : oldLine[from];
    const newStart = newCount === 0 ? newLine[from] - 1 : newLine[from];
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of hunk) out.push(...render(op));
  }
  return `${out.join("\n")}\n`;
}
