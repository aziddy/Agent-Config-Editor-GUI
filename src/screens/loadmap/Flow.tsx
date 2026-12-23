import { ArrowDown, ArrowUp, RotateCw } from "lucide-react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  AGENT_NAME,
  cardRing,
  compactionMark,
  type Ring,
  type Selection,
  selectionId,
  sourceBadge,
  sourceKindLabel,
  stepRelated,
  stepTargets,
  visibleSources,
} from "@/lib/loadMap";
import type { LoadBand, LoadBudget, LoadGroup, LoadMap, LoadSource, LoadSourceKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ROLE_STYLE, SCOPE_STYLE, SettingText } from "./parts";

/** Heights of a source card and of a one-line row (a step's pointer or session card). */
const CARD = 44;
const LINE = 32;
const GAP = 6;
const SELECTED = "ring-2 ring-blue-600 ring-offset-2 ring-offset-background dark:ring-blue-400";
const RELATED = "ring-2 ring-blue-600/35 dark:ring-blue-400/50";

function ringClass(ring: Ring): string | false {
  return ring === "selected" ? SELECTED : ring === "related" && RELATED;
}

/**
 * Data attributes every card of the flow carries, so the flow can find each place a selection
 * appears: the card itself (`main`) and its copies in the after-compaction section (`step`).
 */
interface Copy {
  id: string;
  /** Unique per rendered card. */
  key: string;
  /** How the pill at the edge names this copy. */
  label: string;
  copy: "main" | "step";
}

function copyAttrs(copy: Copy) {
  return {
    "data-flow-id": copy.id,
    "data-flow-key": copy.key,
    "data-flow-label": copy.label,
    "data-flow-copy": copy.copy,
  };
}

// ---------------------------------------------------------------------------
// Finding, revealing and flashing the cards of a selection
// ---------------------------------------------------------------------------

function copiesOf(scope: HTMLElement, id: string | null): HTMLElement[] {
  if (!id) return [];
  return Array.from(scope.querySelectorAll<HTMLElement>("[data-flow-id]")).filter(
    (el) => el.dataset.flowId === id,
  );
}

function viewport(root: HTMLElement | null): { top: number; bottom: number } {
  if (root) {
    const rect = root.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  }
  return { top: 0, bottom: window.innerHeight };
}

/** At least half of the card is on screen. A card with no size isn't laid out, so it never is. */
function inView(el: HTMLElement, root: HTMLElement | null): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.height === 0) return false;
  const view = viewport(root);
  return Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top) >= rect.height / 2;
}

interface Edges {
  above: HTMLElement | null;
  below: HTMLElement | null;
}

/** The nearest copy of the selection off screen above, and below. */
function edgesOf(scope: HTMLElement, root: HTMLElement | null, id: string | null): Edges {
  const view = viewport(root);
  let above: HTMLElement | null = null;
  let below: HTMLElement | null = null;
  for (const el of copiesOf(scope, id)) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || inView(el, root)) continue;
    if (rect.top < view.top) above = el;
    else if (!below) below = el;
  }
  return { above, below };
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/** A short ring that grows and fades, to show where the selection landed. */
function flash(el: HTMLElement, delay = 0) {
  if (reducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { outline: "3px solid rgb(59 130 246 / 0.9)", outlineOffset: "2px" },
      { outline: "3px solid rgb(59 130 246 / 0)", outlineOffset: "12px" },
    ],
    { duration: 900, delay, easing: "ease-out" },
  );
}

/** Scroll a card to the middle of the screen, then flash it. */
function bringIntoView(el: HTMLElement) {
  const smooth = !reducedMotion();
  el.scrollIntoView?.({ block: "center", behavior: smooth ? "smooth" : "auto" });
  flash(el, smooth ? 350 : 0);
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/** Lines from each card on the left to the group card. On-demand cards end in a ring, the rest in a cross. */
function Connector({ rows, active }: { rows: { kind: LoadSourceKind; height: number }[]; active: boolean }) {
  const ys: number[] = [];
  let at = 0;
  for (const row of rows) {
    ys.push(at + row.height / 2);
    at += row.height + GAP;
  }
  const height = rows.length === 0 ? 0 : at - GAP;
  const mid = height / 2;
  const sent: number[] = [];
  const later: number[] = [];
  const dropped: number[] = [];
  rows.forEach((row, i) => {
    const y = ys[i] ?? 0;
    (row.kind === "sent" ? sent : row.kind === "onDemand" ? later : dropped).push(y);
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
        active ? "text-blue-600 dark:text-blue-400" : "text-zinc-400 dark:text-zinc-600",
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
  copy,
  badge,
  status,
  mark,
  ring,
  onSelect,
}: {
  source: LoadSource;
  copy: Copy;
  badge: string;
  status: string;
  /** Hover text of the after-compaction mark, when the card comes back after compaction. */
  mark: string | null;
  ring: Ring;
  onSelect: (el: HTMLElement) => void;
}) {
  const dim = source.kind !== "sent";
  return (
    <button
      type="button"
      {...copyAttrs(copy)}
      aria-pressed={ring === "selected"}
      title={`${source.title} · ${status}${mark ? ` · ${mark}` : ""}`}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        dim ? SCOPE_STYLE[source.scope].dim : SCOPE_STYLE[source.scope].fill,
        ringClass(ring),
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs font-semibold leading-[18px]">{source.title}</span>
        <span className="truncate text-[11px] leading-4 opacity-80">
          {source.setting && <SettingText setting={source.setting} />}
          {/* When the setting is off, the subtitle only repeats it. */}
          {source.setting?.on && " · "}
          {source.setting?.on !== false && source.sub}
        </span>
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

/**
 * One line pointing to a group or card above that an after-compaction step sends again. It shows
 * the selection the way the card it copies does; its second line is in the tooltip.
 */
function TargetCard({
  target,
  copy,
  number,
  ring,
  onSelect,
}: {
  target: Selection;
  copy: Copy;
  number: number | null;
  ring: Ring;
  onSelect: (el: HTMLElement) => void;
}) {
  const style = ROLE_STYLE[target.band.role];
  const source = target.source;
  const title = source ? source.title : target.group.title;
  return (
    <button
      type="button"
      {...copyAttrs(copy)}
      aria-pressed={ring === "selected"}
      title={`${title} · ${source ? source.sub : target.group.sub} · sent again`}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn(
        "flex h-8 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        source ? SCOPE_STYLE[source.scope].fill : cn("bg-background", style.border),
        ringClass(ring),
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
      <span className={cn("min-w-0 flex-1 truncate text-xs font-semibold", source && "font-mono")}>
        {title}
      </span>
    </button>
  );
}

/** Content only the session decides, such as the summary. */
function SessionCard() {
  return (
    <div
      title="Not read from any file"
      className="flex h-8 w-full min-w-0 items-center gap-1 rounded-md border border-dashed border-zinc-400 px-2.5 text-xs text-zinc-700 dark:border-zinc-600 dark:text-zinc-300"
    >
      <span className="shrink-0 font-semibold">From the session</span>
      <span className="truncate opacity-80">· not read from a file</span>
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
  related,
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
  /** What a selected after-compaction step sends again. */
  related: Set<string>;
  onSelect: (id: string, el: HTMLElement) => void;
}) {
  const sources = visibleSources(group, showDims);
  const step = band.role === "compaction";
  const targets = step ? stepTargets(map, group, showDims) : [];
  const refKind: LoadSourceKind = group.afterCompaction?.rule === "onDemand" ? "onDemand" : "sent";
  const rows = [
    ...targets.map(() => ({ kind: refKind, height: LINE })),
    ...sources.map((source) => ({ kind: source.kind, height: CARD })),
    ...(group.fromSession ? [{ kind: "sent" as const, height: LINE }] : []),
  ];
  const anySent = rows.some((row) => row.kind === "sent");
  const groupRing = cardRing(selection, group, null, related);
  const role = ROLE_STYLE[band.role];
  const label = step
    ? `step ${number} · ${group.title}`
    : number !== null
      ? `${number} · ${group.title}`
      : group.title;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] items-center">
      <div className="flex min-w-0 flex-col gap-1.5">
        {targets.map((target) => {
          const id = selectionId(target) ?? target.group.id;
          return (
            <TargetCard
              key={`to:${id}`}
              target={target}
              copy={{ id, key: `step:${group.id}:${id}`, label: `step ${number}`, copy: "step" }}
              number={numbers.get(target.group.id) ?? null}
              // A copy shows the selection the way its card does.
              ring={cardRing(selection, target.group, target.source, related)}
              onSelect={(el) => onSelect(id, el)}
            />
          );
        })}
        {sources.map((source) => (
          <SourceCard
            key={source.id}
            source={source}
            copy={{ id: source.id, key: `main:${source.id}`, label: source.title, copy: "main" }}
            badge={sourceBadge(source, map.items)}
            status={sourceKindLabel(source.kind, band.role)}
            mark={step ? null : compactionMark(map, group, source)}
            ring={cardRing(selection, group, source, related)}
            onSelect={(el) => onSelect(source.id, el)}
          />
        ))}
        {group.fromSession && <SessionCard />}
      </div>
      <Connector rows={rows} active={groupRing !== null} />
      <button
        type="button"
        {...copyAttrs({ id: group.id, key: `main:${group.id}`, label, copy: "main" })}
        aria-pressed={groupRing === "selected"}
        onClick={(event) => onSelect(group.id, event.currentTarget)}
        className={cn(
          "flex w-full flex-col gap-[3px] rounded-lg border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          anySent
            ? cn(
                "bg-background",
                role.border,
                step && group.fromSession && targets.length === 0 && "border-dashed",
              )
            : "border-dashed border-zinc-400 bg-muted/50 dark:border-zinc-600",
          ringClass(groupRing),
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

/** A pill on the top or bottom edge that points to a copy of the selection off screen. */
function EdgePill({
  el,
  up,
  back,
  onShow,
}: {
  el: HTMLElement;
  up: boolean;
  back: boolean;
  onShow: () => void;
}) {
  const label = el.dataset.flowLabel ?? "";
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onShow}
      className="pointer-events-auto flex max-w-[90%] items-center gap-1.5 rounded-full border border-blue-600/40 bg-background px-3 py-1 text-xs shadow-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-blue-400/50"
    >
      <Arrow className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
      <span className="truncate">
        {back
          ? `Back to ${label}`
          : el.dataset.flowCopy === "step"
            ? `Also in After compaction · ${label}`
            : `${label} is selected ${up ? "above" : "below"}`}
      </span>
      {!back && <span className="shrink-0 font-semibold text-blue-700 dark:text-blue-300">Show</span>}
    </button>
  );
}

/** Sources on the left, what the model gets on the right, one tinted band per message role. */
export function Flow({
  map,
  showDims,
  selection,
  onSelect,
  reveal = 0,
  scrollRoot,
}: {
  map: LoadMap;
  showDims: boolean;
  selection: Selection | null;
  onSelect: (id: string) => void;
  /** Goes up by one when a link outside the flow selects a card: show it, scrolling only if it's off screen. */
  reveal?: number;
  /** The element the flow scrolls in; the window when absent. */
  scrollRoot?: RefObject<HTMLElement | null>;
}) {
  const scope = useRef<HTMLDivElement>(null);
  const id = selectionId(selection);
  const [edges, setEdges] = useState<Edges>({ above: null, below: null });
  // The copy that was on screen when a pill was used, so a pill can lead back to it.
  const [origin, setOrigin] = useState<{ id: string; key: string } | null>(null);
  const handled = useRef(reveal);

  const measure = useCallback(() => {
    if (!scope.current) return;
    const next = edgesOf(scope.current, scrollRoot?.current ?? null, id);
    setEdges((prev) => (prev.above === next.above && prev.below === next.below ? prev : next));
  }, [id, scrollRoot]);

  // Cards move whenever the flow renders, so look again after each render.
  useEffect(() => {
    measure();
  });

  useEffect(() => {
    const target: HTMLElement | Window = scrollRoot?.current ?? window;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    target.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
    };
  }, [scrollRoot, measure]);

  // A link elsewhere selected a card: flash it where it shows, or bring it on screen.
  useEffect(() => {
    if (reveal === handled.current) return;
    handled.current = reveal;
    if (!scope.current) return;
    const root = scrollRoot?.current ?? null;
    const copies = copiesOf(scope.current, id);
    const shown = copies.filter((el) => inView(el, root));
    if (shown.length > 0) {
      for (const el of shown) flash(el);
      return;
    }
    const target = copies.find((el) => el.dataset.flowCopy === "main") ?? copies[0];
    if (target) bringIntoView(target);
  }, [reveal, id, scrollRoot]);

  const pick = (next: string, clicked: HTMLElement) => {
    onSelect(next);
    // Show the other places the card appears that are on screen.
    if (!scope.current) return;
    const root = scrollRoot?.current ?? null;
    for (const el of copiesOf(scope.current, next)) if (el !== clicked && inView(el, root)) flash(el);
  };

  const show = (el: HTMLElement) => {
    const root = scrollRoot?.current ?? null;
    const here = scope.current ? copiesOf(scope.current, id).find((copy) => inView(copy, root)) : undefined;
    if (id && here?.dataset.flowKey) setOrigin({ id, key: here.dataset.flowKey });
    bringIntoView(el);
  };
  const isBack = (el: HTMLElement) =>
    origin !== null && origin.id === id && origin.key === el.dataset.flowKey;

  // Hooks, settings and automations shape the session but are not sent, so they get no number.
  // After compaction the order starts again, so its steps count from 1.
  const numbers = new Map<string, number>();
  const steps = new Map<string, number>();
  for (const band of map.bands) {
    if (band.role === "session") continue;
    const into = band.role === "compaction" ? steps : numbers;
    for (const group of band.groups) into.set(group.id, into.size + 1);
  }
  const related = stepRelated(map, selection, showDims);
  return (
    <div ref={scope} className="relative">
      <div className="pointer-events-none sticky top-2 z-20 flex h-0 items-start justify-center">
        {edges.above && (
          <EdgePill
            el={edges.above}
            up
            back={isBack(edges.above)}
            onShow={() => edges.above && show(edges.above)}
          />
        )}
      </div>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Where it comes from</span>
          <span />
          <span>What the model gets, in order</span>
        </div>
        {map.bands.map((band) => (
          <div
            key={band.label}
            className={cn(
              "flex flex-col gap-2.5 rounded-[10px] px-3 pb-3 pt-2.5",
              ROLE_STYLE[band.role].band,
            )}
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
                related={related}
                onSelect={pick}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="pointer-events-none sticky bottom-2 z-20 flex h-0 items-end justify-center">
        {edges.below && (
          <EdgePill
            el={edges.below}
            up={false}
            back={isBack(edges.below)}
            onShow={() => edges.below && show(edges.below)}
          />
        )}
      </div>
    </div>
  );
}
