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
import { Check, ChevronDown, Search } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchFolders } from "@/lib/loadMap";
import type { LoadStartDir } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  label: string;
  title: string;
  options: LoadStartDir[];
  value: string | null;
  onChange: (path: string) => void;
  placeholder: string;
  className: string;
  footer?: string;
}

/** The selected path drives the map. Searching and highlighting stay local to the menu. */
export function SearchableSelect({
  label,
  title,
  options,
  value,
  onChange,
  placeholder,
  className,
  footer,
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const open = search !== null;
  const searchLabel = `Search ${title.toLowerCase()}`;
  const selected = options.find((option) => option.path === value);
  const matches = useMemo(() => (search === null ? [] : searchFolders(options, search)), [options, search]);
  const index = Math.max(
    0,
    matches.findIndex((option) => option.path === highlight),
  );
  const active = matches[index];

  const { refs, floatingStyles, context, isPositioned } = useFloating({
    open,
    onOpenChange: (next) => {
      setSearch(next ? "" : null);
      setHighlight(value);
    },
    placement: "bottom-start",
    middleware: [offset(5), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true })],
    whileElementsMounted: autoUpdate,
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context),
    useDismiss(context),
    useRole(context, { role: "dialog" }),
  ]);

  useLayoutEffect(() => {
    if (isPositioned) list.current?.children[index]?.scrollIntoView?.({ block: "nearest" });
  }, [index, isPositioned]);

  const choose = (path: string) => {
    setSearch(null);
    if (path !== value) onChange(path);
  };

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !active) return;
    if (event.key === "Enter") {
      event.preventDefault();
      choose(active.path);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = index + (event.key === "ArrowDown" ? 1 : -1);
      setHighlight(matches[next]?.path ?? active.path);
    }
  };

  return (
    <>
      <Button
        ref={refs.setReference}
        type="button"
        variant="outline"
        size="sm"
        className={cn("min-w-0 justify-between px-2 text-xs font-normal text-foreground", className)}
        aria-label={label}
        aria-describedby={`${id}-value`}
        title={value ?? placeholder}
        disabled={options.length === 0}
        {...getReferenceProps({
          onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              context.onOpenChange(true, event.nativeEvent);
            }
          },
        })}
      >
        <span id={`${id}-value`} className="truncate">
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </Button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={input}>
            <div
              ref={refs.setFloating}
              style={floatingStyles}
              className="z-50 flex max-h-[min(26rem,65vh)] w-[21rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-foreground/15 bg-card text-xs text-card-foreground shadow-xl outline-none dark:bg-zinc-900 dark:shadow-black/60"
              {...getFloatingProps({ "aria-labelledby": `${id}-title` })}
            >
              <div className="shrink-0 space-y-2 border-b p-2">
                <div id={`${id}-title`} className="px-1 font-semibold">
                  {title}
                </div>
                <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    ref={input}
                    role="combobox"
                    aria-label={searchLabel}
                    aria-expanded="true"
                    aria-autocomplete="list"
                    aria-controls={`${id}-list`}
                    aria-activedescendant={active ? `${id}-option-${index}` : undefined}
                    autoComplete="off"
                    className="h-8 pl-7 text-xs focus-visible:border-blue-500 focus-visible:ring-blue-500 sm:text-[13px]"
                    placeholder={`${searchLabel}…`}
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setHighlight(null);
                      if (list.current) list.current.scrollTop = 0;
                    }}
                    onKeyDown={navigate}
                  />
                </div>
              </div>
              <div
                ref={list}
                id={`${id}-list`}
                role="listbox"
                aria-labelledby={`${id}-title`}
                className="min-h-0 overflow-y-auto overscroll-contain p-1"
              >
                {matches.map(({ path, label, parent }, i) => (
                  <button
                    key={path}
                    id={`${id}-option-${i}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={path === value}
                    title={path}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left",
                      index === i && "bg-blue-600 text-white",
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setHighlight(path)}
                    onClick={() => choose(path)}
                  >
                    <span aria-hidden="true" className="w-3.5 shrink-0">
                      {path === value && <Check className="h-3.5 w-3.5" />}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {label}
                      {parent && (
                        <span
                          dir="rtl"
                          className={cn(
                            "block truncate text-[11px]",
                            index === i ? "text-blue-100" : "text-muted-foreground",
                          )}
                        >
                          {/* Clip the beginning of long paths, keeping the closest parent visible. */}
                          <bdi dir="ltr">{parent}</bdi>
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {!active && (
                <p role="status" className="px-3 pb-3 pt-1 text-muted-foreground">
                  No matching {title.toLowerCase()}.
                </p>
              )}
              {footer && <p className="shrink-0 border-t px-3 py-2 text-muted-foreground">{footer}</p>}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
