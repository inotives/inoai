import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createAgent } from "../../agent-instance/setup.js";
import { loadConfiguration } from "../../agent-instance/config.js";
import { normalizeDirectoryArgs } from "../../agent-instance/direct-directory.js";
import { bootstrapRuntimeHome, resolveRuntimeHome } from "../../agent-instance/runtime-home.js";
import { start } from "../../app.js";

const execFile = promisify(execFileCallback);

function answers(values: string[]) {
  return async (_prompt: string, secret?: boolean) => {
    if (secret) assert.equal(values.length, 4);
    const result = values.shift();
    assert.notEqual(result, undefined);
    return result!;
  };
}

test("setup creates independent direct homes with private configuration and separate project paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-agent-"));
  try {
    const project = join(root, "project");
    await mkdir(project);
    for (const name of ["alpha", "beta"]) {
      const folder = join(root, name);
      await createAgent(answers([name, folder, project, "codex", "fake.token", "123", "456", "789"]), async () => true);
      const config = await loadConfiguration(join(folder, ".env"));
      assert.equal(config.projectDirectory, await import("node:fs/promises").then((fs) => fs.realpath(project)));
      assert.equal(config.agentInstanceId, `agent-${name}`);
      assert.equal((await stat(join(folder, ".env"))).mode & 0o777, 0o600);
      assert.match(await readFile(join(folder, "agent.md"), "utf8"), /## Identity/);
      assert.deepEqual(JSON.parse(await readFile(join(folder, "skills-enabled.json"), "utf8")).skills, []);
      const normalized = normalizeDirectoryArgs(["--dir", folder, "--port", "1234"]);
      assert.equal(resolveRuntimeHome(root, normalized[1]).directory, folder);
    }
    const folder = join(root, "alpha");
    const before = await readFile(join(folder, ".env"), "utf8");
    await assert.rejects(createAgent(answers(["alpha", folder, project, "codex", "other.token", "123", "456", "789"]), async () => true), /already exists/);
    assert.equal(await readFile(join(folder, ".env"), "utf8"), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup offers antigravity and looks for the agy command", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-antigravity-"));
  try {
    const project = join(root, "project");
    await mkdir(project);
    const looked: string[] = [];
    const folder = join(root, "agent");
    await createAgent(answers(["gem", folder, project, "antigravity", "fake.token", "123", "456", "789"]), async (name) => { looked.push(name); return true; });
    assert.deepEqual(looked, ["agy"]);
    assert.equal((await loadConfiguration(join(folder, ".env"))).agentProvider, "antigravity");
    await assert.rejects(createAgent(answers(["gem2", join(root, "agent2"), project, "antigravity"]), async () => false),
      /agy was not found on PATH\. Install and sign in to agy, then run setup again\./);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("direct folder management commands work while the runtime holds its lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-direct-management-"));
  try {
    const folder = join(root, "agent");
    await createAgent(answers(["demo", folder, root, "codex", "fake.token", "123", "456", "789"]), async () => true);
    const runtime = await start(root, `direct:${folder}`);
    try {
      const entrypoint = join(process.cwd(), "dist", "index.js");
      const invoke = (...args: string[]) => execFile(process.execPath, [entrypoint, ...args, "--dir", folder]);
      const added = await invoke("memory", "add", "A useful preference");
      assert.match(added.stdout, /A useful preference/);
      assert.doesNotMatch(added.stdout + added.stderr, /fake\.token/);
      const listed = await invoke("memory", "list");
      assert.match(listed.stdout, /A useful preference/);
      const skills = await invoke("skills", "list");
      assert.deepEqual(JSON.parse(skills.stdout), []);
    } finally { await runtime.release(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup rejects bad input before creating an agent and direct selection preserves legacy restrictions", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-invalid-"));
  try {
    const folder = join(root, "agent");
    await assert.rejects(createAgent(answers(["demo", folder, root, "codex", "fake.token", "bad", "456", "789"]), async () => true), /IDs/);
    await assert.rejects(stat(folder), { code: "ENOENT" });
    await assert.rejects(createAgent(answers(["demo", folder, root, "codex"]), async () => false), /not found on PATH/);
    await writeFile(join(root, "file"), "keep");
    await assert.rejects(bootstrapRuntimeHome(root, `direct:${join(root, "file")}`), /not initialized/);
    assert.throws(() => resolveRuntimeHome(root, "../other"), /direct-child/);
    assert.throws(() => normalizeDirectoryArgs(["--dir", folder, "--connect-dir", ".inoai-connect"]), /without/);
    await assert.rejects(bootstrapRuntimeHome(root, `direct:${folder}`), /not initialized/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validation and skill commands leave an unrelated direct folder unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-uninitialized-"));
  try {
    await writeFile(join(root, "keep.txt"), "unchanged");
    const entrypoint = join(process.cwd(), "dist", "index.js");
    for (const args of [["validate"], ["skills", "list"]]) {
      await assert.rejects(execFile(process.execPath, [entrypoint, ...args, "--dir", root]), /not initialized/);
      assert.deepEqual(await readdir(root), ["keep.txt"]);
      assert.equal(await readFile(join(root, "keep.txt"), "utf8"), "unchanged");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup creates an anthropic-api home with no PATH check and the key only in its .env", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-api-"));
  const key = "sk-ant-api03-SETUP-SENTINEL";
  try {
    const folder = join(root, "agent");
    const prompts: Array<[string, boolean]> = [];
    const values = ["api", folder, root, "anthropic-api", key, "fake.token", "123", "456", "789"];
    const ask = async (prompt: string, secret?: boolean) => { prompts.push([prompt, secret === true]); return values.shift()!; };
    await createAgent(ask, async () => assert.fail("anthropic-api must not check PATH"));
    assert.deepEqual(prompts.filter(([, secret]) => secret).map(([prompt]) => prompt),
      ["Anthropic API key (hidden): ", "Discord bot token (hidden): "]);
    assert.equal(prompts.some(([prompt]) => prompt.includes(key)), false);
    const config = await loadConfiguration(join(folder, ".env"));
    assert.equal(config.agentProvider, "anthropic-api");
    assert.equal(config.anthropicApiKey, key);
    assert.equal(config.anthropicApiModel, "claude-opus-5-5");
    assert.match(await readFile(join(folder, ".env"), "utf8"), /^ANTHROPIC_API_MODEL=claude-opus-5-5$/m);
    const withKey: string[] = [];
    const scan = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await scan(path);
        else if ((await readFile(path, "utf8")).includes(key)) withKey.push(path);
      }
    };
    await scan(folder);
    assert.deepEqual(withKey, [join(folder, ".env")]);
    const invalid = ["api", join(root, "other"), root, "anthropic-api", "bad key"];
    await assert.rejects(createAgent(async () => invalid.shift()!, async () => true), /valid Anthropic API key/);
    await assert.rejects(stat(join(root, "other")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validate prints a value-free warning for an ignored Anthropic API setting", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-validate-warning-"));
  const key = "sk-ant-api03-VALIDATE-SENTINEL";
  try {
    const folder = join(root, "agent");
    await createAgent(answers(["demo", folder, root, "codex", "fake.token", "123", "456", "789"]), async () => true);
    await writeFile(join(folder, ".env"), `${await readFile(join(folder, ".env"), "utf8")}ANTHROPIC_API_KEY=${key}\n`);
    const result = await execFile(process.execPath, [join(process.cwd(), "dist", "index.js"), "validate", "--dir", folder]);
    assert.match(result.stderr, /Warning: ANTHROPIC_API_KEY is ignored because AGENT_PROVIDER is not anthropic-api/);
    assert.match(result.stdout, /configuration is valid/);
    assert.equal((result.stdout + result.stderr).includes(key), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function filesContaining(directory: string, text: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await filesContaining(path, text));
    else if ((await readFile(path, "utf8")).includes(text)) found.push(path);
  }
  return found;
}

test("setup creates an openai-compatible home with no PATH check and the key only in its .env", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-openai-"));
  const key = "nvapi-SETUP-OPENAI-SENTINEL";
  try {
    const folder = join(root, "agent");
    const prompts: Array<[string, boolean]> = [];
    const values = ["nim", folder, root, "openai-compatible", "", key, "meta/llama-3.3-70b-instruct", "", "fake.token", "123", "456", "789"];
    const ask = async (prompt: string, secret?: boolean) => { prompts.push([prompt, secret === true]); return values.shift()!; };
    await createAgent(ask, async () => assert.fail("openai-compatible must not check PATH"));
    assert.equal(values.length, 0);
    assert.match(prompts[3]![0], /openai-compatible/);
    assert.deepEqual(prompts.filter(([, secret]) => secret).map(([prompt]) => prompt),
      ["OpenAI-compatible API key (hidden; Enter only for a loopback URL): ", "Discord bot token (hidden): "]);
    assert.equal(prompts.some(([prompt]) => prompt.includes(key)), false);
    const config = await loadConfiguration(join(folder, ".env"));
    assert.equal(config.agentProvider, "openai-compatible");
    assert.equal(config.openAiCompatibleBaseUrl, "https://integrate.api.nvidia.com/v1");
    assert.equal(config.openAiCompatibleApiKey, key);
    assert.equal(config.openAiCompatibleModel, "meta/llama-3.3-70b-instruct");
    assert.equal(config.openAiCompatibleMaxTokens, 16384);
    assert.deepEqual(await filesContaining(folder, key), [join(folder, ".env")]);
    assert.deepEqual(await filesContaining(root, key), [join(folder, ".env")]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup accepts an empty openai-compatible key only for a loopback base URL", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-create-openai-loopback-"));
  try {
    const folder = join(root, "local");
    const values = ["local", folder, root, "openai-compatible", "http://localhost:11434/v1/", "", "qwen3", "8192", "fake.token", "123", "456", "789"];
    await createAgent(async () => values.shift()!, async () => assert.fail("openai-compatible must not check PATH"));
    const config = await loadConfiguration(join(folder, ".env"));
    assert.equal(config.openAiCompatibleBaseUrl, "http://localhost:11434/v1");
    assert.equal("openAiCompatibleApiKey" in config, false);
    assert.equal(config.openAiCompatibleMaxTokens, 8192);
    assert.doesNotMatch(await readFile(join(folder, ".env"), "utf8"), /OPENAI_COMPATIBLE_API_KEY/);
    const refused: Array<[string[], RegExp]> = [
      [["remote", join(root, "remote"), root, "openai-compatible", "https://api.example.test/v1", ""], /key is required unless the base URL is a loopback URL/],
      [["remote", join(root, "remote"), root, "openai-compatible", "", ""], /key is required unless the base URL is a loopback URL/],
      [["remote", join(root, "remote"), root, "openai-compatible", "http://api.example.test/v1"], /OPENAI_COMPATIBLE_BASE_URL must be/],
      [["remote", join(root, "remote"), root, "openai-compatible", "", "nvapi-x", " "], /model ID/],
      [["remote", join(root, "remote"), root, "openai-compatible", "", "nvapi-x", "m", "0"], /Max tokens must be a positive integer/],
    ];
    for (const [answersList, pattern] of refused) {
      await assert.rejects(createAgent(async () => answersList.shift()!, async () => true), pattern);
      await assert.rejects(stat(join(root, "remote")), { code: "ENOENT" });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validate prints a value-free warning for an ignored OpenAI-compatible setting", async () => {
  const root = await mkdtemp(join(tmpdir(), "inoai-validate-openai-warning-"));
  const key = "nvapi-VALIDATE-OPENAI-SENTINEL";
  try {
    const folder = join(root, "agent");
    await createAgent(answers(["demo", folder, root, "codex", "fake.token", "123", "456", "789"]), async () => true);
    await writeFile(join(folder, ".env"), `${await readFile(join(folder, ".env"), "utf8")}OPENAI_COMPATIBLE_API_KEY=${key}\n`);
    const result = await execFile(process.execPath, [join(process.cwd(), "dist", "index.js"), "validate", "--dir", folder]);
    assert.match(result.stderr, /Warning: OPENAI_COMPATIBLE_API_KEY is ignored because AGENT_PROVIDER is not openai-compatible/);
    assert.match(result.stdout, /configuration is valid/);
    assert.equal((result.stdout + result.stderr).includes(key), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
