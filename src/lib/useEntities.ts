import { useMemo } from "react";
import {
  countEntitiesByKind,
  countMemorySources,
  entitiesOfKind,
  type FilterOptions,
  filterEntities,
  findEntity,
  isEntityVisible,
} from "@/lib/entities";
import { useAppSettings, useSnapshot } from "@/lib/queries";
import { collectSkillMetadata } from "@/lib/skillMetadata";
import type { EntityKind, MemorySource } from "@/lib/types";
import { useUiStore } from "@/state/uiStore";

function useEntityFilterOptions(): FilterOptions {
  const settings = useAppSettings();
  const agentFilter = useUiStore((s) => s.agentFilter);
  const locationFilter = useUiStore((s) => s.locationFilter);
  const search = useUiStore((s) => s.search);
  const showDuplicates = useUiStore((s) => s.showDuplicates);
  const memorySource = useUiStore((s) => s.memorySource);
  const skillFilters = useUiStore((s) => s.skillFilters);
  return useMemo(
    () => ({
      agent: agentFilter,
      location: locationFilter,
      search,
      collapseDuplicates: !showDuplicates,
      memorySource,
      skillFilters,
      showAgentsDirSkills: settings.data?.showAgentsDirSkills ?? true,
    }),
    [settings.data, agentFilter, locationFilter, search, showDuplicates, memorySource, skillFilters],
  );
}

export function useFilteredEntities(kind: EntityKind) {
  const snapshot = useSnapshot();
  const options = useEntityFilterOptions();
  return useMemo(
    () => (snapshot.data ? filterEntities(entitiesOfKind(snapshot.data, kind), options) : []),
    [snapshot.data, kind, options],
  );
}

export function useSkillMetadataFields() {
  const skills = useSnapshot().data?.skills;
  const { agent, location, showAgentsDirSkills } = useEntityFilterOptions();
  return useMemo(() => {
    const options = { agent, location, showAgentsDirSkills };
    return collectSkillMetadata(
      (skills ?? []).filter((data) => isEntityVisible({ kind: "skill", data }, options)),
    );
  }, [skills, agent, location, showAgentsDirSkills]);
}

export function useSelectedEntity() {
  const snapshot = useSnapshot();
  const selectedId = useUiStore((s) => s.selectedId);
  return useMemo(
    () => (snapshot.data && selectedId ? findEntity(snapshot.data, selectedId) : null),
    [snapshot.data, selectedId],
  );
}

export function useMemorySourceCounts(): Record<MemorySource, number> {
  const snapshot = useSnapshot();
  const options = useEntityFilterOptions();
  return useMemo(() => countMemorySources(snapshot.data, options), [snapshot.data, options]);
}

/** Sidebar totals honour provider, location, duplicate, and visibility preferences. */
export function useKindCounts(): Record<EntityKind, number> {
  const snapshot = useSnapshot();
  const options = useEntityFilterOptions();
  return useMemo(() => {
    if (snapshot.data) return countEntitiesByKind(snapshot.data, options);
    return {
      skill: 0,
      mcpServer: 0,
      plugin: 0,
      subAgent: 0,
      slashCommand: 0,
      hook: 0,
      automation: 0,
      memory: 0,
    };
  }, [snapshot.data, options]);
}
