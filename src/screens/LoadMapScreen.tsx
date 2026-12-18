import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { TopBar } from "@/components/TopBar";
import { Button } from "@/components/ui/button";
import { basename } from "@/lib/entities";
import { describeError } from "@/lib/errors";
import {
  AGENT_NAME,
  type InventoryFilter,
  isLive,
  owningRoot,
  resolveSelection,
  SCOPE_LABEL,
} from "@/lib/loadMap";
import { useLoadMap, useSnapshot } from "@/lib/queries";
import type { Agent, EntityKind, LoadItem, LoadMap, LoadScope } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/state/uiStore";
import { Flow } from "./loadmap/Flow";
import { Inventory } from "./loadmap/Inventory";
import { CheckToggle, Pill, ScopeSwatch } from "./loadmap/parts";
import { SearchableSelect } from "./loadmap/SearchableSelect";
import { WhyPanel } from "./loadmap/WhyPanel";

const AGENTS: Agent[] = ["codex", "claude"];
const LEGEND: [LoadScope, string][] = [
  ["global", `${SCOPE_LABEL.global} · your home folder`],
  ["repo", `${SCOPE_LABEL.repo} · project folders`],
  ["builtIn", SCOPE_LABEL.builtIn],
];

/** `my-repo/apps/web/` for a folder inside the project, else the full path. */
function startLabel(map: LoadMap): string {
  if (map.startDir === map.projectRoot) return `${map.projectName}/`;
  if (map.startDir.startsWith(`${map.projectRoot}/`)) {
    return `${map.projectName}/${map.startDir.slice(map.projectRoot.length + 1)}/`;
  }
  return map.startDir;
}

function TrustPill({ map }: { map: LoadMap }) {
  if (map.agent !== "codex") return null;
  if (map.trusted === true) return <Pill tone="green">Project trusted</Pill>;
  return <Pill tone="amber">{map.trusted === false ? "Marked untrusted" : "Not trusted yet"}</Pill>;
}

function MapBody({ map, stale }: { map: LoadMap; stale: boolean }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [filter, setFilter] = useState<InventoryFilter>({ scope: "all", showDims: true });
  const [category, setCategory] = useState<EntityKind | null>(null);
  const [itemId, setItemId] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inventory = useRef<HTMLElement>(null);
  const selection = resolveSelection(map, picked, filter.showDims);

  const pickItem = (item: LoadItem) => {
    setCategory(item.kind);
    setItemId(item.id);
    setFilter((current) => ({
      scope: current.scope === "all" || current.scope === item.scope ? current.scope : "all",
      showDims: current.showDims || !isLive(item.status),
    }));
    inventory.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  const showInFlow = (sourceId: string) => {
    setPicked(sourceId);
    // The card may be one that isn't sent; make sure it is on screen.
    setFilter((current) => ({ ...current, showDims: true }));
    scroller.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  };

  return (
    <div ref={scroller} className={cn("min-h-0 flex-1 overflow-auto", stale && "opacity-60")}>
      <div className="flex flex-wrap">
        <section
          aria-label="Prompt flow"
          className="flex min-w-0 flex-[999_1_560px] flex-col gap-3 border-r p-4"
        >
          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">
                What {AGENT_NAME[map.agent]} loads when it starts in{" "}
                <span className="break-all font-mono text-[13px]">{startLabel(map)}</span>
              </h2>
              <TrustPill map={map} />
            </div>
            <span className="text-xs text-muted-foreground">
              Click any card to see why it is or isn’t sent. Change the project, start folder or agent at the
              top.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <ul
              aria-label="Where items come from"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
            >
              {LEGEND.map(([scope, label]) => (
                <li key={scope} className="flex items-center gap-1.5">
                  <ScopeSwatch scope={scope} />
                  {label}
                </li>
              ))}
            </ul>
            <div className="ml-auto">
              <CheckToggle
                pressed={filter.showDims}
                onToggle={() => setFilter((current) => ({ ...current, showDims: !current.showDims }))}
              >
                Show what isn’t sent
              </CheckToggle>
            </div>
          </div>
          <Flow map={map} showDims={filter.showDims} selection={selection} onSelect={setPicked} />
          <div className="flex flex-col gap-1 text-xs text-foreground/80">
            <span>{map.summary}</span>
            {map.notes.map((note) => (
              <span key={note} className="text-muted-foreground">
                {note}
              </span>
            ))}
          </div>
        </section>
        <div className="sticky top-0 max-h-[calc(100vh-3.5rem)] min-w-0 max-w-[400px] flex-[1_1_320px] self-start overflow-auto p-4">
          <WhyPanel
            map={map}
            selection={selection}
            showDims={filter.showDims}
            onSelect={setPicked}
            onPickItem={pickItem}
          />
        </div>
      </div>
      <Inventory
        map={map}
        filter={filter}
        category={category}
        itemId={itemId}
        sectionRef={inventory}
        onFilter={setFilter}
        onCategory={setCategory}
        onItem={setItemId}
        onShowInFlow={showInFlow}
      />
    </div>
  );
}

/** For one project, start folder and agent: what loads, what doesn't, and why. */
export function LoadMapScreen() {
  const snapshot = useSnapshot();
  const agentFilter = useUiStore((s) => s.agentFilter);
  const storedAgent = useUiStore((s) => s.loadMapAgent);
  const storedStart = useUiStore((s) => s.loadMapStart);
  const setTarget = useUiStore((s) => s.setLoadMapTarget);
  const agent: Agent = storedAgent ?? (agentFilter === "claude" ? "claude" : "codex");
  const projects = useMemo(
    () =>
      (snapshot.data?.projects ?? [])
        .filter((project) => project.exists)
        .sort((a, b) => basename(a.root).localeCompare(basename(b.root)) || a.root.localeCompare(b.root)),
    [snapshot.data],
  );
  // Until a folder is picked, start in the first project this agent already tracks.
  const start =
    storedStart ??
    (projects.find((project) => project.trackedBy.includes(agent)) ?? projects[0])?.root ??
    null;
  const query = useLoadMap(agent, start);
  // Keep the previous map visible while loading, but don't offer folders from the previous target.
  const map = query.isPlaceholderData ? undefined : query.data;

  const roots = projects.map((project) => project.root);
  const mapRoot = map?.projectRoot ?? start;
  const project =
    mapRoot === null ? null : roots.includes(mapRoot) ? mapRoot : owningRoot(roots, map?.startDir ?? mapRoot);
  const projectOptions = roots.map((path) => ({ path, label: basename(path) || path }));
  if (project === null && mapRoot !== null) {
    projectOptions.unshift({
      path: mapRoot,
      label: `${map?.projectName ?? (basename(mapRoot) || mapRoot)} (not tracked)`,
    });
  }
  const chooseStart = (path: string) => setTarget({ start: path });

  const browse = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        defaultPath: start ?? undefined,
        title: "Choose the folder the agent starts in",
      });
      if (typeof picked === "string") setTarget({ start: picked });
    } catch (err) {
      toast.error(describeError(err));
    }
  };

  const controls = (
    <>
      <SearchableSelect
        label="Project"
        title="Projects"
        className="w-[220px]"
        placeholder="No project"
        options={projectOptions}
        value={project ?? mapRoot}
        onChange={chooseStart}
      />
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="shrink-0">Start in</span>
        <SearchableSelect
          label="Start in"
          title="Folders"
          className="w-[260px]"
          placeholder="…"
          options={map?.startDirs ?? []}
          value={map?.startDir ?? null}
          onChange={chooseStart}
          footer={map?.startDirsTruncated ? "More folders: use Browse" : undefined}
        />
      </div>
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1 px-2 text-xs"
        title="Choose any folder to start in"
        onClick={() => void browse()}
      >
        <FolderOpen className="h-3.5 w-3.5" />
        Browse
      </Button>
      <fieldset aria-label="Agent" className="flex rounded-md bg-muted p-0.5 text-xs font-semibold">
        {AGENTS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={agent === option}
            onClick={() => setTarget({ agent: option })}
            className={cn(
              "rounded px-2.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              agent === option ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {AGENT_NAME[option]}
          </button>
        ))}
      </fieldset>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar controls={controls} />
      {query.data ? (
        <MapBody map={query.data} stale={query.isPlaceholderData || query.isFetching} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-auto p-4">
          {start === null ? (
            <>
              <h2 className="text-sm font-semibold">Pick a folder to map</h2>
              <p className="max-w-prose text-[13px] text-muted-foreground">
                The load map shows which instruction files, config, skills, MCP servers, hooks and subagents
                take effect when an agent starts in a folder, and why. No tracked projects were found, so
                choose a folder.
              </p>
              <Button size="sm" className="h-8 text-xs" onClick={() => void browse()}>
                <FolderOpen className="h-3.5 w-3.5" />
                Choose a folder
              </Button>
            </>
          ) : query.isError ? (
            <>
              <h2 className="text-sm font-semibold">This folder can’t be mapped</h2>
              <p className="max-w-prose break-all text-[13px] text-muted-foreground">
                {describeError(query.error)}
              </p>
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void browse()}>
                <FolderOpen className="h-3.5 w-3.5" />
                Choose another folder
              </Button>
            </>
          ) : (
            <p className="text-[13px] text-muted-foreground">Working out what loads…</p>
          )}
        </div>
      )}
    </div>
  );
}
