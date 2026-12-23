//! Load map: which instruction files, config layers, skills, MCP servers, subagents and hooks an
//! agent would use when it starts in one folder, and why.
//!
//! This simulates each agent's documented lookup rules from files on disk. It never starts the
//! agent and never writes. Two things are deliberately left out because they cannot be read from
//! disk: the size of the agent's built-in instructions, and anything decided at run time (for
//! example which path-scoped rule a session ends up loading).
//!
//! - [`codex`] follows codex-cli 0.178: config layers and trust, `developer_instructions`,
//!   the AGENTS.md chain and its byte budget, skills, MCP servers, subagent roles and hooks.
//! - [`claude`] follows Claude Code 2.1: the CLAUDE.md chain with imports, rules, auto memory,
//!   settings layers, skills, subagents, MCP servers, plugins and hooks.

mod claude;
mod codex;

use crate::error::{AppError, AppResult};
use crate::fsutil::{self, Homes};
use crate::memories;
use crate::model::{
    Agent, AppSettings, EntityKind, HookEvent, LoadAfter, LoadAfterRule, LoadBand, LoadCombine,
    LoadCombineNote, LoadDetail, LoadGroup, LoadHeading, LoadItem, LoadKey, LoadMap, LoadScope,
    LoadSetting, LoadSource, LoadSourceKind, LoadStartDir, LoadStatus, LoadWarning, Skill,
};
use serde_json::{Map, Value};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};

const MAX_INDEX_ENTRIES: usize = 60_000;
const MAX_INDEX_DEPTH: usize = 12;
const MAX_START_DIRS: usize = 400;
const MAX_HEADINGS: usize = 40;
const MAX_TEXT_CHARS: usize = 20_000;
const MAX_VALUE_CHARS: usize = 80;

/// Build the load map for `agent` started in `start_dir`.
pub fn compute(
    homes: &Homes,
    settings: &AppSettings,
    agent: Agent,
    start_dir: &Path,
    bundled_claude_skills: &[Skill],
) -> AppResult<LoadMap> {
    if !start_dir.is_absolute() {
        return Err(AppError::invalid("The start folder must be a full path."));
    }
    if !start_dir.is_dir() {
        return Err(AppError::not_found(
            "The start folder does not exist.",
            start_dir,
        ));
    }
    let start = normalize(start_dir);
    let draft = match agent {
        Agent::Codex => codex::build(homes, settings, &start),
        Agent::Claude => claude::build(homes, settings, &start, bundled_claude_skills),
    };
    Ok(draft.finish(agent, &start))
}

/// Drop `.` components and trailing separators without touching the filesystem.
fn normalize(path: &Path) -> PathBuf {
    path.components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect()
}

// ---------------------------------------------------------------------------
// Draft: the map while it is being built
// ---------------------------------------------------------------------------

pub(crate) struct Draft {
    pub root: PathBuf,
    pub name: String,
    pub index: ProjectIndex,
    pub trusted: Option<bool>,
    pub bands: Vec<LoadBand>,
    pub items: Vec<LoadItem>,
    pub warnings: Vec<LoadWarning>,
    pub notes: Vec<String>,
    pub summary: String,
    pub default_source: Option<String>,
    ids: HashSet<String>,
}

impl Draft {
    pub fn new(root: PathBuf, index: ProjectIndex) -> Self {
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| fsutil::display(&root));
        Draft {
            root,
            name,
            index,
            trusted: None,
            bands: Vec::new(),
            items: Vec::new(),
            warnings: Vec::new(),
            notes: Vec::new(),
            summary: String::new(),
            default_source: None,
            ids: HashSet::new(),
        }
    }

    /// Add an item, keeping ids unique so the list can key on them.
    pub fn item(&mut self, mut item: LoadItem) {
        if !self.ids.insert(item.id.clone()) {
            let mut n = 2;
            while !self.ids.insert(format!("{}#{n}", item.id)) {
                n += 1;
            }
            item.id = format!("{}#{n}", item.id);
        }
        self.items.push(item);
    }

    pub fn warn(&mut self, title: impl Into<String>, body: impl Into<String>) {
        self.warnings.push(LoadWarning {
            title: title.into(),
            body: body.into(),
        });
    }

    fn finish(self, agent: Agent, start: &Path) -> LoadMap {
        let (start_dirs, start_dirs_truncated) = start_dirs(agent, &self, start);
        let default_source = self.default_source.clone().or_else(|| {
            self.bands
                .iter()
                .flat_map(|b| &b.groups)
                .flat_map(|g| &g.sources)
                .find(|s| s.kind == LoadSourceKind::Sent && s.scope != LoadScope::BuiltIn)
                .map(|s| s.id.clone())
        });
        LoadMap {
            agent,
            start_dir: fsutil::display(start),
            project_root: fsutil::display(&self.root),
            project_name: self.name,
            trusted: self.trusted,
            bands: self.bands,
            items: self.items,
            warnings: self.warnings,
            summary: self.summary,
            notes: self.notes,
            start_dirs,
            start_dirs_truncated,
            default_source,
        }
    }
}

// ---------------------------------------------------------------------------
// Small constructors
// ---------------------------------------------------------------------------

pub(crate) fn source(
    id: impl Into<String>,
    title: impl Into<String>,
    sub: impl Into<String>,
    scope: LoadScope,
    kind: LoadSourceKind,
    why: impl Into<String>,
) -> LoadSource {
    LoadSource {
        id: id.into(),
        title: title.into(),
        sub: sub.into(),
        scope,
        kind,
        why: why.into(),
        setting: None,
        combine: None,
        path: None,
        detail: Vec::new(),
    }
}

impl LoadSource {
    pub(crate) fn setting(mut self, setting: LoadSetting) -> Self {
        self.setting = Some(setting);
        self
    }

    pub(crate) fn combine(mut self, rule: LoadCombine, text: impl Into<String>) -> Self {
        self.combine = Some(LoadCombineNote {
            rule,
            text: text.into(),
        });
        self
    }

    pub(crate) fn at(mut self, path: &Path) -> Self {
        self.path = Some(fsutil::display(path));
        self
    }

    pub(crate) fn with(mut self, detail: LoadDetail) -> Self {
        self.detail.push(detail);
        self
    }
}

pub(crate) fn group(
    id: impl Into<String>,
    title: impl Into<String>,
    sub: impl Into<String>,
    why: impl Into<String>,
    sources: Vec<LoadSource>,
) -> LoadGroup {
    LoadGroup {
        id: id.into(),
        title: title.into(),
        sub: sub.into(),
        why: why.into(),
        extra: None,
        budget: None,
        sources,
        after_compaction: None,
        resends: Vec::new(),
        from_session: false,
    }
}

impl LoadGroup {
    /// What happens to the group when the agent compacts.
    pub(crate) fn after(mut self, rule: LoadAfterRule, text: impl Into<String>) -> Self {
        self.after_compaction = Some(LoadAfter {
            rule,
            text: text.into(),
        });
        self
    }

    /// An after-compaction step that sends these groups or cards again. Ids the map doesn't
    /// have are left out, so a step can name an optional group.
    pub(crate) fn resending<S: AsRef<str>>(mut self, ids: &[S], bands: &[LoadBand]) -> Self {
        self.resends = ids
            .iter()
            .map(AsRef::as_ref)
            .filter(|id| {
                bands
                    .iter()
                    .flat_map(|b| &b.groups)
                    .any(|g| g.id == *id || g.sources.iter().any(|s| s.id == *id))
            })
            .map(str::to_string)
            .collect();
        self
    }

    /// An after-compaction step whose content the session decides.
    pub(crate) fn session_only(mut self) -> Self {
        self.from_session = true;
        self
    }
}

/// Hooks configured for this start that run when the agent compacts.
#[derive(Debug, Default)]
pub(crate) struct CompactionHooks {
    /// Events in firing order.
    pub events: Vec<&'static str>,
    /// Ids of the hook cards that hold them.
    pub sources: Vec<String>,
}

/// SessionStart fires again after compaction only when its matcher allows `compact`. `hooks`
/// holds the parsed hooks the map knows matchers for; a SessionStart row without a parsed hook
/// behind it counts, because its matcher can't be checked.
pub(crate) fn compaction_hooks(items: &[LoadItem], hooks: &[HookEvent]) -> CompactionHooks {
    let runs = |item: &LoadItem, event: &str| {
        item.kind == EntityKind::Hook
            && item.name == event
            && matches!(item.status, LoadStatus::On | LoadStatus::Active)
            && (event != "SessionStart"
                || item
                    .entity_id
                    .as_ref()
                    .and_then(|id| hooks.iter().find(|h| h.id == *id))
                    .is_none_or(|h| {
                        h.entries
                            .iter()
                            .any(|e| matcher_allows(e.matcher.as_deref(), "compact"))
                    }))
    };
    let mut out = CompactionHooks::default();
    for event in ["PreCompact", "PostCompact", "SessionStart"] {
        for item in items.iter().filter(|item| runs(item, event)) {
            if !out.events.contains(&event) {
                out.events.push(event);
            }
            if let Some(source) = &item.source_id {
                if !out.sources.contains(source) {
                    out.sources.push(source.clone());
                }
            }
        }
    }
    out
}

/// Whether a hook matcher such as `startup|compact` lets `value` through. No matcher, an empty
/// one and `*` match everything; anything else is read as names joined by `|`.
pub(crate) fn matcher_allows(matcher: Option<&str>, value: &str) -> bool {
    match matcher.map(str::trim) {
        None | Some("" | "*" | ".*") => true,
        Some(names) => names.split('|').any(|name| name.trim() == value),
    }
}

/// The text of a hooks group after compaction, or `None` when no hook runs then.
pub(crate) fn compaction_hooks_after(agent: &str, events: &[&str]) -> Option<LoadAfter> {
    if events.is_empty() {
        return None;
    }
    Some(LoadAfter {
        rule: LoadAfterRule::Runs,
        text: format!(
            "{agent} runs {} when it compacts. PreCompact hooks run before and can stop it, PostCompact hooks run after, and SessionStart hooks whose matcher allows compact run before the next request.",
            name_list(&events.iter().map(|e| e.to_string()).collect::<Vec<_>>(), 3)
        ),
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn item(
    id: impl Into<String>,
    kind: EntityKind,
    name: impl Into<String>,
    description: Option<String>,
    scope: LoadScope,
    status: LoadStatus,
    why: impl Into<String>,
    source_id: &str,
) -> LoadItem {
    LoadItem {
        id: id.into(),
        kind,
        name: name.into(),
        description: description.filter(|d| !d.trim().is_empty()),
        scope,
        status,
        why: why.into(),
        path: None,
        source_id: Some(source_id.to_string()),
        entity_id: None,
        detail: Vec::new(),
    }
}

impl LoadItem {
    pub(crate) fn at(mut self, path: &Path) -> Self {
        self.path = Some(fsutil::display(path));
        self
    }

    pub(crate) fn at_str(mut self, path: &str) -> Self {
        if !path.is_empty() {
            self.path = Some(path.to_string());
        }
        self
    }

    pub(crate) fn entity(mut self, id: &str) -> Self {
        self.entity_id = Some(id.to_string());
        self
    }

    pub(crate) fn with(mut self, detail: LoadDetail) -> Self {
        self.detail.push(detail);
        self
    }
}

/// Statuses that mean the item takes effect in this session.
pub(crate) fn is_live(status: LoadStatus) -> bool {
    matches!(
        status,
        LoadStatus::Listed
            | LoadStatus::On
            | LoadStatus::Active
            | LoadStatus::Sent
            | LoadStatus::ByName
            | LoadStatus::OnDemand
    )
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/// `12345` → `12,345`.
pub(crate) fn num(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// `1 skill`, `3 skills`.
pub(crate) fn count(n: usize, singular: &str) -> String {
    if n == 1 {
        format!("1 {singular}")
    } else {
        format!("{} {singular}s", num(n as u64))
    }
}

/// `a`, `a and b`, `a, b and c`, capped at `max` names.
pub(crate) fn name_list(names: &[String], max: usize) -> String {
    let shown: Vec<&str> = names.iter().take(max).map(String::as_str).collect();
    let rest = names.len().saturating_sub(shown.len());
    match (shown.len(), rest) {
        (0, _) => String::new(),
        (1, 0) => shown[0].to_string(),
        (_, 0) => format!(
            "{} and {}",
            shown[..shown.len() - 1].join(", "),
            shown[shown.len() - 1]
        ),
        _ => format!("{} and {rest} more", shown.join(", ")),
    }
}

/// Same heuristic as `src/lib/mask.ts`: values of these keys are never sent to the webview.
pub(crate) fn secretish(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    let allowed = [
        "allowedtools",
        "allowed-tools",
        "allowed_tools",
        "hotkey",
        "keymap",
        "keybind",
    ];
    if allowed.iter().any(|p| k.starts_with(p)) {
        return false;
    }
    [
        "token",
        "secret",
        "key",
        "password",
        "passwd",
        "auth",
        "credential",
        "bearer",
    ]
    .iter()
    .any(|p| k.contains(p))
}

/// One line describing a config value without leaking secrets or long text.
pub(crate) fn value_summary(key: &str, value: &Value) -> String {
    match value {
        Value::Object(m) => count(m.len(), "key"),
        Value::Array(a) => count(a.len(), "item"),
        _ if secretish(key) => "hidden".to_string(),
        Value::String(s) => {
            let flat: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if flat.chars().count() > MAX_VALUE_CHARS {
                let head: String = flat.chars().take(MAX_VALUE_CHARS).collect();
                format!("{head}… ({} characters)", num(s.chars().count() as u64))
            } else {
                flat
            }
        }
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

/// The top-level keys a config file sets, as a `Keys` detail.
pub(crate) fn keys_detail(label: impl Into<String>, map: &Map<String, Value>) -> LoadDetail {
    LoadDetail::Keys {
        label: label.into(),
        keys: map
            .iter()
            .map(|(key, value)| LoadKey {
                key: key.clone(),
                value: value_summary(key, value),
            })
            .collect(),
    }
}

/// The value of config key `key`, shortened past `MAX_TEXT_CHARS`.
pub(crate) fn text_detail(label: impl Into<String>, key: &str, text: &str) -> LoadDetail {
    let truncated = text.chars().count() > MAX_TEXT_CHARS;
    LoadDetail::Text {
        label: label.into(),
        key: Some(key.to_string()),
        text: if truncated {
            text.chars().take(MAX_TEXT_CHARS).collect()
        } else {
            text.to_string()
        },
        truncated,
    }
}

/// Size, line count and Markdown headings of an instruction file. The body is not included.
pub(crate) fn outline(
    label: impl Into<String>,
    path: &Path,
    text: &str,
    imports: Vec<String>,
) -> LoadDetail {
    let mut headings = Vec::new();
    let mut more = 0u64;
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
        let level = trimmed.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&level) && trimmed[level..].starts_with(' ') {
            let title = trimmed[level..].trim().trim_end_matches('#').trim();
            if title.is_empty() {
                continue;
            }
            if headings.len() < MAX_HEADINGS {
                headings.push(LoadHeading {
                    level: level as u8,
                    text: title.to_string(),
                });
            } else {
                more += 1;
            }
        }
    }
    LoadDetail::Outline {
        label: label.into(),
        path: fsutil::display(path),
        bytes: text.len() as u64,
        lines: text.lines().count() as u64,
        headings,
        more_headings: more,
        imports,
    }
}

/// Read a file as text; unreadable or non-UTF-8 files read as `None`.
pub(crate) fn read(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// The folders from `root` down to `start`, both included. `start` alone when it is not below `root`.
pub(crate) fn chain(root: &Path, start: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in start.ancestors() {
        dirs.push(dir.to_path_buf());
        if dir == root {
            dirs.reverse();
            return dirs;
        }
    }
    vec![start.to_path_buf()]
}

/// Same path textually, or the same file or folder after resolving links.
pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/// Short display names for paths: `~/.codex/config.toml`, `repo/apps/AGENTS.md`.
pub(crate) struct Labels {
    home: PathBuf,
    config_dirs: Vec<PathBuf>,
    root: PathBuf,
    name: String,
}

impl Labels {
    pub fn new(homes: &Homes, root: &Path, name: &str) -> Self {
        Labels {
            home: homes.home.clone(),
            config_dirs: vec![
                homes.codex_home.clone(),
                homes.claude_dir.clone(),
                homes.agents_dir.clone(),
                homes.claude_state.clone(),
            ],
            root: root.to_path_buf(),
            name: name.to_string(),
        }
    }

    pub fn file(&self, path: &Path) -> String {
        if self.config_dirs.iter().any(|d| path.starts_with(d)) {
            return self.home_relative(path);
        }
        if let Ok(rel) = path.strip_prefix(&self.root) {
            let rel = fsutil::display(rel);
            return if rel.is_empty() {
                self.name.clone()
            } else {
                format!("{}/{rel}", self.name)
            };
        }
        // Above the project root: the folder name is what tells these apart.
        if self.root.starts_with(path.parent().unwrap_or(path)) {
            let parent = path
                .parent()
                .and_then(Path::file_name)
                .map(|n| n.to_string_lossy().into_owned());
            let file = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if let Some(parent) = parent {
                return format!("{parent}/{file}");
            }
        }
        self.home_relative(path)
    }

    pub fn dir(&self, path: &Path) -> String {
        format!("{}/", self.file(path).trim_end_matches('/'))
    }

    fn home_relative(&self, path: &Path) -> String {
        match path.strip_prefix(&self.home) {
            Ok(rel) if rel.as_os_str().is_empty() => "~".to_string(),
            Ok(rel) => format!("~/{}", fsutil::display(rel)),
            Err(_) => fsutil::display(path),
        }
    }
}

// ---------------------------------------------------------------------------
// Project index: one bounded walk of the project
// ---------------------------------------------------------------------------

/// What one project folder holds that changes a load map.
#[derive(Debug, Default, Clone)]
pub(crate) struct DirFacts {
    pub dir: PathBuf,
    pub agents_md: bool,
    pub agents_override: bool,
    pub claude_md: bool,
    pub claude_local: bool,
    pub dot_claude_md: bool,
    pub agents_skills: bool,
    pub codex_config: bool,
    pub codex_agents_md: bool,
    pub claude_skills: bool,
    pub claude_rules: bool,
    pub claude_settings: bool,
    pub mcp_json: bool,
}

impl DirFacts {
    fn any(&self) -> bool {
        self.agents_md
            || self.agents_override
            || self.claude_md
            || self.claude_local
            || self.dot_claude_md
            || self.agents_skills
            || self.codex_config
            || self.codex_agents_md
            || self.claude_skills
            || self.claude_rules
            || self.claude_settings
            || self.mcp_json
    }

    fn matters_to(&self, agent: Agent) -> bool {
        match agent {
            Agent::Codex => {
                self.agents_md || self.agents_override || self.agents_skills || self.codex_config
            }
            Agent::Claude => {
                self.claude_md
                    || self.claude_local
                    || self.dot_claude_md
                    || self.claude_skills
                    || self.claude_rules
                    || self.claude_settings
                    || self.mcp_json
                    || self.agents_md
            }
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct ProjectIndex {
    /// Folders that hold something, sorted by path.
    pub dirs: Vec<DirFacts>,
    pub truncated: bool,
}

/// Walk `root` breadth first, skipping dependency, build and hidden folders. Links to folders are
/// not followed, so a link cycle cannot loop.
pub(crate) fn index_project(root: &Path) -> ProjectIndex {
    let mut index = ProjectIndex::default();
    let mut seen = 0usize;
    let mut pending: VecDeque<(PathBuf, usize)> = VecDeque::from([(root.to_path_buf(), 0)]);
    'walk: while let Some((dir, depth)) = pending.pop_front() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut facts = DirFacts {
            dir: dir.clone(),
            ..Default::default()
        };
        let mut children = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            seen += 1;
            if seen > MAX_INDEX_ENTRIES {
                index.truncated = true;
                if facts.any() {
                    index.dirs.push(facts);
                }
                break 'walk;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let path = entry.path();
            match name.as_ref() {
                "AGENTS.md" => facts.agents_md = path.is_file(),
                "AGENTS.override.md" => facts.agents_override = path.is_file(),
                "CLAUDE.md" => facts.claude_md = path.is_file(),
                "CLAUDE.local.md" => facts.claude_local = path.is_file(),
                ".mcp.json" => facts.mcp_json = path.is_file(),
                ".agents" => facts.agents_skills = path.join("skills").is_dir(),
                ".codex" => {
                    facts.codex_config = path.join("config.toml").is_file();
                    facts.codex_agents_md = path.join("AGENTS.md").is_file();
                }
                ".claude" => {
                    facts.dot_claude_md = path.join("CLAUDE.md").is_file();
                    facts.claude_skills = path.join("skills").is_dir();
                    facts.claude_rules = path.join("rules").is_dir();
                    facts.claude_settings = path.join("settings.json").is_file()
                        || path.join("settings.local.json").is_file();
                }
                _ => {
                    let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
                    if is_dir
                        && depth < MAX_INDEX_DEPTH
                        && !name.starts_with('.')
                        && !memories::pruned(&name)
                    {
                        children.push(path);
                    }
                }
            }
        }
        if facts.any() {
            index.dirs.push(facts);
        }
        children.sort();
        pending.extend(children.into_iter().map(|c| (c, depth + 1)));
    }
    index.dirs.sort_by(|a, b| a.dir.cmp(&b.dir));
    index
}

/// Folders worth offering in the start-folder picker: the project root, the current start folder
/// and every folder whose files change the result for this agent.
fn start_dirs(agent: Agent, draft: &Draft, start: &Path) -> (Vec<LoadStartDir>, bool) {
    let root = &draft.root;
    let mut paths: Vec<PathBuf> = vec![root.clone()];
    for facts in &draft.index.dirs {
        if facts.matters_to(agent) {
            paths.push(facts.dir.clone());
        }
        // Codex reads `<dir>/.codex/AGENTS.md` only when it starts inside `.codex/`.
        if agent == Agent::Codex && facts.codex_agents_md {
            paths.push(facts.dir.join(".codex"));
        }
    }
    paths.push(start.to_path_buf());
    paths.sort();
    paths.dedup();
    let mut truncated = draft.index.truncated;
    if paths.len() > MAX_START_DIRS {
        truncated = true;
        paths.truncate(MAX_START_DIRS);
        if !paths.iter().any(|p| p == start) {
            paths.push(start.to_path_buf());
        }
    }
    let dirs = paths
        .into_iter()
        .map(|path| {
            let label = match path.strip_prefix(root) {
                Ok(rel) if rel.as_os_str().is_empty() => format!("{}/ (project root)", draft.name),
                Ok(rel) => format!("{}/", fsutil::display(rel)),
                Err(_) => fsutil::display(&path),
            };
            LoadStartDir {
                path: fsutil::display(&path),
                label,
            }
        })
        .collect();
    (dirs, truncated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hook_matchers_let_compact_through_only_when_they_name_it() {
        for matcher in [
            None,
            Some(""),
            Some("*"),
            Some("compact"),
            Some("startup|compact"),
        ] {
            assert!(matcher_allows(matcher, "compact"), "{matcher:?}");
        }
        for matcher in [Some("startup"), Some("resume|clear"), Some("compacted")] {
            assert!(!matcher_allows(matcher, "compact"), "{matcher:?}");
        }
    }

    #[test]
    fn numbers_and_lists_read_naturally() {
        assert_eq!(num(0), "0");
        assert_eq!(num(999), "999");
        assert_eq!(num(32768), "32,768");
        assert_eq!(num(1234567), "1,234,567");
        assert_eq!(count(1, "skill"), "1 skill");
        assert_eq!(count(1200, "skill"), "1,200 skills");
        let names: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
        assert_eq!(name_list(&names[..1], 3), "a");
        assert_eq!(name_list(&names[..2], 3), "a and b");
        assert_eq!(name_list(&names[..3], 3), "a, b and c");
        assert_eq!(name_list(&names, 3), "a, b, c and 1 more");
    }

    #[test]
    fn secret_looking_values_are_never_summarized() {
        assert_eq!(value_summary("api_key", &json!("sk-live-123")), "hidden");
        assert_eq!(value_summary("GITHUB_TOKEN", &json!("abc")), "hidden");
        assert_eq!(value_summary("model", &json!("gpt-5")), "gpt-5");
        assert_eq!(value_summary("allowedTools", &json!(["a", "b"])), "2 items");
        assert_eq!(value_summary("env", &json!({ "A": "1" })), "1 key");
        let long = "x".repeat(200);
        assert!(value_summary("notes", &json!(long)).ends_with("(200 characters)"));
    }

    #[test]
    fn outline_keeps_headings_and_skips_code_fences() {
        let text = "# Title\n\nintro\n\n```sh\n# not a heading\n```\n\n## Section ##\n#nospace\n";
        let LoadDetail::Outline {
            bytes,
            lines,
            headings,
            ..
        } = outline("x", Path::new("/x.md"), text, Vec::new())
        else {
            panic!("expected an outline");
        };
        assert_eq!(bytes, text.len() as u64);
        assert_eq!(lines, 10);
        assert_eq!(
            headings
                .iter()
                .map(|h| (h.level, h.text.as_str()))
                .collect::<Vec<_>>(),
            vec![(1, "Title"), (2, "Section")]
        );
    }

    #[test]
    fn chain_runs_root_first() {
        let root = Path::new("/r");
        assert_eq!(
            chain(root, Path::new("/r/a/b")),
            vec![
                PathBuf::from("/r"),
                PathBuf::from("/r/a"),
                PathBuf::from("/r/a/b")
            ]
        );
        assert_eq!(chain(root, root), vec![PathBuf::from("/r")]);
        assert_eq!(
            chain(root, Path::new("/other")),
            vec![PathBuf::from("/other")]
        );
        assert_eq!(normalize(Path::new("/r/./a/")), PathBuf::from("/r/a"));
    }
}
