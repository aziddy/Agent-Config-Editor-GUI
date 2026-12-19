//! Read-only SQLite helpers shared by Codex automation and memory history.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::fsutil::Homes;
use rusqlite::{Connection, OpenFlags};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub(super) fn db_error(error: rusqlite::Error, path: &Path) -> AppError {
    // SQLite errors contain schema/path information, never the selected row contents.
    AppError::new(ErrorCode::Io, format!("Cannot read Codex history: {error}")).with_path(path)
}

pub(super) fn open_read_only(path: &Path) -> AppResult<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| db_error(e, path))?;
    connection
        .busy_timeout(Duration::from_secs(1))
        .and_then(|()| connection.execute_batch("PRAGMA query_only = ON;"))
        .map_err(|e| db_error(e, path))?;
    Ok(connection)
}

pub(super) fn columns(connection: &Connection, table: &str) -> rusqlite::Result<HashSet<String>> {
    // All callers supply a fixed, internal table name.
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = statement.query_map([], |row| row.get(1))?;
    rows.collect()
}

pub(super) fn versioned_databases(homes: &Homes, prefix: &str) -> Vec<PathBuf> {
    databases_in(&homes.codex_home, prefix)
}

pub(super) fn databases_in(home: &Path, prefix: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for root in [home, &home.join("sqlite")] {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        let mut versions: Vec<_> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name();
                let version = name
                    .to_str()?
                    .strip_prefix(prefix)?
                    .strip_suffix(".sqlite")?
                    .parse::<u32>()
                    .ok()?;
                entry.path().is_file().then_some((version, entry.path()))
            })
            .collect();
        versions.sort_by_key(|entry| std::cmp::Reverse(entry.0));
        paths.extend(versions.into_iter().map(|(_, path)| path));
    }
    paths
}
