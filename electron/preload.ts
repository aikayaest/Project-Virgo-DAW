import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('aetherDesktop', {
  platform: process.platform,
  getBackendStatus: () => ipcRenderer.invoke('backend:status'),
  ensureBackend: () => ipcRenderer.invoke('backend:ensure'),
  openExportsFolder: (folderPath?: string) => ipcRenderer.invoke('shell:openFolder', folderPath),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximizeToggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  setZoomFactor: (factor: number) => ipcRenderer.invoke('window:setZoomFactor', factor),
  openDevTools: () => ipcRenderer.invoke('window:openDevTools'),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
  getChangelog: () => ipcRenderer.invoke('app:getChangelog'),
  checkForUpdates: () => ipcRenderer.invoke('app:checkUpdate'),
  runUpdate: () => ipcRenderer.invoke('app:runUpdate'),
  onWindowMaximizedChange: (cb: (maximized: boolean) => void) => {
    const listener = (_evt: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on('window:maximized-changed', listener);
    return () => ipcRenderer.removeListener('window:maximized-changed', listener);
  },
  onMediaCommand: (cb: (action: 'play_pause' | 'stop' | 'prev' | 'next') => void) => {
    const listener = (_evt: Electron.IpcRendererEvent, action: 'play_pause' | 'stop' | 'prev' | 'next') => cb(action);
    ipcRenderer.on('media:command', listener);
    return () => ipcRenderer.removeListener('media:command', listener);
  },
});
