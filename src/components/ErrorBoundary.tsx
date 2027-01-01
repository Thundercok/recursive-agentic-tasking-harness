import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isBundleError } from '../engine/bundleError';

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
    if (isBundleError(this.state.message)) { window.location.reload(); return; }
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const scope = this.props.scopeLabel ?? 'Workspace';
    const compact = Boolean(this.props.compact);

    return (
      <div
        role="alert"
        className={
          compact
            ? 'flex h-full min-h-[220px] w-full items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-5 py-6 text-[var(--ink)]'
            : 'flex min-h-dvh w-full items-center justify-center bg-[var(--bg)] px-6 py-8 text-[var(--ink)]'
        }
      >
        <div className="w-full max-w-[400px] space-y-3">
          <div className="text-[14px] font-semibold text-[var(--ink)]">
            {isBundleError(this.state.message) ? 'RAT has been updated' : `${scope} encountered an error`}
          </div>
          <pre className="max-h-[120px] overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 font-mono text-[12.5px] text-[var(--danger)] whitespace-pre-wrap">
            {isBundleError(this.state.message) ? 'Reload to open the current version.' : this.state.message}
          </pre>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="h-8 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
            >
              {isBundleError(this.state.message) ? 'Reload RAT' : 'Try again'}
            </button>
            {!compact ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Reload
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
