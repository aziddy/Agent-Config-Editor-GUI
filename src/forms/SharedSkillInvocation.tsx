import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { invocationStatus } from "@/lib/entities";
import { useRequestPlan } from "@/lib/mutations";
import { useSnapshot } from "@/lib/queries";
import { type AceRpc, rpc } from "@/lib/rpc";
import type { Skill } from "@/lib/types";
import { useUiStore } from "@/state/uiStore";

type Target = AceRpc["preview_set_shared_skill_invocation"]["args"]["target"];

export function SharedSkillInvocation({ skill, dirty }: { skill: Skill; dirty: boolean }) {
  const snapshot = useSnapshot();
  const requestPlan = useRequestPlan();
  const [busy, setBusy] = useState(false);
  const navigating = useUiStore((s) => s.navigationPending);
  const status = invocationStatus(skill);
  const disabled = busy || navigating || !snapshot.data?.homes || snapshot.data.homes.readOnly;
  const policies = [
    {
      target: "codex",
      label: "Codex",
      file: "agents/openai.yaml",
      key: "policy.allow_implicit_invocation",
      allowed: skill.allowImplicitInvocation,
    },
    {
      target: "frontmatter",
      label: "Antigravity / Claude Code",
      file: "SKILL.md",
      key: "disable-model-invocation",
      allowed: skill.sharedFrontmatterInvocation,
    },
  ] as const;

  async function preview(target: Target, allowed: boolean) {
    setBusy(true);
    try {
      await requestPlan(() =>
        rpc("preview_set_shared_skill_invocation", {
          skillId: skill.id,
          target,
          allowed,
          skillHash: skill.contentHash,
          policyHash: snapshot.data?.fileHashes[`${skill.dir}/agents/openai.yaml`] ?? null,
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Automatic invocation" className="space-y-2 rounded-md border px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Automatic invocation</h3>
          {status === "mixed" && <Badge variant="muted">Mixed</Badge>}
        </div>
        <div className="flex gap-1.5">
          {[true, false].map((allowed) => (
            <Button
              key={String(allowed)}
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={
                disabled || dirty || status === "unknown" || status === (allowed ? "allowed" : "blocked")
              }
              onClick={() => void preview("both", allowed)}
            >
              {allowed ? "Allow both" : "Block both"}
            </Button>
          ))}
        </div>
      </div>
      <div className="divide-y">
        {policies.map(({ target, label, file, key, allowed }) => (
          <div key={target} className="flex items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                {label}
                {allowed !== null && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {allowed ? "Allowed" : "Blocked"}
                  </span>
                )}
              </p>
              <p className="break-words font-mono text-[11px] text-muted-foreground">
                {file} · {key}
              </p>
            </div>
            {allowed === null ? (
              <Badge variant="muted">Unknown</Badge>
            ) : (
              <Switch
                aria-label={`Allow automatic invocation in ${label}`}
                checked={allowed}
                disabled={disabled || (target === "frontmatter" && dirty)}
                onCheckedChange={(value) => void preview(target, value)}
              />
            )}
          </div>
        ))}
      </div>
      {status === "unknown" && (
        <p className="text-xs text-destructive">Check the unreadable policy in the Editor tab.</p>
      )}
      {dirty && (
        <p className="text-xs text-muted-foreground">
          Save or reset the fields below before changing SKILL.md.
        </p>
      )}
      <p className="break-words text-xs leading-relaxed text-muted-foreground">
        You can still invoke an enabled skill with <code>${skill.name}</code> in Codex or{" "}
        <code>/{skill.name}</code> in Antigravity. Claude Code reads the Antigravity setting when it loads
        this SKILL.md.
      </p>
    </section>
  );
}
