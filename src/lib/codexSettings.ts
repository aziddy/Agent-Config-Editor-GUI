import type { CodexDefaults, DefaultValue } from "./codexDefaults";
import type { CodexSettingChange, JsonMap, JsonValue } from "./types";

export interface CodexSettingField {
  path: string[];
  label: string;
  kind: "text" | "choice" | "boolean" | "list" | "textarea" | "integer" | "filters" | "notifications";
  fallback: DefaultValue | ((context: CodexDefaults) => DefaultValue);
  options?: string[] | ((context: CodexDefaults) => string[]);
  advanced?: boolean;
  /** Short explanation below the control and longer Markdown for the help popover. */
  help: string;
  details: string;
  /** Context-specific information, such as a legacy key blocking edits. */
  note?: string;
  min?: number;
  max?: number;
  readOnly?: boolean;
}

const TIERS = ["default", "priority", "flex", "ultrafast", "fast"];

// Explanations follow the CLI snapshot in codexDefaults.ts. For version-sensitive
// behavior, check the tagged implementation alongside the configuration guide.
// https://learn.chatgpt.com/docs/config-file/config-reference
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/config.schema.json

export const CONTEXT_FIELDS: CodexSettingField[] = [
  {
    path: ["review_model"],
    fallback: (d) => d.modelId ?? "Session model",
    label: "Review model",
    kind: "text",
    options: (d) => d.models,
    help: "Choose the model that checks code with /review.",
    details:
      "Use a different model for a second opinion on changes while keeping your usual model for coding. Leave this unset to have `/review` follow the current session model. The provider must offer the selected model.",
  },
  {
    path: ["model_context_window"],
    fallback: (d) => d.window,
    label: "Context window (tokens)",
    kind: "integer",
    min: 1,
    help: "Set how much the model can consider at once.",
    details:
      "The window is shared by instructions, conversation, tool results and the model’s response. A smaller window can cause earlier summarization. Raising it only helps up to the model’s supported maximum.",
  },
  {
    path: ["model_auto_compact_token_limit"],
    fallback: (d) => d.compaction,
    label: "Auto-compaction threshold (tokens)",
    kind: "integer",
    min: 1,
    help: "Summarize older messages once the conversation fills up.",
    details:
      "Compaction replaces earlier context with a shorter summary so work can continue. Lower the threshold to leave more room for new output, at the cost of losing some detail sooner. Codex normally uses 90% of the context window or a lower model limit. The message you’re sending counts too, so a long one can trigger a summary before Codex starts on it.",
  },
  {
    path: ["model_auto_compact_token_limit_scope"],
    fallback: "total",
    label: "Compaction token scope",
    kind: "choice",
    options: ["total", "body_after_prefix"],
    help: "Choose what counts toward the compaction threshold.",
    details:
      "`total` counts everything currently in context. `body_after_prefix` counts new material after the part carried over from the last compaction. For example, a large carried summary counts toward the limit only with `total`.",
  },
  {
    path: ["tool_output_token_limit"],
    fallback: (d) => d.output,
    label: "Tool-output budget (tokens)",
    kind: "integer",
    min: 0,
    help: "Limit how much of each tool result the model keeps.",
    details:
      "Large results, such as build logs, can crowd out earlier messages. Codex can truncate each result to fit this budget. Raise it to keep more detail or lower it to save context. The command itself can still produce the full output.",
  },
  {
    path: ["model_post_turn_compact_threshold_percent"],
    label: "Post-turn compaction (%)",
    kind: "integer",
    min: 0,
    max: 100,
    fallback: "Off (0)",
    help: "Free up context after Codex finishes a reply.",
    details:
      "At `80`, Codex summarizes history after a final reply if at least 80% of usable context is full. Set `0` to turn off this extra check. The usual automatic compaction threshold still applies during work.",
  },
  {
    path: ["compact_prompt"],
    label: "Compaction prompt",
    kind: "textarea",
    fallback: "Built-in prompt",
    advanced: true,
    help: "Customize what a conversation summary preserves.",
    details:
      "This replaces the built-in instructions for summarizing history when Codex performs local compaction. For example, ask it to preserve file paths, decisions and unfinished tests. A provider that summarizes history remotely may handle this differently.",
  },
];

export const AGENT_FIELDS: CodexSettingField[] = [
  {
    path: ["agents", "enabled"],
    fallback: true,
    label: "Subagent tools",
    kind: "boolean",
    help: "Let Codex delegate parts of a task to other agents.",
    details:
      "Subagents can investigate separate questions or work on independent changes while the main agent coordinates. Each can use additional tokens. Enabling **Force v2 agent tools** takes precedence over this switch.",
  },
  {
    path: ["agents", "max_concurrent_threads_per_session"],
    fallback: (d) => d.subagents,
    label: "Concurrent subagents",
    kind: "integer",
    min: 1,
    help: "Cap how many subagents can be open at once.",
    details:
      "A limit of `3` allows three open subagent threads in addition to the main conversation. An idle thread still occupies a slot until it closes. Lower this to limit parallel work and the resources it can use.",
  },
  {
    path: ["agents", "default_subagent_model"],
    fallback: (d) => d.modelId ?? "Parent model",
    label: "Default subagent model",
    kind: "text",
    options: (d) => d.models,
    help: "Choose the model for delegated tasks.",
    details:
      "Leave this unset to let subagents inherit the parent model. For example, choose a lighter model for routine lookups while keeping a stronger one in the main chat. A role or an explicit request can select a different model.",
  },
  {
    path: ["agents", "default_subagent_reasoning_effort"],
    fallback: (d) => d.subagentEffort,
    label: "Default subagent effort",
    kind: "text",
    options: (d) => d.subagentEfforts,
    help: "Set how much reasoning delegated tasks receive.",
    details:
      "Lower effort can speed up simple lookups. Higher effort can help with complex reviews but can use more tokens. The subagent model must support the level, and a role or explicit request can override it.",
  },
  {
    path: ["agents", "interrupt_message"],
    fallback: true,
    label: "Record interruptions",
    kind: "boolean",
    help: "Tell the model when you stop a reply early.",
    details:
      "Codex records a note in the conversation when you interrupt a turn. The next time the model responds, it can see that work stopped partway through. Turning this off omits the note. You can still interrupt a turn.",
  },
  {
    path: ["goals", "max_goal_token_budget"],
    label: "Goal budget (tokens)",
    kind: "integer",
    min: 1,
    fallback: "No configured limit",
    help: "Limit token use for goals that continue across turns.",
    details:
      "A new goal starts with this budget unless a smaller one is requested. For example, `100000` sets the default and largest allowed goal budget to 100,000 tokens. Ordinary replies still use the model’s own limits.",
  },
  {
    path: ["agents", "max_depth"],
    label: "Subagent nesting depth",
    kind: "integer",
    min: 0,
    max: 2147483647,
    fallback: 1,
    advanced: true,
    help: "Limit how many levels of agents can delegate further.",
    details:
      "In the older v1 agent system, the main agent is at depth `0`. A limit of `1` lets it create subagents but prevents those subagents from creating their own. The v2 system ignores this setting.",
  },
];

export const HISTORY_FIELDS: CodexSettingField[] = [
  {
    path: ["history", "persistence"],
    fallback: "save-all",
    label: "Command history",
    kind: "choice",
    options: ["save-all", "none"],
    help: "Save prompts so you can recall them in the CLI.",
    details:
      "`save-all` adds submitted prompts to `history.jsonl` under your Codex home. Choose `none` to stop adding entries. This leaves existing history in place, and Codex can still store sessions for resuming later.",
  },
  {
    path: ["history", "max_bytes"],
    fallback: "No limit",
    label: "History size limit (bytes)",
    kind: "integer",
    min: 0,
    help: "Trim older prompts when the history file grows too large.",
    details:
      "For a 1 MiB limit, enter `1048576`. When a new entry pushes `history.jsonl` over the limit, Codex removes the oldest entries and keeps the newest. Zero leaves the file uncapped. To stop recording prompts, change **Command history**.",
  },
  {
    path: ["analytics", "enabled"],
    fallback: "Client preference",
    label: "Analytics",
    kind: "boolean",
    help: "Choose whether Codex sends usage analytics to OpenAI.",
    details:
      "Disabling this turns off OpenAI product analytics across Codex clients on this machine. Each client chooses its own default when you leave it unset. Separately configured telemetry exporters and feedback have their own controls.",
  },
  {
    path: ["feedback", "enabled"],
    fallback: true,
    label: "Feedback submission",
    kind: "boolean",
    help: "Allow people to send feedback from Codex.",
    details:
      "When enabled, you can use `/feedback` to report a problem or share feedback. Turning it off disables feedback submission in Codex clients. Usage analytics are controlled separately.",
  },
];

export const FILTERS_FIELD: CodexSettingField = {
  path: ["shell_environment_policy", "filters"],
  fallback: "No custom filters",
  label: "Environment filters",
  kind: "filters",
  help: "Choose which variable names commands receive.",
  details:
    "Patterns ignore case. `*` matches any number of characters and `?` matches one. For example, exclude `AWS_*` to drop those variables. Adding any include rule keeps only matching names. An include cannot bring back an excluded value. Explicit values in `set` can add it again before includes run.",
};

export const SHELL_FIELDS: CodexSettingField[] = [
  {
    path: ["allow_login_shell"],
    fallback: true,
    label: "Allow login shells",
    kind: "boolean",
    help: "Let commands load your login shell’s startup files.",
    details:
      "A login shell can set up paths and tools from files such as `.zprofile`. When enabled, commands use a login shell unless they request otherwise. Disable this to skip login setup and reject requests that explicitly require it.",
  },
  {
    path: ["shell_environment_policy", "inherit"],
    fallback: "all",
    label: "Inherit environment",
    kind: "choice",
    options: ["all", "core", "none"],
    help: "Choose the starting environment for shell commands.",
    details:
      "`all` starts with every variable from the parent process. `core` keeps platform essentials such as `PATH` and `HOME` on macOS and Linux. `none` starts empty, which can make tools harder to find. Codex then applies filters and explicit values.",
  },
  {
    path: ["shell_environment_policy", "ignore_default_excludes"],
    fallback: true,
    label: "Skip automatic secret filtering",
    kind: "boolean",
    help: "Pass through names like API_KEY unless you filter them.",
    details:
      "When enabled, Codex skips its automatic name check. Disable this to remove inherited variables whose names contain `KEY`, `SECRET` or `TOKEN` before custom filters run. This check cannot detect secrets stored under other names.",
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
    help: "Limit how much project guidance Codex reads at startup.",
    details:
      "Codex shares this byte budget across project instruction files, reading from the project root toward your working folder. A large file near the root can leave little room for deeper instructions. Zero skips project instruction files.",
  },
  {
    path: ["project_doc_fallback_filenames"],
    fallback: "No fallback files",
    label: "Fallback instruction filenames",
    kind: "list",
    help: "Try other instruction files when AGENTS.md is missing.",
    details:
      "Enter one filename per row, in priority order. In each directory Codex checks `AGENTS.override.md`, then `AGENTS.md`, then your names, such as `TEAM_GUIDE.md`. It uses at most one instruction file per directory.",
  },
  {
    path: ["project_root_markers"],
    fallback: ".git",
    label: "Project-root markers",
    kind: "list",
    help: "Tell Codex where to stop looking up the folder tree.",
    details:
      "Codex looks for a parent folder containing a marker such as `.git` or `.hg`. This sets the boundary for project configuration and instructions. An empty list treats the current folder as the root. Reset restores the usual `.git` search.",
  },
  {
    path: ["skills", "max_context_tokens"],
    fallback: (d) => d.skills,
    label: "Skills catalog budget (tokens)",
    kind: "integer",
    min: 1,
    max: 10000,
    help: "Limit how much space the list of skills takes up.",
    details:
      "The catalog helps the model discover available skills before opening their instructions. A smaller budget can shorten descriptions or leave skills out of the list. Codex normally uses 2% of the context window. An explicit limit can be at most 10,000 tokens.",
  },
  {
    path: ["skills", "bundled", "enabled"],
    label: "Bundled skills",
    kind: "boolean",
    fallback: true,
    help: "Make the skills shipped with Codex available.",
    details:
      "Turn this off to leave the built-in skills out of discovery. Skills installed in your personal or project folders have separate controls. You can disable individual skills on the Skills screen.",
  },
  {
    path: ["skills", "include_instructions"],
    label: "Include skills instructions",
    kind: "boolean",
    fallback: true,
    help: "Give the model automatic guidance on using skills.",
    details:
      "Codex adds a block to the model’s instructions explaining how to find and use skills. Omit it to reduce repeated guidance in the prompt. The skill files stay installed.",
  },
  {
    path: ["skills", "catalog_layout"],
    label: "Skills catalog layout",
    kind: "choice",
    options: ["legacy", "descriptions", "descriptions_and_names"],
    fallback: "Model or legacy",
    advanced: true,
    help: "Choose how the model sees available skills.",
    details:
      "`legacy` lists skills individually. `descriptions` groups related skills by plugin and shows descriptions. `descriptions_and_names` also lists skill names within those groups when space allows. Leave this unset to follow the model’s preference.",
  },
];

export const MODEL_FIELDS: CodexSettingField[] = [
  {
    path: ["model"],
    fallback: "Account selection",
    label: "Model",
    kind: "text",
    options: (d) => d.models,
    help: "Choose the model Codex starts new sessions with.",
    details:
      "Pick a suggestion or type an ID supported by your provider. The choice affects available reasoning levels, context size and other defaults. Reset to let your account or provider select a model.",
  },
  {
    path: ["model_provider"],
    fallback: "openai",
    label: "Provider",
    kind: "text",
    help: "Choose the service that receives model requests.",
    details:
      "Use `openai` for OpenAI, a configured local service such as `ollama`, or the name of a custom provider in `[model_providers]`. The provider determines where Codex sends prompts and which model IDs and credentials work.",
  },
  {
    path: ["service_tier"],
    fallback: (d) => d.tier,
    label: "Service tier",
    kind: "text",
    options: TIERS,
    help: "Balance response speed against cost or usage limits.",
    details:
      "`default` requests Standard speed. `priority` and its alias `fast` request Fast. `ultrafast` requests the fastest tier on eligible models. Faster tiers can spend more of your allowance.\n\nWhere available, `flex` trades slower responses and occasional delays for lower API cost. Your account and model determine which tiers work.",
  },
  {
    path: ["model_reasoning_effort"],
    fallback: (d) => d.effort,
    label: "Reasoning effort",
    kind: "text",
    options: (d) => d.efforts,
    help: "Choose how much work the model puts into a task.",
    details:
      "Try `low` for quick edits or `high` and above for harder debugging. More effort can take longer and use more tokens. Available levels depend on the model. Where offered, `persistent` lets Codex keep iterating on a goal without waiting for another prompt.",
  },
  {
    path: ["plan_mode_reasoning_effort"],
    fallback: "medium",
    label: "Plan-mode effort",
    kind: "text",
    options: (d) => d.efforts,
    help: "Set a separate reasoning level for Plan mode.",
    details:
      "For example, use `high` to explore tradeoffs when planning a large change while keeping everyday coding at `medium`. Plan mode has its own preset when you leave this unset. Choose a level the selected model supports.",
  },
  {
    path: ["model_reasoning_summary"],
    fallback: (d) => d.summary,
    label: "Reasoning summary",
    kind: "choice",
    options: ["auto", "concise", "detailed", "none"],
    help: "Choose how much of the model’s approach to summarize.",
    details:
      "On supported models, `auto` lets the model choose, `concise` asks for a short overview and `detailed` asks for more explanation. `none` skips the summary. The model can still reason about the task with summaries off.",
  },
  {
    path: ["model_verbosity"],
    fallback: (d) => d.verbosity,
    label: "Verbosity",
    kind: "choice",
    options: ["low", "medium", "high"],
    help: "Choose how detailed the final answer should be.",
    details:
      "Use `low` for brief results, `medium` for a balance or `high` for fuller explanations. This guides the length of replies on supported models. Use **Reasoning effort** to change how much work the model puts into the task.",
  },
  {
    path: ["oss_provider"],
    label: "Local provider (--oss)",
    kind: "choice",
    options: ["ollama", "lmstudio"],
    fallback: "Ask at startup",
    advanced: true,
    help: "Choose the local server for codex --oss.",
    details:
      "Use `ollama` or `lmstudio` to skip the provider prompt when launching with `--oss`. Start the matching server and make sure it has the model you want. Normal sessions use the regular **Provider** setting.",
  },
];

export const APPROVAL_FIELDS: CodexSettingField[] = [
  {
    path: ["approval_policy"],
    fallback: "on-request",
    label: "Approval policy",
    kind: "choice",
    options: ["on-request", "never"],
    help: "Decide when Codex can ask for extra permission.",
    details:
      "`on-request` lets Codex ask for approval when an action needs it. `never` prevents those prompts, so a command that needs extra permission may fail. Your sandbox still sets the access limits, and an untrusted project can require stricter review.",
  },
  {
    path: ["approvals_reviewer"],
    fallback: (d) => d.reviewer,
    label: "Approval reviewer",
    kind: "choice",
    options: ["user", "auto_review"],
    help: "Choose who reviews requests for extra permission.",
    details:
      "`user` sends eligible requests to you. `auto_review` lets an automated reviewer decide whether to allow them. When this isn’t set, the CLI uses `auto_review` if you’re on OpenAI’s own service, the sandbox is `workspace-write` and the approval policy isn’t `never`. Otherwise it asks you. The desktop app normally uses automatic review. This choice leaves the sandbox and other safety checks in place.",
  },
];

export const SANDBOX_FIELDS: CodexSettingField[] = [
  {
    path: ["sandbox_mode"],
    fallback: "Project trust",
    label: "Sandbox mode",
    kind: "choice",
    options: ["read-only", "workspace-write", "danger-full-access"],
    help: "Set the file and network limits for commands.",
    details:
      "- `read-only` allows inspection and blocks writes.\n- `workspace-write` allows edits in the project and permitted folders. Network access has a separate switch.\n- `danger-full-access` removes sandbox limits on files and networking. Commands can affect files outside your project.\n\nProject trust can change the default.",
  },
];

export const WORKSPACE_FIELDS: CodexSettingField[] = [
  {
    path: ["sandbox_workspace_write", "network_access"],
    fallback: false,
    label: "Network access",
    kind: "boolean",
    help: "Let sandboxed commands connect to the internet.",
    details:
      "In `workspace-write`, enabling this lets commands such as package installers reach external servers. Commands may also send local data out. Managed network rules can restrict destinations. The hosted web search tool has its own setting.",
  },
  {
    path: ["sandbox_workspace_write", "writable_roots"],
    fallback: "No extra roots",
    label: "Writable roots",
    kind: "list",
    help: "Let commands edit additional folders outside the project.",
    details:
      "Add one absolute folder path per row, such as a shared build cache. In `workspace-write`, commands can modify files under these folders as well as the normal workspace. Keep the list narrow to protect unrelated files.",
  },
  {
    path: ["sandbox_workspace_write", "exclude_tmpdir_env_var"],
    label: "Exclude $TMPDIR from writes",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Remove automatic write access to your temp folder.",
    details:
      "In `workspace-write`, Codex normally allows writes to the directory named by `$TMPDIR`. Enabling this removes that automatic permission. Some build tools need temporary files. Access to `/tmp` and explicitly writable folders is configured separately.",
  },
  {
    path: ["sandbox_workspace_write", "exclude_slash_tmp"],
    label: "Exclude /tmp from writes",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Remove automatic write access to /tmp.",
    details:
      "Enable this to leave `/tmp` out of the default writable folders in `workspace-write`. A program that writes there may fail. Check the separate `$TMPDIR` setting and any extra writable roots if they point to the same place.",
  },
];

export const WEB_FIELD: CodexSettingField = {
  path: ["web_search"],
  fallback: (d) => d.webSearch,
  label: "Web search",
  kind: "choice",
  options: ["disabled", "cached", "indexed", "live"],
  help: "Choose how Codex can look up information online.",
  details:
    "- `disabled` removes the search tool.\n- `cached` uses previously indexed results without fetching live pages.\n- `indexed` permits external access only through the search index.\n- `live` allows fresh results from the web.\n\nFull access normally uses live search. Your provider or workspace may limit these options.",
};
export const INSTRUCTIONS_FIELD: CodexSettingField = {
  path: ["developer_instructions"],
  fallback: "No additional instructions",
  label: "Developer instructions",
  kind: "textarea",
  help: "Give Codex standing guidance across projects.",
  details:
    "Codex adds this text as a developer message before the instructions from `AGENTS.md`. For example, ask it to report the tests it ran after each change. Put project-specific conventions in that project’s `AGENTS.md` so they apply only there.",
};
// https://learn.chatgpt.com/docs/customization/memories
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/state/src/runtime/memories.rs
export const MEMORY_FIELDS: CodexSettingField[] = [
  {
    path: ["memories", "generate_memories"],
    fallback: true,
    label: "Generate memories",
    kind: "boolean",
    help: "Allow new chats to contribute to future memories.",
    details:
      "When the memory feature is on, Codex can summarize eligible chats in the background after they sit idle. Turn this off to keep new chats out of that process while still using existing memories. Use `/memories` to choose for one chat.",
  },
  {
    path: ["memories", "use_memories"],
    fallback: true,
    label: "Use memories",
    kind: "boolean",
    help: "Let Codex draw on earlier work in new chats.",
    details:
      "Codex can use saved local memories to recall details such as your preferred test commands. Turning this off leaves saved memories in place. New chats can still contribute memories if **Generate memories** is on.",
  },
  {
    path: ["memories", "disable_on_external_context"],
    fallback: false,
    label: "Exclude external-context threads",
    kind: "boolean",
    help: "Skip chats that used external tools or web search.",
    details:
      "When enabled, a chat that uses MCP tools, web search or tool search becomes ineligible for memory generation. This reduces the chance of saving third-party content for future use. Those tools stay available for the current task.",
  },
  {
    path: ["memories", "max_unused_days"],
    fallback: 30,
    label: "Maximum unused age (days)",
    kind: "integer",
    min: 0,
    max: 365,
    help: "Drop stale memories from the next combined summary.",
    details:
      "Codex considers how recently a memory was used. If it has never been used, Codex checks when its source chat last changed. Older entries fall out of consideration and may be pruned. This limit does not delete the original chat.",
  },
  {
    path: ["memories", "max_rollout_age_days"],
    fallback: 10,
    label: "Maximum thread age (days)",
    kind: "integer",
    min: 0,
    max: 90,
    help: "Limit how far back Codex looks for chats to summarize.",
    details:
      "The clock starts at the chat’s last activity. With `10`, a chat last updated two weeks ago is too old, even if it was never summarized. A chat must also meet the minimum idle time. Zero leaves no time for a chat to qualify.",
  },
  {
    path: ["memories", "max_raw_memories_for_consolidation"],
    fallback: 256,
    label: "Raw memory limit",
    kind: "integer",
    min: 1,
    max: 4096,
    help: "Limit how many chat summaries Codex combines.",
    details:
      "Codex first extracts notes from individual chats, then combines selected notes into longer-lived memories. It favors frequently used and recent notes. A larger limit gives it more material to review and can use more tokens.",
  },
  {
    path: ["memories", "max_rollouts_per_startup"],
    fallback: 2,
    label: "Threads per startup",
    kind: "integer",
    min: 1,
    max: 128,
    help: "Cap the number of chats processed at each startup.",
    details:
      "When a session starts, Codex can process a batch of eligible past chats in the background. A small batch limits work per startup. A larger batch can catch up faster if you have many unsummarized chats.",
  },
  {
    path: ["memories", "min_rollout_idle_hours"],
    fallback: 6,
    label: "Minimum thread idle time (hours)",
    kind: "integer",
    min: 1,
    max: 48,
    help: "Wait for a pause in a chat before summarizing it.",
    details:
      "With `6`, Codex can consider a chat after six hours without activity. A new message starts the wait again. The chat still has to qualify when background processing runs, so the wait is a minimum.",
  },
  {
    path: ["memories", "min_rate_limit_remaining_percent"],
    fallback: 25,
    label: "Minimum remaining rate limit (%)",
    kind: "integer",
    min: 0,
    max: 100,
    help: "Skip memory work when your usage allowance runs low.",
    details:
      "At `25`, Codex skips the background pass if a reported usage window has less than 25% remaining. A higher threshold leaves more room for interactive work. This check happens before the pass and cannot reserve a fixed amount of quota.",
  },
  {
    path: ["memories", "extract_model"],
    fallback: (d) => d.extractModel,
    label: "Memory extraction model",
    kind: "text",
    options: (d) => d.models,
    help: "Choose the model that summarizes each eligible chat.",
    details:
      "This model reads one chat at a time and extracts useful details and a short summary. A lighter model can reduce the cost of processing many chats. The separate consolidation model combines those notes later. Open **Memory Runs** in the sidebar to inspect the latest extraction and any saved notes for each chat.",
  },
  {
    path: ["memories", "consolidation_model"],
    fallback: (d) => d.consolidationModel,
    label: "Memory consolidation model",
    kind: "text",
    options: (d) => d.models,
    help: "Choose the model that combines notes across chats.",
    details:
      "Codex uses this model to turn selected chat summaries into reusable memories. For example, it can combine several notes about the same project into one set of instructions. This choice applies separately from the model handling your live chat. Open **Memory Runs** in the sidebar to see the latest consolidation and the chats it selected.",
  },
  {
    path: ["memories", "version"],
    label: "Memory store",
    kind: "choice",
    options: ["v1", "v2"],
    fallback: (d) => d.memoryVersion,
    advanced: true,
    help: "Choose which local memory folder Codex reads.",
    details:
      "`v1` uses `memories/` under your Codex home. `v2` uses `memories_v2/`. With memories on, a fresh CLI setup normally uses v2. An existing v1 folder or explicitly disabling dual writes keeps the default at v1. Switching versions can change which memories are available.",
  },
  {
    path: ["memories", "dual_write"],
    label: "Write both memory stores",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Update both memory folders while still reading v1.",
    details:
      "Use this during a transition to v2. With v1 selected, enabling it generates memories in both stores while chats continue to read v1. Once you select v2, only v2 receives new writes. Explicitly disabling this on a fresh setup also changes the default store to v1.",
  },
  {
    path: ["memories", "consolidation_service_tier"],
    label: "Consolidation service tier",
    kind: "text",
    options: TIERS,
    fallback: "default (Standard)",
    advanced: true,
    help: "Set the processing speed for combining memories.",
    details:
      "`default` uses Standard, even if your chats use Fast. `priority` or `fast` requests Fast, and `ultrafast` can use more allowance for greater speed. Where supported, `flex` trades speed for lower API cost. This applies only when combining memories.",
  },
];
export const TERMINAL_FIELDS: CodexSettingField[] = [
  {
    path: ["tui", "status_line"],
    fallback: "model-with-reasoning, current-dir, thread-name",
    label: "Status-line items",
    kind: "list",
    help: "Choose which details appear below the prompt.",
    details:
      "Add one item ID per row in display order, such as `model-with-reasoning`, `git-branch` or `context-remaining`. Use `/statusline` in the CLI to browse items. An empty list hides the status line. Reset restores the built-in items.",
  },
  {
    path: ["tui", "theme"],
    fallback: "Auto (light/dark)",
    label: "Terminal theme",
    kind: "text",
    help: "Set the colors used to highlight code in the terminal.",
    details:
      "Use `/theme` in the CLI to preview themes. Enter a name such as `catppuccin-mocha` or install a custom `.tmTheme` file under `$CODEX_HOME/themes`. Reset to let Codex choose based on your terminal’s light or dark background.",
  },
  {
    path: ["tui", "animations"],
    fallback: true,
    label: "Animations",
    kind: "boolean",
    help: "Show spinners, shimmer and welcome animations.",
    details:
      "Turn this off for a quieter terminal or if motion is distracting. Codex can still display status updates and format tables, lists, math and diagrams.",
  },
  {
    path: ["tui", "notifications"],
    fallback: "All events",
    label: "Terminal notifications",
    kind: "notifications",
    help: "Choose which events trigger terminal alerts.",
    details:
      "Enable all events, turn alerts off, or choose **Selected events** and enter one ID per row. Use `agent-turn-complete` for a finished reply and `approval-requested` when Codex needs a decision. **Notify when** controls whether focus suppresses alerts.",
  },
  {
    path: ["tui", "notification_method"],
    fallback: "auto",
    label: "Notification method",
    kind: "choice",
    options: ["auto", "osc9", "bel"],
    help: "Choose how your terminal signals an alert.",
    details:
      "`auto` selects a method your terminal is likely to support. `osc9` asks compatible terminals to show a desktop notification. `bel` sends the terminal bell, which may make a sound or flash depending on your terminal settings.",
  },
  {
    path: ["tui", "notification_condition"],
    fallback: "unfocused",
    label: "Notify when",
    kind: "choice",
    options: ["unfocused", "always"],
    help: "Send alerts only when you’re away or on every event.",
    details:
      "`unfocused` alerts you when the terminal is in the background. `always` also alerts you while you are typing in it. Both choices respect the events selected under **Terminal notifications**.",
  },
  {
    path: ["tui", "vim_mode_default"],
    fallback: false,
    label: "Start in Vim normal mode",
    kind: "boolean",
    help: "Start the prompt editor with Vim navigation keys.",
    details:
      "In Normal mode, keys such as `h` and `l` move the cursor. Press `i` to start typing and Escape to return to Normal mode. Leave this off to type immediately. Use `/vim` to switch during a session.",
  },
  {
    path: ["tui", "resume_cwd"],
    fallback: "Ask if different",
    label: "Resume directory",
    kind: "choice",
    options: ["current", "session"],
    help: "Pick the working folder when resuming or forking a chat.",
    details:
      "`current` keeps the folder you launched Codex from. `session` returns to the original chat’s folder. Leave this unset to choose when they differ. The choice affects where commands run and which project files they see.",
  },
  {
    path: ["tui", "alternate_screen"],
    fallback: "auto",
    label: "Alternate screen",
    kind: "choice",
    options: ["auto", "always", "never"],
    help: "Decide whether Codex uses a separate terminal screen.",
    details:
      "`always` requests a separate screen that returns to your previous terminal view on exit. `never` keeps output inline so you can use normal scrollback. `auto` lets Codex pick based on the terminal. Inline mode takes precedence over the full-screen transcript.",
  },
  {
    path: ["tui", "auto_recap"],
    fallback: true,
    label: "Automatic recaps",
    kind: "boolean",
    help: "Summarize progress while the terminal is in the background.",
    details:
      "Leave this on to get a recap of the conversation after you look away. When it’s off, you can still run `/recap` for a summary on demand. Recaps help you catch up without changing your compaction settings.",
  },
  {
    path: ["tui", "show_tooltips"],
    fallback: true,
    label: "Welcome tooltips",
    kind: "boolean",
    help: "Show usage tips when the Codex CLI starts.",
    details:
      "Disable this to hide onboarding hints on the terminal welcome screen. You can still look up commands with `/help`. The help buttons in this editor stay available either way.",
  },
  {
    path: ["file_opener"],
    fallback: "vscode",
    label: "Citation file opener",
    kind: "choice",
    options: ["vscode", "vscode-insiders", "windsurf", "cursor", "none"],
    help: "Choose the editor that opens file links in replies.",
    details:
      "Choose VS Code, VS Code Insiders, Windsurf or Cursor to create links that open a cited file at its line number in that editor. Your terminal must support clickable links. Choose `none` to skip editor-specific links.",
  },
  {
    path: ["notify"],
    fallback: "Off",
    label: "Notification command",
    kind: "list",
    help: "Run an external program when Codex finishes a turn.",
    details:
      "Enter the executable on the first row and one argument on each following row. Codex appends a JSON event that can include your prompt, working folder and the last reply. Use a program you trust. Editing this list does not run it.",
  },
  {
    path: ["tui", "terminal_title"],
    label: "Terminal title items",
    kind: "list",
    fallback: "activity, thread-name, project-name",
    help: "Choose what appears in the terminal tab or window title.",
    details:
      "Enter one ID per row in the order you want. `activity` shows progress or when Codex needs you, `thread-name` identifies the chat and `project-name` identifies the project. Use `/title` to browse options. An empty list clears the title.",
  },
  {
    path: ["tui", "status_line_use_colors"],
    label: "Status-line colors",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Apply theme colors to the status line.",
    details:
      "Codex uses colors from the active syntax theme to distinguish items below the prompt. Disable this for a plain status line if those colors are hard to read. Your chosen items and their order stay the same.",
  },
  {
    path: ["tui", "copy_on_select"],
    label: "Copy on selection",
    kind: "choice",
    options: ["auto", "always", "never"],
    fallback: "auto",
    help: "Copy highlighted text when you release the mouse.",
    details:
      "`always` copies a selection in the transcript, footer or prompt to the clipboard. `never` waits for an explicit copy action. `auto` accounts for terminals with their own copy shortcuts. Choose `never` if selecting text overwrites something you still need.",
  },
  {
    path: ["tui", "copy_on_select_clear_selection"],
    label: "Clear selection after copy",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Remove the highlight after automatic copying.",
    details:
      "When **Copy on selection** succeeds, this clears the highlight in the transcript and footer. Text selected in the editable prompt stays highlighted. This setting has no effect if automatic copying is off.",
  },
  {
    path: ["tui", "right_click_paste"],
    label: "Right-click paste",
    kind: "choice",
    options: ["auto", "on", "off"],
    fallback: "auto",
    advanced: true,
    help: "Let a right-click paste when no text is selected.",
    details:
      "In full-screen mode, `auto` provides a paste fallback on Windows, WSL and Linux. `on` also enables it on macOS. `off` leaves pasting to the terminal. Codex skips this fallback over SSH and in recognized VS Code terminals.",
  },
  {
    path: ["tui", "max_conversation_width"],
    label: "Conversation width (columns)",
    kind: "integer",
    min: 20,
    max: 65535,
    fallback: "Available width",
    advanced: true,
    help: "Keep chat and prompt lines readable in a wide terminal.",
    details:
      "Enter a width in character columns, for example `100`. In a narrower terminal Codex still fits the available space. Reset to use the full width. Raw inline output follows the terminal’s own wrapping.",
  },
  {
    path: ["tui", "raw_output_mode"],
    label: "Raw output",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Start with plain output that’s easier to select and copy.",
    details:
      "Raw mode sends the transcript to terminal scrollback with simpler formatting. It can help when copying a long response into another tool. Toggle it during a session with `/raw`.",
  },
  {
    path: ["tui", "fullscreen_transcript"],
    label: "Full-screen transcript",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Use Codex’s own scrolling, selection and search.",
    details:
      "In full-screen mode Codex manages the conversation view. Turn it off if you prefer your terminal’s native scrollback. This requires the alternate screen to be available. Restart the CLI after changing the mode.",
  },
  {
    path: ["tui", "collapse_turn_details"],
    label: "Collapse completed activity",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Fold completed tool activity under each prompt.",
    details:
      "In the full-screen transcript, Codex summarizes tool calls after a turn finishes and leaves the answer visible. Disable this to keep the steps expanded when reviewing which commands ran.",
  },
  {
    path: ["tui", "disable_paste_burst"],
    label: "Disable burst-paste detection",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Treat fast keystrokes individually, even during a paste.",
    details:
      "Normally Codex groups rapid input that looks like a paste and may replace a large block with a placeholder. Enable this if fast typing gets mistaken for pasted text. Codex then handles those characters as they arrive.",
  },
  {
    path: ["tui", "show_server_version_notice"],
    label: "Server version notices",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Show when the CLI and its server run different versions.",
    details:
      "Turn this off to hide informational version notices when connecting to an app server. Compatibility errors and version status stay visible, so you can still tell when an update is required.",
  },
  {
    path: ["tui", "close_command_center_on_chat_switch"],
    label: "Close Command Center on chat switch",
    kind: "boolean",
    fallback: false,
    advanced: true,
    help: "Hide the /agents sidebar after choosing another chat.",
    details:
      "On CLI 0.179.0 and later, enabling this gives the selected conversation the space previously used by Command Center. Leave it off to keep the sidebar open while moving between chats.",
  },
  {
    path: ["tui", "rendering", "lists"],
    label: "Render Markdown lists",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Show formatted bullets and task checkboxes.",
    details:
      "The CLI replaces Markdown list markers such as `-` and `[x]` with visual symbols. Turn this off to keep the original markers when reading or copying a checklist.",
  },
  {
    path: ["tui", "rendering", "tables"],
    label: "Render Markdown tables",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Align Markdown tables into rows and columns.",
    details:
      "Codex formats pipe-separated tables, including tables inside Markdown code blocks. Disable this to see the original pipes and separators, which can be useful when editing Markdown source.",
  },
  {
    path: ["tui", "rendering", "math"],
    label: "Render math",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Display formulas with mathematical symbols.",
    details:
      "The CLI uses Unicode notation to make supported expressions easier to read. Turn this off to keep the original formula text if you need to copy it or your terminal font lacks math symbols.",
  },
  {
    path: ["tui", "rendering", "mermaid"],
    label: "Render Mermaid diagrams",
    kind: "boolean",
    fallback: true,
    advanced: true,
    help: "Draw diagrams from Mermaid code blocks.",
    details:
      "Mermaid describes diagrams using text. When enabled, the CLI renders supported blocks as diagrams. Disable this to read or copy the source for use in a document or diagram editor.",
  },
];

export const RUNTIME_FIELDS: CodexSettingField[] = [
  {
    path: ["check_for_update_on_startup"],
    label: "Check for updates on startup",
    kind: "boolean",
    fallback: true,
    help: "Show a prompt when a newer CLI version is available.",
    details:
      "When the CLI starts, it checks for a newer release and can offer to update. Turn this off if another tool or your organization manages CLI updates. This setting applies to Codex itself.",
  },
  {
    path: ["mcp_optional_startup_grace_ms"],
    label: "Optional MCP startup wait (ms)",
    kind: "integer",
    min: 0,
    fallback: 1000,
    help: "Limit the startup wait for optional tool servers.",
    details:
      "Codex waits this long while building its initial list of tools. A shorter wait can speed up startup. At `0`, Codex waits for each optional MCP server’s own startup timeout, which can take longer. Required servers always use their own timeouts.",
  },
  {
    path: ["thread_unload_delay_secs"],
    label: "Unload idle threads (seconds)",
    kind: "integer",
    min: 0,
    fallback: 60,
    help: "Release connections after the last viewer leaves a chat.",
    details:
      "Codex keeps an idle chat loaded for this long after its last client disconnects. Unloading frees MCP connections and may lose state held only by a tool server. Zero unloads immediately. The saved chat remains available to resume.",
  },
  {
    path: ["background_terminal_max_timeout"],
    label: "Background terminal timeout (ms)",
    kind: "integer",
    min: 0,
    fallback: 300000,
    help: "Limit how long Codex waits for the next command output.",
    details:
      "For a running background command, this caps one check for output when Codex sends no input. The command can keep running after the wait ends. `300000` is five minutes. Codex uses at least 5,000 ms even if you enter a smaller value.",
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
    help: "Restrict web search results to sites you choose.",
    details:
      "Enter one domain per row, such as `docs.python.org`, without a URL scheme or page path. This limits sources for supported hosted searches. Commands, connected apps and MCP servers have separate network permissions.",
  },
  {
    path: ["tools", "web_search", "context_size"],
    label: "Search context size",
    kind: "choice",
    options: ["low", "medium", "high"],
    fallback: "Provider choice",
    advanced: true,
    help: "Choose how much web material the model receives.",
    details:
      "`low` keeps search context small, `medium` balances breadth and space, and `high` allows more material for research. More context can use more tokens. This is a size preference, so it does not guarantee a particular number of results.",
  },
];

// Only suggest supported user-facing flags. Preserve existing custom flags,
// including dotted names, without treating structured feature tables as booleans.
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/features/src/lib.rs
function flag(
  name: string,
  label: string,
  fallback: DefaultValue,
  help: string,
  details: string,
): CodexSettingField {
  return { path: ["features", name], label, kind: "boolean", fallback, help, details };
}

export const FEATURE_FIELDS = [
  flag(
    "apps",
    "App integrations",
    true,
    "Let Codex use tools from connected apps.",
    "Connected apps can let Codex look up information or act on your behalf, for example by finding an issue in a tracker. Enabling this makes app tools available where supported. Each connection still needs authorization and follows its own permissions.",
  ),
  flag(
    "goals",
    "Persisted goals",
    true,
    "Let Codex save a goal and continue working toward it.",
    "Use `/goal` to give Codex a target it can pursue across turns. On models with Persistent mode, the same command can start that mode. Continued work can use more tokens. Use **Goal budget** to limit requests for saved goals.",
  ),
  flag(
    "hooks",
    "Lifecycle hooks",
    true,
    "Run configured actions at specific points in a session.",
    "Hooks can run commands before a tool call, when a session starts or after a reply. Codex reads them from `hooks.json` and `[hooks]` in TOML. Review commands you allow to run automatically. Disabling hooks leaves their definitions in place.",
  ),
  flag(
    "fast_mode",
    "Fast mode controls",
    true,
    "Offer a faster response speed on eligible accounts.",
    "Enable this to make Fast available in the speed picker and to support a `fast` service tier request. Choosing Fast can use more credits for the same task. Actual availability depends on your model and account.",
  ),
  flag(
    "ultrafast_mode",
    "Ultrafast mode controls",
    true,
    "Offer the highest speed option on supported models.",
    "This makes Ultrafast available to select when your plan, workspace and model support it. The selected **Service tier** controls the requested speed. Ultrafast can use more allowance than Standard or Fast.",
  ),
  flag(
    "multi_agent_v2",
    "Force v2 agent tools",
    false,
    "Use the newer system for coordinating subagents.",
    "The v2 system routes work by task path so agents can address other tasks by name. Enabling it takes precedence over **Subagent tools**. Even when it’s off, a model can select v2 automatically. The v1 nesting limit does not apply to v2.",
  ),
  flag(
    "remote_plugin",
    "Remote plugin catalog",
    true,
    "Show plugins available from the online catalog.",
    "Enable this to let Codex discover plugins offered by the remote service. You can then choose which ones to install. Turning catalog access off leaves your local plugin files in place.",
  ),
  flag(
    "shell_snapshot",
    "Shell snapshots",
    true,
    "Reuse shell setup to start repeated commands faster.",
    "Codex can capture your shell environment once and reuse it when running later commands. If a startup script changes and commands still see the old environment, start a fresh session or turn snapshots off.",
  ),
  flag(
    "shell_tool",
    "Command execution tools",
    true,
    "Let the model run commands on your machine.",
    "With this enabled, Codex can use a shell to search files, run tests and build your project. The sandbox and approval rules still apply. Disabling command tools leaves other tools, such as connected apps, under their own controls.",
  ),
  flag(
    "view_image",
    "Local image viewer",
    true,
    "Let Codex inspect image files on disk.",
    "The `view_image` tool lets the model look at an accessible image, such as a screenshot of a bug. File permissions still apply. Image generation and opening an image in an external app are separate actions.",
  ),
  flag(
    "enable_request_compression",
    "Request compression",
    true,
    "Send smaller requests over the network when supported.",
    "Codex can compress streaming request bodies with zstd before sending them to a compatible service. This reduces bytes transferred while keeping the prompt and token count the same.",
  ),
  flag(
    "skill_mcp_dependency_install",
    "Skill MCP dependency installation",
    true,
    "Offer to install tool servers required by a skill.",
    "A skill can declare that it needs tools from an MCP server. If the server is missing, Codex can prompt you to install it. Disable this to manage dependencies yourself. Skills may still need those tools to finish their work.",
  ),
  flag(
    "mcp_lazy_stdio_startup",
    "Lazy MCP startup",
    true,
    "Start eligible local tool servers only when needed.",
    "If Codex has a cached tool list for a compatible MCP server that communicates over standard input and output, it can wait until the first call to start it. This can speed up startup but delay the first call. Without a cached list, the server starts with the chat.",
  ),
  flag(
    "memories",
    "Memory feature",
    false,
    "Let Codex learn from earlier chats on this machine.",
    "This is the main switch for local Codex memories. In **Memories**, choose separately whether new chats contribute information and whether Codex uses saved information. Turning the feature off leaves existing memory files in place. ChatGPT web memory is separate.",
  ),
  flag(
    "prevent_idle_sleep",
    "Prevent sleep during turns",
    false,
    "Experimental. Keep the computer awake during a reply.",
    "Codex asks the operating system to prevent idle sleep while a turn is running. This can help a long task finish unattended but can use more battery. Normal idle-sleep behavior resumes when the turn ends.",
  ),
  flag(
    "network_proxy",
    "Sandbox command network proxy",
    false,
    "Experimental. Filter network traffic from commands.",
    "For sandboxed commands that already have network access, the proxy can enforce allowed and blocked domains. Configure the rules in **Codex Config** and restart Codex. The proxy does not filter hosted web search, connected apps or MCP traffic.",
  ),
  flag(
    "prefer_mxc",
    "Prefer Windows MXC",
    false,
    "Prefer the native Windows sandbox where available.",
    "On Windows, Codex tries the newer MXC sandbox when the device and policy support it. Otherwise it keeps the configured older sandbox. A command failure alone won’t trigger a switch. This has no effect on macOS or Linux.",
  ),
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

// Explain recognized flags from existing files without suggesting them in new configs.
function existingFeature(name: string): CodexSettingField {
  const describe = (help: string, details: string, fallback: DefaultValue = "Version dependent") =>
    flag(name, name, fallback, help, details);
  switch (name) {
    case "terminal_resize_reflow":
      return describe(
        "Codex now always rewraps text when the terminal resizes.",
        "Older versions used this switch to rewrap earlier messages when the window changed width. The bundled CLI versions ignore both values. You can remove this entry with Reset if you no longer use an older CLI.",
        "Always on",
      );
    case "js_repl":
    case "js_repl_tools_only":
      return describe(
        "Retired switch for the old JavaScript console.",
        "Older versions could run JavaScript in a console that kept state across calls. Codex has removed that console and ignores this flag. Changing it will not enable JavaScript tools in current sessions.",
        "Retired",
      );
    case "code_mode":
      return describe(
        "Let Codex run JavaScript to coordinate tool calls.",
        "In builds that support Code Mode, Codex can combine tool calls and process their results in a JavaScript program. This feature is still in development. Its availability depends on your client and model.",
      );
    case "unified_exec":
      return {
        ...describe(
          "Keep commands running so Codex can check back later.",
          "This lets Codex start a command, read its output later and send more input. Only managed requirements can disable it in the bundled CLI versions. To remove the ignored user override, edit **Codex Config**.",
          true,
        ),
        readOnly: true,
      };
    case "personality":
      return {
        ...describe(
          "Retired switch for choosing a response style.",
          "The bundled CLI versions ignore this switch. Use **Developer instructions** for preferences such as a concise tone. You can remove the old key in **Codex Config**.",
          "Retired",
        ),
        readOnly: true,
      };
    case "multi_agent":
      return describe(
        "Deprecated switch for delegating work to subagents.",
        "Use **Subagent tools** under **Agents** to control whether Codex can spawn and coordinate other agents. Check **Force v2 agent tools** as well, since it can enable delegation independently.",
        true,
      );
    case "codex_hooks":
      return describe(
        "Deprecated name for lifecycle hooks.",
        "This older setting controls actions that run on events such as starting a session or using a tool. Use **Lifecycle hooks** for the current setting and remove the old alias to avoid conflicting choices.",
      );
    case "web_search":
      return describe(
        "Deprecated switch for online searches.",
        "Use **Web search** under **Permissions & web** to explicitly choose between disabled, cached, indexed and live search. The older boolean switch cannot express all four choices.",
      );
    case "web_search_cached":
      return describe(
        "Deprecated preference for cached search results.",
        "If the main Web search setting is unset, this flag requests results from the search cache. It takes precedence over the old live search flag. Choose `cached` under **Web search** to set the mode directly.",
      );
    case "web_search_request":
      return describe(
        "Deprecated preference for live web results.",
        "This requests live search if the main Web search setting is unset and the old cached search flag is off. Select `live` under **Web search** to choose it directly.",
      );
    case "web_search_indexed_default":
      return describe(
        "Prefer indexed search when Codex would default to cached.",
        "When supported, this lets the search tool fetch external content through the search index. Use **Web search** to choose a mode explicitly. Other defaults, such as live search with full access, can still apply.",
      );
    default:
      return describe(
        "This file contains a flag the editor doesn’t recognize.",
        "Its effect and default depend on the Codex build that reads this file. Check the key above against that version’s configuration reference before changing it. Leaving the entry alone preserves its current value.",
      );
  }
}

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
      .map(existingFeature),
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
