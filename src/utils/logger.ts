import { virgoBridge } from '../ipc/virgoBridge';

export type FrontendLogLevel = 'info' | 'warn' | 'error' | 'crash';

let globalHandlersInstalled = false;

function formatUnknownError(err: unknown): { message: string; details: string } {
  if (err instanceof Error) {
    return {
      message: err.message || err.name || 'Unknown Error',
      details: err.stack || `${err.name}: ${err.message}`,
    };
  }
  if (typeof err === 'string') {
    return { message: err, details: err };
  }
  try {
    const s = JSON.stringify(err);
    return { message: s.slice(0, 300), details: s };
  } catch {
    return { message: String(err), details: String(err) };
  }
}

export const virgoLog = {
  log(
    level: FrontendLogLevel,
    target: string,
    message: string,
    details?: string,
    writeCrashReport = false
  ): void {
    const line = `[Virgo:${target}] ${message}`;
    if (level === 'crash' || level === 'error') {
      console.error(line, details || '');
    } else if (level === 'warn') {
      console.warn(line, details || '');
    } else {
      console.info(line);
    }

    if (virgoBridge.isDesktop()) {
      void virgoBridge
        .logFrontendEvent({
          level,
          target: `ui.${target}`,
          message,
          details,
          write_crash_report: writeCrashReport || level === 'crash',
        })
        .catch(() => {
          // Never throw from the logger itself
        });
    }
  },

  info(target: string, message: string): void {
    this.log('info', target, message);
  },

  warn(target: string, message: string, details?: string): void {
    this.log('warn', target, message, details);
  },

  error(target: string, message: string, err?: unknown): void {
    const formatted = err !== undefined ? formatUnknownError(err) : null;
    const msg = formatted ? `${message}: ${formatted.message}` : message;
    this.log('error', target, msg, formatted?.details);
  },

  crash(target: string, message: string, err?: unknown): void {
    const formatted = err !== undefined ? formatUnknownError(err) : null;
    const msg = formatted ? `${message}: ${formatted.message}` : message;
    this.log('crash', target, msg, formatted?.details || msg, true);
  },
};

export function installGlobalFrontendErrorHandlers(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    const err = event.error;
    const msg = event.message || 'Uncaught window error';
    const loc = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
    const details = err instanceof Error ? err.stack || err.message : `${msg}${loc}`;
    virgoLog.log('error', 'window.onerror', `${msg}${loc}`, details, false);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const { message, details } = formatUnknownError(event.reason);
    virgoLog.log('error', 'unhandledrejection', `Unhandled Promise rejection: ${message}`, details, false);
  });
}
