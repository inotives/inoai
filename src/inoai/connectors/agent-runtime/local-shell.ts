import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import process from "node:process";

import { maskSecretValues, type ShellPreview } from "./local-tools.js";

// The IP-0010 shell runner (D4, M6). It runs an approved command plainly: no OS sandbox. The approved command text is
// the control. The process runs in its own process group so a timeout or cancel can stop the whole group.

const outputCap = 32 * 1024;
// Extra bytes kept past the cap so a secret that crosses the cap is still masked before the final cut. 16 KB covers
// a long JWT; memory stays bounded at cap + slack.
const maskSlack = 16 * 1024;

export type ShellRunOptions = {
  signal?: AbortSignal;
  /** Default 120,000 ms. */
  timeoutMs?: number;
  /** Delay between SIGTERM and SIGKILL to the process group. Default 5,000 ms. */
  killGraceMs?: number;
  /** How long to wait for the pipes to close after the shell exits. Default 2,000 ms. */
  drainMs?: number;
};

/** Only PATH, HOME, LANG, TMPDIR, and TERM=dumb. Nothing from the runtime home's .env and no key. */
export function minimalShellEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: process.env.HOME || homedir(),
    LANG: process.env.LANG || "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR || tmpdir(),
    TERM: "dumb",
  };
}

/**
 * Runs an approved shell command with `/bin/sh -c` in `preview.cwd`. stdin is ignored. On timeout or abort, the
 * process group gets SIGTERM, then SIGKILL after the grace delay. The call settles on the shell's exit plus a drain
 * deadline, so background children cannot hold it open. Returns the exit status plus merged stdout and stderr,
 * masked with `secretValue` and capped at 32 KB.
 */
export function runShellCommand(preview: ShellPreview, options: ShellRunOptions = {}): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const killGraceMs = options.killGraceMs ?? 5_000;
  const drainMs = options.drainMs ?? 2_000;
  return new Promise((resolve) => {
    if (options.signal?.aborted) { resolve("Not run: the command was cancelled."); return; }
    const chunks: Buffer[] = [];
    let kept = 0;
    let total = 0;
    let stopped: "timeout" | "cancel" | undefined;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let settled = false;
    let drainTimer: NodeJS.Timeout | undefined;
    const child = spawn("/bin/sh", ["-c", preview.command], {
      cwd: preview.cwd,
      detached: true,
      env: minimalShellEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk: Buffer) => {
      total += chunk.length;
      if (kept >= outputCap + maskSlack) return;
      const part = chunk.subarray(0, outputCap + maskSlack - kept);
      chunks.push(part);
      kept += part.length;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try { process.kill(-child.pid, signal); } catch { /* the group is already gone */ }
    };
    const stop = (reason: "timeout" | "cancel") => {
      if (stopped || settled) return;
      stopped = reason;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), killGraceMs).unref();
    };
    const onAbort = () => stop("cancel");
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      const status = stopped === "timeout"
        ? `Exit: timed out after ${Math.round(timeoutMs / 1000)} s; the process group was stopped.`
        : stopped === "cancel"
          ? "Exit: cancelled; the process group was stopped."
          : exit === undefined
            ? "Exit: the command could not be started."
            : exit.code !== null ? `Exit code: ${exit.code}` : `Exit: killed by ${exit.signal ?? "a signal"}`;
      const masked = maskSecretValues(Buffer.concat(chunks).toString("utf8"));
      const output = Buffer.from(masked, "utf8");
      const cut = output.length > outputCap || total > outputCap;
      const shown = output.length > outputCap ? output.subarray(0, outputCap).toString("utf8") : masked;
      resolve(`${status}\n${shown}${cut ? "\n[Output truncated at 32 KB.]" : ""}`);
    };
    child.on("error", () => finish());
    child.on("exit", (code, signal) => {
      exit = { code, signal };
      drainTimer = setTimeout(finish, drainMs);
    });
    child.on("close", finish);
  });
}
