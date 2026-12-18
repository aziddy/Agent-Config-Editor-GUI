// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { harborMap } from "@/lib/loadMap.fixture";
import type { Snapshot } from "@/lib/types";
import { useUiStore } from "@/state/uiStore";
import { LoadMapScreen } from "./LoadMapScreen";

const { loadMapQuery, snapshotQuery, openDialog } = vi.hoisted(() => ({
  loadMapQuery: vi.fn(),
  snapshotQuery: vi.fn(),
  openDialog: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({
  queryKeys: { snapshot: ["snapshot"], loadMaps: ["loadMap"] },
  useSnapshot: snapshotQuery,
  useLoadMap: loadMapQuery,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openDialog }));

afterEach(() => {
  cleanup();
  useUiStore.setState(useUiStore.getInitialState(), true);
  loadMapQuery.mockReset();
  snapshotQuery.mockReset();
  openDialog.mockReset();
});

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
