// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiffDialog } from "@/components/DiffDialog";
import { queryKeys } from "@/lib/queries";
import type { MemoryJob, MemoryRunPage } from "@/lib/types";
import { usePlanStore } from "@/state/planStore";
import { useUiStore } from "@/state/uiStore";
import { MemoryRunsScreen } from "./MemoryRunsScreen";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/rpc", () => ({ rpc: invoke }));

const finish = Math.floor(Date.now() / 1000) - 1200;
const job: MemoryJob = {
  status: "done",
  startedAt: finish - 331,
  finishedAt: finish,
  retryAt: null,
  hasError: false,
};
const page: MemoryRunPage = {
  store: "v1",
  stores: ["v1", "v2"],
  consolidation: { ...job, status: "pending" },
  history: {
    runs: [
      { status: "done", startedAt: finish - 331, finishedAt: finish, selectedCount: 1 },
      { status: "error", startedAt: finish - 580, finishedAt: finish - 410, selectedCount: null },
    ],
    unsaved: true,
    warning: null,
  },
  savedSinceSuccess: 2,
  summaryPath: "/codex/memories/memory_summary.md",
  memoryPath: "/codex/memories/MEMORY.md",
  selectedCount: 1,
  total: 3,
  pageSize: 2,
  extractions: [
    {
      threadId: "thread-1",
      title: "Release checks",
      job,
      generatedAt: job.finishedAt,
      selected: true,
      changedSinceSelection: true,
    },
    {
      threadId: "thread-2",
      title: null,
      job,
      generatedAt: null,
      selected: false,
      changedSinceSelection: false,
    },
  ],
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  usePlanStore.getState().finish(null);
  useUiStore.setState(useUiStore.getInitialState(), true);
  invoke.mockReset();
});

function open(readOnly = false) {
  useUiStore.setState({ nav: "memoryRuns" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(queryKeys.snapshot, { homes: { codexHome: "/codex", readOnly } });
  client.setQueryData(queryKeys.codexSettings("/codex/config.toml"), {
    values: { memories: { version: "v1" } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRunsScreen />
      <DiffDialog />
    </QueryClientProvider>,
  );
}

it("separates a pending job from its previous finish and reads just the expanded output", async () => {
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce({
    summary: "Verified the release. TOKEN=hidden",
    rawMemory: "Run the test suite first.",
  });
  open();
  await screen.findByText("Pending");
  const card = within(screen.getByRole("region", { name: "Consolidation" }));
  expect(card.getByText("Last success")).toBeTruthy();
  expect(card.getByText("5m 31s")).toBeTruthy();
  expect(card.getByText(/Work is queued.*6 hours/)).toBeTruthy();
  expect(card.getByText("2 extractions")).toBeTruthy();
  expect(card.getByText(new Date((finish + 21600) * 1000).toLocaleString())).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /thread-2/ }));
  expect(screen.getByText(/kept no output/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /Release checks/ }));
  expect((await screen.findByText(/Verified the release/)).textContent).not.toContain("hidden");
  expect(invoke).toHaveBeenCalledWith("get_memory_output", {
    store: "v1",
    threadId: "thread-1",
    generatedAt: job.finishedAt,
  });
  expect(screen.getByText(/selected an earlier version/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show extracted notes" }));
  expect(screen.getByText("Run the test suite first.")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("lists observed attempts separately and previews a history save before applying it", async () => {
  const plan = {
    path: "/data/consolidations/store.json",
    description: "Save consolidation history",
    newText: "[]",
    unifiedDiff: "+[]",
    extraFiles: [],
    warnings: [],
  };
  invoke
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce({ path: plan.path })
    .mockImplementation(async (op) => {
      if (op === "scan_all") return { homes: { codexHome: "/codex", readOnly: false } };
      return { ...page, history: { ...page.history, unsaved: false } };
    });
  open();
  fireEvent.click(await screen.findByRole("tab", { name: "Consolidations · 2" }));
  const list = within(screen.getByRole("region", { name: "Consolidation history" }));
  expect(list.getAllByRole("row")).toHaveLength(3);
  expect(list.getByText("Completed")).toBeTruthy();
  expect(list.getByText("Failed")).toBeTruthy();
  expect(list.queryByText("Pending")).toBeNull();
  expect(screen.queryByLabelText("Filter extractions")).toBeNull();
  const save = screen.getByRole("button", { name: "Save history…" }) as HTMLButtonElement;
  fireEvent.click(save);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(invoke).toHaveBeenLastCalledWith("preview_save_consolidations", { store: "v1" });
  expect(invoke).toHaveBeenCalledTimes(2);
  fireEvent.click(save);
  fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
  await waitFor(() => expect(save.disabled).toBe(true));
  expect(invoke).toHaveBeenCalledWith("apply_write_plan", { plan });
});

it("shows an empty history for a first pending job and hides saving in read-only mode", async () => {
  invoke.mockResolvedValueOnce({
    ...page,
    selectedCount: 0,
    savedSinceSuccess: null,
    consolidation: { ...job, status: "pending", startedAt: null, finishedAt: null },
    history: { runs: [], warning: null, unsaved: false },
  });
  open(true);
  fireEvent.click(await screen.findByRole("tab", { name: "Consolidations · 0" }));
  expect(screen.getByText("None recorded")).toBeTruthy();
  expect(screen.getByText("Now")).toBeTruthy();
  expect(screen.getByText(/No consolidation attempts/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save history…" })).toBeNull();
});

it("filters the whole store, pages through jobs and previews current files without a write", async () => {
  invoke.mockImplementation(async (op, args) => {
    if (op === "get_file_text") return { text: "## Consolidated summary" };
    if (args.store === "v2")
      return {
        ...page,
        store: "v2",
        consolidation: null,
        extractions: [],
        total: 0,
        history: { runs: [], warning: null, unsaved: false },
        selectedCount: 0,
        savedSinceSuccess: null,
      };
    if (args.filter === "selected") return { ...page, extractions: page.extractions.slice(0, 1), total: 1 };
    return args.offset ? { ...page, extractions: [{ ...page.extractions[1], title: "Older chat" }] } : page;
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Older" }));
  await screen.findByText("Older chat");
  expect(invoke).toHaveBeenLastCalledWith("list_memory_runs", {
    store: "v1",
    filter: "all",
    offset: 2,
    search: "",
  });
  fireEvent.change(screen.getByLabelText("Find chat by name or ID"), { target: { value: "thread-1" } });
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("list_memory_runs", {
      store: "v1",
      filter: "all",
      offset: 0,
      search: "thread-1",
    }),
  );
  await screen.findByText("Release checks");
  fireEvent.click(screen.getByRole("tab", { name: /Consolidations/ }));
  fireEvent.click(screen.getByRole("button", { name: /last successful consolidation/ }));
  await waitFor(() => expect(screen.queryByText("thread-2")).toBeNull());
  expect(invoke).toHaveBeenLastCalledWith("list_memory_runs", {
    store: "v1",
    filter: "selected",
    offset: 0,
    search: "",
  });
  fireEvent.click(screen.getByRole("button", { name: "Current summary" }));
  await screen.findByRole("heading", { name: "Consolidated summary" });
  expect(invoke).toHaveBeenLastCalledWith("get_file_text", { path: page.summaryPath });
  fireEvent.click(screen.getByRole("button", { name: "Back to runs" }));
  fireEvent.change(screen.getByLabelText("Memory store"), { target: { value: "v2" } });
  await screen.findByText("No consolidation recorded yet.");
  expect(invoke).toHaveBeenLastCalledWith("list_memory_runs", {
    store: "v2",
    filter: "all",
    offset: 0,
    search: "",
  });
  expect(screen.getByText("No matching extractions.")).toBeTruthy();
});

it("previews the entire MEMORY.md as masked Markdown even above 64 KiB", async () => {
  const text = [
    "# Task Group: Release checks",
    "## Task 1: Verify packaging",
    "- Run **tests** before packaging.\n- Use `pnpm build`.",
    "Release notes. ".repeat(5000),
    "### Reusable knowledge",
    "API_TOKEN=private-value",
  ].join("\n\n");
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce({ text });
  open(true);
  fireEvent.click(await screen.findByRole("button", { name: "MEMORY.md" }));
  await screen.findByRole("heading", { level: 1, name: "Task Group: Release checks" });
  expect(invoke).toHaveBeenLastCalledWith("get_file_text", { path: page.memoryPath });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByText("tests").tagName).toBe("STRONG");
  expect(screen.getByText("pnpm build").tagName).toBe("CODE");
  expect(screen.getByRole("heading", { level: 3, name: "Reusable knowledge" })).toBeTruthy();
  expect(screen.getByText("API_TOKEN=••••••")).toBeTruthy();
  expect(document.body.textContent).not.toContain("private-value");
  fireEvent.click(screen.getByRole("button", { name: "Back to runs" }));
  expect(screen.getByText("Pending")).toBeTruthy();
});

it("recovers from a read failure and explains removed output", async () => {
  invoke
    .mockRejectedValueOnce(new Error("Database busy"))
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(null);
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("Database busy");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  fireEvent.click(await screen.findByRole("button", { name: /Release checks/ }));
  await screen.findByText(/output changed or was removed/);
});
