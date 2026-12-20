use agent_config_editor_lib::fsutil::Homes;
use agent_config_editor_lib::mcp_usage::mcp_usage;
use agent_config_editor_lib::model::{Agent, McpServerUsage, McpUsageReport, McpUsageSource};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs::{self, File, FileTimes, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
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

fn find<'a>(
    servers: &'a [McpServerUsage],
    agent: Agent,
    server: &str,
    app: Option<&str>,
) -> &'a McpServerUsage {
    servers
        .iter()
        .find(|usage| usage.agent == agent && usage.server == server && usage.app.as_deref() == app)
        .unwrap_or_else(|| panic!("{agent:?} {server} {app:?} missing"))
}

fn group<'a>(servers: &'a [McpServerUsage], server: &str, app: Option<&str>) -> &'a McpServerUsage {
    find(servers, Agent::Codex, server, app)
}

fn source(report: &McpUsageReport, agent: Agent) -> &McpUsageSource {
    report.sources.iter().find(|s| s.agent == agent).unwrap()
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
    let codex = source(&report, Agent::Codex);
    assert!(codex.available, "{:?}", report.warnings);
    assert_eq!((codex.sessions, codex.read_sessions), (3, 2));
    assert!(!source(&report, Agent::Claude).available);
    assert_eq!(report.servers.len(), 4);
    assert_eq!(report.servers[0].app.as_deref(), Some("Linear"));

    let linear = group(&report.servers, "codex_apps", Some("Linear"));
    assert_eq!(
        (linear.calls, linear.failed, linear.writes, linear.sessions),
        (3, 1, Some(1), 1)
    );
    assert_eq!(linear.tools[0].name, "linear.get_issue");
    assert_eq!(
        (linear.tools[1].name.as_str(), linear.tools[1].writes),
        ("linear.save_issue", Some(1))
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
    assert_eq!((chrome.calls, chrome.writes), (1, Some(1)));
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
    assert!(report.sources.iter().all(|source| !source.available));
    assert!(report.servers.is_empty());

    let f = Fixture::new();
    fs::remove_file(f.homes.codex_home.join("thread_history_1.sqlite")).unwrap();
    let report = mcp_usage(&f.homes, 30).unwrap();
    assert!(!source(&report, Agent::Codex).available);
    assert!(report.warnings[0].contains("indexed history"));

    assert!(mcp_usage(&f.homes, 0).is_err());
    assert!(mcp_usage(&f.homes, 91).is_err());
}

fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn tool_use(at: i64, id: &str, name: &str) -> Value {
    json!({"type": "assistant", "timestamp": iso(at), "cwd": "/work/repo", "message": {"role": "assistant",
        "content": [{"type": "text", "text": "Checking."},
                    {"type": "tool_use", "id": id, "name": name, "input": {"token": "sk-never-read"}}]}})
}

fn tool_result(at: i64, id: &str, error: bool) -> Value {
    let mut block = json!({"type": "tool_result", "tool_use_id": id, "content": [{"type": "text", "text": "private"}]});
    if error {
        block["is_error"] = json!(true);
    }
    json!({"type": "user", "timestamp": iso(at), "message": {"role": "user", "content": [block]},
        "toolUseResult": [{"type": "text", "text": "private"}]})
}

fn write_lines(path: &Path, lines: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut text = String::new();
    for line in lines {
        text.push_str(&line.to_string());
        text.push('\n');
    }
    fs::write(path, text).unwrap();
}

fn append(path: &Path, text: &str) {
    OpenOptions::new()
        .append(true)
        .open(path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

struct ClaudeFixture {
    _temp: TempDir,
    homes: Homes,
    project: PathBuf,
    now: i64,
}

impl ClaudeFixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let homes = Homes::for_test(temp.path());
        let project = homes.claude_dir.join("projects").join("-work-repo");
        Self {
            _temp: temp,
            homes,
            project,
            now: chrono::Utc::now().timestamp_millis(),
        }
    }

    fn ago(&self, days: i64) -> i64 {
        self.now - days * DAY
    }
}

#[test]
fn reads_claude_transcripts() {
    let f = ClaudeFixture::new();
    let s1 = f.project.join("s1.jsonl");
    write_lines(
        &s1,
        &[
            json!({"type": "session-owner", "owner": "cli"}),
            json!({"type": "user", "timestamp": iso(f.ago(3)), "cwd": "/work/repo", "message": {"role": "user", "content": "look"}}),
            // Inside an active transcript but before the window.
            tool_use(f.ago(40), "toolu_old", "mcp__claude-in-chrome__navigate"),
            tool_result(f.ago(40), "toolu_old", false),
            tool_use(f.ago(2), "toolu_1", "mcp__claude_ai_Linear__get_issue"),
            tool_result(f.ago(2), "toolu_1", false),
            tool_use(
                f.ago(2),
                "toolu_2",
                "mcp__plugin_github_github__create_pull_request",
            ),
            tool_result(f.ago(2), "toolu_2", true),
            tool_use(f.ago(2), "toolu_bash", "Bash"),
            tool_result(f.ago(2), "toolu_bash", true),
            json!({"type": "ai-title", "aiTitle": "Fix the login bug", "sessionId": "s1"}),
        ],
    );
    // A subagent's calls belong to its parent session.
    write_lines(
        &f.project
            .join("s1")
            .join("subagents")
            .join("agent-a1.jsonl"),
        &[
            tool_use(f.ago(2), "toolu_5", "mcp__claude-in-chrome__click"),
            tool_result(f.ago(2), "toolu_5", false),
        ],
    );
    // A forked session repeats toolu_1, which still counts once, for s1.
    write_lines(
        &f.project.join("s2.jsonl"),
        &[
            json!({"type": "user", "timestamp": iso(f.ago(1)), "cwd": "/work/repo", "message": {"role": "user", "content": "again"}}),
            tool_use(f.ago(2), "toolu_1", "mcp__claude_ai_Linear__get_issue"),
            tool_result(f.ago(2), "toolu_1", false),
            tool_use(f.ago(1), "toolu_4", "mcp__claude-in-chrome__navigate"),
            json!({"type": "custom-title", "customTitle": "Renamed session", "sessionId": "s2"}),
        ],
    );
    // A transcript last written before the window is not read.
    let old = f.project.join("s0.jsonl");
    write_lines(
        &old,
        &[tool_use(
            f.ago(100),
            "toolu_0",
            "mcp__claude-in-chrome__click",
        )],
    );
    File::options()
        .write(true)
        .open(&old)
        .unwrap()
        .set_times(
            FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(100 * 86_400)),
        )
        .unwrap();

    let report = mcp_usage(&f.homes, 30).unwrap();
    let claude = source(&report, Agent::Claude);
    assert!(
        claude.available && claude.oldest.is_some(),
        "{:?}",
        report.warnings
    );
    assert_eq!((claude.sessions, claude.read_sessions), (2, 2));
    assert_eq!(report.servers.len(), 3);

    let linear = find(
        &report.servers,
        Agent::Claude,
        "claude_ai_Linear",
        Some("Linear"),
    );
    assert_eq!((linear.calls, linear.sessions, linear.writes), (1, 1, None));
    assert_eq!(linear.recent[0].title, "Fix the login bug");
    assert_eq!(linear.recent[0].project.as_deref(), Some("/work/repo"));
    assert!(linear.recent[0]
        .transcript
        .as_deref()
        .unwrap()
        .ends_with("s1.jsonl"));
    assert_eq!(linear.tools[0].writes, None);

    let github = find(&report.servers, Agent::Claude, "plugin_github_github", None);
    assert_eq!((github.calls, github.failed), (1, 1));
    assert_eq!(github.tools[0].name, "create_pull_request");

    let chrome = find(&report.servers, Agent::Claude, "claude-in-chrome", None);
    assert_eq!((chrome.calls, chrome.sessions), (2, 2));
    let titles: Vec<&str> = chrome.recent.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(titles, ["Renamed session", "Fix the login bug"]);

    let text = serde_json::to_string(&report).unwrap();
    assert!(!text.contains("sk-never-read") && !text.contains("private"));
}

#[test]
fn reads_only_what_claude_appended() {
    let f = ClaudeFixture::new();
    let path = f.project.join("s1.jsonl");
    write_lines(
        &path,
        &[
            tool_use(f.ago(1), "toolu_1", "mcp__computer-use__screenshot"),
            tool_result(f.ago(1), "toolu_1", false),
        ],
    );
    let calls = |report: &McpUsageReport| -> (usize, usize) {
        let usage = find(&report.servers, Agent::Claude, "computer-use", None);
        (usage.calls, usage.failed)
    };
    assert_eq!(calls(&mcp_usage(&f.homes, 7).unwrap()), (1, 0));

    // A line still being written is left for the next read.
    let line = tool_use(f.ago(0), "toolu_2", "mcp__computer-use__click").to_string();
    let (head, tail) = line.split_at(line.len() / 2);
    append(&path, head);
    assert_eq!(calls(&mcp_usage(&f.homes, 7).unwrap()), (1, 0));
    append(
        &path,
        &format!("{tail}\n{}\n", tool_result(f.ago(0), "toolu_2", true)),
    );
    assert_eq!(calls(&mcp_usage(&f.homes, 7).unwrap()), (2, 1));

    // A rewritten, shorter transcript is read again from the start.
    write_lines(
        &path,
        &[tool_use(f.ago(0), "toolu_9", "mcp__computer-use__zoom")],
    );
    assert_eq!(calls(&mcp_usage(&f.homes, 7).unwrap()), (1, 0));
}

#[test]
#[ignore = "Reads live Claude Code and Codex history without writes; prints counts only"]
fn live_mcp_usage() {
    let homes = Homes::detect().unwrap();
    for days in [7, 30, 90, 30] {
        let started = Instant::now();
        let report = mcp_usage(&homes, days).unwrap();
        println!(
            "{days}d in {:?}: servers {} warnings {}",
            started.elapsed(),
            report.servers.len(),
            report.warnings.len()
        );
        for source in &report.sources {
            println!(
                "  {:?}: available {} sessions {} read {} oldest age {:?}d",
                source.agent,
                source.available,
                source.sessions,
                source.read_sessions,
                source
                    .oldest
                    .map(|oldest| (chrono::Utc::now().timestamp_millis() - oldest) / DAY)
            );
        }
        for agent in [Agent::Claude, Agent::Codex] {
            for usage in report.servers.iter().filter(|u| u.agent == agent).take(6) {
                println!(
                    "  {:?} {} {:?}: calls {} failed {} writes {:?} sessions {} tools {}",
                    agent,
                    usage.server,
                    usage.app,
                    usage.calls,
                    usage.failed,
                    usage.writes,
                    usage.sessions,
                    usage.tools.len()
                );
            }
        }
    }
}
