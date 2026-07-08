import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { HardwareLed } from './HardwareOrnaments';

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
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[Agent-P Desk ErrorBoundary:${this.props.scopeLabel ?? 'app'}]`, error, info);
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

    if (this.props.compact) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="agent-p-paper-sheet relative max-w-sm rounded-xl p-6">
            <div className="mx-auto mb-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--danger-subtle)] text-[var(--danger)]">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <h3 className="font-display text-[14.5px] font-bold text-[var(--ink)]">{scope} hit a snag</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted)]">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={this.handleRetry}
              className="agent-p-hand-btn agent-p-hand-btn-primary mt-4 h-8 px-3.5 text-[12px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reload panel</span>
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="agent-p-desk-backdrop flex min-h-dvh w-full items-center justify-center px-4 py-8 text-[var(--ink)]">
        <div className="agent-p-companion-card relative w-full max-w-md p-6 sm:p-7">
          <div className="owca-seam-b mb-3 flex items-center gap-2.5 pb-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--danger-subtle)] text-[var(--danger)]">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <HardwareLed tone="red" size="xs" pulse />
                <h1 className="agent-p-engraved-text font-display text-[17px] font-bold leading-tight text-[var(--ink)]">
                  Something went wrong in Agent-P
                </h1>
              </div>
              <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">{scope} recovery</p>
            </div>
          </div>

          <p className="owca-recessed-slot px-3 py-2 font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
            {this.state.message}
          </p>

          <p className="mt-3 text-[12px] text-[var(--muted)]">
            Your threads and notes remain safely stored. Retry rendering, or reload the workspace.
          </p>

          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="agent-p-hand-btn agent-p-hand-btn-primary h-8 px-3.5 text-[12px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="agent-p-sticker-btn h-8 px-3 text-[12px]"
            >
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
