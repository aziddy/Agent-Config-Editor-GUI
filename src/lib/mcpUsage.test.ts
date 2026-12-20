import { describe, expect, it } from "vitest";
import { formatAgo, serverUsage, usageRows, usageSummary } from "./mcpUsage";
import type { McpServer, McpServerUsage, McpUsageReport } from "./types";

function usage(server: string, extra: Partial<McpServerUsage> = {}): McpServerUsage {
  return {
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
  return {
    id: `codex:${name}`,
    name,
    agent: "codex",
    scope: { type: "user" },
    origin: {
      agent: "codex",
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

const report: McpUsageReport = {
  days: 30,
  since: 0,
  sessions: 10,
  indexedSessions: 9,
  available: true,
  warnings: [],
  servers: [
    usage("codex_apps", { app: "Linear", calls: 12 }),
    usage("chrome-devtools", { calls: 8 }),
    usage("cua_repl", { pluginId: "unified-computer-use@openai-bundled", calls: 3 }),
    usage("old-server", { calls: 2 }),
    usage("codex_apps", { calls: 1 }),
  ],
};

describe("MCP usage rows", () => {
  const servers = [
    server("chrome-devtools"),
    server("knox_manage"),
    server("cloudflare-api", { fromPlugin: "cloudflare@openai-curated-remote" }),
    server("linear", { agent: "claude", id: "claude:linear" }),
  ];

  it("labels connectors, plugins and servers missing from the config, then unused ones", () => {
    const rows = usageRows(report, servers);
    expect(rows.map((row) => [row.label, row.source, row.entityId])).toEqual([
      ["Linear", "connector", null],
      ["chrome-devtools", "configured", "codex:chrome-devtools"],
      ["cua_repl", "plugin", null],
      ["old-server", "unconfigured", null],
      ["codex_apps", "connector", null],
      ["cloudflare-api", "plugin", "codex:cloudflare-api"],
      ["knox_manage", "configured", "codex:knox_manage"],
    ]);
    expect(rows[2]!.detail).toBe("unified-computer-use@openai-bundled");
    expect(rows.at(-2)!.usage).toBeNull();
  });

  it("matches only Codex servers, by configured name", () => {
    expect(serverUsage(servers[0]!, report)?.calls).toBe(8);
    expect(serverUsage(servers[1]!, report)).toBeNull();
    expect(serverUsage(servers[3]!, report)).toBeUndefined();
    expect(serverUsage(servers[0]!, undefined)).toBeUndefined();
    expect(serverUsage(servers[0]!, { ...report, available: false })).toBeUndefined();
  });

  it("summarizes a row", () => {
    const now = Date.UTC(2026, 11, 20, 12);
    expect(usageSummary(null, 30, now)).toBe("unused · 30d");
    expect(usageSummary(undefined, 30, now)).toBeNull();
    expect(usageSummary(usage("x", { sessions: 3, lastUsed: now - 2 * 86_400_000 }), 30, now)).toBe(
      "3 sessions · 2d ago",
    );
    expect(formatAgo(now - 30_000, now)).toBe("just now");
    expect(formatAgo(now - 5 * 3_600_000, now)).toBe("5h ago");
  });
});
