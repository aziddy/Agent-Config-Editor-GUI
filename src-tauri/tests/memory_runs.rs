use agent_config_editor_lib::codex::memory_runs::{list_runs, output};
use agent_config_editor_lib::fsutil::Homes;
use agent_config_editor_lib::model::{
    ExtractionFilter as Filter,
    MemoryStore::{V1, V2},
};
use rusqlite::Connection;
use std::fs;

fn database(homes: &Homes, name: &str) -> Connection {
    let path = homes.codex_home.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "
        CREATE TABLE jobs (
            kind TEXT, job_key TEXT, status TEXT, started_at INTEGER, finished_at INTEGER,
            lease_until INTEGER, retry_at INTEGER, last_error TEXT, ownership_token TEXT,
            PRIMARY KEY (kind, job_key)
        );
        CREATE TABLE stage1_outputs (
            thread_id TEXT PRIMARY KEY, source_updated_at INTEGER, raw_memory TEXT,
            rollout_summary TEXT, rollout_slug TEXT, generated_at INTEGER,
            selected_for_phase2 INTEGER, selected_for_phase2_source_updated_at INTEGER
        );
    ",
    )
    .unwrap();
    db
}

#[test]
fn distinguishes_the_queue_from_the_previous_attempt_and_reads_output_on_demand() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let db = database(&homes, "memories_1.sqlite");
    db.execute_batch("
        INSERT INTO jobs VALUES
            ('memory_consolidate_global', 'global', 'pending', 20, 40, NULL, NULL, NULL, 'private-token'),
            ('memory_stage1', 'earlier', 'done', 1, 11, NULL, NULL, NULL, NULL),
            ('memory_stage1', 'newer', 'done', 45, 50, NULL, NULL, NULL, NULL),
            ('memory_stage1', 'empty', 'done', 60, 62, NULL, NULL, NULL, NULL),
            ('other', 'ignored', 'done', 80, 81, NULL, NULL, NULL, NULL);
        INSERT INTO stage1_outputs VALUES
            ('earlier', 1, 'A note', 'First summary', 'first_chat', 11, 1, 1),
            ('newer', 43, 'Revised note', 'New summary', NULL, 50, 1, 5);
    ").unwrap();
    let state = Connection::open(homes.codex_home.join("state_5.sqlite")).unwrap();
    state
        .execute_batch(
            "
        CREATE TABLE threads (id TEXT, name TEXT, title TEXT);
        INSERT INTO threads VALUES ('newer', 'Named chat', 'Private prompt');
    ",
        )
        .unwrap();
    let dir = homes.codex_home.join("memories");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("memory_summary.md"), "Current summary").unwrap();
    let path = homes.codex_home.join("memories_1.sqlite");
    let original = fs::read(&path).unwrap();

    let page = list_runs(&homes, V2, Filter::All, 0, "").unwrap().unwrap();
    assert_eq!(page.store, V1);
    assert_eq!(page.stores, [V1]);
    assert!(page
        .summary_path
        .as_deref()
        .unwrap()
        .ends_with("/memories/memory_summary.md"));
    assert!(page.memory_path.is_none());
    let job = page.consolidation.as_ref().unwrap();
    assert_eq!(job.status, "pending");
    assert_eq!((job.started_at, job.finished_at), (Some(20), Some(40)));
    assert!(!job.has_error);
    assert_eq!(page.total, 3);
    assert_eq!(page.selected_count, 2);
    assert!(page.extractions[0].generated_at.is_none());
    assert_eq!(page.extractions[1].title.as_deref(), Some("Named chat"));
    assert!(page.extractions[1].changed_since_selection);
    assert_eq!(page.extractions[2].title.as_deref(), Some("first chat"));
    assert!(!page.extractions[2].changed_since_selection);
    let serialized = serde_json::to_string(&page).unwrap();
    for private in [
        "private-token",
        "First summary",
        "Revised note",
        "Private prompt",
    ] {
        assert!(!serialized.contains(private));
    }
    let selected = list_runs(&homes, V1, Filter::Selected, 0, "")
        .unwrap()
        .unwrap();
    assert_eq!(selected.total, 2);
    assert!(selected.extractions.iter().all(|r| r.selected));
    for (search, expected) in [
        ("Named CHAT", "newer"),
        ("first ch", "earlier"),
        ("emp", "empty"),
    ] {
        let results = list_runs(&homes, V1, Filter::All, 0, search)
            .unwrap()
            .unwrap();
        assert_eq!(results.total, 1);
        assert_eq!(results.extractions[0].thread_id, expected);
    }
    let saved = output(&homes, V1, "newer", 50).unwrap().unwrap();
    assert_eq!(saved.summary, "New summary");
    assert_eq!(saved.raw_memory, "Revised note");
    assert!(output(&homes, V1, "newer", 11).unwrap().is_none());
    assert!(output(&homes, V2, "newer", 50).unwrap().is_none());
    assert_eq!(original, fs::read(path).unwrap());
}

#[test]
fn separates_stores_and_filters_active_expired_and_failed_attempts() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    database(&homes, "memories_1.sqlite");
    let v2 = database(&homes, "sqlite/memories_v2_1.sqlite");
    v2.execute_batch(
        "
        INSERT INTO jobs VALUES
            ('memory_stage1', 'stale', 'running', 100, NULL, 200, NULL, NULL, NULL),
            ('memory_stage1', 'busy', 'running', 300, NULL, unixepoch()+3600, NULL, NULL, NULL),
            ('memory_stage1', 'error', 'error', 400, 401, NULL, 500, 'private failure', NULL);
        INSERT INTO stage1_outputs VALUES ('busy', 40, '', 'Prior output', NULL, 50, 0, NULL);
    ",
    )
    .unwrap();
    let empty = list_runs(&homes, V1, Filter::All, 0, "").unwrap().unwrap();
    assert_eq!(empty.stores, [V1, V2]);
    assert_eq!(empty.total, 0);
    assert!(empty.consolidation.is_none());
    let failed = list_runs(&homes, V2, Filter::Failed, 0, "")
        .unwrap()
        .unwrap();
    assert_eq!(failed.total, 2);
    assert!(failed.extractions[0].job.has_error);
    assert_eq!(failed.extractions[0].job.retry_at, Some(500));
    assert_eq!(failed.extractions[1].job.status, "expired");
    assert!(!serde_json::to_string(&failed)
        .unwrap()
        .contains("private failure"));
    for filter in [Filter::Saved, Filter::Running] {
        let page = list_runs(&homes, V2, filter, 0, "").unwrap().unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.extractions[0].thread_id, "busy");
    }
    assert_eq!(
        output(&homes, V2, "busy", 50).unwrap().unwrap().summary,
        "Prior output"
    );
}

#[test]
fn paginates_legacy_jobs_with_tied_times_and_does_not_create_missing_files() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    assert!(list_runs(&homes, V1, Filter::All, 0, "").unwrap().is_none());
    assert!(!homes.codex_home.exists());
    let db = database(&homes, "state_5.sqlite");
    db.execute_batch("
        ALTER TABLE stage1_outputs DROP COLUMN selected_for_phase2_source_updated_at;
        WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<51)
        INSERT INTO jobs (kind, job_key, status, started_at) SELECT 'memory_stage1', printf('%02d',i), 'done', 1 FROM ids;
    ").unwrap();
    let first = list_runs(&homes, V1, Filter::All, 0, "").unwrap().unwrap();
    assert_eq!(first.total, 51);
    assert_eq!(first.extractions.len(), 50);
    assert_eq!(first.extractions[0].thread_id, "51");
    let lookup = list_runs(&homes, V1, Filter::All, 0, "01")
        .unwrap()
        .unwrap();
    assert_eq!(lookup.total, 1);
    assert_eq!(lookup.extractions[0].thread_id, "01");
    let next = list_runs(&homes, V1, Filter::All, 50, "").unwrap().unwrap();
    assert_eq!(next.extractions.len(), 1);
    assert_eq!(next.extractions[0].thread_id, "01");
    fs::write(homes.codex_home.join("memories_1.sqlite"), b"corrupt").unwrap();
    assert!(list_runs(&homes, V1, Filter::All, 0, "").is_err());
}

#[test]
#[ignore = "read-only smoke test against the local Codex home"]
fn local_memory_run_counts() {
    let homes = Homes::detect().unwrap();
    let Some(page) = list_runs(&homes, V1, Filter::All, 0, "").unwrap() else {
        println!("No local memory database");
        return;
    };
    println!(
        "{} extraction jobs, {} selected, consolidation present = {}",
        page.total,
        page.selected_count,
        page.consolidation.is_some()
    );
    assert!(page.extractions.len() <= page.page_size);
}
