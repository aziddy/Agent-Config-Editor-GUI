import { expect, it } from "vitest";
import { eligibility, timeRemaining } from "./consolidation";
import type { MemoryJob } from "./types";

const finishedAt = 1_797_644_191;
const job: MemoryJob = {
  status: "pending",
  startedAt: finishedAt - 331,
  finishedAt,
  retryAt: null,
  hasError: false,
};
const now = finishedAt + 1000;

it("measures the six-hour wait from the previous finish even when another run is pending", () => {
  const next = finishedAt + 21600;
  expect(eligibility(job, now).at).toBe(next);
  expect(eligibility({ ...job, status: "done" }, now).at).toBe(next);
  expect(eligibility(job, next - 1).at).toBe(next);
  expect(eligibility(job, next).label).toBe("Now");
  expect(timeRemaining(3601)).toBe("1h 1m");
  expect(timeRemaining(59)).toBe("Less than a minute");
});

it("handles retry, active, expired, missing and never-started jobs without making up a success", () => {
  const failed = { ...job, status: "error", hasError: true, retryAt: now + 200 };
  expect(eligibility(failed, now).at).toBe(now + 200);
  expect(eligibility(failed, now + 200).label).toBe("Now");
  expect(eligibility({ ...job, hasError: true }, now).label).toBe("Now");
  expect(eligibility({ ...job, startedAt: null, finishedAt: null }, now).label).toBe("Now");
  expect(eligibility({ ...job, status: "running", finishedAt: null }, now).label).toBe("In progress");
  expect(eligibility({ ...job, status: "expired", finishedAt: null }, now).label).toBe("Now");
  expect(eligibility(null, now).label).toBe("Unknown");
});
