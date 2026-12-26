import React, { useEffect, useMemo, useRef, useState } from 'react'
import { HeatmapCategory, HeatmapItem, MarketHeatmapPayload, terminalApi } from '../lib/api'
import { getCachedPreferences, HeatmapPrefs, subscribePreferences, updatePreferences } from '../lib/preferences'
import {
  layoutGroupedTreemap,
  layoutSquarified,
  TRADINGVIEW_LEGEND_STOPS,
  tradingViewHeatColor,
  TreemapGroupLayout,
  TreemapRect
} from '../lib/treemap'
import { FloatingDataTooltip } from './ChartTooltip'
import { WorkspaceErrorBanner } from './WorkspaceErrorBanner'

export interface MarketTreemapHeatmapProps {
  filterText?: string
  refreshToken?: number
  onSelectTile: (symbol: string) => void
  onDoubleClickTile: (symbol: string) => void
}

const HEATMAP_MICRO_TABS: Array<{ id: HeatmapCategory; label: string; shortLabel: string }> = [
  { id: 'EQUITIES', label: 'Equities', shortLabel: 'Equities' },
  { id: 'ETFS', label: 'ETFs', shortLabel: 'ETFs' },
  { id: 'CREDIT_BONDS', label: 'Credit & Bonds', shortLabel: 'Credit & Bonds' },
  { id: 'COMMODITIES', label: 'Commodities', shortLabel: 'Commodities' },
  { id: 'FUTURES', label: 'Futures', shortLabel: 'Futures' }
]

const DEFAULT_HEATMAP_PREFS: HeatmapPrefs = {
  category: 'EQUITIES',
  currency: 'ALL',
  sizeBy: 'WEIGHT',
  metric: '1D',
  groupBy: 'SECTOR'
}

function normalizeHeatmapPrefs(raw?: Partial<HeatmapPrefs> | null): HeatmapPrefs {
  const validCats: HeatmapCategory[] = ['EQUITIES', 'ETFS', 'CREDIT_BONDS', 'COMMODITIES', 'FUTURES']
  return {
    category: raw?.category && validCats.includes(raw.category) ? raw.category : DEFAULT_HEATMAP_PREFS.category,
    currency: raw?.currency === 'USD' || raw?.currency === 'CAD' || raw?.currency === 'ALL' ? raw.currency : 'ALL',
    sizeBy: raw?.sizeBy === 'WEIGHT' || raw?.sizeBy === 'DOLLAR_VOL' || raw?.sizeBy === 'EQUAL' ? raw.sizeBy : 'WEIGHT',
    metric: raw?.metric === '1D' || raw?.metric === '5D' || raw?.metric === '1M' ? raw.metric : '1D',
    groupBy: raw?.groupBy === 'SECTOR' || raw?.groupBy === 'CURRENCY' || raw?.groupBy === 'FLAT' ? raw.groupBy : 'SECTOR'
  }
}

function fmtCompactMoney(valB: number): string {
  if (!Number.isFinite(valB) || valB <= 0) return '—'
  if (valB >= 1000) return `$${(valB / 1000).toFixed(2)}T`
  if (valB >= 1) return `$${valB.toFixed(1)}B`
  return `$${(valB * 1000).toFixed(0)}M`
}

function fmtVolume(vol: number | undefined): string {
  if (!vol || !Number.isFinite(vol) || vol <= 0) return '—'
  if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(1)}M`
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(0)}K`
  return String(Math.round(vol))
}

function metricValue(item: HeatmapItem, metric: HeatmapPrefs['metric']): number {
  if (metric === '5D') return item.chg_5d_pct
  if (metric === '1M') return item.chg_1m_pct
  return item.chg_1d_pct
}

function metricLabel(metric: HeatmapPrefs['metric']): string {
  if (metric === '5D') return 'Change 5D, %'
  if (metric === '1M') return 'Change 1M, %'
  return 'Change 1D, %'
}

function colorScaleMax(category: HeatmapCategory, metric: HeatmapPrefs['metric']): number {
  if (category === 'CREDIT_BONDS') {
    if (metric === '1D') return 1.5
    if (metric === '5D') return 3.0
    return 6.0
  }
  if (metric === '5D') return 6.0
  if (metric === '1M') return 12.0
  return 3.0
}

/** Circular TradingView-style company / asset logo badge with graceful fallback monogram. */
const TileLogoBadge: React.FC<{
  item: HeatmapItem
  size: number
}> = React.memo(({ item, size }) => {
  const hasRemote = Boolean(item.logo_url || item.logo_fallback_url)
  const [stage, setStage] = useState<0 | 1 | 2>(() => (hasRemote ? 0 : 2))

  useEffect(() => {
    setStage(hasRemote ? 0 : 2)
  }, [item.symbol, hasRemote])

  const badgeLabel = (item.badge || item.display_symbol).slice(0, 4)

  if (stage === 2) {
    const fontSize = Math.max(7, Math.min(13, Math.floor(size * (badgeLabel.length >= 4 ? 0.28 : badgeLabel.length === 3 ? 0.34 : 0.42))))
    return (
      <span
        className="mono"
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          background: 'rgba(10, 14, 22, 0.62)',
          border: '1px solid rgba(255, 255, 255, 0.28)',
          color: '#f8fafc',
          fontSize,
          fontWeight: 800,
          letterSpacing: '-0.03em',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          lineHeight: 1,
          userSelect: 'none'
        }}
      >
        {badgeLabel}
      </span>
    )
  }

  const src = stage === 0 && item.logo_url ? item.logo_url : item.logo_fallback_url
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: '#ffffff',
        border: '1px solid rgba(0, 0, 0, 0.25)',
        boxShadow: '0 1px 4px rgba(0, 0, 0, 0.35)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0,
        padding: Math.max(2, Math.round(size * 0.12))
      }}
    >
      <img
        src={src}
        alt={item.display_symbol}
        loading="lazy"
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          pointerEvents: 'none'
        }}
        onError={() => {
          setStage((prev) => {
            if (prev === 0 && item.logo_fallback_url && item.logo_fallback_url !== item.logo_url) return 1
            return 2
          })
        }}
      />
    </span>
  )
})

export const MarketTreemapHeatmap: React.FC<MarketTreemapHeatmapProps> = ({
  filterText = '',
  refreshToken = 0,
  onSelectTile,
  onDoubleClickTile
}) => {
  const [prefs, setPrefs] = useState<HeatmapPrefs>(() => normalizeHeatmapPrefs(getCachedPreferences().heatmapPrefs))
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs

  const [payloadByCategory, setPayloadByCategory] = useState<Partial<Record<HeatmapCategory, MarketHeatmapPayload>>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [zoomedGroup, setZoomedGroup] = useState<string | null>(null)
  const [hoverTile, setHoverTile] = useState<{ item: HeatmapItem; clientX: number; clientY: number } | null>(null)

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 1120, h: 600 })
  const clickTimerRef = useRef<number | null>(null)
  const lastRefreshTokenRef = useRef(refreshToken)

  // Hydrate saved heatmap preferences from disk vault
  useEffect(() => {
    return subscribePreferences((allPrefs) => {
      if (allPrefs.heatmapPrefs) {
        const next = normalizeHeatmapPrefs(allPrefs.heatmapPrefs)
        setPrefs((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }
    })
  }, [])

  const applyPrefs = (updater: HeatmapPrefs | ((prev: HeatmapPrefs) => HeatmapPrefs)): void => {
    const next = typeof updater === 'function' ? updater(prefsRef.current) : updater
    prefsRef.current = next
    setPrefs(next)
    updatePreferences({ heatmapPrefs: next })
  }

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current)
    }
  }, [])

  // Measure live treemap canvas size cleanly via ResizeObserver
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const sync = (): void => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 80 && rect.height > 80) {
        setCanvasSize((prev) =>
          Math.abs(prev.w - rect.width) < 1 && Math.abs(prev.h - rect.height) < 1
            ? prev
            : { w: Math.floor(rect.width), h: Math.floor(rect.height) }
        )
      }
    }
    sync()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])

  const loadCategory = (category: HeatmapCategory, force = false): void => {
    setLoading(true)
    setError('')
    terminalApi
      .getMarketHeatmap(category, force)
      .then((res) => {
        setPayloadByCategory((prev) => ({ ...prev, [category]: res }))
        setError('')
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : `Failed to load ${category} heatmap`)
      })
      .finally(() => setLoading(false))
  }

  // Fetch active micro-tab snapshot if not cached yet (or if a prior transient error returned 0 items)
  useEffect(() => {
    setZoomedGroup(null)
    const cached = payloadByCategory[prefs.category]
    if (!cached || cached.items.length === 0) {
      loadCategory(prefs.category, Boolean(cached && cached.items.length === 0))
    }
  }, [prefs.category])

  // Idle background prefetch of remaining heatmap micro-tabs so switching tabs is 0ms instant
  const prefetchedRef = useRef(false)
  useEffect(() => {
    if (!payloadByCategory[prefs.category] || prefetchedRef.current) return
    prefetchedRef.current = true
    let cancelled = false
    const others = HEATMAP_MICRO_TABS.map((t) => t.id).filter((id) => id !== prefs.category)
    const timer = window.setTimeout(async () => {
      for (const cat of others) {
        if (cancelled) break
        try {
          const res = await terminalApi.getMarketHeatmap(cat, false)
          if (!cancelled) {
            setPayloadByCategory((prev) => (prev[cat] ? prev : { ...prev, [cat]: res }))
          }
        } catch {
          // silent idle prefetch
        }
      }
    }, 650)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [Boolean(payloadByCategory[prefs.category]), prefs.category])

  // Honor parent 5m auto-sync or manual refresh button
  useEffect(() => {
    if (refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken
      loadCategory(prefsRef.current.category, true)
    }
  }, [refreshToken])

  const activePayload = payloadByCategory[prefs.category] || null
  const scaleMax = colorScaleMax(prefs.category, prefs.metric)

  // Apply Currency Filter (ALL / USD / CAD) + Top Search Filter
  const filteredItems = useMemo(() => {
    const all = activePayload?.items || []
    const q = filterText.trim().toLowerCase()
    return all.filter((it) => {
      if (prefs.currency !== 'ALL' && it.currency !== prefs.currency) return false
      if (!q) return true
      return (
        it.symbol.toLowerCase().includes(q) ||
        it.display_symbol.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        it.sector.toLowerCase().includes(q) ||
        it.currency.toLowerCase().includes(q)
      )
    })
  }, [activePayload, prefs.currency, filterText])

  // Compute live currency counts (after text search, before currency toggle) so filter pills show exact counts
  const currencyCounts = useMemo(() => {
    const all = activePayload?.items || []
    const q = filterText.trim().toLowerCase()
    let usd = 0
    let cad = 0
    for (const it of all) {
      if (
        q &&
        !(
          it.symbol.toLowerCase().includes(q) ||
          it.display_symbol.toLowerCase().includes(q) ||
          it.name.toLowerCase().includes(q) ||
          it.sector.toLowerCase().includes(q)
        )
      ) {
        continue
      }
      if (it.currency === 'USD') usd += 1
      else cad += 1
    }
    return { all: usd + cad, usd, cad }
  }, [activePayload, filterText])

  // Breadth stats for currently displayed tiles
  const breadthStats = useMemo(() => {
    let adv = 0
    let dec = 0
    let wSum = 0
    let wChg = 0
    for (const it of filteredItems) {
      const v = metricValue(it, prefs.metric)
      if (v > 0.005) adv += 1
      else if (v < -0.005) dec += 1
      const w = Math.max(it.weight, 0.01)
      wSum += w
      wChg += v * w
    }
    return {
      total: filteredItems.length,
      adv,
      dec,
      flat: Math.max(0, filteredItems.length - adv - dec),
      weightedAvg: wSum > 0 ? wChg / wSum : 0
    }
  }, [filteredItems, prefs.metric])

  // Compute tile weight under active Size By mode
  const tileWeight = (it: HeatmapItem): number => {
    if (prefs.sizeBy === 'EQUAL') return 1
    if (prefs.sizeBy === 'DOLLAR_VOL') {
      return it.dollar_vol_m > 0 ? it.dollar_vol_m : Math.max(it.weight * 0.5, 0.1)
    }
    return Math.max(it.weight, 0.05)
  }

  // Build two-level Grouped Squarified Treemap OR Flat Squarified Treemap
  const treemapLayout = useMemo<{
    mode: 'GROUPED' | 'FLAT'
    groups: Array<TreemapGroupLayout<HeatmapItem>>
    flatTiles: Array<TreemapRect<HeatmapItem>>
  }>(() => {
    const w = Math.max(canvasSize.w, 320)
    const h = Math.max(canvasSize.h, 360)
    if (!filteredItems.length) return { mode: 'FLAT', groups: [], flatTiles: [] }

    // If zoomed into a single sector/group or FLAT mode, fill 100% of canvas cleanly
    const visibleItems = zoomedGroup
      ? filteredItems.filter((it) =>
          prefs.groupBy === 'CURRENCY'
            ? (it.currency === 'USD' ? 'USD Market' : 'CAD Market') === zoomedGroup
            : it.sector === zoomedGroup
        )
      : filteredItems

    if (prefs.groupBy === 'FLAT' || zoomedGroup) {
      const flat = layoutSquarified(
        visibleItems.map((it) => ({ id: it.symbol, value: tileWeight(it), data: it })),
        { x: 0, y: 0, w, h }
      )
      return { mode: 'FLAT', groups: [], flatTiles: flat }
    }

    const bucketMap = new Map<string, HeatmapItem[]>()
    for (const it of visibleItems) {
      const key = prefs.groupBy === 'CURRENCY' ? (it.currency === 'USD' ? 'USD Market' : 'CAD Market') : it.sector
      const arr = bucketMap.get(key)
      if (arr) arr.push(it)
      else bucketMap.set(key, [it])
    }

    const groupInputs = Array.from(bucketMap.entries()).map(([label, items]) => {
      let valSum = 0
      let chgNum = 0
      for (const it of items) {
        const wt = tileWeight(it)
        valSum += wt
        chgNum += metricValue(it, prefs.metric) * wt
      }
      return {
        id: label,
        label,
        value: valSum,
        weightedChange: valSum > 0 ? chgNum / valSum : 0,
        items: items.map((it) => ({ id: it.symbol, value: tileWeight(it), data: it }))
      }
    })

    const groups = layoutGroupedTreemap(groupInputs, { x: 0, y: 0, w, h }, 20, 4)
    return { mode: 'GROUPED', groups, flatTiles: [] }
  }, [filteredItems, canvasSize.w, canvasSize.h, prefs.groupBy, prefs.sizeBy, prefs.metric, zoomedGroup])

  const onSelectTileRef = useRef(onSelectTile)
  onSelectTileRef.current = onSelectTile
  const onDoubleClickTileRef = useRef(onDoubleClickTile)
  onDoubleClickTileRef.current = onDoubleClickTile

  // Memoize the entire 160-tile treemap DOM subtree so moving the mouse only moves the floating tooltip (0 tile re-renders!)
  const treemapCanvasNodes = useMemo(() => {
    const renderTile = (tile: TreemapRect<HeatmapItem>): React.ReactNode => {
      const it = tile.data
      const pct = metricValue(it, prefs.metric)
      const bg = tradingViewHeatColor(pct, scaleMax)
      const w = tile.w
      const h = tile.h
      const minDim = Math.min(w, h)

      // Adaptive TradingView-style typography & circular logo scaling so nothing ever clips or collides
      const showLarge = w >= 104 && h >= 82
      const showMedium = !showLarge && w >= 64 && h >= 50
      const showSmall = !showLarge && !showMedium && w >= 36 && h >= 26
      const showMiniLogoOnly = !showLarge && !showMedium && !showSmall && w >= 22 && h >= 22

      const logoSize = showLarge
        ? Math.max(26, Math.min(48, Math.round(minDim * 0.28)))
        : showMedium
          ? Math.max(16, Math.min(26, Math.round(minDim * 0.34)))
          : 15

      const tickerFontSize = showLarge
        ? Math.max(12, Math.min(22, Math.round(minDim * 0.135)))
        : showMedium
          ? Math.max(9.5, Math.min(13, Math.round(minDim * 0.19)))
          : Math.max(8, Math.min(10, Math.round(minDim * 0.28)))

      const pctFontSize = showLarge
        ? Math.max(10.5, Math.min(17, Math.round(minDim * 0.105)))
        : showMedium
          ? Math.max(8.5, Math.min(11, Math.round(minDim * 0.16)))
          : 8

      const pctStr = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`
      const showCurrencyTag = prefs.currency === 'ALL' && w >= 66 && h >= 52

      return (
        <div
          key={it.symbol}
          className="ot-treemap-tile"
          onClick={() => {
            if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current)
            clickTimerRef.current = window.setTimeout(() => {
              clickTimerRef.current = null
              onSelectTileRef.current(it.symbol)
            }, 210)
          }}
          onDoubleClick={() => {
            if (clickTimerRef.current !== null) {
              window.clearTimeout(clickTimerRef.current)
              clickTimerRef.current = null
            }
            onDoubleClickTileRef.current(it.symbol)
          }}
          onMouseMove={(e) => setHoverTile({ item: it, clientX: e.clientX, clientY: e.clientY })}
          onMouseLeave={() => setHoverTile((cur) => (cur?.item.symbol === it.symbol ? null : cur))}
          style={{
            position: 'absolute',
            left: tile.x,
            top: tile.y,
            width: w,
            height: h,
            background: bg,
            boxSizing: 'border-box',
            cursor: 'pointer',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: showLarge ? 6 : showMedium ? 3 : 1,
            gap: showLarge ? 3 : 1,
            userSelect: 'none'
          }}
        >
          {showCurrencyTag && (
            <span
              className="mono"
              style={{
                position: 'absolute',
                top: 3,
                right: 4,
                fontSize: 7.5,
                fontWeight: 800,
                padding: '0 3px',
                borderRadius: 2,
                background: it.currency === 'CAD' ? 'rgba(239, 68, 68, 0.38)' : 'rgba(15, 23, 42, 0.42)',
                border:
                  it.currency === 'CAD'
                    ? '1px solid rgba(252, 165, 165, 0.55)'
                    : '1px solid rgba(255, 255, 255, 0.2)',
                color: '#f8fafc',
                lineHeight: '11px',
                pointerEvents: 'none'
              }}
            >
              {it.currency}
            </span>
          )}

          {(showLarge || showMedium) && <TileLogoBadge item={it} size={logoSize} />}

          {(showLarge || showMedium || showSmall) && (
            <div
              style={{
                fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
                fontWeight: 700,
                fontSize: tickerFontSize,
                color: '#ffffff',
                lineHeight: 1.08,
                textAlign: 'center',
                maxWidth: '96%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)',
                pointerEvents: 'none'
              }}
            >
              {it.display_symbol}
            </div>
          )}

          {(showLarge || showMedium || (showSmall && h >= 32)) && (
            <div
              className="mono"
              style={{
                fontWeight: 600,
                fontSize: pctFontSize,
                color: 'rgba(255, 255, 255, 0.94)',
                lineHeight: 1.05,
                textAlign: 'center',
                maxWidth: '96%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)',
                pointerEvents: 'none'
              }}
            >
              {pctStr}
            </div>
          )}

          {showMiniLogoOnly && <TileLogoBadge item={it} size={Math.min(18, Math.floor(minDim - 4))} />}
        </div>
      )
    }

    if (treemapLayout.mode === 'FLAT') {
      return treemapLayout.flatTiles.map((tile) => renderTile(tile))
    }

    return treemapLayout.groups.map((grp) => (
      <div
        key={grp.id}
        style={{
          position: 'absolute',
          left: grp.x,
          top: grp.y,
          width: grp.w,
          height: grp.h,
          background: '#090b10',
          border: '1px solid #1e2433',
          boxSizing: 'border-box',
          overflow: 'hidden'
        }}
      >
        {grp.headerHeight > 0 && (
          <button
            type="button"
            title={`Click to zoom into ${grp.label} (${grp.tiles.length} instruments)`}
            onClick={() => setZoomedGroup(grp.id)}
            style={{
              width: '100%',
              height: grp.headerHeight,
              padding: '0 5px',
              background: '#0d1017',
              border: 'none',
              borderBottom: '1px solid #1b2230',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 4,
              cursor: 'pointer',
              color: '#e2e8f0',
              fontSize: 10,
              fontWeight: 700,
              fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
              textAlign: 'left',
              overflow: 'hidden'
            }}
          >
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {grp.label} <span style={{ color: '#94a3b8' }}>›</span>
            </span>
            {grp.w >= 135 && (
              <span
                className="mono"
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  flexShrink: 0,
                  color: grp.weightedChange >= 0 ? '#00e676' : '#ff4d6a'
                }}
              >
                {grp.weightedChange >= 0 ? '+' : ''}
                {grp.weightedChange.toFixed(2)}%
              </span>
            )}
          </button>
        )}

        <div
          style={{
            position: 'relative',
            width: '100%',
            height: Math.max(0, grp.h - grp.headerHeight)
          }}
        >
          {grp.tiles.map((tile) => renderTile(tile))}
        </div>
      </div>
    ))
  }, [treemapLayout, prefs.metric, prefs.currency, scaleMax])

  const legendStops = useMemo(() => {
    const step = scaleMax / 3
    return TRADINGVIEW_LEGEND_STOPS.map((st, idx) => {
      const val = -scaleMax + idx * step
      const label =
        Math.abs(val) < 1e-6
          ? '0%'
          : `${val > 0 ? '' : '-'}${Number.isInteger(val) ? Math.abs(val).toFixed(0) : Math.abs(val).toFixed(1)}%`
      return { label, color: st.color }
    })
  }, [scaleMax])

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        height: '100%',
        minHeight: 0,
        background: '#0b0d12',
        padding: '6px 8px 6px 8px',
        gap: 6,
        boxSizing: 'border-box'
      }}
    >
      {/* ROW 1: HEATMAP ASSET-CLASS MICRO-TABS + CURRENCY FILTER (USD + CAD / USD / CAD) */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          paddingBottom: 5,
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0
        }}
      >
        {/* Asset Class Micro-Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <span className="mono orange" style={{ fontWeight: 800, fontSize: 11, marginRight: 4 }}>
            | HEATMAP
          </span>
          {HEATMAP_MICRO_TABS.map((tab) => {
            const active = prefs.category === tab.id
            const cached = payloadByCategory[tab.id]
            return (
              <button
                key={tab.id}
                type="button"
                className={`terminal-btn ${active ? 'active' : ''}`}
                style={{
                  padding: '3px 10px',
                  fontSize: 10.5,
                  fontWeight: active ? 800 : 600,
                  borderRadius: 4
                }}
                onClick={() => applyPrefs((prev) => ({ ...prev, category: tab.id }))}
              >
                {tab.label}
                {cached && (
                  <span style={{ opacity: 0.72, marginLeft: 5, fontSize: 9.5 }}>
                    ({cached.counts.total})
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Currency / Market Segmented Filter: USD + CAD Together, USD Only, CAD Only */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            background: '#050609',
            border: '1px solid var(--border-strong)',
            borderRadius: 16,
            padding: 2,
            gap: 2
          }}
        >
          {(
            [
              ['ALL', `USD + CAD (${currencyCounts.all})`],
              ['USD', `🇺🇸 USD (${currencyCounts.usd})`],
              ['CAD', `🇨🇦 CAD (${currencyCounts.cad})`]
            ] as const
          ).map(([cid, clbl]) => {
            const isSel = prefs.currency === cid
            return (
              <button
                key={cid}
                type="button"
                className="mono"
                onClick={() => {
                  setZoomedGroup(null)
                  applyPrefs((prev) => ({ ...prev, currency: cid }))
                }}
                style={{
                  border: 'none',
                  borderRadius: 14,
                  padding: '3px 10px',
                  fontSize: 10,
                  fontWeight: isSel ? 800 : 600,
                  cursor: 'pointer',
                  background: isSel ? (cid === 'CAD' ? '#7f1d1d' : cid === 'USD' ? '#1e3a5f' : '#252b3b') : 'transparent',
                  color: isSel ? '#ffffff' : '#94a3b8'
                }}
              >
                {clbl}
              </button>
            )
          })}
        </div>
      </div>

      {/* ROW 2: TRADINGVIEW-STYLE CONTROLS BAR (Size By, Metric, Group By, Sector Drill-Down Breadcrumb) */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <label className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
            <span className="muted">Size:</span>
            <select
              className="select-dark"
              value={prefs.sizeBy}
              onChange={(e) => applyPrefs((prev) => ({ ...prev, sizeBy: e.target.value as HeatmapPrefs['sizeBy'] }))}
            >
              <option value="WEIGHT">{activePayload?.weight_label || 'Market Cap'}</option>
              <option value="DOLLAR_VOL">Dollar Volume</option>
              <option value="EQUAL">Equal Size</option>
            </select>
          </label>

          <label className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
            <span className="muted">Color:</span>
            <select
              className="select-dark"
              value={prefs.metric}
              onChange={(e) => applyPrefs((prev) => ({ ...prev, metric: e.target.value as HeatmapPrefs['metric'] }))}
            >
              <option value="1D">Change 1D, %</option>
              <option value="5D">Change 5D, %</option>
              <option value="1M">Change 1M, %</option>
            </select>
          </label>

          <label className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
            <span className="muted">Group:</span>
            <select
              className="select-dark"
              value={prefs.groupBy}
              onChange={(e) => {
                setZoomedGroup(null)
                applyPrefs((prev) => ({ ...prev, groupBy: e.target.value as HeatmapPrefs['groupBy'] }))
              }}
            >
              <option value="SECTOR">Sector / Category</option>
              <option value="CURRENCY">Currency (USD vs CAD)</option>
              <option value="FLAT">No Grouping (Flat)</option>
            </select>
          </label>

          {zoomedGroup && (
            <button
              type="button"
              className="terminal-btn cyan-active"
              style={{ fontSize: 10, padding: '2px 8px' }}
              onClick={() => setZoomedGroup(null)}
            >
              ← All Groups / {zoomedGroup}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono muted" style={{ fontSize: 10 }}>
            {activePayload?.subtitle || 'Loading live market mosaic...'}
          </span>
          <button
            type="button"
            className="terminal-btn"
            style={{ fontSize: 10, padding: '2px 7px' }}
            onClick={() => loadCategory(prefs.category, true)}
          >
            {loading ? 'SYNCING...' : '↻ SYNC MAP'}
          </button>
        </div>
      </div>

      {error && (
        <WorkspaceErrorBanner
          title={`${prefs.category} Heatmap Load Error`}
          message={error}
          onRetry={() => loadCategory(prefs.category, true)}
        />
      )}

      {/* MAIN SQUARIFIED TREEMAP CANVAS */}
      <div
        ref={canvasRef}
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 260,
          width: '100%',
          background: '#05070b',
          border: '1px solid #1b2230',
          overflow: 'hidden'
        }}
      >
        {loading && !activePayload ? (
          <div
            className="mono muted"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              fontSize: 11
            }}
          >
            <span className="orange" style={{ fontWeight: 800 }}>
              BUILDING {HEATMAP_MICRO_TABS.find((t) => t.id === prefs.category)?.label.toUpperCase()} TREEMAP...
            </span>
            <span>Fetching live USD &amp; CAD quotes, 1D / 5D / 1M returns, and sector weights...</span>
          </div>
        ) : filteredItems.length === 0 ? (
          <div
            className="mono muted"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              fontSize: 11
            }}
          >
            <span>
              {activePayload && activePayload.items.length === 0
                ? `No live ${HEATMAP_MICRO_TABS.find((t) => t.id === prefs.category)?.label || prefs.category} quotes loaded yet.`
                : 'No matching instruments for current currency/search filter.'}
            </span>
            {activePayload && activePayload.items.length === 0 && (
              <button
                type="button"
                className="terminal-btn active"
                style={{ fontSize: 10.5, padding: '4px 12px' }}
                onClick={() => loadCategory(prefs.category, true)}
              >
                ↻ Retry Live Sync
              </button>
            )}
          </div>
        ) : (
          treemapCanvasNodes
        )}

        {loading && activePayload && (
          <div
            className="mono"
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              zIndex: 20,
              padding: '3px 8px',
              background: 'rgba(10, 12, 18, 0.88)',
              border: '1px solid var(--orange)',
              color: 'var(--orange)',
              fontSize: 9.5,
              fontWeight: 700
            }}
          >
            SYNCING LIVE QUOTES...
          </div>
        )}
      </div>

      {/* BOTTOM TRADINGVIEW-STYLE COLOR SCALE LEGEND + LIVE BREADTH BAR */}
      <div
        className="mono"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          fontSize: 10,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'inline-flex', alignItems: 'stretch', border: '1px solid #262c3a' }}>
            {legendStops.map((st) => (
              <div
                key={st.label}
                style={{
                  width: 34,
                  textAlign: 'center',
                  padding: '2px 0',
                  background: st.color,
                  color: '#ffffff',
                  fontSize: 9,
                  fontWeight: 700,
                  textShadow: '0 1px 2px rgba(0,0,0,0.6)'
                }}
              >
                {st.label}
              </div>
            ))}
          </div>
          <span className="muted" style={{ fontSize: 9.5 }}>
            {metricLabel(prefs.metric)}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="muted">
            Tiles: <strong style={{ color: '#e2e8f0' }}>{breadthStats.total}</strong>
          </span>
          <span>
            <strong className="pos">▲ {breadthStats.adv}</strong>{' '}
            <span className="muted">/</span>{' '}
            <strong className="neg">▼ {breadthStats.dec}</strong>
          </span>
          <span>
            Wt Avg:{' '}
            <strong className={breadthStats.weightedAvg >= 0 ? 'pos' : 'neg'}>
              {breadthStats.weightedAvg >= 0 ? '+' : ''}
              {breadthStats.weightedAvg.toFixed(2)}%
            </strong>
          </span>
          <span className="muted" style={{ fontSize: 9.5 }}>
            Click sector header to zoom · Click tile for Chart · Double-click for Charts Tab
          </span>
        </div>
      </div>

      {/* RICH TRADINGVIEW-GRADE HOVER TOOLTIP */}
      {hoverTile && (
        <FloatingDataTooltip
          visible
          clientX={hoverTile.clientX}
          clientY={hoverTile.clientY}
          title={`${hoverTile.item.display_symbol} (${hoverTile.item.currency}) — ${hoverTile.item.name}`}
          subtitle={`${hoverTile.item.sector} · ${hoverTile.item.symbol}`}
          maxWidth={270}
          rows={[
            {
              label: 'Last Price',
              value: `${hoverTile.item.currency === 'CAD' ? 'C$' : '$'}${hoverTile.item.last.toLocaleString(undefined, {
                minimumFractionDigits: hoverTile.item.symbol.includes('=X') ? 4 : 2,
                maximumFractionDigits: hoverTile.item.symbol.includes('=X') ? 4 : 2
              })}`,
              color: '#00d2ff'
            },
            {
              label: '1D Change',
              value: `${hoverTile.item.chg_1d >= 0 ? '+' : ''}${hoverTile.item.chg_1d.toFixed(
                hoverTile.item.symbol.includes('=X') ? 4 : 2
              )} (${hoverTile.item.chg_1d_pct >= 0 ? '+' : ''}${hoverTile.item.chg_1d_pct.toFixed(2)}%)`,
              color: hoverTile.item.chg_1d_pct >= 0 ? '#00e676' : '#ff3b5c'
            },
            {
              label: '5D / 1M Return',
              value: `${hoverTile.item.chg_5d_pct >= 0 ? '+' : ''}${hoverTile.item.chg_5d_pct.toFixed(2)}% / ${
                hoverTile.item.chg_1m_pct >= 0 ? '+' : ''
              }${hoverTile.item.chg_1m_pct.toFixed(2)}%`,
              color: hoverTile.item.chg_5d_pct >= 0 ? '#86efac' : '#fda4af'
            },
            {
              label: activePayload?.weight_label || 'Market Cap',
              value: fmtCompactMoney(hoverTile.item.weight),
              color: '#e2e8f0'
            },
            {
              label: 'Volume ($ Vol)',
              value: `${fmtVolume(hoverTile.item.volume)}${
                hoverTile.item.dollar_vol_m > 0 ? ` ($${hoverTile.item.dollar_vol_m.toFixed(1)}M)` : ''
              }`,
              color: '#ffb000'
            }
          ]}
          footer="Click: Quick Chart · Double-click: Full Charts Tab"
        />
      )}
    </div>
  )
}
