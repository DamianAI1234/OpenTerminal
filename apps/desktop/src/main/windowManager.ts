import { app, BrowserWindow, screen, shell } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

export type ColorLinkGroup = 'AMBER' | 'BLUE' | 'GREEN' | 'PURPLE' | 'NONE'

export interface LinkGroupSyncPayload {
  groupId: Exclude<ColorLinkGroup, 'NONE'>
  symbol?: string
  timeframe?: string
  crosshairTime?: number | null
  selectedRange?: { startDate: string; endDate: string } | null
}

export interface PopOutRequest {
  panelId: string
  mnemonic: string
  symbol: string
  timeframe?: string
  linkGroup: ColorLinkGroup
  displayIndex?: number
}

interface SavedPopoutSpec extends PopOutRequest {
  bounds: { x: number; y: number; width: number; height: number }
}

export class MultiMonitorWindowManager {
  private mainWin: BrowserWindow | null = null
  private popouts = new Map<string, { win: BrowserWindow; spec: PopOutRequest }>()

  private get layoutFilePath(): string {
    return join(app.getPath('userData'), 'multi-monitor-layout.json')
  }

  private loadRendererUrl(win: BrowserWindow, query?: Record<string, string>): void {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ''
    if (devUrl) {
      win.loadURL(`${devUrl}${qs}`)
    } else {
      win.loadFile(join(__dirname, '../renderer/index.html'), { query })
    }
  }

  private attachExternalLinkHandler(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })
  }

  private attachTabShortcutHandler(win: BrowserWindow): void {
    // Intercept Command+Option+Left/Right (⌘⌥← / ⌘⌥→) at the BrowserWindow level so tab cycling
    // works reliably even when focus is inside cross-origin TradingView iframes.
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      if (input.meta && input.alt && !input.control && !input.shift) {
        if (input.key === 'ArrowLeft') {
          event.preventDefault()
          win.webContents.send('terminal:cycle-tab', -1)
        } else if (input.key === 'ArrowRight') {
          event.preventDefault()
          win.webContents.send('terminal:cycle-tab', 1)
        }
      }
    })
  }

  private sanitizeSavedBounds(
    bounds?: { x: number; y: number; width: number; height: number }
  ): { x: number; y: number; width: number; height: number } | undefined {
    if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return undefined
    const w = Math.max(640, Math.round(bounds.width || 1100))
    const h = Math.max(440, Math.round(bounds.height || 760))
    const displays = screen.getAllDisplays()
    const visibleOnSomeDisplay = displays.some((d) => {
      const wa = d.workArea
      const ix = Math.max(bounds.x, wa.x)
      const iy = Math.max(bounds.y, wa.y)
      const ax = Math.min(bounds.x + w, wa.x + wa.width)
      const ay = Math.min(bounds.y + h, wa.y + wa.height)
      return ax - ix >= 120 && ay - iy >= 120
    })
    return visibleOnSomeDisplay ? { x: Math.round(bounds.x), y: Math.round(bounds.y), width: w, height: h } : undefined
  }

  createMainWindow(): BrowserWindow {
    const primary = screen.getPrimaryDisplay()
    const { width, height } = primary.workAreaSize

    const win = new BrowserWindow({
      width: Math.min(1720, width),
      height: Math.min(1040, height),
      minWidth: 1100,
      minHeight: 700,
      backgroundColor: '#000000',
      title: 'OPEN TERMINAL // LAUNCHPAD',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 15 },
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    this.attachExternalLinkHandler(win)
    this.attachTabShortcutHandler(win)
    this.loadRendererUrl(win)
    this.mainWin = win
    win.on('closed', () => {
      this.mainWin = null
      for (const { win: pop } of this.popouts.values()) {
        if (!pop.isDestroyed()) pop.close()
      }
      this.popouts.clear()
    })
    return win
  }

  getDisplaysSummary(): Array<{ index: number; label: string; width: number; height: number; isPrimary: boolean }> {
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((d, idx) => ({
      index: idx,
      label: d.label || `Display ${idx + 1}`,
      width: d.bounds.width,
      height: d.bounds.height,
      isPrimary: d.id === primaryId
    }))
  }

  popOutPanel(req: PopOutRequest, explicitBounds?: { x: number; y: number; width: number; height: number }): void {
    const existing = this.popouts.get(req.panelId)
    if (existing && !existing.win.isDestroyed()) {
      existing.win.focus()
      return
    }

    const displays = screen.getAllDisplays()
    const targetIdx =
      req.displayIndex !== undefined && displays[req.displayIndex]
        ? req.displayIndex
        : displays.length > 1
          ? 1
          : 0
    const target = displays[targetIdx]
    const offset = (this.popouts.size % 5) * 32

    const bounds = explicitBounds ?? {
      x: target.bounds.x + 48 + offset,
      y: target.bounds.y + 48 + offset,
      width: Math.min(1280, Math.floor(target.workAreaSize.width * 0.85)),
      height: Math.min(840, Math.floor(target.workAreaSize.height * 0.85))
    }

    const pop = new BrowserWindow({
      ...bounds,
      minWidth: 640,
      minHeight: 440,
      backgroundColor: '#000000',
      title: `OPEN TERMINAL // ${req.symbol} ${req.mnemonic}`,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 15 },
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    this.attachExternalLinkHandler(pop)
    this.loadRendererUrl(pop, {
      mode: 'popout',
      panelId: req.panelId,
      mnemonic: req.mnemonic,
      symbol: req.symbol,
      timeframe: req.timeframe || '1d',
      linkGroup: req.linkGroup
    })

    this.popouts.set(req.panelId, { win: pop, spec: req })
    pop.on('closed', () => {
      this.popouts.delete(req.panelId)
    })
  }

  broadcastLinkUpdate(senderId: number, payload: LinkGroupSyncPayload): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents.id !== senderId) {
        win.webContents.send('terminal:link-group-sync', payload)
      }
    }
  }

  saveMultiMonitorLayout(): { savedPopouts: number } {
    const specs: SavedPopoutSpec[] = []
    for (const { win, spec } of this.popouts.values()) {
      if (!win.isDestroyed()) {
        specs.push({ ...spec, bounds: win.getBounds() })
      }
    }
    writeFileSync(this.layoutFilePath, JSON.stringify({ popouts: specs }, null, 2), 'utf-8')
    return { savedPopouts: specs.length }
  }

  restoreMultiMonitorLayout(): { restoredPopouts: number } {
    if (!existsSync(this.layoutFilePath)) return { restoredPopouts: 0 }
    try {
      const raw = JSON.parse(readFileSync(this.layoutFilePath, 'utf-8')) as { popouts?: SavedPopoutSpec[] }
      const list = raw.popouts || []
      for (const item of list) {
        this.popOutPanel(item, this.sanitizeSavedBounds(item.bounds))
      }
      return { restoredPopouts: list.length }
    } catch {
      return { restoredPopouts: 0 }
    }
  }
}
