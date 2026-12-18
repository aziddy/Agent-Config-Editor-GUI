import { ChevronsUpDown, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useId } from "react";
import { ListEditor } from "@/components/ListEditor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { type CodexDefaults, formatDefault } from "@/lib/codexDefaults";
import {
  environmentFilters,
  type CodexSettingField as Field,
  settingError,
  settingValue,
} from "@/lib/codexSettings";
import type { JsonMap, JsonValue } from "@/lib/types";
import { cn } from "@/lib/utils";

export function CodexSettingField({
  field,
  values,
  defaults,
  disabled,
  custom,
  resetPending,
  onChange,
}: {
  field: Field;
  values: JsonMap;
  defaults: CodexDefaults;
  disabled: boolean;
  custom: boolean;
  resetPending: boolean;
  onChange: (path: string[], value: JsonValue) => void;
}) {
  const id = useId();
  const value = settingValue(values, field.path);
  const set = (next: JsonValue) => onChange(field.path, next);
  const text = typeof value === "string" ? value : "";
  const options = typeof field.options === "function" ? field.options(defaults) : (field.options ?? []);
  const fallback = formatDefault(
    typeof field.fallback === "function" ? field.fallback(defaults) : field.fallback,
  );
  const defaultLabel = `Default · ${fallback}`;
  const key = field.path.join(".");
  const isList = field.kind === "list" || field.kind === "filters";
  // Keep long provider IDs and conditional defaults readable in narrow cards.
  const inlineDefault = value === undefined && !isList && (field.kind !== "text" || fallback.length <= 20);
  const selectStyle = cn("h-8 w-full text-sm", inlineDefault && "text-muted-foreground");
  const error = settingError(field, value);
  const control = {
    "aria-label": field.label,
    "aria-describedby": error ? `${id}-hint ${id}-error` : `${id}-hint`,
  };
  const choices = (
    <>
      <option value="">{defaultLabel}</option>
      {text && !options.includes(text) && <option value={text}>{text} (current)</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </>
  );
  const filters = environmentFilters(value);
  const updateFilter = (index: number, patch: { pattern?: string; policy?: string }) =>
    set(filters.map((row, i) => ({ ...row, ...(i === index ? patch : {}) })));
  const list = (
    <fieldset
      aria-label={field.label.endsWith(" items") ? field.label : `${field.label} items`}
      aria-describedby={control["aria-describedby"]}
    >
      {Array.isArray(value) && !value.length && <p className="mb-1 text-xs">Empty list</p>}
      <ListEditor
        items={Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []}
        onChange={set}
        placeholder="Add an item"
        ariaLabel={field.label}
      />
    </fieldset>
  );
  const reset = (
    <Button
      size="icon"
      variant="ghost"
      className="h-8 w-8 shrink-0"
      title={`Remove this override · ${defaultLabel}`}
      aria-label={`Reset ${field.label} to default`}
      disabled={value === undefined || custom || field.readOnly}
      onClick={() => set(null)}
    >
      <RotateCcw className="h-3.5 w-3.5" />
    </Button>
  );
  return (
    <div className="grid min-w-0 grid-cols-[clamp(8.5rem,32%,12rem)_minmax(0,1fr)] items-start gap-3">
      <div className="pt-2 text-xs font-medium [overflow-wrap:anywhere]" title={key}>
        {field.label}
      </div>
      {custom ? (
        <div className="py-1.5 text-xs text-muted-foreground">
          <p>Custom TOML value. Edit it in Codex Config.</p>
          <p className="mt-1 text-[11px]">{defaultLabel}</p>
        </div>
      ) : (
        <fieldset disabled={disabled || field.readOnly} className="min-w-0 space-y-1" title={key}>
          <div className="flex items-start gap-1">
            <div className="min-w-0 flex-1">
              {field.kind === "boolean" ? (
                <Select
                  className={selectStyle}
                  {...control}
                  value={value === undefined ? "" : String(value)}
                  onChange={(event) => set(event.target.value === "" ? null : event.target.value === "true")}
                >
                  <option value="">{defaultLabel}</option>
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </Select>
              ) : field.kind === "choice" ? (
                <Select
                  className={selectStyle}
                  {...control}
                  value={text}
                  onChange={(event) => set(event.target.value || null)}
                >
                  {choices}
                </Select>
              ) : field.kind === "textarea" ? (
                <Textarea
                  {...control}
                  rows={field.path[0] === "compact_prompt" ? 4 : 8}
                  value={text}
                  onChange={(event) => set(event.target.value || null)}
                  className="min-h-24 font-mono text-xs placeholder:font-sans"
                  placeholder={defaultLabel}
                />
              ) : field.kind === "integer" ? (
                <Input
                  {...control}
                  aria-invalid={!!error}
                  inputMode="numeric"
                  className="h-8 font-mono text-sm placeholder:font-sans"
                  placeholder={defaultLabel}
                  value={typeof value === "number" || typeof value === "string" ? value : ""}
                  onChange={(event) => {
                    const raw = event.target.value;
                    set(
                      raw === ""
                        ? null
                        : /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))
                          ? Number(raw)
                          : raw,
                    );
                  }}
                />
              ) : field.kind === "filters" ? (
                <fieldset {...control} className="space-y-1">
                  {value !== undefined && !filters.length && <p className="text-xs">Empty filter table</p>}
                  {filters.map((row, index) => (
                    <div key={index} className="flex items-center gap-1">
                      <Input
                        aria-label={`Environment pattern ${index + 1}`}
                        className="h-8 min-w-0 flex-1 font-mono text-xs"
                        placeholder="e.g. PATH or *_TOKEN"
                        value={row.pattern}
                        onChange={(event) => updateFilter(index, { pattern: event.target.value })}
                      />
                      <Select
                        aria-label={`Environment policy ${index + 1}`}
                        className="h-8 w-24 text-xs"
                        value={row.policy}
                        onChange={(event) => updateFilter(index, { policy: event.target.value })}
                      >
                        <option value="include">include</option>
                        <option value="exclude">exclude</option>
                      </Select>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Remove environment filter ${index + 1}`}
                        onClick={() =>
                          set(filters.filter((_, i) => i !== index).map((entry) => ({ ...entry })))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 text-xs"
                    onClick={() =>
                      set([...filters.map((row) => ({ ...row })), { pattern: "", policy: "include" }])
                    }
                  >
                    <Plus className="h-3 w-3" /> Add filter
                  </Button>
                </fieldset>
              ) : field.kind === "notifications" ? (
                <div className="space-y-2">
                  <Select
                    className={selectStyle}
                    {...control}
                    value={value === undefined ? "" : Array.isArray(value) ? "events" : String(value)}
                    onChange={(event) =>
                      set(
                        event.target.value === ""
                          ? null
                          : event.target.value === "events"
                            ? []
                            : event.target.value === "true",
                      )
                    }
                  >
                    <option value="">{defaultLabel}</option>
                    <option value="true">Enabled for all events</option>
                    <option value="false">Disabled</option>
                    <option value="events">Selected events</option>
                  </Select>
                  {Array.isArray(value) && list}
                </div>
              ) : field.kind === "list" ? (
                list
              ) : (
                <div className="relative">
                  <Input
                    {...control}
                    className={cn(
                      "h-8 font-mono text-sm placeholder:font-sans",
                      options.length > 0 && "pr-8 [&::-webkit-calendar-picker-indicator]:hidden",
                    )}
                    list={options.length ? id : undefined}
                    placeholder={inlineDefault ? defaultLabel : undefined}
                    value={text}
                    onChange={(event) => set(event.target.value || null)}
                  />
                  {options.length > 0 && (
                    <>
                      <datalist id={id}>
                        {options.map((option) => (
                          <option key={option} value={option} />
                        ))}
                      </datalist>
                      {/* A datalist filters by the current text. The picker also
                          offers the full list without clearing a custom ID. */}
                      <div className="absolute inset-y-px right-px flex w-7 items-center justify-center rounded-r-md text-muted-foreground hover:bg-accent focus-within:ring-1 focus-within:ring-ring">
                        <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                        <select
                          aria-label={`Choose ${field.label}`}
                          className="absolute inset-0 h-full w-full min-w-0 cursor-pointer appearance-none opacity-0"
                          value={text}
                          onChange={(event) => set(event.target.value || null)}
                        >
                          {choices}
                        </select>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            {reset}
          </div>
          <div
            id={`${id}-hint`}
            className={cn(
              "pr-9 text-[11px] leading-snug text-muted-foreground [overflow-wrap:anywhere]",
              inlineDefault && !field.help && !resetPending && "sr-only",
            )}
          >
            <span className={inlineDefault ? "sr-only" : "block text-xs text-foreground/75"}>
              {defaultLabel}
            </span>
            {resetPending && (
              <span className="block font-medium text-foreground">Override will be removed on save.</span>
            )}
            {field.help && <span className="block">{field.help}</span>}
          </div>
          {error && (
            <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </fieldset>
      )}
    </div>
  );
}
