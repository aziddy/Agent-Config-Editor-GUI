import { describe, expect, it } from "vitest";
import {
  activityLabel,
  chatSegments,
  dateGroup,
  filterCounts,
  formatDuration,
  formatTokens,
  groupSessions,
  isWrite,
  itemLine,
  itemMatches,
  logTag,
  matchesFilter,
  mcpGroups,
  sessionStats,
} from "./sessions";
import type { SessionItem, SessionSummary, SessionTranscript } from "./types";

function item(id: string, kind: SessionItem["kind"], extra: Partial<SessionItem> = {}): SessionItem {
  return {
    id,
    turn: 1,
    kind,
    createdAt: null,
    durationMs: null,
    status: null,
    exitCode: null,
    failed: false,
    title: id,
    text: null,
    phase: null,
    nextCursor: null,
    hasBody: false,
    detail: {},
    ...extra,
  };
}

function summary(threadId: string, updatedAt: number): SessionSummary {
  return {
    threadId,
    title: threadId,
    preview: null,
    cwd: null,
    gitBranch: null,
    model: null,
    reasoningEffort: null,
    threadSource: "user",
    createdAt: updatedAt,
    updatedAt,
    tokensUsed: null,
    archived: false,
    cliVersion: null,
    agentNickname: null,
    agentRole: null,
    parentThreadId: null,
    forkedFrom: null,
  };
}

describe("session log filters", () => {
  const items = [
    item("prompt", "user", { detail: { images: ["/tmp/shot.png"] } }),
    item("answer", "assistant", { phase: "final_answer" }),
    item("ls", "command", { exitCode: 0 }),
    item("bad", "command", { exitCode: 2, failed: true }),
    item("issue", "tool", { detail: { server: "codex_apps", mcp: true }, title: "linear.get_issue" }),
    item("patch", "fileChange", {
      detail: { files: [{ path: "/r/a.ts", kind: "update", movePath: null, added: 1, removed: 0 }] },
    }),
    item("agent", "agent"),
    item("think", "reasoning", { durationMs: 4000 }),
  ];

  it("counts each kind and every failure", () => {
    expect(filterCounts(items)).toEqual({
      all: 8,
      messages: 2,
      commands: 2,
      mcp: 1,
      tools: 0,
      files: 1,
      images: 1,
      agents: 1,
      errors: 1,
    });
    expect(items.filter((entry) => matchesFilter(entry, "errors")).map((entry) => entry.id)).toEqual(["bad"]);
  });

  it("matches titles, text and edited paths without case", () => {
    expect(itemMatches(items[4]!, "LINEAR")).toBe(true);
    expect(itemMatches(items[5]!, "a.ts")).toBe(true);
    expect(itemMatches(item("x", "assistant", { text: "Fixed the Flaky test" }), "flaky")).toBe(true);
    expect(itemMatches(items[2]!, "  ")).toBe(true);
    expect(itemMatches(items[2]!, "missing")).toBe(false);
  });

  it("tags rows like the dense log design", () => {
    expect(items.map(logTag)).toEqual(["you", "final", "exec", "exec", "mcp", "patch", "agent", "think"]);
    expect(logTag(item("sh", "command", { detail: { userShell: true } }))).toBe("!sh");
    expect(itemLine(item("t", "tool", { title: "get_issue", detail: { server: "linear" } }))).toBe(
      "linear.get_issue",
    );
    expect(itemLine(items[5]!)).toBe("a.ts");
  });
});

describe("chat segments", () => {
  it("groups consecutive activity and folds reasoning into it", () => {
    const segments = chatSegments([
      item("u", "user"),
      item("r1", "reasoning", { durationMs: 2000 }),
      item("c1", "command"),
      item("r2", "reasoning", { durationMs: 3000 }),
      item("t1", "tool"),
      item("a", "assistant"),
      item("r3", "reasoning", { durationMs: 5000 }),
      item("f", "fileChange"),
      item("s", "command", { detail: { userShell: true } }),
      item("r4", "reasoning", { durationMs: 1000 }),
    ]);
    expect(
      segments.map((segment) =>
        segment.type === "item"
          ? segment.item.id
          : segment.type === "activity"
            ? `group:${segment.items.map((entry) => entry.id).join(",")}:${segment.thinkingMs}`
            : `thinking:${segment.durationMs}`,
      ),
    ).toEqual(["u", "group:c1,t1:5000", "a", "thinking:5000", "f", "s", "thinking:1000"]);
  });

  it("describes a group by what it ran", () => {
    expect(activityLabel([item("a", "command"), item("b", "command"), item("c", "tool")])).toBe(
      "Ran 2 commands, used 1 tool",
    );
    expect(activityLabel([item("a", "image"), item("b", "other")])).toBe("Viewed 1 image, 1 other step");
  });
});

describe("session formatting", () => {
  it("formats durations and token counts compactly", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(450)).toBe("450ms");
    expect(formatDuration(44_268)).toBe("44s");
    expect(formatDuration(2_655_573)).toBe("44m 16s");
    expect(formatDuration(7_192_538)).toBe("1h 59m");
    expect(formatTokens(812)).toBe("812");
    expect(formatTokens(245_698)).toBe("246k");
    expect(formatTokens(1_182_743)).toBe("1.18M");
    expect(formatTokens(36_480_000)).toBe("36.5M");
  });

  it("groups sessions by day while keeping newest-first order", () => {
    const now = new Date(2026, 11, 20, 15, 0).getTime();
    const hour = 60 * 60 * 1000;
    const sessions = [
      summary("today", now - hour),
      summary("yesterday", now - 20 * hour),
      summary("week", now - 4 * 24 * hour),
      summary("month", now - 20 * 24 * hour),
      summary("old", new Date(2026, 5, 3).getTime()),
    ];
    expect(groupSessions(sessions, now).map((group) => [group.label, group.sessions.length])).toEqual([
      ["Today", 1],
      ["Yesterday", 1],
      ["Previous 7 days", 1],
      ["Previous 30 days", 1],
      [dateGroup(new Date(2026, 5, 3).getTime(), now), 1],
    ]);
  });

  it("sums turn usage and falls back to the thread total", () => {
    const transcript: SessionTranscript = {
      session: { ...summary("s", 0), tokensUsed: 99 },
      meta: {
        model: null,
        reasoningEffort: null,
        cliVersion: null,
        originator: null,
        sandbox: null,
        approvalPolicy: null,
        contextWindow: null,
        gitSha: null,
      },
      turns: [
        {
          id: "a",
          index: 1,
          status: "completed",
          startedAt: 0,
          durationMs: 1000,
          tokens: 10,
          peakContext: 7,
          finalItemId: null,
          shell: false,
        },
        {
          id: "b",
          index: 2,
          status: "completed",
          startedAt: 0,
          durationMs: 47,
          tokens: null,
          peakContext: null,
          finalItemId: null,
          shell: true,
        },
      ],
      items: [item("c", "command", { failed: true }), item("p", "fileChange", { detail: { files: [] } })],
      source: "history",
      rolloutPath: null,
      fork: null,
      notices: [],
    };
    expect(sessionStats(transcript)).toMatchObject({
      durationMs: 1047,
      tokens: 10,
      peakContext: 7,
      commands: 1,
      failed: 1,
      edits: 1,
    });
    transcript.turns.forEach((turn) => {
      turn.tokens = null;
    });
    expect(sessionStats(transcript).tokens).toBe(99);
  });
});

describe("MCP calls", () => {
  const linear = (id: string, extra: Partial<SessionItem> = {}) =>
    item(id, "tool", {
      title: "linear.get_issue",
      detail: { server: "codex_apps", app: "Linear", mcp: true, readOnly: true },
      ...extra,
    });
  const items = [
    linear("l1"),
    linear("l2", {
      failed: true,
      title: "linear.save_issue",
      detail: { server: "codex_apps", app: "Linear", mcp: true, readOnly: false },
    }),
    item("click", "tool", {
      title: "click",
      detail: { server: "chrome-devtools", mcp: true, readOnly: false },
    }),
    item("dyn", "tool", { title: "lookup", detail: { server: "workspace", mcp: false } }),
    item("web", "search"),
    item("ls", "command"),
  ];

  it("groups by connector or server and counts failures and writes", () => {
    expect(mcpGroups(items)).toEqual([
      { label: "Linear", calls: 2, failed: 1, writes: 1 },
      { label: "chrome-devtools", calls: 1, failed: 0, writes: 1 },
    ]);
    expect(items.map(isWrite)).toEqual([false, true, true, false, false, false]);
  });

  it("keeps MCP apart from other tools", () => {
    expect(items.filter((entry) => matchesFilter(entry, "mcp")).map((entry) => entry.id)).toEqual([
      "l1",
      "l2",
      "click",
    ]);
    expect(items.filter((entry) => matchesFilter(entry, "tools")).map((entry) => entry.id)).toEqual([
      "dyn",
      "web",
    ]);
    expect(logTag(items[3]!)).toBe("tool");
    expect(logTag(items[2]!)).toBe("mcp");
  });

  it("names the servers an activity group called", () => {
    expect(activityLabel(items)).toBe("Ran 1 command, called Linear ×2 and chrome-devtools, used 2 tools");
    expect(activityLabel([linear("a"), linear("b"), ...items.slice(2, 3)])).toBe(
      "Called Linear ×2 and chrome-devtools",
    );
    const many = ["A", "B", "C", "D"].map((app) =>
      item(app, "tool", { detail: { server: "codex_apps", app, mcp: true } }),
    );
    expect(activityLabel(many)).toBe("Called A, B and 2 more");
  });
});
