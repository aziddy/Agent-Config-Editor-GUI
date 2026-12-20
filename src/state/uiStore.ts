import { create } from "zustand";
import {
  type AgentFilter,
  DEFAULT_SKILL_FILTERS,
  hasSkillFilters,
  KIND_LABELS,
  type LocationFilter,
  MEMORY_SOURCE_AGENTS,
  type SkillFilters,
  sameSkillFilters,
} from "@/lib/entities";
import { DOCK_DEFAULT_WIDTH, DOCK_MIN_WIDTH } from "@/lib/loadMap";
import type { Agent, EntityKind, MemorySource } from "@/lib/types";

export type NavKind =
  | EntityKind
  | "projects"
  | "loadMap"
  | "codexConfig"
  | "codexSettings"
  | "memoryRuns"
  | "sessions"
  | "settings";

export function isEntityNav(nav: NavKind): nav is EntityKind {
  return nav in KIND_LABELS;
}

export type DetailTab = "overview" | "runs" | "editor";
export type SessionView = "chat" | "log";
/** Windows the MCP usage reader offers; longer ones would read most of the history. */
export type McpUsageDays = 7 | 30 | 90;

const SESSION_VIEW_KEY = "ace.sessionView";

function storedSessionView(): SessionView {
  try {
    return globalThis.localStorage?.getItem(SESSION_VIEW_KEY) === "log" ? "log" : "chat";
  } catch {
    return "chat";
  }
}
const MCP_USAGE_DAYS_KEY = "ace.mcpUsageDays";

function storedMcpUsageDays(): McpUsageDays {
  try {
    const days = Number(globalThis.localStorage?.getItem(MCP_USAGE_DAYS_KEY));
    return days === 7 || days === 90 ? days : 30;
  } catch {
    return 30;
  }
}

export type NavigationGuard = () => boolean | Promise<boolean>;

interface UiState {
  agentFilter: AgentFilter;
  locationFilter: LocationFilter;
  memorySource: "all" | MemorySource;
  skillFilters: SkillFilters;
  nav: NavKind;
  selectedId: string | null;
  search: string;
  detailTab: DetailTab;
  showDuplicates: boolean;
  explainHookFields: boolean;
  showUnusedHookFields: boolean;
  sidebarCollapsed: boolean;
  entityListCollapsed: boolean;
  editorTreeWidth: number;
  editorTreeCollapsed: boolean;
  /** Load map target, kept here so it survives leaving the screen. */
  loadMapAgent: Agent | null;
  loadMapStart: string | null;
  setLoadMapTarget: (target: { agent?: Agent; start?: string | null }) => void;
  /** Width of the load map's Why dock, and whether it is folded to a strip. */
  loadMapDockWidth: number;
  loadMapDockFolded: boolean;
  setLoadMapDockWidth: (width: number) => void;
  toggleLoadMapDock: () => void;
  /** Codex session reader layout, remembered between launches. */
  sessionView: SessionView;
  setSessionView: (view: SessionView) => void;
  /** Selected Codex session, kept here so it survives leaving the screen. */
  sessionThreadId: string | null;
  setSessionThreadId: (threadId: string | null) => void;
  mcpUsageDays: McpUsageDays;
  setMcpUsageDays: (days: McpUsageDays) => void;
  navigationPending: boolean;
  navigationGuard: NavigationGuard | null;
  setNavigationGuard: (guard: NavigationGuard | null) => void;
  /** Commit a navigation only after the current editor permits leaving its draft. */
  requestNavigation: (commit: () => void) => Promise<boolean>;
  /** Files reported changed on disk while possibly open in an editor. */
  externallyChanged: Record<string, number>;
  markExternallyChanged: (path: string) => void;
  clearExternallyChanged: (path: string) => void;
  setAgentFilter: (f: AgentFilter) => Promise<boolean>;
  setLocationFilter: (f: LocationFilter) => Promise<boolean>;
  setSkillFilters: (filters: SkillFilters) => Promise<boolean>;
  navigateToMemorySource: (source: "all" | MemorySource) => Promise<boolean>;
  setNav: (k: NavKind) => Promise<boolean>;
  select: (id: string | null) => Promise<boolean>;
  navigateToEntity: (nav: EntityKind, selectedId: string) => Promise<boolean>;
  setSearch: (s: string) => void;
  setDetailTab: (t: DetailTab) => void;
  setExplainHookFields: (show: boolean) => void;
  setShowUnusedHookFields: (show: boolean) => void;
  toggleDuplicates: () => void;
  toggleSidebar: () => void;
  toggleEntityList: () => void;
  setEditorTreeWidth: (width: number) => void;
  toggleEditorTree: () => void;
}

function sameLocation(a: LocationFilter, b: LocationFilter): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "project" && b.type === "project") return a.root === b.root;
  if (a.type === "scope" && b.type === "scope") return a.scope === b.scope;
  return true;
}

function agentForNav(agent: AgentFilter, nav: NavKind): AgentFilter {
  return agent === "agentsShared" && nav !== "skill" ? "all" : agent;
}

export const useUiStore = create<UiState>((set, get) => ({
  agentFilter: "all",
  locationFilter: { type: "all" },
  memorySource: "all",
  skillFilters: DEFAULT_SKILL_FILTERS,
  nav: "skill",
  selectedId: null,
  search: "",
  detailTab: "overview",
  showDuplicates: false,
  explainHookFields: true,
  showUnusedHookFields: true,
  sidebarCollapsed: false,
  entityListCollapsed: false,
  editorTreeWidth: 220,
  editorTreeCollapsed: false,
  loadMapAgent: null,
  loadMapStart: null,
  setLoadMapTarget: ({ agent, start }) =>
    set((s) => ({
      loadMapAgent: agent ?? s.loadMapAgent,
      loadMapStart: start === undefined ? s.loadMapStart : start,
    })),
  loadMapDockWidth: DOCK_DEFAULT_WIDTH,
  loadMapDockFolded: false,
  setLoadMapDockWidth: (width) => {
    // The screen clamps to the space it has; keep only what is sane anywhere.
    if (Number.isFinite(width)) set({ loadMapDockWidth: Math.max(DOCK_MIN_WIDTH, Math.min(2400, width)) });
  },
  toggleLoadMapDock: () => set((s) => ({ loadMapDockFolded: !s.loadMapDockFolded })),
  sessionView: storedSessionView(),
  setSessionView: (sessionView) => {
    try {
      globalThis.localStorage?.setItem(SESSION_VIEW_KEY, sessionView);
    } catch {
      // Storage can be unavailable; the choice still applies until restart.
    }
    set({ sessionView });
  },
  sessionThreadId: null,
  setSessionThreadId: (sessionThreadId) => set({ sessionThreadId }),
  mcpUsageDays: storedMcpUsageDays(),
  setMcpUsageDays: (mcpUsageDays) => {
    try {
      globalThis.localStorage?.setItem(MCP_USAGE_DAYS_KEY, String(mcpUsageDays));
    } catch {
      // Storage can be unavailable; the choice still applies until restart.
    }
    set({ mcpUsageDays });
  },
  navigationPending: false,
  navigationGuard: null,
  setNavigationGuard: (navigationGuard) => set({ navigationGuard }),
  requestNavigation: async (commit) => {
    const { navigationGuard, navigationPending } = get();
    if (navigationPending) return false;
    if (!navigationGuard) {
      commit();
      return true;
    }
    set({ navigationPending: true });
    try {
      if (!(await navigationGuard())) return false;
      commit();
      return true;
    } catch {
      // Failed or cancelled saves keep the current selection and draft intact.
      return false;
    } finally {
      set({ navigationPending: false });
    }
  },
  externallyChanged: {},
  markExternallyChanged: (path) =>
    set((s) => ({ externallyChanged: { ...s.externallyChanged, [path]: Date.now() } })),
  clearExternallyChanged: (path) =>
    set((s) => {
      const next = { ...s.externallyChanged };
      delete next[path];
      return { externallyChanged: next };
    }),
  setAgentFilter: (agentFilter) => {
    if (agentFilter === get().agentFilter) return Promise.resolve(true);
    if (agentFilter === "agentsShared") {
      return get().requestNavigation(() =>
        set((s) => ({
          agentFilter,
          nav: "skill",
          locationFilter:
            s.locationFilter.type === "scope" &&
            s.locationFilter.scope !== "user" &&
            s.locationFilter.scope !== "project"
              ? { type: "all" }
              : s.locationFilter,
          search: s.nav === "skill" ? s.search : "",
          memorySource: "all",
          selectedId: null,
          detailTab: "overview",
          entityListCollapsed: false,
        })),
      );
    }
    return get().requestNavigation(() =>
      set((s) => ({
        agentFilter,
        memorySource:
          agentFilter !== "all" &&
          s.memorySource !== "all" &&
          !MEMORY_SOURCE_AGENTS[s.memorySource].includes(agentFilter)
            ? "all"
            : s.memorySource,
        selectedId: null,
        detailTab: "overview",
      })),
    );
  },
  setLocationFilter: (locationFilter) => {
    if (sameLocation(locationFilter, get().locationFilter)) return Promise.resolve(true);
    return get().requestNavigation(() => set({ locationFilter, selectedId: null, detailTab: "overview" }));
  },
  setSkillFilters: (skillFilters) => {
    if (sameSkillFilters(get().skillFilters, skillFilters)) return Promise.resolve(true);
    return get().requestNavigation(() => set({ skillFilters, selectedId: null, detailTab: "overview" }));
  },
  navigateToMemorySource: (memorySource) => {
    if (get().nav === "memory" && memorySource === get().memorySource) return Promise.resolve(true);
    return get().requestNavigation(() =>
      set((s) => ({
        agentFilter: agentForNav(s.agentFilter, "memory"),
        nav: "memory",
        memorySource,
        selectedId: null,
        search: "",
        detailTab: "overview",
        entityListCollapsed: false,
      })),
    );
  },
  setNav: (nav) => {
    if (nav === "memory") return get().navigateToMemorySource("all");
    if (nav === get().nav) return Promise.resolve(true);
    return get().requestNavigation(() =>
      set((s) => ({
        nav,
        agentFilter: agentForNav(s.agentFilter, nav),
        selectedId: null,
        search: "",
        detailTab: "overview",
        entityListCollapsed: isEntityNav(nav) ? false : s.entityListCollapsed,
      })),
    );
  },
  select: (selectedId) => {
    if (selectedId === get().selectedId) return Promise.resolve(true);
    return get().requestNavigation(() => set({ selectedId, detailTab: "overview" }));
  },
  navigateToEntity: (nav, selectedId) => {
    if (
      nav === get().nav &&
      selectedId === get().selectedId &&
      (nav !== "memory" || get().memorySource === "all") &&
      (nav !== "skill" || !hasSkillFilters(get().skillFilters))
    )
      return Promise.resolve(true);
    return get().requestNavigation(() =>
      set((s) => ({
        nav,
        agentFilter: agentForNav(s.agentFilter, nav),
        selectedId,
        memorySource: nav === "memory" ? "all" : s.memorySource,
        skillFilters: nav === "skill" ? DEFAULT_SKILL_FILTERS : s.skillFilters,
        search: "",
        detailTab: "overview",
        entityListCollapsed: nav !== s.nav ? false : s.entityListCollapsed,
      })),
    );
  },
  setSearch: (search) => set({ search }),
  setDetailTab: (detailTab) => set({ detailTab }),
  setExplainHookFields: (explainHookFields) => set({ explainHookFields }),
  setShowUnusedHookFields: (showUnusedHookFields) => set({ showUnusedHookFields }),
  toggleDuplicates: () => set((s) => ({ showDuplicates: !s.showDuplicates })),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  toggleEntityList: () => set((s) => ({ entityListCollapsed: !s.entityListCollapsed })),
  setEditorTreeWidth: (width) => {
    if (Number.isFinite(width)) set({ editorTreeWidth: Math.max(140, Math.min(360, width)) });
  },
  toggleEditorTree: () => set((s) => ({ editorTreeCollapsed: !s.editorTreeCollapsed })),
}));
