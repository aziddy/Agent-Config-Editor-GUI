import type { MemoryJob } from "./types";

// Codex CLI 0.179.0, state/src/runtime/memories.rs, try_claim_global_phase2_job.
// This is independent of the configurable per-chat idle period used for extraction.
const COOLDOWN_SECONDS = 6 * 60 * 60;

export function eligibility(job: MemoryJob | null, now: number) {
  if (!job) return { label: "Unknown", reason: "No consolidation recorded yet." };
  if (job.status === "running") {
    return { label: "In progress", reason: "Codex is combining notes across chats." };
  }

  const success = !job.hasError && (job.status === "done" || job.status === "pending");
  const cooldown = success && job.finishedAt !== null ? job.finishedAt + COOLDOWN_SECONDS : null;
  const retry = job.retryAt;
  if (retry !== null && retry > now && retry > (cooldown ?? 0)) {
    return {
      at: retry,
      reason: "The last attempt failed. Codex can retry on its first check after the wait.",
    };
  }
  if (cooldown !== null && cooldown > now) {
    return {
      at: cooldown,
      reason:
        job.status === "pending"
          ? "Work is queued. Codex waits 6 hours after success, then can run on its next check."
          : "Codex waits 6 hours after success. No new work is queued.",
    };
  }
  switch (job.status) {
    case "pending":
      return {
        label: "Now",
        reason: job.hasError
          ? "The last attempt failed. Work is queued for the next Codex check."
          : "Work is queued for the next Codex check.",
      };
    case "done":
      return { label: "Now", reason: "The cooldown has ended. No new work is queued." };
    case "expired":
      return { label: "Now", reason: "The last attempt expired without a result. Codex can try again." };
    case "error":
      return { label: "Now", reason: "The last attempt failed. Codex can retry on its next check." };
    default:
      return { label: "Unknown", reason: "Codex has no timing information for this job." };
  }
}

export function timeRemaining(seconds: number) {
  if (seconds < 60) return "Less than a minute";
  const minutes = Math.ceil(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}
