import { maskJson } from "./mask";
import type { HookEntry, HookEvent } from "./types";

// https://learn.chatgpt.com/docs/hooks and https://code.claude.com/docs/en/hooks
// The matcher belongs to the group. A missing target means the event ignores matchers.
const events = new Map<string, [when: string, target?: string]>([
  ["PreToolUse", ["Before a tool runs, these hooks can inspect its name and arguments.", "tool name"]],
  ["PostToolUse", ["After a tool returns a result.", "tool name"]],
  ["PostToolUseFailure", ["After a tool call fails.", "tool name"]],
  ["PermissionRequest", ["When a tool needs permission to run.", "tool name"]],
  ["PermissionDenied", ["When auto mode denies a tool call.", "tool name"]],
  ["UserPromptSubmit", ["When a prompt arrives, before the model processes it."]],
  ["SessionStart", ["When a session starts or resumes.", "session start reason"]],
  ["SessionEnd", ["When the session ends.", "session end reason"]],
  ["SubagentStart", ["When a subagent starts.", "subagent type"]],
  ["SubagentStop", ["When a subagent finishes.", "subagent type"]],
  ["PreCompact", ["Before the conversation is summarized to free up context.", "compaction trigger"]],
  ["PostCompact", ["After the conversation has been summarized.", "compaction trigger"]],
  ["Stop", ["When the main agent finishes responding."]],
  ["Interrupt", ["When the current turn is interrupted."]],
  ["PreModelRequest", ["Before each request to the model, including retries."]],
  ["PostModelRequest", ["After each request to the model, including failed attempts."]],
  ["Notification", ["When Claude Code sends a notification.", "notification type"]],
  ["Setup", ["When Claude Code runs setup or maintenance.", "setup trigger"]],
  ["ConfigChange", ["When a configuration file changes.", "configuration source"]],
  ["InstructionsLoaded", ["When Claude Code loads instructions.", "reason for loading them"]],
  ["CwdChanged", ["When the working directory changes."]],
  ["FileChanged", ["When a watched file changes.", "filename"]],
  ["StopFailure", ["When an API error ends the turn.", "error type"]],
  ["TaskCreated", ["When a task is created."]],
  ["TaskCompleted", ["When a task is marked complete."]],
  ["TeammateIdle", ["When a teammate is about to go idle."]],
  ["UserPromptExpansion", ["Before a command expands into a prompt.", "command name"]],
  ["PreSkillShellCommand", ["Before a skill runs a shell command.", "tool name"]],
  ["PostToolBatch", ["After a group of parallel tool calls finishes."]],
  ["MessageDisplay", ["As Claude Code displays a response."]],
  ["DirectoryAdded", ["When a working directory is added to the session.", "source of the new directory"]],
  ["WorktreeCreate", ["When Claude Code creates a Git worktree."]],
  ["WorktreeRemove", ["When Claude Code removes a Git worktree."]],
  ["PreModelSwitch", ["Before a requested model change.", "new model name"]],
  ["PostModelSwitch", ["After a model change.", "new model name"]],
  ["Elicitation", ["When an MCP server asks you for input.", "MCP server name"]],
  ["ElicitationResult", ["Before your reply goes back to an MCP server.", "MCP server name"]],
]);

export function hookTrigger(event: string): string {
  return events.get(event)?.[0] ?? "This event determines when the matching hooks run.";
}

export interface HookField {
  key: string;
  value: string;
  help: string;
  defaulted?: boolean;
}

function matcherField({ agent, event }: HookEvent, matcher: string | null): HookField | null {
  const target = agent === "claude" && event === "Interrupt" ? "interrupt source" : events.get(event)?.[1];
  if (events.has(event) && !target) {
    if (matcher === null) return null;
    return { key: "matcher", value: matcher || '""', help: "This event ignores the matcher." };
  }
  const tools = target === "tool name";
  let help: string;
  if (matcher === null || matcher === "" || matcher === "*") {
    help = tools ? "Matches every supported tool." : "Matches every occurrence of this event.";
  } else if (tools && matcher === "^Bash$") {
    help = "Matches the exact tool name Bash for shell commands.";
  } else if (tools && /^\^?mcp__/.test(matcher)) {
    help = "Matches MCP tool names in the form mcp__server__tool.";
  } else if (agent === "codex") {
    help = `Tests this regular expression against the ${target ?? "event details"}.`;
  } else {
    help = `Filters by ${target ?? "event details"}.`;
  }
  return {
    key: "matcher",
    value: matcher === null ? (tools ? "All tools" : "All") : matcher || '""',
    defaulted: matcher === null,
    help,
  };
}

function typeHelp({ agent }: HookEvent, type: string): string {
  switch (type) {
    case "command":
      return agent === "codex"
        ? "Starts a shell in the session’s working directory."
        : "Starts a separate process on your machine.";
    case "mcp_tool":
      return "Calls a tool on a connected MCP server.";
    case "http":
      return "Sends the event to an HTTP endpoint.";
    case "prompt":
    case "agent":
      if (agent === "codex") return "Codex reads this type but skips it.";
      return type === "prompt"
        ? "Asks a model to evaluate the event."
        : "Asks a subagent to check the event using tools.";
    default:
      return "Selects how the hook handles the event.";
  }
}

function asyncHelp({ agent, event }: HookEvent, entry: HookEntry): string {
  if (entry.hookType !== "command") return "Only command hooks support background execution.";
  if (agent === "codex" && event === "SessionEnd")
    return "Codex always waits for session cleanup, even with async enabled.";
  if (agent === "claude" && event === "Interrupt") return "Claude Code ignores async for interruptions.";
  if (agent === "claude" && entry.extra.asyncRewake === true)
    return "asyncRewake runs this command in the background.";
  if (entry.async) return "Runs in the background and can’t block the action.";
  return `${agent === "codex" ? "Codex" : "Claude Code"} waits for the command to finish or time out.`;
}

function timeoutField({ agent, event }: HookEvent, entry: HookEntry): HookField {
  let seconds = 600;
  let help = "Time allowed for the hook itself to finish.";
  if (agent === "codex" && (event === "SessionEnd" || event === "Interrupt")) {
    seconds = 1;
    help = "Codex allows up to 3 seconds for this event.";
  } else if (agent === "claude") {
    if (event === "SessionEnd") {
      seconds = 1.5;
      help = "Session cleanup hooks share a time budget.";
    } else if (event === "MessageDisplay") seconds = 10;
    else if (["UserPromptSubmit", "Interrupt", "PreModelSwitch", "PostModelSwitch"].includes(event))
      seconds = 30;
    else if (entry.hookType === "prompt") seconds = 30;
    else if (entry.hookType === "agent") seconds = 60;
    if (entry.async && !entry.extra.asyncRewake && event !== "Interrupt") {
      help = "Claude Code stops enforcing this limit once the command runs in the background.";
    }
  }
  const value = entry.timeout ?? seconds;
  return {
    key: "timeout",
    value: `${value} ${value === 1 ? "second" : "seconds"}`,
    help,
    defaulted: entry.timeout === null,
  };
}

const extraHelp = new Map<string, string>([
  ["statusMessage", "Message shown while the hook runs."],
  ["commandWindows", "Command to use on Windows instead of the main command."],
  [
    "additionalContextLimit",
    "Limits how much context reaches the model before Codex saves the full output and sends a preview.",
  ],
  ["server", "Name of the MCP server that provides the tool."],
  ["tool", "Name of the tool to call on that server."],
  ["input", "Arguments to send to the tool. Templates can insert values from the event."],
  ["prompt", "Instructions for evaluating the event."],
  ["model", "Model that evaluates the prompt."],
  ["url", "Destination for the HTTP POST request."],
  ["headers", "Additional headers sent with the request."],
  ["allowedEnvVars", "Environment variables allowed in header values."],
  ["if", "Permission rule that filters tool calls by name and arguments."],
  ["args", "Arguments passed directly to the executable, bypassing the shell."],
  ["shell", "Shell used to run the command unless args are supplied."],
  ["asyncRewake", "When enabled, a background command can wake Claude with exit code 2."],
  ["once", "Claude Code honors this only for hooks defined in a skill."],
  ["onFailure", "Controls whether the action can proceed if the hook fails."],
]);

export function hookFields(hook: HookEvent, entry: HookEntry): HookField[] {
  const fields: HookField[] = [];
  const matcher = matcherField(hook, entry.matcher);
  if (matcher) fields.push(matcher);
  fields.push({ key: "type", value: entry.hookType, help: typeHelp(hook, entry.hookType) });
  if (entry.hookType === "command") {
    fields.push({
      key: "command",
      value: entry.command || '""',
      help:
        hook.agent === "codex"
          ? "Codex sends session and event details to this command as JSON on standard input."
          : "Claude Code sends the event to this command as JSON on standard input.",
    });
  }
  for (const [key, raw] of Object.entries(entry.extra)) {
    const value = maskJson(raw, key);
    fields.push({
      key,
      value: typeof value === "string" && value ? value : JSON.stringify(value, null, 2),
      help: extraHelp.get(key) ?? "Additional setting from the hook definition.",
    });
  }
  if (entry.hookType === "command" || entry.async !== null) {
    fields.push({
      key: "async",
      value: String(entry.async ?? false),
      defaulted: entry.async === null,
      help: asyncHelp(hook, entry),
    });
  }
  fields.push(timeoutField(hook, entry));
  return fields;
}
