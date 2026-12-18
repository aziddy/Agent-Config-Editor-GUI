import {
  autoUpdate,
  FloatingFocusManager,
  FloatingPortal,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { CircleQuestionMark, X } from "lucide-react";
import { memo, useId, useState } from "react";
import { MarkdownContent } from "@/components/MarkdownContent";
import { Button } from "@/components/ui/button";
import { formatDefault } from "@/lib/codexDefaults";
import type { CodexSettingField } from "@/lib/codexSettings";

export const CodexSettingHelp = memo(function CodexSettingHelp({
  field,
  defaultLabel,
}: {
  field: CodexSettingField;
  defaultLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "bottom-start",
    middleware: [
      offset(5),
      flip({ padding: 12, fallbackPlacements: ["top-start", "right", "left"] }),
      shift({ padding: 12, crossAxis: true }),
    ],
    whileElementsMounted: autoUpdate,
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context),
    useDismiss(context, { ancestorScroll: true }),
    useRole(context, { role: "dialog" }),
  ]);
  return (
    <>
      <button
        ref={refs.setReference}
        type="button"
        aria-label={`Explain ${field.label}`}
        className="group flex min-h-8 min-w-0 items-start justify-between gap-1.5 rounded py-2 text-left text-xs font-medium hover:text-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-emerald-700 dark:hover:text-codex dark:aria-expanded:text-codex"
        {...getReferenceProps()}
      >
        <span className="[overflow-wrap:anywhere]">{field.label}</span>
        <CircleQuestionMark
          aria-hidden="true"
          className="mt-px h-3.5 w-3.5 shrink-0 text-muted-foreground group-hover:text-inherit group-aria-expanded:text-inherit"
        />
      </button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={refs.floating}>
            <div
              ref={refs.setFloating}
              style={floatingStyles}
              className="z-50 max-h-[calc(100vh-1.5rem)] w-96 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-lg border border-foreground/15 bg-card p-4 text-card-foreground shadow-xl outline-none [overflow-wrap:anywhere] dark:bg-zinc-900 dark:shadow-black/60"
              {...getFloatingProps({
                "aria-labelledby": `${id}-title`,
                "aria-describedby": `${id}-details`,
              })}
            >
              <div className="mb-3 flex items-start justify-between gap-2">
                <div>
                  <h4 id={`${id}-title`} className="text-sm font-semibold">
                    {field.label}
                  </h4>
                  <code className="text-xs text-muted-foreground">
                    {field.path.map((key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key))).join(".")}
                  </code>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="-mr-1.5 -mt-1.5 h-7 w-7 shrink-0"
                  aria-label="Close explanation"
                  onClick={() => setOpen(false)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div id={`${id}-details`}>
                <MarkdownContent text={field.details} />
                {field.note && <p className="mt-2 text-xs text-muted-foreground">{field.note}</p>}
              </div>
              <div className="mt-3 flex flex-wrap justify-between gap-1 border-t pt-3 text-xs text-muted-foreground">
                <span>{defaultLabel}</span>
                {field.min !== undefined && (
                  <span>
                    {field.max === undefined
                      ? `Minimum · ${formatDefault(field.min)}`
                      : `Range · ${formatDefault(field.min)}–${formatDefault(field.max)}`}
                  </span>
                )}
              </div>
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
});
