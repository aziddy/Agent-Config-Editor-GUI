use agent_config_editor_lib::codex::consolidations::Consolidations;
use agent_config_editor_lib::codex::memory_runs::{list_runs, observe_stores, output};
use agent_config_editor_lib::fsutil::{mode_of, BackupStore, Homes};
use agent_config_editor_lib::model::{
    ConsolidationStatus as Status, ExtractionFilter as Filter,
    MemoryStore::{V1, V2},
};
use agent_config_editor_lib::{actions, writeplan};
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
    let history = Consolidations::new(&homes, temp.path());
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

    let page = list_runs(&homes, &history, V2, Filter::All, 0, "")
        .unwrap()
        .unwrap();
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
    assert_eq!(page.history.runs.len(), 1);
    assert_eq!(page.history.runs[0].status, Status::Done);
    assert_eq!(page.history.runs[0].selected_count, Some(2));
    assert_eq!(page.saved_since_success, Some(1));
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
    let selected = list_runs(&homes, &history, V1, Filter::Selected, 0, "")
        .unwrap()
        .unwrap();
    assert_eq!(selected.total, 2);
    assert!(selected.extractions.iter().all(|r| r.selected));
    for (search, expected) in [
        ("Named CHAT", "newer"),
        ("first ch", "earlier"),
        ("emp", "empty"),
    ] {
        let results = list_runs(&homes, &history, V1, Filter::All, 0, search)
            .unwrap()
            .unwrap();
        assert_eq!(results.total, 1);
        assert_eq!(results.saved_since_success, Some(1));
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
fn observes_both_stores_and_tracks_attempts_through_queue_changes_and_missed_results() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let history = Consolidations::new(&homes, temp.path());
    let db = database(&homes, "memories_1.sqlite");
    let other = database(&homes, "memories_v2_1.sqlite");
    let page = |store| {
        list_runs(&homes, &history, store, Filter::All, 0, "")
            .unwrap()
            .unwrap()
    };
    db.execute_batch("INSERT INTO jobs (kind, job_key, status) VALUES ('memory_consolidate_global', 'global', 'pending')").unwrap();
    assert!(page(V1).history.runs.is_empty());
    assert_eq!(page(V1).saved_since_success, None);
    db.execute_batch("UPDATE jobs SET status='running', started_at=10")
        .unwrap();
    other.execute_batch("INSERT INTO jobs VALUES ('memory_consolidate_global', 'global', 'done', 10, 15, NULL, NULL, NULL, NULL)").unwrap();
    observe_stores(&homes, &history);
    other
        .execute_batch("UPDATE jobs SET status='running', started_at=30, finished_at=NULL")
        .unwrap();
    let second = page(V2);
    assert_eq!(second.history.runs.len(), 2);
    assert_eq!(second.history.runs[1].finished_at, Some(15));

    assert_eq!(page(V1).history.runs[0].status, Status::Running);
    assert!(!page(V1).history.unsaved);
    db.execute_batch("UPDATE jobs SET status='done', finished_at=20")
        .unwrap();
    observe_stores(&homes, &history);
    db.execute_batch("UPDATE jobs SET status='pending'")
        .unwrap();
    observe_stores(&homes, &history);
    db.execute_batch("UPDATE jobs SET status='error', started_at=30, finished_at=35, last_error='private failure', retry_at=45").unwrap();
    let failed = page(V1);
    assert_eq!(failed.consolidation.unwrap().retry_at, Some(45));
    assert_eq!(failed.history.runs[0].status, Status::Error);
    assert_eq!(failed.history.runs.len(), 2);
    db.execute_batch("UPDATE jobs SET status='pending', retry_at=NULL")
        .unwrap();
    let queued = page(V1);
    assert_eq!(queued.history.runs, failed.history.runs);
    assert_eq!(queued.history.runs[1].finished_at, Some(20));
    assert_eq!(queued.saved_since_success, Some(0));
    db.execute_batch(
        "UPDATE jobs SET status='running', started_at=40, finished_at=NULL, last_error=NULL",
    )
    .unwrap();
    observe_stores(&homes, &history);
    db.execute_batch("UPDATE jobs SET status='done', started_at=50, finished_at=60")
        .unwrap();
    let last = page(V1);
    assert_eq!(
        last.history
            .runs
            .iter()
            .map(|row| row.status)
            .collect::<Vec<_>>(),
        [Status::Done, Status::Unknown, Status::Error, Status::Done]
    );
    assert!(last.history.unsaved);
    assert!(!temp.path().join(".ace").exists());
}

#[test]
fn saves_only_finished_metadata_after_review_and_reloads_without_duplicate_runs() {
    let temp = tempfile::tempdir().unwrap();
    let mut homes = Homes::for_test(temp.path());
    homes.allow_project_writes = false;
    let history = Consolidations::new(&homes, temp.path());
    let db = database(&homes, "memories_1.sqlite");
    db.execute_batch("
        INSERT INTO jobs VALUES ('memory_consolidate_global','global','pending',10,20,NULL,NULL,NULL,'private token');
        INSERT INTO stage1_outputs VALUES ('private id',1,'private notes','private summary',NULL,3,1,1);").unwrap();
    observe_stores(&homes, &history);
    let plan = actions::plan_save_consolidations(&homes, &history, V1).unwrap();
    let path = std::path::Path::new(&plan.path);
    assert!(path.starts_with(
        temp.path()
            .canonicalize()
            .unwrap()
            .join(".ace/consolidations")
    ));
    assert!(!path.exists());
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(plan.new_text.as_ref().unwrap()).unwrap(),
        serde_json::json!([{"startedAt":10, "finishedAt":20, "status":"done", "selectedCount":1}])
    );
    let backups = BackupStore::new(temp.path().join("backups"), 1);
    let ctx = writeplan::ApplyCtx {
        homes: &homes,
        backups: &backups,
        on_written: &|_| {},
    };
    writeplan::apply(&ctx, &plan).unwrap();
    assert_eq!(mode_of(&fs::metadata(path).unwrap()), 0o600);
    db.execute_batch("DELETE FROM stage1_outputs").unwrap();
    let reloaded = Consolidations::new(&homes, temp.path());
    let page = || {
        list_runs(&homes, &reloaded, V1, Filter::All, 0, "")
            .unwrap()
            .unwrap()
    };
    let same = page();
    assert_eq!(same.history.runs.len(), 1);
    assert_eq!(same.history.runs[0].selected_count, Some(1));
    assert!(!same.history.unsaved);
    db.execute_batch("UPDATE jobs SET status='pending', started_at=30, finished_at=40, last_error='private reason'").unwrap();
    assert_eq!(page().history.runs[0].status, Status::Error);
    db.execute_batch(
        "UPDATE jobs SET status='running', started_at=50, finished_at=NULL, last_error=NULL",
    )
    .unwrap();
    assert_eq!(page().history.runs.len(), 3);
    let update = actions::plan_save_consolidations(&homes, &reloaded, V1).unwrap();
    assert!(update.base_hash.is_some());
    assert!(!update.unified_diff.contains("private reason"));
    assert!(!update.new_text.as_ref().unwrap().contains("private"));
    writeplan::apply(&ctx, &update).unwrap();
    let saved: Vec<serde_json::Value> =
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(saved.len(), 2);
    assert_eq!(saved[0]["status"], "error");
    assert!(!page().history.unsaved);
    let mut readonly = homes.clone();
    readonly.read_only = true;
    assert!(actions::plan_save_consolidations(&readonly, &reloaded, V1).is_err());
    fs::write(path, "damaged").unwrap();
    assert!(writeplan::apply(&ctx, &update).is_err());
    let damaged = page();
    assert!(damaged.history.warning.is_some());
    assert_eq!(damaged.history.runs[0].status, Status::Running);
    assert!(!damaged.history.unsaved);
    assert!(actions::plan_save_consolidations(&homes, &reloaded, V1).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "damaged");
}

#[test]
fn separates_stores_and_filters_active_expired_and_failed_attempts() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let history = Consolidations::new(&homes, temp.path());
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
    let empty = list_runs(&homes, &history, V1, Filter::All, 0, "")
        .unwrap()
        .unwrap();
    assert_eq!(empty.stores, [V1, V2]);
    assert_eq!(empty.total, 0);
    assert!(empty.consolidation.is_none());
    let failed = list_runs(&homes, &history, V2, Filter::Failed, 0, "")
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
        let page = list_runs(&homes, &history, V2, filter, 0, "")
            .unwrap()
            .unwrap();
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
    let history = Consolidations::new(&homes, temp.path());
    assert!(list_runs(&homes, &history, V1, Filter::All, 0, "")
        .unwrap()
        .is_none());
    assert!(!homes.codex_home.exists());
    let db = database(&homes, "state_5.sqlite");
    db.execute_batch("
        ALTER TABLE stage1_outputs DROP COLUMN selected_for_phase2_source_updated_at;
        WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<51)
        INSERT INTO jobs (kind, job_key, status, started_at) SELECT 'memory_stage1', printf('%02d',i), 'done', 1 FROM ids;
    ").unwrap();
    let first = list_runs(&homes, &history, V1, Filter::All, 0, "")
        .unwrap()
        .unwrap();
    assert_eq!(first.total, 51);
    assert_eq!(first.extractions.len(), 50);
    assert_eq!(first.extractions[0].thread_id, "51");
    let lookup = list_runs(&homes, &history, V1, Filter::All, 0, "01")
        .unwrap()
        .unwrap();
    assert_eq!(lookup.total, 1);
    assert_eq!(lookup.extractions[0].thread_id, "01");
    let next = list_runs(&homes, &history, V1, Filter::All, 50, "")
        .unwrap()
        .unwrap();
    assert_eq!(next.extractions.len(), 1);
    assert_eq!(next.extractions[0].thread_id, "01");
    fs::write(homes.codex_home.join("memories_1.sqlite"), b"corrupt").unwrap();
    assert!(list_runs(&homes, &history, V1, Filter::All, 0, "").is_err());
}

#[test]
#[ignore = "read-only smoke test against the local Codex home"]
fn local_memory_run_counts() {
    let homes = Homes::detect().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let history = Consolidations::new(&homes, temp.path());
    let Some(page) = list_runs(&homes, &history, V1, Filter::All, 0, "").unwrap() else {
        println!("No local memory database");
        return;
    };
    println!(
        "{} extraction jobs, {} selected, {} consolidation attempts observed, saved since success = {:?}",
        page.total,
        page.selected_count,
        page.history.runs.len(),
        page.saved_since_success
    );
    assert!(page.extractions.len() <= page.page_size);
}
