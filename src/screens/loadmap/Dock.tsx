import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DOCK_DEFAULT_WIDTH, DOCK_FOLDED_WIDTH, DOCK_MIN_WIDTH } from "@/lib/loadMap";
import { cn } from "@/lib/utils";

/** The divider between the flow and the dock. Drag, arrow keys, Home and End resize; double-click resets. */
function Rail({
  width,
  max,
  controls,
  onWidth,
  onDragging,
}: {
  width: number;
  max: number;
  controls: string;
  onWidth: (width: number) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 50 : 10;
    // The dock is on the right, so moving the divider left widens it.
    const next =
      event.key === "ArrowLeft"
        ? width + step
        : event.key === "ArrowRight"
          ? width - step
          : event.key === "Home"
            ? DOCK_MIN_WIDTH
            : event.key === "End"
              ? max
              : null;
    if (next === null) return;
    event.preventDefault();
    onWidth(next);
  };
  const stop = () => {
    drag.current = null;
    onDragging(false);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: this is an interactive pane divider, not a document rule
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize the Why panel"
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuemin={DOCK_MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`${Math.round(width)} pixels`}
      title="Drag to resize. Double-click to reset."
      className="w-2 shrink-0 cursor-col-resize touch-none self-stretch border-l bg-border/30 hover:bg-primary/20 focus-visible:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onKeyDown={resizeWithKeyboard}
      onDoubleClick={() => onWidth(DOCK_DEFAULT_WIDTH)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onDragging(true);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        onWidth(drag.current.width - (event.clientX - drag.current.x));
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        stop();
      }}
      onLostPointerCapture={stop}
    />
  );
}

/**
 * The Why panel beside the flow: resizable, foldable to a strip, and kept in view while the flow
 * scrolls. When there is no room beside the flow it sits below it instead.
 */
export function Dock({
  id,
  beside,
  folded,
  width,
  max,
  height,
  onWidth,
  onToggle,
  children,
}: {
  id: string;
  beside: boolean;
  folded: boolean;
  width: number;
  max: number;
  /** Height of the scrolling area, so the dock never runs past it. */
  height: number | undefined;
  onWidth: (width: number) => void;
  onToggle: () => void;
  children: (headerAction: ReactNode) => ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  if (!beside) {
    return (
      <div id={id} className="flex min-w-0 flex-col border-t">
        {children(null)}
      </div>
    );
  }
  return (
    <>
      {!folded && <Rail width={width} max={max} controls={id} onWidth={onWidth} onDragging={setDragging} />}
      <div
        id={id}
        className={cn(
          "sticky top-0 flex max-h-[calc(100vh-3.5rem)] shrink-0 flex-col self-start bg-background",
          folded && "border-l",
        )}
        style={{
          width: folded ? DOCK_FOLDED_WIDTH : width,
          ...(height ? { maxHeight: height } : {}),
          ...(folded && height ? { height } : {}),
        }}
      >
        {dragging && (
          <span className="pointer-events-none absolute left-2 top-2 z-20 rounded bg-foreground px-1.5 py-0.5 text-[11px] font-semibold text-background">
            {Math.round(width)} px
          </span>
        )}
        {folded ? (
          <div className="flex flex-col items-center gap-2 py-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Show the Why panel"
              aria-controls={id}
              aria-expanded={false}
              title="Show the Why panel"
              onClick={onToggle}
            >
              <PanelRightOpen className="h-4 w-4" />
            </Button>
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground [writing-mode:vertical-rl]">
              Why
            </span>
          </div>
        ) : (
          children(
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Fold the Why panel"
              aria-controls={id}
              aria-expanded
              title="Fold the Why panel"
              onClick={onToggle}
            >
              <PanelRightClose className="h-4 w-4" />
            </Button>,
          )
        )}
      </div>
    </>
  );
}
