//! Read bundled skill metadata from Claude Code's Agent SDK `reloadSkills` response.

use crate::fsutil::Homes;
use crate::model::{EnabledState, Frontmatter, Locator, Origin, Scope, Skill};
use crate::settings::which;
use serde_json::Value;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use super::AGENT;

const REQUEST: &[u8] = b"{\"type\":\"control_request\",\"request_id\":\"ace-skills\",\"request\":{\"subtype\":\"reload_skills\"}}\n";

/// Query the CLI in an isolated directory using a control message, with no prompt or model turn.
/// Older CLIs may lack the control message or the `builtin` field.
pub async fn discover(homes: &Homes) -> Vec<Skill> {
    probe(homes).await.unwrap_or_default()
}

async fn probe(homes: &Homes) -> Option<Vec<Skill>> {
    let binary = which("claude")
        .unwrap_or_else(|| homes.home.join(".local/bin/claude"))
        .canonicalize()
        .ok()?;
    let directory = tempfile::tempdir().ok()?;
    let mut command = Command::new(binary);
    command
        .current_dir(directory.path())
        .env_clear()
        .env("CLAUDE_CONFIG_DIR", directory.path())
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("DISABLE_AUTOUPDATER", "1")
        .args([
            "--bare",
            "--print",
            "--verbose",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }

    let output = tokio::time::timeout(Duration::from_secs(2), async {
        let mut child = command.spawn().ok()?;
        child.stdin.take()?.write_all(REQUEST).await.ok()?;
        child.wait_with_output().await.ok()
    })
    .await
    .ok()??;
    output
        .status
        .success()
        .then(|| parse_skills(&output.stdout))
}

fn parse_skills(output: &[u8]) -> Vec<Skill> {
    let Some(response) = output
        .split(|&byte| byte == b'\n')
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .find(|event| {
            event["type"] == "control_response"
                && event["response"]["request_id"] == "ace-skills"
                && event["response"]["subtype"] == "success"
        })
    else {
        return Vec::new();
    };

    response["response"]["response"]["skills"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["builtin"] == true)
        .filter_map(|row| {
            let name = row["name"].as_str()?.to_string();
            Some(Skill {
                id: super::config_id(crate::model::EntityKind::Skill, &Scope::System, &name),
                name,
                description: super::clean_description(
                    row["description"].as_str().map(str::to_owned),
                ),
                agent: AGENT,
                scope: Scope::System,
                origin: Origin {
                    agent: AGENT,
                    scope: Scope::System,
                    file: String::new(),
                    locator: Locator::Bundled,
                },
                dir: String::new(),
                enabled: EnabledState::read_only("Bundled with Claude Code"),
                allow_implicit_invocation: None,
                shared_frontmatter_invocation: None,
                frontmatter: Frontmatter::default(),
                is_system: true,
                is_shared: false,
                lock_managed: false,
                content_hash: String::new(),
                dup_group: None,
                body_preview: String::new(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_builtin_skills_from_the_matching_response() {
        let skills = parse_skills(
            br#"{"type":"system","subtype":"ui_invalidate"}
{"type":"control_response","response":{"request_id":"other","subtype":"success","response":{"skills":[{"name":"unrelated","builtin":true}]}}}
{"type":"control_response","response":{"request_id":"ace-skills","subtype":"success","response":{"skills":[{"name":"simplify","description":"Review changes","builtin":true},{"name":"custom"},{"name":"plugin:custom","builtin":false}]}}}"#,
        );
        assert_eq!(skills.len(), 1);
        let skill = &skills[0];
        assert_eq!(skill.name, "simplify");
        assert_eq!(skill.description.as_deref(), Some("Review changes"));
        assert_eq!(skill.origin.locator, Locator::Bundled);
        assert!(skill.is_system && !skill.enabled.editable);
    }
}
