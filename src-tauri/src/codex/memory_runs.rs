//! On-demand view of Codex's memory jobs. See codex-rs/state/src/runtime/memories.rs
//! (0.180.0). Jobs are overwritten on the next attempt, not appended to a log.

use super::consolidations::Consolidations;
use super::history_db::{columns, databases_in, db_error, open_read_only};
use crate::error::AppResult;
use crate::fsutil::{display, Homes};
use crate::model::{
    ConsolidationStatus, ExtractionFilter, MemoryExtraction, MemoryJob, MemoryOutput,
    MemoryRunPage, MemoryStore,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::path::{Path, PathBuf};

const PAGE_SIZE: usize = 50;

fn sqlite_home(homes: &Homes) -> PathBuf {
    // Never follow the real CLI's override (or a copied config's absolute paths) in ACE_HOME.
    if !homes.sandbox {
        if let Some(path) = std::env::var_os("CODEX_SQLITE_HOME").filter(|s| !s.is_empty()) {
            return PathBuf::from(path);
        }
        if let Ok((_, _, config)) = super::settings::read_document(homes) {
            if let Some(path) = config.get("sqlite_home").and_then(|item| item.as_str()) {
                let path = homes.expand_tilde(path);
                if path.is_absolute() {
                    return path;
                }
            }
        }
    }
    homes.codex_home.clone()
}

fn database(root: &Path, store: MemoryStore) -> AppResult<Option<PathBuf>> {
    let prefix = match store {
        MemoryStore::V1 => "memories_",
        MemoryStore::V2 => "memories_v2_",
    };
    let path = databases_in(root, prefix).into_iter().next();
    if path.is_some() || store == MemoryStore::V2 {
        return Ok(path);
    }

    // Before the database split, memory jobs lived alongside threads.
    if let Some(path) = databases_in(root, "state_").into_iter().next() {
        let conn = open_read_only(&path)?;
        if !columns(&conn, "stage1_outputs")
            .map_err(|e| db_error(e, &path))?
            .is_empty()
        {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

// Do not return worker IDs, ownership tokens or free-form provider errors.
const JOB_FIELDS: &str = "
    CASE WHEN j.status = 'running' AND j.lease_until <= unixepoch()
        THEN 'expired' ELSE j.status END AS status,
    j.started_at, j.finished_at, j.retry_at, j.last_error IS NOT NULL AS has_error";

fn job(row: &Row<'_>) -> rusqlite::Result<MemoryJob> {
    Ok(MemoryJob {
        status: row.get("status")?,
        started_at: row.get("started_at")?,
        finished_at: row.get("finished_at")?,
        retry_at: row.get("retry_at")?,
        has_error: row.get("has_error")?,
    })
}

// Only use display names. The threads.title field can hold an entire user prompt.
// The state DB is optional and opened separately so it is also strictly read-only.
fn chat_database(root: &Path) -> Option<Connection> {
    let path = databases_in(root, "state_").into_iter().next()?;
    open_read_only(&path).ok()
}

struct ChatSearch<'a> {
    text: &'a str,
    matching_ids: Option<String>,
}

impl<'a> ChatSearch<'a> {
    fn new(text: &'a str, state: Option<&Connection>) -> Self {
        let text = text.trim();
        let matching_ids = state.filter(|_| !text.is_empty()).and_then(|db| {
            db.query_row(
                "SELECT json_group_array(id) FROM threads WHERE instr(lower(name), lower(?1)) > 0",
                [text],
                |row| row.get(0),
            )
            .ok()
        });
        Self { text, matching_ids }
    }
}

fn add_chat_names(conn: &Connection, runs: &mut [MemoryExtraction]) {
    let Ok(mut statement) = conn.prepare("SELECT substr(name, 1, 160) FROM threads WHERE id = ?1")
    else {
        return;
    };
    for run in runs {
        if let Ok(Some(name)) =
            statement.query_row([&run.thread_id], |row| row.get::<_, Option<String>>(0))
        {
            if !name.trim().is_empty() {
                run.title = Some(name);
            }
        }
    }
}

pub(super) fn store_database(homes: &Homes, store: MemoryStore) -> AppResult<Option<PathBuf>> {
    database(&sqlite_home(homes), store)
}

fn consolidation_job(tx: &Connection) -> rusqlite::Result<(Option<MemoryJob>, usize)> {
    let consolidation = tx
        .query_row(
            &format!(
                "SELECT {JOB_FIELDS} FROM jobs j
                      WHERE j.kind = 'memory_consolidate_global' AND j.job_key = 'global'"
            ),
            [],
            job,
        )
        .optional()?;
    let selected_count = tx.query_row(
        "SELECT count(*) FROM stage1_outputs WHERE selected_for_phase2 = 1",
        [],
        |r| r.get(0),
    )?;
    Ok((consolidation, selected_count))
}

/// Background checks read just job metadata and the selection count, never chat names or bodies.
pub fn observe_stores(homes: &Homes, history: &Consolidations) {
    let root = sqlite_home(homes);
    for store in [MemoryStore::V1, MemoryStore::V2] {
        let Ok(Some(path)) = database(&root, store) else {
            continue;
        };
        let Ok(mut conn) = open_read_only(&path) else {
            continue;
        };
        let Ok(tx) = conn.transaction() else { continue };
        if let Ok((Some(job), count)) = consolidation_job(&tx) {
            history.observe(&path, &job, count);
        }
    }
}

pub fn list_runs(
    homes: &Homes,
    history: &Consolidations,
    preferred: MemoryStore,
    filter: ExtractionFilter,
    offset: u32,
    search: &str,
) -> AppResult<Option<MemoryRunPage>> {
    let root = sqlite_home(homes);
    let mut sources = Vec::new();
    for store in [MemoryStore::V1, MemoryStore::V2] {
        if let Some(path) = database(&root, store)? {
            sources.push((store, path));
        }
    }
    let Some((store, path)) = sources
        .iter()
        .find(|(s, _)| *s == preferred)
        .or(sources.first())
    else {
        return Ok(None);
    };
    let stores = sources.iter().map(|(s, _)| *s).collect();
    let state = chat_database(&root);
    let search = ChatSearch::new(search, state.as_ref());
    let mut conn = open_read_only(path)?;
    let tx = conn.transaction().map_err(|e| db_error(e, path))?;
    let mut page = read_page(&tx, homes, *store, stores, filter, offset, search)
        .map_err(|e| db_error(e, path))?;
    if let Some(job) = &page.consolidation {
        history.observe(path, job, page.selected_count);
    }
    page.history = history.view(path);
    if let Some(finish) = page
        .history
        .runs
        .iter()
        .find(|r| r.status == ConsolidationStatus::Done)
        .and_then(|r| r.finished_at)
    {
        page.saved_since_success = Some(
            tx.query_row(
                "SELECT count(*) FROM stage1_outputs WHERE generated_at > ?1",
                [finish],
                |row| row.get(0),
            )
            .map_err(|e| db_error(e, path))?,
        );
    }
    drop(tx);
    if let Some(state) = state {
        add_chat_names(&state, &mut page.extractions);
    }
    Ok(Some(page))
}

fn read_page(
    tx: &Connection,
    homes: &Homes,
    store: MemoryStore,
    stores: Vec<MemoryStore>,
    filter: ExtractionFilter,
    offset: u32,
    search: ChatSearch<'_>,
) -> rusqlite::Result<MemoryRunPage> {
    let (consolidation, selected_count) = consolidation_job(tx)?;
    let condition = match filter {
        ExtractionFilter::All => "1",
        ExtractionFilter::Saved => "o.generated_at IS NOT NULL",
        ExtractionFilter::Selected => "o.selected_for_phase2 = 1",
        ExtractionFilter::Failed => {
            "j.status = 'error' OR (j.status = 'running' AND j.lease_until <= unixepoch())"
        }
        ExtractionFilter::Running => {
            "j.status = 'running' AND (j.lease_until IS NULL OR j.lease_until > unixepoch())"
        }
    };
    let from = format!(
        "FROM jobs j LEFT JOIN stage1_outputs o ON o.thread_id = j.job_key
         WHERE j.kind = 'memory_stage1' AND ({condition})
           AND (?1 = '' OR instr(lower(j.job_key), lower(?1)) > 0
                OR instr(lower(replace(o.rollout_slug, '_', ' ')), lower(?1)) > 0
                OR j.job_key IN (SELECT value FROM json_each(?2)))"
    );
    let total = tx.query_row(
        &format!("SELECT count(*) {from}"),
        params![search.text, search.matching_ids],
        |r| r.get(0),
    )?;
    let fields = columns(tx, "stage1_outputs")?;
    let changed = if fields.contains("selected_for_phase2_source_updated_at") {
        "o.selected_for_phase2_source_updated_at <> o.source_updated_at"
    } else {
        "0"
    };
    let mut statement = tx.prepare(&format!(
        "SELECT {JOB_FIELDS}, j.job_key, substr(o.rollout_slug, 1, 160) AS slug, o.generated_at,
                coalesce(o.selected_for_phase2, 0) AS selected, coalesce({changed}, 0) AS changed
         {from} ORDER BY j.started_at DESC, j.job_key DESC LIMIT ?3 OFFSET ?4"
    ))?;
    let rows = statement.query_map(
        params![search.text, search.matching_ids, PAGE_SIZE, offset],
        |r| {
            let slug: Option<String> = r.get("slug")?;
            let selected = r.get("selected")?;
            Ok(MemoryExtraction {
                job: job(r)?,
                thread_id: r.get("job_key")?,
                title: slug.map(|s| s.replace('_', " ")),
                generated_at: r.get("generated_at")?,
                selected,
                changed_since_selection: selected && r.get("changed")?,
            })
        },
    )?;
    let extractions = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    let dir = homes.codex_home.join(match store {
        MemoryStore::V1 => "memories",
        MemoryStore::V2 => "memories_v2",
    });
    let artifact = |file: &str| {
        let path = dir.join(file);
        path.is_file().then(|| display(&path))
    };
    Ok(MemoryRunPage {
        store,
        stores,
        consolidation,
        history: Default::default(),
        saved_since_success: None,
        selected_count,
        summary_path: artifact("memory_summary.md"),
        memory_path: artifact("MEMORY.md"),
        extractions,
        total,
        page_size: PAGE_SIZE,
    })
}

/// Only read the selected output, and never substitute a newer extraction for the one clicked.
pub fn output(
    homes: &Homes,
    store: MemoryStore,
    thread_id: &str,
    generated_at: i64,
) -> AppResult<Option<MemoryOutput>> {
    let Some(path) = database(&sqlite_home(homes), store)? else {
        return Ok(None);
    };
    open_read_only(&path)?
        .query_row(
            "SELECT rollout_summary, raw_memory FROM stage1_outputs
             WHERE thread_id = ?1 AND generated_at = ?2",
            params![thread_id, generated_at],
            |r| {
                Ok(MemoryOutput {
                    summary: r.get(0)?,
                    raw_memory: r.get(1)?,
                })
            },
        )
        .optional()
        .map_err(|e| db_error(e, &path))
}
