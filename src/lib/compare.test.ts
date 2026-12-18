import { Chunk } from "@codemirror/merge";
import { Text } from "@uiw/react-codemirror";
import { expect, it } from "vitest";
import { addAllLines as addAll, addLinesChange, lineStats } from "./compare";

it("adds the other side's lines after the sent lines instead of over them", () => {
  expect(addAll("x\nOLD\ny", "x\nNEW\ny")).toBe("x\nNEW\nOLD\ny");
  expect(addAll("x\nA1\nA2\ny", "x\ny")).toBe("x\nA1\nA2\ny");
  expect(addAll("a\nx\ny", "x\ny")).toBe("a\nx\ny");
  expect(addAll("x\ny\nz\n", "x\ny\n")).toBe("x\ny\nz\n");
  // Without a final line break the chunk repeats the shared last line; it isn't added twice.
  expect(addAll("x\ny\nz", "x\ny")).toBe("x\ny\nz");
  expect(addAll("z", "")).toBe("z");
});

it("keeps the blank lines between sections it adds, and leaves nothing behind", () => {
  const left = "## W\nBe brief.\nPrefer.\nRun tests.\n\n## Never\nNever commit.\n";
  const right = "## W\nPrefer.\nWrite test.\n\n## Repo\nUse pnpm.\n";
  const merged = addAll(left, right);
  expect(merged).toContain("Run tests.\n\n## Never\nNever commit.");
  expect(merged).toContain("## W\nBe brief.\nPrefer.");
  expect(addAll(left, merged)).toBe(merged);
  expect(lineStats(left, merged).onlyA).toBe(0);
});

it("offers nothing when the sent side already has the lines, or only blank lines differ", () => {
  expect(addAll("x\n\ny", "x\ny")).toBe("x\ny");
  const a = Text.of(["x", "y"]);
  const b = Text.of(["y", "x"]);
  const changes = Chunk.build(a, b).map((chunk) => addLinesChange(a, b, chunk));
  expect(changes.every((change) => change === null)).toBe(true);
});

it("counts shared lines and lines only one side has", () => {
  expect(lineStats("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual({ shared: 2, onlyA: 1, onlyB: 2 });
  expect(lineStats("same\n", "same")).toEqual({ shared: 1, onlyA: 0, onlyB: 0 });
  expect(lineStats("a", "")).toEqual({ shared: 0, onlyA: 1, onlyB: 0 });
});
