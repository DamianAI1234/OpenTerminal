import React, { useEffect, useMemo, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { SparklineSvg } from '../components/MiniSvgCharts'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'
import { getCachedPreferences, subscribePreferences, updatePreferences } from '../lib/preferences'
import { getSvgPointerPoint, indexFromSvgX, isInsidePlotArea, isNearCurveY, useContainerWidth } from '../lib/svgCoords'

type RatiosPayload = Awaited<ReturnType<typeof terminalApi.getHistoricalRatios>>
type RatioMeta = RatiosPayload['catalog'][number]

interface RatiosAnalysisWorkspaceProps {
  symbol: string
  isActive?: boolean
  onOpenCharts?: (sym: string) => void
  onOpenFinancials?: (sym: string) => void
  onAskAiAnalyst?: (sym: string, prompt: string) => void
}

const YEAR_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const

const SLOT_COLORS = ['#fbbf24', '#2ee8a5', '#a78bfa'] as const

const TRIAD_PRESETS: Array<{ label: string; slots: [string, string, string] }> = [
  { label: 'Valuation Triad', slots: ['pe_ratio', 'ev_to_ebitda', 'fcf_yield_pct'] },
  { label: 'Profitability Triad', slots: ['gross_margin_pct', 'operating_margin_pct', 'roe_pct'] },
  { label: 'Liquidity Triad', slots: ['current_ratio', 'quick_ratio', 'ocf_ratio'] },
  { label: 'Solvency Triad', slots: ['debt_to_equity', 'net_debt_to_ebitda', 'interest_coverage'] },
  { label: 'Efficiency Triad', slots: ['asset_turnover', 'dso_days', 'capex_to_rev_pct'] }
]

function fmtMetric(val: number | null | undefined, unit: string): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  if (unit === '%') return `${val.toFixed(1)}%`
  if (unit === 'x') return `${val.toFixed(2)}x`
  if (unit === 'd') return `${val.toFixed(0)}d`
  return val.toFixed(2)
}

function computeStats(prices: number[], vals: Array<number | null>): {
  latest: number | null
  avg: number | null
  min: number | null
  max: number | null
  corr: number | null
  count: number
} {
  const valid: Array<{ p: number; v: number }> = []
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i]
    const p = prices[i]
    if (v !== null && v !== undefined && Number.isFinite(v) && Number.isFinite(p)) {
      valid.push({ p, v })
    }
  }
  if (!valid.length) return { latest: null, avg: null, min: null, max: null, corr: null, count: 0 }
  const vs = valid.map((x) => x.v)
  const ps = valid.map((x) => x.p)
  const avg = vs.reduce((a, b) => a + b, 0) / vs.length
  const min = Math.min(...vs)
  const max = Math.max(...vs)
  const latest = vs[vs.length - 1]

  let corr: number | null = null
  if (valid.length >= 6) {
    const meanP = ps.reduce((a, b) => a + b, 0) / ps.length
    let num = 0
    let dp2 = 0
    let dv2 = 0
    for (let i = 0; i < valid.length; i++) {
      const dp = ps[i] - meanP
      const dv = vs[i] - avg
      num += dp * dv
      dp2 += dp * dp
      dv2 += dv * dv
    }
    if (dp2 > 1e-9 && dv2 > 1e-9) {
      corr = Math.round((num / Math.sqrt(dp2 * dv2)) * 100) / 100
    }
  }
  return { latest, avg, min, max, corr, count: valid.length }
}

interface DualAxisChartProps {
  symbol: string
  dates: string[]
  prices: number[]
  values: Array<number | null>
  metric: RatioMeta
  metricColor: string
  normalized: boolean
}

const DualAxisPriceRatioSvg: React.FC<DualAxisChartProps> = ({
  symbol,
  dates,
  prices,
  values,
  metric,
  metricColor,
  normalized
}) => {
  const [wrapRef, w] = useContainerWidth(440, 260)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)
  const h = 215
  const padL = 46
  const padR = 48
  const padT = 14
  const padB = 22
  const innerW = w - padL - padR
  const innerH = h - padT - padB

  const validMetricVals = values.filter((v): v is number => v !== null && Number.isFinite(v))

  if (dates.length < 2 || validMetricVals.length < 2) {
    return (
      <div
        className="mono muted"
        style={{
          height: 215,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: 16,
          background: '#050609',
          border: '1px solid var(--border-subtle)',
          fontSize: 10.5
        }}
      >
        Insufficient historical SEC data for {metric.label} on {symbol} in this window. Select another metric or longer range.
      </div>
    )
  }

  // Normalized (% change from first non-zero valid point) vs Dual-Axis Raw Values
  const firstPx = prices.find((p) => Number.isFinite(p) && Math.abs(p) > 1e-6) ?? 1
  const firstMetricIdx = values.findIndex((v) => v !== null && Number.isFinite(v) && Math.abs(v) > 1e-6)
  const canIndexMetric = !normalized || firstMetricIdx >= 0
  const firstMetric = firstMetricIdx >= 0 ? (values[firstMetricIdx] as number) : 1

  const pxSeries = normalized ? prices.map((p) => ((p - firstPx) / Math.max(Math.abs(firstPx), 1e-6)) * 100) : prices
  const mSeries =
    normalized && canIndexMetric
      ? values.map((v) =>
          v !== null && Number.isFinite(v)
            ? ((v - firstMetric) / Math.abs(firstMetric)) * 100
            : null
        )
      : values

  const mValidPlot = mSeries.filter((v): v is number => v !== null && Number.isFinite(v))

  if (mValidPlot.length < 2 || (normalized && !canIndexMetric)) {
    return (
      <div
        className="mono muted"
        style={{
          height: 215,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: 16,
          background: '#050609',
          border: '1px solid var(--border-subtle)',
          fontSize: 10.5
        }}
      >
        {normalized && !canIndexMetric
          ? `Cannot index ${metric.label} (% Δ) because all values in this window are 0. Switch to DUAL-AXIS ($) mode.`
          : `Insufficient historical SEC data for ${metric.label} on ${symbol} in this window. Select another metric or longer range.`}
      </div>
    )
  }

  let pMin = Math.min(...pxSeries)
  let pMax = Math.max(...pxSeries)
  let mMin = Math.min(...mValidPlot)
  let mMax = Math.max(...mValidPlot)

  if (normalized) {
    const sharedMin = Math.min(pMin, mMin)
    const sharedMax = Math.max(pMax, mMax)
    pMin = mMin = sharedMin
    pMax = mMax = sharedMax
  }

  const pSpan = Math.max(pMax - pMin, 1e-4)
  const mSpan = Math.max(mMax - mMin, 1e-4)
  pMin -= pSpan * 0.06
  pMax += pSpan * 0.06
  mMin -= mSpan * 0.06
  mMax += mSpan * 0.06

  const xOf = (i: number): number => padL + (i / Math.max(dates.length - 1, 1)) * innerW
  const yPx = (v: number): number => padT + innerH - ((v - pMin) / (pMax - pMin)) * innerH
  const yMet = (v: number): number => padT + innerH - ((v - mMin) / (mMax - mMin)) * innerH

  const pricePath = pxSeries.map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yPx(v).toFixed(1)}`).join(' ')

  // Build segmented SVG path & glowing gradient area-fill polygons for metric (matches 04_Ratios.jpg OLED design!)
  const metricSegments: string[] = []
  const metricAreaPolys: string[] = []
  let inSeg = false
  let segStartIdx = -1
  let segPts: string[] = []
  const baseLineY = (padT + innerH).toFixed(1)
  const flushSegArea = (endIdx: number): void => {
    if (segPts.length >= 2 && segStartIdx >= 0) {
      metricAreaPolys.push(
        `M${xOf(segStartIdx).toFixed(1)},${baseLineY} L${segPts.join(' L')} L${xOf(endIdx).toFixed(1)},${baseLineY} Z`
      )
    }
    segPts = []
    segStartIdx = -1
  }
  for (let i = 0; i < mSeries.length; i++) {
    const v = mSeries[i]
    if (v === null || !Number.isFinite(v)) {
      if (inSeg) flushSegArea(i - 1)
      inSeg = false
      continue
    }
    const ptStr = `${xOf(i).toFixed(1)},${yMet(v).toFixed(1)}`
    metricSegments.push(`${inSeg ? 'L' : 'M'}${ptStr}`)
    if (!inSeg) segStartIdx = i
    segPts.push(ptStr)
    inSeg = true
  }
  if (inSeg) flushSegArea(mSeries.length - 1)
  const metricPath = metricSegments.join(' ')

  const meanM = mValidPlot.reduce((a, b) => a + b, 0) / mValidPlot.length
  const meanY = yMet(meanM)

  // X-axis tick indices (start, 25%, 50%, 75%, end)
  const tickIdxs = Array.from(
    new Set([0, Math.floor(dates.length * 0.25), Math.floor(dates.length * 0.5), Math.floor(dates.length * 0.75), dates.length - 1])
  )

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>): void => {
    const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
    if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 4)) {
      setHover(null)
      return
    }
    const idx = indexFromSvgX(pt.x, padL, padR, w, dates.length)
    const pY = yPx(pxSeries[idx])
    const mVal = mSeries[idx]
    const mY = mVal !== null && Number.isFinite(mVal) ? yMet(mVal) : null
    if (!isNearCurveY(pt.y, [pY, mY], 28)) {
      setHover(null)
      return
    }
    setHover({ idx, clientX: e.clientX, clientY: e.clientY })
  }

  const hIdx = hover !== null ? Math.max(0, Math.min(dates.length - 1, hover.idx)) : null
  const hDate = hIdx !== null ? dates[hIdx] : null
  const hRawPx = hIdx !== null ? prices[hIdx] : null
  const hRawVal = hIdx !== null ? values[hIdx] : null
  const hPlotPx = hIdx !== null ? pxSeries[hIdx] : null
  const hPlotVal = hIdx !== null ? mSeries[hIdx] : null
  const rawMean = validMetricVals.reduce((a, b) => a + b, 0) / validMetricVals.length
  const pxChgFromStart =
    hRawPx !== null && Math.abs(firstPx) > 1e-6 ? ((hRawPx - firstPx) / Math.abs(firstPx)) * 100 : null

  return (
    <div ref={wrapRef} style={{ position: 'relative', background: '#07090d', border: '1px solid var(--border-subtle)', borderRadius: 8, overflow: 'hidden' }}>
      {/* Live Hover / Legend Bar */}
      <div
        className="mono"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '5px 8px',
          fontSize: 9.5,
          borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
          background: 'rgba(255, 255, 255, 0.02)'
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '62%' }}>
          <span className="cyan">━ {symbol} Px</span> &nbsp;
          <span style={{ color: metricColor }}>━ {metric.label}</span>
        </span>
        {hDate ? (
          <span>
            <span className="muted">{hDate}</span> · <strong className="cyan">${hRawPx?.toFixed(2)}</strong> ·{' '}
            <strong style={{ color: metricColor }}>{fmtMetric(hRawVal, metric.unit)}</strong>
          </span>
        ) : (
          <span className="muted">Hover chart to inspect</span>
        )}
      </div>

      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', cursor: hover ? 'crosshair' : 'default' }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={`ratioGrad-${metric.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={metricColor} stopOpacity="0.34" />
            <stop offset="75%" stopColor={metricColor} stopOpacity="0.06" />
            <stop offset="100%" stopColor={metricColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {/* Subtle OLED Horizontal Gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = padT + innerH * frac
          const pxTick = pMax - (pMax - pMin) * frac
          const metTick = mMax - (mMax - mMin) * frac
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3,3" strokeWidth="1" />
              <text x={padL - 5} y={y + 3} fill="#64748b" fontSize="8.5" textAnchor="end" fontFamily="monospace">
                {normalized ? `${pxTick >= 0 ? '+' : ''}${pxTick.toFixed(0)}%` : `$${pxTick >= 1000 ? `${(pxTick / 1000).toFixed(1)}k` : pxTick.toFixed(0)}`}
              </text>
              <text x={w - padR + 5} y={y + 3} fill="#64748b" fontSize="8.5" textAnchor="start" fontFamily="monospace">
                {normalized ? `${metTick >= 0 ? '+' : ''}${metTick.toFixed(0)}%` : fmtMetric(metTick, metric.unit)}
              </text>
            </g>
          )
        })}

        {/* Dashed Historical Mean Line for Ratio */}
        <line
          x1={padL}
          y1={meanY}
          x2={w - padR}
          y2={meanY}
          stroke={metricColor}
          strokeWidth="1"
          strokeDasharray="3,3"
          opacity="0.35"
        />

        {/* Glowing Gradient Area Fill Under Selected Ratio Curve */}
        {metricAreaPolys.map((polyD, idx) => (
          <path key={idx} d={polyD} fill={`url(#ratioGrad-${metric.id})`} />
        ))}
        <path d={metricPath} fill="none" stroke={metricColor} strokeWidth="2.1" />

        {/* Stock Price Line (Crisp Cyan Overlay) */}
        <path d={pricePath} fill="none" stroke="#38bdf8" strokeWidth="1.7" />

        {/* X-Axis Dates */}
        {tickIdxs.map((idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={h - 6}
            fill="#64748b"
            fontSize="8.5"
            textAnchor="middle"
            fontFamily="monospace"
          >
            {dates[idx]?.slice(0, 7)}
          </text>
        ))}

        {/* Interactive Crosshair & Hover Dots */}
        {hIdx !== null && hPlotPx !== null && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xOf(hIdx)}
              y1={padT}
              x2={xOf(hIdx)}
              y2={padT + innerH}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <circle cx={xOf(hIdx)} cy={yPx(hPlotPx)} r="4.0" fill="#00d2ff" stroke="#fff" strokeWidth="1.1" />
            {hPlotVal !== null && (
              <circle cx={xOf(hIdx)} cy={yMet(hPlotVal)} r="4.2" fill={metricColor} stroke="#fff" strokeWidth="1.1" />
            )}
          </g>
        )}
      </svg>

      {hover && hDate && hRawPx !== null && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`${symbol} · ${hDate}`}
          subtitle={normalized ? 'Indexed % Δ' : 'Dual-Axis'}
          maxWidth={240}
          rows={[
            {
              label: `${symbol} Price`,
              value: `$${hRawPx.toFixed(2)}${pxChgFromStart !== null ? ` (${pxChgFromStart >= 0 ? '+' : ''}${pxChgFromStart.toFixed(1)}%)` : ''}`,
              color: '#00d2ff'
            },
            {
              label: metric.label,
              value: fmtMetric(hRawVal, metric.unit),
              color: metricColor
            },
            {
              label: 'Window Mean',
              value: fmtMetric(rawMean, metric.unit),
              color: '#94a3b8'
            }
          ]}
        />
      )}
    </div>
  )
}

export const RatiosAnalysisWorkspace: React.FC<RatiosAnalysisWorkspaceProps> = ({
  symbol,
  isActive = true,
  onOpenCharts,
  onOpenFinancials,
  onAskAiAnalyst
}) => {
  const initPrefs = getCachedPreferences().ratiosPrefs
  const [years, setYears] = useState<number>(() => initPrefs?.years ?? 5)
  const [slots, setSlots] = useState<[string, string, string]>(() =>
    Array.isArray(initPrefs?.slots) && initPrefs.slots.length === 3
      ? (initPrefs.slots as [string, string, string])
      : ['pe_ratio', 'operating_margin_pct', 'debt_to_equity']
  )
  const [normalized, setNormalized] = useState<boolean>(() => initPrefs?.normalized ?? false)
  const [activeFamily, setActiveFamily] = useState<string>(() => initPrefs?.activeFamily ?? 'ALL')

  const [data, setData] = useState<RatiosPayload | null>(null)
  const [loadedSym, setLoadedSym] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [ratioQuery, setRatioQuery] = useState('')
  const [ratioSearchOpen, setRatioSearchOpen] = useState(false)

  // Hydrate if permanent disk preferences finish loading after initial render
  useEffect(() => {
    return subscribePreferences((prefs) => {
      if (prefs.ratiosPrefs) {
        if (typeof prefs.ratiosPrefs.years === 'number') setYears(prefs.ratiosPrefs.years)
        if (Array.isArray(prefs.ratiosPrefs.slots) && prefs.ratiosPrefs.slots.length === 3) {
          setSlots(prefs.ratiosPrefs.slots as [string, string, string])
        }
        if (typeof prefs.ratiosPrefs.normalized === 'boolean') setNormalized(prefs.ratiosPrefs.normalized)
        if (typeof prefs.ratiosPrefs.activeFamily === 'string') setActiveFamily(prefs.ratiosPrefs.activeFamily)
      }
    })
  }, [])

  const persistRatiosPrefs = (next: {
    years?: number
    slots?: [string, string, string]
    normalized?: boolean
    activeFamily?: string
  }): void => {
    updatePreferences({
      ratiosPrefs: {
        years: next.years ?? years,
        slots: next.slots ?? slots,
        normalized: next.normalized ?? normalized,
        activeFamily: next.activeFamily ?? activeFamily
      }
    })
  }

  useEffect(() => {
    if (!isActive) return
    if (loadedSym === symbol && data && retryKey === 0) return
    let cancelled = false
    const force = retryKey > 0
    setLoading(true)
    setError('')
    terminalApi
      .getHistoricalRatios(symbol, force)
      .then((res) => {
        if (!cancelled) {
          setData(res)
          setLoadedSym(symbol)
          setError('')
          if (force) setRetryKey(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : `Failed to compute financial ratios for ${symbol}`)
          if (force) setRetryKey(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, retryKey])

  // Slice weekly timeline cleanly to the chosen 1Y..10Y horizon in 0ms!
  const windowSlice = useMemo(() => {
    if (!data || !data.dates.length) return { dates: [] as string[], prices: [] as number[], startIdx: 0 }
    const lastIso = data.dates[data.dates.length - 1]
    const lastDate = new Date(`${lastIso}T00:00:00Z`)
    const cutoff = new Date(lastDate)
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years)
    const cutoffIso = cutoff.toISOString().slice(0, 10)
    const idx = data.dates.findIndex((d) => d >= cutoffIso)
    const startIdx = idx >= 0 ? idx : 0
    return {
      dates: data.dates.slice(startIdx),
      prices: data.prices.slice(startIdx),
      startIdx
    }
  }, [data, years])

  const catalogById = useMemo(() => {
    const m = new Map<string, RatioMeta>()
    for (const item of data?.catalog || []) m.set(item.id, item)
    return m
  }, [data])

  const updateSlot = (slotIdx: 0 | 1 | 2, ratioId: string): void => {
    const next: [string, string, string] = [...slots] as [string, string, string]
    next[slotIdx] = ratioId
    setSlots(next)
    persistRatiosPrefs({ slots: next })
  }

  const matchesRatioQuery = (r: RatioMeta, rawQuery: string): boolean => {
    const q = rawQuery.trim().toLowerCase()
    if (!q) return true
    const compact = q.replace(/[^a-z0-9]/g, '')
    const hay = `${r.label} ${r.id} ${r.formula} ${r.family}`.toLowerCase()
    const hayCompact = hay.replace(/[^a-z0-9]/g, '')
    return hay.includes(q) || (compact.length >= 2 && hayCompact.includes(compact))
  }

  const ratioSearchMatches = useMemo(() => {
    if (!data || !ratioQuery.trim()) return []
    const q = ratioQuery.trim().toLowerCase()
    const hits = data.catalog.filter((r) => matchesRatioQuery(r, q))
    // Rank label prefix/exact matches ahead of formula-only matches
    return hits.sort((a, b) => {
      const aL = a.label.toLowerCase()
      const bL = b.label.toLowerCase()
      const aScore = aL.startsWith(q) ? 0 : aL.includes(q) ? 1 : 2
      const bScore = bL.startsWith(q) ? 0 : bL.includes(q) ? 1 : 2
      return aScore - bScore
    })
  }, [data, ratioQuery])

  const familyCatalogRows = useMemo(() => {
    if (!data) return []
    const q = ratioQuery.trim()
    if (q) {
      return ratioSearchMatches
    }
    return data.catalog.filter((r) => activeFamily === 'ALL' || r.family === activeFamily)
  }, [data, activeFamily, ratioQuery, ratioSearchMatches])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8 }}>
      {/* Top Control Bar: 1Y–10Y Range Selector (1-Year Increments) + Scale Mode + Triads */}
      <div
        className="section-card"
        style={{
          padding: '6px 8px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className="mono orange" style={{ fontWeight: 800, fontSize: 11.5 }}>
            RATIOS VS PRICE // {symbol}
          </span>

          <span className="mono muted" style={{ fontSize: 10 }}>
            RANGE:
          </span>
          <div style={{ display: 'flex', gap: 2 }}>
            {YEAR_OPTIONS.map((yr) => (
              <button
                key={yr}
                className={`terminal-btn ${years === yr ? 'active' : ''}`}
                style={{ padding: '1px 6px', fontSize: 10 }}
                onClick={() => {
                  setYears(yr)
                  persistRatiosPrefs({ years: yr })
                }}
              >
                {yr}Y
              </button>
            ))}
          </div>

          <span style={{ width: 4 }} />
          <button
            className={`terminal-btn ${!normalized ? 'cyan-active' : ''}`}
            style={{ fontSize: 10 }}
            onClick={() => {
              setNormalized(false)
              persistRatiosPrefs({ normalized: false })
            }}
          >
            DUAL-AXIS ($)
          </button>
          <button
            className={`terminal-btn ${normalized ? 'cyan-active' : ''}`}
            style={{ fontSize: 10 }}
            onClick={() => {
              setNormalized(true)
              persistRatiosPrefs({ normalized: true })
            }}
          >
            INDEXED % Δ
          </button>

          {/* Instant Find / Search Ratios Bar with 1-Click Chart 1 / 2 / 3 Assign */}
          <div style={{ position: 'relative', marginLeft: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
              <input
                className="input-dark"
                style={{ width: 230, fontSize: 10.5, paddingRight: ratioQuery ? 22 : 7 }}
                placeholder="Find ratio (P/E, ROIC, Debt, Margin)..."
                value={ratioQuery}
                onFocus={() => setRatioSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setRatioSearchOpen(false), 180)}
                onChange={(e) => {
                  setRatioQuery(e.target.value)
                  setRatioSearchOpen(true)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && ratioSearchMatches.length > 0) {
                    e.preventDefault()
                    updateSlot(0, ratioSearchMatches[0].id)
                    setRatioSearchOpen(false)
                  } else if (e.key === 'Escape') {
                    setRatioQuery('')
                    setRatioSearchOpen(false)
                  }
                }}
              />
              {ratioQuery && (
                <button
                  type="button"
                  title="Clear ratio search"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    setRatioQuery('')
                    setRatioSearchOpen(false)
                  }}
                  style={{
                    position: 'absolute',
                    right: 4,
                    background: 'transparent',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    fontSize: 11,
                    padding: '0 3px'
                  }}
                >
                  ✕
                </button>
              )}
            </div>

            {ratioSearchOpen && ratioQuery.trim().length > 0 && data && (
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  top: 26,
                  left: 0,
                  width: 390,
                  maxHeight: 300,
                  overflowY: 'auto',
                  background: '#0c0f16',
                  border: '1px solid rgba(46, 232, 165, 0.45)',
                  borderRadius: 9,
                  boxShadow: '0 16px 40px rgba(0,0,0,0.9)',
                  zIndex: 60
                }}
              >
                {ratioSearchMatches.length === 0 ? (
                  <div className="muted" style={{ padding: '10px 12px', fontSize: 10.5 }}>
                    No ratios match &ldquo;{ratioQuery}&rdquo;. Try P/E, EV/EBITDA, ROIC, ROE, Current, Debt, FCF, or Margin.
                  </div>
                ) : (
                  <>
                    <div
                      className="muted"
                      style={{
                        padding: '4px 8px',
                        fontSize: 9,
                        borderBottom: '1px solid #1b2232',
                        background: '#07090f',
                        display: 'flex',
                        justifyContent: 'space-between'
                      }}
                    >
                      <span>{ratioSearchMatches.length} MATCHING RATIOS</span>
                      <span>ENTER → CHART 1 · CLICK C1/C2/C3</span>
                    </div>
                    {ratioSearchMatches.slice(0, 10).map((r) => {
                      const sliced = (data.series[r.id] || []).slice(windowSlice.startIdx)
                      const st = computeStats(windowSlice.prices, sliced)
                      return (
                        <div
                          key={r.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 8px',
                            borderBottom: '1px solid #141926',
                            fontSize: 10.5
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <strong style={{ color: '#fff' }}>{r.label}</strong>
                              <span className="badge badge-cyan" style={{ fontSize: 8 }}>
                                {r.family}
                              </span>
                            </div>
                            <div className="muted" style={{ fontSize: 9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              Latest: <span className="orange">{fmtMetric(st.latest, r.unit)}</span> · {r.formula}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                            {([0, 1, 2] as const).map((sIdx) => (
                              <button
                                key={sIdx}
                                type="button"
                                className={`terminal-btn ${slots[sIdx] === r.id ? 'active' : ''}`}
                                style={{
                                  padding: '1px 5px',
                                  fontSize: 9.5,
                                  borderColor: slots[sIdx] === r.id ? SLOT_COLORS[sIdx] : undefined
                                }}
                                onMouseDown={(e) => {
                                  e.preventDefault()
                                  updateSlot(sIdx, r.id)
                                  setRatioSearchOpen(false)
                                }}
                              >
                                C{sIdx + 1}
                              </button>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          {TRIAD_PRESETS.map((pr) => (
            <button
              key={pr.label}
              className="terminal-btn"
              style={{ fontSize: 9.5, padding: '1px 6px' }}
              onClick={() => {
                setSlots(pr.slots)
                persistRatiosPrefs({ slots: pr.slots })
              }}
            >
              {pr.label}
            </button>
          ))}
          {onOpenFinancials && (
            <button className="terminal-btn" style={{ fontSize: 10 }} onClick={() => onOpenFinancials(symbol)}>
              SEC 3-Stmt →
            </button>
          )}
          {onOpenCharts && (
            <button className="terminal-btn" style={{ fontSize: 10 }} onClick={() => onOpenCharts(symbol)}>
              Chart →
            </button>
          )}
          {onAskAiAnalyst && (
            <button
              className="ai-glow-btn"
              style={{ fontSize: 10.5 }}
              onClick={() =>
                onAskAiAnalyst(
                  symbol,
                  `Analyze ${symbol}'s ${years}-year trajectory across Liquidity, Solvency/Leverage, Efficiency, Profitability, and Valuation ratios relative to stock price—highlighting multiple expansion vs fundamental margin/ROIC drivers.`
                )
              }
            >
              ✦ AI Ratio Audit
            </button>
          )}
        </div>
      </div>

      {loading && (!data || loadedSym !== symbol) && (
        <div className="section-card mono muted" style={{ padding: 32, textAlign: 'center' }}>
          Computing 10-Year Split-Adjusted 5-Family Financial Ratios vs Stock Price for {symbol}...
        </div>
      )}

      {!loading && error && (
        <WorkspaceErrorBanner
          title={`Financial Ratios Load Error (${symbol})`}
          message={error}
          onRetry={() => setRetryKey((k) => k + 1)}
        />
      )}

      {/* 3 SIDE-BY-SIDE STOCK PRICE VS RATIO COMPARISON CHARTS */}
      {data && loadedSym === symbol && data.catalog.length > 0 && (
        <>
          {data.catalog.every((m) => (data.series[m.id] || []).every((v) => v === null)) && (
            <div
              className="section-card mono"
              style={{
                padding: '10px 12px',
                borderColor: 'rgba(255, 176, 0, 0.5)',
                background: 'rgba(255, 176, 0, 0.06)',
                fontSize: 11
              }}
            >
              <strong className="amber">No SEC 10-K / 10-Q Corporate Filings Found for {symbol}.</strong>{' '}
              <span className="muted">
                ETFs, indices, FX, and futures (e.g. SPY, QQQ) do not file corporate balance sheets or income statements.
                Switch the top ticker to an individual public company (e.g.{' '}
                <strong className="cyan">NVDA, AAPL, MSFT, AMZN, META, GOOGL, JPM, COST</strong>).
              </span>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {([0, 1, 2] as const).map((slotIdx) => {
              const selectedId = slots[slotIdx]
              const metric = catalogById.get(selectedId) || data.catalog[0]
              const fullSeries = data.series[metric.id] || []
              const slicedVals = fullSeries.slice(windowSlice.startIdx)
              const st = computeStats(windowSlice.prices, slicedVals)
              const missingWks = Math.max(0, windowSlice.dates.length - st.count)
              const color = SLOT_COLORS[slotIdx]

              return (
                <div key={slotIdx} className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {/* Card Header: Slot Label + 5-Family Grouped Metric Dropdown */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span className="mono" style={{ fontWeight: 800, fontSize: 10, color }}>
                      CHART {slotIdx + 1}
                    </span>
                    <select
                      className="select-dark"
                      style={{ flex: 1, fontSize: 10.5, fontWeight: 700, color: '#fff' }}
                      value={metric.id}
                      onChange={(e) => updateSlot(slotIdx, e.target.value)}
                    >
                      {data.families.map((fam) => (
                        <optgroup key={fam.id} label={fam.label.toUpperCase()}>
                          {data.catalog
                            .filter((r) => r.family === fam.id)
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.label} ({r.unit})
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  {/* Mini KPI Row for This Chart Over Selected 1Y–10Y Window */}
                  <div
                    className="mono"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(4, 1fr)',
                      gap: 6,
                      background: 'rgba(255, 255, 255, 0.02)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 7,
                      padding: '6px 9px',
                      fontSize: 11
                    }}
                  >
                    <div>
                      <div className="muted" style={{ fontSize: 8.5, marginBottom: 2 }}>LATEST</div>
                      <div style={{ fontWeight: 700, color }}>{fmtMetric(st.latest, metric.unit)}</div>
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: 8.5, marginBottom: 2 }}>{years}Y AVG</div>
                      <div style={{ fontWeight: 600, color: '#f1f5f9' }}>{fmtMetric(st.avg, metric.unit)}</div>
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: 8.5, marginBottom: 2 }}>{years}Y RANGE</div>
                      <div style={{ color: '#cbd5e1', fontSize: 10 }}>
                        {fmtMetric(st.min, metric.unit)}–{fmtMetric(st.max, metric.unit)}
                      </div>
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: 8.5, marginBottom: 2 }}>PX CORR</div>
                      <div className={st.corr !== null ? (st.corr >= 0.4 ? 'pos' : st.corr <= -0.4 ? 'neg' : '') : 'muted'} style={{ fontWeight: 700 }}>
                        {st.corr !== null ? `${st.corr > 0 ? '+' : ''}${st.corr.toFixed(2)}` : '—'}
                      </div>
                    </div>
                  </div>

                  {/* Interactive Dual-Axis Stock Price vs Selected Ratio SVG */}
                  <DualAxisPriceRatioSvg
                    symbol={symbol}
                    dates={windowSlice.dates}
                    prices={windowSlice.prices}
                    values={slicedVals}
                    metric={metric}
                    metricColor={color}
                    normalized={normalized}
                  />

                  <div className="mono muted" style={{ fontSize: 9.5, display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <span>Formula: {metric.formula}</span>
                    <span>
                      {missingWks > 0 && st.count >= 2 && (
                        <span className="amber" title="Periods with negative/zero denominator (e.g. Net Loss for P/E) or unfiled SEC history">
                          {missingWks}w N/A ·{' '}
                        </span>
                      )}
                      {years}Y ({windowSlice.dates.length} wks)
                    </span>
                  </div>
                </div>
              )
            })}
          </div>

          {/* 5-FAMILY INSTITUTIONAL RATIOS EXPLORER TABLE (1-CLICK ASSIGN TO CHART 1 / 2 / 3) */}
          <div className="section-card">
            <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span>
                5-FAMILY FINANCIAL RATIOS EXPLORER — {symbol} ({years}Y WINDOW · {data.source})
                {ratioQuery.trim() ? ` · FILTERED: "${ratioQuery.trim()}" (${familyCatalogRows.length})` : ''}
              </span>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                {ratioQuery.trim() && (
                  <button
                    type="button"
                    className="terminal-btn cyan-active"
                    style={{ fontSize: 9.5 }}
                    onClick={() => setRatioQuery('')}
                  >
                    ✕ Clear Find
                  </button>
                )}
                <button
                  className={`terminal-btn ${activeFamily === 'ALL' ? 'active' : ''}`}
                  style={{ fontSize: 10 }}
                  onClick={() => {
                    setActiveFamily('ALL')
                    persistRatiosPrefs({ activeFamily: 'ALL' })
                  }}
                >
                  ALL 5 FAMILIES ({data.catalog.length})
                </button>
                {data.families.map((fam) => (
                  <button
                    key={fam.id}
                    className={`terminal-btn ${activeFamily === fam.id ? 'active' : ''}`}
                    style={{ fontSize: 10 }}
                    onClick={() => {
                      setActiveFamily(fam.id)
                      persistRatiosPrefs({ activeFamily: fam.id })
                    }}
                  >
                    {fam.short}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Family</th>
                    <th>Ratio Metric</th>
                    <th>Formula</th>
                    <th className="num">Latest</th>
                    <th className="num">{years}Y Avg</th>
                    <th className="num">{years}Y Min / Max</th>
                    <th className="num">Px Corr (r)</th>
                    <th>{years}Y Trend</th>
                    <th style={{ textAlign: 'right' }}>Plot vs Price</th>
                  </tr>
                </thead>
                <tbody>
                  {familyCatalogRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="mono muted" style={{ textAlign: 'center', padding: 18 }}>
                        No ratios match &ldquo;{ratioQuery}&rdquo;. Click <strong>✕ Clear Find</strong> to view all{' '}
                        {data.catalog.length} ratios.
                      </td>
                    </tr>
                  ) : (
                    familyCatalogRows.map((r) => {
                    const sliced = (data.series[r.id] || []).slice(windowSlice.startIdx)
                    const st = computeStats(windowSlice.prices, sliced)
                    const sparkPairs = sliced
                      .map((v, i) => ({ v, d: windowSlice.dates[i] }))
                      .filter((x): x is { v: number; d: string } => x.v !== null && Number.isFinite(x.v))
                    const activeSlotIdx = slots.indexOf(r.id)
                    return (
                      <tr
                        key={r.id}
                        style={{
                          background: activeSlotIdx >= 0 ? 'rgba(46, 232, 165, 0.06)' : undefined
                        }}
                      >
                        <td>
                          <span
                            className={`badge ${
                              r.family === 'LIQUIDITY'
                                ? 'badge-cyan'
                                : r.family === 'SOLVENCY'
                                  ? 'badge-red'
                                  : r.family === 'PROFITABILITY'
                                    ? 'badge-green'
                                    : r.family === 'VALUATION'
                                      ? 'badge-purple'
                                      : 'badge-amber'
                            }`}
                            style={{ fontSize: 9 }}
                          >
                            {r.family}
                          </span>
                        </td>
                        <td style={{ fontWeight: 600, color: activeSlotIdx >= 0 ? SLOT_COLORS[activeSlotIdx] : '#f1f5f9' }}>
                          {r.label}
                        </td>
                        <td className="mono muted" style={{ fontSize: 10 }}>
                          {r.formula}
                        </td>
                        <td className="num" style={{ fontWeight: 700, color: '#f8fafc' }}>
                          {fmtMetric(st.latest, r.unit)}
                        </td>
                        <td className="num">{fmtMetric(st.avg, r.unit)}</td>
                        <td className="num muted">
                          {fmtMetric(st.min, r.unit)} / {fmtMetric(st.max, r.unit)}
                        </td>
                        <td className={`num ${st.corr !== null ? (st.corr >= 0.4 ? 'pos' : st.corr <= -0.4 ? 'neg' : 'muted') : 'muted'}`}>
                          {st.corr !== null ? `${st.corr > 0 ? '+' : ''}${st.corr.toFixed(2)}` : '—'}
                        </td>
                        <td style={{ width: 82 }}>
                          <SparklineSvg
                            values={sparkPairs.map((x) => x.v)}
                            labels={sparkPairs.map((x) => x.d)}
                            title={`${symbol} ${r.label}`}
                            unit={r.unit === '%' ? '%' : r.unit === 'x' ? 'x' : r.unit === 'd' ? 'd' : ''}
                            decimals={r.unit === 'd' ? 0 : 2}
                            color={activeSlotIdx >= 0 ? SLOT_COLORS[activeSlotIdx] : '#2ee8a5'}
                            width={78}
                            height={18}
                          />
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {([0, 1, 2] as const).map((sIdx) => (
                            <button
                              key={sIdx}
                              className={`terminal-btn ${slots[sIdx] === r.id ? 'active' : ''}`}
                              style={{
                                padding: '1px 5px',
                                fontSize: 9.5,
                                marginLeft: 3,
                                borderColor: slots[sIdx] === r.id ? SLOT_COLORS[sIdx] : undefined
                              }}
                              onClick={() => updateSlot(sIdx, r.id)}
                            >
                              C{sIdx + 1}
                            </button>
                          ))}
                        </td>
                      </tr>
                    )
                  }))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
