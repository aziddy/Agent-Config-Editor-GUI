import { settingValue } from "./codexSettings";
import type { CodexSettings, JsonMap } from "./types";

// Display-only snapshot. Never add these values to the editable config.
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/models-manager/models.json
// The bundled model catalog hasn't changed since 0.178. A provider can
// advertise different limits and a signed-in account can have a different list.
export const CODEX_DEFAULTS_VERSION = "0.180.0";
const efforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
const astra = { context: 272_000, max: 872_000, effort: "low", efforts, agents: 3 };
const sol = { ...astra, context: 500_000 };
const medium = { ...astra, effort: "medium" };
const luna = { ...medium, efforts: efforts.slice(0, 5) };

type ModelDefaults = typeof astra & {
  fast?: boolean;
  hidden?: boolean;
  verbosity?: string;
};

const catalog = new Map<string, ModelDefaults>([
  ["gpt-6.3-astra", { ...astra, efforts: [...efforts, "persistent"] }],
  ["gpt-6.2-sol", sol],
  ["gpt-6.2-astra", astra],
  ["gpt-6-astra", astra],
  ["gpt-6.1-sol", sol],
  ["gpt-6.1-terra", sol],
  ["gpt-6-sol", { ...medium, fast: true }],
  ["gpt-6-luna", { ...luna, fast: true }],
  ["gpt-5.6-sol", astra],
  ["gpt-5.6-terra", medium],
  ["gpt-5.6-luna", { ...luna, agents: 6 }],
  ["gpt-5.5", { ...medium, max: 272_000, efforts: efforts.slice(0, 4), agents: 6 }],
  ["gpt-daybreak-blue-latest", { ...astra, hidden: true }],
  ["gpt-daybreak-red-latest", { ...medium, hidden: true, context: 372_000, max: 372_000, verbosity: "high" }],
  ["codex-auto-review", { ...medium, hidden: true, agents: 6 }],
]);

/** Addresses that Codex treats as OpenAI's own service. */
const OPENAI_URL = /^https:\/\/(?:[\w-]+\.)?(?:api\.openai\.com|chatgpt\.com)(?::443)?(?:\/|$)/i;

const modelSuggestions = [...catalog].filter(([, model]) => !model.hidden).map(([id]) => id);

export type DefaultValue = string | number | boolean;
export function formatDefault(value: DefaultValue): string {
  if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
  return typeof value === "number" ? value.toLocaleString("en-US") : value;
}

export type CodexDefaults = ReturnType<typeof codexDefaults>;

export function codexDefaults(
  values: JsonMap,
  source?: Pick<CodexSettings, "unsupportedPaths" | "legacyMemoryStoreAbsent">,
) {
  const modelId = typeof values.model === "string" && values.model ? values.model : undefined;
  const model = modelId ? catalog.get(modelId) : undefined;
  const provider = values.model_provider;
  const bedrock = provider === "amazon-bedrock" || provider === "amazon-bedrock-runtime";
  const bedrockPrefix = provider === "amazon-bedrock-runtime" ? "global.openai." : "openai.";
  const supportsPersistent = provider !== "gcp" && !bedrock;
  const effortOptions = (profile?: ModelDefaults) =>
    (profile?.efforts ?? efforts).filter((level) => supportsPersistent || level !== "persistent");

  // ModelInfo::auto_compact_token_limit uses the full window, before the
  // model reserves headroom. Only explicit skills budgets have a 10k cap.
  const override = values.model_context_window;
  const context =
    override === undefined
      ? model?.context
      : typeof override === "number" && override > 0
        ? Math.min(override, model?.max ?? override)
        : undefined;
  const subagent = settingValue(values, ["agents", "default_subagent_model"]);
  const child = typeof subagent === "string" ? catalog.get(subagent) : model;
  const parentEffort = values.model_reasoning_effort ?? model?.effort;
  const enabled = (key: string) => settingValue(values, ["features", key]) === true;
  const customAgents = source?.unsupportedPaths.some(
    ([root, key]) => root === "features" && key === "multi_agent_v2",
  );
  const fullAccess =
    values.default_permissions === ":danger-full-access" || values.sandbox_mode === "danger-full-access";
  const customPermissions =
    typeof values.default_permissions === "string" && !values.default_permissions.startsWith(":");
  // See core/src/config/mod.rs for full-access search promotion and memory migration.
  const webSearch = () => {
    if (customPermissions) return "Profile dependent";
    if (fullAccess) return "live";
    if (enabled("web_search_cached")) return "cached";
    if (enabled("web_search_request")) return "live";
    return enabled("web_search_indexed_default") ? "indexed" : "cached";
  };
  // See core/src/config/mod.rs, use_guardian. Codex 0.180 reviews automatically when nothing is set,
  // but only on OpenAI's own service and in a workspace-write sandbox.
  const reviewer = () => {
    const policy = values.approval_policy;
    const url = values.openai_base_url;
    if (
      (typeof provider === "string" && provider !== "openai") ||
      (typeof url === "string" && !OPENAI_URL.test(url)) ||
      (typeof policy === "string" && policy !== "on-request" && policy !== "on-failure") ||
      settingValue(values, ["features", "guardian_approval"]) === false
    )
      return "user";
    if (customPermissions) return "Profile dependent";
    const sandbox = values.default_permissions ?? values.sandbox_mode;
    if (sandbox === undefined) return "Depends on project trust";
    return sandbox === ":workspace" || sandbox === "workspace-write" ? "auto_review" : "user";
  };
  const freshMemories =
    enabled("memories") &&
    source?.legacyMemoryStoreAbsent &&
    settingValue(values, ["memories", "dual_write"]) !== false;

  return {
    modelId,
    models: modelSuggestions,
    effort: model?.effort ?? "Model preference",
    efforts: effortOptions(model),
    verbosity: model ? (model.verbosity ?? "low") : "Model preference",
    summary: model ? "none" : "Model preference",
    tier:
      model?.fast && settingValue(values, ["features", "fast_mode"]) !== false
        ? "priority (Fast)"
        : "Model or account",
    window: model?.context ?? "Model limit",
    maxWindow: model?.max,
    compaction: context ? Math.floor(context * 0.9) : "Model threshold",
    skills: context ? Math.max(1, Math.floor(context * 0.02)) : "2% of context",
    output: model ? 10_000 : "Model limit",
    webSearch: webSearch(),
    reviewer: reviewer(),
    subagents: customAgents
      ? "Agent configuration"
      : enabled("multi_agent_v2")
        ? 3
        : (model?.agents ?? "3 (v2) or 6 (v1)"),
    subagentEfforts: effortOptions(child),
    subagentEffort: subagent
      ? (child?.effort ?? "Subagent model")
      : typeof parentEffort === "string"
        ? `Inherit (${parentEffort})`
        : "Inherit from parent",
    memoryVersion: freshMemories ? "v2" : "v1",
    extractModel: bedrock ? `${bedrockPrefix}gpt-5.6-luna` : "gpt-6-luna",
    consolidationModel: bedrock ? `${bedrockPrefix}gpt-5.6-terra` : "gpt-6.1-terra",
  };
}
