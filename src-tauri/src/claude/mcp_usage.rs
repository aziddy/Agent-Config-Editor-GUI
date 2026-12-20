//! Read-only MCP usage from Claude Code transcripts.
//!
//! | File | Session |
//! | --- | --- |
//! | `~/.claude/projects/<project>/<session>.jsonl` | the file name |
//! | `~/.claude/projects/<project>/<session>/subagents/*.jsonl` | the parent folder's name |
//!
//! Assistant records carry `tool_use` blocks named `mcp__<server>__<tool>`; the `tool_result` that
//! answers one, in a later user record, has `is_error: true` when the call failed. Server names
//! are normalized by Claude Code: plugin servers appear as `plugin_<plugin>_<server>` and
//! claude.ai connectors as `claude_ai_<name>`. Claude Code does not record whether a tool declared
//! itself read-only, so writes are unknown.
//!
//! Only record types, ids, names, flags, timestamps, the working directory and session titles are
//! decoded; tool inputs and results are skipped unparsed and lines without a match are never
//! decoded at all. Transcripts are append-only, so each file is read once and afterwards only from
//! where the last read stopped. Resumed and forked sessions copy earlier records into a new file,
//! so a call id is counted once, for the session that started first.

use crate::error::{AppError, AppResult};
use crate::fsutil::Homes;
use crate::mcp_usage::{Call, Tally};
use crate::model::{Agent, McpUsageSource};
use memchr::memmem;
use serde::de::{Deserializer, IgnoredAny, SeqAccess, Visitor};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

/// Lines read at the start of a file to find its first timestamp and working directory.
const HEADER_LINES: usize = 50;

/// Byte patterns that pick out the few lines worth decoding.
struct Finders {
    tool_use: memmem::Finder<'static>,
    title: memmem::Finder<'static>,
    tool_result: memmem::Finder<'static>,
}

fn finders() -> &'static Finders {
    static FINDERS: OnceLock<Finders> = OnceLock::new();
    FINDERS.get_or_init(|| Finders {
        tool_use: memmem::Finder::new(b"\"name\":\"mcp__"),
        title: memmem::Finder::new(b"-title\""),
        tool_result: memmem::Finder::new(b"\"tool_result\""),
    })
}

#[derive(Default)]
struct FileState {
    len: u64,
    modified: Option<SystemTime>,
    /// Bytes consumed, always at a line boundary.
    offset: u64,
    lines: usize,
    /// Tool-use id and call, in transcript order.
    calls: Vec<(String, Call)>,
    ids: HashMap<String, usize>,
    /// Calls still waiting for their result.
    pending: HashSet<String>,
    started: Option<i64>,
    cwd: Option<String>,
    ai_title: Option<String>,
    custom_title: Option<String>,
}

/// Per Claude config dir, then per transcript file.
type Cache = HashMap<PathBuf, HashMap<PathBuf, FileState>>;
static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type", default)]
    kind: Text,
    #[serde(default)]
    timestamp: Text,
    #[serde(default)]
    cwd: Text,
    #[serde(rename = "aiTitle", default)]
    ai_title: Text,
    #[serde(rename = "customTitle", default)]
    custom_title: Text,
    #[serde(default)]
    message: Option<Message>,
}

/// A string field that tolerates other JSON types (kept as `None`) rather than failing the line.
#[derive(Default)]
struct Text(Option<String>);

impl<'de> Deserialize<'de> for Text {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match serde_json::Value::deserialize(deserializer)? {
            serde_json::Value::String(text) => Text(Some(text)),
            _ => Text(None),
        })
    }
}

#[derive(Deserialize)]
struct Message {
    #[serde(default)]
    content: Blocks,
}

#[derive(Deserialize)]
struct Block {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    tool_use_id: Option<String>,
    #[serde(default)]
    is_error: Option<bool>,
}

/// `message.content`: plain text (no tool blocks) or a list of blocks.
#[derive(Default)]
struct Blocks(Vec<Block>);

impl<'de> Deserialize<'de> for Blocks {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct BlocksVisitor;
        impl<'de> Visitor<'de> for BlocksVisitor {
            type Value = Blocks;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("message content")
            }
            fn visit_str<E>(self, _: &str) -> Result<Blocks, E> {
                Ok(Blocks::default())
            }
            fn visit_unit<E>(self) -> Result<Blocks, E> {
                Ok(Blocks::default())
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Blocks, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Blocks::default())
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Blocks, A::Error> {
                let mut blocks = Vec::new();
                while let Some(block) = seq.next_element::<BlockOrOther>()? {
                    if let BlockOrOther::Block(block) = block {
                        blocks.push(block);
                    }
                }
                Ok(Blocks(blocks))
            }
        }
        deserializer.deserialize_any(BlocksVisitor)
    }
}

/// A content entry that is not an object is skipped rather than failing the record.
enum BlockOrOther {
    Block(Block),
    Other,
}

impl<'de> Deserialize<'de> for BlockOrOther {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EntryVisitor;
        impl<'de> Visitor<'de> for EntryVisitor {
            type Value = BlockOrOther;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a content block")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                map: A,
            ) -> Result<Self::Value, A::Error> {
                Block::deserialize(serde::de::value::MapAccessDeserializer::new(map))
                    .map(BlockOrOther::Block)
            }
            fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(BlockOrOther::Other)
            }
            fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
            fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
            fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
            fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(BlockOrOther::Other)
            }
        }
        deserializer.deserialize_any(EntryVisitor)
    }
}

fn millis(timestamp: Option<&str>) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(timestamp?)
        .ok()
        .map(|time| time.timestamp_millis())
}

/// Splits `mcp__<server>__<tool>`; Claude Code's own split takes the first `__` after the prefix.
fn split_tool_name(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix("mcp__")?;
    let (server, tool) = rest.split_once("__")?;
    (!server.is_empty() && !tool.is_empty()).then_some((server, tool))
}

fn call_for(server: &str, tool: &str, at: i64) -> Call {
    Call {
        server: server.to_string(),
        // claude.ai connectors: `claude_ai_Google_Drive` is the "Google Drive" connector.
        app: server
            .strip_prefix("claude_ai_")
            .filter(|name| !name.is_empty())
            .map(|name| name.replace('_', " ")),
        plugin: None,
        tool: tool.to_string(),
        failed: false,
        write: false,
        at,
    }
}

impl FileState {
    fn read_line(&mut self, line: &[u8]) {
        self.lines += 1;
        let header = self.lines <= HEADER_LINES && (self.started.is_none() || self.cwd.is_none());
        let find = finders();
        let tool_use = find.tool_use.find(line).is_some();
        let title = find.title.find(line).is_some();
        let result = !self.pending.is_empty()
            && find.tool_result.find(line).is_some()
            && self
                .pending
                .iter()
                .any(|id| memmem::find(line, id.as_bytes()).is_some());
        if !(header || tool_use || title || result) {
            return;
        }
        let Ok(record) = serde_json::from_slice::<Record>(line) else {
            return;
        };
        let at = millis(record.timestamp.0.as_deref());
        if self.started.is_none() {
            self.started = at;
        }
        if self.cwd.is_none() {
            self.cwd = record.cwd.0.filter(|cwd| !cwd.is_empty());
        }
        match record.kind.0.as_deref().unwrap_or_default() {
            "ai-title" => {
                if let Some(title) = record.ai_title.0.filter(|t| !t.trim().is_empty()) {
                    self.ai_title = Some(title);
                }
            }
            "custom-title" => {
                if let Some(title) = record.custom_title.0.filter(|t| !t.trim().is_empty()) {
                    self.custom_title = Some(title);
                }
            }
            "assistant" => {
                let Some(message) = record.message else {
                    return;
                };
                for block in message.content.0 {
                    if block.kind != "tool_use" {
                        continue;
                    }
                    let (Some(id), Some(name)) = (block.id, block.name) else {
                        continue;
                    };
                    let Some((server, tool)) = split_tool_name(&name) else {
                        continue;
                    };
                    if self.ids.contains_key(&id) {
                        continue;
                    }
                    let call = call_for(server, tool, at.or(self.started).unwrap_or(0));
                    self.ids.insert(id.clone(), self.calls.len());
                    self.pending.insert(id.clone());
                    self.calls.push((id, call));
                }
            }
            "user" => {
                let Some(message) = record.message else {
                    return;
                };
                for block in message.content.0 {
                    if block.kind != "tool_result" {
                        continue;
                    }
                    let Some(id) = block.tool_use_id else {
                        continue;
                    };
                    if !self.pending.remove(&id) {
                        continue;
                    }
                    if block.is_error == Some(true) {
                        if let Some(&index) = self.ids.get(&id) {
                            self.calls[index].1.failed = true;
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// Reads what was appended since the last read; starts over if the file shrank.
    fn refresh(
        &mut self,
        path: &Path,
        len: u64,
        modified: Option<SystemTime>,
    ) -> std::io::Result<()> {
        if len == self.len && modified == self.modified {
            return Ok(());
        }
        if len < self.offset {
            *self = FileState::default();
        }
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::with_capacity(1 << 20, file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = reader.read_until(b'\n', &mut line)?;
            // A last line without its newline may still be being written; read it next time.
            if read == 0 || line.last() != Some(&b'\n') {
                break;
            }
            self.offset += read as u64;
            self.read_line(&line);
        }
        self.len = len;
        self.modified = modified;
        Ok(())
    }

    fn title(&self) -> Option<&str> {
        self.custom_title.as_deref().or(self.ai_title.as_deref())
    }
}

struct Transcript {
    path: PathBuf,
    session: String,
    main: bool,
}

fn jsonl(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "jsonl")
}

fn transcripts(projects: &Path) -> Vec<Transcript> {
    let mut found = Vec::new();
    let Ok(dirs) = fs::read_dir(projects) else {
        return found;
    };
    for project in dirs
        .flatten()
        .map(|entry| entry.path())
        .filter(|p| p.is_dir())
    {
        let Ok(entries) = fs::read_dir(&project) else {
            continue;
        };
        for path in entries.flatten().map(|entry| entry.path()) {
            let Some(name) = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            if path.is_file() && jsonl(&path) {
                let session = name.trim_end_matches(".jsonl").to_string();
                found.push(Transcript {
                    path,
                    session,
                    main: true,
                });
            } else if path.is_dir() {
                let Ok(subagents) = fs::read_dir(path.join("subagents")) else {
                    continue;
                };
                for sub in subagents.flatten().map(|entry| entry.path()) {
                    if sub.is_file() && jsonl(&sub) {
                        found.push(Transcript {
                            path: sub,
                            session: name.clone(),
                            main: false,
                        });
                    }
                }
            }
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    found
}

fn system_millis(time: SystemTime) -> i64 {
    chrono::DateTime::<chrono::Utc>::from(time).timestamp_millis()
}

#[derive(Default)]
struct Session {
    started: Option<i64>,
    /// Some transcript of the session was written inside the window.
    active: bool,
    failed: bool,
    files: Vec<PathBuf>,
    main: Option<PathBuf>,
}

/// Feeds calls from Claude Code transcripts written since `since` into `tally`.
pub(crate) fn collect(
    homes: &Homes,
    since: i64,
    tally: &mut Tally,
    warnings: &mut Vec<String>,
) -> AppResult<McpUsageSource> {
    let mut source = McpUsageSource {
        agent: Agent::Claude,
        available: false,
        sessions: 0,
        read_sessions: 0,
        oldest: None,
    };
    let projects = homes.claude_dir.join("projects");
    if !projects.is_dir() {
        return Ok(source);
    }
    source.available = true;
    let files = transcripts(&projects);

    let mut caches = CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| AppError::conflict("MCP usage cache is unavailable"))?;
    let cache = caches.entry(homes.claude_dir.clone()).or_default();
    let present: HashSet<&Path> = files.iter().map(|file| file.path.as_path()).collect();
    cache.retain(|path, _| present.contains(path.as_path()));

    let mut sessions: HashMap<String, Session> = HashMap::new();
    let mut unreadable = 0usize;
    for file in &files {
        let Ok(meta) = fs::metadata(&file.path) else {
            continue;
        };
        let modified = meta.modified().ok();
        let modified_ms = modified.map(system_millis).unwrap_or(0);
        let session = sessions.entry(file.session.clone()).or_default();
        if file.main {
            // Claude Code deletes transcripts by last write, so the stalest one marks how far back
            // its history still reaches.
            source.oldest = Some(source.oldest.map_or(modified_ms, |o| o.min(modified_ms)));
            session.main = Some(file.path.clone());
        }
        // Nothing in a file last written before the window can be inside it.
        if modified_ms < since {
            continue;
        }
        session.active = true;
        let state = cache.entry(file.path.clone()).or_default();
        if state.refresh(&file.path, meta.len(), modified).is_err() {
            unreadable += 1;
            session.failed = true;
            continue;
        }
        session.started = match (session.started, state.started) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        session.files.push(file.path.clone());
    }
    if unreadable > 0 {
        warnings.push(format!(
            "{unreadable} Claude Code transcript(s) could not be read."
        ));
    }

    let mut active: Vec<(&String, &Session)> = sessions
        .iter()
        .filter(|(_, session)| session.active)
        .collect();
    source.sessions = active.len();
    source.read_sessions = active.iter().filter(|(_, s)| !s.failed).count();
    // The session that started first owns calls that resumed or forked sessions copied.
    active.sort_by(|a, b| {
        a.1.started
            .unwrap_or(i64::MAX)
            .cmp(&b.1.started.unwrap_or(i64::MAX))
            .then_with(|| a.0.cmp(b.0))
    });
    let mut counted: HashSet<&str> = HashSet::new();
    for (id, session) in active {
        let mut any = false;
        for path in &session.files {
            let Some(state) = cache.get(path) else {
                continue;
            };
            for (call_id, call) in &state.calls {
                if counted.insert(call_id.as_str()) {
                    tally.add(Agent::Claude, id, call);
                    any = true;
                }
            }
        }
        if !any {
            continue;
        }
        let main = session.main.as_ref().and_then(|path| cache.get(path));
        let cwd = main
            .and_then(|state| state.cwd.clone())
            .or_else(|| session.files.iter().find_map(|p| cache.get(p)?.cwd.clone()));
        let title = main
            .and_then(FileState::title)
            .map(str::to_string)
            .or_else(|| {
                cwd.as_deref()
                    .and_then(|cwd| Path::new(cwd).file_name())
                    .map(|name| name.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| "Claude Code session".to_string());
        let transcript = session
            .main
            .as_ref()
            .or(session.files.first())
            .map(|path| path.to_string_lossy().into_owned());
        tally.describe(Agent::Claude, id, title, cwd, transcript);
    }
    Ok(source)
}
