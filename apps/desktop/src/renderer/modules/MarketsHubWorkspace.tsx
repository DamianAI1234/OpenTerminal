import React, { useEffect, useMemo, useRef, useState } from 'react'
import { MarketTreemapHeatmap } from '../components/MarketTreemapHeatmap'
import { SparklineSvg } from '../components/MiniSvgCharts'
import { TradingViewAdvancedWidget } from '../components/TradingViewAdvancedWidget'
import { WholeMarketMoversBoard } from '../components/WholeMarketMoversBoard'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { MarketHubRow, terminalApi } from '../lib/api'
import { buildBalancedRows, computeResponsiveMaxCols, MarketColumnPreference } from '../lib/layoutGrid'
import {
  addToSharedWatchlist,
  getCachedPreferences,
  getSharedWatchlist,
  MarketsLayoutPrefs,
  removeFromSharedWatchlist,
  subscribePreferences,
  updatePreferences
} from '../lib/preferences'

const WATCHLIST_PANEL_TITLE = 'MY WATCHLIST'

interface MarketsHubWorkspaceProps {
  symbol: string
  isActive?: boolean
  onSelectSymbol: (sym: string) => void
  onOpenEquityResearch: (sym: string) => void
  onOpenCausalOverlay: (sym: string) => void
}

type PanelMode = 'MOVERS' | 'VOLUME' | 'CUSTOM'

const LIVE_REFRESH_MS = 5 * 60 * 1000 // Live auto-update every 5 minutes while OpenTerminal is open

type SavedMarketsLayout = MarketsLayoutPrefs

const DEFAULT_PANEL_MODES: Record<string, PanelMode> = {
  'UNITED STATES': 'MOVERS',
  CANADA: 'MOVERS'
}

function normalizeLayout(parsed?: Partial<SavedMarketsLayout> | null): SavedMarketsLayout {
  if (!parsed || typeof parsed !== 'object') {
    return {
      order: [],
      hidden: [],
      columns: 'AUTO',
      panelModes: { ...DEFAULT_PANEL_MODES },
      customTickers: {}
    }
  }
  return {
    order: Array.isArray(parsed.order) ? parsed.order : [],
    hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
    columns:
      parsed.columns === 'AUTO' || parsed.columns === 1 || parsed.columns === 2 || parsed.columns === 3
        ? parsed.columns
        : 'AUTO',
    panelModes:
      parsed.panelModes && typeof parsed.panelModes === 'object'
        ? { ...DEFAULT_PANEL_MODES, ...parsed.panelModes }
        : { ...DEFAULT_PANEL_MODES },
    customTickers: parsed.customTickers && typeof parsed.customTickers === 'object' ? parsed.customTickers : {}
  }
}

function loadSavedLayout(): SavedMarketsLayout {
  return normalizeLayout(getCachedPreferences().marketsLayout)
}

function heatCellClass(pct: number): string {
  if (pct >= 2.0) return 'heat-pos-strong'
  if (pct > 0.05) return 'heat-pos'
  if (pct <= -2.0) return 'heat-neg-strong'
  if (pct < -0.05) return 'heat-neg'
  return ''
}

function fmtVolume(vol: number | undefined): string {
  if (!vol || !Number.isFinite(vol) || vol <= 0) return '—'
  if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(1)}M`
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(0)}K`
  return String(Math.round(vol))
}

export const MarketsHubWorkspace: React.FC<MarketsHubWorkspaceProps> = ({
  symbol,
  isActive = true,
  onSelectSymbol,
  onOpenEquityResearch,
  onOpenCausalOverlay
}) => {
  const [subView, setSubView] = useState<'PANELS' | 'HEATMAP' | 'MOVERS' | 'TV_CHART'>('PANELS')
  const [filterText, setFilterText] = useState('')
  const [data, setData] = useState<Awaited<ReturnType<typeof terminalApi.getMarketsOverview>> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('')

  // Customizable Panel Layout, Modes (Custom / Gainers-Losers / Top Volume), Synced Watchlist & Custom Tickers
  const [layout, setLayout] = useState<SavedMarketsLayout>(() => loadSavedLayout())
  const [sharedWatchlist, setSharedWatchlist] = useState<string[]>(() => getSharedWatchlist())
  const [customizeOpen, setCustomizeOpen] = useState(false)
  const [editingPanel, setEditingPanel] = useState<string | null>(null)
  const [customInputText, setCustomInputText] = useState('')
  const [customRowCache, setCustomRowCache] = useState<Record<string, MarketHubRow>>({})
  const [draggedPanel, setDraggedPanel] = useState<string | null>(null)
  const [dragOverPanel, setDragOverPanel] = useState<string | null>(null)
  const [heatmapRefreshToken, setHeatmapRefreshToken] = useState(0)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1400
  )

  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const watchlistRef = useRef(sharedWatchlist)
  watchlistRef.current = sharedWatchlist

  // Track live Markets viewport width (adapts automatically on window resize & Split-Screen toggle)
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const syncWidth = (): void => {
      const w = el.clientWidth
      if (w > 0) setViewportWidth(w)
    }
    syncWidth()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncWidth)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', syncWidth)
    return () => window.removeEventListener('resize', syncWidth)
  }, [])

  // Hydrate seamlessly when ~/.config/open-terminal/preferences.json finishes loading or Portfolio updates Watchlist
  useEffect(() => {
    return subscribePreferences((prefs) => {
      if (prefs.marketsLayout) {
        const hydrated = normalizeLayout(prefs.marketsLayout)
        setLayout((prev) => (JSON.stringify(prev) === JSON.stringify(hydrated) ? prev : hydrated))
      }
      const nextWatch = getSharedWatchlist(prefs)
      setSharedWatchlist((prev) => (JSON.stringify(prev) === JSON.stringify(nextWatch) ? prev : nextWatch))
    })
  }, [])

  // Persist every explicit user layout change permanently to ~/.config/open-terminal/preferences.json
  // Keep side-effect outside React state updater so StrictMode/concurrent renders never fire nested updates
  const applyLayout = (updater: SavedMarketsLayout | ((prev: SavedMarketsLayout) => SavedMarketsLayout)): void => {
    const next = typeof updater === 'function' ? updater(layoutRef.current) : updater
    layoutRef.current = next
    setLayout(next)
    updatePreferences({ marketsLayout: next })
  }

  // Fetch live quotes for any custom or synced-watchlist tickers not already inside the overview pool (or on forced 5m refresh)
  const syncCustomTickers = (force = false, overviewData?: typeof data): void => {
    const allCustomSyms = Array.from(
      new Set(
        [...watchlistRef.current, ...Object.values(layoutRef.current.customTickers).flat()]
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      )
    )
    if (allCustomSyms.length === 0) return

    const knownInOverview = new Set<string>()
    for (const p of overviewData?.panels || []) {
      for (const r of p.pool_rows || p.rows) knownInOverview.add(r.symbol.toUpperCase())
    }
    const needed = force ? allCustomSyms : allCustomSyms.filter((s) => !knownInOverview.has(s))
    if (needed.length === 0) return

    terminalApi
      .getCustomPanelQuotes(needed, force)
      .then((res) => {
        setCustomRowCache((prev) => {
          const next = { ...prev }
          for (const row of res.rows) {
            next[row.symbol.toUpperCase()] = row
          }
          return next
        })
      })
      .catch(() => {})
  }

  const loadData = (force = false): void => {
    setLoading(true)
    setError('')
    if (force) setHeatmapRefreshToken((n) => n + 1)
    terminalApi
      .getMarketsOverview(force)
      .then((res) => {
        setData(res)
        setError('')
        setLastSyncedAt(new Date().toLocaleTimeString('en-US', { hour12: false }))
        syncCustomTickers(force, res)
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load Markets Overview')
      })
      .finally(() => setLoading(false))
  }

  // Initial load on mount / activation
  useEffect(() => {
    if (isActive && !data && !loading) {
      loadData(false)
    }
  }, [isActive])

  // Idle background prefetch of Heatmap (Equities) & Whole-Market Movers so switching sub-tabs is 0ms instant
  useEffect(() => {
    if (!data) return
    const t = window.setTimeout(() => {
      terminalApi.getMarketHeatmap('EQUITIES', false).catch(() => {})
      terminalApi.getWholeMarketMovers('ALL', 'MID_LARGE', false).catch(() => {})
    }, 900)
    return () => window.clearTimeout(t)
  }, [Boolean(data)])

  // Live 5-minute auto-update loop (runs ONLY while OpenTerminal app is open!)
  useEffect(() => {
    const id = window.setInterval(() => {
      loadData(true)
    }, LIVE_REFRESH_MS)
    return () => window.clearInterval(id)
  }, [])

  // Fetch quotes immediately when user adds custom tickers or updates Portfolio/Synced Watchlist
  useEffect(() => {
    if (data) syncCustomTickers(false, data)
  }, [layout.customTickers, sharedWatchlist.join(',')])

  // Global lookup map across all panels + fetched custom rows
  const globalRowMap = useMemo(() => {
    const map = new Map<string, MarketHubRow>()
    for (const p of data?.panels || []) {
      for (const r of p.pool_rows || p.rows) {
        map.set(r.symbol.toUpperCase(), r)
      }
    }
    for (const [sym, row] of Object.entries(customRowCache)) {
      map.set(sym.toUpperCase(), row)
    }
    return map
  }, [data, customRowCache])

  // Build live Portfolio-synced "MY WATCHLIST" panel card alongside the market asset panels
  const allPanelsWithWatchlist = useMemo(() => {
    const basePanels = data?.panels || []
    if (!basePanels.length) return []
    const watchRows: MarketHubRow[] = sharedWatchlist.map((sym) => {
      const hit = globalRowMap.get(sym.toUpperCase())
      if (hit) return hit
      return {
        symbol: sym,
        name: sym,
        last: 0,
        chg: 0,
        chg_pct: 0,
        ext_pct: 0,
        volume: 0,
        trend_5d: []
      }
    })
    const validChgs = watchRows.filter((r) => r.last > 0).map((r) => r.chg_pct)
    const avgChg = validChgs.length ? validChgs.reduce((a, b) => a + b, 0) / validChgs.length : 0
    const watchPanel = {
      title: WATCHLIST_PANEL_TITLE,
      avg_chg_pct: Math.round(avgChg * 100) / 100,
      rows: watchRows,
      pool_rows: watchRows
    }
    return [watchPanel, ...basePanels]
  }, [data, sharedWatchlist, globalRowMap])

  const allPanelTitles = useMemo(() => allPanelsWithWatchlist.map((p) => p.title), [allPanelsWithWatchlist])

  const orderedPanels = useMemo(() => {
    const panels = allPanelsWithWatchlist
    if (!panels.length) return []
    const byTitle = new Map(panels.map((p) => [p.title, p]))
    const result: typeof panels = []
    for (const title of layout.order) {
      const hit = byTitle.get(title)
      if (hit) {
        result.push(hit)
        byTitle.delete(title)
      }
    }
    for (const rem of byTitle.values()) {
      result.push(rem)
    }
    return result
  }, [allPanelsWithWatchlist, layout.order])

  const visiblePanels = useMemo(
    () => orderedPanels.filter((p) => !layout.hidden.includes(p.title)),
    [orderedPanels, layout.hidden]
  )

  const togglePanelVisibility = (title: string): void => {
    applyLayout((prev) => {
      const isHidden = prev.hidden.includes(title)
      return {
        ...prev,
        hidden: isHidden ? prev.hidden.filter((t) => t !== title) : [...prev.hidden, title]
      }
    })
  }

  const setPanelMode = (title: string, mode: PanelMode, defaultSymbols: string[]): void => {
    applyLayout((prev) => {
      const nextCustom = { ...prev.customTickers }
      if (mode === 'CUSTOM' && (!nextCustom[title] || nextCustom[title].length === 0)) {
        nextCustom[title] = defaultSymbols.slice(0, 8)
      }
      return {
        ...prev,
        panelModes: { ...prev.panelModes, [title]: mode },
        customTickers: nextCustom
      }
    })
    if (mode === 'CUSTOM') {
      setEditingPanel(title)
    } else if (editingPanel === title) {
      setEditingPanel(null)
    }
  }

  const addCustomSymbolsToPanel = (title: string, rawInput: string): void => {
    if (title === WATCHLIST_PANEL_TITLE) {
      addToSharedWatchlist(rawInput)
      setCustomInputText('')
      return
    }
    const parsed = rawInput
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
    if (parsed.length === 0) return
    applyLayout((prev) => {
      const cur = prev.customTickers[title] || []
      const merged = Array.from(new Set([...cur, ...parsed])).slice(0, 20)
      return {
        ...prev,
        panelModes: { ...prev.panelModes, [title]: 'CUSTOM' },
        customTickers: { ...prev.customTickers, [title]: merged }
      }
    })
    setCustomInputText('')
  }

  const removeCustomSymbolFromPanel = (title: string, symToRemove: string): void => {
    if (title === WATCHLIST_PANEL_TITLE) {
      removeFromSharedWatchlist(symToRemove)
      return
    }
    applyLayout((prev) => ({
      ...prev,
      customTickers: {
        ...prev.customTickers,
        [title]: (prev.customTickers[title] || []).filter((s) => s !== symToRemove)
      }
    }))
  }

  const reorderPanelsByDrop = (fromTitle: string, toTitle: string): void => {
    if (!fromTitle || !toTitle || fromTitle === toTitle) return
    const currentOrder = orderedPanels.map((p) => p.title)
    const fromIdx = currentOrder.indexOf(fromTitle)
    const toIdx = currentOrder.indexOf(toTitle)
    if (fromIdx < 0 || toIdx < 0) return
    const nextOrder = [...currentOrder]
    nextOrder.splice(fromIdx, 1)
    nextOrder.splice(toIdx, 0, fromTitle)
    applyLayout((prev) => ({ ...prev, order: nextOrder }))
  }

  const resolvePanelRows = (panel: (typeof allPanelsWithWatchlist)[number]): { rows: MarketHubRow[]; mode: PanelMode } => {
    if (panel.title === WATCHLIST_PANEL_TITLE) {
      return { rows: panel.rows, mode: 'CUSTOM' }
    }
    const pool = panel.pool_rows && panel.pool_rows.length ? panel.pool_rows : panel.rows
    const mode: PanelMode = layout.panelModes[panel.title] || 'MOVERS'

    if (mode === 'CUSTOM') {
      const syms = layout.customTickers[panel.title] || panel.rows.map((r) => r.symbol)
      const customRows: MarketHubRow[] = syms.map((sym) => {
        const hit = globalRowMap.get(sym.toUpperCase())
        if (hit) return hit
        return {
          symbol: sym,
          name: sym,
          last: 0,
          chg: 0,
          chg_pct: 0,
          ext_pct: 0,
          volume: 0,
          trend_5d: []
        }
      })
      return { rows: customRows, mode }
    }

    if (mode === 'VOLUME') {
      const sortedByVol = [...pool].sort((a, b) => (b.volume || 0) - (a.volume || 0))
      return { rows: sortedByVol.slice(0, 8), mode }
    }

    // Default / MOVERS: Biggest Gainers & Losers on the day (ranked by absolute % move descending)
    const sortedByMove = [...pool].sort((a, b) => Math.abs(b.chg_pct) - Math.abs(a.chg_pct))
    return { rows: sortedByMove.slice(0, 8), mode }
  }

  const effectiveMaxCols = computeResponsiveMaxCols(viewportWidth, layout.columns)

  const activePanelCards = visiblePanels
    .map((panel) => {
      const { rows: modeRows, mode } = resolvePanelRows(panel)
      const filtered = modeRows.filter(
        (r) =>
          !filterText.trim() ||
          r.symbol.toLowerCase().includes(filterText.toLowerCase()) ||
          r.name.toLowerCase().includes(filterText.toLowerCase()) ||
          panel.title.toLowerCase().includes(filterText.toLowerCase())
      )
      return { panel, mode, filtered }
    })
    .filter((entry) => !filterText.trim() || entry.filtered.length > 0)

  const balancedPanelRows = buildBalancedRows(activePanelCards, effectiveMaxCols)

  const renderRow = (
    r: MarketHubRow,
    opts: { showPanelCol?: boolean; showVolumeCol?: boolean; removableFromPanel?: string } = {}
  ): React.ReactNode => (
    <tr
      key={`${r.panel || ''}-${r.symbol}`}
      style={{ cursor: 'pointer' }}
      title={`${r.symbol} — ${r.name} | Single-click: Select | Double-click: Open Charts`}
      onClick={() => onSelectSymbol(r.symbol)}
      onDoubleClick={() => onOpenEquityResearch(r.symbol)}
    >
      <td style={{ maxWidth: 165, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <span className="mono" style={{ fontWeight: 700, fontSize: 11, marginRight: 6, color: '#f8fafc' }}>
          {r.symbol.replace('.TO', '')}
        </span>
        <span style={{ fontWeight: 400, color: '#94a3b8', fontSize: 11 }}>{r.name !== r.symbol ? r.name : ''}</span>
      </td>
      <td className="num" style={{ fontWeight: 600, color: '#f1f5f9' }}>
        {r.last > 0
          ? r.last.toLocaleString(undefined, { minimumFractionDigits: r.symbol.includes('=X') ? 4 : 2 })
          : '…'}
      </td>
      {!opts.showPanelCol && (
        <td className={`num ${opts.showVolumeCol ? 'amber' : r.chg >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 600 }}>
          {opts.showVolumeCol
            ? fmtVolume(r.volume)
            : `${r.chg >= 0 ? '+' : ''}${r.chg.toFixed(r.symbol.includes('=X') ? 4 : 2)}`}
        </td>
      )}
      <td className={`num ${r.chg_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 600 }}>
        {r.chg_pct >= 0 ? '+' : ''}
        {r.chg_pct.toFixed(2)}%
      </td>
      <td style={{ width: 68 }}>
        <SparklineSvg
          values={r.trend_5d}
          title={`${r.symbol} 5D Trend`}
          decimals={r.symbol.includes('=X') ? 4 : 2}
          color={r.chg_pct >= 0 ? '#2ee8a5' : '#f87171'}
          width={64}
          height={18}
        />
      </td>
      {opts.showPanelCol && <td className="mono muted" style={{ fontSize: 9.5 }}>{r.panel}</td>}
      {opts.removableFromPanel && (
        <td style={{ width: 20, textAlign: 'right' }}>
          <button
            type="button"
            className="terminal-btn"
            style={{ padding: '0 3px', fontSize: 9, color: '#ff3b5c', border: 'none', background: 'transparent' }}
            title={`Remove ${r.symbol} from ${opts.removableFromPanel}`}
            onClick={(e) => {
              e.stopPropagation()
              removeCustomSymbolFromPanel(opts.removableFromPanel!, r.symbol)
            }}
          >
            ✕
          </button>
        </td>
      )}
    </tr>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Sub-Navigation Toolbar */}
      <div
        style={{
          height: 36,
          background: '#030406',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 12px',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {(['PANELS', 'HEATMAP', 'MOVERS', 'TV_CHART'] as const).map((v) => (
            <button
              key={v}
              className={`terminal-btn ${subView === v ? 'active' : ''}`}
              onClick={() => setSubView(v)}
            >
              {v === 'TV_CHART' ? `CHART (${symbol})` : v}
            </button>
          ))}

          {subView === 'PANELS' && (
            <>
              <span style={{ width: 4 }} />
              <input
                className="input-dark"
                style={{ width: 135, fontSize: 10 }}
                placeholder="Filter panels..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
              <button
                className={`terminal-btn ${customizeOpen ? 'cyan-active' : ''}`}
                onClick={() => setCustomizeOpen((v) => !v)}
              >
                ⚙ CUSTOMIZE PANELS ({visiblePanels.length}/{allPanelTitles.length || 10})
              </button>
              <div style={{ display: 'flex', gap: 2 }}>
                {(['AUTO', 1, 2, 3] as MarketColumnPreference[]).map((cols) => (
                  <button
                    key={String(cols)}
                    className={`terminal-btn ${layout.columns === cols ? 'cyan-active' : ''}`}
                    style={{ padding: '1px 5px', fontSize: 9.5 }}
                    title={
                      cols === 'AUTO'
                        ? 'Adaptive Auto-Fill Columns (Balances rows to screen width with zero blank spaces)'
                        : `Max ${cols}-Column Adaptive Layout (Balances bottom rows with zero blank spaces)`
                    }
                    onClick={() => applyLayout((prev) => ({ ...prev, columns: cols }))}
                  >
                    {cols === 'AUTO' ? 'AUTO' : `${cols}C`}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="mono muted" style={{ fontSize: 10 }}>
            <span className="pos">●</span> LIVE 5M AUTO-SYNC{lastSyncedAt ? ` · ${lastSyncedAt}` : ''}
          </span>
          <button className="terminal-btn" onClick={() => onOpenCausalOverlay(symbol)}>
            Overlay on {symbol} →
          </button>
          <button className="terminal-btn" onClick={() => loadData(true)}>
            {loading ? 'SYNCING...' : '↻ REFRESH'}
          </button>
        </div>
      </div>

      {/* Interactive Panel Add / Subtract & Orientation Customizer Bar */}
      {subView === 'PANELS' && customizeOpen && data && (
        <div
          style={{
            background: '#0b0d14',
            borderBottom: '1px solid var(--orange)',
            padding: '6px 8px',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span className="mono orange" style={{ fontSize: 10.5, fontWeight: 800 }}>
              ⚙ PANEL LAYOUT CUSTOMIZER — Click chips to Add/Remove · Drag any panel header (⋮⋮) to Rearrange
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="terminal-btn"
                style={{ fontSize: 10 }}
                onClick={() => applyLayout((prev) => ({ ...prev, hidden: [] }))}
              >
                Show All
              </button>
              <button
                className="terminal-btn"
                style={{ fontSize: 10 }}
                onClick={() =>
                  applyLayout({
                    order: [],
                    hidden: [],
                    columns: 'AUTO',
                    panelModes: { ...DEFAULT_PANEL_MODES },
                    customTickers: {}
                  })
                }
              >
                Reset Default
              </button>
              <button className="terminal-btn active" style={{ fontSize: 10 }} onClick={() => setCustomizeOpen(false)}>
                Done
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {orderedPanels.map((p) => {
              const isVisible = !layout.hidden.includes(p.title)
              return (
                <button
                  key={p.title}
                  className={`terminal-btn ${isVisible ? 'cyan-active' : ''}`}
                  style={{ fontSize: 10, opacity: isVisible ? 1 : 0.55 }}
                  onClick={() => togglePanelVisibility(p.title)}
                >
                  {isVisible ? '✓ ' : '+ '}
                  {p.title}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Main Content Area (Global Live Scrolling Ticker Banner is now pinned above every tab!) */}
      <div
        ref={viewportRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: subView === 'HEATMAP' ? 'hidden' : 'auto',
          display: subView === 'HEATMAP' ? 'flex' : undefined,
          flexDirection: subView === 'HEATMAP' ? 'column' : undefined
        }}
      >
        {!data && loading && subView !== 'HEATMAP' && subView !== 'MOVERS' && (
          <div className="mono muted" style={{ padding: 36, textAlign: 'center' }}>
            Syncing US, Canada (TSX), Global Indices, FX, Commodities, Bonds, Futures & Crypto Feed...
          </div>
        )}

        {!data && !loading && error && subView !== 'HEATMAP' && subView !== 'MOVERS' && (
          <WorkspaceErrorBanner title="Markets Hub Feed Error" message={error} onRetry={() => loadData(false)} />
        )}

        {/* VIEW 1: ADAPTIVE ZERO-HOLE DRAG-AND-DROP MULTI-ASSET PANELS WITH 3-MODE DROPDOWN */}
        {data && subView === 'PANELS' && (
          visiblePanels.length === 0 ? (
            <div className="section-card mono muted" style={{ margin: 16, padding: 28, textAlign: 'center' }}>
              All market panels are currently hidden. Click <strong>⚙ CUSTOMIZE PANELS</strong> above to add panels back.
            </div>
          ) : activePanelCards.length === 0 ? (
            <div className="section-card mono muted" style={{ margin: 16, padding: 28, textAlign: 'center' }}>
              No panels or tickers match <strong>&ldquo;{filterText}&rdquo;</strong>.
            </div>
          ) : (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                minHeight: '100%',
                gap: 10,
                padding: '10px 12px',
                background: 'var(--bg-void)'
              }}
            >
              {balancedPanelRows.map((rowCards, rowIdx) => (
                <div
                  key={`panel-row-${rowIdx}-${rowCards.map((c) => c.panel.title).join('|')}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${rowCards.length}, minmax(0, 1fr))`,
                    gap: 10,
                    flex: '1 0 auto',
                    background: 'transparent'
                  }}
                >
                  {rowCards.map(({ panel, mode, filtered }) => {
                    const isDropTarget = dragOverPanel === panel.title && draggedPanel !== panel.title
                    const isEditingThis = mode === 'CUSTOM' && editingPanel === panel.title

                    return (
                      <div
                        key={panel.title}
                        className="fincept-box"
                        style={{
                          outline: isDropTarget ? '2px solid var(--accent)' : undefined,
                          opacity: draggedPanel === panel.title ? 0.55 : 1,
                          height: '100%'
                        }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (dragOverPanel !== panel.title) setDragOverPanel(panel.title)
                    }}
                    onDragLeave={() => {
                      if (dragOverPanel === panel.title) setDragOverPanel(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const src = draggedPanel || e.dataTransfer.getData('text/plain')
                      reorderPanelsByDrop(src, panel.title)
                      setDraggedPanel(null)
                      setDragOverPanel(null)
                    }}
                  >
                    <div
                      className="fincept-box-header"
                      draggable
                      title="Drag header to reorder panel"
                      style={{ cursor: 'grab', gap: 6 }}
                      onDragStart={(e) => {
                        setDraggedPanel(panel.title)
                        e.dataTransfer.setData('text/plain', panel.title)
                      }}
                      onDragEnd={() => {
                        setDraggedPanel(null)
                        setDragOverPanel(null)
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#f8fafc', fontWeight: 700, fontSize: 11.5, letterSpacing: '0.05em' }}>
                          {panel.title}
                        </span>
                      </span>

                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}
                        onMouseDown={(e) => e.stopPropagation()}
                      >
                        {panel.title === WATCHLIST_PANEL_TITLE ? (
                          <span
                            className="badge badge-purple"
                            style={{ fontSize: 9 }}
                            title="Synced live with your Portfolio Watchlist & Global Top Scrolling Banner"
                          >
                            PORTFOLIO SYNC
                          </span>
                        ) : (
                          /* 3-Mode Box Dropdown: Custom | Biggest Gainers/Losers | Top Volume */
                          <select
                            className="select-dark"
                            style={{
                              fontSize: 10,
                              padding: '2px 7px',
                              height: 22,
                              borderRadius: 6,
                              color: mode === 'CUSTOM' ? '#38bdf8' : mode === 'VOLUME' ? '#fbbf24' : '#cbd5e1',
                              background: 'rgba(255, 255, 255, 0.04)',
                              border: '1px solid var(--border-subtle)'
                            }}
                            value={mode}
                            onChange={(e) =>
                              setPanelMode(
                                panel.title,
                                e.target.value as PanelMode,
                                (panel.rows || []).map((r) => r.symbol)
                              )
                            }
                          >
                            <option value="MOVERS">Gainers / Losers</option>
                            <option value="VOLUME">Top Volume</option>
                            <option value="CUSTOM">Custom List</option>
                          </select>
                        )}

                        {mode === 'CUSTOM' && (
                          <button
                            type="button"
                            className={`terminal-btn ${isEditingThis ? 'cyan-active' : ''}`}
                            style={{ padding: '0 4px', fontSize: 9, lineHeight: '15px' }}
                            title={
                              panel.title === WATCHLIST_PANEL_TITLE
                                ? 'Add or remove tickers in your synced Portfolio & Banner Watchlist'
                                : 'Add or remove tickers in this Custom panel'
                            }
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditingPanel(isEditingThis ? null : panel.title)
                              setCustomInputText('')
                            }}
                          >
                            {isEditingThis ? 'Done' : '+ Edit'}
                          </button>
                        )}

                        <span className={`mono ${panel.avg_chg_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontSize: 11, fontWeight: 700 }}>
                          {panel.avg_chg_pct >= 0 ? '+' : ''}
                          {panel.avg_chg_pct.toFixed(1)}%
                        </span>

                        <button
                          type="button"
                          className="terminal-btn"
                          style={{ padding: '0 4px', fontSize: 9, lineHeight: '15px', color: '#64748b', border: 'none', background: 'transparent' }}
                          title={`Hide ${panel.title} panel`}
                          onClick={(e) => {
                            e.stopPropagation()
                            togglePanelVisibility(panel.title)
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    {/* Inline Custom Ticker Editor Bar when Custom mode is being edited */}
                    {isEditingThis && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          addCustomSymbolsToPanel(panel.title, customInputText)
                        }}
                        style={{
                          display: 'flex',
                          gap: 4,
                          padding: '4px 6px',
                          background: '#0b0e16',
                          borderBottom: '1px solid var(--border-subtle)'
                        }}
                      >
                        <input
                          className="input-dark"
                          style={{ flex: 1, fontSize: 10.5 }}
                          placeholder={
                            panel.title === 'CANADA'
                              ? 'Add TSX tickers e.g. SHOP.TO, RY.TO, CSU.TO'
                              : 'Add tickers e.g. PLTR, AMD, AVGO, COST'
                          }
                          value={customInputText}
                          onChange={(e) => setCustomInputText(e.target.value.toUpperCase())}
                        />
                        <button type="submit" className="terminal-btn active" style={{ fontSize: 9.5, padding: '1px 7px' }}>
                          + ADD
                        </button>
                      </form>
                    )}

                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Ticker / Name</th>
                          <th className="num">Last</th>
                          <th className="num">{mode === 'VOLUME' ? 'Volume' : 'Chg'}</th>
                          <th className="num">Chg %</th>
                          <th>5D Trend</th>
                          {isEditingThis && <th style={{ width: 20 }} />}
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.length === 0 && panel.title === WATCHLIST_PANEL_TITLE ? (
                          <tr>
                            <td colSpan={isEditingThis ? 6 : 5} className="mono muted" style={{ padding: 14, textAlign: 'center', fontSize: 10 }}>
                              Watchlist is empty — click <strong>+ Edit</strong> above or add tickers in the <strong>Portfolio</strong> tab.
                            </td>
                          </tr>
                        ) : (
                          filtered.map((r) =>
                            renderRow(r, {
                              showVolumeCol: mode === 'VOLUME',
                              removableFromPanel: isEditingThis ? panel.title : undefined
                            })
                          )
                        )}
                      </tbody>
                    </table>
                  </div>
                )
                  })}
                </div>
              ))}
            </div>
          )
        )}

        {/* VIEW 2: TRADINGVIEW-STYLE SQUARIFIED MULTI-ASSET HEATMAP (USD + CAD MICRO-TABS) */}
        {subView === 'HEATMAP' && (
          <MarketTreemapHeatmap
            filterText={filterText}
            refreshToken={heatmapRefreshToken}
            onSelectTile={(sym) => {
              onSelectSymbol(sym)
              setSubView('TV_CHART')
            }}
            onDoubleClickTile={(sym) => onOpenEquityResearch(sym)}
          />
        )}

        {/* VIEW 3: WHOLE-MARKET LIVE MOVERS SCANNER (US + CANADA EXCHANGES) */}
        {subView === 'MOVERS' && (
          <WholeMarketMoversBoard
            filterText={filterText}
            refreshToken={heatmapRefreshToken}
            onSelectSymbol={(sym) => {
              onSelectSymbol(sym)
              setSubView('TV_CHART')
            }}
            onOpenEquityResearch={onOpenEquityResearch}
          />
        )}

        {/* VIEW 4: EMBEDDED DARK-MODE TRADINGVIEW ADVANCED CHART */}
        {subView === 'TV_CHART' && (
          <div style={{ padding: 6, height: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono orange" style={{ fontWeight: 800 }}>
                TRADINGVIEW ADVANCED CHART — {symbol} (INDICATORS & DRAWING TOOLS ENABLED)
              </span>
              <div style={{ display: 'flex', gap: 5 }}>
                <button className="terminal-btn" onClick={() => onOpenEquityResearch(symbol)}>
                  Open Dedicated Charts Tab ({symbol}) →
                </button>
                <button className="terminal-btn cyan-active" onClick={() => onOpenCausalOverlay(symbol)}>
                  Switch to Quant Macro/Credit Overlay →
                </button>
              </div>
            </div>
            <div style={{ flex: 1, minHeight: 460 }}>
              <TradingViewAdvancedWidget symbol={symbol} height="100%" />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
