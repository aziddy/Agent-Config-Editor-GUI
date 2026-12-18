import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { githubDark, githubLight } from "@uiw/codemirror-theme-github";
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror";
import { useEffect, useMemo, useState } from "react";
import type { Language } from "@/lib/types";
import { cn } from "@/lib/utils";

export function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

export function languageExtension(language: Language): Extension[] {
  switch (language) {
    case "json":
      return [json()];
    case "toml":
      return [StreamLanguage.define(toml)];
    case "markdown":
      return [markdown()];
    case "yaml":
      return [yaml()];
    default:
      return [];
  }
}

interface Props {
  value: string;
  language: Language;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  className?: string;
  minHeight?: string;
  /** Grow with the text up to this height instead of filling the parent. */
  maxHeight?: string;
  /** Wrap long lines instead of scrolling sideways. */
  wrap?: boolean;
  /** More extensions, such as decorations. Keep the array stable between renders. */
  extensions?: Extension[];
  onCreateEditor?: (view: EditorView) => void;
}

export function CodeEditor({
  value,
  language,
  onChange,
  readOnly,
  className,
  minHeight,
  maxHeight,
  wrap,
  extensions: extra,
  onCreateEditor,
}: Props) {
  const dark = useIsDark();
  const extensions = useMemo(
    () => [...languageExtension(language), ...(wrap ? [EditorView.lineWrapping] : []), ...(extra ?? [])],
    [language, wrap, extra],
  );
  return (
    <div className={cn("code-editor min-w-0 overflow-hidden rounded-md border", className)}>
      <CodeMirror
        className="h-full min-h-0"
        value={value}
        height={maxHeight ? undefined : "100%"}
        minHeight={minHeight ?? "200px"}
        maxHeight={maxHeight}
        theme={dark ? githubDark : githubLight}
        extensions={extensions}
        readOnly={readOnly}
        editable={!readOnly}
        basicSetup={{ foldGutter: false, highlightActiveLine: !readOnly }}
        onChange={(v) => onChange?.(v)}
        onCreateEditor={onCreateEditor}
      />
    </div>
  );
}
