// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "@/App";
import { DEFAULT_SKILL_FILTERS } from "@/lib/entities";
import type { Skill, Snapshot } from "@/lib/types";
import { usePlanStore } from "@/state/planStore";
import { useUiStore } from "@/state/uiStore";

const { snapshotQuery, settingsQuery, invoke } = vi.hoisted(() => ({
  snapshotQuery: vi.fn(),
  settingsQuery: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@/lib/rpc", () => ({ rpc: invoke }));
vi.mock("@/lib/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queries")>()),
  useSnapshot: snapshotQuery,
  useAppSettings: settingsQuery,
}));
vi.mock("@/lib/events", () => ({ useConfigChangedListener: () => {} }));

const clients: QueryClient[] = [];
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  settingsQuery.mockReturnValue({ data: { showAgentsDirSkills: true } });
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
  invoke.mockReset();
  for (const client of clients.splice(0)) client.clear();
  useUiStore.setState(useUiStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

function skill(id: string, overrides: Partial<Skill> = {}): Skill {
  return {
    id,
    name: id,
    description: null,
    agent: "codex",
    scope: { type: "user" },
    origin: {
      agent: "codex",
      scope: { type: "user" },
      file: `/profile/.codex/skills/${id}/SKILL.md`,
      locator: { type: "markdownFile" },
    },
    dir: `/profile/.codex/skills/${id}`,
    enabled: { enabled: true, editable: false, toggle: null, reason: null },
    allowImplicitInvocation: true,
    frontmatter: { fields: {}, raw: "", present: false },
    isSystem: false,
    isShared: false,
    lockManaged: false,
    contentHash: id,
    dupGroup: null,
    bodyPreview: "",
    ...overrides,
  };
}

function view(additionalSkills: Skill[] = [], projects: Snapshot["projects"] = []) {
  const data: Snapshot = {
    generatedAt: "",
    homes: {
      home: "/profile",
      codexHome: "/profile/.codex",
      claudeDir: "/profile/.claude",
      claudeState: "/profile/.claude.json",
      agentsDir: "/profile/.agents",
      sandbox: true,
      readOnly: true,
    },
    skills: [
      skill("Automatic"),
      skill("Manual", {
        allowImplicitInvocation: false,
        enabled: { enabled: false, editable: false, toggle: null, reason: null },
      }),
      skill("Claude manual", {
        agent: "claude",
        allowImplicitInvocation: false,
        enabled: { enabled: null, editable: false, toggle: null, reason: "No enable switch" },
      }),
      skill("Unreadable", { allowImplicitInvocation: null }),
      skill("Built-in", { isSystem: true, scope: { type: "system" } }),
      skill("Installed", { lockManaged: true, allowImplicitInvocation: false }),
      ...additionalSkills,
    ],
    mcpServers: [],
    plugins: [],
    subagents: [],
    commands: [],
    hooks: [],
    automations: [],
    memories: [],
    projects,
    dupGroups: [],
    warnings: [],
    fileHashes: {},
    scanMillis: 1,
  };
  snapshotQuery.mockReturnValue({ data, isPending: false, isFetching: false });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return {
    data,
    ...render(
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>,
    ),
  };
}

async function choose(name: string, value: string) {
  await act(async () => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } }));
}

function sharedSkill(name: string, root?: string) {
  const scope: Skill["scope"] = root ? { type: "project", root } : { type: "user" };
  const dir = `${root ?? "/profile"}/.agents/skills/${name}`;
  return skill(name, {
    isShared: true,
    scope,
    dir,
    origin: { agent: "codex", scope, file: `${dir}/SKILL.md`, locator: { type: "markdownFile" } },
  });
}

it("shows Agents Shared between All and Claude, with independent location filters and counts", async () => {
  view([sharedSkill("personal"), sharedSkill("local", "/work/repo")]);
  const agents = within(screen.getByRole("group", { name: "Agent" }));
  expect(agents.getAllByRole("button").map((el) => el.textContent)).toEqual([
    "All",
    "Agents Shared",
    "Claude",
    "Codex",
  ]);
  expect(screen.getAllByText("Shared")).toHaveLength(2);
  const shared = agents.getByRole("button", { name: "Agents Shared" });
  fireEvent.click(shared);
  expect(shared.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("status").textContent).toBe("2 skills match");
  expect(screen.getAllByRole("switch", { name: "Enabled in Codex" })).toHaveLength(2);
  const locations = within(screen.getByRole("group", { name: "Location" }));
  fireEvent.click(locations.getByRole("button", { name: "User" }));
  expect(screen.getByText("personal")).toBeTruthy();
  expect(screen.queryByText("local")).toBeNull();
  expect(within(screen.getByRole("button", { name: "Skills" })).getByText("1")).toBeTruthy();
  fireEvent.click(locations.getByRole("button", { name: "Projects" }));
  expect(screen.getByText("local")).toBeTruthy();
  expect(screen.queryByText("personal")).toBeNull();
  fireEvent.click(locations.getByRole("button", { name: "All" }));
  fireEvent.click(agents.getByRole("button", { name: "Codex" }));
  expect(screen.queryByText("Shared")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("5 skills match");
});

it("explains hidden global skills without hiding project skills", () => {
  settingsQuery.mockReturnValue({ data: { showAgentsDirSkills: false } });
  view([sharedSkill("personal"), sharedSkill("local", "/work/repo")]);
  fireEvent.click(screen.getByRole("button", { name: "Agents Shared" }));
  expect(screen.queryByText("personal")).toBeNull();
  expect(screen.getByText("local")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Settings" })).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("group", { name: "Location" })).getByRole("button", { name: "Projects" }),
  );
  expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
});

it("previews a global or selected project shared skill and waits for Apply", async () => {
  const root = "/work/repo";
  view(
    [],
    [
      { root, exists: true, trackedBy: ["claude"] },
      { root: "/profile", exists: true, trackedBy: ["codex"] },
      { root: "/missing", exists: false, trackedBy: ["codex"] },
    ],
  );
  const plan = {
    description: "Create SKILL.md",
    path: `${root}/.agents/skills/example/SKILL.md`,
    newText: "name: example",
    unifiedDiff: "+name: example",
    warnings: [],
    extraFiles: [],
  };
  invoke
    .mockResolvedValueOnce({ ...plan, path: "/profile/.agents/skills/example/SKILL.md" })
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce({ path: plan.path });
  fireEvent.click(screen.getByRole("button", { name: "Agents Shared" }));
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: "New skill" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Example" } });
  };
  open();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Destination" }).value).toBe("agentsShared");
  expect(screen.getByText("/profile/.agents/skills/")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create…" }));
  const preview = await screen.findByRole("dialog", { name: plan.description });
  expect(invoke).toHaveBeenCalledWith("preview_create_shared_skill", {
    scope: { type: "user" },
    name: "Example",
  });
  fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(
    within(screen.getByRole("group", { name: "Location" })).getByRole("button", { name: "Projects" }),
  );
  open();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create…" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Scope" }).options).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await choose("Project", root);
  open();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Scope" }).value).toBe(root);
  expect(screen.getByText(`${root}/.agents/skills/`)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create…" }));
  expect(await screen.findByText("+name: example")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("preview_create_shared_skill", {
    scope: { type: "project", root },
    name: "Example",
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(invoke).toHaveBeenLastCalledWith("apply_write_plan", { plan });
});

it("combines visible controls with the skill list, result count, and stable sidebar total", async () => {
  view();
  expect(within(screen.getByRole("group", { name: "Skill filters" })).getAllByRole("combobox")).toHaveLength(
    4,
  );
  expect(screen.getByRole("status").textContent).toBe("6 skills match");
  await choose("Implicit invocation", "blocked");
  expect(screen.getByRole("status").textContent).toBe("3 skills match");
  expect(screen.queryByText("Automatic")).toBeNull();
  expect(screen.getByText("Claude manual")).toBeTruthy();
  expect(within(screen.getByRole("button", { name: "Skills" })).getByText("6")).toBeTruthy();
  await choose("Enabled state", "disabled");
  expect(screen.getByRole("status").textContent).toBe("1 skill matches");
  expect(screen.getByText("Manual")).toBeTruthy();
  expect(screen.queryByText("Claude manual")).toBeNull();
  await choose("Installer-managed", "yes");
  expect(screen.getByText("No skills match.")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Clear skill filters" })));
  expect(screen.getByRole("status").textContent).toBe("6 skills match");
  expect(useUiStore.getState().skillFilters).toEqual(DEFAULT_SKILL_FILTERS);
  expect(screen.queryByRole("button", { name: "Clear skill filters" })).toBeNull();
});

it("offers unknown invocation and Claude's absent enable switch as distinct filters", async () => {
  view();
  await choose("Implicit invocation", "unknown");
  expect(screen.getByText("Unreadable")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("1 skill matches");
  await choose("Implicit invocation", "all");
  await choose("Enabled state", "notApplicable");
  expect(screen.getByText("Claude manual")).toBeTruthy();
  expect(screen.queryByText("Automatic")).toBeNull();
});

it("keeps the displayed control and draft unchanged when navigation is cancelled", async () => {
  view();
  act(() =>
    useUiStore.setState({ selectedId: "unsaved", detailTab: "editor", navigationGuard: () => false }),
  );
  await choose("Implicit invocation", "blocked");
  expect((screen.getByRole("combobox", { name: "Implicit invocation" }) as HTMLSelectElement).value).toBe(
    "all",
  );
  expect(screen.getByRole("status").textContent).toBe("6 skills match");
  expect(useUiStore.getState()).toMatchObject({ selectedId: "unsaved", detailTab: "editor" });
});

it("shows built-ins by default and explains the installer-managed visibility setting", async () => {
  settingsQuery.mockReturnValue({ data: { showAgentsDirSkills: false } });
  view();
  expect(screen.getByText("Built-in", { selector: "button span" })).toBeTruthy();
  await choose("Built-in", "yes");
  expect(screen.getByRole("status").textContent).toBe("1 skill matches");
  expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
  await choose("Installer-managed", "yes");
  expect(screen.getByText(/Enable “Show ~\/.agents skills”/)).toBeTruthy();
  await act(async () => useUiStore.getState().setNav("mcpServer"));
  expect(screen.queryByRole("group", { name: "Skill filters" })).toBeNull();
  await act(async () => useUiStore.getState().setNav("skill"));
  expect((screen.getByRole("combobox", { name: "Built-in" }) as HTMLSelectElement).value).toBe("yes");
});

it("shows bundled Claude skills as built-ins with an invocation command and no editor", async () => {
  view([
    skill("simplify", {
      agent: "claude",
      scope: { type: "system" },
      origin: { agent: "claude", scope: { type: "system" }, file: "", locator: { type: "bundled" } },
      dir: "",
      enabled: { enabled: null, editable: false, toggle: null, reason: null },
      allowImplicitInvocation: null,
      isSystem: true,
    }),
  ]);
  await choose("Built-in", "yes");
  expect(screen.getByRole("status").textContent).toBe("2 skills match");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /simplify/ })));
  expect(screen.getByText("/simplify")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("tab", { name: "Editor" }).disabled).toBe(true);
});

it("updates matching results when a refreshed snapshot changes invocation metadata", async () => {
  const { data, rerender } = view();
  await choose("Implicit invocation", "unknown");
  const updated = {
    ...data,
    skills: data.skills.map((entry) =>
      entry.id === "Unreadable" ? { ...entry, allowImplicitInvocation: true } : entry,
    ),
  };
  snapshotQuery.mockReturnValue({ data: updated, isPending: false, isFetching: false });
  const client = clients[0]!;
  rerender(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  expect(screen.getByText("No skills match.")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("0 skills match");
});
