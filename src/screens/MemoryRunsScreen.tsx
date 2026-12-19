import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Clock, FileText, RefreshCw, Save } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MarkdownContent } from "@/components/MarkdownContent";
import { PathActions } from "@/components/PathActions";
import { TopBar } from "@/components/TopBar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";
import { codexDefaults } from "@/lib/codexDefaults";
import { settingValue } from "@/lib/codexSettings";
import { eligibility, timeRemaining } from "@/lib/consolidation";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import { useRequestPlan } from "@/lib/mutations";
import { useCodexSettings, useFileText, useSnapshot } from "@/lib/queries";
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

function duration({ startedAt, finishedAt }: Pick<MemoryJob, "startedAt" | "finishedAt">) {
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
    unknown: "Outcome unknown",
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
  const parts = [
    startedAt != null && `Started ${date(startedAt)}`,
    finishedAt != null && `Finished ${date(finishedAt)}`,
    elapsed,
    retryAt != null && `Eligible to retry after ${date(retryAt)}`,
    status === "expired" && "The job expired without a recorded result.",
  ].filter(Boolean);
  return <p className="text-xs text-muted-foreground">{parts.join(" · ")}</p>;
}

export function MemoryRunsScreen() {
  const homes = useSnapshot().data?.homes;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {homes ? (
        <MemoryRuns key={homes.codexHome} home={homes.codexHome} readOnly={homes.readOnly} />
      ) : (
        <TopBar />
      )}
    </div>
  );
}

type RunTab = "extractions" | "consolidations";

function MemoryRuns({ home, readOnly }: { home: string; readOnly: boolean }) {
  const settings = useCodexSettings(`${home.replace(/\/+$/, "")}/config.toml`);
  const config = settings.data;
  const version =
    config &&
    (settingValue(config.values, ["memories", "version"]) ??
      codexDefaults(config.values, config).memoryVersion);
  const [manualStore, setStore] = useState<MemoryStore | null>(null);
  const store = manualStore ?? (version === "v2" ? "v2" : "v1");
  const [tab, setTab] = useState<RunTab>("extractions");
  const requestPlan = useRequestPlan();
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
    queryKey: ["memoryRuns", home, store, filter, offset, search],
    enabled: !settings.isPending,
    queryFn: () => rpc("list_memory_runs", { store, filter, offset, search }),
    placeholderData: keepPreviousData,
    refetchInterval: !file && (offset === 0 || tab === "consolidations") ? 15_000 : false,
    gcTime: 0,
  });
  const page = history.data;
  const changeFilter = (value: ExtractionFilter) => {
    setFilter(value);
    setOffset(0);
  };
  const showSelected = () => {
    setInput("");
    setSearch("");
    changeFilter("selected");
    setTab("extractions");
  };
  const save = async (store: MemoryStore) => {
    const saved = await requestPlan(() => rpc("preview_save_consolidations", { store }));
    if (saved) await history.refetch();
  };
  if (file)
    return (
      <>
        <TopBar />
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <CurrentFile path={file} onBack={() => setFile(null)} />
        </div>
      </>
    );
  return (
    <>
      <TopBar
        actions={
          <>
            <span className="text-xs text-muted-foreground">Codex</span>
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
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {history.error && (
          <p role="alert" className="break-words text-sm text-destructive">
            {describeError(history.error)}
          </p>
        )}
        {(history.isLoading || settings.isPending) && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading memory runs…
          </p>
        )}
        {page === null && (
          <p className="text-sm text-muted-foreground">No local Codex memory database found.</p>
        )}
        {page && (
          <>
            <ConsolidationSummary page={page} onSelected={showSelected} onFile={setFile} />
            <div className="flex flex-wrap items-center gap-2">
              <Tabs<RunTab>
                value={tab}
                onValueChange={setTab}
                items={[
                  { value: "extractions", label: `Extractions · ${page.total.toLocaleString()}` },
                  {
                    value: "consolidations",
                    label: `Consolidations · ${page.history.runs.length.toLocaleString()}`,
                  },
                ]}
              />
              {tab === "extractions" ? (
                <>
                  <Input
                    type="search"
                    className="ml-auto h-8 min-w-36 max-w-64 flex-1 text-xs sm:text-xs"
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
                </>
              ) : (
                !readOnly && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="ml-auto text-xs"
                    disabled={!page.history.unsaved || history.isPlaceholderData}
                    onClick={() => void save(page.store)}
                  >
                    <Save className="h-3.5 w-3.5" /> Save history…
                  </Button>
                )
              )}
            </div>
            {tab === "consolidations" ? (
              <ConsolidationList page={page} readOnly={readOnly} />
            ) : (
              <>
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
        )}
      </div>
    </>
  );
}

function ConsolidationSummary({
  page,
  onSelected,
  onFile,
}: {
  page: MemoryRunPage;
  onSelected: () => void;
  onFile: (path: string) => void;
}) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 10_000);
    return () => clearInterval(timer);
  }, []);
  const { consolidation: job, selectedCount, savedSinceSuccess, summaryPath, memoryPath } = page;
  const success = page.history.runs.find((run) => run.status === "done");
  const elapsed = success && duration(success);
  const next = eligibility(job, now);
  return (
    <section aria-label="Consolidation" className="space-y-3 rounded-md border bg-card px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Consolidation</h2>
        {job && <Status status={job.status} />}
        <div className="ml-auto flex gap-2">
          {summaryPath && (
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onFile(summaryPath)}>
              <FileText className="h-3.5 w-3.5" /> Current summary
            </Button>
          )}
          {memoryPath && (
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onFile(memoryPath)}>
              <FileText className="h-3.5 w-3.5" /> MEMORY.md
            </Button>
          )}
        </div>
      </div>
      <p className="text-muted-foreground">
        {next.reason}
        {job?.status === "running" && job.startedAt != null && ` Started ${date(job.startedAt)}.`}
      </p>
      <dl
        className={cn(
          "grid grid-cols-[1fr_1fr_auto] gap-4 border-t pt-3",
          selectedCount > 0 && "border-b pb-3",
        )}
      >
        <div>
          <dt className="text-muted-foreground">
            {success && success.finishedAt !== job?.finishedAt ? "Last observed success" : "Last success"}
          </dt>
          <dd className="mt-1 font-medium">
            {success?.finishedAt == null ? "None recorded" : date(success.finishedAt)}
            {elapsed && (
              <span className="ml-2 inline-block font-normal text-muted-foreground">{elapsed}</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Next eligible</dt>
          <dd className="mt-1 font-medium">
            {next.at == null ? (
              next.label
            ) : (
              <>
                {date(next.at)}
                <span className="ml-2 inline-flex items-center gap-1 align-middle font-normal text-muted-foreground">
                  <Clock className="h-3 w-3" /> {timeRemaining(next.at - now)} left
                </span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Saved since success</dt>
          <dd className="mt-1 font-medium">
            {savedSinceSuccess == null
              ? "—"
              : `${savedSinceSuccess.toLocaleString()} ${savedSinceSuccess === 1 ? "extraction" : "extractions"}`}
          </dd>
        </div>
      </dl>
      {selectedCount > 0 && (
        <button
          type="button"
          className="flex items-center gap-1 font-medium hover:underline"
          onClick={onSelected}
        >
          View {selectedCount.toLocaleString()} {selectedCount === 1 ? "chat" : "chats"} from the last
          successful consolidation
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}
    </section>
  );
}

function ConsolidationList({ page, readOnly }: { page: MemoryRunPage; readOnly: boolean }) {
  const { runs, warning } = page.history;
  return (
    <>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
        <p>
          Codex keeps only the latest attempt. The editor checks every two minutes while open and can miss
          runs between checks.
        </p>
        {warning ? (
          <p role="alert" className="text-destructive">
            {warning}. Showing runs observed this session.
          </p>
        ) : readOnly ? (
          <p>Read-only mode keeps new observations in this session only.</p>
        ) : (
          <p>
            Save history to keep finished runs across restarts. Only times, outcomes and selected chat counts
            are saved.
          </p>
        )}
      </div>
      <section aria-label="Consolidation history" className="min-h-32 flex-1 overflow-auto rounded-md border">
        {runs.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No consolidation attempts recorded yet.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-muted text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Started</th>
                <th className="px-3 py-2 font-medium">Finished</th>
                <th className="px-3 py-2 text-right font-medium">Duration</th>
                <th
                  className="px-3 py-2 text-right font-medium"
                  title="Chats marked as selected when the editor first saw this result"
                >
                  Selected chats
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.startedAt} className="border-b last:border-0">
                  <td className="px-3 py-3">
                    <Status status={run.status} />
                  </td>
                  <td className="px-3 py-3">{date(run.startedAt)}</td>
                  <td className="px-3 py-3">{run.finishedAt == null ? "—" : date(run.finishedAt)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{duration(run) ?? "—"}</td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    {run.selectedCount?.toLocaleString() ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function ExtractionList({ page, pending }: { page: MemoryRunPage; pending: boolean }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded) active.current?.scrollIntoView?.({ block: "start" });
  }, [expanded]);
  const grid = "grid grid-cols-[minmax(0,1fr)_7.25rem_5.75rem_8.5rem_4rem] items-center gap-2 px-3 text-xs";
  return (
    <section
      aria-label="Memory extractions"
      aria-busy={pending}
      className="min-h-36 flex-1 overflow-auto rounded-md border"
    >
      <div className={cn(grid, "sticky top-0 z-10 border-b bg-muted py-2 text-muted-foreground")}>
        <span className="pl-5">Chat · latest attempt</span>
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

// Avoid parsing a large MEMORY.md again when unrelated run or snapshot data refreshes.
const MaskedMarkdown = memo(function MaskedMarkdown({ text }: { text: string }) {
  return <MarkdownContent text={maskTextSecrets(text)} />;
});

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
          <MaskedMarkdown text={raw || !data.summary ? data.rawMemory : data.summary} />
        </>
      )}
    </div>
  );
}

function CurrentFile({ path, onBack }: { path: string; onBack: () => void }) {
  const file = useFileText(path);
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
        ) : !file.data ? (
          <p role="status">Loading file…</p>
        ) : (
          <MaskedMarkdown text={file.data.text} />
        )}
      </div>
    </>
  );
}
