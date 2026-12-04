import { app, BrowserWindow, globalShortcut, ipcMain, Menu, powerMonitor, screen, shell } from 'electron';
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';

const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const BACKEND_URL = 'http://127.0.0.1:8765/api/health';
const SMOKE_TEST = process.argv.includes('--smoke-test');

// Allow Web Audio API playback immediately without Chromium gesture blocks
app.setName('Virgo Studio');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.virgostudio.app');
}

// Keep a single desktop instance (skip lock during automated smoke tests)
const gotSingleInstanceLock = SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let pythonProc: ChildProcess | null = null;
let backendBootPromise: Promise<boolean> | null = null;
let isQuitting = false;
let backendRestartTimestamps: number[] = [];

const REQUIRED_API_VERSION = 3;

function logBackendLine(line: string): void {
  try {
    const logDir = app.getPath('userData');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, 'virgo-backend.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // never crash GUI process on logging failure
  }
}

function fetchHealthVersion(url: string): Promise<{ alive: boolean; apiVersion: number }> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1200 }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ alive: (res.statusCode ?? 500) < 500, apiVersion: Number(parsed.api_version || 1) });
        } catch {
          resolve({ alive: (res.statusCode ?? 500) < 500, apiVersion: 1 });
        }
      });
    });
    req.on('error', () => resolve({ alive: false, apiVersion: 0 }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ alive: false, apiVersion: 0 });
    });
  });
}

function pingUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1200 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function ensurePythonBackend(): Promise<boolean> {
  if (backendBootPromise) return backendBootPromise;
  backendBootPromise = _ensurePythonBackendImpl().finally(() => {
    backendBootPromise = null;
  });
  return backendBootPromise;
}

async function _ensurePythonBackendImpl(): Promise<boolean> {
  const health = await fetchHealthVersion(BACKEND_URL);
  if (health.alive && health.apiVersion >= REQUIRED_API_VERSION) {
    return true;
  }

  // If an existing child process is still starting, wait briefly before spawning a duplicate
  if (pythonProc && !pythonProc.killed && pythonProc.exitCode === null) {
    for (let i = 0; i < 20; i++) {
      const h = await fetchHealthVersion(BACKEND_URL);
      if (h.alive) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  const venvPy = path.join(WORKSPACE_ROOT, '.venv', 'Scripts', 'python.exe');
  const pythonBin = fs.existsSync(venvPy) ? venvPy : 'py';
  const scriptPath = path.join(WORKSPACE_ROOT, 'python', 'state_server.py');
  const args = pythonBin === 'py' ? ['-3', scriptPath] : [scriptPath];

  // Write backend stdout/stderr directly to a file descriptor so a console-less Windows GUI
  // Electron process NEVER hits EBADF/EPIPE on process.stdout/stderr!
  let logFd: number | null = null;
  try {
    const logDir = app.getPath('userData');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, 'virgo-backend.log');
    // Trim oversized log on startup
    try {
      const st = fs.statSync(logPath);
      if (st.size > 2 * 1024 * 1024) {
        fs.truncateSync(logPath, 0);
      }
    } catch {
      // ignore if file does not exist yet
    }
    logFd = fs.openSync(logPath, 'a');
  } catch {
    logFd = null;
  }

  logBackendLine(`Spawning Python backend: ${pythonBin} ${args.join(' ')}`);

  let exitedEarly = false;
  const child = spawn(pythonBin, args, {
    cwd: WORKSPACE_ROOT,
    stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
    },
  });
  pythonProc = child;

  // Parent can close its copy of the fd immediately after spawn inherits it
  if (logFd !== null) {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
  }

  child.on('error', (err) => {
    exitedEarly = true;
    logBackendLine(`Python spawn error: ${err.message}`);
  });

  child.on('exit', (code, signal) => {
    exitedEarly = true;
    logBackendLine(`Python backend exited (code=${code}, signal=${signal})`);
    if (pythonProc === child) {
      pythonProc = null;
    }
    // Auto-revive if the desktop window is still open and we are not quitting
    if (!isQuitting && !SMOKE_TEST && mainWindow && !mainWindow.isDestroyed()) {
      const now = Date.now();
      backendRestartTimestamps = backendRestartTimestamps.filter((t) => now - t < 60_000);
      if (backendRestartTimestamps.length < 5) {
        backendRestartTimestamps.push(now);
        setTimeout(() => {
          if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
            void ensurePythonBackend();
          }
        }, 1200);
      } else {
        logBackendLine('Backend restart limit reached (5/min); waiting for manual ensure');
      }
    }
  });

  // Allow up to 20s for cold next-day boot (Windows Defender + cold disk cache)
  for (let i = 0; i < 80; i++) {
    const h = await fetchHealthVersion(BACKEND_URL);
    if (h.alive) {
      logBackendLine(`Python backend healthy (api_version=${h.apiVersion})`);
      return true;
    }
    if (exitedEarly) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  logBackendLine('Timed out waiting for Python backend health check');
  return false;
}

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

function getWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'virgo-window-state.json');
}

function loadWindowState(): WindowState {
  const primaryWa = screen.getPrimaryDisplay().workArea;
  const defaultWidth = Math.max(960, Math.min(1840, Math.round(primaryWa.width * 0.85)));
  const defaultHeight = Math.max(600, Math.min(1040, Math.round(primaryWa.height * 0.88)));

  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const rawW = Math.max(960, Number(parsed.width) || defaultWidth);
    const rawH = Math.max(600, Number(parsed.height) || defaultHeight);
    const hasPos = typeof parsed.x === 'number' && typeof parsed.y === 'number';

    const targetDisplay = hasPos
      ? screen.getDisplayMatching({ x: parsed.x, y: parsed.y, width: rawW, height: rawH })
      : screen.getPrimaryDisplay();
    const wa = targetDisplay.workArea;

    const width = Math.min(rawW, wa.width);
    const height = Math.min(rawH, wa.height);
    let x: number | undefined;
    let y: number | undefined;
    if (hasPos) {
      x = Math.max(wa.x, Math.min(wa.x + wa.width - width, parsed.x));
      y = Math.max(wa.y, Math.min(wa.y + wa.height - height, parsed.y));
    }

    return {
      width,
      height,
      x,
      y,
      maximized: !!parsed.maximized,
    };
  } catch {
    return {
      width: defaultWidth,
      height: defaultHeight,
      x: primaryWa.x + Math.round((primaryWa.width - defaultWidth) / 2),
      y: primaryWa.y + Math.round((primaryWa.height - defaultHeight) / 2),
    };
  }
}

function saveWindowState(win: BrowserWindow): void {
  if (SMOKE_TEST) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    const data: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized,
    };
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // ignore disk errors
  }
}

async function createWindow(): Promise<void> {
  // Start Python DSP backend in parallel so the window appears INSTANTLY with a loading screen
  // instead of making the user wait 5-20s staring at nothing!
  const backendReadyPromise = ensurePythonBackend();
  if (SMOKE_TEST) {
    await backendReadyPromise;
  }

  const iconPath = path.join(WORKSPACE_ROOT, 'assets', 'icons', 'virgo-daw.ico');
  const savedWin = loadWindowState();
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: savedWin.width,
    height: savedWin.height,
    x: savedWin.x,
    y: savedWin.y,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0913',
    title: 'Virgo Studio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: !SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);

  if (!SMOKE_TEST && savedWin.maximized) {
    mainWindow.maximize();
  }

  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleSaveBounds = () => {
    if (!mainWindow || SMOKE_TEST) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
    }, 250);
  };
  mainWindow.on('resize', scheduleSaveBounds);
  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('maximize', () => {
    scheduleSaveBounds();
    mainWindow?.webContents.send('window:maximized-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    scheduleSaveBounds();
    mainWindow?.webContents.send('window:maximized-changed', false);
  });
  mainWindow.on('close', () => {
    if (mainWindow) saveWindowState(mainWindow);
  });

  // Register Windows hardware media keys ONLY while Virgo Studio is focused so we never hijack Spotify/browsers
  const registerMediaKeys = () => {
    if (SMOKE_TEST) return;
    const bindings: Array<[string, string]> = [
      ['MediaPlayPause', 'play_pause'],
      ['MediaStop', 'stop'],
      ['MediaPreviousTrack', 'prev'],
      ['MediaNextTrack', 'next'],
    ];
    for (const [accel, action] of bindings) {
      try {
        if (!globalShortcut.isRegistered(accel)) {
          globalShortcut.register(accel, () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('media:command', action);
            }
          });
        }
      } catch {
        // ignore if OS/another app holds exclusive lock
      }
    }
  };
  const unregisterMediaKeys = () => {
    for (const accel of ['MediaPlayPause', 'MediaStop', 'MediaPreviousTrack', 'MediaNextTrack']) {
      try {
        if (globalShortcut.isRegistered(accel)) globalShortcut.unregister(accel);
      } catch {
        // ignore
      }
    }
  };
  mainWindow.on('focus', registerMediaKeys);
  mainWindow.on('blur', unregisterMediaKeys);
  mainWindow.on('closed', unregisterMediaKeys);

  const runtimeErrors: string[] = [];
  mainWindow.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) runtimeErrors.push(`console.error: ${message}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    runtimeErrors.push(`render-process-gone: ${details.reason}`);
  });

  const distIndex = path.join(WORKSPACE_ROOT, 'dist', 'index.html');
  const isElectronDevBinary = path.basename(process.execPath).toLowerCase() === 'electron.exe';
  const devServerAlive =
    !SMOKE_TEST &&
    (isElectronDevBinary || !fs.existsSync(distIndex)) &&
    (await pingUrl('http://127.0.0.1:5173'));
  if (devServerAlive) {
    await mainWindow.loadURL('http://127.0.0.1:5173');
  } else {
    await mainWindow.loadFile(distIndex);
  }

  if (SMOKE_TEST) {
    await new Promise((r) => setTimeout(r, 2400));
    const check = await mainWindow.webContents.executeJavaScript(`(async () => {
      const text = () => (document.getElementById('root')?.innerText || '').toLowerCase();
      const rawText = () => document.getElementById('root')?.innerText || '';
      const proText = text();
      const hasVirgoEmoji = rawText().includes('♍');
      const playModeBtn = Array.from(document.querySelectorAll('button')).find((b) => b.innerText.includes('Play Mode'));
      if (playModeBtn) playModeBtn.click();
      await new Promise((r) => setTimeout(r, 350));
      const jamText = text();
      const tourBtn = Array.from(document.querySelectorAll('button')).find((b) => b.innerText.includes('Interactive Walkthrough'));
      if (tourBtn) tourBtn.click();
      await new Promise((r) => setTimeout(r, 350));
      const tourText = text();
      return {
        len: proText.length,
        hasVirgo: proText.includes('virgo daw'),
        hasNoEmoji: !hasVirgoEmoji,
        hasMcpLive: proText.includes('mcp live'),
        hasArrangement: proText.includes('arrangement'),
        hasPlayMode: jamText.includes('play jam') && jamText.includes('melody blocks'),
        hasSpotlightTour: tourText.includes('play mode interactive tour') && tourText.includes('try it here'),
      };
    })()`);
    console.log('SMOKE_CHECK:', JSON.stringify(check));
    console.log('SMOKE_ERRORS:', JSON.stringify(runtimeErrors));
    const ok =
      check.len > 100 &&
      check.hasVirgo &&
      check.hasNoEmoji &&
      check.hasMcpLive &&
      check.hasArrangement &&
      check.hasPlayMode &&
      check.hasSpotlightTour &&
      runtimeErrors.length === 0;
    if (pythonProc && !pythonProc.killed) {
      pythonProc.kill();
    }
    app.exit(ok ? 0 : 1);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('backend:status', async () => ({
  online: await pingUrl(BACKEND_URL),
}));

ipcMain.handle('backend:ensure', async () => ({
  online: await ensurePythonBackend(),
}));

ipcMain.handle('window:minimize', () => {
  mainWindow?.minimize();
});

ipcMain.handle('window:maximizeToggle', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
  return mainWindow.isMaximized();
});

ipcMain.handle('window:close', () => {
  mainWindow?.close();
});

ipcMain.handle('window:isMaximized', () => {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false;
});

ipcMain.handle('window:setZoomFactor', (_evt, factor: number) => {
  if (!mainWindow || mainWindow.isDestroyed()) return 1;
  const clamped = Math.max(0.75, Math.min(1.5, Number(factor) || 1));
  mainWindow.webContents.setZoomFactor(clamped);
  return clamped;
});

ipcMain.handle('window:openDevTools', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isDevToolsOpened()) {
    mainWindow.webContents.closeDevTools();
  } else {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
});

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'package.json'), 'utf8'));
    return String(pkg.version || '1.0.0');
  } catch {
    return '1.0.0';
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function readLocalChangelog(): string {
  try {
    const p = path.join(WORKSPACE_ROOT, 'CHANGELOG.md');
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  } catch {
    // ignore
  }
  return '';
}

function fetchHttpsText(url: string, timeoutMs = 6000): Promise<string | null> {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        timeout: timeoutMs,
        headers: {
          'User-Agent': `Virgo-Studio/${readPackageVersion()}`,
        },
      },
      (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          res.resume();
          resolve(null);
          return;
        }
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve(body));
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

function extractTopChangelogVersion(changelogMd: string): string {
  if (!changelogMd) return '0.0.0';
  const m = changelogMd.match(/^##\s+\[?v?(\d+\.\d+\.\d+)\]?/m);
  return m ? m[1] : '0.0.0';
}

function extractVersionSummary(
  changelogMd: string,
  targetVersion?: string | null,
  currentVersion?: string | null
): string {
  if (!changelogMd) return '';
  const sections = changelogMd.split(/^##\s+/m).slice(1);
  if (!sections.length) return '';

  // Include all releases newer than currentVersion (up to 3) so users skipping releases see everything new
  if (currentVersion) {
    const newer = sections.filter((s) => {
      const m = s.match(/^\[?v?(\d+\.\d+\.\d+)\]?/);
      return m ? compareSemver(m[1], currentVersion) > 0 : false;
    });
    if (newer.length > 0) {
      return newer
        .slice(0, 3)
        .map((s) => `## ${s.trim()}`)
        .join('\n\n');
    }
  }

  if (targetVersion) {
    const cleanTarget = targetVersion.replace(/^v/i, '');
    const exact = sections.find((s) => s.startsWith(`[${cleanTarget}]`) || s.startsWith(`v${cleanTarget}`));
    if (exact) return `## ${exact.trim()}`;
  }
  return `## ${sections[0].trim()}`;
}

function fetchLatestGitHubTag(): Promise<{ latestVersion: string | null; error?: string }> {
  return new Promise((resolve) => {
    const req = https.get(
      'https://api.github.com/repos/aikayaest/Project-Virgo-Studio/tags?per_page=20',
      {
        timeout: 6000,
        headers: {
          'User-Agent': `Virgo-Studio/${readPackageVersion()}`,
          Accept: 'application/vnd.github+json',
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if ((res.statusCode ?? 500) >= 400) {
            resolve({ latestVersion: null, error: `GitHub API HTTP ${res.statusCode}` });
            return;
          }
          try {
            const tags = JSON.parse(body);
            if (!Array.isArray(tags)) {
              resolve({ latestVersion: null });
              return;
            }
            const semverTags = tags
              .map((t: any) => String(t?.name || ''))
              .filter((name: string) => /^v?\d+\.\d+\.\d+$/.test(name));
            semverTags.sort((x: string, y: string) => compareSemver(y, x));
            resolve({ latestVersion: semverTags[0] ? semverTags[0].replace(/^v/i, '') : null });
          } catch {
            resolve({ latestVersion: null, error: 'Invalid GitHub response' });
          }
        });
      }
    );
    req.on('error', (err) => resolve({ latestVersion: null, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ latestVersion: null, error: 'Update check timed out' });
    });
  });
}

ipcMain.handle('app:getVersion', () => readPackageVersion());

ipcMain.handle('app:getChangelog', async () => {
  const currentVersion = readPackageVersion();
  const local = readLocalChangelog();
  const remote = await fetchHttpsText(
    'https://raw.githubusercontent.com/aikayaest/Project-Virgo-Studio/main/CHANGELOG.md',
    2500
  );
  let changelog = local;
  if (remote && remote.includes('# Virgo Studio')) {
    const localVer = extractTopChangelogVersion(local);
    const remoteVer = extractTopChangelogVersion(remote);
    if (!local || compareSemver(remoteVer, localVer) > 0) {
      changelog = remote;
    }
  }
  return { currentVersion, changelog };
});

ipcMain.handle('app:checkUpdate', async () => {
  const currentVersion = readPackageVersion();
  const res = await fetchLatestGitHubTag();
  const updateAvailable = Boolean(res.latestVersion && compareSemver(res.latestVersion, currentVersion) > 0);
  let changelog = readLocalChangelog();
  if (updateAvailable) {
    const remote = await fetchHttpsText(
      'https://raw.githubusercontent.com/aikayaest/Project-Virgo-Studio/main/CHANGELOG.md',
      3500
    );
    if (remote && remote.includes('# Virgo Studio')) changelog = remote;
  }
  const summary = extractVersionSummary(changelog, res.latestVersion, currentVersion);
  return {
    currentVersion,
    latestVersion: res.latestVersion || currentVersion,
    updateAvailable,
    summary,
    changelog,
    releaseUrl: 'https://github.com/aikayaest/Project-Virgo-Studio/tags',
    error: res.error || null,
  };
});

ipcMain.handle('app:runUpdate', async () => {
  const updateScript = path.join(WORKSPACE_ROOT, 'update.ps1');
  if (!fs.existsSync(updateScript)) {
    return { ok: false, error: 'update.ps1 not found in workspace root.' };
  }
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoExit', '-ExecutionPolicy', 'Bypass', '-File', updateScript],
      {
        cwd: WORKSPACE_ROOT,
        detached: true,
        stdio: 'ignore',
      }
    );
    child.unref();
    setTimeout(() => {
      app.quit();
    }, 350);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Failed to launch updater.' };
  }
});

ipcMain.handle('shell:openFolder', async (_evt, folderPath?: string) => {
  const target = folderPath || path.join(WORKSPACE_ROOT, 'projects');
  try {
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      shell.showItemInFolder(target);
      return true;
    }
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
    }
    await shell.openPath(target);
    return true;
  } catch {
    await shell.openPath(path.join(WORKSPACE_ROOT, 'projects'));
    return false;
  }
});

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    void ensurePythonBackend();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    powerMonitor.on('resume', () => {
      logBackendLine('System resumed from sleep/hibernate — verifying Python backend');
      void ensurePythonBackend();
    });
    return createWindow();
  });
}

app.on('window-all-closed', () => {
  isQuitting = true;
  if (pythonProc && !pythonProc.killed) {
    pythonProc.kill();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (pythonProc && !pythonProc.killed) {
    pythonProc.kill();
  }
});
