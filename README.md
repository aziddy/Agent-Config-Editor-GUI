# Agent Config Editor

A desktop app for seeing and editing everything you have configured for **Claude Code** and **OpenAI Codex CLI** on your machine: skills, MCP servers, plugins, subagents, slash commands, hooks and Codex automations. Filter by agent, kind and scope; toggle what can be toggled; edit with forms or a raw editor; reveal any entity in Finder or open it in your editor. **Codex Settings** edits `~/.codex/config.toml` through explained controls that show each default. **Load map** shows what an agent would load if it started in a given folder, why, and what it gets again after it compacts a long conversation. **Codex Sessions** opens past Codex sessions read-only, as a chat or as the raw log.

<p align="center">
  <a href="docs/images/skills.png"><img src="docs/images/skills.png" width="49%" alt="Skills page: a list of Codex and shared skills with on/off switches, and the selected skill’s details"></a>
  <a href="docs/images/load-map.png"><img src="docs/images/load-map.png" width="49%" alt="Load map: the files Codex loads when it starts in a project, with AGENTS.md selected and what comes back after compaction"></a>
  <a href="docs/images/codex-settings.png"><img src="docs/images/codex-settings.png" width="49%" alt="Codex Settings: model and agent settings, each with its default"></a>
  <a href="docs/images/codex-sessions.png"><img src="docs/images/codex-sessions.png" width="49%" alt="Codex Sessions: a past session as a chat, with a tool call opened"></a>
</p>

<sub>Screenshots use invented demo data, built by [`scripts/demo-home.py`](scripts/demo-home.py).</sub>

Choose **Agents Shared** in the sidebar to browse shared skills. **User** shows `~/.agents/skills/` and **Projects** shows `.agents/skills/` in projects tracked by either Claude Code or Codex. Shared skills appear under **All** and **Agents Shared** only. **New skill** defaults to the selected shared location and previews the path and file contents before you apply the change. Editing a shared file affects every tool that reads it. Its enable switch controls Codex only.

Under **Automatic invocation**, shared skills have two switches. **Codex** edits `policy.allow_implicit_invocation` in `agents/openai.yaml`. **Antigravity / Claude Code** edits `disable-model-invocation` in `SKILL.md`. Turning either switch on allows automatic use. **Allow both** and **Block both** preview every changed file together before you click **Apply**. See [sharing skills](docs/learning/sharing-skills.md) for manual invocation and Claude Code discovery.

The **Skills** list filters by implicit invocation, enabled state, built-in status, installer-managed status, and metadata. Missing invocation settings allow automatic use. **Mixed** means the two settings disagree. **Unknown** means at least one setting is unreadable or unavailable. Claude skills have **No enable switch**. Filters combine with agent, location, and search, respect visibility settings, and remain selected during the current app session. **Clear skill filters** resets all skill filters and keeps the agent, location, and search.

Open **Metadata** to filter by fields under `metadata` in the YAML frontmatter of `SKILL.md`. The picker discovers fields and values for the selected agent and location and omits secret-looking keys. Choose a field and condition, then click **Add filter**. Click an active filter to remove it.

- **Include** and **Exclude** match a whole value or list item, ignoring case and surrounding whitespace. For example, include `author = Alex Zidros` and exclude `app-to-run-in = cmux` to keep that author's skills that use another app or specify no app.
- **Has field** and **Missing field** check whether the key exists, even if its value is empty.
- Included values for the same field are alternatives. Different fields must all match, and a matching exclusion always removes the skill. To change a value from included to excluded or vice versa, add it again with the new condition.

Select a Codex automation and open **Runs** to read its local run history, including archived conversations and expandable tool activity. History refreshes while visible, loads large outputs in chunks, and never changes the automation or marks a run read, accepted, or archived.

Built with Tauri 2 (Rust) + React/TypeScript. macOS first; Linux builds too.

## Prerequisites

- Node 20+, pnpm 9.15
- Rust 1.85+ (Homebrew `rust` or rustup)
- macOS: Xcode Command Line Tools. Linux: the standard Tauri 2 system packages (webkit2gtk, libayatana-appindicator, librsvg).

## Dev

```sh
pnpm install
pnpm tauri dev              # Vite HMR + cargo rebuilds
pnpm dev:static:fresh       # build a static debug binary and run it, no watchers
pnpm dev:static             # relaunch the last static build
```

Run against a **copy** of your real configuration first (recommended after any change to the write path):

```sh
S=$PWD/.sandbox-home; mkdir -p $S/.codex $S/.agents
rsync -a --exclude projects --exclude todos --exclude shell-snapshots --exclude debug --exclude 'history*' \
  --exclude file-history --exclude paste-cache --exclude backups --exclude sessions --exclude telemetry \
  --exclude statsig --exclude tasks --exclude teams --exclude jobs --exclude session-env --exclude plans \
  --exclude 'daemon*' ~/.claude/ $S/.claude/
cp ~/.claude.json $S/.claude.json
rsync -a ~/.codex/config.toml ~/.codex/hooks.json ~/.codex/skills ~/.codex/agents ~/.codex/automations ~/.codex/plugins ~/.codex/rules $S/.codex/
rsync -a ~/.agents/ $S/.agents/
ACE_HOME=$S pnpm tauri dev
```

The sidebar shows a red "Sandbox home" badge while `ACE_HOME` is set. Project-scope files still point at your real repositories; writes there are refused in sandbox mode unless `ACE_ALLOW_PROJECT_WRITES=1`. `ACE_READ_ONLY=1` disables all writes.

## Build (macOS)

```sh
APPLE_SIGNING_IDENTITY=- pnpm tauri build
open src-tauri/target/release/bundle/dmg
```

The bundle is ad-hoc signed: right-click → Open on first launch.

## Load map

Open **Load map** in the sidebar to see what an agent would load if it started in a folder, and why. Pick a project, a start folder and **Codex** or **Claude Code**. Sources are on the left, what the model gets is on the right, in order. Purple cards come from your home folder, orange from the project, gray ship with the agent. Dashed cards are not sent: replaced by a closer file, skipped, off the path from the start folder, or in a project Codex does not trust.

Click a card to see why it is or isn't sent, how it combines with the others, and what it holds. Skills, MCP servers, subagents, hooks and plugins are listed by name and status. Instruction files and Codex's memory summary open in full; `developer_instructions` shows its text. Values of secret-looking keys are never shown. The list at the bottom groups everything like the sidebar and links each item back to its card.

The map is worked out from the files on disk and never launches an agent. Codex follows the rules of Codex CLI 0.178: the project root, config layers, trust, the `AGENTS.md` chain with its 32 KiB budget, skills and subagent roles. When Codex memories are on, the **Memories** card shows how much of `memory_summary.md` fits: Codex sends about 2,500 tokens and cuts the middle of a longer file. Click it to see the setting that decides: the box is green when memories are on and amber when they are off. Run `codex debug prompt-input` in the start folder to see the exact prompt, except for memories, which that command leaves out. Claude Code follows its documentation for `CLAUDE.md`, imports, rules, auto memory, settings, skills and subagents. Three lookups are not documented, so the map assumes them and says so when one applies: `.mcp.json` and `.claude/commands` in a folder above the start folder are read like `.claude/skills`, and `.claude/rules` in a folder above it like `CLAUDE.md`. The text built into each agent can't be read from disk, so its size is not shown.

## Memory Runs

Open **Memory Runs** in the sidebar below **Codex Settings**, or choose **View memory runs** on a **Core Codex** memory file. Switch stores if both v1 and v2 exist. **Extractions** shows the latest attempt per chat. Find a chat by name or ID and expand its row to see timing, a summary and any saved notes. Codex can prune older notes and omits model names and transcripts from the job records.

**Pending** means Codex has queued work. The previous attempt can still supply the last success time. **Next eligible** shows the earliest time Codex can try again, based on the [six-hour wait after success](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/state/src/runtime/memories.rs) or a recorded retry time. The actual start depends on the next Codex check. The page also counts saved extractions generated since the last observed success and links to the latest selection and current memory files.

**Consolidations** lists the attempts the editor has seen, newest first. Codex overwrites one job record per store. The editor reads it on opening, every two minutes while running and when refreshing the page. Attempts overwritten between checks or while the editor is closed can be missing. The editor never starts jobs or updates Codex's databases.

Use **Save history…** to preview and save finished attempts across restarts. The editor stores only times, outcomes and selected chat counts in its own data directory (under `$ACE_HOME/.ace/consolidations` in a sandbox). New observations stay in memory until you save them. Saving is unavailable in read-only mode.

## How edits work

**Codex Settings** edits your user-level `config.toml`. Each setting has a short explanation. Click its label or question mark for details, the TOML key, the default and any numeric limits. Press Escape or click outside to close the explanation. Help works offline and in read-only mode. Flags outside the bundled catalog may have only a compatibility note.

Search by label, TOML key or words in the explanations, use **Overrides only** to review explicit settings, or expand **Advanced** within a card. Search includes collapsed settings. The picker beside a model, provider, reasoning effort or tier shows suggestions and the text box accepts custom values.

Unset controls show the Codex default. Overridden controls keep that baseline visible underneath. Changing a model or context window updates related hints immediately. For example, the bundled GPT-6.3 Astra profile starts with 272,000 tokens and normally compacts at 244,800. Reset removes the key on save. Viewing the page and recalculating hints never write defaults. **Save…** previews your edited fields together in one diff. Structured policies, provider credentials and other custom TOML remain in **Codex Config**.

The hints use a local snapshot of [Codex CLI 0.178.0–0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0). The editor does not call your provider or launch Codex. Account access, client, project trust, managed policies and custom catalogs can change effective values. When updating the snapshot, check the [configuration schema](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/config.schema.json), [bundled models](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/models-manager/models.json), [Plan preset](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/models-manager/src/collaboration_mode_presets.rs), [memory limits](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/config/src/types.rs#L60-L69) and [feature defaults](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/features/src/lib.rs) alongside the [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference).

For details behind the explanations, see the [local memory guide](https://learn.chatgpt.com/docs/customization/memories), the [memory selection rules](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/state/src/runtime/memories.rs), [prompt history trimming](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/message-history/src/lib.rs) and [skills catalog layouts](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/ext/skills/src/prompt_catalog/budget.rs).

Open **Codex Config** in the sidebar to view and edit the full `~/.codex/config.toml` with TOML syntax highlighting, diff previews, and backup history. The page uses the resolved Codex home, including `CODEX_HOME` and sandbox mode, independently of the agent and location filters.

Every change is previewed as a unified diff before it is written. Applying re-reads the file, refuses if it changed underneath you (structured edits rebase onto the fresh content when the touched key is unchanged), keeps a timestamped backup under the app data dir, writes atomically and preserves the file mode (Codex's `config.toml` stays `0600`). TOML edits are lossless: comments, blank lines, table order and quoting survive. Backups can be listed and restored from the Editor tab. Editing a symlink updates its target and preserves the link; changing the target after preview blocks the save.

The **Memories** sidebar expands into **Core Codex** (`~/.codex/memories`, or the configured Codex home), **Automation memories**, **Claude project memories**, **Claude subagent memories**, **Instructions**, and **Claude rules**, each with a count. Click **Memories** to see all sources; provider and location filters apply across sources. Repository and ancestor `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, and `.claude/CLAUDE.md` are excluded, including nested copies. Global/home and managed instructions, Claude rules, and other configured fallback files remain available. Preview Markdown or edit the original text; shared files appear once with their agent and project badges. Existing files remain visible when memory is disabled; the inventory does not indicate which instructions an agent currently loads. Dependency/build directories are skipped, and **Rescan** discovers newly added nested rules and fallback files. This version edits existing files; it does not create or delete memories or change memory settings.

What can be toggled:

| Entity | Toggle |
| --- | --- |
| Claude MCP server (user / plugin scope) | per project, via `disabledMcpServers` in `~/.claude.json` |
| Claude project `.mcp.json` server | `enabledMcpjsonServers` / `disabledMcpjsonServers` for that project |
| Claude plugin | `enabledPlugins` in the user or project `settings.json` |
| Codex MCP server / plugin | `enabled` in `~/.codex/config.toml` |
| Codex skill | `[[skills.config]]` deny-list in `~/.codex/config.toml` |
| Codex automation | `status` in `automation.toml` |
| Claude skills, subagents, commands, hooks | no switch exists; edit the file instead |

## Layout

See `AGENTS.md` for the module map, conventions and validation commands.

## Tests

```sh
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

Fixtures under `src-tauri/tests/fixtures` reproduce the on-disk shapes both agents use, including the two incompatible `.mcp.json` layouts, array-valued `installed_plugins.json`, name- and path-keyed `[[skills.config]]` entries, frontmatter-less commands, and a `config.toml` with sentinel comments and empty tables that must round-trip byte-for-byte.
