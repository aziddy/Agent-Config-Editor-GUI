// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryJob, MemoryRunPage } from "@/lib/types";
import { MemoryRunsButton } from "./MemoryRuns";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/rpc", () => ({ rpc: invoke }));

const job: MemoryJob = {
  status: "done",
  startedAt: 1_797_643_860,
  finishedAt: 1_797_644_191,
  retryAt: null,
  hasError: false,
};
const page: MemoryRunPage = {
  store: "v1",
  stores: ["v1", "v2"],
  consolidation: { ...job, status: "pending" },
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
  invoke.mockReset();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRunsButton />
    </QueryClientProvider>,
  );
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "View memory runs" }));
}

it("separates a pending job from its previous finish and reads just the expanded output", async () => {
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce({
    summary: "Verified the release. TOKEN=hidden",
    rawMemory: "Run the test suite first.",
  });
  open();
  await screen.findByText("Pending");
  expect(screen.getByText(/Last run completed/).textContent).toContain("5m 31s");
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

it("filters the whole store, pages through jobs and previews current files without a write", async () => {
  invoke.mockImplementation(async (op, args) => {
    if (op === "get_file_text") return { text: "## Consolidated summary" };
    if (args.store === "v2") return { ...page, store: "v2", consolidation: null, extractions: [], total: 0 };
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
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
