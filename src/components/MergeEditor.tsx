import { markdown } from "@codemirror/lang-markdown";
import { getChunks, MergeView, unifiedMergeView } from "@codemirror/merge";
import { githubDark, githubLight } from "@uiw/codemirror-theme-github";
import {
  basicSetup,
  EditorState,
  EditorView,
  type Extension,
  GutterMarker,
  gutter,
  RangeSetBuilder,
} from "@uiw/react-codemirror";
import { useEffect, useRef } from "react";
import { useIsDark } from "@/components/CodeEditor";
import { addLinesChange } from "@/lib/compare";
import { cn } from "@/lib/utils";

export type CompareView = "split" | "unified" | "sent";

class AddMarker extends GutterMarker {
  constructor(readonly lines: number) {
    super();
  }
  override eq(other: AddMarker) {
    return other.lines === this.lines;
  }
  override toDOM() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-take";
    const label =
      this.lines === 1
        ? "Add this line to the sent value"
        : `Add these ${this.lines} lines to the sent value`;
    button.title = label;
    button.setAttribute("aria-label", label);
    // Gutters are hidden from assistive tech; the dialog offers the same action as a real button.
    button.tabIndex = -1;
    button.textContent = "→";
    return button;
  }
}

/**
 * Arrows beside the left editor's changed lines. Each adds those lines to the right editor after
 * its own lines there, so nothing already sent is replaced.
 */
function addGutter(merge: () => MergeView | null): Extension {
  return gutter({
    class: "cm-take-gutter",
    side: "after",
    markers: (view) => {
      const builder = new RangeSetBuilder<GutterMarker>();
      const other = merge()?.b.state.doc;
      if (!other) return builder.finish();
      for (const chunk of getChunks(view.state)?.chunks ?? []) {
        const change = addLinesChange(view.state.doc, other, chunk);
        const at = Math.min(chunk.fromA, view.state.doc.length);
        if (change) builder.add(at, at, new AddMarker(change.lines));
      }
      return builder.finish();
    },
    lineMarkerChange: (update) => getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks,
    domEventHandlers: {
      click: (view, line, event) => {
        const target = event.target instanceof Element ? event.target.closest(".cm-take") : null;
        const right = merge()?.b;
        if (!target || !right) return false;
        const chunk = getChunks(view.state)?.chunks.find(
          (c) => Math.min(c.fromA, view.state.doc.length) === line.from,
        );
        const change = chunk && addLinesChange(view.state.doc, right.state.doc, chunk);
        if (!change) return false;
        right.dispatch({
          changes: { from: change.from, insert: change.insert },
          userEvent: "input.take",
        });
        return true;
      },
    },
  });
}

/**
 * Two texts compared: side by side, as one diff, or the right one alone. The right text is the one
 * that can be edited; `value` is read when the editors are built and on every change while
 * `editable` is off. To load a new `value` while editing, remount with a new `key`.
 */
export function MergeEditor({
  left,
  value,
  view,
  editable,
  wrap,
  onChange,
  className,
}: {
  left: string;
  value: string;
  view: CompareView;
  editable: boolean;
  wrap: boolean;
  onChange: (value: string) => void;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dark = useIsDark();
  const latest = useRef(value);
  latest.current = value;
  const changed = useRef(onChange);
  changed.current = onChange;
  // While editing, the editor owns the text; rebuilding on each keystroke would lose the cursor.
  const shown = editable ? null : value;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const shared: Extension[] = [
      basicSetup({ foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false }),
      markdown(),
      dark ? githubDark : githubLight,
      ...(wrap ? [EditorView.lineWrapping] : []),
    ];
    const fixed = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
    const right = editable
      ? [
          EditorView.updateListener.of((update) => {
            if (update.docChanged) changed.current(update.state.doc.toString());
          }),
        ]
      : fixed;
    const doc = shown ?? latest.current;
    if (view === "split") {
      let merge: MergeView | null = null;
      merge = new MergeView({
        a: { doc: left, extensions: [...shared, ...fixed, ...(editable ? [addGutter(() => merge)] : [])] },
        b: { doc, extensions: [...shared, ...right] },
        parent,
        gutter: true,
        highlightChanges: true,
      });
      // The arrows need the right editor, which exists only now.
      merge.a.dispatch({});
      return () => merge?.destroy();
    }
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          ...shared,
          ...right,
          ...(view === "unified"
            ? [
                unifiedMergeView({
                  original: left,
                  mergeControls: false,
                  gutter: true,
                  highlightChanges: true,
                }),
              ]
            : []),
        ],
      }),
    });
    return () => editor.destroy();
  }, [left, shown, view, editable, wrap, dark]);

  return <div ref={host} className={cn("code-editor merge-editor min-h-0 overflow-hidden", className)} />;
}
