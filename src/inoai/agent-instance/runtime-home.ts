import { execFile as execFileCallback } from "node:child_process";
import { lstatSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { defaultAgentProfile } from "./profile.js";
import { EnabledSkillsDocument, validateEnabledSkills } from "../skills/skill-manifest.js";
import { roleCatalog } from "../roles/role-catalog.generated.js";

const execFile = promisify(execFileCallback);

const templates = {
  ".env": "",
  "agent.md": defaultAgentProfile,
  "skills-enabled.json": `${JSON.stringify({ version: 1, skills: [] } satisfies EnabledSkillsDocument)}\n`,
} as const;

export type RuntimeHome = {
  directory: string;
  envFile: string;
  agentFile: string;
  skillsDirectory: string;
  skillsEnabledFile: string;
  rolesDirectory: string;
  /** Optional, owner-edited; bootstrap never creates it. */
  connectionsFile: string;
  databaseFile: string;
  lockFile: string;
};

export type RuntimeHomeLockRecord = {
  pid: number;
  started_at: string;
  token: string;
};

let selfProcessStartTime: Promise<string | undefined> | undefined;

/**
 * Returns the macOS-native process start-time value used for lock identity.
 *
 * The fallback is limited to this process because Node can provide a reliable
 * start estimate for itself, but not for an arbitrary PID. A missing value for
 * another process must remain unverifiable so startup can fail closed.
 */
export async function getMacProcessStartTime(pid: number): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;
  if (pid === process.pid && selfProcessStartTime) return selfProcessStartTime;
  const lookup = (async () => {
    try {
      const result = await execFile("ps", ["-p", String(pid), "-o", "lstart="]);
      const value = result.stdout.trim();
      return value || undefined;
    } catch (error: unknown) {
      if (pid !== process.pid) return undefined;
      return new Date(Date.now() - process.uptime() * 1_000).toISOString();
    }
  })();
  if (pid === process.pid) selfProcessStartTime = lookup;
  return lookup;
}

export class InvalidRuntimeHomeError extends Error {
  constructor(connectDirectory: string) {
    super(`Runtime home must be a direct-child inoai-connect*, .inoai-connect*, or .robin-* directory: ${connectDirectory}`);
    this.name = "InvalidRuntimeHomeError";
  }
}

export class UnsafeRuntimeHomeError extends Error {
  constructor(directory: string) {
    super(`Runtime home must not be a symlink: ${directory}`);
    this.name = "UnsafeRuntimeHomeError";
  }
}

/**
 * Picks the folder for a home named implicitly (the default home or `--agent <name>`): the existing dot folder
 * `.<name>` keeps working, otherwise the visible `<name>` is used.
 */
export function implicitHomeName(launchDirectory: string, name: string): string {
  try {
    lstatSync(join(launchDirectory, `.${name}`));
    return `.${name}`;
  } catch {
    return name;
  }
}

export function resolveRuntimeHome(launchDirectory: string, connectDirectory = implicitHomeName(launchDirectory, "inoai-connect")): RuntimeHome {
  const direct = connectDirectory.startsWith("direct:");
  if (direct && !isAbsolute(connectDirectory.slice("direct:".length))) throw new InvalidRuntimeHomeError(connectDirectory);
  if (!direct && (
    (!connectDirectory.startsWith(".inoai-connect") && !connectDirectory.startsWith("inoai-connect") && !connectDirectory.startsWith(".robin-")) ||
    connectDirectory.includes("/") ||
    connectDirectory.includes("\\")
  )) {
    throw new InvalidRuntimeHomeError(connectDirectory);
  }
  const directory = direct ? resolve(connectDirectory.slice("direct:".length)) : resolve(launchDirectory, connectDirectory);
  if (direct) {
    try {
      const folder = lstatSync(directory);
      if (folder.isSymbolicLink()) throw new UnsafeRuntimeHomeError(directory);
      if (!folder.isDirectory() || ![".env", "agent.md", "skills-enabled.json"].every((name) => lstatSync(join(directory, name)).isFile())) {
        throw new Error("Not an initialized agent");
      }
    } catch (error) {
      if (error instanceof UnsafeRuntimeHomeError) throw error;
      throw new Error(`Agent folder is not initialized: ${directory}. Run inoai setup to create an agent.`);
    }
  }
  return {
    directory,
    envFile: join(directory, ".env"),
    agentFile: join(directory, "agent.md"),
    skillsDirectory: join(directory, "skills"),
    skillsEnabledFile: join(directory, "skills-enabled.json"),
    rolesDirectory: join(directory, "roles"),
    connectionsFile: join(directory, "connections.json"),
    databaseFile: join(directory, "inoai.sqlite"),
    lockFile: join(directory, "inoai.lock"),
  };
}

/**
 * Creates `roles/` only when it is missing, then copies in the vendored role catalog.
 * An existing folder is left alone, so edited or deleted catalog roles stay that way.
 */
async function bootstrapRoles(rolesDirectory: string): Promise<void> {
  try {
    await mkdir(rolesDirectory, { mode: 0o700 });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
  await Promise.all(
    Object.entries(roleCatalog).map(async ([name, contents]) => {
      try {
        await writeFile(join(rolesDirectory, name), contents, { flag: "wx", mode: 0o600 });
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }),
  );
}

export async function bootstrapRuntimeHome(
  launchDirectory: string,
  connectDirectory?: string,
): Promise<RuntimeHome> {
  const home = resolveRuntimeHome(launchDirectory, connectDirectory);
  await mkdir(home.directory, { recursive: true, mode: 0o700 });
  await mkdir(home.skillsDirectory, { recursive: true, mode: 0o700 });
  if ((await lstat(home.directory)).isSymbolicLink()) {
    throw new UnsafeRuntimeHomeError(home.directory);
  }
  await Promise.all(
    Object.entries(templates).map(async ([name, contents]) => {
      try {
        await writeFile(join(home.directory, name), contents, { flag: "wx", mode: 0o600 });
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }),
  );
  await bootstrapRoles(home.rolesDirectory);
  validateEnabledSkills(JSON.parse(await readFile(home.skillsEnabledFile, "utf8")));
  return home;
}

export class RuntimeHomeLockedError extends Error {
  constructor(directory: string) {
    super(`Runtime home is already locked: ${directory}`);
    this.name = "RuntimeHomeLockedError";
  }
}

export type RuntimeHomeLockState = "live" | "stale" | "unverifiable" | "malformed" | "missing" | "foreign";

export type ProcessIdentityProbe = {
  platform: string;
  processAlive(pid: number): boolean | undefined;
  processStartTime(pid: number): Promise<string | undefined>;
};

export const systemProcessIdentity: ProcessIdentityProbe = {
  platform: process.platform,
  processAlive,
  processStartTime: getMacProcessStartTime,
};

function isLockRecord(value: unknown): value is RuntimeHomeLockRecord {
  return typeof value === "object" && value !== null
    && Number.isInteger((value as { pid?: unknown }).pid)
    && (value as { pid: number }).pid > 0
    && typeof (value as { started_at?: unknown }).started_at === "string"
    && (value as { started_at: string }).started_at.length > 0
    && typeof (value as { token?: unknown }).token === "string"
    && (value as { token: string }).token.length > 0;
}

function processAlive(pid: number): boolean | undefined {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return undefined;
  }
}

export async function inspectRuntimeHomeLock(
  lockFile: string,
  expectedPid?: number,
  identity: ProcessIdentityProbe = systemProcessIdentity,
): Promise<RuntimeHomeLockState> {
  if (identity.platform !== "darwin") return "unverifiable";

  let record: unknown;
  try {
    record = JSON.parse(await readFile(lockFile, "utf8"));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    if (error instanceof SyntaxError) return "malformed";
    return "unverifiable";
  }
  if (!isLockRecord(record)) return "malformed";

  const alive = identity.processAlive(record.pid);
  if (alive === undefined) return "unverifiable";
  if (!alive) return "stale";

  const currentStart = await identity.processStartTime(record.pid);
  if (!currentStart) return "unverifiable";
  if (currentStart !== record.started_at) return "stale";
  return expectedPid === undefined || expectedPid === record.pid ? "live" : "foreign";
}

export async function acquireRuntimeHomeLock(home: RuntimeHome): Promise<() => Promise<void>> {
  const record: RuntimeHomeLockRecord = {
    pid: process.pid,
    started_at: (await getMacProcessStartTime(process.pid)) ?? new Date(Date.now() - process.uptime() * 1_000).toISOString(),
    token: randomUUID(),
  };
  const contents = `${JSON.stringify(record)}\n`;
  for (;;) {
    try {
      await writeFile(home.lockFile, contents, { flag: "wx", mode: 0o600 });
      let releasePromise: Promise<void> | undefined;
      return () => (releasePromise ??= (async () => {
        try {
          let current: unknown;
          try {
            current = JSON.parse(await readFile(home.lockFile, "utf8"));
          } catch (error: unknown) {
            if (error instanceof SyntaxError) return;
            throw error;
          }
          if (isLockRecord(current) && current.token === record.token) {
            await rm(home.lockFile);
          }
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      })());
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await inspectRuntimeHomeLock(home.lockFile) !== "stale") {
        throw new RuntimeHomeLockedError(home.directory);
      }
      try {
        await rm(home.lockFile);
      } catch (removeError: unknown) {
        if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
      }
    }
  }
}
