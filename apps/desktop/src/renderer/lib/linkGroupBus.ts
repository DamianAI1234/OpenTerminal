export type ColorLinkGroup = 'AMBER' | 'BLUE' | 'GREEN' | 'PURPLE' | 'NONE'

export interface LinkGroupState {
  symbol: string
  timeframe: string
  crosshairTime: number | null
  selectedRange: { startDate: string; endDate: string } | null
}

export interface LinkGroupSyncPayload {
  groupId: Exclude<ColorLinkGroup, 'NONE'>
  symbol?: string
  timeframe?: string
  crosshairTime?: number | null
  selectedRange?: { startDate: string; endDate: string } | null
}

export const LINK_GROUP_COLORS: Record<ColorLinkGroup, string> = {
  AMBER: '#FFB000',
  BLUE: '#00D2FF',
  GREEN: '#00E676',
  PURPLE: '#C084FC',
  NONE: '#475569'
}

type Listener = (
  groupId: Exclude<ColorLinkGroup, 'NONE'>,
  state: LinkGroupState,
  payload: LinkGroupSyncPayload
) => void

class CrossWindowLinkGroupBus {
  private states: Record<Exclude<ColorLinkGroup, 'NONE'>, LinkGroupState> = {
    AMBER: { symbol: 'SPY', timeframe: '1d', crosshairTime: null, selectedRange: null },
    BLUE: { symbol: 'QQQ', timeframe: '1d', crosshairTime: null, selectedRange: null },
    GREEN: { symbol: 'TLT', timeframe: '1d', crosshairTime: null, selectedRange: null },
    PURPLE: { symbol: 'NVDA', timeframe: '1d', crosshairTime: null, selectedRange: null }
  }

  private listeners = new Set<Listener>()
  private channel: BroadcastChannel | null = null

  constructor() {
    if (typeof window !== 'undefined') {
      if (window.terminalBridge?.onLinkGroupSync) {
        window.terminalBridge.onLinkGroupSync((payload) => {
          this.applyIncoming(payload)
        })
      } else if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel('open-terminal-link-bus')
        this.channel.onmessage = (ev: MessageEvent<LinkGroupSyncPayload>) => {
          if (ev.data?.groupId) {
            this.applyIncoming(ev.data)
          }
        }
      }
    }
  }

  private applyIncoming(payload: LinkGroupSyncPayload): void {
    const cur = this.states[payload.groupId]
    if (!cur) return
    const next: LinkGroupState = {
      symbol: payload.symbol ?? cur.symbol,
      timeframe: payload.timeframe ?? cur.timeframe,
      crosshairTime: payload.crosshairTime !== undefined ? payload.crosshairTime : cur.crosshairTime,
      selectedRange: payload.selectedRange !== undefined ? payload.selectedRange : cur.selectedRange
    }
    this.states[payload.groupId] = next
    for (const fn of this.listeners) {
      fn(payload.groupId, next, payload)
    }
  }

  /** Seed local group state without broadcasting, so crosshair updates never revert to hardcoded defaults. */
  seedLocalSymbol(group: ColorLinkGroup, symbol: string): void {
    if (group === 'NONE' || !symbol) return
    const cur = this.states[group]
    if (cur) {
      this.states[group] = { ...cur, symbol }
    }
  }

  getState(group: Exclude<ColorLinkGroup, 'NONE'>): LinkGroupState {
    return this.states[group]
  }

  publish(payload: LinkGroupSyncPayload): void {
    this.applyIncoming(payload)
    if (typeof window !== 'undefined' && window.terminalBridge?.broadcastLinkUpdate) {
      window.terminalBridge.broadcastLinkUpdate(payload)
    } else if (this.channel) {
      this.channel.postMessage(payload)
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

export const linkGroupBus = new CrossWindowLinkGroupBus()

declare global {
  interface Window {
    terminalBridge?: {
      isElectron: boolean
      getAppInfo?: () => Promise<{ version: string; isPackaged: boolean; defaultGatewayUrl: string }>
      getDisplays: () => Promise<Array<{ index: number; label: string; width: number; height: number; isPrimary: boolean }>>
      popOutPanel: (req: {
        panelId: string
        mnemonic: string
        symbol: string
        timeframe?: string
        linkGroup: ColorLinkGroup
        displayIndex?: number
      }) => Promise<{ ok: boolean }>
      saveMonitorLayout: () => Promise<{ savedPopouts: number }>
      restoreMonitorLayout: () => Promise<{ restoredPopouts: number }>
      openExternal: (url: string) => Promise<void>
      biometric?: {
        getStatus: () => Promise<{
          supported: boolean
          touchIdAvailable: boolean
          encryptionAvailable: boolean
          hasSavedCredentials: boolean
          savedEmail: string | null
        }>
        saveCredentials: (
          email: string,
          password: string
        ) => Promise<{
          supported: boolean
          touchIdAvailable: boolean
          encryptionAvailable: boolean
          hasSavedCredentials: boolean
          savedEmail: string | null
        }>
        unlock: () => Promise<{ email: string; password: string }>
        clear: () => Promise<{
          supported: boolean
          touchIdAvailable: boolean
          encryptionAvailable: boolean
          hasSavedCredentials: boolean
          savedEmail: string | null
        }>
      }
      installUpdate?: (downloadUrl: string) => Promise<{ started: boolean; targetApp: string }>
      onUpdateProgress?: (
        listener: (progress: {
          stage: 'DOWNLOADING' | 'VERIFYING' | 'INSTALLING' | 'ERROR'
          percent: number
          bytesLoaded: number
          bytesTotal: number
          message: string
        }) => void
      ) => () => void
      onCycleTab?: (listener: (delta: -1 | 1) => void) => () => void
      broadcastLinkUpdate: (payload: LinkGroupSyncPayload) => void
      onLinkGroupSync: (listener: (payload: LinkGroupSyncPayload) => void) => () => void
    }
  }
}
