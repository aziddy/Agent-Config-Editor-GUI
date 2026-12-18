import type { CodexDefaults, DefaultValue } from "./codexDefaults";
import type { CodexSettingChange, JsonMap, JsonValue } from "./types";

export interface CodexSettingField {
  path: string[];
  label: string;
  kind: "text" | "choice" | "boolean" | "list" | "textarea" | "integer" | "filters" | "notifications";
  fallback: DefaultValue | ((context: CodexDefaults) => DefaultValue);
  options?: string[] | ((context: CodexDefaults) => string[]);
  advanced?: boolean;
  help?: string;
  min?: number;
  max?: number;
  readOnly?: boolean;
}

const TIERS = ["default", "priority", "flex", "ultrafast", "fast"];
const tierHelp =
  "Standard uses default. Fast uses priority or fast. Available tiers vary by model and account.";

export const CONTEXT_FIELDS: CodexSettingField[] = [
  {
    path: ["review_model"],
    fallback: (d) => d.modelId ?? "Session model",
    label: "Review model",
    kind: "text",
    options: (d) => d.models,
    help: "/review follows the current session model unless overridden.",
  },
  {
    path: ["model_context_window"],
    fallback: (d) => d.window,
    label: "Context window (tokens)",
    kind: "integer",
    min: 1,
  },
  {
    path: ["model_auto_compact_token_limit"],
    fallback: (d) => d.compaction,
    label: "Auto-compaction threshold (tokens)",
    kind: "integer",
    min: 1,
    help: "Normally 90% of the context window. A model may set a lower limit.",
  },
  {
    path: ["model_auto_compact_token_limit_scope"],
    fallback: "total",
    label: "Compaction token scope",
    kind: "choice",
    options: ["total", "body_after_prefix"],
    help: "Count the full context or growth after the carried compaction prefix.",
  },
  {
    path: ["tool_output_token_limit"],
    fallback: (d) => d.output,
    label: "Tool-output budget (tokens)",
    kind: "integer",
    min: 0,
  },
  {
    path: ["model_post_turn_compact_threshold_percent"],
    label: "Post-turn compaction (%)",
    kind: "integer",
    min: 0,
    max: 100,
    fallback: "Off (0)",
    help: "Compact after a final response at 1–100% of usable context. Zero disables this extra trigger.",
  },
  {
    path: ["compact_prompt"],
    label: "Compaction prompt",
    kind: "textarea",
    fallback: "Built-in prompt",
    advanced: true,
    help: "Replaces the prompt Codex uses to summarize history.",
  },
];

export const AGENT_FIELDS: CodexSettingField[] = [
  { path: ["agents", "enabled"], fallback: true, label: "Subagent tools", kind: "boolean" },
  {
    path: ["agents", "max_concurrent_threads_per_session"],
    fallback: (d) => d.subagents,
    label: "Concurrent subagents",
    kind: "integer",
    min: 1,
    help: "Maximum open subagent threads, excluding the primary agent.",
  },
  {
    path: ["agents", "default_subagent_model"],
    fallback: (d) => d.modelId ?? "Parent model",
    label: "Default subagent model",
    kind: "text",
    options: (d) => d.models,
    help: "Inherits the parent model unless a role or spawn request selects another.",
  },
  {
    path: ["agents", "default_subagent_reasoning_effort"],
    fallback: (d) => d.subagentEffort,
    label: "Default subagent effort",
    kind: "text",
    options: (d) => d.subagentEfforts,
    help: "A role or explicit spawn request can override this.",
  },
  { path: ["agents", "interrupt_message"], fallback: true, label: "Record interruptions", kind: "boolean" },
  {
    path: ["goals", "max_goal_token_budget"],
    label: "Goal budget (tokens)",
    kind: "integer",
    min: 1,
    fallback: "No configured limit",
    help: "Default and maximum budget for new goals.",
  },
  {
    path: ["agents", "max_depth"],
    label: "Subagent nesting depth",
    kind: "integer",
    min: 0,
    max: 2147483647,
    fallback: 1,
    advanced: true,
    help: "Only the older v1 agent system uses this limit.",
  },
];

export const HISTORY_FIELDS: CodexSettingField[] = [
  {
    path: ["history", "persistence"],
    fallback: "save-all",
    label: "Command history",
    kind: "choice",
    options: ["save-all", "none"],
    help: "Controls history.jsonl. This does not disable other session storage.",
  },
  {
    path: ["history", "max_bytes"],
    fallback: "No limit",
    label: "History size limit (bytes)",
    kind: "integer",
    min: 0,
  },
  { path: ["analytics", "enabled"], fallback: "Client preference", label: "Analytics", kind: "boolean" },
  { path: ["feedback", "enabled"], fallback: true, label: "Feedback submission", kind: "boolean" },
];

export const FILTERS_FIELD: CodexSettingField = {
  path: ["shell_environment_policy", "filters"],
  fallback: "No custom filters",
  label: "Environment filters",
  kind: "filters",
  help: "Patterns ignore case. Includes create an allowlist and exclusions win.",
};

export const SHELL_FIELDS: CodexSettingField[] = [
  { path: ["allow_login_shell"], fallback: true, label: "Allow login shells", kind: "boolean" },
  {
    path: ["shell_environment_policy", "inherit"],
    fallback: "all",
    label: "Inherit environment",
    kind: "choice",
    options: ["all", "core", "none"],
  },
  {
    path: ["shell_environment_policy", "ignore_default_excludes"],
    fallback: true,
    label: "Skip automatic secret filtering",
    kind: "boolean",
    help: "Disable to filter variable names containing KEY, SECRET, or TOKEN.",
  },
  FILTERS_FIELD,
];

export const PROJECT_FIELDS: CodexSettingField[] = [
  {
    path: ["project_doc_max_bytes"],
    fallback: 32768,
    label: "AGENTS.md budget (bytes)",
    kind: "integer",
    min: 0,
  },
  {
    path: ["project_doc_fallback_filenames"],
    fallback: "No fallback files",
    label: "Fallback instruction filenames",
    kind: "list",
  },
  { path: ["project_root_markers"], fallback: ".git", label: "Project-root markers", kind: "list" },
  {
    path: ["skills", "max_context_tokens"],
    fallback: (d) => d.skills,
    label: "Skills catalog budget (tokens)",
    kind: "integer",
    min: 1,
    max: 10000,
    help: "Codex uses 2% of the context window. Explicit limits can be up to 10,000 tokens.",
  },
  { path: ["skills", "bundled", "enabled"], label: "Bundled skills", kind: "boolean", fallback: true },
  {
    path: ["skills", "include_instructions"],
    label: "Include skills instructions",
    kind: "boolean",
    fallback: true,
  },
  {
    path: ["skills", "catalog_layout"],
    label: "Skills catalog layout",
    kind: "choice",
    options: ["legacy", "descriptions", "descriptions_and_names"],
    fallback: "Model or legacy",
    advanced: true,
  },
];

export const MODEL_FIELDS: CodexSettingField[] = [
  {
    path: ["model"],
    fallback: "Account selection",
    label: "Model",
    kind: "text",
    options: (d) => d.models,
    help: "Eligible accounts start with gpt-6.3-astra. You can also enter a custom ID.",
  },
  { path: ["model_provider"], fallback: "openai", label: "Provider", kind: "text" },
  {
    path: ["service_tier"],
    fallback: (d) => d.tier,
    label: "Service tier",
    kind: "text",
    options: TIERS,
    help: tierHelp,
  },
  {
    path: ["model_reasoning_effort"],
    fallback: (d) => d.effort,
    label: "Reasoning effort",
    kind: "text",
    options: (d) => d.efforts,
    help: "Supported effort levels depend on the model and client.",
  },
  {
    path: ["plan_mode_reasoning_effort"],
    fallback: "medium",
    label: "Plan-mode effort",
    kind: "text",
    options: (d) => d.efforts,
  },
  {
    path: ["model_reasoning_summary"],
    fallback: (d) => d.summary,
    label: "Reasoning summary",
    kind: "choice",
    options: ["auto", "concise", "detailed", "none"],
  },
  {
    path: ["model_verbosity"],
    fallback: (d) => d.verbosity,
    label: "Verbosity",
    kind: "choice",
    options: ["low", "medium", "high"],
  },
  {
    path: ["oss_provider"],
    label: "Local provider (--oss)",
    kind: "choice",
    options: ["ollama", "lmstudio"],
    fallback: "Ask at startup",
    advanced: true,
  },
];

export const APPROVAL_FIELDS: CodexSettingField[] = [
  {
    path: ["approval_policy"],
    fallback: "on-request",
    label: "Approval policy",
    kind: "choice",
    options: ["on-request", "never"],
    help: "Untrusted projects can require stricter approval.",
  },
  {
    path: ["approvals_reviewer"],
    fallback: "user (CLI)",
    label: "Approval reviewer",
    kind: "choice",
    options: ["user", "auto_review"],
    help: "The desktop app defaults to auto_review.",
  },
];

export const SANDBOX_FIELDS: CodexSettingField[] = [
  {
    path: ["sandbox_mode"],
    fallback: "Project trust",
    label: "Sandbox mode",
    kind: "choice",
    options: ["read-only", "workspace-write", "danger-full-access"],
    help: "Usually workspace-write for trusted projects and read-only before trust is set.",
  },
];

export const WORKSPACE_FIELDS: CodexSettingField[] = [
  {
    path: ["sandbox_workspace_write", "network_access"],
    fallback: false,
    label: "Network access",
    kind: "boolean",
    help: "Outbound network access in the workspace-write sandbox.",
  },
  {
    path: ["sandbox_workspace_write", "writable_roots"],
    fallback: "No extra roots",
    label: "Writable roots",
    kind: "list",
  },
  {
    path: ["sandbox_workspace_write", "exclude_tmpdir_env_var"],
    label: "Exclude $TMPDIR from writes",
    kind: "boolean",
    fallback: false,
    advanced: true,
  },
  {
    path: ["sandbox_workspace_write", "exclude_slash_tmp"],
    label: "Exclude /tmp from writes",
    kind: "boolean",
    fallback: false,
    advanced: true,
  },
];

export const WEB_FIELD: CodexSettingField = {
  path: ["web_search"],
  fallback: (d) => d.webSearch,
  label: "Web search",
  kind: "choice",
  options: ["disabled", "cached", "indexed", "live"],
  help: "Full access normally uses live search. Providers and workspace policy can restrict it.",
};
export const INSTRUCTIONS_FIELD: CodexSettingField = {
  path: ["developer_instructions"],
  fallback: "No additional instructions",
  label: "Developer instructions",
  kind: "textarea",
  help: "Additional instructions added before AGENTS.md.",
};
export const MEMORY_FIELDS: CodexSettingField[] = [
  { path: ["memories", "generate_memories"], fallback: true, label: "Generate memories", kind: "boolean" },
  { path: ["memories", "use_memories"], fallback: true, label: "Use memories", kind: "boolean" },
  {
    path: ["memories", "disable_on_external_context"],
    fallback: false,
    label: "Exclude external-context threads",
    kind: "boolean",
    help: "Skip memory generation for threads using MCP, web search, or tool search.",
  },
  {
    path: ["memories", "max_unused_days"],
    fallback: 30,
    label: "Maximum unused age (days)",
    kind: "integer",
    min: 0,
    max: 365,
  },
  {
    path: ["memories", "max_rollout_age_days"],
    fallback: 10,
    label: "Maximum thread age (days)",
    kind: "integer",
    min: 0,
    max: 90,
  },
  {
    path: ["memories", "max_raw_memories_for_consolidation"],
    fallback: 256,
    label: "Raw memory limit",
    kind: "integer",
    min: 1,
    max: 4096,
  },
  {
    path: ["memories", "max_rollouts_per_startup"],
    fallback: 2,
    label: "Threads per startup",
    kind: "integer",
    min: 1,
    max: 128,
  },
  {
    path: ["memories", "min_rollout_idle_hours"],
    fallback: 6,
    label: "Minimum thread idle time (hours)",
    kind: "integer",
    min: 1,
    max: 48,
  },
  {
    path: ["memories", "min_rate_limit_remaining_percent"],
    fallback: 25,
    label: "Minimum remaining rate limit (%)",
    kind: "integer",
    min: 0,
    max: 100,
  },
  {
    path: ["memories", "extract_model"],
    fallback: (d) => d.extractModel,
    label: "Memory extraction model",
    kind: "text",
    options: (d) => d.models,
  },
  {
    path: ["memories", "consolidation_model"],
    fallback: (d) => d.consolidationModel,
    label: "Memory consolidation model",
    kind: "text",
    options: (d) => d.models,
  },
  {
    path: ["memories", "version"],
    label: "Memory store",
    kind: "choice",
    options: ["v1", "v2"],
    fallback: (d) => d.memoryVersion,
    help: "With memories enabled, fresh homes use v2. Existing v1 stores or explicitly disabled dual writes keep v1.",
    advanced: true,
  },
  {
    path: ["memories", "dual_write"],
    label: "Write both memory stores",
    kind: "boolean",
    fallback: false,
    help: "Generate both stores while reading v1. Selecting v2 writes only v2.",
    advanced: true,
  },
  {
    path: ["memories", "consolidation_service_tier"],
    label: "Consolidation service tier",
    kind: "text",
    options: TIERS,
    fallback: "default (Standard)",
    advanced: true,
  },
];
export const TERMINAL_FIELDS: CodexSettingField[] = [
  {
    path: ["tui", "status_line"],
    fallback: "model-with-reasoning, current-dir, thread-name",
    label: "Status-line items",
    kind: "list",
    help: "Ordered item IDs. An explicit empty list hides the footer.",
  },
  { path: ["tui", "theme"], fallback: "Auto (light/dark)", label: "Terminal theme", kind: "text" },
  { path: ["tui", "animations"], fallback: true, label: "Animations", kind: "boolean" },
  {
    path: ["tui", "notifications"],
    fallback: "All events",
    label: "Terminal notifications",
    kind: "notifications",
    help: "Enable all notifications or choose event IDs such as agent-turn-complete and approval-requested.",
  },
  {
    path: ["tui", "notification_method"],
    fallback: "auto",
    label: "Notification method",
    kind: "choice",
    options: ["auto", "osc9", "bel"],
  },
  {
    path: ["tui", "notification_condition"],
    fallback: "unfocused",
    label: "Notify when",
    kind: "choice",
    options: ["unfocused", "always"],
  },
  { path: ["tui", "vim_mode_default"], fallback: false, label: "Start in Vim normal mode", kind: "boolean" },
  {
    path: ["tui", "resume_cwd"],
    fallback: "Ask if different",
    label: "Resume directory",
    kind: "choice",
    options: ["current", "session"],
  },
  {
    path: ["tui", "alternate_screen"],
    fallback: "auto",
    label: "Alternate screen",
    kind: "choice",
    options: ["auto", "always", "never"],
  },
  { path: ["tui", "auto_recap"], fallback: true, label: "Automatic recaps", kind: "boolean" },
  { path: ["tui", "show_tooltips"], fallback: true, label: "Welcome tooltips", kind: "boolean" },
  {
    path: ["file_opener"],
    fallback: "vscode",
    label: "Citation file opener",
    kind: "choice",
    options: ["vscode", "vscode-insiders", "windsurf", "cursor", "none"],
  },
  {
    path: ["notify"],
    fallback: "Off",
    label: "Notification command",
    kind: "list",
    help: "Executable followed by one argument per row. Editing this does not run the command.",
  },
  {
    path: ["tui", "terminal_title"],
    label: "Terminal title items",
    kind: "list",
    fallback: "activity, thread-name, project-name",
    help: "Ordered item IDs. An empty list clears the title.",
  },
  {
    path: ["tui", "status_line_use_colors"],
    label: "Status-line colors",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "copy_on_select"],
    label: "Copy on selection",
    kind: "choice",
    options: ["auto", "always", "never"],
    fallback: "auto",
    help: "Automatic behavior depends on the terminal.",
  },
  {
    path: ["tui", "copy_on_select_clear_selection"],
    label: "Clear selection after copy",
    kind: "boolean",
    fallback: false,
    advanced: true,
  },
  {
    path: ["tui", "right_click_paste"],
    label: "Right-click paste",
    kind: "choice",
    options: ["auto", "on", "off"],
    fallback: "auto",
    advanced: true,
  },
  {
    path: ["tui", "max_conversation_width"],
    label: "Conversation width (columns)",
    kind: "integer",
    min: 20,
    max: 65535,
    fallback: "Available width",
    advanced: true,
  },
  { path: ["tui", "raw_output_mode"], label: "Raw output", kind: "boolean", fallback: false, advanced: true },
  {
    path: ["tui", "fullscreen_transcript"],
    label: "Full-screen transcript",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "collapse_turn_details"],
    label: "Collapse completed activity",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "disable_paste_burst"],
    label: "Disable burst-paste detection",
    kind: "boolean",
    fallback: false,
    advanced: true,
  },
  {
    path: ["tui", "show_server_version_notice"],
    label: "Server version notices",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "close_command_center_on_chat_switch"],
    label: "Close Command Center on chat switch",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Requires CLI 0.179.0 or later. Closes the sidebar when switching chats in /agents.",
  },
  {
    path: ["tui", "rendering", "lists"],
    label: "Render Markdown lists",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "rendering", "tables"],
    label: "Render Markdown tables",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "rendering", "math"],
    label: "Render math",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
  {
    path: ["tui", "rendering", "mermaid"],
    label: "Render Mermaid diagrams",
    kind: "boolean",
    fallback: true,
    advanced: true,
  },
];

export const RUNTIME_FIELDS: CodexSettingField[] = [
  {
    path: ["check_for_update_on_startup"],
    label: "Check for updates on startup",
    kind: "boolean",
    fallback: true,
  },
  {
    path: ["mcp_optional_startup_grace_ms"],
    label: "Optional MCP startup wait (ms)",
    kind: "integer",
    min: 0,
    fallback: 1000,
    help: "Zero waits for each server’s individual startup timeout.",
  },
  {
    path: ["thread_unload_delay_secs"],
    label: "Unload idle threads (seconds)",
    kind: "integer",
    min: 0,
    fallback: 60,
    help: "Releases MCP connections after the last viewer leaves. Zero unloads immediately.",
  },
  {
    path: ["background_terminal_max_timeout"],
    label: "Background terminal timeout (ms)",
    kind: "integer",
    min: 0,
    fallback: 300000,
    help: "Maximum wait when polling a running command without input. Codex uses at least 5,000 ms.",
  },
];

export const WEB_FIELDS: CodexSettingField[] = [
  WEB_FIELD,
  {
    path: ["tools", "web_search", "allowed_domains"],
    label: "Allowed search domains",
    kind: "list",
    fallback: "No domain restriction",
    advanced: true,
    help: "Applies to hosted web search, separate from shell network access.",
  },
  {
    path: ["tools", "web_search", "context_size"],
    label: "Search context size",
    kind: "choice",
    options: ["low", "medium", "high"],
    fallback: "Provider choice",
    advanced: true,
  },
];

// Only suggest supported user-facing flags. Preserve existing custom flags,
// including dotted names, without treating structured feature tables as booleans.
function flag(name: string, label: string, fallback: boolean, help?: string): CodexSettingField {
  return { path: ["features", name], label, kind: "boolean", fallback, help };
}

export const FEATURE_FIELDS = [
  flag("apps", "App integrations", true),
  flag("goals", "Persisted goals", true, "Save goals and continue automatically."),
  flag("hooks", "Lifecycle hooks", true),
  flag("fast_mode", "Fast mode controls", true, "Requires a supported model and account."),
  flag("ultrafast_mode", "Ultrafast mode controls", true, "Requires a supported model and account."),
  flag(
    "multi_agent_v2",
    "Force v2 agent tools",
    false,
    "Models can choose v2 automatically. Enabling this takes precedence over Subagent tools.",
  ),
  flag("remote_plugin", "Remote plugin catalog", true),
  flag("shell_snapshot", "Shell snapshots", true, "Speed up repeated commands."),
  flag("shell_tool", "Command execution tools", true),
  flag("view_image", "Local image viewer", true),
  flag("enable_request_compression", "Request compression", true, "Compress supported streaming requests."),
  flag(
    "skill_mcp_dependency_install",
    "Skill MCP dependency installation",
    true,
    "Allow prompts to install missing MCP dependencies.",
  ),
  flag(
    "mcp_lazy_stdio_startup",
    "Lazy MCP startup",
    true,
    "Start eligible stdio servers on first use when the tool list is cached.",
  ),
  flag(
    "memories",
    "Memory feature",
    false,
    "Stable. Controls whether memory generation and retrieval are available.",
  ),
  flag("prevent_idle_sleep", "Prevent sleep during turns", false, "Experimental."),
  flag(
    "network_proxy",
    "Sandbox command network proxy",
    false,
    "Experimental. Applies to sandboxed commands. Edit table policies in TOML.",
  ),
  flag("prefer_mxc", "Prefer Windows MXC", false, "Windows only. Desktop rollout defaults can differ."),
];

export const ALL_FIELDS = [
  ...MODEL_FIELDS,
  ...CONTEXT_FIELDS,
  ...AGENT_FIELDS,
  ...HISTORY_FIELDS,
  ...SHELL_FIELDS,
  ...PROJECT_FIELDS,
  ...APPROVAL_FIELDS,
  ...SANDBOX_FIELDS,
  ...WORKSPACE_FIELDS,
  ...WEB_FIELDS,
  ...RUNTIME_FIELDS,
  INSTRUCTIONS_FIELD,
  ...MEMORY_FIELDS,
  ...TERMINAL_FIELDS,
  ...FEATURE_FIELDS,
];

export function featureFields(values: JsonMap, draft: JsonMap, unsupported: string[][]): CodexSettingField[] {
  const names = new Set(FEATURE_FIELDS.map((field) => field.path[1]));
  const extra = new Set([
    ...Object.keys(isJsonMap(values.features) ? values.features : {}),
    ...Object.keys(isJsonMap(draft.features) ? draft.features : {}),
    ...unsupported.filter((path) => path.length === 2 && path[0] === "features").map((path) => path[1]!),
  ]);
  return [
    ...FEATURE_FIELDS,
    ...[...extra]
      .filter((name) => !names.has(name))
      .sort()
      .map(
        (name): CodexSettingField => ({
          path: ["features", name],
          label: name,
          kind: "boolean",
          fallback: name === "multi_agent" ? true : "Version dependent",
          ...(name === "unified_exec" || name === "personality"
            ? {
                readOnly: true,
                help: "Compatibility setting. Codex ignores user overrides; use TOML to remove it.",
              }
            : {
                help:
                  name === "multi_agent"
                    ? "Deprecated. Use Subagent tools under Agents."
                    : name.startsWith("web_search") || name === "codex_hooks"
                      ? "Deprecated alias. Prefer the current setting."
                      : "Existing custom flag. Its default and availability depend on your Codex version.",
              }),
        }),
      ),
  ];
}

export interface EnvironmentFilter {
  pattern: string;
  policy: string;
}

export function environmentFilters(value: JsonValue | undefined): EnvironmentFilter[] {
  if (isJsonMap(value))
    return Object.entries(value).map(([pattern, policy]) => ({ pattern, policy: String(policy) }));
  if (Array.isArray(value))
    return value
      .filter(isJsonMap)
      .map((row) => ({ pattern: String(row.pattern ?? ""), policy: String(row.policy ?? "") }));
  return [];
}

export function settingError(field: CodexSettingField, value: JsonValue | undefined): string | undefined {
  if (value === undefined) return;
  if (field.kind === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) return "Enter a whole number.";
    if (value < (field.min ?? 0) || value > (field.max ?? Number.MAX_SAFE_INTEGER)) {
      return field.max === undefined
        ? `Enter ${field.min ?? 0} or more.`
        : `Enter a value from ${field.min ?? 0} to ${field.max}.`;
    }
  }
  if (
    (field.kind === "list" || field.kind === "notifications") &&
    Array.isArray(value) &&
    value.some((item) => typeof item !== "string" || !item.trim())
  ) {
    return "Fill in or remove empty rows before saving.";
  }
  if (field.kind === "filters") {
    const rows = environmentFilters(value);
    if (rows.some((row) => !row.pattern.trim() || !["include", "exclude"].includes(row.policy)))
      return "Enter a pattern and choose include or exclude for every filter.";
    if (new Set(rows.map((row) => row.pattern.toLowerCase())).size !== rows.length)
      return "Filter patterns must be unique (case-insensitive).";
  }
}

export function settingsValid(before: JsonMap, values: JsonMap): boolean {
  return ALL_FIELDS.every((field) => {
    const value = settingValue(values, field.path);
    return (
      JSON.stringify(value) === JSON.stringify(settingValue(before, field.path)) ||
      !settingError(field, value)
    );
  });
}

export function isJsonMap(value: JsonValue | undefined): value is JsonMap {
  return value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value);
}

export function settingValue(values: JsonMap, path: string[]): JsonValue | undefined {
  let value: JsonValue | undefined = values;
  for (const key of path) {
    value = isJsonMap(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return value;
}

export function setSetting(values: JsonMap, path: string[], value: JsonValue): JsonMap {
  const [key, ...rest] = path;
  if (key === undefined) return values;
  if (rest.length > 0) {
    const current = Object.hasOwn(values, key) ? values[key] : undefined;
    return { ...values, [key]: setSetting(isJsonMap(current) ? current : {}, rest, value) };
  }
  const next = { ...values };
  if (value === null) delete next[key];
  else Object.defineProperty(next, key, { value, enumerable: true, configurable: true, writable: true });
  return next;
}

/** Only changed fields are patched; filter maps are atomic so even an empty table can be reset. */
export function codexSettingChanges(before: JsonMap, after: JsonMap): CodexSettingChange[] {
  const changes: CodexSettingChange[] = [];
  const visit = (old: JsonMap, next: JsonMap, parent: string[]) => {
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const previous = Object.hasOwn(old, key) ? old[key] : undefined;
      const value = Object.hasOwn(next, key) ? next[key] : undefined;
      const path = [...parent, key];
      if (JSON.stringify(path) === JSON.stringify(FILTERS_FIELD.path)) {
        const record = (v: JsonValue | undefined) =>
          v === undefined
            ? undefined
            : Object.fromEntries(environmentFilters(v).map((row) => [row.pattern, row.policy]));
        const oldRecord = record(previous);
        const nextRecord = record(value);
        const sorted = (v: Record<string, string> | undefined) =>
          v === undefined ? undefined : Object.entries(v).sort(([a], [b]) => a.localeCompare(b));
        if (JSON.stringify(sorted(oldRecord)) !== JSON.stringify(sorted(nextRecord)))
          changes.push({ path, value: nextRecord ?? null });
      } else if (isJsonMap(previous) || isJsonMap(value)) {
        visit(isJsonMap(previous) ? previous : {}, isJsonMap(value) ? value : {}, path);
      } else if (JSON.stringify(previous) !== JSON.stringify(value)) {
        changes.push({ path, value: value ?? null });
      }
    }
  };
  visit(before, after, []);
  return changes;
}
