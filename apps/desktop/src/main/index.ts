import { app, BrowserWindow, ipcMain, session, shell } from 'electron'
import { downloadAndReplaceMacApp } from './autoUpdater'
import {
  clearBiometricCredentials,
  getBiometricVaultStatus,
  saveBiometricCredentials,
  unlockBiometricCredentials
} from './biometricVault'
import { PythonSidecarSupervisor } from './sidecar'
import { LinkGroupSyncPayload, MultiMonitorWindowManager, PopOutRequest } from './windowManager'

const sidecar = new PythonSidecarSupervisor()
const windows = new MultiMonitorWindowManager()

const CHROME_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TRADINGVIEW_URLS = [
  '*://*.tradingview.com/*',
  '*://*.tradingview-widget.com/*',
  '*://s3.tradingview.com/*'
]

function configureTradingViewEmbedNetwork(): void {
  const ses = session.defaultSession

  // Use a standard macOS Chrome User-Agent (without mutating S3 Referer/Origin headers)
  ses.webRequest.onBeforeSendHeaders({ urls: TRADINGVIEW_URLS }, (details, callback) => {
    const headers = { ...details.requestHeaders }
    headers['User-Agent'] = CHROME_MAC_UA
    callback({ requestHeaders: headers })
  })

  // Ensure iframe embedding is never blocked by X-Frame-Options / frame-ancestors headers inside Electron
  ses.webRequest.onHeadersReceived({ urls: TRADINGVIEW_URLS }, (details, callback) => {
    const responseHeaders: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(details.responseHeaders || {})) {
      const low = k.toLowerCase()
      if (low === 'x-frame-options') continue
      if (low === 'content-security-policy' && Array.isArray(v)) {
        responseHeaders[k] = v.map((hdr) => hdr.replace(/frame-ancestors[^;]*;?/gi, ''))
        continue
      }
      responseHeaders[k] = v
    }
    callback({ responseHeaders })
  })
}

app.whenReady().then(async () => {
  configureTradingViewEmbedNetwork()
  await sidecar.ensureStarted()

  ipcMain.handle('terminal:get-app-info', () => ({
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    defaultGatewayUrl: process.env.OPEN_TERMINAL_GATEWAY_URL || ''
  }))
  ipcMain.handle('terminal:get-displays', () => windows.getDisplaysSummary())
  ipcMain.handle('terminal:popout-panel', (_event, req: PopOutRequest) => {
    windows.popOutPanel(req)
    return { ok: true }
  })
  ipcMain.handle('terminal:save-monitor-layout', () => windows.saveMultiMonitorLayout())
  ipcMain.handle('terminal:restore-monitor-layout', () => windows.restoreMultiMonitorLayout())
  ipcMain.handle('terminal:open-external', async (_event, url: string) => {
    if (url && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url)
    }
  })
  ipcMain.handle('terminal:biometric-status', () => getBiometricVaultStatus())
  ipcMain.handle('terminal:biometric-save', (_event, email: string, password: string) =>
    saveBiometricCredentials(email, password)
  )
  ipcMain.handle('terminal:biometric-unlock', async () => unlockBiometricCredentials())
  ipcMain.handle('terminal:biometric-clear', () => clearBiometricCredentials())
  ipcMain.handle('terminal:install-update', async (event, downloadUrl: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return downloadAndReplaceMacApp(downloadUrl, win, () => sidecar.stop())
  })

  ipcMain.on('terminal:broadcast-link', (event, payload: LinkGroupSyncPayload) => {
    windows.broadcastLinkUpdate(event.sender.id, payload)
  })

  windows.createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      windows.createMainWindow()
    }
  })
})

app.on('before-quit', () => {
  sidecar.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
