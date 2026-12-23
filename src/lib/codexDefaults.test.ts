import { expect, it } from "vitest";
import { codexDefaults, formatDefault } from "./codexDefaults";
import { ALL_FIELDS, codexSettingChanges, featureFields, setSetting, settingsValid } from "./codexSettings";
import type { JsonMap } from "./types";

it("shows the bundled Astra baseline even with explicit overrides", () => {
  const values = {
    model: "gpt-6.3-astra",
    model_provider: "example-provider",
    model_reasoning_effort: "max",
    plan_mode_reasoning_effort: "max",
    sandbox_mode: "danger-full-access",
  };
  const defaults = codexDefaults(values);
  expect(defaults).toMatchObject({
    effort: "low",
    summary: "none",
    verbosity: "low",
    window: 272000,
    maxWindow: 872000,
    compaction: 244800,
    skills: 5440,
    output: 10000,
    subagents: 3,
    subagentEffort: "Inherit (max)",
    webSearch: "live",
  });
  expect(defaults.efforts).toContain("persistent");
  expect(codexDefaults({ ...values, model_provider: "gcp" }).efforts).not.toContain("persistent");
  expect(codexDefaults({ ...values, agents: { default_subagent_model: "gpt-6-luna" } })).toMatchObject({
    subagentEffort: "medium",
    subagentEfforts: ["low", "medium", "high", "xhigh", "max"],
  });
  expect(codexDefaults({ ...values, model: "gpt-6.2-sol" })).toMatchObject({
    window: 500000,
    compaction: 450000,
    skills: 10000,
  });
  expect(codexDefaults({ ...values, model: "gpt-5.6-luna" })).toMatchObject({
    effort: "medium",
    subagents: 6,
  });
});

it("recalculates budgets from the draft window without turning hints into TOML edits", () => {
  const before = { model: "gpt-6.3-astra" };
  const after = setSetting(before, ["model_context_window"], 600000);
  expect(codexDefaults(after)).toMatchObject({ window: 272000, compaction: 540000, skills: 12000 });
  expect(codexDefaults({ ...after, model_context_window: 1000000 }).compaction).toBe(784800);
  expect(codexSettingChanges(before, after)).toEqual([{ path: ["model_context_window"], value: 600000 }]);
  for (const model of ["", "custom-model", "__proto__"]) {
    const defaults = codexDefaults({ model });
    expect(defaults.maxWindow).toBeUndefined();
    expect(defaults.effort).toBe("Model preference");
    expect(defaults.compaction).toBe("Model threshold");
    expect(defaults.efforts).not.toContain("persistent");
  }
});

it("explains profile, legacy, provider and memory-dependent defaults", () => {
  expect(codexDefaults({}).webSearch).toBe("cached");
  expect(codexDefaults({ default_permissions: ":danger-full-access" }).webSearch).toBe("live");
  expect(codexDefaults({ default_permissions: "custom" }).webSearch).toBe("Profile dependent");
  expect(codexDefaults({ features: { web_search_request: true } }).webSearch).toBe("live");
  expect(codexDefaults({ model_provider: "amazon-bedrock-runtime" }).extractModel).toBe(
    "global.openai.gpt-5.6-luna",
  );
  const fresh = { legacyMemoryStoreAbsent: true, unsupportedPaths: [] };
  const values = { features: { memories: true } };
  expect(codexDefaults(values, fresh).memoryVersion).toBe("v2");
  expect(codexDefaults({ ...values, memories: { dual_write: false } }, fresh).memoryVersion).toBe("v1");
  expect(codexDefaults(values, { ...fresh, legacyMemoryStoreAbsent: false }).memoryVersion).toBe("v1");
  expect(codexDefaults({}, fresh).memoryVersion).toBe("v1");
});

it("follows Codex in picking who reviews approvals when nothing is set", () => {
  const reviewer = (values: JsonMap) => codexDefaults(values).reviewer;
  const workspace = { sandbox_mode: "workspace-write" };
  // Without a sandbox setting, trusted projects get workspace-write and others read-only.
  expect(reviewer({})).toBe("Depends on project trust");
  expect(reviewer(workspace)).toBe("auto_review");
  expect(reviewer({ default_permissions: ":workspace" })).toBe("auto_review");
  expect(reviewer({ default_permissions: "custom" })).toBe("Profile dependent");
  const asksYou: JsonMap[] = [
    { sandbox_mode: "read-only" },
    { sandbox_mode: "danger-full-access" },
    { default_permissions: ":read-only" },
    { approval_policy: "never" },
    { ...workspace, approval_policy: "never" },
    { ...workspace, model_provider: "example-provider" },
    { ...workspace, openai_base_url: "https://proxy.example.com/v1" },
    { ...workspace, openai_base_url: "https://api.openai.com.example.com/v1" },
    { ...workspace, features: { guardian_approval: false } },
  ];
  for (const values of asksYou) expect(reviewer(values)).toBe("user");
  const automatic: JsonMap[] = [
    { approval_policy: "on-request" },
    { approval_policy: { granular: { sandbox_approval: true } } },
    { model_provider: "openai" },
    { openai_base_url: "https://eu.api.openai.com/v1" },
  ];
  for (const values of automatic) expect(reviewer({ ...workspace, ...values })).toBe("auto_review");
});

it("gives every suggested setting a unique path and a nonempty default", () => {
  expect(new Set(ALL_FIELDS.map((f) => f.path.join("."))).size).toBe(ALL_FIELDS.length);
  const hints = Object.fromEntries(
    ALL_FIELDS.map((field) => [
      field.path.join("."),
      formatDefault(
        typeof field.fallback === "function" ? field.fallback(codexDefaults({})) : field.fallback,
      ),
    ]),
  );
  expect(Object.values(hints).every((text) => text.trim().length > 0)).toBe(true);
  expect(hints).toMatchObject({
    plan_mode_reasoning_effort: "medium",
    "memories.max_rollout_age_days": "10",
    "memories.max_rollouts_per_startup": "2",
    "memories.max_raw_memories_for_consolidation": "256",
    "features.memories": "Disabled",
    "features.view_image": "Enabled",
    "features.mcp_lazy_stdio_startup": "Enabled",
    model_post_turn_compact_threshold_percent: "Off (0)",
    project_doc_max_bytes: "32,768",
  });
  expect(hints).not.toHaveProperty(["features.multi_agent"]);
  expect(
    featureFields({ features: { multi_agent: true } }, {}, []).find((f) => f.path[1] === "multi_agent")?.help,
  ).toContain("Deprecated");
});

it("enforces bounds on new overrides and leaves existing custom values alone", () => {
  const cases: JsonMap[] = [
    { model_post_turn_compact_threshold_percent: 101 },
    { goals: { max_goal_token_budget: 0 } },
    { memories: { max_raw_memories_for_consolidation: 0 } },
    { memories: { max_rollouts_per_startup: 0 } },
    { thread_unload_delay_secs: -1 },
    { mcp_optional_startup_grace_ms: 0.5 },
    { tools: { web_search: { allowed_domains: [" "] } } },
    { tui: { max_conversation_width: 19 } },
    { tui: { max_conversation_width: 65536 } },
  ];
  for (const invalid of cases) {
    expect(settingsValid({}, invalid)).toBe(false);
    expect(settingsValid(invalid, { ...invalid, model: "new" })).toBe(true);
  }
  expect(
    settingsValid(
      {},
      {
        model_post_turn_compact_threshold_percent: 0,
        thread_unload_delay_secs: 0,
        mcp_optional_startup_grace_ms: 0,
        tui: { max_conversation_width: 20 },
      },
    ),
  ).toBe(true);
});
