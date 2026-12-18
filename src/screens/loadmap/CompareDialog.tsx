import { Pencil } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { type CompareView, MergeEditor } from "@/components/MergeEditor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { addAllLines, lineStats } from "@/lib/compare";
import { resolveEditorNavigation } from "@/lib/editorSession";
import { describeError } from "@/lib/errors";
import { AGENT_NAME, COMBINE, type KeyText, sourceKindLabel, sourceKindTone } from "@/lib/loadMap";
import { useTomlText } from "@/lib/queries";
import { rpc } from "@/lib/rpc";
import type { LoadMap, LoadRole, TomlText, WritePlan } from "@/lib/types";
import { cn } from "@/lib/utils";
import { usePlanStore } from "@/state/planStore";
import { useUnsavedChangesStore } from "@/state/unsavedChangesStore";
import { Pill, ScopeChip } from "./parts";

const VIEWS: [CompareView, string][] = [
  ["split", "Side by side"],
  ["unified", "Unified"],
  ["sent", "Sent only"],
];

const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "line" : "lines"}`;

function ColumnHead({ label, text, role }: { label: string; text: KeyText; role: LoadRole }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <ScopeChip scope={text.source.scope} />
        <Pill tone={sourceKindTone(text.source.kind)}>{sourceKindLabel(text.source.kind, role)}</Pill>
        <span className="min-w-0 truncate font-mono text-xs font-semibold" title={text.source.title}>
          {text.source.title}
        </span>
      </div>
      <span className="truncate font-mono text-[11px] text-muted-foreground" title={text.path}>
        {text.path}
      </span>
    </div>
  );
}

/**
 * One text value, side by side with the value it beats: what isn't sent on the left, what is on
 * the right. The right side can be edited and saved through the usual review step.
 */
export function CompareDialog({
  map,
  role,
  sent,
  others,
  leftId,
  onLeft,
  onClose,
}: {
  map: LoadMap;
  role: LoadRole;
  sent: KeyText;
  others: KeyText[];
  leftId: string;
  onLeft: (id: string) => void;
  onClose: () => void;
}) {
  const left = others.find((other) => other.source.id === leftId) ?? others[0];
  const sentFile = useTomlText(sent.path, sent.key);
  const leftFile = useTomlText(left?.path ?? null, left?.key ?? sent.key);
  const [view, setView] = useState<CompareView>("split");
  const [wrap, setWrap] = useState(true);
  /** The read the edit started from; saving checks the file still matches it. */
  const [base, setBase] = useState<TomlText | null>(null);
  const [draft, setDraft] = useState("");
  const [revision, setRevision] = useState(0);
  const openPlan = usePlanStore((s) => s.open);
  /** Shown in the dialog: a toast would sit under the modal's backdrop. */
  const [saveError, setSaveError] = useState<string | null>(null);
  const confirmUnsaved = useUnsavedChangesStore((s) => s.confirm);

  const sentText = sentFile.data ? (sentFile.data.value ?? "") : sent.text;
  const leftText = leftFile.data ? (leftFile.data.value ?? "") : (left?.text ?? "");
  const editing = base !== null;
  const shown = editing ? draft : sentText;
  const dirty = editing && draft !== (base.value ?? "");
  const deferred = useDeferredValue(shown);
  const stats = useMemo(() => lineStats(leftText, deferred), [leftText, deferred]);
  const error = sentFile.error ?? leftFile.error;
  const canEdit = sentFile.data !== undefined && !sentFile.isFetching;
  const movedOn = editing && sentFile.data !== undefined && sentFile.data.hash !== base.hash;
  if (!left) return null;

  const startEditing = () => {
    if (!sentFile.data) return;
    setBase(sentFile.data);
    setDraft(sentFile.data.value ?? "");
  };
  const stopEditing = () => {
    setBase(null);
    setDraft("");
    setSaveError(null);
  };
  const addAll = () => {
    setDraft(addAllLines(leftText, draft));
    setRevision((current) => current + 1);
  };
  const save = async () => {
    if (!base) return false;
    setSaveError(null);
    let plan: WritePlan;
    try {
      plan = await rpc("preview_set_toml_text", {
        path: sent.path,
        key: sent.key,
        value: draft,
        baseHash: base.hash,
      });
    } catch (err) {
      setSaveError(describeError(err));
      return false;
    }
    const result = await openPlan(plan);
    if (!result?.newHash) return false;
    stopEditing();
    return true;
  };
  const close = async () => {
    if (dirty && !(await resolveEditorNavigation(await confirmUnsaved(sent.path), save, stopEditing))) return;
    onClose();
  };
  const combine = left.source.combine ?? sent.source.combine;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
      title={`${sent.key}: what ${AGENT_NAME[map.agent]} gets`}
      description="Only one value is sent. The left shows a value that isn’t; the right shows the one that is."
      className="h-[90vh] w-[96vw] max-w-[1400px] flex-col open:flex"
      bodyClassName="flex min-h-0 flex-1 flex-col gap-2"
      footer={
        editing ? (
          <>
            <span className="mr-auto self-center text-xs text-muted-foreground">
              {dirty ? "Unsaved changes to what’s sent" : "No changes yet"}
            </span>
            <Button variant="outline" onClick={stopEditing}>
              Discard
            </Button>
            <Button disabled={!dirty} onClick={() => void save()}>
              Review & save…
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={() => void close()}>
            Done
          </Button>
        )
      }
    >
      {combine && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/40">
          <Pill tone={COMBINE[combine.rule].tone}>{COMBINE[combine.rule].label}</Pill>
          <span className="text-xs text-amber-950 dark:text-amber-100">{combine.text}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <fieldset aria-label="View" className="flex rounded-md bg-muted p-0.5 text-xs font-semibold">
          {VIEWS.map(([option, label]) => (
            <button
              key={option}
              type="button"
              aria-pressed={view === option}
              onClick={() => setView(option)}
              className={cn(
                "rounded px-2.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                view === option ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </fieldset>
        {others.length > 1 && (
          <fieldset aria-label="Compare with" className="flex flex-wrap items-center gap-1 text-xs">
            <span className="text-muted-foreground">Compare with</span>
            {others.map((other) => (
              <button
                key={other.source.id}
                type="button"
                aria-pressed={other.source.id === left.source.id}
                onClick={() => onLeft(other.source.id)}
                className={cn(
                  "rounded-md border px-2 py-0.5 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  other.source.id === left.source.id ? "bg-accent" : "hover:bg-accent/60",
                )}
              >
                {other.source.title}
              </button>
            ))}
          </fieldset>
        )}
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {count(stats.shared)} shared · {count(stats.onlyA)} not sent · {count(stats.onlyB)} only in what’s
          sent
        </span>
        <span className="ml-auto flex items-center gap-2">
          {editing && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={stats.onlyA === 0}
              title="Add every line that isn’t sent to what is, after the lines already there"
              onClick={addAll}
            >
              Add all not-sent lines
            </Button>
          )}
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={wrap} onChange={(event) => setWrap(event.target.checked)} />
            Wrap
          </label>
          <Button
            variant={editing ? "secondary" : "outline"}
            size="sm"
            className="h-7 gap-1 text-xs"
            aria-pressed={editing}
            disabled={!editing && !canEdit}
            title={
              editing
                ? "Stop editing and discard changes"
                : `Edit the value in ${sent.source.title}; you review the change before it is saved`
            }
            onClick={editing ? stopEditing : startEditing}
          >
            <Pencil className="h-3.5 w-3.5" />
            {editing ? "Editing what’s sent" : "Edit what’s sent"}
          </Button>
        </span>
      </div>
      {error && (
        <p className="text-xs text-red-700 dark:text-red-400">
          Couldn’t read the file, so this shows what the map found. {describeError(error)}
        </p>
      )}
      {saveError && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          Couldn’t prepare the save. {saveError}
        </p>
      )}
      {movedOn && (
        <p className="text-xs text-amber-800 dark:text-amber-300">
          {sent.source.title} changed on disk after you started editing. Saving will be refused; discard and
          edit again.
        </p>
      )}
      {(sent.truncated || left.truncated) && !sentFile.data && (
        <p className="text-xs text-muted-foreground">The values are shortened until the files are read.</p>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border">
        <div className={cn("grid shrink-0 border-b bg-muted/40", view === "split" && "grid-cols-2 divide-x")}>
          {view !== "sent" && (
            <ColumnHead label={view === "unified" ? "Red · not sent" : "Not sent"} text={left} role={role} />
          )}
          <ColumnHead label={view === "unified" ? "Green · sent" : "Sent"} text={sent} role={role} />
        </div>
        <ErrorBoundary
          // A new revision loads a draft changed outside the editor; a new view tries again.
          key={`${revision}:${view}`}
          fallback={(error) => (
            <p role="alert" className="p-3 text-xs text-red-700 dark:text-red-400">
              Couldn’t show the comparison. {describeError(error)}
            </p>
          )}
        >
          <MergeEditor
            className="flex-1"
            left={leftText}
            value={shown}
            view={view}
            editable={editing}
            wrap={wrap}
            onChange={setDraft}
          />
        </ErrorBoundary>
      </div>
      {editing && view === "split" && (
        <p className="text-xs text-muted-foreground">
          Click → beside not-sent lines to add them to what’s sent, after the lines already there.
        </p>
      )}
    </Dialog>
  );
}
