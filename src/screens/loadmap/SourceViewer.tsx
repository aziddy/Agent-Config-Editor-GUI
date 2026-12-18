import { codeFolding, foldEffect, unfoldAll } from "@codemirror/language";
import { Decoration, EditorView, type Extension, RangeSetBuilder } from "@uiw/react-codemirror";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { CodeEditor } from "@/components/CodeEditor";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { describeError } from "@/lib/errors";
import { useFileText } from "@/lib/queries";
import { type LineRange, linesOutside, tomlKeyLines } from "@/lib/sourceRange";
import { cn } from "@/lib/utils";

/** Hidden lines show as a button that unfolds them. */
const folding = codeFolding({
  preparePlaceholder: (state, range) => ({
    from: state.doc.lineAt(range.from).number,
    to: state.doc.lineAt(range.to).number,
  }),
  placeholderDOM: (_view, onclick, prepared: LineRange) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-load-fold";
    button.textContent =
      prepared.from === prepared.to
        ? `Show line ${prepared.from}`
        : `Show lines ${prepared.from}–${prepared.to}`;
    button.addEventListener("click", onclick);
    return button;
  },
});

function tint(range: LineRange, tone: "sent" | "dropped"): Extension {
  return EditorView.decorations.compute([], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    const line = Decoration.line({ class: `cm-load-focus cm-load-focus-${tone}` });
    const last = Math.min(range.to, state.doc.lines);
    for (let n = range.from; n <= last; n++) {
      const at = state.doc.line(n).from;
      builder.add(at, at, line);
    }
    return builder.finish();
  });
}

function foldAround(view: EditorView, range: LineRange) {
  const doc = view.state.doc;
  const effects = linesOutside(doc.lines, range)
    .map((run) => ({ from: doc.line(run.from).from, to: doc.line(run.to).to }))
    // Blank lines aren't worth a button, and folding an empty line throws.
    .filter((run) => doc.sliceString(run.from, run.to).trim() !== "")
    .map((run) => foldEffect.of(run));
  if (effects.length > 0) view.dispatch({ effects });
}

function ToolbarToggle({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "rounded px-1.5 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        pressed ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * A whole file, read-only and highlighted. With `focusKey`, the lines of that top-level TOML key
 * are tinted and the rest folded until asked for. `fallback` shows when the file can't be read.
 */
export function SourceViewer({
  path,
  focusKey,
  tone,
  fallback,
}: {
  path: string;
  focusKey: string | null;
  tone: "sent" | "dropped";
  fallback: ReactNode;
}) {
  const file = useFileText(path);
  const [wrap, setWrap] = useState(true);
  const [whole, setWhole] = useState(false);
  const view = useRef<EditorView | null>(null);
  const text = file.data?.text ?? "";
  const language = file.data?.language ?? "text";
  const range = useMemo(
    () => (focusKey && language === "toml" ? tomlKeyLines(text, focusKey) : null),
    [focusKey, language, text],
  );
  const extensions = useMemo(() => (range ? [folding, tint(range, tone)] : []), [range, tone]);

  if (file.isError || (!file.data && !file.isLoading)) {
    return (
      <div className="flex flex-col gap-1">
        {file.isError && (
          <p className="text-xs text-muted-foreground">
            Couldn’t read the file, so this shows what the map found. {describeError(file.error)}
          </p>
        )}
        {fallback}
      </div>
    );
  }
  if (!file.data) return <p className="text-xs text-muted-foreground">Reading the file…</p>;

  const lines = text.split("\n").length;
  const toggleWhole = () => {
    const editor = view.current;
    if (editor && range) {
      if (whole) foldAround(editor, range);
      else unfoldAll(editor);
    }
    setWhole(!whole);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="rounded border px-1 font-mono uppercase">{language}</span>
        <span>
          {range
            ? `${focusKey} · ${range.from === range.to ? `line ${range.from}` : `lines ${range.from}–${range.to}`} of ${lines}`
            : `${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"}`}
        </span>
        {focusKey && !range && language === "toml" && <span>· {focusKey} not found at the top level</span>}
        <span className="ml-auto flex items-center gap-0.5">
          <ToolbarToggle pressed={wrap} onClick={() => setWrap(!wrap)}>
            Wrap
          </ToolbarToggle>
          {range && (
            <ToolbarToggle pressed={whole} onClick={toggleWhole}>
              Whole file
            </ToolbarToggle>
          )}
        </span>
      </div>
      <ErrorBoundary
        key={`${path}:${file.data.hash}:${range?.from ?? 0}-${range?.to ?? 0}`}
        fallback={(error) => (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-muted-foreground">
              Couldn’t show the file, so this shows what the map found. {describeError(error)}
            </p>
            {fallback}
          </div>
        )}
      >
        <CodeEditor
          value={text}
          language={file.data.language}
          readOnly
          wrap={wrap}
          minHeight="0px"
          maxHeight="min(70vh, 720px)"
          extensions={extensions}
          onCreateEditor={(editor) => {
            view.current = editor;
            if (range && !whole) foldAround(editor, range);
          }}
        />
      </ErrorBoundary>
    </div>
  );
}
