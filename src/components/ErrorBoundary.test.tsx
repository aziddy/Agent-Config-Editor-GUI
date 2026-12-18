// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

afterEach(cleanup);

function Broken({ when }: { when: "render" | "effect" }): null {
  if (when === "render") throw new RangeError("Invalid range for replacement decoration");
  useEffect(() => {
    throw new RangeError("Invalid range for replacement decoration");
  }, []);
  return null;
}

it.each(["render", "effect"] as const)(
  "shows the fallback, not a blank window, when a child throws in %s",
  (when) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <div>
        <p>Still here</p>
        <ErrorBoundary fallback={(error) => <p>Couldn’t show this. {String(error)}</p>}>
          <Broken when={when} />
        </ErrorBoundary>
      </div>,
    );
    expect(screen.getByText("Still here")).toBeTruthy();
    expect(screen.getByText(/Couldn’t show this\. RangeError: Invalid range/)).toBeTruthy();
    logged.mockRestore();
  },
);

it("shows its children when nothing throws", () => {
  render(
    <ErrorBoundary fallback={() => <p>fallback</p>}>
      <p>fine</p>
    </ErrorBoundary>,
  );
  expect(screen.getByText("fine")).toBeTruthy();
  expect(screen.queryByText("fallback")).toBeNull();
});
