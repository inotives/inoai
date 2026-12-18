import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";

import {
  acquireRuntimeHomeLock,
  bootstrapRuntimeHome,
  getMacProcessStartTime,
  InvalidRuntimeHomeError,
  resolveRuntimeHome,
  RuntimeHomeLockedError,
  UnsafeRuntimeHomeError,
} from "../../agent-instance/runtime-home.js";
import { defaultAgentProfile } from "../../agent-instance/profile.js";
import { listRoles } from "../../roles/role-file.js";
import { roleCatalog } from "../../roles/role-catalog.generated.js";
import { fixtureRole, useFixtureRoles } from "../roles/role-fixtures.js";
import { start } from "../../../index.js";
import { openDatabase, withMaintenanceDatabase } from "../../connectors/persistence/sqlite/legacy-database.js";
import { createSqliteOperationalStore } from "../../connectors/persistence/sqlite/operational-store.js";
import { composeTurnPrompt } from "../../conversation/prompt-context.js";
import { manageMemory, manageAllowlist, validate } from "../../app.js";

async function temporaryDeployment(): Promise<string> {
  return mkdtemp(join(tmpdir(), "inoai-test-"));
}

async function waitForExit(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await once(child, "exit");
}

async function startRuntimeLockHolder(deployment: string, connectDirectory: string): Promise<{ child: ReturnType<typeof spawn>; lockContents: string; stop: () => Promise<void> }> {
  const runtimeHomeModule = new URL("../../agent-instance/runtime-home.js", import.meta.url).href;
  const script = `
    import { acquireRuntimeHomeLock, resolveRuntimeHome } from ${JSON.stringify(runtimeHomeModule)};
    const home = resolveRuntimeHome(process.env.TEST_DEPLOYMENT, process.env.TEST_CONNECT_DIRECTORY);
    const release = await acquireRuntimeHomeLock(home);
    process.stdout.write(await (await import('node:fs/promises')).readFile(home.lockFile, 'utf8'));
    process.stdout.write('\\n');
    process.stdin.once('data', async () => { await release(); process.exit(0); });
    process.stdin.resume();
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TEST_DEPLOYMENT: deployment, TEST_CONNECT_DIRECTORY: connectDirectory },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  try {
    const [lockContents] = await Promise.race([
      once(lines, "line") as Promise<[string]>,
      once(child, "exit").then(([code, signal]) => { throw new Error(`Lock holder exited before acquiring lock (${code ?? signal})`); }),
    ]);
    return {
      child,
      lockContents,
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) {
          lines.close();
          return;
        }
        child.stdin.end("release");
        const exited = await Promise.race([
          waitForExit(child).then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 3_000)),
        ]);
        if (!exited) {
          child.kill("SIGTERM");
          const terminated = await Promise.race([
            waitForExit(child).then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 3_000)),
          ]);
          if (!terminated) {
            child.kill("SIGKILL");
            await waitForExit(child);
          }
        }
        lines.close();
      },
    };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await waitForExit(child);
    lines.close();
    throw error;
  }
}

function runCli(deployment: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return startCli(deployment, args).completion;
}

function startCli(deployment: string, args: string[]): { child: ReturnType<typeof spawn>; completion: Promise<{ code: number | null; stdout: string; stderr: string }> } {
  const executable = fileURLToPath(new URL("../../../index.js", import.meta.url));
  const child = spawn(process.execPath, [executable, ...args], { cwd: deployment, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const completion = once(child, "close").then(([code]) => ({ code: code as number | null, stdout, stderr }));
  return { child, completion };
}

async function startRuntimeMessageWriter(
  deployment: string,
  connectDirectory: string,
  message: Record<string, unknown>,
  holdTransaction: boolean,
): Promise<{ child: ReturnType<typeof spawn>; waitForNextLine: () => Promise<string>; release: () => Promise<void> }> {
  const runtimeHomeModule = new URL("../../agent-instance/runtime-home.js", import.meta.url).href;
  const storeModule = new URL("../../connectors/persistence/sqlite/operational-store.js", import.meta.url).href;
  const script = `
    import { once } from 'node:events';
    import { DatabaseSync } from 'node:sqlite';
    import { resolveRuntimeHome } from ${JSON.stringify(runtimeHomeModule)};
    import { createSqliteOperationalStore } from ${JSON.stringify(storeModule)};
    const home = resolveRuntimeHome(process.env.TEST_DEPLOYMENT, process.env.TEST_CONNECT_DIRECTORY);
    const database = new DatabaseSync(home.databaseFile);
    database.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const store = createSqliteOperationalStore(database);
    const input = JSON.parse(process.env.TEST_MESSAGE);
    if (process.env.HOLD_TRANSACTION === 'true') database.exec('BEGIN IMMEDIATE');
    if (process.env.HOLD_TRANSACTION === 'true') {
      const result = await store.archiveMessage(input, 'runtime-contention-test');
      if (!result.message) throw new Error('Runtime message was not archived');
      process.stdout.write('runtime-write-held\\n');
      await once(process.stdin, 'data');
      database.exec('COMMIT');
      process.stdout.write('runtime-write-complete\\n');
    } else {
      process.stdout.write('runtime-write-attempting\\n');
      const result = await store.archiveMessage(input, 'runtime-contention-test');
      if (!result.message) throw new Error('Runtime message was not archived');
      process.stdout.write('runtime-write-complete\\n');
    }
    database.close();
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TEST_DEPLOYMENT: deployment, TEST_CONNECT_DIRECTORY: connectDirectory,
      TEST_MESSAGE: JSON.stringify(message), HOLD_TRANSACTION: String(holdTransaction) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let closed = false;
  const closePromise = once(child, "close").then((result) => { closed = true; return result; });
  const lines = createInterface({ input: child.stdout });
  try {
    const [firstLine] = await Promise.race([
      once(lines, "line") as Promise<[string]>,
      closePromise.then(([code, signal]) => { throw new Error(`Runtime writer exited before its first write (${code ?? signal})`); }),
    ]);
    assert.equal(firstLine, holdTransaction ? "runtime-write-held" : "runtime-write-attempting");
    return {
      child,
      waitForNextLine: async () => (await once(lines, "line"))[0] as string,
      async release() {
        if (holdTransaction && !closed) child.stdin.end("commit");
        if (!closed) {
          const exited = await Promise.race([
            closePromise.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 3_000)),
          ]);
          if (!exited) {
            child.kill("SIGTERM");
            const terminated = await Promise.race([
              closePromise.then(() => true),
              new Promise<false>((resolve) => setTimeout(() => resolve(false), 3_000)),
            ]);
            if (!terminated) {
              child.kill("SIGKILL");
              await closePromise;
            }
          }
        }
        lines.close();
      },
    };
  } catch (error) {
    if (!closed) child.kill("SIGKILL");
    await closePromise;
    lines.close();
    throw error;
  }
}

const validEnv = [
  "DISCORD_BOT_TOKEN=token",
  "DISCORD_GUILD_ID=guild",
  "DISCORD_OWNER_USER_ID=owner",
  "DISCORD_STATUS_CHANNEL_ID=channel",
  "CHAT_PROVIDER=discord",
  "AGENT_PROVIDER=codex",
  "AGENT_INSTANCE_ID=agent-test",
  "MEMORY_REVIEW_TIME=06:00",
  "MEMORY_REVIEW_MAX_CHARS=20000",
].join("\n");

test("bootstraps and preserves an isolated default runtime home", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    await Promise.all([home.envFile, home.agentFile, home.skillsEnabledFile].map((file) => readFile(file)));
    await assert.rejects(stat(home.databaseFile));
    assert.equal(await readFile(home.envFile, "utf8"), "");
    assert.equal(await readFile(home.agentFile, "utf8"), defaultAgentProfile);
    assert.deepEqual(JSON.parse(await readFile(home.skillsEnabledFile, "utf8")), { version: 1, skills: [] });
    assert.equal((await stat(home.skillsDirectory)).mode & 0o777, 0o700);
    assert.equal((await stat(home.directory)).mode & 0o777, 0o700);
    assert.equal((await stat(home.envFile)).mode & 0o777, 0o600);

    await writeFile(home.envFile, "OWNER_DISCORD_USER_ID=owner\n");
    await bootstrapRuntimeHome(deployment);
    assert.equal(await readFile(home.envFile, "utf8"), "OWNER_DISCORD_USER_ID=owner\n");
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("bootstrap copies the role catalog only when roles/ is missing", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const catalogNames = Object.keys(roleCatalog).sort();
    assert.ok(catalogNames.length > 100);
    assert.equal(home.rolesDirectory, join(home.directory, "roles"));
    assert.equal((await stat(home.rolesDirectory)).mode & 0o777, 0o700);
    assert.deepEqual((await readdir(home.rolesDirectory)).sort(), catalogNames);
    for (const [name, contents] of Object.entries(roleCatalog)) {
      assert.equal(await readFile(join(home.rolesDirectory, name), "utf8"), contents);
    }
    const listed = await listRoles(home.rolesDirectory);
    assert.equal(listed.length, catalogNames.length);
    assert.deepEqual(listed.filter((role) => !role.valid), []);

    const edited = `${roleCatalog["planner.md"]}\nEdited by the owner.\n`;
    await writeFile(join(home.rolesDirectory, "planner.md"), edited);
    await bootstrapRuntimeHome(deployment);
    assert.equal(await readFile(join(home.rolesDirectory, "planner.md"), "utf8"), edited);

    await rm(join(home.rolesDirectory, "planner.md"));
    await bootstrapRuntimeHome(deployment);
    assert.deepEqual((await readdir(home.rolesDirectory)).sort(), catalogNames.filter((name) => name !== "planner.md"));
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("rejects runtime homes outside the deployment folder", async () => {
  await assert.rejects(bootstrapRuntimeHome("/tmp", ".inoai-connect/child"), InvalidRuntimeHomeError);
  await assert.rejects(bootstrapRuntimeHome("/tmp", "../.inoai-connect"), InvalidRuntimeHomeError);
  await assert.rejects(bootstrapRuntimeHome("/tmp", "/tmp/.inoai-connect"), InvalidRuntimeHomeError);
});

test("accepts a visible inoai-connect runtime home and refuses other visible names", () => {
  assert.equal(resolveRuntimeHome("/tmp/deploy", "inoai-connect-x").directory, "/tmp/deploy/inoai-connect-x");
  assert.equal(resolveRuntimeHome("/tmp/deploy", "inoai-connect").directory, "/tmp/deploy/inoai-connect");
  assert.equal(resolveRuntimeHome("/tmp/deploy", ".inoai-connect-x").directory, "/tmp/deploy/.inoai-connect-x");
  for (const name of ["inoai-connect-x/y", "robin-x", "other"]) {
    assert.throws(() => resolveRuntimeHome("/tmp/deploy", name), InvalidRuntimeHomeError);
  }
});

test("the default runtime home keeps an existing dot folder, otherwise it is visible", async () => {
  const deployment = await temporaryDeployment();
  try {
    assert.equal(resolveRuntimeHome(deployment).directory, join(deployment, "inoai-connect"));
    await mkdir(join(deployment, ".inoai-connect"));
    assert.equal(resolveRuntimeHome(deployment).directory, join(deployment, ".inoai-connect"));
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("accepts a Robin test runtime home", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment, ".robin-xai-test");
    assert.equal(home.directory, join(deployment, ".robin-xai-test"));
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("rejects a runtime-home symlink", async () => {
  const deployment = await temporaryDeployment();
  const outside = await temporaryDeployment();
  try {
    await symlink(outside, join(deployment, ".inoai-connect"));
    await assert.rejects(bootstrapRuntimeHome(deployment), UnsafeRuntimeHomeError);
  } finally {
    await rm(deployment, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("locks one runtime home while allowing an alternate home", async () => {
  const deployment = await temporaryDeployment();
  try {
    const primary = await bootstrapRuntimeHome(deployment);
    const releasePrimary = await acquireRuntimeHomeLock(primary);
    try {
      await assert.rejects(acquireRuntimeHomeLock(primary), RuntimeHomeLockedError);

      const alternate = await bootstrapRuntimeHome(deployment, ".inoai-connect-2");
      const releaseAlternate = await acquireRuntimeHomeLock(alternate);
      await releaseAlternate();
    } finally {
      await releasePrimary();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("writes a process-identifying JSON lock record", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const release = await acquireRuntimeHomeLock(home);
    try {
      const record = JSON.parse(await readFile(home.lockFile, "utf8")) as { pid: number; started_at: string; token: string };
      assert.equal(record.pid, process.pid);
      assert.equal(typeof record.started_at, "string");
      assert.ok(record.started_at.length > 0);
      assert.match(record.token, /^[0-9a-f-]{36}$/);
      const currentStart = await getMacProcessStartTime(process.pid);
      assert.equal(currentStart !== undefined, process.platform === "darwin");
      if (currentStart !== undefined) assert.equal(record.started_at, currentStart);
    } finally {
      await release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("legacy or malformed lock contents are not released", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const release = await acquireRuntimeHomeLock(home);
    await writeFile(home.lockFile, "legacy-token");
    await release();
    assert.equal(await readFile(home.lockFile, "utf8"), "legacy-token");

    await writeFile(home.lockFile, "not-json");
    const releaseAgain = await acquireRuntimeHomeLock(home).catch(() => undefined);
    assert.equal(releaseAgain, undefined);
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("reclaims a lock whose recorded process has exited", { skip: process.platform !== "darwin" }, async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const childPid = child.pid;
    assert.ok(childPid);
    await once(child, "exit");
    await writeFile(home.lockFile, JSON.stringify({
      pid: childPid,
      started_at: "stopped-process",
      token: "dead-owner-token",
    }));

    const release = await acquireRuntimeHomeLock(home);
    try {
      const record = JSON.parse(await readFile(home.lockFile, "utf8")) as { pid: number };
      assert.equal(record.pid, process.pid);
    } finally {
      await release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("reclaims a lock when the PID start time does not match", { skip: process.platform !== "darwin" }, async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    await writeFile(home.lockFile, JSON.stringify({
      pid: process.pid,
      started_at: "different-process-start",
      token: "reused-pid-token",
    }));

    const release = await acquireRuntimeHomeLock(home);
    await release();
    await assert.rejects(readFile(home.lockFile, "utf8"));
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("startup bootstraps and locks the default runtime home", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment);
    try {
      assert.equal(instance.runtimeHome.directory, join(deployment, "inoai-connect"));
      await assert.rejects(start(deployment), RuntimeHomeLockedError);
    } finally {
      await instance.release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

async function leaveProcessingRun(deployment: string): Promise<{ taskId: number; runId: number; home: string }> {
  const instance = await start(deployment);
  try {
    const session = await instance.store.createSession({
      user_id: instance.owner.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      parent_conversation_id: "channel", conversation_id: "recovery-thread", initiating_external_message_id: "recovery-start",
      agent_provider: "codex", agent_session_id: "recovery-session", project_path: deployment,
    }, "test");
    const task = await instance.store.createTask!({ goal: "daily report", task_type: "one_time",
      conversation_id: "recovery-thread", session_id: session.id }, "test");
    const run = (await instance.store.claimTaskRun!(task.id, 1_000, "test"))!;
    return { taskId: task.id, runId: run.id, home: instance.runtimeHome.directory };
  } finally {
    await instance.release();
  }
}

test("startup recovery writes a failed result.md for a run left processing", async () => {
  const deployment = await temporaryDeployment();
  try {
    await writeFile((await bootstrapRuntimeHome(deployment)).envFile, validEnv);
    const { taskId, runId, home } = await leaveProcessingRun(deployment);
    const instance = await start(deployment);
    try {
      assert.equal((await instance.store.getTaskRun!(runId))?.state, "failed");
      const result = await readFile(join(home, "results", String(taskId), String(runId), "result.md"), "utf8");
      assert.match(result, /^- State: failed$/m);
      assert.match(result, /^- Started: 1970-01-01T00:16:40\.000Z$/m);
      assert.match(result, /## Failure\n\nInterrupted by restart\n/);
    } finally {
      await instance.release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("startup recovery writes no result.md into a symlinked Task folder and still starts", async () => {
  const deployment = await temporaryDeployment();
  const outside = await mkdtemp(join(tmpdir(), "inoai-outside-"));
  try {
    await writeFile((await bootstrapRuntimeHome(deployment)).envFile, validEnv);
    const { taskId, runId, home } = await leaveProcessingRun(deployment);
    await mkdir(join(home, "results"), { recursive: true });
    await mkdir(join(outside, String(runId)));
    await symlink(outside, join(home, "results", String(taskId)));
    const instance = await start(deployment);
    try {
      assert.equal((await instance.store.getTaskRun!(runId))?.state, "failed");
      await assert.rejects(stat(join(outside, String(runId), "result.md")), { code: "ENOENT" });
    } finally {
      await instance.release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("a stale release cannot remove a successor lock", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const releaseOriginal = await acquireRuntimeHomeLock(home);
    await rm(home.lockFile);
    const releaseSuccessor = await acquireRuntimeHomeLock(home);
    try {
      await releaseOriginal();
      await assert.rejects(acquireRuntimeHomeLock(home), RuntimeHomeLockedError);
    } finally {
      await releaseSuccessor();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("concurrent releases cannot remove a successor lock", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const releaseOriginal = await acquireRuntimeHomeLock(home);
    await rm(home.lockFile);
    const releaseSuccessor = await acquireRuntimeHomeLock(home);
    try {
      await Promise.all([releaseOriginal(), releaseOriginal()]);
      await assert.rejects(acquireRuntimeHomeLock(home), RuntimeHomeLockedError);
    } finally {
      await releaseSuccessor();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("the executable validates --connect-dir without connecting", async () => {
  const deployment = await temporaryDeployment();
  const executable = fileURLToPath(new URL("../../../index.js", import.meta.url));
  const home = await bootstrapRuntimeHome(deployment, ".inoai-connect-2");
  await writeFile(home.envFile, validEnv);
  const child = spawn(process.execPath, [executable, "validate", "--connect-dir", ".inoai-connect-2"], { cwd: deployment });
  try {
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
    await assert.rejects(stat(join(deployment, ".inoai-connect-2", "inoai.lock")));
    await assert.rejects(stat(join(deployment, ".inoai-connect", "inoai.lock")));
    await assert.rejects(stat(join(deployment, "inoai-connect", "inoai.lock")));
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

const claudeEnv = validEnv.replace("AGENT_PROVIDER=codex", "AGENT_PROVIDER=claude");
const claudeWorkingFolderIssue = "PROJECT_DIRECTORY must be a folder that does not contain the runtime home on a claude home; set it in .env to your project folder";
const refusesWorkingFolder = (error: unknown) => error instanceof Error && error.message.includes(claudeWorkingFolderIssue);

test("a claude home whose working folder contains the runtime home is refused by validate and startup", async () => {
  const deployment = await temporaryDeployment();
  const executable = fileURLToPath(new URL("../../../index.js", import.meta.url));
  const outside = await mkdtemp(join(tmpdir(), "inoai-outside-"));
  try {
    const home = await bootstrapRuntimeHome(deployment);
    const link = join(outside, "deployment-link");
    await symlink(deployment, link);
    // Unset (the runtime home's parent), the parent itself, a symlink to the parent, and the runtime home itself.
    for (const projectLine of ["", `PROJECT_DIRECTORY=${deployment}`, `PROJECT_DIRECTORY=${link}`, `PROJECT_DIRECTORY=${home.directory}`]) {
      await writeFile(home.envFile, `${claudeEnv}\n${projectLine}\n`);
      await assert.rejects(validate(deployment), refusesWorkingFolder, projectLine);
      await assert.rejects(start(deployment), refusesWorkingFolder, projectLine);
      await assert.rejects(stat(home.lockFile), "startup refuses before the Runtime Home Lock");
      const child = spawn(process.execPath, [executable, "validate"], { cwd: deployment });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      const [code] = await once(child, "exit");
      assert.equal(code, 1, projectLine);
      assert.ok(stderr.includes(claudeWorkingFolderIssue), stderr);
      assert.equal(stderr.includes(deployment) || stderr.includes(link) || stderr.includes("token"), false, "the message prints no .env value");
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("a claude home with a separate PROJECT_DIRECTORY and a codex home without one validate and start", async () => {
  const deployment = await temporaryDeployment();
  const project = await mkdtemp(join(tmpdir(), "inoai-project-"));
  try {
    const home = await bootstrapRuntimeHome(deployment);
    for (const env of [`${claudeEnv}\nPROJECT_DIRECTORY=${project}\n`, validEnv,
      // A PROJECT_DIRECTORY that does not exist keeps its earlier behaviour: validate does not check it.
      `${claudeEnv}\nPROJECT_DIRECTORY=${join(project, "missing")}\n`]) {
      await writeFile(home.envFile, env);
      await validate(deployment);
      const instance = await start(deployment);
      await instance.release();
    }
  } finally {
    await rm(deployment, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test("an antigravity home is refused when its working folder contains the runtime home, accepted with a separate one, and warns about connections.json", async () => {
  const deployment = await temporaryDeployment();
  const project = await mkdtemp(join(tmpdir(), "inoai-project-"));
  const antigravityEnv = validEnv.replace("AGENT_PROVIDER=codex", "AGENT_PROVIDER=antigravity");
  const issue = "PROJECT_DIRECTORY must be a folder that does not contain the runtime home on an antigravity home; set it in .env to your project folder";
  const warnings: string[] = [];
  const warn = console.warn;
  try {
    const home = await bootstrapRuntimeHome(deployment);
    for (const projectLine of ["", `PROJECT_DIRECTORY=${deployment}`, `PROJECT_DIRECTORY=${home.directory}`]) {
      await writeFile(home.envFile, `${antigravityEnv}\n${projectLine}\n`);
      await assert.rejects(validate(deployment), (error: unknown) => error instanceof Error && error.message.includes(issue), projectLine);
      await assert.rejects(start(deployment), (error: unknown) => error instanceof Error && error.message.includes(issue), projectLine);
      await assert.rejects(stat(home.lockFile), "startup refuses before the Runtime Home Lock");
    }
    await writeFile(home.envFile, `${antigravityEnv}\nPROJECT_DIRECTORY=${project}\n`);
    await validate(deployment);
    await writeFile(home.connectionsFile, "{ not json");
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    const instance = await start(deployment);
    await instance.release();
    assert.deepEqual(warnings, ["Warning: connections.json is ignored; connections are supported only on Claude and Anthropic API homes in this version."]);
  } finally {
    console.warn = warn;
    await rm(deployment, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test("the executable validates the runtime-home agent profile offline", async () => {
  const deployment = await temporaryDeployment();
  const executable = fileURLToPath(new URL("../../../index.js", import.meta.url));
  const home = await bootstrapRuntimeHome(deployment, ".inoai-connect-profile");
  await writeFile(home.envFile, validEnv);
  // Runs `profile validate` and returns its exit code and stderr.
  const validateProfileCli = async () => {
    const child = spawn(process.execPath, [executable, "profile", "validate", "--connect-dir", ".inoai-connect-profile"], { cwd: deployment });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const [code] = await once(child, "exit");
    return { code, stderr };
  };
  try {
    let result = await validateProfileCli();
    assert.equal(result.code, 0);
    assert.doesNotMatch(result.stderr, /Enabled Skills/, "the new template prints no warning");
    // An old-format file with the harness-owned Enabled Skills section warns but still passes.
    await writeFile(home.agentFile, `${defaultAgentProfile}\n## Enabled Skills\n\nNo skills are enabled for this Agent Instance.\n`);
    result = await validateProfileCli();
    assert.equal(result.code, 0);
    assert.match(result.stderr, /Warning: agent\.md has an '## Enabled Skills' section\. inoai manages enabled skills and ignores this section; remove it\./);
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("SQLite startup reuses sessions and Memory and closes its handle on shutdown", async () => {
  const deployment = await temporaryDeployment();
  try {
    const home = await bootstrapRuntimeHome(deployment);
    await writeFile(home.envFile, validEnv + "\nPOSTGRES_URL=invalid-unused-value\nPOSTGRES_POOL_MAX=invalid");
    const first = await start(deployment);
    const session = await first.store.createSession({
      user_id: first.owner.id, transport: "discord", workspace_id: "guild",
      parent_conversation_id: "channel", conversation_id: "thread",
      initiating_external_message_id: "message", agent_provider: "codex",
      agent_session_id: "persisted-session", project_path: deployment,
    }, "test");
    const message = await first.store.archiveMessage({
      session_id: session.id, transport: "discord", workspace_id: "guild", external_message_id: "queued",
      external_author_id: "owner", user_id: first.owner.id, direction: "user", body: "Recover this turn",
      reply_to_external_message_id: null, in_reply_to_message_id: null,
    }, "test");
    assert(message.message);
    assert.equal((await first.store.claimNextMessage("global", "test"))?.id, message.message.id);
    const memory = await first.store.createMemory({ body: "Persistent fact", origin: "manual",
      created_by_user_id: first.owner.id, source_message_id: null, review_id: null }, "test");
    assert.equal("pool" in first, false);
    assert.equal("lease" in first, false);
    const reader = openDatabase(home);
    assert.equal(reader.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    reader.close();
    await first.release();
    await first.release();
    await assert.rejects(first.store.listSessions(), /closed|not open/i);
    const second = await start(deployment);
    try {
      assert.equal((await second.store.getSession(session.id))?.agent_session_id, "persisted-session");
      assert.equal((await second.store.listMemories())[0]?.id, memory.id);
      assert.equal(second.owner.id, first.owner.id);
      assert.equal((await second.store.listMessages(session.id))[0]?.state, "pending");
    } finally {
      await second.release();
    }
    const added = await manageMemory("add", "CLI fact", deployment);
    assert.equal((await manageMemory("list", undefined, deployment)).length, 2);
    await manageMemory("delete", String(added.id), deployment);
    assert.equal((await manageMemory("list", undefined, deployment)).length, 1);
    assert.equal((await manageAllowlist("add", "123", "Family", deployment)).state, "active");
    assert.equal((await manageAllowlist("disable", "123", undefined, deployment)).state, "disabled");
  } finally {
    await rm(deployment, { recursive: true, force: true });
  }
});

test("allowlist CLI adds and disables users while a separate runtime process holds the lock", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  const ownerId = "111111111111111111";
  const familyUserId = "222222222222222222";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv.replace("DISCORD_OWNER_USER_ID=owner", `DISCORD_OWNER_USER_ID=${ownerId}`));
    const instance = await start(deployment, connectDirectory);
    await instance.release();

    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    const add = await runCli(deployment, ["allowlist:add", "--user-id", familyUserId, "--display-name", "Family Name", "--connect-dir", connectDirectory]);
    assert.equal(add.code, 0, add.stderr);
    assert.deepEqual(JSON.parse(add.stdout), { action: "add", user_id: familyUserId, guild_id: "guild", role: "family", state: "active" });

    const database = new DatabaseSync(home.databaseFile);
    try {
      const active = database.prepare("SELECT * FROM users WHERE transport='discord' AND workspace_id='guild' AND external_user_id=?").get(familyUserId) as {
        role: string; state: string; created_by: string; updated_by: string; deleted_at: number | null; deleted_by: string | null;
      };
      assert.equal(active.role, "family");
      assert.equal(active.state, "active");
      assert.equal(active.created_by, "allowlist-cli");
      assert.equal(active.updated_by, "allowlist-cli");
      assert.equal(active.deleted_at, null);
      assert.equal(active.deleted_by, null);
    } finally {
      database.close();
    }

    const disable = await runCli(deployment, ["allowlist:disable", "--user-id", familyUserId, "--connect-dir", connectDirectory]);
    assert.equal(disable.code, 0, disable.stderr);
    assert.deepEqual(JSON.parse(disable.stdout), { action: "disable", user_id: familyUserId, guild_id: "guild", role: "family", state: "disabled" });

    const verification = new DatabaseSync(home.databaseFile);
    try {
      const disabled = verification.prepare("SELECT state, created_by, updated_by, deleted_at, deleted_by FROM users WHERE transport='discord' AND workspace_id='guild' AND external_user_id=?").get(familyUserId) as {
        state: string; created_by: string; updated_by: string; deleted_at: number | null; deleted_by: string | null;
      };
      assert.equal(disabled.state, "disabled");
      assert.equal(disabled.created_by, "allowlist-cli");
      assert.equal(disabled.updated_by, "allowlist-cli");
      assert.equal(disabled.deleted_at, null);
      assert.equal(disabled.deleted_by, null);
    } finally {
      verification.close();
    }

    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);

    const invalidUserId = "333333333333333333";
    const invalid = await runCli(deployment, ["allowlist:add", "--user-id", invalidUserId, "--display-name", "   ", "--connect-dir", connectDirectory]);
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /--display-name must be between 1 and 256 characters/);
    assert.doesNotMatch(invalid.stderr, new RegExp(`${invalidUserId}|guild`));

    const owner = await runCli(deployment, ["allowlist:disable", "--user-id", ownerId, "--connect-dir", connectDirectory]);
    assert.equal(owner.code, 1);
    assert.match(owner.stderr, /configured Discord owner cannot be changed/);
    assert.doesNotMatch(owner.stderr, new RegExp(`${ownerId}|guild`));
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("live maintenance works after resolved approvals of both kinds and waits while one is pending", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    const store = instance.store;
    const kinds = [
      { provider: "codex", actor: "runtime:codex", summary: "Codex command approval (preview shown only in Discord)", body: "Codex command approval card" },
      { provider: "openai-compatible", actor: "runtime:openai-compatible", summary: "Local tool approval (preview shown only in Discord)", body: "Local tool approval card" },
    ] as const;
    for (const [index, kind] of kinds.entries()) {
      const session = await store.createSession({
        user_id: instance.owner.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
        parent_conversation_id: "channel", conversation_id: `approval-thread-${index}`,
        initiating_external_message_id: `approval-init-${index}`, agent_provider: kind.provider,
        agent_session_id: `approval-session-${index}`, project_path: deployment,
      }, "test");
      const approval = await store.createCommandApproval!(session.id, `approval-${index}`, Math.ceil(Date.now() / 1000) + 900, kind.actor, kind.summary);
      const card = await store.archiveMessage({
        session_id: session.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
        external_message_id: `approval-card-${index}`, external_author_id: null, user_id: null, direction: "agent",
        body: kind.body, reply_to_external_message_id: null, in_reply_to_message_id: null, state: "completed",
      }, "transport:discord");
      assert.equal(await store.setCommandApprovalCard!(approval.id, card.message!.id), true);
      assert.equal(await store.resolveCommandApproval!(approval.id, index === 0 ? "approved" : "rejected", kind.actor), true);
    }
    await instance.release();

    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    const add = await runCli(deployment, ["allowlist:add", "--user-id", "555555555555555555", "--display-name", "Family", "--connect-dir", connectDirectory]);
    assert.equal(add.code, 0, add.stderr);
    const memory = await runCli(deployment, ["memory", "add", "Prefers short answers", "--connect-dir", connectDirectory]);
    assert.equal(memory.code, 0, memory.stderr);

    const database = new DatabaseSync(home.databaseFile);
    try {
      const summaries = database.prepare("SELECT DISTINCT summary FROM approvals ORDER BY summary").all() as Array<{ summary: string }>;
      assert.deepEqual(summaries.map((row) => row.summary), ["Codex command approval (preview shown only in Discord)", "Local tool approval (preview shown only in Discord)"]);
      database.prepare(`INSERT INTO approvals (session_id, runtime_approval_id, summary, expires_at, created_by, updated_by)
        SELECT session_id, 'approval-open', summary, expires_at, created_by, updated_by FROM approvals WHERE runtime_approval_id = 'approval-1'`).run();
    } finally {
      database.close();
    }
    const blocked = await runCli(deployment, ["memory", "add", "Blocked while a card is open", "--connect-dir", connectDirectory]);
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.stderr, /runtime startup recovery is required/);
  } finally {
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("allowlist CLI reports SQLite busy as retryable without partial writes or identifiers", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  const targetUserId = "444444444444444444";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  let database: DatabaseSync | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    await instance.release();
    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    database = new DatabaseSync(home.databaseFile);
    database.exec("BEGIN IMMEDIATE");

    const result = await runCli(deployment, ["allowlist:add", "--user-id", targetUserId, "--display-name", "Busy User", "--connect-dir", connectDirectory]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SQLite database is busy\. Retry the allowlist command shortly\./);
    assert.doesNotMatch(result.stderr, new RegExp(`${targetUserId}|guild`));

    database.exec("ROLLBACK");
    const row = database.prepare("SELECT 1 FROM users WHERE transport='discord' AND workspace_id='guild' AND external_user_id=?").get(targetUserId);
    assert.equal(row, undefined);
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    if (database?.isTransaction) database.exec("ROLLBACK");
    database?.close();
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("Memory CLI list, add, and delete work under a live runtime lock", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  let verification: DatabaseSync | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    const ownerId = instance.owner.id;
    const session = await instance.store.createSession({
      user_id: ownerId, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      parent_conversation_id: "channel", conversation_id: "memory-prompt-test",
      initiating_external_message_id: "memory-init", agent_provider: "codex",
      agent_session_id: "memory-prompt-session", project_path: deployment,
    }, "test");
    const inbound = await instance.store.archiveMessage({
      session_id: session.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      external_message_id: "memory-question", external_author_id: instance.configuration.discordOwnerUserId,
      user_id: ownerId, direction: "user", body: "Which editor should I use?",
      reply_to_external_message_id: null, in_reply_to_message_id: null,
    }, "test");
    assert(inbound.message);
    await instance.release();

    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    verification = new DatabaseSync(home.databaseFile);
    const dataVersion = (verification.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
    const listed = await runCli(deployment, ["memory", "list", "--connect-dir", connectDirectory]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout), []);
    assert.equal((verification.prepare("PRAGMA data_version").get() as { data_version: number }).data_version, dataVersion);

    const previousPrompt = await withMaintenanceDatabase(home, (database) =>
      composeTurnPrompt(createSqliteOperationalStore(database), inbound.message!));
    assert.equal(previousPrompt, "Which editor should I use?");

    const add = await runCli(deployment, ["memory", "add", "  My favorite editor is Helix  ", "--connect-dir", connectDirectory]);
    assert.equal(add.code, 0, add.stderr);
    const added = JSON.parse(add.stdout) as { id: number; body: string; origin: string; created_by_user_id: number; created_by: string; updated_by: string };
    assert.equal(added.body, "My favorite editor is Helix");
    assert.equal(added.origin, "manual");
    assert.equal(added.created_by_user_id, ownerId);
    assert.equal(added.created_by, `manual-cli:user:${ownerId}`);
    assert.equal(added.updated_by, `manual-cli:user:${ownerId}`);

    const laterPrompt = await withMaintenanceDatabase(home, (database) =>
      composeTurnPrompt(createSqliteOperationalStore(database), inbound.message!));
    assert.match(laterPrompt, /My favorite editor is Helix/);
    assert.equal(previousPrompt, "Which editor should I use?");

    const invalid = await runCli(deployment, ["memory", "add", "   ", "--connect-dir", connectDirectory]);
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /Usage: inoai memory add \[--core\] <text>/);

    const core = await runCli(deployment, ["memory", "add", "--core", "Answer in English", "--connect-dir", connectDirectory]);
    assert.equal(core.code, 0, core.stderr);
    const coreMemory = JSON.parse(core.stdout) as { id: number; body: string; kind: string; origin: string };
    assert.deepEqual([coreMemory.body, coreMemory.kind, coreMemory.origin], ["Answer in English", "core", "manual"]);
    const kinds = await runCli(deployment, ["memory", "list", "--connect-dir", connectDirectory]);
    assert.equal(kinds.code, 0, kinds.stderr);
    assert.deepEqual((JSON.parse(kinds.stdout) as Array<{ id: number; kind: string }>).map(({ id, kind }) => [id, kind]),
      [[added.id, "topic"], [coreMemory.id, "core"]]);

    // A lone --core is a usage error, not a Memory whose text is "--core".
    const loneCore = await runCli(deployment, ["memory", "add", "--core", "--connect-dir", connectDirectory]);
    assert.equal(loneCore.code, 1);
    assert.match(loneCore.stderr, /Usage: inoai memory <add \[--core\] <text>/);
    const afterLoneCore = await runCli(deployment, ["memory", "list", "--connect-dir", connectDirectory]);
    assert.deepEqual((JSON.parse(afterLoneCore.stdout) as Array<{ id: number }>).map(({ id }) => id), [added.id, coreMemory.id]);
    const doubleCore = await runCli(deployment, ["memory", "add", "--core", "--core", "--connect-dir", connectDirectory]);
    assert.equal(doubleCore.code, 1);
    const softDeleteCore = await runCli(deployment, ["memory", "delete", String(coreMemory.id), "--connect-dir", connectDirectory]);
    assert.equal(softDeleteCore.code, 0, softDeleteCore.stderr);

    const deleted = await runCli(deployment, ["memory", "delete", String(added.id), "--connect-dir", connectDirectory]);
    assert.equal(deleted.code, 0, deleted.stderr);
    assert.equal(deleted.stdout, "undefined\n");
    const deletedRecord = verification.prepare("SELECT state, updated_by, deleted_at, deleted_by FROM memories WHERE id=?").get(added.id) as {
      state: string; updated_by: string; deleted_at: number | null; deleted_by: string | null;
    };
    assert.equal(deletedRecord.state, "deleted");
    assert.equal(deletedRecord.updated_by, `manual-cli:user:${ownerId}`);
    assert.notEqual(deletedRecord.deleted_at, null);
    assert.equal(deletedRecord.deleted_by, `manual-cli:user:${ownerId}`);
    const afterDelete = await withMaintenanceDatabase(home, (database) =>
      composeTurnPrompt(createSqliteOperationalStore(database), inbound.message!));
    assert.equal(afterDelete, "Which editor should I use?");
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    verification?.close();
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("Memory add reports a retryable busy error without a partial insert", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let instance: Awaited<ReturnType<typeof start>> | undefined;
  let database: DatabaseSync | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    instance = await start(deployment, connectDirectory);
    const lockContents = await readFile(home.lockFile, "utf8");
    database = new DatabaseSync(home.databaseFile);
    database.exec("BEGIN IMMEDIATE");

    const startedAt = Date.now();
    const result = await runCli(deployment, ["memory", "add", "Busy memory entry", "--connect-dir", connectDirectory]);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(result.code, 1);
    assert.ok(elapsedMs >= 5_000, `busy timeout returned too early after ${elapsedMs}ms`);
    assert.match(result.stderr, /SQLite database is busy\. Retry the Memory command shortly\./);

    database.exec("ROLLBACK");
    assert.equal(database.prepare("SELECT 1 FROM memories WHERE body='Busy memory entry'").get(), undefined);
    assert.equal(await readFile(home.lockFile, "utf8"), lockContents);
    const postTimeoutWrite = await instance.store.createMemory({
      body: "Runtime remains healthy after busy timeout", source_message_id: null,
      created_by_user_id: instance.owner.id, review_id: null, origin: "manual",
    }, "runtime-after-maintenance-timeout");
    assert.equal(postTimeoutWrite.body, "Runtime remains healthy after busy timeout");
  } finally {
    if (database?.isTransaction) database.exec("ROLLBACK");
    database?.close();
    await instance?.release();
    await rm(deployment, { recursive: true, force: true });
  }
});

type RoleEquipRow = { id: number; role_id: string; equipped_by: string; unequipped_at: number | null; unequipped_by: string | null; created_by: string; updated_by: string };

test("role CLI list, show, equip, and unequip work under a live runtime lock", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  let verification: DatabaseSync | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    await instance.release();
    await useFixtureRoles(home.rolesDirectory);
    await writeFile(join(home.rolesDirectory, "broken.md"), "# Role: Broken\n\nNo sections.\n");
    await writeFile(join(home.rolesDirectory, "none.md"), fixtureRole("Planner"));
    // A stopped home uses the normal startup path.
    const stopped = await runCli(deployment, ["role", "show", "--connect-dir", connectDirectory]);
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(JSON.parse(stopped.stdout).role_id, "none");

    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    verification = new DatabaseSync(home.databaseFile);
    const rows = () => verification!.prepare("SELECT * FROM role_equips ORDER BY id").all() as RoleEquipRow[];
    const role = (args: string[]) => runCli(deployment, ["role", ...args, "--connect-dir", connectDirectory]);

    const shownNone = await role(["show"]);
    assert.equal(shownNone.code, 0, shownNone.stderr);
    assert.deepEqual(JSON.parse(shownNone.stdout), { role_id: "none", name: null, valid: null, reason: null });

    const listed = await role(["list"]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual((JSON.parse(listed.stdout) as Array<{ id: string; valid: boolean; reason: string | null; equipped: boolean }>)
      .map(({ id, valid, reason, equipped }) => [id, valid, reason, equipped]), [
      ["broken", false, "missing or empty '## Instructions' section", false],
      ["designer", true, null, false],
      ["none", false, "reserved role id", false],
      ["planner", true, null, false],
      ["reviewer", true, null, false],
    ]);

    for (const [id, reason] of [["ghost", "role file not found"], ["broken", "missing or empty '## Instructions' section"], ["none", "reserved role id"], ["Bad_ID", "invalid role id"]]) {
      const refused = await role(["equip", id!]);
      assert.equal(refused.code, 1);
      assert.match(refused.stderr, new RegExp(`Cannot equip role: ${reason!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    }
    assert.deepEqual(rows(), []);

    const unequipNone = await role(["unequip"]);
    assert.equal(unequipNone.code, 0, unequipNone.stderr);
    assert.deepEqual(JSON.parse(unequipNone.stdout), { action: "unequip", role_id: "none", previous: "none", changed: false });
    assert.deepEqual(rows(), []);

    const equipped = await role(["equip", "planner"]);
    assert.equal(equipped.code, 0, equipped.stderr);
    assert.deepEqual(JSON.parse(equipped.stdout), { action: "equip", role_id: "planner", previous: "none", changed: true });
    const again = await role(["equip", "planner"]);
    assert.equal(again.code, 0, again.stderr);
    assert.deepEqual(JSON.parse(again.stdout), { action: "equip", role_id: "planner", previous: "planner", changed: false });
    assert.equal(rows().length, 1);

    const shown = await role(["show"]);
    assert.deepEqual(JSON.parse(shown.stdout), { role_id: "planner", name: "Planner", valid: true, reason: null });
    const listedEquipped = await role(["list"]);
    assert.deepEqual((JSON.parse(listedEquipped.stdout) as Array<{ id: string; equipped: boolean }>).filter(({ equipped }) => equipped).map(({ id }) => id), ["planner"]);

    const switched = await role(["equip", "reviewer"]);
    assert.deepEqual(JSON.parse(switched.stdout), { action: "equip", role_id: "reviewer", previous: "planner", changed: true });
    const unequipped = await role(["unequip"]);
    assert.deepEqual(JSON.parse(unequipped.stdout), { action: "unequip", role_id: "none", previous: "reviewer", changed: true });

    const history = rows();
    assert.deepEqual(history.map(({ role_id, equipped_by, unequipped_by, created_by, updated_by }) => [role_id, equipped_by, unequipped_by, created_by, updated_by]), [
      ["planner", "cli:owner", "cli:owner", "cli:owner", "cli:owner"],
      ["reviewer", "cli:owner", "cli:owner", "cli:owner", "cli:owner"],
    ]);
    assert.ok(history.every(({ unequipped_at }) => unequipped_at !== null));

    for (const bad of [[], ["equip"], ["equip", "planner", "extra"], ["show", "planner"], ["unequip", "planner"], ["delete"], ["equip", "--connect-dir"]]) {
      const usage = await runCli(deployment, ["role", ...bad]);
      assert.equal(usage.code, 1);
      assert.match(usage.stderr, /Usage: inoai role <list\|show\|equip <id>\|unequip> \[--connect-dir inoai-connect\*\]/);
    }

    // A live CLI never creates roles/ or role files.
    await rm(home.rolesDirectory, { recursive: true });
    const emptyList = await role(["list"]);
    assert.equal(emptyList.code, 0, emptyList.stderr);
    assert.deepEqual(JSON.parse(emptyList.stdout), []);
    const missingFolder = await role(["equip", "planner"]);
    assert.equal(missingFolder.code, 1);
    assert.match(missingFolder.stderr, /Cannot equip role: role file not found/);
    await assert.rejects(stat(home.rolesDirectory), { code: "ENOENT" });
    assert.equal(rows().length, 2);
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    verification?.close();
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("role CLI reports no role for reads and the upgrade message for writes when role_equips is missing", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    await instance.release();
    const database = new DatabaseSync(home.databaseFile);
    database.exec("DROP TABLE role_equips");
    database.close();

    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    const role = (args: string[]) => runCli(deployment, ["role", ...args, "--connect-dir", connectDirectory]);
    const shown = await role(["show"]);
    assert.equal(shown.code, 0, shown.stderr);
    assert.equal(JSON.parse(shown.stdout).role_id, "none");
    const listed = await role(["list"]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.ok((JSON.parse(listed.stdout) as Array<{ equipped: boolean }>).every(({ equipped }) => !equipped));
    for (const args of [["equip", "planner"], ["unequip"]]) {
      const write = await role(args);
      assert.equal(write.code, 1);
      assert.match(write.stderr, /Start the Agent Instance once to upgrade its database\./);
    }
    const verification = new DatabaseSync(home.databaseFile);
    assert.equal(verification.prepare("SELECT 1 FROM sqlite_master WHERE name='role_equips'").get(), undefined);
    verification.close();
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("role equip reports a retryable busy error without a partial write", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let lockHolder: Awaited<ReturnType<typeof startRuntimeLockHolder>> | undefined;
  let database: DatabaseSync | undefined;
  try {
    const home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    const instance = await start(deployment, connectDirectory);
    await instance.release();
    lockHolder = await startRuntimeLockHolder(deployment, connectDirectory);
    database = new DatabaseSync(home.databaseFile);
    database.exec("BEGIN IMMEDIATE");

    const result = await runCli(deployment, ["role", "equip", "planner", "--connect-dir", connectDirectory]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SQLite database is busy\. Retry the role command shortly\./);

    database.exec("ROLLBACK");
    assert.equal(database.prepare("SELECT 1 FROM role_equips").get(), undefined);
    assert.equal(await readFile(home.lockFile, "utf8"), `${lockHolder.lockContents}\n`);
  } finally {
    if (database?.isTransaction) database.exec("ROLLBACK");
    database?.close();
    await lockHolder?.stop();
    await rm(deployment, { recursive: true, force: true });
  }
});

test("runtime and maintenance writes serialize in either transaction order", async () => {
  const deployment = await temporaryDeployment();
  const connectDirectory = ".robin-xai-test";
  let instance: Awaited<ReturnType<typeof start>> | undefined;
  let runtimeWriter: Awaited<ReturnType<typeof startRuntimeMessageWriter>> | undefined;
  let maintenanceDatabase: DatabaseSync | undefined;
  let maintenanceCli: ReturnType<typeof startCli> | undefined;
  let home: Awaited<ReturnType<typeof bootstrapRuntimeHome>> | undefined;
  try {
    home = await bootstrapRuntimeHome(deployment, connectDirectory);
    await writeFile(home.envFile, validEnv);
    instance = await start(deployment, connectDirectory);
    const ownerId = instance.owner.id;
    const session = await instance.store.createSession({
      user_id: ownerId, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      parent_conversation_id: "channel", conversation_id: "contention-test",
      initiating_external_message_id: "contention-init", agent_provider: "codex",
      agent_session_id: "contention-session", project_path: deployment,
    }, "test");
    const lockContents = await readFile(home.lockFile, "utf8");

    const runtimeFirstMessage = {
      session_id: session.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      external_message_id: "runtime-first", external_author_id: instance.configuration.discordOwnerUserId,
      user_id: ownerId, direction: "user", body: "runtime transaction first",
      reply_to_external_message_id: null, in_reply_to_message_id: null,
    };
    runtimeWriter = await startRuntimeMessageWriter(deployment, connectDirectory, runtimeFirstMessage, true);
    maintenanceCli = startCli(deployment, ["memory", "add", "maintenance after runtime", "--connect-dir", connectDirectory]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(maintenanceCli.child.exitCode, null, "maintenance write should wait for the runtime transaction");
    const runtimeCommitted = runtimeWriter.waitForNextLine();
    assert(runtimeWriter.child.stdin);
    runtimeWriter.child.stdin.end("commit");
    assert.equal(await runtimeCommitted, "runtime-write-complete");
    await runtimeWriter.release();
    runtimeWriter = undefined;
    const maintenanceResult = await maintenanceCli.completion;
    maintenanceCli = undefined;
    assert.equal(maintenanceResult.code, 0, maintenanceResult.stderr);
    assert.equal((JSON.parse(maintenanceResult.stdout) as { body: string }).body, "maintenance after runtime");

    maintenanceDatabase = new DatabaseSync(home.databaseFile);
    maintenanceDatabase.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    const maintenanceStore = createSqliteOperationalStore(maintenanceDatabase);
    const maintenanceFirstMemory = await maintenanceStore.createMemory({
      body: "maintenance transaction first", source_message_id: null,
      created_by_user_id: ownerId, review_id: null, origin: "manual",
    }, `manual-cli:user:${ownerId}`);

    const runtimeLastMessage = {
      session_id: session.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      external_message_id: "runtime-after-maintenance", external_author_id: instance.configuration.discordOwnerUserId,
      user_id: ownerId, direction: "user", body: "runtime transaction after maintenance",
      reply_to_external_message_id: null, in_reply_to_message_id: null,
    };
    runtimeWriter = await startRuntimeMessageWriter(deployment, connectDirectory, runtimeLastMessage, false);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(runtimeWriter.child.exitCode, null, "runtime write should wait for the maintenance transaction");
    const runtimeCompleted = runtimeWriter.waitForNextLine();
    maintenanceDatabase.exec("COMMIT");
    maintenanceDatabase.close();
    maintenanceDatabase = undefined;
    assert.equal(await runtimeCompleted, "runtime-write-complete");
    await runtimeWriter.release();
    runtimeWriter = undefined;

    const followup = await instance.store.archiveMessage({
      session_id: session.id, transport: "discord", workspace_id: instance.configuration.discordGuildId,
      external_message_id: "runtime-after-contention", external_author_id: instance.configuration.discordOwnerUserId,
      user_id: ownerId, direction: "user", body: "runtime write after contention",
      reply_to_external_message_id: null, in_reply_to_message_id: null,
    }, "runtime-contention-recovery");
    assert(followup.message);
    const messages = await instance.store.listMessages(session.id);
    assert.deepEqual(messages.map(({ external_message_id, state }) => [external_message_id, state]), [
      ["runtime-first", "pending"],
      ["runtime-after-maintenance", "pending"],
      ["runtime-after-contention", "pending"],
    ]);
    const memories = await instance.store.listMemories();
    assert.deepEqual(memories.map(({ body }) => body), ["maintenance after runtime", "maintenance transaction first"]);
    assert.ok(memories.some(({ id }) => id === maintenanceFirstMemory.id));
    const integrity = new DatabaseSync(home.databaseFile);
    try {
      assert.equal((integrity.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
    } finally {
      integrity.close();
    }
    assert.equal(await readFile(home.lockFile, "utf8"), lockContents);
  } finally {
    if (maintenanceDatabase?.isTransaction) maintenanceDatabase.exec("ROLLBACK");
    maintenanceDatabase?.close();
    await runtimeWriter?.release();
    if (maintenanceCli) await maintenanceCli.completion;
    await instance?.release();
    await rm(deployment, { recursive: true, force: true });
  }
});
