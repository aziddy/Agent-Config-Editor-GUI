// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionItem, SessionTranscript } from "@/lib/types";
import { ChatView } from "./ChatView";

vi.mock("@/lib/rpc", () => ({ rpc: vi.fn() }));

afterEach(cleanup);

function transcript(detail: SessionItem["detail"]): SessionTranscript {
  const base = { createdAt: null, durationMs: null, status: null, startedAt: null };
  return {
    session: { threadId: "thread", cwd: "/work/repo" },
    meta: { contextWindow: null },
    turns: [
      { ...base, id: "t1", index: 1, tokens: null, peakContext: null, finalItemId: null, shell: false },
    ],
    items: [
      {
        ...base,
        id: "u1",
        turn: 1,
        kind: "user",
        exitCode: null,
        failed: false,
        title: "Fix the login test",
        text: "Fix the login test",
        phase: null,
        nextCursor: null,
        hasBody: false,
        detail,
      },
    ],
    source: "log",
    rolloutPath: null,
    fork: null,
    notices: [],
  } as unknown as SessionTranscript;
}

function show(detail: SessionItem["detail"]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatView transcript={transcript(detail)} focus={null} query="" onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
}

it("shows nothing extra above a prompt without skills or images", () => {
  show({ skills: [], images: [] });
  expect(screen.getByText("Fix the login test")).toBeTruthy();
  expect(screen.queryByText("0")).toBeNull();
});

it("lists the skills and images sent with a prompt", () => {
  show({ skills: ["prep-issue"], images: ["/tmp/shot.png"] });
  expect(screen.getByText("$prep-issue")).toBeTruthy();
  expect(screen.getByText("shot.png")).toBeTruthy();
});
