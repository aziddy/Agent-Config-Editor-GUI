import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, FolderOpen, RefreshCw } from "lucide-react";
import { useState } from "react";
import { AgentBadge } from "@/components/AgentBadge";
import { revealPath } from "@/components/PathActions";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import {
  AGENT_NAMES,
  coverageText,
  formatAgo,
  serverUsage,
  type UsageRow,
  type UsageSource,
  usageRows,
  usageSource,
  useMcpUsage,
  useOpenSession,
} from "@/lib/mcpUsage";
import { useSnapshot } from "@/lib/queries";
import type { Agent, McpServer, McpServerUsage, McpSessionUse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { type McpUsageDays, useUiStore } from "@/state/uiStore";

type WindowValue = "7" | "30" | "90";
const WINDOWS: { value: WindowValue; label: string }[] = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];
const TOOL_PREVIEW = 8;
const WRITE_HINT =
  "Calls to tools that do not declare themselves read-only, so they may have changed something. The server sets this hint; only Codex records it.";
const NO_WRITE_HINT = "Claude Code does not record whether a tool declared itself read-only.";
const ALL_AGENTS: Agent[] = ["claude", "codex"];
const CONNECTOR_APPS: Record<Agent, string> = { claude: "claude.ai", codex: "ChatGPT" };

export function UsageWindowPicker() {
  const days = useUiStore((s) => s.mcpUsageDays);
  const setDays = useUiStore((s) => s.setMcpUsageDays);
  return (
    <Tabs<WindowValue>
      value={String(days) as WindowValue}
      onValueChange={(value) => setDays(Number(value) as McpUsageDays)}
      items={WINDOWS}
      className="p-0.5"
    />
  );
}

function UsageState({ query, agents }: { query: ReturnType<typeof useMcpUsage>; agents: Agent[] }) {
  if (query.isPending) return <p className="text-xs text-muted-foreground">Reading MCP history…</p>;
  if (query.error) return <p className="text-xs text-destructive">{describeError(query.error)}</p>;
  if (!agents.some((agent) => usageSource(query.data, agent)?.available)) {
    return (
      <p className="text-xs text-muted-foreground">
        No {agents.map((agent) => AGENT_NAMES[agent]).join(" or ")} history was found.
        {query.data.warnings.length > 0 && ` ${query.data.warnings.join(" ")}`}
      </p>
    );
  }
  return null;
}

function Coverage({ query, agents }: { query: ReturnType<typeof useMcpUsage>; agents: Agent[] }) {
  const report = query.data;
  if (!report) return null;
  const sources = agents
    .map((agent) => usageSource(report, agent))
    .filter((source) => source?.available)
    .map((source) => source!);
  if (sources.length === 0) return null;
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground">
      {sources.map((source) => (
        <p key={source.agent}>{coverageText(report, source)}</p>
      ))}
    </div>
  );
}

function SessionRow({ session }: { session: McpSessionUse }) {
  const openSession = useOpenSession();
  const project = session.project?.split("/").filter(Boolean).pop();
  const body = (
    <>
      <span className="min-w-0 flex-1 truncate">
        {maskTextSecrets(session.title)}
        {project && <span className="ml-2 text-muted-foreground">{project}</span>}
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {session.calls} call{session.calls === 1 ? "" : "s"}
      </span>
      <span className="w-16 shrink-0 text-right text-muted-foreground">{formatAgo(session.lastUsed)}</span>
    </>
  );
  if (session.agent === "codex") {
    return (
      <button
        type="button"
        title="Open in Codex Sessions"
        onClick={() => openSession(session.sessionId)}
        className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent/50"
      >
        {body}
      </button>
    );
  }
  // The app has no Claude Code session viewer; the transcript can still be found on disk.
  return (
    <div className="flex w-full items-center gap-2 px-2 py-1.5 text-xs">
      {body}
      {session.transcript && (
        <button
          type="button"
          title="Reveal the transcript in the file manager"
          aria-label="Reveal transcript"
          onClick={() => void revealPath(session.transcript!)}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <FolderOpen className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/** Counts, busiest tools and the latest sessions for one server or connector. */
export function McpUsageDetails({ usage }: { usage: McpServerUsage }) {
  const [allTools, setAllTools] = useState(false);
  const tools = allTools ? usage.tools : usage.tools.slice(0, TOOL_PREVIEW);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span>
          <span className="font-medium tabular-nums">{usage.calls}</span>{" "}
          <span className="text-muted-foreground">call{usage.calls === 1 ? "" : "s"}</span>
        </span>
        <span>
          <span className="font-medium tabular-nums">{usage.sessions}</span>{" "}
          <span className="text-muted-foreground">session{usage.sessions === 1 ? "" : "s"}</span>
        </span>
        {usage.failed > 0 && (
          <span className="text-red-700 dark:text-red-400">
            <span className="font-medium tabular-nums">{usage.failed}</span> failed
          </span>
        )}
        {usage.writes != null && usage.writes > 0 && (
          <span className="text-amber-700 dark:text-amber-400" title={WRITE_HINT}>
            <span className="font-medium tabular-nums">{usage.writes}</span> not read-only
          </span>
        )}
        <span className="text-muted-foreground">last used {formatAgo(usage.lastUsed)}</span>
      </div>
      {tools.length > 0 && (
        <div>
          <div className="grid grid-cols-[minmax(0,1fr)_56px_56px] gap-x-2 pb-1 text-[11px] text-muted-foreground">
            <span>Tool</span>
            <span className="text-right">Calls</span>
            <span className="text-right">Failed</span>
          </div>
          <ul className="divide-y border-y text-xs">
            {tools.map((tool) => (
              <li key={tool.name} className="grid grid-cols-[minmax(0,1fr)_56px_56px] gap-x-2 py-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono">{tool.name}</span>
                  {tool.writes != null && tool.writes > 0 && (
                    <span
                      title={WRITE_HINT}
                      className="shrink-0 rounded border border-amber-500/40 px-1 text-[10px] leading-[14px] text-amber-700 dark:text-amber-400"
                    >
                      write
                    </span>
                  )}
                </span>
                <span className="text-right tabular-nums">{tool.calls}</span>
                <span
                  className={cn(
                    "text-right tabular-nums",
                    tool.failed > 0 ? "text-red-700 dark:text-red-400" : "text-muted-foreground",
                  )}
                >
                  {tool.failed || "–"}
                </span>
              </li>
            ))}
          </ul>
          {usage.tools.length > TOOL_PREVIEW && (
            <button
              type="button"
              className="mt-1 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setAllTools((value) => !value)}
            >
              {allTools ? "Show fewer tools" : `Show all ${usage.tools.length} tools`}
            </button>
          )}
        </div>
      )}
      {usage.recent.length > 0 && (
        <div>
          <p className="pb-1 text-[11px] text-muted-foreground">Latest sessions</p>
          <ul className="divide-y rounded border">
            {usage.recent.map((session) => (
              <li key={session.sessionId}>
                <SessionRow session={session} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Usage for a configured server, shown in its detail pane. */
export function McpServerUsageSection({ server }: { server: McpServer }) {
  const days = useUiStore((s) => s.mcpUsageDays);
  const query = useMcpUsage();
  const usage = serverUsage(server, query.data);
  const title = `Usage in ${AGENT_NAMES[server.agent]}`;
  return (
    <section aria-label={title} className="space-y-2.5 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium">{title}</h3>
        <UsageWindowPicker />
      </div>
      <UsageState query={query} agents={[server.agent]} />
      {usage && <McpUsageDetails usage={usage} />}
      {usage === null && (
        <p className="text-xs text-muted-foreground">
          No calls to <span className="font-mono">{server.name}</span> in the last {days} days.
        </p>
      )}
      <Coverage query={query} agents={[server.agent]} />
    </section>
  );
}

const SOURCE_LABELS: Record<UsageSource, string> = {
  configured: "config",
  plugin: "plugin",
  connector: "connector",
  unconfigured: "not in config",
};

function sourceHint(row: UsageRow): string {
  const name = AGENT_NAMES[row.agent];
  switch (row.source) {
    case "configured":
      return `Defined in a ${name} config file`;
    case "plugin":
      return row.detail ? `Provided by the plugin ${row.detail}` : `Provided by a ${name} plugin`;
    case "connector":
      return row.agent === "codex"
        ? "A ChatGPT connector; Codex reaches it through the codex_apps server"
        : "A claude.ai connector";
    case "unconfigured":
      return `${name} called this server, but no config file the app reads defines it now. It may be built into ${name} or its app, or since removed.`;
  }
}

const COLUMNS = "grid grid-cols-[16px_minmax(0,1fr)_60px_56px_52px_52px_68px] items-center gap-x-2";

function OverviewRow({
  row,
  open,
  onToggle,
  onSelect,
}: {
  row: UsageRow;
  open: boolean;
  onToggle: () => void;
  onSelect: (id: string) => void;
}) {
  const usage = row.usage;
  const linked = row.entityId != null;
  const expandable = !linked && usage != null;
  return (
    <li className={cn(!usage && "text-muted-foreground")}>
      <button
        type="button"
        disabled={!linked && !expandable}
        aria-expanded={expandable ? open : undefined}
        title={linked ? "Show this server's settings and usage" : undefined}
        onClick={() => (linked ? onSelect(row.entityId!) : onToggle())}
        className={cn(
          COLUMNS,
          "w-full px-2 py-1.5 text-left text-xs hover:bg-accent/50 disabled:hover:bg-transparent",
        )}
      >
        <span className="text-muted-foreground">
          {expandable && (open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />)}
        </span>
        <span className="min-w-0">
          <span className={cn("block truncate", linked && "font-medium")}>{row.label}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <AgentBadge agent={row.agent} />
            <span className="truncate" title={sourceHint(row)}>
              {SOURCE_LABELS[row.source]}
            </span>
          </span>
        </span>
        <span className="text-right tabular-nums">{usage ? usage.sessions : "–"}</span>
        <span className="text-right tabular-nums">{usage ? usage.calls : "–"}</span>
        <span
          className={cn("text-right tabular-nums", usage?.failed ? "text-red-700 dark:text-red-400" : "")}
        >
          {usage?.failed || "–"}
        </span>
        <span
          className={cn("text-right tabular-nums", usage?.writes ? "text-amber-700 dark:text-amber-400" : "")}
          title={usage && usage.writes == null ? NO_WRITE_HINT : WRITE_HINT}
        >
          {usage?.writes || "–"}
        </span>
        <span className="text-right">{usage ? formatAgo(usage.lastUsed) : "unused"}</span>
      </button>
      {open && usage && (
        <div className="border-t bg-muted/20 px-8 py-3">
          <McpUsageDetails usage={usage} />
        </div>
      )}
    </li>
  );
}

/** Every MCP server and connector the agents called, shown on the MCP page before a server is selected. */
export function McpUsageOverview() {
  const query = useMcpUsage();
  const snapshot = useSnapshot();
  const select = useUiStore((s) => s.select);
  const days = useUiStore((s) => s.mcpUsageDays);
  const agentFilter = useUiStore((s) => s.agentFilter);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const agents: Agent[] = agentFilter === "claude" || agentFilter === "codex" ? [agentFilter] : ALL_AGENTS;
  const available = agents.some((agent) => usageSource(query.data, agent)?.available);
  // Sources come from the scanned config, so wait for it rather than call everything unconfigured.
  const rows =
    query.data && available && snapshot.data
      ? usageRows(query.data, snapshot.data.mcpServers).filter((row) => agents.includes(row.agent))
      : [];
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-sm font-semibold">MCP usage</h2>
          <UsageWindowPicker />
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            disabled={query.isFetching}
            onClick={() => void queryClient.invalidateQueries({ queryKey: ["mcpUsage"] })}
          >
            <RefreshCw className={cn("h-3 w-3", query.isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Every MCP call {agents.map((agent) => AGENT_NAMES[agent]).join(" and ")} recorded in the last {days}{" "}
          days, by server, and by connector for {agents.map((agent) => CONNECTOR_APPS[agent]).join(" and ")}{" "}
          apps. Select a configured server for its settings.
        </p>
        <UsageState query={query} agents={agents} />
        {available && !snapshot.data && (
          <p className="text-xs text-muted-foreground">Reading configuration…</p>
        )}
        {available && snapshot.data && (
          <>
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">No MCP servers are configured or used.</p>
            ) : (
              <div className="rounded-md border">
                <div className={cn(COLUMNS, "border-b px-2 py-1.5 text-[11px] text-muted-foreground")}>
                  <span />
                  <span>Server</span>
                  <span className="text-right">Sessions</span>
                  <span className="text-right">Calls</span>
                  <span className="text-right">Failed</span>
                  <span className="text-right" title={WRITE_HINT}>
                    Writes
                  </span>
                  <span className="text-right">Last used</span>
                </div>
                <ul className="divide-y">
                  {rows.map((row) => (
                    <OverviewRow
                      key={row.key}
                      row={row}
                      open={open === row.key}
                      onToggle={() => setOpen((current) => (current === row.key ? null : row.key))}
                      onSelect={(id) => void select(id)}
                    />
                  ))}
                </ul>
              </div>
            )}
            <Coverage query={query} agents={agents} />
          </>
        )}
      </div>
    </div>
  );
}
