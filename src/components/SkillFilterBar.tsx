import { ChevronDown, Tags } from "lucide-react";
import { useId, useState } from "react";
import { MetadataChips, MetadataPicker } from "@/components/SkillMetadataFilters";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { DEFAULT_SKILL_FILTERS, hasSkillFilters, type SkillFilters } from "@/lib/entities";
import { useAppSettings } from "@/lib/queries";
import { useUiStore } from "@/state/uiStore";

export function SkillFilterBar({ count, loading }: { count: number; loading: boolean }) {
  const managedFilterId = useId();
  const managedHelpId = `${managedFilterId}-help`;
  const [metadataOpen, setMetadataOpen] = useState(false);
  const filters = useUiStore((s) => s.skillFilters);
  const setFilters = useUiStore((s) => s.setSkillFilters);
  const navigationPending = useUiStore((s) => s.navigationPending);
  const setNav = useUiStore((s) => s.setNav);
  const shared = useUiStore((s) => s.agentFilter === "agentsShared");
  const location = useUiStore((s) => s.locationFilter);
  const settings = useAppSettings();
  const showGlobalNotice =
    settings.data?.showAgentsDirSkills === false &&
    (filters.installerManaged === "yes" ||
      (shared && (location.type === "all" || (location.type === "scope" && location.scope === "user"))));
  const update = <K extends keyof SkillFilters>(key: K, value: SkillFilters[K]) =>
    void setFilters({ ...filters, [key]: value });
  const updateMetadata = (metadata: SkillFilters["metadata"]) => update("metadata", metadata);

  return (
    <div className="shrink-0 space-y-2 border-b px-3 py-2">
      <fieldset
        aria-label="Skill filters"
        disabled={navigationPending}
        className="flex min-w-0 flex-wrap items-end gap-2"
      >
        <label className="space-y-1 text-xs">
          <span
            className="block text-muted-foreground"
            title="Whether automatic use is allowed. Mixed means the Codex and SKILL.md settings disagree."
          >
            Implicit invocation
          </span>
          <Select
            value={filters.invocation}
            onChange={(event) => update("invocation", event.target.value as SkillFilters["invocation"])}
          >
            <option value="all">All</option>
            <option value="allowed">Allowed</option>
            <option value="blocked">Blocked</option>
            <option value="mixed">Mixed</option>
            <option value="unknown">Unknown</option>
          </Select>
        </label>
        <label className="space-y-1 text-xs">
          <span className="block text-muted-foreground" title="Claude skills have no enable switch.">
            Enabled state
          </span>
          <Select
            value={filters.enabled}
            onChange={(event) => update("enabled", event.target.value as SkillFilters["enabled"])}
          >
            <option value="all">All</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
            <option value="notApplicable">No enable switch</option>
          </Select>
        </label>
        <label className="space-y-1 text-xs">
          <span className="block text-muted-foreground">Built-in</span>
          <Select
            value={filters.builtIn}
            onChange={(event) => update("builtIn", event.target.value as SkillFilters["builtIn"])}
          >
            <option value="all">All</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </Select>
        </label>
        <div className="group/managed relative text-xs">
          <label htmlFor={managedFilterId} className="mb-1 block w-fit cursor-help text-muted-foreground">
            Installer-managed
          </label>
          <Select
            id={managedFilterId}
            aria-describedby={managedHelpId}
            className="peer"
            value={filters.installerManaged}
            onChange={(event) =>
              update("installerManaged", event.target.value as SkillFilters["installerManaged"])
            }
          >
            <option value="all">All</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </Select>
          <span
            id={managedHelpId}
            role="tooltip"
            className="invisible absolute left-0 top-full z-20 w-64 rounded-md border bg-card px-3 py-2 text-card-foreground shadow-md group-hover/managed:visible peer-focus-visible:visible"
          >
            Skills in <code>~/.agents/skills/</code> whose folder names appear in{" "}
            <code>~/.agents/.skill-lock.json</code>. Installers like <code>npx skills</code> use this file to
            track global installs.
          </span>
        </div>
        <Button
          type="button"
          variant={metadataOpen ? "secondary" : "outline"}
          size="sm"
          className="px-2 text-xs"
          title="Filter by metadata in SKILL.md"
          aria-expanded={metadataOpen}
          disabled={loading}
          onClick={() => setMetadataOpen((open) => !open)}
        >
          <Tags aria-hidden="true" className="h-3.5 w-3.5" />
          Metadata
          <ChevronDown
            aria-hidden="true"
            className={metadataOpen ? "h-3.5 w-3.5 rotate-180" : "h-3.5 w-3.5"}
          />
        </Button>
        <div className="ml-auto flex min-h-8 flex-wrap items-center gap-2">
          <span role="status" className="text-xs tabular-nums text-muted-foreground">
            {loading ? "Loading skills…" : count === 1 ? "1 skill matches" : `${count} skills match`}
          </span>
          {hasSkillFilters(filters) && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => void setFilters(DEFAULT_SKILL_FILTERS)}
            >
              Clear skill filters
            </Button>
          )}
        </div>
        {metadataOpen && <MetadataPicker filters={filters.metadata} onChange={updateMetadata} />}
        {filters.metadata.length > 0 && (
          <MetadataChips filters={filters.metadata} onChange={updateMetadata} />
        )}
      </fieldset>
      {showGlobalNotice && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>Global shared skills are hidden. Enable “Show ~/.agents skills” in Settings.</span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={() => void setNav("settings")}
          >
            Open Settings
          </Button>
        </div>
      )}
    </div>
  );
}
