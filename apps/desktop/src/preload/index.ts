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
  biometric: {
    getStatus: () => ipcRenderer.invoke('terminal:biometric-status'),
    saveCredentials: (email: string, password: string) =>
      ipcRenderer.invoke('terminal:biometric-save', email, password),
    unlock: () => ipcRenderer.invoke('terminal:biometric-unlock'),
    clear: () => ipcRenderer.invoke('terminal:biometric-clear')
  },
  installUpdate: (downloadUrl: string) => ipcRenderer.invoke('terminal:install-update', downloadUrl),
  onUpdateProgress: (
    listener: (progress: {
      stage: 'DOWNLOADING' | 'VERIFYING' | 'INSTALLING' | 'ERROR'
      percent: number
      bytesLoaded: number
      bytesTotal: number
      message: string
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        stage: 'DOWNLOADING' | 'VERIFYING' | 'INSTALLING' | 'ERROR'
        percent: number
        bytesLoaded: number
        bytesTotal: number
        message: string
      }
    ): void => {
      listener(payload)
    }
    ipcRenderer.on('terminal:update-progress', handler)
    return () => {
      ipcRenderer.removeListener('terminal:update-progress', handler)
    }
  },
  onCycleTab: (listener: (delta: -1 | 1) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, delta: -1 | 1): void => {
      listener(delta)
    }
    ipcRenderer.on('terminal:cycle-tab', handler)
    return () => {
      ipcRenderer.removeListener('terminal:cycle-tab', handler)
    }
  },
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
