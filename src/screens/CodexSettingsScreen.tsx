import {
  Brain,
  ChevronRight,
  Clock,
  Cpu,
  FileCode2,
  FolderCog,
  Gauge,
  History,
  ListFilter,
  type LucideIcon,
  MessageSquareText,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PathActions } from "@/components/PathActions";
import { TopBar } from "@/components/TopBar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CodexSettingField } from "@/forms/CodexSettingField";
import {
  CODEX_DEFAULTS_VERSION,
  type CodexDefaults,
  codexDefaults,
  formatDefault,
} from "@/lib/codexDefaults";
import {
  AGENT_FIELDS,
  APPROVAL_FIELDS,
  CONTEXT_FIELDS,
  codexSettingChanges,
  type CodexSettingField as Field,
  featureFields,
  HISTORY_FIELDS,
  INSTRUCTIONS_FIELD,
  MEMORY_FIELDS,
  MODEL_FIELDS,
  PROJECT_FIELDS,
  RUNTIME_FIELDS,
  SANDBOX_FIELDS,
  SHELL_FIELDS,
  setSetting,
  settingError,
  settingsValid,
  settingValue,
  TERMINAL_FIELDS,
  WEB_FIELDS,
  WORKSPACE_FIELDS,
} from "@/lib/codexSettings";
import { resolveEditorNavigation } from "@/lib/editorSession";
import { describeError } from "@/lib/errors";
import { useRequestPlan } from "@/lib/mutations";
import { useCodexSettings, useSnapshot } from "@/lib/queries";
import { rpc } from "@/lib/rpc";
import type { CodexSettings, JsonMap, JsonValue, MemoryStore } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/state/uiStore";
import { useUnsavedChangesStore } from "@/state/unsavedChangesStore";
import { MemoryRunsButton } from "./detail/MemoryRuns";

interface Section {
  title: string;
  description: string;
  icon: LucideIcon;
  fields: Field[];
  wide?: boolean;
  memoryStore?: MemoryStore;
}

function SettingsCard({
  section,
  filtering,
  base,
  draft,
  defaults,
  disabled,
  onChange,
}: {
  section: Section;
  filtering: boolean;
  base: CodexSettings;
  draft: JsonMap;
  defaults: CodexDefaults;
  disabled: boolean;
  onChange: (path: string[], value: JsonValue) => void;
}) {
  const { title, description, icon: Icon, fields, wide } = section;
  const [open, setOpen] = useState(false);
  const advanced = fields.filter((f) => f.advanced);
  const overrides = advanced.filter((f) => hasOverride(f, base, draft)).length;
  const expanded = open || filtering || advanced.some((f) => settingError(f, settingValue(draft, f.path)));
  const renderField = (field: Field) => (
    <CodexSettingField
      key={JSON.stringify(field.path)}
      field={field}
      values={draft}
      defaults={defaults}
      disabled={disabled}
      custom={customValue(field, base)}
      resetPending={
        settingValue(base.values, field.path) !== undefined && settingValue(draft, field.path) === undefined
      }
      onChange={onChange}
    />
  );
  return (
    <Card className={cn("min-w-0", wide && "col-span-full")}>
      <CardHeader className="border-b bg-muted/20 pb-3">
        <CardTitle className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> {title}
        </CardTitle>
        <p className="text-xs text-muted-foreground">{description}</p>
      </CardHeader>
      <CardContent
        className={cn(
          "grid grid-cols-1 items-start gap-x-6 gap-y-4 pt-4",
          wide && fields.length > 1 && "xl:grid-cols-2",
        )}
      >
        {fields.filter((f) => !f.advanced).map(renderField)}
        {section.memoryStore && (
          <div>
            <MemoryRunsButton preferredStore={section.memoryStore} />
          </div>
        )}
        {advanced.length > 0 && !filtering && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`Advanced ${title}`}
            className="col-span-full flex items-center gap-1.5 border-t pt-3 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setOpen(!open)}
          >
            <ChevronRight
              aria-hidden="true"
              className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-90")}
            />
            Advanced
            <span className="font-normal">
              · {advanced.length} {advanced.length === 1 ? "setting" : "settings"}
              {overrides ? ` · ${overrides} overridden` : ""}
            </span>
          </button>
        )}
        {expanded && advanced.map(renderField)}
      </CardContent>
    </Card>
  );
}

function customValue(field: Field, base: CodexSettings) {
  return base.unsupportedPaths.some((path) => path.every((part, i) => field.path[i] === part));
}

// Include pending resets until Apply so clearing an input never removes the focused row.
function hasOverride(field: Field, base: CodexSettings, draft: JsonMap) {
  return (
    settingValue(draft, field.path) !== undefined ||
    settingValue(base.values, field.path) !== undefined ||
    customValue(field, base)
  );
}

function settingSections(base: CodexSettings, draft: JsonMap, defaults: CodexDefaults): Section[] {
  const legacyAgentLimit = settingValue(base.values, ["agents", "max_threads"]);
  const agentFields = AGENT_FIELDS.map((field) =>
    field.path[1] === "max_concurrent_threads_per_session" && legacyAgentLimit !== undefined
      ? {
          ...field,
          readOnly: true,
          note: `Legacy agents.max_threads is set to ${legacyAgentLimit}. Edit or remove it in Codex Config first.`,
        }
      : field,
  );
  const legacyFilters = ["exclude", "include_only"].some(
    (key) =>
      settingValue(base.values, ["shell_environment_policy", key]) !== undefined ||
      base.unsupportedPaths.some((path) => path[0] === "shell_environment_policy" && path[1] === key),
  );
  const shellFields = SHELL_FIELDS.map((field) =>
    field.kind === "filters" && legacyFilters
      ? {
          ...field,
          readOnly: true,
          note: "Legacy exclude/include_only arrays are configured. Edit or remove them in Codex Config before adding filters.",
        }
      : field,
  );
  const providers = [
    ...new Set([
      "openai",
      "ollama",
      "lmstudio",
      "amazon-bedrock",
      "amazon-bedrock-runtime",
      "gcp",
      ...base.providerNames,
    ]),
  ];
  const modelFields = MODEL_FIELDS.map((field) =>
    field.path[0] === "model_provider" ? { ...field, options: providers } : field,
  );
  const profileField: Field = {
    path: ["default_permissions"],
    label: "Permissions profile",
    fallback: "Project trust",
    kind: "choice",
    options: [...new Set([":read-only", ":workspace", ":danger-full-access", ...base.permissionProfiles])],
    help: "Choose which files and networks commands can access.",
    details:
      "Use `:read-only` to inspect files, `:workspace` to allow project edits, or `:danger-full-access` to remove sandbox restrictions. Other names refer to rules in the `[permissions]` table.\n\nThis file uses named profiles. The editor leaves legacy sandbox settings in TOML.",
  };

  const context = CONTEXT_FIELDS.map((field) =>
    field.path[0] === "model_context_window" && defaults.maxWindow
      ? { ...field, note: `Bundled model maximum · ${formatDefault(defaults.maxWindow)} tokens.` }
      : field,
  );
  const workspace = WORKSPACE_FIELDS.map((field) =>
    draft.sandbox_mode === "workspace-write"
      ? field
      : { ...field, advanced: true, note: "Applies only in workspace-write mode." },
  );
  const permissions = base.namedPermissions ? [profileField] : [...SANDBOX_FIELDS, ...workspace];
  // History belongs to the saved store even while the user edits the draft.
  const memoryStore =
    settingValue(base.values, ["memories", "version"]) ?? codexDefaults(base.values, base).memoryVersion;
  return [
    {
      title: "Model & reasoning",
      description: "Choose the model and how it responds.",
      icon: Cpu,
      fields: modelFields,
    },
    {
      title: "Agents",
      description: "Set defaults for spawned agents and limit concurrent threads.",
      icon: Users,
      fields: agentFields,
    },
    {
      title: "Context & compaction",
      description: "Control context budgets, history compaction and review models.",
      icon: Gauge,
      fields: context,
    },
    {
      title: "Permissions & web",
      description: "Control approvals, sandbox access and web search.",
      icon: ShieldCheck,
      fields: [...APPROVAL_FIELDS, ...permissions, ...WEB_FIELDS],
    },
    {
      title: "Instructions",
      description: "Additional guidance for Codex sessions.",
      icon: MessageSquareText,
      fields: [INSTRUCTIONS_FIELD],
      wide: true,
    },
    {
      title: "Project instructions",
      description: "Configure instruction discovery and the skills catalog.",
      icon: FolderCog,
      fields: PROJECT_FIELDS,
    },
    {
      title: "Shell environment",
      description: "Choose how commands inherit and filter environment variables.",
      icon: Terminal,
      fields: shellFields,
    },
    {
      title: "History & privacy",
      description: "Configure command history, analytics and feedback.",
      icon: History,
      fields: HISTORY_FIELDS,
    },
    {
      title: "Startup & timeouts",
      description: "Control updates, MCP startup and idle sessions.",
      icon: Clock,
      fields: RUNTIME_FIELDS,
    },
    {
      title: "Features",
      description:
        "Availability depends on the client, model and account. Edit structured feature tables in Codex Config.",
      icon: Sparkles,
      fields: featureFields(base.values, draft, base.unsupportedPaths),
      wide: true,
    },
    {
      title: "Memories",
      description: "These settings apply when the memory feature is enabled.",
      icon: Brain,
      fields: MEMORY_FIELDS,
      memoryStore: memoryStore === "v2" ? "v2" : "v1",
    },
    {
      title: "Terminal & notifications",
      description: "Customize the CLI and external notifications.",
      icon: Terminal,
      fields: TERMINAL_FIELDS,
    },
  ];
}

export function CodexSettingsScreen() {
  const homes = useSnapshot().data?.homes;
  const path = homes ? `${homes.codexHome.replace(/\/+$/, "")}/config.toml` : null;
  return path ? (
    <SettingsEditor key={path} path={path} readOnly={homes?.readOnly ?? true} />
  ) : (
    <div className="flex h-full flex-col">
      <TopBar />
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Loading Codex settings…
      </p>
    </div>
  );
}

function SettingsEditor({ path, readOnly }: { path: string; readOnly: boolean }) {
  const file = useCodexSettings(path);
  const [session, setSession] = useState<{ base: CodexSettings | null; draft: JsonMap }>({
    base: null,
    draft: {},
  });
  const { base, draft } = session;
  const [saving, setSaving] = useState(false);
  const requestPlan = useRequestPlan();
  const confirm = useUnsavedChangesStore((s) => s.confirm);
  const setNavigationGuard = useUiStore((s) => s.setNavigationGuard);
  const setNav = useUiStore((s) => s.setNav);
  const externalChange = useUiStore((s) => s.externallyChanged[path]);
  const clearExternalChange = useUiStore((s) => s.clearExternallyChanged);
  const baseHash = base?.hash;

  useEffect(() => {
    if (!file.data) return;
    const loaded = file.data;
    if (baseHash && loaded.hash !== baseHash) return;
    setSession((current) => {
      if (!current.base) return { base: loaded, draft: loaded.values };
      if (current.base.hash === loaded.hash && current.base !== loaded) return { ...current, base: loaded };
      // Keep the draft anchored to its loaded version until an explicit reload.
      return current;
    });
  }, [file.data, baseHash]);

  const changes = useMemo(() => (base ? codexSettingChanges(base.values, draft) : []), [base, draft]);
  const valid = settingsValid(base?.values ?? {}, draft);
  const dirty = changes.length > 0 || !valid;
  const diskChanged = !!base && !!file.data && base.hash !== file.data.hash;
  const conflict = dirty && diskChanged;
  const discard = useCallback(() => {
    setSession((current) => {
      const loaded = file.error ? current.base : (file.data ?? current.base);
      return loaded ? { base: loaded, draft: loaded.values } : current;
    });
    clearExternalChange(path);
  }, [file.data, file.error, clearExternalChange, path]);

  const save = useCallback(async () => {
    if (!base || readOnly || saving || conflict || file.error || !valid || !dirty) return false;
    setSaving(true);
    try {
      const applied = await requestPlan(() =>
        rpc("preview_save_codex_settings", { changes, baseHash: base.hash }),
      );
      if (!applied?.newHash) return false;
      setSession({ base: { ...base, hash: applied.newHash, values: draft }, draft });
      clearExternalChange(path);
      return true;
    } finally {
      setSaving(false);
    }
  }, [
    base,
    readOnly,
    saving,
    conflict,
    file.error,
    valid,
    dirty,
    requestPlan,
    changes,
    draft,
    clearExternalChange,
    path,
  ]);

  useEffect(() => {
    setNavigationGuard(async () => {
      if (saving) return false;
      if (!dirty) return true;
      return resolveEditorNavigation(await confirm(path), save, discard);
    });
    return () => setNavigationGuard(null);
  }, [setNavigationGuard, saving, dirty, confirm, path, save, discard]);

  const reload = async () => {
    const result = await file.refetch();
    if (result.data && !result.error) {
      setSession({ base: result.data, draft: result.data.values });
      clearExternalChange(path);
    }
  };
  const change = (settingPath: string[], value: JsonValue) =>
    setSession((current) => ({ ...current, draft: setSetting(current.draft, settingPath, value) }));
  const [query, setQuery] = useState("");
  const [onlyOverrides, setOnlyOverrides] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const defaults = codexDefaults(draft, base ?? undefined);
  const sections = base ? settingSections(base, draft, defaults) : [];
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filtering = onlyOverrides || terms.length > 0;
  const all = sections.flatMap((section) => section.fields);
  const overrides = new Set(all.filter((field) => base && hasOverride(field, base, draft)));
  const visible = sections
    .map((section) => ({
      ...section,
      fields: section.fields.filter((field) => {
        if (onlyOverrides && !overrides.has(field)) return false;
        const keywords = [
          section.title,
          field.label,
          field.path.join("."),
          field.help,
          field.details,
          field.note,
        ]
          .join(" ")
          .toLowerCase();
        return terms.every((term) => keywords.includes(term));
      }),
    }))
    .filter((section) => section.fields.length);
  const results = visible.reduce((total, s) => total + s.fields.length, 0);
  const filter = (text: string, overridesOnly: boolean) => {
    setQuery(text);
    setOnlyOverrides(overridesOnly);
    if (scroll.current) scroll.current.scrollTop = 0;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => void setNav("codexConfig")}
            >
              <FileCode2 className="h-3.5 w-3.5" /> Open TOML
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={!dirty || saving}
              onClick={discard}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Discard
            </Button>
            <Button
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={readOnly || !base || !dirty || saving || conflict || !!file.error || !valid}
              onClick={() => void save()}
            >
              <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save…"}
            </Button>
          </>
        }
      />
      {base && (
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
          <div className="relative min-w-0 max-w-md flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Search Codex settings"
              placeholder="Search settings, help or TOML keys…"
              value={query}
              onChange={(e) => filter(e.target.value, onlyOverrides)}
              onKeyDown={(e) => {
                if (e.key === "Escape") filter("", onlyOverrides);
              }}
              className="h-8 pl-8 pr-8 text-sm"
            />
            {query && (
              <Button
                size="icon"
                variant="ghost"
                className="absolute right-0 top-0 h-8 w-8"
                aria-label="Clear search"
                onClick={() => filter("", onlyOverrides)}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <Button
            variant={onlyOverrides ? "secondary" : "outline"}
            size="sm"
            aria-label="Overrides only"
            aria-pressed={onlyOverrides}
            className="h-8 gap-1.5 text-xs"
            onClick={() => filter(query, !onlyOverrides)}
          >
            <ListFilter className="h-3.5 w-3.5" /> Overrides only
            <span className="tabular-nums text-muted-foreground">{overrides.size}</span>
          </Button>
          <span role="status" className="text-xs text-muted-foreground tabular-nums">
            {filtering && `${results} of ${all.length}`}
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            CLI defaults · {CODEX_DEFAULTS_VERSION}
          </span>
        </div>
      )}
      <div ref={scroll} className="relative min-h-0 flex-1 space-y-4 overflow-auto p-4">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-xs text-muted-foreground">
              Defaults follow the bundled CLI catalog. Providers, profiles and workspace policies can change
              them. Reset removes the override.
            </p>
            <p className="truncate font-mono text-xs text-muted-foreground" title={path}>
              {path}
            </p>
          </div>
          <PathActions path={path} size="icon" />
        </div>
        {readOnly && (
          <p className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            Read-only mode is enabled. Settings cannot be changed.
          </p>
        )}
        {file.error && (
          <div role="alert" className="rounded border border-destructive/40 p-3 text-sm text-destructive">
            <p>
              {describeError(file.error)}
              {base && " Your form draft has been kept."}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={file.isFetching}
              onClick={() => void reload()}
            >
              Retry
            </Button>
          </div>
        )}
        {(diskChanged || externalChange !== undefined) && (
          <div className="flex items-center justify-between gap-3 rounded border border-destructive/40 bg-destructive/10 p-2 text-xs">
            <p>
              {conflict
                ? "This file changed on disk while you were editing. Saving is blocked until you reload."
                : "This file changed on disk. Reload to see the latest settings."}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={saving || file.isFetching}
              onClick={() => void reload()}
            >
              Reload
            </Button>
          </div>
        )}
        {base ? (
          <>
            {base.unsupportedPaths.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Custom TOML values and advanced settings remain available in Codex Config.
              </p>
            )}
            {!valid && filtering && (
              <p className="text-xs text-destructive">
                Fix invalid settings before saving.{" "}
                <button type="button" className="underline" onClick={() => filter("", false)}>
                  Show all settings
                </button>
              </p>
            )}
            {results === 0 ? (
              <div className="flex flex-col items-center gap-2 py-16">
                <p className="text-sm font-medium">
                  {terms.length ? "No matching settings" : "No overrides in this config"}
                </p>
                <Button size="sm" variant="outline" onClick={() => filter("", false)}>
                  Clear filters
                </Button>
              </div>
            ) : (
              <fieldset
                aria-label="Codex settings"
                className={cn(
                  "grid min-w-0 grid-cols-1 items-start gap-4",
                  visible.length > 1 && "xl:grid-cols-2",
                )}
              >
                {visible.map((section) => (
                  <SettingsCard
                    key={section.title}
                    section={section}
                    filtering={filtering}
                    base={base}
                    draft={draft}
                    defaults={defaults}
                    disabled={readOnly || saving}
                    onChange={change}
                  />
                ))}
              </fieldset>
            )}
            <p className="text-[11px] text-muted-foreground">
              mode {base.mode.toString(8)}
              {dirty ? " · unsaved changes" : ""} · Reset a field to remove its explicit override. Backups are
              available in Codex Config.
            </p>
          </>
        ) : !file.error ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading Codex settings…
          </p>
        ) : null}
      </div>
    </div>
  );
}
