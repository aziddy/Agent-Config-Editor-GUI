// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { harborMap } from "@/lib/loadMap.fixture";
import type { LoadMap, LoadSetting, LoadSource, Snapshot } from "@/lib/types";
import { usePlanStore } from "@/state/planStore";
import { useUiStore } from "@/state/uiStore";
import { useUnsavedChangesStore } from "@/state/unsavedChangesStore";
import { LoadMapScreen } from "./LoadMapScreen";

const { loadMapQuery, snapshotQuery, fileQuery, tomlQuery, invoke, openDialog } = vi.hoisted(() => ({
  loadMapQuery: vi.fn(),
  snapshotQuery: vi.fn(),
  fileQuery: vi.fn(),
  tomlQuery: vi.fn(),
  invoke: vi.fn(),
  openDialog: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({
  queryKeys: { snapshot: ["snapshot"], loadMaps: ["loadMap"], file: (path: string) => ["file", path] },
  useSnapshot: snapshotQuery,
  useLoadMap: loadMapQuery,
  useFileText: fileQuery,
  useTomlText: tomlQuery,
}));
vi.mock("@/lib/rpc", () => ({ rpc: invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openDialog }));

const PROJECT_CONFIG = "/work/harbor/.codex/config.toml";

/** A card of the flow by its `data-flow-key`. */
function card(key: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-flow-key="${key}"]`);
  if (!found) throw new Error(`no card ${key}`);
  return found;
}

/** Undone after each test: fake layout and scrolling, which jsdom doesn't have. */
const undo: (() => void)[] = [];

/**
 * Lay out the flow: cards named by their `data-flow-key` get `[top, height]`, the scroll area
 * shows 0 to 600, and every other element has no size.
 */
function layout(cards: Record<string, [number, number]>) {
  const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const card = this.dataset.flowKey ? cards[this.dataset.flowKey] : undefined;
    if (card) return new DOMRect(0, card[0], 300, card[1]);
    if (this.classList.contains("overflow-auto")) return new DOMRect(0, 0, 900, 600);
    return new DOMRect();
  });
  undo.push(() => spy.mockRestore());
}

/** Record scrollIntoView calls; `this` of each call is the element scrolled to. */
function scrolls() {
  const scrolled = vi.fn();
  HTMLElement.prototype.scrollIntoView = scrolled;
  undo.push(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });
  return scrolled;
}
const USER_CONFIG = "/home/me/.codex/config.toml";

beforeEach(() => {
  // jsdom has no layout; CodeMirror measures text ranges.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  // Unreadable by default, so cards show what the map found.
  fileQuery.mockReturnValue({ data: undefined, isError: true, isLoading: false, error: new Error("gone") });
  tomlQuery.mockImplementation((path: string, key: string) => ({
    data: {
      path,
      key,
      value: path === PROJECT_CONFIG ? "Ship small.\n" : "Be brief.\nShip small.\n",
      hash: path === PROJECT_CONFIG ? "hash-project" : "hash-user",
    },
    error: null,
    isFetching: false,
  }));
});

afterEach(() => {
  for (const step of undo.splice(0)) step();
  cleanup();
  useUiStore.setState(useUiStore.getInitialState(), true);
  usePlanStore.setState(usePlanStore.getInitialState(), true);
  useUnsavedChangesStore.setState(useUnsavedChangesStore.getInitialState(), true);
  loadMapQuery.mockReset();
  snapshotQuery.mockReset();
  fileQuery.mockReset();
  tomlQuery.mockReset();
  invoke.mockReset();
  openDialog.mockReset();
});

/** The harbor map, with the user's replaced developer_instructions readable too. */
function mapWithUserText(): LoadMap {
  const map = harborMap();
  const di = map.bands[0]?.groups[0];
  const user = di?.sources[1];
  if (!di || !user) throw new Error("fixture changed");
  di.sources[1] = {
    ...user,
    path: USER_CONFIG,
    combine: { rule: "replaced", text: "There is no way to append to developer_instructions." },
    detail: [
      {
        type: "text",
        label: "developer_instructions",
        key: "developer_instructions",
        text: "Be brief.\nShip small.\n",
        truncated: false,
      },
    ],
  };
  return map;
}

function view(
  projects: Snapshot["projects"] = [{ root: "/work/harbor", trackedBy: ["codex"], exists: true }],
  map = harborMap(),
) {
  useUiStore.setState({ nav: "loadMap" });
  const snapshot = {
    projects,
    skills: [{ id: "codex:skill:anchor", name: "anchor" }],
    mcpServers: [],
    plugins: [],
    subagents: [],
    commands: [],
    hooks: [],
    automations: [],
    memories: [],
  } as unknown as Snapshot;
  snapshotQuery.mockReturnValue({ data: snapshot, isFetching: false });
  loadMapQuery.mockImplementation((_agent: string, start: string | null) =>
    start === null
      ? { data: undefined, isError: false, isFetching: false, isPlaceholderData: false }
      : { data: map, isError: false, isFetching: false, isPlaceholderData: false },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LoadMapScreen />
    </QueryClientProvider>,
  );
}

const flow = () => within(screen.getByRole("region", { name: "Prompt flow" }));
const why = () => within(screen.getByRole("complementary", { name: "Why" }));
const list = () => within(screen.getByRole("region", { name: "Everything found" }));
const details = () => within(screen.getByRole("complementary", { name: "Item details" }));

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

it("maps the first project the agent tracks and explains the default card", () => {
  view();
  expect(loadMapQuery).toHaveBeenLastCalledWith("codex", "/work/harbor");
  expect(
    screen.getByRole("heading", { name: /What Codex loads when it starts in harbor\/apps\/web\// }),
  ).toBeTruthy();
  expect(screen.getByText("Project trusted")).toBeTruthy();
  // The map's default card is selected: the repo config that wins developer_instructions.
  expect(why().getByText("harbor/.codex/config.toml")).toBeTruthy();
  expect(why().getByText("Ship small.")).toBeTruthy();
  expect(why().getByText("The closest layer wins whole.")).toBeTruthy();
  expect(why().getByText("Your global developer_instructions aren’t sent here")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Project" }).textContent).toBe("harbor");
  expect(screen.getByRole("button", { name: "Start in" }).textContent).toBe("apps/web/");
});

it("shows why a card is or isn't sent, and what it holds", async () => {
  view();
  await click(flow().getByRole("button", { name: /~\/\.codex\/skills\// }));
  expect(why().getByText("Why skills.codex.")).toBeTruthy();
  expect(why().getByText("Skills · Listed · 1")).toBeTruthy();
  expect(why().getByText("Skills · Only by $name · 1")).toBeTruthy();
  expect(why().getByText("Skills · Off by name · 1")).toBeTruthy();

  // A group card lists the cards that feed it.
  await click(why().getByRole("button", { name: /Goes into/ }));
  expect(why().getByText("Comes from")).toBeTruthy();
  expect(why().getByRole("button", { name: /harbor\/\.agents\/skills\// })).toBeTruthy();
});

/** The harbor map with a Memories group whose card is decided by `setting`. */
function mapWithMemories(setting: LoadSetting, card: Pick<LoadSource, "sub" | "kind">): LoadMap {
  const map = harborMap();
  map.bands[0]?.groups.push({
    id: "memory",
    title: "Memories",
    sub: "Group subtitle",
    why: "What Codex saved from earlier chats.",
    extra: null,
    budget: null,
    afterCompaction: null,
    resends: [],
    fromSession: false,
    sources: [
      {
        id: "memory.summary",
        title: "~/.codex/memories/memory_summary.md",
        scope: "global",
        why: "Why memory.summary.",
        setting,
        combine: null,
        path: null,
        detail: [],
        ...card,
      },
    ],
  });
  return map;
}

/** The box naming the setting: its text, its box color and the color of the value. */
function settingBox(value: "true" | "false") {
  const word = why().getByText(value);
  const box = word.parentElement?.parentElement;
  return { text: box?.textContent, box: box?.className, value: word.className };
}

it("warns in amber, with a red value, when a setting keeps a card out", async () => {
  view(
    undefined,
    mapWithMemories(
      { key: "use_memories", on: false, byDefault: false },
      { sub: "Off: use_memories is false", kind: "skipped" },
    ),
  );
  const memories = flow().getByRole("button", { name: /memory_summary\.md/ });
  expect(memories.textContent).toContain("Off: use_memories is false");
  expect(within(memories).getByText("false").className).toContain("text-red-700");
  await click(memories);
  const shown = settingBox("false");
  expect(shown.text).toBe("Off: use_memories is false");
  expect(shown.box).toContain("bg-amber-50");
  expect(shown.value).toContain("text-red-700");
  // The box replaces the subtitle, which says the same.
  expect(why().queryByText("Off: use_memories is false")).toBeNull();
  expect(why().getByText("Why memory.summary.")).toBeTruthy();

  // The group says it too, so it can be seen while the card is hidden.
  await click(why().getByRole("button", { name: /Would go into/ }));
  expect(why().getByText("Group subtitle")).toBeTruthy();
  expect(settingBox("false").text).toBe("Off: use_memories is false");
});

it("shows a green box, with a green value, when a card's setting is on", async () => {
  view(
    undefined,
    mapWithMemories(
      { key: "use_memories", on: true, byDefault: true },
      { sub: "38 bytes · sent whole", kind: "sent" },
    ),
  );
  const memories = flow().getByRole("button", { name: /memory_summary\.md/ });
  expect(memories.textContent).toContain("On: use_memories is true by default · 38 bytes · sent whole");
  expect(within(memories).getByText("true").className).toContain("text-emerald-700");
  await click(memories);
  const shown = settingBox("true");
  expect(shown.text).toBe("On: use_memories is true by default");
  expect(shown.box).toContain("bg-emerald-50");
  expect(shown.value).toContain("text-emerald-700");
  expect(why().getByText("38 bytes · sent whole")).toBeTruthy();
});

it("shows what comes back after compaction and links each step to what it sends again", async () => {
  view();
  // The default card comes back: it carries the mark, and the Why panel names its step.
  const card = flow().getByRole("button", { name: /harbor\/\.codex\/config\.toml/ });
  expect(within(card).getByText("Sent again after compaction")).toBeTruthy();
  expect(why().getByText("Sent again")).toBeTruthy();
  await click(why().getByRole("button", { name: /After compaction · step 1/ }));
  expect(why().getByText("Starting context, rebuilt")).toBeTruthy();
  await click(why().getByRole("button", { name: /AGENTS\.md instructions/ }));
  expect(why().getByText("One file per folder from the root down.")).toBeTruthy();

  // A replaced value isn't sent, so it doesn't come back either.
  await click(flow().getByRole("button", { name: /~\/\.codex\/config\.toml/ }));
  expect(why().getByText("Not sent")).toBeTruthy();
  expect(why().queryByRole("button", { name: /After compaction · step/ })).toBeNull();

  // The summary comes from the session, and the step's cards point back up the flow.
  await click(flow().getByRole("button", { name: /Summary of the rest/ }));
  expect(flow().getByText("From the session")).toBeTruthy();
  expect(why().getByText("The conversation decides what this holds. No file on disk sets it.")).toBeTruthy();
  // The group itself, then the step's card that points back to it.
  const skills = flow().getAllByRole("button", { name: /Skills list \(2\)/ });
  expect(skills).toHaveLength(2);
  await click(skills[1] as HTMLElement);
  expect(why().getByText("Names and descriptions of the skills.")).toBeTruthy();
  expect(skills[0]?.getAttribute("aria-pressed")).toBe("true");
});

it("highlights a card everywhere it appears and points to the copy that's off screen", async () => {
  // The skills group sits above the screen; its copy in step 1 is on it.
  layout({ "main:skills": [-300, 60], "step:compact.context:skills": [400, 32] });
  const scrolled = scrolls();
  view();
  const copies = () => [card("main:skills"), card("step:compact.context:skills")];
  await click(copies()[1] as HTMLElement);
  expect(copies().map((copy) => copy.getAttribute("aria-pressed"))).toEqual(["true", "true"]);

  // A pill on the top edge leads to the group, and remembers where you came from.
  await click(flow().getByRole("button", { name: /2 · Skills list \(2\) is selected above/ }));
  expect(scrolled).toHaveBeenCalledTimes(1);
  expect(scrolled.mock.contexts[0]).toBe(copies()[0]);
  layout({ "main:skills": [200, 60], "step:compact.context:skills": [900, 32] });
  await act(async () => {
    fireEvent.scroll(
      screen.getByRole("region", { name: "Prompt flow" }).closest(".overflow-auto") as Element,
    );
  });
  await waitFor(() => expect(flow().getByRole("button", { name: /Back to step 1/ })).toBeTruthy());
  expect(flow().queryByRole("button", { name: /is selected above/ })).toBeNull();

  // Selecting something else forgets the way back.
  await click(copies()[0] as HTMLElement);
  await click(flow().getByRole("button", { name: /Starting context, rebuilt/ }));
  expect(flow().queryByRole("button", { name: /Back to/ })).toBeNull();
});

it("brings a link's card on screen only when no copy of it is on screen", async () => {
  // The step is on screen; the AGENTS.md group and its copy in the step are not.
  layout({
    "main:compact.context": [300, 60],
    "main:docs": [-500, 60],
    "step:compact.context:docs": [900, 32],
  });
  const scrolled = scrolls();
  view();
  await click(why().getByRole("button", { name: /After compaction · step 1/ }));
  expect(why().getByText("Starting context, rebuilt")).toBeTruthy();
  expect(scrolled).not.toHaveBeenCalled();

  await click(why().getByRole("button", { name: /AGENTS\.md instructions/ }));
  expect(scrolled).toHaveBeenCalledTimes(1);
  // The group itself, not its copy in the step.
  expect(scrolled.mock.contexts[0]).toBe(card("main:docs"));
});

it("hides what isn't sent and moves the selection off a hidden card", async () => {
  view();
  await click(flow().getByRole("button", { name: /~\/\.codex\/config\.toml/ }));
  expect(why().getByText("Why di.user.")).toBeTruthy();

  await click(flow().getByRole("button", { name: "Show what isn’t sent" }));
  expect(flow().queryByRole("button", { name: /~\/\.codex\/config\.toml/ })).toBeNull();
  expect(flow().queryByRole("button", { name: /apps\/api\/AGENTS\.md/ })).toBeNull();
  expect(why().getByText("Why di.layer.0.")).toBeTruthy();
  // The list below follows the same switch.
  expect(list().queryByRole("button", { name: /muted/ })).toBeNull();
});

it("jumps from a card's contents to the list, and from the list back to the flow", async () => {
  view();
  await click(flow().getByRole("button", { name: /~\/\.codex\/hooks\.json/ }));
  await click(why().getByRole("button", { name: /Stop/ }));
  expect(
    list()
      .getByRole("button", { name: /^Hooks/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(details().getByText("Why Stop.")).toBeTruthy();

  await click(list().getByRole("button", { name: /^Skills/ }));
  await click(list().getByRole("button", { name: /anchor/ }));
  // An item the main list also has links to it there.
  expect(details().getByRole("button", { name: "Open in Skills" })).toBeTruthy();
  await click(details().getByRole("button", { name: /Select it in the flow above/ }));
  expect(why().getByText("Why skills.repo.0.")).toBeTruthy();
  expect(
    flow()
      .getByRole("button", { name: /harbor\/\.agents\/skills\// })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

it("filters the list by scope", async () => {
  view();
  expect(list().getByRole("button", { name: /^Skills/ }).textContent).toContain("4");
  await click(list().getByRole("button", { name: "Repo" }));
  expect(list().getByRole("button", { name: /^Skills/ }).textContent).toContain("1");
  expect(list().queryByRole("button", { name: /zeta/ })).toBeNull();
  expect(list().getByRole("button", { name: /anchor/ })).toBeTruthy();
});

it("searches projects locally and commits only the highlighted path on Enter", async () => {
  view([
    { root: "/work/harbor", trackedBy: ["codex"], exists: true },
    { root: "/web/tools", trackedBy: ["claude"], exists: true },
    { root: "/work/web", trackedBy: ["claude"], exists: true },
    { root: "/gone/web", trackedBy: ["codex"], exists: false },
  ]);
  const trigger = screen.getByRole("button", { name: "Project" });
  await click(trigger);
  const search = screen.getByRole("combobox", { name: "Search projects" });
  await waitFor(() => expect(document.activeElement).toBe(search));
  const selected = screen.getByRole("option", { selected: true });
  expect(selected.textContent).toBe("harbor");
  expect(search.getAttribute("aria-activedescendant")).toBe(selected.id);
  fireEvent.mouseMove(screen.getByRole("option", { name: "tools" }));
  expect(search.getAttribute("aria-activedescendant")).not.toBe(selected.id);
  expect(selected.getAttribute("aria-selected")).toBe("true");

  fireEvent.change(search, { target: { value: "Web" } });
  const results = screen.getAllByRole("option");
  expect(results.map((row) => row.title)).toEqual(["/work/web", "/web/tools"]);
  expect(search.getAttribute("aria-activedescendant")).toBe(results[0]?.id);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(search.getAttribute("aria-activedescendant")).toBe(results[1]?.id);
  fireEvent.keyDown(search, { key: "ArrowUp" });
  expect(search.getAttribute("aria-activedescendant")).toBe(results[0]?.id);
  expect(loadMapQuery).toHaveBeenCalledTimes(1);
  expect(useUiStore.getState().loadMapStart).toBeNull();

  loadMapQuery.mockReturnValue({ data: harborMap(), isPlaceholderData: true, isFetching: true });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(loadMapQuery).toHaveBeenLastCalledWith("codex", "/work/web");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(trigger.textContent).toBe("web");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start in" }).disabled).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("handles empty results and resets search on Escape or an outside click without changing the map", async () => {
  view();
  const trigger = screen.getByRole("button", { name: "Start in" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const search = await screen.findByRole("combobox", { name: "Search folders" });
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("No matching folders.")).toBeTruthy();
  expect(search.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(search, { key: "Enter" });
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("listbox")).toBeNull();

  await click(trigger);
  const reopened = screen.getByRole<HTMLInputElement>("combobox", { name: "Search folders" });
  expect(reopened.value).toBe("");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.change(reopened, { target: { value: "apps/web/" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await act(async () => {
    fireEvent.pointerDown(document.body);
  });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(loadMapQuery).toHaveBeenCalledTimes(1);
});

it("switches agent and selects a start folder by clicking a search result", async () => {
  view();
  await click(screen.getByRole("button", { name: "Claude Code" }));
  expect(loadMapQuery).toHaveBeenLastCalledWith("claude", "/work/harbor");
  await click(screen.getByRole("button", { name: "Start in" }));
  const search = screen.getByRole("combobox", { name: "Search folders" });
  fireEvent.change(search, { target: { value: "harb" } });
  await click(screen.getByRole("option", { name: "harbor/ (project root)" }));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(loadMapQuery).toHaveBeenLastCalledWith("claude", "/work/harbor");
  expect(useUiStore.getState().loadMapStart).toBe("/work/harbor");

  openDialog.mockResolvedValue("/elsewhere/project");
  await click(screen.getByRole("button", { name: /Browse/ }));
  expect(loadMapQuery).toHaveBeenLastCalledWith("claude", "/elsewhere/project");
});

it("keeps the untracked project and the Browse hint for truncated folder lists", async () => {
  useUiStore.setState({ loadMapStart: "/work/harbor/apps/web" });
  view([], { ...harborMap(), startDirsTruncated: true });
  expect(screen.getByRole("button", { name: "Project" }).textContent).toBe("harbor (not tracked)");
  await click(screen.getByRole("button", { name: "Start in" }));
  expect(screen.getByText("More folders: use Browse")).toBeTruthy();
  expect(screen.getAllByRole("option")).toHaveLength(2);
});

it("asks for a folder when no project is tracked", () => {
  view([]);
  expect(loadMapQuery).toHaveBeenLastCalledWith("codex", null);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Project" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start in" }).disabled).toBe(true);
  expect(screen.getByRole("heading", { name: "Pick a folder to map" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Choose a folder" })).toBeTruthy();
});

it("resizes the Why dock from the keyboard, resets it and folds it to a strip", async () => {
  view();
  const rail = screen.getByRole("separator", { name: "Resize the Why panel" });
  expect(rail.getAttribute("aria-valuenow")).toBe("480");
  fireEvent.keyDown(rail, { key: "ArrowLeft" });
  expect(rail.getAttribute("aria-valuenow")).toBe("490");
  fireEvent.keyDown(rail, { key: "ArrowRight", shiftKey: true });
  expect(rail.getAttribute("aria-valuenow")).toBe("440");
  fireEvent.keyDown(rail, { key: "Home" });
  expect(rail.getAttribute("aria-valuenow")).toBe("360");
  fireEvent.keyDown(rail, { key: "End" });
  expect(rail.getAttribute("aria-valuenow")).toBe(rail.getAttribute("aria-valuemax"));
  fireEvent.doubleClick(rail);
  expect(useUiStore.getState().loadMapDockWidth).toBe(480);

  await click(why().getByRole("button", { name: "Fold the Why panel" }));
  expect(screen.queryByRole("complementary", { name: "Why" })).toBeNull();
  expect(screen.queryByRole("separator", { name: "Resize the Why panel" })).toBeNull();
  await click(screen.getByRole("button", { name: "Show the Why panel" }));
  expect(why().getByText("harbor/.codex/config.toml")).toBeTruthy();
});

it("folds and unfolds the dock's sections", async () => {
  view();
  const toggle = why().getByRole("button", { name: "Why" });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(why().queryByText("Why di.layer.0.")).toBeNull();
  // The choice holds when another card is picked.
  await click(flow().getByRole("button", { name: /~\/\.codex\/skills\// }));
  expect(why().queryByText("Why skills.codex.")).toBeNull();
  await click(toggle);
  expect(why().getByText("Why skills.codex.")).toBeTruthy();
});

it("shows the whole file with the sent value tinted and the rest folded away", async () => {
  const text =
    'model = "gpt-6"\ndeveloper_instructions = """\nShip small.\n"""\n\n[features]\nhooks = true\n';
  fileQuery.mockReturnValue({
    data: { path: PROJECT_CONFIG, text, hash: "h", mtimeMs: 0, mode: 0o600, language: "toml" },
    isError: false,
    isLoading: false,
  });
  view();
  expect(why().getByText("developer_instructions · lines 2–4 of 8")).toBeTruthy();
  const aside = screen.getByRole("complementary", { name: "Why" });
  await waitFor(() => expect(aside.querySelectorAll(".cm-load-focus-sent")).toHaveLength(3));
  expect(why().getByRole("button", { name: "Show line 1" })).toBeTruthy();
  const rest = why().getByRole("button", { name: "Show lines 5–8" });
  expect(aside.querySelector(".cm-content")?.textContent).not.toContain("hooks");
  await click(rest);
  expect(aside.querySelector(".cm-content")?.textContent).toContain("hooks = true");
  await click(why().getByRole("button", { name: "Whole file" }));
  expect(why().queryByRole("button", { name: "Show line 1" })).toBeNull();
  await click(why().getByRole("button", { name: "Whole file" }));
  expect(why().getByRole("button", { name: "Show line 1" })).toBeTruthy();
});

it("shows a file whose sent value runs to its last line without folding the blank end", async () => {
  // The block ends on the last line, so only the empty line after the final newline is left over.
  const text = '# Rules for this repo.\ndeveloper_instructions = """\nShip small.\n"""\n';
  fileQuery.mockReturnValue({
    data: { path: PROJECT_CONFIG, text, hash: "h", mtimeMs: 0, mode: 0o600, language: "toml" },
    isError: false,
    isLoading: false,
  });
  view();
  expect(why().getByText("developer_instructions · lines 2–4 of 5")).toBeTruthy();
  const aside = screen.getByRole("complementary", { name: "Why" });
  await waitFor(() => expect(aside.querySelectorAll(".cm-load-focus-sent")).toHaveLength(3));
  expect(why().getByRole("button", { name: "Show line 1" })).toBeTruthy();
  expect(why().queryByRole("button", { name: "Show line 5" })).toBeNull();
  expect(why().queryByText(/Couldn’t show the file/)).toBeNull();
});

it("compares what isn't sent with what is, and saves an edit through the review step", async () => {
  view(undefined, mapWithUserText());
  // The sent card offers the comparison too, but start from the replaced one.
  expect(why().getByRole("button", { name: "Compare" })).toBeTruthy();
  await click(flow().getByRole("button", { name: /~\/\.codex\/config\.toml/ }));
  await click(why().getByRole("button", { name: "Compare" }));
  const dialog = within(screen.getByRole("dialog", { name: "developer_instructions: what Codex gets" }));
  expect(tomlQuery).toHaveBeenCalledWith(PROJECT_CONFIG, "developer_instructions");
  expect(tomlQuery).toHaveBeenCalledWith(USER_CONFIG, "developer_instructions");
  expect(dialog.getByText("There is no way to append to developer_instructions.")).toBeTruthy();
  expect(dialog.getByText("1 line shared · 1 line not sent · 0 lines only in what’s sent")).toBeTruthy();
  expect(dialog.getByText(USER_CONFIG)).toBeTruthy();
  expect(dialog.getByText(PROJECT_CONFIG)).toBeTruthy();

  await click(dialog.getByRole("button", { name: "Sent only" }));
  expect(dialog.queryByText(USER_CONFIG)).toBeNull();
  await click(dialog.getByRole("button", { name: "Side by side" }));

  expect(dialog.queryByRole("button", { name: "Add this line to the sent value" })).toBeNull();
  await click(dialog.getByRole("button", { name: /Edit what’s sent/ }));
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Review & save…" }).disabled).toBe(true);
  // The arrow beside the not-sent line, for the mouse; gutters are hidden from assistive tech.
  await click(await dialog.findByRole("button", { name: "Add this line to the sent value", hidden: true }));
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Add all not-sent lines" }).disabled).toBe(
    true,
  );
  await waitFor(() =>
    expect(dialog.getByText("2 lines shared · 0 lines not sent · 0 lines only in what’s sent")).toBeTruthy(),
  );

  // A refused preview is shown in the dialog, where a toast would be hidden behind it.
  invoke.mockRejectedValueOnce({ code: "readOnly", message: "ACE_READ_ONLY is set; writes are disabled" });
  await click(dialog.getByRole("button", { name: "Review & save…" }));
  expect(dialog.getByRole("alert").textContent).toContain("ACE_READ_ONLY is set");
  expect(usePlanStore.getState().plan).toBeNull();

  const plan = { path: PROJECT_CONFIG, description: "Set developer_instructions in config.toml" };
  invoke.mockResolvedValue(plan);
  await click(dialog.getByRole("button", { name: "Review & save…" }));
  expect(invoke).toHaveBeenCalledWith("preview_set_toml_text", {
    path: PROJECT_CONFIG,
    key: "developer_instructions",
    value: "Be brief.\nShip small.\n",
    baseHash: "hash-project",
  });
  await waitFor(() => expect(usePlanStore.getState().plan).toBe(plan));
  await act(async () => {
    usePlanStore.getState().finish({ path: PROJECT_CONFIG, newHash: "next", backupPath: null } as never);
  });
  // Saved: back to reading, and closing doesn't ask about unsaved changes.
  expect(dialog.getByRole("button", { name: /Edit what’s sent/ })).toBeTruthy();
  await click(dialog.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("asks before closing the comparison with unsaved edits", async () => {
  view(undefined, mapWithUserText());
  await click(why().getByRole("button", { name: "Compare" }));
  const dialog = within(screen.getByRole("dialog"));
  await click(dialog.getByRole("button", { name: /Edit what’s sent/ }));
  await click(dialog.getByRole("button", { name: "Add all not-sent lines" }));
  expect(dialog.getByText("2 lines shared · 0 lines not sent · 0 lines only in what’s sent")).toBeTruthy();
  await click(dialog.getByRole("button", { name: "Close" }));
  expect(useUnsavedChangesStore.getState().path).toBe(PROJECT_CONFIG);
  expect(screen.getByRole("dialog")).toBeTruthy();
  await act(async () => {
    useUnsavedChangesStore.getState().finish("discard");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
