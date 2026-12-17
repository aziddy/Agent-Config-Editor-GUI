import { isSecretKey } from "./mask";
import type { JsonMap, JsonValue, Skill } from "./types";

export type SkillMetadataFilter =
  | { key: string; mode: "include" | "exclude"; value: string }
  | { key: string; mode: "has" | "missing"; value?: never };

export interface SkillMetadataField {
  key: string;
  values: string[];
}

function metadataOf(skill: Skill): JsonMap {
  const metadata = skill.frontmatter.fields.metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
}

// Only direct scalar values are selectable. Never stringify nested objects into the picker.
function valuesOf(value: JsonValue | undefined): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items
    .filter((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean")
    .map((item) => String(item).trim())
    .filter(Boolean);
}

export function collectSkillMetadata(skills: Skill[]): SkillMetadataField[] {
  const fields = new Map<string, Map<string, string>>();
  for (const skill of skills) {
    for (const [key, raw] of Object.entries(metadataOf(skill))) {
      // "author" contains "auth" but is attribution in SKILL.md metadata.
      if (!key.trim() || (key !== "author" && isSecretKey(key))) continue;
      const values = fields.get(key) ?? new Map<string, string>();
      for (const value of valuesOf(raw)) {
        const normalized = value.toLowerCase();
        if (!values.has(normalized)) values.set(normalized, value);
      }
      fields.set(key, values);
    }
  }
  return Array.from(fields, ([key, values]) => ({
    key,
    values: [...values.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
  })).sort((a, b) => a.key.localeCompare(b.key));
}

/** Only one condition per value. A missing field cannot also satisfy a value condition. */
export function addMetadataFilter(filters: readonly SkillMetadataFilter[], next: SkillMetadataFilter) {
  const sameValue = (filter: SkillMetadataFilter) =>
    filter.key === next.key && filter.value?.toLowerCase() === next.value?.toLowerCase();
  if (filters.some((filter) => sameValue(filter) && filter.mode === next.mode)) return filters;
  const kept = filters.filter(
    (filter) =>
      filter.key !== next.key || (next.mode !== "missing" && filter.mode !== "missing" && !sameValue(filter)),
  );
  return [...kept, next];
}

export function matchesSkillMetadata(skill: Skill, filters: readonly SkillMetadataFilter[]): boolean {
  if (!filters.length) return true;
  const metadata = metadataOf(skill);
  // Includes are alternatives within a field. Every included field must have a match.
  const included = new Map<string, boolean>();
  for (const { key, mode, value } of filters) {
    const present = Object.hasOwn(metadata, key);
    if (value === undefined) {
      if (present !== (mode === "has")) return false;
      continue;
    }
    const expected = value.toLowerCase();
    const match = present && valuesOf(metadata[key]).some((item) => item.toLowerCase() === expected);
    if (mode === "exclude" && match) return false;
    if (mode === "include") included.set(key, match || included.get(key) === true);
  }
  return [...included.values()].every(Boolean);
}
