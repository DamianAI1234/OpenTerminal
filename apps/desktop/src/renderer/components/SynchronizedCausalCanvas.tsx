import React, { useEffect, useRef, useState } from 'react'
import {
  createChart,
  ColorType,
  CrosshairMode,
  IChartApi,
  ISeriesApi,
  SeriesMarker,
  Time,
  UTCTimestamp
} from 'lightweight-charts'
import type { ChartEventPin, OhlcvBar, OverlayTrack } from '../lib/api'
import { lookupAsofByTime } from '../lib/svgCoords'

interface TradeMarker {
  time: number
  type: 'BUY' | 'SELL'
  price: number
  label: string
}

interface SynchronizedCausalCanvasProps {
  symbol: string
  bars: OhlcvBar[]
  tracks?: OverlayTrack[]
  events?: ChartEventPin[]
  tradeMarkers?: TradeMarker[]
  showSma50?: boolean
  showSma200?: boolean
  focusTimestamp?: number | null
  onSelectExplainRange?: (startDate: string, endDate: string) => void
  onCrosshairTimeChange?: (unixTime: number | null) => void
  height?: number
}

function computeSma(bars: OhlcvBar[], period: number): Array<{ time: UTCTimestamp; value: number }> {
  const out: Array<{ time: UTCTimestamp; value: number }> = []
  let sum = 0
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close
    if (i >= period) sum -= bars[i - period].close
    if (i >= period - 1) {
      out.push({ time: bars[i].time as UTCTimestamp, value: Number((sum / period).toFixed(4)) })
    }
  }
  return out
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim()
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16)
    const g = parseInt(clean.slice(2, 4), 16)
    const b = parseInt(clean.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`
    }
  }
  return `rgba(46, 232, 165, ${alpha})`
}

function unixToIsoDate(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10)
}

function fmtVol(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '—'
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`
  return String(Math.round(v))
}

interface HoverSnapshot {
  date: string
  open: number
  high: number
  low: number
  close: number
  chgPct: number
  volume: number
  trackValuesById: Record<string, number>
  trackValuesByLabel: Record<string, number>
  eventLabels: string[]
  tradeLabel: string | null
}

export const SynchronizedCausalCanvas: React.FC<SynchronizedCausalCanvasProps> = ({
  symbol,
  bars,
  tracks = [],
  events = [],
  tradeMarkers = [],
  showSma50 = true,
  showSma200 = false,
  focusTimestamp = null,
  onSelectExplainRange,
  onCrosshairTimeChange,
  height = 360
}) => {
  const mainContainerRef = useRef<HTMLDivElement | null>(null)
  const trackRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const chartsRef = useRef<IChartApi[]>([])
  const [rangePickMode, setRangePickMode] = useState(false)
  const [rangeStartUnix, setRangeStartUnix] = useState<number | null>(null)
  const [hoverInfo, setHoverInfo] = useState<HoverSnapshot | null>(null)

  const rangeModeRef = useRef(rangePickMode)
  const rangeStartRef = useRef(rangeStartUnix)
  const onCrosshairRef = useRef(onCrosshairTimeChange)
  const onSelectRangeRef = useRef(onSelectExplainRange)
  rangeModeRef.current = rangePickMode
  rangeStartRef.current = rangeStartUnix
  onCrosshairRef.current = onCrosshairTimeChange
  onSelectRangeRef.current = onSelectExplainRange

  useEffect(() => {
    setHoverInfo(null)
    setRangePickMode(false)
    setRangeStartUnix(null)
  }, [symbol, bars])

  useEffect(() => {
    if (!mainContainerRef.current || bars.length === 0) return

    const createdCharts: IChartApi[] = []
    let isSyncingRange = false
    let isSyncingCrosshair = false

    const baseChartOptions = {
      layout: {
        background: { type: ColorType.Solid, color: '#07090e' },
        textColor: '#94a3b8',
        fontFamily: "'SF Mono', 'JetBrains Mono', monospace",
        fontSize: 10
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.045)' }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#2ee8a5', width: 1 as const, style: 2 },
        horzLine: { color: 'rgba(148, 163, 184, 0.35)', width: 1 as const, style: 2 }
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        minimumWidth: 68
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: true,
        secondsVisible: false
      }
    }

    const mainChart = createChart(mainContainerRef.current, {
      ...baseChartOptions,
      width: mainContainerRef.current.clientWidth || 720,
      height
    })
    createdCharts.push(mainChart)

    const candleSeries = mainChart.addCandlestickSeries({
      upColor: '#2ee8a5',
      downColor: '#f87171',
      borderUpColor: '#2ee8a5',
      borderDownColor: '#f87171',
      wickUpColor: '#2ee8a5',
      wickDownColor: '#f87171'
    })

    const sortedBars = [...bars].sort((a, b) => a.time - b.time)
    const dedupBars: OhlcvBar[] = []
    for (const b of sortedBars) {
      if (!dedupBars.length || dedupBars[dedupBars.length - 1].time !== b.time) {
        dedupBars.push(b)
      }
    }

    candleSeries.setData(
      dedupBars.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close
      }))
    )

    const volSeries = mainChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: ''
    })
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 }
    })
    volSeries.setData(
      dedupBars.map((b) => ({
        time: b.time as UTCTimestamp,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(0, 230, 118, 0.22)' : 'rgba(255, 59, 92, 0.22)'
      }))
    )

    if (showSma50 && dedupBars.length >= 50) {
      const sma50 = mainChart.addLineSeries({
        color: '#00d2ff',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false
      })
      sma50.setData(computeSma(dedupBars, 50))
    }

    if (showSma200 && dedupBars.length >= 200) {
      const sma200 = mainChart.addLineSeries({
        color: '#c084fc',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false
      })
      sma200.setData(computeSma(dedupBars, 200))
    }

    // Combine Macro/FOMC Event Pins + Backtest Trade Markers
    const combinedMarkers: SeriesMarker<Time>[] = []
    const eventsByIso = new Map<string, string[]>()
    for (const ev of events) {
      const iso = unixToIsoDate(ev.time)
      const list = eventsByIso.get(iso) || []
      list.push(ev.label)
      eventsByIso.set(iso, list)
      if (ev.type.startsWith('FOMC')) {
        combinedMarkers.push({
          time: ev.time as UTCTimestamp,
          position: 'aboveBar',
          color: ev.color,
          shape: 'circle',
          text: ev.label
        })
      }
    }
    const tradesByIso = new Map<string, string>()
    for (const tm of tradeMarkers) {
      tradesByIso.set(unixToIsoDate(tm.time), `${tm.type} @ $${tm.price.toFixed(2)} (${tm.label})`)
      combinedMarkers.push({
        time: tm.time as UTCTimestamp,
        position: tm.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: tm.type === 'BUY' ? '#00e676' : '#ff3b5c',
        shape: tm.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: tm.label
      })
    }
    combinedMarkers.sort((a, b) => Number(a.time) - Number(b.time))
    if (combinedMarkers.length > 0) {
      candleSeries.setMarkers(combinedMarkers.slice(-120))
    }

    // Mount Sub-Track Charts with Glowing OLED Area Gradient Fills (Page 12 Backtest Lab!)
    const subEntries: Array<{
      id: string
      label: string
      chart: IChartApi
      series: ISeriesApi<'Area'>
      sortedPts: Array<{ time: number; value: number }>
    }> = []

    for (const tr of tracks) {
      const el = trackRefs.current[tr.id]
      if (!el || tr.points.length === 0) continue

      const subChart = createChart(el, {
        ...baseChartOptions,
        width: el.clientWidth || 720,
        height: 112
      })
      createdCharts.push(subChart)

      const areaSeries = subChart.addAreaSeries({
        lineColor: tr.color,
        topColor: hexToRgba(tr.color, 0.34),
        bottomColor: hexToRgba(tr.color, 0.01),
        lineWidth: 2,
        priceLineVisible: true,
        lastValueVisible: true
      })

      const sortedPts = [...tr.points].sort((a, b) => a.time - b.time)
      const dedupPts: Array<{ time: number; value: number }> = []
      for (const p of sortedPts) {
        if (!dedupPts.length || dedupPts[dedupPts.length - 1].time !== p.time) {
          dedupPts.push({ time: p.time, value: p.value })
        }
      }
      areaSeries.setData(dedupPts.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })))
      subEntries.push({ id: tr.id, label: tr.label, chart: subChart, series: areaSeries, sortedPts: dedupPts })
    }

    // Synchronize visible time range across all stacked tracks
    for (const srcChart of createdCharts) {
      srcChart.timeScale().subscribeVisibleTimeRangeChange((timeRange) => {
        if (isSyncingRange || !timeRange) return
        isSyncingRange = true
        for (const dstChart of createdCharts) {
          if (dstChart !== srcChart) {
            try {
              dstChart.timeScale().setVisibleRange(timeRange)
            } catch {
              // ignore out-of-bounds during initial load
            }
          }
        }
        isSyncingRange = false
      })
    }

    // Bidirectional ASOF Crosshair Synchronization across Main Candle Chart + All Sub-Tracks
    const broadcastHoverAtTime = (srcChart: IChartApi, t: number | null): void => {
      if (isSyncingCrosshair) return
      isSyncingCrosshair = true
      try {
        onCrosshairRef.current?.(t)

        if (t === null) {
          setHoverInfo(null)
          if (srcChart !== mainChart) mainChart.clearCrosshairPosition()
          for (const sub of subEntries) {
            if (srcChart !== sub.chart) sub.chart.clearCrosshairPosition()
          }
          return
        }

        const bar = lookupAsofByTime(dedupBars, t)
        if (!bar) {
          setHoverInfo(null)
          return
        }

        if (srcChart !== mainChart) {
          try {
            mainChart.setCrosshairPosition(bar.close, bar.time as UTCTimestamp, candleSeries)
          } catch {
            // ignore off-range timestamps
          }
        }

        const tvById: Record<string, number> = {}
        const tvByLabel: Record<string, number> = {}
        for (const sub of subEntries) {
          const hit = lookupAsofByTime(sub.sortedPts, t)
          if (hit) {
            tvById[sub.id] = hit.value
            tvByLabel[sub.label] = hit.value
            if (srcChart !== sub.chart) {
              try {
                sub.chart.setCrosshairPosition(hit.value, hit.time as UTCTimestamp, sub.series)
              } catch {
                // ignore off-range timestamps
              }
            }
          } else if (srcChart !== sub.chart) {
            sub.chart.clearCrosshairPosition()
          }
        }

        const iso = unixToIsoDate(bar.time)
        const chgPct = bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0
        setHoverInfo({
          date: iso,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          chgPct,
          volume: bar.volume,
          trackValuesById: tvById,
          trackValuesByLabel: tvByLabel,
          eventLabels: eventsByIso.get(iso) || [],
          tradeLabel: tradesByIso.get(iso) || null
        })
      } finally {
        isSyncingCrosshair = false
      }
    }

    mainChart.subscribeCrosshairMove((param) => {
      const t = param.point && param.time ? Number(param.time) : null
      broadcastHoverAtTime(mainChart, t)
    })

    for (const sub of subEntries) {
      sub.chart.subscribeCrosshairMove((param) => {
        const t = param.point && param.time ? Number(param.time) : null
        broadcastHoverAtTime(sub.chart, t)
      })
    }

    mainChart.subscribeClick((param) => {
      if (!rangeModeRef.current || !param.time || !onSelectRangeRef.current) return
      const clickedUnix = Number(param.time)
      if (rangeStartRef.current === null) {
        setRangeStartUnix(clickedUnix)
      } else {
        const t1 = Math.min(rangeStartRef.current, clickedUnix)
        const t2 = Math.max(rangeStartRef.current, clickedUnix)
        setRangeStartUnix(null)
        setRangePickMode(false)
        onSelectRangeRef.current(unixToIsoDate(t1), unixToIsoDate(t2))
      }
    })

    const resizeObserver = new ResizeObserver(() => {
      if (mainContainerRef.current) {
        const w = mainContainerRef.current.clientWidth
        if (w > 20) mainChart.applyOptions({ width: w })
      }
      for (const sub of subEntries) {
        const el = trackRefs.current[sub.id]
        if (el && el.clientWidth > 20) sub.chart.applyOptions({ width: el.clientWidth })
      }
    })
    resizeObserver.observe(mainContainerRef.current)

    chartsRef.current = createdCharts
    return () => {
      resizeObserver.disconnect()
      for (const c of createdCharts) {
        c.remove()
      }
      chartsRef.current = []
    }
  }, [bars, tracks, events, tradeMarkers, showSma50, showSma200, height])

  // Zoom to a specific historical trade or catalyst timestamp when requested
  useEffect(() => {
    if (!focusTimestamp || chartsRef.current.length === 0) return
    const padSec = 45 * 86400
    for (const c of chartsRef.current) {
      try {
        c.timeScale().setVisibleRange({
          from: (focusTimestamp - padSec) as UTCTimestamp,
          to: (focusTimestamp + padSec) as UTCTimestamp
        })
      } catch {
        // ignore
      }
    }
  }, [focusTimestamp])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {/* Top Interactive Legend & 'Why Did Price Move?' Selector */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          padding: '4px 6px',
          background: '#0c121d',
          border: '1px solid var(--border-subtle)',
          borderRadius: 3
        }}
      >
        <div className="mono" style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap', fontSize: 10.5 }}>
          <span className="cyan" style={{ fontWeight: 700 }}>
            {symbol}
          </span>
          {hoverInfo ? (
            <>
              <span className="orange" style={{ fontWeight: 700 }}>
                {hoverInfo.date}
              </span>
              <span>
                <span className="muted">O</span> {hoverInfo.open.toFixed(2)}{' '}
                <span className="muted">H</span> {hoverInfo.high.toFixed(2)}{' '}
                <span className="muted">L</span> {hoverInfo.low.toFixed(2)}{' '}
                <span className="muted">C</span>{' '}
                <strong className={hoverInfo.chgPct >= 0 ? 'pos' : 'neg'}>
                  {hoverInfo.close.toFixed(2)} ({hoverInfo.chgPct >= 0 ? '+' : ''}
                  {hoverInfo.chgPct.toFixed(2)}%)
                </strong>{' '}
                <span className="muted">V</span> {fmtVol(hoverInfo.volume)}
              </span>
              {Object.entries(hoverInfo.trackValuesByLabel).map(([k, v]) => (
                <span key={k} className="muted">
                  {k}: <strong style={{ color: '#e2e8f0' }}>{v.toFixed(2)}</strong>
                </span>
              ))}
              {hoverInfo.eventLabels.map((evLbl, i) => (
                <span key={i} className="badge badge-amber">
                  ● {evLbl}
                </span>
              ))}
              {hoverInfo.tradeLabel && <span className="badge badge-cyan">{hoverInfo.tradeLabel}</span>}
            </>
          ) : (
            <span className="muted">Hover any candle or sub-track for synced OHLCV + point-in-time cross-asset values</span>
          )}
        </div>

        {onSelectExplainRange && (
          <button
            className={`terminal-btn ${rangePickMode ? 'active' : ''}`}
            onClick={() => {
              setRangeStartUnix(null)
              setRangePickMode((v) => !v)
            }}
          >
            {rangePickMode
              ? rangeStartUnix
                ? `Click End Candle (Start: ${unixToIsoDate(rangeStartUnix)})`
                : 'Click Start Candle on Chart...'
              : 'Explain Move Window (Click 2 Dates)'}
          </button>
        )}
      </div>

      {/* Main Price Candlestick Canvas */}
      <div
        ref={mainContainerRef}
        style={{
          width: '100%',
          height,
          border: '1px solid var(--border-subtle)',
          borderRadius: 9,
          overflow: 'hidden'
        }}
      />

      {/* Synchronized Multi-Data Sub-Tracks */}
      {tracks.map((tr) => {
        const hovVal = hoverInfo?.trackValuesById[tr.id]
        const latestVal = tr.points.length > 0 ? tr.points[tr.points.length - 1].value : null
        return (
          <div
            key={tr.id}
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 9,
              background: '#07090e',
              overflow: 'hidden'
            }}
          >
            <div
              className="mono"
              style={{
                fontSize: 10,
                padding: '5px 10px',
                background: 'rgba(255, 255, 255, 0.02)',
                borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8
              }}
            >
              <span style={{ color: tr.color, fontWeight: 700 }}>
                ● {tr.label} <span className="muted">[{tr.group} // PIT Release-Aligned]</span>
              </span>
              <span style={{ color: tr.color, fontWeight: hovVal !== undefined ? 800 : 500 }}>
                {hovVal !== undefined
                  ? `${hoverInfo?.date}: ${hovVal.toFixed(2)}`
                  : latestVal !== null
                    ? `Latest: ${latestVal.toFixed(2)}`
                    : '—'}
              </span>
            </div>
            <div
              ref={(el) => {
                trackRefs.current[tr.id] = el
              }}
              style={{ width: '100%', height: 108 }}
            />
          </div>
        )
      })}
    </div>
  )
}
