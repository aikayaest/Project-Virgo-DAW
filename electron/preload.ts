import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('aetherDesktop', {
  platform: process.platform,
  getBackendStatus: () => ipcRenderer.invoke('backend:status'),
  ensureBackend: () => ipcRenderer.invoke('backend:ensure'),
  openExportsFolder: (folderPath?: string) => ipcRenderer.invoke('shell:openFolder', folderPath),
});
