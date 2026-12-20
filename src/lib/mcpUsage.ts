import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useUiStore } from "@/state/uiStore";
import { rpc } from "./rpc";
import type { McpServer, McpServerUsage, McpUsageReport } from "./types";

/** ChatGPT connectors all run through this server and record their app name. */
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

export function isConnector(usage: McpServerUsage): boolean {
  return usage.app != null || usage.server === CONNECTOR_SERVER;
}

export function usageLabel(usage: McpServerUsage): string {
  return usage.app ?? usage.server;
}

/**
 * Usage for a configured server: `undefined` when it does not apply (not a Codex server, or no
 * report yet), `null` when the window has no calls. Codex records the configured name.
 */
export function serverUsage(server: McpServer, report?: McpUsageReport): McpServerUsage | null | undefined {
  if (server.agent !== "codex" || !report?.available) return undefined;
  return report.servers.find((usage) => !isConnector(usage) && usage.server === server.name) ?? null;
}

export type UsageSource = "configured" | "plugin" | "connector" | "unconfigured";

export interface UsageRow {
  key: string;
  label: string;
  source: UsageSource;
  /** Plugin id or another hint about where the server comes from. */
  detail: string | null;
  entityId: string | null;
  usage: McpServerUsage | null;
}

/** Every server or connector with calls, then configured Codex servers without any. */
export function usageRows(report: McpUsageReport, servers: McpServer[]): UsageRow[] {
  const configured = new Map<string, McpServer>();
  for (const server of servers) {
    if (server.agent === "codex" && !configured.has(server.name)) configured.set(server.name, server);
  }
  const rows: UsageRow[] = report.servers.map((usage) => {
    if (isConnector(usage)) {
      return {
        key: `app:${usage.server}:${usage.app ?? ""}`,
        label: usageLabel(usage),
        source: "connector",
        detail: usage.app ? null : "connector name not recorded",
        entityId: null,
        usage,
      };
    }
    const server = configured.get(usage.server);
    configured.delete(usage.server);
    return {
      key: `server:${usage.server}`,
      label: usage.server,
      source: server
        ? server.fromPlugin
          ? "plugin"
          : "configured"
        : usage.pluginId
          ? "plugin"
          : "unconfigured",
      detail: server?.fromPlugin ?? usage.pluginId,
      entityId: server?.id ?? null,
      usage,
    };
  });
  const unused = [...configured.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map<UsageRow>((server) => ({
      key: `server:${server.name}`,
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
