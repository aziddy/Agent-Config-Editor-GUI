import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { addMetadataFilter, type SkillMetadataFilter } from "@/lib/skillMetadata";
import { useSkillMetadataFields } from "@/lib/useEntities";

type Mode = SkillMetadataFilter["mode"];
const labels: Record<Mode, string> = {
  include: "Include",
  exclude: "Exclude",
  has: "Has field",
  missing: "Missing field",
};

interface MetadataProps {
  filters: readonly SkillMetadataFilter[];
  onChange: (filters: readonly SkillMetadataFilter[]) => void;
}

export function MetadataPicker({ filters, onChange }: MetadataProps) {
  const fields = useSkillMetadataFields();
  const [selectedKey, setKey] = useState("");
  const [selectedMode, setMode] = useState<Mode>("include");
  const [selectedValue, setValue] = useState("");
  const field = fields.find((item) => item.key === selectedKey) ?? fields[0];
  if (!field) {
    return (
      <p className="basis-full text-xs text-muted-foreground">
        No filterable SKILL.md metadata for this agent and location.
      </p>
    );
  }

  const { key, values } = field;
  const mode =
    !values.length && (selectedMode === "include" || selectedMode === "exclude") ? "has" : selectedMode;
  const value = values.includes(selectedValue) ? selectedValue : values[0];
  const rule: SkillMetadataFilter =
    mode === "include" || mode === "exclude" ? { key, mode, value: value! } : { key, mode };
  const next = addMetadataFilter(filters, rule);

  return (
    <div className="flex min-w-0 basis-full flex-wrap items-end gap-2 rounded-md border bg-muted/30 p-2 text-xs">
      <label className="min-w-0 flex-[0_1_13rem] space-y-1">
        <span className="block text-muted-foreground">Metadata field</span>
        <Select
          className="w-full"
          value={key}
          onChange={(event) => {
            setKey(event.target.value);
            setValue("");
          }}
        >
          {fields.map((item) => (
            <option key={item.key} value={item.key}>
              {item.key}
            </option>
          ))}
        </Select>
      </label>
      <label className="space-y-1">
        <span className="block text-muted-foreground">Condition</span>
        <Select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
          <option value="include" disabled={!values.length}>
            {labels.include}
          </option>
          <option value="exclude" disabled={!values.length}>
            {labels.exclude}
          </option>
          <option value="has">{labels.has}</option>
          <option value="missing">{labels.missing}</option>
        </Select>
      </label>
      {rule.value !== undefined && (
        <label className="min-w-0 flex-[1_1_10rem] space-y-1">
          <span className="block text-muted-foreground">Value</span>
          <Select className="w-full" value={rule.value} onChange={(event) => setValue(event.target.value)}>
            {values.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </label>
      )}
      <Button
        type="button"
        size="sm"
        className="text-xs"
        disabled={next === filters}
        onClick={() => onChange(next)}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        Add filter
      </Button>
    </div>
  );
}

export function MetadataChips({ filters, onChange }: MetadataProps) {
  return (
    <ul
      aria-label="Active metadata filters"
      className="flex max-h-24 min-w-0 basis-full flex-wrap gap-1.5 overflow-y-auto"
    >
      {filters.map((filter) => {
        const { key, mode, value } = filter;
        const label = labels[mode];
        const text = value === undefined ? key : `${key} = ${value}`;
        return (
          <li key={JSON.stringify([key, mode, value])} className="min-w-0 max-w-full">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 max-w-full px-2 text-xs -outline-offset-2 focus-visible:ring-inset"
              aria-label={`Remove ${label} ${text}`}
              title={`Remove ${label} ${text}`}
              onClick={() => onChange(filters.filter((item) => item !== filter))}
            >
              <span className="text-muted-foreground">{label}</span>
              <span className="truncate">{text}</span>
              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
