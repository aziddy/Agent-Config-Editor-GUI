use agent_config_editor_lib::actions::{
    plan_create_entity, plan_create_shared_skill, NewEntityKind,
};
use agent_config_editor_lib::error::ErrorCode;
use agent_config_editor_lib::fsutil::{display, BackupStore, Homes};
use agent_config_editor_lib::model::{Agent, AppSettings, Scope};
use agent_config_editor_lib::scan::scan_all;
use agent_config_editor_lib::writeplan::{apply, ApplyCtx};
use std::fs;

#[test]
fn shared_skill_creation_previews_then_rescans_in_both_scopes() {
    let temp = tempfile::tempdir().unwrap();
    let homes = Homes::for_test(temp.path());
    let project = homes.home.join("my repo");
    fs::create_dir(&project).unwrap();
    // The project is known only to Claude. The tracked home must not reappear as a project.
    fs::write(
        &homes.claude_state,
        serde_json::json!({"projects": {display(&project): {}, display(&homes.home): {}}})
            .to_string(),
    )
    .unwrap();
    let backups = BackupStore::new(homes.home.join("backups"), 3);
    let ctx = ApplyCtx {
        homes: &homes,
        backups: &backups,
        on_written: &|_| {},
    };
    let project_scope = Scope::Project {
        root: display(&project),
    };
    for (scope, root) in [(&Scope::User, &homes.home), (&project_scope, &project)] {
        let path = root.join(".agents/skills/my-skill/SKILL.md");
        let plan = plan_create_shared_skill(&homes, scope, "My Skill").unwrap();
        assert!(
            !root.join(".agents").exists(),
            "preview created a directory"
        );
        assert_eq!(plan.path, display(&path));
        assert!(plan.unified_diff.contains("+name: my-skill"));
        assert!(plan.base_hash.is_none());
        apply(&ctx, &plan).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), plan.new_text.unwrap());
        assert_eq!(
            plan_create_shared_skill(&homes, scope, "My Skill")
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
        let snapshot = scan_all(&homes, &AppSettings::default());
        let skill = snapshot
            .skills
            .iter()
            .find(|s| s.origin.file == display(&path))
            .unwrap();
        assert_eq!(&skill.scope, scope);
        assert!(skill.is_shared && !skill.lock_managed);
        assert_eq!(serde_json::to_value(skill).unwrap()["isShared"], true);
    }
    // Tracking a project in both agents must not create two shared entries.
    fs::create_dir_all(&homes.codex_home).unwrap();
    fs::write(
        homes.codex_home.join("config.toml"),
        format!("[projects.\"{}\"]\n", project.display()),
    )
    .unwrap();
    assert_eq!(scan_all(&homes, &AppSettings::default()).skills.len(), 2);
    let codex_plan = plan_create_entity(
        &homes,
        NewEntityKind::Skill,
        Agent::Codex,
        &Scope::User,
        "My Skill",
    )
    .unwrap();
    assert_eq!(
        codex_plan.path,
        display(&homes.codex_home.join("skills/my-skill/SKILL.md"))
    );
    assert!(!homes.agents_dir.join(".skill-lock.json").exists());
}

#[test]
fn shared_skill_plans_reject_invalid_destinations_and_protect_existing_files() {
    let temp = tempfile::tempdir().unwrap();
    let mut homes = Homes::for_test(temp.path().join("home"));
    fs::create_dir(&homes.home).unwrap();
    for scope in [
        Scope::System,
        Scope::Project {
            root: display(&homes.home),
        },
        Scope::Project {
            root: display(&homes.home.join("missing")),
        },
    ] {
        assert_eq!(
            plan_create_shared_skill(&homes, &scope, "test")
                .unwrap_err()
                .code,
            ErrorCode::InvalidInput
        );
    }
    homes.allow_project_writes = false;
    let outside = Scope::Project {
        root: display(temp.path()),
    };
    assert_eq!(
        plan_create_shared_skill(&homes, &outside, "test")
            .unwrap_err()
            .code,
        ErrorCode::ReadOnly
    );
    homes.read_only = true;
    assert_eq!(
        plan_create_shared_skill(&homes, &Scope::User, "test")
            .unwrap_err()
            .code,
        ErrorCode::ReadOnly
    );
    homes.read_only = false;
    let plan = plan_create_shared_skill(&homes, &Scope::User, "test").unwrap();
    fs::create_dir_all(homes.agents_dir.join("skills/test")).unwrap();
    fs::write(&plan.path, "external change").unwrap();
    let backups = BackupStore::new(temp.path().join("backups"), 3);
    let ctx = ApplyCtx {
        homes: &homes,
        backups: &backups,
        on_written: &|_| {},
    };
    assert_eq!(
        apply(&ctx, &plan).unwrap_err().code,
        ErrorCode::ExternalChange
    );
    assert_eq!(fs::read_to_string(&plan.path).unwrap(), "external change");
}
