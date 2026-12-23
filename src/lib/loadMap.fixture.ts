// Test data only: a small made-up Codex load map for a repo called "harbor".
import type { LoadItem, LoadMap, LoadSource } from "./types";

function source(
  partial: Pick<LoadSource, "id" | "title" | "sub" | "scope" | "kind"> & Partial<LoadSource>,
): LoadSource {
  return { why: `Why ${partial.id}.`, setting: null, combine: null, path: null, detail: [], ...partial };
}

function item(
  partial: Pick<LoadItem, "id" | "kind" | "name" | "scope" | "status" | "sourceId"> & Partial<LoadItem>,
): LoadItem {
  return {
    description: null,
    why: `Why ${partial.name}.`,
    path: null,
    entityId: null,
    detail: [],
    ...partial,
  };
}

export function harborMap(): LoadMap {
  return {
    agent: "codex",
    startDir: "/work/harbor/apps/web",
    projectRoot: "/work/harbor",
    projectName: "harbor",
    trusted: true,
    summary: "Starting in harbor/apps/web/ sends 1 instruction file.",
    notes: ["Worked out from the files on disk."],
    warnings: [
      { title: "Your global developer_instructions aren’t sent here", body: "The repo sets its own." },
    ],
    startDirs: [
      { path: "/work/harbor", label: "harbor/ (project root)" },
      { path: "/work/harbor/apps/web", label: "apps/web/" },
    ],
    startDirsTruncated: false,
    defaultSource: "di.layer.0",
    bands: [
      {
        label: "Developer · sent before your first message",
        role: "developer",
        groups: [
          {
            id: "di",
            title: "developer_instructions",
            sub: "developer · the project’s",
            why: "One text value; the closest layer wins.",
            extra: null,
            budget: null,
            afterCompaction: { rule: "resent", text: "Rebuilt from the current session after compaction." },
            resends: [],
            fromSession: false,
            sources: [
              source({
                id: "di.layer.0",
                title: "harbor/.codex/config.toml",
                sub: "developer_instructions · 12 chars",
                scope: "repo",
                kind: "sent",
                path: "/work/harbor/.codex/config.toml",
                combine: { rule: "replaced", text: "The closest layer wins whole." },
                detail: [
                  {
                    type: "text",
                    label: "developer_instructions",
                    key: "developer_instructions",
                    text: "Ship small.",
                    truncated: false,
                  },
                ],
              }),
              source({
                id: "di.user",
                title: "~/.codex/config.toml",
                sub: "Replaced by the project’s value",
                scope: "global",
                kind: "replaced",
              }),
            ],
          },
          {
            id: "skills",
            title: "Skills list (2)",
            sub: "developer · 2 listed · 1 only by $name",
            why: "Names and descriptions of the skills.",
            extra: null,
            budget: null,
            afterCompaction: { rule: "resent", text: "Rebuilt from the current session after compaction." },
            resends: [],
            fromSession: false,
            sources: [
              source({
                id: "skills.codex",
                title: "~/.codex/skills/",
                sub: "3 skills · 1 listed · 1 by $name · 1 off",
                scope: "global",
                kind: "sent",
              }),
              source({
                id: "skills.repo.0",
                title: "harbor/.agents/skills/",
                sub: "1 skill · 1 listed",
                scope: "repo",
                kind: "sent",
              }),
            ],
          },
        ],
      },
      {
        label: "User · sent with your first message",
        role: "user",
        groups: [
          {
            id: "docs",
            title: "AGENTS.md instructions",
            sub: "user · 1 file",
            why: "One file per folder from the root down.",
            extra: null,
            budget: { limit: 32768, parts: [2048] },
            afterCompaction: { rule: "resent", text: "Rebuilt from the current session after compaction." },
            resends: [],
            fromSession: false,
            sources: [
              source({
                id: "docs.chain.0",
                title: "harbor/AGENTS.md",
                sub: "2,048 bytes · project root",
                scope: "repo",
                kind: "sent",
                detail: [
                  {
                    type: "outline",
                    label: "harbor/AGENTS.md",
                    path: "/work/harbor/AGENTS.md",
                    bytes: 2048,
                    lines: 40,
                    headings: [{ level: 1, text: "Harbor rules" }],
                    moreHeadings: 0,
                    imports: [],
                  },
                ],
              }),
              source({
                id: "docs.offpath",
                title: "harbor/apps/api/AGENTS.md",
                sub: "Not on path from this start folder",
                scope: "repo",
                kind: "offPath",
              }),
            ],
          },
        ],
      },
      {
        label: "After compaction · what the model gets again",
        role: "compaction",
        groups: [
          {
            id: "compact.context",
            title: "Starting context, rebuilt",
            sub: "read again · instructions, skills, AGENTS.md",
            why: "Codex builds the starting context again after compaction.",
            extra: null,
            budget: null,
            sources: [],
            afterCompaction: null,
            resends: ["di", "skills", "docs"],
            fromSession: false,
          },
          {
            id: "compact.summary",
            title: "Summary of the rest",
            sub: "from the session · written with Codex’s built-in prompt",
            why: "The model summarizes everything that isn’t kept.",
            extra: null,
            budget: null,
            sources: [
              source({
                id: "compact.settings",
                title: "Codex (built in)",
                sub: "built-in prompt · threshold from the model",
                scope: "builtIn",
                kind: "sent",
              }),
            ],
            afterCompaction: null,
            resends: [],
            fromSession: true,
          },
        ],
      },
      {
        label: "Around the session · not part of the prompt",
        role: "session",
        groups: [
          {
            id: "hooks",
            title: "Hooks",
            sub: "1 event",
            why: "Commands run around the session.",
            extra: null,
            budget: null,
            afterCompaction: null,
            resends: [],
            fromSession: false,
            sources: [
              source({
                id: "hooks.user",
                title: "~/.codex/hooks.json",
                sub: "1 event · Stop",
                scope: "global",
                kind: "sent",
              }),
            ],
          },
        ],
      },
    ],
    items: [
      item({
        id: "s:zeta",
        kind: "skill",
        name: "zeta",
        scope: "global",
        status: "listed",
        sourceId: "skills.codex",
        description: "Zeta things.",
      }),
      item({
        id: "s:manual",
        kind: "skill",
        name: "manual",
        scope: "global",
        status: "byName",
        sourceId: "skills.codex",
      }),
      item({
        id: "s:muted",
        kind: "skill",
        name: "muted",
        scope: "global",
        status: "offByName",
        sourceId: "skills.codex",
      }),
      item({
        id: "s:anchor",
        kind: "skill",
        name: "anchor",
        scope: "repo",
        status: "listed",
        sourceId: "skills.repo.0",
        entityId: "codex:skill:anchor",
      }),
      item({
        id: "h:stop",
        kind: "hook",
        name: "Stop",
        scope: "global",
        status: "on",
        sourceId: "hooks.user",
      }),
      item({
        id: "d:root",
        kind: "memory",
        name: "harbor/AGENTS.md",
        scope: "repo",
        status: "sent",
        sourceId: "docs.chain.0",
        path: "/work/harbor/AGENTS.md",
      }),
      item({
        id: "d:api",
        kind: "memory",
        name: "harbor/apps/api/AGENTS.md",
        scope: "repo",
        status: "offPath",
        sourceId: "docs.offpath",
      }),
    ],
  };
}
