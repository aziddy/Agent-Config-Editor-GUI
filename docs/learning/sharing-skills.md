# Share skills between Codex and Claude Code

Keep one copy under `~/.agents/skills/` for Codex. For each skill Claude Code should load, put a symlink directly in `~/.claude/skills/` pointing to the folder with `SKILL.md`. The target can be nested. [Claude Code docs](https://code.claude.com/docs/en/skills#choose-where-skills-load)

```sh
mkdir -p "$HOME/.claude/skills"
ln -s "$HOME/.agents/skills/cmux" "$HOME/.claude/skills/"
ln -s "$HOME/.agents/skills/cmux-architecture" "$HOME/.claude/skills/"
```

Codex CLI searches nested folders in `~/.agents/skills/`. Agent Config Editor checks immediate skill folders there and marks them **Installer-managed** when their names appear in `~/.agents/.skill-lock.json`, the default global lock file for `npx skills`. [Codex scanner](https://github.com/openai/codex/blob/main/codex-rs/ext/skills/src/loader/host.rs#L105-L110) · [Editor scanner](../../src-tauri/src/codex/skills.rs#L40-L52)
