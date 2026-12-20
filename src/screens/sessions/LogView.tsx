import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RunMarkdown } from "@/components/RunMarkdown";
import { Button } from "@/components/ui/button";
import { maskTextSecrets } from "@/lib/mask";
import {
  activityCounts,
  filterCounts,
  formatDuration,
  isWrite,
  itemLine,
  itemMatches,
  LOG_FILTERS,
  type LogFilter,
  logTag,
  matchesFilter,
  mcpGroups,
  mcpLabel,
} from "@/lib/sessions";
import type { SessionItem, SessionTranscript, SessionTurn } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { Focus } from "@/screens/SessionsScreen";
import { copyText, ItemBody, useMoreText, WriteBadge } from "./common";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const GRID = "grid grid-cols-[66px_50px_minmax(0,1fr)_58px_30px] items-baseline gap-x-2";

const TAG_TONES: Record<string, string> = {
  you: "font-semibold text-foreground",
  final: "font-semibold text-codex",
  codex: "text-codex",
  exec: "text-muted-foreground",
  "!sh": "text-amber-600 dark:text-amber-400",
  mcp: "text-blue-600 dark:text-blue-400",
  tool: "text-blue-600 dark:text-blue-400",
  web: "text-blue-600 dark:text-blue-400",
  patch: "text-amber-600 dark:text-amber-400",
  image: "text-pink-600 dark:text-pink-400",
  agent: "text-violet-600 dark:text-violet-400",
  plan: "text-codex",
  think: "text-muted-foreground/70",
  ctx: "text-muted-foreground/70",
  step: "text-muted-foreground",
};

function editable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function LogView({
  transcript,
  focus,
  query,
  onOpen,
  onFind,
}: {
  transcript: SessionTranscript;
  focus: Focus | null;
  query: string;
  onOpen: (threadId: string) => void;
  onFind: () => void;
}) {
  const threadId = transcript.session.threadId;
  const { items, turns } = transcript;
  const [filter, setFilter] = useState<LogFilter>("all");
  const [turnFilter, setTurnFilter] = useState<number | null>(null);
  const [mcpServer, setMcpServer] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const rows = useRef(new Map<string, HTMLElement>());
  const inTurn = useMemo(
    () => (turnFilter == null ? items : items.filter((item) => item.turn === turnFilter)),
    [items, turnFilter],
  );
  const counts = useMemo(() => filterCounts(inTurn), [inTurn]);
  const servers = useMemo(() => mcpGroups(inTurn), [inTurn]);
  const visible = useMemo(
    () =>
      inTurn.filter(
        (item) =>
          matchesFilter(item, filter) &&
          (filter !== "mcp" || mcpServer == null || mcpLabel(item) === mcpServer) &&
          itemMatches(item, query),
      ),
    [inTurn, filter, mcpServer, query],
  );
  const turnByIndex = useMemo(() => new Map(turns.map((turn) => [turn.index, turn])), [turns]);
  const byTurn = useMemo(() => {
    const map = new Map<number, SessionItem[]>();
    for (const item of items) map.set(item.turn, [...(map.get(item.turn) ?? []), item]);
    return map;
  }, [items]);

  const select = useCallback((id: string | null, scroll = true) => {
    setSelected(id);
    if (id && scroll) requestAnimationFrame(() => rows.current.get(id)?.scrollIntoView({ block: "nearest" }));
  }, []);
  const toggle = useCallback(
    (id: string) =>
      setExpanded((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );

  // Handlers read the latest rows here, so key bindings and focus requests stay subscribed once.
  const latest = useRef({ items, visible, selected, turns, turnFilter });
  latest.current = { items, visible, selected, turns, turnFilter };
  useEffect(() => {
    if (!focus) return;
    const { items, visible } = latest.current;
    if (!items.some((item) => item.id === focus.id)) return;
    if (!visible.some((item) => item.id === focus.id)) {
      setFilter("all");
      setTurnFilter(null);
    }
    setExpanded((previous) => new Set(previous).add(focus.id));
    setSelected(focus.id);
    requestAnimationFrame(() => rows.current.get(focus.id)?.scrollIntoView({ block: "center" }));
  }, [focus]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || editable(event.target)) return;
      // A focused button already answers Enter and Space.
      if (
        (event.key === "Enter" || event.key === " ") &&
        event.target instanceof HTMLElement &&
        event.target.closest("button, a")
      )
        return;
      const { visible, selected, turns, turnFilter } = latest.current;
      const index = visible.findIndex((item) => item.id === selected);
      const move = (delta: number) => {
        const next = visible[Math.min(visible.length - 1, Math.max(0, index < 0 ? 0 : index + delta))];
        if (next) select(next.id);
      };
      const current = index >= 0 ? visible[index] : undefined;
      switch (event.key) {
        case "j":
        case "ArrowDown":
          move(1);
          break;
        case "k":
        case "ArrowUp":
          move(-1);
          break;
        case "Enter":
        case "o":
          if (current) toggle(current.id);
          break;
        case "e": {
          const after = [...visible.slice(index + 1), ...visible.slice(0, index + 1)];
          const error = after.find((item) => item.failed);
          if (error) select(error.id);
          break;
        }
        case "c":
          if (current) void copyText(current.text ?? itemLine(current));
          break;
        case "/":
          onFind();
          break;
        case "[":
          setTurnFilter(
            turnFilter == null ? (turns.at(-1)?.index ?? null) : turnFilter > 1 ? turnFilter - 1 : null,
          );
          break;
        case "]":
          setTurnFilter(
            turnFilter == null
              ? (turns[0]?.index ?? null)
              : turnFilter < turns.length
                ? turnFilter + 1
                : null,
          );
          break;
        case "g":
          if (visible[0]) select(visible[0].id);
          break;
        case "G":
          if (visible.at(-1)) select(visible.at(-1)!.id);
          break;
        default:
          if (/^[0-9]$/.test(event.key)) {
            const number = Number(event.key);
            setTurnFilter(number === 0 || number > turns.length ? null : number);
            break;
          }
          return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onFind, select, toggle]);

  let previousTurn = -1;
  return (
    <div className="flex min-h-0 flex-1 flex-col font-mono text-xs">
      <div className="shrink-0 space-y-1.5 border-b px-4 py-2">
        <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Kinds">
          {LOG_FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              disabled={value !== "all" && counts[value] === 0}
              onClick={() => {
                setFilter(value);
                setMcpServer(null);
              }}
              className={cn(
                "rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40",
                filter === value &&
                  "border-foreground/40 bg-foreground text-background hover:text-background",
                value === "errors" &&
                  counts.errors > 0 &&
                  filter !== value &&
                  "text-red-700 dark:text-red-400",
              )}
            >
              {label.toLowerCase()} <span className="tabular-nums opacity-70">{counts[value]}</span>
            </button>
          ))}
        </div>
        {filter === "mcp" && servers.length > 1 && (
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="MCP servers">
            <span className="mr-1 text-[11px] text-muted-foreground">server</span>
            {[null, ...servers].map((group) => (
              <button
                key={group?.label ?? "all"}
                type="button"
                aria-pressed={mcpServer === (group?.label ?? null)}
                onClick={() => setMcpServer(group?.label ?? null)}
                className={cn(
                  "rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground",
                  mcpServer === (group?.label ?? null) &&
                    "border-foreground/40 bg-foreground text-background hover:text-background",
                )}
              >
                {group ? (
                  <>
                    {group.label} <span className="tabular-nums opacity-70">{group.calls}</span>
                    {group.failed > 0 && (
                      <span className="text-red-700 dark:text-red-400"> · {group.failed} failed</span>
                    )}
                  </>
                ) : (
                  "all"
                )}
              </button>
            ))}
          </div>
        )}
        {turns.length > 1 && (
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Turns">
            <span className="mr-1 text-[11px] text-muted-foreground">turn</span>
            {[null, ...turns.map((turn) => turn.index)].map((index) => (
              <button
                key={index ?? "all"}
                type="button"
                aria-pressed={turnFilter === index}
                onClick={() => setTurnFilter(index)}
                className={cn(
                  "min-w-6 rounded border px-1 py-0.5 text-[11px] tabular-nums text-muted-foreground hover:text-foreground",
                  index != null && turnByIndex.get(index)?.shell && "border-dashed",
                  turnFilter === index &&
                    "border-foreground/40 bg-foreground text-background hover:text-background",
                )}
              >
                {index ?? "all"}
              </button>
            ))}
          </div>
        )}
      </div>
      <section aria-label="Transcript log" className="min-h-0 flex-1 overflow-y-auto">
        {visible.length === 0 && <p className="p-4 text-muted-foreground">No rows match.</p>}
        {visible.map((item) => {
          const header = item.turn !== previousTurn;
          previousTurn = item.turn;
          const turn = turnByIndex.get(item.turn);
          return (
            <Fragment key={item.id}>
              {header && turn && <TurnRow turn={turn} items={byTurn.get(turn.index) ?? []} />}
              <LogRow
                item={item}
                threadId={threadId}
                selected={selected === item.id}
                expanded={expanded.has(item.id)}
                rowRef={(element) => {
                  if (element) rows.current.set(item.id, element);
                  else rows.current.delete(item.id);
                }}
                onClick={() => {
                  select(item.id, false);
                  toggle(item.id);
                }}
                onOpen={onOpen}
              />
            </Fragment>
          );
        })}
      </section>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-1.5 text-[10.5px] text-muted-foreground">
        {[
          ["j/k", "move"],
          ["↵", "open"],
          ["/", "filter"],
          ["[ ]", "turn"],
          ["1–9", "jump to turn"],
          ["e", "next error"],
          ["c", "copy"],
        ].map(([key, label]) => (
          <span key={key}>
            <kbd className="rounded border bg-muted px-1 font-mono text-[10px] text-foreground">{key}</kbd>{" "}
            {label}
          </span>
        ))}
        <span className="ml-auto tabular-nums">
          {visible.length} of {items.length} shown
        </span>
      </div>
    </div>
  );
}

function TurnRow({ turn, items }: { turn: SessionTurn; items: SessionItem[] }) {
  const prompt = items.find((item) => item.kind === "user");
  const counts = activityCounts(items);
  const summary = [
    turn.durationMs != null && formatDuration(turn.durationMs),
    counts.commands > 0 && `${counts.commands} cmd`,
    counts.tools > 0 && `${counts.tools} tool`,
    counts.edits > 0 && `${counts.files} files`,
    counts.failed > 0 && `${counts.failed} failed`,
    turn.status && turn.status !== "completed" && turn.status,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={cn(GRID, "sticky top-0 z-10 border-y bg-muted px-4 py-1 text-[11px]")}>
      <span className="tabular-nums text-muted-foreground">
        {turn.startedAt != null ? clock.format(new Date(turn.startedAt)) : ""}
      </span>
      <span className="font-semibold">turn {turn.index}</span>
      <span className="truncate font-sans text-muted-foreground">
        {turn.shell ? "shell command" : (prompt?.title ?? "")}
      </span>
      <span className="col-span-2 truncate text-right text-muted-foreground">{summary}</span>
    </div>
  );
}

function LogRow({
  item,
  threadId,
  selected,
  expanded,
  rowRef,
  onClick,
  onOpen,
}: {
  item: SessionItem;
  threadId: string;
  selected: boolean;
  expanded: boolean;
  rowRef: (element: HTMLElement | null) => void;
  onClick: () => void;
  onOpen: (threadId: string) => void;
}) {
  const tag = logTag(item);
  const message = item.kind === "user" || item.kind === "assistant" || item.kind === "plan";
  const status =
    item.kind === "command" && item.exitCode != null
      ? item.exitCode === 0
        ? "✓"
        : String(item.exitCode)
      : item.failed
        ? "✗"
        : "";
  return (
    <div
      ref={rowRef}
      className={cn(
        "border-l-2 border-transparent [contain-intrinsic-size:auto_26px] [content-visibility:auto]",
        item.failed && "bg-red-500/[0.06]",
        selected && "border-codex bg-accent",
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onClick}
        className={cn(GRID, "w-full px-4 py-[3px] text-left hover:bg-accent/50 focus-visible:outline-none")}
      >
        <span className="tabular-nums text-muted-foreground/80">
          {item.createdAt != null ? clock.format(new Date(item.createdAt)) : ""}
        </span>
        <span className={cn("truncate", TAG_TONES[tag])}>{tag}</span>
        <span
          className={cn(
            message ? "line-clamp-3 whitespace-pre-wrap font-sans text-[12.5px] leading-snug" : "truncate",
            item.kind === "reasoning" || item.kind === "compaction" ? "text-muted-foreground" : "",
          )}
        >
          {isWrite(item) && <WriteBadge className="mr-1.5 align-[1px]" />}
          {item.kind === "tool" && item.detail.app ? (
            <span className="text-muted-foreground">{item.detail.app} · </span>
          ) : null}
          {message ? (item.text ?? item.title) : maskTextSecrets(itemLine(item).split("\n")[0] ?? "")}
          {item.kind === "command" && item.title.includes("\n") && (
            <span className="text-muted-foreground"> …+{item.title.split("\n").length - 1} lines</span>
          )}
        </span>
        <span className="text-right tabular-nums text-muted-foreground">
          {formatDuration(item.durationMs)}
        </span>
        <span
          className={cn(
            "text-right tabular-nums",
            status === "✓" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400",
          )}
        >
          {status}
        </span>
      </button>
      {expanded && <Expanded item={item} threadId={threadId} onOpen={onOpen} />}
    </div>
  );
}

function Expanded({
  item,
  threadId,
  onOpen,
}: {
  item: SessionItem;
  threadId: string;
  onOpen: (threadId: string) => void;
}) {
  const more = useMoreText(threadId, item);
  const message = item.kind === "user" || item.kind === "assistant" || item.kind === "plan";
  return (
    <div className="space-y-2 pb-2 pl-[148px] pr-4">
      {message ? (
        <div className="rounded-md border bg-background p-3 font-sans">
          <RunMarkdown text={more.text} />
          {more.more && (
            <Button
              variant="outline"
              size="sm"
              className="mt-2 h-7 text-xs"
              disabled={more.loading}
              onClick={more.load}
            >
              {more.loading ? "Loading…" : "Load more text"}
            </Button>
          )}
        </div>
      ) : (
        <>
          {item.kind === "command" && (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-2 text-[11px]">
              <span className="select-none text-muted-foreground">$ </span>
              {maskTextSecrets(item.title)}
            </pre>
          )}
          {(item.detail.cwd || item.detail.path) && (
            <p className="break-all text-[10.5px] text-muted-foreground">
              {item.detail.cwd ?? item.detail.path}
            </p>
          )}
          {item.kind === "agent" && (item.detail.threadIds?.length ?? 0) > 0 && (
            <div className="flex gap-1">
              {item.detail.threadIds!.map((thread) => (
                <Button
                  key={thread}
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => onOpen(thread)}
                >
                  Open transcript
                </Button>
              ))}
            </div>
          )}
          {item.hasBody && <ItemBody threadId={threadId} item={item} />}
        </>
      )}
    </div>
  );
}
