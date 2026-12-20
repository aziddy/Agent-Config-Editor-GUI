use agent_config_editor_lib::codex::mcp_usage::mcp_usage;
use agent_config_editor_lib::fsutil::Homes;
use agent_config_editor_lib::model::McpServerUsage;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs;
use std::time::Instant;
use tempfile::TempDir;

const DAY: i64 = 86_400_000;

struct Fixture {
    _temp: TempDir,
    homes: Homes,
    state: Connection,
    history: Connection,
    now: i64,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let homes = Homes::for_test(temp.path());
        fs::create_dir_all(&homes.codex_home).unwrap();
        let state = Connection::open(homes.codex_home.join("state_5.sqlite")).unwrap();
        state
            .execute_batch(
                "CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, thread_source TEXT);",
            )
            .unwrap();
        let history = Connection::open(homes.codex_home.join("thread_history_1.sqlite")).unwrap();
        history
            .execute_batch(
                "CREATE TABLE thread_items (thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
                 rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, item_json TEXT NOT NULL,
                 item_type TEXT NOT NULL DEFAULT '', PRIMARY KEY (thread_id, turn_id, item_id));",
            )
            .unwrap();
        Self {
            _temp: temp,
            homes,
            state,
            history,
            now: chrono::Utc::now().timestamp_millis(),
        }
    }

    fn thread(&self, id: &str, title: &str, updated_days_ago: i64) {
        let updated = self.now - updated_days_ago * DAY;
        self.state
            .execute(
                "INSERT OR REPLACE INTO threads (id, title, created_at_ms, updated_at_ms, thread_source) VALUES (?1, ?2, ?3, ?3, 'user')",
                params![id, title, updated],
            )
            .unwrap();
    }

    fn item(&self, thread: &str, id: &str, days_ago: i64, item: Value) {
        let kind = item["type"].as_str().unwrap().to_string();
        self.history
            .execute(
                "INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_json, item_type) VALUES (?1, 'turn', ?2, 0, ?3, ?4, ?5)",
                params![thread, id, self.now - days_ago * DAY, item.to_string(), kind],
            )
            .unwrap();
    }
}

fn mcp(server: &str, tool: &str, extra: Value) -> Value {
    let mut item = json!({"type": "mcpToolCall", "server": server, "tool": tool, "status": "completed",
        "arguments": {"api_key": "sk-never-read"}, "result": {"content": [{"type": "text", "text": "private"}]}});
    for (key, value) in extra.as_object().unwrap() {
        item[key] = value.clone();
    }
    item
}

fn group<'a>(servers: &'a [McpServerUsage], server: &str, app: Option<&str>) -> &'a McpServerUsage {
    servers
        .iter()
        .find(|usage| usage.server == server && usage.app.as_deref() == app)
        .unwrap_or_else(|| panic!("{server} {app:?} missing"))
}

#[test]
fn groups_recent_calls_by_server_and_connector() {
    let f = Fixture::new();
    f.thread("t-new", "Triage issues", 1);
    f.thread("t-mid", "Check the page", 20);
    f.thread("t-old", "Old work", 100);
    f.thread("t-unindexed", "Not indexed yet", 2);
    let linear = json!({"appContext": {"appName": "Linear"}, "readOnlyHint": true});
    f.item(
        "t-new",
        "a",
        1,
        mcp("codex_apps", "linear.get_issue", linear.clone()),
    );
    f.item(
        "t-new",
        "b",
        1,
        mcp("codex_apps", "linear.get_issue", linear.clone()),
    );
    f.item(
        "t-new",
        "c",
        1,
        mcp(
            "codex_apps",
            "linear.save_issue",
            json!({"appContext": {"appName": "Linear"}, "readOnlyHint": false, "status": "failed", "error": {"message": "denied"}}),
        ),
    );
    // Older releases record the connector at the top level.
    f.item(
        "t-new",
        "d",
        1,
        mcp("codex_apps", "github.fetch", json!({"appName": "GitHub"})),
    );
    f.item(
        "t-new",
        "e",
        1,
        mcp(
            "cloudflare-api",
            "execute",
            json!({"pluginId": "cloudflare@openai-curated-remote", "readOnlyHint": false}),
        ),
    );
    f.item(
        "t-new",
        "x",
        1,
        json!({"type": "commandExecution", "command": "ls"}),
    );
    f.item(
        "t-mid",
        "f",
        20,
        mcp("chrome-devtools", "click", json!({"readOnlyHint": false})),
    );
    // A long-running thread keeps calls from before the window; they are not counted.
    f.item(
        "t-mid",
        "g",
        40,
        mcp("chrome-devtools", "navigate_page", json!({})),
    );
    f.item(
        "t-old",
        "h",
        100,
        mcp("chrome-devtools", "click", json!({})),
    );

    let report = mcp_usage(&f.homes, 30).unwrap();
    assert!(report.available, "{:?}", report.warnings);
    assert_eq!((report.sessions, report.indexed_sessions), (3, 2));
    assert_eq!(report.servers.len(), 4);
    assert_eq!(report.servers[0].app.as_deref(), Some("Linear"));

    let linear = group(&report.servers, "codex_apps", Some("Linear"));
    assert_eq!(
        (linear.calls, linear.failed, linear.writes, linear.sessions),
        (3, 1, 1, 1)
    );
    assert_eq!(linear.tools[0].name, "linear.get_issue");
    assert_eq!(
        (linear.tools[1].name.as_str(), linear.tools[1].writes),
        ("linear.save_issue", 1)
    );
    assert_eq!(linear.recent[0].title, "Triage issues");
    assert_eq!(linear.recent[0].calls, 3);

    assert_eq!(
        group(&report.servers, "codex_apps", Some("GitHub")).calls,
        1
    );
    let plugin = group(&report.servers, "cloudflare-api", None);
    assert_eq!(
        plugin.plugin_id.as_deref(),
        Some("cloudflare@openai-curated-remote")
    );
    let chrome = group(&report.servers, "chrome-devtools", None);
    assert_eq!((chrome.calls, chrome.writes), (1, 1));
    assert_eq!(chrome.last_used, f.now - 20 * DAY);

    // The 90-day window adds the old call in the mid thread and the old thread itself.
    let wide = mcp_usage(&f.homes, 90).unwrap();
    assert_eq!(group(&wide.servers, "chrome-devtools", None).calls, 2);
    let report = serde_json::to_string(&wide).unwrap();
    assert!(!report.contains("sk-never-read") && !report.contains("private"));
}

#[test]
fn rereads_a_thread_only_after_it_changes() {
    let f = Fixture::new();
    f.thread("t1", "Session", 1);
    f.item("t1", "a", 1, mcp("chrome-devtools", "click", json!({})));
    assert_eq!(mcp_usage(&f.homes, 7).unwrap().servers[0].calls, 1);

    // Codex bumps updated_at whenever it writes to a thread; until then the cache stands.
    f.item("t1", "b", 1, mcp("chrome-devtools", "click", json!({})));
    assert_eq!(mcp_usage(&f.homes, 7).unwrap().servers[0].calls, 1);
    f.thread("t1", "Session", 0);
    assert_eq!(mcp_usage(&f.homes, 7).unwrap().servers[0].calls, 2);
}

#[test]
fn reports_missing_history_and_rejects_bad_windows() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let report = mcp_usage(&homes, 30).unwrap();
    assert!(!report.available);
    assert!(report.servers.is_empty());

    let f = Fixture::new();
    fs::remove_file(f.homes.codex_home.join("thread_history_1.sqlite")).unwrap();
    let report = mcp_usage(&f.homes, 30).unwrap();
    assert!(!report.available);
    assert!(report.warnings[0].contains("indexed history"));

    assert!(mcp_usage(&f.homes, 0).is_err());
    assert!(mcp_usage(&f.homes, 91).is_err());
}

#[test]
#[ignore = "Reads live Codex history without writes; prints counts only"]
fn live_mcp_usage() {
    let homes = Homes::detect().unwrap();
    for days in [7, 30, 90, 30] {
        let started = Instant::now();
        let report = mcp_usage(&homes, days).unwrap();
        println!(
            "{days}d in {:?}: sessions {} indexed {} servers {} warnings {}",
            started.elapsed(),
            report.sessions,
            report.indexed_sessions,
            report.servers.len(),
            report.warnings.len()
        );
        for usage in report.servers.iter().take(8) {
            println!(
                "  {} {:?} plugin {:?}: calls {} failed {} writes {} sessions {} tools {}",
                usage.server,
                usage.app,
                usage.plugin_id,
                usage.calls,
                usage.failed,
                usage.writes,
                usage.sessions,
                usage.tools.len()
            );
        }
    }
}
