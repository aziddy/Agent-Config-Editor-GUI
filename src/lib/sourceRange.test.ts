import { expect, it } from "vitest";
import { linesOutside, tomlKeyLines } from "./sourceRange";

const CONFIG = [
  'model = "gpt-6"', // 1
  'developer_instructions = """', // 2
  "Ship small.", // 3
  "[not a table] = still text", // 4
  'quote "" inside and \\""" escaped', // 5
  '""" # done', // 6
  "approval_policy = 'never'", // 7
  "tools = [", // 8
  '  "a", # ]', // 9
  "  { x = [1, 2] },", // 10
  "]", // 11
  "", // 12
  "[features]", // 13
  'developer_instructions = "not top level"', // 14
  "",
].join("\n");

it("finds a top-level key and the whole value it spans", () => {
  expect(tomlKeyLines(CONFIG, "developer_instructions")).toEqual({ from: 2, to: 6 });
  expect(tomlKeyLines(CONFIG, "model")).toEqual({ from: 1, to: 1 });
  expect(tomlKeyLines(CONFIG, "approval_policy")).toEqual({ from: 7, to: 7 });
  expect(tomlKeyLines(CONFIG, "tools")).toEqual({ from: 8, to: 11 });
});

it("ignores keys under a table, inside strings and with a different name", () => {
  expect(tomlKeyLines(CONFIG, "features")).toBeNull();
  expect(tomlKeyLines('a = """\nb = 1\n"""\n', "b")).toBeNull();
  expect(tomlKeyLines("developer_instructions_extra = 1\n", "developer_instructions")).toBeNull();
  expect(tomlKeyLines("x.y = 1\n", "x")).toBeNull();
});

it("handles quoted keys, literal blocks, quotes before the delimiter and an unclosed value", () => {
  expect(tomlKeyLines(`"note" = '''\nit's\n'''\nb = 1`, "note")).toEqual({ from: 1, to: 3 });
  expect(tomlKeyLines('a = """x""""\nb = 2', "a")).toEqual({ from: 1, to: 1 });
  expect(tomlKeyLines('a = """\nnever closed\n', "a")).toEqual({ from: 1, to: 3 });
  expect(tomlKeyLines('  a = "has # hash" # and [comment\nb = 1', "a")).toEqual({ from: 1, to: 1 });
});

it("lists the lines around a range to fold away", () => {
  expect(linesOutside(10, { from: 3, to: 5 })).toEqual([
    { from: 1, to: 2 },
    { from: 6, to: 10 },
  ]);
  expect(linesOutside(5, { from: 1, to: 5 })).toEqual([]);
});
