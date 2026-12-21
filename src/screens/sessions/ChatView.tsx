import {
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Globe,
  ImageIcon,
  ListChecks,
  Plug,
  Sparkle,
  SquareTerminal,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RunMarkdown } from "@/components/RunMarkdown";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import {
  activityCounts,
  activityLabel,
  basename,
  type ChatSegment,
  chatSegments,
  formatDuration,
  formatTokens,
  isWrite,
  itemLine,
} from "@/lib/sessions";
import type { SessionItem, SessionTranscript, SessionTurn } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { Focus } from "@/screens/SessionsScreen";
import { CopyButton, ExitBadge, ItemBody, useMoreText, WriteBadge } from "./common";

const SEGMENT_WINDOW = 200;
const LONG_PROMPT = 1500;
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const time = (ms: number | null) => (ms == null ? "" : timeFormat.format(new Date(ms)));

interface Context {
  threadId: string;
  cwd: string | null;
  contextWindow: number | null;
  focusId: string | null;
  domId: (id: string) => string;
  onOpen: (threadId: string) => void;
}

function relative(path: string, cwd: string | null): string {
  if (cwd && path.startsWith(`${cwd.replace(/\/+$/, "")}/`))
    return path.slice(cwd.replace(/\/+$/, "").length + 1);
  return path;
}

export function ChatView({
  transcript,
  focus,
  query,
  onOpen,
}: {
  transcript: SessionTranscript;
  focus: Focus | null;
  query: string;
  onOpen: (threadId: string) => void;
}) {
  const { turns, items } = transcript;
  const scroller = useRef<HTMLDivElement>(null);
  const byTurn = useMemo(() => {
    const map = new Map<number, SessionItem[]>();
    for (const item of items) {
      const list = map.get(item.turn);
      if (list) list.push(item);
      else map.set(item.turn, [item]);
    }
    return map;
  }, [items]);
  const ids = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items]);
  const lastTurn = turns.at(-1)?.index ?? 0;
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set([lastTurn]));
  const [pendingScroll, setPendingScroll] = useState<string | null>(null);
  const toggle = useCallback(
    (index: number, open?: boolean) =>
      setExpanded((previous) => {
        const next = new Set(previous);
        if (open ?? !next.has(index)) next.add(index);
        else next.delete(index);
        return next;
      }),
    [],
  );
  // A new turn in a running session opens like the first view did.
  useEffect(() => {
    if (lastTurn) toggle(lastTurn, true);
  }, [lastTurn, toggle]);
  useEffect(() => {
    if (!focus) return;
    const item = items.find((candidate) => candidate.id === focus.id);
    if (!item) return;
    toggle(item.turn, true);
    setPendingScroll(`si-${ids.get(item.id)}`);
  }, [focus, items, ids, toggle]);
  useLayoutEffect(() => {
    if (!pendingScroll) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(pendingScroll)?.scrollIntoView({ block: "center" });
      setPendingScroll(null);
    });
    return () => cancelAnimationFrame(frame);
  });
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (initialized.current || !scroller.current) return;
    initialized.current = true;
    scroller.current.scrollTop = scroller.current.scrollHeight;
  });
  const context: Context = {
    threadId: transcript.session.threadId,
    cwd: transcript.session.cwd,
    contextWindow: transcript.meta.contextWindow,
    focusId: focus?.id ?? null,
    domId: (id) => `si-${ids.get(id)}`,
    onOpen,
  };
  const goToTurn = (index: number) => {
    toggle(index, true);
    setPendingScroll(`turn-${index}`);
  };

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[920px] space-y-5 px-6 pb-16 pt-4">
        {turns.length > 1 && (
          <nav aria-label="Turns" className="flex flex-wrap items-center gap-1 text-[11px]">
            <span className="mr-1 text-muted-foreground">Turns</span>
            {turns.map((turn) => (
              <button
                key={turn.id}
                type="button"
                onClick={() => goToTurn(turn.index)}
                className={cn(
                  "rounded border px-1.5 py-0.5 tabular-nums text-muted-foreground hover:text-foreground",
                  turn.shell && "border-dashed",
                  expanded.has(turn.index) && "border-codex/50 text-foreground",
                )}
              >
                {turn.index}
              </button>
            ))}
            <button
              type="button"
              className="ml-2 text-muted-foreground hover:text-foreground"
              onClick={() =>
                setExpanded(
                  expanded.size >= turns.length ? new Set([lastTurn]) : new Set(turns.map((t) => t.index)),
                )
              }
            >
              {expanded.size >= turns.length ? "Collapse earlier" : "Expand all"}
            </button>
          </nav>
        )}
        {turns.map((turn) => {
          const own = byTurn.get(turn.index) ?? [];
          if (turn.shell) return <ShellTurn key={turn.id} turn={turn} items={own} context={context} />;
          return expanded.has(turn.index) ? (
            <TurnView
              key={turn.id}
              turn={turn}
              items={own}
              context={context}
              query={query}
              onCollapse={turns.length > 1 ? () => toggle(turn.index, false) : undefined}
            />
          ) : (
            <TurnCard key={turn.id} turn={turn} items={own} onExpand={() => goToTurn(turn.index)} />
          );
        })}
      </div>
    </div>
  );
}

function turnMeta(turn: SessionTurn, contextWindow: number | null): string {
  return [
    turn.durationMs != null && formatDuration(turn.durationMs),
    turn.tokens != null && `${formatTokens(turn.tokens)} tokens`,
    turn.peakContext != null &&
      `peak context ${formatTokens(turn.peakContext)}${
        contextWindow ? ` (${Math.round((turn.peakContext / contextWindow) * 100)}%)` : ""
      }`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function StatusNote({ turn }: { turn: SessionTurn }) {
  if (!turn.status || turn.status === "completed") return null;
  const label = { inProgress: "In progress", interrupted: "Interrupted", failed: "Failed" }[turn.status];
  return (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 text-[10px] font-medium",
        turn.status === "inProgress"
          ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
          : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
      )}
    >
      {label ?? turn.status}
    </span>
  );
}

function TurnCard({
  turn,
  items,
  onExpand,
}: {
  turn: SessionTurn;
  items: SessionItem[];
  onExpand: () => void;
}) {
  const prompt = items.find((item) => item.kind === "user");
  const answer = items.find((item) => item.id === turn.finalItemId);
  const counts = activityCounts(items);
  return (
    <button
      type="button"
      id={`turn-${turn.index}`}
      onClick={onExpand}
      className="group block w-full rounded-lg border bg-card px-4 py-3 text-left transition-colors hover:border-foreground/20"
    >
      <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
        <span className="font-medium text-foreground">Turn {turn.index}</span>
        <span>{time(turn.startedAt)}</span>
        {turn.durationMs != null && <span>· {formatDuration(turn.durationMs)}</span>}
        <StatusNote turn={turn} />
      </span>
      {prompt && <span className="mt-1.5 line-clamp-2 block text-[13px] font-medium">{prompt.title}</span>}
      {answer && (
        <span className="mt-1 line-clamp-1 block text-xs text-muted-foreground">
          <span className="text-codex">↳ </span>
          {answer.title}
        </span>
      )}
      <span className="mt-2 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
        {counts.commands > 0 && <span>{counts.commands} commands</span>}
        {counts.tools > 0 && <span>{counts.tools} tools</span>}
        {counts.edits > 0 && <span>{counts.files} files edited</span>}
        {counts.failed > 0 && <span className="text-red-700 dark:text-red-400">{counts.failed} failed</span>}
        {turn.tokens != null && <span>{formatTokens(turn.tokens)} tokens</span>}
      </span>
    </button>
  );
}

function ShellTurn({ turn, items, context }: { turn: SessionTurn; items: SessionItem[]; context: Context }) {
  return (
    <div id={`turn-${turn.index}`} className="flex flex-col items-end gap-1">
      {items
        .filter((item) => item.kind === "command")
        .map((item) => (
          <ShellPill key={item.id} item={item} context={context} />
        ))}
    </div>
  );
}

function ShellPill({ item, context }: { item: SessionItem; context: Context }) {
  const [open, setOpen] = useState(false);
  return (
    <div id={context.domId(item.id)} className="flex max-w-[80%] flex-col items-end gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex items-center gap-2 rounded-full border border-dashed px-3 py-1 font-mono text-xs hover:bg-accent/60",
          context.focusId === item.id && "ring-2 ring-codex/50",
        )}
      >
        <span className="text-amber-600 dark:text-amber-400">!</span>
        <span className="truncate">{maskTextSecrets(item.title)}</span>
        <ExitBadge item={item} />
      </button>
      {open && <ItemBody threadId={context.threadId} item={item} className="w-full min-w-[320px]" />}
    </div>
  );
}

function TurnView({
  turn,
  items,
  context,
  query,
  onCollapse,
}: {
  turn: SessionTurn;
  items: SessionItem[];
  context: Context;
  query: string;
  onCollapse?: () => void;
}) {
  const segments = useMemo(() => chatSegments(items), [items]);
  const focusIndex = context.focusId
    ? segments.findIndex((segment) => segmentHas(segment, context.focusId!))
    : -1;
  const [shown, setShown] = useState(SEGMENT_WINDOW);
  useEffect(() => {
    if (focusIndex >= 0) setShown((value) => Math.max(value, segments.length - focusIndex));
  }, [focusIndex, segments.length]);
  const start = Math.max(0, segments.length - shown);
  const meta = turnMeta(turn, context.contextWindow);
  return (
    <section id={`turn-${turn.index}`} aria-label={`Turn ${turn.index}`} className="space-y-3">
      <div className="flex items-center gap-2 border-b pb-1.5 text-[11px] text-muted-foreground">
        {onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            className="flex items-center gap-1 font-medium text-foreground hover:text-codex"
          >
            <ChevronDown className="h-3.5 w-3.5" /> Turn {turn.index}
          </button>
        ) : (
          <span className="font-medium text-foreground">Turn {turn.index}</span>
        )}
        <span>{time(turn.startedAt)}</span>
        <StatusNote turn={turn} />
      </div>
      {start > 0 && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => setShown((value) => value + SEGMENT_WINDOW)}
        >
          Show {Math.min(start, SEGMENT_WINDOW)} earlier steps ({start} hidden)
        </Button>
      )}
      {segments.slice(start).map((segment) => (
        <Segment
          key={segment.type === "item" ? segment.item.id : `${segment.type}:${segment.id}`}
          segment={segment}
          turn={turn}
          context={context}
          query={query}
        />
      ))}
      {meta && <p className="pt-1 text-right text-[11px] text-muted-foreground">{meta}</p>}
    </section>
  );
}

function segmentHas(segment: ChatSegment, id: string): boolean {
  if (segment.type === "item") return segment.item.id === id;
  if (segment.type === "activity") return segment.items.some((item) => item.id === id);
  return false;
}

function Segment({
  segment,
  turn,
  context,
  query,
}: {
  segment: ChatSegment;
  turn: SessionTurn;
  context: Context;
  query: string;
}) {
  if (segment.type === "thinking") {
    return (
      <p className="flex items-center gap-1.5 pl-10 text-[11px] text-muted-foreground">
        <Brain className="h-3 w-3" /> Thought for {formatDuration(segment.durationMs)}
      </p>
    );
  }
  if (segment.type === "activity") {
    return (
      <ActivityGroup items={segment.items} thinkingMs={segment.thinkingMs} context={context} query={query} />
    );
  }
  const { item } = segment;
  const focused = context.focusId === item.id;
  const props = { item, context, focused };
  switch (item.kind) {
    case "user":
      return <UserBubble {...props} />;
    case "assistant":
      return item.id === turn.finalItemId ? (
        <FinalAnswer {...props} turn={turn} />
      ) : (
        <AssistantMessage {...props} />
      );
    case "plan":
      return <PlanCard {...props} />;
    case "compaction":
      return (
        <div
          id={context.domId(item.id)}
          className="flex items-center gap-3 py-1 text-[11px] text-muted-foreground"
        >
          <span className="h-px flex-1 bg-border" />
          Context compacted{item.durationMs != null ? ` · ${formatDuration(item.durationMs)}` : ""}
          <span className="h-px flex-1 bg-border" />
        </div>
      );
    case "fileChange":
      return <FileEditCard {...props} />;
    case "agent":
      return <AgentCard {...props} />;
    case "command":
      return (
        <div className="flex justify-end">
          <ShellPill item={item} context={context} />
        </div>
      );
    default:
      return <ActivityGroup items={[item]} thinkingMs={0} context={context} query={query} />;
  }
}

interface ItemProps {
  item: SessionItem;
  context: Context;
  focused: boolean;
}

function MoreText({ more, load, loading, error }: ReturnType<typeof useMoreText>) {
  return (
    <>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {describeError(error)}
        </p>
      )}
      {more && (
        <Button variant="outline" size="sm" className="h-7 text-xs" disabled={loading} onClick={load}>
          {loading ? "Loading…" : "Load more text"}
        </Button>
      )}
    </>
  );
}

function UserBubble({ item, context, focused }: ItemProps) {
  const more = useMoreText(context.threadId, item);
  const [full, setFull] = useState(false);
  const long = more.text.length > LONG_PROMPT;
  const text = long && !full ? `${more.text.slice(0, LONG_PROMPT)}…` : more.text;
  return (
    <div id={context.domId(item.id)} className="flex justify-end">
      <div
        className={cn(
          "max-w-[82%] space-y-2 rounded-2xl rounded-br-md bg-muted px-4 py-2.5",
          focused && "ring-2 ring-codex/50",
        )}
      >
        {Boolean(item.detail.skills?.length || item.detail.images?.length) && (
          <div className="flex flex-wrap gap-1">
            {item.detail.skills?.map((skill) => (
              <span
                key={skill}
                className="rounded bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-700 dark:text-violet-300"
              >
                ${skill}
              </span>
            ))}
            {item.detail.images?.map((image) => (
              <span
                key={image}
                title={image}
                className="flex items-center gap-1 rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                <ImageIcon className="h-3 w-3" /> {basename(image) || "Image"}
              </span>
            ))}
          </div>
        )}
        {text && <RunMarkdown text={text} />}
        {long && (
          <button
            type="button"
            className="text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => setFull((value) => !value)}
          >
            {full ? "Show less" : "Show full prompt"}
          </button>
        )}
        <MoreText {...more} />
      </div>
    </div>
  );
}

function Avatar() {
  return (
    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-codex text-[11px] font-semibold text-codex-foreground">
      C
    </span>
  );
}

function AssistantMessage({ item, context, focused }: ItemProps) {
  const more = useMoreText(context.threadId, item);
  return (
    <div
      id={context.domId(item.id)}
      className={cn(
        "flex gap-3 rounded-md",
        focused && "ring-2 ring-codex/50 ring-offset-4 ring-offset-background",
      )}
    >
      <Avatar />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[11px] text-muted-foreground">
          Codex{item.phase === "commentary" ? " · update" : ""} · {time(item.createdAt)}
        </p>
        <RunMarkdown text={more.text} />
        <MoreText {...more} />
      </div>
    </div>
  );
}

function FinalAnswer({ item, context, focused, turn }: ItemProps & { turn: SessionTurn }) {
  const more = useMoreText(context.threadId, item);
  return (
    <div
      id={context.domId(item.id)}
      className={cn("overflow-hidden rounded-lg border border-codex/40", focused && "ring-2 ring-codex/50")}
    >
      <div className="flex items-center gap-2 border-b border-codex/30 bg-codex/10 px-3 py-1.5 text-[11px]">
        <Sparkle className="h-3.5 w-3.5 text-codex" />
        <span className="font-medium text-codex">Final answer</span>
        <span className="text-muted-foreground">
          {time(item.createdAt)}
          {turn.durationMs != null ? ` · worked ${formatDuration(turn.durationMs)}` : ""}
        </span>
        <CopyButton text={more.text} className="ml-auto h-6" />
      </div>
      <div className="space-y-2 px-4 py-3">
        <RunMarkdown text={more.text} />
        <MoreText {...more} />
      </div>
    </div>
  );
}

function PlanCard({ item, context, focused }: ItemProps) {
  const more = useMoreText(context.threadId, item);
  return (
    <div
      id={context.domId(item.id)}
      className={cn("ml-9 rounded-lg border border-dashed px-4 py-3", focused && "ring-2 ring-codex/50")}
    >
      <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <ListChecks className="h-3.5 w-3.5" /> Plan
      </p>
      <RunMarkdown text={more.text} />
      <MoreText {...more} />
    </div>
  );
}

function FileEditCard({ item, context, focused }: ItemProps) {
  const [open, setOpen] = useState(false);
  const files = item.detail.files ?? [];
  return (
    <div
      id={context.domId(item.id)}
      className={cn("ml-9 overflow-hidden rounded-lg border", focused && "ring-2 ring-codex/50")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 bg-muted/40 px-3 py-1.5 text-left text-[11px] hover:bg-muted/70"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <FileDiff className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
        <span className="font-medium">
          Edited {files.length} file{files.length === 1 ? "" : "s"}
        </span>
        {item.failed && <span className="text-red-700 dark:text-red-400">· failed</span>}
        <span className="ml-auto text-muted-foreground">{open ? "Hide diff" : "Show diff"}</span>
      </button>
      <ul className="divide-y">
        {files.map((file) => (
          <li key={file.path} className="flex items-center gap-2 px-3 py-1 font-mono text-[11px]">
            <span
              className={cn(
                "w-3 text-center font-semibold",
                file.kind === "add" && "text-emerald-600 dark:text-emerald-400",
                file.kind === "delete" && "text-red-600 dark:text-red-400",
                file.kind === "update" && "text-amber-600 dark:text-amber-400",
              )}
            >
              {file.kind === "add" ? "A" : file.kind === "delete" ? "D" : "M"}
            </span>
            <span className="min-w-0 flex-1 truncate" title={file.path}>
              {relative(file.path, context.cwd)}
              {file.movePath ? ` → ${relative(file.movePath, context.cwd)}` : ""}
            </span>
            <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span>
            <span className="text-red-600 dark:text-red-400">−{file.removed}</span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="border-t p-2">
          <ItemBody threadId={context.threadId} item={item} />
        </div>
      )}
    </div>
  );
}

function AgentCard({ item, context, focused }: ItemProps) {
  const [open, setOpen] = useState(false);
  const threads = item.detail.threadIds ?? [];
  return (
    <div
      id={context.domId(item.id)}
      className={cn(
        "ml-9 rounded-lg border border-violet-500/30 bg-violet-500/[0.04] px-3 py-2 text-xs",
        focused && "ring-2 ring-codex/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
        <span className="font-medium">{item.title}</span>
        {item.detail.model && <span className="text-muted-foreground">{item.detail.model}</span>}
        {item.durationMs != null && (
          <span className="text-muted-foreground">{formatDuration(item.durationMs)}</span>
        )}
        <span className="ml-auto flex gap-1">
          {item.hasBody && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => setOpen((v) => !v)}
            >
              {open ? "Hide prompt" : "Prompt"}
            </Button>
          )}
          {threads.map((thread, index) => (
            <Button
              key={thread}
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[11px]"
              title={thread}
              onClick={() => context.onOpen(thread)}
            >
              Open transcript{threads.length > 1 ? ` ${index + 1}` : ""}
            </Button>
          ))}
        </span>
      </div>
      {open && <ItemBody threadId={context.threadId} item={item} className="mt-2" mono={false} />}
    </div>
  );
}

function ActivityIcon({ item }: { item: SessionItem }) {
  const className = "h-3.5 w-3.5 shrink-0";
  switch (item.kind) {
    case "command":
      return <Terminal className={cn(className, "text-muted-foreground")} />;
    case "tool":
      return <Plug className={cn(className, "text-blue-600 dark:text-blue-400")} />;
    case "search":
      return <Globe className={cn(className, "text-blue-600 dark:text-blue-400")} />;
    case "image":
      return <ImageIcon className={cn(className, "text-pink-600 dark:text-pink-400")} />;
    default:
      return <SquareTerminal className={cn(className, "text-muted-foreground")} />;
  }
}

function ActivityGroup({
  items,
  thinkingMs,
  context,
  query,
}: {
  items: SessionItem[];
  thinkingMs: number;
  context: Context;
  query: string;
}) {
  const containsFocus = context.focusId != null && items.some((item) => item.id === context.focusId);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (containsFocus) setOpen(true);
  }, [containsFocus]);
  const failed = items.filter((item) => item.failed).length;
  const duration = items.reduce((total, item) => total + (item.durationMs ?? 0), 0);
  const single = items.length === 1 ? items[0] : undefined;
  return (
    <div className="ml-9 overflow-hidden rounded-lg border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] hover:bg-accent/50"
      >
        {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
        {single ? (
          <ActivityIcon item={single} />
        ) : (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <span
          className={cn(
            "min-w-0 truncate font-medium",
            single?.kind === "command" && "font-mono font-normal",
          )}
        >
          {single ? maskTextSecrets(itemLine(single)) : activityLabel(items)}
        </span>
        {failed > 0 && (
          <span className="shrink-0 rounded bg-red-500/10 px-1 text-red-700 dark:text-red-400">
            {failed} failed
          </span>
        )}
        <span className="ml-auto shrink-0 text-muted-foreground">
          {thinkingMs >= 1000 ? `thought ${formatDuration(thinkingMs)} · ` : ""}
          {duration > 0 ? formatDuration(duration) : ""}
        </span>
      </button>
      {open && (
        <ul className="divide-y border-t">
          {items.map((item) => (
            <ActivityRow
              key={item.id}
              item={item}
              context={context}
              highlight={!!query.trim() && item.id === context.focusId}
              autoOpen={single !== undefined || item.id === context.focusId}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ActivityRow({
  item,
  context,
  highlight,
  autoOpen,
}: {
  item: SessionItem;
  context: Context;
  highlight: boolean;
  autoOpen: boolean;
}) {
  const [open, setOpen] = useState(autoOpen);
  useEffect(() => {
    if (autoOpen) setOpen(true);
  }, [autoOpen]);
  const focused = context.focusId === item.id;
  const multiline = item.kind === "command" && item.title.includes("\n");
  return (
    <li
      id={context.domId(item.id)}
      className={cn(item.failed && "bg-red-500/[0.05]", focused && "bg-codex/10")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex w-full items-center gap-2 px-3 py-1 text-left text-[11.5px] hover:bg-accent/40",
          highlight && "ring-1 ring-inset ring-codex/60",
        )}
      >
        <ActivityIcon item={item} />
        <span className={cn("min-w-0 flex-1 truncate", item.kind === "command" && "font-mono")}>
          {item.kind === "tool" && item.detail.app ? (
            <span className="text-muted-foreground">{item.detail.app} · </span>
          ) : null}
          {maskTextSecrets(itemLine(item))}
        </span>
        {isWrite(item) && <WriteBadge />}
        <ExitBadge item={item} />
        {item.kind !== "command" && item.failed && (
          <span className="text-[10px] text-red-700 dark:text-red-400">error</span>
        )}
        <span className="w-12 shrink-0 text-right text-[10.5px] tabular-nums text-muted-foreground">
          {formatDuration(item.durationMs)}
        </span>
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-2 pl-8">
          {multiline && (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-2 font-mono text-[11px]">
              {maskTextSecrets(item.title)}
            </pre>
          )}
          {item.kind === "command" && item.detail.cwd && item.detail.cwd !== context.cwd && (
            <p className="font-mono text-[10.5px] text-muted-foreground">in {item.detail.cwd}</p>
          )}
          {item.kind === "image" && item.detail.path && (
            <p className="break-all font-mono text-[10.5px] text-muted-foreground">{item.detail.path}</p>
          )}
          {item.hasBody ? (
            <ItemBody threadId={context.threadId} item={item} />
          ) : (
            item.kind !== "image" && <p className="text-[11px] text-muted-foreground">No output.</p>
          )}
        </div>
      )}
    </li>
  );
}
