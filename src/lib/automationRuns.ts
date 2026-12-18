import type { AutomationRun, RunConversationItem } from "./types";

export { maskJson as maskActivityDetails } from "./mask";

export function mergeRuns(previous: AutomationRun[], incoming: AutomationRun[]): AutomationRun[] {
  const runs = new Map(previous.map((run) => [run.threadId, run]));
  for (const run of incoming) runs.set(run.threadId, run);
  return [...runs.values()].sort((a, b) => b.createdAt - a.createdAt || b.threadId.localeCompare(a.threadId));
}

export function mergeConversation(
  previous: RunConversationItem[],
  incoming: RunConversationItem[],
  removed: string[] = [],
): RunConversationItem[] {
  const excluded = new Set(removed);
  const items = new Map(previous.filter((item) => !excluded.has(item.id)).map((item) => [item.id, item]));
  for (const item of incoming) items.set(item.id, item);
  return [...items.values()].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

export function reviewStatus(status: string): string {
  return (
    { PENDING_REVIEW: "Pending review", ACCEPTED: "Accepted", ARCHIVED: "Archived", RUNNING: "Running" }[
      status
    ] ?? status
  );
}
