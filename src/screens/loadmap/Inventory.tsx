import type { RefObject } from "react";
import { PathActions } from "@/components/PathActions";
import { Button } from "@/components/ui/button";
import { findEntity, KIND_LABELS, KIND_ORDER } from "@/lib/entities";
import {
  AGENT_NAME,
  type InventoryFilter,
  kindCounts,
  matchesInventory,
  SCOPE_LABEL,
  type ScopeFilter,
  STATUS_ORDER,
  sortItems,
  statusLabel,
  statusTone,
} from "@/lib/loadMap";
import { useSnapshot } from "@/lib/queries";
import type { EntityKind, LoadItem, LoadMap, LoadSource } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/state/uiStore";
import { CheckToggle, DetailBlocks, KIND_ICONS, Kicker, Pill, ScopeChip } from "./parts";

const SCOPES: ScopeFilter[] = ["all", "global", "repo", "builtIn"];

function findSource(map: LoadMap, id: string | null): LoadSource | null {
  if (!id) return null;
  for (const band of map.bands) {
    for (const group of band.groups) {
      const hit = group.sources.find((source) => source.id === id);
      if (hit) return hit;
    }
  }
  return null;
}

function ItemDetails({
  map,
  item,
  onShowInFlow,
}: {
  map: LoadMap;
  item: LoadItem;
  onShowInFlow: (sourceId: string) => void;
}) {
  const snapshot = useSnapshot();
  const navigateToEntity = useUiStore((s) => s.navigateToEntity);
  const card = findSource(map, item.sourceId);
  const entity = item.entityId && snapshot.data ? findEntity(snapshot.data, item.entityId) : null;
  return (
    <>
      <Kicker>Details</Kicker>
      <div className="break-all font-mono text-[13px] font-semibold">{item.name}</div>
      <div className="flex flex-wrap gap-1.5">
        <ScopeChip scope={item.scope} />
        <Pill tone={statusTone(item.status)}>{statusLabel(item.status, map.agent)}</Pill>
      </div>
      {item.description && <p className="text-[13px] text-foreground/80">{item.description}</p>}
      <p className="text-[13px]">{item.why}</p>
      {item.path && (
        <div className="flex flex-col gap-1">
          <Kicker>File</Kicker>
          <span className="break-all font-mono text-xs">{item.path}</span>
          <PathActions path={item.path} />
        </div>
      )}
      {card ? (
        <button
          type="button"
          onClick={() => onShowInFlow(card.id)}
          className="flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Kicker>Select it in the flow above</Kicker>
          <span className="break-all text-[13px] font-semibold">{card.title}</span>
        </button>
      ) : (
        <div className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">
          It has no card in the flow above.
        </div>
      )}
      {entity && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 self-start text-xs"
          onClick={() => void navigateToEntity(entity.kind, entity.data.id)}
        >
          Open in {KIND_LABELS[entity.kind].plural}
        </Button>
      )}
      {item.detail.length > 0 && (
        <div className="flex flex-col border-t border-border/60 pt-1.5">
          <DetailBlocks details={item.detail} />
        </div>
      )}
    </>
  );
}

/** Everything the agent finds, grouped like the app's sidebar. */
export function Inventory({
  map,
  filter,
  category,
  itemId,
  sectionRef,
  onFilter,
  onCategory,
  onItem,
  onShowInFlow,
}: {
  map: LoadMap;
  filter: InventoryFilter;
  /** Null picks the first category that has anything. */
  category: EntityKind | null;
  itemId: string | null;
  sectionRef: RefObject<HTMLElement | null>;
  onFilter: (filter: InventoryFilter) => void;
  onCategory: (kind: EntityKind) => void;
  onItem: (id: string) => void;
  onShowInFlow: (sourceId: string) => void;
}) {
  const counts = kindCounts(map.items, filter);
  const kind = category ?? KIND_ORDER.find((k) => counts[k] > 0) ?? "skill";
  const rows = sortItems(map.items.filter((item) => item.kind === kind && matchesInventory(item, filter)));
  const selected = rows.find((item) => item.id === itemId) ?? rows[0] ?? null;
  const summary = STATUS_ORDER.map((status) => ({
    status,
    count: rows.filter((item) => item.status === status).length,
  })).filter((entry) => entry.count > 0);
  const hidden = map.items.filter((item) => item.kind === kind).length - rows.length;

  return (
    <section ref={sectionRef} aria-label="Everything found" className="flex flex-col gap-3 border-t p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="mr-auto flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">
            Everything {AGENT_NAME[map.agent]} finds for {map.projectName}/
          </h2>
          <span className="text-xs text-muted-foreground">
            Grouped like the app’s sidebar. Click a row for details and where it shows up in the flow.
          </span>
        </div>
        <CheckToggle
          pressed={filter.showDims}
          onToggle={() => onFilter({ ...filter, showDims: !filter.showDims })}
        >
          Show what’s off or not sent
        </CheckToggle>
        <fieldset aria-label="Scope" className="flex rounded-md bg-muted p-0.5 text-xs font-semibold">
          {SCOPES.map((scope) => (
            <button
              key={scope}
              type="button"
              aria-pressed={filter.scope === scope}
              onClick={() => onFilter({ ...filter, scope })}
              className={cn(
                "rounded px-2.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter.scope === scope
                  ? "bg-background shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {scope === "all" ? "All" : SCOPE_LABEL[scope]}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="grid grid-cols-[180px_minmax(0,1fr)] items-start gap-4 xl:grid-cols-[200px_minmax(0,1fr)_300px]">
        <nav aria-label="Categories" className="sticky top-0 flex flex-col gap-0.5">
          {KIND_ORDER.map((k) => {
            const Icon = KIND_ICONS[k];
            return (
              <button
                key={k}
                type="button"
                aria-pressed={k === kind}
                onClick={() => onCategory(k)}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  k === kind ? "bg-accent font-medium" : "hover:bg-accent/60",
                  counts[k] === 0 && "text-muted-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{KIND_LABELS[k].plural}</span>
                <span className="text-xs text-muted-foreground">{counts[k].toLocaleString("en-US")}</span>
              </button>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-h-5 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-foreground/80">
            <span className="text-[13px] font-semibold text-foreground">{KIND_LABELS[kind].plural}</span>
            {summary.map((entry) => (
              <span key={entry.status} className="inline-flex items-center gap-1">
                <Pill tone={statusTone(entry.status)}>{statusLabel(entry.status, map.agent)}</Pill>
                {entry.count.toLocaleString("en-US")}
              </span>
            ))}
          </div>
          <div className="overflow-hidden rounded-lg border">
            <div className="grid grid-cols-[minmax(0,1fr)_84px_148px] gap-3 border-b bg-muted/50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Name</span>
              <span>Scope</span>
              <span>Status</span>
            </div>
            <div className="max-h-[1468px] overflow-auto">
              {rows.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === selected?.id}
                  onClick={() => onItem(item.id)}
                  className={cn(
                    "grid w-full grid-cols-[minmax(0,1fr)_84px_148px] items-center gap-3 border-b px-3 py-2 text-left last:border-b-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                    item.id === selected?.id ? "bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-mono text-xs font-semibold">{item.name}</span>
                    {item.description && (
                      <span className="truncate text-xs text-muted-foreground">{item.description}</span>
                    )}
                  </span>
                  <span>
                    <ScopeChip scope={item.scope} />
                  </span>
                  <span>
                    <Pill tone={statusTone(item.status)}>{statusLabel(item.status, map.agent)}</Pill>
                  </span>
                </button>
              ))}
              {rows.length === 0 && (
                <div className="px-3 py-8 text-center text-[13px] text-muted-foreground">
                  {hidden > 0
                    ? `Nothing to show. ${hidden.toLocaleString("en-US")} ${hidden === 1 ? "is" : "are"} hidden by the filters above.`
                    : `${AGENT_NAME[map.agent]} finds no ${KIND_LABELS[kind].plural.toLowerCase()} here.`}
                </div>
              )}
            </div>
          </div>
        </div>
        <aside
          aria-label="Item details"
          className="sticky top-0 col-span-2 flex max-h-[1508px] flex-col gap-2.5 overflow-auto rounded-lg border p-3.5 xl:col-span-1"
        >
          {selected ? (
            <ItemDetails map={map} item={selected} onShowInFlow={onShowInFlow} />
          ) : (
            <p className="text-[13px] text-muted-foreground">Pick a row to see its details.</p>
          )}
        </aside>
      </div>
    </section>
  );
}
