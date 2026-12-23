// Hand-mirrored from src-tauri/src/model.rs. Keep the two in sync; the
// snapshot fixture test (`src/lib/snapshot.test.ts`) catches drift.

export type Agent = "claude" | "codex";

export type EntityKind =
  | "skill"
  | "mcpServer"
  | "plugin"
  | "subAgent"
  | "slashCommand"
  | "hook"
  | "automation"
  | "memory";

export type Scope =
  | { type: "user" }
  | { type: "project"; root: string }
  | { type: "plugin"; pluginId: string }
  | { type: "system" }
  | { type: "managed" };

export type Locator =
  | { type: "jsonPointer"; pointer: string }
  | { type: "tomlPath"; path: string[] }
  | { type: "tomlArrayItem"; path: string[]; index: number }
  | { type: "markdownFile" }
  | { type: "directory" }
  | { type: "bundled" };

export interface Origin {
  agent: Agent;
  scope: Scope;
  file: string;
  locator: Locator;
}

export interface EnabledState {
  enabled: boolean | null;
  editable: boolean;
  toggle: Origin | null;
  reason: string | null;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonMap = Record<string, JsonValue>;

export interface Frontmatter {
  fields: JsonMap;
  raw: string;
  present: boolean;
}

export interface Skill {
  id: string;
  name: string;
  description: string | null;
  agent: Agent;
  scope: Scope;
  origin: Origin;
  dir: string;
  enabled: EnabledState;
  /** Configured invocation policy, if available. */
  allowImplicitInvocation: boolean | null;
  /** SKILL.md policy for shared skills, null when unreadable or inapplicable. */
  sharedFrontmatterInvocation: boolean | null;
  frontmatter: Frontmatter;
  isSystem: boolean;
  isShared: boolean;
  lockManaged: boolean;
  contentHash: string;
  dupGroup: string | null;
  bodyPreview: string;
}

export type McpTransport =
  | { type: "stdio"; command: string; args: string[]; env: JsonMap; cwd: string | null }
  | { type: "http"; url: string; headers: JsonMap; bearerTokenEnvVar: string | null }
  | { type: "sse"; url: string; headers: JsonMap };

export interface CodexMcpRuntime {
  enabled: boolean;
  disabledReason: string | null;
  authStatus: string | null;
  transportType: string | null;
}

export interface CodexSkillInvocation {
  path: string;
  baseHash: string | null;
  allowImplicitInvocation: boolean;
}

export interface McpServer {
  id: string;
  name: string;
  agent: Agent;
  scope: Scope;
  origin: Origin;
  transport: McpTransport;
  enabled: EnabledState;
  startupTimeoutSec: number | null;
  toolTimeoutSec: number | null;
  fromPlugin: string | null;
  extra: JsonMap;
  runtime: CodexMcpRuntime | null;
  needsAuth: boolean;
  dupGroup: string | null;
}

export interface PluginContributions {
  skills: string[];
  agents: string[];
  commands: string[];
  mcpServers: string[];
}

export interface Plugin {
  id: string;
  name: string;
  marketplace: string;
  agent: Agent;
  scope: Scope;
  enabled: EnabledState;
  version: string | null;
  installPath: string | null;
  description: string | null;
  author: string | null;
  homepage: string | null;
  unresolvedMarketplace: boolean;
  installed: boolean;
  inUse: boolean;
  staleDirs: string[];
  contributions: PluginContributions;
}

export interface SubAgent {
  id: string;
  name: string;
  agent: Agent;
  scope: Scope;
  origin: Origin;
  description: string | null;
  model: string | null;
  tools: string[];
  color: string | null;
  effort: string | null;
  frontmatter: Frontmatter;
  bodyPreview: string;
  contentHash: string;
  dupGroup: string | null;
}

export interface SlashCommand {
  id: string;
  name: string;
  agent: Agent;
  scope: Scope;
  origin: Origin;
  description: string | null;
  argumentHint: string | null;
  allowedTools: string[];
  disableModelInvocation: boolean;
  frontmatter: Frontmatter;
  bodyPreview: string;
  contentHash: string;
  dupGroup: string | null;
}

export interface HookEntry {
  matcher: string | null;
  hookType: string;
  command: string;
  timeout: number | null;
  async: boolean | null;
  extra: JsonMap;
  origin: Origin;
  trustEntryPresent: boolean | null;
}

export interface HookEvent {
  id: string;
  agent: Agent;
  scope: Scope;
  event: string;
  entries: HookEntry[];
}

export type AutomationTarget =
  | { type: "project"; projectId: string; local: boolean }
  | { type: "projectless" }
  | { type: "other"; raw: JsonValue };

export interface Automation {
  id: string;
  name: string;
  agent: Agent;
  scope: Scope;
  kind: string;
  status: string;
  prompt: string;
  rrule: string | null;
  model: string | null;
  reasoningEffort: string | null;
  executionEnvironment: string | null;
  target: AutomationTarget;
  cwds: string[];
  createdAt: number | null;
  updatedAt: number | null;
  dir: string;
  origin: Origin;
  memoryPath: string | null;
  reportPaths: string[];
  extra: JsonMap;
}

export type MemoryCategory = "memory" | "instruction";
export type MemorySource =
  | "claudeProject"
  | "claudeSubagent"
  | "codexMemory"
  | "automation"
  | "instruction"
  | "rule";

export interface MemoryFile {
  id: string;
  name: string;
  category: MemoryCategory;
  source: MemorySource;
  agents: Agent[];
  scopes: Scope[];
  paths: string[];
  file: string;
  dir: string;
  contentHash: string;
  generated: boolean;
}

export interface DuplicateGroup {
  key: string;
  kind: EntityKind;
  name: string;
  contentHash: string;
  memberIds: string[];
  projectRoots: string[];
}

export interface AutomationRun {
  threadId: string;
  status: string;
  readAt: number | null;
  title: string;
  summary: string | null;
  sourceCwd: string | null;
  createdAt: number;
  updatedAt: number;
  archivedReason: string | null;
}

export interface AutomationRunPage {
  runs: AutomationRun[];
  nextCursor: string | null;
  storageAvailable: boolean;
  warnings: string[];
}

export type MemoryStore = "v1" | "v2";
export type ExtractionFilter = "all" | "saved" | "selected" | "failed" | "running";

/** Unix seconds. Pending consolidation can retain a previous attempt's timestamps. */
export interface MemoryJob {
  status: string;
  startedAt: number | null;
  finishedAt: number | null;
  retryAt: number | null;
  hasError: boolean;
}

export interface ConsolidationRun {
  startedAt: number;
  finishedAt: number | null;
  status: "done" | "error" | "running" | "expired" | "unknown";
  selectedCount: number | null;
}

export interface ConsolidationHistory {
  runs: ConsolidationRun[];
  unsaved: boolean;
  warning: string | null;
}

export interface MemoryExtraction {
  threadId: string;
  title: string | null;
  job: MemoryJob;
  generatedAt: number | null;
  selected: boolean;
  changedSinceSelection: boolean;
}

export interface MemoryRunPage {
  store: MemoryStore;
  stores: MemoryStore[];
  consolidation: MemoryJob | null;
  history: ConsolidationHistory;
  savedSinceSuccess: number | null;
  selectedCount: number;
  summaryPath: string | null;
  memoryPath: string | null;
  extractions: MemoryExtraction[];
  total: number;
  pageSize: number;
}

export interface MemoryOutput {
  summary: string;
  rawMemory: string;
}

export interface RunConversationItem {
  id: string;
  position: number;
  version: number;
  kind: "user" | "assistant" | "activity";
  label: string;
  text: string | null;
  phase: string | null;
  createdAt: number | null;
  nextCursor: string | null;
}

export interface AutomationRunConversation {
  run: AutomationRun;
  items: RunConversationItem[];
  beforeCursor: number | null;
  afterCursor: number;
  hasMoreAfter: boolean;
  availability: "local" | "saved" | "unavailable";
  notices: string[];
  executionStatus: string | null;
  durationMs: number | null;
  historySource: string;
  removedItemIds: string[];
  reset: boolean;
}

export interface AutomationRunActivity {
  details: JsonValue;
  text: string;
  nextCursor: string | null;
}

/** One Codex thread from `state_*.sqlite`. Times are Unix milliseconds. */
export interface SessionSummary {
  threadId: string;
  title: string;
  preview: string | null;
  cwd: string | null;
  gitBranch: string | null;
  model: string | null;
  reasoningEffort: string | null;
  threadSource: string | null;
  createdAt: number;
  updatedAt: number;
  tokensUsed: number | null;
  archived: boolean;
  cliVersion: string | null;
  agentNickname: string | null;
  agentRole: string | null;
  /** The spawning session of a subagent, or the session a side chat is attached to. */
  parentThreadId: string | null;
  /** The session this one was forked from. */
  forkedFrom: string | null;
}

export interface SessionFork {
  parentThreadId: string;
  parentTitle: string | null;
  /** How many of the parent's turns the fork carries, when known. */
  parentTurns: number | null;
}

export interface SessionPage {
  sessions: SessionSummary[];
  nextCursor: string | null;
  available: boolean;
  warnings: string[];
}

export interface SessionMeta {
  model: string | null;
  reasoningEffort: string | null;
  cliVersion: string | null;
  originator: string | null;
  sandbox: string | null;
  approvalPolicy: string | null;
  contextWindow: number | null;
  gitSha: string | null;
}

export interface SessionTurn {
  id: string;
  /** 1-based position in the thread. */
  index: number;
  status: string | null;
  startedAt: number | null;
  durationMs: number | null;
  /** Total tokens the turn used; only known when the session's rollout log is on disk. */
  tokens: number | null;
  peakContext: number | null;
  finalItemId: string | null;
  /** A `!command` turn: user shell commands with no prompt. */
  shell: boolean;
}

export type SessionItemKind =
  | "user"
  | "assistant"
  | "command"
  | "tool"
  | "fileChange"
  | "image"
  | "agent"
  | "search"
  | "plan"
  | "reasoning"
  | "compaction"
  | "other";

export interface SessionFileEdit {
  path: string;
  kind: string;
  movePath: string | null;
  added: number;
  removed: number;
}

/** Kind-specific fields; each kind sets only its own. */
export interface SessionItemDetail {
  cwd?: string | null;
  userShell?: boolean;
  server?: string | null;
  app?: string | null;
  /** True for MCP tool calls, as opposed to built-in or dynamic tools. */
  mcp?: boolean;
  /** The server's read-only claim for the tool; `false` means it may change something. */
  readOnly?: boolean | null;
  plugin?: string | null;
  files?: SessionFileEdit[];
  images?: string[];
  skills?: string[];
  path?: string | null;
  generated?: boolean;
  threadIds?: string[];
  action?: string | null;
  model?: string | null;
}

export interface SessionItem {
  id: string;
  /** 1-based index into the transcript's turns. */
  turn: number;
  kind: SessionItemKind;
  createdAt: number | null;
  durationMs: number | null;
  status: string | null;
  exitCode: number | null;
  failed: boolean;
  title: string;
  text: string | null;
  phase: string | null;
  nextCursor: string | null;
  hasBody: boolean;
  detail: SessionItemDetail;
}

export interface SessionTranscript {
  session: SessionSummary;
  meta: SessionMeta;
  turns: SessionTurn[];
  items: SessionItem[];
  source: "history" | "log" | "unavailable";
  rolloutPath: string | null;
  fork: SessionFork | null;
  notices: string[];
}

export interface McpToolUsage {
  name: string;
  calls: number;
  failed: number;
  /** `null` when the agent does not record read-only hints (Claude Code). */
  writes: number | null;
}

export interface McpSessionUse {
  agent: Agent;
  /** Codex thread id or Claude Code session id. */
  sessionId: string;
  title: string;
  project: string | null;
  /** Claude Code transcript file; Codex sessions open in the session viewer instead. */
  transcript: string | null;
  calls: number;
  lastUsed: number;
}

export interface McpServerUsage {
  agent: Agent;
  /** Codex: the configured name. Claude Code: the normalized name, e.g. `plugin_github_github`. */
  server: string;
  /** Connector name, such as "Linear": Codex `codex_apps` calls and claude.ai connectors. */
  app: string | null;
  pluginId: string | null;
  calls: number;
  failed: number;
  /** Calls to tools that do not declare themselves read-only; `null` when not recorded. */
  writes: number | null;
  sessions: number;
  lastUsed: number;
  tools: McpToolUsage[];
  recent: McpSessionUse[];
}

export interface McpUsageSource {
  agent: Agent;
  available: boolean;
  sessions: number;
  readSessions: number;
  /** Last write of the stalest history file, for agents that delete old history. */
  oldest: number | null;
}

export interface McpUsageReport {
  days: number;
  since: number;
  sources: McpUsageSource[];
  servers: McpServerUsage[];
  warnings: string[];
}

export interface ProjectRef {
  root: string;
  trackedBy: Agent[];
  exists: boolean;
}

export interface Warning {
  file: string | null;
  message: string;
}

export interface HomesInfo {
  home: string;
  claudeDir: string;
  claudeState: string;
  codexHome: string;
  agentsDir: string;
  sandbox: boolean;
  readOnly: boolean;
}

export interface Snapshot {
  generatedAt: string;
  homes: HomesInfo | null;
  skills: Skill[];
  mcpServers: McpServer[];
  plugins: Plugin[];
  subagents: SubAgent[];
  commands: SlashCommand[];
  hooks: HookEvent[];
  automations: Automation[];
  memories: MemoryFile[];
  dupGroups: DuplicateGroup[];
  projects: ProjectRef[];
  warnings: Warning[];
  fileHashes: Record<string, string>;
  scanMillis: number;
}

export type Language = "json" | "toml" | "markdown" | "yaml" | "text";

export interface FileText {
  path: string;
  text: string;
  hash: string;
  mtimeMs: number;
  mode: number;
  language: Language;
}

/** A top-level text value of a TOML file, read together with the hash of the same read. */
export interface TomlText {
  path: string;
  key: string;
  /** `null` when the file doesn't set the key. */
  value: string | null;
  hash: string;
}

export interface CodexSettings {
  path: string;
  hash: string;
  mode: number;
  values: JsonMap;
  providerNames: string[];
  permissionProfiles: string[];
  namedPermissions: boolean;
  legacyMemoryStoreAbsent: boolean;
  unsupportedPaths: string[][];
}

export interface CodexSettingChange {
  path: string[];
  value: JsonValue;
}

export interface FrontmatterChange {
  key: string;
  value: JsonValue | null;
}

export type Mutation =
  | { type: "jsonSet"; pointer: string; value: JsonValue }
  | { type: "jsonDelete"; pointer: string }
  | { type: "tomlSet"; path: string[]; value: JsonValue }
  | { type: "tomlDelete"; path: string[] }
  | { type: "tomlSkillsConfig"; skillPath: string; skillName: string | null; enabled: boolean }
  | { type: "tomlAutomation"; patch: JsonValue }
  | { type: "tomlText"; key: string; value: string }
  | { type: "frontmatter"; changes: FrontmatterChange[]; body: string | null }
  | { type: "codexSkillPolicy"; allowImplicitInvocation: boolean }
  | { type: "rawText" }
  | { type: "createFile" }
  | { type: "deleteFile" };

export interface ExtraFile {
  path: string;
  text: string;
  mode: number | null;
}

export interface WritePlan {
  paired?: WritePlan;
  path: string;
  sourcePath?: string | null;
  sourceTarget?: string | null;
  baseHash: string | null;
  newText: string | null;
  unifiedDiff: string;
  mode: number | null;
  warnings: string[];
  extraFiles: ExtraFile[];
  mutation: Mutation;
  description: string;
}

export interface ApplyResult {
  path: string;
  newHash: string | null;
  backupPath: string | null;
}

export interface BackupInfo {
  id: string;
  path: string;
  originalPath: string;
  createdAt: string;
  size: number;
}

export interface AppSettings {
  editorCommand: string | null;
  codexBinary: string | null;
  backupLimit: number;
  extraSkillRoots: string[];
  theme: "system" | "light" | "dark";
  showAgentsDirSkills: boolean;
  showMissingProjects: boolean;
}

export interface DirEntryInfo {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

export type ErrorCode =
  | "io"
  | "parse"
  | "externalChange"
  | "readOnly"
  | "notFound"
  | "invalidInput"
  | "conflict";

export interface AppError {
  code: ErrorCode;
  message: string;
  path?: string;
}

// ---------------------------------------------------------------------------
// Load map: what an agent would load when started in one folder
// ---------------------------------------------------------------------------

/** Where a source lives: the user's home, the project's folders, or the agent itself. */
export type LoadScope = "global" | "repo" | "builtIn";

export type LoadSourceKind = "sent" | "replaced" | "skipped" | "offPath" | "onDemand" | "untrusted";

export type LoadStatus =
  | "listed"
  | "on"
  | "active"
  | "sent"
  | "byName"
  | "onDemand"
  | "replaced"
  | "notInstalled"
  | "needsApproval"
  | "offByName"
  | "offByPath"
  | "off"
  | "paused"
  | "skipped"
  | "untrusted"
  | "offPath";

export type LoadCombine = "replaced" | "perKey" | "combined" | "alongside" | "used";

export type LoadRole = "developer" | "user" | "system" | "context" | "session" | "compaction";

/**
 * What happens to a group when the agent compacts a long conversation: kept (sent with every
 * request), resent (read or rebuilt again), onDemand (back only when the session needs it) or
 * runs (hooks that run on compaction).
 */
export type LoadAfterRule = "kept" | "resent" | "onDemand" | "runs";

export interface LoadAfter {
  rule: LoadAfterRule;
  text: string;
}

export interface LoadCombineNote {
  rule: LoadCombine;
  text: string;
}

export interface LoadHeading {
  level: number;
  text: string;
}

export interface LoadKey {
  key: string;
  /** Display summary. Values of secret-looking keys are never included. */
  value: string;
}

export type LoadDetail =
  | {
      type: "outline";
      label: string;
      path: string;
      bytes: number;
      lines: number;
      headings: LoadHeading[];
      moreHeadings: number;
      imports: string[];
    }
  | {
      type: "text";
      label: string;
      /** The config key that holds the text, such as `developer_instructions`. */
      key: string | null;
      text: string;
      truncated: boolean;
    }
  | { type: "keys"; label: string; keys: LoadKey[] };

/** The on/off setting that decides whether a source may be sent, such as Codex's `use_memories`. */
export interface LoadSetting {
  key: string;
  on: boolean;
  /** No config file sets it, so this is the agent's own default. */
  byDefault: boolean;
}

export interface LoadSource {
  id: string;
  title: string;
  sub: string;
  scope: LoadScope;
  kind: LoadSourceKind;
  why: string;
  setting: LoadSetting | null;
  combine: LoadCombineNote | null;
  path: string | null;
  detail: LoadDetail[];
}

export interface LoadBudget {
  limit: number;
  parts: number[];
}

export interface LoadGroup {
  id: string;
  title: string;
  sub: string;
  why: string;
  extra: string | null;
  budget: LoadBudget | null;
  sources: LoadSource[];
  /** What happens to this group when the agent compacts. */
  afterCompaction: LoadAfter | null;
  /** After-compaction steps: ids of the groups or cards above that this step sends again. */
  resends: string[];
  /** After-compaction steps: the session decides the content, not files on disk. */
  fromSession: boolean;
}

export interface LoadBand {
  label: string;
  role: LoadRole;
  groups: LoadGroup[];
}

export interface LoadItem {
  id: string;
  kind: EntityKind;
  name: string;
  description: string | null;
  scope: LoadScope;
  status: LoadStatus;
  why: string;
  path: string | null;
  /** The source card this item comes from. */
  sourceId: string | null;
  /** Id of the same entity in the snapshot, when it has one. */
  entityId: string | null;
  detail: LoadDetail[];
}

export interface LoadWarning {
  title: string;
  body: string;
}

export interface LoadStartDir {
  path: string;
  label: string;
}

export interface LoadMap {
  agent: Agent;
  startDir: string;
  /** The project root the agent resolves for `startDir`. */
  projectRoot: string;
  projectName: string;
  /** Codex only: true trusted, false marked untrusted, null no entry. */
  trusted: boolean | null;
  bands: LoadBand[];
  items: LoadItem[];
  warnings: LoadWarning[];
  summary: string;
  notes: string[];
  startDirs: LoadStartDir[];
  startDirsTruncated: boolean;
  defaultSource: string | null;
}

export function isAppError(value: unknown): value is AppError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    typeof (value as { message: unknown }).message === "string"
  );
}
