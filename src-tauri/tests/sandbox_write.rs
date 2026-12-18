//! End-to-end write checks against a sandbox home (`ACE_HOME`). Ignored by default:
//! `ACE_HOME=$PWD/../.sandbox-home cargo test --test sandbox_write -- --ignored --nocapture --test-threads=1`.
//! One thread, because several tests write the same sandbox files.
//! Refuses to run unless the resolved home is a sandbox.

use agent_config_editor_lib::actions::{self, McpTarget};
use agent_config_editor_lib::fsutil::{self, BackupStore, Homes};
use agent_config_editor_lib::model::{Agent, AppSettings, CodexSettingChange, Scope};
use agent_config_editor_lib::{scan, writeplan};
use std::fs;

fn apply(homes: &Homes, backups: &BackupStore, plan: &agent_config_editor_lib::model::WritePlan) {
    let ctx = writeplan::ApplyCtx {
        homes,
        backups,
        on_written: &|_| {},
    };
    writeplan::apply(&ctx, plan).expect("apply");
}

#[test]
#[ignore]
fn codex_settings_noop_save_is_byte_identical() {
    let homes = Homes::detect().unwrap();
    assert!(homes.sandbox, "refusing to run outside ACE_HOME sandbox");
    let config = homes.codex_home.join("config.toml");
    let original = fs::read(&config).unwrap();
    let data = agent_config_editor_lib::codex::settings::read(&homes).unwrap();
    // Submit every projected value unchanged, exercising all form value types.
    let projected = serde_json::Value::Object(data.values.clone());
    let mut changes: Vec<_> = agent_config_editor_lib::codex::settings::FIELDS
        .iter()
        .filter_map(|(path, _)| {
            let mut value = &projected;
            for key in *path {
                value = value.get(*key)?;
            }
            Some(CodexSettingChange {
                path: path.iter().map(|key| (*key).into()).collect(),
                value: Some(value.clone()),
            })
        })
        .collect();
    if let Some(features) = data
        .values
        .get("features")
        .and_then(serde_json::Value::as_object)
    {
        changes.extend(features.iter().map(|(name, value)| CodexSettingChange {
            path: vec!["features".into(), name.clone()],
            value: Some(value.clone()),
        }));
    }
    let plan = actions::plan_save_codex_settings(&homes, &changes, &data.hash).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let backups = BackupStore::new(tmp.path().to_path_buf(), 5);
    apply(&homes, &backups, &plan);
    assert_eq!(fs::read(&config).unwrap(), original);
    assert_eq!(fsutil::mode_of(&fs::metadata(&config).unwrap()), 0o600);
    println!("Codex settings no-op save is byte-identical; mode 600");
}

#[test]
#[ignore]
fn codex_noop_save_is_byte_identical() {
    let homes = Homes::detect().unwrap();
    assert!(homes.sandbox, "refusing to run outside ACE_HOME sandbox");
    let config = homes.codex_home.join("config.toml");
    let original = fs::read_to_string(&config).unwrap();
    let plan = actions::plan_save_file_text(
        &homes,
        &fsutil::display(&config),
        original.clone(),
        Some(fsutil::sha256_hex(original.as_bytes())),
    )
    .unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let backups = BackupStore::new(tmp.path().to_path_buf(), 5);
    apply(&homes, &backups, &plan);
    assert!(
        fs::read_to_string(&config).unwrap() == original,
        "config bytes changed during no-op save"
    );
    assert_eq!(fsutil::mode_of(&fs::metadata(&config).unwrap()), 0o600);
    println!("Codex no-op save is byte-identical; mode 600");
}

#[test]
#[ignore]
fn codex_toggle_round_trips_byte_identical() {
    let homes = Homes::detect().unwrap();
    assert!(homes.sandbox, "refusing to run outside ACE_HOME sandbox");
    let snapshot = scan::scan_all(&homes, &AppSettings::default());
    let config = homes.codex_home.join("config.toml");
    let server = snapshot
        .mcp_servers
        .iter()
        .find(|m| {
            m.agent == Agent::Codex
                && m.scope == Scope::User
                && m.enabled.enabled == Some(true)
                && m.origin.file == fsutil::display(&config)
        })
        .expect("an enabled user-scope Codex server");
    println!("toggling codex server `{}`", server.name);
    let original = fs::read_to_string(&config).unwrap();
    let mode_before = fsutil::mode_of(&fs::metadata(&config).unwrap());
    let tmp = tempfile::tempdir().unwrap();
    let backups = BackupStore::new(tmp.path().to_path_buf(), 5);
    let target = McpTarget {
        agent: Agent::Codex,
        scope: Scope::User,
        file: server.origin.file.clone(),
        name: server.name.clone(),
    };

    let plan = actions::plan_set_mcp_enabled(&homes, &target, false, None).unwrap();
    println!("--- disable diff ---\n{}", plan.unified_diff);
    apply(&homes, &backups, &plan);
    let disabled = fs::read_to_string(&config).unwrap();
    let added: Vec<&str> = plan
        .unified_diff
        .lines()
        .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        .collect();
    let removed: Vec<&str> = plan
        .unified_diff
        .lines()
        .filter(|l| l.starts_with('-') && !l.starts_with("---"))
        .collect();
    assert_eq!(added, vec!["+enabled = false"], "exactly one line added");
    assert!(removed.is_empty(), "nothing removed");
    assert_eq!(
        fsutil::mode_of(&fs::metadata(&config).unwrap()),
        mode_before,
        "mode preserved"
    );
    assert!(
        disabled.contains("# cmux-codex-hooks-feature"),
        "sentinel comments intact"
    );
    let rescanned = scan::scan_all(&homes, &AppSettings::default());
    let after = rescanned
        .mcp_servers
        .iter()
        .find(|m| m.id == server.id)
        .unwrap();
    assert_eq!(after.enabled.enabled, Some(false), "rescan sees the toggle");

    let plan = actions::plan_set_mcp_enabled(&homes, &target, true, None).unwrap();
    apply(&homes, &backups, &plan);
    let restored = fs::read_to_string(&config).unwrap();
    assert_eq!(
        restored, original,
        "re-enabling restores the file byte-for-byte"
    );
    println!("codex round-trip OK, mode {:o}", mode_before);
}

#[test]
#[ignore]
fn claude_project_toggle_round_trips() {
    let homes = Homes::detect().unwrap();
    assert!(homes.sandbox, "refusing to run outside ACE_HOME sandbox");
    let snapshot = scan::scan_all(&homes, &AppSettings::default());
    let server = snapshot
        .mcp_servers
        .iter()
        .find(|m| m.agent == Agent::Claude && m.scope == Scope::User)
        .expect("a user-scope Claude server");
    let project = snapshot
        .projects
        .iter()
        .find(|p| p.exists && p.tracked_by.contains(&Agent::Claude))
        .expect("a project");
    println!(
        "toggling claude server `{}` in {}",
        server.name, project.root
    );
    let original = fs::read_to_string(&homes.claude_state).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let backups = BackupStore::new(tmp.path().to_path_buf(), 5);
    let target = McpTarget {
        agent: Agent::Claude,
        scope: Scope::User,
        file: server.origin.file.clone(),
        name: server.name.clone(),
    };
    let already_disabled = server
        .extra
        .get("disabledInProjects")
        .and_then(|v| v.as_array())
        .is_some_and(|a| a.iter().any(|r| r.as_str() == Some(project.root.as_str())));

    let plan =
        actions::plan_set_mcp_enabled(&homes, &target, already_disabled, Some(&project.root))
            .unwrap();
    println!("--- toggle diff ---\n{}", plan.unified_diff);
    apply(&homes, &backups, &plan);
    let changed: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&homes.claude_state).unwrap()).unwrap();
    let list = changed["projects"][&project.root]["disabledMcpServers"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert_eq!(
        list.iter()
            .any(|v| v.as_str() == Some(server.name.as_str())),
        !already_disabled
    );

    let plan =
        actions::plan_set_mcp_enabled(&homes, &target, !already_disabled, Some(&project.root))
            .unwrap();
    apply(&homes, &backups, &plan);
    let restored = fs::read_to_string(&homes.claude_state).unwrap();
    let a: serde_json::Value = serde_json::from_str(&original).unwrap();
    let b: serde_json::Value = serde_json::from_str(&restored).unwrap();
    assert_eq!(a, b, "semantically identical after round trip");
    println!(
        "claude round-trip OK; bytes identical: {} (original {} bytes, restored {} bytes)",
        restored == original,
        original.len(),
        restored.len()
    );
    if restored != original {
        let diff = writeplan::unified_diff(&homes.claude_state, &original, &restored);
        println!(
            "formatting differences:\n{}",
            diff.lines().take(30).collect::<Vec<_>>().join("\n")
        );
    }
}

#[test]
#[ignore]
fn codex_toml_text_save_round_trips_and_noop_is_byte_identical() {
    let homes = Homes::detect().unwrap();
    assert!(homes.sandbox, "refusing to run outside ACE_HOME sandbox");
    let config = homes.codex_home.join("config.toml");
    let path = fsutil::display(&config);
    let original = fs::read(&config).unwrap();
    let key = "developer_instructions";
    let read = actions::read_toml_text(&path, key).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let backups = BackupStore::new(tmp.path().to_path_buf(), 5);

    // Saving the value it already has changes nothing.
    let current = read.value.clone().unwrap_or_default();
    if read.value.is_some() {
        let plan =
            actions::plan_set_toml_text(&homes, &path, key, current.clone(), read.hash.clone())
                .unwrap();
        apply(&homes, &backups, &plan);
        assert_eq!(fs::read(&config).unwrap(), original);
        assert_eq!(fsutil::mode_of(&fs::metadata(&config).unwrap()), 0o600);
    }

    // A real edit reads back as written and keeps the mode; then restore the original bytes.
    let edited = format!("{current}Sandbox line with \"quotes\" and \\ backslash.\n");
    let hash = actions::read_toml_text(&path, key).unwrap().hash;
    let plan = actions::plan_set_toml_text(&homes, &path, key, edited.clone(), hash).unwrap();
    apply(&homes, &backups, &plan);
    let after = actions::read_toml_text(&path, key).unwrap();
    assert_eq!(after.value.as_deref(), Some(edited.as_str()));
    assert_eq!(fsutil::mode_of(&fs::metadata(&config).unwrap()), 0o600);
    // And saving that value again is a no-op, even when the original file didn't set the key.
    let written = fs::read(&config).unwrap();
    let plan = actions::plan_set_toml_text(&homes, &path, key, edited, after.hash).unwrap();
    apply(&homes, &backups, &plan);
    assert_eq!(fs::read(&config).unwrap(), written);
    fs::write(&config, &original).unwrap();
    assert_eq!(fs::read(&config).unwrap(), original);
    println!("developer_instructions: no-op save byte-identical, edit round-trips, mode 600");
}
