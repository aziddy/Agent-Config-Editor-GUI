import { ChevronRight, CircleCheck, Columns2, TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { PathActions } from "@/components/PathActions";
import { Button } from "@/components/ui/button";
import {
  COMBINE,
  cardAfterCompaction,
  compactionStep,
  compactionSteps,
  comparison,
  groupedRows,
  itemsOf,
  type Selection,
  selectionId,
  sourceKindLabel,
  sourceKindTone,
  stepTargets,
  visibleSources,
} from "@/lib/loadMap";
import type { LoadDetail, LoadItem, LoadMap, LoadSetting, LoadSource } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DetailBlocks, Kicker, Pill, ScopeChip, ScopeSwatch, SettingText } from "./parts";
import { SourceViewer } from "./SourceViewer";

type SectionId = "why" | "combine" | "from" | "after" | "resends" | "inside" | "warnings";

/** A titled part of the panel that folds away. */
function Section({
  title,
  aside,
  open,
  onToggle,
  children,
}: {
  title: string;
  aside?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-2 border-b border-border/60 pb-3 last:border-b-0 last:pb-0">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex w-full items-center gap-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", open && "rotate-90")}
          />
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {title}
          </span>
          {aside !== undefined && <span className="ml-auto text-xs text-muted-foreground">{aside}</span>}
        </button>
      </h3>
      {open && (
        <div id={id} className="flex min-w-0 flex-col gap-2">
          {children}
        </div>
      )}
    </section>
  );
}

/** The file each detail is read from, and the key that matters in it. One viewer per file. */
function filesOf(source: LoadSource): { path: string; focusKey: string | null; details: LoadDetail[] }[] {
  const files = new Map<string, { path: string; focusKey: string | null; details: LoadDetail[] }>();
  for (const detail of source.detail) {
    const path = detail.type === "outline" ? detail.path : source.path;
    if (!path) continue;
    const file = files.get(path) ?? { path, focusKey: null, details: [] };
    if (detail.type === "text" && detail.key) file.focusKey = detail.key;
    file.details.push(detail);
    files.set(path, file);
  }
  return [...files.values()];
}

/** Whether the setting behind a card is on: green when it is, amber like a warning when it isn't. */
function SettingNotice({ setting }: { setting: LoadSetting }) {
  const Icon = setting.on ? CircleCheck : TriangleAlert;
  return (
    <div
      className={cn(
        "flex items-start gap-1.5 rounded-md border px-3 py-2 text-[13px] font-semibold",
        setting.on
          ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-100"
          : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
      )}
    >
      <Icon className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <SettingText setting={setting} />
      </span>
    </div>
  );
}

/** What a card holds: its file, then every skill, server and so on by status. */
function Inside({
  map,
  selection,
  onPickItem,
}: {
  map: LoadMap;
  selection: Selection;
  onPickItem: (item: LoadItem) => void;
}) {
  const source = selection.source;
  const details = source?.detail ?? [];
  const files = source ? filesOf(source) : [];
  const loose = details.filter((detail) => !files.some((file) => file.details.includes(detail)));
  const all = itemsOf(map, selection);
  // A card with its own file already shows it; list only what else it holds.
  const items = details.length > 0 ? all.filter((item) => item.kind !== "memory") : all;
  const rows = groupedRows(items, map.agent);
  return (
    <>
      {source &&
        files.map((file) => (
          <SourceViewer
            key={file.path}
            path={file.path}
            focusKey={file.focusKey}
            tone={source.kind === "sent" ? "sent" : "dropped"}
            fallback={
              <div className="rounded-md border px-2.5">
                <DetailBlocks details={file.details} />
              </div>
            }
          />
        ))}
      {loose.length > 0 && (
        <div className="rounded-md border px-2.5">
          <DetailBlocks details={loose} />
        </div>
      )}
      {rows.length > 0 && (
        <div className="flex max-h-[440px] flex-col overflow-auto rounded-md border px-2.5 pb-1.5">
          {rows.map((row) =>
            row.type === "head" ? (
              <div
                key={`h:${row.key}`}
                className="sticky top-0 border-b border-border/60 bg-background pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {row.text}
              </div>
            ) : (
              <button
                key={row.item.id}
                type="button"
                title="Show in the list below"
                onClick={() => onPickItem(row.item)}
                className="flex flex-col gap-px border-b border-border/60 py-[5px] text-left last:border-b-0 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <span className="flex items-center gap-1.5">
                  <ScopeSwatch scope={row.item.scope} />
                  <span className="min-w-0 flex-1 break-all font-mono text-xs font-semibold">
                    {row.item.name}
                  </span>
                </span>
                {row.item.description && (
                  <span className="line-clamp-2 pl-[18px] text-xs text-muted-foreground">
                    {row.item.description}
                  </span>
                )}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}

function insideCount(map: LoadMap, selection: Selection): string | null {
  const details = selection.source?.detail ?? [];
  const all = itemsOf(map, selection);
  const items = details.length > 0 ? all.filter((item) => item.kind !== "memory") : all;
  if (items.length > 0)
    return `${items.length.toLocaleString("en-US")} ${items.length === 1 ? "item" : "items"}`;
  if (details.length === 0) return null;
  return details[0]?.type === "outline" ? "File" : details[0]?.type === "text" ? "Text" : "Keys";
}

/**
 * Why the selected card is or isn't sent, where it goes, and what it holds. The header stays put
 * while the sections scroll.
 */
export function WhyPanel({
  map,
  selection,
  showDims,
  onSelect,
  onPickItem,
  onCompare,
  headerAction,
}: {
  map: LoadMap;
  selection: Selection | null;
  showDims: boolean;
  onSelect: (id: string) => void;
  onPickItem: (item: LoadItem) => void;
  /** Open the comparison of a group's sent text with the value of source `leftId`. */
  onCompare: (groupId: string, leftId: string) => void;
  headerAction?: ReactNode;
}) {
  const [closed, setClosed] = useState<Partial<Record<SectionId, boolean>>>({});
  const open = (id: SectionId) => !closed[id];
  const toggle = (id: SectionId) => setClosed((current) => ({ ...current, [id]: !current[id] }));
  const source = selection?.source ?? null;
  const pair = selection ? comparison(selection.group) : null;
  const compareLeft =
    pair && source
      ? source.kind === "sent"
        ? pair.sent.source.id === source.id
          ? pair.others[0]?.source.id
          : undefined
        : pair.others.find((other) => other.source.id === source.id)?.source.id
      : undefined;
  const groupSetting = selection?.group.sources.find((item) => item.setting)?.setting ?? null;
  const count = selection ? insideCount(map, selection) : null;
  const isStep = selection?.band.role === "compaction";
  const after = selection && !isStep ? cardAfterCompaction(map, selection.group, selection.source) : null;
  const step = selection && after?.rule ? compactionStep(map, selection.group, selection.source) : null;
  const stepNumber = step ? compactionSteps(map).indexOf(step) + 1 : 0;
  const targets = selection && isStep && !source ? stepTargets(map, selection.group, showDims) : [];

  return (
    <aside aria-label="Why" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1.5 border-b bg-background px-4 pb-3 pt-3">
        <div className="flex items-center gap-1.5">
          <Kicker>Why · selected</Kicker>
          {source && (
            <>
              <ScopeChip scope={source.scope} />
              <Pill tone={sourceKindTone(source.kind)}>
                {sourceKindLabel(source.kind, selection?.band.role ?? "user")}
              </Pill>
            </>
          )}
          {selection && !source && <Pill tone="gray">{selection.band.label.split(" · ")[0]}</Pill>}
          <span className="ml-auto flex items-center">{headerAction}</span>
        </div>
        {selection ? (
          <div className={cn("break-all text-[13px] font-semibold", source && "font-mono")}>
            {source ? source.title : selection.group.title}
          </div>
        ) : (
          <div className="text-[13px] text-muted-foreground">Click a card in the flow.</div>
        )}
        {source?.path && (
          <span className="break-all font-mono text-xs text-muted-foreground">{source.path}</span>
        )}
        {(source?.path || (selection && compareLeft)) && (
          <div className="flex flex-wrap items-center gap-1">
            <PathActions path={source?.path ?? null} />
            {selection && compareLeft && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs"
                title="Put what isn’t sent beside what is"
                onClick={() => onCompare(selection.group.id, compareLeft)}
              >
                <Columns2 className="h-3.5 w-3.5" />
                Compare
              </Button>
            )}
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-3">
        {selection && source && (
          <>
            <Section title="Why" open={open("why")} onToggle={() => toggle("why")}>
              {source.setting && <SettingNotice setting={source.setting} />}
              {/* When the setting is off, the subtitle only repeats it. */}
              {source.setting?.on !== false && (
                <div className="text-xs text-muted-foreground">{source.sub}</div>
              )}
              <p className="text-[13px]">{source.why}</p>
              <button
                type="button"
                onClick={() => onSelect(selection.group.id)}
                className="flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Kicker>{source.kind === "sent" ? "Goes into" : "Would go into"}</Kicker>
                <span className="text-[13px] font-semibold">{selection.group.title}</span>
              </button>
            </Section>
            {source.combine && (
              <Section title="How it combines" open={open("combine")} onToggle={() => toggle("combine")}>
                <div className="flex items-start gap-2">
                  <Pill tone={COMBINE[source.combine.rule].tone}>{COMBINE[source.combine.rule].label}</Pill>
                  <span className="text-xs text-foreground/80">{source.combine.text}</span>
                </div>
              </Section>
            )}
          </>
        )}
        {selection && !source && (
          <>
            <Section title="Why" open={open("why")} onToggle={() => toggle("why")}>
              {groupSetting && <SettingNotice setting={groupSetting} />}
              <div className="text-xs text-muted-foreground">{selection.group.sub}</div>
              <p className="text-[13px]">{selection.group.why}</p>
              {selection.group.extra && <p className="text-xs text-foreground/80">{selection.group.extra}</p>}
              {selection.group.fromSession && (
                <p className="text-xs text-foreground/80">
                  The conversation decides what this holds. No file on disk sets it.
                </p>
              )}
            </Section>
            {targets.length > 0 && (
              <Section
                title="Sends again"
                aside={targets.length}
                open={open("resends")}
                onToggle={() => toggle("resends")}
              >
                <div className="flex flex-col">
                  {targets.map((target) => {
                    const id = selectionId(target) ?? target.group.id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSelect(id)}
                        className="flex items-center gap-1.5 rounded py-1 text-left hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        {target.source && <ScopeSwatch scope={target.source.scope} dim={false} />}
                        <span
                          className={cn("min-w-0 flex-1 break-all text-xs", target.source && "font-mono")}
                        >
                          {target.source ? target.source.title : target.group.title}
                        </span>
                        <Pill tone="gray">{target.band.label.split(" · ")[0]}</Pill>
                      </button>
                    );
                  })}
                </div>
              </Section>
            )}
            {visibleSources(selection.group, showDims).length > 0 && (
              <Section title="Comes from" open={open("from")} onToggle={() => toggle("from")}>
                <div className="flex flex-col">
                  {visibleSources(selection.group, showDims).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelect(item.id)}
                      className="flex items-center gap-1.5 rounded py-1 text-left hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <ScopeSwatch scope={item.scope} dim={item.kind !== "sent"} />
                      <span className="min-w-0 flex-1 break-all font-mono text-xs">{item.title}</span>
                      <Pill tone={sourceKindTone(item.kind)}>
                        {sourceKindLabel(item.kind, selection.band.role)}
                      </Pill>
                    </button>
                  ))}
                </div>
              </Section>
            )}
          </>
        )}
        {selection && after && (
          <Section title="After compaction" open={open("after")} onToggle={() => toggle("after")}>
            <div className="flex items-start gap-2">
              <Pill tone={after.tone}>{after.label}</Pill>
              <span className="text-xs text-foreground/80">{after.text}</span>
            </div>
            {step && (
              <button
                type="button"
                onClick={() => onSelect(step.id)}
                className="flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Kicker>After compaction · step {stepNumber}</Kicker>
                <span className="text-[13px] font-semibold">{step.title}</span>
              </button>
            )}
          </Section>
        )}
        {selection && count !== null && (
          <Section
            title="What’s inside"
            aside={count}
            open={open("inside")}
            onToggle={() => toggle("inside")}
          >
            <Inside map={map} selection={selection} onPickItem={onPickItem} />
          </Section>
        )}
        <Section
          title="Warnings"
          aside={map.warnings.length === 0 ? "None" : map.warnings.length}
          open={open("warnings")}
          onToggle={() => toggle("warnings")}
        >
          {map.warnings.length === 0 && <p className="text-xs text-muted-foreground">None for this start.</p>}
          {map.warnings.map((warning) => (
            <div
              key={`${warning.title}:${warning.body}`}
              className="flex flex-col gap-0.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-700 dark:bg-amber-950/40"
            >
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-900 dark:text-amber-200">
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {warning.title}
              </span>
              <span className="text-xs text-amber-900/80 dark:text-amber-200/80">{warning.body}</span>
            </div>
          ))}
        </Section>
      </div>
    </aside>
  );
}
