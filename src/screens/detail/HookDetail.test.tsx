// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HookEntry, HookEvent } from "@/lib/types";
import { useUiStore } from "@/state/uiStore";
import { HookDetail } from "./HookDetail";

const command: HookEntry = {
  hookType: "command",
  command: "python3 notify.py",
  matcher: "^Bash$",
  async: true,
  timeout: 5,
  extra: {},
  trustEntryPresent: true,
  origin: {
    agent: "codex",
    file: "/home/user/.codex/hooks.json",
    scope: { type: "user" },
    locator: { type: "jsonPointer", pointer: "/hooks/PreToolUse/0/hooks/0" },
  },
};

function view(overrides: Partial<HookEvent> = {}) {
  const hook: HookEvent = {
    id: "codex:hook:user:PreToolUse",
    agent: "codex",
    scope: { type: "user" },
    event: "PreToolUse",
    entries: [command],
    ...overrides,
  };
  const openFile = vi.fn();
  render(<HookDetail hook={hook} onOpenFile={openFile} />);
  return openFile;
}

afterEach(() => {
  cleanup();
  useUiStore.setState(useUiStore.getInitialState(), true);
});

function toggleUnused() {
  fireEvent.click(screen.getByRole("switch", { name: "Show unused fields" }));
}

describe("Hooks overview", () => {
  it("explains the event and each command field, with an optional compact view and access to the source", () => {
    const openFile = view();
    expect(screen.getByText(/Before a tool runs/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Show unused fields" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByText("statusMessage")).toBeTruthy();
    expect(screen.getByText("commandWindows")).toBeTruthy();
    expect(screen.getAllByText("Not set")).toHaveLength(2);
    expect(screen.getByText("includeWorkspaceRoots")).toBeTruthy();
    expect(screen.getByText("additionalContextLimit")).toBeTruthy();
    expect(screen.getByText("2500")).toBeTruthy();
    expect(screen.queryByText("onFailure")).toBeNull();
    toggleUnused();
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "matcher",
      "type",
      "command",
      "async",
      "timeout",
    ]);
    expect(screen.getByText(/exact tool name Bash/)).toBeTruthy();
    expect(screen.getByText(/session’s working directory/)).toBeTruthy();
    expect(screen.getByText(/JSON on standard input/)).toBeTruthy();
    expect(screen.getByText(/background and can’t block/)).toBeTruthy();
    expect(screen.getByText(/Time allowed for the hook/)).toBeTruthy();
    expect(screen.getByText("Trust entry found")).toBeTruthy();
    expect(screen.queryByText("Default")).toBeNull();
    expect(screen.queryByText("Not set")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Explain fields" }));
    expect(screen.queryByText(/JSON on standard input/)).toBeNull();
    for (const value of ["^Bash$", "command", command.command, "true", "5 seconds"]) {
      expect(screen.getByText(value, { selector: "code" })).toBeTruthy();
    }
    expect(openFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Open in Editor/ }));
    expect(openFile).toHaveBeenCalledWith(command.origin.file);
  });

  it("distinguishes omitted settings from an empty pattern, false and an explicit timeout", () => {
    view({
      entries: [
        { ...command, matcher: null, async: null, timeout: null },
        {
          ...command,
          matcher: "",
          async: false,
          timeout: 600,
          trustEntryPresent: false,
          origin: {
            ...command.origin,
            locator: { type: "jsonPointer", pointer: "/hooks/PreToolUse/1/hooks/0" },
          },
        },
      ],
    });
    const [defaults, explicit] = screen.getAllByRole("listitem").map((item) => within(item));
    expect(defaults!.getByText("onFailure")).toBeTruthy();
    expect(defaults!.getByText("All tools")).toBeTruthy();
    expect(explicit!.getByText('""')).toBeTruthy();
    expect(explicit!.getByText("No trust entry")).toBeTruthy();
    expect(screen.getAllByText("600 seconds")).toHaveLength(2);
    expect(screen.getAllByText(/every supported tool/)).toHaveLength(2);
    expect(screen.getAllByText(/Codex waits/)).toHaveLength(2);
    toggleUnused();
    for (const key of ["matcher", "async", "timeout"]) {
      expect(defaults!.queryByText(key)).toBeNull();
      expect(explicit!.getByText(key)).toBeTruthy();
    }
    expect(explicit!.getByText('""')).toBeTruthy();
    expect(explicit!.getByText("false")).toBeTruthy();
    expect(explicit!.getByText("600 seconds")).toBeTruthy();
    expect(screen.queryByText("onFailure")).toBeNull();
  });

  it("keeps both preferences independent across hook selections without duplicating configured options", () => {
    const entry = {
      ...command,
      extra: { statusMessage: "", additionalContextLimit: 0, includeWorkspaceRoots: false },
    };
    view({ entries: [entry] });
    expect(screen.getAllByText("statusMessage")).toHaveLength(1);
    expect(screen.getAllByText("additionalContextLimit")).toHaveLength(1);
    expect(screen.queryByText("2500")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Explain fields" }));
    toggleUnused();
    cleanup();
    view({ event: "PostToolUse", entries: [entry] });
    expect(screen.queryByText("commandWindows")).toBeNull();
    expect(screen.getByText('""')).toBeTruthy();
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("false")).toBeTruthy();
    toggleUnused();
    expect(screen.getByText("commandWindows")).toBeTruthy();
    expect(screen.queryByText(/Command to use on Windows/)).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Explain fields" }));
    expect(screen.getByText(/Command to use on Windows/)).toBeTruthy();
  });

  it("explains event-specific Codex limits and ignored settings", () => {
    view({ event: "SessionEnd", entries: [{ ...command, matcher: "other", timeout: null }] });
    expect(screen.getByText(/session end reason/)).toBeTruthy();
    expect(screen.getByText(/always waits/)).toBeTruthy();
    expect(screen.getByText("1 second")).toBeTruthy();
    expect(screen.getByText(/up to 3 seconds/)).toBeTruthy();
    expect(screen.queryByText("additionalContextLimit")).toBeNull();
    expect(screen.queryByText("includeWorkspaceRoots")).toBeNull();
  });

  it("shows empty input for an MCP tool without suggesting command options", () => {
    view({
      entries: [{ ...command, hookType: "mcp_tool", async: null, extra: { server: "files", tool: "read" } }],
    });
    expect(screen.getByText("input")).toBeTruthy();
    expect(screen.getByText("{}")).toBeTruthy();
    expect(screen.queryByText("commandWindows")).toBeNull();
    expect(screen.queryByText("async")).toBeNull();
    toggleUnused();
    expect(screen.queryByText("input")).toBeNull();
    expect(screen.getByText("files")).toBeTruthy();
  });

  it("offers HTTP options and a tool filter for Claude HTTP hooks", () => {
    view({
      agent: "claude",
      entries: [
        {
          ...command,
          hookType: "http",
          async: null,
          trustEntryPresent: null,
          extra: { url: "https://example.com" },
        },
      ],
    });
    for (const key of ["if", "headers", "allowedEnvVars", "onFailure", "statusMessage"]) {
      expect(screen.getByText(key)).toBeTruthy();
    }
    expect(screen.queryByText("args")).toBeNull();
    expect(screen.queryByText("input")).toBeNull();
    expect(screen.queryByText("includeWorkspaceRoots")).toBeNull();
  });

  it("avoids offering ignored settings for a Claude command with arguments on Interrupt", () => {
    view({
      agent: "claude",
      event: "Interrupt",
      entries: [{ ...command, matcher: null, async: null, trustEntryPresent: null, extra: { args: [] } }],
    });
    expect(screen.getByText("args")).toBeTruthy();
    expect(screen.getByText("matcher")).toBeTruthy();
    for (const key of ["if", "async", "asyncRewake", "shell", "once", "commandWindows"]) {
      expect(screen.queryByText(key)).toBeNull();
    }
  });

  it("presents MCP settings without a synthetic command and masks nested and top-level secrets", () => {
    view({
      entries: [
        {
          ...command,
          hookType: "mcp_tool",
          command: "mcp:scanner/scan_patch",
          async: null,
          extra: {
            server: "scanner",
            tool: "scan_patch",
            input: { file: "test.ts", headers: [{ Authorization: "private" }] },
            statusMessage: "Scanning changes",
            apiKey: "private",
            futureField: "custom",
          },
        },
      ],
    });
    expect(screen.getByText("scanner")).toBeTruthy();
    expect(screen.getByText("scan_patch")).toBeTruthy();
    expect(screen.getByText(/test.ts/)).toBeTruthy();
    expect(screen.getByText("Scanning changes")).toBeTruthy();
    expect(screen.getByText(/Message shown while/)).toBeTruthy();
    expect(screen.getByText("custom")).toBeTruthy();
    expect(screen.queryByText(/private|mcp:scanner|^async$/)).toBeNull();
  });

  it("retains both Claude sources when two settings files share a pointer", () => {
    const files = ["/repo/.claude/settings.json", "/repo/.claude/settings.local.json"];
    const openFile = view({
      agent: "claude",
      event: "Stop",
      entries: files.map((file) => ({
        ...command,
        hookType: "prompt",
        command: "Check tests",
        extra: { prompt: "Check tests" },
        matcher: "*",
        async: null,
        timeout: null,
        trustEntryPresent: null,
        origin: {
          ...command.origin,
          agent: "claude",
          file,
          locator: { type: "jsonPointer", pointer: "/hooks/Stop/0/hooks/0" },
        },
      })),
    });
    expect(screen.getAllByText("Check tests")).toHaveLength(2);
    expect(screen.getAllByText("30 seconds")).toHaveLength(2);
    expect(screen.getAllByText(/ignores the matcher/)).toHaveLength(2);
    expect(screen.queryByText(/trust entry/i)).toBeNull();
    for (const button of screen.getAllByRole("button", { name: /Open in Editor/ })) fireEvent.click(button);
    expect(openFile.mock.calls.flat()).toEqual(files);
  });
});
