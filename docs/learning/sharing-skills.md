# Share skills across Codex, Antigravity and Claude Code

In Agent Config Editor, choose **Agents Shared** and then **User** for a global skill or **Projects** for a repository. Click **New skill**, confirm the destination and scope, enter a name, and review the diff before clicking **Apply**. The editor creates `.agents/skills/<name>/SKILL.md` under the selected root. It leaves installer records and agent-specific links alone.

## Control automatic invocation

Select a shared skill and open **Overview**. Each switch under **Automatic invocation** lets the named tool choose the skill automatically when the switch is on. A missing setting defaults to allowed.

| Switch | File | Setting when blocked | Manual invocation |
| --- | --- | --- | --- |
| Codex | `agents/openai.yaml` | `policy.allow_implicit_invocation` set to `false` | `$name` |
| Antigravity / Claude Code | `SKILL.md` frontmatter | `disable-model-invocation` set to `true` | `/name` |

**Block both** keeps manual invocation available for an enabled skill that the tool loads and allows you to invoke. **Enabled in Codex** separately controls whether Codex loads the skill. Claude Code reads the frontmatter when it discovers the same file, for example through a symlink. Other tools may interpret these files differently.

Use the **Implicit invocation** filter to find **Mixed** skills where the two settings disagree. Choose **Allow both** or **Block both** to align them. Review the diff for each changed file and click **Apply** once. If either setting is **Unknown**, you can change the readable one separately and fix the other in **Editor**.

## Make a shared skill available in Claude Code

Keep one copy under `~/.agents/skills/` for Codex. For each skill Claude Code should load, put a symlink directly in `~/.claude/skills/` pointing to the folder with `SKILL.md`. The target can be nested. [Claude Code docs](https://code.claude.com/docs/en/skills#choose-where-skills-load)

```sh
mkdir -p "$HOME/.claude/skills"
ln -s "$HOME/.agents/skills/cmux" "$HOME/.claude/skills/"
ln -s "$HOME/.agents/skills/cmux-architecture" "$HOME/.claude/skills/"
```

Codex CLI searches nested folders in `~/.agents/skills/`. Agent Config Editor checks immediate skill folders there and marks them **Installer-managed** when their names appear in `~/.agents/.skill-lock.json`, the default global lock file for `npx skills`. The **Show ~/.agents skills** preference controls global shared skills only. [Codex scanner](https://github.com/openai/codex/blob/main/codex-rs/ext/skills/src/loader/host.rs#L105-L110) · [Editor scanner](../../src-tauri/src/codex/skills.rs)
