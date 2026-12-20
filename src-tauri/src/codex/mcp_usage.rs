//! Read-only MCP usage from Codex's indexed history (`thread_history_*.sqlite`).
//!
//! Every `mcpToolCall` item names its server and tool. ChatGPT connectors run through the
//! `codex_apps` server and record the connector in `appContext.appName`. Only those small fields
//! are extracted in SQL, so tool arguments and results never leave the database. Calls are cached
//! per thread until the thread's `updated_at` changes, so a refresh reads only active threads.
//! Grouping across agents happens in [`crate::mcp_usage`].

use super::history_db::{db_error, open_read_only, versioned_databases};
use super::sessions::threads_updated_since;
use crate::error::{AppError, AppResult};
use crate::fsutil::Homes;
use crate::mcp_usage::{Call, Tally, DAY_MS, MAX_DAYS};
use crate::model::{Agent, McpUsageSource};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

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

/// Feeds calls from Codex threads updated since `since` into `tally`.
pub(crate) fn collect(
    homes: &Homes,
    since: i64,
    now: i64,
    tally: &mut Tally,
    warnings: &mut Vec<String>,
) -> AppResult<McpUsageSource> {
    let mut source = McpUsageSource {
        agent: Agent::Codex,
        available: false,
        sessions: 0,
        read_sessions: 0,
        oldest: None,
    };
    let Some(threads) = threads_updated_since(homes, since, warnings) else {
        return Ok(source);
    };
    let mut databases = Vec::new();
    for path in versioned_databases(homes, "thread_history_") {
        match open_read_only(&path) {
            Ok(conn) => databases.push((path, conn)),
            Err(error) => warnings.push(error.to_string()),
        }
    }
    if databases.is_empty() {
        warnings.push("Codex's indexed history was not found.".to_string());
        return Ok(source);
    }
    source.available = true;
    source.sessions = threads.len();

    let mut caches = CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| AppError::conflict("MCP usage cache is unavailable"))?;
    let cache = caches.entry(homes.codex_home.clone()).or_default();
    // Threads idle for longer than any window are never read again.
    cache.retain(|_, entry| entry.updated >= now - i64::from(MAX_DAYS) * DAY_MS);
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
                    warnings.push(error.to_string());
                    break;
                }
            }
        }
        let Some(entry) = cache.get(&thread.thread_id) else {
            continue;
        };
        source.read_sessions += 1;
        if entry.calls.is_empty() {
            continue;
        }
        for call in &entry.calls {
            tally.add(Agent::Codex, &thread.thread_id, call);
        }
        tally.describe(
            Agent::Codex,
            &thread.thread_id,
            thread.title.clone(),
            thread.cwd.clone(),
            None,
        );
    }
    Ok(source)
}
