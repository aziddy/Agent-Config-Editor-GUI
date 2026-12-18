//! Load map: which files each agent would use when started in a folder.
//!
//! Every test builds a small home folder and project in a temp dir, so nothing depends on the
//! machine's real `~/.codex` or `~/.claude`.

use agent_config_editor_lib::fsutil::Homes;
use agent_config_editor_lib::loadmap::compute;
use agent_config_editor_lib::model::{
    Agent, AppSettings, EntityKind, LoadDetail, LoadItem, LoadMap, LoadScope, LoadSource,
    LoadSourceKind, LoadStatus,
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
        fs::create_dir_all(repo.join(".git")).unwrap();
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
