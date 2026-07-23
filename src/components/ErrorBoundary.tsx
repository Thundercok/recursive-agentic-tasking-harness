import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  scopeLabel?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[RAT ErrorBoundary:${this.props.scopeLabel ?? 'app'}]`, error, info);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const scope = this.props.scopeLabel ?? 'Workspace';

    return (
      <div className="flex min-h-dvh w-full items-center justify-center bg-[var(--bg)] px-6 py-8 text-[var(--ink)]">
        <div className="w-full max-w-[420px] space-y-4">
          <h1 className="text-[16px] font-semibold text-[var(--ink)]">
            {scope} encountered an error
          </h1>
          <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] p-3 font-mono text-[12px] text-[var(--danger)]">
            {this.state.message}
          </pre>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="h-8 rounded-[6px] bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:opacity-90 cursor-pointer"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
