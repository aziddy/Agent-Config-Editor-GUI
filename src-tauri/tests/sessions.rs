use agent_config_editor_lib::codex::sessions::{list_sessions, session, session_item};
use agent_config_editor_lib::fsutil::{sha256_hex, Homes};
use agent_config_editor_lib::model::{SessionItem, SessionItemKind, SessionTranscript};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;
use tempfile::TempDir;

const THREADS: &str = "CREATE TABLE threads (
    id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER,
    created_at_ms INTEGER, updated_at_ms INTEGER, source TEXT, cwd TEXT, title TEXT, name TEXT,
    first_user_message TEXT, preview TEXT, tokens_used INTEGER, archived INTEGER DEFAULT 0,
    git_sha TEXT, git_branch TEXT, cli_version TEXT, model TEXT, reasoning_effort TEXT,
    agent_nickname TEXT, agent_role TEXT, thread_source TEXT, originator TEXT,
    sandbox_policy TEXT, approval_mode TEXT, attached_thread_parent_id TEXT
);
CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT);";

const HISTORY: &str = "CREATE TABLE thread_items (
    thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
    rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, item_json TEXT NOT NULL,
    item_type TEXT NOT NULL DEFAULT '', updated_at_ordinal INTEGER NOT NULL DEFAULT 0,
    started_at_ms INTEGER, completed_at_ms INTEGER, PRIMARY KEY (thread_id, turn_id, item_id)
);
CREATE TABLE thread_turns (
    thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, rollout_ordinal INTEGER NOT NULL,
    status TEXT NOT NULL, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER,
    final_agent_item_id TEXT, PRIMARY KEY (thread_id, turn_id)
);";

struct Fixture {
    _temp: TempDir,
    homes: Homes,
    state: Connection,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let homes = Homes::for_test(temp.path());
        fs::create_dir_all(homes.codex_home.join("sessions/2026/12/18")).unwrap();
        let state = Connection::open(homes.codex_home.join("state_5.sqlite")).unwrap();
        state.execute_batch(THREADS).unwrap();
        Self {
            _temp: temp,
            homes,
            state,
        }
    }

    fn thread(&self, id: &str, updated_ms: i64, source: &str, extra: &[(&str, &str)]) {
        self.state
            .execute(
                "INSERT INTO threads (id, created_at, updated_at, created_at_ms, updated_at_ms, thread_source, title, cwd, model, reasoning_effort, cli_version) VALUES (?1, ?2, ?2, ?3, ?3, ?4, ?5, '/work/repo', 'gpt-test', 'high', '0.179.0')",
                params![id, updated_ms / 1000, updated_ms, source, format!("Session {id}")],
            )
            .unwrap();
        for (column, value) in extra {
            self.state
                .execute(
                    &format!("UPDATE threads SET {column} = ?1 WHERE id = ?2"),
                    params![value, id],
                )
                .unwrap();
        }
    }

    fn history(&self) -> Connection {
        let db = Connection::open(self.homes.codex_home.join("thread_history_1.sqlite")).unwrap();
        db.execute_batch(HISTORY).unwrap();
        db
    }

    fn rollout(&self, thread: &str, lines: &[String]) -> PathBuf {
        let path = self.homes.codex_home.join(format!(
            "sessions/2026/12/18/rollout-2026-12-18T20-29-30-{thread}.jsonl"
        ));
        fs::write(&path, lines.join("")).unwrap();
        path
    }

    /// Writes only the `.jsonl.zst` copy, as Codex leaves it, with each part as its own frame.
    fn compressed_rollout(&self, thread: &str, parts: &[&[String]]) -> PathBuf {
        let path = self.homes.codex_home.join(format!(
            "sessions/2026/12/18/rollout-2026-12-18T20-29-30-{thread}.jsonl.zst"
        ));
        let mut bytes = Vec::new();
        for part in parts {
            bytes.extend(zstd::encode_all(part.join("").as_bytes(), 3).unwrap());
        }
        fs::write(&path, bytes).unwrap();
        path
    }
}

fn line(value: Value) -> String {
    format!("{value}\n")
}

fn record(kind: &str, payload: Value) -> String {
    line(
        json!({"timestamp": "2026-12-19T02:29:43.555Z", "ordinal": 0, "type": kind, "payload": payload}),
    )
}

fn item_event(turn: &str, item: Value, started: i64, completed: i64) -> String {
    record(
        "event_msg",
        json!({"type": "item_completed", "turn_id": turn, "started_at_ms": started, "completed_at_ms": completed, "item": item}),
    )
}

fn indexed(
    db: &Connection,
    thread: &str,
    turn: &str,
    ordinal: i64,
    value: Value,
    span: (i64, i64),
) {
    db.execute(
        "INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_json, item_type, started_at_ms, completed_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            thread,
            turn,
            value["id"].as_str().unwrap(),
            ordinal,
            span.0,
            value.to_string(),
            value["type"].as_str().unwrap(),
            span.0,
            span.1,
        ],
    )
    .unwrap();
}

fn kinds(transcript: &SessionTranscript) -> Vec<SessionItemKind> {
    transcript.items.iter().map(|item| item.kind).collect()
}

fn find(transcript: &SessionTranscript, kind: SessionItemKind) -> &SessionItem {
    transcript
        .items
        .iter()
        .find(|item| item.kind == kind)
        .unwrap()
}

#[test]
fn lists_newest_first_hides_subagents_and_pages() {
    let f = Fixture::new();
    for n in 0..105 {
        f.thread(&format!("user-{n:03}"), 1_000_000 + n * 1000, "user", &[]);
    }
    f.thread(
        "child",
        9_000_000,
        "subagent",
        &[("agent_nickname", "Gauss")],
    );
    f.state
        .execute(
            "INSERT INTO thread_spawn_edges VALUES ('user-104', 'child', 'completed')",
            [],
        )
        .unwrap();
    f.thread("guardian", 9_000_001, "guardian_review", &[]);
    f.thread(
        "legacy-child",
        9_000_002,
        "",
        &[("source", "{\"subagent\":\"review\"}")],
    );
    f.thread("old-archive", 9_000_003, "user", &[("archived", "1")]);
    f.thread(
        "percent",
        500,
        "user",
        &[
            ("name", "Fix 100% CPU"),
            ("first_user_message", "why\nis it slow"),
        ],
    );

    let first = list_sessions(&f.homes, "", false, false, None).unwrap();
    assert!(first.available);
    assert_eq!(first.sessions.len(), 100);
    assert_eq!(first.sessions[0].thread_id, "user-104");
    assert_eq!(first.sessions[0].updated_at, 1_104_000);
    assert_eq!(first.sessions[0].cwd.as_deref(), Some("/work/repo"));
    // A thread inserted after the first page must not shift the second page.
    f.thread("newer", 10_000_000, "user", &[]);
    let second = list_sessions(&f.homes, "", false, false, first.next_cursor.as_deref()).unwrap();
    let ids: Vec<_> = second
        .sessions
        .iter()
        .map(|s| s.thread_id.as_str())
        .collect();
    assert_eq!(
        ids,
        ["user-004", "user-003", "user-002", "user-001", "user-000", "percent"]
    );
    assert!(second.next_cursor.is_none());
    let percent = second.sessions.last().unwrap();
    assert_eq!(percent.title, "Fix 100% CPU");
    assert_eq!(percent.preview.as_deref(), Some("why is it slow"));

    let all = list_sessions(&f.homes, "", false, true, None).unwrap();
    let child = all
        .sessions
        .iter()
        .find(|s| s.thread_id == "child")
        .unwrap();
    assert_eq!(child.parent_thread_id.as_deref(), Some("user-104"));
    assert_eq!(child.agent_nickname.as_deref(), Some("Gauss"));
    let legacy = all
        .sessions
        .iter()
        .find(|s| s.thread_id == "legacy-child")
        .unwrap();
    assert_eq!(legacy.thread_source.as_deref(), Some("subagent"));
    assert!(all.sessions.iter().any(|s| s.thread_id == "guardian"));
    assert!(!all.sessions.iter().any(|s| s.thread_id == "old-archive"));

    let archived = list_sessions(&f.homes, "", true, false, None).unwrap();
    assert_eq!(archived.sessions.len(), 1);
    assert!(archived.sessions[0].archived);

    // LIKE wildcards in the query are literal.
    let search = list_sessions(&f.homes, "0% c", false, false, None).unwrap();
    assert_eq!(search.sessions.len(), 1);
    assert_eq!(search.sessions[0].thread_id, "percent");
    assert!(list_sessions(&f.homes, "_", false, false, None)
        .unwrap()
        .sessions
        .is_empty());
    assert_eq!(
        list_sessions(&f.homes, "user-10", false, false, None)
            .unwrap()
            .sessions
            .len(),
        5
    );
    assert!(list_sessions(&f.homes, "", false, false, Some("nonsense")).is_err());
}

#[test]
fn missing_state_database_is_unavailable_not_an_error() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let page = list_sessions(&homes, "", false, false, None).unwrap();
    assert!(!page.available);
    assert!(page.sessions.is_empty());
    assert!(session(&homes, "no-such-thread").is_err());
}

#[test]
fn reads_indexed_history_with_turns_usage_and_bodies() {
    let f = Fixture::new();
    let thread = "01a00000-0000-7000-8000-000000000001";
    f.thread(
        thread,
        1_797_650_000_000,
        "user",
        &[
            ("git_branch", "me/xyz-1234"),
            ("git_sha", "abc123"),
            ("sandbox_policy", "{\"type\":\"disabled\"}"),
            ("tokens_used", "999"),
        ],
    );
    let db = f.history();
    let (t1, t2, t3) = ("turn-1", "turn-2", "turn-3");
    for (ordinal, turn, status, duration, started) in [
        (1, t1, "completed", 44_268, 1_797_647_383),
        (20, t2, "completed", 47, 1_797_647_482),
        (30, t3, "interrupted", 9_000, 1_797_647_490),
    ] {
        db.execute(
            "INSERT INTO thread_turns (thread_id, turn_id, rollout_ordinal, status, started_at, duration_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![thread, turn, ordinal, status, started, duration],
        )
        .unwrap();
    }
    let output = "line\n".repeat(20_000);
    let rows = [
        (
            t1,
            2,
            json!({"type": "userMessage", "id": "u1", "content": [
            {"type": "text", "text": "$prep-issue already have XYZ-1234"},
            {"type": "skill", "name": "prep-issue", "path": "/skills/prep/SKILL.md"},
            {"type": "localImage", "path": "/tmp/shot%201.png"}]}),
            (1000, 1000),
        ),
        (
            t1,
            3,
            json!({"type": "reasoning", "id": "r-short"}),
            (1000, 1200),
        ),
        (
            t1,
            4,
            json!({"type": "reasoning", "id": "r-long"}),
            (1200, 4300),
        ),
        (
            t1,
            5,
            json!({"type": "agentMessage", "id": "m1", "text": "Checking the worktree.", "phase": "commentary"}),
            (4300, 4400),
        ),
        (
            t1,
            6,
            json!({"type": "commandExecution", "id": "c1",
            "command": "/bin/zsh -lc \"env | grep -E '\"'^CMUX_(A|B)='\"'\nprintf '%s' \\\"$HOME\\\"\"",
            "cwd": "/work/repo", "source": "unifiedExecStartup", "status": "failed",
            "aggregatedOutput": output, "exitCode": 1, "durationMs": 20}),
            (4400, 4420),
        ),
        (
            t1,
            7,
            json!({"type": "mcpToolCall", "id": "t1", "server": "codex_apps", "tool": "linear.get_issue",
            "status": "completed", "arguments": {"id": "XYZ-1234", "api_key": "sk-secret"},
            "appContext": {"appName": "Linear"}, "readOnlyHint": false, "pluginId": "linear@openai-curated",
            "result": {"content": [{"type": "text", "text": "{\"title\":\"Roles\",\"token\":\"abc\"}"}], "isError": false},
            "durationMs": 378}),
            (4420, 4800),
        ),
        (
            t1,
            8,
            json!({"type": "fileChange", "id": "f1", "status": "completed", "changes": [
            {"path": "/work/repo/src/a.ts", "kind": {"type": "update", "move_path": null}, "diff": "@@ -1,2 +1,2 @@\n-old\n+new\n same"},
            {"path": "/work/repo/src/new.ts", "kind": {"type": "add"}, "diff": "export {};\nconst a = 1;"}]}),
            (4800, 4801),
        ),
        (
            t1,
            9,
            json!({"type": "subAgentActivity", "id": "s1", "kind": "started", "agentThreadId": "child-1", "agentPath": "/root/explorer", "model": "gpt-mini"}),
            (4801, 4801),
        ),
        (
            t1,
            10,
            json!({"type": "contextCompaction", "id": "cc"}),
            (4900, 9000),
        ),
        (
            t1,
            11,
            json!({"type": "agentMessage", "id": "m2", "text": "Prepared the workspace.", "phase": "final_answer"}),
            (9000, 9100),
        ),
        (
            t2,
            21,
            json!({"type": "commandExecution", "id": "sh1", "command": "git br", "cwd": "/work/repo",
            "source": "userShell", "aggregatedOutput": "* main\n", "exitCode": 0, "durationMs": 47}),
            (10_000, 10_047),
        ),
        (
            t3,
            31,
            json!({"type": "userMessage", "id": "u3", "content": [{"type": "text", "text": "Try again"}]}),
            (11_000, 11_000),
        ),
        (
            t3,
            32,
            json!({"type": "agentMessage", "id": "m3", "text": "Working on it.", "phase": "commentary"}),
            (11_100, 11_200),
        ),
        (
            t3,
            33,
            json!({"type": "futureThing", "id": "x1", "detail": {"password": "hunter2"}}),
            (11_300, 11_300),
        ),
    ];
    for (turn, ordinal, value, span) in rows {
        indexed(&db, thread, turn, ordinal, value, span);
    }
    // The rollout adds per-turn usage and the sandbox policy; its items are ignored here.
    f.rollout(
        thread,
        &[
            record("session_meta", json!({"id": thread, "cli_version": "0.179.0", "originator": "codex-tui"})),
            record("event_msg", json!({"type": "task_started", "turn_id": t1, "started_at": 1_797_647_383, "model_context_window": 258_400})),
            record("turn_context", json!({"turn_id": t1, "model": "gpt-6.3", "effort": "max", "approval_policy": "never", "sandbox_policy": {"type": "danger-full-access"}})),
            record("token_usage_record", json!({"turn_id": t1, "usage": {"input_tokens": 18_691, "total_tokens": 18_881}, "turn_token_usage": {"total_tokens": 18_881}})),
            record("token_usage_record", json!({"turn_id": t1, "usage": {"input_tokens": 31_011, "total_tokens": 31_100}, "turn_token_usage": {"total_tokens": 213_644}})),
            record("response_item", json!({"type": "custom_tool_call_output", "output": "x".repeat(4096)})),
            item_event(t1, json!({"type": "AgentMessage", "id": "ignored", "content": [{"type": "Text", "text": "not read"}]}), 1, 2),
        ],
    );
    let state_db = f.homes.codex_home.join("state_5.sqlite");
    let history_db = f.homes.codex_home.join("thread_history_1.sqlite");
    let before = (
        sha256_hex(&fs::read(&state_db).unwrap()),
        sha256_hex(&fs::read(&history_db).unwrap()),
    );

    let t = session(&f.homes, thread).unwrap();
    assert_eq!(t.source, "history");
    assert!(t.notices.is_empty(), "{:?}", t.notices);
    use SessionItemKind::*;
    assert_eq!(
        kinds(&t),
        [
            User, Reasoning, Assistant, Command, Tool, FileChange, Agent, Compaction, Assistant,
            Command, User, Assistant, Other
        ]
    );
    assert_eq!(t.session.git_branch.as_deref(), Some("me/xyz-1234"));
    assert_eq!(t.meta.model.as_deref(), Some("gpt-6.3"));
    assert_eq!(t.meta.reasoning_effort.as_deref(), Some("max"));
    assert_eq!(t.meta.sandbox.as_deref(), Some("danger-full-access"));
    assert_eq!(t.meta.approval_policy.as_deref(), Some("never"));
    assert_eq!(t.meta.context_window, Some(258_400));
    assert_eq!(t.meta.cli_version.as_deref(), Some("0.179.0"));
    assert_eq!(t.meta.git_sha.as_deref(), Some("abc123"));
    assert!(t
        .rollout_path
        .as_deref()
        .unwrap()
        .ends_with(&format!("{thread}.jsonl")));

    assert_eq!(t.turns.len(), 3);
    let turn1 = &t.turns[0];
    assert_eq!((turn1.index, turn1.duration_ms), (1, Some(44_268)));
    assert_eq!(turn1.started_at, Some(1_797_647_383_000));
    assert_eq!(
        (turn1.tokens, turn1.peak_context),
        (Some(213_644), Some(31_011))
    );
    assert!(!turn1.shell);
    let final_answer = t
        .items
        .iter()
        .find(|item| item.title == "Prepared the workspace.")
        .unwrap();
    assert_eq!(
        turn1.final_item_id.as_deref(),
        Some(final_answer.id.as_str())
    );
    assert!(t.turns[1].shell);
    assert_eq!(t.turns[1].tokens, None);
    // A turn that ends on commentary has no final answer.
    assert_eq!(t.turns[2].status.as_deref(), Some("interrupted"));
    assert!(t.turns[2].final_item_id.is_none());
    assert_eq!(t.items.last().unwrap().turn, 3);

    let user = find(&t, User);
    assert_eq!(
        user.text.as_deref(),
        Some("$prep-issue already have XYZ-1234")
    );
    assert_eq!(user.detail["skills"], json!(["prep-issue"]));
    assert_eq!(user.detail["images"], json!(["/tmp/shot%201.png"]));
    assert_eq!(find(&t, Reasoning).title, "Thought for 3s");
    assert_eq!(find(&t, Reasoning).duration_ms, Some(3100));

    let command = find(&t, Command);
    assert_eq!(
        command.title,
        "env | grep -E '^CMUX_(A|B)='\nprintf '%s' \"$HOME\""
    );
    assert_eq!((command.exit_code, command.failed), (Some(1), true));
    assert_eq!(command.duration_ms, Some(20));
    assert!(command.has_body);
    assert_eq!(command.detail["userShell"], json!(false));
    let shell = t.items.iter().find(|item| item.title == "git br").unwrap();
    assert_eq!(shell.detail["userShell"], json!(true));
    assert_eq!(shell.turn, 2);

    let tool = find(&t, Tool);
    assert_eq!(tool.title, "linear.get_issue");
    assert_eq!(tool.detail["app"], json!("Linear"));
    assert_eq!(tool.detail["mcp"], json!(true));
    assert_eq!(tool.detail["readOnly"], json!(false));
    assert_eq!(tool.detail["plugin"], json!("linear@openai-curated"));
    assert!(!tool.failed);
    let edit = find(&t, FileChange);
    assert_eq!(edit.title, "2 files");
    assert_eq!(
        edit.detail["files"],
        json!([
            {"path": "/work/repo/src/a.ts", "kind": "update", "movePath": null, "added": 1, "removed": 1},
            {"path": "/work/repo/src/new.ts", "kind": "add", "movePath": null, "added": 2, "removed": 0}
        ])
    );
    let agent = find(&t, Agent);
    assert_eq!(agent.title, "explorer started");
    assert_eq!(agent.detail["threadIds"], json!(["child-1"]));

    // Bodies load on demand, page by page, with structured secrets masked.
    let first = session_item(&f.homes, thread, &command.id, None).unwrap();
    assert_eq!(first.text.len(), 64 * 1024);
    let rest = session_item(&f.homes, thread, &command.id, first.next_cursor.as_deref()).unwrap();
    assert_eq!(first.text.len() + rest.text.len(), output.len());
    assert!(rest.next_cursor.is_none());
    let tool_body = session_item(&f.homes, thread, &tool.id, None).unwrap().text;
    assert!(tool_body.starts_with("Arguments\n"), "{tool_body}");
    assert!(tool_body.contains("XYZ-1234") && tool_body.contains("Roles"));
    assert!(!tool_body.contains("sk-secret") && !tool_body.contains("abc"));
    let diff = session_item(&f.homes, thread, &edit.id, None).unwrap().text;
    assert!(diff.contains(
        "--- a/work/repo/src/a.ts\n+++ b/work/repo/src/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new"
    ));
    assert!(diff.contains(
        "--- /dev/null\n+++ b/work/repo/src/new.ts\n@@ -0,0 +1,2 @@\n+export {};\n+const a = 1;"
    ));
    let other = t.items.last().unwrap();
    let other_body = session_item(&f.homes, thread, &other.id, None)
        .unwrap()
        .text;
    assert!(other_body.contains("futureThing") && !other_body.contains("hunter2"));
    assert!(session_item(&f.homes, thread, &find(&t, Compaction).id, None).is_err());
    assert!(session_item(
        &f.homes,
        thread,
        "{\"source\":\"saved\",\"role\":\"user\"}",
        None
    )
    .is_err());
    assert!(session_item(&f.homes, thread, "not json", None).is_err());

    assert_eq!(
        before,
        (
            sha256_hex(&fs::read(&state_db).unwrap()),
            sha256_hex(&fs::read(&history_db).unwrap())
        )
    );
}

#[test]
fn falls_back_to_the_rollout_and_skips_duplicates_and_partial_lines() {
    reads_rollout_fallback(false);
}

#[test]
fn compressed_rollouts_read_like_plain_ones() {
    reads_rollout_fallback(true);
}

fn reads_rollout_fallback(compressed: bool) {
    let f = Fixture::new();
    let thread = "01a00000-0000-7000-8000-000000000002";
    let turn = "turn-a";
    let output = "é".repeat(40_000);
    let mut lines = vec![
        record(
            "session_meta",
            json!({"id": thread, "cli_version": "0.180.0", "originator": "codex_vscode"}),
        ),
        record(
            "event_msg",
            json!({"type": "task_started", "turn_id": turn, "started_at": 1_797_000_000}),
        ),
        record(
            "turn_context",
            json!({"turn_id": turn, "model": "gpt-log", "effort": "low", "sandbox_policy": {"type": "workspace-write"}}),
        ),
        record(
            "response_item",
            json!({"type": "message", "role": "user", "content": [{"type": "input_text", "text": "duplicate prompt"}]}),
        ),
        item_event(
            turn,
            json!({"type": "UserMessage", "id": "u1", "content": [{"type": "text", "text": "Run the tests"}]}),
            100,
            100,
        ),
        record(
            "response_item",
            json!({"type": "function_call", "name": "exec", "arguments": "{}", "call_id": "c1"}),
        ),
        item_event(
            turn,
            json!({"type": "CommandExecution", "id": "c1", "command": ["/bin/zsh", "-lc", "pnpm test"],
            "cwd": "file:///work/my%20repo", "source": "unified_exec_startup", "status": "completed",
            "aggregated_output": output, "exit_code": 0, "duration": {"secs": 2, "nanos": 500_000_000}}),
            200,
            2700,
        ),
        "{not json\n".to_string(),
        item_event(
            turn,
            json!({"type": "FileChange", "id": "f1", "status": "completed", "changes": {
            "/work/my repo/a.rs": {"type": "update", "unified_diff": "@@ -1 +1 @@\n-a\n+b", "move_path": "/work/my repo/b.rs"}}}),
            2800,
            2801,
        ),
        item_event(
            turn,
            json!({"type": "ImageView", "id": "i1", "path": "file:///tmp/screen.png"}),
            2900,
            2900,
        ),
        item_event(
            turn,
            json!({"type": "AgentMessage", "id": "m1", "content": [{"type": "Text", "text": "Draft"}], "phase": "final_answer"}),
            3000,
            3100,
        ),
        // A later completion of the same item replaces it in place.
        item_event(
            turn,
            json!({"type": "AgentMessage", "id": "m1", "content": [{"type": "Text", "text": "All tests pass."}], "phase": "final_answer"}),
            3000,
            3200,
        ),
        record(
            "token_usage_record",
            json!({"turn_id": turn, "usage": {"input_tokens": 5000}, "turn_token_usage": {"total_tokens": 7000}}),
        ),
        record(
            "event_msg",
            json!({"type": "task_complete", "turn_id": turn, "duration_ms": 3200}),
        ),
    ];
    // An unfinished write at the end of the file is not read yet.
    lines.push("{\"timestamp\":\"2026-12-19T02:29:43.555Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"item_comp".to_string());
    let path = if compressed {
        // Two frames, split inside the turn, so offsets must carry across the boundary.
        let (head, tail) = lines.split_at(5);
        f.compressed_rollout(thread, &[head, tail])
    } else {
        f.rollout(thread, &lines)
    };

    let t = session(&f.homes, thread).unwrap();
    assert_eq!(t.source, "log");
    assert_eq!(t.notices, ["Skipped 1 unreadable log record(s)."]);
    use SessionItemKind::*;
    assert_eq!(kinds(&t), [User, Command, FileChange, Image, Assistant]);
    assert_eq!(t.session.title, "Run the tests");
    assert_eq!(t.meta.model.as_deref(), Some("gpt-log"));
    assert_eq!(t.meta.sandbox.as_deref(), Some("workspace-write"));
    assert_eq!(t.meta.cli_version.as_deref(), Some("0.180.0"));
    assert_eq!(t.turns.len(), 1);
    assert_eq!(t.turns[0].status.as_deref(), Some("completed"));
    assert_eq!(t.turns[0].duration_ms, Some(3200));
    assert_eq!(
        (t.turns[0].tokens, t.turns[0].peak_context),
        (Some(7000), Some(5000))
    );
    let command = find(&t, Command);
    assert_eq!(command.title, "pnpm test");
    assert_eq!(command.duration_ms, Some(2500));
    assert_eq!(command.detail["cwd"], json!("/work/my repo"));
    let edit = find(&t, FileChange);
    assert_eq!(
        edit.detail["files"][0]["movePath"],
        json!("/work/my repo/b.rs")
    );
    assert_eq!(find(&t, Image).title, "screen.png");
    let answer = find(&t, Assistant);
    assert_eq!(answer.text.as_deref(), Some("All tests pass."));
    assert_eq!(
        t.turns[0].final_item_id.as_deref(),
        Some(answer.id.as_str())
    );

    let first = session_item(&f.homes, thread, &command.id, None).unwrap();
    assert!(first.text.len() <= 64 * 1024 && first.next_cursor.is_some());
    let rest = session_item(&f.homes, thread, &command.id, first.next_cursor.as_deref()).unwrap();
    assert_eq!(format!("{}{}", first.text, rest.text), output);
    let diff = session_item(&f.homes, thread, &edit.id, None).unwrap().text;
    assert!(diff.starts_with("--- a/work/my repo/a.rs\n+++ b/work/my repo/b.rs\n"));
    // Reading an earlier item after a later one reopens a compressed stream.
    let prompt = session_item(&f.homes, thread, &find(&t, User).id, None).unwrap();
    assert_eq!(prompt.text, "Run the tests");
    assert_eq!(
        t.rollout_path,
        Some(path.canonicalize().unwrap().display().to_string())
    );
}

#[test]
fn legacy_rollouts_use_protocol_records_without_injected_context() {
    reads_legacy_rollout(false);
}

#[test]
fn compressed_legacy_rollouts_read_protocol_records_in_one_pass() {
    reads_legacy_rollout(true);
}

fn reads_legacy_rollout(compressed: bool) {
    let f = Fixture::new();
    let thread = "legacy-thread";
    let lines = [
        record("session_meta", json!({"id": thread})),
        record(
            "response_item",
            json!({"type": "message", "role": "developer", "content": [{"type": "input_text", "text": "<permissions>never shown</permissions>"}]}),
        ),
        record(
            "response_item",
            json!({"type": "message", "role": "user", "content": [{"type": "input_text", "text": "<turn_aborted>The user interrupted the previous turn.</turn_aborted>"}]}),
        ),
        record(
            "response_item",
            json!({"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "# AGENTS.md instructions for /work\nbe nice"},
            {"type": "input_text", "text": "<environment_context>cwd</environment_context>"}]}),
        ),
        record(
            "response_item",
            json!({"type": "message", "role": "user", "content": [{"type": "input_text", "text": "List files"}]}),
        ),
        record(
            "response_item",
            json!({"type": "function_call", "name": "shell", "arguments": "{\"command\":[\"ls\"]}", "call_id": "call-1"}),
        ),
        record(
            "response_item",
            json!({"type": "function_call_output", "call_id": "call-1", "output": "a.txt"}),
        ),
        record(
            "response_item",
            json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "One file."}]}),
        ),
    ];
    if compressed {
        f.compressed_rollout(thread, &[&lines]);
    } else {
        f.rollout(thread, &lines);
    }
    let t = session(&f.homes, thread).unwrap();
    use SessionItemKind::*;
    assert_eq!(kinds(&t), [User, Tool, Tool, Assistant]);
    // Hidden instructions are skipped, not reported as unreadable.
    assert!(t.notices.is_empty(), "{:?}", t.notices);
    assert_eq!(t.items[0].text.as_deref(), Some("List files"));
    assert_eq!(t.items[1].title, "shell");
    assert_eq!(t.turns.len(), 1);
    assert_eq!(
        t.turns[0].final_item_id.as_deref(),
        Some(t.items[3].id.as_str())
    );
    let output = session_item(&f.homes, thread, &t.items[2].id, None).unwrap();
    assert_eq!(output.text, "a.txt");
}

#[test]
fn indexed_sessions_read_usage_and_sandbox_from_a_compressed_rollout() {
    let f = Fixture::new();
    let thread = "01900000-0000-7000-8000-000000000003";
    let turn = "turn-z";
    let rollout = f.compressed_rollout(
        thread,
        &[&[
            record(
                "event_msg",
                json!({"type": "task_started", "turn_id": turn, "model_context_window": 258_000}),
            ),
            record(
                "turn_context",
                json!({"turn_id": turn, "sandbox_policy": {"type": "workspace-write"}}),
            ),
            record(
                "token_usage_record",
                json!({"turn_id": turn, "usage": {"input_tokens": 5000}, "turn_token_usage": {"total_tokens": 7000}}),
            ),
        ]],
    );
    // The threads table keeps naming the plain file after Codex compresses it.
    let plain = rollout.with_extension("");
    f.thread(
        thread,
        1000,
        "user",
        &[("rollout_path", plain.to_str().unwrap())],
    );
    let db = f.history();
    db.execute(
        "INSERT INTO thread_turns (thread_id, turn_id, rollout_ordinal, status, started_at, duration_ms) VALUES (?1, ?2, 1, 'completed', 1797000000, 10)",
        params![thread, turn],
    )
    .unwrap();
    indexed(
        &db,
        thread,
        turn,
        2,
        json!({"type": "userMessage", "id": "u1", "content": [{"type": "text", "text": "Hello"}]}),
        (1000, 1000),
    );
    let t = session(&f.homes, thread).unwrap();
    assert_eq!(t.source, "history");
    assert!(t.notices.is_empty(), "{:?}", t.notices);
    assert_eq!(
        (t.turns[0].tokens, t.turns[0].peak_context),
        (Some(7000), Some(5000))
    );
    assert_eq!(t.meta.sandbox.as_deref(), Some("workspace-write"));
    assert_eq!(t.meta.context_window, Some(258_000));
    assert_eq!(
        t.rollout_path,
        Some(rollout.canonicalize().unwrap().display().to_string())
    );
}

#[test]
fn damaged_compressed_logs_keep_what_was_read() {
    let f = Fixture::new();
    let thread = "damaged-thread";
    let good = [
        record(
            "event_msg",
            json!({"type": "task_started", "turn_id": "t1"}),
        ),
        item_event(
            "t1",
            json!({"type": "UserMessage", "id": "u1", "content": [{"type": "text", "text": "Before the damage"}]}),
            100,
            100,
        ),
    ];
    let lost = [item_event(
        "t1",
        json!({"type": "AgentMessage", "id": "m1", "content": [{"type": "Text", "text": "Lost"}]}),
        200,
        200,
    )];
    let path = f.compressed_rollout(thread, &[&good, &lost]);
    let mut bytes = fs::read(&path).unwrap();
    bytes.truncate(bytes.len() - 8);
    fs::write(&path, bytes).unwrap();

    let t = session(&f.homes, thread).unwrap();
    assert_eq!(t.source, "log");
    assert_eq!(kinds(&t), [SessionItemKind::User]);
    assert_eq!(t.items[0].text.as_deref(), Some("Before the damage"));
    assert!(t.notices[0].contains("damaged"), "{:?}", t.notices);

    // A file that is not zstd at all is reported the same way, not as an error.
    fs::write(&path, b"not zstd\n").unwrap();
    let garbage = session(&f.homes, thread).unwrap();
    assert!(garbage.items.is_empty());
    assert!(
        garbage.notices[0].contains("damaged"),
        "{:?}",
        garbage.notices
    );

    f.thread("nothing", 1000, "user", &[]);
    let none = session(&f.homes, "nothing").unwrap();
    assert_eq!(
        none.notices,
        ["No local transcript was found for this session."]
    );
    assert_eq!(none.session.title, "Session nothing");
}

#[test]
fn forks_name_their_parent_and_leave_out_what_they_carried_over() {
    use SessionItemKind::*;
    let f = Fixture::new();
    let parent = "01a00000-0000-7000-8000-0000000000f1";
    let fork = "01a00000-0000-7000-8000-0000000000f2";
    let child = "01a00000-0000-7000-8000-0000000000f3";
    let grandchild = "01a00000-0000-7000-8000-0000000000f4";
    let user = |turn: &str, id: &str, text: &str| {
        item_event(
            turn,
            json!({"type": "UserMessage", "id": id, "content": [{"type": "text", "text": text}]}),
            100,
            100,
        )
    };
    let answer = |turn: &str, id: &str, text: &str| {
        item_event(
            turn,
            json!({"type": "AgentMessage", "id": id, "content": [{"type": "Text", "text": text}], "phase": "final_answer"}),
            200,
            200,
        )
    };
    let started = |turn: &str| {
        record(
            "event_msg",
            json!({"type": "task_started", "turn_id": turn, "started_at": 1_797_000_000}),
        )
    };

    // The parent is indexed, with three turns.
    f.thread(parent, 1_000, "user", &[]);
    let db = f.history();
    for (ordinal, turn) in [(1, "turn-p1"), (10, "turn-p2"), (20, "turn-p3")] {
        db.execute(
            "INSERT INTO thread_turns (thread_id, turn_id, rollout_ordinal, status) VALUES (?1, ?2, ?3, 'completed')",
            params![parent, turn, ordinal],
        )
        .unwrap();
        indexed(
            &db,
            parent,
            turn,
            ordinal + 1,
            json!({"type": "userMessage", "id": format!("u-{turn}"), "content": [{"type": "text", "text": "parent prompt"}]}),
            (1000, 1000),
        );
    }
    indexed(
        &db,
        parent,
        "turn-p2",
        12,
        json!({"type": "mcpToolCall", "id": "call-p2", "server": "docs", "tool": "search", "status": "completed"}),
        (1000, 1100),
    );

    // A fork made after the parent's second turn: its log starts with carried-over context.
    let fork_log = f.rollout(
        fork,
        &[
            record(
                "session_meta",
                json!({"id": fork, "forked_from_id": parent, "forked_from_ordinal_exclusive": 15,
                "base_instructions": {"text": "long instructions"}}),
            ),
            record(
                "response_item",
                json!({"type": "message", "role": "user", "content": [{"type": "input_text", "text": "carried prompt"}]}),
            ),
            record("compacted", json!({"message": "summary", "replacement_history": []})),
            started("turn-f1"),
            user("turn-f1", "u-f1", "Try the other approach"),
            answer("turn-f1", "a-f1", "Done another way."),
        ],
    );
    f.thread(
        fork,
        3_000,
        "user",
        &[("rollout_path", fork_log.to_str().unwrap())],
    );

    // A subagent of the fork, compressed. Its log starts with turns copied from the parent (one
    // with the parent's MCP call) under new turn ids; Codex marks where its own records start.
    let at = |ordinal: i64, line: String| {
        line.replacen("\"ordinal\":0", &format!("\"ordinal\":{ordinal}"), 1)
    };
    let child_lines = [
        record(
            "session_meta",
            json!({"id": child, "forked_from_id": fork, "subagent_history_start_ordinal": 6,
            "source": {"subagent": {"thread_spawn": {"parent_thread_id": fork}}}}),
        ),
        at(1, started("turn-copy-1")),
        at(2, user("turn-copy-1", "u-turn-p2", "parent prompt")),
        at(
            3,
            item_event(
                "turn-copy-1",
                json!({"type": "McpToolCall", "id": "call-p2", "server": "docs", "tool": "search", "status": "completed"}),
                300,
                400,
            ),
        ),
        at(4, started("turn-copy-2")),
        at(5, user("turn-copy-2", "u-f1", "Try the other approach")),
        at(6, started("turn-c1")),
        at(7, user("turn-c1", "u-c1", "Review the change")),
        at(8, answer("turn-c1", "a-c1", "Looks right.")),
    ];
    let child_log = f.compressed_rollout(child, &[&child_lines]);
    f.thread(
        child,
        4_000,
        "subagent",
        &[("rollout_path", child_log.to_str().unwrap())],
    );
    f.state
        .execute(
            "INSERT INTO thread_spawn_edges VALUES (?1, ?2, 'completed')",
            params![fork, child],
        )
        .unwrap();

    // A fork whose log names a parent that no longer exists keeps its own turns.
    let orphan_log = f.rollout(
        grandchild,
        &[
            record(
                "session_meta",
                json!({"id": grandchild, "forked_from_id": "01a00000-0000-7000-8000-0000000000ff"}),
            ),
            started("turn-g1"),
            user("turn-g1", "u-g1", "Keep going"),
        ],
    );
    f.thread(
        grandchild,
        2_000,
        "user",
        &[("rollout_path", orphan_log.to_str().unwrap())],
    );

    let page = list_sessions(&f.homes, "", false, true, None).unwrap();
    let forked: BTreeMap<_, _> = page
        .sessions
        .iter()
        .map(|s| (s.thread_id.as_str(), s.forked_from.as_deref()))
        .collect();
    assert_eq!(forked[parent], None);
    assert_eq!(forked[fork], Some(parent));
    assert_eq!(forked[child], Some(fork));

    let t = session(&f.homes, fork).unwrap();
    assert_eq!(t.source, "log");
    assert_eq!(t.session.forked_from.as_deref(), Some(parent));
    let origin = t.fork.as_ref().unwrap();
    assert_eq!(origin.parent_thread_id, parent);
    assert_eq!(
        origin.parent_title.as_deref(),
        Some(format!("Session {parent}").as_str())
    );
    assert_eq!(origin.parent_turns, Some(2));
    assert_eq!(kinds(&t), [User, Assistant]);
    assert_eq!(t.turns.len(), 1);
    assert_eq!(find(&t, User).title, "Try the other approach");

    // The copied turns are left out, though their turn ids match nothing in the parent.
    let t = session(&f.homes, child).unwrap();
    assert_eq!(t.source, "log");
    assert_eq!(t.session.parent_thread_id.as_deref(), Some(fork));
    assert_eq!(t.fork.as_ref().unwrap().parent_turns, None);
    assert_eq!(kinds(&t), [User, Assistant]);
    assert_eq!(t.turns.len(), 1);
    assert_eq!(find(&t, User).title, "Review the change");
    assert!(t.items.iter().all(|item| item.kind != Tool));

    let t = session(&f.homes, grandchild).unwrap();
    assert_eq!(t.fork.as_ref().unwrap().parent_title, None);
    assert_eq!(kinds(&t), [User]);

    // The parent itself is not a fork.
    let t = session(&f.homes, parent).unwrap();
    assert!(t.fork.is_none() && t.session.forked_from.is_none());
}

#[test]
fn rejects_unsafe_ids() {
    let f = Fixture::new();
    for id in ["", "../state_5", "a/b", "id with space"] {
        assert!(session(&f.homes, id).is_err(), "{id}");
        assert!(session_item(&f.homes, id, "{\"source\":\"log\",\"offset\":0}", None).is_err());
    }
    assert!(session(&f.homes, "unknown").is_err());
}

#[test]
#[ignore = "Reads live Codex sessions without writes; prints counts only"]
fn live_sessions_are_readable() {
    let homes = Homes::detect().unwrap();
    let started = Instant::now();
    let page = list_sessions(&homes, "", false, false, None).unwrap();
    println!(
        "listed {} sessions in {:?}, more: {}, warnings: {}, forks: {}",
        page.sessions.len(),
        started.elapsed(),
        page.next_cursor.is_some(),
        page.warnings.len(),
        page.sessions
            .iter()
            .filter(|s| s.forked_from.is_some())
            .count(),
    );
    let mut ids: Vec<String> = std::env::var("ACE_SESSION_IDS")
        .map(|ids| ids.split(',').map(str::to_owned).collect())
        .unwrap_or_default();
    ids.extend(page.sessions.iter().take(5).map(|s| s.thread_id.clone()));
    for id in ids {
        let started = Instant::now();
        let transcript = session(&homes, &id).unwrap();
        let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
        for item in &transcript.items {
            *kinds.entry(format!("{:?}", item.kind)).or_default() += 1;
        }
        let failed = transcript.items.iter().filter(|i| i.failed).count();
        let bytes = serde_json::to_vec(&transcript).unwrap().len();
        let tokens = transcript
            .turns
            .iter()
            .filter(|t| t.tokens.is_some())
            .count();
        let compressed = transcript
            .rollout_path
            .as_deref()
            .is_some_and(|path| path.ends_with(".zst"));
        let fork = transcript
            .fork
            .as_ref()
            .map(|fork| (fork.parent_title.is_some(), fork.parent_turns));
        println!(
            "{id}: source {} zst {compressed} fork {fork:?} turns {} (tokens {tokens}) items {} failed {failed} json {bytes}B in {:?} notices {} kinds {kinds:?}",
            transcript.source,
            transcript.turns.len(),
            transcript.items.len(),
            started.elapsed(),
            transcript.notices.len(),
        );
        for notice in &transcript.notices {
            println!("  notice: {notice}");
        }
        // The last body is the slowest to reach in a compressed log.
        let mut with_body = transcript
            .items
            .iter()
            .filter(|item| item.has_body && item.kind != SessionItemKind::User);
        for item in with_body.clone().take(1).chain(with_body.next_back()) {
            let started = Instant::now();
            let body = session_item(&homes, &id, &item.id, None).unwrap();
            assert!(body.text.len() <= 64 * 1024);
            println!("  body {}B in {:?}", body.text.len(), started.elapsed());
        }
    }
}
