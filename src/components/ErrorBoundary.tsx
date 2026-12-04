import React from 'react';
import { AlertTriangle, Check, Copy, FolderOpen, RotateCcw } from 'lucide-react';
import { virgoBridge } from '../ipc/virgoBridge';
import { virgoLog } from '../utils/logger';

interface State {
  hasError: boolean;
  message: string;
  stack: string;
  copied: boolean;
  crashPath: string | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      stack: '',
      copied: false,
      crashPath: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error in Virgo Studio.',
      stack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const details = `${error?.stack || error?.message || 'Unknown error'}\n\nComponent Stack:\n${info.componentStack || ''}`;
    virgoLog.log(
      'crash',
      'react.ErrorBoundary',
      error?.message || 'Unhandled React render crash',
      details,
      true
    );
    if (virgoBridge.isDesktop()) {
      void virgoBridge
        .logsTail(1)
        .then((res) => {
          const latest = res.crash_reports?.[0]?.path || res.logs_dir || null;
          if (latest) this.setState({ crashPath: latest });
        })
        .catch(() => {});
    }
  }

  private handleCopyReport = async () => {
    try {
      if (virgoBridge.isDesktop()) {
        const res = await virgoBridge.logsExportBundle(`UI Crash: ${this.state.message}`);
        await navigator.clipboard.writeText(res.content);
        this.setState({ copied: true, crashPath: res.path });
      } else {
        await navigator.clipboard.writeText(`${this.state.message}\n\n${this.state.stack}`);
        this.setState({ copied: true });
      }
      window.setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  private handleOpenLogs = async () => {
    if (!virgoBridge.isDesktop()) return;
    try {
      const res = await virgoBridge.logsTail(1);
      if (res.logs_dir) {
        await virgoBridge.openExportsFolder(res.logs_dir);
      }
    } catch {
      // ignore
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen w-screen virgo-bg text-[var(--v-text)] flex items-center justify-center p-6">
          <div className="max-w-xl w-full rounded-xl border border-rose-500/45 virgo-panel p-6 shadow-2xl space-y-4 virgo-modal-enter">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <div>
                <h1 className="text-base font-bold">Virgo Studio recovered from a UI error</h1>
                <p className="text-[11px] text-[var(--v-muted)]">
                  A sanitized crash report has been saved automatically to your logs folder.
                </p>
              </div>
            </div>
            <p className="text-xs text-[var(--v-muted)] leading-relaxed">
              Your project is safely autosaved inside its split-folder workspace and SQLite WAL
              history. Reload the interface to continue working without losing edits.
            </p>
            <pre className="text-[11px] font-mono bg-black/45 border border-[var(--v-border)] rounded-lg p-3 overflow-auto max-h-44 text-rose-200 whitespace-pre-wrap">
              {this.state.message}
              {this.state.stack ? `\n\n${this.state.stack.slice(0, 900)}` : ''}
            </pre>
            {this.state.crashPath && (
              <div className="text-[10.5px] font-mono text-[var(--v-muted)] truncate">
                Log saved: <span className="text-[var(--v-primary-green)]">{this.state.crashPath}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                onClick={() => window.location.reload()}
                className="virgo-cta-btn inline-flex items-center gap-2 px-4 py-2 rounded-lg font-semibold text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reload Studio Interface
              </button>
              <button
                onClick={() => void this.handleCopyReport()}
                className="studio-btn py-2 px-3 text-xs"
              >
                {this.state.copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    Copied Bug Report
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Bug Report
                  </>
                )}
              </button>
              {virgoBridge.isDesktop() && (
                <button
                  onClick={() => void this.handleOpenLogs()}
                  className="studio-btn py-2 px-3 text-xs"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Open Logs Folder
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
