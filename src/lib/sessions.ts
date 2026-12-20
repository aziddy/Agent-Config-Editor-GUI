import type { SessionItem, SessionSummary, SessionTranscript, SessionTurn } from "./types";

export type LogFilter =
  | "all"
  | "messages"
  | "commands"
  | "mcp"
  | "tools"
  | "files"
  | "images"
  | "agents"
  | "errors";

export const LOG_FILTERS: { value: LogFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "messages", label: "Messages" },
  { value: "commands", label: "Commands" },
  { value: "mcp", label: "MCP" },
  { value: "tools", label: "Tools" },
  { value: "files", label: "Files" },
  { value: "images", label: "Images" },
  { value: "agents", label: "Agents" },
  { value: "errors", label: "Errors" },
];

export function isMcp(item: SessionItem): boolean {
  return item.kind === "tool" && item.detail.mcp === true;
}

/** An MCP call whose tool does not declare itself read-only, so it may have changed something. */
export function isWrite(item: SessionItem): boolean {
  return isMcp(item) && item.detail.readOnly === false;
}

/** The connector for ChatGPT apps (all on `codex_apps`), otherwise the server. */
export function mcpLabel(item: SessionItem): string {
  return item.detail.app ?? item.detail.server ?? "mcp";
}

export interface McpGroup {
  label: string;
  calls: number;
  failed: number;
  writes: number;
}

/** MCP calls per server or connector, busiest first. */
export function mcpGroups(items: SessionItem[]): McpGroup[] {
  const groups = new Map<string, McpGroup>();
  for (const item of items) {
    if (!isMcp(item)) continue;
    const label = mcpLabel(item);
    const group = groups.get(label) ?? { label, calls: 0, failed: 0, writes: 0 };
    group.calls += 1;
    if (item.failed) group.failed += 1;
    if (isWrite(item)) group.writes += 1;
    groups.set(label, group);
  }
  return [...groups.values()].sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label));
}

export function matchesFilter(item: SessionItem, filter: LogFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "messages":
      return item.kind === "user" || item.kind === "assistant" || item.kind === "plan";
    case "commands":
      return item.kind === "command";
    case "mcp":
      return isMcp(item);
    case "tools":
      return (item.kind === "tool" && !isMcp(item)) || item.kind === "search";
    case "files":
      return item.kind === "fileChange";
    case "images":
      return item.kind === "image" || (item.detail.images?.length ?? 0) > 0;
    case "agents":
      return item.kind === "agent";
    case "errors":
      return item.failed;
  }
}

export function filterCounts(items: SessionItem[]): Record<LogFilter, number> {
  const counts = Object.fromEntries(LOG_FILTERS.map(({ value }) => [value, 0])) as Record<LogFilter, number>;
  for (const item of items) {
    for (const { value } of LOG_FILTERS) if (matchesFilter(item, value)) counts[value] += 1;
  }
  return counts;
}

/** Case-insensitive match on what a row shows. */
export function itemMatches(item: SessionItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    item.title.toLowerCase().includes(needle) ||
    (item.text?.toLowerCase().includes(needle) ?? false) ||
    (item.detail.files?.some((file) => file.path.toLowerCase().includes(needle)) ?? false)
  );
}

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function dateGroup(ms: number, now = Date.now()): string {
  const today = startOfDay(now);
  if (ms >= today) return "Today";
  if (ms >= today - DAY) return "Yesterday";
  if (ms >= today - 7 * DAY) return "Previous 7 days";
  if (ms >= today - 30 * DAY) return "Previous 30 days";
  return new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** Keeps the incoming newest-first order. */
export function groupSessions(
  sessions: SessionSummary[],
  now = Date.now(),
): { label: string; sessions: SessionSummary[] }[] {
  const groups: { label: string; sessions: SessionSummary[] }[] = [];
  for (const session of sessions) {
    const label = dateGroup(session.updatedAt, now);
    const last = groups.at(-1);
    if (last?.label === label) last.sessions.push(session);
    else groups.push({ label, sessions: [session] });
  }
  return groups;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatTokens(count: number | null | undefined): string {
  if (count == null) return "";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 1 : 2)}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}k`;
  return String(count);
}

export function basename(path: string | null | undefined): string {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed;
}

export interface ActivityCounts {
  commands: number;
  mcp: number;
  /** Tool calls other than MCP, such as web searches and dynamic tools. */
  tools: number;
  edits: number;
  files: number;
  failed: number;
}

export function activityCounts(items: SessionItem[]): ActivityCounts {
  const files = new Set<string>();
  const counts = { commands: 0, mcp: 0, tools: 0, edits: 0, files: 0, failed: 0 };
  for (const item of items) {
    if (item.kind === "command") counts.commands += 1;
    if (isMcp(item)) counts.mcp += 1;
    else if (item.kind === "tool" || item.kind === "search") counts.tools += 1;
    if (item.kind === "fileChange") {
      counts.edits += 1;
      for (const file of item.detail.files ?? []) files.add(file.path);
    }
    if (item.failed) counts.failed += 1;
  }
  counts.files = files.size;
  return counts;
}

export interface SessionStats extends ActivityCounts {
  durationMs: number | null;
  tokens: number | null;
  peakContext: number | null;
}

export function sessionStats(transcript: SessionTranscript): SessionStats {
  const sum = (values: (number | null)[]) =>
    values.some((value) => value != null)
      ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
      : null;
  const peaks = transcript.turns
    .map((turn) => turn.peakContext)
    .filter((value): value is number => value != null);
  return {
    ...activityCounts(transcript.items),
    durationMs: sum(transcript.turns.map((turn) => turn.durationMs)),
    tokens: sum(transcript.turns.map((turn) => turn.tokens)) ?? transcript.session.tokensUsed,
    peakContext: peaks.length ? Math.max(...peaks) : null,
  };
}

export function turnItems(items: SessionItem[], turn: SessionTurn): SessionItem[] {
  return items.filter((item) => item.turn === turn.index);
}

/** Messages render in the flow; the rest gather into collapsible activity groups. */
export type ChatSegment =
  | { type: "item"; item: SessionItem }
  | { type: "thinking"; durationMs: number; id: string }
  | { type: "activity"; items: SessionItem[]; thinkingMs: number; id: string };

const STANDALONE = new Set(["user", "assistant", "plan", "compaction", "fileChange", "agent"]);

export function chatSegments(items: SessionItem[]): ChatSegment[] {
  const segments: ChatSegment[] = [];
  let pending: SessionItem[] = [];
  const thinking = () => pending.reduce((total, item) => total + (item.durationMs ?? 0), 0);
  const flush = () => {
    const first = pending[0];
    if (first) segments.push({ type: "thinking", durationMs: thinking(), id: first.id });
    pending = [];
  };
  for (const item of items) {
    if (item.kind === "reasoning") {
      pending.push(item);
    } else if (STANDALONE.has(item.kind) || (item.kind === "command" && item.detail.userShell)) {
      flush();
      segments.push({ type: "item", item });
    } else {
      const last = segments.at(-1);
      if (last?.type === "activity") {
        last.items.push(item);
        last.thinkingMs += thinking();
      } else {
        segments.push({ type: "activity", items: [item], thinkingMs: thinking(), id: item.id });
      }
      pending = [];
    }
  }
  flush();
  return segments;
}

function calledLabel(items: SessionItem[]): string | false {
  const groups = mcpGroups(items).map((group) =>
    group.calls > 1 ? `${group.label} ×${group.calls}` : group.label,
  );
  if (groups.length === 0) return false;
  if (groups.length <= 2) return `called ${groups.join(" and ")}`;
  return `called ${groups[0]}, ${groups[1]} and ${groups.length - 2} more`;
}

export function activityLabel(items: SessionItem[]): string {
  const counts = activityCounts(items);
  const images = items.filter((item) => item.kind === "image").length;
  const other = items.length - counts.commands - counts.mcp - counts.tools - images;
  const parts = [
    counts.commands && `Ran ${counts.commands} command${counts.commands === 1 ? "" : "s"}`,
    calledLabel(items),
    counts.tools && `used ${counts.tools} tool${counts.tools === 1 ? "" : "s"}`,
    images && `viewed ${images} image${images === 1 ? "" : "s"}`,
    other > 0 && `${other} other step${other === 1 ? "" : "s"}`,
  ].filter(Boolean) as string[];
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Short tag shown in the log's second column. */
export function logTag(item: SessionItem): string {
  switch (item.kind) {
    case "user":
      return "you";
    case "assistant":
      return item.phase === "final_answer" ? "final" : "codex";
    case "command":
      return item.detail.userShell ? "!sh" : "exec";
    case "tool":
      return isMcp(item) ? "mcp" : "tool";
    case "fileChange":
      return "patch";
    case "image":
      return "image";
    case "agent":
      return "agent";
    case "search":
      return "web";
    case "plan":
      return "plan";
    case "reasoning":
      return "think";
    case "compaction":
      return "ctx";
    case "other":
      return "step";
  }
}

/** One-line text for a log row or copy. */
export function itemLine(item: SessionItem): string {
  if (item.kind === "tool" && item.detail.server && !item.title.includes(".")) {
    return `${item.detail.server}.${item.title}`;
  }
  if (item.kind === "fileChange") {
    return (item.detail.files ?? []).map((file) => basename(file.path)).join(", ") || item.title;
  }
  return item.title;
}

export function resumeCommand(threadId: string): string {
  return `codex resume ${threadId}`;
}
