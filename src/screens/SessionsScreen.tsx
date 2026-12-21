import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  CornerDownRight,
  FolderOpen,
  GitBranch,
  GitFork,
  LockKeyhole,
  Plug,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { revealPath } from "@/components/PathActions";
import { TopBar } from "@/components/TopBar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs } from "@/components/ui/tabs";
import { describeError } from "@/lib/errors";
import { rpc } from "@/lib/rpc";
import {
  basename,
  formatDuration,
  formatTokens,
  groupSessions,
  itemMatches,
  type McpGroup,
  mcpGroups,
  resumeCommand,
  sessionStats,
} from "@/lib/sessions";
import type { SessionFork, SessionSummary, SessionTranscript } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ChatView } from "@/screens/sessions/ChatView";
import { CopyButton } from "@/screens/sessions/common";
import { LogView } from "@/screens/sessions/LogView";
import { type SessionView, useUiStore } from "@/state/uiStore";

export interface Focus {
  id: string;
  nonce: number;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function listTime(ms: number): string {
  const date = new Date(ms);
  return date.toDateString() === new Date().toDateString() ? timeFormat.format(date) : dayFormat.format(date);
}

export function SessionsScreen() {
  const view = useUiStore((s) => s.sessionView);
  const setView = useUiStore((s) => s.setSessionView);
  const threadId = useUiStore((s) => s.sessionThreadId);
  const setThreadId = useUiStore((s) => s.setSessionThreadId);
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["codexSessions"] }),
        queryClient.invalidateQueries({ queryKey: ["codexSession"] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        actions={
          <>
            <span className="hidden items-center gap-1 text-xs text-muted-foreground lg:flex">
              <LockKeyhole className="h-3 w-3" /> Read-only
            </span>
            <Tabs<SessionView>
              value={view}
              onValueChange={setView}
              items={[
                { value: "chat", label: "Chat" },
                { value: "log", label: "Log" },
              ]}
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2 text-xs"
              disabled={refreshing}
              onClick={() => void refresh()}
              title="Reload the session list and transcript"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} /> Refresh
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <SessionList selected={threadId} onSelect={setThreadId} />
        {threadId ? (
          <SessionReader key={threadId} threadId={threadId} view={view} onOpen={setThreadId} />
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            Select a session to read its transcript.
          </div>
        )}
      </div>
    </div>
  );
}

function SessionList({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [subagents, setSubagents] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim()), 250);
    return () => clearTimeout(timer);
  }, [input]);
  const list = useInfiniteQuery({
    queryKey: ["codexSessions", search, archived, subagents],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      rpc("list_codex_sessions", { search, archived, subagents, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 30_000,
  });
  const sessions = useMemo(() => list.data?.pages.flatMap((page) => page.sessions) ?? [], [list.data]);
  const groups = useMemo(() => groupSessions(sessions), [sessions]);
  const first = list.data?.pages[0];
  const newest = sessions[0]?.threadId;
  useEffect(() => {
    if (!selected && newest && !search && !archived && !subagents) onSelect(newest);
  }, [selected, newest, search, archived, subagents, onSelect]);

  return (
    <section aria-label="Codex sessions" className="flex w-[300px] shrink-0 flex-col border-r">
      <div className="space-y-2 border-b p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Search title, prompt, folder or branch"
            aria-label="Search sessions"
            className="h-8 pl-7 text-xs"
          />
        </div>
        <div className="flex gap-1">
          <FilterChip pressed={archived} onClick={() => setArchived((value) => !value)}>
            Archived
          </FilterChip>
          <FilterChip pressed={subagents} onClick={() => setSubagents((value) => !value)}>
            Subagents &amp; reviews
          </FilterChip>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.isLoading && <p className="p-3 text-xs text-muted-foreground">Loading sessions…</p>}
        {list.error && (
          <p role="alert" className="p-3 text-xs text-destructive">
            {describeError(list.error)}
          </p>
        )}
        {first?.warnings.map((warning) => (
          <p key={warning} role="alert" className="border-b p-3 text-xs text-destructive">
            {warning}
          </p>
        ))}
        {first && !first.available && (
          <p className="p-3 text-xs text-muted-foreground">No local Codex session database was found.</p>
        )}
        {first?.available && sessions.length === 0 && (
          <p className="p-3 text-xs text-muted-foreground">
            {search ? "No sessions match this search." : "No sessions recorded."}
          </p>
        )}
        {groups.map((group) => (
          <div key={group.label}>
            <h3 className="sticky top-0 z-10 bg-background/95 px-3 pb-1 pt-3 text-[11px] font-medium text-muted-foreground backdrop-blur">
              {group.label}
            </h3>
            {group.sessions.map((session) => (
              <SessionRow
                key={session.threadId}
                session={session}
                active={session.threadId === selected}
                onSelect={() => onSelect(session.threadId)}
              />
            ))}
          </div>
        ))}
        {list.hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            className="m-2 h-7 text-xs"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? "Loading…" : "Load older sessions"}
          </Button>
        )}
      </div>
    </section>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "rounded-md border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        pressed
          ? "border-transparent bg-foreground text-background"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function SessionRow({
  session,
  active,
  onSelect,
}: {
  session: SessionSummary;
  active: boolean;
  onSelect: () => void;
}) {
  const folder = basename(session.cwd);
  const agent = session.agentNickname ?? session.agentRole;
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "block w-full space-y-1 border-l-2 border-transparent px-3 py-2 text-left hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        active && "border-codex bg-accent",
      )}
    >
      <div className="flex items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-xs font-medium leading-snug">{session.title}</span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
          {listTime(session.updatedAt)}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
        {folder && (
          <span className="truncate font-mono" title={session.cwd ?? undefined}>
            {folder}
          </span>
        )}
        {session.gitBranch && (
          <span className="flex min-w-0 items-center gap-0.5 truncate font-mono">
            <GitBranch className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{session.gitBranch}</span>
          </span>
        )}
        {agent && (
          <span className="shrink-0 rounded bg-violet-500/10 px-1 text-violet-700 dark:text-violet-300">
            {agent}
          </span>
        )}
        {session.threadSource === "automation" && (
          <span className="shrink-0 rounded bg-muted px-1">automation</span>
        )}
        {isFork(session) && (
          <span
            className="flex shrink-0 items-center gap-0.5 rounded bg-muted px-1"
            title="Forked from another session"
          >
            <GitFork className="h-2.5 w-2.5" /> fork
          </span>
        )}
      </div>
    </button>
  );
}

/** A fork the parent link does not already cover, as it does for subagents and side chats. */
function isFork(session: SessionSummary): boolean {
  return session.forkedFrom != null && session.forkedFrom !== session.parentThreadId;
}

function mcpSummary(group: McpGroup): string {
  const parts = [`${group.calls} call${group.calls === 1 ? "" : "s"}`];
  if (group.failed) parts.push(`${group.failed} failed`);
  if (group.writes) parts.push(`${group.writes} not read-only`);
  return `${group.label}: ${parts.join(", ")}`;
}

function Chip({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground"
    >
      {children}
    </span>
  );
}

function SessionReader({
  threadId,
  view,
  onOpen,
}: {
  threadId: string;
  view: SessionView;
  onOpen: (threadId: string) => void;
}) {
  const transcript = useQuery({
    queryKey: ["codexSession", threadId],
    queryFn: () => rpc("get_codex_session", { threadId }),
    staleTime: Number.POSITIVE_INFINITY,
    // Follow a session that is still running; finished sessions reload only on Refresh.
    refetchInterval: (query) => {
      const last = query.state.data?.turns.at(-1);
      const recent = last?.startedAt != null && Date.now() - last.startedAt < 6 * 60 * 60 * 1000;
      return last?.status === "inProgress" && recent ? 10_000 : false;
    },
  });
  const data = transcript.data;
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<Focus | null>(null);
  const [matchIndex, setMatchIndex] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const focusFind = useCallback(() => findInput.current?.focus(), []);
  const matches = useMemo(
    () => (data && query.trim() ? data.items.filter((item) => itemMatches(item, query)) : []),
    [data, query],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        findInput.current?.focus();
        findInput.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const step = (delta: number) => {
    if (matches.length === 0) return;
    const next = (matchIndex + delta + matches.length) % matches.length;
    setMatchIndex(next);
    setFocus({ id: matches[next]!.id, nonce: Date.now() });
  };
  const latestAnswer = [...(data?.turns ?? [])].reverse().find((turn) => turn.finalItemId)?.finalItemId;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {data ? (
        <ReaderHeader
          transcript={data}
          onOpen={onOpen}
          fetching={transcript.isFetching}
          find={
            <div className="flex items-center gap-1">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={findInput}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setMatchIndex(-1);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      step(event.shiftKey ? -1 : 1);
                    } else if (event.key === "Escape") {
                      setQuery("");
                      event.currentTarget.blur();
                    }
                  }}
                  placeholder={view === "log" ? "Filter rows  /" : "Find  ⌘F"}
                  aria-label={view === "log" ? "Filter transcript rows" : "Find in transcript"}
                  className="h-7 w-44 pl-7 text-xs"
                />
              </div>
              {query.trim() && (
                <>
                  <span className="min-w-12 text-center text-[11px] tabular-nums text-muted-foreground">
                    {matches.length === 0
                      ? "0"
                      : view === "log"
                        ? `${matches.length}`
                        : `${Math.max(matchIndex + 1, 0)}/${matches.length}`}
                  </span>
                  {view === "chat" && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label="Previous match"
                        onClick={() => step(-1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label="Next match"
                        onClick={() => step(1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </>
              )}
              {latestAnswer && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 text-xs"
                  onClick={() => setFocus({ id: latestAnswer, nonce: Date.now() })}
                >
                  <CornerDownRight className="h-3 w-3" /> Latest answer
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <div className="shrink-0 border-b px-5 py-3">
          {transcript.isLoading && <p className="text-sm text-muted-foreground">Loading transcript…</p>}
          {transcript.error && (
            <p role="alert" className="text-sm text-destructive">
              {describeError(transcript.error)}
            </p>
          )}
        </div>
      )}
      {data?.notices.map((notice) => (
        <p key={notice} className="shrink-0 border-b bg-muted/40 px-5 py-2 text-xs text-muted-foreground">
          {notice}
        </p>
      ))}
      {data &&
        data.items.length > 0 &&
        (view === "chat" ? (
          <ChatView transcript={data} focus={focus} query={query} onOpen={onOpen} />
        ) : (
          <LogView transcript={data} focus={focus} query={query} onOpen={onOpen} onFind={focusFind} />
        ))}
      {data && data.items.length === 0 && data.source !== "unavailable" && (
        <p className="p-6 text-sm text-muted-foreground">This session has no visible items yet.</p>
      )}
    </div>
  );
}

function ForkLink({ fork, onOpen }: { fork: SessionFork; onOpen: (threadId: string) => void }) {
  const title = fork.parentTitle ?? "another session";
  return (
    <button
      type="button"
      className="flex min-w-0 max-w-full items-center gap-1 rounded text-violet-700 hover:underline dark:text-violet-300"
      title={`Open the session this one was forked from: ${title}`}
      onClick={() => onOpen(fork.parentThreadId)}
    >
      <GitFork className="h-3 w-3 shrink-0" />
      <span className="truncate">Forked from {title}</span>
      {fork.parentTurns != null && <span className="shrink-0">· after turn {fork.parentTurns}</span>}
    </button>
  );
}

function ReaderHeader({
  transcript,
  onOpen,
  fetching,
  find,
}: {
  transcript: SessionTranscript;
  onOpen: (threadId: string) => void;
  fetching: boolean;
  find: React.ReactNode;
}) {
  const { session, meta } = transcript;
  const stats = useMemo(() => sessionStats(transcript), [transcript]);
  const servers = useMemo(() => mcpGroups(transcript.items), [transcript]);
  const writes = servers.reduce((total, group) => total + group.writes, 0);
  const shellTurns = transcript.turns.filter((turn) => turn.shell).length;
  const contextWindow = meta.contextWindow;
  return (
    <div className="shrink-0 space-y-2 border-b px-5 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        {session.parentThreadId && (
          <button
            type="button"
            className="flex items-center gap-0.5 rounded text-violet-700 hover:underline dark:text-violet-300"
            onClick={() => onOpen(session.parentThreadId!)}
          >
            <ChevronLeft className="h-3 w-3" /> Parent session
          </button>
        )}
        {transcript.fork && isFork(session) && <ForkLink fork={transcript.fork} onOpen={onOpen} />}
        {session.cwd && (
          <span className="font-mono" title={session.cwd}>
            {session.cwd}
          </span>
        )}
        {session.gitBranch && (
          <span className="flex items-center gap-0.5 font-mono">
            <GitBranch className="h-3 w-3" /> {session.gitBranch}
          </span>
        )}
        {session.createdAt > 0 && <span>{new Date(session.createdAt).toLocaleString()}</span>}
        {fetching && <RefreshCw className="h-3 w-3 animate-spin" aria-label="Refreshing transcript" />}
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold leading-snug">{session.title}</h2>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {find}
          <CopyButton text={resumeCommand(session.threadId)} label="Resume command" />
          {transcript.rolloutPath && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              title={transcript.rolloutPath}
              onClick={() => void revealPath(transcript.rolloutPath!)}
            >
              <FolderOpen className="h-3 w-3" /> Reveal log
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        {meta.model && (
          <Chip>
            <Sparkles className="h-3 w-3 text-codex" />
            {meta.model}
            {meta.reasoningEffort ? ` · ${meta.reasoningEffort}` : ""}
          </Chip>
        )}
        {meta.cliVersion && <Chip>cli {meta.cliVersion}</Chip>}
        {meta.sandbox && <Chip title="Sandbox policy">{meta.sandbox}</Chip>}
        <Chip>
          {transcript.turns.length} turn{transcript.turns.length === 1 ? "" : "s"}
          {shellTurns ? ` (${shellTurns} shell)` : ""}
          {stats.durationMs != null ? ` · ${formatDuration(stats.durationMs)}` : ""}
        </Chip>
        {stats.commands > 0 && (
          <Chip>
            <Terminal className="h-3 w-3" />
            {stats.commands} commands
            {stats.failed > 0 && (
              <span className="text-red-700 dark:text-red-400"> · {stats.failed} failed</span>
            )}
          </Chip>
        )}
        {servers.length > 0 && (
          <Chip title={servers.map(mcpSummary).join("\n")}>
            <Plug className="h-3 w-3" />
            MCP ·{" "}
            {servers
              .slice(0, 3)
              .map((group) => `${group.label} ${group.calls}`)
              .join(" · ")}
            {servers.length > 3 ? ` · +${servers.length - 3}` : ""}
            {writes > 0 && (
              <span className="text-amber-700 dark:text-amber-400">
                {" "}
                · {writes} write{writes === 1 ? "" : "s"}
              </span>
            )}
          </Chip>
        )}
        {stats.tools > 0 && (
          <Chip>
            {stats.tools} {servers.length > 0 ? "other " : ""}tool call{stats.tools === 1 ? "" : "s"}
          </Chip>
        )}
        {stats.edits > 0 && (
          <Chip>
            {stats.edits} edits · {stats.files} file{stats.files === 1 ? "" : "s"}
          </Chip>
        )}
        {stats.tokens != null && <Chip title="Total tokens">{formatTokens(stats.tokens)} tokens</Chip>}
        {stats.peakContext != null && (
          <Chip title="Largest prompt sent">
            peak {formatTokens(stats.peakContext)}
            {contextWindow ? ` / ${formatTokens(contextWindow)}` : ""}
          </Chip>
        )}
        {session.archived && <Chip>archived</Chip>}
      </div>
    </div>
  );
}
