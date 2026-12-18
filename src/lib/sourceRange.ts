/** Lines of a file, counted from 1, both ends included. */
export interface LineRange {
  from: number;
  to: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Updates string and bracket state across one line of TOML. Comments end the line. */
function scanTomlLine(line: string, state: { open: '"""' | "'''" | null; depth: number }) {
  let i = 0;
  while (i < line.length) {
    if (state.open) {
      const close = state.open;
      if (close === '"""' && line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith(close, i)) {
        i += 3;
        // Up to two quotes may sit right before the closing delimiter: `""""` ends the string too.
        for (let extra = 0; extra < 2 && line[i] === close[0]; extra++) i += 1;
        state.open = null;
        continue;
      }
      i += 1;
      continue;
    }
    const c = line[i];
    if (c === "#") return;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state.open = line.startsWith('"""', i) ? '"""' : "'''";
      i += 3;
      continue;
    }
    if (c === '"' || c === "'") {
      i += 1;
      while (i < line.length && line[i] !== c) i += c === '"' && line[i] === "\\" ? 2 : 1;
      i += 1;
      continue;
    }
    if (c === "[" || c === "{") state.depth += 1;
    else if (c === "]" || c === "}") state.depth = Math.max(0, state.depth - 1);
    i += 1;
  }
}

/**
 * The lines of a top-level `key = value` in TOML, the whole value included when it runs over
 * several lines. Keys after the first table header are not top level.
 */
export function tomlKeyLines(text: string, key: string): LineRange | null {
  const lines = text.split("\n");
  const keyPattern = new RegExp(
    `^(?:${escapeRegExp(key)}|"${escapeRegExp(key)}"|'${escapeRegExp(key)}')\\s*=`,
  );
  const state: { open: '"""' | "'''" | null; depth: number } = { open: null, depth: 0 };
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (state.open === null && state.depth === 0) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("[")) return null;
      if (start < 0 && keyPattern.test(trimmed)) start = i;
    }
    scanTomlLine(line, state);
    if (start >= 0 && state.open === null && state.depth === 0) return { from: start + 1, to: i + 1 };
  }
  return start >= 0 ? { from: start + 1, to: lines.length } : null;
}

/** The runs of lines before and after `range`, for folding a file down to the part that matters. */
export function linesOutside(total: number, range: LineRange): LineRange[] {
  const runs: LineRange[] = [];
  if (range.from > 1) runs.push({ from: 1, to: range.from - 1 });
  if (range.to < total) runs.push({ from: range.to + 1, to: total });
  return runs;
}
