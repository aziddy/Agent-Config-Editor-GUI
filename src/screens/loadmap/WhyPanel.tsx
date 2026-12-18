import { TriangleAlert } from "lucide-react";
import { PathActions } from "@/components/PathActions";
import {
  COMBINE,
  groupedRows,
  itemsOf,
  type Selection,
  sourceKindLabel,
  sourceKindTone,
  visibleSources,
} from "@/lib/loadMap";
import type { LoadItem, LoadMap } from "@/lib/types";
import { DetailBlocks, Kicker, Pill, ScopeChip, ScopeSwatch } from "./parts";

/** What a card holds: its outline, text or keys, then every skill, server and so on by status. */
function Inside({
  map,
  selection,
  onPickItem,
}: {
  map: LoadMap;
  selection: Selection;
  onPickItem: (item: LoadItem) => void;
}) {
  const details = selection.source?.detail ?? [];
  const all = itemsOf(map, selection);
  // A card with its own outline or text already shows its one file; list only what else it holds.
  const items = details.length > 0 ? all.filter((item) => item.kind !== "memory") : all;
  if (details.length === 0 && items.length === 0) return null;
  const rows = groupedRows(items, map.agent);
  const count =
    items.length > 0
      ? `${items.length.toLocaleString("en-US")} ${items.length === 1 ? "item" : "items"}`
      : details[0]?.type === "outline"
        ? "Outline"
        : details[0]?.type === "text"
          ? "Text"
          : "Keys";
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
      <div className="flex items-baseline gap-2">
        <Kicker>What’s inside</Kicker>
        <span className="ml-auto text-xs text-muted-foreground">{count}</span>
      </div>
      <div className="flex max-h-[440px] flex-col overflow-auto rounded-md border px-2.5 pb-1.5">
        <DetailBlocks details={details} />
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
    </div>
  );
}

/** Why the selected card is or isn't sent, where it goes, and what it holds. */
export function WhyPanel({
  map,
  selection,
  showDims,
  onSelect,
  onPickItem,
}: {
  map: LoadMap;
  selection: Selection | null;
  showDims: boolean;
  onSelect: (id: string) => void;
  onPickItem: (item: LoadItem) => void;
}) {
  return (
    <aside aria-label="Why" className="flex min-w-0 flex-col gap-4">
      {selection && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-zinc-300 p-3.5 dark:border-zinc-700">
          <Kicker>Why · selected</Kicker>
          {selection.source ? (
            <>
              <div className="break-all font-mono text-[13px] font-semibold">{selection.source.title}</div>
              <div className="flex flex-wrap gap-1.5">
                <ScopeChip scope={selection.source.scope} />
                <Pill tone={sourceKindTone(selection.source.kind)}>
                  {sourceKindLabel(selection.source.kind, selection.band.role)}
                </Pill>
              </div>
              <div className="text-xs text-muted-foreground">{selection.source.sub}</div>
              <p className="text-[13px]">{selection.source.why}</p>
              {selection.source.path && (
                <div className="flex flex-col gap-1">
                  <span className="break-all font-mono text-xs text-muted-foreground">
                    {selection.source.path}
                  </span>
                  <PathActions path={selection.source.path} />
                </div>
              )}
              <button
                type="button"
                onClick={() => onSelect(selection.group.id)}
                className="flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Kicker>{selection.source.kind === "sent" ? "Goes into" : "Would go into"}</Kicker>
                <span className="text-[13px] font-semibold">{selection.group.title}</span>
              </button>
              {selection.source.combine && (
                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
                  <Kicker>How it combines</Kicker>
                  <div className="flex items-start gap-2">
                    <Pill tone={COMBINE[selection.source.combine.rule].tone}>
                      {COMBINE[selection.source.combine.rule].label}
                    </Pill>
                    <span className="text-xs text-foreground/80">{selection.source.combine.text}</span>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="text-[13px] font-semibold">{selection.group.title}</div>
              <div className="flex flex-wrap gap-1.5">
                <Pill tone="gray">{selection.band.label.split(" · ")[0]}</Pill>
              </div>
              <div className="text-xs text-muted-foreground">{selection.group.sub}</div>
              <p className="text-[13px]">{selection.group.why}</p>
              {selection.group.extra && <p className="text-xs text-foreground/80">{selection.group.extra}</p>}
              {visibleSources(selection.group, showDims).length > 0 && (
                <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
                  <Kicker>Comes from</Kicker>
                  {visibleSources(selection.group, showDims).map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      onClick={() => onSelect(source.id)}
                      className="flex items-center gap-1.5 rounded py-1 text-left hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <ScopeSwatch scope={source.scope} dim={source.kind !== "sent"} />
                      <span className="min-w-0 flex-1 break-all font-mono text-xs">{source.title}</span>
                      <Pill tone={sourceKindTone(source.kind)}>
                        {sourceKindLabel(source.kind, selection.band.role)}
                      </Pill>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          <Inside map={map} selection={selection} onPickItem={onPickItem} />
        </div>
      )}
      <div className="flex flex-col gap-2.5">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold">
          <TriangleAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />
          Warnings
        </h3>
        {map.warnings.length === 0 && <p className="text-xs text-muted-foreground">None for this start.</p>}
        {map.warnings.map((warning) => (
          <div
            key={`${warning.title}:${warning.body}`}
            className="flex flex-col gap-0.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-700 dark:bg-amber-950/40"
          >
            <span className="text-[13px] font-semibold text-amber-900 dark:text-amber-200">
              {warning.title}
            </span>
            <span className="text-xs text-amber-900/80 dark:text-amber-200/80">{warning.body}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
