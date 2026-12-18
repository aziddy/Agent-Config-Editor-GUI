import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rpc } from "./rpc";
import type { Agent, AppSettings } from "./types";

export const queryKeys = {
  snapshot: ["snapshot"] as const,
  settings: ["settings"] as const,
  file: (path: string) => ["file", path] as const,
  /** Under `file(path)`, so refreshing the file refreshes the value too. */
  tomlText: (path: string, key: string) => ["file", path, "toml", key] as const,
  codexSettings: (path: string) => ["file", path, "codexSettings"] as const,
  dir: (path: string) => ["dir", path] as const,
  backups: (path: string) => ["backups", path] as const,
  loadMaps: ["loadMap"] as const,
  loadMap: (agent: Agent, startDir: string) => ["loadMap", agent, startDir] as const,
};

export function useSnapshot() {
  return useQuery({
    queryKey: queryKeys.snapshot,
    queryFn: () => rpc("scan_all", {}),
    staleTime: 5_000,
  });
}

export function useAppSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => rpc("get_app_settings", {}),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useSaveAppSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: AppSettings) => rpc("set_app_settings", { settings }),
    onSuccess: (saved) => {
      qc.setQueryData(queryKeys.settings, saved);
      void qc.invalidateQueries({ queryKey: queryKeys.snapshot });
    },
  });
}

export function useFileText(path: string | null) {
  return useQuery({
    queryKey: queryKeys.file(path ?? ""),
    queryFn: () => rpc("get_file_text", { path: path ?? "" }),
    enabled: path !== null,
  });
}

export function useTomlText(path: string | null, key: string) {
  return useQuery({
    queryKey: queryKeys.tomlText(path ?? "", key),
    queryFn: () => rpc("get_toml_text", { path: path ?? "", key }),
    enabled: path !== null,
  });
}

export function useCodexSettings(path: string) {
  return useQuery({
    queryKey: queryKeys.codexSettings(path),
    queryFn: () => rpc("get_codex_settings", {}),
  });
}

export function useDirListing(path: string | null) {
  return useQuery({
    queryKey: queryKeys.dir(path ?? ""),
    queryFn: () => rpc("list_dir", { path: path ?? "" }),
    enabled: path !== null,
  });
}

/** What `agent` would load when started in `startDir`. Recomputed when config files change. */
export function useLoadMap(agent: Agent, startDir: string | null) {
  return useQuery({
    queryKey: queryKeys.loadMap(agent, startDir ?? ""),
    queryFn: () => rpc("load_map", { agent, startDir: startDir ?? "" }),
    enabled: startDir !== null,
    staleTime: 5_000,
    placeholderData: (previous) => previous,
  });
}
