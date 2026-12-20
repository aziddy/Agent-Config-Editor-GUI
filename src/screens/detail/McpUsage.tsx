import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import {
  formatAgo,
  serverUsage,
  type UsageRow,
  type UsageSource,
  usageRows,
  useMcpUsage,
  useOpenSession,
} from "@/lib/mcpUsage";
import { useSnapshot } from "@/lib/queries";
import type { McpServer, McpServerUsage, McpUsageReport } from "@/lib/types";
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
  "Calls to tools that do not declare themselves read-only, so they may have changed something. The server sets this, not Codex.";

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

function coverage(report: McpUsageReport): string {
  return `From ${report.indexedSessions} of ${report.sessions} Codex sessions updated in the last ${report.days} days that Codex's history has indexed.`;
}

function UsageState({ query }: { query: ReturnType<typeof useMcpUsage> }) {
  if (query.isPending) return <p className="text-xs text-muted-foreground">Reading Codex history…</p>;
  if (query.error) return <p className="text-xs text-destructive">{describeError(query.error)}</p>;
  if (!query.data.available) {
    return (
      <p className="text-xs text-muted-foreground">
        Codex's indexed history is not available.
        {query.data.warnings.length > 0 && ` ${query.data.warnings.join(" ")}`}
      </p>
    );
  }
  return null;
}

/** Counts, busiest tools and the latest sessions for one server or connector. */
export function McpUsageDetails({ usage }: { usage: McpServerUsage }) {
  const openSession = useOpenSession();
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
        {usage.writes > 0 && (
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
                  {tool.writes > 0 && (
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
              <li key={session.threadId}>
                <button
                  type="button"
                  title="Open in Codex Sessions"
                  onClick={() => openSession(session.threadId)}
                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent/50"
                >
                  <span className="min-w-0 flex-1 truncate">{maskTextSecrets(session.title)}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {session.calls} call{session.calls === 1 ? "" : "s"}
                  </span>
                  <span className="w-16 shrink-0 text-right text-muted-foreground">
                    {formatAgo(session.lastUsed)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Usage for a configured Codex server, shown in its detail pane. */
export function McpServerUsageSection({ server }: { server: McpServer }) {
  const days = useUiStore((s) => s.mcpUsageDays);
  const query = useMcpUsage(server.agent === "codex");
  if (server.agent !== "codex") return null;
  const usage = serverUsage(server, query.data);
  return (
    <section aria-label="Usage in Codex" className="space-y-2.5 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium">Usage in Codex</h3>
        <UsageWindowPicker />
      </div>
      <UsageState query={query} />
      {usage && <McpUsageDetails usage={usage} />}
      {usage === null && (
        <p className="text-xs text-muted-foreground">
          No calls to <span className="font-mono">{server.name}</span> in the last {days} days.
        </p>
      )}
      {query.data?.available && <p className="text-[11px] text-muted-foreground">{coverage(query.data)}</p>}
    </section>
  );
}

const SOURCE_LABELS: Record<UsageSource, string> = {
  configured: "config",
  plugin: "plugin",
  connector: "connector",
  unconfigured: "not configured",
};

const SOURCE_HINTS: Record<UsageSource, string> = {
  configured: "Defined in a Codex config file",
  plugin: "Provided by a Codex plugin",
  connector: "A ChatGPT connector; Codex reaches it through the codex_apps server",
  unconfigured: "Codex called this server, but no config file the app reads defines it now",
};

const COLUMNS = "grid grid-cols-[16px_minmax(0,1fr)_96px_64px_56px_56px_64px_72px] items-center gap-x-2";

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
        <span className={cn("truncate", linked && "font-medium")}>{row.label}</span>
        <span
          className="truncate text-[11px] text-muted-foreground"
          title={row.detail ?? SOURCE_HINTS[row.source]}
        >
          {SOURCE_LABELS[row.source]}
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
          title={WRITE_HINT}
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

/** Every MCP server and connector Codex called, shown on the MCP page before a server is selected. */
export function McpUsageOverview() {
  const query = useMcpUsage();
  const snapshot = useSnapshot();
  const select = useUiStore((s) => s.select);
  const days = useUiStore((s) => s.mcpUsageDays);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  // Sources come from the scanned config, so wait for it rather than call everything unconfigured.
  const rows = query.data?.available && snapshot.data ? usageRows(query.data, snapshot.data.mcpServers) : [];
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-sm font-semibold">MCP usage in Codex</h2>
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
          Every MCP call Codex recorded in the last {days} days, by server, and by connector for ChatGPT apps.
          Select a configured server for its settings.
        </p>
        <UsageState query={query} />
        {query.data?.available && !snapshot.data && (
          <p className="text-xs text-muted-foreground">Reading configuration…</p>
        )}
        {query.data?.available && snapshot.data && (
          <>
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">No MCP servers are configured or used.</p>
            ) : (
              <div className="rounded-md border">
                <div className={cn(COLUMNS, "border-b px-2 py-1.5 text-[11px] text-muted-foreground")}>
                  <span />
                  <span>Server</span>
                  <span>Source</span>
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
            <p className="text-[11px] text-muted-foreground">{coverage(query.data)}</p>
          </>
        )}
      </div>
    </div>
  );
}
