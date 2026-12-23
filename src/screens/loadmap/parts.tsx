import { Bot, Brain, Clock, Package, Plug, Sparkles, Terminal, Webhook } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { SCOPE_LABEL, type Tone } from "@/lib/loadMap";
import type { EntityKind, LoadDetail, LoadRole, LoadScope, LoadSetting } from "@/lib/types";
import { cn } from "@/lib/utils";

export const KIND_ICONS: Record<EntityKind, ComponentType<{ className?: string }>> = {
  skill: Sparkles,
  mcpServer: Plug,
  plugin: Package,
  subAgent: Bot,
  slashCommand: Terminal,
  hook: Webhook,
  automation: Clock,
  memory: Brain,
};

/**
 * Purple for the user's home folder, orange for the project, gray for what ships with the agent.
 * `fill` is a card that takes effect; `dim` one that doesn't.
 */
export const SCOPE_STYLE: Record<LoadScope, { fill: string; dim: string; chip: string; swatch: string }> = {
  global: {
    fill: "border-violet-300 bg-violet-100 text-violet-950 dark:border-violet-700 dark:bg-violet-950/70 dark:text-violet-100",
    dim: "border-dashed border-violet-300 bg-violet-50 text-violet-900/80 dark:border-violet-800 dark:bg-violet-950/25 dark:text-violet-200/70",
    chip: "border-violet-300 bg-violet-100 text-violet-800 dark:border-violet-700 dark:bg-violet-950/70 dark:text-violet-200",
    swatch: "border-violet-300 bg-violet-200 dark:border-violet-600 dark:bg-violet-800",
  },
  repo: {
    fill: "border-orange-300 bg-orange-100 text-orange-950 dark:border-orange-700 dark:bg-orange-950/70 dark:text-orange-100",
    dim: "border-dashed border-orange-300 bg-orange-50 text-orange-900/80 dark:border-orange-800 dark:bg-orange-950/25 dark:text-orange-200/70",
    chip: "border-orange-300 bg-orange-100 text-orange-800 dark:border-orange-700 dark:bg-orange-950/70 dark:text-orange-200",
    swatch: "border-orange-300 bg-orange-200 dark:border-orange-600 dark:bg-orange-800",
  },
  builtIn: {
    fill: "border-zinc-300 bg-zinc-100 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100",
    dim: "border-dashed border-zinc-300 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300",
    chip: "border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200",
    swatch: "border-zinc-300 bg-zinc-200 dark:border-zinc-500 dark:bg-zinc-700",
  },
};

/** Band tint, label colour, group-card border and number pill per message role. */
export const ROLE_STYLE: Record<LoadRole, { band: string; label: string; border: string; num: string }> = {
  developer: {
    band: "bg-emerald-50 dark:bg-emerald-950/25",
    label: "text-emerald-800 dark:text-emerald-300",
    border: "border-emerald-700 dark:border-emerald-600",
    num: "bg-emerald-700 dark:bg-emerald-600",
  },
  system: {
    band: "bg-emerald-50 dark:bg-emerald-950/25",
    label: "text-emerald-800 dark:text-emerald-300",
    border: "border-emerald-700 dark:border-emerald-600",
    num: "bg-emerald-700 dark:bg-emerald-600",
  },
  user: {
    band: "bg-zinc-100 dark:bg-zinc-900",
    label: "text-zinc-700 dark:text-zinc-300",
    border: "border-zinc-500 dark:border-zinc-500",
    num: "bg-zinc-700 dark:bg-zinc-500",
  },
  context: {
    band: "bg-zinc-100 dark:bg-zinc-900",
    label: "text-zinc-700 dark:text-zinc-300",
    border: "border-zinc-500 dark:border-zinc-500",
    num: "bg-zinc-700 dark:bg-zinc-500",
  },
  session: {
    band: "border border-dashed border-zinc-300 dark:border-zinc-700",
    label: "text-zinc-600 dark:text-zinc-400",
    border: "border-zinc-400 dark:border-zinc-600",
    num: "bg-zinc-500",
  },
  compaction: {
    band: "border border-teal-200 bg-teal-50/60 dark:border-teal-900 dark:bg-teal-950/20",
    label: "text-teal-800 dark:text-teal-300",
    border: "border-teal-700 dark:border-teal-600",
    num: "bg-teal-700 dark:bg-teal-600",
  },
};

const TONE_STYLE: Record<Tone, string> = {
  green:
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  blue: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  amber:
    "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
  gray: "border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  dashed:
    "border-dashed border-zinc-400 bg-transparent text-zinc-600 dark:border-zinc-600 dark:text-zinc-400",
};

export function Pill({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-semibold leading-4",
        TONE_STYLE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A setting and its value in words, the value green when it is on and red when it is off. */
export function SettingText({ setting }: { setting: LoadSetting }) {
  return (
    <>
      {setting.on ? "On" : "Off"}: {setting.key} is{" "}
      <span
        className={cn(
          "font-semibold",
          setting.on ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400",
        )}
      >
        {String(setting.on)}
      </span>
      {setting.byDefault && " by default"}
    </>
  );
}

export function ScopeChip({ scope, className }: { scope: LoadScope; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-semibold leading-4",
        SCOPE_STYLE[scope].chip,
        className,
      )}
    >
      {SCOPE_LABEL[scope]}
    </span>
  );
}

export function ScopeSwatch({ scope, dim = false }: { scope: LoadScope; dim?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "h-3 w-3 shrink-0 rounded-[3px] border",
        SCOPE_STYLE[scope].swatch,
        dim && "border-dashed opacity-60",
      )}
    />
  );
}

export function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("text-[11px] font-semibold uppercase tracking-wide text-muted-foreground", className)}>
      {children}
    </div>
  );
}

/** A checkbox-style toggle button, as used above the flow and the list. */
export function CheckToggle({
  pressed,
  onToggle,
  children,
}: {
  pressed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      className="flex h-7 items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border text-[10px] leading-none",
          pressed ? "border-primary bg-primary text-primary-foreground" : "border-zinc-400",
        )}
      >
        {pressed && "✓"}
      </span>
      {children}
    </button>
  );
}

/** Size, headings and imports of an instruction file. Never its text. */
function OutlineBlock({ detail }: { detail: Extract<LoadDetail, { type: "outline" }> }) {
  const size =
    detail.bytes === 0
      ? "Empty file"
      : `${detail.bytes.toLocaleString("en-US")} bytes · ${detail.lines.toLocaleString("en-US")} ${
          detail.lines === 1 ? "line" : "lines"
        }${detail.headings.length === 0 ? " · no headings" : ""}`;
  return (
    <div className="py-1">
      <div className="break-all font-mono text-xs font-semibold">{detail.label}</div>
      <div className="pb-1 text-xs text-muted-foreground">{size}</div>
      {detail.headings.map((heading, i) => (
        <div
          key={`${i}:${heading.text}`}
          className={cn(
            "truncate py-px text-xs",
            heading.level <= 1 ? "font-semibold" : "text-foreground/80",
          )}
          style={{ paddingLeft: `${Math.max(0, Math.min(heading.level, 4) - 1) * 12}px` }}
          title={heading.text}
        >
          {heading.text}
        </div>
      ))}
      {detail.moreHeadings > 0 && (
        <div className="py-px text-xs text-muted-foreground">
          {detail.moreHeadings.toLocaleString("en-US")} more{" "}
          {detail.moreHeadings === 1 ? "heading" : "headings"}
        </div>
      )}
      {detail.imports.length > 0 && (
        <div className="pt-1 text-xs text-muted-foreground">
          Imports{" "}
          {detail.imports.map((path, i) => (
            <span key={path}>
              {i > 0 && ", "}
              <span className="break-all font-mono text-foreground/80">@{path}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function DetailBlocks({ details }: { details: LoadDetail[] }) {
  return (
    <>
      {details.map((detail, i) => {
        const key = `${detail.type}:${i}`;
        if (detail.type === "outline") return <OutlineBlock key={key} detail={detail} />;
        if (detail.type === "text") {
          return (
            <div key={key} className="py-1">
              <div className="pb-1 text-xs font-semibold">{detail.label}</div>
              <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded border bg-muted/40 p-2 font-mono text-xs leading-[18px]">
                {detail.text}
              </div>
              {detail.truncated && (
                <div className="pt-1 text-xs text-muted-foreground">
                  Shortened. Open the file for the rest.
                </div>
              )}
            </div>
          );
        }
        return (
          <div key={key} className="py-1">
            <div className="pb-0.5 text-xs font-semibold">{detail.label}</div>
            {detail.keys.map((entry) => (
              <div
                key={entry.key}
                className="flex gap-2 border-b border-border/60 py-1 text-xs last:border-b-0"
              >
                <span className="shrink-0 font-mono text-muted-foreground">{entry.key}</span>
                <span className="ml-auto break-all text-right font-mono">{entry.value}</span>
              </div>
            ))}
            {detail.keys.length === 0 && <div className="text-xs text-muted-foreground">No keys.</div>}
          </div>
        );
      })}
    </>
  );
}
