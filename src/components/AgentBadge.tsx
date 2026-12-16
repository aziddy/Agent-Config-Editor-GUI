import { Badge } from "@/components/ui/badge";
import type { EntityProvider } from "@/lib/entities";
import { cn } from "@/lib/utils";

export function AgentBadge({ agent, className }: { agent: EntityProvider; className?: string }) {
  return (
    <Badge
      className={cn(
        "border-transparent px-1.5 py-0 text-[10px] font-semibold uppercase tracking-wide",
        agent === "claude" && "bg-claude/15 text-claude",
        agent === "codex" && "bg-codex/15 text-codex",
        agent === "agentsShared" && "bg-violet-500/15 text-violet-700 dark:text-violet-300",
        className,
      )}
    >
      {agent === "agentsShared" ? "Shared" : agent}
    </Badge>
  );
}
