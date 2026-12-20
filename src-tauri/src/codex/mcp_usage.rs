//! Read-only MCP usage from Codex's indexed history (`thread_history_*.sqlite`).
//!
//! Every `mcpToolCall` item names its server and tool. ChatGPT connectors run through the
//! `codex_apps` server and record the connector in `appContext.appName`. Only those small fields
//! are extracted in SQL, so tool arguments and results never leave the database. Calls are cached
//! per thread until the thread's `updated_at` changes, so a refresh reads only active threads.

use super::history_db::{db_error, open_read_only, versioned_databases};
use super::sessions::threads_updated_since;
use crate::error::{AppError, AppResult};
use crate::fsutil::Homes;
use crate::model::{McpServerUsage, McpSessionUse, McpToolUsage, McpUsageReport};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

/// Longer windows would read most of a multi-gigabyte history on first use.
pub const MAX_DAYS: u32 = 90;
const DAY_MS: i64 = 86_400_000;
const RECENT_SESSIONS: usize = 5;
const TOP_TOOLS: usize = 30;

#[derive(Clone)]
struct Call {
    server: String,
    app: Option<String>,
    plugin: Option<String>,
    tool: String,
    failed: bool,
    write: bool,
    at: i64,
}

struct ThreadCalls {
    updated: i64,
    calls: Vec<Call>,
}

/// Per Codex home, then per thread.
type Cache = HashMap<PathBuf, HashMap<String, ThreadCalls>>;
static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();

const CALLS_SQL: &str = "SELECT json_extract(item_json, '$.server'), json_extract(item_json, '$.tool'), \
     json_extract(item_json, '$.status'), json_extract(item_json, '$.readOnlyHint'), \
     COALESCE(json_extract(item_json, '$.appContext.appName'), json_extract(item_json, '$.appName')), \
     json_extract(item_json, '$.pluginId'), json_type(item_json, '$.error'), created_at_ms \
     FROM thread_items WHERE thread_id = ?1 AND item_type = 'mcpToolCall' AND json_valid(item_json)";

fn failed_status(status: Option<&str>) -> bool {
    matches!(
        status.map(str::to_lowercase).as_deref(),
        Some("failed" | "declined" | "error" | "interrupted" | "cancelled")
    )
}

/// The thread's calls from the first history database that indexes it, or `None` if none does.
fn thread_calls(databases: &[(PathBuf, Connection)], thread: &str) -> AppResult<Option<Vec<Call>>> {
    for (path, conn) in databases {
        let indexed: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM thread_items WHERE thread_id = ?1)",
                [thread],
                |row| row.get(0),
            )
            .map_err(|e| db_error(e, path))?;
        if !indexed {
            continue;
        }
        let mut statement = conn
            .prepare_cached(CALLS_SQL)
            .map_err(|e| db_error(e, path))?;
        let rows = statement
            .query_map([thread], |row| {
                let status: Option<String> = row.get(2)?;
                let error: Option<String> = row.get(6)?;
                Ok(Call {
                    server: row
                        .get::<_, Option<String>>(0)?
                        .unwrap_or_else(|| "unknown".to_string()),
                    tool: row
                        .get::<_, Option<String>>(1)?
                        .unwrap_or_else(|| "tool".to_string()),
                    failed: failed_status(status.as_deref())
                        || error.is_some_and(|kind| kind != "null"),
                    write: row.get::<_, Option<i64>>(3)? == Some(0),
                    app: row
                        .get::<_, Option<String>>(4)?
                        .filter(|app| !app.is_empty()),
                    plugin: row.get::<_, Option<String>>(5)?.filter(|id| !id.is_empty()),
                    at: row.get::<_, Option<i64>>(7)?.unwrap_or(0),
                })
            })
            .map_err(|e| db_error(e, path))?;
        return rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map(Some)
            .map_err(|e| db_error(e, path));
    }
    Ok(None)
}

#[derive(Default)]
struct Group {
    plugin: Option<String>,
    calls: usize,
    failed: usize,
    writes: usize,
    last_used: i64,
    tools: HashMap<String, (usize, usize, usize)>,
    sessions: HashMap<String, (usize, i64)>,
}

/// MCP calls in the last `days` days, grouped by server and connector, busiest first.
pub fn mcp_usage(homes: &Homes, days: u32) -> AppResult<McpUsageReport> {
    if days == 0 || days > MAX_DAYS {
        return Err(AppError::invalid(format!(
            "Choose a window between 1 and {MAX_DAYS} days"
        )));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let since = now - i64::from(days) * DAY_MS;
    let mut report = McpUsageReport {
        days,
        since,
        sessions: 0,
        indexed_sessions: 0,
        servers: Vec::new(),
        available: false,
        warnings: Vec::new(),
    };
    let Some(threads) = threads_updated_since(homes, since, &mut report.warnings) else {
        return Ok(report);
    };
    let mut databases = Vec::new();
    for path in versioned_databases(homes, "thread_history_") {
        match open_read_only(&path) {
            Ok(conn) => databases.push((path, conn)),
            Err(error) => report.warnings.push(error.to_string()),
        }
    }
    if databases.is_empty() {
        report
            .warnings
            .push("Codex's indexed history was not found.".to_string());
        return Ok(report);
    }
    report.available = true;
    report.sessions = threads.len();

    let mut caches = CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| AppError::conflict("MCP usage cache is unavailable"))?;
    let cache = caches.entry(homes.codex_home.clone()).or_default();
    // Threads idle for longer than any window are never read again.
    cache.retain(|_, entry| entry.updated >= now - i64::from(MAX_DAYS) * DAY_MS);
    let mut groups: HashMap<(String, Option<String>), Group> = HashMap::new();
    for thread in &threads {
        let fresh = cache
            .get(&thread.thread_id)
            .is_some_and(|entry| entry.updated == thread.updated_at);
        if !fresh {
            match thread_calls(&databases, &thread.thread_id) {
                Ok(Some(calls)) => {
                    cache.insert(
                        thread.thread_id.clone(),
                        ThreadCalls {
                            updated: thread.updated_at,
                            calls,
                        },
                    );
                }
                // Not indexed yet; check again next time rather than caching the absence.
                Ok(None) => {
                    cache.remove(&thread.thread_id);
                }
                Err(error) => {
                    report.warnings.push(error.to_string());
                    break;
                }
            }
        }
        let Some(entry) = cache.get(&thread.thread_id) else {
            continue;
        };
        report.indexed_sessions += 1;
        for call in entry.calls.iter().filter(|call| call.at >= since) {
            let group = groups
                .entry((call.server.clone(), call.app.clone()))
                .or_default();
            group.plugin = group.plugin.take().or_else(|| call.plugin.clone());
            group.calls += 1;
            group.failed += usize::from(call.failed);
            group.writes += usize::from(call.write);
            group.last_used = group.last_used.max(call.at);
            let tool = group.tools.entry(call.tool.clone()).or_default();
            tool.0 += 1;
            tool.1 += usize::from(call.failed);
            tool.2 += usize::from(call.write);
            let session = group.sessions.entry(thread.thread_id.clone()).or_default();
            session.0 += 1;
            session.1 = session.1.max(call.at);
        }
    }
    drop(caches);

    let titles: HashMap<&str, &str> = threads
        .iter()
        .map(|thread| (thread.thread_id.as_str(), thread.title.as_str()))
        .collect();
    report.servers = groups
        .into_iter()
        .map(|((server, app), group)| {
            let mut tools: Vec<McpToolUsage> = group
                .tools
                .into_iter()
                .map(|(name, (calls, failed, writes))| McpToolUsage {
                    name,
                    calls,
                    failed,
                    writes,
                })
                .collect();
            tools.sort_by(|a, b| b.calls.cmp(&a.calls).then_with(|| a.name.cmp(&b.name)));
            tools.truncate(TOP_TOOLS);
            let sessions = group.sessions.len();
            let mut recent: Vec<McpSessionUse> = group
                .sessions
                .into_iter()
                .map(|(thread_id, (calls, last_used))| McpSessionUse {
                    title: titles
                        .get(thread_id.as_str())
                        .map(|title| title.to_string())
                        .unwrap_or_else(|| thread_id.clone()),
                    thread_id,
                    calls,
                    last_used,
                })
                .collect();
            recent.sort_by_key(|session| std::cmp::Reverse(session.last_used));
            recent.truncate(RECENT_SESSIONS);
            McpServerUsage {
                server,
                app,
                plugin_id: group.plugin,
                calls: group.calls,
                failed: group.failed,
                writes: group.writes,
                sessions,
                last_used: group.last_used,
                tools,
                recent,
            }
        })
        .collect();
    report.servers.sort_by(|a, b| {
        b.calls
            .cmp(&a.calls)
            .then_with(|| a.server.cmp(&b.server))
            .then_with(|| a.app.cmp(&b.app))
    });
    Ok(report)
}
