import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useUiStore } from "@/state/uiStore";
import { rpc } from "./rpc";
import type { Agent, McpServer, McpServerUsage, McpUsageReport, McpUsageSource } from "./types";

/** ChatGPT connectors all run through this Codex server and record their app name. */
export const CONNECTOR_SERVER = "codex_apps";

export function useMcpUsage(enabled = true) {
  const days = useUiStore((s) => s.mcpUsageDays);
  return useQuery({
    queryKey: ["mcpUsage", days],
    queryFn: () => rpc("get_mcp_usage", { days }),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

/** Opens a Codex session in the Sessions screen. */
export function useOpenSession() {
  const setThreadId = useUiStore((s) => s.setSessionThreadId);
  const setNav = useUiStore((s) => s.setNav);
  return useCallback(
    (threadId: string) => {
      setThreadId(threadId);
      void setNav("sessions");
    },
    [setThreadId, setNav],
  );
}

export function usageSource(report: McpUsageReport | undefined, agent: Agent): McpUsageSource | undefined {
  return report?.sources.find((source) => source.agent === agent);
}

export function isConnector(usage: McpServerUsage): boolean {
  return usage.app != null || (usage.agent === "codex" && usage.server === CONNECTOR_SERVER);
}

export function usageLabel(usage: McpServerUsage): string {
  return usage.app ?? usage.server;
}

/** Claude Code's normalization of server names in `mcp__<server>__<tool>`. */
function normalizeClaudeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * The name the agent records for a configured server: Codex keeps the configured name; Claude
 * Code normalizes it and names plugin servers `plugin_<plugin>_<server>`.
 */
export function recordedServerName(server: McpServer): string {
  if (server.agent !== "claude") return server.name;
  if (server.fromPlugin) {
    const plugin = server.fromPlugin.split("@")[0] || server.fromPlugin;
    return `plugin_${normalizeClaudeName(plugin)}_${normalizeClaudeName(server.name)}`;
  }
  return normalizeClaudeName(server.name);
}

/**
 * Usage for a configured server: `undefined` when there is nothing to compare against (no report
 * yet, or no history for its agent), `null` when the window has no calls to it.
 */
export function serverUsage(server: McpServer, report?: McpUsageReport): McpServerUsage | null | undefined {
  if (!report || !usageSource(report, server.agent)?.available) return undefined;
  const name = recordedServerName(server);
  return (
    report.servers.find(
      (usage) => usage.agent === server.agent && !isConnector(usage) && usage.server === name,
    ) ?? null
  );
}

export type UsageSource = "configured" | "plugin" | "connector" | "unconfigured";

export interface UsageRow {
  key: string;
  agent: Agent;
  label: string;
  source: UsageSource;
  /** Plugin id or another hint about where the server comes from. */
  detail: string | null;
  entityId: string | null;
  usage: McpServerUsage | null;
}

function unconfiguredSource(usage: McpServerUsage): UsageSource {
  if (usage.pluginId) return "plugin";
  return usage.agent === "claude" && usage.server.startsWith("plugin_") ? "plugin" : "unconfigured";
}

/**
 * Every server or connector with calls, then configured servers without any, for agents whose
 * history was found.
 */
export function usageRows(report: McpUsageReport, servers: McpServer[]): UsageRow[] {
  const configured = new Map<string, McpServer>();
  for (const server of servers) {
    if (!usageSource(report, server.agent)?.available) continue;
    const key = `${server.agent}:${recordedServerName(server)}`;
    if (!configured.has(key)) configured.set(key, server);
  }
  const rows: UsageRow[] = report.servers.map((usage) => {
    if (isConnector(usage)) {
      return {
        key: `${usage.agent}:app:${usage.server}:${usage.app ?? ""}`,
        agent: usage.agent,
        label: usageLabel(usage),
        source: "connector",
        detail: usage.app ? null : "connector name not recorded",
        entityId: null,
        usage,
      };
    }
    const key = `${usage.agent}:${usage.server}`;
    const server = configured.get(key);
    configured.delete(key);
    return {
      key: `server:${key}`,
      agent: usage.agent,
      label: server?.name ?? usage.server,
      source: server ? (server.fromPlugin ? "plugin" : "configured") : unconfiguredSource(usage),
      detail: server?.fromPlugin ?? usage.pluginId,
      entityId: server?.id ?? null,
      usage,
    };
  });
  const unused = [...configured.entries()]
    .sort(([, a], [, b]) => a.agent.localeCompare(b.agent) || a.name.localeCompare(b.name))
    .map<UsageRow>(([key, server]) => ({
      key: `server:${key}`,
      agent: server.agent,
      label: server.name,
      source: server.fromPlugin ? "plugin" : "configured",
      detail: server.fromPlugin,
      entityId: server.id,
      usage: null,
    }));
  return [...rows, ...unused];
}

export function formatAgo(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

/** Short usage text for a server's row in the list. */
export function usageSummary(usage: McpServerUsage | null | undefined, days: number, now = Date.now()) {
  if (usage === undefined) return null;
  if (usage === null) return `unused · ${days}d`;
  return `${usage.sessions} session${usage.sessions === 1 ? "" : "s"} · ${formatAgo(usage.lastUsed, now)}`;
}

export const AGENT_NAMES: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };

/** What one agent's history covered in the report's window. */
export function coverageText(report: McpUsageReport, source: McpUsageSource): string {
  const name = AGENT_NAMES[source.agent];
  if (!source.available) return `${name}: no history found.`;
  if (source.agent === "codex") {
    return `${name}: ${source.readSessions} of ${source.sessions} sessions updated in the last ${report.days} days, as indexed in Codex's history.`;
  }
  let text = `${name}: ${source.sessions} session${source.sessions === 1 ? "" : "s"} with transcripts written in the last ${report.days} days.`;
  if (source.readSessions < source.sessions)
    text += ` ${source.sessions - source.readSessions} could not be read.`;
  if (source.oldest != null && source.oldest > report.since) {
    text += ` Its history only reaches back to ${new Date(source.oldest).toLocaleDateString()}: Claude Code deletes transcripts left unchanged for cleanupPeriodDays (30 days by default).`;
  }
  return text;
}
