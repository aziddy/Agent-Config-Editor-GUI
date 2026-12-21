//! Read-only Codex session transcripts.
//!
//! The list comes from the `threads` table in `state_*.sqlite`. Items come from the indexed
//! `thread_history_*.sqlite` when it has the thread, otherwise from the rollout JSONL, which
//! Codex compresses to `.jsonl.zst` once a session is old; both forms are read the same way.
//! Per-turn token usage and the sandbox policy exist only in the rollout, so they are shown when
//! it exists. Nothing here writes, and output bodies load one item at a time.
//!
//! A forked session names its parent only in the first record of its log. The transcript shows
//! the fork's own turns, as Codex's index does, and links to the parent for the rest.

use super::history_db::{columns, db_error, open_read_only, versioned_databases};
use super::run_activity::{self, first, output, type_key};
use super::run_history::{self, reference, ItemRef, LogReader};
use crate::error::{AppError, AppResult};
use crate::fsutil::Homes;
use crate::model::{
    AutomationRunActivity, SessionFork, SessionItem, SessionItemKind, SessionMeta, SessionPage,
    SessionSummary, SessionTranscript, SessionTurn,
};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

pub const SESSION_PAGE_SIZE: usize = 100;
/// Longer commands are cut in the list; the item body repeats them in full.
const TITLE_LIMIT: usize = 4000;
/// Shorter reasoning is noise in a transcript.
const MIN_REASONING_MS: i64 = 1000;
const HIDDEN_SOURCES: [&str; 2] = ["subagent", "guardian_review"];

fn valid_thread(thread: &str) -> AppResult<()> {
    if thread.is_empty()
        || thread.len() > 128
        || !thread
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::invalid("Invalid Codex session id"));
    }
    Ok(())
}

fn cap(text: &str, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text.to_string(), false);
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (format!("{}…", &text[..end]), true)
}

fn one_line(text: &str, limit: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    cap(&line, limit).0
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.trim().is_empty())
}

/// `file:///a%20b` → `/a b`; plain paths pass through.
fn local_path(raw: &str) -> String {
    let Some(rest) = raw.strip_prefix("file://") else {
        return raw.to_string();
    };
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(&rest[i + 1..i + 3], 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| rest.to_string())
}

fn str_field(value: &Value, names: &[&str]) -> Option<String> {
    first(value, names).as_str().map(str::to_owned)
}

// ---------------------------------------------------------------------------------------------
// Thread list
// ---------------------------------------------------------------------------------------------

struct StateDb {
    path: PathBuf,
    conn: Connection,
    names: HashSet<String>,
    edges: bool,
}

fn state_database(homes: &Homes, warnings: &mut Vec<String>) -> Option<StateDb> {
    for path in versioned_databases(homes, "state_") {
        let open = || -> AppResult<Option<StateDb>> {
            let conn = open_read_only(&path)?;
            let names = columns(&conn, "threads").map_err(|e| db_error(e, &path))?;
            if !names.contains("id") {
                return Ok(None);
            }
            let edges = columns(&conn, "thread_spawn_edges")
                .map(|cols| cols.contains("child_thread_id") && cols.contains("parent_thread_id"))
                .unwrap_or(false);
            Ok(Some(StateDb {
                path: path.clone(),
                conn,
                names,
                edges,
            }))
        };
        match open() {
            Ok(Some(db)) => return Some(db),
            Ok(None) => {}
            Err(error) => warnings.push(error.to_string()),
        }
    }
    None
}

fn col(db: &StateDb, name: &str) -> String {
    if db.names.contains(name) {
        format!("t.\"{name}\"")
    } else {
        "NULL".to_string()
    }
}

fn millis(db: &StateDb, name: &str) -> String {
    let ms = format!("{name}_ms");
    match (db.names.contains(&ms), db.names.contains(name)) {
        (true, true) => format!("COALESCE(t.\"{ms}\", t.\"{name}\" * 1000, 0)"),
        (true, false) => format!("COALESCE(t.\"{ms}\", 0)"),
        (false, true) => format!("COALESCE(t.\"{name}\" * 1000, 0)"),
        (false, false) => "0".to_string(),
    }
}

/// Columns read for every thread, in `summary_from_row` order.
fn select_list(db: &StateDb) -> String {
    let parent = match (db.names.contains("attached_thread_parent_id"), db.edges) {
        (true, true) => "COALESCE(NULLIF(t.attached_thread_parent_id, ''), (SELECT e.parent_thread_id FROM thread_spawn_edges e WHERE e.child_thread_id = t.id LIMIT 1))".to_string(),
        (true, false) => "NULLIF(t.attached_thread_parent_id, '')".to_string(),
        (false, true) => "(SELECT e.parent_thread_id FROM thread_spawn_edges e WHERE e.child_thread_id = t.id LIMIT 1)".to_string(),
        (false, false) => "NULL".to_string(),
    };
    let thread_source = match (
        db.names.contains("thread_source"),
        db.names.contains("source"),
    ) {
        (true, true) => "COALESCE(NULLIF(t.thread_source, ''), t.source)".to_string(),
        (true, false) => "t.thread_source".to_string(),
        _ => col(db, "source"),
    };
    [
        "t.id".to_string(),
        col(db, "name"),
        col(db, "title"),
        col(db, "first_user_message"),
        col(db, "preview"),
        col(db, "cwd"),
        col(db, "git_branch"),
        col(db, "model"),
        col(db, "reasoning_effort"),
        thread_source,
        millis(db, "created_at"),
        millis(db, "updated_at"),
        col(db, "tokens_used"),
        col(db, "archived"),
        col(db, "cli_version"),
        col(db, "agent_nickname"),
        col(db, "agent_role"),
        parent,
    ]
    .join(", ")
}

fn text_column(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Option<String>> {
    Ok(match row.get::<_, SqlValue>(index)? {
        SqlValue::Text(text) => Some(text),
        SqlValue::Integer(number) => Some(number.to_string()),
        SqlValue::Real(number) => Some(number.to_string()),
        _ => None,
    })
}

fn number_column(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Option<i64>> {
    Ok(match row.get::<_, SqlValue>(index)? {
        SqlValue::Integer(number) => Some(number),
        SqlValue::Real(number) => Some(number as i64),
        SqlValue::Text(text) => text.trim().parse().ok(),
        _ => None,
    })
}

fn summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
    let id: String = row.get(0)?;
    let first_message = non_empty(text_column(row, 3)?);
    let title = [
        non_empty(text_column(row, 1)?),
        non_empty(text_column(row, 2)?),
        first_message.clone(),
        non_empty(text_column(row, 4)?),
    ]
    .into_iter()
    .flatten()
    .find_map(|text| {
        text.lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map(|line| one_line(line, 160))
    })
    .unwrap_or_else(|| id.clone());
    Ok(SessionSummary {
        title,
        preview: first_message.map(|text| one_line(&text, 280)),
        cwd: non_empty(text_column(row, 5)?).map(|path| local_path(&path)),
        git_branch: non_empty(text_column(row, 6)?),
        model: non_empty(text_column(row, 7)?),
        reasoning_effort: non_empty(text_column(row, 8)?),
        thread_source: non_empty(text_column(row, 9)?).map(|source| {
            // Older rows keep a JSON `source` such as {"subagent":...}.
            if source.starts_with("{\"subagent\"") {
                "subagent".to_string()
            } else {
                source
            }
        }),
        created_at: number_column(row, 10)?.unwrap_or(0),
        updated_at: number_column(row, 11)?.unwrap_or(0),
        tokens_used: number_column(row, 12)?,
        archived: number_column(row, 13)?.unwrap_or(0) != 0,
        cli_version: non_empty(text_column(row, 14)?),
        agent_nickname: non_empty(text_column(row, 15)?),
        agent_role: non_empty(text_column(row, 16)?),
        parent_thread_id: non_empty(text_column(row, 17)?),
        forked_from: None,
        thread_id: id,
    })
}

/// Every thread updated at or after `since` (ms), newest first, including subagents.
pub(super) fn threads_updated_since(
    homes: &Homes,
    since: i64,
    warnings: &mut Vec<String>,
) -> Option<Vec<SessionSummary>> {
    let db = state_database(homes, warnings)?;
    let updated = millis(&db, "updated_at");
    let sql = format!(
        "SELECT {} FROM threads t WHERE {updated} >= ?1 ORDER BY {updated} DESC",
        select_list(&db)
    );
    let read = || -> rusqlite::Result<Vec<SessionSummary>> {
        let mut statement = db.conn.prepare(&sql)?;
        let rows = statement.query_map([since], summary_from_row)?;
        rows.collect()
    };
    match read() {
        Ok(rows) => Some(rows),
        Err(error) => {
            warnings.push(db_error(error, &db.path).to_string());
            None
        }
    }
}

#[derive(Serialize, Deserialize)]
struct ListCursor {
    updated: i64,
    id: String,
}

/// Newest first. `subagents` adds subagent and guardian review threads, which Codex hides.
pub fn list_sessions(
    homes: &Homes,
    search: &str,
    archived: bool,
    subagents: bool,
    cursor: Option<&str>,
) -> AppResult<SessionPage> {
    let mut warnings = Vec::new();
    let Some(db) = state_database(homes, &mut warnings) else {
        return Ok(SessionPage {
            sessions: Vec::new(),
            next_cursor: None,
            available: false,
            warnings,
        });
    };
    let updated = millis(&db, "updated_at");
    let mut filters = Vec::new();
    let mut params: Vec<SqlValue> = Vec::new();
    if db.names.contains("archived") {
        filters.push("COALESCE(t.archived, 0) = ?".to_string());
        params.push(SqlValue::Integer(i64::from(archived)));
    } else if archived {
        filters.push("0".to_string());
    }
    if !subagents {
        let hidden = HIDDEN_SOURCES
            .iter()
            .map(|source| format!("'{source}'"))
            .collect::<Vec<_>>()
            .join(", ");
        if db.names.contains("thread_source") {
            filters.push(format!("COALESCE(t.thread_source, '') NOT IN ({hidden})"));
        }
        if db.names.contains("source") {
            filters.push("COALESCE(t.source, '') NOT LIKE '{\"subagent\"%'".to_string());
        }
    }
    let search = search.trim();
    if !search.is_empty() {
        let pattern = format!(
            "%{}%",
            search
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let searched: Vec<_> = [
            "id",
            "name",
            "title",
            "first_user_message",
            "cwd",
            "git_branch",
        ]
        .iter()
        .filter(|name| db.names.contains(**name))
        .map(|name| {
            params.push(SqlValue::Text(pattern.clone()));
            format!("t.\"{name}\" LIKE ? ESCAPE '\\'")
        })
        .collect();
        filters.push(format!("({})", searched.join(" OR ")));
    }
    if let Some(cursor) = cursor {
        let cursor: ListCursor = serde_json::from_str(cursor)
            .map_err(|_| AppError::invalid("Invalid session list cursor"))?;
        filters.push(format!("({updated} < ? OR ({updated} = ? AND t.id < ?))"));
        params.push(SqlValue::Integer(cursor.updated));
        params.push(SqlValue::Integer(cursor.updated));
        params.push(SqlValue::Text(cursor.id));
    }
    let filter = if filters.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", filters.join(" AND "))
    };
    // Choose the page by id first so long prompts and the parent lookup are read for it alone.
    let sql = format!(
        "WITH page AS (SELECT t.id AS id FROM threads t {filter} ORDER BY {updated} DESC, t.id DESC LIMIT {}) SELECT {}, {} FROM page JOIN threads t ON t.id = page.id ORDER BY {updated} DESC, t.id DESC",
        SESSION_PAGE_SIZE + 1,
        select_list(&db),
        col(&db, "rollout_path"),
    );
    let mut rows = {
        let mut statement = db.conn.prepare(&sql).map_err(|e| db_error(e, &db.path))?;
        let rows = statement
            .query_map(params_from_iter(params), |row| {
                Ok((summary_from_row(row)?, non_empty(text_column(row, 18)?)))
            })
            .map_err(|e| db_error(e, &db.path))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| db_error(e, &db.path))?
    };
    let more = rows.len() > SESSION_PAGE_SIZE;
    rows.truncate(SESSION_PAGE_SIZE);
    let sessions: Vec<SessionSummary> = rows
        .into_iter()
        .map(|(mut summary, rollout)| {
            summary.forked_from = fork_origin(&summary.thread_id, || {
                rollout
                    .as_deref()
                    .and_then(|raw| run_history::recorded_rollout(homes, raw))
            })
            .map(|origin| origin.parent);
            summary
        })
        .collect();
    let next_cursor = if more {
        sessions
            .last()
            .map(|last| {
                serde_json::to_string(&ListCursor {
                    updated: last.updated_at,
                    id: last.thread_id.clone(),
                })
            })
            .transpose()?
    } else {
        None
    };
    Ok(SessionPage {
        sessions,
        next_cursor,
        available: true,
        warnings,
    })
}

struct ThreadRow {
    summary: SessionSummary,
    git_sha: Option<String>,
    originator: Option<String>,
    sandbox: Option<String>,
    approval: Option<String>,
}

fn thread_row(homes: &Homes, thread: &str, notices: &mut Vec<String>) -> Option<ThreadRow> {
    let db = state_database(homes, notices)?;
    let sql = format!(
        "SELECT {}, {}, {}, {}, {} FROM threads t WHERE t.id = ?1",
        select_list(&db),
        col(&db, "git_sha"),
        col(&db, "originator"),
        col(&db, "sandbox_policy"),
        col(&db, "approval_mode"),
    );
    let read = db
        .conn
        .query_row(&sql, [thread], |row| {
            Ok(ThreadRow {
                summary: summary_from_row(row)?,
                git_sha: non_empty(text_column(row, 18)?),
                originator: non_empty(text_column(row, 19)?),
                sandbox: non_empty(text_column(row, 20)?).map(|raw| {
                    serde_json::from_str::<Value>(&raw)
                        .ok()
                        .and_then(|policy| str_field(&policy, &["type"]))
                        .unwrap_or(raw)
                }),
                approval: non_empty(text_column(row, 21)?),
            })
        })
        .optional();
    match read {
        Ok(row) => row,
        Err(error) => {
            notices.push(db_error(error, &db.path).to_string());
            None
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Item normalization (indexed camelCase items and rollout snake_case items alike)
// ---------------------------------------------------------------------------------------------

fn is_shell(program: &str) -> bool {
    matches!(
        program.rsplit('/').next().unwrap_or(program),
        "zsh" | "bash" | "sh" | "fish"
    )
}

/// Parse `text` as exactly one POSIX shell word: quoted pieces joined with no spaces between them.
fn unquote(text: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = text.trim_end().chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => loop {
                match chars.next()? {
                    '\'' => break,
                    inner => out.push(inner),
                }
            },
            '"' => loop {
                match chars.next()? {
                    '"' => break,
                    '\\' => match chars.next()? {
                        next @ ('"' | '\\' | '$' | '`') => out.push(next),
                        '\n' => {}
                        next => {
                            out.push('\\');
                            out.push(next);
                        }
                    },
                    inner => out.push(inner),
                }
            },
            '\\' => match chars.next()? {
                '\n' => {}
                next => out.push(next),
            },
            c if c.is_whitespace() => return None,
            c => out.push(c),
        }
    }
    Some(out)
}

/// The script inside `/bin/zsh -lc '…'`, which is how Codex runs every command.
fn command_text(value: &Value) -> String {
    match first(value, &["command", "cmd"]) {
        Value::Array(parts) => {
            let parts: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
            if parts.len() == 3 && is_shell(parts[0]) && matches!(parts[1], "-lc" | "-c") {
                parts[2].to_string()
            } else {
                parts.join(" ")
            }
        }
        Value::String(text) => {
            let mut parts = text.splitn(3, ' ');
            match (parts.next(), parts.next(), parts.next()) {
                (Some(shell), Some("-lc" | "-c"), Some(rest)) if is_shell(shell) => {
                    unquote(rest).unwrap_or_else(|| rest.to_string())
                }
                _ => text.clone(),
            }
        }
        _ => String::new(),
    }
}

fn command_output(value: &Value) -> String {
    let combined = output(first(
        value,
        &["aggregatedOutput", "aggregated_output", "formatted_output"],
    ));
    if !combined.is_empty() {
        return combined;
    }
    [
        output(first(value, &["stdout"])),
        output(first(value, &["stderr"])),
    ]
    .into_iter()
    .filter(|text| !text.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

fn duration_ms(value: &Value, started: Option<i64>, completed: Option<i64>) -> Option<i64> {
    if let Some(ms) = first(value, &["durationMs", "duration_ms"]).as_i64() {
        return Some(ms);
    }
    if let Some(duration) = value.get("duration") {
        if let Some(secs) = duration.get("secs").and_then(Value::as_i64) {
            let nanos = duration.get("nanos").and_then(Value::as_i64).unwrap_or(0);
            return Some(secs * 1000 + nanos / 1_000_000);
        }
        if let Some(ms) = duration.as_i64() {
            return Some(ms);
        }
    }
    match (started, completed) {
        (Some(start), Some(end)) if end >= start => Some(end - start),
        _ => None,
    }
}

struct FileEdit {
    path: String,
    kind: String,
    move_path: Option<String>,
    diff: String,
}

fn file_edits(value: &Value) -> Vec<FileEdit> {
    let edit = |path: &str, change: &Value| {
        let kind = change.get("kind").unwrap_or(change);
        FileEdit {
            path: local_path(path),
            kind: str_field(kind, &["type"]).unwrap_or_else(|| "update".to_string()),
            move_path: str_field(kind, &["move_path", "movePath"]).map(|p| local_path(&p)),
            diff: first(change, &["unified_diff", "diff", "content"])
                .as_str()
                .unwrap_or_default()
                .to_string(),
        }
    };
    match value.get("changes") {
        Some(Value::Object(files)) => files
            .iter()
            .map(|(path, change)| edit(path, change))
            .collect(),
        Some(Value::Array(files)) => files
            .iter()
            .map(|change| {
                edit(
                    change
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or("Changed file"),
                    change,
                )
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Added files can carry their content instead of a diff.
fn hunks(edit: &FileEdit) -> String {
    if edit.diff.starts_with("@@") || edit.diff.is_empty() {
        return edit.diff.clone();
    }
    let sign = if edit.kind == "delete" { '-' } else { '+' };
    let lines: Vec<_> = edit.diff.lines().collect();
    let header = if sign == '+' {
        format!("@@ -0,0 +1,{} @@", lines.len())
    } else {
        format!("@@ -1,{} +0,0 @@", lines.len())
    };
    std::iter::once(header)
        .chain(lines.iter().map(|line| format!("{sign}{line}")))
        .collect::<Vec<_>>()
        .join("\n")
}

fn line_counts(diff: &str) -> (usize, usize) {
    diff.lines().fold((0, 0), |(added, removed), line| {
        if line.starts_with('+') && !line.starts_with("+++") {
            (added + 1, removed)
        } else if line.starts_with('-') && !line.starts_with("---") {
            (added, removed + 1)
        } else {
            (added, removed)
        }
    })
}

fn diff_text(value: &Value) -> String {
    let mut text = String::new();
    for edit in file_edits(value) {
        let old = if edit.kind == "add" {
            "/dev/null".to_string()
        } else {
            format!("a{}", edit.path)
        };
        let new = if edit.kind == "delete" {
            "/dev/null".to_string()
        } else {
            format!("b{}", edit.move_path.as_deref().unwrap_or(&edit.path))
        };
        text.push_str(&format!("--- {old}\n+++ {new}\n{}\n", hunks(&edit)));
    }
    text
}

const INJECTED_PREFIXES: [&str; 5] = [
    "# AGENTS.md instructions for ",
    "<environment_context>",
    "<user_instructions>",
    "<permissions instructions>",
    // Codex adds this after an interrupted turn; the user did not type it.
    "<turn_aborted>",
];

/// Prompt text plus attachments. Injected context in legacy protocol records is dropped.
fn user_parts(value: &Value) -> (String, Vec<String>, Vec<String>) {
    let mut texts = Vec::new();
    let mut images = Vec::new();
    let mut skills = Vec::new();
    if let Some(text) = value.get("text").and_then(Value::as_str) {
        texts.push(text.to_string());
    }
    let injected = value.get("protocolContext").and_then(Value::as_bool) == Some(true);
    for part in value
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        match type_key(part).as_str() {
            "text" | "inputtext" => {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    let trimmed = text.trim_start();
                    if !(injected && INJECTED_PREFIXES.iter().any(|p| trimmed.starts_with(p))) {
                        texts.push(text.to_string());
                    }
                }
            }
            "skill" => skills.extend(str_field(part, &["name"])),
            "localimage" => images.push(
                str_field(part, &["path"])
                    .map(|path| local_path(&path))
                    .unwrap_or_else(|| "Image".to_string()),
            ),
            "image" | "inputimage" => {
                let url = str_field(part, &["image_url", "url"]).unwrap_or_default();
                images.push(if url.starts_with("data:") || url.is_empty() {
                    "Image".to_string()
                } else {
                    url
                });
            }
            _ => {}
        }
    }
    (texts.join("\n\n"), images, skills)
}

fn tool_result(value: &Value) -> String {
    let result = first(value, &["result", "output", "contentItems", "content"]);
    let parts = result
        .get("content")
        .and_then(Value::as_array)
        .or_else(|| result.as_array());
    let mut text = parts
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .map(|text| output(&Value::String(text.to_string())))
                .collect::<Vec<_>>()
                .join("\n\n")
        })
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| output(result));
    let error = output(first(value, &["error"]));
    if !error.is_empty() {
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&error);
    }
    text
}

fn tool_failed(value: &Value) -> bool {
    value.pointer("/result/isError").and_then(Value::as_bool) == Some(true)
        || value.get("success").and_then(Value::as_bool) == Some(false)
        || !first(value, &["error"]).is_null()
}

fn status_failed(status: Option<&str>) -> bool {
    matches!(
        status.map(str::to_lowercase).as_deref(),
        Some("failed" | "declined" | "error" | "interrupted" | "cancelled")
    )
}

fn kind_of(key: &str) -> SessionItemKind {
    match key {
        "usermessage" => SessionItemKind::User,
        "agentmessage" => SessionItemKind::Assistant,
        "commandexecution" => SessionItemKind::Command,
        "mcptoolcall" | "dynamictoolcall" | "functioncall" | "functioncalloutput"
        | "customtoolcall" => SessionItemKind::Tool,
        "filechange" => SessionItemKind::FileChange,
        "imageview" | "imagegeneration" => SessionItemKind::Image,
        "subagentactivity" | "collabagenttoolcall" => SessionItemKind::Agent,
        "websearch" => SessionItemKind::Search,
        "plan" => SessionItemKind::Plan,
        "reasoning" => SessionItemKind::Reasoning,
        "contextcompaction" | "compaction" => SessionItemKind::Compaction,
        _ => SessionItemKind::Other,
    }
}

fn seconds(ms: i64) -> String {
    let secs = ms / 1000;
    if secs < 60 {
        format!("{secs}s")
    } else {
        format!("{}m {}s", secs / 60, secs % 60)
    }
}

fn text_item(item: &mut SessionItem, text: &str) -> AppResult<bool> {
    let chunk = run_activity::chunk(json!({}), text, None)?;
    if chunk.text.trim().is_empty() {
        return Ok(false);
    }
    item.text = Some(chunk.text);
    item.next_cursor = chunk.next_cursor;
    Ok(true)
}

/// A list entry for one recorded item, or `None` when it is not visible.
fn build_item(
    id: String,
    value: &Value,
    created_at: Option<i64>,
    started: Option<i64>,
    completed: Option<i64>,
) -> AppResult<Option<SessionItem>> {
    if run_activity::item_kind(value).is_none()
        && !matches!(
            type_key(value).as_str(),
            "reasoning" | "contextcompaction" | "compaction"
        )
    {
        // Analysis-channel messages are model reasoning.
        return Ok(None);
    }
    let key = type_key(value);
    let kind = kind_of(&key);
    let status = str_field(value, &["status"]);
    let mut item = SessionItem {
        id,
        turn: 0,
        kind,
        created_at: created_at.or(started),
        duration_ms: None,
        status: status.clone(),
        exit_code: None,
        failed: status_failed(status.as_deref()),
        title: String::new(),
        text: None,
        phase: str_field(value, &["phase"]),
        next_cursor: None,
        has_body: false,
        detail: json!({}),
    };
    let duration = duration_ms(value, started, completed);
    match kind {
        SessionItemKind::User => {
            let (text, images, skills) = user_parts(value);
            item.title = one_line(&text, 160);
            let shown = text_item(&mut item, &text)?;
            if !shown && images.is_empty() {
                return Ok(None);
            }
            item.detail = json!({"images": images, "skills": skills});
        }
        SessionItemKind::Assistant => {
            let text = run_activity::message_text(value);
            item.title = one_line(&text, 160);
            if !text_item(&mut item, &text)? {
                return Ok(None);
            }
        }
        SessionItemKind::Command => {
            let command = command_text(value);
            let (title, truncated) = cap(&command, TITLE_LIMIT);
            item.title = title;
            item.exit_code = first(value, &["exitCode", "exit_code"]).as_i64();
            item.failed |= item.exit_code.is_some_and(|code| code != 0);
            item.duration_ms = duration;
            let source = str_field(value, &["source"]).unwrap_or_default();
            item.has_body = truncated || !command_output(value).is_empty();
            item.detail = json!({
                "cwd": str_field(value, &["cwd"]).map(|cwd| local_path(&cwd)),
                "userShell": matches!(source.replace('_', "").to_lowercase().as_str(), "usershell"),
            });
        }
        SessionItemKind::Tool => {
            let name = str_field(value, &["tool", "name"]).unwrap_or_else(|| "tool".to_string());
            let server = str_field(value, &["server", "namespace"]);
            item.title = name;
            item.duration_ms = duration;
            item.failed |= tool_failed(value);
            item.has_body = true;
            item.detail = json!({
                "server": server,
                "app": str_field(value, &["appName"]).or_else(|| value.pointer("/appContext/appName").and_then(Value::as_str).map(str::to_owned)),
                "mcp": type_key(value) == "mcptoolcall",
                // The server's own claim; `false` marks a tool that may change something.
                "readOnly": first(value, &["readOnlyHint", "read_only_hint"]).as_bool(),
                "plugin": str_field(value, &["pluginId", "plugin_id"]),
            });
        }
        SessionItemKind::FileChange => {
            let edits = file_edits(value);
            let files: Vec<_> = edits
                .iter()
                .map(|edit| {
                    let (added, removed) = line_counts(&hunks(edit));
                    json!({"path": edit.path, "kind": edit.kind, "movePath": edit.move_path, "added": added, "removed": removed})
                })
                .collect();
            item.title = match edits.as_slice() {
                [one] => one.path.clone(),
                many => format!("{} files", many.len()),
            };
            item.has_body = !edits.is_empty();
            item.detail = json!({"files": files});
        }
        SessionItemKind::Image => {
            let path = str_field(value, &["path", "savedPath"]).map(|path| local_path(&path));
            item.title = if key == "imagegeneration" {
                "Generated an image".to_string()
            } else {
                path.as_deref()
                    .and_then(|path| path.rsplit('/').next())
                    .unwrap_or("Viewed an image")
                    .to_string()
            };
            item.failed |= !first(value, &["failure"]).is_null();
            item.has_body = key == "imagegeneration";
            item.detail = json!({"path": path, "generated": key == "imagegeneration"});
        }
        SessionItemKind::Agent => {
            if key == "subagentactivity" {
                let path = str_field(value, &["agentPath", "agent_path"]);
                let name = str_field(value, &["agentNickname", "agent_nickname"])
                    .or_else(|| {
                        path.as_deref()
                            .and_then(|p| p.rsplit('/').next())
                            .map(str::to_owned)
                    })
                    .unwrap_or_else(|| "Subagent".to_string());
                let action = str_field(value, &["kind"]).unwrap_or_default();
                item.title = format!("{name} {action}").trim().to_string();
                item.detail = json!({
                    "threadIds": str_field(value, &["agentThreadId", "agent_thread_id"]).into_iter().collect::<Vec<_>>(),
                    "path": path,
                    "action": action,
                    "model": str_field(value, &["model"]),
                });
            } else {
                let tool = str_field(value, &["tool"]).unwrap_or_else(|| "agent".to_string());
                let receivers: Vec<String> =
                    first(value, &["receiverThreadIds", "receiver_thread_ids"])
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                item.title = tool;
                item.duration_ms = duration;
                item.has_body = !first(value, &["prompt"]).is_null();
                item.detail =
                    json!({"threadIds": receivers, "action": str_field(value, &["tool"])});
            }
        }
        SessionItemKind::Search => {
            let query = str_field(value, &["query"])
                .filter(|q| !q.is_empty())
                .or_else(|| {
                    value
                        .pointer("/action/query")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                })
                .or_else(|| {
                    value
                        .pointer("/queries/0")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
            item.title = query.unwrap_or_else(|| "Web search".to_string());
            item.has_body = true;
        }
        SessionItemKind::Plan => {
            let text = str_field(value, &["text"]).unwrap_or_default();
            item.title = one_line(
                text.lines()
                    .next()
                    .unwrap_or("Plan")
                    .trim_start_matches('#'),
                160,
            );
            if !text_item(&mut item, &text)? {
                return Ok(None);
            }
        }
        SessionItemKind::Reasoning => {
            let Some(ms) = duration.filter(|ms| *ms >= MIN_REASONING_MS) else {
                return Ok(None);
            };
            item.duration_ms = Some(ms);
            item.title = format!("Thought for {}", seconds(ms));
        }
        SessionItemKind::Compaction => {
            item.duration_ms = duration;
            item.title = "Context compacted".to_string();
        }
        SessionItemKind::Other => {
            item.duration_ms = duration;
            item.title = match key.as_str() {
                "sleep" => format!("Waited {}", seconds(duration.unwrap_or(0))),
                "extension" => {
                    let what =
                        str_field(value, &["kind"]).unwrap_or_else(|| "extension".to_string());
                    if what.ends_with("sleep") {
                        format!(
                            "Waited {}",
                            seconds(first(value, &["durationMs"]).as_i64().unwrap_or(0))
                        )
                    } else {
                        what
                    }
                }
                "enteredreviewmode" => "Started a review".to_string(),
                "exitedreviewmode" => "Finished the review".to_string(),
                _ => str_field(value, &["type"]).unwrap_or_else(|| "Activity".to_string()),
            };
            item.has_body = !matches!(key.as_str(), "sleep" | "extension");
        }
    }
    Ok(Some(item))
}

/// Full text of an item's body: output, arguments and result, or a diff.
fn body(value: &Value) -> AppResult<(Value, String)> {
    let key = type_key(value);
    let text = match kind_of(&key) {
        SessionItemKind::User => user_parts(value).0,
        SessionItemKind::Assistant => run_activity::message_text(value),
        SessionItemKind::Plan => str_field(value, &["text"]).unwrap_or_default(),
        SessionItemKind::Command => {
            let command = command_text(value);
            let result = command_output(value);
            if command.len() > TITLE_LIMIT {
                format!("$ {command}\n\n{result}")
            } else {
                result
            }
        }
        SessionItemKind::Tool => {
            let arguments = output(first(value, &["arguments", "input"]));
            let result = tool_result(value);
            if arguments.is_empty() || arguments == "{}" {
                result
            } else {
                format!("Arguments\n{arguments}\n\nResult\n{result}")
            }
        }
        SessionItemKind::FileChange => diff_text(value),
        SessionItemKind::Image => [
            str_field(value, &["revisedPrompt", "revised_prompt"]),
            str_field(value, &["savedPath", "path"]).map(|path| local_path(&path)),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n\n"),
        SessionItemKind::Agent => {
            let prompt = str_field(value, &["prompt"]).unwrap_or_default();
            let states = first(value, &["agentsStates", "agents_states"]);
            if states.as_object().is_some_and(|states| !states.is_empty()) {
                format!("{prompt}\n\n{}", output(states)).trim().to_string()
            } else {
                prompt
            }
        }
        SessionItemKind::Reasoning | SessionItemKind::Compaction => {
            return Err(AppError::invalid("This item has no recorded output"))
        }
        SessionItemKind::Search | SessionItemKind::Other => {
            if let Some(review) = str_field(value, &["review"]) {
                review
            } else {
                let mut shown = run_activity::masked(value);
                if let Some(object) = shown.as_object_mut() {
                    object.remove("id");
                }
                serde_json::to_string_pretty(&shown).unwrap_or_default()
            }
        }
    };
    Ok((json!({}), text))
}

// ---------------------------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------------------------

/// Items with the id of the turn that recorded them, in recorded order.
type Entries = Vec<(String, SessionItem)>;

#[derive(Default, Clone)]
struct TurnInfo {
    id: String,
    status: Option<String>,
    started_at: Option<i64>,
    duration_ms: Option<i64>,
}

#[derive(Default, Clone, Copy)]
struct TurnUsage {
    tokens: Option<i64>,
    peak_context: Option<i64>,
}

fn assemble(
    entries: Entries,
    known: Vec<TurnInfo>,
    usage: &HashMap<String, TurnUsage>,
) -> (Vec<SessionItem>, Vec<SessionTurn>) {
    let positions: HashMap<String, usize> = known
        .iter()
        .enumerate()
        .map(|(i, turn)| (turn.id.clone(), i))
        .collect();
    let mut order: Vec<TurnInfo> = Vec::new();
    let mut placed: HashMap<String, usize> = HashMap::new();
    let mut next_known = 0;
    let mut place = |id: &str, order: &mut Vec<TurnInfo>, placed: &mut HashMap<String, usize>| {
        if placed.contains_key(id) {
            return;
        }
        if let Some(&at) = positions.get(id) {
            while next_known <= at {
                let turn = &known[next_known];
                if !placed.contains_key(&turn.id) {
                    placed.insert(turn.id.clone(), order.len());
                    order.push(turn.clone());
                }
                next_known += 1;
            }
        } else {
            placed.insert(id.to_string(), order.len());
            order.push(TurnInfo {
                id: id.to_string(),
                ..TurnInfo::default()
            });
        }
    };
    for (turn, _) in &entries {
        place(turn, &mut order, &mut placed);
    }
    for turn in &known {
        place(&turn.id, &mut order, &mut placed);
    }
    let mut items = Vec::with_capacity(entries.len());
    for (turn, mut item) in entries {
        item.turn = placed[&turn] + 1;
        items.push(item);
    }
    let turns = order
        .into_iter()
        .enumerate()
        .map(|(i, info)| {
            let index = i + 1;
            let own = || items.iter().filter(move |item| item.turn == index);
            let has_user = own().any(|item| item.kind == SessionItemKind::User);
            let shell = !has_user
                && own().any(|item| {
                    item.kind == SessionItemKind::Command
                        && item.detail.get("userShell").and_then(Value::as_bool) == Some(true)
                });
            let assistants: Vec<_> = own()
                .filter(|item| item.kind == SessionItemKind::Assistant)
                .collect();
            let final_item_id = assistants
                .iter()
                .rev()
                .find(|item| item.phase.as_deref() == Some("final_answer"))
                .or_else(|| {
                    assistants
                        .last()
                        .filter(|item| item.phase.as_deref() != Some("commentary"))
                })
                .map(|item| item.id.clone());
            let usage = usage.get(&info.id).copied().unwrap_or_default();
            SessionTurn {
                id: info.id,
                index,
                status: info.status,
                started_at: info.started_at,
                duration_ms: info.duration_ms,
                tokens: usage.tokens,
                peak_context: usage.peak_context,
                final_item_id,
                shell,
            }
        })
        .collect();
    (items, turns)
}

// ---------------------------------------------------------------------------------------------
// Indexed history
// ---------------------------------------------------------------------------------------------

fn history_items(
    conn: &Connection,
    path: &Path,
    thread: &str,
) -> AppResult<(Entries, Vec<TurnInfo>, usize)> {
    let names = columns(conn, "thread_items").map_err(|e| db_error(e, path))?;
    let optional = |name: &str| {
        if names.contains(name) {
            name.to_string()
        } else {
            "NULL".to_string()
        }
    };
    // Reasoning bodies are not shown, so they are not read.
    let sql = format!(
        "SELECT turn_id, item_id, rollout_ordinal, created_at_ms, {}, {}, CASE WHEN lower(item_type) = 'reasoning' THEN '{{\"type\":\"reasoning\"}}' ELSE item_json END FROM thread_items WHERE thread_id = ?1 ORDER BY rollout_ordinal",
        optional("started_at_ms"),
        optional("completed_at_ms"),
    );
    let mut statement = conn.prepare(&sql).map_err(|e| db_error(e, path))?;
    let mut rows = statement.query([thread]).map_err(|e| db_error(e, path))?;
    let mut entries = Vec::new();
    let mut unreadable = 0;
    while let Some(row) = rows.next().map_err(|e| db_error(e, path))? {
        let turn: String = row.get(0).map_err(|e| db_error(e, path))?;
        let id: String = row.get(1).map_err(|e| db_error(e, path))?;
        let created: Option<i64> = row.get(3).map_err(|e| db_error(e, path))?;
        let started: Option<i64> = row.get(4).map_err(|e| db_error(e, path))?;
        let completed: Option<i64> = row.get(5).map_err(|e| db_error(e, path))?;
        let raw: String = row.get(6).map_err(|e| db_error(e, path))?;
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            unreadable += 1;
            continue;
        };
        let reference = reference(ItemRef::History {
            turn: turn.clone(),
            item: id,
        });
        if let Some(item) = build_item(reference, &value, created, started, completed)? {
            entries.push((turn, item));
        }
    }
    let mut turns = Vec::new();
    if let Ok(cols) = columns(conn, "thread_turns") {
        if cols.contains("turn_id") && cols.contains("rollout_ordinal") {
            let pick = |name: &str| {
                if cols.contains(name) {
                    name.to_string()
                } else {
                    "NULL".to_string()
                }
            };
            let sql = format!(
                "SELECT turn_id, {}, {}, {} FROM thread_turns WHERE thread_id = ?1 ORDER BY rollout_ordinal",
                pick("status"),
                pick("started_at"),
                pick("duration_ms"),
            );
            let mut statement = conn.prepare(&sql).map_err(|e| db_error(e, path))?;
            let read = statement
                .query_map([thread], |row| {
                    Ok(TurnInfo {
                        id: row.get(0)?,
                        status: row.get(1)?,
                        started_at: row.get::<_, Option<i64>>(2)?.map(|secs| secs * 1000),
                        duration_ms: row.get(3)?,
                    })
                })
                .map_err(|e| db_error(e, path))?;
            turns = read
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| db_error(e, path))?;
        }
    }
    Ok((entries, turns, unreadable))
}

// ---------------------------------------------------------------------------------------------
// Rollout JSONL
// ---------------------------------------------------------------------------------------------

#[derive(Default, Clone)]
struct RolloutMeta {
    model: Option<String>,
    effort: Option<String>,
    sandbox: Option<String>,
    approval: Option<String>,
    cli_version: Option<String>,
    originator: Option<String>,
    context_window: Option<i64>,
    usage: HashMap<String, TurnUsage>,
    /// Reading stopped early at damaged data, so later records are missing.
    damaged: bool,
}

#[derive(Default)]
struct RolloutScan {
    meta: RolloutMeta,
    turns: Vec<TurnInfo>,
    entries: Entries,
    malformed: usize,
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn quoted_after<'a>(line: &'a [u8], needle: &[u8]) -> Option<&'a str> {
    let head = &line[..line.len().min(256)];
    let start = find(head, needle)? + needle.len();
    let end = start + head[start..].iter().position(|byte| *byte == b'"')?;
    std::str::from_utf8(&head[start..end]).ok()
}

const RECORD_TYPES: [&str; 8] = [
    "session_meta",
    "turn_context",
    "event_msg",
    "response_item",
    "compacted",
    "world_state",
    "token_usage_record",
    "inter_agent_communication_metadata",
];

/// The record's ordinal from the start of a line, before its payload.
fn ordinal(line: &[u8]) -> Option<i64> {
    let head = &line[..line.len().min(256)];
    let head = &head[..find(head, b"\"payload\":").unwrap_or(head.len())];
    let start = find(head, b"\"ordinal\":")? + b"\"ordinal\":".len();
    let digits = head[start..]
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    std::str::from_utf8(&head[start..start + digits])
        .ok()?
        .parse()
        .ok()
}

/// Record and payload type from the start of a line, so large tool output is never parsed.
fn head_types(line: &[u8]) -> Option<(&str, Option<&str>)> {
    let record = quoted_after(line, b"\"type\":\"")?;
    if !RECORD_TYPES.contains(&record) {
        return None;
    }
    let payload = quoted_after(line, b"\"payload\":{\"type\":\"");
    if matches!(record, "event_msg" | "response_item") && payload.is_none() {
        return None;
    }
    Some((record, payload))
}

fn timestamp(record: &Value) -> Option<i64> {
    record
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.timestamp_millis())
}

/// `own_from` skips records a subagent fork copied from its parent; see [`ForkOrigin`].
fn scan_rollout(path: &Path, want_items: bool, own_from: Option<i64>) -> AppResult<RolloutScan> {
    let mut reader = LogReader::open(path)?;
    let mut scan = RolloutScan::default();
    let mut line = Vec::new();
    let mut offset = 0u64;
    let mut current = String::new();
    // Legacy protocol records duplicate completed items; read them only for turns without any.
    let mut protocol: Vec<(u64, String)> = Vec::new();
    let mut canonical: HashSet<String> = HashSet::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    loop {
        line.clear();
        let Ok(length) = reader.read_line(&mut line) else {
            // Usually truncated or corrupt compressed data: keep what was read before it.
            scan.meta.damaged = true;
            break;
        };
        if length == 0 || line.last() != Some(&b'\n') {
            break;
        }
        let at = offset;
        offset += length as u64;
        let head = head_types(&line);
        if let Some(from) = own_from {
            if !matches!(head, Some(("session_meta", _)))
                && ordinal(&line).is_some_and(|ordinal| ordinal < from)
            {
                continue;
            }
        }
        let parse = match head {
            Some(("session_meta" | "turn_context" | "token_usage_record", _)) => true,
            Some(("event_msg", Some(kind))) => match kind {
                "task_started" | "task_complete" | "turn_aborted" => true,
                "item_completed" => want_items,
                "user_message" | "agent_message" => {
                    if want_items {
                        protocol.push((at, current.clone()));
                    }
                    false
                }
                _ => false,
            },
            Some(("response_item", Some(kind))) => {
                if want_items
                    && matches!(
                        kind,
                        "message"
                            | "function_call"
                            | "custom_tool_call"
                            | "function_call_output"
                            | "custom_tool_call_output"
                    )
                {
                    protocol.push((at, current.clone()));
                }
                false
            }
            Some(_) => false,
            None => true,
        };
        if !parse {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<Value>(&line) else {
            scan.malformed += 1;
            continue;
        };
        let payload = record.get("payload").unwrap_or(&Value::Null);
        let record_type = record
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let payload_type = payload
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let turn_id = payload
            .get("turn_id")
            .and_then(Value::as_str)
            .map(str::to_owned);
        match (record_type, payload_type) {
            ("session_meta", _) => {
                scan.meta.cli_version = str_field(payload, &["cli_version"]);
                scan.meta.originator = str_field(payload, &["originator"]);
            }
            ("turn_context", _) => {
                scan.meta.model = str_field(payload, &["model"]).or(scan.meta.model.take());
                scan.meta.effort =
                    str_field(payload, &["effort", "reasoning_effort"]).or(scan.meta.effort.take());
                scan.meta.approval =
                    str_field(payload, &["approval_policy"]).or(scan.meta.approval.take());
                scan.meta.sandbox = payload
                    .pointer("/sandbox_policy/type")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or(scan.meta.sandbox.take());
            }
            ("token_usage_record", _) => {
                if let Some(turn) = turn_id {
                    let usage = scan.meta.usage.entry(turn).or_default();
                    if let Some(input) = payload
                        .pointer("/usage/input_tokens")
                        .and_then(Value::as_i64)
                    {
                        usage.peak_context = Some(usage.peak_context.unwrap_or(0).max(input));
                    }
                    if let Some(total) = payload
                        .pointer("/turn_token_usage/total_tokens")
                        .and_then(Value::as_i64)
                    {
                        usage.tokens = Some(total);
                    }
                }
            }
            ("event_msg", "task_started") => {
                current = turn_id.unwrap_or_default();
                scan.meta.context_window = payload
                    .get("model_context_window")
                    .and_then(Value::as_i64)
                    .or(scan.meta.context_window);
                scan.turns.push(TurnInfo {
                    id: current.clone(),
                    status: Some("inProgress".to_string()),
                    started_at: payload
                        .get("started_at")
                        .and_then(Value::as_i64)
                        .map(|secs| secs * 1000)
                        .or_else(|| timestamp(&record)),
                    duration_ms: None,
                });
            }
            ("event_msg", kind @ ("task_complete" | "turn_aborted")) => {
                let id = turn_id.unwrap_or_else(|| current.clone());
                if let Some(turn) = scan.turns.iter_mut().rev().find(|turn| turn.id == id) {
                    turn.status = Some(
                        if kind == "task_complete" {
                            "completed"
                        } else {
                            "interrupted"
                        }
                        .to_string(),
                    );
                    turn.duration_ms = payload.get("duration_ms").and_then(Value::as_i64);
                }
            }
            ("event_msg", "item_completed") => {
                let Some(value) = payload.get("item") else {
                    continue;
                };
                let turn = turn_id.unwrap_or_else(|| current.clone());
                canonical.insert(turn.clone());
                let started = payload.get("started_at_ms").and_then(Value::as_i64);
                let completed = payload.get("completed_at_ms").and_then(Value::as_i64);
                let Some(item) = build_item(
                    reference(ItemRef::Log { offset: at }),
                    value,
                    started.or_else(|| timestamp(&record)),
                    started,
                    completed,
                )?
                else {
                    continue;
                };
                // A completed item can be recorded again after an update; keep its place.
                let key = value
                    .get("id")
                    .and_then(Value::as_str)
                    .map(|id| format!("{turn}:{}:{id}", type_key(value)));
                if let Some(index) = key.as_ref().and_then(|key| seen.get(key)).copied() {
                    scan.entries[index] = (turn, item);
                } else {
                    if let Some(key) = key {
                        seen.insert(key, scan.entries.len());
                    }
                    scan.entries.push((turn, item));
                }
            }
            _ => {}
        }
    }
    if want_items {
        let mut legacy = Vec::new();
        protocol.retain(|(_, turn)| !canonical.contains(turn));
        // One forward pass: offsets are in file order, and a compressed log cannot seek.
        let mut reader = if protocol.is_empty() {
            None
        } else {
            Some(LogReader::open(path)?)
        };
        for (at, turn) in protocol {
            let Some(reader) = reader.as_mut() else {
                break;
            };
            match reader.skip_to(at).and_then(|()| reader.read_record()) {
                Ok(None) => {}
                Ok(Some(value)) => {
                    if let Some(item) = build_item(
                        reference(ItemRef::Log { offset: at }),
                        &value,
                        None,
                        None,
                        None,
                    )? {
                        legacy.push((at, turn, item));
                    }
                }
                Err(_) => scan.malformed += 1,
            }
        }
        if !legacy.is_empty() {
            let mut merged: Vec<(u64, String, SessionItem)> = scan
                .entries
                .drain(..)
                .map(|(turn, item)| {
                    let at = serde_json::from_str::<ItemRef>(&item.id)
                        .ok()
                        .and_then(|reference| match reference {
                            ItemRef::Log { offset } => Some(offset),
                            _ => None,
                        })
                        .unwrap_or(0);
                    (at, turn, item)
                })
                .chain(legacy)
                .collect();
            merged.sort_by_key(|(at, _, _)| *at);
            scan.entries = merged
                .into_iter()
                .map(|(_, turn, item)| (turn, item))
                .collect();
        }
    }
    Ok(scan)
}

type MetaCache = HashMap<PathBuf, (u64, Option<SystemTime>, RolloutMeta)>;
static META_CACHE: OnceLock<Mutex<MetaCache>> = OnceLock::new();

/// Token usage and settings from a rollout, cached until the file changes.
fn rollout_meta(path: &Path) -> AppResult<RolloutMeta> {
    let metadata = fs::metadata(path).map_err(|e| AppError::io(e, path))?;
    let stamp = (metadata.len(), metadata.modified().ok());
    let cache = META_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some((len, modified, meta)) = cache.get(path) {
            if (*len, *modified) == stamp {
                return Ok(meta.clone());
            }
        }
    }
    let meta = scan_rollout(path, false, None)?.meta;
    if let Ok(mut cache) = cache.lock() {
        if cache.len() >= 16 && !cache.contains_key(path) {
            if let Some(old) = cache.keys().next().cloned() {
                cache.remove(&old);
            }
        }
        cache.insert(path.to_path_buf(), (stamp.0, stamp.1, meta.clone()));
    }
    Ok(meta)
}

// ---------------------------------------------------------------------------------------------
// Forks
// ---------------------------------------------------------------------------------------------

/// Where a fork branched from. Codex records it only in the first record of the fork's log, so
/// a forked session has no parent in `state_*.sqlite`.
#[derive(Clone)]
struct ForkOrigin {
    parent: String,
    /// The first ordinal of the parent's log that the fork does not carry.
    until: Option<i64>,
    /// The first ordinal of a subagent's own records. Earlier records in its log were copied from
    /// the parent, and Codex's index leaves them out.
    own_from: Option<i64>,
}

#[derive(Deserialize)]
struct FirstRecord {
    #[serde(rename = "type")]
    kind: Option<Value>,
    payload: Option<ForkFields>,
}

/// Only these fields are kept; the rest of the record, such as long instructions, is skipped.
#[derive(Deserialize)]
struct ForkFields {
    forked_from_id: Option<Value>,
    forked_from_ordinal_exclusive: Option<Value>,
    subagent_history_start_ordinal: Option<Value>,
}

/// By thread id: the first record of a log never changes, even when Codex compresses the file.
static FORK_CACHE: OnceLock<Mutex<HashMap<String, Option<ForkOrigin>>>> = OnceLock::new();

/// `log` is called only when the thread is not cached yet, as finding a log can take a lookup.
fn fork_origin(thread: &str, log: impl FnOnce() -> Option<PathBuf>) -> Option<ForkOrigin> {
    let cache = FORK_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(known) = cache
        .lock()
        .ok()
        .and_then(|cache| cache.get(thread).cloned())
    {
        return known;
    }
    let path = log()?;
    let mut reader = LogReader::open(&path).ok()?;
    let mut line = Vec::new();
    reader.read_line(&mut line).ok()?;
    if line.last() != Some(&b'\n') {
        // Not written in full yet: decide on a later read.
        return None;
    }
    let origin = serde_json::from_slice::<FirstRecord>(&line)
        .ok()
        .filter(|record| record.kind.as_ref().and_then(Value::as_str) == Some("session_meta"))
        .and_then(|record| record.payload)
        .and_then(|fields| {
            let parent = fields.forked_from_id?.as_str()?.to_string();
            (parent != thread && valid_thread(&parent).is_ok()).then(|| ForkOrigin {
                parent,
                until: fields
                    .forked_from_ordinal_exclusive
                    .as_ref()
                    .and_then(Value::as_i64),
                own_from: fields
                    .subagent_history_start_ordinal
                    .as_ref()
                    .and_then(Value::as_i64),
            })
        });
    if let Ok(mut cache) = cache.lock() {
        cache.insert(thread.to_string(), origin.clone());
    }
    origin
}

/// The parent's turns that started before the fork point, which the parent's transcript numbers
/// the same way. Only an indexed parent has the ordinals to tell.
fn parent_turns(homes: &Homes, parent: &str, until: i64) -> Option<usize> {
    let (path, conn) = run_history::history_database(homes, parent, &mut Vec::new())?;
    let names = columns(&conn, "thread_turns").unwrap_or_default();
    let sql = if names.contains("turn_id") && names.contains("rollout_ordinal") {
        "SELECT COUNT(*) FROM thread_turns WHERE thread_id = ?1 AND rollout_ordinal < ?2"
    } else {
        "SELECT COUNT(*) FROM (SELECT MIN(rollout_ordinal) AS first FROM thread_items WHERE thread_id = ?1 GROUP BY turn_id) WHERE first < ?2"
    };
    conn.query_row(sql, rusqlite::params![parent, until], |row| {
        row.get::<_, i64>(0)
    })
    .map_err(|e| db_error(e, &path))
    .ok()
    .and_then(|count| usize::try_from(count).ok())
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

pub fn session(homes: &Homes, thread: &str) -> AppResult<SessionTranscript> {
    valid_thread(thread)?;
    let mut notices = Vec::new();
    let row = thread_row(homes, thread, &mut notices);
    let rollout = run_history::rollout_path(homes, thread);
    let history = run_history::history_database(homes, thread, &mut notices);
    if row.is_none() && rollout.is_none() && history.is_none() {
        return Err(AppError::invalid("This Codex session was not found"));
    }
    let mut meta = match (&rollout, &history) {
        // Without the index, the item scan below reads the same metadata.
        (Some(path), Some(_)) => rollout_meta(path).unwrap_or_else(|error| {
            notices.push(error.to_string());
            RolloutMeta::default()
        }),
        _ => RolloutMeta::default(),
    };
    let origin = fork_origin(thread, || rollout.clone());
    let (source, mut entries, turns) = if let Some((path, conn)) = &history {
        let (entries, turns, unreadable) = history_items(conn, path, thread)?;
        if unreadable > 0 {
            notices.push(format!("Skipped {unreadable} unreadable item(s)."));
        }
        ("history", entries, turns)
    } else if let Some(path) = &rollout {
        let scan = scan_rollout(path, true, origin.as_ref().and_then(|o| o.own_from))?;
        if scan.malformed > 0 {
            notices.push(format!(
                "Skipped {} unreadable log record(s).",
                scan.malformed
            ));
        }
        meta = scan.meta;
        ("log", scan.entries, scan.turns)
    } else {
        notices.push("No local transcript was found for this session.".to_string());
        ("unavailable", Vec::new(), Vec::new())
    };
    // A fork's log starts with context it carried over, recorded before its first turn (an
    // empty turn id). Codex's index leaves it out, and so does the log here.
    if origin.is_some() && source == "log" {
        entries.retain(|(turn, _)| !turn.is_empty());
    }
    if meta.damaged {
        notices.push(
            if source == "log" {
                "Part of the session log is damaged or incomplete; later steps are missing."
            } else {
                "Part of the session log is damaged or incomplete; token usage may be missing."
            }
            .to_string(),
        );
    }
    let (items, turns) = assemble(entries, turns, &meta.usage);
    let mut summary = row
        .as_ref()
        .map(|row| row.summary.clone())
        .unwrap_or_else(|| SessionSummary {
            thread_id: thread.to_string(),
            title: items
                .iter()
                .find(|item| item.kind == SessionItemKind::User)
                .map(|item| item.title.clone())
                .unwrap_or_else(|| thread.to_string()),
            preview: None,
            cwd: None,
            git_branch: None,
            model: meta.model.clone(),
            reasoning_effort: meta.effort.clone(),
            thread_source: None,
            created_at: turns.first().and_then(|turn| turn.started_at).unwrap_or(0),
            updated_at: turns.last().and_then(|turn| turn.started_at).unwrap_or(0),
            tokens_used: None,
            archived: false,
            cli_version: meta.cli_version.clone(),
            agent_nickname: None,
            agent_role: None,
            parent_thread_id: None,
            forked_from: None,
        });
    summary.forked_from = origin.as_ref().map(|origin| origin.parent.clone());
    let fork = origin.map(|origin| SessionFork {
        parent_title: thread_row(homes, &origin.parent, &mut Vec::new())
            .map(|row| row.summary.title),
        parent_turns: origin
            .until
            .and_then(|until| parent_turns(homes, &origin.parent, until)),
        parent_thread_id: origin.parent,
    });
    let rollout_path = rollout.as_ref().map(|path| path.display().to_string());
    let meta = SessionMeta {
        model: meta.model.or_else(|| summary.model.clone()),
        reasoning_effort: meta.effort.or_else(|| summary.reasoning_effort.clone()),
        cli_version: meta.cli_version.or_else(|| summary.cli_version.clone()),
        originator: meta
            .originator
            .or_else(|| row.as_ref().and_then(|row| row.originator.clone())),
        sandbox: meta
            .sandbox
            .or_else(|| row.as_ref().and_then(|row| row.sandbox.clone())),
        approval_policy: meta
            .approval
            .or_else(|| row.as_ref().and_then(|row| row.approval.clone())),
        context_window: meta.context_window,
        git_sha: row.as_ref().and_then(|row| row.git_sha.clone()),
    };
    Ok(SessionTranscript {
        session: summary,
        meta,
        turns,
        items,
        source: source.to_string(),
        rollout_path,
        fork,
        notices,
    })
}

pub fn session_item(
    homes: &Homes,
    thread: &str,
    item_id: &str,
    cursor: Option<&str>,
) -> AppResult<AutomationRunActivity> {
    valid_thread(thread)?;
    let reference: ItemRef =
        serde_json::from_str(item_id).map_err(|_| AppError::invalid("Invalid session item"))?;
    let value = match reference {
        ItemRef::History { turn, item } => {
            let (path, conn) = run_history::history_database(homes, thread, &mut Vec::new())
                .ok_or_else(|| AppError::invalid("The indexed session is no longer available"))?;
            run_history::indexed_body(&conn, &path, thread, &turn, &item)?
        }
        ItemRef::Log { offset } => {
            let path = run_history::rollout_path(homes, thread)
                .ok_or_else(|| AppError::invalid("The session log is no longer available"))?;
            run_history::read_log_item(&path, offset)?
        }
        ItemRef::Saved { .. } => return Err(AppError::invalid("Invalid session item")),
    };
    let (details, text) = body(&value)?;
    run_activity::chunk(details, &text, cursor)
}
