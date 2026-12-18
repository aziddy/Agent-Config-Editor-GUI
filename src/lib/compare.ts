import { Chunk } from "@codemirror/merge";
import { Text } from "@uiw/react-codemirror";

/** The part of a merge chunk these helpers read. Positions are document offsets. */
export interface ChunkRange {
  fromA: number;
  toA: number;
  endA: number;
  fromB: number;
  toB: number;
  endB: number;
}

function chunkLines(doc: Text, from: number, to: number, end: number): string[] {
  return to > from ? doc.sliceString(from, end).split("\n") : [];
}

/** Lines A has in a chunk that B's side of the same chunk doesn't. */
export function linesOnlyInA(a: Text, b: Text, chunk: ChunkRange): string[] {
  const theirs = new Set(chunkLines(b, chunk.fromB, chunk.toB, chunk.endB));
  return chunkLines(a, chunk.fromA, chunk.toA, chunk.endA).filter((line) => !theirs.has(line));
}

/**
 * A's lines in a chunk, less the lines both sides open or close it with and the lines B already
 * has there. Blank lines in between stay, so sections keep their spacing.
 */
function linesToAdd(a: Text, b: Text, chunk: ChunkRange): string[] {
  const ours = chunkLines(a, chunk.fromA, chunk.toA, chunk.endA);
  const theirs = chunkLines(b, chunk.fromB, chunk.toB, chunk.endB);
  let start = 0;
  while (start < ours.length && start < theirs.length && ours[start] === theirs[start]) start++;
  let end = ours.length;
  let other = theirs.length;
  while (end > start && other > start && ours[end - 1] === theirs[other - 1]) {
    end--;
    other--;
  }
  const has = new Set(theirs);
  return ours.slice(start, end).filter((line) => line.trim() === "" || !has.has(line));
}

/**
 * The change that adds A's lines from a chunk to B, after B's own lines there rather than over
 * them. `null` when there is nothing but blank lines to add.
 */
export function addLinesChange(
  a: Text,
  b: Text,
  chunk: ChunkRange,
): { from: number; insert: string; lines: number } | null {
  const lines = linesToAdd(a, b, chunk);
  if (lines.every((line) => line.trim() === "")) return null;
  const text = lines.join("\n");
  if (b.length === 0) return { from: 0, insert: text, lines: lines.length };
  if (chunk.toB > chunk.fromB) return { from: chunk.endB, insert: `\n${text}`, lines: lines.length };
  if (chunk.fromB >= b.length && b.sliceString(b.length - 1) !== "\n") {
    return { from: b.length, insert: `\n${text}`, lines: lines.length };
  }
  return { from: Math.min(chunk.fromB, b.length), insert: `${text}\n`, lines: lines.length };
}

/** `right` with every line only `left` has added, each after the lines `right` has in its place. */
export function addAllLines(left: string, right: string): string {
  const a = Text.of(left.split("\n"));
  let b = Text.of(right.split("\n"));
  // From the end, so earlier positions stay valid.
  for (const chunk of [...Chunk.build(a, b)].reverse()) {
    const change = addLinesChange(a, b, chunk);
    if (change) b = b.replace(change.from, change.from, Text.of(change.insert.split("\n")));
  }
  return b.toString();
}

export interface LineStats {
  /** Lines of B that A has too. */
  shared: number;
  onlyA: number;
  onlyB: number;
}

const filled = (lines: string[]) => lines.filter((line) => line.trim() !== "").length;

/** How many lines the two texts share and how many only one has. Blank lines don't count. */
export function lineStats(left: string, right: string): LineStats {
  const a = Text.of(left.split("\n"));
  const b = Text.of(right.split("\n"));
  let onlyA = 0;
  let onlyB = 0;
  for (const chunk of Chunk.build(a, b)) {
    onlyA += filled(linesOnlyInA(a, b, chunk));
    onlyB += filled(
      linesOnlyInA(b, a, {
        fromA: chunk.fromB,
        toA: chunk.toB,
        endA: chunk.endB,
        fromB: chunk.fromA,
        toB: chunk.toA,
        endB: chunk.endA,
      }),
    );
  }
  return { shared: filled(right.split("\n")) - onlyB, onlyA, onlyB };
}
