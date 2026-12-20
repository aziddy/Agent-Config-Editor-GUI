//! Read-only MCP usage across agents: which servers and tools Claude Code and Codex called in a
//! recent window, how often, how often they failed, and in which sessions.
//!
//! | Agent | Source | Reader |
//! | --- | --- | --- |
//! | Claude Code | `~/.claude/projects/**/*.jsonl` transcripts | [`crate::claude::mcp_usage`] |
//! | Codex | `mcpToolCall` items in `thread_history_*.sqlite` | [`crate::codex::mcp_usage`] |
//!
//! Each reader keeps its own cache and feeds calls into a [`Tally`], which groups them by agent,
//! server and connector. Only names, flags and timestamps are kept: tool arguments and results
//! are never read into the report.

use crate::error::{AppError, AppResult};
use crate::fsutil::Homes;
use crate::model::{Agent, McpServerUsage, McpSessionUse, McpToolUsage, McpUsageReport};
use std::collections::HashMap;

/// Longer windows would read most of a multi-gigabyte Codex history on first use.
pub const MAX_DAYS: u32 = 90;
pub(crate) const DAY_MS: i64 = 86_400_000;
const RECENT_SESSIONS: usize = 5;
const TOP_TOOLS: usize = 30;

/// One MCP tool call, as a reader caches it.
#[derive(Clone, Debug)]
pub(crate) struct Call {
    pub server: String,
    pub app: Option<String>,
    pub plugin: Option<String>,
    pub tool: String,
    pub failed: bool,
    /// The tool did not declare itself read-only. Always `false` where the agent does not record
    /// the hint; the report then shows writes as unknown.
    pub write: bool,
    pub at: i64,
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

struct SessionMeta {
    title: String,
    project: Option<String>,
    transcript: Option<String>,
}

/// Calls in the window, grouped by agent, server and connector.
pub(crate) struct Tally {
    since: i64,
    groups: HashMap<(Agent, String, Option<String>), Group>,
    sessions: HashMap<(Agent, String), SessionMeta>,
}

impl Tally {
    fn new(since: i64) -> Self {
        Self {
            since,
            groups: HashMap::new(),
            sessions: HashMap::new(),
        }
    }

    /// Counts `call` for `session` if it falls inside the window.
    pub(crate) fn add(&mut self, agent: Agent, session: &str, call: &Call) {
        if call.at < self.since {
            return;
        }
        let group = self
            .groups
            .entry((agent, call.server.clone(), call.app.clone()))
            .or_default();
        if group.plugin.is_none() {
            group.plugin.clone_from(&call.plugin);
        }
        group.calls += 1;
        group.failed += usize::from(call.failed);
        group.writes += usize::from(call.write);
        group.last_used = group.last_used.max(call.at);
        let tool = group.tools.entry(call.tool.clone()).or_default();
        tool.0 += 1;
        tool.1 += usize::from(call.failed);
        tool.2 += usize::from(call.write);
        let used = group.sessions.entry(session.to_string()).or_default();
        used.0 += 1;
        used.1 = used.1.max(call.at);
    }

    /// Names a session for the "latest sessions" lists.
    pub(crate) fn describe(
        &mut self,
        agent: Agent,
        session: &str,
        title: String,
        project: Option<String>,
        transcript: Option<String>,
    ) {
        self.sessions.insert(
            (agent, session.to_string()),
            SessionMeta {
                title,
                project,
                transcript,
            },
        );
    }

    fn finish(self) -> Vec<McpServerUsage> {
        let sessions = self.sessions;
        let mut servers: Vec<McpServerUsage> = self
            .groups
            .into_iter()
            .map(|((agent, server, app), group)| {
                // Only Codex records whether a tool declared itself read-only.
                let hints = agent == Agent::Codex;
                let mut tools: Vec<McpToolUsage> = group
                    .tools
                    .into_iter()
                    .map(|(name, (calls, failed, writes))| McpToolUsage {
                        name,
                        calls,
                        failed,
                        writes: hints.then_some(writes),
                    })
                    .collect();
                tools.sort_by(|a, b| b.calls.cmp(&a.calls).then_with(|| a.name.cmp(&b.name)));
                tools.truncate(TOP_TOOLS);
                let session_count = group.sessions.len();
                let mut recent: Vec<McpSessionUse> = group
                    .sessions
                    .into_iter()
                    .map(|(session_id, (calls, last_used))| {
                        let meta = sessions.get(&(agent, session_id.clone()));
                        McpSessionUse {
                            agent,
                            title: meta
                                .map(|meta| meta.title.clone())
                                .unwrap_or_else(|| session_id.clone()),
                            project: meta.and_then(|meta| meta.project.clone()),
                            transcript: meta.and_then(|meta| meta.transcript.clone()),
                            session_id,
                            calls,
                            last_used,
                        }
                    })
                    .collect();
                recent.sort_by(|a, b| {
                    b.last_used
                        .cmp(&a.last_used)
                        .then_with(|| a.session_id.cmp(&b.session_id))
                });
                recent.truncate(RECENT_SESSIONS);
                McpServerUsage {
                    agent,
                    server,
                    app,
                    plugin_id: group.plugin,
                    calls: group.calls,
                    failed: group.failed,
                    writes: hints.then_some(group.writes),
                    sessions: session_count,
                    last_used: group.last_used,
                    tools,
                    recent,
                }
            })
            .collect();
        servers.sort_by(|a, b| {
            b.calls
                .cmp(&a.calls)
                .then_with(|| a.server.cmp(&b.server))
                .then_with(|| a.app.cmp(&b.app))
                .then_with(|| a.agent.key().cmp(b.agent.key()))
        });
        servers
    }
}

/// MCP calls in the last `days` days from every agent's history, busiest servers first.
pub fn mcp_usage(homes: &Homes, days: u32) -> AppResult<McpUsageReport> {
    if days == 0 || days > MAX_DAYS {
        return Err(AppError::invalid(format!(
            "Choose a window between 1 and {MAX_DAYS} days"
        )));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let since = now - i64::from(days) * DAY_MS;
    let mut tally = Tally::new(since);
    let mut warnings = Vec::new();
    let sources = vec![
        crate::claude::mcp_usage::collect(homes, since, &mut tally, &mut warnings)?,
        crate::codex::mcp_usage::collect(homes, since, now, &mut tally, &mut warnings)?,
    ];
    Ok(McpUsageReport {
        days,
        since,
        sources,
        servers: tally.finish(),
        warnings,
    })
}
