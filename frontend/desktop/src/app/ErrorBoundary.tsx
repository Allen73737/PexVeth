import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, EmptyState } from "@pexveth/shared-ui";

interface State {
  error: Error | null;
}

/** Contains a crashing workspace so the shell (nav, palette, status) stays usable. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Structured file logging arrives in M1; console reaches the WebView devtools meanwhile.
    console.error("[PexVeth] workspace crashed", error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <EmptyState
        title="This workspace hit an error"
        actions={
          <Button variant="secondary" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
        }
      >
        <code className="pv-selectable">{this.state.error.message}</code>
      </EmptyState>
    );
  }
}
