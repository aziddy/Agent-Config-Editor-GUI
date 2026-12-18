import { Component, type ReactNode } from "react";

/**
 * Shows `fallback` in place of its children when they throw while rendering or in an effect, so one
 * broken panel doesn't blank the whole window. Give it a new `key` to try the children again.
 */
export class ErrorBoundary extends Component<
  { fallback: (error: unknown) => ReactNode; children: ReactNode },
  { failed: boolean; error: unknown }
> {
  override state: { failed: boolean; error: unknown } = { failed: false, error: null };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  override render() {
    return this.state.failed ? this.props.fallback(this.state.error) : this.props.children;
  }
}
