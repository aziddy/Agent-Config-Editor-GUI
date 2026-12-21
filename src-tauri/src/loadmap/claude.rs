//! Claude Code load map, following the Claude Code 2.1 docs.
//!
//! Rules reproduced here:
//!
//! - **Project root**: the git repository that holds the start folder; the start folder itself
//!   outside git.
//! - **CLAUDE.md**: `~/.claude/CLAUDE.md`, then `CLAUDE.md`, `.claude/CLAUDE.md` and
//!   `CLAUDE.local.md` in every folder from the top of the disk down to the start folder.
//!   `@path` imports are followed four hops deep. Files below the start folder load on demand.
//! - **AGENTS.md**: read only when no CLAUDE.md exists in the start folder or above it, unless
//!   `pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles` in user or managed
//!   settings says otherwise.
//! - **Rules**: `.claude/rules/**/*.md` beside each CLAUDE.md folder and in `~/.claude/rules`.
//!   Rules without `paths:` load at start; rules with `paths:` load on demand.
//! - **Auto memory**: the first 200 lines or 25 KB of `MEMORY.md`, stored per git repository.
//! - **Settings**: managed, then `.claude/settings.local.json` at the repository root, then
//!   `.claude/settings.json` in the start folder, then the user files.
//! - **Skills and subagents**: `~/.claude`, plugins, and `.claude/skills` / `.claude/agents` in
//!   every folder from the start folder up to the repository root. Project subagents beat user
//!   ones on a name clash; personal skills beat project ones.
//!
//! Three lookups are not spelled out in the docs. The map assumes them and adds a note when one
//! applies: `.mcp.json` and `.claude/commands` in folders above the start folder follow the same
//! path as skills, and `.claude/rules` in folders above it follows `CLAUDE.md`.

use super::codex::url_host;
use super::{
    chain, compaction_hooks, compaction_hooks_after, count, group, index_project, item,
    keys_detail, name_list, num, outline, read, same_path, source, CompactionHooks, Draft, Labels,
};
use crate::claude::settings::{self, SettingsFile, SettingsSet};
use crate::claude::state_json::{self, ProjectState};
use crate::claude::{agents_commands, hooks, mcp, mcp_json, plugins, skills};
use crate::fsutil::{self, Homes};
use crate::markdown::frontmatter;
use crate::memories;
use crate::model::{
    AppSettings, EntityKind, LoadAfterRule, LoadBand, LoadCombine, LoadDetail, LoadGroup, LoadKey,
    LoadRole, LoadScope, LoadSource, LoadSourceKind, LoadStatus, Scope, Skill,
};
use crate::scan::{ScanCtx, ScanOut};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_IMPORT_HOPS: usize = 4;
const MEMORY_LINES: usize = 200;
const MEMORY_BYTES: usize = 25_000;
const MAX_NESTED_ITEMS: usize = 1000;
const AGENTS_MD_PLUGIN: &str = "cc-plugin-agents-md@builtin";
const MANAGED_CLAUDE_MD: &str = "/Library/Application Support/ClaudeCode/CLAUDE.md";

struct Cx<'a> {
    homes: &'a Homes,
    start: &'a Path,
    /// Git repository root, or the start folder outside git.
    root: PathBuf,
    name: String,
    /// Folders from the project root down to the start folder.
    chain: Vec<PathBuf>,
    labels: Labels,
    settings: SettingsSet,
    project: Option<ProjectState>,
    /// Plugin id → on for this start folder.
    plugin_on: HashMap<String, bool>,
}

impl Cx<'_> {
    fn on_chain(&self, dir: &Path) -> bool {
        self.chain.iter().any(|d| d == dir)
    }

    /// The closest settings file that sets `key`.
    fn setting(&self, key: &str) -> Option<&Value> {
        self.settings.files.iter().find_map(|f| f.value.get(key))
    }

    fn plugin_live(&self, scope: &Scope) -> bool {
        match scope {
            Scope::Plugin { plugin_id } => self.plugin_on.get(plugin_id).copied().unwrap_or(false),
            _ => true,
        }
    }
}

/// The folder holding `.git` at or above `start`, else `start`.
fn git_root(start: &Path) -> PathBuf {
    start
        .ancestors()
        .find(|dir| dir.join(".git").exists())
        .unwrap_or(start)
        .to_path_buf()
}

pub(crate) fn build(
    homes: &Homes,
    app_settings: &AppSettings,
    start: &Path,
    bundled: &[Skill],
) -> Draft {
    let sctx = ScanCtx {
        homes,
        settings: app_settings,
    };
    let mut out = ScanOut::default();
    let state = state_json::load(&sctx, &mut out);
    let root = git_root(start);
    let mut d = Draft::new(root.clone(), index_project(&root));

    // Shared settings come from the start folder; local settings from the repository root.
    let is_home = |dir: &Path| same_path(&dir.join(".claude"), &homes.claude_dir);
    let mut roots: Vec<PathBuf> = Vec::new();
    if root != start && !is_home(&root) {
        roots.push(root.clone());
    }
    if !is_home(start) {
        roots.push(start.to_path_buf());
    }
    let mut set = settings::load_all(&sctx, &mut out, &roots);
    if root != start {
        set.files.retain(|f| match &f.scope {
            Scope::Project { root: owner } if Path::new(owner) == root => f.local,
            Scope::Project { .. } => !f.local,
            _ => true,
        });
    }
    hooks::scan(&set, &mut out);
    let needs_auth = mcp::NeedsAuth::load(&sctx, &mut out);
    plugins::scan(&sctx, &mut out, &set, &state, &needs_auth);
    skills::scan_dir(&homes.claude_dir.join("skills"), &Scope::User, &mut out);
    agents_commands::scan_agents_dir(&homes.claude_dir.join("agents"), &Scope::User, &mut out);
    agents_commands::scan_commands_dir(&homes.claude_dir.join("commands"), &Scope::User, &mut out);

    let mut plugin_ids: Vec<String> = out.plugins.iter().map(|p| p.id.clone()).collect();
    plugin_ids.sort();
    plugin_ids.dedup();
    let plugin_on: HashMap<String, bool> = plugin_ids
        .iter()
        .map(|id| {
            let installed = out.plugins.iter().any(|p| p.id == *id && p.installed);
            (
                id.clone(),
                installed && plugin_setting(&set, id).is_some_and(|(on, _)| on),
            )
        })
        .collect();
    let project = state
        .projects
        .iter()
        .find(|p| same_path(&p.root, start))
        .or_else(|| state.projects.iter().find(|p| same_path(&p.root, &root)))
        .cloned();
    let cx = Cx {
        homes,
        start,
        name: d.name.clone(),
        chain: chain(&root, start),
        labels: Labels::new(homes, &root, &d.name),
        settings: set,
        project,
        plugin_on,
        root,
    };

    let builtin = group(
        "system",
        "System prompt and tools",
        "built into Claude Code",
        "Claude Code’s own instructions and built-in tools.",
        vec![source(
            "system.builtin",
            "Claude Code (built in)",
            "system prompt and built-in tools",
            LoadScope::BuiltIn,
            LoadSourceKind::Sent,
            "Part of Claude Code itself, the same in every project for this version.",
        )],
    )
    .after(
        LoadAfterRule::Kept,
        "The system prompt and built-in tools go with every request, so compaction doesn’t remove them.",
    );
    let servers = mcp_group(&cx, &state, &out, &mut d).after(
        LoadAfterRule::Kept,
        "MCP tools go with every request, and Claude Code sends the servers’ instructions again after compaction.",
    );
    let subagents = subagents_group(&cx, &mut out, &mut d).after(
        LoadAfterRule::Resent,
        "Claude Code sends the subagent list again after compaction.",
    );
    let skill_list = skills_group(&cx, &mut out, bundled, &mut d).after(
        LoadAfterRule::Resent,
        "Claude Code rebuilds the skills list from your current skills after compaction (2.1.304 or later). Skills used in the session come back too, cut to their first 5,000 tokens.",
    );
    let mut seen = HashSet::new();
    let global = global_instructions_group(&cx, &mut seen, &mut d).after(
        LoadAfterRule::Resent,
        "Read again from disk after compaction. Rules with paths: come back only when Claude works on matching files.",
    );
    let project_docs = project_instructions_group(&cx, &mut seen, &mut d).after(
        LoadAfterRule::Resent,
        "Read again from disk after compaction. CLAUDE.md files in subfolders come back only when Claude works in that folder again.",
    );
    let rules = rules_group(&cx, &mut d).map(|rules| {
        rules.after(
            LoadAfterRule::Resent,
            "Rules without paths: are read again from disk after compaction. Rules with paths: come back only when Claude works on matching files.",
        )
    });
    let memory = auto_memory_group(&cx, &mut d).after(
        LoadAfterRule::Resent,
        "Read again from disk after compaction: the first 200 lines or 25 KB of MEMORY.md.",
    );
    let environment = group(
        "env",
        "Environment and git status",
        "context · start folder, platform, date",
        "Start folder, platform, date and git status, written by Claude Code for this session.",
        vec![source(
            "env.builtin",
            "Start folder and git",
            fsutil::display(start),
            LoadScope::BuiltIn,
            LoadSourceKind::Sent,
            "Claude Code writes this from the session itself. Nothing in your files changes it.",
        )],
    )
    .after(
        LoadAfterRule::Resent,
        "Written again after compaction, with the current git status and date.",
    );
    let settings_layers = settings_group(&cx, &out, &plugin_ids, &mut d);
    let mut hook_group = hooks_group(&cx, &out, &mut d);
    let compact_hooks = compaction_hooks(&d.items, &out.hooks);
    hook_group.after_compaction = compaction_hooks_after("Claude Code", &compact_hooks.events);

    summarize(&cx, &mut d);
    d.bands.push(LoadBand {
        label: "Set up by Claude Code · system prompt and tools".to_string(),
        role: LoadRole::System,
        groups: vec![builtin, servers, subagents, skill_list],
    });
    let mut context = vec![global, project_docs];
    context.extend(rules);
    context.push(memory);
    context.push(environment);
    d.bands.push(LoadBand {
        label: "Context · sent with your first message".to_string(),
        role: LoadRole::Context,
        groups: context,
    });
    d.bands.push(LoadBand {
        label: "Around the session · not part of the prompt".to_string(),
        role: LoadRole::Session,
        groups: vec![settings_layers, hook_group],
    });
    // After the prompt, before what runs around the session.
    let after = compaction_band(&cx, &d.bands, &d.items, &compact_hooks);
    d.bands.insert(d.bands.len() - 1, after);
    d.notes.insert(
        0,
        "Worked out from the files on disk with the rules in the Claude Code docs. Claude Code doesn’t print its whole prompt, so the size of its built-in text isn’t shown.".to_string(),
    );
    d.notes.insert(
        1,
        "After compaction follows “What survives compaction” in the Claude Code docs and recorded sessions of Claude Code 2.1. What the summary says depends on the conversation, so the map can’t show it in advance.".to_string(),
    );
    if d.index.truncated {
        d.notes.push(format!(
            "{} is large, so the search for nested files stopped early. Files deep in the project may be missing from the on-demand cards.",
            cx.name
        ));
    }
    d
}

/// Record, once, a lookup this map assumes because the docs don't settle it.
fn assume(d: &mut Draft, note: &str) {
    if !d.notes.iter().any(|existing| existing == note) {
        d.notes.push(note.to_string());
    }
}

/// `enabledPlugins[id]` from the closest settings file that lists it.
fn plugin_setting<'a>(set: &'a SettingsSet, id: &str) -> Option<(bool, &'a SettingsFile)> {
    set.files.iter().find_map(|file| {
        settings::enabled_plugins(&file.value)
            .into_iter()
            .find(|(key, _)| key == id)
            .map(|(_, on)| (on, file))
    })
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// MCP tool definitions
// ---------------------------------------------------------------------------

fn transport_summary(value: &Value) -> Option<String> {
    if let Some(command) = value.get("command").and_then(Value::as_str) {
        let program = Path::new(command)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| command.to_string());
        return Some(format!("stdio · {program}"));
    }
    value.get("url").and_then(Value::as_str).map(|url| {
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("http");
        format!("{kind} · {}", url_host(url))
    })
}

fn mcp_group(
    cx: &Cx<'_>,
    state: &state_json::ClaudeState,
    out: &ScanOut,
    d: &mut Draft,
) -> LoadGroup {
    let state_label = cx.labels.file(&state.path);
    let disabled: Vec<String> = cx
        .project
        .as_ref()
        .map(|p| p.disabled_mcp_servers.clone())
        .unwrap_or_default();
    let mut sources = Vec::new();
    let mut on_total = 0usize;

    // Your servers, in every project.
    let mut names = Vec::new();
    let mut live = 0usize;
    for (name, value) in &state.mcp_servers {
        let off = disabled.iter().any(|s| s == name);
        names.push(name.clone());
        if !off {
            live += 1;
        }
        d.item(
            item(
                format!("claude:mcp:user:{name}"),
                EntityKind::McpServer,
                name.clone(),
                transport_summary(value),
                LoadScope::Global,
                if off { LoadStatus::Off } else { LoadStatus::On },
                if off {
                    format!("Your server, turned off for this project in {state_label}.")
                } else {
                    format!("Your server in {state_label}, available in every project.")
                },
                "mcp.user",
            )
            .at(&state.path)
            .entity(&format!("claude:mcp:user:{name}")),
        );
    }
    if !names.is_empty() {
        on_total += live;
        sources.push(
            source(
                "mcp.user",
                state_label.clone(),
                format!(
                    "{} · {}{}",
                    count(names.len(), "server"),
                    name_list(&names, 2),
                    if live < names.len() {
                        format!(" · {} off here", names.len() - live)
                    } else {
                        String::new()
                    }
                ),
                LoadScope::Global,
                if live > 0 { LoadSourceKind::Sent } else { LoadSourceKind::Skipped },
                "Your user MCP servers, available in every project.",
            )
            .at(&state.path)
            .combine(LoadCombine::Alongside, "Servers from every source are added together. On a name clash, local beats project, and project beats yours."),
        );
    }

    // Local scope: private to you, for this project only.
    if let Some(project) = cx.project.as_ref().filter(|p| !p.mcp_servers.is_empty()) {
        let names: Vec<String> = project.mcp_servers.keys().cloned().collect();
        for (name, value) in &project.mcp_servers {
            d.item(
                item(
                    format!("claude:mcp:local:{name}"),
                    EntityKind::McpServer,
                    name.clone(),
                    transport_summary(value),
                    LoadScope::Global,
                    LoadStatus::On,
                    format!("A local-scope server: stored in {state_label} for this project only."),
                    "mcp.local",
                )
                .at(&state.path),
            );
        }
        on_total += names.len();
        sources.push(
            source(
                "mcp.local",
                format!("{state_label} · this project"),
                format!(
                    "{} · {}",
                    count(names.len(), "local server"),
                    name_list(&names, 2)
                ),
                LoadScope::Global,
                LoadSourceKind::Sent,
                "Local-scope servers are private to you and apply only in this project.",
            )
            .at(&state.path),
        );
    }

    // Project servers: `.mcp.json` in the start folder and the folders above it.
    let allow_all = cx
        .setting("enableAllProjectMcpServers")
        .and_then(Value::as_bool)
        == Some(true);
    let mut approved: Vec<String> = string_list(cx.setting("enabledMcpjsonServers"));
    let mut rejected: Vec<String> = string_list(cx.setting("disabledMcpjsonServers"));
    if let Some(project) = &cx.project {
        approved.extend(project.enabled_mcpjson_servers.iter().cloned());
        rejected.extend(project.disabled_mcpjson_servers.iter().cloned());
    }
    for (i, dir) in cx.chain.iter().enumerate() {
        let path = dir.join(".mcp.json");
        let Some(doc) = read(&path).and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            continue;
        };
        let Some((servers, _)) = mcp_json::server_map(&doc) else {
            continue;
        };
        let id = format!("mcp.project.{i}");
        let mut names = Vec::new();
        let mut live = 0usize;
        for (name, value) in servers {
            names.push(name.clone());
            let (status, why) = if rejected.iter().any(|s| s == name) {
                (
                    LoadStatus::Off,
                    "You rejected this project server, so Claude Code doesn’t start it.",
                )
            } else if allow_all || approved.iter().any(|s| s == name) {
                (
                    LoadStatus::On,
                    "A project server you approved for this project.",
                )
            } else {
                (
                    LoadStatus::NeedsApproval,
                    "Claude Code asks before it uses a project server for the first time. It isn’t approved yet.",
                )
            };
            if status == LoadStatus::On {
                live += 1;
            }
            d.item(
                item(
                    format!("claude:mcp:{}:{name}", fsutil::display(&path)),
                    EntityKind::McpServer,
                    name.clone(),
                    transport_summary(value),
                    LoadScope::Repo,
                    status,
                    why,
                    &id,
                )
                .at(&path),
            );
        }
        on_total += live;
        if *dir != cx.start {
            assume(
                d,
                "The docs don’t say whether Claude Code reads a .mcp.json in a folder above the start folder. This map assumes it does, up to the project root.",
            );
        }
        sources.push(
            source(
                &id,
                cx.labels.file(&path),
                format!("{} · {live} approved", count(names.len(), "server")),
                LoadScope::Repo,
                if live > 0 { LoadSourceKind::Sent } else { LoadSourceKind::Skipped },
                if *dir == cx.start {
                    "Project servers shared with the team. Each one needs your approval once."
                } else {
                    "A .mcp.json in a folder above the start folder. This map assumes Claude Code looks for it on the way up to the project root; the docs don’t say."
                },
            )
            .at(&path),
        );
    }

    // Plugin servers follow their plugin.
    let mut names = Vec::new();
    let mut live = 0usize;
    let mut seen = HashSet::new();
    for server in out.mcp_servers.iter().filter(|s| s.from_plugin.is_some()) {
        if !seen.insert(server.id.clone()) {
            continue;
        }
        let plugin = server.from_plugin.as_deref().unwrap_or_default();
        let plugin_name = plugin.split('@').next().unwrap_or(plugin);
        let key = format!("plugin:{plugin_name}:{}", server.name);
        let (status, why) = if !cx.plugin_on.get(plugin).copied().unwrap_or(false) {
            (
                LoadStatus::Off,
                format!("Comes with the {plugin} plugin, which is off or not installed here."),
            )
        } else if disabled.contains(&key) {
            (LoadStatus::Off, format!("Comes with the {plugin} plugin, but is turned off for this project in {state_label}."))
        } else {
            (
                LoadStatus::On,
                format!("Comes with the {plugin} plugin, which is on."),
            )
        };
        names.push(server.name.clone());
        if status == LoadStatus::On {
            live += 1;
        }
        d.item(
            item(
                server.id.clone(),
                EntityKind::McpServer,
                server.name.clone(),
                Some(format!("From plugin {plugin}")),
                LoadScope::Global,
                status,
                why,
                "mcp.plugins",
            )
            .at_str(&server.origin.file)
            .entity(&server.id),
        );
    }
    if !names.is_empty() {
        on_total += live;
        sources.push(
            source(
                "mcp.plugins",
                cx.labels.dir(&cx.homes.claude_dir.join("plugins")),
                format!("{} from plugins · {live} on", count(names.len(), "server")),
                LoadScope::Global,
                if live > 0 {
                    LoadSourceKind::Sent
                } else {
                    LoadSourceKind::Skipped
                },
                "MCP servers that come with your plugins. They follow each plugin’s on/off switch.",
            )
            .at(&cx.homes.claude_dir.join("plugins")),
        );
    }

    group(
        "mcp",
        "MCP tool definitions",
        if on_total == 0 {
            "No MCP servers on".to_string()
        } else {
            format!("tool definitions · {}", count(on_total, "server"))
        },
        "One tool definition for each tool your MCP servers offer.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// Subagents
// ---------------------------------------------------------------------------

fn subagents_group(cx: &Cx<'_>, out: &mut ScanOut, d: &mut Draft) -> LoadGroup {
    struct Entry {
        name: String,
        description: Option<String>,
        file: String,
        scope: LoadScope,
        source_id: String,
        rank: usize,
        entity: Option<String>,
        live: bool,
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut seen = HashSet::new();
    for agent in out.subagents.drain(..) {
        if !seen.insert(agent.id.clone()) {
            continue;
        }
        let plugin = matches!(agent.scope, Scope::Plugin { .. });
        entries.push(Entry {
            live: cx.plugin_live(&agent.scope),
            name: agent.name,
            description: agent.description,
            file: agent.origin.file,
            scope: LoadScope::Global,
            source_id: if plugin {
                "agents.plugins"
            } else {
                "agents.user"
            }
            .to_string(),
            rank: if plugin { 0 } else { 1 },
            entity: Some(agent.id),
        });
    }
    for (i, dir) in cx.chain.iter().enumerate() {
        let folder = dir.join(".claude").join("agents");
        if !folder.is_dir() || same_path(&folder, &cx.homes.claude_dir.join("agents")) {
            continue;
        }
        let mut scratch = ScanOut::default();
        agents_commands::scan_agents_dir(
            &folder,
            &Scope::Project {
                root: fsutil::display(dir),
            },
            &mut scratch,
        );
        for agent in scratch.subagents {
            entries.push(Entry {
                name: agent.name,
                description: agent.description,
                file: agent.origin.file,
                scope: LoadScope::Repo,
                source_id: format!("agents.project.{i}"),
                rank: 2 + i,
                entity: Some(agent.id),
                live: true,
            });
        }
    }

    let mut best: HashMap<String, usize> = HashMap::new();
    for entry in entries.iter().filter(|e| e.live) {
        let rank = best.entry(entry.name.clone()).or_insert(entry.rank);
        *rank = (*rank).max(entry.rank);
    }
    let mut names: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut active: HashMap<String, usize> = HashMap::new();
    for entry in &entries {
        let (status, why) = if !entry.live {
            (
                LoadStatus::Off,
                "Comes with a plugin that is off or not installed here.".to_string(),
            )
        } else if best.get(&entry.name) == Some(&entry.rank) {
            (
                LoadStatus::Active,
                "Listed in the Agent tool as a subagent the model can start.".to_string(),
            )
        } else {
            (
                LoadStatus::Replaced,
                "A subagent with the same name is closer to the start folder. Project subagents beat yours, and yours beat plugin ones.".to_string(),
            )
        };
        if status == LoadStatus::Active {
            *active.entry(entry.source_id.clone()).or_default() += 1;
        }
        names
            .entry(entry.source_id.clone())
            .or_default()
            .push(entry.name.clone());
        let mut row = item(
            format!("claude:agent:{}", entry.file),
            EntityKind::SubAgent,
            entry.name.clone(),
            entry.description.clone(),
            entry.scope,
            status,
            why,
            &entry.source_id,
        )
        .at_str(&entry.file);
        if let Some(id) = &entry.entity {
            row = row.entity(id);
        }
        d.item(row);
    }

    let mut sources = vec![source(
        "agents.builtin",
        "Claude Code (built in)",
        "general-purpose, Explore, Plan and others",
        LoadScope::BuiltIn,
        LoadSourceKind::Sent,
        "Subagents that ship with Claude Code.",
    )];
    let mut card = |id: &str, title: String, path: PathBuf, scope: LoadScope, why: &str| {
        let Some(list) = names.get(id) else {
            return;
        };
        let live = active.get(id).copied().unwrap_or(0);
        sources.push(
            source(
                id,
                title,
                format!("{} · {}", count(list.len(), "subagent"), name_list(list, 3)),
                scope,
                if live > 0 { LoadSourceKind::Sent } else { LoadSourceKind::Replaced },
                why,
            )
            .at(&path)
            .combine(
                LoadCombine::Alongside,
                "Subagents from every folder are listed together. On a name clash the project’s wins over yours, and yours over a plugin’s.",
            ),
        );
    };
    for (i, dir) in cx.chain.iter().enumerate() {
        let folder = dir.join(".claude").join("agents");
        card(
            &format!("agents.project.{i}"),
            cx.labels.dir(&folder),
            folder.clone(),
            LoadScope::Repo,
            "Project subagents. Claude Code scans .claude/agents in every folder from the start folder up to the project root.",
        );
    }
    card(
        "agents.user",
        cx.labels.dir(&cx.homes.claude_dir.join("agents")),
        cx.homes.claude_dir.join("agents"),
        LoadScope::Global,
        "Your subagents, available in every project.",
    );
    card(
        "agents.plugins",
        "Plugin subagents".to_string(),
        cx.homes.claude_dir.join("plugins"),
        LoadScope::Global,
        "Subagents that come with your plugins.",
    );
    let total: usize = active.values().sum();
    group(
        "agents",
        "Subagents in the Agent tool",
        if total == 0 {
            "tool definition · built in only".to_string()
        } else {
            format!(
                "tool definition · {} plus built in",
                count(total, "subagent")
            )
        },
        "The Agent tool lists every subagent type the model can start.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// Skills and commands
// ---------------------------------------------------------------------------

fn skills_group(cx: &Cx<'_>, out: &mut ScanOut, bundled: &[Skill], d: &mut Draft) -> LoadGroup {
    struct Entry {
        id: String,
        kind: EntityKind,
        name: String,
        description: Option<String>,
        file: String,
        scope: LoadScope,
        source_id: String,
        /// Higher wins a name clash. Plugin entries are namespaced and never clash.
        rank: Option<usize>,
        by_name: bool,
        live: bool,
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut seen = HashSet::new();
    for skill in out.skills.drain(..) {
        if !seen.insert(skill.id.clone()) {
            continue;
        }
        let plugin = matches!(skill.scope, Scope::Plugin { .. });
        entries.push(Entry {
            live: cx.plugin_live(&skill.scope),
            by_name: skill.allow_implicit_invocation == Some(false),
            id: skill.id,
            kind: EntityKind::Skill,
            name: skill.name,
            description: skill.description,
            file: skill.origin.file,
            scope: LoadScope::Global,
            source_id: if plugin {
                "skills.plugins"
            } else {
                "skills.user"
            }
            .to_string(),
            rank: (!plugin).then_some(usize::MAX),
        });
    }
    for command in out.commands.drain(..) {
        if !seen.insert(command.id.clone()) {
            continue;
        }
        let plugin = matches!(command.scope, Scope::Plugin { .. });
        entries.push(Entry {
            live: cx.plugin_live(&command.scope),
            by_name: command.disable_model_invocation,
            id: command.id,
            kind: EntityKind::SlashCommand,
            name: command.name,
            description: command.description,
            file: command.origin.file,
            scope: LoadScope::Global,
            source_id: if plugin {
                "skills.plugins"
            } else {
                "commands.user"
            }
            .to_string(),
            rank: None,
        });
    }
    for skill in bundled {
        entries.push(Entry {
            id: skill.id.clone(),
            kind: EntityKind::Skill,
            name: skill.name.clone(),
            description: skill.description.clone(),
            file: String::new(),
            scope: LoadScope::BuiltIn,
            source_id: "skills.builtin".to_string(),
            rank: None,
            by_name: skill.allow_implicit_invocation == Some(false),
            live: true,
        });
    }
    let user_skills = cx.homes.claude_dir.join("skills");
    let user_commands = cx.homes.claude_dir.join("commands");
    for (i, dir) in cx.chain.iter().enumerate() {
        let scope = Scope::Project {
            root: fsutil::display(dir),
        };
        let dot = dir.join(".claude");
        let mut scratch = ScanOut::default();
        if !same_path(&dot.join("skills"), &user_skills) {
            skills::scan_dir(&dot.join("skills"), &scope, &mut scratch);
        }
        if !same_path(&dot.join("commands"), &user_commands) {
            agents_commands::scan_commands_dir(&dot.join("commands"), &scope, &mut scratch);
        }
        for skill in scratch.skills {
            entries.push(Entry {
                by_name: skill.allow_implicit_invocation == Some(false),
                id: skill.id,
                kind: EntityKind::Skill,
                name: skill.name,
                description: skill.description,
                file: skill.origin.file,
                scope: LoadScope::Repo,
                source_id: format!("skills.project.{i}"),
                rank: Some(i),
                live: true,
            });
        }
        for command in scratch.commands {
            entries.push(Entry {
                by_name: command.disable_model_invocation,
                id: command.id,
                kind: EntityKind::SlashCommand,
                name: command.name,
                description: command.description,
                file: command.origin.file,
                scope: LoadScope::Repo,
                source_id: format!("commands.project.{i}"),
                rank: None,
                live: true,
            });
        }
    }

    let mut best: HashMap<String, usize> = HashMap::new();
    for entry in &entries {
        if let (EntityKind::Skill, Some(rank)) = (entry.kind, entry.rank) {
            let top = best.entry(entry.name.clone()).or_insert(rank);
            *top = (*top).max(rank);
        }
    }
    #[derive(Default)]
    struct Tally {
        total: usize,
        listed: usize,
        by_name: usize,
    }
    let mut tallies: BTreeMap<String, Tally> = BTreeMap::new();
    let mut listed_total = 0usize;
    for entry in &entries {
        let replaced = entry.kind == EntityKind::Skill
            && entry
                .rank
                .is_some_and(|rank| best.get(&entry.name).is_some_and(|top| *top != rank));
        let (status, why) = if !entry.live {
            (
                LoadStatus::Off,
                "Comes with a plugin that is off or not installed here.",
            )
        } else if replaced {
            (
                LoadStatus::Replaced,
                "A skill with the same name wins: your personal skills beat project skills, and a closer project folder beats one further up.",
            )
        } else if entry.by_name {
            (
                LoadStatus::ByName,
                "disable-model-invocation is set, so its description is left out of the model’s context. It runs when you type /name.",
            )
        } else {
            (
                LoadStatus::Listed,
                "Its name and description are in the list the model sees.",
            )
        };
        let tally = tallies.entry(entry.source_id.clone()).or_default();
        tally.total += 1;
        match status {
            LoadStatus::Listed => {
                tally.listed += 1;
                listed_total += 1;
            }
            LoadStatus::ByName => tally.by_name += 1,
            _ => {}
        }
        let row = item(
            entry.id.clone(),
            entry.kind,
            entry.name.clone(),
            entry.description.clone(),
            entry.scope,
            status,
            why,
            &entry.source_id,
        )
        .at_str(&entry.file);
        d.item(row.entity(&entry.id));
    }

    let mut parent_commands = false;
    const COMBINED: &str = "Skills and commands from every folder are listed together. Personal skills win a name clash with project skills; plugin skills are namespaced, so they never clash.";
    let mut sources = Vec::new();
    let mut card =
        |id: &str, title: String, path: PathBuf, scope: LoadScope, noun: &str, why: &str| {
            let Some(tally) = tallies.get(id) else {
                return;
            };
            let mut parts = vec![count(tally.total, noun), format!("{} listed", tally.listed)];
            if tally.by_name > 0 {
                parts.push(format!("{} by /name", tally.by_name));
            }
            let mut src = source(
                id,
                title,
                parts.join(" · "),
                scope,
                if tally.listed + tally.by_name > 0 {
                    LoadSourceKind::Sent
                } else {
                    LoadSourceKind::Skipped
                },
                why,
            );
            if scope != LoadScope::BuiltIn {
                src = src.at(&path).combine(LoadCombine::Combined, COMBINED);
            }
            sources.push(src);
        };
    for (i, dir) in cx.chain.iter().enumerate() {
        let dot = dir.join(".claude");
        card(
            &format!("skills.project.{i}"),
            cx.labels.dir(&dot.join("skills")),
            dot.join("skills"),
            LoadScope::Repo,
            "skill",
            "Project skills. Claude Code loads .claude/skills from the start folder and every folder above it, up to the project root.",
        );
        card(
            &format!("commands.project.{i}"),
            cx.labels.dir(&dot.join("commands")),
            dot.join("commands"),
            LoadScope::Repo,
            "command",
            "Project commands, listed together with skills.",
        );
        if *dir != cx.start && tallies.contains_key(&format!("commands.project.{i}")) {
            parent_commands = true;
        }
    }
    card(
        "skills.user",
        cx.labels.dir(&user_skills),
        user_skills.clone(),
        LoadScope::Global,
        "skill",
        "Your skills, available in every project.",
    );
    card(
        "commands.user",
        cx.labels.dir(&user_commands),
        user_commands.clone(),
        LoadScope::Global,
        "command",
        "Your commands, listed together with skills.",
    );
    card(
        "skills.plugins",
        "Plugin skills and commands".to_string(),
        cx.homes.claude_dir.join("plugins"),
        LoadScope::Global,
        "item",
        "Skills and commands that come with your plugins. They follow each plugin’s on/off switch.",
    );
    card(
        "skills.builtin",
        "Claude Code (built in)".to_string(),
        PathBuf::new(),
        LoadScope::BuiltIn,
        "skill",
        "Skills that ship with Claude Code.",
    );

    // Nested `.claude/skills` below the start folder load on demand; others are out of reach.
    let nested: Vec<PathBuf> = d
        .index
        .dirs
        .iter()
        .filter(|f| f.claude_skills && !cx.on_chain(&f.dir))
        .map(|f| f.dir.join(".claude").join("skills"))
        .collect();
    let (below, elsewhere): (Vec<_>, Vec<_>) =
        nested.into_iter().partition(|p| p.starts_with(cx.start));
    if !below.is_empty() {
        sources.push(source(
            "skills.ondemand",
            format!("{} below {}", count(below.len(), ".claude/skills folder"), cx.labels.dir(cx.start)),
            "On demand: when Claude works on files there",
            LoadScope::Repo,
            LoadSourceKind::OnDemand,
            "Skills in folders below the start folder load the first time Claude reads or edits a file in that folder.",
        ));
    }
    if !elsewhere.is_empty() {
        sources.push(source(
            "skills.offpath",
            count(elsewhere.len(), "other .claude/skills folder"),
            "Not on path from this start folder",
            LoadScope::Repo,
            LoadSourceKind::OffPath,
            "These folders are neither above the start folder nor below it, so Claude Code doesn’t look in them.",
        ));
    }

    if parent_commands {
        assume(
            d,
            "The docs don’t say whether Claude Code reads .claude/commands in a folder above the start folder. This map assumes it does, like .claude/skills.",
        );
    }
    group(
        "skills",
        format!("Skills list ({})", num(listed_total as u64)),
        format!(
            "{} listed",
            count(listed_total, "skill or command")
                .replace("skill or commands", "skills and commands")
        ),
        "The name and description of each skill and command the model may use without being asked.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// Instruction files
// ---------------------------------------------------------------------------

/// `@path` tokens outside code fences and code spans.
fn import_tokens(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut fence: Option<&str> = None;
    for line in text.lines() {
        let trimmed = line.trim_start();
        if let Some(open) = fence {
            if trimmed.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") {
            fence = Some("```");
            continue;
        }
        if trimmed.starts_with("~~~") {
            fence = Some("~~~");
            continue;
        }
        // Drop inline code spans: the odd-numbered pieces between backticks.
        let plain: String = line
            .split('`')
            .enumerate()
            .filter(|(i, _)| i % 2 == 0)
            .map(|(_, part)| part)
            .collect::<Vec<_>>()
            .join(" ");
        for word in plain.split_whitespace() {
            let Some(raw) = word.strip_prefix('@') else {
                continue;
            };
            let token = raw.trim_end_matches([',', ';', ':', ')', '!', '?', '.']);
            if !token.is_empty() {
                tokens.push(token.to_string());
            }
        }
    }
    tokens
}

/// One instruction file that loads, with the file that pulled it in.
struct Loaded {
    path: PathBuf,
    text: String,
    importer: Option<PathBuf>,
    imports: Vec<String>,
}

/// Read `path` and everything it imports, depth first, skipping files already loaded.
fn load_with_imports(
    homes: &Homes,
    path: &Path,
    importer: Option<&Path>,
    hops: usize,
    seen: &mut HashSet<PathBuf>,
    loaded: &mut Vec<Loaded>,
) {
    let Some(text) = read(path) else {
        return;
    };
    let key = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    if !seen.insert(key) {
        return;
    }
    let base = path.parent().unwrap_or(path);
    let targets: Vec<(String, PathBuf)> = import_tokens(&text)
        .into_iter()
        .map(|token| {
            let target = if token.starts_with('~') {
                homes.expand_tilde(&token)
            } else {
                base.join(&token)
            };
            (token, target)
        })
        .filter(|(_, target)| target.is_file())
        .collect();
    let index = loaded.len();
    loaded.push(Loaded {
        path: path.to_path_buf(),
        text,
        importer: importer.map(Path::to_path_buf),
        imports: targets.iter().map(|(token, _)| token.clone()).collect(),
    });
    if hops == 0 {
        loaded[index].imports.clear();
        return;
    }
    for (_, target) in targets {
        load_with_imports(homes, &target, Some(path), hops - 1, seen, loaded);
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// How one batch of instruction files is labelled.
struct DocKind<'a> {
    /// Card id prefix: `global` or `project`.
    prefix: &'a str,
    scope: LoadScope,
    /// Short note after the size, such as `project root`.
    tag: &'a str,
    why: &'a str,
}

/// Push a card and an inventory row for each loaded file.
fn push_loaded(
    cx: &Cx<'_>,
    d: &mut Draft,
    sources: &mut Vec<LoadSource>,
    loaded: Vec<Loaded>,
    kind: &DocKind<'_>,
) {
    let DocKind {
        prefix,
        scope,
        tag,
        why,
    } = *kind;
    let combine = JOINED;
    for file in loaded {
        let id = format!("{prefix}.{}", sources.len());
        let label = cx.labels.file(&file.path);
        let bytes = num(file.text.len() as u64);
        let (sub, why) = match &file.importer {
            Some(importer) => (
                format!("{bytes} bytes · imported by {}", file_name(importer)),
                format!("Pulled in by an @ import in {}.", cx.labels.file(importer)),
            ),
            None => (format!("{bytes} bytes · {tag}"), why.to_string()),
        };
        let detail = outline(label.clone(), &file.path, &file.text, file.imports.clone());
        d.item(
            item(
                format!("claude:doc:{}", fsutil::display(&file.path)),
                EntityKind::Memory,
                label.clone(),
                Some(format!("{bytes} bytes")),
                scope,
                LoadStatus::Sent,
                why.clone(),
                &id,
            )
            .at(&file.path)
            .with(detail.clone()),
        );
        sources.push(
            source(&id, label, sub, scope, LoadSourceKind::Sent, why)
                .at(&file.path)
                .with(detail)
                .combine(LoadCombine::Combined, combine),
        );
    }
}

const JOINED: &str = "All instruction files are joined, broadest first: yours, then each folder from the top down to the start folder.";

fn global_instructions_group(cx: &Cx<'_>, seen: &mut HashSet<PathBuf>, d: &mut Draft) -> LoadGroup {
    let mut sources = Vec::new();
    if !cx.homes.sandbox {
        let mut loaded = Vec::new();
        load_with_imports(
            cx.homes,
            Path::new(MANAGED_CLAUDE_MD),
            None,
            MAX_IMPORT_HOPS,
            seen,
            &mut loaded,
        );
        push_loaded(
            cx,
            d,
            &mut sources,
            loaded,
            &DocKind {
                prefix: "global",
                scope: LoadScope::Global,
                tag: "managed policy",
                why: "Instructions set by your organisation. They load in every project, first.",
            },
        );
    }
    let user = cx.homes.claude_dir.join("CLAUDE.md");
    let mut loaded = Vec::new();
    load_with_imports(cx.homes, &user, None, MAX_IMPORT_HOPS, seen, &mut loaded);
    if loaded.is_empty() && user.is_file() {
        sources.push(
            source(
                "global.empty",
                cx.labels.file(&user),
                "Skipped: could not be read",
                LoadScope::Global,
                LoadSourceKind::Skipped,
                "The file exists but could not be read as text.",
            )
            .at(&user),
        );
    }
    push_loaded(
        cx,
        d,
        &mut sources,
        loaded,
        &DocKind {
            prefix: "global",
            scope: LoadScope::Global,
            tag: "your global file",
            why: "Your own instructions. They load in every project.",
        },
    );
    rule_cards(
        cx,
        d,
        &mut sources,
        "global.rules",
        &cx.homes.claude_dir.join("rules"),
        LoadScope::Global,
        "Your personal rules apply in every project.",
    );

    let sent = sources
        .iter()
        .filter(|s| s.kind == LoadSourceKind::Sent)
        .count();
    group(
        "global",
        "Your global instructions",
        if sent == 0 {
            "Nothing to send".to_string()
        } else {
            format!("context · {}", count(sent, "file"))
        },
        "Your CLAUDE.md and personal rules, sent in every project.",
        sources,
    )
}

/// `claude-md-or-agents-md` (default), `claude-md-and-agents-md` or `managed-only`, read from
/// user and managed settings only.
fn instruction_files_mode(cx: &Cx<'_>) -> String {
    cx.settings
        .files
        .iter()
        .filter(|f| matches!(f.scope, Scope::User | Scope::Managed))
        .find_map(|f| {
            f.value
                .get("pluginConfigs")?
                .get(AGENTS_MD_PLUGIN)?
                .get("options")?
                .get("instructionFiles")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or_else(|| "claude-md-or-agents-md".to_string())
}

fn project_instructions_group(
    cx: &Cx<'_>,
    seen: &mut HashSet<PathBuf>,
    d: &mut Draft,
) -> LoadGroup {
    let mode = instruction_files_mode(cx);
    let managed_only = mode == "managed-only";
    // Every folder from the top of the disk down to the start folder, without the disk root.
    let mut walk: Vec<&Path> = cx
        .start
        .ancestors()
        .filter(|dir| dir.parent().is_some())
        .collect();
    walk.reverse();
    let is_home = |dir: &Path| same_path(&dir.join(".claude"), &cx.homes.claude_dir);
    let claude_files = |dir: &Path| -> Vec<PathBuf> {
        let mut files = vec![dir.join("CLAUDE.md")];
        if !is_home(dir) {
            files.push(dir.join(".claude").join("CLAUDE.md"));
        }
        files.push(dir.join("CLAUDE.local.md"));
        files.into_iter().filter(|p| p.is_file()).collect()
    };
    let first_claude_md: Option<PathBuf> = walk.iter().find_map(|dir| {
        claude_files(dir)
            .into_iter()
            .find(|p| file_name(p) == "CLAUDE.md")
    });

    let mut sources = Vec::new();
    let mut skipped_agents: Vec<PathBuf> = Vec::new();
    for dir in &walk {
        let tag = if *dir == cx.start {
            if *dir == cx.root {
                "project root"
            } else {
                "start folder"
            }
        } else if *dir == cx.root {
            "project root"
        } else if dir.starts_with(&cx.root) {
            "between the root and the start folder"
        } else {
            "parent folder"
        };
        if managed_only {
            for path in claude_files(dir) {
                sources.push(
                    source(
                        format!("project.{}", sources.len()),
                        cx.labels.file(&path),
                        "Skipped: only managed instructions load",
                        LoadScope::Repo,
                        LoadSourceKind::Skipped,
                        "Your settings set Project instructions to managed-only, so project instruction files are left out.",
                    )
                    .at(&path),
                );
            }
            continue;
        }
        for path in claude_files(dir) {
            let mut loaded = Vec::new();
            load_with_imports(cx.homes, &path, None, MAX_IMPORT_HOPS, seen, &mut loaded);
            let why = if *dir == cx.start {
                "The start folder’s file, read last so it has the final word."
            } else {
                "Claude Code reads CLAUDE.md in the start folder and in every folder above it."
            };
            push_loaded(
                cx,
                d,
                &mut sources,
                loaded,
                &DocKind {
                    prefix: "project",
                    scope: LoadScope::Repo,
                    tag,
                    why,
                },
            );
        }
        let agents = dir.join("AGENTS.md");
        if !agents.is_file() {
            continue;
        }
        let key = agents.canonicalize().unwrap_or_else(|_| agents.clone());
        if seen.contains(&key) {
            continue;
        }
        if mode == "claude-md-and-agents-md" || first_claude_md.is_none() {
            let mut loaded = Vec::new();
            load_with_imports(cx.homes, &agents, None, MAX_IMPORT_HOPS, seen, &mut loaded);
            let why = if first_claude_md.is_none() {
                "No CLAUDE.md exists in the start folder or above it, so Claude Code reads AGENTS.md instead."
            } else {
                "Your settings set Project instructions to load both CLAUDE.md and AGENTS.md."
            };
            push_loaded(
                cx,
                d,
                &mut sources,
                loaded,
                &DocKind {
                    prefix: "project",
                    scope: LoadScope::Repo,
                    tag,
                    why,
                },
            );
        } else {
            skipped_agents.push(agents);
        }
    }
    let blocker = first_claude_md
        .as_ref()
        .map(|p| cx.labels.file(p))
        .unwrap_or_default();
    for path in &skipped_agents {
        let id = format!("project.{}", sources.len());
        let why = format!(
            "Claude Code reads AGENTS.md only when no CLAUDE.md exists in the start folder or above it, and {blocker} counts. A CLAUDE.md containing @AGENTS.md would bring it in."
        );
        let label = cx.labels.file(path);
        let text = read(path).unwrap_or_default();
        d.item(
            item(
                format!("claude:doc:{}", fsutil::display(path)),
                EntityKind::Memory,
                label.clone(),
                Some(format!("{} bytes", num(text.len() as u64))),
                LoadScope::Repo,
                LoadStatus::Skipped,
                why.clone(),
                &id,
            )
            .at(path)
            .with(outline(label.clone(), path, &text, Vec::new())),
        );
        sources.push(
            source(
                &id,
                label,
                "Skipped: a CLAUDE.md on the path counts",
                LoadScope::Repo,
                LoadSourceKind::Skipped,
                why,
            )
            .at(path),
        );
    }
    let in_project: Vec<String> = skipped_agents
        .iter()
        .filter(|p| p.starts_with(&cx.root))
        .map(|p| cx.labels.file(p))
        .collect();
    if !in_project.is_empty() {
        d.warn(
            if in_project.len() == 1 {
                format!("{} doesn’t reach Claude Code", in_project[0])
            } else {
                format!("{} AGENTS.md files don’t reach Claude Code", in_project.len())
            },
            format!("{blocker} makes Claude Code skip AGENTS.md here. Add a CLAUDE.md containing @AGENTS.md, or set Project instructions to load both in /config."),
        );
    }

    // CLAUDE.md files elsewhere in the project.
    let nested: Vec<PathBuf> = d
        .index
        .dirs
        .iter()
        .filter(|f| !cx.on_chain(&f.dir))
        .flat_map(|f| {
            [
                (f.claude_md, f.dir.join("CLAUDE.md")),
                (f.dot_claude_md, f.dir.join(".claude").join("CLAUDE.md")),
                (f.claude_local, f.dir.join("CLAUDE.local.md")),
            ]
            .into_iter()
            .filter(|(present, _)| *present)
            .map(|(_, path)| path)
        })
        .collect();
    let (below, elsewhere): (Vec<_>, Vec<_>) =
        nested.into_iter().partition(|p| p.starts_with(cx.start));
    let mut listed = 0usize;
    let mut bulk = |d: &mut Draft, id: &str, files: &[PathBuf], status: LoadStatus, why: &str| {
        for path in files {
            if listed >= MAX_NESTED_ITEMS {
                break;
            }
            listed += 1;
            d.item(
                item(
                    format!("claude:doc:{}", fsutil::display(path)),
                    EntityKind::Memory,
                    cx.labels.file(path),
                    Some("Instruction file".to_string()),
                    LoadScope::Repo,
                    status,
                    why,
                    id,
                )
                .at(path),
            );
        }
    };
    if !below.is_empty() {
        let why =
            "CLAUDE.md files below the start folder load when Claude reads files in their folders.";
        bulk(d, "project.ondemand", &below, LoadStatus::OnDemand, why);
        sources.push(source(
            "project.ondemand",
            format!(
                "{} below {}",
                count(below.len(), "CLAUDE.md file"),
                cx.labels.dir(cx.start)
            ),
            "On demand: when Claude reads files there",
            LoadScope::Repo,
            LoadSourceKind::OnDemand,
            why,
        ));
    }
    if !elsewhere.is_empty() {
        let why = "Claude Code reads CLAUDE.md in the start folder and above, and on demand below it. These are in other folders.";
        bulk(d, "project.offpath", &elsewhere, LoadStatus::OffPath, why);
        sources.push(source(
            "project.offpath",
            count(elsewhere.len(), "other CLAUDE.md file"),
            "Not read: outside the start folder",
            LoadScope::Repo,
            LoadSourceKind::OffPath,
            why,
        ));
    }

    let sent = sources
        .iter()
        .filter(|s| s.kind == LoadSourceKind::Sent)
        .count();
    group(
        "project",
        "Project instructions",
        if sent == 0 {
            "Nothing to send".to_string()
        } else {
            format!("context · {}", count(sent, "file"))
        },
        "CLAUDE.md files from the start folder up, with any @imports.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

fn markdown_files(dir: &Path, depth: usize, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(Result::ok).map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            if depth < 6 {
                markdown_files(&path, depth + 1, files);
            }
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            files.push(path);
        }
    }
}

/// One card per rules folder, one row per rule. Rules with `paths:` load on demand.
fn rule_cards(
    cx: &Cx<'_>,
    d: &mut Draft,
    sources: &mut Vec<LoadSource>,
    id: &str,
    folder: &Path,
    scope: LoadScope,
    why: &str,
) {
    let mut files = Vec::new();
    markdown_files(folder, 0, &mut files);
    if files.is_empty() {
        return;
    }
    let mut at_start = 0usize;
    for path in &files {
        let text = read(path).unwrap_or_default();
        let parsed = frontmatter::parse(&text);
        let scoped = parsed.frontmatter.fields.contains_key("paths");
        if !scoped {
            at_start += 1;
        }
        let label = cx.labels.file(path);
        d.item(
            item(
                format!("claude:rule:{}", fsutil::display(path)),
                EntityKind::Memory,
                label.clone(),
                Some(format!("{} bytes", num(text.len() as u64))),
                scope,
                if scoped { LoadStatus::OnDemand } else { LoadStatus::Sent },
                if scoped {
                    "This rule lists paths:, so it loads when Claude reads or edits a matching file."
                } else {
                    "No paths: list, so it loads at the start of every session."
                },
                id,
            )
            .at(path)
            .with(outline(label, path, &text, Vec::new())),
        );
    }
    let on_demand = files.len() - at_start;
    let mut parts = vec![count(files.len(), "rule")];
    if at_start > 0 {
        parts.push(format!("{at_start} at start"));
    }
    if on_demand > 0 {
        parts.push(format!("{on_demand} on demand"));
    }
    sources.push(
        source(
            id,
            cx.labels.dir(folder),
            parts.join(" · "),
            scope,
            if at_start > 0 { LoadSourceKind::Sent } else { LoadSourceKind::OnDemand },
            why,
        )
        .at(folder)
        .combine(LoadCombine::Combined, "Rules without paths: are added to the instructions at the start. Rules with paths: are added when a matching file is opened."),
    );
}

fn rules_group(cx: &Cx<'_>, d: &mut Draft) -> Option<LoadGroup> {
    let mut sources = Vec::new();
    let mut walk: Vec<&Path> = cx
        .start
        .ancestors()
        .filter(|dir| dir.parent().is_some())
        .collect();
    walk.reverse();
    for dir in walk {
        let folder = dir.join(".claude").join("rules");
        if same_path(&folder, &cx.homes.claude_dir.join("rules")) {
            continue;
        }
        let id = format!("rules.{}", sources.len());
        let before = sources.len();
        rule_cards(
            cx,
            d,
            &mut sources,
            &id,
            &folder,
            LoadScope::Repo,
            "Project rules, kept beside the project’s CLAUDE.md.",
        );
        if sources.len() > before && dir != cx.start {
            assume(
                d,
                "The docs don’t say whether Claude Code reads .claude/rules in a folder above the start folder. This map assumes it does, like CLAUDE.md.",
            );
        }
    }
    if sources.is_empty() {
        return None;
    }
    let at_start = sources
        .iter()
        .filter(|s| s.kind == LoadSourceKind::Sent)
        .count();
    Some(group(
        "rules",
        "Rules",
        if at_start > 0 { "context · loaded at start" } else { "context · on demand only" },
        "Files in .claude/rules. Rules without paths: load at the start; rules with paths: load when Claude works on matching files.",
        sources,
    ))
}

// ---------------------------------------------------------------------------
// Auto memory
// ---------------------------------------------------------------------------

fn auto_memory_group(cx: &Cx<'_>, d: &mut Draft) -> LoadGroup {
    const WHY: &str = "Claude’s own notes for this project. The first 200 lines or 25 KB of MEMORY.md load at the start.";
    let disabled = cx.setting("autoMemoryEnabled").and_then(Value::as_bool) == Some(false);
    let store = cx.homes.claude_dir.join("projects");
    let mut keys = vec![memories::encoded_project(&cx.root)];
    if let Ok(canonical) = cx.root.canonicalize() {
        keys.push(memories::encoded_project(&canonical));
    }
    keys.push(memories::encoded_project(cx.start));
    let found = keys
        .iter()
        .map(|key| store.join(key).join("memory").join("MEMORY.md"))
        .find(|path| path.is_file());
    let card = match found.as_ref().and_then(|path| read(path).map(|text| (path, text))) {
        _ if disabled => source(
            "memory.off",
            "Auto memory",
            "Skipped: turned off in settings",
            LoadScope::Global,
            LoadSourceKind::Skipped,
            "autoMemoryEnabled is false in your settings, so Claude Code doesn’t load or write project notes.",
        ),
        Some((path, text)) => {
            let lines = text.lines().count();
            let cut = lines > MEMORY_LINES || text.len() > MEMORY_BYTES;
            let folder = path.parent().unwrap_or(path);
            let topics = fs::read_dir(folder)
                .map(|entries| {
                    entries
                        .filter_map(Result::ok)
                        .filter(|e| {
                            let p = e.path();
                            p.extension().and_then(|x| x.to_str()) == Some("md") && file_name(&p) != "MEMORY.md"
                        })
                        .count()
                })
                .unwrap_or(0);
            let mut why = format!("Stored in your home folder, one per git repository. {} load.", if cut {
                format!("Only the first {MEMORY_LINES} lines or 25 KB of its {}", count(lines, "line"))
            } else {
                format!("All {}", count(lines, "line"))
            });
            if topics > 0 {
                why.push_str(&format!(" {} beside it load when Claude opens them.", count(topics, "topic file")));
            }
            let label = cx.labels.file(path);
            let detail = outline(label.clone(), path, &text, Vec::new());
            d.item(
                item(
                    format!("claude:memory:{}", fsutil::display(path)),
                    EntityKind::Memory,
                    "MEMORY.md",
                    Some(format!("Auto memory · {}", count(lines, "line"))),
                    LoadScope::Global,
                    LoadStatus::Sent,
                    why.clone(),
                    "memory.file",
                )
                .at(path)
                .with(detail.clone()),
            );
            source(
                "memory.file",
                format!("MEMORY.md · {}", count(lines, "line")),
                if cut { "first 200 lines or 25 KB load".to_string() } else { "in ~/.claude/projects/…/memory/".to_string() },
                LoadScope::Global,
                LoadSourceKind::Sent,
                why,
            )
            .at(path)
            .with(detail)
        }
        None => source(
            "memory.none",
            "Auto memory",
            "Nothing saved for this project yet",
            LoadScope::Global,
            LoadSourceKind::Skipped,
            "No MEMORY.md exists for this project yet. Claude Code creates it when it first saves a note.",
        ),
    };
    let sent = card.kind == LoadSourceKind::Sent;
    group(
        "memory",
        "Auto memory",
        if sent {
            "context · MEMORY.md"
        } else {
            "Nothing to send"
        },
        WHY,
        vec![card],
    )
}

// ---------------------------------------------------------------------------
// Settings layers, plugins and hooks
// ---------------------------------------------------------------------------

fn settings_file_id(index: usize) -> String {
    format!("settings.{index}")
}

fn settings_group(cx: &Cx<'_>, out: &ScanOut, plugin_ids: &[String], d: &mut Draft) -> LoadGroup {
    const PER_KEY: &str = "Each key comes from the closest file that sets it: managed, then local, then project, then yours. Permission rules and hooks from every file are added together.";
    let mut sources = Vec::new();
    for (i, file) in cx.settings.files.iter().enumerate() {
        let (scope, kind_label, why) = match &file.scope {
            Scope::Managed => (LoadScope::Global, "managed", "Set by your organisation. It overrides every other settings file."),
            Scope::Project { .. } if file.local => (
                LoadScope::Repo,
                "local · not shared",
                "Your private settings for this project. Claude Code reads this file at the repository root.",
            ),
            Scope::Project { .. } => (
                LoadScope::Repo,
                "project · shared",
                "The project’s shared settings. Claude Code reads this file from the folder it starts in.",
            ),
            _ if file.local => (LoadScope::Global, "yours · local", "Your personal local settings, in every project."),
            _ => (LoadScope::Global, "yours", "Your personal settings, in every project."),
        };
        let keys = file.value.as_object().cloned().unwrap_or_default();
        sources.push(
            source(
                settings_file_id(i),
                cx.labels.file(&file.path),
                format!("{kind_label} · {}", count(keys.len(), "key")),
                scope,
                LoadSourceKind::Sent,
                why,
            )
            .at(&file.path)
            .combine(LoadCombine::PerKey, PER_KEY)
            .with(keys_detail("Keys it sets", &keys)),
        );
    }
    // Shared project settings elsewhere on the path are not read.
    if cx.root != cx.start {
        for dir in cx.chain.iter().filter(|dir| dir.as_path() != cx.start) {
            let path = dir.join(".claude").join("settings.json");
            if path.is_file() && !same_path(&path, &cx.homes.claude_dir.join("settings.json")) {
                let owner = cx.labels.dir(dir);
                sources.push(
                    source(
                        format!("settings.offpath.{}", sources.len()),
                        cx.labels.file(&path),
                        format!("Not read: only when starting in {owner}"),
                        LoadScope::Repo,
                        LoadSourceKind::OffPath,
                        format!("Claude Code reads the shared .claude/settings.json from the folder it starts in. Start in {owner} to load this file."),
                    )
                    .at(&path),
                );
                d.warn(
                    format!("{} isn’t read from this start folder", cx.labels.file(&path)),
                    format!("Shared project settings load only from the folder Claude Code starts in. Its permissions, hooks and plugins apply when you start in {owner}."),
                );
            }
        }
    }

    for id in plugin_ids {
        let installed = out.plugins.iter().any(|p| p.id == *id && p.installed);
        let decided = plugin_setting(&cx.settings, id);
        let source_id = decided
            .and_then(|(_, file)| cx.settings.files.iter().position(|f| f.path == file.path))
            .map(settings_file_id);
        let scope = match decided.map(|(_, file)| &file.scope) {
            Some(Scope::Project { .. }) => LoadScope::Repo,
            _ => LoadScope::Global,
        };
        let description = out
            .plugins
            .iter()
            .find(|p| p.id == *id)
            .and_then(|p| p.description.clone());
        let (status, why) = match decided {
            Some((true, file)) if !installed => (
                LoadStatus::NotInstalled,
                format!(
                    "{} turns it on, but it isn’t installed on this computer, so it adds nothing.",
                    cx.labels.file(&file.path)
                ),
            ),
            Some((true, file)) => (
                LoadStatus::On,
                format!(
                    "Turned on in {}. Its skills, subagents, commands and MCP servers load here.",
                    cx.labels.file(&file.path)
                ),
            ),
            Some((false, file)) => (
                LoadStatus::Off,
                format!("Turned off in {}.", cx.labels.file(&file.path)),
            ),
            None => (
                LoadStatus::Off,
                "Installed, but no settings file read from this start folder turns it on."
                    .to_string(),
            ),
        };
        if status == LoadStatus::NotInstalled {
            d.warn(
                "A plugin is turned on but not installed",
                format!("{id} is enabled in settings but isn’t installed, so it adds nothing."),
            );
        }
        let mut row = item(
            format!("claude:plugin:{id}"),
            EntityKind::Plugin,
            id.clone(),
            description,
            scope,
            status,
            why,
            source_id.as_deref().unwrap_or("settings.0"),
        );
        if source_id.is_none() {
            row.source_id = None;
        }
        if let Some((_, file)) = decided {
            row = row.at(&file.path);
        }
        d.item(row.entity(id));
    }

    group(
        "settings",
        "Settings",
        count(cx.settings.files.len(), "file"),
        "Permissions, environment and plugin switches. They shape the session without being part of the prompt.",
        sources,
    )
}

fn hooks_group(cx: &Cx<'_>, out: &ScanOut, d: &mut Draft) -> LoadGroup {
    let all_off = cx.setting("disableAllHooks").and_then(Value::as_bool) == Some(true);
    // One card per settings file that defines hooks.
    let mut files: Vec<(String, LoadScope, Vec<String>)> = Vec::new();
    for event in &out.hooks {
        let file = event
            .entries
            .first()
            .map(|e| e.origin.file.clone())
            .unwrap_or_default();
        let scope = if matches!(event.scope, Scope::Project { .. }) {
            LoadScope::Repo
        } else {
            LoadScope::Global
        };
        let index = match files.iter().position(|(path, _, _)| *path == file) {
            Some(index) => index,
            None => {
                files.push((file.clone(), scope, Vec::new()));
                files.len() - 1
            }
        };
        files[index].2.push(event.event.clone());
        d.item(
            item(
                event.id.clone(),
                EntityKind::Hook,
                event.event.clone(),
                Some(count(event.entries.len(), "hook")),
                scope,
                if all_off {
                    LoadStatus::Off
                } else {
                    LoadStatus::On
                },
                if all_off {
                    "disableAllHooks is set in your settings, so no hook runs.".to_string()
                } else {
                    format!("Runs on the {} event in this session.", event.event)
                },
                &format!("hooks.{index}"),
            )
            .at_str(&file)
            .entity(&event.id),
        );
    }
    let total: usize = files.iter().map(|(_, _, names)| names.len()).sum();
    let sources: Vec<LoadSource> = files
        .iter()
        .enumerate()
        .map(|(i, (file, scope, names))| {
            let path = Path::new(file);
            source(
                format!("hooks.{i}"),
                cx.labels.file(path),
                format!("{} · {}", count(names.len(), "event"), name_list(names, 2)),
                *scope,
                if all_off {
                    LoadSourceKind::Skipped
                } else {
                    LoadSourceKind::Sent
                },
                "Commands Claude Code runs on these events. Hooks from every settings file run.",
            )
            .at(path)
            .combine(
                LoadCombine::Alongside,
                "Hooks from every settings file are added together.",
            )
        })
        .collect();
    group(
        "hooks",
        "Hooks",
        if total == 0 {
            "None configured".to_string()
        } else if all_off {
            "All turned off".to_string()
        } else {
            count(total, "event")
        },
        "Commands Claude Code runs around the session, for example before a tool call. They never enter the prompt.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// After compaction
// ---------------------------------------------------------------------------

/// Environment variables in a settings file's `env` block that change compaction.
const COMPACTION_ENV: [&str; 2] = ["CLAUDE_CODE_AUTO_COMPACT_WINDOW", "DISABLE_COMPACT"];

/// What Claude Code sends after it compacts, in the order its sessions record it, from the
/// "What survives compaction" table in the Claude Code docs.
fn compaction_band(
    cx: &Cx<'_>,
    bands: &[LoadBand],
    items: &[crate::model::LoadItem],
    hooks: &CompactionHooks,
) -> LoadBand {
    let off = env_setting(cx, "DISABLE_COMPACT")
        .is_some_and(|(value, _)| !matches!(value.as_str(), "" | "0" | "false"));
    // Instruction files that load on demand: subfolder CLAUDE.md files and rules with paths:.
    let instruction_cards: Vec<&str> = bands
        .iter()
        .flat_map(|band| &band.groups)
        .filter(|group| matches!(group.id.as_str(), "global" | "project" | "rules"))
        .flat_map(|group| &group.sources)
        .map(|source| source.id.as_str())
        .collect();
    let mut later: Vec<&str> = Vec::new();
    let mut later_files = 0usize;
    for item in items
        .iter()
        .filter(|item| item.status == LoadStatus::OnDemand)
    {
        let Some(card) = item.source_id.as_deref() else {
            continue;
        };
        if let Some(card) = instruction_cards.iter().find(|id| **id == card) {
            later_files += 1;
            if !later.contains(card) {
                later.push(card);
            }
        }
    }
    let mut groups = vec![
        group(
            "compact.system",
            "System prompt and tools",
            "unchanged · sent with every request",
            "Claude Code’s system prompt and tools go with every request, so compaction doesn’t change them.",
            Vec::new(),
        )
        .resending(&["system"], bands),
        group(
            "compact.files",
            "Files Claude was working on",
            "from the session · paths of up to 5 recently changed files",
            "Claude Code lists the paths of up to five of the most recently changed files so Claude can read them again (2.1.345 or later). Earlier versions also sent some of their contents.",
            Vec::new(),
        )
        .session_only(),
        group(
            "compact.instructions",
            "Instructions, read again",
            "from disk · CLAUDE.md files, rules and auto memory",
            "Claude Code reads your CLAUDE.md files, rules without paths: and MEMORY.md again from disk and sends them after compaction, so edits made since the session started show up.",
            Vec::new(),
        )
        .resending(&["global", "project", "rules", "memory"], bands),
        group(
            "compact.env",
            "Git status and date",
            "written again",
            "Claude Code writes the git status and date again for the compacted session.",
            Vec::new(),
        )
        .resending(&["env"], bands),
        group(
            "compact.summary",
            "Summary of the conversation",
            if off {
                "turned off by DISABLE_COMPACT"
            } else {
                "from the session · written by the model"
            },
            "The model summarizes the conversation. Text after /compact tells it what to focus on, and so can the output of PreCompact hooks. Claude Code compacts when the conversation reaches the auto-compact window, or when you run /compact.",
            vec![compaction_settings(cx)],
        )
        .session_only(),
        group(
            "compact.plan",
            "Plan",
            "from the session · if Claude wrote one in plan mode",
            "The plan Claude wrote in plan mode is read again from disk.",
            Vec::new(),
        )
        .session_only(),
        group(
            "compact.skills",
            "Skills used in the session",
            "from the session · up to 5,000 tokens each, 25,000 in all",
            "Claude Code attaches the latest use of each skill again after the summary, keeping the first 5,000 tokens of each and 25,000 tokens in all, starting from the most recent. Older skills can drop out, so put key instructions near the top of SKILL.md.",
            Vec::new(),
        )
        .session_only(),
        group(
            "compact.lists",
            "Skills, subagents and MCP servers",
            "rebuilt from your current setup",
            "Claude Code sends the skills list, the subagent list and MCP server instructions again, built from your current setup.",
            Vec::new(),
        )
        .resending(&["skills", "agents", "mcp"], bands),
    ];
    let mut hook_step = group(
        "compact.hooks",
        "Hooks on compaction",
        if hooks.events.is_empty() {
            "None set up".to_string()
        } else {
            hooks.events.join(" · ")
        },
        if hooks.events.is_empty() {
            "A SessionStart hook with the compact matcher can add context after every compaction; PreCompact and PostCompact hooks run around it. None are set up for this start."
        } else {
            "SessionStart hooks whose matcher is compact (or that have no matcher) run after compaction, and their output is added. PreCompact hooks run before and can stop it; PostCompact hooks run after. This map doesn’t check matchers, so look at the hooks themselves."
        },
        Vec::new(),
    );
    hook_step = hook_step.resending(&hooks.sources, bands);
    groups.push(hook_step);
    if later_files > 0 {
        groups.push(
            group(
                "compact.later",
                "Back only when needed",
                format!("{} · subfolder CLAUDE.md and rules with paths:", count(later_files, "file")),
                "These aren’t sent again up front. They come back when Claude reads or edits files they cover. To keep a rule after compaction, drop its paths: or move it into the project’s CLAUDE.md.",
                Vec::new(),
            )
            .resending(&later, bands)
            .after(LoadAfterRule::OnDemand, "Comes back only when Claude works on matching files."),
        );
    }
    LoadBand {
        label: "After compaction · what the model gets again".to_string(),
        role: LoadRole::Compaction,
        groups,
    }
}

/// A variable from the first settings file whose `env` block sets it, with that file.
fn env_setting<'a>(cx: &'a Cx<'_>, name: &str) -> Option<(String, &'a SettingsFile)> {
    cx.settings.files.iter().find_map(|file| {
        let value = file.value.get("env")?.get(name)?;
        let text = match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        };
        Some((text, file))
    })
}

/// Where the compaction settings come from, with their effective values.
fn compaction_settings(cx: &Cx<'_>) -> LoadSource {
    let window = cx.settings.files.iter().find_map(|file| {
        file.value
            .get("autoCompactWindow")
            .map(|value| (value.clone(), file))
    });
    let envs: Vec<(&str, Option<(String, &SettingsFile)>)> = COMPACTION_ENV
        .iter()
        .map(|name| (*name, env_setting(cx, name)))
        .collect();
    let mut keys = vec![LoadKey {
        key: "autoCompactWindow".to_string(),
        value: match &window {
            Some((Value::String(text), _)) => text.clone(),
            Some((other, _)) => other.to_string(),
            None => "auto (default)".to_string(),
        },
    }];
    for (name, found) in &envs {
        keys.push(LoadKey {
            key: format!("env.{name}"),
            value: found
                .as_ref()
                .map_or_else(|| "not set".to_string(), |(value, _)| value.clone()),
        });
    }
    let file = window.as_ref().map(|(_, file)| *file).or_else(|| {
        envs.iter()
            .find_map(|(_, found)| found.as_ref().map(|(_, file)| *file))
    });
    let detail = LoadDetail::Keys {
        label: "Compaction settings".to_string(),
        keys,
    };
    match file {
        Some(file) => source(
            "compact.settings",
            cx.labels.file(&file.path),
            "sets when Claude Code compacts",
            if matches!(file.scope, Scope::Project { .. }) {
                LoadScope::Repo
            } else {
                LoadScope::Global
            },
            LoadSourceKind::Sent,
            "This settings file sets when Claude Code compacts. CLAUDE_CODE_AUTO_COMPACT_WINDOW wins over autoCompactWindow, and DISABLE_COMPACT turns compaction off.",
        )
        .at(&file.path),
        None => source(
            "compact.settings",
            "Claude Code (built in)",
            "compacts near the model’s auto-compact window",
            LoadScope::BuiltIn,
            LoadSourceKind::Sent,
            "No settings file changes compaction, so Claude Code uses the model’s default window.",
        ),
    }
    .with(detail)
}

fn summarize(cx: &Cx<'_>, d: &mut Draft) {
    let docs: Vec<&crate::model::LoadItem> = d
        .items
        .iter()
        .filter(|i| i.kind == EntityKind::Memory && i.status == LoadStatus::Sent)
        .collect();
    let bytes: u64 = docs
        .iter()
        .filter_map(|i| i.path.as_deref())
        .filter_map(|p| fs::metadata(p).ok())
        .map(|m| m.len())
        .sum();
    let listed = d
        .items
        .iter()
        .filter(|i| {
            matches!(i.kind, EntityKind::Skill | EntityKind::SlashCommand)
                && i.status == LoadStatus::Listed
        })
        .count();
    d.summary = format!(
        "Starting in {} sends {} ({} bytes) and a list of {}, plus Claude Code’s own system prompt and tools.",
        cx.labels.dir(cx.start),
        count(docs.len(), "instruction file"),
        num(bytes),
        count(listed, "skill"),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_skip_code_and_trailing_punctuation() {
        let text = "See @AGENTS.md.\nAlso @docs/guide.md, and `@not/this.md`.\n```\n@nor/this.md\n```\nmail me@example.com and @~/notes.md";
        assert_eq!(
            import_tokens(text),
            vec!["AGENTS.md", "docs/guide.md", "~/notes.md"]
        );
        assert!(import_tokens("no imports here").is_empty());
    }
}
