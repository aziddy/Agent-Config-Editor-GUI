import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, FileText, History, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MarkdownContent } from "@/components/MarkdownContent";
import { PathActions } from "@/components/PathActions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import { useFileText } from "@/lib/queries";
import { rpc } from "@/lib/rpc";
import type { ExtractionFilter, MemoryExtraction, MemoryJob, MemoryRunPage, MemoryStore } from "@/lib/types";
import { cn } from "@/lib/utils";

const date = (seconds: number) => new Date(seconds * 1000).toLocaleString();
const shortDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function duration({ startedAt, finishedAt }: MemoryJob) {
  if (startedAt == null || finishedAt == null || finishedAt < startedAt) return null;
  const seconds = finishedAt - startedAt;
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function Status({ status }: { status: string }) {
  const label = {
    done: "Completed",
    running: "Running",
    pending: "Pending",
    error: "Failed",
    expired: "Expired",
  }[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium",
        status === "done" && "text-emerald-700 dark:text-emerald-400",
        status === "running" && "text-blue-700 dark:text-blue-400",
        status === "pending" && "text-amber-700 dark:text-amber-400",
        (status === "error" || status === "expired") && "text-red-700 dark:text-red-400",
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label ?? status}
    </span>
  );
}

function Timing({ job }: { job: MemoryJob }) {
  const { startedAt, finishedAt, retryAt, status } = job;
  const elapsed = duration(job);
  // Re-queuing a consolidation keeps the timestamps of the previous attempt.
  const previous = status === "pending" && finishedAt != null;
  const parts = [
    previous && (job.hasError ? "Last run failed" : "Last run completed"),
    startedAt != null && `Started ${date(startedAt)}`,
    finishedAt != null && `Finished ${date(finishedAt)}`,
    elapsed,
    retryAt != null && `Eligible to retry after ${date(retryAt)}`,
    status === "expired" && "The job expired without a recorded result.",
  ].filter(Boolean);
  return <p className="text-xs text-muted-foreground">{parts.join(" · ")}</p>;
}

export function MemoryRunsButton({ preferredStore = "v1" }: { preferredStore?: MemoryStore }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        onClick={() => setOpen(true)}
      >
        <History className="h-3.5 w-3.5" /> View memory runs
      </Button>
      {open && (
        <Dialog
          open
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }}
          title="Codex memory runs"
          description="Codex keeps the latest extraction per chat and one consolidation per store. It doesn’t save model names or run transcripts here."
          className="flex h-[min(720px,88vh)] max-w-[min(900px,94vw)] flex-col"
          bodyClassName="flex min-h-0 flex-1 flex-col gap-3 pb-4"
        >
          <MemoryRuns preferredStore={preferredStore} />
        </Dialog>
      )}
    </>
  );
}

function MemoryRuns({ preferredStore }: { preferredStore: MemoryStore }) {
  const [store, setStore] = useState(preferredStore);
  const [filter, setFilter] = useState<ExtractionFilter>("all");
  const [offset, setOffset] = useState(0);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    if (input.trim() === search) return;
    const timer = setTimeout(() => {
      setSearch(input.trim());
      setOffset(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [input, search]);
  const history = useQuery({
    queryKey: ["memoryRuns", store, filter, offset, search],
    queryFn: () => rpc("list_memory_runs", { store, filter, offset, search }),
    placeholderData: keepPreviousData,
    refetchInterval: !file && offset === 0 ? 15_000 : false,
    gcTime: 0,
  });
  const page = history.data;
  const changeFilter = (value: ExtractionFilter) => {
    setFilter(value);
    setOffset(0);
  };
  if (file) return <CurrentFile path={file} onBack={() => setFile(null)} />;
  return (
    <>
      <div className="flex items-center gap-2 border-b pb-2">
        <h3 className="text-sm font-semibold">Consolidation</h3>
        {page?.consolidation && <Status status={page.consolidation.status} />}
        <div className="ml-auto flex items-center gap-2">
          {page && page.stores.length === 1 ? (
            <span className="text-xs text-muted-foreground">Store {page.store}</span>
          ) : page || history.error ? (
            <Select
              aria-label="Memory store"
              value={page?.store ?? store}
              onChange={(e) => {
                setStore(e.target.value as MemoryStore);
                changeFilter("all");
              }}
            >
              <option value="v1">Store v1</option>
              <option value="v2">Store v2</option>
            </Select>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            disabled={history.isFetching}
            onClick={() => void history.refetch()}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", history.isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>
      {history.error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {describeError(history.error)}
        </p>
      )}
      {history.isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading memory runs…
        </p>
      )}
      {page === null && (
        <p className="text-sm text-muted-foreground">No local Codex memory database found.</p>
      )}
      {page && (
        <>
          <div className="space-y-2">
            {page.consolidation ? (
              <Timing job={page.consolidation} />
            ) : (
              <p className="text-xs text-muted-foreground">No consolidation recorded yet.</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-7 px-0 text-xs"
                disabled={!page.selectedCount || history.isPlaceholderData}
                onClick={() => {
                  setInput("");
                  setSearch("");
                  changeFilter("selected");
                }}
              >
                {page.selectedCount
                  ? `View ${page.selectedCount.toLocaleString()} ${page.selectedCount === 1 ? "chat" : "chats"} from the last successful consolidation`
                  : "No chats selected yet"}
              </Button>
              {page.summaryPath && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-auto h-7 text-xs"
                  onClick={() => setFile(page.summaryPath)}
                >
                  <FileText className="h-3.5 w-3.5" /> Current summary
                </Button>
              )}
              {page.memoryPath && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setFile(page.memoryPath)}
                >
                  <FileText className="h-3.5 w-3.5" /> MEMORY.md
                </Button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 border-t pt-3">
            <h3 className="text-sm font-semibold">
              Extractions{" "}
              <span className="ml-1 font-normal text-muted-foreground">{page.total.toLocaleString()}</span>
            </h3>
            <Input
              type="search"
              className="ml-auto h-8 max-w-64 text-xs sm:text-xs"
              placeholder="Find chat by name or ID…"
              aria-label="Find chat by name or ID"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <Select
              aria-label="Filter extractions"
              value={filter}
              onChange={(e) => changeFilter(e.target.value as ExtractionFilter)}
            >
              <option value="all">All chats</option>
              <option value="saved">Saved output</option>
              <option value="selected">Selected for consolidation</option>
              <option value="running">Running</option>
              <option value="failed">Failed or expired</option>
            </Select>
          </div>
          <ExtractionList
            key={`${page.store}-${filter}-${offset}-${search}`}
            page={page}
            pending={history.isPlaceholderData}
          />
          {(offset > 0 || page.total > page.pageSize) && (
            <div className="flex items-center gap-2 text-xs">
              <span className="mr-auto text-muted-foreground">
                {page.extractions.length
                  ? `${(offset + 1).toLocaleString()}–${(offset + page.extractions.length).toLocaleString()} of ${page.total.toLocaleString()}`
                  : "No more chats"}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={!offset || history.isPlaceholderData}
                onClick={() => setOffset(Math.max(0, offset - page.pageSize))}
              >
                Newer
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={offset + page.pageSize >= page.total || history.isPlaceholderData}
                onClick={() => setOffset(offset + page.pageSize)}
              >
                Older
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}

function ExtractionList({ page, pending }: { page: MemoryRunPage; pending: boolean }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded) active.current?.scrollIntoView?.({ block: "start" });
  }, [expanded]);
  const grid = "grid grid-cols-[minmax(0,1fr)_8rem_5.75rem_9rem_4rem] items-center gap-2 px-3 text-xs";
  return (
    <section
      aria-label="Memory extractions"
      aria-busy={pending}
      className="min-h-0 flex-1 overflow-auto rounded-md border"
    >
      <div className={cn(grid, "sticky top-0 z-10 border-b bg-muted py-2 text-muted-foreground")}>
        <span className="pl-5">Chat</span>
        <span>Saved output</span>
        <span>Status</span>
        <span>Started</span>
        <span className="text-right">Duration</span>
      </div>
      {!page.extractions.length && (
        <p className="p-4 text-sm text-muted-foreground">No matching extractions.</p>
      )}
      {page.extractions.map((run) => {
        const { threadId, job, generatedAt } = run;
        const open = expanded === threadId;
        const title = run.title ? maskTextSecrets(run.title) : threadId;
        const output =
          generatedAt == null
            ? "None saved"
            : run.changedSinceSelection
              ? "Newer output"
              : run.selected
                ? "Selected"
                : job.status === "done"
                  ? "Available"
                  : "Earlier output";
        return (
          <div key={threadId} className="border-b last:border-0">
            <button
              ref={open ? active : null}
              type="button"
              aria-expanded={open}
              disabled={pending}
              className={cn(
                grid,
                "w-full scroll-mt-8 py-3 text-left hover:bg-accent/70",
                open && "bg-accent",
              )}
              onClick={() => setExpanded(open ? null : threadId)}
            >
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                <ChevronRight
                  aria-hidden
                  className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
                />
                <span className="truncate" title={title}>
                  {title}
                </span>
              </span>
              <span className="text-muted-foreground">{output}</span>
              <Status status={job.status} />
              <span className="text-muted-foreground">
                {job.startedAt == null ? "—" : shortDate.format(job.startedAt * 1000)}
              </span>
              <span className="text-right tabular-nums">{duration(job) ?? "—"}</span>
            </button>
            {open && <ExtractionDetail store={page.store} run={run} />}
          </div>
        );
      })}
    </section>
  );
}

function ExtractionDetail({ store, run }: { store: MemoryStore; run: MemoryExtraction }) {
  const { threadId, job, generatedAt } = run;
  const { data, error, isLoading } = useQuery({
    queryKey: ["memoryOutput", store, threadId, generatedAt],
    queryFn: () => (generatedAt === null ? null : rpc("get_memory_output", { store, threadId, generatedAt })),
    enabled: generatedAt !== null,
    gcTime: 0,
  });
  const [raw, setRaw] = useState(false);
  return (
    <div className="space-y-2 bg-muted/20 px-5 py-4 text-xs [overflow-wrap:anywhere]">
      {run.title && <p className="font-medium">{maskTextSecrets(run.title)}</p>}
      <p className="font-mono text-muted-foreground">{threadId}</p>
      <Timing job={job} />
      {run.changedSinceSelection && (
        <p>Codex selected an earlier version of these notes for its last successful consolidation.</p>
      )}
      {generatedAt !== null && job.status !== "done" && (
        <p>Saved output from a previous extraction on {date(generatedAt)}.</p>
      )}
      {generatedAt === null && job.status === "done" && (
        <p>Codex kept no output for this chat. It may have found nothing to save or removed older notes.</p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {describeError(error)}
        </p>
      )}
      {isLoading && <p role="status">Loading saved output…</p>}
      {data === null && <p>That output changed or was removed. Refresh to check the latest run.</p>}
      {data && (
        <>
          <div className="flex items-center gap-2 border-t pt-2">
            <h4 className="font-semibold">{raw ? "Extracted notes" : "Chat summary"}</h4>
            {data.rawMemory && data.summary && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => setRaw(!raw)}
              >
                {raw ? "Show summary" : "Show extracted notes"}
              </Button>
            )}
          </div>
          <MarkdownContent text={maskTextSecrets(raw || !data.summary ? data.rawMemory : data.summary)} />
        </>
      )}
    </div>
  );
}

function CurrentFile({ path, onBack }: { path: string; onBack: () => void }) {
  const file = useFileText(path);
  const text = file.data && maskTextSecrets(file.data.text);
  return (
    <>
      <div className="flex items-center gap-2 border-b pb-2">
        <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" /> Back to runs
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
          {path}
        </span>
        <PathActions path={path} size="icon" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto text-sm [overflow-wrap:anywhere]">
        {file.error ? (
          <p role="alert" className="text-destructive">
            {describeError(file.error)}
          </p>
        ) : text === undefined ? (
          <p role="status">Loading file…</p>
        ) : text.length > 64 * 1024 ? (
          <pre className="whitespace-pre-wrap text-xs">{text}</pre>
        ) : (
          <MarkdownContent text={text} />
        )}
      </div>
    </>
  );
}
