import { contextBridge, ipcRenderer } from 'electron'
import type { LinkGroupSyncPayload, PopOutRequest } from '../main/windowManager'

const terminalBridge = {
  isElectron: true,
  getAppInfo: () => ipcRenderer.invoke('terminal:get-app-info'),
  getDisplays: () => ipcRenderer.invoke('terminal:get-displays'),
  popOutPanel: (req: PopOutRequest) => ipcRenderer.invoke('terminal:popout-panel', req),
  saveMonitorLayout: () => ipcRenderer.invoke('terminal:save-monitor-layout'),
  restoreMonitorLayout: () => ipcRenderer.invoke('terminal:restore-monitor-layout'),
  openExternal: (url: string) => ipcRenderer.invoke('terminal:open-external', url),
  broadcastLinkUpdate: (payload: LinkGroupSyncPayload) => {
    ipcRenderer.send('terminal:broadcast-link', payload)
  },
  onLinkGroupSync: (listener: (payload: LinkGroupSyncPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: LinkGroupSyncPayload): void => {
      listener(payload)
    }
    ipcRenderer.on('terminal:link-group-sync', handler)
    return () => {
      ipcRenderer.removeListener('terminal:link-group-sync', handler)
    }
  }
}

contextBridge.exposeInMainWorld('terminalBridge', terminalBridge)
