use agent_config_editor_lib::actions::{
    plan_set_shared_skill_invocation, SharedInvocationTarget as Target,
};
use agent_config_editor_lib::error::{AppResult, ErrorCode};
use agent_config_editor_lib::fsutil::{self, BackupStore, Homes};
use agent_config_editor_lib::model::{AppSettings, WritePlan};
use agent_config_editor_lib::scan::scan_all;
use agent_config_editor_lib::writeplan::{self, ApplyCtx};
use std::fs;
use std::path::PathBuf;

const MARKDOWN: &str = "---\r\nname: demo\r\n# keep\r\ndisable-model-invocation: false  # auto\r\ncustom: { keep: true }\r\n...\r\n# Body\r\ndisable-model-invocation: false\r\n";
const POLICY: &str = "# keep\ninterface: { display_name: 'Demo' }\npolicy:\n  allow_implicit_invocation: true # auto\n";

struct Fixture {
    _temp: tempfile::TempDir,
    homes: Homes,
    skill: PathBuf,
    policy: PathBuf,
    backups: BackupStore,
}

impl Fixture {
    fn new(markdown: &str) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let mut homes = Homes::for_test(temp.path().canonicalize().unwrap());
        homes.allow_project_writes = false;
        let dir = homes.agents_dir.join("skills/demo");
        let skill = dir.join("SKILL.md");
        fsutil::atomic_write(&skill, markdown, Some(0o600)).unwrap();
        let policy = dir.join("agents/openai.yaml");
        let backups = BackupStore::new(homes.home.join("backups"), 5);
        Self {
            _temp: temp,
            homes,
            skill,
            policy,
            backups,
        }
    }

    fn id(&self) -> String {
        format!("codex:skill:{}", self.skill.display())
    }

    fn preview(&self, target: Target, allowed: bool) -> AppResult<WritePlan> {
        plan_set_shared_skill_invocation(
            &self.homes,
            &self.id(),
            target,
            allowed,
            fsutil::file_hash(&self.skill).unwrap(),
            fsutil::file_hash(&self.policy),
        )
    }

    fn apply(&self, plan: &WritePlan) -> AppResult<()> {
        let ctx = ApplyCtx {
            homes: &self.homes,
            backups: &self.backups,
            on_written: &|_| {},
        };
        writeplan::apply(&ctx, plan).map(|_| ())
    }

    fn assert_states(&self, codex: Option<bool>, frontmatter: Option<bool>) {
        let snapshot = scan_all(&self.homes, &AppSettings::default());
        let skill = snapshot.skills.iter().find(|s| s.id == self.id()).unwrap();
        assert!(skill.is_shared);
        assert_eq!(skill.enabled.enabled, Some(true));
        assert_eq!(skill.allow_implicit_invocation, codex);
        assert_eq!(skill.shared_frontmatter_invocation, frontmatter);
        assert_eq!(
            snapshot
                .file_hashes
                .get(&fsutil::display(&self.policy))
                .and_then(serde_json::Value::as_str),
            fsutil::file_hash(&self.policy).as_deref()
        );
        for (state, file) in [(codex, &self.policy), (frontmatter, &self.skill)] {
            assert_eq!(
                snapshot
                    .warnings
                    .iter()
                    .any(|w| w.file.as_deref() == Some(&fsutil::display(file))),
                state.is_none()
            );
        }
    }
}

#[test]
fn independent_switches_use_opposite_flags_and_leave_the_other_file_alone() {
    let f = Fixture::new("# Demo\r\n");
    f.assert_states(Some(true), Some(true));
    let markdown = f.preview(Target::Frontmatter, false).unwrap();
    assert!(markdown.paired.is_none());
    assert!(!f.policy.exists());
    f.apply(&markdown).unwrap();
    let blocked = "---\r\ndisable-model-invocation: true\r\n---\r\n# Demo\r\n";
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), blocked);
    assert!(!f.policy.exists());
    f.assert_states(Some(true), Some(false));

    let codex = f.preview(Target::Codex, false).unwrap();
    assert!(codex.paired.is_none());
    assert!(!f.policy.exists());
    f.apply(&codex).unwrap();
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), blocked);
    f.assert_states(Some(false), Some(false));

    f.apply(&f.preview(Target::Frontmatter, true).unwrap())
        .unwrap();
    f.assert_states(Some(false), Some(true));
    assert!(!f.homes.codex_home.join("config.toml").exists());
}

#[test]
fn project_pair_creates_only_local_metadata_and_keeps_the_global_copy_unchanged() {
    let f = Fixture::new(MARKDOWN);
    let project = f.homes.home.join("work repo");
    let dir = project.join(".agents/skills/demo");
    let skill_file = dir.join("SKILL.md");
    let policy = dir.join("agents/openai.yaml");
    let base = "---\nname: demo\n---\n# Project instructions\n";
    fsutil::atomic_write(&skill_file, base, None).unwrap();
    fs::write(
        &f.homes.claude_state,
        serde_json::json!({
            "projects": { fsutil::display(&project): {} }
        })
        .to_string(),
    )
    .unwrap();
    let scan_project = || {
        scan_all(&f.homes, &AppSettings::default())
            .skills
            .into_iter()
            .find(|s| s.origin.file == fsutil::display(&skill_file))
            .unwrap()
    };
    let entry = scan_project();
    let plan = plan_set_shared_skill_invocation(
        &f.homes,
        &entry.id,
        Target::Both,
        false,
        entry.content_hash,
        None,
    )
    .unwrap();
    assert!(!dir.join("agents").exists());
    assert_eq!(fs::read_to_string(&skill_file).unwrap(), base);
    f.apply(&plan).unwrap();
    let updated = scan_project();
    assert_eq!(updated.allow_implicit_invocation, Some(false));
    assert_eq!(updated.shared_frontmatter_invocation, Some(false));
    assert_eq!(
        fs::read_to_string(policy).unwrap(),
        "policy:\n  allow_implicit_invocation: false\n"
    );
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), MARKDOWN);
    assert!(!f.policy.exists());
}

#[test]
fn two_diffs_round_trip_preserving_comments_modes_and_backups() {
    let f = Fixture::new(MARKDOWN);
    fsutil::atomic_write(&f.policy, POLICY, Some(0o600)).unwrap();
    let plan = f.preview(Target::Both, false).unwrap();
    let paired = plan.paired.as_ref().unwrap();
    assert!(plan
        .unified_diff
        .contains("+disable-model-invocation: true  # auto"));
    assert!(paired
        .unified_diff
        .contains("+  allow_implicit_invocation: false # auto"));
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), MARKDOWN);
    assert_eq!(fs::read_to_string(&f.policy).unwrap(), POLICY);
    let serialized = serde_json::to_value(&plan).unwrap();
    assert!(serialized["paired"]["unifiedDiff"].is_string());
    f.apply(&serde_json::from_value(serialized).unwrap())
        .unwrap();
    f.assert_states(Some(false), Some(false));
    assert_eq!(
        fs::read_to_string(&f.skill).unwrap(),
        MARKDOWN.replacen("false", "true", 1)
    );
    assert_eq!(
        fs::read_to_string(&f.policy).unwrap(),
        POLICY.replace("true", "false")
    );
    for (file, before) in [(&f.skill, MARKDOWN), (&f.policy, POLICY)] {
        let backups = f.backups.list(file).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read_to_string(&backups[0].path).unwrap(), before);
        assert_eq!(fsutil::mode_of(&fs::metadata(file).unwrap()), 0o600);
    }
    f.apply(&f.preview(Target::Both, true).unwrap()).unwrap();
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), MARKDOWN);
    assert_eq!(fs::read_to_string(&f.policy).unwrap(), POLICY);
    f.assert_states(Some(true), Some(true));
}

#[test]
fn setting_both_changes_only_the_mismatched_file_and_respects_absent_defaults() {
    let f = Fixture::new("---\nname: demo\ndisable-model-invocation: true\n---\n");
    let plan = f.preview(Target::Both, true).unwrap();
    assert!(plan.paired.as_ref().unwrap().unified_diff.is_empty());
    f.apply(&plan).unwrap();
    assert!(!f.policy.parent().unwrap().exists());
    assert!(f.preview(Target::Both, true).is_err());
    assert!(f.preview(Target::Codex, true).is_err());
    f.assert_states(Some(true), Some(true));

    f.apply(&f.preview(Target::Frontmatter, false).unwrap())
        .unwrap();
    let plan = f.preview(Target::Both, false).unwrap();
    assert_eq!(plan.path, fsutil::display(&f.policy));
    assert!(plan.paired.as_ref().unwrap().unified_diff.is_empty());
    let backups_before = f.backups.list(&f.skill).unwrap();
    f.apply(&plan).unwrap();
    assert_eq!(f.backups.list(&f.skill).unwrap(), backups_before);
    f.assert_states(Some(false), Some(false));
}

#[test]
fn unreadable_settings_block_combined_edits_but_leave_the_other_switch_available() {
    let f = Fixture::new("---\ndisable-model-invocation: maybe\n---\n");
    f.assert_states(Some(true), None);
    assert_eq!(
        f.preview(Target::Both, false).unwrap_err().code,
        ErrorCode::Parse
    );
    assert!(f.preview(Target::Frontmatter, false).is_err());
    f.apply(&f.preview(Target::Codex, false).unwrap()).unwrap();
    f.assert_states(Some(false), None);
    fs::write(&f.skill, MARKDOWN).unwrap();
    fs::write(&f.policy, "policy: [").unwrap();
    f.assert_states(None, Some(true));
    assert_eq!(
        f.preview(Target::Both, false).unwrap_err().code,
        ErrorCode::Parse
    );
    f.apply(&f.preview(Target::Frontmatter, false).unwrap())
        .unwrap();
    assert_eq!(fs::read_to_string(&f.policy).unwrap(), "policy: [");
    f.assert_states(None, Some(false));
}

#[test]
fn stale_inputs_and_concurrent_changes_stop_the_pair_before_writes() {
    let f = Fixture::new(MARKDOWN);
    let preview = f.preview(Target::Both, false).unwrap();
    assert!(!f.policy.exists());
    fsutil::atomic_write(&f.policy, POLICY, None).unwrap();
    assert_eq!(
        plan_set_shared_skill_invocation(
            &f.homes,
            &f.id(),
            Target::Both,
            false,
            fsutil::file_hash(&f.skill).unwrap(),
            None
        )
        .unwrap_err()
        .code,
        ErrorCode::ExternalChange
    );
    assert_eq!(
        f.apply(&preview).unwrap_err().code,
        ErrorCode::ExternalChange
    );
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), MARKDOWN);
    assert!(f.backups.list(&f.skill).unwrap().is_empty());

    let preview = f.preview(Target::Both, false).unwrap();
    fs::write(&f.skill, "# changed").unwrap();
    assert_eq!(
        f.apply(&preview).unwrap_err().code,
        ErrorCode::ExternalChange
    );
    assert_eq!(fs::read_to_string(&f.policy).unwrap(), POLICY);
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), "# changed");

    fs::write(&f.skill, "---\ndisable-model-invocation: true\n---\n").unwrap();
    let preview = f.preview(Target::Both, false).unwrap();
    assert_eq!(preview.path, fsutil::display(&f.policy));
    fs::write(&f.skill, MARKDOWN).unwrap();
    assert_eq!(
        f.apply(&preview).unwrap_err().code,
        ErrorCode::ExternalChange
    );
    assert_eq!(fs::read_to_string(&f.policy).unwrap(), POLICY);
}

#[test]
fn late_conflict_restores_the_first_file_unless_another_writer_has_changed_it() {
    for concurrent_edit in [false, true] {
        let f = Fixture::new("---\nname: demo\n---\n# Keep\n");
        let original = fs::read_to_string(&f.skill).unwrap();
        let preview = f.preview(Target::Both, false).unwrap();
        let ctx = ApplyCtx {
            homes: &f.homes,
            backups: &f.backups,
            on_written: &|p| {
                if p == f.skill && !f.policy.exists() {
                    fsutil::atomic_write(&f.policy, POLICY, None).unwrap();
                    if concurrent_edit {
                        fs::write(&f.skill, "external edit").unwrap();
                    }
                }
            },
        };
        let error = writeplan::apply(&ctx, &preview).unwrap_err();
        if concurrent_edit {
            assert_eq!(error.code, ErrorCode::Conflict);
            assert_eq!(fs::read_to_string(&f.skill).unwrap(), "external edit");
        } else {
            assert_eq!(error.code, ErrorCode::ExternalChange);
            assert_eq!(fs::read_to_string(&f.skill).unwrap(), original);
        }
        assert_eq!(fs::read_to_string(&f.policy).unwrap(), POLICY);
    }
}

#[cfg(unix)]
#[test]
fn newly_linked_metadata_directory_cannot_redirect_a_preview() {
    let f = Fixture::new(MARKDOWN);
    let preview = f.preview(Target::Both, false).unwrap();
    let other = f.homes.home.join("other");
    fs::create_dir(&other).unwrap();
    std::os::unix::fs::symlink(&other, f.policy.parent().unwrap()).unwrap();
    assert_eq!(
        f.apply(&preview).unwrap_err().code,
        ErrorCode::ExternalChange
    );
    assert!(!other.join("openai.yaml").exists());
    assert_eq!(fs::read_to_string(&f.skill).unwrap(), MARKDOWN);
}

#[test]
fn shared_changes_require_a_shared_skill_and_respect_read_only_mode() {
    let mut f = Fixture::new(MARKDOWN);
    let standalone = f.homes.codex_home.join("skills/demo/SKILL.md");
    fsutil::atomic_write(&standalone, MARKDOWN, None).unwrap();
    assert_eq!(
        plan_set_shared_skill_invocation(
            &f.homes,
            &format!("codex:skill:{}", standalone.display()),
            Target::Both,
            false,
            fsutil::file_hash(&standalone).unwrap(),
            None
        )
        .unwrap_err()
        .code,
        ErrorCode::InvalidInput
    );
    f.homes.read_only = true;
    assert_eq!(
        f.preview(Target::Both, false).unwrap_err().code,
        ErrorCode::ReadOnly
    );
}
