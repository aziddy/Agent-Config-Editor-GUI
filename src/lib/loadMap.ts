import { basename, dirname, KIND_LABELS, KIND_ORDER } from "./entities";
import type {
  Agent,
  EntityKind,
  LoadAfterRule,
  LoadBand,
  LoadCombine,
  LoadGroup,
  LoadItem,
  LoadMap,
  LoadRole,
  LoadScope,
  LoadSource,
  LoadSourceKind,
  LoadStartDir,
  LoadStatus,
} from "./types";

export type Tone = "green" | "blue" | "amber" | "gray" | "dashed";

/** Statuses in display order: what takes effect first, what is out of reach last. */
export const STATUS_ORDER: LoadStatus[] = [
  "listed",
  "on",
  "active",
  "sent",
  "byName",
  "onDemand",
  "replaced",
  "notInstalled",
  "needsApproval",
  "offByName",
  "offByPath",
  "off",
  "paused",
  "skipped",
  "untrusted",
  "offPath",
];

const STATUS_TONE: Record<LoadStatus, Tone> = {
  listed: "green",
  on: "green",
  active: "green",
  sent: "green",
  byName: "blue",
  onDemand: "blue",
  replaced: "amber",
  notInstalled: "amber",
  needsApproval: "amber",
  offByName: "gray",
  offByPath: "gray",
  off: "gray",
  paused: "gray",
  skipped: "gray",
  untrusted: "gray",
  offPath: "dashed",
};

const STATUS_LABEL: Record<LoadStatus, string> = {
  listed: "Listed",
  on: "On",
  active: "Active",
  sent: "Sent",
  byName: "Only by name",
  onDemand: "On demand",
  replaced: "Replaced",
  notInstalled: "Not installed",
  needsApproval: "Needs approval",
  offByName: "Off by name",
  offByPath: "Off by path",
  off: "Off",
  paused: "Paused",
  skipped: "Skipped",
  untrusted: "Skipped · not trusted",
  offPath: "Not on path",
};

export function statusTone(status: LoadStatus): Tone {
  return STATUS_TONE[status];
}

/** Codex calls a skill by `$name`, Claude Code by `/name`. */
export function statusLabel(status: LoadStatus, agent: Agent): string {
  if (status === "byName") return agent === "codex" ? "Only by $name" : "Only by /name";
  return STATUS_LABEL[status];
}

/** The item takes effect in this session, now or when something calls for it. */
export function isLive(status: LoadStatus): boolean {
  const tone = STATUS_TONE[status];
  return tone === "green" || tone === "blue";
}

const SOURCE_KIND: Record<LoadSourceKind, { label: string; tone: Tone }> = {
  sent: { label: "Sent", tone: "green" },
  replaced: { label: "Replaced", tone: "amber" },
  skipped: { label: "Skipped", tone: "gray" },
  offPath: { label: "Not on path", tone: "dashed" },
  onDemand: { label: "On demand", tone: "blue" },
  untrusted: { label: "Skipped · not trusted", tone: "gray" },
};

export function sourceKindTone(kind: LoadSourceKind): Tone {
  return SOURCE_KIND[kind].tone;
}

/** Hooks and settings shape the session without being sent, so they "apply". */
export function sourceKindLabel(kind: LoadSourceKind, role: LoadRole): string {
  if (kind === "sent" && (role === "session" || role === "compaction")) return "Applies";
  return SOURCE_KIND[kind].label;
}

export const AFTER_RULE: Record<LoadAfterRule, { label: string; tone: Tone }> = {
  kept: { label: "Unchanged", tone: "gray" },
  resent: { label: "Sent again", tone: "green" },
  onDemand: { label: "Back if needed", tone: "blue" },
  runs: { label: "Runs again", tone: "green" },
};

/** The steps of the after-compaction section, in order. */
export function compactionSteps(map: LoadMap): LoadGroup[] {
  return map.bands.filter((band) => band.role === "compaction").flatMap((band) => band.groups);
}

/** The after-compaction step that sends this card, or else its group, again. */
export function compactionStep(map: LoadMap, group: LoadGroup, source: LoadSource | null): LoadGroup | null {
  const steps = compactionSteps(map);
  return (
    (source ? steps.find((step) => step.resends.includes(source.id)) : undefined) ??
    steps.find((step) => step.resends.includes(group.id)) ??
    null
  );
}

/** What happens to one card when the agent compacts, or null when the map says nothing about it. */
export function cardAfterCompaction(
  map: LoadMap,
  group: LoadGroup,
  source: LoadSource | null,
): { rule: LoadAfterRule | null; label: string; tone: Tone; text: string } | null {
  const after = group.afterCompaction;
  if (!after) return null;
  if (!source) return { rule: after.rule, ...AFTER_RULE[after.rule], text: after.text };
  if (after.rule === "runs") {
    return compactionSteps(map).some((step) => step.resends.includes(source.id))
      ? { rule: "runs", ...AFTER_RULE.runs, text: after.text }
      : {
          rule: null,
          label: "Doesn’t run",
          tone: "gray",
          text: "None of the hooks on this card run when the agent compacts.",
        };
  }
  if (source.kind === "onDemand") {
    return {
      rule: "onDemand",
      ...AFTER_RULE.onDemand,
      text: "It isn’t sent at the start, so after compaction it comes back only when the session needs it again.",
    };
  }
  if (source.kind !== "sent") {
    return {
      rule: null,
      label: "Not sent",
      tone: "gray",
      text: "It isn’t sent, so compaction doesn’t bring it back either.",
    };
  }
  return { rule: after.rule, ...AFTER_RULE[after.rule], text: after.text };
}

/**
 * Hover text of the mark on a source card that comes back after compaction, or null. Cards sent
 * with every request get no mark: compaction never removes them.
 */
export function compactionMark(map: LoadMap, group: LoadGroup, source: LoadSource): string | null {
  const after = cardAfterCompaction(map, group, source);
  if (after?.rule === "resent") return "Sent again after compaction";
  if (after?.rule === "onDemand") return "Comes back after compaction when needed";
  if (after?.rule === "runs") return "Runs when the agent compacts";
  return null;
}

export const SCOPE_LABEL: Record<LoadScope, string> = {
  global: "Global",
  repo: "Repo",
  builtIn: "Built in",
};

export const COMBINE: Record<LoadCombine, { label: string; tone: Tone }> = {
  replaced: { label: "Replaced", tone: "amber" },
  perKey: { label: "Per key", tone: "blue" },
  combined: { label: "Combined", tone: "green" },
  alongside: { label: "Alongside", tone: "green" },
  used: { label: "Used", tone: "green" },
};

export const AGENT_NAME: Record<Agent, string> = { codex: "Codex", claude: "Claude Code" };

export interface Selection {
  band: LoadBand;
  group: LoadGroup;
  /** Null when the group itself is selected. */
  source: LoadSource | null;
}

/** Sources shown in the flow: everything, or only what is sent. */
export function visibleSources(group: LoadGroup, showDims: boolean): LoadSource[] {
  return showDims ? group.sources : group.sources.filter((s) => s.kind === "sent");
}

function lookUp(map: LoadMap, id: string | null, showDims: boolean): Selection | null {
  if (!id) return null;
  for (const band of map.bands) {
    for (const group of band.groups) {
      if (group.id === id) return { band, group, source: null };
      const source = visibleSources(group, showDims).find((s) => s.id === id);
      if (source) return { band, group, source };
    }
  }
  return null;
}

/**
 * The card to show in the Why panel: the requested one, else the map's default, else the first
 * group. A hidden card (not sent, with the toggle off) falls back the same way.
 */
export function resolveSelection(map: LoadMap, id: string | null, showDims: boolean): Selection | null {
  const first = map.bands[0]?.groups[0]?.id ?? null;
  return (
    lookUp(map, id, showDims) ?? lookUp(map, map.defaultSource, showDims) ?? lookUp(map, first, showDims)
  );
}

export function selectionId(selection: Selection | null): string | null {
  return selection ? (selection.source?.id ?? selection.group.id) : null;
}

/**
 * The groups and cards an after-compaction step sends again, in order. A card hidden by the "not
 * sent" switch is given as its group, so every target can be selected.
 */
export function stepTargets(map: LoadMap, step: LoadGroup, showDims: boolean): Selection[] {
  const out: Selection[] = [];
  for (const id of step.resends) {
    for (const band of map.bands) {
      for (const group of band.groups) {
        const source = group.sources.find((s) => s.id === id);
        const hit: Selection | null = source
          ? { band, group, source: visibleSources(group, showDims).includes(source) ? source : null }
          : group.id === id
            ? { band, group, source: null }
            : null;
        if (hit && !out.some((known) => selectionId(known) === selectionId(hit))) out.push(hit);
      }
    }
  }
  return out;
}

export type Ring = "selected" | "related" | null;

/** Ids of what a selected after-compaction step sends again, as the flow shows them. */
export function stepRelated(map: LoadMap, selection: Selection | null, showDims: boolean): Set<string> {
  if (selection?.band.role !== "compaction" || selection.source) return new Set();
  return new Set(
    stepTargets(map, selection.group, showDims).map((target) => selectionId(target) ?? target.group.id),
  );
}

/**
 * How one card shows the selection: a group card when `source` is null. A card's copies in the
 * after-compaction section ask with the card they copy, so the selection shows everywhere it
 * appears. `related` holds what a selected step sends again.
 */
export function cardRing(
  selection: Selection | null,
  group: LoadGroup,
  source: LoadSource | null,
  related: Set<string>,
): Ring {
  if (!selection) return null;
  const id = source ? source.id : group.id;
  if (selectionId(selection) === id) return "selected";
  if (related.has(id)) return "related";
  if (selection.group.id !== group.id) return null;
  // Inside the selected card's group, the group card and its source cards go together.
  return source ? (selection.source === null ? "related" : null) : "related";
}

/** Items that come from one source card, or from any card of a group. */
export function itemsOf(map: LoadMap, selection: Selection): LoadItem[] {
  const ids = new Set(selection.source ? [selection.source.id] : selection.group.sources.map((s) => s.id));
  return map.items.filter((item) => item.sourceId !== null && ids.has(item.sourceId));
}

/**
 * Corner label of a source card: how many skills, servers and so on it holds, else what opening
 * it shows.
 */
export function sourceBadge(source: LoadSource, items: LoadItem[]): string {
  const own = items.filter((item) => item.sourceId === source.id);
  const entities = own.filter((item) => item.kind !== "memory").length;
  if (entities > 0) return entities.toLocaleString("en-US");
  if (source.detail.some((d) => d.type === "outline")) return "Outline";
  if (source.detail.some((d) => d.type === "text")) return "Text";
  if (source.detail.some((d) => d.type === "keys")) return "Keys";
  return own.length > 1 ? own.length.toLocaleString("en-US") : "";
}

const KIND_RANK = new Map<EntityKind, number>(KIND_ORDER.map((kind, i) => [kind, i]));
const STATUS_RANK = new Map<LoadStatus, number>(STATUS_ORDER.map((status, i) => [status, i]));

/** Sidebar category order, then status, then name. Instruction files keep their load order. */
export function sortItems(items: LoadItem[]): LoadItem[] {
  const order = new Map(items.map((item, i) => [item, i]));
  return [...items].sort(
    (a, b) =>
      (KIND_RANK.get(a.kind) ?? 0) - (KIND_RANK.get(b.kind) ?? 0) ||
      (STATUS_RANK.get(a.status) ?? 0) - (STATUS_RANK.get(b.status) ?? 0) ||
      (a.kind === "memory" ? (order.get(a) ?? 0) - (order.get(b) ?? 0) : a.name.localeCompare(b.name)),
  );
}

export type ItemRow = { type: "head"; key: string; text: string } | { type: "item"; item: LoadItem };

/** Sorted items with a heading before each category and status, such as "Skills · Listed · 12". */
export function groupedRows(items: LoadItem[], agent: Agent): ItemRow[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = `${item.kind}|${item.status}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows: ItemRow[] = [];
  let last = "";
  for (const item of sortItems(items)) {
    const key = `${item.kind}|${item.status}`;
    if (key !== last) {
      last = key;
      const total = (counts.get(key) ?? 0).toLocaleString("en-US");
      rows.push({
        type: "head",
        key,
        text: `${KIND_LABELS[item.kind].plural} · ${statusLabel(item.status, agent)} · ${total}`,
      });
    }
    rows.push({ type: "item", item });
  }
  return rows;
}

export type ScopeFilter = "all" | LoadScope;

export interface InventoryFilter {
  scope: ScopeFilter;
  /** Include items that are off, replaced, skipped or not on the path. */
  showDims: boolean;
}

export function matchesInventory(item: LoadItem, filter: InventoryFilter): boolean {
  if (filter.scope !== "all" && item.scope !== filter.scope) return false;
  return filter.showDims || isLive(item.status);
}

export function kindCounts(items: LoadItem[], filter: InventoryFilter): Record<EntityKind, number> {
  const counts = Object.fromEntries(KIND_ORDER.map((kind) => [kind, 0])) as Record<EntityKind, number>;
  for (const item of items) {
    if (matchesInventory(item, filter)) counts[item.kind] += 1;
  }
  return counts;
}

/** The project among `roots` that holds `path`: the longest root that is a prefix of it. */
export function owningRoot(roots: string[], path: string): string | null {
  let best: string | null = null;
  for (const root of roots) {
    const clean = root.replace(/\/+$/, "");
    if ((path === clean || path.startsWith(`${clean}/`)) && (best === null || clean.length > best.length)) {
      best = clean;
    }
  }
  return best;
}

/** Keep the supplied order within each group, with folder names ahead of parent-path matches. */
export function searchFolders(options: LoadStartDir[], search: string) {
  // Start-in labels end in a slash, while the underlying paths generally don't.
  const query = search.trim().replace(/\/+$/, "").toLowerCase();
  const counts = new Map<string, number>();
  const matches = [];
  for (const option of options) {
    const name = basename(option.path).toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (!option.path.toLowerCase().includes(query)) continue;
    const rank = !query || name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
    matches.push({ option, name, rank });
  }
  return matches
    .sort((a, b) => a.rank - b.rank)
    .map(({ option, name, rank }) => ({
      ...option,
      parent: rank === 3 || (counts.get(name) ?? 0) > 1 ? dirname(option.path) : null,
    }));
}

/** A card whose detail is the text of one config key, with the file it is in. */
export interface KeyText {
  source: LoadSource;
  key: string;
  path: string;
  text: string;
  truncated: boolean;
}

export function keyTextOf(source: LoadSource): KeyText | null {
  if (!source.path) return null;
  for (const detail of source.detail) {
    if (detail.type === "text" && detail.key) {
      return {
        source,
        key: detail.key,
        path: source.path,
        text: detail.text,
        truncated: detail.truncated,
      };
    }
  }
  return null;
}

/**
 * The value that is sent and the values it beats, for a slot where one text wins whole, such as
 * Codex's developer_instructions. `null` when there is nothing to put side by side.
 */
export function comparison(group: LoadGroup): { sent: KeyText; others: KeyText[] } | null {
  const texts = group.sources.map(keyTextOf).filter((text) => text !== null);
  const sent = texts.find((text) => text.source.kind === "sent");
  if (!sent) return null;
  const others = texts.filter((text) => text.source.kind !== "sent" && text.key === sent.key);
  return others.length > 0 ? { sent, others } : null;
}

export const DOCK_MIN_WIDTH = 360;
export const DOCK_DEFAULT_WIDTH = 480;
export const DOCK_FOLDED_WIDTH = 40;
/** Narrowest the flow may get while the dock sits beside it. */
export const FLOW_MIN_WIDTH = 420;
export const DOCK_RAIL_WIDTH = 8;

/** Up to 60% of the row, and never so wide that the flow drops below its minimum. */
export function dockMaxWidth(rowWidth?: number): number {
  if (rowWidth === undefined) return 900;
  return Math.min(Math.floor(rowWidth * 0.6), rowWidth - FLOW_MIN_WIDTH - DOCK_RAIL_WIDTH);
}

export function clampDockWidth(width: number, rowWidth?: number): number {
  return Math.max(DOCK_MIN_WIDTH, Math.min(width, dockMaxWidth(rowWidth)));
}

/** Below this the dock goes under the flow instead of beside it. */
export function dockFitsBeside(rowWidth: number): boolean {
  return dockMaxWidth(rowWidth) >= DOCK_MIN_WIDTH;
}
