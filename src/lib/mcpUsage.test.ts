import { describe, expect, it } from "vitest";
import {
  coverageText,
  formatAgo,
  recordedServerName,
  serverUsage,
  usageRows,
  usageSummary,
} from "./mcpUsage";
import type { McpServer, McpServerUsage, McpUsageReport, McpUsageSource } from "./types";

const DAY = 86_400_000;

function usage(server: string, extra: Partial<McpServerUsage> = {}): McpServerUsage {
  return {
    agent: "codex",
    server,
    app: null,
    pluginId: null,
    calls: 1,
    failed: 0,
    writes: 0,
    sessions: 1,
    lastUsed: 0,
    tools: [],
    recent: [],
    ...extra,
  };
}

function server(name: string, extra: Partial<McpServer> = {}): McpServer {
  const agent = extra.agent ?? "codex";
  return {
    id: `${agent}:${name}`,
    name,
    agent,
    scope: { type: "user" },
    origin: {
      agent,
      scope: { type: "user" },
      file: "/home/.codex/config.toml",
      locator: { type: "tomlPath", path: ["mcp_servers", name] },
    },
    transport: { type: "stdio", command: name, args: [], env: {}, cwd: null },
    enabled: { enabled: true, editable: true, toggle: null, reason: null },
    startupTimeoutSec: null,
    toolTimeoutSec: null,
    fromPlugin: null,
    extra: {},
    runtime: null,
    needsAuth: false,
    dupGroup: null,
    ...extra,
  };
}

function source(agent: McpUsageSource["agent"], extra: Partial<McpUsageSource> = {}): McpUsageSource {
  return { agent, available: true, sessions: 10, readSessions: 9, oldest: null, ...extra };
}

const report: McpUsageReport = {
  days: 30,
  since: 0,
  sources: [source("claude"), source("codex")],
  warnings: [],
  servers: [
    usage("codex_apps", { app: "Linear", calls: 12 }),
    usage("chrome-devtools", { calls: 8 }),
    usage("claude-in-chrome", { agent: "claude", calls: 6, writes: null }),
    usage("cua_repl", { pluginId: "unified-computer-use@openai-bundled", calls: 3 }),
    usage("plugin_github_github", { agent: "claude", calls: 3, writes: null }),
    usage("claude_ai_Google_Drive", { agent: "claude", app: "Google Drive", calls: 2, writes: null }),
    usage("old-server", { calls: 2 }),
    usage("plugin_gone_server", { agent: "claude", calls: 1, writes: null }),
    usage("codex_apps", { calls: 1 }),
  ],
};

const servers = [
  server("chrome-devtools"),
  server("knox_manage"),
  server("cloudflare-api", { fromPlugin: "cloudflare@openai-curated-remote" }),
  server("github", { agent: "claude", fromPlugin: "github@claude-plugins-official" }),
  server("my docs", { agent: "claude" }),
];

describe("MCP usage rows", () => {
  it("labels connectors, plugins and servers missing from the config, then unused ones", () => {
    const rows = usageRows(report, servers);
    expect(rows.map((row) => [row.agent, row.label, row.source, row.entityId])).toEqual([
      ["codex", "Linear", "connector", null],
      ["codex", "chrome-devtools", "configured", "codex:chrome-devtools"],
      ["claude", "claude-in-chrome", "unconfigured", null],
      ["codex", "cua_repl", "plugin", null],
      ["claude", "github", "plugin", "claude:github"],
      ["claude", "Google Drive", "connector", null],
      ["codex", "old-server", "unconfigured", null],
      ["claude", "plugin_gone_server", "plugin", null],
      ["codex", "codex_apps", "connector", null],
      ["claude", "my docs", "configured", "claude:my docs"],
      ["codex", "cloudflare-api", "plugin", "codex:cloudflare-api"],
      ["codex", "knox_manage", "configured", "codex:knox_manage"],
    ]);
    expect(rows[3]!.detail).toBe("unified-computer-use@openai-bundled");
    expect(rows.at(-1)!.usage).toBeNull();
  });

  it("leaves out configured servers of an agent without history", () => {
    const codexOnly = { ...report, sources: [source("claude", { available: false }), source("codex")] };
    expect(usageRows(codexOnly, servers).some((row) => row.label === "my docs")).toBe(false);
  });
});

describe("matching configured servers", () => {
  it("uses the name each agent records", () => {
    expect(recordedServerName(servers[0]!)).toBe("chrome-devtools");
    expect(recordedServerName(servers[3]!)).toBe("plugin_github_github");
    expect(recordedServerName(servers[4]!)).toBe("my_docs");
    expect(recordedServerName(server("x", { agent: "claude", fromPlugin: "customer-support@market" }))).toBe(
      "plugin_customer-support_x",
    );
  });

  it("finds usage for both agents, and nothing without a report or history", () => {
    expect(serverUsage(servers[0]!, report)?.calls).toBe(8);
    expect(serverUsage(servers[1]!, report)).toBeNull();
    expect(serverUsage(servers[3]!, report)?.calls).toBe(3);
    expect(serverUsage(servers[0]!, undefined)).toBeUndefined();
    const noClaude = { ...report, sources: [source("codex")] };
    expect(serverUsage(servers[3]!, noClaude)).toBeUndefined();
    // A Claude server never matches a Codex server of the same name.
    expect(serverUsage(server("chrome-devtools", { agent: "claude" }), report)).toBeNull();
  });
});

describe("usage text", () => {
  const now = Date.UTC(2026, 11, 20, 12);

  it("summarizes a row", () => {
    expect(usageSummary(null, 30, now)).toBe("unused · 30d");
    expect(usageSummary(undefined, 30, now)).toBeNull();
    expect(usageSummary(usage("x", { sessions: 3, lastUsed: now - 2 * DAY }), 30, now)).toBe(
      "3 sessions · 2d ago",
    );
    expect(formatAgo(now - 30_000, now)).toBe("just now");
    expect(formatAgo(now - 5 * 3_600_000, now)).toBe("5h ago");
  });

  it("explains coverage, including Claude Code's transcript cleanup", () => {
    const window = { ...report, days: 90, since: now - 90 * DAY };
    expect(coverageText(window, source("codex"))).toBe(
      "Codex: 9 of 10 sessions updated in the last 90 days, as indexed in Codex's history.",
    );
    const claude = coverageText(
      window,
      source("claude", { sessions: 4, readSessions: 4, oldest: now - 25 * DAY }),
    );
    expect(claude).toContain("Claude Code: 4 sessions with transcripts written in the last 90 days.");
    expect(claude).toContain("cleanupPeriodDays");
    const recent = coverageText(
      { ...window, days: 7, since: now - 7 * DAY },
      source("claude", { sessions: 1, readSessions: 1, oldest: now - 25 * DAY }),
    );
    expect(recent).toBe("Claude Code: 1 session with transcripts written in the last 7 days.");
  });
});
