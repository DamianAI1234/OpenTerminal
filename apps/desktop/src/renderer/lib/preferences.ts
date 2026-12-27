/**
 * Permanent User Preferences & Layout Store.
 * Mirrors instantaneously to localStorage AND atomically persists to ~/.config/open-terminal/preferences.json
 * via the local Python sidecar so reopening the app or installing updates NEVER resets layouts or custom lists.
 */

import { getActiveApiBase, getGatewayRequestHeaders } from './gatewayConfig'
import { schedulePushPreferencesToCloud } from './supabaseAccount'

const LOCAL_PREFS_KEY = 'open_terminal_user_prefs_permanent'

export interface MarketsLayoutPrefs {
  order: string[]
  hidden: string[]
  columns: 'AUTO' | 1 | 2 | 3
  panelModes: Record<string, 'MOVERS' | 'VOLUME' | 'CUSTOM'>
  customTickers: Record<string, string[]>
}

export interface HeatmapPrefs {
  category: 'EQUITIES' | 'ETFS' | 'CREDIT_BONDS' | 'COMMODITIES' | 'FUTURES'
  currency: 'ALL' | 'USD' | 'CAD'
  sizeBy: 'WEIGHT' | 'DOLLAR_VOL' | 'EQUAL'
  metric: '1D' | '5D' | '1M'
  groupBy: 'SECTOR' | 'CURRENCY' | 'FLAT'
}

export interface MoversPrefs {
  market: 'ALL' | 'USD' | 'CAD'
  capTier: 'MID_LARGE' | 'ALL_CAPS'
}

export interface RatiosPrefs {
  years: number
  slots: [string, string, string]
  normalized: boolean
  activeFamily: string
}

export interface TickerTapePrefs {
  coreSymbols: string[]
  showCore: boolean
  showHoldings: boolean
  showWatchlist: boolean
  paused: boolean
  speed: 'SLOW' | 'NORMAL' | 'FAST'
  hidden: boolean
}

export const DEFAULT_SHARED_WATCHLIST: string[] = ['TSM', 'NVDA', 'AAPL', 'MSFT', 'AMZN', 'META', 'SHOP.TO']

export const DEFAULT_RECENT_SEARCHES: string[] = ['NVDA', 'SPY', 'AAPL', 'MSFT', 'QQQ']
export const MAX_RECENT_SEARCHES = 5

export const DEFAULT_TAPE_PREFS: TickerTapePrefs = {
  coreSymbols: ['^GSPC', '^NDX', 'TSM', '^VIX'],
  showCore: true,
  showHoldings: true,
  showWatchlist: true,
  paused: false,
  speed: 'NORMAL',
  hidden: false
}

export interface TerminalUserPreferences {
  activeTab?: string
  secondaryTab?: string
  splitMode?: boolean
  symbol?: string
  recentSearches?: string[]
  linkGroup?: 'AMBER' | 'BLUE' | 'GREEN' | 'PURPLE' | 'NONE'
  sharedWatchlist?: string[]
  tickerTapePrefs?: TickerTapePrefs
  marketsLayout?: MarketsLayoutPrefs
  heatmapPrefs?: HeatmapPrefs
  moversPrefs?: MoversPrefs
  ratiosPrefs?: RatiosPrefs
  financialsPrefs?: {
    stmtKind?: 'income' | 'balance' | 'cashflow' | 'footnotes'
    stmtFreq?: 'annual' | 'quarterly'
    stmtMode?: 'values' | 'common_size' | 'yoy'
    windowSize?: 8 | 12 | 999
    hideEmptyRows?: boolean
  }
}

const ATOMIC_MAP_KEYS = new Set(['customTickers', 'panelModes'])

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (
      !ATOMIC_MAP_KEYS.has(k) &&
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === 'object' &&
      !Array.isArray(out[k])
    ) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>)
    } else if (v !== undefined) {
      out[k] = v
    }
  }
  return out as T
}

function migrateLegacyLocalStorage(): TerminalUserPreferences {
  const migrated: TerminalUserPreferences = {}
  try {
    // Preserve any layout the user saved in earlier v1 or v2 localStorage keys!
    const rawV2 = window.localStorage.getItem('open_terminal_markets_layout_v2')
    const rawV1 = window.localStorage.getItem('open_terminal_markets_layout_v1')
    const src = rawV2 || rawV1
    if (src) {
      const parsed = JSON.parse(src) as Partial<MarketsLayoutPrefs>
      migrated.marketsLayout = {
        order: Array.isArray(parsed.order) ? parsed.order : [],
        hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
        columns:
          parsed.columns === 'AUTO' || parsed.columns === 1 || parsed.columns === 2 || parsed.columns === 3
            ? parsed.columns
            : 'AUTO',
        panelModes:
          parsed.panelModes && typeof parsed.panelModes === 'object'
            ? parsed.panelModes
            : { 'UNITED STATES': 'MOVERS', CANADA: 'MOVERS' },
        customTickers: parsed.customTickers && typeof parsed.customTickers === 'object' ? parsed.customTickers : {}
      }
    }
  } catch {
    // ignore migration parse errors
  }
  return migrated
}

let memoryPrefs: TerminalUserPreferences = loadLocalPrefs()
let pendingPatch: Record<string, unknown> = {}
let saveTimer: number | null = null
const listeners = new Set<(prefs: TerminalUserPreferences) => void>()

// Keep pop-out windows and main window instantaneously synchronized when localStorage changes
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === LOCAL_PREFS_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue) as TerminalUserPreferences
        if (parsed && typeof parsed === 'object') {
          memoryPrefs = parsed
          notifyAll()
        }
      } catch {
        // ignore malformed storage payload
      }
    }
  })
}

export function loadLocalPrefs(): TerminalUserPreferences {
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as TerminalUserPreferences
      if (parsed && typeof parsed === 'object') return parsed
    }
  } catch {
    // ignore
  }
  const legacy = migrateLegacyLocalStorage()
  if (Object.keys(legacy).length > 0) {
    try {
      window.localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(legacy))
    } catch {
      // ignore
    }
  }
  return legacy
}

export function getCachedPreferences(): TerminalUserPreferences {
  return memoryPrefs
}

export function getSharedWatchlist(prefs: TerminalUserPreferences = memoryPrefs): string[] {
  if (Array.isArray(prefs.sharedWatchlist)) {
    return prefs.sharedWatchlist
  }
  return DEFAULT_SHARED_WATCHLIST
}

export function getRecentSearches(prefs: TerminalUserPreferences = memoryPrefs): string[] {
  if (Array.isArray(prefs.recentSearches) && prefs.recentSearches.length > 0) {
    const uniq: string[] = []
    for (const raw of prefs.recentSearches) {
      const s = String(raw || '').trim().toUpperCase()
      if (s && !uniq.includes(s)) uniq.push(s)
      if (uniq.length >= MAX_RECENT_SEARCHES) break
    }
    if (uniq.length > 0) return uniq
  }
  return DEFAULT_RECENT_SEARCHES
}

export function recordRecentSearch(rawSymbol: string, promoteIfExists = true): string[] {
  const sym = rawSymbol.trim().toUpperCase()
  const cur = getRecentSearches()
  if (!sym) return cur
  if (!promoteIfExists && cur.includes(sym)) {
    return cur
  }
  const next = [sym, ...cur.filter((s) => s !== sym)].slice(0, MAX_RECENT_SEARCHES)
  updatePreferences({ recentSearches: next })
  return next
}

export function addToSharedWatchlist(rawInput: string): string[] {
  const parsed = rawInput
    .split(/[\s,]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
  if (!parsed.length) return getSharedWatchlist()
  const cur = getSharedWatchlist()
  const next = Array.from(new Set([...cur, ...parsed])).slice(0, 30)
  updatePreferences({ sharedWatchlist: next })
  return next
}

export function removeFromSharedWatchlist(symbol: string): string[] {
  const sym = symbol.trim().toUpperCase()
  const next = getSharedWatchlist().filter((s) => s.toUpperCase() !== sym)
  updatePreferences({ sharedWatchlist: next })
  return next
}

export function getTickerTapePrefs(prefs: TerminalUserPreferences = memoryPrefs): TickerTapePrefs {
  const p = prefs.tickerTapePrefs
  return {
    coreSymbols: Array.isArray(p?.coreSymbols) ? p.coreSymbols : DEFAULT_TAPE_PREFS.coreSymbols,
    showCore: typeof p?.showCore === 'boolean' ? p.showCore : DEFAULT_TAPE_PREFS.showCore,
    showHoldings: typeof p?.showHoldings === 'boolean' ? p.showHoldings : DEFAULT_TAPE_PREFS.showHoldings,
    showWatchlist: typeof p?.showWatchlist === 'boolean' ? p.showWatchlist : DEFAULT_TAPE_PREFS.showWatchlist,
    paused: typeof p?.paused === 'boolean' ? p.paused : DEFAULT_TAPE_PREFS.paused,
    speed: p?.speed === 'SLOW' || p?.speed === 'NORMAL' || p?.speed === 'FAST' ? p.speed : DEFAULT_TAPE_PREFS.speed,
    hidden: typeof p?.hidden === 'boolean' ? p.hidden : DEFAULT_TAPE_PREFS.hidden
  }
}

export function subscribePreferences(fn: (prefs: TerminalUserPreferences) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function notifyAll(): void {
  for (const fn of listeners) {
    try {
      fn(memoryPrefs)
    } catch {
      // ignore
    }
  }
}

export function replaceLocalPreferencesFromCloud(cloudPrefs: Record<string, unknown>): void {
  if (!cloudPrefs || typeof cloudPrefs !== 'object' || Object.keys(cloudPrefs).length === 0) return
  memoryPrefs = deepMerge(memoryPrefs as Record<string, unknown>, cloudPrefs) as TerminalUserPreferences
  try {
    window.localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(memoryPrefs))
  } catch {
    // ignore
  }
  notifyAll()
  if (typeof window !== 'undefined') {
    fetch(`${getActiveApiBase()}/api/system/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getGatewayRequestHeaders() },
      body: JSON.stringify(memoryPrefs)
    }).catch(() => {})
  }
}

export function updatePreferences(patch: Partial<TerminalUserPreferences>): void {
  memoryPrefs = deepMerge(memoryPrefs as Record<string, unknown>, patch as Record<string, unknown>) as TerminalUserPreferences
  try {
    window.localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(memoryPrefs))
  } catch {
    // ignore
  }
  notifyAll()
  schedulePushPreferencesToCloud(memoryPrefs as Record<string, unknown>)

  if (typeof window === 'undefined') return
  pendingPatch = deepMerge(pendingPatch, patch as Record<string, unknown>)
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    const toFlush = pendingPatch
    pendingPatch = {}
    saveTimer = null
    fetch(`${getActiveApiBase()}/api/system/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getGatewayRequestHeaders() },
      body: JSON.stringify(toFlush)
    }).catch(() => {
      // localStorage already holds the latest copy; next online write will flush
    })
  }, 350)
}

export async function hydratePreferencesFromDisk(): Promise<TerminalUserPreferences> {
  try {
    const controller = new AbortController()
    const t = window.setTimeout(() => controller.abort(), 4000)
    const res = await fetch(`${getActiveApiBase()}/api/system/preferences`, {
      signal: controller.signal,
      headers: getGatewayRequestHeaders()
    })
    window.clearTimeout(t)
    if (!res.ok) return memoryPrefs
    const body = (await res.json()) as { preferences?: TerminalUserPreferences }
    const disk = body.preferences || {}
    if (Object.keys(disk).length > 0) {
      // Disk vault is permanent source of truth, while preserving any unsaved in-flight edits made during boot
      const mergedDisk = deepMerge(memoryPrefs as Record<string, unknown>, disk as Record<string, unknown>)
      memoryPrefs = (
        Object.keys(pendingPatch).length > 0 ? deepMerge(mergedDisk, pendingPatch) : mergedDisk
      ) as TerminalUserPreferences
      try {
        window.localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(memoryPrefs))
      } catch {
        // ignore
      }
      notifyAll()
    } else if (Object.keys(memoryPrefs).length > 0) {
      // First-time seed disk vault from migrated localStorage so nothing previously configured is lost!
      fetch(`${getActiveApiBase()}/api/system/preferences`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getGatewayRequestHeaders() },
        body: JSON.stringify(memoryPrefs)
      }).catch(() => {})
    }
  } catch {
    // offline or sidecar still booting; keep local prefs
  }
  return memoryPrefs
}
