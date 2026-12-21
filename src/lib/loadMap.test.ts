import { expect, it } from "vitest";
import {
  cardAfterCompaction,
  cardRing,
  clampDockWidth,
  compactionMark,
  compactionStep,
  comparison,
  dockFitsBeside,
  dockMaxWidth,
  groupedRows,
  isLive,
  itemsOf,
  kindCounts,
  matchesInventory,
  owningRoot,
  resolveSelection,
  searchFolders,
  selectionId,
  sourceBadge,
  sourceKindLabel,
  statusLabel,
  stepRelated,
  stepTargets,
} from "./loadMap";
import { harborMap } from "./loadMap.fixture";
import type { LoadSource } from "./types";

it("falls back to the map's default card, and past a hidden one", () => {
  const map = harborMap();
  expect(selectionId(resolveSelection(map, null, true))).toBe("di.layer.0");
  expect(selectionId(resolveSelection(map, "no-such-card", true))).toBe("di.layer.0");
  expect(selectionId(resolveSelection(map, "skills", true))).toBe("skills");
  // A card that isn't sent can only be selected while those cards are shown.
  expect(selectionId(resolveSelection(map, "di.user", true))).toBe("di.user");
  expect(selectionId(resolveSelection(map, "di.user", false))).toBe("di.layer.0");
});

it("says what comes back after compaction, card by card", () => {
  const map = harborMap();
  const [developer, user, compaction, session] = map.bands;
  const di = developer?.groups[0];
  const docs = user?.groups[0];
  const hooks = session?.groups[0];
  if (!di || !docs || !hooks || !compaction) throw new Error("fixture changed");
  const [sent, replaced] = di.sources;
  const offPath = docs.sources[1];
  if (!sent || !replaced || !offPath) throw new Error("fixture changed");

  // A sent card comes back with its group; one that isn't sent doesn't.
  expect(compactionMark(map, di, sent)).toBe("Sent again after compaction");
  expect(cardAfterCompaction(map, di, replaced)?.label).toBe("Not sent");
  expect(compactionMark(map, di, replaced)).toBeNull();
  expect(compactionMark(map, docs, offPath)).toBeNull();
  expect(compactionStep(map, di, sent)?.id).toBe("compact.context");
  // A group the map says nothing about gets no mark.
  expect(compactionMark(map, hooks, hooks.sources[0] as LoadSource)).toBeNull();

  // A card that waits for the session comes back the same way.
  const later = { ...sent, kind: "onDemand" as const };
  expect(cardAfterCompaction(map, di, later)?.label).toBe("Back if needed");

  // Hooks run again only from the cards the hooks step names.
  const runs = structuredClone(map);
  const runHooks = runs.bands[3]?.groups[0];
  const step = runs.bands[2]?.groups[1];
  if (!runHooks || !step) throw new Error("fixture changed");
  runHooks.afterCompaction = { rule: "runs", text: "Runs on compaction." };
  const card = runHooks.sources[0] as LoadSource;
  expect(cardAfterCompaction(runs, runHooks, card)?.label).toBe("Doesn’t run");
  step.resends = [card.id];
  expect(compactionMark(runs, runHooks, card)).toBe("Runs when the agent compacts");
});

it("shows a selection everywhere it appears: the card, its copies in a step, and what a step sends again", () => {
  const map = harborMap();
  const di = map.bands[0]?.groups[0];
  const skills = map.bands[0]?.groups[1];
  const context = map.bands[2]?.groups[0];
  const sent = di?.sources[0];
  if (!di || !skills || !context || !sent) throw new Error("fixture changed");
  const ring = (id: string, group: typeof di, source: typeof sent | null) => {
    const selection = resolveSelection(map, id, true);
    return cardRing(selection, group, source, stepRelated(map, selection, true));
  };

  // A group: the group card is selected (its copies in a step ask the same way), its cards related.
  expect(stepRelated(map, resolveSelection(map, "di", true), true).size).toBe(0);
  expect(ring("di", di, null)).toBe("selected");
  expect(ring("di", di, sent)).toBe("related");
  expect(ring("di", skills, null)).toBeNull();
  // A card: its group is related.
  expect(ring("di.layer.0", di, sent)).toBe("selected");
  expect(ring("di.layer.0", di, null)).toBe("related");
  // A step: what it sends again is related, wherever it shows; other cards aren't.
  expect([...stepRelated(map, resolveSelection(map, "compact.context", true), true)]).toEqual([
    "di",
    "skills",
    "docs",
  ]);
  expect(ring("compact.context", context, null)).toBe("selected");
  expect(ring("compact.context", skills, null)).toBe("related");
  expect(ring("compact.context", di, sent)).toBeNull();
  expect(cardRing(null, di, null, new Set())).toBeNull();
});

it("points a step at the groups and cards it sends again, falling back to a hidden card's group", () => {
  const map = harborMap();
  const context = map.bands[2]?.groups[0];
  if (!context) throw new Error("fixture changed");
  expect(stepTargets(map, context, true).map(selectionId)).toEqual(["di", "skills", "docs"]);
  context.resends = ["di.user", "di", "missing"];
  expect(stepTargets(map, context, true).map(selectionId)).toEqual(["di.user", "di"]);
  // With cards that aren't sent hidden, the card is shown as its group, once.
  expect(stepTargets(map, context, false).map(selectionId)).toEqual(["di"]);
  expect(sourceKindLabel("sent", "compaction")).toBe("Applies");
});

it("labels a card with its item count, else with what opening it shows", () => {
  const map = harborMap();
  const byId = (id: string) => resolveSelection(map, id, true)!.source!;
  expect(sourceBadge(byId("skills.codex"), map.items)).toBe("3");
  expect(sourceBadge(byId("di.layer.0"), map.items)).toBe("Text");
  // One instruction file is shown as its outline, not as a count of one.
  expect(sourceBadge(byId("docs.chain.0"), map.items)).toBe("Outline");
  expect(sourceBadge(byId("di.user"), map.items)).toBe("");
});

it("collects a group's items from all of its cards", () => {
  const map = harborMap();
  const names = (id: string) => itemsOf(map, resolveSelection(map, id, true)!).map((item) => item.name);
  expect(names("skills.repo.0")).toEqual(["anchor"]);
  expect(names("skills")).toEqual(["zeta", "manual", "muted", "anchor"]);
});

it("groups items by category and status, in the sidebar's order", () => {
  const map = harborMap();
  const rows = groupedRows(map.items, "codex").map((row) => (row.type === "head" ? row.text : row.item.name));
  expect(rows).toEqual([
    "Skills · Listed · 2",
    "anchor",
    "zeta",
    "Skills · Only by $name · 1",
    "manual",
    "Skills · Off by name · 1",
    "muted",
    "Hooks · On · 1",
    "Stop",
    "Memories · Sent · 1",
    "harbor/AGENTS.md",
    "Memories · Not on path · 1",
    "harbor/apps/api/AGENTS.md",
  ]);
});

it("names by-name skills the way each agent calls them", () => {
  expect(statusLabel("byName", "codex")).toBe("Only by $name");
  expect(statusLabel("byName", "claude")).toBe("Only by /name");
  expect(isLive("byName")).toBe(true);
  expect(isLive("offPath")).toBe(false);
  // Hooks and settings are not sent, so their cards say they apply.
  expect(sourceKindLabel("sent", "session")).toBe("Applies");
  expect(sourceKindLabel("sent", "developer")).toBe("Sent");
});

it("filters the list by scope and by whether an item takes effect", () => {
  const map = harborMap();
  expect(kindCounts(map.items, { scope: "all", showDims: true })).toMatchObject({
    skill: 4,
    hook: 1,
    memory: 2,
  });
  expect(kindCounts(map.items, { scope: "all", showDims: false })).toMatchObject({ skill: 3, memory: 1 });
  expect(kindCounts(map.items, { scope: "repo", showDims: true })).toMatchObject({
    skill: 1,
    hook: 0,
    memory: 2,
  });
  const muted = map.items.find((item) => item.name === "muted")!;
  expect(matchesInventory(muted, { scope: "global", showDims: false })).toBe(false);
});

it("finds the tracked project that holds a folder", () => {
  const roots = ["/work/harbor", "/work/harbor/packages/kit", "/work/harbor-two/"];
  expect(owningRoot(roots, "/work/harbor/apps/web")).toBe("/work/harbor");
  expect(owningRoot(roots, "/work/harbor/packages/kit/src")).toBe("/work/harbor/packages/kit");
  expect(owningRoot(roots, "/work/harbor-two")).toBe("/work/harbor-two");
  expect(owningRoot(roots, "/work/harborside")).toBeNull();
});

it("ranks exact, prefix and other name matches before paths, keeping ties in their original order", () => {
  const options = ["/web/tools", "/work/my-web", "/work/web-z", "/apps/Web", "/work/web-a", "/work/api"].map(
    (path) => ({ path, label: path.slice(1) }),
  );
  expect(searchFolders(options, "  ").map((row) => row.path)).toEqual(options.map((row) => row.path));
  const matches = searchFolders(options, " WEB ");
  expect(matches.map((row) => row.path)).toEqual([
    "/apps/Web",
    "/work/web-z",
    "/work/web-a",
    "/work/my-web",
    "/web/tools",
  ]);
  expect(matches[0]).toMatchObject({ label: "apps/Web", parent: null });
  expect(matches.at(-1)?.parent).toBe("/web");
  expect(searchFolders(options, "apps/web/").map((row) => row.path)).toEqual(["/apps/Web"]);
});

it("keeps duplicate folder names distinguishable even when a path search leaves one result", () => {
  const options = [
    { path: "/work/api", label: "api" },
    { path: "/other/api", label: "api" },
  ];
  expect(searchFolders(options, "api").map((row) => row.parent)).toEqual(["/work", "/other"]);
  expect(searchFolders(options, "/other")).toEqual([{ ...options[1], parent: "/other" }]);
});

it("pairs the sent text with the values it beats", () => {
  const map = harborMap();
  const di = map.bands[0]?.groups[0];
  if (!di) throw new Error("fixture");
  expect(comparison(di)).toBeNull();
  const user = di.sources[1];
  if (!user) throw new Error("fixture");
  const withUser = {
    ...di,
    sources: [
      di.sources[0],
      {
        ...user,
        path: "/home/.codex/config.toml",
        detail: [
          {
            type: "text" as const,
            label: "developer_instructions",
            key: "developer_instructions",
            text: "Be brief.",
            truncated: false,
          },
        ],
      },
    ].filter((source) => source !== undefined),
  };
  const pair = comparison(withUser);
  expect(pair?.sent.source.id).toBe("di.layer.0");
  expect(pair?.others.map((other) => other.source.id)).toEqual(["di.user"]);
  expect(pair?.sent.path).toBe("/work/harbor/.codex/config.toml");
});

it("keeps the dock between its minimum and what leaves the flow room", () => {
  expect(dockMaxWidth(2000)).toBe(1200);
  expect(dockMaxWidth(1000)).toBe(572);
  expect(clampDockWidth(100, 2000)).toBe(360);
  expect(clampDockWidth(5000, 1000)).toBe(572);
  expect(clampDockWidth(480)).toBe(480);
  expect(dockFitsBeside(800)).toBe(true);
  expect(dockFitsBeside(780)).toBe(false);
});
