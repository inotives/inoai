import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { maskSecretValues } from "../../connectors/agent-runtime/local-tools.js";
import { secretLike, secretValue } from "../../conversation/prompt-context.js";
import { localToolApprovalCard } from "../../transport/local-tool-approval-relay.js";

// T-0002 of IP-0011 (BL-0069): common provider API key shapes. The keys are built at run time so that no
// key-shaped literal sits in the source, and none of them is a real key.
const keys: Record<string, string> = {
  nvidia: `nv${"api-"}${"Ab3_-".repeat(10)}`,
  google: `AI${"za"}${"Sy0_".repeat(8)}abc`,
  slack: `xo${"xb-"}1234567890-abcdefABCDEF`,
  awsAccess: `AK${"IA"}${"IOSFODNN7EXAMPLE"}`,
  awsSession: `AS${"IA"}${"Q3EGRXZBK7MN4PLV"}`,
  github: `github${"_pat_"}${"11AbC_dEf".repeat(4)}`,
};

test("each provider key shape is masked, refused on an approval card, and matched by secretLike", () => {
  for (const [name, key] of Object.entries(keys)) {
    assert.equal(secretValue.test(key), true, name);
    assert.equal(maskSecretValues(`NIM said ${key} today`), "NIM said [redacted] today", name);
    assert.equal(maskSecretValues(`"${key}"`), "\"[redacted]\"", name);
    assert.equal(localToolApprovalCard({ kind: "command", command: `curl -H "x: ${key}" https://example.com`, cwd: "/Users/owner/project" }), undefined, name);
    assert.equal(localToolApprovalCard({ kind: "write", path: "src/config.ts", diff: `+export const value = "${key}";\n` }), undefined, name);
    assert.equal(secretLike.test(`the value ${key} here`), true, name);
  }
});

test("ordinary code, prose, and short look-alikes are not matched by the provider key shapes", () => {
  const ordinary = [
    "xoxo, see you soon",
    "xoxb- is the Slack bot token prefix",
    "xoxb-short",
    "AKIA alone is only a prefix",
    "ASIA is a continent; the AsiaPacific team met in Asia.",
    `${"AK"}IA1234`,
    `${"AK"}IA${"ABCDEFGHIJKLMNOPQ"}`,
    "nvapi-x",
    `nv${"api"}-short_value`,
    "AIzaShort",
    `AI${"za"}${"x".repeat(36)}`,
    "github_pat_ is the fine-grained token prefix",
    `github${"_pat_"}short`,
    "const nvapiClient = createClient({ baseUrl });",
    "export function slackXoxHelper(accessKeyId: string) { return accessKeyId.startsWith(\"AKIA\"); }",
    "Set NVIDIA_API_KEY in the runtime home's .env file before you start the Agent Instance.",
  ];
  for (const text of ordinary) {
    assert.equal(secretValue.test(text), false, text);
    assert.equal(maskSecretValues(text), text, text);
    // secretLike also has a keyword rule (`api_key` and others followed by `:`, `=`, or "is"); none of these use one.
    assert.equal(secretLike.test(text), false, text);
  }
  assert(localToolApprovalCard({ kind: "edit", path: "src/slack.ts", diff: "+const prefix = \"xoxb-\";\n+const aws = \"AKIA\";\n" }));
});

test("long runs near the provider key shapes finish in linear time", () => {
  const inputs = [
    "AIza".repeat(25_000),
    "AKIA".repeat(25_000),
    "nvapi-".repeat(16_667),
    "xoxb-".repeat(20_000),
    "github_pat_".repeat(9_091),
    `nvapi-${"a".repeat(100_000)}`,
    "a-".repeat(50_000),
  ];
  for (const input of inputs) {
    assert.ok(input.length >= 100_000);
    const started = performance.now();
    maskSecretValues(input);
    secretValue.test(input);
    secretLike.test(input);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 200, `${input.slice(0, 12)} took ${elapsed} ms`);
  }
});
