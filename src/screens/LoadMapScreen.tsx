import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { TopBar } from "@/components/TopBar";
import { Button } from "@/components/ui/button";
import { basename } from "@/lib/entities";
import { describeError } from "@/lib/errors";
import {
  AGENT_NAME,
  clampDockWidth,
  comparison,
  dockFitsBeside,
  dockMaxWidth,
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
import { CompareDialog } from "./loadmap/CompareDialog";
import { Dock } from "./loadmap/Dock";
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
  // Goes up when a link outside the flow selects a card, so the flow shows where it is.
  const [reveal, setReveal] = useState(0);
  const [filter, setFilter] = useState<InventoryFilter>({ scope: "all", showDims: true });
  const [category, setCategory] = useState<EntityKind | null>(null);
  const [itemId, setItemId] = useState<string | null>(null);
  const [compare, setCompare] = useState<{ groupId: string; leftId: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const inventory = useRef<HTMLElement>(null);
  const dockId = useId();
  const storedWidth = useUiStore((s) => s.loadMapDockWidth);
  const setDockWidth = useUiStore((s) => s.setLoadMapDockWidth);
  const storedFolded = useUiStore((s) => s.loadMapDockFolded);
  const toggleDock = useUiStore((s) => s.toggleLoadMapDock);
  const [space, setSpace] = useState<{ width?: number; height?: number }>({});
  const selection = resolveSelection(map, picked, filter.showDims);

  useEffect(() => {
    const rowEl = row.current;
    const scrollEl = scroller.current;
    if (!rowEl || !scrollEl) return;
    const measure = () =>
      setSpace({ width: rowEl.clientWidth || undefined, height: scrollEl.clientHeight || undefined });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(rowEl);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, []);

  const beside = space.width === undefined || dockFitsBeside(space.width);
  const dockWidth = clampDockWidth(storedWidth, space.width);
  const compared = compare
    ? map.bands.flatMap((band) =>
        band.groups.filter((group) => group.id === compare.groupId).map((group) => ({ band, group })),
      )[0]
    : undefined;
  const pair = compared ? comparison(compared.group) : null;

  const pickItem = (item: LoadItem) => {
    setCategory(item.kind);
    setItemId(item.id);
    setFilter((current) => ({
      scope: current.scope === "all" || current.scope === item.scope ? current.scope : "all",
      showDims: current.showDims || !isLive(item.status),
    }));
    inventory.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  const go = (id: string) => {
    setPicked(id);
    setReveal((n) => n + 1);
  };
  const showInFlow = (sourceId: string) => {
    // The card may be one that isn't sent; make sure the flow shows it.
    setFilter((current) => ({ ...current, showDims: true }));
    go(sourceId);
  };

  return (
    <div ref={scroller} className={cn("min-h-0 flex-1 overflow-auto", stale && "opacity-60")}>
      <div ref={row} className={cn("flex", !beside && "flex-col")}>
        <section aria-label="Prompt flow" className="flex min-w-0 flex-1 flex-col gap-3 p-4">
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
          <Flow
            map={map}
            showDims={filter.showDims}
            selection={selection}
            onSelect={setPicked}
            reveal={reveal}
            scrollRoot={scroller}
          />
          <div className="flex flex-col gap-1 text-xs text-foreground/80">
            <span>{map.summary}</span>
            {map.notes.map((note) => (
              <span key={note} className="text-muted-foreground">
                {note}
              </span>
            ))}
          </div>
        </section>
        <Dock
          id={dockId}
          beside={beside}
          folded={beside && storedFolded}
          width={dockWidth}
          max={dockMaxWidth(space.width)}
          height={space.height}
          onWidth={(width) => setDockWidth(clampDockWidth(width, space.width))}
          onToggle={toggleDock}
        >
          {(headerAction) => (
            <WhyPanel
              map={map}
              selection={selection}
              showDims={filter.showDims}
              onSelect={go}
              onPickItem={pickItem}
              onCompare={(groupId, leftId) => setCompare({ groupId, leftId })}
              headerAction={headerAction}
            />
          )}
        </Dock>
      </div>
      {compare && compared && pair && (
        <CompareDialog
          map={map}
          role={compared.band.role}
          sent={pair.sent}
          others={pair.others}
          leftId={compare.leftId}
          onLeft={(leftId) => setCompare({ ...compare, leftId })}
          onClose={() => setCompare(null)}
        />
      )}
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
