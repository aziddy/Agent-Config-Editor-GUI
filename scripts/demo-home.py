#!/usr/bin/env python3
r"""Build an invented home folder for screenshots of Agent Config Editor.

Everything in it is made up: names, paths, text and sessions. It is sized like a busy setup
(hundreds of skills and memory files, over a hundred projects, about a hundred Codex sessions),
so every page has something to show. Build it, then start the app with HOME pointing at it:

    pnpm dev:static:prepare
    python3 scripts/demo-home.py
    env -u CODEX_HOME -u CODEX_SQLITE_HOME HOME=/private/tmp/ace-demo-home \
        src-tauri/target/debug/agent-config-editor -AppleInterfaceStyle Dark

The app then treats that folder as the home folder, so edits made in it stay there. Unlike
ACE_HOME, HOME shows no "Sandbox home" badge. It also hides the system's appearance setting,
which is why dark mode is passed in.

The default folder sits outside the repository, so full paths in screenshots name no real user.
Each run rebuilds the folder from scratch. Content is the same every run; session times follow
today's date.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import shutil
import sqlite3
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

MARKER = ".ace-demo-home"
DEFAULT_OUT = "/private/tmp/ace-demo-home" if sys.platform == "darwin" else "/tmp/ace-demo-home"
CLI_VERSION = "0.180.0"

rng = random.Random(20261218)


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def write_json(path: Path, value) -> None:
    write(path, json.dumps(value, indent=2) + "\n")


def pick(items, k=None):
    return rng.choice(items) if k is None else rng.sample(items, k)


def toml_str(value: str) -> str:
    return json.dumps(value)


# ---------------------------------------------------------------------------
# Words
# ---------------------------------------------------------------------------

VERBS = {
    "review": "Review {n} for common mistakes and suggest concrete fixes.",
    "draft": "Draft {n} from recent commits and linked issues.",
    "audit": "Audit {n} against the team checklist and list what fails.",
    "triage": "Triage {n} by grouping duplicates, labelling them and proposing owners.",
    "sync": "Keep {n} in sync between the code and the docs.",
    "explain": "Explain {n} in plain language with a short example.",
    "trace": "Trace {n} end to end and report where the time goes.",
    "clean": "Clean up {n} by removing dead entries and fixing formatting.",
    "plan": "Plan changes to {n} as small, reviewable steps.",
    "test": "Write focused tests for {n} and run them.",
    "bump": "Update {n} to the latest compatible versions and note breaking changes.",
    "summarize": "Summarize {n} for a busy reader in five bullets.",
}

NOUNS = {
    "release": "release notes",
    "changelog": "the changelog",
    "migration": "database migrations",
    "schema": "the API schema",
    "invoice": "invoice templates",
    "pdf": "PDF exports",
    "csv": "CSV imports",
    "docs": "the docs site",
    "issue": "tracker issues",
    "pr": "pull requests",
    "incident": "incident reports",
    "deps": "dependencies",
    "bundle": "the web bundle",
    "theme": "theme tokens",
    "fixtures": "test fixtures",
    "logs": "service logs",
    "metrics": "dashboards and metrics",
    "query": "slow SQL queries",
    "flags": "feature flags",
    "copy": "product copy",
    "icons": "the icon set",
    "emails": "transactional emails",
    "webhooks": "webhook handlers",
    "jobs": "background jobs",
    "cache": "cache keys",
    "locale": "translations",
    "sitemap": "the sitemap",
    "pricing": "pricing pages",
    "onboarding": "onboarding flows",
    "a11y": "accessibility issues",
    "perf": "performance budgets",
    "api": "API endpoints",
    "auth": "sign-in flows",
    "billing": "billing code",
    "search": "search ranking",
    "mobile": "the mobile app",
    "infra": "infrastructure config",
    "ci": "CI pipelines",
}

WHEN = [
    "Use when preparing a release.",
    "Use before opening a pull request.",
    "Use when a teammate asks for a quick overview.",
    "Use after a large merge.",
    "Use when CI turns red.",
    "Use at the start of a new task.",
    "Use when the user mentions it by name.",
    "Use during weekly maintenance.",
]

OWNERS = ["platform", "web", "mobile", "data", "design-systems", "infra", "growth", "docs"]

SECTIONS = {
    "Layout": [
        "apps/ holds deployable apps; packages/ holds shared code.",
        "services/ holds the back-end services, one folder each.",
        "Shared types live in packages/api-client.",
        "Put one-off scripts in tools/, never in an app.",
        "Generated files go in dist/ and are never committed.",
    ],
    "Build": [
        "Use pnpm; the lockfile is pnpm-lock.yaml.",
        "Build one app with pnpm build --filter <name>.",
        "Keep the web bundle under 300 KB; CI fails above that.",
        "Ask before adding a new dependency.",
        "Run pnpm lint and pnpm typecheck before pushing.",
    ],
    "Tests": [
        "Run the narrowest test that covers your change before the full suite.",
        "Mock the network in unit tests; integration tests use the local stack.",
        "Every bug fix comes with a test that failed before it.",
        "Keep fixtures small and next to the test that uses them.",
        "Don't retry a flaky test; find out why it's flaky.",
    ],
    "Conventions": [
        "Prefer small pure functions over classes with state.",
        "Store times in UTC and convert only for display.",
        "Store money in minor units as integers.",
        "Every exported function in packages/ needs a doc comment.",
        "Document every environment variable in docs/env.md.",
    ],
    "Release": [
        "Update CHANGELOG.md in the same pull request as the change.",
        "Release notes go out on Thursdays.",
        "Tag releases from main only, after CI is green.",
        "Do not change public API types without a deprecation note.",
        "Feature flags default to off and are removed after two releases.",
    ],
    "Pull requests": [
        "Keep pull requests under 400 changed lines; split larger work.",
        "Name branches type/short-description, for example fix/cart-total.",
        "Write commit messages in the imperative mood.",
        "Explain why in the description; the diff already shows what.",
        "Add a screenshot when the change is visible.",
    ],
    "Data": [
        "Database migrations must be reversible and finish in under a minute.",
        "Use the query builder; raw SQL needs a comment explaining why.",
        "Never run migrations against the shared dev database without asking.",
        "Add an index with every new foreign key.",
        "Backfills run in batches of 500 rows.",
    ],
    "Front end": [
        "Use the design tokens instead of raw colours or spacing values.",
        "Prefer composition over inheritance in UI components.",
        "Keep components under 200 lines; extract hooks for logic.",
        "Every interactive element needs a visible focus state.",
        "User-facing text goes through locales/*.json, never inline.",
    ],
    "Services": [
        "Log with the shared logger; never print to stdout.",
        "Put new endpoints behind the rate limiter middleware.",
        "Background jobs must be idempotent; they can run twice.",
        "Set a timeout on every outgoing request.",
        "Retry with backoff, and give up after five attempts.",
    ],
    "Local setup": [
        "Copy .env.example to .env; it works as is.",
        "Start the local stack with pnpm dev.",
        "The web app runs on port 5173 and the API on port 4000.",
        "Reset the local database with pnpm db:reset.",
        "Node 24 or newer is required.",
    ],
    "Troubleshooting": [
        "If types look stale, run pnpm typecheck --force.",
        "If the API won't start, check that Postgres is running.",
        "Service logs are in tmp/logs, one file per service.",
        "Clear the build cache with pnpm clean before reporting a build bug.",
        "Checkout tests are slow on battery power; plug in first.",
    ],
    "Security": [
        "Keep secrets in the vault; .env files are for local overrides only.",
        "Never log tokens, emails or full card numbers.",
        "Validate every upload's size and type on the server.",
        "Check permissions in the service, not only in the UI.",
        "Escape user text in emails and PDFs.",
    ],
}

RULES = [rule for rules in SECTIONS.values() for rule in rules]

MEMORY_NOTES = [
    "The checkout tests are flaky on slow machines; rerun with --retries=2 before digging in.",
    "The team prefers small pull requests, one concern each.",
    "Staging resets every Monday at 06:00 UTC.",
    "Use pnpm, not npm; the lockfile is pnpm-lock.yaml.",
    "The billing service owns invoice numbering; never generate numbers elsewhere.",
    "Design tokens come from packages/ui/tokens.json.",
    "The docs site deploys from the main branch only.",
    "Ask before running migrations against the shared dev database.",
    "Search ranking experiments live behind the ranking_v2 flag.",
    "The mobile app pins the API client to a released version.",
    "Errors from the image service are retried three times with backoff.",
    "Release notes go out on Thursdays.",
    "The weekly digest email is rendered from templates/digest.mjml.",
    "Load tests run against perf.example.test, never production.",
    "The sync worker processes at most 500 records per batch.",
    "Prefer rg over grep in this repository; it skips build output.",
]

PROJECT_A = [
    "amber", "atlas", "birch", "cobalt", "comet", "coral", "delta", "ember", "fern", "flint",
    "garnet", "harbor", "hazel", "indigo", "iris", "juniper", "kestrel", "lagoon", "lumen",
    "maple", "meadow", "nimbus", "nova", "onyx", "orbit", "pebble", "pine", "prairie", "quartz",
    "raven", "ridge", "sable", "sage", "summit", "tidal", "timber", "umber", "velvet", "willow",
    "zephyr",
]
PROJECT_B = [
    "api", "web", "app", "docs", "worker", "admin", "mobile", "sdk", "cli", "infra", "site",
    "studio", "sync", "billing", "search", "ui", "data", "gateway",
]

TASKS = [
    ("Fix flaky checkout test in apps/web", "apps/web"),
    ("Add retry with backoff to the billing webhook", "services/billing"),
    ("Speed up the orders query on the admin dashboard", "apps/admin"),
    ("Move feature flags to the new config loader", "packages/config"),
    ("Write release notes for 4.12", "."),
    ("Investigate 502s from the image service", "services/images"),
    ("Add dark mode tokens to packages/ui", "packages/ui"),
    ("Migrate the invoices table to minor units", "packages/db"),
    ("Clean up unused translation keys", "apps/web"),
    ("Review PR 1482: search ranking tweaks", "services/search"),
    ("Set up preview deploys for the docs site", "apps/docs"),
    ("Update TypeScript and fix the new errors", "."),
    ("Add keyboard shortcuts to the editor", "apps/web"),
    ("Trace the slow cold start on mobile", "apps/mobile"),
    ("Draft the incident report for the queue backlog", "services/jobs"),
    ("Split the API client into smaller modules", "packages/api-client"),
    ("Add CSV export to the reports page", "apps/admin"),
    ("Fix the timezone bug in weekly digest emails", "services/email"),
    ("Profile memory use in the sync worker", "services/sync"),
    ("Document the deploy checklist", "docs"),
    ("Add rate limiting to the public search endpoint", "services/search"),
    ("Replace moment with date-fns in apps/web", "apps/web"),
    ("Make the pricing table responsive", "apps/site"),
    ("Add an audit log for admin actions", "apps/admin"),
    ("Fix N+1 queries in the projects list", "services/api"),
    ("Add contract tests for the payments client", "packages/payments"),
    ("Shrink the web bundle below 300 KB", "apps/web"),
    ("Explain how cache invalidation works in the gateway", "services/gateway"),
    ("Port the onboarding checklist to the new design", "apps/web"),
    ("Add pagination to the webhooks API", "services/api"),
    ("Fix focus order in the settings dialog", "packages/ui"),
    ("Backfill missing invoice PDFs", "services/billing"),
    ("Plan the move from REST to typed RPC", "."),
    ("Add Storybook stories for form inputs", "packages/ui"),
    ("Investigate duplicate emails after retries", "services/email"),
    ("Upgrade the CI runners and cache pnpm", ".github"),
    ("Translate the onboarding flow into German", "apps/web"),
    ("Add a health check endpoint to the sync worker", "services/sync"),
    ("Write a migration guide for the v5 SDK", "docs"),
    ("Harden the file upload size limits", "services/api"),
]

COMMANDS = [
    ("git status --short", " M apps/web/src/checkout/Cart.tsx\n M apps/web/src/checkout/cart.test.ts\n"),
    ("git diff --stat", " apps/web/src/checkout/Cart.tsx      | 14 +++++++++-----\n apps/web/src/checkout/cart.test.ts |  9 +++++++--\n 2 files changed, 16 insertions(+), 7 deletions(-)\n"),
    ("pnpm test --filter web -- checkout", " ✓ src/checkout/cart.test.ts (12 tests) 412ms\n\n Test Files  1 passed (1)\n      Tests  12 passed (12)\n"),
    ("pnpm lint", "Checked 412 files in 188ms. No fixes applied.\n"),
    ("pnpm typecheck", ""),
    ("rg -n \"retryWithBackoff\" services/billing", "services/billing/src/webhook.ts:41:  return retryWithBackoff(() => deliver(event), { attempts: 5 });\nservices/billing/src/retry.ts:7:export async function retryWithBackoff<T>(\n"),
    ("sed -n 1,60p services/billing/src/webhook.ts", "import { deliver } from \"./deliver\";\nimport { retryWithBackoff } from \"./retry\";\n\nexport async function onEvent(event: BillingEvent) {\n  if (!event.id) return;\n  return retryWithBackoff(() => deliver(event), { attempts: 5 });\n}\n"),
    ("cargo test -p sync-worker", "running 38 tests\n......................................\ntest result: ok. 38 passed; 0 failed; 0 ignored\n"),
    ("ls packages", "api-client\nconfig\ndb\npayments\nui\n"),
    ("pnpm build --filter docs", "vite v6.2.0 building for production...\n✓ 214 modules transformed.\ndist/index.html  1.2 kB\n✓ built in 3.41s\n"),
    ("git log --oneline -5", "a41c2e9 Cache pnpm store in CI\n7d0b3f1 Fix cart total rounding\n19e8c22 Add CSV export\n0c5f6aa Bump vite\n5b7e901 Split API client\n"),
    ("node scripts/bundle-size.mjs", "apps/web: 284.1 KB (limit 300 KB)\napps/site: 121.7 KB (limit 150 KB)\n"),
]

MCP_CALLS = [
    ("docs", "search", {"query": "retry policy webhooks"}, "3 results: Webhooks guide, Retry policy, Billing events."),
    ("tracker", "get_issue", {"id": "ACO-1482"}, "{\"id\":\"ACO-1482\",\"title\":\"Search ranking tweaks\",\"state\":\"In review\"}"),
    ("tracker", "list_issues", {"label": "flaky-test"}, "4 open issues with label flaky-test."),
    ("postgres", "query", {"sql": "select count(*) from invoices where total_minor is null"}, "count\n-----\n0\n"),
    ("browser", "screenshot", {"url": "http://localhost:5173/settings"}, "Saved screenshot (1280×800)."),
    ("metrics", "timeseries", {"metric": "http_5xx", "service": "images", "window": "24h"}, "Peak 41/min at 03:10 UTC; baseline 2/min."),
]

ANSWERS = [
    "Done. The test was racing the cart total animation; it now waits for the settled state. All 12 checkout tests pass three runs in a row.",
    "The webhook now retries up to five times with exponential backoff and jitter. I added two tests for the give-up path.",
    "The query was missing an index on (account_id, created_at). With the new migration the dashboard loads in 180 ms instead of 2.4 s.",
    "I moved the flags to the config loader and kept the old names as aliases for one release.",
    "Release notes are in docs/releases/4.12.md, grouped by area, with the two breaking changes at the top.",
    "The 502s come from the image service timing out on large PNGs. I raised the timeout for uploads over 5 MB and added a metric.",
]

# ---------------------------------------------------------------------------
# Builders
# ---------------------------------------------------------------------------


def markdown_doc(title: str, sections: int, bullets: int) -> str:
    parts = [f"# {title}\n"]
    names = list(SECTIONS)
    for name in sorted(pick(names, sections), key=names.index):
        parts.append(f"\n## {name}\n\n")
        parts.extend(f"- {rule}\n" for rule in pick(SECTIONS[name], min(bullets, len(SECTIONS[name]))))
    return "".join(parts)


def skill_md(name: str, description: str, extra: str = "", metadata: dict | None = None) -> str:
    head = [f"name: {name}", f"description: {description}"]
    if extra:
        head.append(extra)
    if metadata:
        head.append("metadata:")
        head.extend(f"  {key}: {toml_str(str(value))}" for key, value in metadata.items())
    steps = "\n".join(f"{i}. {rule}" for i, rule in enumerate(pick(RULES, 4), 1))
    title = name.replace("-", " ").capitalize()
    return f"---\n{chr(10).join(head)}\n---\n\n# {title}\n\n{description}\n\n## Steps\n\n{steps}\n"


class Skills:
    """Unique skill names with matching descriptions."""

    def __init__(self) -> None:
        pairs = [(f"{noun}-{verb}", noun, verb) for noun in NOUNS for verb in VERBS]
        rng.shuffle(pairs)
        self.pairs = pairs

    def take(self) -> tuple[str, str]:
        name, noun, verb = self.pairs.pop()
        return name, f"{VERBS[verb].format(n=NOUNS[noun])} {pick(WHEN)}"


def metadata() -> dict | None:
    if rng.random() < 0.45:
        return None
    meta = {"owner": pick(OWNERS), "version": f"{rng.randint(1, 3)}.{rng.randint(0, 9)}"}
    if rng.random() < 0.4:
        meta["app-to-run-in"] = pick(["terminal", "editor", "browser"])
    return meta


def slug(path: Path) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def uuid7(at: datetime) -> str:
    ms = int(at.timestamp() * 1000)
    rand = rng.getrandbits(74)
    hex_ms = f"{ms:012x}"
    a = rand >> 62
    b = (rand >> 48) & 0x3FFF
    c = rand & ((1 << 48) - 1)
    return f"{hex_ms[:8]}-{hex_ms[8:]}-7{a:03x}-{0x8000 | b:04x}-{c:012x}"


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------


def make_projects(home: Path) -> list[Path]:
    # The main project sorts first, so the Load map opens on it.
    names = ["acorn"]
    for a in PROJECT_A:
        for b in PROJECT_B:
            names.append(f"{a}-{b}")
    head, rest = names[:1], names[1:]
    rng.shuffle(rest)
    chosen = head + rest[:135]
    roots = []
    for i, name in enumerate(chosen):
        folder = "code" if i < 90 else ("clients" if i < 115 else "sandbox")
        root = home / folder / name
        write(root / ".git" / "HEAD", "ref: refs/heads/main\n")
        write(root / "README.md", f"# {name}\n\nInvented project for screenshots.\n")
        if i > 0 and rng.random() < 0.6:
            write(root / "AGENTS.md", markdown_doc(name, 3, 4))
        if i > 0 and rng.random() < 0.35:
            write(root / "CLAUDE.md", "@AGENTS.md\n\n" + markdown_doc("Claude notes", 1, 3))
        roots.append(root)
    return roots


def make_main_project(root: Path, skills: Skills) -> None:
    write(root / "AGENTS.md", markdown_doc("Acorn", 12, 5))
    write(root / "CLAUDE.md", "@AGENTS.md\n\n" + markdown_doc("Claude Code in Acorn", 2, 4))
    write(
        root / ".codex/config.toml",
        "# Shared Codex settings for everyone working in Acorn.\n"
        'developer_instructions = """\n'
        "You are working in Acorn, a pnpm monorepo. Read AGENTS.md first.\n"
        "Run the narrowest test that covers a change, then pnpm lint and pnpm typecheck.\n"
        "Never touch packages/db/migrations without asking.\n"
        '"""\nmodel_reasoning_effort = "high"\n\n'
        "[mcp_servers.acorn-db]\n"
        'command = "pnpm"\nargs = ["--silent", "db:mcp"]\n',
    )
    write_json(
        root / ".codex/hooks.json",
        {"hooks": {"PostToolUse": [{"matcher": "apply_patch", "hooks": [{"type": "command", "command": "pnpm --silent format:changed"}]}]}},
    )
    for _ in range(13):
        name, description = skills.take()
        write(root / ".agents/skills" / name / "SKILL.md", skill_md(name, description, metadata=metadata()))
    for _ in range(6):
        name, description = skills.take()
        write(root / ".claude/skills" / name / "SKILL.md", skill_md(name, description, metadata=metadata()))
    for i, rule in enumerate(["testing", "migrations", "ui-components", "api-design", "security", "copy"]):
        paths = ""
        if i % 2 == 1:
            paths = f"---\npaths:\n  - \"{pick(['packages/db/**', 'apps/web/**', 'services/**', 'packages/ui/**'])}\"\n---\n\n"
        write(root / ".claude/rules" / f"{rule}.md", paths + markdown_doc(rule.replace("-", " ").capitalize(), 1, 4))
    write_json(
        root / ".claude/settings.json",
        {
            "permissions": {"allow": ["Bash(pnpm test:*)", "Bash(pnpm lint)", "Bash(git diff:*)"]},
            "enabledPlugins": {"frontend-kit@team-plugins": True},
            "hooks": {
                "PostToolUse": [{"matcher": "Edit|Write", "hooks": [{"type": "command", "command": "pnpm --silent format:changed"}]}],
                "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "scripts/guard-commands.sh"}]}],
                "Stop": [{"hooks": [{"type": "command", "command": "scripts/notify-done.sh"}]}],
                "SessionStart": [{"matcher": "startup|compact", "hooks": [{"type": "command", "command": "scripts/print-context.sh"}]}],
            },
        },
    )
    for name, text in [
        ("review-pr", "Review the current branch against main and list real problems only."),
        ("ship-notes", "Write release notes for the commits since the last tag."),
        ("db-check", "Check pending migrations for locking statements."),
    ]:
        write(root / ".claude/commands" / f"{name}.md", f"---\ndescription: {text}\n---\n\n{text}\n")
    write_json(
        root / ".mcp.json",
        {
            "mcpServers": {
                "acorn-api": {"type": "http", "url": "http://localhost:4000/mcp"},
                "preview": {"command": "pnpm", "args": ["--silent", "preview:mcp"]},
                "storybook-docs": {"command": "pnpm", "args": ["--silent", "ui:mcp"]},
            }
        },
    )
    # Nested instruction files: the Load map lists those on the start path and the rest.
    areas = ["apps", "packages", "services", "tools", "docs"]
    count = 0
    for area in areas:
        for j in range(16):
            name = f"{pick(list(NOUNS))}-{j}"
            folder = root / area / name
            write(folder / "AGENTS.md", markdown_doc(f"{area}/{name}", 2, 3))
            count += 1
            if rng.random() < 0.6:
                write(folder / "CLAUDE.md", "@AGENTS.md\n")
                count += 1
            for sub in ["src", "tests", "scripts"]:
                if rng.random() < 0.55:
                    write(folder / sub / "AGENTS.md", markdown_doc(f"{area}/{name}/{sub}", 1, 3))
                    count += 1


# ---------------------------------------------------------------------------
# Codex
# ---------------------------------------------------------------------------


def make_codex(home: Path, projects: list[Path], skills: Skills, acorn: Path) -> None:
    codex = home / ".codex"
    write(codex / "AGENTS.md", markdown_doc("Personal defaults", 3, 4))

    disabled, by_name = [], []
    for i in range(50):
        name, description = skills.take()
        write(codex / "skills" / name / "SKILL.md", skill_md(name, description, metadata=metadata()))
        if i % 9 == 4:
            disabled.append(name)
        elif i % 4 == 1:
            by_name.append(name)
            write(codex / "skills" / name / "agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n")
    write(codex / "skills/.system/.codex-system-skills.marker", "")
    for name, description in [
        ("skill-creator", "Create or update a skill."),
        ("skill-installer", "Install skills from a catalog or a repository."),
        ("plan-writer", "Write a step-by-step plan before large changes."),
        ("image-gen", "Generate or edit images."),
        ("doc-reader", "Read PDFs, spreadsheets and slides."),
        ("web-research", "Search the web and cite sources."),
        ("code-review", "Review a diff for bugs."),
    ]:
        write(codex / "skills/.system" / name / "SKILL.md", skill_md(name, description))

    agents = home / ".agents/skills"
    for i in range(58):
        name, description = skills.take()
        extra = "disable-model-invocation: true" if i % 5 == 2 else ""
        write(agents / name / "SKILL.md", skill_md(name, description, extra, metadata()))
        if i % 6 == 3:
            write(agents / name / "agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n")
        if i % 10 == 7:
            disabled.append(name)

    write(
        codex / "agents/release-captain.toml",
        'name = "release-captain"\ndescription = "Prepares a release: notes, version bump and checklist."\n'
        'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\n'
        'developer_instructions = """\nPrepare the release step by step. Ask before tagging.\n"""\n',
    )

    events = [
        "PreToolUse", "PostToolUse", "PermissionRequest", "UserPromptSubmit", "Stop", "SessionStart",
        "SessionEnd", "PreCompact", "PostCompact", "SubagentStart", "SubagentStop", "Interrupt",
    ]
    hooks = {}
    for event in events:
        group = {"hooks": [{"type": "command", "command": f"~/.codex/hooks/{event[0].lower() + event[1:]}.sh", "timeout": 10}]}
        if event == "SessionStart":
            group["matcher"] = "startup|resume|compact"
        hooks[event] = [group]
    write_json(codex / "hooks.json", {"hooks": hooks})
    for event in events:
        write(codex / "hooks" / f"{event[0].lower() + event[1:]}.sh", "#!/bin/sh\nexit 0\n")

    # Plugins in a local marketplace cache.
    plugin_names = [
        "release-kit", "db-tools", "design-kit", "qa-suite", "docs-kit", "observability",
        "mobile-kit", "security-scan", "data-tools", "api-kit", "infra-kit",
    ]
    plugin_lines = []
    for i, plugin in enumerate(plugin_names):
        base = codex / "plugins/cache/team-tools" / plugin / "1.4.0"
        manifest = {
            "name": plugin,
            "version": "1.4.0",
            "description": f"{plugin.replace('-', ' ').capitalize()} for everyday work.",
            "author": {"name": "Tools team"},
            "skills": "./skills/",
            "interface": {"displayName": plugin.replace("-", " ").title()},
        }
        for _ in range(2 + (i % 3)):
            name, description = skills.take()
            write(base / "skills" / name / "SKILL.md", skill_md(name, description, metadata=metadata()))
        if plugin in ("observability", "db-tools"):
            manifest["mcpServers"] = "./.mcp.json"
            server = "metrics" if plugin == "observability" else "schema-browser"
            write_json(base / ".mcp.json", {server: {"command": "npx", "args": ["-y", f"{server}-mcp"]}})
        if plugin in ("release-kit", "qa-suite"):
            command = "cut-release" if plugin == "release-kit" else "smoke"
            write(base / "commands" / f"{command}.md", f"---\ndescription: Run {command}.\n---\n\nRun {command}.\n")
        write_json(base / ".codex-plugin/plugin.json", manifest)
        plugin_lines.append(f'[plugins."{plugin}@team-tools"]\nenabled = {"false" if i in (5, 9) else "true"}\n')

    automations = [
        ("Morning triage", "Triage new issues labelled needs-triage and propose owners.", "ACTIVE", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30"),
        ("Dependency check", "List outdated dependencies and open one PR per major update.", "ACTIVE", "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0"),
        ("Flaky test report", "Find tests that failed and then passed on retry this week.", "ACTIVE", "FREQ=WEEKLY;BYDAY=FR;BYHOUR=15;BYMINUTE=0"),
        ("Release notes draft", "Draft release notes from merged pull requests.", "ACTIVE", "FREQ=WEEKLY;BYDAY=TH;BYHOUR=10;BYMINUTE=0"),
        ("Bundle size watch", "Compare bundle sizes with last week and flag growth over 5%.", "ACTIVE", "FREQ=DAILY;BYHOUR=7;BYMINUTE=0"),
        ("Docs link check", "Check the docs site for broken links.", "PAUSED", "FREQ=WEEKLY;BYDAY=SU;BYHOUR=6;BYMINUTE=0"),
        ("Stale branch cleanup", "List branches with no commits for 60 days.", "ACTIVE", "FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0"),
        ("Error budget summary", "Summarize the error budget for each service.", "ACTIVE", "FREQ=WEEKLY;BYDAY=MO;BYHOUR=10;BYMINUTE=0"),
        ("Translation gaps", "Find user-facing strings missing translations.", "PAUSED", "FREQ=WEEKLY;BYDAY=WE;BYHOUR=11;BYMINUTE=0"),
        ("Security advisories", "Check new advisories for our dependencies.", "ACTIVE", "FREQ=DAILY;BYHOUR=6;BYMINUTE=30"),
        ("Weekly changelog", "Summarize merged work for the team channel.", "ACTIVE", "FREQ=WEEKLY;BYDAY=FR;BYHOUR=16;BYMINUTE=0"),
        ("Migration review", "Review pending database migrations for risky statements.", "PAUSED", "FREQ=WEEKLY;BYDAY=TU;BYHOUR=14;BYMINUTE=0"),
    ]
    for i, (name, prompt, status, rrule) in enumerate(automations):
        auto_id = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
        folder = codex / "automations" / auto_id
        project = projects[i % 7]
        write(
            folder / "automation.toml",
            f'version = 1\nid = "{auto_id}"\nkind = "cron"\nname = {toml_str(name)}\nprompt = {toml_str(prompt)}\n'
            f'status = "{status}"\nrrule = "RRULE:{rrule}"\nmodel = "gpt-6.3-astra"\nreasoning_effort = "medium"\n'
            f'execution_environment = "{"worktree" if i % 2 else "local"}"\n'
            f'target = {{ type = "project", project_id = "local-{i:032x}" }}\ncwds = [{toml_str(str(project))}]\n'
            f"created_at = {1790000000000 + i * 86400000}\nupdated_at = {1795000000000 + i * 86400000}\n",
        )
        if i not in (5, 8, 11):
            write(folder / "memory.md", "# Memory\n\n" + "".join(f"- {note}\n" for note in pick(MEMORY_NOTES, 3)))

    memories = codex / "memories"
    write(memories / "MEMORY.md", "# Memory\n\n" + "".join(f"- {note}\n" for note in pick(MEMORY_NOTES, 8)))
    write(memories / "memory_summary.md", "# Summary\n\n" + "".join(f"- {note}\n" for note in pick(MEMORY_NOTES, 5)))
    write(memories / "raw_memories.md", "# Raw memories\n\n" + "".join(f"- {note}\n" for note in pick(MEMORY_NOTES, 12)))
    for i in range(55):
        task, _ = TASKS[i % len(TASKS)]
        name = re.sub(r"[^a-z0-9]+", "-", task.lower()).strip("-")[:48]
        write(
            memories / "rollout_summaries" / f"2026-{11 + i // 40:02d}-{1 + i % 28:02d}-{name}.md",
            f"# {task}\n\n" + "".join(f"- {note}\n" for note in pick(MEMORY_NOTES, 3)),
        )

    trusted = projects[:80]
    lines = [
        "# Invented settings for screenshots.",
        'model = "gpt-6.3-astra"',
        'model_reasoning_effort = "high"',
        'plan_mode_reasoning_effort = "xhigh"',
        'model_reasoning_summary = "concise"',
        'model_verbosity = "medium"',
        'review_model = "gpt-6.2-sol"',
        'approval_policy = "on-request"',
        'sandbox_mode = "workspace-write"',
        'web_search = "cached"',
        'file_opener = "cursor"',
        "model_auto_compact_token_limit = 220000",
        "tool_output_token_limit = 12000",
        "project_doc_max_bytes = 49152",
        'project_doc_fallback_filenames = ["CLAUDE.md"]',
        "check_for_update_on_startup = false",
        "",
        "[sandbox_workspace_write]",
        "network_access = true",
        "",
        "[agents]",
        "max_concurrent_threads_per_session = 4",
        'default_subagent_reasoning_effort = "medium"',
        "",
        "[history]",
        'persistence = "save-all"',
        "",
        "[memories]",
        "generate_memories = true",
        "use_memories = true",
        "",
        "[tui]",
        'status_line = ["model-with-reasoning", "context-remaining", "git-branch"]',
        "notifications = true",
        "animations = false",
        "",
        "[features]",
        "hooks = true",
        "",
        "[profiles.quick]",
        'model = "gpt-6-luna"',
        'model_reasoning_effort = "low"',
        "",
        "[mcp_servers.docs]",
        'url = "https://docs.example.test/mcp"',
        'bearer_token_env_var = "DOCS_TOKEN"',
        "",
        "[mcp_servers.tracker]",
        'command = "npx"',
        'args = ["-y", "tracker-mcp", "--stdio"]',
        "startup_timeout_sec = 30",
        "",
        "[mcp_servers.postgres]",
        'command = "npx"',
        'args = ["-y", "postgres-mcp", "postgres://localhost/acorn_dev"]',
        "",
        "[mcp_servers.browser]",
        'command = "npx"',
        'args = ["-y", "browser-mcp"]',
        "tool_timeout_sec = 120",
        "",
        "[mcp_servers.search]",
        'url = "https://search.example.test/mcp"',
        "enabled = false",
        "",
        "[mcp_servers.calendar]",
        'command = "calendar-mcp"',
        "",
    ]
    lines.extend(plugin_lines)
    lines.append("[marketplaces.team-tools]")
    lines.append('source_type = "local"')
    lines.append(f"source = {toml_str(str(home / 'marketplaces/team-tools'))}")
    lines.append("")
    for root in trusted:
        lines.append(f"[projects.{toml_str(str(root))}]")
        lines.append('trust_level = "trusted"')
        lines.append("")
    for name in disabled:
        lines.append("[[skills.config]]")
        lines.append(f"name = {toml_str(name)}")
        lines.append("enabled = false")
        lines.append("")
    write(codex / "config.toml", "\n".join(lines))
    (codex / "config.toml").chmod(0o600)
    (home / "marketplaces/team-tools").mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Claude Code
# ---------------------------------------------------------------------------


def make_claude(home: Path, projects: list[Path], skills: Skills, acorn: Path) -> None:
    claude = home / ".claude"
    write(claude / "CLAUDE.md", markdown_doc("How I like to work", 3, 4) + "\nSee @notes/style.md for writing style.\n")
    write(claude / "notes/style.md", markdown_doc("Writing style", 2, 3))
    for i, rule in enumerate(["git", "testing", "typescript", "rust", "docs", "reviews", "sql", "css", "python", "security", "commits", "naming"]):
        paths = f"---\npaths:\n  - \"**/*.{ {'typescript': 'ts', 'rust': 'rs', 'sql': 'sql', 'css': 'css', 'python': 'py'}.get(rule, 'md') }\"\n---\n\n" if rule in ("typescript", "rust", "sql", "css", "python") else ""
        write(claude / "rules" / f"{rule}.md", paths + markdown_doc(rule.capitalize(), 1, 4))

    for i in range(35):
        name, description = skills.take()
        extra = "disable-model-invocation: true" if i % 6 == 2 else ""
        write(claude / "skills" / name / "SKILL.md", skill_md(name, description, extra, metadata()))

    write(
        claude / "agents/code-reviewer.md",
        "---\nname: code-reviewer\ndescription: Reviews a diff and reports real bugs only.\ntools:\n  - Read\n  - Grep\n  - Bash\nmodel: opus\n---\n\nReview the diff carefully. Report each bug with file and line.\n",
    )
    for name, text in [
        ("standup", "Summarize what I did yesterday from git log and merged PRs."),
        ("explain", "Explain the selected code to a new teammate."),
        ("todo", "List TODO comments added on this branch."),
        ("pr", "Open a pull request for the current branch."),
        ("bench", "Run the benchmarks and compare with main."),
    ]:
        write(claude / "commands" / f"{name}.md", f"---\ndescription: {text}\n---\n\n{text}\n")

    for i in range(5):
        write(claude / "agent-memory/code-reviewer" / f"notes-{i + 1}.md", "# Notes\n\n" + "".join(f"- {n}\n" for n in pick(MEMORY_NOTES, 3)))

    user_events = {
        "PreToolUse": {"matcher": "Bash", "hooks": [{"type": "command", "command": "~/.claude/hooks/guard.sh"}]},
        "PostToolUse": {"matcher": "Edit|Write", "hooks": [{"type": "command", "command": "~/.claude/hooks/format.sh"}]},
        "Notification": {"hooks": [{"type": "command", "command": "~/.claude/hooks/notify.sh"}]},
        "Stop": {"hooks": [{"type": "command", "command": "~/.claude/hooks/done.sh"}]},
        "SubagentStop": {"hooks": [{"type": "command", "command": "~/.claude/hooks/done.sh"}]},
        "SessionStart": {"matcher": "compact", "hooks": [{"type": "command", "command": "~/.claude/hooks/reload-context.sh"}]},
        "SessionEnd": {"hooks": [{"type": "command", "command": "~/.claude/hooks/log-session.sh"}]},
        "UserPromptSubmit": {"hooks": [{"type": "command", "command": "~/.claude/hooks/prompt-tags.sh"}]},
        "PreCompact": {"matcher": "auto", "hooks": [{"type": "command", "command": "~/.claude/hooks/save-notes.sh"}]},
        "PostCompact": {"hooks": [{"type": "command", "command": "~/.claude/hooks/log-compact.sh"}]},
    }
    plugins = [
        "review-tools", "commit-helpers", "frontend-kit", "test-runner", "doc-writer",
        "notebook-tools", "infra-helpers", "pdf-kit", "sql-helpers", "issue-tools",
    ]
    write_json(
        claude / "settings.json",
        {
            "model": "opus",
            "env": {"PNPM_HOME": "~/.local/share/pnpm"},
            "permissions": {"allow": ["Bash(git status)", "Bash(pnpm test:*)", "Read(~/code/**)"]},
            "hooks": {event: [group] for event, group in user_events.items()},
            "enabledPlugins": {f"{p}@team-plugins": i not in (3, 7) for i, p in enumerate(plugins)},
        },
    )
    for script in ["guard", "format", "notify", "done", "reload-context", "log-session", "prompt-tags", "save-notes", "log-compact"]:
        write(claude / "hooks" / f"{script}.sh", "#!/bin/sh\nexit 0\n")

    marketplace = claude / "plugins/marketplaces/team-plugins"
    catalog, installed = [], {}
    for i, plugin in enumerate(plugins):
        base = claude / "plugins/cache/team-plugins" / plugin / "2.1.0"
        write_json(base / ".claude-plugin/plugin.json", {"name": plugin, "version": "2.1.0", "description": f"{plugin.replace('-', ' ').capitalize()}."})
        for _ in range(2):
            name, description = skills.take()
            write(base / "skills" / name / "SKILL.md", skill_md(name, description, metadata=metadata()))
        if plugin == "issue-tools":
            write_json(base / ".mcp.json", {"issues": {"type": "http", "url": "https://issues.example.test/mcp"}})
        if plugin in ("commit-helpers", "review-tools"):
            command = "commit" if plugin == "commit-helpers" else "review"
            write(base / "commands" / f"{command}.md", f"---\ndescription: Run {command}.\n---\n\nRun {command}.\n")
        catalog.append({"name": plugin, "description": f"{plugin.replace('-', ' ').capitalize()}.", "category": "development", "author": {"name": "Tools team"}, "source": f"./plugins/{plugin}"})
        installed[f"{plugin}@team-plugins"] = [
            {"scope": "user", "installPath": str(base), "version": "2.1.0", "installedAt": "2026-10-02T09:00:00.000Z", "lastUpdated": "2026-12-01T09:00:00.000Z"}
        ]
    write_json(marketplace / ".claude-plugin/marketplace.json", {"name": "team-plugins", "owner": {"name": "Tools team"}, "plugins": catalog})
    write_json(claude / "plugins/installed_plugins.json", {"version": 2, "plugins": installed})
    write_json(
        claude / "plugins/known_marketplaces.json",
        {"team-plugins": {"source": {"source": "github", "repo": "example/team-plugins"}, "installLocation": str(marketplace), "lastUpdated": "2026-12-01T09:00:00.000Z"}},
    )

    # Project memories for the projects Claude Code has opened.
    tracked = [acorn] + projects[1:56] + projects[80:136]
    for root in tracked[:48]:
        memory = claude / "projects" / slug(root) / "memory"
        notes = pick(MEMORY_NOTES, rng.randint(3, 8))
        index = ["# Memory\n\n"]
        for note in notes:
            name = re.sub(r"[^a-z0-9]+", "-", note.lower()).strip("-")[:40]
            index.append(f"- [{note[:40]}]({name}.md)\n")
            write(memory / f"{name}.md", f"---\nname: {name}\ndescription: {note}\n---\n\n{note}\n")
        write(memory / "MEMORY.md", "".join(index))

    for root in projects[2:4]:
        write_json(
            root / ".claude/settings.json",
            {"hooks": {
                "Stop": [{"hooks": [{"type": "command", "command": "make notify"}]}],
                "PostToolUse": [{"matcher": "Edit", "hooks": [{"type": "command", "command": "make fmt"}]}],
                **({"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "make guard"}]}]} if root == projects[2] else {}),
            }},
        )

    state_projects = {}
    for root in tracked:
        entry = {"allowedTools": [], "mcpServers": {}, "enabledMcpjsonServers": [], "disabledMcpjsonServers": [], "disabledMcpServers": []}
        if root == acorn:
            entry["mcpServers"] = {"acorn-logs": {"command": "pnpm", "args": ["--silent", "logs:mcp"]}}
            entry["enabledMcpjsonServers"] = ["acorn-api", "preview"]
        state_projects[str(root)] = entry
    write_json(
        home / ".claude.json",
        {
            "numStartups": 412,
            "mcpServers": {
                "docs": {"type": "http", "url": "https://docs.example.test/mcp"},
                "tracker": {"command": "npx", "args": ["-y", "tracker-mcp", "--stdio"]},
                "notes": {"command": "notes-mcp"},
            },
            "projects": state_projects,
        },
    )


# ---------------------------------------------------------------------------
# Codex sessions
# ---------------------------------------------------------------------------

THREADS = """CREATE TABLE threads (
    id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER,
    created_at_ms INTEGER, updated_at_ms INTEGER, source TEXT, cwd TEXT, title TEXT, name TEXT,
    first_user_message TEXT, preview TEXT, tokens_used INTEGER, archived INTEGER DEFAULT 0,
    git_sha TEXT, git_branch TEXT, cli_version TEXT, model TEXT, reasoning_effort TEXT,
    agent_nickname TEXT, agent_role TEXT, thread_source TEXT, originator TEXT,
    sandbox_policy TEXT, approval_mode TEXT, attached_thread_parent_id TEXT
);
CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT);"""


class Log:
    """One rollout log, written line by line with increasing ordinals."""

    def __init__(self, start: datetime) -> None:
        self.lines: list[str] = []
        self.at = start
        self.ordinal = 0

    def tick(self, seconds: float) -> None:
        self.at += timedelta(seconds=seconds)

    def record(self, kind: str, payload: dict) -> int:
        stamp = self.at.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self.lines.append(json.dumps({"timestamp": stamp, "ordinal": self.ordinal, "type": kind, "payload": payload}) + "\n")
        self.ordinal += 1
        return self.ordinal - 1

    def item(self, turn: str, item: dict, seconds: float) -> None:
        started = int(self.at.timestamp() * 1000)
        self.tick(seconds)
        completed = int(self.at.timestamp() * 1000)
        self.record("event_msg", {"type": "item_completed", "turn_id": turn, "started_at_ms": started, "completed_at_ms": completed, "item": item})


def run_turn(log: Log, turn: str, prompt: str, cwd: Path, model: str, effort: str, compact: bool, child: str | None) -> int:
    log.record("event_msg", {"type": "task_started", "turn_id": turn, "started_at": int(log.at.timestamp()), "model_context_window": 272000})
    log.record("turn_context", {"turn_id": turn, "model": model, "effort": effort, "approval_policy": "on-request", "sandbox_policy": {"type": "workspace-write"}})
    started = log.at
    log.item(turn, {"type": "userMessage", "id": f"{turn}-u", "content": [{"type": "text", "text": prompt}]}, 0.2)
    log.item(turn, {"type": "reasoning", "id": f"{turn}-r1"}, rng.uniform(2, 9))
    log.item(turn, {"type": "agentMessage", "id": f"{turn}-m1", "text": pick([
        "Let me look at the relevant code first.",
        "I'll start by reproducing the problem.",
        "Checking the current state of the branch.",
        "Reading the module and its tests.",
    ]), "phase": "commentary"}, 0.4)
    for k in range(rng.randint(1, 4)):
        command, output = pick(COMMANDS)
        log.item(turn, {
            "type": "commandExecution", "id": f"{turn}-c{k}", "command": f"/bin/zsh -lc {json.dumps(command)}",
            "cwd": str(cwd), "source": "agent", "status": "completed", "aggregatedOutput": output,
            "exitCode": 0, "durationMs": rng.randint(40, 4000),
        }, rng.uniform(0.5, 6))
    for k in range(rng.choice([0, 1, 1, 2, 3])):
        server, tool, arguments, result = pick(MCP_CALLS)
        log.item(turn, {
            "type": "mcpToolCall", "id": f"{turn}-t{k}", "server": server, "tool": tool, "status": "completed",
            "arguments": arguments, "result": {"content": [{"type": "text", "text": result}], "isError": False},
            "durationMs": rng.randint(120, 2400),
        }, rng.uniform(0.3, 3))
    if child:
        log.item(turn, {"type": "subAgentActivity", "id": f"{turn}-s", "kind": "started", "agentThreadId": child, "agentPath": "/root/explorer", "model": "gpt-6-luna"}, 0.1)
    if compact:
        log.item(turn, {"type": "contextCompaction", "id": f"{turn}-cc"}, rng.uniform(4, 12))
    if rng.random() < 0.7:
        file = f"{pick(['src', 'src/lib', 'tests'])}/{pick(list(NOUNS))}.ts"
        log.item(turn, {"type": "fileChange", "id": f"{turn}-f", "status": "completed", "changes": [
            {"path": str(cwd / file), "kind": {"type": "update", "move_path": None},
             "diff": "@@ -12,7 +12,9 @@\n-  const total = items.reduce((a, b) => a + b.price, 0);\n+  const total = items.reduce((sum, item) => sum + item.priceMinor, 0);\n+  // Prices are stored in minor units.\n   return total;\n"},
        ]}, 0.2)
    log.item(turn, {"type": "agentMessage", "id": f"{turn}-m2", "text": pick(ANSWERS), "phase": "final_answer"}, rng.uniform(1, 4))
    tokens = rng.randint(18_000, 160_000)
    log.record("token_usage_record", {"turn_id": turn, "usage": {"input_tokens": tokens, "total_tokens": tokens + 900}, "turn_token_usage": {"total_tokens": tokens + 900}})
    log.record("event_msg", {"type": "task_complete", "turn_id": turn, "duration_ms": int((log.at - started).total_seconds() * 1000)})
    return tokens


def compress(path: Path) -> None:
    data = path.read_bytes()
    try:
        from compression import zstd  # Python 3.14+

        path.with_name(path.name + ".zst").write_bytes(zstd.compress(data))
    except ImportError:
        if not shutil.which("zstd"):
            return
        subprocess.run(["zstd", "-q", "-f", str(path), "-o", str(path) + ".zst"], check=True)
    path.unlink()


SHOWCASE = [
    (
        "The billing webhook drops events when the receiver is down. Add retries with backoff, and keep the change small.",
        [
            ("say", "I'll check how deliveries are sent today before changing anything."),
            ("run", "rg -n \"deliver\\(\" services/billing/src", "services/billing/src/webhook.ts:14:  return deliver(event);\nservices/billing/src/deliver.ts:6:export async function deliver(event: BillingEvent) {\n"),
            ("run", "sed -n 1,40p services/billing/src/webhook.ts", "import { deliver } from \"./deliver\";\n\nexport async function onEvent(event: BillingEvent) {\n  if (!event.id) return;\n  return deliver(event);\n}\n"),
            ("mcp", "docs", "search", {"query": "webhook retry policy"}, "2 results: Webhooks guide, Retry policy."),
            ("edit", [
                ("services/billing/src/retry.ts", "add", "export async function retryWithBackoff<T>(run: () => Promise<T>): Promise<T> {\n  for (let attempt = 0; ; attempt++) {\n    try {\n      return await run();\n    } catch (error) {\n      await sleep(2 ** attempt * 250 + Math.random() * 250);\n    }\n  }\n}"),
                ("services/billing/src/webhook.ts", "update", "@@ -4,3 +4,3 @@\n   if (!event.id) return;\n-  return deliver(event);\n+  return retryWithBackoff(() => deliver(event));\n }\n"),
            ]),
            ("run", "pnpm test --filter billing", " ✓ src/webhook.test.ts (9 tests) 212ms\n\n Tests  9 passed (9)\n"),
        ],
        "Failed deliveries now retry with exponential backoff and jitter. The change is one new helper and one line in `webhook.ts`; the 9 billing tests pass.",
    ),
    (
        "How often does this happen in production?",
        [
            ("mcp", "metrics", "timeseries", {"metric": "webhook_failures", "service": "billing", "window": "7d"}, "Baseline 3 per hour; peak 212 per hour on Tuesday at 03:10 UTC."),
            ("mcp", "tracker", "get_issue", {"id": "ACO-1482"}, "{\"id\":\"ACO-1482\",\"title\":\"Webhook events lost during receiver deploys\",\"state\":\"In progress\"}"),
            ("compact",),
        ],
        "About 3 failures an hour, with a spike of 212 on Tuesday while a receiver was being deployed. That matches ACO-1482.",
    ),
    (
        "Good. Stop after five attempts, and add a test for giving up.",
        [
            ("say", "I'll check what the retry policy says about giving up, then cap the attempts in the helper."),
            ("mcp", "docs", "read_page", {"page": "Retry policy"}, "Retry up to five times. After the last attempt, move the event to the dead-letter queue and log a warning."),
            ("edit", [
                ("services/billing/src/retry.ts", "update", "@@ -1,6 +1,8 @@\n-export async function retryWithBackoff<T>(run: () => Promise<T>): Promise<T> {\n+export const MAX_ATTEMPTS = 5;\n+\n+export async function retryWithBackoff<T>(run: () => Promise<T>): Promise<T> {\n   for (let attempt = 0; ; attempt++) {\n     try {\n       return await run();\n     } catch (error) {\n+      if (attempt + 1 >= MAX_ATTEMPTS) throw error;\n"),
                ("services/billing/src/retry.test.ts", "add", "it(\"gives up after five attempts\", async () => {\n  const run = vi.fn().mockRejectedValue(new Error(\"down\"));\n  await expect(retryWithBackoff(run)).rejects.toThrow(\"down\");\n  expect(run).toHaveBeenCalledTimes(5);\n});"),
            ]),
            ("run", "pnpm test --filter billing", " ✓ src/webhook.test.ts (9 tests) 204ms\n ✓ src/retry.test.ts (3 tests) 88ms\n\n Tests  12 passed (12)\n"),
            ("run", "pnpm typecheck", ""),
        ],
        "Deliveries now stop after five attempts, and the event goes to the dead-letter queue.\n\n- `retry.ts` has the limit in one place, `MAX_ATTEMPTS`.\n- `retry.test.ts` covers success, a late success and giving up.\n\nAll 12 billing tests and the type check pass.",
    ),
]


def make_showcase(db: sqlite3.Connection, codex: Path, project: Path, now: datetime) -> None:
    """The newest session, which the Codex Sessions page opens first, tells one story from start to end."""
    start = now - timedelta(minutes=38)
    thread = uuid7(start)
    model, effort = "gpt-6.3-astra", "high"
    log = Log(start)
    log.record("session_meta", {"id": thread, "timestamp": start.isoformat(), "cwd": str(project), "originator": "codex-tui", "cli_version": CLI_VERSION, "source": "cli"})
    total = 0
    for t, (prompt, steps, answer) in enumerate(SHOWCASE):
        turn = f"showcase-{t}"
        began = log.at
        log.record("event_msg", {"type": "task_started", "turn_id": turn, "started_at": int(began.timestamp()), "model_context_window": 272000})
        log.record("turn_context", {"turn_id": turn, "model": model, "effort": effort, "approval_policy": "on-request", "sandbox_policy": {"type": "workspace-write"}})
        log.item(turn, {"type": "userMessage", "id": f"{turn}-u", "content": [{"type": "text", "text": prompt}]}, 0.2)
        log.item(turn, {"type": "reasoning", "id": f"{turn}-r"}, 6)
        for k, (kind, *args) in enumerate(steps):
            item_id = f"{turn}-{k}"
            if kind == "say":
                log.item(turn, {"type": "agentMessage", "id": item_id, "text": args[0], "phase": "commentary"}, 0.6)
            elif kind == "run":
                log.item(turn, {"type": "commandExecution", "id": item_id, "command": f"/bin/zsh -lc {json.dumps(args[0])}", "cwd": str(project), "source": "agent", "status": "completed", "aggregatedOutput": args[1], "exitCode": 0, "durationMs": 2100}, 2.1)
            elif kind == "mcp":
                server, tool, arguments, result = args
                log.item(turn, {"type": "mcpToolCall", "id": item_id, "server": server, "tool": tool, "status": "completed", "arguments": arguments, "readOnlyHint": True, "result": {"content": [{"type": "text", "text": result}], "isError": False}, "durationMs": 640}, 0.7)
            elif kind == "edit":
                changes = [
                    {"path": str(project / path), "kind": {"type": "add"} if change == "add" else {"type": "update", "move_path": None}, "diff": diff}
                    for path, change, diff in args[0]
                ]
                log.item(turn, {"type": "fileChange", "id": item_id, "status": "completed", "changes": changes}, 0.2)
            else:
                log.item(turn, {"type": "contextCompaction", "id": item_id}, 7)
        log.item(turn, {"type": "agentMessage", "id": f"{turn}-a", "text": answer, "phase": "final_answer"}, 3)
        tokens = (48_200, 71_900, 39_400)[t]
        total += tokens
        log.record("token_usage_record", {"turn_id": turn, "usage": {"input_tokens": tokens, "total_tokens": tokens + 900}, "turn_token_usage": {"total_tokens": tokens + 900}})
        log.record("event_msg", {"type": "task_complete", "turn_id": turn, "duration_ms": int((log.at - began).total_seconds() * 1000)})
        log.tick(420)
    path = codex / "sessions" / f"{start:%Y/%m/%d}" / f"rollout-{start:%Y-%m-%dT%H-%M-%S}-{thread}.jsonl"
    write(path, "".join(log.lines))
    ended = log.at - timedelta(seconds=420)
    db.execute(
        "INSERT INTO threads (id, rollout_path, created_at, updated_at, created_at_ms, updated_at_ms, source, cwd, title, first_user_message, preview, tokens_used, git_branch, cli_version, model, reasoning_effort, thread_source, originator, sandbox_policy, approval_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (thread, str(path), int(start.timestamp()), int(ended.timestamp()), int(start.timestamp() * 1000), int(ended.timestamp() * 1000), "cli", str(project), "Retry failed billing webhooks", SHOWCASE[0][0], SHOWCASE[0][0], total, "fix/webhook-retries", CLI_VERSION, model, effort, "user", "codex-tui", "workspace-write", "on-request"),
    )


def make_sessions(home: Path, projects: list[Path], acorn: Path, now: datetime) -> int:
    codex = home / ".codex"
    db = sqlite3.connect(codex / "state_5.sqlite")
    db.executescript(THREADS)
    count = 0
    titles = list(TASKS)
    rng.shuffle(titles)
    parents: list[tuple[str, str, Path, datetime]] = []
    for i in range(98):
        title, area = titles[i % len(titles)]
        if i >= len(titles):
            title = f"{title} (follow-up)" if i < 2 * len(titles) else f"{title}, part 3"
        project = acorn if rng.random() < 0.55 else pick(projects[1:40])
        start = now - timedelta(hours=3 + i * 7.3 + rng.uniform(0, 4))
        thread = uuid7(start)
        model = pick(["gpt-6.3-astra", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"])
        effort = pick(["high", "high", "medium", "xhigh"])
        log = Log(start)
        fork = None
        if i in (3, 17, 30, 44) and parents:
            fork = parents[-1]
        meta = {"id": thread, "timestamp": start.isoformat(), "cwd": str(project), "originator": "codex-tui", "cli_version": CLI_VERSION, "source": "cli"}
        if fork:
            meta["forked_from_id"] = fork[0]
            meta["forked_from_ordinal_exclusive"] = 40
            title = f"{fork[1]} (alternative)"
        log.record("session_meta", meta)
        turns = rng.choice([1, 2, 2, 3, 3, 4, 6, 9])
        compact_at = rng.randint(1, turns - 1) if turns >= 4 and rng.random() < 0.6 else -1
        tokens = 0
        where = "the repo root" if area == "." else area
        prompt = f"{title}. Start in {where} and keep the change small; run the related tests when done."
        child_ids = []
        for t in range(turns):
            child = None
            if t == 0 and i % 7 == 2:
                child = uuid7(start + timedelta(seconds=30))
                child_ids.append(child)
            tokens += run_turn(log, f"turn-{i}-{t}", prompt if t == 0 else pick([
                "Looks good. Can you also add a test for the empty case?",
                "Run the full suite once more and summarize.",
                "Please split that into two commits.",
                "What would break if we removed the old path?",
                "Ship it, and write a short PR description.",
            ]), project, model, effort, t == compact_at, child)
            log.tick(rng.uniform(60, 900))
        day = start.astimezone(timezone.utc)
        path = codex / "sessions" / f"{day:%Y/%m/%d}" / f"rollout-{day:%Y-%m-%dT%H-%M-%S}-{thread}.jsonl"
        write(path, "".join(log.lines))
        updated = log.at
        db.execute(
            "INSERT INTO threads (id, rollout_path, created_at, updated_at, created_at_ms, updated_at_ms, source, cwd, title, first_user_message, preview, tokens_used, git_branch, cli_version, model, reasoning_effort, thread_source, originator, sandbox_policy, approval_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (thread, str(path), int(start.timestamp()), int(updated.timestamp()), int(start.timestamp() * 1000), int(updated.timestamp() * 1000), "cli", str(project), title, prompt, prompt[:200], tokens, pick(["main", f"fix/{pick(list(NOUNS))}", f"feat/{pick(list(NOUNS))}"]), CLI_VERSION, model, effort, "user", "codex-tui", "workspace-write", "on-request"),
        )
        count += 1
        parents.append((thread, title, project, start))
        for child in child_ids:
            child_start = start + timedelta(seconds=30)
            child_log = Log(child_start)
            child_log.record("session_meta", {"id": child, "timestamp": child_start.isoformat(), "cwd": str(project), "originator": "codex-tui", "cli_version": CLI_VERSION, "source": {"subagent": {"thread_spawn": {"parent_thread_id": thread}}}})
            child_tokens = run_turn(child_log, f"turn-{i}-child", f"Find where {where} handles this and report the files involved.", project, "gpt-6-luna", "medium", False, None)
            child_path = codex / "sessions" / f"{day:%Y/%m/%d}" / f"rollout-{day:%Y-%m-%dT%H-%M-%S}-{child}.jsonl"
            write(child_path, "".join(child_log.lines))
            db.execute(
                "INSERT INTO threads (id, rollout_path, created_at, updated_at, created_at_ms, updated_at_ms, source, cwd, title, first_user_message, tokens_used, cli_version, model, reasoning_effort, agent_nickname, agent_role, thread_source, originator) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (child, str(child_path), int(child_start.timestamp()), int(child_log.at.timestamp()), int(child_start.timestamp() * 1000), int(child_log.at.timestamp() * 1000), "subagent", str(project), f"Explore {where}", f"Find where {where} handles this.", child_tokens, CLI_VERSION, "gpt-6-luna", "medium", pick(["Ada", "Basil", "Cleo", "Dune"]), "explorer", "subagent", "codex-tui"),
            )
            db.execute("INSERT INTO thread_spawn_edges VALUES (?, ?, 'completed')", (thread, child))
            if (now - child_start).days > 14:
                compress(child_path)
        if (now - start).days > 14:
            compress(path)
    make_showcase(db, codex, acorn, now)
    db.commit()
    db.close()
    return count + 1


# ---------------------------------------------------------------------------


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", default=DEFAULT_OUT, help=f"folder to build (default {DEFAULT_OUT})")
    args = parser.parse_args()
    home = Path(args.out).expanduser().absolute()
    if home.exists():
        if any(home.iterdir()) and not (home / MARKER).exists():
            sys.exit(f"{home} exists and isn't a demo home; pick another --out")
        shutil.rmtree(home)
    home.mkdir(parents=True)
    home = home.resolve()
    write(home / MARKER, "Built by scripts/demo-home.py. Safe to delete.\n")

    skills = Skills()
    projects = make_projects(home)
    acorn = projects[0]
    make_main_project(acorn, skills)
    make_codex(home, projects, skills, acorn)
    make_claude(home, projects, skills, acorn)
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    sessions = make_sessions(home, projects, acorn, now)

    files = sum(1 for p in home.rglob("*") if p.is_file())
    print(f"Built {home}: {files} files, {len(projects)} projects, {sessions} sessions.")


if __name__ == "__main__":
    main()
