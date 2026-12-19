import { invocationStatus } from "@/lib/entities";
import type { Skill } from "@/lib/types";
import { cn } from "@/lib/utils";

const STATUS = {
  allowed: {
    label: "on",
    className: "bg-muted text-muted-foreground",
    title: "The model can use this skill on its own.",
  },
  blocked: {
    label: "off",
    className: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
    title: "Runs only when called by name.",
  },
  mixed: {
    label: "mixed",
    className: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
    title: "Codex and SKILL.md disagree on automatic invocation",
  },
  unknown: {
    label: "unknown",
    className: "bg-muted text-muted-foreground",
    title: "The invocation setting could not be read.",
  },
} as const;

/** Implicit invocation state for a skill list row; matches the Implicit invocation filter. */
export function InvocationBadge({ skill }: { skill: Skill }) {
  // Claude Code does not expose this setting for bundled skills, so it is always unknown.
  if (skill.origin.locator.type === "bundled") return null;
  const { label, className, title } = STATUS[invocationStatus(skill)];
  return (
    <span className={cn("rounded px-1.5 text-[10px] font-medium", className)} title={title}>
      Implicit: {label}
    </span>
  );
}
