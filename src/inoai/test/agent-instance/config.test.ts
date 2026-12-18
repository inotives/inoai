import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ConfigurationError, isLoopbackBaseUrl, loadConfiguration, validateConfiguration, validateOpenAiCompatibleBaseUrl } from "../../agent-instance/config.js";
import { start } from "../../../index.js";
import { acquireRuntimeHomeLock, bootstrapRuntimeHome } from "../../agent-instance/runtime-home.js";

const validValues = {
  DISCORD_BOT_TOKEN: "token",
  DISCORD_GUILD_ID: "guild",
  DISCORD_OWNER_USER_ID: "owner",
  DISCORD_STATUS_CHANNEL_ID: "status",
  CHAT_PROVIDER: "discord",
  AGENT_PROVIDER: "codex",
  POSTGRES_URL: "postgresql://inoai_sync:secret@example.test:5432/app",
  POSTGRES_ISOLATION_MODE: "application",
  AGENT_INSTANCE_ID: "agent-inoai-planner",
  POSTGRES_POOL_MAX: "2",
  POSTGRES_CONNECT_TIMEOUT_MS: "5000",
  POSTGRES_IDLE_TIMEOUT_MS: "10000",
  POSTGRES_QUERY_TIMEOUT_MS: "30000",
  MEMORY_REVIEW_TIME: "06:00",
  MEMORY_REVIEW_MAX_CHARS: "20000",
};

test("loads a complete local configuration without external services", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-test-"));
  try {
    const envFile = join(directory, ".env");
    await writeFile(envFile, Object.entries(validValues).map(([key, value]) => `${key}=${value}`).join("\n"));
    assert.equal((await loadConfiguration(envFile)).memoryReviewMaxChars, 20000);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reports every missing required setting by name", () => {
  assert.throws(() => validateConfiguration({}), (error: unknown) => {
    assert(error instanceof ConfigurationError);
    for (const key of ["DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID", "DISCORD_OWNER_USER_ID", "DISCORD_STATUS_CHANNEL_ID", "CHAT_PROVIDER", "AGENT_PROVIDER", "AGENT_INSTANCE_ID", "MEMORY_REVIEW_TIME", "MEMORY_REVIEW_MAX_CHARS"]) assert.match(error.message, new RegExp(key));
    return true;
  });
});

test("requires the status channel setting without accepting the former channel key", () => {
  const { DISCORD_STATUS_CHANNEL_ID, ...oldValues } = validValues;
  assert.throws(() => validateConfiguration({ ...oldValues, DISCORD_ALLOWED_CHANNEL_ID: DISCORD_STATUS_CHANNEL_ID }), (error: unknown) => {
    assert(error instanceof ConfigurationError);
    assert.match(error.message, /DISCORD_STATUS_CHANNEL_ID is required/);
    assert.doesNotMatch(error.message, /token|DISCORD_ALLOWED_CHANNEL_ID/);
    return true;
  });
});

test("rejects unsupported providers and invalid review settings", () => {
  assert.throws(
    () => validateConfiguration({ ...validValues, CHAT_PROVIDER: "slack", AGENT_PROVIDER: "other", MEMORY_REVIEW_TIME: "25:00", MEMORY_REVIEW_MAX_CHARS: "0" }),
    ConfigurationError,
  );
});

test("validates without PostgreSQL and does not read leftover settings", () => {
  const values = Object.fromEntries(Object.entries(validValues).filter(([key]) => !key.startsWith("POSTGRES_")));
  assert.equal(validateConfiguration(values).agentInstanceId, "agent-inoai-planner");
  for (const key of ["POSTGRES_URL", "POSTGRES_ISOLATION_MODE", "POSTGRES_POOL_MAX", "POSTGRES_LEASE_TTL_MS"]) {
    Object.defineProperty(values, key, { get() { throw new Error("PostgreSQL value was read"); } });
  }
  assert.equal(validateConfiguration(values).agentProvider, "codex");
  assert.equal("postgresUrl" in validateConfiguration(values), false);
});

test("enforces the normalized Agent Instance slug", () => {
  for (const value of ["agent-Inoai", "inoai-planner", "agent-", "agent_planner", `agent-${"a".repeat(60)}`]) {
    assert.throws(() => validateConfiguration({ ...validValues, AGENT_INSTANCE_ID: value }), ConfigurationError);
  }
});

test("accepts the Claude provider with a blank or well-formed optional model", () => {
  const blank = validateConfiguration({ ...validValues, AGENT_PROVIDER: "claude", CLAUDE_MODEL: "" });
  assert.equal(blank.agentProvider, "claude");
  assert.equal(blank.claudeModel, undefined);
  assert.equal(validateConfiguration({ ...validValues, AGENT_PROVIDER: "claude" }).claudeModel, undefined);
  for (const model of ["opus", "haiku", "sonnet", "claude-opus-5-5", "claude-sonnet-5-5[1m]", "claude-opus-4-1", "claude-sonnet-4-5-20250929", "claude-opus-5-5[1m]", "us.anthropic.claude:1"]) {
    assert.equal(validateConfiguration({ ...validValues, AGENT_PROVIDER: "claude", CLAUDE_MODEL: model }).claudeModel, model);
  }
});

test("rejects a malformed Claude model and names unsupported agent providers", () => {
  for (const model of ["opus 4", "sonnet;rm", "$(id)", "a|b", "`x`", "m&n", "x>y", "'q'", "--dangerously-skip-permissions", "-p", "--settings"]) {
    assert.throws(() => validateConfiguration({ ...validValues, AGENT_PROVIDER: "claude", CLAUDE_MODEL: model }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /CLAUDE_MODEL must start with a letter or digit and contain only/);
      return true;
    });
  }
  for (const provider of ["other", "OpenCode", "opencode "]) {
    assert.throws(() => validateConfiguration({ ...validValues, AGENT_PROVIDER: provider }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /AGENT_PROVIDER must be codex, claude, opencode, anthropic-api, openai-compatible, or antigravity/);
      return true;
    });
  }
});

test("accepts the OpenCode provider without a model setting", () => {
  const configuration = validateConfiguration({ ...validValues, AGENT_PROVIDER: "opencode", CLAUDE_MODEL: "opus 4" });
  assert.equal(configuration.agentProvider, "opencode");
  assert.equal(configuration.claudeModel, undefined);
});

test("ignores CLAUDE_MODEL for a Codex home", () => {
  const configuration = validateConfiguration({ ...validValues, CLAUDE_MODEL: "opus 4" });
  assert.equal(configuration.agentProvider, "codex");
  assert.equal(configuration.claudeModel, undefined);
});

test("parses optional CLAUDE_ALLOWED_TOOLS for a Claude home", () => {
  const claude = { ...validValues, AGENT_PROVIDER: "claude" };
  assert.equal(validateConfiguration(claude).claudeAllowedTools, undefined);
  assert.equal(validateConfiguration({ ...claude, CLAUDE_ALLOWED_TOOLS: "  " }).claudeAllowedTools, undefined);
  assert.deepEqual(validateConfiguration({ ...claude, CLAUDE_ALLOWED_TOOLS: " WebFetch , WebSearch,mcp__plugin_context-mode_context-mode__ctx_fetch_and_index " }).claudeAllowedTools,
    ["WebFetch", "WebSearch", "mcp__plugin_context-mode_context-mode__ctx_fetch_and_index"]);
  // Blank is unset, so a shared sample line does not break other providers.
  assert.equal(validateConfiguration({ ...validValues, CLAUDE_ALLOWED_TOOLS: "" }).claudeAllowedTools, undefined);
});

test("rejects malformed CLAUDE_ALLOWED_TOOLS and any value for a non-Claude home", () => {
  const claude = { ...validValues, AGENT_PROVIDER: "claude" };
  for (const value of ["WebFetch,", ",WebFetch", "WebFetch,,WebSearch", "WebFetch, ,WebSearch", "Web Fetch", "Bash(git status:*)", "Bash(*)",
    "--dangerously-skip-permissions", "-p", "WebFetch;rm", "$(id)", "`x`", "a|b", "mcp__x/y", "Edit*", "_x", "1tool", "WebFetch=x", `a${"b".repeat(128)}`]) {
    assert.throws(() => validateConfiguration({ ...claude, CLAUDE_ALLOWED_TOOLS: value }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /CLAUDE_ALLOWED_TOOLS must be a comma-separated list of tool names/);
      return true;
    }, value);
  }
  for (const provider of ["codex", "opencode"]) {
    assert.throws(() => validateConfiguration({ ...validValues, AGENT_PROVIDER: provider, CLAUDE_ALLOWED_TOOLS: "WebFetch" }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /CLAUDE_ALLOWED_TOOLS is only supported when AGENT_PROVIDER is claude/);
      return true;
    });
  }
});

test("parses optional CLAUDE_PROMPT_CACHE_TTL for a Claude home", () => {
  const claude = { ...validValues, AGENT_PROVIDER: "claude" };
  assert.equal(validateConfiguration(claude).claudePromptCacheOneHour, undefined);
  assert.equal(validateConfiguration({ ...claude, CLAUDE_PROMPT_CACHE_TTL: "  " }).claudePromptCacheOneHour, undefined);
  assert.equal(validateConfiguration({ ...claude, CLAUDE_PROMPT_CACHE_TTL: " 1h " }).claudePromptCacheOneHour, true);
  // Blank is unset, so a shared sample line does not break other providers.
  assert.equal(validateConfiguration({ ...validValues, CLAUDE_PROMPT_CACHE_TTL: "" }).claudePromptCacheOneHour, undefined);
});

test("rejects any CLAUDE_PROMPT_CACHE_TTL other than 1h and any value for a non-Claude home", () => {
  const claude = { ...validValues, AGENT_PROVIDER: "claude" };
  for (const value of ["5m", "2h", "1H", "60m", "1", "true", "1h,"]) {
    assert.throws(() => validateConfiguration({ ...claude, CLAUDE_PROMPT_CACHE_TTL: value }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /CLAUDE_PROMPT_CACHE_TTL must be 1h or blank/);
      return true;
    }, value);
  }
  for (const provider of ["codex", "opencode"]) {
    assert.throws(() => validateConfiguration({ ...validValues, AGENT_PROVIDER: provider, CLAUDE_PROMPT_CACHE_TTL: "1h" }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /CLAUDE_PROMPT_CACHE_TTL is only supported when AGENT_PROVIDER is claude/);
      return true;
    });
  }
});

test("rejects an unsupported provider before acquiring the runtime lock", async () => {
  const directory = await mkdtemp(join(tmpdir(), "inoai-test-"));
  try {
    const home = await bootstrapRuntimeHome(directory);
    await writeFile(home.envFile, Object.entries({ ...validValues, CHAT_PROVIDER: "slack" }).map(([key, value]) => `${key}=${value}`).join("\n"));
    await assert.rejects(start(directory), ConfigurationError);
    const release = await acquireRuntimeHomeLock(home);
    await release();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("accepts an optional task channel and rejects a malformed one", () => {
  assert.equal(validateConfiguration(validValues).discordTaskChannelId, undefined);
  assert.equal("discordTaskChannelId" in validateConfiguration({ ...validValues, DISCORD_TASK_CHANNEL_ID: " " }), false);
  assert.equal(validateConfiguration({ ...validValues, DISCORD_TASK_CHANNEL_ID: " 123456789012345678 " }).discordTaskChannelId, "123456789012345678");
  assert.throws(() => validateConfiguration({ ...validValues, DISCORD_TASK_CHANNEL_ID: "tasks" }), (error: unknown) => {
    assert(error instanceof ConfigurationError);
    assert.match(error.message, /DISCORD_TASK_CHANNEL_ID must be a Discord channel ID/);
    return true;
  });
});

test("resolves OWNER_TIMEZONE when absent, blank, valid, or invalid", async () => {
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(validateConfiguration(validValues).ownerTimeZone, hostZone);
  assert.equal(validateConfiguration({ ...validValues, OWNER_TIMEZONE: "" }).ownerTimeZone, hostZone);
  assert.equal(validateConfiguration({ ...validValues, OWNER_TIMEZONE: "   " }).ownerTimeZone, hostZone);
  assert.equal(validateConfiguration({ ...validValues, OWNER_TIMEZONE: " Asia/Singapore " }).ownerTimeZone, "Asia/Singapore");
  for (const value of ["Mars/Olympus", "+08:00", "not a zone"]) {
    assert.throws(() => validateConfiguration({ ...validValues, OWNER_TIMEZONE: value }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /OWNER_TIMEZONE must be a known IANA time zone/);
      return true;
    });
  }
  const directory = await mkdtemp(join(tmpdir(), "inoai-test-"));
  try {
    const envFile = join(directory, ".env");
    await writeFile(envFile, [...Object.entries(validValues).map(([key, value]) => `${key}=${value}`), "# OWNER_TIMEZONE=Asia/Tokyo", "OWNER_TIMEZONE=Europe/London"].join("\n"));
    assert.equal((await loadConfiguration(envFile)).ownerTimeZone, "Europe/London");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const sentinelKey = "sk-ant-api03-SENTINEL-do-not-print";

test("requires ANTHROPIC_API_KEY for an anthropic-api home and never quotes it", () => {
  const api = { ...validValues, AGENT_PROVIDER: "anthropic-api" };
  for (const key of [undefined, "", "   "]) {
    assert.throws(() => validateConfiguration({ ...api, ANTHROPIC_API_KEY: key }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /ANTHROPIC_API_KEY is required when AGENT_PROVIDER is anthropic-api/);
      return true;
    });
  }
  const configuration = validateConfiguration({ ...api, ANTHROPIC_API_KEY: ` ${sentinelKey} ` });
  assert.equal(configuration.agentProvider, "anthropic-api");
  assert.equal(configuration.anthropicApiKey, sentinelKey);
  assert.equal(configuration.warnings, undefined);
  assert.equal(configuration.claudeModel, undefined);
});

test("defaults the anthropic-api model and accepts an override", () => {
  const api = { ...validValues, AGENT_PROVIDER: "anthropic-api", ANTHROPIC_API_KEY: sentinelKey };
  assert.equal(validateConfiguration(api).anthropicApiModel, "claude-opus-5-5");
  assert.equal(validateConfiguration({ ...api, ANTHROPIC_API_MODEL: "  " }).anthropicApiModel, "claude-opus-5-5");
  assert.equal(validateConfiguration({ ...api, ANTHROPIC_API_MODEL: " claude-sonnet-5-5 " }).anthropicApiModel, "claude-sonnet-5-5");
});

test("accepts each documented effort and rejects any other value without quoting the key", () => {
  const api = { ...validValues, AGENT_PROVIDER: "anthropic-api", ANTHROPIC_API_KEY: sentinelKey };
  assert.equal("anthropicApiEffort" in validateConfiguration(api), false);
  assert.equal("anthropicApiEffort" in validateConfiguration({ ...api, ANTHROPIC_API_EFFORT: " " }), false);
  for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
    assert.equal(validateConfiguration({ ...api, ANTHROPIC_API_EFFORT: effort }).anthropicApiEffort, effort);
  }
  for (const effort of ["HIGH", "minimal", "extra", "1", sentinelKey]) {
    assert.throws(() => validateConfiguration({ ...api, ANTHROPIC_API_EFFORT: effort }), (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.match(error.message, /ANTHROPIC_API_EFFORT must be low, medium, high, xhigh, max, or blank/);
      assert.equal(error.message.includes(sentinelKey), false);
      return true;
    }, effort);
  }
});

test("ignores anthropic-api settings on other homes with a warning that names only the setting", async () => {
  const stray = { ANTHROPIC_API_KEY: sentinelKey, ANTHROPIC_API_MODEL: "claude-sonnet-5-5", ANTHROPIC_API_EFFORT: "bogus" };
  for (const provider of ["claude", "codex", "opencode"]) {
    const configuration = validateConfiguration({ ...validValues, AGENT_PROVIDER: provider, ...stray });
    assert.equal(configuration.agentProvider, provider);
    for (const field of ["anthropicApiKey", "anthropicApiModel", "anthropicApiEffort"]) assert.equal(field in configuration, false);
    assert.deepEqual(configuration.warnings, [
      "ANTHROPIC_API_KEY is ignored because AGENT_PROVIDER is not anthropic-api",
      "ANTHROPIC_API_MODEL is ignored because AGENT_PROVIDER is not anthropic-api",
      "ANTHROPIC_API_EFFORT is ignored because AGENT_PROVIDER is not anthropic-api",
    ]);
    assert.equal(JSON.stringify(configuration.warnings).includes(sentinelKey), false);
  }
  // Blank is unset, so a shared sample line does not warn.
  assert.equal("warnings" in validateConfiguration({ ...validValues, AGENT_PROVIDER: "claude", ANTHROPIC_API_KEY: "", ANTHROPIC_API_MODEL: " " }), false);
  const directory = await mkdtemp(join(tmpdir(), "inoai-test-"));
  try {
    const envFile = join(directory, ".env");
    await writeFile(envFile, [...Object.entries({ ...validValues, AGENT_PROVIDER: "claude" }).map(([key, value]) => `${key}=${value}`), `ANTHROPIC_API_KEY=${sentinelKey}`].join("\n"));
    const configuration = await loadConfiguration(envFile);
    assert.equal(configuration.agentProvider, "claude");
    assert.deepEqual(configuration.warnings, ["ANTHROPIC_API_KEY is ignored because AGENT_PROVIDER is not anthropic-api"]);
    assert.equal(JSON.stringify(configuration).includes(sentinelKey), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("never quotes the API key in a configuration error", () => {
  assert.throws(() => validateConfiguration({ ...validValues, AGENT_PROVIDER: "anthropic-api", ANTHROPIC_API_KEY: sentinelKey, MEMORY_REVIEW_TIME: "25:00", ANTHROPIC_API_EFFORT: "nope" }),
    (error: unknown) => {
      assert(error instanceof ConfigurationError);
      assert.equal(error.message.includes(sentinelKey), false);
      assert.equal(error.issues.some((issue) => issue.includes(sentinelKey)), false);
      return true;
    });
});

const openAiKey = "nvapi-OPENAI-COMPATIBLE-SENTINEL";
const openAi = { ...validValues, AGENT_PROVIDER: "openai-compatible", OPENAI_COMPATIBLE_API_KEY: openAiKey, OPENAI_COMPATIBLE_MODEL: "meta/llama-3.3-70b-instruct" };

function assertIssue(values: Record<string, string>, pattern: RegExp, label: string) {
  assert.throws(() => validateConfiguration(values), (error: unknown) => {
    assert(error instanceof ConfigurationError);
    assert.match(error.message, pattern);
    assert.equal(error.message.includes(openAiKey), false);
    return true;
  }, label);
}

test("accepts the openai-compatible provider with the NIM base URL and default max tokens", () => {
  const configuration = validateConfiguration(openAi);
  assert.equal(configuration.agentProvider, "openai-compatible");
  assert.equal(configuration.openAiCompatibleBaseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(configuration.openAiCompatibleApiKey, openAiKey);
  assert.equal(configuration.openAiCompatibleModel, "meta/llama-3.3-70b-instruct");
  assert.equal(configuration.openAiCompatibleMaxTokens, 16384);
  assert.equal("openAiCompatibleReasoningEffort" in configuration, false);
  assert.equal(configuration.warnings, undefined);
  assert.equal(validateConfiguration({ ...openAi, OPENAI_COMPATIBLE_BASE_URL: "  " }).openAiCompatibleBaseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(validateConfiguration({ ...openAi, OPENAI_COMPATIBLE_BASE_URL: "https://api.example.test/v1/" }).openAiCompatibleBaseUrl, "https://api.example.test/v1");
  assert.equal(validateConfiguration({ ...openAi, OPENAI_COMPATIBLE_MAX_TOKENS: " 4096 " }).openAiCompatibleMaxTokens, 4096);
  for (const effort of ["low", "medium", "high"]) {
    assert.equal(validateConfiguration({ ...openAi, OPENAI_COMPATIBLE_REASONING_EFFORT: effort }).openAiCompatibleReasoningEffort, effort);
  }
});

test("validates the openai-compatible base URL without quoting it", () => {
  assert.equal(validateOpenAiCompatibleBaseUrl(undefined), "https://integrate.api.nvidia.com/v1");
  assert.equal(validateOpenAiCompatibleBaseUrl("https://host.test/"), "https://host.test");
  for (const url of ["http://127.0.0.1:8000/v1", "http://localhost:11434/v1/", "http://[::1]:8080/v1"]) {
    const effective = validateOpenAiCompatibleBaseUrl(url);
    assert.equal(effective.endsWith("/"), false);
    assert.equal(isLoopbackBaseUrl(effective), true);
  }
  assert.equal(isLoopbackBaseUrl("https://integrate.api.nvidia.com/v1"), false);
  for (const url of ["http://api.example.test/v1", "http://10.0.0.5/v1", "ftp://host.test/v1", "file:///tmp/x", "not a url",
    "https://user:pass@host.test/v1", "https://user@host.test/v1", "https://@host.test/v1", "https://host.test/v1?x=1",
    "https://host.test/v1?", "https://host.test/v1#frag", "https://host.test/v1#"]) {
    assert.throws(() => validateOpenAiCompatibleBaseUrl(url), (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /^OPENAI_COMPATIBLE_BASE_URL must be an https URL, or an http URL on 127\.0\.0\.1, localhost, or \[::1\]/);
      assert.equal(error.message.includes(url), false);
      return true;
    }, url);
    assertIssue({ ...openAi, OPENAI_COMPATIBLE_BASE_URL: url }, /OPENAI_COMPATIBLE_BASE_URL must be/, url);
  }
});

test("requires an openai-compatible model and a key unless the base URL is loopback", () => {
  for (const model of [undefined, "", "  "]) {
    const values: Record<string, string> = { ...openAi };
    if (model === undefined) delete values.OPENAI_COMPATIBLE_MODEL; else values.OPENAI_COMPATIBLE_MODEL = model;
    assertIssue(values, /OPENAI_COMPATIBLE_MODEL is required when AGENT_PROVIDER is openai-compatible/, `model ${model}`);
  }
  for (const key of ["", "  "]) {
    assertIssue({ ...openAi, OPENAI_COMPATIBLE_API_KEY: key }, /OPENAI_COMPATIBLE_API_KEY is required unless OPENAI_COMPATIBLE_BASE_URL is a loopback URL/, `key ${key}`);
  }
  for (const url of ["http://127.0.0.1:8000/v1", "http://localhost:11434/v1", "http://[::1]:8080/v1"]) {
    const configuration = validateConfiguration({ ...openAi, OPENAI_COMPATIBLE_API_KEY: "", OPENAI_COMPATIBLE_BASE_URL: url });
    assert.equal("openAiCompatibleApiKey" in configuration, false);
  }
});

test("refuses a bad openai-compatible reasoning effort or max tokens", () => {
  for (const effort of ["xhigh", "max", "none", "LOW", "minimal"]) {
    assertIssue({ ...openAi, OPENAI_COMPATIBLE_REASONING_EFFORT: effort }, /OPENAI_COMPATIBLE_REASONING_EFFORT must be low, medium, high, or blank/, effort);
  }
  for (const maxTokens of ["0", "-1", "1.5", "abc", "1e4", "99999999999999999999", "+5"]) {
    assertIssue({ ...openAi, OPENAI_COMPATIBLE_MAX_TOKENS: maxTokens }, /OPENAI_COMPATIBLE_MAX_TOKENS must be a positive integer or blank/, maxTokens);
  }
});

test("ignores openai-compatible settings on other homes with a warning that names only the setting", async () => {
  const stray = { OPENAI_COMPATIBLE_BASE_URL: "http://bad.example.test/?q", OPENAI_COMPATIBLE_API_KEY: openAiKey, OPENAI_COMPATIBLE_MODEL: "m",
    OPENAI_COMPATIBLE_REASONING_EFFORT: "bogus", OPENAI_COMPATIBLE_MAX_TOKENS: "-3" };
  for (const provider of ["codex", "claude", "opencode", "anthropic-api"]) {
    const configuration = validateConfiguration({ ...validValues, AGENT_PROVIDER: provider, ANTHROPIC_API_KEY: provider === "anthropic-api" ? "sk-ant" : "", ...stray });
    assert.equal(configuration.agentProvider, provider);
    for (const field of ["openAiCompatibleBaseUrl", "openAiCompatibleApiKey", "openAiCompatibleModel", "openAiCompatibleReasoningEffort", "openAiCompatibleMaxTokens"]) {
      assert.equal(field in configuration, false);
    }
    assert.deepEqual(configuration.warnings, Object.keys(stray).map((key) => `${key} is ignored because AGENT_PROVIDER is not openai-compatible`));
    assert.equal(JSON.stringify(configuration.warnings).includes(openAiKey), false);
  }
  assert.equal("warnings" in validateConfiguration({ ...validValues, OPENAI_COMPATIBLE_API_KEY: "", OPENAI_COMPATIBLE_MODEL: " " }), false);
  // An openai-compatible home warns about stray anthropic-api settings in the same way.
  assert.deepEqual(validateConfiguration({ ...openAi, ANTHROPIC_API_KEY: "sk-ant" }).warnings,
    ["ANTHROPIC_API_KEY is ignored because AGENT_PROVIDER is not anthropic-api"]);
});

const antigravity = { ...validValues, AGENT_PROVIDER: "antigravity" };

test("accepts the antigravity provider with optional mode, model, and effort", () => {
  const plain = validateConfiguration(antigravity);
  assert.equal(plain.agentProvider, "antigravity");
  assert.equal(plain.antigravityMode, undefined);
  assert.equal(plain.antigravityModel, undefined);
  assert.equal(plain.antigravityEffort, undefined);
  for (const mode of ["accept-edits", "auto"]) {
    assert.equal(validateConfiguration({ ...antigravity, ANTIGRAVITY_MODE: mode }).antigravityMode, mode);
  }
  for (const effort of ["none", "low", "medium", "high", "xhigh", "max"]) {
    assert.equal(validateConfiguration({ ...antigravity, ANTIGRAVITY_EFFORT: effort }).antigravityEffort, effort);
  }
  assert.equal(validateConfiguration({ ...antigravity, ANTIGRAVITY_MODEL: " gemini-4-hydrogen-high " }).antigravityModel, "gemini-4-hydrogen-high");
  const blank = validateConfiguration({ ...antigravity, ANTIGRAVITY_MODE: " ", ANTIGRAVITY_MODEL: "", ANTIGRAVITY_EFFORT: " " });
  assert.equal(blank.antigravityMode, undefined);
  assert.equal(blank.antigravityModel, undefined);
  assert.equal(blank.antigravityEffort, undefined);
});

test("rejects bad antigravity values", () => {
  for (const mode of ["plan", "Auto", "always-proceed", "default"]) {
    assertIssue({ ...antigravity, ANTIGRAVITY_MODE: mode }, /ANTIGRAVITY_MODE must be accept-edits, auto, or blank/, `mode ${mode}`);
  }
  for (const effort of ["minimal", "HIGH", "1"]) {
    assertIssue({ ...antigravity, ANTIGRAVITY_EFFORT: effort }, /ANTIGRAVITY_EFFORT must be none, low, medium, high, xhigh, max, or blank/, `effort ${effort}`);
  }
  for (const model of ["-x", "gemini 4", "a/b", "m;rm", "x".repeat(129)]) {
    assertIssue({ ...antigravity, ANTIGRAVITY_MODEL: model }, /ANTIGRAVITY_MODEL must start with a letter or digit/, `model ${model}`);
  }
});

test("rejects antigravity settings on other providers", () => {
  for (const provider of ["codex", "claude", "opencode"]) {
    for (const [key, value] of [["ANTIGRAVITY_MODE", "auto"], ["ANTIGRAVITY_MODEL", "gemini-4-hydrogen-high"], ["ANTIGRAVITY_EFFORT", "high"]]) {
      assertIssue({ ...validValues, AGENT_PROVIDER: provider, [key]: value }, new RegExp(`${key} is only supported when AGENT_PROVIDER is antigravity`), `${provider} ${key}`);
    }
  }
});
