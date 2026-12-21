import { RotateCw } from "lucide-react";
import {
  AGENT_NAME,
  compactionMark,
  type Selection,
  selectionId,
  sourceBadge,
  sourceKindLabel,
  stepTargets,
  visibleSources,
} from "@/lib/loadMap";
import type { LoadBand, LoadBudget, LoadGroup, LoadMap, LoadSource, LoadSourceKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ROLE_STYLE, SCOPE_STYLE } from "./parts";

const CARD = 44;
const GAP = 6;
const SELECTED = "ring-2 ring-zinc-900 dark:ring-zinc-100";
const RELATED = "ring-2 ring-zinc-400 dark:ring-zinc-500";

/** Lines from each source card to its group card. On-demand sources end in a ring, the rest in a cross. */
function Connector({ sources, active }: { sources: { kind: LoadSourceKind }[]; active: boolean }) {
  const height = sources.length === 0 ? 0 : sources.length * CARD + (sources.length - 1) * GAP;
  const mid = height / 2;
  const sent: number[] = [];
  const later: number[] = [];
  const dropped: number[] = [];
  sources.forEach((source, i) => {
    const y = CARD / 2 + (CARD + GAP) * i;
    (source.kind === "sent" ? sent : source.kind === "onDemand" ? later : dropped).push(y);
  });
  const top = Math.min(...sent, mid);
  const bottom = Math.max(...sent, mid);
  return (
    <svg
      aria-hidden="true"
      width={64}
      height={height}
      viewBox={`0 0 64 ${height}`}
      className={cn(
        "block",
        active ? "text-zinc-900 dark:text-zinc-100" : "text-zinc-400 dark:text-zinc-600",
      )}
    >
      {sent.map((y) => (
        <line key={`s${y}`} x1={0} y1={y} x2={30} y2={y} stroke="currentColor" strokeWidth={2} />
      ))}
      {sent.length > 0 && (
        <>
          {bottom > top && (
            <line x1={30} y1={top - 1} x2={30} y2={bottom + 1} stroke="currentColor" strokeWidth={2} />
          )}
          <line x1={30} y1={mid} x2={55} y2={mid} stroke="currentColor" strokeWidth={2} />
          <polygon points={`54,${mid - 5} 62,${mid} 54,${mid + 5}`} fill="currentColor" />
        </>
      )}
      {later.map((y) => (
        <g key={`l${y}`} className="text-sky-500 dark:text-sky-500">
          <line x1={0} y1={y} x2={14} y2={y} stroke="currentColor" strokeWidth={2} strokeDasharray="4 3" />
          <circle cx={21} cy={y} r={4} fill="none" stroke="currentColor" strokeWidth={2} />
        </g>
      ))}
      {dropped.map((y) => (
        <g key={`d${y}`} className="text-zinc-400 dark:text-zinc-600">
          <line x1={0} y1={y} x2={14} y2={y} stroke="currentColor" strokeWidth={2} strokeDasharray="4 3" />
          <path
            d={`M17,${y - 4} l8,8 M25,${y - 4} l-8,8`}
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </g>
      ))}
    </svg>
  );
}

function SourceCard({
  source,
  badge,
  status,
  mark,
  ring,
  onSelect,
}: {
  source: LoadSource;
  badge: string;
  status: string;
  /** Hover text of the after-compaction mark, when the card comes back after compaction. */
  mark: string | null;
  ring: "selected" | "related" | null;
  onSelect: () => void;
}) {
  const dim = source.kind !== "sent";
  return (
    <button
      type="button"
      aria-pressed={ring === "selected"}
      title={`${source.title} · ${status}${mark ? ` · ${mark}` : ""}`}
      onClick={onSelect}
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        dim ? SCOPE_STYLE[source.scope].dim : SCOPE_STYLE[source.scope].fill,
        ring === "selected" && SELECTED,
        ring === "related" && RELATED,
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs font-semibold leading-[18px]">{source.title}</span>
        <span className="truncate text-[11px] leading-4 opacity-80">{source.sub}</span>
      </span>
      {mark && (
        <span
          title={mark}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-teal-600/40 bg-white/75 text-teal-700 dark:border-teal-400/40 dark:bg-black/30 dark:text-teal-300"
        >
          <RotateCw className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">{mark}</span>
        </span>
      )}
      {badge && (
        <span className="shrink-0 rounded-full border border-black/10 bg-white/75 px-[7px] py-px text-[11px] font-semibold leading-4 text-zinc-700 dark:border-white/15 dark:bg-black/30 dark:text-zinc-200">
          {badge}
        </span>
      )}
    </button>
  );
}

/** A group or card above that an after-compaction step sends again. Selecting it goes there. */
function TargetCard({
  target,
  number,
  ring,
  onSelect,
}: {
  target: Selection;
  number: number | null;
  ring: boolean;
  onSelect: () => void;
}) {
  const style = ROLE_STYLE[target.band.role];
  const source = target.source;
  const title = source ? source.title : target.group.title;
  return (
    <button
      type="button"
      title={`${title} · sent again`}
      onClick={onSelect}
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        source ? SCOPE_STYLE[source.scope].fill : cn("bg-background", style.border),
        ring && RELATED,
      )}
    >
      <RotateCw className="h-3.5 w-3.5 shrink-0 text-teal-700 dark:text-teal-300" aria-hidden="true" />
      {!source && number !== null && (
        <span
          className={cn(
            "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-[5px] text-[11px] font-bold text-white",
            style.num,
          )}
        >
          {number}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-xs font-semibold leading-[18px]", source && "font-mono")}>
          {title}
        </span>
        <span className="truncate text-[11px] leading-4 opacity-80">
          {source ? source.sub : target.group.sub}
        </span>
      </span>
    </button>
  );
}

/** Content only the session decides, such as the summary. */
function SessionCard() {
  return (
    <div className="flex h-11 w-full min-w-0 flex-col justify-center rounded-md border border-dashed border-zinc-400 px-2.5 text-zinc-700 dark:border-zinc-600 dark:text-zinc-300">
      <span className="truncate text-xs font-semibold leading-[18px]">From the session</span>
      <span className="truncate text-[11px] leading-4 opacity-80">Not read from any file</span>
    </div>
  );
}

function BudgetBar({ budget }: { budget: LoadBudget }) {
  const used = budget.parts.reduce((sum, part) => sum + part, 0);
  const over = used > budget.limit;
  const scale = Math.max(used, budget.limit);
  return (
    <span className="flex flex-col gap-1">
      <span className="flex h-2 overflow-hidden rounded bg-zinc-200 dark:bg-zinc-700">
        {budget.parts.map((part, i) => (
          <span
            key={`${i}:${part}`}
            className={cn("block", i % 2 === 0 ? "bg-orange-400" : "bg-orange-300", over && "bg-amber-500")}
            style={{ width: `${((part * 100) / scale).toFixed(2)}%` }}
          />
        ))}
      </span>
      <span
        className={cn(
          "text-xs",
          over ? "font-semibold text-amber-700 dark:text-amber-400" : "text-foreground/80",
        )}
      >
        {used.toLocaleString("en-US")} of {budget.limit.toLocaleString("en-US")} bytes used
        {over && " · over the limit"}
      </span>
    </span>
  );
}

function GroupRow({
  map,
  band,
  group,
  number,
  numbers,
  showDims,
  selection,
  onSelect,
}: {
  map: LoadMap;
  band: LoadBand;
  group: LoadGroup;
  number: number | null;
  /** Numbers of the prompt groups, for the cards an after-compaction step points back to. */
  numbers: Map<string, number>;
  showDims: boolean;
  selection: Selection | null;
  onSelect: (id: string) => void;
}) {
  const sources = visibleSources(group, showDims);
  const step = band.role === "compaction";
  const targets = step ? stepTargets(map, group, showDims) : [];
  const refKind: LoadSourceKind = group.afterCompaction?.rule === "onDemand" ? "onDemand" : "sent";
  const lines = [
    ...targets.map(() => ({ kind: refKind })),
    ...sources,
    ...(group.fromSession ? [{ kind: "sent" as const }] : []),
  ];
  const anySent = lines.some((line) => line.kind === "sent");
  const inGroup = selection?.group.id === group.id;
  const groupSelected = inGroup && selection?.source === null;
  const role = ROLE_STYLE[band.role];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] items-center">
      <div className="flex min-w-0 flex-col gap-1.5">
        {targets.map((target) => {
          const id = selectionId(target) ?? target.group.id;
          return (
            <TargetCard
              key={`to:${id}`}
              target={target}
              number={numbers.get(target.group.id) ?? null}
              ring={groupSelected}
              onSelect={() => onSelect(id)}
            />
          );
        })}
        {sources.map((source) => (
          <SourceCard
            key={source.id}
            source={source}
            badge={sourceBadge(source, map.items)}
            status={sourceKindLabel(source.kind, band.role)}
            mark={step ? null : compactionMark(map, group, source)}
            ring={selection?.source?.id === source.id ? "selected" : groupSelected ? "related" : null}
            onSelect={() => onSelect(source.id)}
          />
        ))}
        {group.fromSession && <SessionCard />}
      </div>
      <Connector sources={lines} active={inGroup} />
      <button
        type="button"
        aria-pressed={groupSelected}
        onClick={() => onSelect(group.id)}
        className={cn(
          "flex w-full flex-col gap-[3px] rounded-lg border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          anySent
            ? cn(
                "bg-background",
                role.border,
                step && group.fromSession && targets.length === 0 && "border-dashed",
              )
            : "border-dashed border-zinc-400 bg-muted/50 dark:border-zinc-600",
          groupSelected && SELECTED,
          inGroup && !groupSelected && RELATED,
        )}
      >
        <span className="flex items-center gap-2">
          {number !== null && (
            <span
              className={cn(
                "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-[5px] text-[11px] font-bold text-white",
                anySent ? role.num : "bg-zinc-400 dark:bg-zinc-600",
              )}
            >
              {number}
            </span>
          )}
          <span className="text-[13px] font-semibold">{group.title}</span>
        </span>
        <span className="text-xs text-muted-foreground">{group.sub}</span>
        {group.extra && <span className="text-xs text-foreground/80">{group.extra}</span>}
        {group.budget && <BudgetBar budget={group.budget} />}
      </button>
    </div>
  );
}

/** Sources on the left, what the model gets on the right, one tinted band per message role. */
export function Flow({
  map,
  showDims,
  selection,
  onSelect,
}: {
  map: LoadMap;
  showDims: boolean;
  selection: Selection | null;
  onSelect: (id: string) => void;
}) {
  // Hooks, settings and automations shape the session but are not sent, so they get no number.
  // After compaction the order starts again, so its steps count from 1.
  const numbers = new Map<string, number>();
  const steps = new Map<string, number>();
  for (const band of map.bands) {
    if (band.role === "session") continue;
    const into = band.role === "compaction" ? steps : numbers;
    for (const group of band.groups) into.set(group.id, into.size + 1);
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <span>Where it comes from</span>
        <span />
        <span>What the model gets, in order</span>
      </div>
      {map.bands.map((band) => (
        <div
          key={band.label}
          className={cn("flex flex-col gap-2.5 rounded-[10px] px-3 pb-3 pt-2.5", ROLE_STYLE[band.role].band)}
        >
          <div className={cn("text-[11px] font-bold uppercase tracking-wide", ROLE_STYLE[band.role].label)}>
            {band.label}
          </div>
          {band.role === "compaction" && (
            <p className="-mt-1.5 text-xs text-foreground/80">
              When a conversation gets long, {AGENT_NAME[map.agent]} replaces it with these, in this order.
              Cards above marked{" "}
              <RotateCw
                className="inline h-3 w-3 align-[-2px] text-teal-700 dark:text-teal-300"
                aria-hidden="true"
              />
              <span className="sr-only">with a circular arrow</span> come back.
            </p>
          )}
          {band.groups.map((group) => (
            <GroupRow
              key={group.id}
              map={map}
              band={band}
              group={group}
              number={(band.role === "compaction" ? steps : numbers).get(group.id) ?? null}
              numbers={numbers}
              showDims={showDims}
              selection={selection}
              onSelect={onSelect}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
