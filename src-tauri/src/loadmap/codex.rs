//! Codex load map, following codex-cli 0.180.0 ([`CODEX_VERSION`]).
//!
//! Rules reproduced here:
//!
//! - **Project root**: the nearest folder at or above the start folder that holds one of
//!   `project_root_markers` (default `.git`); the start folder itself when there is none. A `.git`
//!   folder without a `HEAD` file doesn't count.
//! - **Config layers**: `~/.codex/config.toml`, then `.codex/config.toml` in every folder from the
//!   project root down to the start folder. Closer layers win. Scalars and arrays replace, tables
//!   merge, same-name MCP servers merge key by key.
//! - **Trust**: a project folder's `.codex/` (config, subagents, hooks) is read only when
//!   `[projects."<path>"] trust_level = "trusted"` matches the folder, the project root or the
//!   repository root. AGENTS.md and `.agents/skills` load either way.
//! - **developer_instructions**: one text value; the closest layer that sets it wins whole.
//! - **Memories**: with `features.memories` on and `memories.use_memories`
//!   not off, `memory_summary.md` from `~/.codex/memories` (or `memories_v2`) goes in after
//!   developer_instructions. Past 2,500 tokens Codex keeps both ends and cuts the middle.
//! - **AGENTS.md**: `~/.codex/AGENTS.override.md` or `AGENTS.md` (first non-empty), then one file
//!   per folder from the project root down: `AGENTS.override.md`, `AGENTS.md`, then
//!   `project_doc_fallback_filenames`. Project files stop at `project_doc_max_bytes` (32 KiB).
//! - **Skills**: `~/.codex/skills` (with `.system`), `~/.agents/skills`, plugin skills, and
//!   `.agents/skills` in every folder from the start folder up to the project root. Only the user
//!   config's `[[skills.config]]` turns skills off. `allow_implicit_invocation = false` keeps a
//!   skill out of the list while `$name` still runs it. Not reproduced: OpenAI's `review-agent`
//!   plugin replaces the built-in skill of that name, so the map counts both.
//! - **Plugins**: `[plugins]` in the user config, plus the plugins installed on the user's ChatGPT
//!   account. Which of OpenAI's plugins load depends on the sign-in: see [`plugin_rules`].
//! - **Subagent roles**: `~/.codex/agents/*.toml`, `.codex/agents/*.toml` of trusted layers and
//!   three built-in roles. The closest role wins a name clash.

mod plugin_rules;

use self::plugin_rules::{is_account_plugin, PluginRules};
use super::{
    chain, compaction_hooks, compaction_hooks_after, count, group, index_project, item,
    keys_detail, name_list, num, outline, read, same_path, source, text_detail, CompactionHooks,
    Draft, Labels,
};
use crate::codex::config_toml::{self, table_like_to_json, CodexConfig};
use crate::codex::skills::{self, SkillSource};
use crate::codex::{agents, automations, hooks, plugins};
use crate::fsutil::{self, Homes};
use crate::memories;
use crate::model::{
    AppSettings, EntityKind, LoadAfterRule, LoadBand, LoadBudget, LoadCombine, LoadDetail,
    LoadGroup, LoadKey, LoadRole, LoadScope, LoadSetting, LoadSource, LoadSourceKind, LoadStatus,
    Scope, Skill,
};
use crate::scan::{ScanCtx, ScanOut};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// The Codex release whose source these rules were checked against.
const CODEX_VERSION: &str = "0.180.0";
const BUILT_IN_ROLES: [&str; 3] = ["default", "explorer", "worker"];
const DEFAULT_DOC_BUDGET: u64 = 32 * 1024;
/// Codex scans skill roots six folders deep.
const SKILL_DEPTH: usize = 6;
const MAX_OFF_PATH_ITEMS: usize = 1000;
const MAX_OFF_PATH_CARDS: usize = 2;

/// A project folder's `.codex/` directory on the path from the project root to the start folder.
struct Layer {
    dir: PathBuf,
    dot: PathBuf,
    /// `.codex/config.toml`, when it exists.
    config: Option<PathBuf>,
    table: Map<String, Value>,
    trusted: bool,
}

struct Cx<'a> {
    homes: &'a Homes,
    start: &'a Path,
    root: PathBuf,
    name: String,
    chain: Vec<PathBuf>,
    labels: Labels,
    config: &'a CodexConfig,
    user: Map<String, Value>,
    user_label: String,
    layers: Vec<Layer>,
    trusted: Option<bool>,
}

impl Cx<'_> {
    /// The closest layer that sets `key`, then the user config.
    fn effective(&self, key: &str) -> Option<&Value> {
        self.layers
            .iter()
            .rev()
            .filter(|l| l.trusted)
            .find_map(|l| l.table.get(key))
            .or_else(|| self.user.get(key))
    }

    /// `[table] key` from the closest layer that sets one of `keys`, with that file's label.
    /// Codex merges tables key by key.
    fn effective_in(&self, table: &str, keys: &[&str]) -> Option<(&Value, String)> {
        self.layers
            .iter()
            .rev()
            .filter(|l| l.trusted)
            .find_map(|l| nested(&l.table, table, keys).map(|v| (v, layer_label(self, l))))
            .or_else(|| nested(&self.user, table, keys).map(|v| (v, self.user_label.clone())))
    }

    fn on_chain(&self, dir: &Path) -> bool {
        self.chain.iter().any(|d| d == dir)
    }
}

fn nested<'a>(map: &'a Map<String, Value>, table: &str, keys: &[&str]) -> Option<&'a Value> {
    let table = map.get(table)?.as_object()?;
    keys.iter().find_map(|key| table.get(*key))
}

pub(crate) fn build(homes: &Homes, settings: &AppSettings, start: &Path) -> Draft {
    let sctx = ScanCtx { homes, settings };
    let mut out = ScanOut::default();
    let config = config_toml::load(&sctx, &mut out);
    config_toml::scan_mcp_servers(&config, &mut out);
    skills::scan(&sctx, &config, &mut out);
    plugins::scan(&sctx, &config, &mut out);
    agents::scan(&sctx, &mut out);
    hooks::scan(&sctx, &config, &mut out);
    automations::scan(&sctx, &mut out);

    let user: Map<String, Value> = config
        .doc
        .as_ref()
        .map(|doc| table_like_to_json(doc.as_table()))
        .unwrap_or_default();
    let root = project_root(start, &user);
    let mut d = Draft::new(root.clone(), index_project(&root));
    let labels = Labels::new(homes, &root, &d.name);

    let levels = trust_levels(&user);
    let repo = memories::repository_root(&root);
    let trust_of = |dir: &Path| -> Option<bool> {
        [dir, root.as_path(), repo.as_path()]
            .iter()
            .find_map(|candidate| {
                levels
                    .iter()
                    .find(|(path, _)| same_path(path, candidate))
                    .map(|(_, level)| level == "trusted")
            })
    };
    let dirs = chain(&root, start);
    let mut layers = Vec::new();
    for dir in &dirs {
        let dot = dir.join(".codex");
        if !dot.is_dir() || same_path(&dot, &homes.codex_home) {
            continue;
        }
        let path = dot.join("config.toml");
        let (config_path, table) = match read(&path) {
            Some(text) => (
                Some(path.clone()),
                config_toml::parse_doc(&path, &text, &mut out)
                    .map(|doc| table_like_to_json(doc.as_table()))
                    .unwrap_or_default(),
            ),
            None => (None, Map::new()),
        };
        layers.push(Layer {
            dir: dir.clone(),
            dot,
            config: config_path,
            table,
            trusted: trust_of(dir) == Some(true),
        });
    }
    let cx = Cx {
        homes,
        start,
        name: d.name.clone(),
        chain: dirs,
        user_label: labels.file(&config.path),
        labels,
        config: &config,
        user,
        layers,
        trusted: trust_of(&root),
        root,
    };
    d.trusted = cx.trusted;
    let plugin_rules = PluginRules::resolve(&cx, settings, &mut out);

    let roles = roles_group(&cx, &mut out, &mut d).after(LoadAfterRule::Kept, EVERY_REQUEST);
    let base = base_group(&cx).after(LoadAfterRule::Kept, EVERY_REQUEST);
    let instructions =
        developer_instructions_group(&cx, &mut d).after(LoadAfterRule::Resent, REBUILT);
    let mut memory = memory_group(&cx, &mut d);
    if sends(&memory) {
        memory = memory.after(
            LoadAfterRule::Resent,
            "Sent again after compaction. Codex reads memory_summary.md from disk again, so memories saved since the session started can show up.",
        );
    }
    let skill_list =
        skills_group(&cx, &plugin_rules, &mut out, &mut d).after(LoadAfterRule::Resent, REBUILT);
    let permissions =
        permissions_group(&cx, &plugin_rules, &out, &mut d).after(LoadAfterRule::Resent, REBUILT);
    let docs = agents_md_group(&cx, &mut d).after(LoadAfterRule::Resent, REBUILT);
    let environment = group(
        "env",
        "Environment context",
        "user · start folder, shell, date",
        "The start folder, shell, date and time zone, written by Codex for this session.",
        vec![source(
            "env.builtin",
            "Start folder and shell",
            fsutil::display(start),
            LoadScope::BuiltIn,
            LoadSourceKind::Sent,
            "Codex writes this from the session itself. Nothing in your files changes it.",
        )],
    )
    .after(LoadAfterRule::Resent, REBUILT);
    let mut hook_group = hooks_group(&cx, &out, &mut d);
    let compact_hooks = compaction_hooks(&d.items, &out.hooks);
    hook_group.after_compaction = compaction_hooks_after("Codex", &compact_hooks.events);
    let automation_group = automations_group(&cx, &out, &mut d);

    let memory_sent = sends(&memory);
    summarize(&cx, &mut d, &instructions, memory_sent, &docs);
    d.bands.push(LoadBand {
        label: "Developer · sent before your first message".to_string(),
        role: LoadRole::Developer,
        groups: vec![roles, base, instructions, memory, skill_list, permissions],
    });
    d.bands.push(LoadBand {
        label: "User · sent with your first message".to_string(),
        role: LoadRole::User,
        groups: vec![docs, environment],
    });
    let mut session = vec![hook_group];
    session.extend(automation_group);
    d.bands.push(LoadBand {
        label: "Around the session · not part of the prompt".to_string(),
        role: LoadRole::Session,
        groups: session,
    });
    // After the prompt, before what runs around the session.
    let after = compaction_band(&cx, &d.bands, &compact_hooks);
    d.bands.insert(d.bands.len() - 1, after);
    finish_notes(&cx, &mut d, memory_sent, &plugin_rules);
    d
}

/// At least one card of the group reaches the model.
fn sends(group: &LoadGroup) -> bool {
    group.sources.iter().any(|s| s.kind == LoadSourceKind::Sent)
}

// ---------------------------------------------------------------------------
// After compaction
// ---------------------------------------------------------------------------

const EVERY_REQUEST: &str = "Sent with every request, so compaction doesn’t remove it.";
const REBUILT: &str = "Sent again after compaction. Codex rebuilds the starting context from the current session, so edits made since the session started can show up.";

/// Config keys that change when Codex compacts and what the summary says.
const COMPACTION_KEYS: [&str; 5] = [
    "compact_prompt",
    "experimental_compact_prompt_file",
    "model_auto_compact_token_limit",
    "model_auto_compact_token_limit_scope",
    "model_post_turn_compact_threshold_percent",
];

/// What the history holds after Codex compacts, in order, as the codex-cli source builds it:
/// tools and base instructions, your recent messages, the rebuilt starting context, the summary.
fn compaction_band(cx: &Cx<'_>, bands: &[LoadBand], hooks: &CompactionHooks) -> LoadBand {
    let custom = cx
        .effective("compact_prompt")
        .and_then(Value::as_str)
        .is_some()
        || cx
            .effective("experimental_compact_prompt_file")
            .and_then(Value::as_str)
            .is_some();
    // Memories are optional, so the step names them only when they are sent.
    let memory = bands
        .iter()
        .flat_map(|b| &b.groups)
        .any(|g| g.id == "memory" && sends(g));
    let mut context = vec!["di", "skills", "perm", "docs", "env"];
    if memory {
        context.insert(1, "memory");
    }
    let mut groups = vec![
        group(
            "compact.tools",
            "Tools and Codex’s instructions",
            "unchanged · sent with every request",
            "Tool definitions and Codex’s own instructions go with every request, so compaction doesn’t change them.",
            Vec::new(),
        )
        .resending(&["roles", "base"], bands),
        group(
            "compact.messages",
            "Your recent messages",
            "from the session · newest first, up to 20,000 tokens",
            "Codex keeps your latest messages word for word, newest first, up to about 20,000 tokens. Older messages survive only in the summary. When the model provider compacts the conversation itself, Codex keeps up to 64,000 tokens of them instead.",
            Vec::new(),
        )
        .session_only(),
        group(
            "compact.context",
            "Starting context, rebuilt",
            if memory {
                "read again · instructions, memories, skills, permissions, AGENTS.md, environment"
            } else {
                "read again · instructions, skills, permissions, AGENTS.md, environment"
            },
            "Codex builds the starting context again from the current session and puts it back before your last message, so edits made since the session started can show up.",
            Vec::new(),
        )
        .resending(&context, bands),
        group(
            "compact.summary",
            "Summary of the rest",
            if custom {
                "from the session · written with your compaction prompt"
            } else {
                "from the session · written with Codex’s built-in prompt"
            },
            "The model summarizes everything that isn’t kept, using the compaction prompt, and Codex marks the result as a summary from an earlier model. Codex compacts when the conversation, counting the message you’re sending, reaches the auto-compaction limit, or when you run /compact.",
            vec![compaction_settings(cx)],
        )
        .session_only(),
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
            "PreCompact and PostCompact hooks run around compaction, and SessionStart hooks whose matcher allows compact run after it. None are set up for this start."
        } else {
            "PreCompact hooks run before Codex compacts and can stop it, PostCompact hooks run after, and SessionStart hooks whose matcher allows compact (or that have no matcher) run before the next request. This map can’t see every matcher, so check the hooks themselves."
        },
        Vec::new(),
    );
    hook_step = hook_step.resending(&hooks.sources, bands);
    groups.push(hook_step);
    LoadBand {
        label: "After compaction · what the model gets again".to_string(),
        role: LoadRole::Compaction,
        groups,
    }
}

/// Where the compaction settings come from, with their effective values.
fn compaction_settings(cx: &Cx<'_>) -> LoadSource {
    let value = |key: &str| cx.effective(key);
    let keys = vec![
        LoadKey {
            key: "compact_prompt".to_string(),
            value: match value("compact_prompt").and_then(Value::as_str) {
                Some(text) => format!("your prompt · {}", count(text.chars().count(), "character")),
                None => "Codex’s built-in prompt".to_string(),
            },
        },
        LoadKey {
            key: "experimental_compact_prompt_file".to_string(),
            value: value("experimental_compact_prompt_file")
                .and_then(Value::as_str)
                .map_or_else(|| "not set".to_string(), str::to_string),
        },
        LoadKey {
            key: "model_auto_compact_token_limit".to_string(),
            value: match value("model_auto_compact_token_limit").and_then(Value::as_u64) {
                Some(limit) => format!("{} tokens", num(limit)),
                None => "set by the model".to_string(),
            },
        },
        LoadKey {
            key: "model_auto_compact_token_limit_scope".to_string(),
            value: value("model_auto_compact_token_limit_scope")
                .and_then(Value::as_str)
                .map_or_else(|| "total (default)".to_string(), str::to_string),
        },
        LoadKey {
            key: "model_post_turn_compact_threshold_percent".to_string(),
            value: match value("model_post_turn_compact_threshold_percent").and_then(Value::as_u64)
            {
                Some(0) | None => "off".to_string(),
                Some(percent) => format!("{percent}% after a final answer"),
            },
        },
    ];
    // The closest trusted layer that sets any of the keys, else the user config.
    let layer = cx
        .layers
        .iter()
        .rev()
        .filter(|l| l.trusted)
        .find(|l| COMPACTION_KEYS.iter().any(|key| l.table.contains_key(*key)));
    let in_user = COMPACTION_KEYS.iter().any(|key| cx.user.contains_key(*key));
    let detail = LoadDetail::Keys {
        label: "Compaction settings".to_string(),
        keys,
    };
    let mut card = match (layer, in_user) {
        (Some(layer), _) => source(
            "compact.settings",
            layer_label(cx, layer),
            "sets how and when Codex compacts",
            LoadScope::Repo,
            LoadSourceKind::Sent,
            "The project config sets compaction keys; they win over your user config.",
        )
        .at(&layer.config.clone().unwrap_or_else(|| layer.dot.join("config.toml"))),
        (None, true) => source(
            "compact.settings",
            cx.user_label.clone(),
            "sets how and when Codex compacts",
            LoadScope::Global,
            LoadSourceKind::Sent,
            "Your config sets compaction keys.",
        )
        .at(&cx.config.path),
        (None, false) => source(
            "compact.settings",
            "Codex (built in)",
            "built-in prompt · threshold from the model",
            LoadScope::BuiltIn,
            LoadSourceKind::Sent,
            "No config sets compaction keys, so Codex uses its built-in summary prompt and the model’s threshold.",
        ),
    }
    .with(detail);
    if let Some(prompt) = value("compact_prompt").and_then(Value::as_str) {
        card = card.with(text_detail("compact_prompt", "compact_prompt", prompt));
    }
    card
}

/// The nearest folder at or above `start` holding a project root marker, else `start`.
fn project_root(start: &Path, user: &Map<String, Value>) -> PathBuf {
    let markers: Vec<String> = match user.get("project_root_markers") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
        _ => vec![".git".to_string()],
    };
    start
        .ancestors()
        .find(|dir| {
            markers.iter().any(|m| {
                let marker = dir.join(m);
                // Codex skips a `.git` folder that isn't a repository. Worktrees have a `.git` file.
                marker.exists() && (m != ".git" || !marker.is_dir() || marker.join("HEAD").exists())
            })
        })
        .unwrap_or(start)
        .to_path_buf()
}

/// `[projects."<path>"] trust_level` entries of the user config.
fn trust_levels(user: &Map<String, Value>) -> Vec<(PathBuf, String)> {
    user.get("projects")
        .and_then(Value::as_object)
        .map(|projects| {
            projects
                .iter()
                .filter_map(|(path, value)| {
                    value
                        .get("trust_level")
                        .and_then(Value::as_str)
                        .map(|level| (PathBuf::from(path), level.to_string()))
                })
                .collect()
        })
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Tool definitions: subagent roles
// ---------------------------------------------------------------------------

struct Role {
    name: String,
    description: Option<String>,
    path: Option<String>,
    scope: LoadScope,
    source_id: String,
    /// Higher is closer to the start folder.
    rank: usize,
    entity_id: Option<String>,
    untrusted: bool,
}

fn toml_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("toml"))
        .collect();
    files.sort();
    files
}

fn roles_group(cx: &Cx<'_>, out: &mut ScanOut, d: &mut Draft) -> LoadGroup {
    let mut roles: Vec<Role> = BUILT_IN_ROLES
        .iter()
        .map(|name| Role {
            name: name.to_string(),
            description: None,
            path: None,
            scope: LoadScope::BuiltIn,
            source_id: "roles.builtin".to_string(),
            rank: 0,
            entity_id: None,
            untrusted: false,
        })
        .collect();
    for agent in out.subagents.drain(..) {
        roles.push(Role {
            name: agent.name,
            description: agent.description,
            path: Some(agent.origin.file),
            scope: LoadScope::Global,
            source_id: "roles.user".to_string(),
            rank: 1,
            entity_id: Some(agent.id),
            untrusted: false,
        });
    }
    for (i, layer) in cx.layers.iter().enumerate() {
        for path in toml_files(&layer.dot.join("agents")) {
            let Some(agent) = agents::read_agent(&path, out) else {
                continue;
            };
            roles.push(Role {
                name: agent.name,
                description: agent.description,
                path: Some(agent.origin.file),
                scope: LoadScope::Repo,
                source_id: format!("roles.layer.{i}"),
                rank: 2 + i,
                entity_id: None,
                untrusted: !layer.trusted,
            });
        }
    }

    let mut winner: HashMap<String, (usize, String)> = HashMap::new();
    for role in roles.iter().filter(|r| !r.untrusted) {
        let entry = winner
            .entry(role.name.clone())
            .or_insert((role.rank, role.source_id.clone()));
        if role.rank > entry.0 {
            *entry = (role.rank, role.source_id.clone());
        }
    }
    let source_title = |id: &str| -> String {
        match id {
            "roles.builtin" => "Codex".to_string(),
            "roles.user" => cx.labels.dir(&cx.homes.codex_home.join("agents")),
            other => other
                .rsplit('.')
                .next()
                .and_then(|i| i.parse::<usize>().ok())
                .and_then(|i| cx.layers.get(i))
                .map(|l| cx.labels.dir(&l.dot.join("agents")))
                .unwrap_or_default(),
        }
    };

    let mut names: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut active: HashMap<String, usize> = HashMap::new();
    for role in &roles {
        let wins = winner
            .get(&role.name)
            .is_some_and(|(rank, _)| *rank == role.rank);
        let (status, why) = if role.untrusted {
            (
                LoadStatus::Untrusted,
                format!(
                    "Project subagents live in .codex/, which Codex skips because {} isn’t trusted.",
                    cx.name
                ),
            )
        } else if wins {
            (
                LoadStatus::Active,
                if role.scope == LoadScope::BuiltIn {
                    "Built into Codex. The spawn_agent tool always offers this role.".to_string()
                } else {
                    "Listed in the spawn_agent tool as a role the model can start.".to_string()
                },
            )
        } else {
            let by = winner
                .get(&role.name)
                .map(|(_, id)| source_title(id))
                .unwrap_or_default();
            (
                LoadStatus::Replaced,
                format!("A subagent with the same name in {by} is closer to the start folder, so it wins whole. Same-name subagents don’t merge."),
            )
        };
        if status == LoadStatus::Active {
            *active.entry(role.source_id.clone()).or_default() += 1;
        }
        names
            .entry(role.source_id.clone())
            .or_default()
            .push(role.name.clone());
        let mut entry = item(
            format!("codex:agent:{}:{}", role.source_id, role.name),
            EntityKind::SubAgent,
            role.name.clone(),
            role.description.clone(),
            role.scope,
            status,
            why,
            &role.source_id,
        );
        if let Some(path) = &role.path {
            entry = entry.at_str(path);
        }
        if let Some(id) = &role.entity_id {
            entry = entry.entity(id);
        }
        d.item(entry);
    }

    let card = |id: &str,
                scope: LoadScope,
                live_why: String,
                untrusted: bool|
     -> Option<LoadSource> {
        let list = names.get(id)?;
        let live = active.get(id).copied().unwrap_or(0);
        let kind = if untrusted {
            LoadSourceKind::Untrusted
        } else if live > 0 {
            LoadSourceKind::Sent
        } else {
            LoadSourceKind::Replaced
        };
        let sub = match kind {
            LoadSourceKind::Untrusted => format!("Skipped: {} isn’t trusted", cx.name),
            LoadSourceKind::Replaced => "Replaced: closer subagents use the same names".to_string(),
            _ => format!("{} · {}", count(list.len(), "subagent"), name_list(list, 3)),
        };
        let why = match kind {
            LoadSourceKind::Untrusted => format!(
                "Project subagents live in .codex/, which Codex skips for a project it doesn’t trust. Trust {} to load them.",
                cx.name
            ),
            LoadSourceKind::Replaced => {
                "Every subagent here shares its name with one closer to the start folder. The closest wins whole.".to_string()
            }
            _ => live_why,
        };
        Some(source(id, source_title(id), sub, scope, kind, why))
    };

    let mut sources = Vec::new();
    for (i, layer) in cx.layers.iter().enumerate() {
        let id = format!("roles.layer.{i}");
        if let Some(card) = card(
            &id,
            LoadScope::Repo,
            format!("Project subagents, read because {} is trusted.", cx.name),
            !layer.trusted,
        ) {
            sources.push(card.at(&layer.dot.join("agents")).combine(
                LoadCombine::Alongside,
                "Added next to yours. A project subagent with the same name as yours replaces it.",
            ));
        }
    }
    if let Some(card) = card(
        "roles.user",
        LoadScope::Global,
        "Your subagents load in every project.".to_string(),
        false,
    ) {
        sources.push(card.at(&cx.homes.codex_home.join("agents")).combine(
            LoadCombine::Alongside,
            "Project subagents are added next to these. One with the same name would replace yours.",
        ));
    }
    sources.push(source(
        "roles.builtin",
        "Codex (built in)",
        BUILT_IN_ROLES.join(", "),
        LoadScope::BuiltIn,
        LoadSourceKind::Sent,
        "Codex always offers these 3 roles.",
    ));

    let total: usize = active.values().sum();
    let mut g = group(
        "roles",
        "Tool definitions",
        "developer · sent first",
        "Tools the model can call, sent before any message. The spawn_agent tool lists every subagent role Codex can start.",
        sources,
    );
    g.extra = Some(format!("spawn_agent lists {}.", count(total, "role")));
    g
}

// ---------------------------------------------------------------------------
// Base instructions
// ---------------------------------------------------------------------------

fn base_group(cx: &Cx<'_>) -> LoadGroup {
    let custom = ["model_instructions_file", "experimental_instructions_file"]
        .iter()
        .find_map(|key| cx.effective(key).and_then(Value::as_str));
    let mut sources = Vec::new();
    if let Some(raw) = custom {
        let path = cx.homes.expand_tilde(raw);
        let mut card = source(
            "base.custom",
            raw,
            "model_instructions_file · replaces the built-in text",
            LoadScope::Global,
            LoadSourceKind::Sent,
            "A config layer sets model_instructions_file, so this file is sent in place of Codex’s own base instructions.",
        )
        .combine(
            LoadCombine::Replaced,
            "The file replaces the built-in instructions whole.",
        );
        if path.is_absolute() {
            if let Some(text) = read(&path) {
                card =
                    card.at(&path)
                        .with(outline(cx.labels.file(&path), &path, &text, Vec::new()));
            }
        }
        sources.push(card);
    }
    sources.push(source(
        "base.builtin",
        "Codex (built in)",
        if custom.is_some() {
            "Replaced by model_instructions_file"
        } else {
            "Codex’s own system instructions"
        },
        LoadScope::BuiltIn,
        if custom.is_some() {
            LoadSourceKind::Replaced
        } else {
            LoadSourceKind::Sent
        },
        "Part of Codex itself, the same in every project for this version.",
    ));
    group(
        "base",
        "Base instructions",
        "developer",
        "Codex’s own system instructions.",
        sources,
    )
}

// ---------------------------------------------------------------------------
// developer_instructions
// ---------------------------------------------------------------------------

fn developer_instructions_group(cx: &Cx<'_>, d: &mut Draft) -> LoadGroup {
    let text_of = |table: &Map<String, Value>| -> Option<String> {
        table
            .get("developer_instructions")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
    };
    let chars = |text: &str| num(text.chars().count() as u64);
    let user_text = text_of(&cx.user);
    let layer_texts: Vec<(usize, &Layer, String)> = cx
        .layers
        .iter()
        .enumerate()
        .filter_map(|(i, l)| text_of(&l.table).map(|t| (i, l, t)))
        .collect();
    let winner = layer_texts.iter().rev().find(|(_, l, _)| l.trusted);
    let winner_label = winner.map(|(_, l, _)| layer_label(cx, l));

    let mut sources = Vec::new();
    let add_item =
        |d: &mut Draft, id: &str, file: &str, path: &Path, scope, status, why: &str, text: &str| {
            d.item(
                item(
                    format!("codex:developer_instructions:{id}"),
                    EntityKind::Memory,
                    "developer_instructions",
                    Some(format!("{file} · {} characters", chars(text))),
                    scope,
                    status,
                    why,
                    id,
                )
                .at(path)
                .with(text_detail(
                    format!("developer_instructions in {file}"),
                    "developer_instructions",
                    text,
                )),
            );
        };

    // Closest first, so the card that is sent sits on top.
    for (i, layer, text) in layer_texts.iter().rev() {
        let id = format!("di.layer.{i}");
        let label = layer_label(cx, layer);
        let path = layer.config.clone().unwrap_or_else(|| layer.dot.clone());
        let detail = text_detail(
            format!("developer_instructions in {label}"),
            "developer_instructions",
            text,
        );
        let is_winner = winner.is_some_and(|(w, _, _)| w == i);
        let card = if !layer.trusted {
            let why = format!(
                "Codex skips every .codex/config.toml in a project it doesn’t trust, nested ones too. Trust {} to send this value.",
                cx.name
            );
            add_item(
                d,
                &id,
                &label,
                &path,
                LoadScope::Repo,
                LoadStatus::Untrusted,
                &why,
                text,
            );
            source(
                &id,
                label,
                format!("Skipped: {} isn’t trusted", cx.name),
                LoadScope::Repo,
                LoadSourceKind::Untrusted,
                why,
            )
        } else if is_winner {
            let why = if layer.dir == cx.root {
                format!(
                    "Project config, read because {} is trusted in {}.",
                    cx.name, cx.user_label
                )
            } else {
                "A nested .codex/config.toml between the project root and the start folder. It is the closest layer, so its value wins.".to_string()
            };
            add_item(
                d,
                &id,
                &label,
                &path,
                LoadScope::Repo,
                LoadStatus::Sent,
                &why,
                text,
            );
            source(
                &id,
                label,
                format!("developer_instructions · {} chars", chars(text)),
                LoadScope::Repo,
                LoadSourceKind::Sent,
                why,
            )
            .combine(
                LoadCombine::Replaced,
                "One text value, so the closest layer wins whole. Nothing from other layers is appended.",
            )
        } else {
            let by = winner_label.clone().unwrap_or_default();
            let why = format!(
                "This value ({} characters) is replaced by {by}, which is closer to the start folder.",
                chars(text)
            );
            add_item(
                d,
                &id,
                &label,
                &path,
                LoadScope::Repo,
                LoadStatus::Replaced,
                &why,
                text,
            );
            source(
                &id,
                label,
                "Replaced by a closer file",
                LoadScope::Repo,
                LoadSourceKind::Replaced,
                why,
            )
        };
        sources.push(card.at(&path).with(detail));
    }

    if let Some(text) = &user_text {
        let detail = text_detail(
            format!("developer_instructions in {}", cx.user_label),
            "developer_instructions",
            text,
        );
        let card = match &winner_label {
            Some(by) => {
                let why = format!(
                    "Your developer_instructions ({} characters) are sent in projects that don’t set their own. Here {by} replaces them whole.",
                    chars(text)
                );
                add_item(
                    d,
                    "di.user",
                    &cx.user_label,
                    &cx.config.path,
                    LoadScope::Global,
                    LoadStatus::Replaced,
                    &why,
                    text,
                );
                d.warn(
                    "Your global developer_instructions aren’t sent here",
                    format!("{by} sets its own value, which replaces yours whole."),
                );
                source(
                    "di.user",
                    cx.user_label.clone(),
                    "Replaced by the project’s value",
                    LoadScope::Global,
                    LoadSourceKind::Replaced,
                    why,
                )
                .combine(
                    LoadCombine::Replaced,
                    "There is no way to append to developer_instructions. Put personal rules in ~/.codex/AGENTS.md instead: AGENTS.md files are combined.",
                )
            }
            None => {
                let why = "Your user config. No project layer sets developer_instructions, so yours is sent.";
                add_item(
                    d,
                    "di.user",
                    &cx.user_label,
                    &cx.config.path,
                    LoadScope::Global,
                    LoadStatus::Sent,
                    why,
                    text,
                );
                source(
                    "di.user",
                    cx.user_label.clone(),
                    format!("developer_instructions · {} chars", chars(text)),
                    LoadScope::Global,
                    LoadSourceKind::Sent,
                    why,
                )
                .combine(
                    LoadCombine::Used,
                    "A project .codex/config.toml that set its own value would replace this whole.",
                )
            }
        };
        sources.push(card.at(&cx.config.path).with(detail));
    }

    let sub = match (winner, &user_text) {
        (Some((_, layer, text)), _) => format!(
            "developer · {} chars · {}",
            chars(text),
            if layer.dir == cx.root {
                "the project’s"
            } else {
                "a nested file’s"
            }
        ),
        (None, Some(text)) => format!("developer · {} chars · yours", chars(text)),
        (None, None) => "Not set in any config layer".to_string(),
    };
    if winner.is_some() && user_text.is_some() {
        d.default_source = winner.map(|(i, _, _)| format!("di.layer.{i}"));
    }
    group(
        "di",
        "developer_instructions",
        sub,
        "One text value from your config files. Only the closest layer that sets it is sent.",
        sources,
    )
}

fn layer_label(cx: &Cx<'_>, layer: &Layer) -> String {
    cx.labels.file(
        &layer
            .config
            .clone()
            .unwrap_or_else(|| layer.dot.join("config.toml")),
    )
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

/// Codex sends this much of memory_summary.md, counting 4 bytes as one token.
const MEMORY_SUMMARY_TOKENS: usize = 2_500;
const BYTES_PER_TOKEN: usize = 4;

/// The folder Codex reads memories from. Without a set version, a home that has no v1 folder
/// starts on v2.
fn memory_folder(cx: &Cx<'_>) -> PathBuf {
    let v1 = cx.homes.codex_home.join("memories");
    let version = cx
        .effective_in("memories", &["version"])
        .and_then(|(value, _)| value.as_str());
    let v2 = match version {
        Some(version) => version == "v2",
        None => {
            let dual_write = cx
                .effective_in("memories", &["dual_write"])
                .and_then(|(value, _)| value.as_bool());
            dual_write != Some(false) && !v1.exists()
        }
    };
    if v2 {
        cx.homes.codex_home.join("memories_v2")
    } else {
        v1
    }
}

/// The setting that decides whether Codex may send memories, and when it is off, why.
fn memories_setting(cx: &Cx<'_>) -> (LoadSetting, Option<String>) {
    let setting = |key: &str, on: bool, by_default: bool| LoadSetting {
        key: key.to_string(),
        on,
        by_default,
    };
    let kept = "Files already in the memories folder stay there.";
    match cx.effective_in("features", &["memories", "memory_tool"]) {
        Some((value, _)) if value.as_bool() == Some(true) => {}
        Some((_, file)) => {
            return (
                setting("features.memories", false, false),
                Some(format!("The memories feature is turned off under [features] in {file}, so Codex neither saves nor sends memories. {kept}")),
            )
        }
        None => {
            return (
                setting("features.memories", false, true),
                Some(format!(
                    "Codex’s memories feature is off by default. Set memories = true under [features] in {} to turn it on.",
                    cx.user_label
                )),
            )
        }
    }
    match cx.effective_in("memories", &["use_memories"]) {
        Some((value, file)) if value.as_bool() == Some(false) => (
            setting("use_memories", false, false),
            Some(format!("use_memories is false under [memories] in {file}, so new chats don’t get memories. {kept}")),
        ),
        value => (setting("use_memories", true, value.is_none()), None),
    }
}

fn memory_group(cx: &Cx<'_>, d: &mut Draft) -> LoadGroup {
    const WHY: &str = "What Codex saved from earlier chats: instructions for using memories, then memory_summary.md. Codex looks in the other memory files only when a task needs them.";
    let folder = memory_folder(cx);
    let path = folder.join("memory_summary.md");
    let text = read(&path);
    let limit = MEMORY_SUMMARY_TOKENS * BYTES_PER_TOKEN;
    // Codex trims the file before it measures it.
    let length = text.as_deref().map_or(0, |t| t.trim().len());
    let cut_tokens = length.saturating_sub(limit).div_ceil(BYTES_PER_TOKEN);

    let (setting, off) = memories_setting(cx);
    let (status, kind, sub, why) = if let Some(why) = off {
        let default = if setting.by_default {
            " by default"
        } else {
            ""
        };
        (
            LoadStatus::Off,
            LoadSourceKind::Skipped,
            format!("Off: {} is false{default}", setting.key),
            why,
        )
    } else if length == 0 {
        (
            LoadStatus::Skipped,
            LoadSourceKind::Skipped,
            "Skipped: no summary yet".to_string(),
            "Memories are on, but memory_summary.md is missing or empty, so Codex sends nothing about them. Codex writes it in the background after chats have been idle for a while.".to_string(),
        )
    } else {
        let size = num(length as u64);
        let rest = if folder.ends_with("memories_v2") {
            "the past chat summaries"
        } else {
            "MEMORY.md and the past chat summaries"
        };
        let (sub, part) = if cut_tokens > 0 {
            let end = num(limit as u64 / 2);
            (
                format!("{size} bytes · middle cut out"),
                format!(
                    "Codex sends its first and last {end} bytes and cuts the middle, about {} tokens.",
                    num(cut_tokens as u64)
                ),
            )
        } else {
            (
                format!("{size} bytes · sent whole"),
                "Codex sends all of it.".to_string(),
            )
        };
        (
            LoadStatus::Sent,
            LoadSourceKind::Sent,
            sub,
            format!("Codex’s summary of your earlier chats, the same in every project. {part} Codex’s instructions for using memories come before it and tell the model how to search {rest} in the same folder."),
        )
    };

    let card = match &text {
        Some(text) => {
            let label = cx.labels.file(&path);
            let detail = outline(label.clone(), &path, text, Vec::new());
            d.item(
                item(
                    format!("codex:memory:{}", fsutil::display(&path)),
                    EntityKind::Memory,
                    "memory_summary.md",
                    Some(format!("Codex memories · {} bytes", num(length as u64))),
                    LoadScope::Global,
                    status,
                    why.clone(),
                    "memory.summary",
                )
                .at(&path)
                .with(detail.clone()),
            );
            source("memory.summary", label, sub, LoadScope::Global, kind, why)
                .at(&path)
                .with(detail)
        }
        None => source(
            "memory.summary",
            "Codex memories",
            sub,
            LoadScope::Global,
            kind,
            why,
        ),
    }
    .setting(setting);
    let mut g = group(
        "memory",
        "Memories",
        if kind == LoadSourceKind::Sent {
            "developer · memory_summary.md and how to use it"
        } else {
            "Nothing to send"
        },
        WHY,
        vec![card],
    );
    if kind == LoadSourceKind::Sent {
        g.budget = Some(LoadBudget {
            limit: limit as u64,
            parts: vec![length.min(limit) as u64],
        });
        if cut_tokens > 0 {
            g.extra = Some(format!(
                "Too long: about {} tokens are cut from the middle.",
                num(cut_tokens as u64)
            ));
        }
    }
    g
}

// ---------------------------------------------------------------------------
// Skills list
// ---------------------------------------------------------------------------

#[derive(Default)]
struct SkillTally {
    total: usize,
    listed: usize,
    by_name: usize,
    off: usize,
    /// Codex passes over the plugin they come with.
    unused: usize,
}

impl SkillTally {
    fn add(&mut self, status: LoadStatus) {
        self.total += 1;
        match status {
            LoadStatus::Listed => self.listed += 1,
            LoadStatus::ByName => self.by_name += 1,
            LoadStatus::Replaced | LoadStatus::Skipped => self.unused += 1,
            _ => self.off += 1,
        }
    }

    fn sub(&self) -> String {
        let mut parts = vec![
            count(self.total, "skill"),
            format!("{} listed", num(self.listed as u64)),
        ];
        if self.by_name > 0 {
            parts.push(format!("{} by $name", num(self.by_name as u64)));
        }
        if self.off > 0 {
            parts.push(format!("{} off", num(self.off as u64)));
        }
        if self.unused > 0 {
            parts.push(format!("{} not used", num(self.unused as u64)));
        }
        parts.join(" · ")
    }

    fn kind(&self) -> LoadSourceKind {
        if self.listed + self.by_name > 0 {
            LoadSourceKind::Sent
        } else {
            LoadSourceKind::Skipped
        }
    }
}

fn skill_status(skill: &Skill, plugins: &PluginRules) -> (LoadStatus, String) {
    if let Scope::Plugin { plugin_id } = &skill.scope {
        if let Some(blocked) = plugins.skill_blocked(plugin_id) {
            return blocked;
        }
    }
    if skill.enabled.enabled == Some(false) {
        let by_path = skill
            .enabled
            .reason
            .as_deref()
            .is_some_and(|r| r.contains("path entry"));
        return if by_path {
            (
                LoadStatus::OffByPath,
                "Turned off by path in [[skills.config]] in your config, which hides only this copy.".to_string(),
            )
        } else {
            (
                LoadStatus::OffByName,
                "Turned off by name in [[skills.config]] in your config, which hides every copy with this name.".to_string(),
            )
        };
    }
    if skill.allow_implicit_invocation == Some(false) {
        return (
            LoadStatus::ByName,
            "agents/openai.yaml sets allow_implicit_invocation to false, so it is left out of the list. It still runs when you call it by $name.".to_string(),
        );
    }
    (
        LoadStatus::Listed,
        "Its name and description are in the skills list the model sees.".to_string(),
    )
}

fn skills_group(cx: &Cx<'_>, plugins: &PluginRules, out: &mut ScanOut, d: &mut Draft) -> LoadGroup {
    const COMBINED: &str = "All skill folders are listed together, even same-name copies. Turning a skill off by name in your config hides every copy; by path, only that copy.";
    let global: Vec<Skill> = out
        .skills
        .drain(..)
        .filter(|s| !matches!(s.scope, Scope::Project { .. }))
        .collect();

    let mut tallies: BTreeMap<&str, SkillTally> = BTreeMap::new();
    let mut plugin_ids: HashSet<String> = HashSet::new();
    for skill in &global {
        let (source_id, scope) = match &skill.scope {
            Scope::System => ("skills.system", LoadScope::BuiltIn),
            Scope::Plugin { plugin_id } => {
                plugin_ids.insert(plugin_id.clone());
                ("skills.plugins", LoadScope::Global)
            }
            _ if skill.is_shared => ("skills.shared", LoadScope::Global),
            _ => ("skills.codex", LoadScope::Global),
        };
        let (status, why) = skill_status(skill, plugins);
        tallies.entry(source_id).or_default().add(status);
        d.item(
            item(
                skill.id.clone(),
                EntityKind::Skill,
                skill.name.clone(),
                skill.description.clone(),
                scope,
                status,
                why,
                source_id,
            )
            .at_str(&skill.origin.file)
            .entity(&skill.id),
        );
    }

    let mut sources = Vec::new();
    let mut listed = 0usize;
    let mut by_name = 0usize;

    // Project skills: every `.agents/skills` from the project root down to the start folder.
    let user_shared = cx.homes.agents_dir.join("skills");
    for (i, dir) in cx.chain.iter().enumerate() {
        let folder = dir.join(".agents").join("skills");
        if !folder.is_dir() || same_path(&folder, &user_shared) {
            continue;
        }
        let id = format!("skills.repo.{i}");
        let scope = Scope::Project {
            root: fsutil::display(dir),
        };
        let mut tally = SkillTally::default();
        for file in skills::find_skill_files(&folder, SKILL_DEPTH) {
            let Some(skill) =
                skills::read_skill(cx.config, &file, scope.clone(), SkillSource::Shared, out)
            else {
                continue;
            };
            let (status, why) = skill_status(&skill, plugins);
            tally.add(status);
            d.item(
                item(
                    skill.id.clone(),
                    EntityKind::Skill,
                    skill.name.clone(),
                    skill.description.clone(),
                    LoadScope::Repo,
                    status,
                    why,
                    &id,
                )
                .at_str(&skill.origin.file)
                .entity(&skill.id),
            );
        }
        listed += tally.listed;
        by_name += tally.by_name;
        let why = if *dir == cx.root {
            "Codex checks .agents/skills in every folder from the start folder up to the project root, so these load from any start folder in the project. They load even when the project isn’t trusted: trust only gates .codex/ folders."
        } else {
            "A folder between the project root and the start folder has its own .agents/skills, so its skills are added."
        };
        sources.push(
            source(
                &id,
                cx.labels.dir(&folder),
                tally.sub(),
                LoadScope::Repo,
                tally.kind(),
                why,
            )
            .at(&folder)
            .combine(LoadCombine::Combined, COMBINED),
        );
    }

    let global_cards: [(&str, String, PathBuf, LoadScope, &str); 4] = [
        (
            "skills.codex",
            cx.labels.dir(&cx.homes.codex_home.join("skills")),
            cx.homes.codex_home.join("skills"),
            LoadScope::Global,
            "Your Codex skills, available in every project.",
        ),
        (
            "skills.shared",
            cx.labels.dir(&user_shared),
            user_shared.clone(),
            LoadScope::Global,
            "Your shared skills in ~/.agents/skills, available in every project.",
        ),
        (
            "skills.plugins",
            "Plugin skills".to_string(),
            cx.homes.codex_home.join("plugins"),
            LoadScope::Global,
            "Skills that come with your plugins: those in your config, and those installed on your ChatGPT account.",
        ),
        (
            "skills.system",
            cx.labels.dir(&cx.homes.codex_home.join("skills").join(skills::SYSTEM_DIR)),
            cx.homes.codex_home.join("skills").join(skills::SYSTEM_DIR),
            LoadScope::BuiltIn,
            "Skills that ship with Codex.",
        ),
    ];
    for (id, title, path, scope, why) in global_cards {
        let Some(tally) = tallies.get(id) else {
            continue;
        };
        listed += tally.listed;
        by_name += tally.by_name;
        let sub = if id == "skills.plugins" {
            format!(
                "{} · from {}",
                tally.sub(),
                count(plugin_ids.len(), "plugin")
            )
        } else {
            tally.sub()
        };
        let mut card = source(id, title, sub, scope, tally.kind(), why).at(&path);
        if scope != LoadScope::BuiltIn {
            card = card.combine(LoadCombine::Combined, COMBINED);
        }
        sources.push(card);
    }

    // `.agents/skills` folders elsewhere in the project are not on the path.
    let off_path: Vec<PathBuf> = d
        .index
        .dirs
        .iter()
        .filter(|f| f.agents_skills && !cx.on_chain(&f.dir))
        .map(|f| f.dir.join(".agents").join("skills"))
        .collect();
    let mut off_items = 0usize;
    for (i, folder) in off_path.iter().enumerate() {
        let single = off_path.len() <= MAX_OFF_PATH_CARDS;
        let id = if single {
            format!("skills.offpath.{i}")
        } else {
            "skills.offpath".to_string()
        };
        let owner = folder
            .parent()
            .and_then(Path::parent)
            .map(|p| cx.labels.dir(p))
            .unwrap_or_default();
        let why = format!(
            "Codex looks for .agents/skills from the start folder up to the project root. Start in {owner} or below to load it."
        );
        let mut names = Vec::new();
        for file in skills::find_skill_files(folder, SKILL_DEPTH) {
            let name = file
                .parent()
                .and_then(Path::file_name)
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            names.push(name.clone());
            if off_items < MAX_OFF_PATH_ITEMS {
                off_items += 1;
                d.item(
                    item(
                        format!("codex:skill:{}", fsutil::display(&file)),
                        EntityKind::Skill,
                        name,
                        Some(format!("In {}", cx.labels.dir(folder))),
                        LoadScope::Repo,
                        LoadStatus::OffPath,
                        why.clone(),
                        &id,
                    )
                    .at(&file),
                );
            }
        }
        if single {
            sources.push(
                source(
                    &id,
                    cx.labels.dir(folder),
                    format!("{} · not on path", name_list(&names, 2)),
                    LoadScope::Repo,
                    LoadSourceKind::OffPath,
                    why,
                )
                .at(folder),
            );
        }
    }
    if off_path.len() > MAX_OFF_PATH_CARDS {
        sources.push(source(
            "skills.offpath",
            format!("{} more .agents/skills folders", off_path.len()),
            "Not on path from this start folder",
            LoadScope::Repo,
            LoadSourceKind::OffPath,
            "Codex looks for .agents/skills from the start folder up to the project root. Each of these loads only when Codex starts in its folder or below.",
        ));
    }

    let ignored: Vec<String> = cx
        .layers
        .iter()
        .filter(|l| {
            l.table
                .get("skills")
                .and_then(|s| s.get("config"))
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty())
        })
        .map(|l| layer_label(cx, l))
        .collect();
    let mut g = group(
        "skills",
        format!("Skills list ({})", num(listed as u64)),
        format!(
            "developer · {} listed{}",
            num(listed as u64),
            if by_name > 0 {
                format!(" · {} only by $name", num(by_name as u64))
            } else {
                String::new()
            }
        ),
        "The name and description of every skill the model may use without being asked. Skills that run only when called by $name aren’t listed.",
        sources,
    );
    if !ignored.is_empty() {
        let files = name_list(&ignored, 2);
        g.extra = Some(format!(
            "[[skills.config]] in {files} is ignored: only your config can turn skills off."
        ));
        d.warn(
            "The project’s [[skills.config]] does nothing",
            format!("{files} tries to turn skills on or off, but Codex only applies [[skills.config]] from your own config."),
        );
    }
    g
}

// ---------------------------------------------------------------------------
// Permissions and tools: config layers, trust, MCP servers, plugins
// ---------------------------------------------------------------------------

fn transport_summary(fields: &Map<String, Value>) -> Option<String> {
    if let Some(command) = fields.get("command").and_then(Value::as_str) {
        let program = Path::new(command)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| command.to_string());
        return Some(format!("stdio · {program}"));
    }
    fields
        .get("url")
        .and_then(Value::as_str)
        .map(|url| format!("http · {}", url_host(url)))
}

/// Host of a URL, without credentials, path or query.
pub(crate) fn url_host(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host)
        .to_string()
}

struct McpDef<'a> {
    name: &'a str,
    fields: &'a Map<String, Value>,
    origin: String,
    path: PathBuf,
    source_id: String,
    scope: LoadScope,
    trusted: bool,
}

fn mcp_defs(table: &Map<String, Value>) -> impl Iterator<Item = (&str, &Map<String, Value>)> {
    table
        .get("mcp_servers")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|servers| {
            servers
                .iter()
                .filter_map(|(name, v)| v.as_object().map(|fields| (name.as_str(), fields)))
        })
}

fn permissions_group(
    cx: &Cx<'_>,
    plugins: &PluginRules,
    out: &ScanOut,
    d: &mut Draft,
) -> LoadGroup {
    let mut defs: Vec<McpDef<'_>> = mcp_defs(&cx.user)
        .map(|(name, fields)| McpDef {
            name,
            fields,
            origin: cx.user_label.clone(),
            path: cx.config.path.clone(),
            source_id: "perm.user".to_string(),
            scope: LoadScope::Global,
            trusted: true,
        })
        .collect();
    for (i, layer) in cx.layers.iter().enumerate() {
        for (name, fields) in mcp_defs(&layer.table) {
            defs.push(McpDef {
                name,
                fields,
                origin: layer_label(cx, layer),
                path: layer.config.clone().unwrap_or_else(|| layer.dot.clone()),
                source_id: format!("perm.layer.{i}"),
                scope: LoadScope::Repo,
                trusted: layer.trusted,
            });
        }
    }

    // Same-name servers merge key by key; later (closer) layers win each key.
    let mut merged: BTreeMap<&str, Map<String, Value>> = BTreeMap::new();
    let mut owners: HashMap<&str, Vec<&str>> = HashMap::new();
    for def in defs.iter().filter(|d| d.trusted) {
        let entry = merged.entry(def.name).or_default();
        for (key, value) in def.fields {
            entry.insert(key.clone(), value.clone());
        }
        owners.entry(def.name).or_default().push(&def.origin);
    }
    let is_on =
        |fields: &Map<String, Value>| fields.get("enabled").and_then(Value::as_bool) != Some(false);
    let servers_on = merged.values().filter(|f| is_on(f)).count();
    let servers_off = merged.len() - servers_on;

    let mut per_source: HashMap<String, Vec<String>> = HashMap::new();
    for def in &defs {
        per_source
            .entry(def.source_id.clone())
            .or_default()
            .push(def.name.to_string());
        let entity = out
            .mcp_servers
            .iter()
            .find(|s| s.scope == Scope::User && s.name == def.name && s.from_plugin.is_none())
            .filter(|_| def.scope == LoadScope::Global);
        let (status, why, fields) = if !def.trusted {
            (
                LoadStatus::Untrusted,
                format!(
                    "Defined in {}, which Codex skips because {} isn’t trusted.",
                    def.origin, cx.name
                ),
                def.fields,
            )
        } else {
            let fields = merged.get(def.name).unwrap_or(def.fields);
            let others: Vec<String> = owners
                .get(def.name)
                .map(|o| {
                    o.iter()
                        .filter(|origin| **origin != def.origin)
                        .map(|origin| origin.to_string())
                        .collect()
                })
                .unwrap_or_default();
            let keys: Vec<String> = def.fields.keys().cloned().collect();
            let mut why = if others.is_empty() {
                format!("Defined in {}.", def.origin)
            } else {
                format!(
                    "{} sets {} for it. {} also defines this server: same-name servers merge key by key, and the closest layer wins each key.",
                    def.origin,
                    name_list(&keys, 4),
                    name_list(&others, 2)
                )
            };
            if !is_on(fields) {
                why.push_str(" It is off: enabled is false.");
            }
            (
                if is_on(fields) {
                    LoadStatus::On
                } else {
                    LoadStatus::Off
                },
                why,
                fields,
            )
        };
        let mut entry = item(
            format!("codex:mcp:{}:{}", def.source_id, def.name),
            EntityKind::McpServer,
            def.name,
            transport_summary(fields),
            def.scope,
            status,
            why,
            &def.source_id,
        )
        .at(&def.path);
        if let Some(server) = entity {
            entry = entry.entity(&server.id);
        }
        d.item(entry);
    }

    let mut account_plugins = 0usize;
    for plugin in &out.plugins {
        let Some(load) = plugins.get(&plugin.id) else {
            continue;
        };
        let account = is_account_plugin(plugin) && load.on();
        let entry = item(
            format!("codex:plugin:{}", plugin.id),
            EntityKind::Plugin,
            plugin.id.clone(),
            plugin.description.clone(),
            LoadScope::Global,
            load.status,
            load.why.clone(),
            if account { "perm.account" } else { "perm.user" },
        );
        d.item(match &plugin.install_path {
            Some(path) if account => {
                account_plugins += 1;
                entry.at_str(path)
            }
            _ => entry.at(&cx.config.path).entity(&plugin.id),
        });
    }
    let mut plugin_servers_on = 0usize;
    for server in out.mcp_servers.iter().filter(|s| s.from_plugin.is_some()) {
        let plugin = server.from_plugin.as_deref().unwrap_or_default();
        let (status, why) = plugins.server(plugin, server);
        if status == LoadStatus::On {
            plugin_servers_on += 1;
        }
        let account = out
            .plugins
            .iter()
            .any(|p| p.id == plugin && is_account_plugin(p));
        d.item(
            item(
                server.id.clone(),
                EntityKind::McpServer,
                server.name.clone(),
                Some(format!("From plugin {plugin}")),
                LoadScope::Global,
                status,
                why,
                if account && account_plugins > 0 {
                    "perm.account"
                } else {
                    "perm.user"
                },
            )
            .at_str(&server.origin.file)
            .entity(&server.id),
        );
    }

    let scalar = |key: &str| {
        cx.effective(key)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let approval = scalar("approval_policy");
    let sandbox = scalar("sandbox_mode");

    let mut sources = Vec::new();
    let user_servers = per_source.get("perm.user").map_or(0, Vec::len);
    let mut user_parts = Vec::new();
    if cx.user.contains_key("approval_policy") {
        user_parts.push("approval".to_string());
    }
    if cx.user.contains_key("sandbox_mode") {
        user_parts.push("sandbox".to_string());
    }
    user_parts.push(count(user_servers, "MCP server"));
    let config_plugins = out.plugins.len() - account_plugins;
    if config_plugins > 0 {
        user_parts.push(count(config_plugins, "plugin"));
    }
    sources.push(if cx.config.doc.is_some() {
        source(
            "perm.user",
            cx.user_label.clone(),
            user_parts.join(", "),
            LoadScope::Global,
            LoadSourceKind::Sent,
            "Your sandbox and approval settings, plus your MCP servers and plugins. It applies in every project.",
        )
        .at(&cx.config.path)
        .combine(
            LoadCombine::PerKey,
            "Each key comes from the closest layer that sets it. Tables such as [mcp_servers.name] merge key by key.",
        )
        .with(keys_detail("Keys it sets", &cx.user))
    } else {
        source(
            "perm.user",
            cx.user_label.clone(),
            "Not found or not readable",
            LoadScope::Global,
            LoadSourceKind::Skipped,
            "Codex uses its defaults when there is no user config.",
        )
    });
    if account_plugins > 0 {
        sources.push(
            source(
                "perm.account",
                "ChatGPT account plugins",
                count(account_plugins, "plugin"),
                LoadScope::Global,
                LoadSourceKind::Sent,
                "Plugins installed on your ChatGPT account. While you’re signed in with ChatGPT, Codex downloads them and loads them in every project, without an entry in your config.",
            )
            .at(&cx.homes.codex_home.join("plugins").join("cache")),
        );
    }

    for (i, layer) in cx.layers.iter().enumerate() {
        let Some(path) = &layer.config else {
            continue;
        };
        let id = format!("perm.layer.{i}");
        let servers = per_source.get(&id).cloned().unwrap_or_default();
        let label = layer_label(cx, layer);
        let card = if layer.trusted {
            let sub = if servers.is_empty() {
                format!("sets {}", count(layer.table.len(), "key"))
            } else {
                format!(
                    "{} {}",
                    if servers.len() == 1 {
                        "MCP server"
                    } else {
                        "MCP servers"
                    },
                    name_list(&servers, 2)
                )
            };
            source(
                &id,
                label,
                sub,
                LoadScope::Repo,
                LoadSourceKind::Sent,
                if layer.dir == cx.root {
                    format!("Project config, read because {} is trusted.", cx.name)
                } else {
                    "A nested .codex/config.toml between the project root and the start folder. It is read after the project root’s file, so its keys win.".to_string()
                },
            )
            .combine(
                LoadCombine::PerKey,
                "Keys it sets replace yours. An MCP server with a new name is added; one with the same name as yours merges with it key by key.",
            )
        } else {
            source(
                &id,
                label,
                format!("Skipped: {} isn’t trusted", cx.name),
                LoadScope::Repo,
                LoadSourceKind::Untrusted,
                "Codex skips every .codex/config.toml in a project it doesn’t trust, so its settings and MCP servers are missing from this session.",
            )
        };
        sources.push(
            card.at(path)
                .with(keys_detail("Keys it sets", &layer.table)),
        );
    }

    let (trust_sub, trust_why) = match cx.trusted {
        Some(true) => (
            format!("trusted in {}", cx.user_label),
            format!("{} is marked trusted under [projects] in your config, so Codex reads its .codex/ folders: project config, subagents and hooks.", cx.name),
        ),
        Some(false) => (
            format!("marked untrusted in {}", cx.user_label),
            format!("{} is marked untrusted under [projects] in your config, so Codex skips its .codex/ folders. AGENTS.md files and .agents/skills still load.", cx.name),
        ),
        None => (
            "no entry yet: Codex asks on first run".to_string(),
            format!("Your config has no [projects] entry for {}. Until you answer Codex’s trust question it skips the project’s .codex/ folders. AGENTS.md files and .agents/skills still load.", cx.name),
        ),
    };
    sources.push(
        source(
            "perm.trust",
            "Project trust",
            trust_sub,
            LoadScope::Global,
            LoadSourceKind::Sent,
            trust_why,
        )
        .at(&cx.config.path),
    );

    let nested: Vec<PathBuf> = d
        .index
        .dirs
        .iter()
        .filter(|f| f.codex_config && !cx.on_chain(&f.dir))
        .map(|f| f.dir.join(".codex").join("config.toml"))
        .collect();
    if nested.len() > MAX_OFF_PATH_CARDS {
        sources.push(source(
            "perm.offpath",
            format!("{} more .codex/config.toml files", nested.len()),
            "Not on path from this start folder",
            LoadScope::Repo,
            LoadSourceKind::OffPath,
            "Nested config files load only when the start folder is inside their folder.",
        ));
    } else {
        for (i, path) in nested.iter().enumerate() {
            let owner = path
                .parent()
                .and_then(Path::parent)
                .map(|p| cx.labels.dir(p))
                .unwrap_or_default();
            sources.push(
                source(
                    format!("perm.offpath.{i}"),
                    cx.labels.file(path),
                    format!("Not on path: only from {owner}"),
                    LoadScope::Repo,
                    LoadSourceKind::OffPath,
                    "Nested config files load only when the start folder is inside their folder.",
                )
                .at(path),
            );
        }
    }

    if cx.trusted != Some(true) && !cx.layers.is_empty() {
        d.warn(
            format!("{} isn’t trusted", cx.name),
            "Codex skips its .codex/ folders: project config, subagents, hooks and MCP servers. AGENTS.md files and .agents/skills still load.",
        );
    }

    let total_on = servers_on + plugin_servers_on;
    let mut g = group(
        "perm",
        "Permissions and tools",
        format!(
            "developer · {} on{}",
            count(total_on, "MCP server"),
            if servers_off > 0 {
                format!(" · {servers_off} off")
            } else {
                String::new()
            }
        ),
        "Sandbox and approval rules, then the MCP tools the model can call.",
        sources,
    );
    let sandbox_text = match sandbox {
        Some(mode) => format!("Sandbox: {mode}."),
        None if cx.trusted == Some(true) => {
            "No sandbox_mode set: Codex uses workspace-write because the project is trusted."
                .to_string()
        }
        None => "No sandbox_mode set: Codex uses read-only because the project isn’t trusted."
            .to_string(),
    };
    g.extra = Some(match approval {
        Some(policy) => format!("{sandbox_text} Approval: {policy}."),
        None => sandbox_text,
    });
    g
}

// ---------------------------------------------------------------------------
// AGENTS.md instructions
// ---------------------------------------------------------------------------

fn ordinal(n: usize) -> String {
    match n {
        1 => "first".to_string(),
        2 => "second".to_string(),
        3 => "third".to_string(),
        4 => "fourth".to_string(),
        5 => "fifth".to_string(),
        n => format!("{n}th"),
    }
}

struct DocFile {
    path: PathBuf,
    dir: PathBuf,
    text: String,
    /// Files in the same folder that this one hides.
    hidden: Vec<PathBuf>,
}

fn agents_md_group(cx: &Cx<'_>, d: &mut Draft) -> LoadGroup {
    const CHAIN: &str = "AGENTS.md files are joined into one message: yours first, then the project root down to the start folder.";
    let mut sources = Vec::new();
    let add_doc = |d: &mut Draft,
                   id: &str,
                   path: &Path,
                   scope: LoadScope,
                   status: LoadStatus,
                   why: &str,
                   text: Option<&str>| {
        let label = cx.labels.file(path);
        let mut entry = item(
            format!("codex:doc:{}", fsutil::display(path)),
            EntityKind::Memory,
            label.clone(),
            Some(match text {
                Some(t) => format!("{} bytes", num(t.len() as u64)),
                None => "Instruction file".to_string(),
            }),
            scope,
            status,
            why,
            id,
        )
        .at(path);
        if let Some(text) = text {
            entry = entry.with(outline(label, path, text, Vec::new()));
        }
        d.item(entry);
    };

    // Yours: the first non-empty of AGENTS.override.md and AGENTS.md in the Codex home.
    let mut global_sent = false;
    for name in ["AGENTS.override.md", "AGENTS.md"] {
        let path = cx.homes.codex_home.join(name);
        let Some(text) = read(&path) else {
            continue;
        };
        let label = cx.labels.file(&path);
        let id = format!("docs.global.{name}");
        let detail = outline(label.clone(), &path, &text, Vec::new());
        let card = if global_sent {
            let why = "Codex uses ~/.codex/AGENTS.override.md when it has text, and skips AGENTS.md beside it.";
            add_doc(
                d,
                &id,
                &path,
                LoadScope::Global,
                LoadStatus::Replaced,
                why,
                Some(&text),
            );
            source(
                &id,
                label,
                "Replaced by AGENTS.override.md",
                LoadScope::Global,
                LoadSourceKind::Replaced,
                why,
            )
        } else if text.trim().is_empty() {
            let why = "Codex uses the first of ~/.codex/AGENTS.override.md and ~/.codex/AGENTS.md that has text. This one is empty, so it adds nothing.";
            add_doc(
                d,
                &id,
                &path,
                LoadScope::Global,
                LoadStatus::Skipped,
                why,
                Some(&text),
            );
            source(
                &id,
                label,
                "Skipped: the file is empty",
                LoadScope::Global,
                LoadSourceKind::Skipped,
                why,
            )
        } else {
            global_sent = true;
            let why = "Your global instructions come first, before the project’s files.";
            add_doc(
                d,
                &id,
                &path,
                LoadScope::Global,
                LoadStatus::Sent,
                why,
                Some(&text),
            );
            source(
                &id,
                label,
                format!("{} bytes · yours, read first", num(text.len() as u64)),
                LoadScope::Global,
                LoadSourceKind::Sent,
                why,
            )
        };
        sources.push(
            card.at(&path)
                .with(detail)
                .combine(LoadCombine::Combined, CHAIN),
        );
    }

    // The project: one file per folder, project root first.
    let mut names = vec!["AGENTS.override.md".to_string(), "AGENTS.md".to_string()];
    if let Some(Value::Array(extra)) = cx.effective("project_doc_fallback_filenames") {
        names.extend(extra.iter().filter_map(|v| v.as_str().map(str::to_string)));
    }
    let limit = cx
        .effective("project_doc_max_bytes")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_DOC_BUDGET);
    let mut files: Vec<DocFile> = Vec::new();
    for dir in &cx.chain {
        let present: Vec<PathBuf> = names
            .iter()
            .map(|n| dir.join(n))
            .filter(|p| p.is_file())
            .collect();
        let Some((first, rest)) = present.split_first() else {
            continue;
        };
        files.push(DocFile {
            path: first.clone(),
            dir: dir.clone(),
            text: read(first).unwrap_or_default(),
            hidden: rest.to_vec(),
        });
    }
    let included = files.iter().filter(|f| !f.text.trim().is_empty()).count();
    let mut remaining = limit;
    let mut parts = Vec::new();
    let mut position = 0usize;
    let mut over_budget = Vec::new();
    for (i, file) in files.iter().enumerate() {
        let id = format!("docs.chain.{i}");
        let label = cx.labels.file(&file.path);
        let bytes = file.text.len() as u64;
        let detail = outline(label.clone(), &file.path, &file.text, Vec::new());
        let card = if file.text.trim().is_empty() {
            let why = "The file is empty, so it adds nothing. It still counts as this folder’s file, so the others beside it aren’t read.";
            add_doc(
                d,
                &id,
                &file.path,
                LoadScope::Repo,
                LoadStatus::Skipped,
                why,
                Some(&file.text),
            );
            source(
                &id,
                label,
                "Skipped: the file is empty",
                LoadScope::Repo,
                LoadSourceKind::Skipped,
                why,
            )
        } else if remaining == 0 {
            let why = format!(
                "Codex stops adding project files at {} bytes, and the files before this one used it all.",
                num(limit)
            );
            over_budget.push(label.clone());
            add_doc(
                d,
                &id,
                &file.path,
                LoadScope::Repo,
                LoadStatus::Skipped,
                &why,
                Some(&file.text),
            );
            source(
                &id,
                label,
                "Skipped: over the size limit",
                LoadScope::Repo,
                LoadSourceKind::Skipped,
                why,
            )
        } else {
            position += 1;
            let used = bytes.min(remaining);
            remaining -= used;
            parts.push(used);
            let mut tags = vec![format!("{} bytes", num(bytes))];
            if file.dir == cx.root {
                tags.push("project root".to_string());
            } else if file.dir == cx.start {
                tags.push("start folder".to_string());
            }
            if included > 1 {
                tags.push(if position == included {
                    "read last".to_string()
                } else {
                    format!("read {}", ordinal(position))
                });
            }
            if used < bytes {
                tags.push(format!("cut at {} bytes", num(used)));
                over_budget.push(label.clone());
            }
            let mut why = if file.dir == cx.root {
                "The project root’s file comes first among the project files.".to_string()
            } else if file.dir == cx.start {
                "The start folder’s file is added last, so the model reads it after the broader files.".to_string()
            } else {
                "This folder is between the project root and the start folder, so its file is added in between.".to_string()
            };
            let name = file
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if name != "AGENTS.md" {
                why.push_str(&format!(
                    " {name} is used in place of AGENTS.md in this folder."
                ));
            }
            if used < bytes {
                why.push_str(&format!(
                    " Only its first {} bytes fit under the {}-byte limit.",
                    num(used),
                    num(limit)
                ));
            }
            add_doc(
                d,
                &id,
                &file.path,
                LoadScope::Repo,
                LoadStatus::Sent,
                &why,
                Some(&file.text),
            );
            source(
                &id,
                label,
                tags.join(" · "),
                LoadScope::Repo,
                LoadSourceKind::Sent,
                why,
            )
        };
        sources.push(
            card.at(&file.path)
                .with(detail)
                .combine(LoadCombine::Combined, CHAIN),
        );
        for (j, hidden) in file.hidden.iter().enumerate() {
            let id = format!("docs.hidden.{i}.{j}");
            let winner = file
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let why = format!("Codex reads one file per folder. {winner} comes first in the order, so this file is left out.");
            let text = read(hidden);
            add_doc(
                d,
                &id,
                hidden,
                LoadScope::Repo,
                LoadStatus::Replaced,
                &why,
                text.as_deref(),
            );
            sources.push(
                source(
                    &id,
                    cx.labels.file(hidden),
                    format!("Replaced by {winner}"),
                    LoadScope::Repo,
                    LoadSourceKind::Replaced,
                    why,
                )
                .at(hidden),
            );
        }
    }

    // Files that exist but are not on the path.
    let mut off_path: Vec<(PathBuf, String, String)> = Vec::new();
    for facts in &d.index.dirs {
        if facts.codex_agents_md && !cx.start.starts_with(facts.dir.join(".codex")) {
            let owner = cx.labels.dir(&facts.dir.join(".codex"));
            off_path.push((
                facts.dir.join(".codex").join("AGENTS.md"),
                format!("Not on path: only from {owner}"),
                format!("Codex reads AGENTS.md only in the folders from the project root down to the start folder. Start in {owner} to load it."),
            ));
        }
        if cx.on_chain(&facts.dir) {
            continue;
        }
        for (present, name) in [
            (facts.agents_override, "AGENTS.override.md"),
            (facts.agents_md, "AGENTS.md"),
        ] {
            if present {
                let owner = cx.labels.dir(&facts.dir);
                off_path.push((
                    facts.dir.join(name),
                    "Not on path".to_string(),
                    format!("{owner} isn’t between the project root and the start folder. Start there or below to load it."),
                ));
            }
        }
    }
    let grouped = off_path.len() > MAX_OFF_PATH_CARDS;
    for (i, (path, sub, why)) in off_path.iter().enumerate() {
        let id = if grouped {
            "docs.offpath".to_string()
        } else {
            format!("docs.offpath.{i}")
        };
        if i < MAX_OFF_PATH_ITEMS {
            let text = if grouped { None } else { read(path) };
            add_doc(
                d,
                &id,
                path,
                LoadScope::Repo,
                LoadStatus::OffPath,
                why,
                text.as_deref(),
            );
        }
        if !grouped {
            sources.push(
                source(
                    &id,
                    cx.labels.file(path),
                    sub.clone(),
                    LoadScope::Repo,
                    LoadSourceKind::OffPath,
                    why.clone(),
                )
                .at(path),
            );
        }
    }
    if grouped {
        sources.push(source(
            "docs.offpath",
            format!("{} more instruction files", off_path.len()),
            "Not on path from this start folder",
            LoadScope::Repo,
            LoadSourceKind::OffPath,
            "Each loads only when Codex starts in its folder or below.",
        ));
    }

    // Above the project root: never read.
    let mut above = Vec::new();
    for dir in cx.root.ancestors().skip(1) {
        for name in ["AGENTS.override.md", "AGENTS.md"] {
            let path = dir.join(name);
            if path.is_file() && !same_path(dir, &cx.homes.codex_home) {
                above.push(path);
            }
        }
        if dir == cx.homes.home {
            break;
        }
    }
    for (i, path) in above.iter().enumerate() {
        let id = format!("docs.above.{i}");
        let why = format!(
            "Codex reads AGENTS.md from the project root down to the start folder. This file sits above the project root ({}), so Codex never reads it here.",
            cx.name
        );
        let text = read(path);
        add_doc(
            d,
            &id,
            path,
            LoadScope::Repo,
            LoadStatus::OffPath,
            &why,
            text.as_deref(),
        );
        d.warn(
            format!("{} is never read by Codex here", cx.labels.file(path)),
            format!("It sits above the project root. Codex starts at {}/, the nearest folder with a project root marker.", cx.name),
        );
        sources.push(
            source(
                &id,
                cx.labels.file(path),
                "Not read: above the project root",
                LoadScope::Repo,
                LoadSourceKind::OffPath,
                why,
            )
            .at(path),
        );
    }

    if !over_budget.is_empty() {
        d.warn(
            "AGENTS.md files are over the size limit",
            format!(
                "Codex stops adding project instruction files at {} bytes, so {} {} cut or left out.",
                num(limit),
                name_list(&over_budget, 2),
                if over_budget.len() == 1 { "is" } else { "are" }
            ),
        );
    }

    let used: u64 = parts.iter().sum();
    let sent = sources
        .iter()
        .filter(|s| s.kind == LoadSourceKind::Sent)
        .count();
    let mut g = group(
        "docs",
        "AGENTS.md instructions",
        if sent == 0 {
            "Nothing to send".to_string()
        } else {
            format!("user · {} · one message", count(sent, "file"))
        },
        format!(
            "Every AGENTS.md on the path, joined into one user message. Codex stops adding project files at {} bytes.",
            num(limit)
        ),
        sources,
    );
    if used > 0 {
        g.budget = Some(LoadBudget { limit, parts });
    }
    g
}

// ---------------------------------------------------------------------------
// Hooks and automations
// ---------------------------------------------------------------------------

/// `(event, hook count)` pairs of a `hooks.json` document.
fn hooks_json_events(path: &Path) -> Vec<(String, usize)> {
    let Some(doc) = read(path).and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
        return Vec::new();
    };
    let Some(root) = doc.as_object() else {
        return Vec::new();
    };
    let events = match root.get("hooks") {
        Some(Value::Object(inner)) => inner,
        _ => root,
    };
    events
        .iter()
        .filter_map(|(event, groups)| groups.as_array().map(|g| (event.clone(), hook_count(g))))
        .collect()
}

fn hook_count(groups: &[Value]) -> usize {
    groups
        .iter()
        .map(|g| g.get("hooks").and_then(Value::as_array).map_or(1, Vec::len))
        .sum()
}

/// `(event, hook count)` pairs of a config's `[hooks]` table. `state` holds trust records.
fn config_hook_events(table: &Map<String, Value>) -> Vec<(String, usize)> {
    table
        .get("hooks")
        .and_then(Value::as_object)
        .map(|hooks| {
            hooks
                .iter()
                .filter(|(event, _)| event.as_str() != "state")
                .filter_map(|(event, groups)| {
                    groups.as_array().map(|g| (event.clone(), hook_count(g)))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn hooks_group(cx: &Cx<'_>, out: &ScanOut, d: &mut Draft) -> LoadGroup {
    let mut sources = Vec::new();
    let mut total = 0usize;
    let mut add = |d: &mut Draft,
                   id: &str,
                   title: String,
                   path: &Path,
                   scope: LoadScope,
                   events: Vec<(String, usize, Option<String>)>,
                   trusted: bool,
                   sources: &mut Vec<LoadSource>| {
        if events.is_empty() {
            return;
        }
        let names: Vec<String> = events.iter().map(|(e, _, _)| e.clone()).collect();
        for (event, hooks, entity) in &events {
            let mut entry = item(
                format!("codex:hook:{id}:{event}"),
                EntityKind::Hook,
                event.clone(),
                Some(count(*hooks, "hook")),
                scope,
                if trusted { LoadStatus::On } else { LoadStatus::Untrusted },
                if trusted {
                    format!("Runs on the {event} event in this session.")
                } else {
                    format!("Defined in the project’s .codex/, which Codex skips because {} isn’t trusted.", cx.name)
                },
                id,
            )
            .at(path);
            if let Some(entity) = entity {
                entry = entry.entity(entity);
            }
            d.item(entry);
        }
        if trusted {
            total += events.len();
        }
        sources.push(
            source(
                id,
                title,
                if trusted {
                    format!("{} · {}", count(events.len(), "event"), name_list(&names, 2))
                } else {
                    format!("Skipped: {} isn’t trusted", cx.name)
                },
                scope,
                if trusted { LoadSourceKind::Sent } else { LoadSourceKind::Untrusted },
                if trusted {
                    "Commands Codex runs on these events. Hooks from every layer run; they aren’t part of the prompt."
                } else {
                    "Project hooks live in .codex/, which Codex skips for a project it doesn’t trust."
                },
            )
            .at(path)
            .combine(LoadCombine::Alongside, "Hooks from every layer are added together."),
        );
    };

    let user_json = cx.homes.codex_home.join("hooks.json");
    let events: Vec<(String, usize, Option<String>)> = out
        .hooks
        .iter()
        .map(|h| (h.event.clone(), h.entries.len(), Some(h.id.clone())))
        .collect();
    add(
        d,
        "hooks.user",
        cx.labels.file(&user_json),
        &user_json,
        LoadScope::Global,
        events,
        true,
        &mut sources,
    );
    let events = config_hook_events(&cx.user)
        .into_iter()
        .map(|(e, n)| (e, n, None))
        .collect();
    add(
        d,
        "hooks.config",
        format!("{} [hooks]", cx.user_label),
        &cx.config.path,
        LoadScope::Global,
        events,
        true,
        &mut sources,
    );
    for (i, layer) in cx.layers.iter().enumerate() {
        let json = layer.dot.join("hooks.json");
        let events = hooks_json_events(&json)
            .into_iter()
            .map(|(e, n)| (e, n, None))
            .collect();
        add(
            d,
            &format!("hooks.layer.{i}"),
            cx.labels.file(&json),
            &json,
            LoadScope::Repo,
            events,
            layer.trusted,
            &mut sources,
        );
        if let Some(path) = &layer.config {
            let events = config_hook_events(&layer.table)
                .into_iter()
                .map(|(e, n)| (e, n, None))
                .collect();
            add(
                d,
                &format!("hooks.layerconfig.{i}"),
                format!("{} [hooks]", layer_label(cx, layer)),
                path,
                LoadScope::Repo,
                events,
                layer.trusted,
                &mut sources,
            );
        }
    }
    group(
        "hooks",
        "Hooks",
        if total == 0 {
            "None configured".to_string()
        } else {
            count(total, "event")
        },
        "Commands Codex runs around the session, for example before a tool call. They never enter the prompt.",
        sources,
    )
}

fn automations_group(cx: &Cx<'_>, out: &ScanOut, d: &mut Draft) -> Option<LoadGroup> {
    let here: Vec<_> = out
        .automations
        .iter()
        .filter(|a| {
            a.cwds.iter().any(|cwd| {
                let cwd = cx.homes.expand_tilde(cwd);
                cwd.starts_with(&cx.root) || same_path(&cwd, &cx.root)
            })
        })
        .collect();
    if here.is_empty() {
        return None;
    }
    let mut active = 0usize;
    for automation in &here {
        let on = automation.status.eq_ignore_ascii_case("ACTIVE");
        if on {
            active += 1;
        }
        d.item(
            item(
                automation.id.clone(),
                EntityKind::Automation,
                automation.name.clone(),
                automation.rrule.clone(),
                LoadScope::Global,
                if on {
                    LoadStatus::Active
                } else {
                    LoadStatus::Paused
                },
                if on {
                    format!("Runs on its schedule in a folder of {}.", cx.name)
                } else {
                    "Paused, so it doesn’t run until you resume it.".to_string()
                },
                "auto.user",
            )
            .at_str(&automation.origin.file)
            .entity(&automation.id),
        );
    }
    let folder = cx.homes.codex_home.join("automations");
    Some(group(
        "auto",
        "Automations",
        format!("{} for this project · {active} active", here.len()),
        "Scheduled Codex runs whose working folder is in this project. They start their own sessions.",
        vec![source(
            "auto.user",
            cx.labels.dir(&folder),
            format!("{} · {active} active", count(here.len(), "automation")),
            LoadScope::Global,
            if active > 0 { LoadSourceKind::Sent } else { LoadSourceKind::Skipped },
            "Automations are stored in your Codex home and run in the folders they list.",
        )
        .at(&folder)],
    ))
}

// ---------------------------------------------------------------------------
// Summary and notes
// ---------------------------------------------------------------------------

fn summarize(cx: &Cx<'_>, d: &mut Draft, instructions: &LoadGroup, memory: bool, docs: &LoadGroup) {
    let doc_bytes: u64 = d
        .items
        .iter()
        .filter(|i| {
            i.status == LoadStatus::Sent
                && i.source_id
                    .as_deref()
                    .is_some_and(|s| s.starts_with("docs."))
        })
        .filter_map(|i| i.path.as_deref())
        .filter_map(|p| fs::metadata(p).ok())
        .map(|m| m.len())
        .sum();
    let files = docs
        .sources
        .iter()
        .filter(|s| s.kind == LoadSourceKind::Sent)
        .count();
    let listed = d
        .items
        .iter()
        .filter(|i| i.kind == EntityKind::Skill && i.status == LoadStatus::Listed)
        .count();
    let mut parts = vec![format!(
        "{} ({} bytes)",
        count(files, "instruction file"),
        num(doc_bytes)
    )];
    if sends(instructions) {
        parts.push("developer_instructions".to_string());
    }
    if memory {
        parts.push("your memory summary".to_string());
    }
    parts.push(format!("a list of {}", count(listed, "skill")));
    d.summary = format!(
        "Starting in {} sends {}, plus Codex’s own instructions and tool definitions.",
        cx.labels.dir(cx.start),
        name_list(&parts, 4)
    );
}

fn finish_notes(cx: &Cx<'_>, d: &mut Draft, memory: bool, plugins: &PluginRules) {
    let mut exact = format!("Worked out from the files on disk with the rules of codex-cli {CODEX_VERSION}. Run codex debug prompt-input in the start folder to see the exact prompt, including Codex’s built-in text.");
    let account = d
        .items
        .iter()
        .any(|i| i.source_id.as_deref() == Some("perm.account"));
    let left_out = match (memory, account) {
        (true, true) => Some("memories and the plugins on your ChatGPT account"),
        (true, false) => Some("memories"),
        (false, true) => Some("the plugins on your ChatGPT account"),
        (false, false) => None,
    };
    if let Some(left_out) = left_out {
        exact.push_str(&format!(
            " That command leaves out {left_out}, which real chats do get."
        ));
    }
    d.notes.push(exact);
    d.notes.push(format!(
        "After compaction follows the codex-cli {CODEX_VERSION} source and recorded sessions. What the summary says depends on the conversation, so the map can’t show it in advance."
    ));
    if let Some(profile) = cx.user.get("profile").and_then(Value::as_str) {
        d.notes.push(format!(
            "Your config selects the profile {profile}. Keys that profile sets override the top-level ones; this map reads the top-level keys."
        ));
    }
    if account {
        d.notes.push(
            "Plugins on your ChatGPT account come from Codex’s plugin cache. The cache doesn’t say if one is turned off in your account, so this map counts them all as on.".to_string(),
        );
    }
    if plugins.assumed_chatgpt {
        d.notes.push(
            "Your config keeps the Codex sign-in in the system keychain, which this app doesn’t read. This map assumes you’re signed in with ChatGPT, which decides which of OpenAI’s plugins load.".to_string(),
        );
    }
    if d.index.truncated {
        d.notes.push(format!(
            "{} is large, so the search for nested files stopped early. Files deep in the project may be missing from the “not on path” cards.",
            cx.name
        ));
    }
}
