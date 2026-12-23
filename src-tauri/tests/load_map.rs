//! Load map: which files each agent would use when started in a folder.
//!
//! Every test builds a small home folder and project in a temp dir, so nothing depends on the
//! machine's real `~/.codex` or `~/.claude`.

use agent_config_editor_lib::fsutil::Homes;
use agent_config_editor_lib::loadmap::compute;
use agent_config_editor_lib::model::{
    Agent, AppSettings, EntityKind, LoadAfterRule, LoadDetail, LoadGroup, LoadItem, LoadMap,
    LoadRole, LoadScope, LoadSource, LoadSourceKind, LoadStatus,
};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

struct World {
    _temp: TempDir,
    homes: Homes,
    repo: PathBuf,
}

impl World {
    /// A home folder and a git repository at `<home>/work/repo`.
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        // macOS temp dirs are reached through a link; use the real path everywhere.
        let home = fs::canonicalize(temp.path()).unwrap();
        let repo = home.join("work").join("repo");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        Self {
            homes: Homes::for_test(&home),
            _temp: temp,
            repo,
        }
    }

    fn home(&self, rel: &str, text: &str) {
        write(&self.homes.home.join(rel), text);
    }

    fn repo(&self, rel: &str, text: &str) {
        write(&self.repo.join(rel), text);
    }

    fn map(&self, agent: Agent, start: &Path) -> LoadMap {
        compute(&self.homes, &AppSettings::default(), agent, start, &[]).unwrap()
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn skill(name: &str) -> String {
    format!("---\nname: {name}\ndescription: Does {name} things.\n---\n\nBody.\n")
}

fn sources(map: &LoadMap) -> Vec<&LoadSource> {
    map.bands
        .iter()
        .flat_map(|band| &band.groups)
        .flat_map(|group| &group.sources)
        .collect()
}

fn source<'a>(map: &'a LoadMap, id: &str) -> &'a LoadSource {
    sources(map)
        .into_iter()
        .find(|source| source.id == id)
        .unwrap_or_else(|| panic!("no source {id}; have {:?}", source_ids(map)))
}

fn source_ids(map: &LoadMap) -> Vec<String> {
    sources(map).iter().map(|s| s.id.clone()).collect()
}

/// The card whose file is `path`.
fn source_at<'a>(map: &'a LoadMap, path: &Path) -> &'a LoadSource {
    let wanted = path.to_string_lossy();
    sources(map)
        .into_iter()
        .find(|source| source.path.as_deref() == Some(wanted.as_ref()))
        .unwrap_or_else(|| panic!("no source at {wanted}"))
}

fn items<'a>(map: &'a LoadMap, kind: EntityKind, name: &str) -> Vec<&'a LoadItem> {
    map.items
        .iter()
        .filter(|item| item.kind == kind && item.name == name)
        .collect()
}

fn item<'a>(map: &'a LoadMap, kind: EntityKind, name: &str) -> &'a LoadItem {
    match items(map, kind, name).as_slice() {
        [one] => one,
        found => panic!("expected one {kind:?} named {name}, found {}", found.len()),
    }
}

/// The instruction-file row for `path`.
fn doc<'a>(map: &'a LoadMap, path: &Path) -> &'a LoadItem {
    let wanted = path.to_string_lossy();
    map.items
        .iter()
        .find(|item| {
            item.kind == EntityKind::Memory && item.path.as_deref() == Some(wanted.as_ref())
        })
        .unwrap_or_else(|| panic!("no instruction row for {wanted}"))
}

fn group<'a>(map: &'a LoadMap, id: &str) -> &'a LoadGroup {
    map.bands
        .iter()
        .flat_map(|band| &band.groups)
        .find(|group| group.id == id)
        .unwrap_or_else(|| panic!("no group {id}"))
}

fn after(map: &LoadMap, id: &str) -> Option<LoadAfterRule> {
    group(map, id).after_compaction.as_ref().map(|a| a.rule)
}

/// Ids of the after-compaction steps, in order, after checking the section sits between the
/// prompt and what runs around the session.
fn compaction_steps(map: &LoadMap) -> Vec<&str> {
    let roles: Vec<LoadRole> = map.bands.iter().map(|band| band.role).collect();
    assert_eq!(
        &roles[roles.len() - 2..],
        &[LoadRole::Compaction, LoadRole::Session]
    );
    map.bands[roles.len() - 2]
        .groups
        .iter()
        .map(|group| group.id.as_str())
        .collect()
}

fn setting<'a>(source: &'a LoadSource, key: &str) -> &'a str {
    let Some(LoadDetail::Keys { keys, .. }) = source.detail.first() else {
        panic!("{} has no keys", source.id);
    };
    keys.iter()
        .find(|k| k.key == key)
        .unwrap_or_else(|| panic!("no key {key}"))
        .value
        .as_str()
}

fn has_warning(map: &LoadMap, needle: &str) -> bool {
    map.warnings
        .iter()
        .any(|w| w.title.contains(needle) || w.body.contains(needle))
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

/// A trusted repo with its own config, nested instruction files, a skill and a subagent.
fn codex_world(trusted: bool) -> World {
    let w = World::new();
    let trust = if trusted {
        format!(
            "[projects.\"{}\"]\ntrust_level = \"trusted\"\n\n",
            w.repo.display()
        )
    } else {
        String::new()
    };
    w.home(
        ".codex/config.toml",
        &format!(
            "developer_instructions = \"global rules\"\napi_key = \"codex-top-level-secret\"\n\n{trust}[mcp_servers.docs]\ncommand = \"docs-server\"\n\n[mcp_servers.docs.env]\nAPI_KEY = \"sk-codex-secret-value\"\n\n[mcp_servers.shared]\ncommand = \"one\"\n\n[[skills.config]]\nname = \"hidden-skill\"\nenabled = false\n"
        ),
    );
    w.home(".codex/AGENTS.md", "");
    w.home(".codex/skills/alpha/SKILL.md", &skill("alpha"));
    w.home(
        ".codex/skills/hidden-skill/SKILL.md",
        &skill("hidden-skill"),
    );
    w.repo("AGENTS.md", "# Repo\n\nRoot rules.\n");
    w.repo(
        ".codex/config.toml",
        "developer_instructions = \"repo rules\"\n\n[mcp_servers.shared]\nargs = [\"--fast\"]\n",
    );
    w.repo(".codex/AGENTS.md", "# Never read from the root\n");
    w.repo(
        ".codex/agents/explorer.toml",
        "name = \"explorer\"\ndescription = \"Repo explorer\"\ndeveloper_instructions = \"Look around.\"\n",
    );
    w.repo(".agents/skills/repo-skill/SKILL.md", &skill("repo-skill"));
    w.repo("apps/web/AGENTS.override.md", "# Web override\n");
    w.repo("apps/web/AGENTS.md", "# Web, hidden by the override\n");
    w.repo("apps/api/AGENTS.md", "# Api\n");
    w
}

#[test]
fn codex_trusted_repo_layers_config_and_instructions() {
    let w = codex_world(true);
    let start = w.repo.join("apps/web");
    let map = w.map(Agent::Codex, &start);

    assert_eq!(map.project_root, w.repo.to_string_lossy());
    assert_eq!(map.project_name, "repo");
    assert_eq!(map.trusted, Some(true));

    // The closest layer's developer_instructions wins whole; the user's value is dropped.
    assert_eq!(source(&map, "di.layer.0").kind, LoadSourceKind::Sent);
    assert_eq!(source(&map, "di.user").kind, LoadSourceKind::Replaced);
    assert!(has_warning(&map, "developer_instructions"));
    assert_eq!(map.default_source.as_deref(), Some("di.layer.0"));

    // One instruction file per folder from the root to the start folder; the override wins.
    assert_eq!(
        doc(&map, &w.repo.join("AGENTS.md")).status,
        LoadStatus::Sent
    );
    assert_eq!(
        doc(&map, &start.join("AGENTS.override.md")).status,
        LoadStatus::Sent
    );
    assert_ne!(doc(&map, &start.join("AGENTS.md")).status, LoadStatus::Sent);
    assert_eq!(
        doc(&map, &w.repo.join("apps/api/AGENTS.md")).status,
        LoadStatus::OffPath
    );
    assert_eq!(
        doc(&map, &w.repo.join(".codex/AGENTS.md")).status,
        LoadStatus::OffPath
    );
    // The empty global file adds nothing.
    assert_eq!(
        doc(&map, &w.homes.codex_home.join("AGENTS.md")).status,
        LoadStatus::Skipped
    );
    let docs = map
        .bands
        .iter()
        .flat_map(|band| &band.groups)
        .find(|group| group.id == "docs")
        .unwrap();
    let budget = docs.budget.as_ref().unwrap();
    assert_eq!(budget.limit, 32 * 1024);
    let sent = fs::metadata(w.repo.join("AGENTS.md")).unwrap().len()
        + fs::metadata(start.join("AGENTS.override.md"))
            .unwrap()
            .len();
    assert_eq!(budget.parts.iter().sum::<u64>(), sent);

    // Skills: the repo's are listed next to the user's; a name turned off in user config is off.
    assert_eq!(
        item(&map, EntityKind::Skill, "alpha").status,
        LoadStatus::Listed
    );
    let repo_skill = item(&map, EntityKind::Skill, "repo-skill");
    assert_eq!(repo_skill.status, LoadStatus::Listed);
    assert_eq!(repo_skill.scope, LoadScope::Repo);
    assert_eq!(
        item(&map, EntityKind::Skill, "hidden-skill").status,
        LoadStatus::OffByName
    );

    // Servers with one name merge key by key into one server. Each config that defines it keeps
    // a row, so both cards list it.
    let shared = items(&map, EntityKind::McpServer, "shared");
    assert_eq!(shared.len(), 2);
    assert!(shared.iter().all(|row| row.status == LoadStatus::On));
    let from_repo = shared
        .iter()
        .find(|row| row.scope == LoadScope::Repo)
        .unwrap();
    assert!(from_repo.why.contains("merge key by key"));
    assert_eq!(
        item(&map, EntityKind::McpServer, "docs").status,
        LoadStatus::On
    );
    let permissions = map
        .bands
        .iter()
        .flat_map(|band| &band.groups)
        .find(|group| group.id == "perm")
        .unwrap();
    assert!(
        permissions.sub.contains("2 MCP servers on"),
        "{}",
        permissions.sub
    );

    // The repo's subagent replaces the built-in one with the same name.
    let explorers = items(&map, EntityKind::SubAgent, "explorer");
    assert_eq!(explorers.len(), 2);
    let repo_explorer = explorers
        .iter()
        .find(|i| i.scope == LoadScope::Repo)
        .unwrap();
    let built_in = explorers
        .iter()
        .find(|i| i.scope == LoadScope::BuiltIn)
        .unwrap();
    assert_eq!(repo_explorer.status, LoadStatus::Active);
    assert_eq!(built_in.status, LoadStatus::Replaced);

    // Every start folder offered resolves to this project.
    assert!(map.start_dirs.iter().any(|d| d.path == map.project_root));
    assert!(map.start_dirs.iter().any(|d| Path::new(&d.path) == start));
}

#[test]
fn codex_starting_inside_dot_codex_reads_its_agents_md() {
    let w = codex_world(true);
    let start = w.repo.join(".codex");
    let map = w.map(Agent::Codex, &start);
    assert_eq!(map.project_root, w.repo.to_string_lossy());
    assert_eq!(doc(&map, &start.join("AGENTS.md")).status, LoadStatus::Sent);
    assert_eq!(
        doc(&map, &w.repo.join("AGENTS.md")).status,
        LoadStatus::Sent
    );
}

#[test]
fn codex_untrusted_repo_keeps_instructions_but_drops_its_codex_folder() {
    let w = codex_world(false);
    let map = w.map(Agent::Codex, &w.repo);

    assert_eq!(map.trusted, None);
    // Your own developer_instructions are sent because the repo's config is not read.
    assert_eq!(source(&map, "di.user").kind, LoadSourceKind::Sent);
    assert_eq!(
        source_at(&map, &w.repo.join(".codex/config.toml")).kind,
        LoadSourceKind::Untrusted
    );
    assert!(has_warning(&map, "trust"));
    // AGENTS.md and .agents/skills load whatever the trust state.
    assert_eq!(
        doc(&map, &w.repo.join("AGENTS.md")).status,
        LoadStatus::Sent
    );
    assert_eq!(
        item(&map, EntityKind::Skill, "repo-skill").status,
        LoadStatus::Listed
    );
    // The repo's subagent is not loaded, so the built-in explorer stays active.
    let explorers = items(&map, EntityKind::SubAgent, "explorer");
    let built_in = explorers
        .iter()
        .find(|i| i.scope == LoadScope::BuiltIn)
        .unwrap();
    assert_eq!(built_in.status, LoadStatus::Active);
    assert!(explorers
        .iter()
        .filter(|i| i.scope == LoadScope::Repo)
        .all(|i| i.status == LoadStatus::Untrusted));
}

#[test]
fn codex_without_a_git_folder_uses_the_start_folder_as_root() {
    let w = World::new();
    let loose = w.homes.home.join("loose").join("inner");
    write(&loose.join("AGENTS.md"), "# Inner\n");
    write(&w.homes.home.join("loose").join("AGENTS.md"), "# Outer\n");
    let map = w.map(Agent::Codex, &loose);
    assert_eq!(map.project_root, loose.to_string_lossy());
    assert_eq!(doc(&map, &loose.join("AGENTS.md")).status, LoadStatus::Sent);
    // Files above the project root are never read.
    assert_ne!(
        doc(&map, &w.homes.home.join("loose").join("AGENTS.md")).status,
        LoadStatus::Sent
    );
}

#[test]
fn codex_shows_what_it_sends_again_after_compaction() {
    let w = codex_world(true);
    w.home(
        ".codex/hooks.json",
        r#"{"hooks": {
            "PreCompact": [{"hooks": [{"type": "command", "command": "save-notes"}]}],
            "SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "greet"}]}]
        }}"#,
    );
    w.repo(
        ".codex/config.toml",
        "developer_instructions = \"repo rules\"\ncompact_prompt = \"Keep the decisions.\"\nmodel_auto_compact_token_limit = 150000\n",
    );
    let map = w.map(Agent::Codex, &w.repo);

    assert_eq!(
        compaction_steps(&map),
        [
            "compact.tools",
            "compact.messages",
            "compact.context",
            "compact.summary",
            "compact.hooks"
        ]
    );
    // Codex rebuilds the starting context; its own text goes with every request anyway.
    assert_eq!(group(&map, "compact.tools").resends, ["roles", "base"]);
    assert_eq!(
        group(&map, "compact.context").resends,
        ["di", "skills", "perm", "docs", "env"]
    );
    assert_eq!(after(&map, "base"), Some(LoadAfterRule::Kept));
    assert_eq!(after(&map, "docs"), Some(LoadAfterRule::Resent));
    assert_eq!(after(&map, "env"), Some(LoadAfterRule::Resent));
    // Only the session decides the kept messages and the summary.
    assert!(group(&map, "compact.messages").from_session);
    assert!(group(&map, "compact.summary").from_session);
    assert!(!group(&map, "compact.context").from_session);

    // The project config's compaction keys win and show on the summary step.
    let settings = source(&map, "compact.settings");
    assert_eq!(settings.scope, LoadScope::Repo);
    assert_eq!(
        setting(settings, "compact_prompt"),
        "your prompt · 19 characters"
    );
    assert_eq!(
        setting(settings, "model_auto_compact_token_limit"),
        "150,000 tokens"
    );
    assert!(group(&map, "compact.summary")
        .sub
        .contains("your compaction prompt"));

    // PreCompact runs; a SessionStart hook only for new sessions doesn't.
    let hooks = group(&map, "compact.hooks");
    assert_eq!(hooks.sub, "PreCompact");
    assert_eq!(hooks.resends, ["hooks.user"]);
    assert_eq!(after(&map, "hooks"), Some(LoadAfterRule::Runs));

    // Without hooks or settings: Codex's built-in prompt and nothing runs.
    let plain = codex_world(true);
    let map = plain.map(Agent::Codex, &plain.repo);
    assert_eq!(source(&map, "compact.settings").scope, LoadScope::BuiltIn);
    assert!(group(&map, "compact.summary").sub.contains("built-in"));
    let hooks = group(&map, "compact.hooks");
    assert_eq!(hooks.sub, "None set up");
    assert!(hooks.resends.is_empty());
    assert_eq!(after(&map, "hooks"), None);
}

/// `codex_world` with more tables at the end of the user config.
fn codex_world_with(config: &str) -> World {
    let w = codex_world(true);
    let path = w.homes.codex_home.join("config.toml");
    let text = fs::read_to_string(&path).unwrap();
    write(&path, &format!("{text}\n{config}"));
    w
}

#[test]
fn codex_notes_name_the_version_the_rules_follow() {
    let w = codex_world(true);
    let map = w.map(Agent::Codex, &w.repo);
    assert!(map.notes[0].contains("rules of codex-cli 0.180.0."));
    assert!(map.notes[1].contains("the codex-cli 0.180.0 source"));
}

#[test]
fn codex_skips_a_git_folder_without_a_head_when_finding_the_project_root() {
    let w = codex_world(true);
    let app = w.repo.join("app");
    let root = |w: &World| w.map(Agent::Codex, &app).project_root;
    fs::create_dir_all(app.join(".git")).unwrap();
    assert_eq!(root(&w), w.repo.display().to_string());
    // The same marker counts when the config names it.
    let config = w.homes.codex_home.join("config.toml");
    let text = fs::read_to_string(&config).unwrap();
    write(
        &config,
        &format!("project_root_markers = [\".git\"]\n{text}"),
    );
    assert_eq!(root(&w), w.repo.display().to_string());

    write(&app.join(".git/HEAD"), "ref: refs/heads/main\n");
    assert_eq!(root(&w), app.display().to_string());
    // A worktree has a .git file instead of a folder.
    fs::remove_dir_all(app.join(".git")).unwrap();
    write(&app.join(".git"), "gitdir: ../.git/worktrees/app\n");
    assert_eq!(root(&w), app.display().to_string());
}

const MEMORIES_ON: &str = "[features]\nmemories = true\n";

/// A card's setting as `(key, on, by_default)`.
fn card_setting(card: &LoadSource) -> (&str, bool, bool) {
    let s = card.setting.as_ref().unwrap();
    (&s.key, s.on, s.by_default)
}

fn context_resends(map: &LoadMap) -> Vec<&str> {
    let ids = &group(map, "compact.context").resends;
    ids.iter().map(String::as_str).collect()
}

#[test]
fn codex_sends_its_memory_summary_when_memories_are_on() {
    let w = codex_world_with(MEMORIES_ON);
    w.home(
        ".codex/memories/memory_summary.md",
        "## Preferences\n\nPrefers small commits.\n",
    );
    let map = w.map(Agent::Codex, &w.repo);

    let card = source(&map, "memory.summary");
    assert_eq!(card.kind, LoadSourceKind::Sent);
    assert_eq!(card.scope, LoadScope::Global);
    assert_eq!(card.sub, "38 bytes · sent whole");
    // Nothing sets use_memories, and it is on by default.
    assert_eq!(card_setting(card), ("use_memories", true, true));
    let memory = group(&map, "memory");
    assert_eq!(memory.budget.as_ref().unwrap().limit, 10_000);
    assert_eq!(memory.budget.as_ref().unwrap().parts, [38]);
    assert_eq!(memory.extra, None);
    assert_eq!(
        item(&map, EntityKind::Memory, "memory_summary.md").status,
        LoadStatus::Sent
    );
    assert!(map.summary.contains("your memory summary"));

    // Between developer_instructions and the skills list.
    let order: Vec<&str> = map.bands[0].groups.iter().map(|g| g.id.as_str()).collect();
    assert_eq!(order, ["roles", "base", "di", "memory", "skills", "perm"]);

    // Compaction reads it again, in the same place.
    assert_eq!(after(&map, "memory"), Some(LoadAfterRule::Resent));
    assert_eq!(
        context_resends(&map),
        ["di", "memory", "skills", "perm", "docs", "env"]
    );
    assert!(group(&map, "compact.context").sub.contains("memories"));

    // The debug command the notes point to leaves memories out.
    assert!(map.notes[0].contains("leaves out memories"));
    // The map itself carries headings only; the panel reads the file when a card is opened.
    let json = serde_json::to_string(&map).unwrap();
    assert!(json.contains("Preferences"));
    assert!(!json.contains("Prefers small commits"));
}

#[test]
fn codex_cuts_the_middle_of_a_long_memory_summary() {
    let w = codex_world_with(MEMORIES_ON);
    let path = ".codex/memories/memory_summary.md";
    // Codex trims the file before measuring it, so the last newline doesn't count.
    w.home(path, &format!("{}\n", "a".repeat(10_000)));
    let map = w.map(Agent::Codex, &w.repo);
    assert_eq!(group(&map, "memory").extra, None);

    w.home(path, &format!("{}\n", "a".repeat(30_935)));
    let map = w.map(Agent::Codex, &w.repo);
    let card = source(&map, "memory.summary");
    assert_eq!(card.kind, LoadSourceKind::Sent);
    assert_eq!(card.sub, "30,935 bytes · middle cut out");
    assert!(card.why.contains("first and last 5,000 bytes"));
    let memory = group(&map, "memory");
    assert!(memory.extra.as_ref().unwrap().contains("5,234 tokens"));
    assert_eq!(memory.budget.as_ref().unwrap().parts, [10_000]);
}

#[test]
fn codex_says_why_memories_are_not_sent() {
    let off = |w: &World, switch: (&str, bool, bool), sub: &str, why: &str| {
        let map = w.map(Agent::Codex, &w.repo);
        let card = source(&map, "memory.summary");
        assert_eq!(card.kind, LoadSourceKind::Skipped);
        assert_eq!(card_setting(card), switch);
        assert_eq!(card.sub, sub);
        assert!(card.why.contains(why), "{}", card.why);
        assert_eq!(group(&map, "memory").sub, "Nothing to send");
        assert_eq!(after(&map, "memory"), None);
        assert!(!context_resends(&map).contains(&"memory"));
        assert!(!map.summary.contains("memory"));
        assert!(!map.notes[0].contains("memories"));
        map
    };
    let summary = ".codex/memories/memory_summary.md";

    // The feature is off by default, whatever is in the folder.
    let w = codex_world(true);
    w.home(summary, "# Saved\n");
    let map = off(
        &w,
        ("features.memories", false, true),
        "Off: features.memories is false by default",
        "off by default",
    );
    assert_eq!(
        item(&map, EntityKind::Memory, "memory_summary.md").status,
        LoadStatus::Off
    );
    let w = codex_world_with("[features]\nmemories = false\n");
    off(
        &w,
        ("features.memories", false, false),
        "Off: features.memories is false",
        "~/.codex/config.toml",
    );

    let w = codex_world_with(&format!(
        "{MEMORIES_ON}\n[memories]\nuse_memories = false\n"
    ));
    w.home(summary, "# Saved\n");
    let unused = ("use_memories", false, false);
    let sub = "Off: use_memories is false";
    off(&w, unused, sub, "~/.codex/config.toml");

    // The project's value wins over yours.
    let w = codex_world_with(&format!("{MEMORIES_ON}\n[memories]\nuse_memories = true\n"));
    w.home(summary, "# Saved\n");
    w.repo(".codex/config.toml", "[memories]\nuse_memories = false\n");
    off(&w, unused, sub, "repo/.codex/config.toml");

    // On, but nothing written yet, or only whitespace.
    let w = codex_world_with(&format!("{MEMORIES_ON}\n[memories]\nuse_memories = true\n"));
    let used = ("use_memories", true, false);
    let sub = "Skipped: no summary yet";
    off(&w, used, sub, "missing or empty");
    w.home(summary, "\n  \n");
    off(&w, used, sub, "missing or empty");
}

#[test]
fn codex_reads_memories_from_the_folder_of_the_active_version() {
    let folder = |config: &str, v1: bool| {
        let w = codex_world_with(&format!("{MEMORIES_ON}\n[memories]\n{config}\n"));
        w.home(".codex/memories_v2/memory_summary.md", "# Two\n");
        if v1 {
            w.home(".codex/memories/memory_summary.md", "# One\n");
        }
        let map = w.map(Agent::Codex, &w.repo);
        let path = source(&map, "memory.summary").path.clone();
        path.map(|p| {
            let folder = Path::new(&p).parent().unwrap();
            folder.file_name().unwrap().to_string_lossy().into_owned()
        })
    };
    // Without a version, a home that has a v1 folder stays on it; a fresh one uses v2.
    assert_eq!(folder("", true).as_deref(), Some("memories"));
    assert_eq!(folder("", false).as_deref(), Some("memories_v2"));
    assert_eq!(folder("dual_write = false", false), None);
    assert_eq!(
        folder("version = \"v2\"", true).as_deref(),
        Some("memories_v2")
    );
    assert_eq!(folder("version = \"v1\"", false), None);
}

/// A plugin in Codex's cache with one skill named after it.
fn cache_plugin(w: &World, id: &str) {
    let (name, marketplace) = id.split_once('@').unwrap();
    let base = format!(".codex/plugins/cache/{marketplace}/{name}/1.0.0");
    w.home(
        &format!("{base}/.codex-plugin/plugin.json"),
        &format!("{{\"name\": \"{name}\", \"skills\": \"./skills/\"}}"),
    );
    w.home(
        &format!("{base}/skills/{name}-skill/SKILL.md"),
        &skill(&format!("{name}-skill")),
    );
}

/// Curated plugins in the config, account plugins only in the cache.
fn plugin_world(auth: Option<&str>, extra_config: &str) -> World {
    let w = World::new();
    let ids = [
        "atlas@openai-curated",
        "beacon@openai-curated",
        "sites@openai-bundled",
        "harbor@team-tools",
    ];
    let mut config = extra_config.to_string();
    for id in ids {
        cache_plugin(&w, id);
        config.push_str(&format!("\n[plugins.\"{id}\"]\nenabled = true\n"));
    }
    w.home(".codex/config.toml", &config);
    for id in [
        "atlas@openai-curated-remote",
        "sites@openai-curated-remote",
        "mine@created-by-me-remote",
    ] {
        cache_plugin(&w, id);
    }
    if let Some(auth) = auth {
        w.home(".codex/auth.json", auth);
    }
    w
}

const CHATGPT: Option<&str> = Some("{\"auth_mode\": \"chatgpt\", \"OPENAI_API_KEY\": null}");

fn plugin_statuses(map: &LoadMap) -> Vec<(String, LoadStatus)> {
    let mut found: Vec<_> = map
        .items
        .iter()
        .filter(|i| i.kind == EntityKind::Plugin)
        .map(|i| (i.name.clone(), i.status))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

fn listed_skills(map: &LoadMap) -> Vec<String> {
    let mut names: Vec<String> = map
        .items
        .iter()
        .filter(|i| i.kind == EntityKind::Skill && i.status == LoadStatus::Listed)
        .map(|i| i.path.clone().unwrap())
        .filter_map(|path| {
            path.split_once("/plugins/cache/").map(|(_, rest)| {
                let parts: Vec<&str> = rest.split('/').collect();
                format!("{}@{}", parts[1], parts[0])
            })
        })
        .collect();
    names.sort();
    names
}

#[test]
fn codex_uses_the_chatgpt_accounts_plugins_instead_of_curated_ones_in_the_config() {
    let w = plugin_world(CHATGPT, "");
    let map = w.map(Agent::Codex, &w.repo);

    assert_eq!(
        plugin_statuses(&map),
        [
            ("atlas@openai-curated".to_string(), LoadStatus::Replaced),
            ("atlas@openai-curated-remote".to_string(), LoadStatus::On),
            // Not on the account, so nothing takes its place.
            ("beacon@openai-curated".to_string(), LoadStatus::Skipped),
            ("harbor@team-tools".to_string(), LoadStatus::On),
            ("mine@created-by-me-remote".to_string(), LoadStatus::On),
            ("sites@openai-bundled".to_string(), LoadStatus::Replaced),
            ("sites@openai-curated-remote".to_string(), LoadStatus::On),
        ]
    );
    assert_eq!(
        listed_skills(&map),
        [
            "atlas@openai-curated-remote",
            "harbor@team-tools",
            "mine@created-by-me-remote",
            "sites@openai-curated-remote",
        ]
    );
    let card = source(&map, "skills.plugins");
    assert!(
        card.sub.contains("7 skills · 4 listed · 3 not used"),
        "{}",
        card.sub
    );
    assert_eq!(source(&map, "perm.account").sub, "3 plugins");
    assert!(source(&map, "perm.user").sub.contains("4 plugins"));
    assert!(item(&map, EntityKind::Skill, "beacon-skill")
        .why
        .contains("isn’t installed on your account"));
    assert!(map.notes.iter().any(|n| n.contains("plugin cache")));
}

#[test]
fn codex_leaves_out_chatgpt_plugins_for_other_sign_ins() {
    // An API key, by mode or by the key alone, and no sign-in at all.
    for auth in [
        Some("{\"auth_mode\": \"apikey\", \"OPENAI_API_KEY\": \"invented\"}"),
        Some("{\"OPENAI_API_KEY\": \"invented\"}"),
        None,
    ] {
        let w = plugin_world(auth, "");
        let map = w.map(Agent::Codex, &w.repo);
        assert_eq!(
            listed_skills(&map),
            ["harbor@team-tools", "sites@openai-bundled"],
            "{auth:?}"
        );
        assert!(!source_ids(&map).contains(&"perm.account".to_string()));
        assert_eq!(
            item(&map, EntityKind::Plugin, "atlas@openai-curated").status,
            LoadStatus::Skipped
        );
    }
}

#[test]
fn codex_plugin_features_change_which_plugins_load() {
    // Without the account catalog, the curated plugins in the config load again.
    let w = plugin_world(CHATGPT, "[features]\nremote_plugin = false\n");
    assert_eq!(
        listed_skills(&w.map(Agent::Codex, &w.repo)),
        [
            "atlas@openai-curated",
            "beacon@openai-curated",
            "harbor@team-tools",
            "sites@openai-bundled",
        ]
    );
    let w = plugin_world(CHATGPT, "[features]\nplugins = false\n");
    assert!(listed_skills(&w.map(Agent::Codex, &w.repo)).is_empty());
}

#[test]
fn codex_says_when_it_assumes_the_sign_in() {
    let assumed = |map: &LoadMap| map.notes.iter().any(|n| n.contains("system keychain"));
    let w = plugin_world(None, "cli_auth_credentials_store = \"keyring\"\n");
    let map = w.map(Agent::Codex, &w.repo);
    assert!(assumed(&map));
    assert!(listed_skills(&map).contains(&"atlas@openai-curated-remote".to_string()));

    let w = plugin_world(CHATGPT, "cli_auth_credentials_store = \"auto\"\n");
    assert!(!assumed(&w.map(Agent::Codex, &w.repo)));
}

#[test]
fn codex_reads_account_plugins_that_declare_nothing_and_prefers_their_apps() {
    let w = World::new();
    w.home(".codex/auth.json", CHATGPT.unwrap());
    let base = ".codex/plugins/cache/openai-curated-remote/lantern/2.0.0";
    w.home(
        &format!("{base}/plugin.json"),
        "{\"$schema\": \"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json\", \"name\": \"lantern\"}",
    );
    w.home(&format!("{base}/skills/glow/SKILL.md"), &skill("glow"));
    w.home(
        &format!("{base}/mcp.json"),
        "{\"mcpServers\": {\"lantern\": {\"url\": \"https://example.com/mcp\"}, \"wick\": {\"url\": \"https://example.com/wick\"}}}",
    );
    w.home(
        &format!("{base}/.app.json"),
        "{\"apps\": {\"lantern\": {\"id\": \"invented\"}}}",
    );
    let map = w.map(Agent::Codex, &w.repo);
    assert_eq!(
        item(&map, EntityKind::Skill, "glow").status,
        LoadStatus::Listed
    );
    // The account's app of the same name takes the server's place.
    assert_eq!(
        item(&map, EntityKind::McpServer, "lantern").status,
        LoadStatus::Replaced
    );
    assert_eq!(
        item(&map, EntityKind::McpServer, "wick").status,
        LoadStatus::On
    );
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

fn claude_world() -> World {
    let w = World::new();
    w.home(".claude/CLAUDE.md", "# Mine\n\nSee @notes.md for more.\n");
    w.home(".claude/notes.md", "# Notes\n");
    w.home(".claude/rules/style.md", "# Style\n");
    w.home(
        ".claude/rules/api.md",
        "---\npaths:\n  - \"src/api/**\"\n---\n\n# Api rules\n",
    );
    w.home(
        ".claude/settings.json",
        "{\"env\": {\"SERVICE_TOKEN\": \"claude-secret-token-value\"}, \"authToken\": \"claude-top-level-secret\", \"model\": \"opus\"}",
    );
    w.home(".claude/skills/mine/SKILL.md", &skill("mine"));
    w.home(
        ".claude/skills/manual/SKILL.md",
        "---\nname: manual\ndescription: Only by hand.\ndisable-model-invocation: true\n---\n\nBody.\n",
    );
    w.repo("CLAUDE.md", "@AGENTS.md\n");
    w.repo("AGENTS.md", "# Agents\n\n## Build\n");
    w.repo("pkg/CLAUDE.local.md", "# Local notes\n");
    w.repo("pkg/AGENTS.md", "# Package agents\n");
    w.repo("pkg/sub/CLAUDE.md", "# Below the start folder\n");
    w.repo("other/CLAUDE.md", "# Sibling\n");
    w.repo(".claude/settings.json", "{\"model\": \"sonnet\"}");
    w.repo(
        ".claude/settings.local.json",
        "{\"outputStyle\": \"plain\"}",
    );
    w.repo("pkg/.claude/settings.json", "{\"cleanupPeriodDays\": 9}");
    w.repo(".claude/skills/repo-skill/SKILL.md", &skill("repo-skill"));
    w.repo(
        ".claude/agents/helper.md",
        "---\nname: helper\ndescription: Helps.\n---\n\nYou help.\n",
    );
    w.repo(
        ".mcp.json",
        "{\"mcpServers\": {\"tracker\": {\"command\": \"tracker-server\"}}}",
    );
    w
}

#[test]
fn claude_reads_instruction_files_from_the_top_down_with_imports() {
    let w = claude_world();
    let start = w.repo.join("pkg");
    let map = w.map(Agent::Claude, &start);

    assert_eq!(map.project_root, w.repo.to_string_lossy());
    assert_eq!(map.trusted, None);

    let claude = &w.homes.claude_dir;
    for path in [
        claude.join("CLAUDE.md"),
        claude.join("notes.md"),
        w.repo.join("CLAUDE.md"),
        w.repo.join("AGENTS.md"),
        start.join("CLAUDE.local.md"),
        claude.join("rules/style.md"),
    ] {
        assert_eq!(
            doc(&map, &path).status,
            LoadStatus::Sent,
            "{}",
            path.display()
        );
    }
    // The import is shown on the file that pulls it in.
    let root = source_at(&map, &w.repo.join("CLAUDE.md"));
    assert!(matches!(
        root.detail.as_slice(),
        [LoadDetail::Outline { imports, .. }] if imports == &["AGENTS.md".to_string()]
    ));
    // The outline carries headings, never the text.
    let agents = source_at(&map, &w.repo.join("AGENTS.md"));
    assert!(matches!(
        agents.detail.as_slice(),
        [LoadDetail::Outline { headings, .. }] if headings.len() == 2
    ));

    // A rule with paths: waits for a matching file.
    assert_eq!(
        doc(&map, &claude.join("rules/api.md")).status,
        LoadStatus::OnDemand
    );
    // AGENTS.md is skipped while a CLAUDE.md exists on the path.
    assert_eq!(
        doc(&map, &start.join("AGENTS.md")).status,
        LoadStatus::Skipped
    );
    assert!(has_warning(&map, "doesn’t reach Claude Code"));
    // Below the start folder loads on demand; a sibling folder never does.
    assert_eq!(
        doc(&map, &start.join("sub/CLAUDE.md")).status,
        LoadStatus::OnDemand
    );
    assert_eq!(
        doc(&map, &w.repo.join("other/CLAUDE.md")).status,
        LoadStatus::OffPath
    );
}

#[test]
fn claude_settings_come_from_the_start_folder_and_the_repo_root() {
    let w = claude_world();
    let start = w.repo.join("pkg");
    let map = w.map(Agent::Claude, &start);

    assert_eq!(
        source_at(&map, &start.join(".claude/settings.json")).kind,
        LoadSourceKind::Sent
    );
    assert_eq!(
        source_at(&map, &w.repo.join(".claude/settings.local.json")).kind,
        LoadSourceKind::Sent
    );
    assert_eq!(
        source_at(&map, &w.repo.join(".claude/settings.json")).kind,
        LoadSourceKind::OffPath
    );
    assert!(has_warning(&map, "isn’t read from this start folder"));

    // Started at the root, the root's shared settings are read.
    let at_root = w.map(Agent::Claude, &w.repo);
    assert_eq!(
        source_at(&at_root, &w.repo.join(".claude/settings.json")).kind,
        LoadSourceKind::Sent
    );
    assert!(!has_warning(&at_root, "isn’t read from this start folder"));
}

#[test]
fn claude_lists_skills_subagents_and_project_servers() {
    let w = claude_world();
    let map = w.map(Agent::Claude, &w.repo.join("pkg"));

    assert_eq!(
        item(&map, EntityKind::Skill, "mine").status,
        LoadStatus::Listed
    );
    assert_eq!(
        item(&map, EntityKind::Skill, "manual").status,
        LoadStatus::ByName
    );
    let repo_skill = item(&map, EntityKind::Skill, "repo-skill");
    assert_eq!(repo_skill.status, LoadStatus::Listed);
    assert_eq!(repo_skill.scope, LoadScope::Repo);
    assert_eq!(
        item(&map, EntityKind::SubAgent, "helper").status,
        LoadStatus::Active
    );
    // A project server waits for approval until settings or ~/.claude.json allow it.
    assert_eq!(
        item(&map, EntityKind::McpServer, "tracker").status,
        LoadStatus::NeedsApproval
    );
    // The .mcp.json sits above the start folder, which the docs don't cover: the map says so.
    assert!(map.notes.iter().any(|note| note.contains(".mcp.json")));
    let at_root = w.map(Agent::Claude, &w.repo);
    assert!(!at_root.notes.iter().any(|note| note.contains(".mcp.json")));
}

#[test]
fn claude_shows_what_it_sends_again_after_compaction() {
    let w = claude_world();
    w.home(
        ".claude/settings.json",
        r#"{"autoCompactWindow": 400000, "hooks": {
            "SessionStart": [{"matcher": "startup|compact", "hooks": [{"type": "command", "command": "load-context"}]}],
            "PostCompact": [{"matcher": "auto", "hooks": [{"type": "command", "command": "log-it"}]}]
        }}"#,
    );
    w.repo(
        ".claude/rules/db.md",
        "---\npaths:\n  - \"db/**\"\n---\n\n# Db rules\n",
    );
    let start = w.repo.join("pkg");
    let map = w.map(Agent::Claude, &start);

    assert_eq!(
        compaction_steps(&map),
        [
            "compact.system",
            "compact.files",
            "compact.instructions",
            "compact.env",
            "compact.summary",
            "compact.plan",
            "compact.skills",
            "compact.lists",
            "compact.hooks",
            "compact.later"
        ]
    );
    assert_eq!(
        group(&map, "compact.instructions").resends,
        ["global", "project", "rules", "memory"]
    );
    assert_eq!(
        group(&map, "compact.lists").resends,
        ["skills", "agents", "mcp"]
    );
    assert_eq!(after(&map, "system"), Some(LoadAfterRule::Kept));
    assert_eq!(after(&map, "project"), Some(LoadAfterRule::Resent));
    assert_eq!(after(&map, "rules"), Some(LoadAfterRule::Resent));

    // Both rules with paths: and the CLAUDE.md below the start folder wait until they're needed.
    let later = group(&map, "compact.later");
    assert!(later.sub.starts_with("3 files"), "{}", later.sub);
    assert_eq!(later.resends.len(), 3, "{:?}", later.resends);
    assert!(later.resends.iter().any(|id| id == "project.ondemand"));
    assert_eq!(
        later.after_compaction.as_ref().map(|a| a.rule),
        Some(LoadAfterRule::OnDemand)
    );

    // Hooks that run on compaction, in firing order, from the one settings file with hooks.
    let hooks = group(&map, "compact.hooks");
    assert_eq!(hooks.sub, "PostCompact · SessionStart");
    assert_eq!(hooks.resends, ["hooks.0"]);
    assert_eq!(after(&map, "hooks"), Some(LoadAfterRule::Runs));

    let settings = source(&map, "compact.settings");
    assert_eq!(settings.scope, LoadScope::Global);
    assert_eq!(setting(settings, "autoCompactWindow"), "400000");
    assert_eq!(setting(settings, "env.DISABLE_COMPACT"), "not set");

    // A SessionStart hook only for new sessions doesn't run, and DISABLE_COMPACT shows.
    w.home(
        ".claude/settings.json",
        r#"{"env": {"DISABLE_COMPACT": "1"}, "hooks": {
            "SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "greet"}]}]
        }}"#,
    );
    let map = w.map(Agent::Claude, &start);
    assert_eq!(group(&map, "compact.hooks").sub, "None set up");
    assert_eq!(after(&map, "hooks"), None);
    assert!(group(&map, "compact.summary")
        .sub
        .contains("DISABLE_COMPACT"));
    assert_eq!(
        setting(source(&map, "compact.settings"), "env.DISABLE_COMPACT"),
        "1"
    );
}

#[test]
fn claude_falls_back_to_agents_md_when_no_claude_md_exists() {
    let w = World::new();
    w.repo("AGENTS.md", "# Only agents\n");
    let map = w.map(Agent::Claude, &w.repo);
    let row = doc(&map, &w.repo.join("AGENTS.md"));
    assert_eq!(row.status, LoadStatus::Sent);
    assert!(!has_warning(&map, "doesn’t reach Claude Code"));
}

// ---------------------------------------------------------------------------
// Both
// ---------------------------------------------------------------------------

#[test]
fn secret_looking_values_never_leave_the_backend() {
    let codex = codex_world(true);
    let json = serde_json::to_string(&codex.map(Agent::Codex, &codex.repo)).unwrap();
    assert!(!json.contains("sk-codex-secret-value"));
    assert!(!json.contains("codex-top-level-secret"));
    // The key is listed so you can see it is set; only its value is withheld.
    assert!(json.contains("api_key"));

    let claude = claude_world();
    let json = serde_json::to_string(&claude.map(Agent::Claude, &claude.repo)).unwrap();
    assert!(!json.contains("claude-secret-token-value"));
    assert!(!json.contains("claude-top-level-secret"));
    assert!(json.contains("authToken"));
    // Ordinary values are still summarized.
    assert!(json.contains("opus"));
}

#[test]
fn start_folder_must_be_an_existing_full_path() {
    let w = World::new();
    let settings = AppSettings::default();
    assert!(compute(
        &w.homes,
        &settings,
        Agent::Codex,
        Path::new("relative/dir"),
        &[]
    )
    .is_err());
    let missing = w.repo.join("nope");
    assert!(compute(&w.homes, &settings, Agent::Claude, &missing, &[]).is_err());
}
