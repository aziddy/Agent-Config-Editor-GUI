import { FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { hookFields, hookTrigger } from "@/lib/hooks";
import type { HookEvent } from "@/lib/types";
import { useUiStore } from "@/state/uiStore";

interface Props {
  hook: HookEvent;
  onOpenFile: (path: string) => void;
}

function SourceFile({ file, onOpenFile }: { file: string; onOpenFile: Props["onOpenFile"] }) {
  return (
    <button
      type="button"
      className="flex max-w-full items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
      onClick={() => onOpenFile(file)}
    >
      <FileCode2 className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{file}</span>
      <span className="shrink-0 underline underline-offset-2">Open in Editor</span>
    </button>
  );
}

export function HookDetail({ hook, onOpenFile }: Props) {
  const explain = useUiStore((s) => s.explainHookFields);
  const setExplain = useUiStore((s) => s.setExplainHookFields);
  const showUnused = useUiStore((s) => s.showUnusedHookFields);
  const setShowUnused = useUiStore((s) => s.setShowUnusedHookFields);
  const file = hook.entries[0]?.origin.file;
  const sharedFile = file && hook.entries.every((entry) => entry.origin.file === file);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">{hookTrigger(hook.event)}</p>
        {hook.entries.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <label className="flex items-center gap-2">
              Explain fields
              <Switch aria-label="Explain fields" checked={explain} onCheckedChange={setExplain} />
            </label>
            <label className="flex items-center gap-2">
              Show unused fields
              <Switch aria-label="Show unused fields" checked={showUnused} onCheckedChange={setShowUnused} />
            </label>
          </div>
        )}
      </div>
      {sharedFile && <SourceFile file={file} onOpenFile={onOpenFile} />}
      {hook.entries.length === 0 && (
        <p className="text-sm text-muted-foreground">No hooks are configured for this event.</p>
      )}
      {explain && hook.entries.some((entry) => entry.trustEntryPresent !== null) && (
        <p className="text-xs text-muted-foreground">
          Codex records trust in <code>config.toml</code>. Use <code>/hooks</code> to verify current
          approvals.
        </p>
      )}
      <ol className="space-y-3">
        {hook.entries.map((entry, i) => {
          const { file, locator } = entry.origin;
          return (
            <li
              key={`${file}:${locator.type === "jsonPointer" ? locator.pointer : i}`}
              className="overflow-hidden rounded-md border"
            >
              <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2">
                <h3 className="text-sm font-medium">Hook {i + 1}</h3>
                {entry.trustEntryPresent !== null && (
                  <Badge
                    variant="outline"
                    className="px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
                  >
                    {entry.trustEntryPresent ? "Trust entry found" : "No trust entry"}
                  </Badge>
                )}
                {!sharedFile && <SourceFile file={file} onOpenFile={onOpenFile} />}
              </div>
              <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] divide-y divide-border/60 text-xs">
                {hookFields(hook, entry, showUnused).map((field) => (
                  <div
                    key={field.key}
                    data-unused={field.unused}
                    className="col-span-full grid grid-cols-subgrid items-baseline gap-x-3 px-3 py-2 [overflow-wrap:anywhere] data-[unused=true]:bg-muted/20"
                  >
                    <dt className="font-mono text-muted-foreground">{field.key}</dt>
                    <dd className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                      <div className="min-w-[min(100%,8rem)]">
                        {field.value === null ? (
                          <span className="italic text-muted-foreground">Not set</span>
                        ) : (
                          <code className="whitespace-pre-wrap">{field.value}</code>
                        )}
                        {field.unused && field.value !== null && (
                          <span className="ml-2 text-[11px] text-muted-foreground">Default</span>
                        )}
                      </div>
                      {explain && (
                        <span className="min-w-0 flex-[1_1_15rem] text-muted-foreground">{field.help}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
