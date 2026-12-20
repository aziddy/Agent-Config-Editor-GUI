import { useEffect } from "react";
import { DiffDialog } from "@/components/DiffDialog";
import { Sidebar } from "@/components/Sidebar";
import { UnsavedChangesDialog } from "@/components/UnsavedChangesDialog";
import { describeError } from "@/lib/errors";
import { useConfigChangedListener } from "@/lib/events";
import { useAppSettings, useSnapshot } from "@/lib/queries";
import { CodexConfigScreen } from "@/screens/CodexConfigScreen";
import { CodexSettingsScreen } from "@/screens/CodexSettingsScreen";
import { EntityScreen } from "@/screens/EntityScreen";
import { LoadMapScreen } from "@/screens/LoadMapScreen";
import { MemoryRunsScreen } from "@/screens/MemoryRunsScreen";
import { ProjectsScreen } from "@/screens/ProjectsScreen";
import { SessionsScreen } from "@/screens/SessionsScreen";
import { SettingsScreen } from "@/screens/SettingsScreen";
import { useUiStore } from "@/state/uiStore";

function useTheme(theme: "system" | "light" | "dark" | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || ((theme ?? "system") === "system" && media.matches);
      root.classList.toggle("dark", dark);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
}

export function App() {
  const settings = useAppSettings();
  const snapshot = useSnapshot();
  const nav = useUiStore((s) => s.nav);
  useTheme(settings.data?.theme);
  useConfigChangedListener();

  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="min-w-0 flex-1">
        {snapshot.error ? (
          <div className="p-6 text-sm text-destructive">{describeError(snapshot.error)}</div>
        ) : nav === "projects" ? (
          <ProjectsScreen />
        ) : nav === "loadMap" ? (
          <LoadMapScreen />
        ) : nav === "codexConfig" ? (
          <CodexConfigScreen />
        ) : nav === "codexSettings" ? (
          <CodexSettingsScreen />
        ) : nav === "memoryRuns" ? (
          <MemoryRunsScreen />
        ) : nav === "sessions" ? (
          <SessionsScreen />
        ) : nav === "settings" ? (
          <SettingsScreen />
        ) : (
          <EntityScreen kind={nav} />
        )}
      </main>
      <DiffDialog />
      <UnsavedChangesDialog />
    </div>
  );
}
