//! Unified data model shared with the webview. Mirrored by hand in `src/lib/types.ts`.
//! Every type serializes as camelCase JSON; enums that carry data are tagged with `type`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
}

impl Agent {
    pub fn key(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntityKind {
    Skill,
    McpServer,
    Plugin,
    SubAgent,
    SlashCommand,
    Hook,
    Automation,
    Memory,
}

impl EntityKind {
    pub fn key(self) -> &'static str {
        match self {
            EntityKind::Skill => "skill",
            EntityKind::McpServer => "mcp",
            EntityKind::Plugin => "plugin",
            EntityKind::SubAgent => "agent",
            EntityKind::SlashCommand => "command",
            EntityKind::Hook => "hook",
            EntityKind::Automation => "automation",
            EntityKind::Memory => "memory",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Scope {
    User,
    Project {
        root: String,
    },
    Plugin {
        plugin_id: String,
    },
    /// Built-in / vendor-managed (e.g. Codex `~/.codex/skills/.system`).
    System,
    /// Enterprise managed settings. Not present on this machine, reserved.
    Managed,
}

impl Scope {
    /// Short stable key used inside entity ids.
    pub fn key(&self) -> String {
        match self {
            Scope::User => "user".to_string(),
            Scope::Project { root } => format!("project:{root}"),
            Scope::Plugin { plugin_id } => format!("plugin:{plugin_id}"),
            Scope::System => "system".to_string(),
            Scope::Managed => "managed".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Locator {
    JsonPointer {
        pointer: String,
    },
    TomlPath {
        path: Vec<String>,
    },
    TomlArrayItem {
        path: Vec<String>,
        index: usize,
    },
    MarkdownFile,
    Directory,
    /// Supplied by the agent's binary without a local configuration file.
    Bundled,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub agent: Agent,
    pub scope: Scope,
    /// Empty for bundled entities.
    pub file: String,
    pub locator: Locator,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnabledState {
    /// `None` when the agent has no notion of enabled/disabled for this entity.
    pub enabled: Option<bool>,
    pub editable: bool,
    /// Where the toggle would be written, when editable.
    pub toggle: Option<Origin>,
    /// Human explanation (why disabled, or why read-only).
    pub reason: Option<String>,
}

impl EnabledState {
    pub fn read_only(reason: impl Into<String>) -> Self {
        Self {
            enabled: None,
            editable: false,
            toggle: None,
            reason: Some(reason.into()),
        }
    }

    pub fn fixed(enabled: bool, reason: Option<String>) -> Self {
        Self {
            enabled: Some(enabled),
            editable: false,
            toggle: None,
            reason,
        }
    }

    pub fn toggleable(enabled: bool, toggle: Origin, reason: Option<String>) -> Self {
        Self {
            enabled: Some(enabled),
            editable: true,
            toggle: Some(toggle),
            reason,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frontmatter {
    /// Parsed YAML fields in original order. Empty when `present` is false.
    pub fields: Map<String, Value>,
    /// Raw text between the `---` fences, without the fences.
    pub raw: String,
    pub present: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub agent: Agent,
    pub scope: Scope,
    pub origin: Origin,
    /// Directory containing SKILL.md, empty for bundled skills.
    pub dir: String,
    pub enabled: EnabledState,
    /// Configured invocation policy, if available.
    pub allow_implicit_invocation: Option<bool>,
    /// Independent SKILL.md policy on shared skills. None if unreadable or inapplicable.
    pub shared_frontmatter_invocation: Option<bool>,
    pub frontmatter: Frontmatter,
    pub is_system: bool,
    /// Discovered in the user or a project's `.agents/skills` directory.
    pub is_shared: bool,
    /// Present in `~/.agents/.skill-lock.json` (installer managed).
    pub lock_managed: bool,
    pub content_hash: String,
    pub dup_group: Option<String>,
    pub body_preview: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum McpTransport {
    Stdio {
        command: String,
        args: Vec<String>,
        env: Map<String, Value>,
        cwd: Option<String>,
    },
    Http {
        url: String,
        headers: Map<String, Value>,
        bearer_token_env_var: Option<String>,
    },
    Sse {
        url: String,
        headers: Map<String, Value>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSkillInvocation {
    pub path: String,
    pub base_hash: Option<String>,
    pub allow_implicit_invocation: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexMcpRuntime {
    pub enabled: bool,
    pub disabled_reason: Option<String>,
    pub auth_status: Option<String>,
    pub transport_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub agent: Agent,
    pub scope: Scope,
    pub origin: Origin,
    pub transport: McpTransport,
    pub enabled: EnabledState,
    pub startup_timeout_sec: Option<f64>,
    pub tool_timeout_sec: Option<f64>,
    /// Plugin id (`name@marketplace`) when provided by a plugin.
    pub from_plugin: Option<String>,
    /// Keys we do not model, passed through untouched on save.
    pub extra: Map<String, Value>,
    pub runtime: Option<CodexMcpRuntime>,
    pub needs_auth: bool,
    pub dup_group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginContributions {
    pub skills: Vec<String>,
    pub agents: Vec<String>,
    pub commands: Vec<String>,
    pub mcp_servers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    /// `name@marketplace`.
    pub id: String,
    pub name: String,
    pub marketplace: String,
    pub agent: Agent,
    pub scope: Scope,
    pub enabled: EnabledState,
    pub version: Option<String>,
    pub install_path: Option<String>,
    pub description: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub unresolved_marketplace: bool,
    pub installed: bool,
    pub in_use: bool,
    pub stale_dirs: Vec<String>,
    pub contributions: PluginContributions,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubAgent {
    pub id: String,
    pub name: String,
    pub agent: Agent,
    pub scope: Scope,
    pub origin: Origin,
    pub description: Option<String>,
    pub model: Option<String>,
    pub tools: Vec<String>,
    pub color: Option<String>,
    pub effort: Option<String>,
    pub frontmatter: Frontmatter,
    pub body_preview: String,
    pub content_hash: String,
    pub dup_group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommand {
    pub id: String,
    /// File stem.
    pub name: String,
    pub agent: Agent,
    pub scope: Scope,
    pub origin: Origin,
    pub description: Option<String>,
    pub argument_hint: Option<String>,
    pub allowed_tools: Vec<String>,
    pub disable_model_invocation: bool,
    pub frontmatter: Frontmatter,
    pub body_preview: String,
    pub content_hash: String,
    pub dup_group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookEntry {
    pub matcher: Option<String>,
    pub hook_type: String,
    /// Command text, or a searchable description for other handler types.
    pub command: String,
    pub timeout: Option<f64>,
    /// Keep an omitted setting distinct from an explicit false.
    #[serde(rename = "async")]
    pub run_async: Option<bool>,
    /// Other handler fields (including MCP arguments) in file order.
    pub extra: Map<String, Value>,
    pub origin: Origin,
    /// Codex only: a `[hooks.state."…"]` trust entry exists for this hook.
    pub trust_entry_present: Option<bool>,
}

impl HookEntry {
    pub(crate) fn from_handler(
        handler: &Map<String, Value>,
        matcher: Option<String>,
        origin: Origin,
        trust_entry_present: Option<bool>,
    ) -> Self {
        let string = |key: &str| handler.get(key).and_then(Value::as_str);
        let command = match (
            string("command"),
            string("prompt"),
            string("server"),
            string("tool"),
        ) {
            (Some(text), ..) | (_, Some(text), ..) => text.to_owned(),
            (_, _, Some(server), Some(tool)) => format!("mcp:{server}/{tool}"),
            _ => String::new(),
        };
        Self {
            matcher,
            hook_type: string("type").unwrap_or("command").to_owned(),
            command,
            timeout: handler.get("timeout").and_then(Value::as_f64),
            run_async: handler.get("async").and_then(Value::as_bool),
            extra: handler
                .iter()
                .filter(|(key, _)| {
                    !matches!(key.as_str(), "type" | "command" | "timeout" | "async")
                })
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
            origin,
            trust_entry_present,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookEvent {
    pub id: String,
    pub agent: Agent,
    pub scope: Scope,
    pub event: String,
    pub entries: Vec<HookEntry>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AutomationTarget {
    Project {
        project_id: String,
        /// `local-<sha256(path)[..32]>` ids are derived from a local path.
        local: bool,
    },
    Projectless,
    Other {
        raw: Value,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub agent: Agent,
    pub scope: Scope,
    pub kind: String,
    /// `ACTIVE` | `PAUSED` | anything else passes through.
    pub status: String,
    pub prompt: String,
    pub rrule: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub execution_environment: Option<String>,
    pub target: AutomationTarget,
    pub cwds: Vec<String>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub dir: String,
    pub origin: Origin,
    pub memory_path: Option<String>,
    pub report_paths: Vec<String>,
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub key: String,
    pub kind: EntityKind,
    pub name: String,
    pub content_hash: String,
    pub member_ids: Vec<String>,
    pub project_roots: Vec<String>,
}

/// Desktop-owned run metadata. Viewing a run never changes its review/read state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRun {
    pub thread_id: String,
    pub status: String,
    pub read_at: Option<i64>,
    pub title: String,
    pub summary: Option<String>,
    pub source_cwd: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub archived_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunPage {
    pub runs: Vec<AutomationRun>,
    pub next_cursor: Option<String>,
    pub storage_available: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MemoryStore {
    V1,
    V2,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtractionFilter {
    All,
    Saved,
    Selected,
    Failed,
    Running,
}

/// Codex records these timestamps in Unix seconds. A pending consolidation can
/// retain the previous attempt's timestamps and failure flag.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryJob {
    pub status: String,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub retry_at: Option<i64>,
    pub has_error: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConsolidationStatus {
    Done,
    Error,
    Running,
    Expired,
    Unknown,
}

/// Metadata only. A queue entry without a start time is not an attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsolidationRun {
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub status: ConsolidationStatus,
    pub selected_count: Option<usize>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidationHistory {
    pub runs: Vec<ConsolidationRun>,
    pub unsaved: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryExtraction {
    pub thread_id: String,
    pub title: Option<String>,
    pub job: MemoryJob,
    pub generated_at: Option<i64>,
    pub selected: bool,
    pub changed_since_selection: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryRunPage {
    pub store: MemoryStore,
    pub stores: Vec<MemoryStore>,
    pub consolidation: Option<MemoryJob>,
    pub history: ConsolidationHistory,
    pub saved_since_success: Option<usize>,
    pub selected_count: usize,
    pub summary_path: Option<String>,
    pub memory_path: Option<String>,
    pub extractions: Vec<MemoryExtraction>,
    pub total: usize,
    pub page_size: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryOutput {
    pub summary: String,
    pub raw_memory: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunItemKind {
    User,
    Assistant,
    Activity,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunConversationItem {
    pub id: String,
    pub position: i64,
    pub version: i64,
    pub kind: RunItemKind,
    pub label: String,
    pub text: Option<String>,
    pub phase: Option<String>,
    pub created_at: Option<i64>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunConversation {
    pub run: AutomationRun,
    pub items: Vec<RunConversationItem>,
    pub before_cursor: Option<i64>,
    pub after_cursor: i64,
    pub has_more_after: bool,
    /// `local`, `saved`, or `unavailable`.
    pub availability: String,
    pub notices: Vec<String>,
    pub execution_status: Option<String>,
    pub duration_ms: Option<i64>,
    pub history_source: String,
    pub removed_item_ids: Vec<String>,
    pub reset: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRunActivity {
    pub details: Value,
    pub text: String,
    pub next_cursor: Option<String>,
}

/// One Codex thread from `state_*.sqlite`. Times are Unix milliseconds.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub thread_id: String,
    pub title: String,
    pub preview: Option<String>,
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub thread_source: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub tokens_used: Option<i64>,
    pub archived: bool,
    pub cli_version: Option<String>,
    pub agent_nickname: Option<String>,
    pub agent_role: Option<String>,
    /// The spawning session of a subagent, or the session a side chat is attached to.
    pub parent_thread_id: Option<String>,
    /// The session this one was forked from, as the first record of its log names it.
    pub forked_from: Option<String>,
}

/// Where a forked session came from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFork {
    pub parent_thread_id: String,
    pub parent_title: Option<String>,
    /// How many of the parent's turns the fork carries, when Codex recorded where it branched
    /// and the parent is indexed.
    pub parent_turns: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub sessions: Vec<SessionSummary>,
    pub next_cursor: Option<String>,
    pub available: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub cli_version: Option<String>,
    pub originator: Option<String>,
    pub sandbox: Option<String>,
    pub approval_policy: Option<String>,
    pub context_window: Option<i64>,
    pub git_sha: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTurn {
    pub id: String,
    /// 1-based position in the thread.
    pub index: usize,
    pub status: Option<String>,
    pub started_at: Option<i64>,
    pub duration_ms: Option<i64>,
    /// Total tokens the turn used, from the rollout log only (plain or `.zst`).
    pub tokens: Option<i64>,
    /// Largest prompt the turn sent, from the rollout log only (plain or `.zst`).
    pub peak_context: Option<i64>,
    pub final_item_id: Option<String>,
    /// A `!command` turn: user shell commands with no prompt.
    pub shell: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionItemKind {
    User,
    Assistant,
    Command,
    Tool,
    FileChange,
    Image,
    Agent,
    Search,
    Plan,
    Reasoning,
    Compaction,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionItem {
    pub id: String,
    /// 1-based index into the transcript's turns.
    pub turn: usize,
    pub kind: SessionItemKind,
    pub created_at: Option<i64>,
    pub duration_ms: Option<i64>,
    pub status: Option<String>,
    pub exit_code: Option<i64>,
    pub failed: bool,
    /// One-line summary: the command, tool, files or agent.
    pub title: String,
    /// Message or plan text, up to one chunk; `next_cursor` continues it.
    pub text: Option<String>,
    pub phase: Option<String>,
    pub next_cursor: Option<String>,
    /// Output, arguments or diff can be loaded with `get_codex_session_item`.
    pub has_body: bool,
    pub detail: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscript {
    pub session: SessionSummary,
    pub meta: SessionMeta,
    pub turns: Vec<SessionTurn>,
    pub items: Vec<SessionItem>,
    /// `history`, `log` or `unavailable`.
    pub source: String,
    pub rollout_path: Option<String>,
    pub fork: Option<SessionFork>,
    pub notices: Vec<String>,
}

/// MCP calls Claude Code and Codex recorded in a recent window, grouped by agent and server, and
/// by connector for ChatGPT apps (Codex's `codex_apps` server) and claude.ai connectors.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpUsageReport {
    pub days: u32,
    /// Start of the window, ms since the epoch.
    pub since: i64,
    /// What each agent's history covered.
    pub sources: Vec<McpUsageSource>,
    pub servers: Vec<McpServerUsage>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpUsageSource {
    pub agent: Agent,
    /// Whether the agent's history was found at all.
    pub available: bool,
    /// Sessions active in the window, and how many of those could be read.
    pub sessions: usize,
    pub read_sessions: usize,
    /// For agents that delete old history: last write of the stalest history file still on disk,
    /// ms since the epoch. Claude Code removes transcripts not written for `cleanupPeriodDays`
    /// (30 by default), so sessions idle since before this are gone.
    pub oldest: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerUsage {
    pub agent: Agent,
    /// The server name as the agent records it: Codex's configured name; for Claude Code the
    /// normalized name in `mcp__<server>__<tool>`, such as `plugin_github_github`.
    pub server: String,
    /// Connector name, such as `Linear`: Codex `codex_apps` calls that record it, and claude.ai
    /// connectors (`claude_ai_<name>`).
    pub app: Option<String>,
    pub plugin_id: Option<String>,
    pub calls: usize,
    pub failed: usize,
    /// Calls to tools that do not declare themselves read-only; `None` when the agent does not
    /// record the hint (Claude Code).
    pub writes: Option<usize>,
    pub sessions: usize,
    pub last_used: i64,
    pub tools: Vec<McpToolUsage>,
    pub recent: Vec<McpSessionUse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolUsage {
    pub name: String,
    pub calls: usize,
    pub failed: usize,
    pub writes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSessionUse {
    pub agent: Agent,
    /// Codex thread id or Claude Code session id.
    pub session_id: String,
    pub title: String,
    /// Working directory the session ran in, when recorded.
    pub project: Option<String>,
    /// Claude Code transcript file; Codex sessions open in the app's session viewer instead.
    pub transcript: Option<String>,
    pub calls: usize,
    pub last_used: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRef {
    pub root: String,
    pub tracked_by: Vec<Agent>,
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub file: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomesInfo {
    pub home: String,
    pub claude_dir: String,
    pub claude_state: String,
    pub codex_home: String,
    pub agents_dir: String,
    pub sandbox: bool,
    pub read_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MemoryCategory {
    Memory,
    Instruction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MemorySource {
    ClaudeProject,
    ClaudeSubagent,
    CodexMemory,
    Automation,
    Instruction,
    Rule,
}

/// Inventory of one physical file. Contents are read on demand through the file RPC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFile {
    pub id: String,
    pub name: String,
    pub category: MemoryCategory,
    pub source: MemorySource,
    pub agents: Vec<Agent>,
    pub scopes: Vec<Scope>,
    /// Paths through which the file was discovered, including symbolic links.
    pub paths: Vec<String>,
    /// Canonical target, used as the physical-file identity.
    pub file: String,
    pub dir: String,
    pub content_hash: String,
    pub generated: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub generated_at: String,
    pub homes: Option<HomesInfo>,
    pub skills: Vec<Skill>,
    pub mcp_servers: Vec<McpServer>,
    pub plugins: Vec<Plugin>,
    pub subagents: Vec<SubAgent>,
    pub commands: Vec<SlashCommand>,
    pub hooks: Vec<HookEvent>,
    pub automations: Vec<Automation>,
    pub memories: Vec<MemoryFile>,
    pub dup_groups: Vec<DuplicateGroup>,
    pub projects: Vec<ProjectRef>,
    pub warnings: Vec<Warning>,
    /// sha256 of every file the snapshot was built from, keyed by path.
    pub file_hashes: Map<String, Value>,
    pub scan_millis: u64,
}

// ---------------------------------------------------------------------------
// Files, writes, backups
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    pub path: String,
    pub text: String,
    pub hash: String,
    pub mtime_ms: i64,
    pub mode: u32,
    /// `json` | `toml` | `markdown` | `yaml` | `text`
    pub language: String,
}

/// A top-level text value of a TOML file, read together with the hash of the same read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TomlText {
    pub path: String,
    pub key: String,
    /// `None` when the file doesn't set the key.
    pub value: Option<String>,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSettings {
    pub path: String,
    pub hash: String,
    pub mode: u32,
    pub values: Map<String, Value>,
    pub provider_names: Vec<String>,
    pub permission_profiles: Vec<String>,
    pub named_permissions: bool,
    /// A fresh home can default to v2 when the memory feature is enabled.
    pub legacy_memory_store_absent: bool,
    pub unsupported_paths: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSettingChange {
    pub path: Vec<String>,
    /// Null means remove this explicit override.
    pub value: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmatterChange {
    pub key: String,
    /// `None` deletes the key.
    pub value: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Mutation {
    JsonSet {
        pointer: String,
        value: Value,
    },
    JsonDelete {
        pointer: String,
    },
    TomlSet {
        path: Vec<String>,
        value: Value,
    },
    TomlDelete {
        path: Vec<String>,
    },
    TomlSkillsConfig {
        skill_path: String,
        skill_name: Option<String>,
        enabled: bool,
    },
    TomlAutomation {
        patch: Value,
    },
    /// Set a top-level key to text, written as a `"""` block when it has line breaks.
    TomlText {
        key: String,
        value: String,
    },
    Frontmatter {
        changes: Vec<FrontmatterChange>,
        body: Option<String>,
    },
    CodexSkillPolicy {
        allow_implicit_invocation: bool,
    },
    RawText,
    CreateFile,
    DeleteFile,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraFile {
    pub path: String,
    pub text: String,
    pub mode: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WritePlan {
    /// Second reviewed edit for a shared skill. Both previews are checked before writing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired: Option<Box<WritePlan>>,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_target: Option<String>,
    /// Hash of the file when the plan was built. `None` for a new file.
    pub base_hash: Option<String>,
    /// `None` means delete.
    pub new_text: Option<String>,
    pub unified_diff: String,
    pub mode: Option<u32>,
    pub warnings: Vec<String>,
    pub extra_files: Vec<ExtraFile>,
    pub mutation: Mutation,
    /// One-line human description for the confirm dialog.
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub path: String,
    pub new_hash: Option<String>,
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub path: String,
    pub original_path: String,
    pub created_at: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// Command template with `{path}` and optional `{line}` placeholders.
    pub editor_command: Option<String>,
    pub codex_binary: Option<String>,
    pub backup_limit: u32,
    pub extra_skill_roots: Vec<String>,
    /// `system` | `light` | `dark`
    pub theme: String,
    pub show_agents_dir_skills: bool,
    pub show_missing_projects: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            editor_command: None,
            codex_binary: None,
            backup_limit: 50,
            extra_skill_roots: Vec::new(),
            theme: "system".to_string(),
            show_agents_dir_skills: true,
            show_missing_projects: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: i64,
}

// ---------------------------------------------------------------------------
// Load map: what an agent would load when started in one folder
// ---------------------------------------------------------------------------

/// Where a source lives: the user's home (`global`), the project's folders (`repo`), or the
/// agent's own binary (`builtIn`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadScope {
    Global,
    Repo,
    BuiltIn,
}

/// What happens to one source card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadSourceKind {
    Sent,
    Replaced,
    Skipped,
    OffPath,
    OnDemand,
    Untrusted,
}

/// What happens to one skill, server, subagent, hook, plugin, automation or instruction file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadStatus {
    Listed,
    On,
    Active,
    Sent,
    /// Runs only when called by name (`$name` in Codex, `/name` in Claude Code).
    ByName,
    OnDemand,
    Replaced,
    NotInstalled,
    NeedsApproval,
    OffByName,
    OffByPath,
    Off,
    Paused,
    Skipped,
    Untrusted,
    OffPath,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadCombine {
    Replaced,
    PerKey,
    Combined,
    Alongside,
    Used,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadRole {
    Developer,
    User,
    System,
    Context,
    /// Takes effect around the session without being part of the prompt.
    Session,
    /// What the model gets again after the agent compacts a long conversation.
    Compaction,
}

/// What happens to a group when the agent compacts a long conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadAfterRule {
    /// Sent with every request, so compaction doesn't touch it.
    Kept,
    /// Sent again after compaction, read or rebuilt fresh.
    Resent,
    /// Comes back only when the session needs it again.
    OnDemand,
    /// Hooks that run when the agent compacts.
    Runs,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadAfter {
    pub rule: LoadAfterRule,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadCombineNote {
    pub rule: LoadCombine,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadHeading {
    pub level: u8,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadKey {
    pub key: String,
    /// Display summary. Values of secret-looking keys are never included.
    pub value: String,
}

/// Contents shown when a card or row is opened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LoadDetail {
    Outline {
        label: String,
        path: String,
        bytes: u64,
        lines: u64,
        headings: Vec<LoadHeading>,
        more_headings: u64,
        imports: Vec<String>,
    },
    Text {
        label: String,
        /// The config key that holds the text, such as `developer_instructions`.
        key: Option<String>,
        text: String,
        truncated: bool,
    },
    Keys {
        label: String,
        keys: Vec<LoadKey>,
    },
}

/// The on/off setting that decides whether a source may be sent, such as Codex's `use_memories`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSetting {
    pub key: String,
    pub on: bool,
    /// No config file sets it, so this is the agent's own default.
    pub by_default: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSource {
    pub id: String,
    pub title: String,
    pub sub: String,
    pub scope: LoadScope,
    pub kind: LoadSourceKind,
    pub why: String,
    pub setting: Option<LoadSetting>,
    pub combine: Option<LoadCombineNote>,
    /// Absolute file or folder, when the source exists on disk.
    pub path: Option<String>,
    pub detail: Vec<LoadDetail>,
}

/// Bytes used by each file of a size-limited group, in load order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadBudget {
    pub limit: u64,
    pub parts: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadGroup {
    pub id: String,
    pub title: String,
    pub sub: String,
    pub why: String,
    pub extra: Option<String>,
    pub budget: Option<LoadBudget>,
    pub sources: Vec<LoadSource>,
    /// What happens to this group when the agent compacts a long conversation.
    pub after_compaction: Option<LoadAfter>,
    /// After-compaction steps: ids of the groups or cards above that this step sends again.
    pub resends: Vec<String>,
    /// After-compaction steps: the session decides the content, not files on disk.
    pub from_session: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadBand {
    pub label: String,
    pub role: LoadRole,
    pub groups: Vec<LoadGroup>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadItem {
    pub id: String,
    pub kind: EntityKind,
    pub name: String,
    pub description: Option<String>,
    pub scope: LoadScope,
    pub status: LoadStatus,
    pub why: String,
    pub path: Option<String>,
    /// The source card this item comes from.
    pub source_id: Option<String>,
    /// Id of the same entity in the snapshot, when it has one.
    pub entity_id: Option<String>,
    pub detail: Vec<LoadDetail>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadWarning {
    pub title: String,
    pub body: String,
}

/// A folder inside the project where starting the agent would change what loads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadStartDir {
    pub path: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadMap {
    pub agent: Agent,
    pub start_dir: String,
    /// The project root the agent resolves for `start_dir`.
    pub project_root: String,
    pub project_name: String,
    /// Codex only: `Some(true)` trusted, `Some(false)` marked untrusted, `None` no entry.
    pub trusted: Option<bool>,
    pub bands: Vec<LoadBand>,
    pub items: Vec<LoadItem>,
    pub warnings: Vec<LoadWarning>,
    pub summary: String,
    /// Limits of the simulation worth telling the reader.
    pub notes: Vec<String>,
    pub start_dirs: Vec<LoadStartDir>,
    pub start_dirs_truncated: bool,
    /// The source card to select first.
    pub default_source: Option<String>,
}
