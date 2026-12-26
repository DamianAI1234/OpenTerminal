import React, { useEffect, useState } from 'react'
import { EventStudyConeSvg, SparklineSvg } from '../components/MiniSvgCharts'
import { SynchronizedCausalCanvas } from '../components/SynchronizedCausalCanvas'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import {
  ChartEventPin,
  ConditionLeafSpec,
  OhlcvBar,
  OverlayTrack,
  RuleGroupSpec,
  terminalApi,
  VisualStrategySpec
} from '../lib/api'

interface BacktestCausalDeskProps {
  mode: 'OVRL' | 'BT' | 'EVNT'
  subModeNonce?: number
  symbol: string
  isActive?: boolean
  onChangeSymbol: (sym: string) => void
  onCrosshairSync?: (unixTs: number | null) => void
}

const TRANSFORMS = [
  { id: 'LEVEL', label: 'Level' },
  { id: 'YOY_PCT', label: 'YoY %' },
  { id: 'ZSCORE', label: '2Y Z-Score' },
  { id: 'SMA', label: 'SMA(N)' },
  { id: 'EMA', label: 'EMA(N)' },
  { id: 'RSI', label: 'RSI(N)' },
  { id: 'DIFF_ND', label: 'N-Bar Δ (Slope)' },
  { id: 'ROC_PCT', label: 'N-Bar % ROC' }
]

const OPERATORS = [
  { id: 'LT', label: '< Less Than' },
  { id: 'GT', label: '> Greater Than' },
  { id: 'LTE', label: '<= At Most' },
  { id: 'GTE', label: '>= At Least' },
  { id: 'CROSSES_ABOVE', label: '↗ Crosses Above' },
  { id: 'CROSSES_BELOW', label: '↘ Crosses Below' }
]

const DEFAULT_LAYERS = [
  'MACRO:CPIAUCSL:YOY_PCT',
  'MACRO:BAMLH0A0HYM2:LEVEL',
  'MACRO:DFII10:LEVEL',
  'VOL:VIX_TERM_RATIO'
]

function makeDefaultCondition(): ConditionLeafSpec {
  return {
    kind: 'CONDITION',
    left_source: 'MACRO:BAMLH0A0HYM2',
    left_transform: 'ZSCORE',
    left_window: 20,
    operator: 'LT',
    compare_to: 'CONSTANT',
    right_constant: 1.0,
    right_source: 'PRICE:TARGET',
    right_transform: 'SMA',
    right_window: 200
  }
}

export const BacktestCausalDesk: React.FC<BacktestCausalDeskProps> = ({
  mode,
  subModeNonce = 0,
  symbol,
  isActive = true,
  onChangeSymbol,
  onCrosshairSync
}) => {
  const [activeTab, setActiveTab] = useState<'OVRL' | 'BT' | 'EVNT'>(mode)
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof terminalApi.getBacktestMetadata>> | null>(null)

  // Multi-Layer Causal Overlay State
  const [selectedLayers, setSelectedLayers] = useState<string[]>(DEFAULT_LAYERS)
  const [startDate, setStartDate] = useState('2020-01-01')
  const [overlayBars, setOverlayBars] = useState<OhlcvBar[]>([])
  const [overlayTracks, setOverlayTracks] = useState<OverlayTrack[]>([])
  const [overlayEvents, setOverlayEvents] = useState<ChartEventPin[]>([])
  const [loadingOverlay, setLoadingOverlay] = useState(false)
  const [overlayError, setOverlayError] = useState('')
  const [overlayRetry, setOverlayRetry] = useState(0)
  const [focusTs, setFocusTs] = useState<number | null>(null)

  // 'Why Did Price Move?' Attribution State
  const [explainStart, setExplainStart] = useState('2022-01-03')
  const [explainEnd, setExplainEnd] = useState('2022-06-17')
  const [attribution, setAttribution] = useState<Awaited<ReturnType<typeof terminalApi.explainPriceMove>> | null>(null)
  const [loadingExplain, setLoadingExplain] = useState(false)
  const [explainError, setExplainError] = useState('')

  // Visual No-Code Strategy State
  const [spec, setSpec] = useState<VisualStrategySpec>({
    name: 'Macro-Credit & Vol Contango Regime Filter',
    target_symbol: symbol,
    benchmark_symbol: 'SPY',
    timeframe: '1d',
    start_date: '2019-01-01',
    initial_capital: 100000,
    entry_rules: {
      kind: 'GROUP',
      logic: 'AND',
      conditions: [
        {
          kind: 'CONDITION',
          left_source: 'MACRO:BAMLH0A0HYM2',
          left_transform: 'ZSCORE',
          left_window: 20,
          operator: 'LT',
          compare_to: 'CONSTANT',
          right_constant: 1.0
        },
        {
          kind: 'CONDITION',
          left_source: 'VOL:VIX_TERM_RATIO',
          left_transform: 'LEVEL',
          left_window: 1,
          operator: 'LT',
          compare_to: 'CONSTANT',
          right_constant: 1.02
        }
      ]
    },
    exit_rules: {
      kind: 'GROUP',
      logic: 'OR',
      conditions: [
        {
          kind: 'CONDITION',
          left_source: 'MACRO:BAMLH0A0HYM2',
          left_transform: 'ZSCORE',
          left_window: 20,
          operator: 'GT',
          compare_to: 'CONSTANT',
          right_constant: 1.35
        },
        {
          kind: 'CONDITION',
          left_source: 'VOL:VIX_TERM_RATIO',
          left_transform: 'LEVEL',
          left_window: 1,
          operator: 'GT',
          compare_to: 'CONSTANT',
          right_constant: 1.06
        }
      ]
    },
    stop_loss_pct: null,
    take_profit_pct: null,
    fees_bps: 5.0,
    slippage_bps: 5.0
  })
  const [btResult, setBtResult] = useState<Awaited<ReturnType<typeof terminalApi.runVisualBacktest>> | null>(null)
  const [runningBt, setRunningBt] = useState(false)
  const [btError, setBtError] = useState<string>('')

  // Event Study State
  const [eventType, setEventType] = useState('FOMC_CUT')
  const [eventStudy, setEventStudy] = useState<Awaited<ReturnType<typeof terminalApi.getEventStudy>> | null>(null)
  const [loadingEvent, setLoadingEvent] = useState(false)
  const [eventError, setEventError] = useState('')
  const [eventRetry, setEventRetry] = useState(0)

  useEffect(() => {
    setActiveTab(mode)
  }, [mode, subModeNonce])

  useEffect(() => {
    setSpec((prev) => ({ ...prev, target_symbol: symbol }))
    setAttribution(null)
    setExplainError('')
    setEventStudy(null)
    setEventError('')
  }, [symbol])

  useEffect(() => {
    if (!isActive || meta) return
    terminalApi.getBacktestMetadata().then(setMeta).catch(() => {})
  }, [isActive, meta])

  // Load Synchronized Causal Overlay whenever symbol, layers, or startDate change (only while active)
  useEffect(() => {
    if (!isActive) return
    let cancelled = false
    setLoadingOverlay(true)
    setOverlayError('')
    setOverlayBars([])
    setOverlayTracks([])
    setOverlayEvents([])
    terminalApi
      .getCausalOverlay({
        base_symbol: symbol,
        timeframe: '1d',
        layer_ids: selectedLayers,
        start_ts: startDate
      })
      .then((res) => {
        if (!cancelled) {
          setOverlayBars(res.bars)
          setOverlayTracks(res.tracks)
          setOverlayEvents(res.events)
          setOverlayError('')
        }
      })
      .catch((err) => {
        if (!cancelled) setOverlayError(err instanceof Error ? err.message : 'Failed to load Causal Overlay dataset')
      })
      .finally(() => {
        if (!cancelled) setLoadingOverlay(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, selectedLayers, startDate, overlayRetry])

  // Run Event Study when EVNT tab is active
  useEffect(() => {
    if (!isActive || activeTab !== 'EVNT') return
    let cancelled = false
    setLoadingEvent(true)
    setEventError('')
    terminalApi
      .getEventStudy(symbol, eventType, 10, 30)
      .then((res) => {
        if (!cancelled) {
          setEventStudy(res)
          setEventError('')
        }
      })
      .catch((err) => {
        if (!cancelled) setEventError(err instanceof Error ? err.message : `Failed to run Event Study for ${symbol}`)
      })
      .finally(() => {
        if (!cancelled) setLoadingEvent(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, activeTab, symbol, eventType, eventRetry])

  const triggerExplainWindow = async (sDate: string, eDate: string, overrideSym?: string): Promise<void> => {
    setExplainStart(sDate)
    setExplainEnd(eDate)
    setLoadingExplain(true)
    setExplainError('')
    try {
      const res = await terminalApi.explainPriceMove({
        symbol: overrideSym || symbol,
        start_ts: sDate,
        end_ts: eDate
      })
      setAttribution(res)
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : 'Failed to compute causal attribution window')
    } finally {
      setLoadingExplain(false)
    }
  }

  const toggleLayer = (id: string): void => {
    setSelectedLayers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const handleRunBacktest = async (): Promise<void> => {
    setRunningBt(true)
    setBtError('')
    const cleanTarget = spec.target_symbol.trim().toUpperCase() || symbol
    if (cleanTarget !== symbol) {
      onChangeSymbol(cleanTarget)
    }
    try {
      const res = await terminalApi.runVisualBacktest({ ...spec, target_symbol: cleanTarget })
      setBtResult(res)
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Backtest failed')
    } finally {
      setRunningBt(false)
    }
  }

  const updateLeafList = (
    side: 'entry_rules' | 'exit_rules',
    updater: (leaves: ConditionLeafSpec[]) => ConditionLeafSpec[]
  ): void => {
    setSpec((prev) => {
      const curLeaves = prev[side].conditions.filter((c): c is ConditionLeafSpec => c.kind === 'CONDITION')
      return {
        ...prev,
        [side]: {
          ...prev[side],
          conditions: updater(curLeaves)
        }
      }
    })
  }

  const renderRuleBuilderSection = (title: string, side: 'entry_rules' | 'exit_rules'): React.ReactNode => {
    const group: RuleGroupSpec = spec[side]
    const leaves = group.conditions.filter((c): c is ConditionLeafSpec => c.kind === 'CONDITION')
    const sources = meta?.builder_sources || []

    return (
      <div className="section-card" style={{ background: '#080c14' }}>
        <div className="section-title">
          <span>{title}</span>
          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
            <span className="muted">Match:</span>
            <button
              className={`terminal-btn ${group.logic === 'AND' ? 'active' : ''}`}
              onClick={() => setSpec({ ...spec, [side]: { ...group, logic: 'AND' } })}
            >
              ALL (AND)
            </button>
            <button
              className={`terminal-btn ${group.logic === 'OR' ? 'active' : ''}`}
              onClick={() => setSpec({ ...spec, [side]: { ...group, logic: 'OR' } })}
            >
              ANY (OR)
            </button>
            <button
              className="terminal-btn cyan-active"
              onClick={() => updateLeafList(side, (list) => [...list, makeDefaultCondition()])}
            >
              + Add Rule
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {leaves.map((leaf, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 5,
                alignItems: 'center',
                padding: 6,
                background: '#0c121e',
                border: '1px solid var(--border-subtle)',
                borderRadius: 3
              }}
            >
              <span className="badge badge-amber">{idx === 0 ? 'IF' : group.logic}</span>

              <select
                className="select-dark"
                value={leaf.left_source}
                onChange={(e) =>
                  updateLeafList(side, (list) =>
                    list.map((item, i) => (i === idx ? { ...item, left_source: e.target.value } : item))
                  )
                }
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{s.group}] {s.label}
                  </option>
                ))}
              </select>

              <select
                className="select-dark"
                value={leaf.left_transform}
                onChange={(e) =>
                  updateLeafList(side, (list) =>
                    list.map((item, i) => (i === idx ? { ...item, left_transform: e.target.value } : item))
                  )
                }
              >
                {TRANSFORMS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>

              {['SMA', 'EMA', 'RSI', 'DIFF_ND', 'ROC_PCT', 'ZSCORE'].includes(leaf.left_transform) && (
                <input
                  className="input-dark"
                  type="number"
                  min={1}
                  style={{ width: 58 }}
                  title="Lookback Window Bars"
                  value={leaf.left_window}
                  onChange={(e) => {
                    const parsed = Number(e.target.value)
                    if (!Number.isFinite(parsed) || parsed < 1) return
                    updateLeafList(side, (list) =>
                      list.map((item, i) => (i === idx ? { ...item, left_window: Math.round(parsed) } : item))
                    )
                  }}
                />
              )}

              <select
                className="select-dark"
                value={leaf.operator}
                onChange={(e) =>
                  updateLeafList(side, (list) =>
                    list.map((item, i) => (i === idx ? { ...item, operator: e.target.value } : item))
                  )
                }
              >
                {OPERATORS.map((op) => (
                  <option key={op.id} value={op.id}>
                    {op.label}
                  </option>
                ))}
              </select>

              <select
                className="select-dark"
                value={leaf.compare_to}
                onChange={(e) =>
                  updateLeafList(side, (list) =>
                    list.map((item, i) =>
                      i === idx
                        ? {
                            ...item,
                            compare_to: e.target.value as 'CONSTANT' | 'SERIES',
                            right_source: item.right_source || 'PRICE:TARGET',
                            right_transform: item.right_transform || 'SMA',
                            right_window: item.right_window || 100
                          }
                        : item
                    )
                  )
                }
              >
                <option value="CONSTANT">Threshold Value</option>
                <option value="SERIES">Another Dataset</option>
              </select>

              {leaf.compare_to === 'CONSTANT' ? (
                <input
                  className="input-dark"
                  type="number"
                  step="0.05"
                  style={{ width: 78 }}
                  value={leaf.right_constant}
                  onChange={(e) =>
                    updateLeafList(side, (list) =>
                      list.map((item, i) => (i === idx ? { ...item, right_constant: Number(e.target.value) } : item))
                    )
                  }
                />
              ) : (
                <>
                  <select
                    className="select-dark"
                    value={leaf.right_source || 'PRICE:TARGET'}
                    onChange={(e) =>
                      updateLeafList(side, (list) =>
                        list.map((item, i) => (i === idx ? { ...item, right_source: e.target.value } : item))
                      )
                    }
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className="select-dark"
                    value={leaf.right_transform || 'SMA'}
                    onChange={(e) =>
                      updateLeafList(side, (list) =>
                        list.map((item, i) => (i === idx ? { ...item, right_transform: e.target.value } : item))
                      )
                    }
                  >
                    {TRANSFORMS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input-dark"
                    type="number"
                    min={1}
                    style={{ width: 58 }}
                    value={leaf.right_window || 100}
                    onChange={(e) => {
                      const parsed = Number(e.target.value)
                      if (!Number.isFinite(parsed) || parsed < 1) return
                      updateLeafList(side, (list) =>
                        list.map((item, i) => (i === idx ? { ...item, right_window: Math.round(parsed) } : item))
                      )
                    }}
                  />
                </>
              )}

              {leaves.length > 1 && (
                <button
                  className="terminal-btn"
                  style={{ color: '#ff3b5c' }}
                  onClick={() => updateLeafList(side, (list) => list.filter((_, i) => i !== idx))}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Top Mode Switcher */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 5 }}>
          <button className={`terminal-btn ${activeTab === 'OVRL' ? 'active' : ''}`} onClick={() => setActiveTab('OVRL')}>
            OVRL // MULTI-DATA CAUSAL OVERLAY & WHY PRICE MOVED
          </button>
          <button className={`terminal-btn ${activeTab === 'BT' ? 'active' : ''}`} onClick={() => setActiveTab('BT')}>
            BT // VISUAL NO-CODE STRATEGY BACKTESTER
          </button>
          <button className={`terminal-btn ${activeTab === 'EVNT' ? 'active' : ''}`} onClick={() => setActiveTab('EVNT')}>
            EVNT // HISTORICAL MACRO & REGIME EVENT STUDIES
          </button>
        </div>

        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span className="mono muted">History Start:</span>
          {['2016-01-01', '2018-01-01', '2020-01-01', '2022-01-01', '2024-01-01'].map((dt) => (
            <button
              key={dt}
              className={`terminal-btn ${startDate === dt ? 'cyan-active' : ''}`}
              onClick={() => {
                setStartDate(dt)
                setSpec((prev) => ({ ...prev, start_date: dt }))
              }}
            >
              {dt.slice(0, 4)}
            </button>
          ))}
        </div>
      </div>

      {/* Shared Multi-Layer Causal Overlay Chart (Visible in both OVRL and BT so Backtest Trades overlay on Macro/Credit/Vol!) */}
      {(activeTab === 'OVRL' || activeTab === 'BT') && (
        <div className="section-card">
          <div className="section-title">
            <span>
              SYNCHRONIZED POINT-IN-TIME CAUSAL OVERLAY — {symbol} + MACRO + CREDIT OAS + REAL RATES + DERIVATIVES
            </span>
            <span className="muted">{loadingOverlay ? 'ALIGNING ASOF RELEASES...' : `${overlayTracks.length} ACTIVE TRACKS`}</span>
          </div>

          {/* Toggle Chips for All 18 Cross-Domain Data Layers */}
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
            {(meta?.overlay_layers || []).map((layer) => {
              const on = selectedLayers.includes(layer.id)
              return (
                <button
                  key={layer.id}
                  className="terminal-btn"
                  style={{
                    borderColor: on ? layer.color : undefined,
                    color: on ? layer.color : undefined,
                    background: on ? 'rgba(255,255,255,0.06)' : undefined,
                    fontSize: 10,
                    padding: '2px 6px'
                  }}
                  onClick={() => toggleLayer(layer.id)}
                >
                  {on ? '● ' : '+ '}
                  {layer.label}
                </button>
              )
            })}
          </div>

          {overlayError && overlayBars.length === 0 ? (
            <WorkspaceErrorBanner
              title={`Causal Overlay Load Error (${symbol})`}
              message={overlayError}
              onRetry={() => setOverlayRetry((r) => r + 1)}
            />
          ) : (
            <SynchronizedCausalCanvas
              symbol={symbol}
              bars={overlayBars}
              tracks={overlayTracks}
              events={overlayEvents}
              tradeMarkers={btResult && btResult.target_symbol === symbol ? btResult.chart_markers : []}
              focusTimestamp={focusTs}
              onSelectExplainRange={triggerExplainWindow}
              onCrosshairTimeChange={onCrosshairSync}
              height={295}
            />
          )}
        </div>
      )}

      {/* TAB 1: 'WHY DID PRICE MOVE?' MULTI-FACTOR CAUSAL ATTRIBUTION */}
      {activeTab === 'OVRL' && (
        <div className="section-card">
          <div className="section-title">
            <span>"WHY DID PRICE MOVE?" MULTI-FACTOR CAUSAL WINDOW ATTRIBUTION</span>
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <input
                type="date"
                className="input-dark"
                value={explainStart}
                onChange={(e) => setExplainStart(e.target.value)}
              />
              <span className="muted">→</span>
              <input
                type="date"
                className="input-dark"
                value={explainEnd}
                onChange={(e) => setExplainEnd(e.target.value)}
              />
              <button
                className="go-btn"
                style={{ height: 26, padding: '0 10px' }}
                onClick={() => triggerExplainWindow(explainStart, explainEnd)}
              >
                {loadingExplain ? 'ANALYZING...' : 'EXPLAIN WINDOW'}
              </button>
            </div>
          </div>

          {explainError && (
            <WorkspaceErrorBanner
              title={`Causal Window Error (${symbol})`}
              message={explainError}
              onRetry={() => triggerExplainWindow(explainStart, explainEnd)}
            />
          )}

          {!attribution ? (
            <div className="mono muted" style={{ padding: 10 }}>
              Click <strong>"Explain Move Window (Click 2 Dates)"</strong> on the chart above—or choose dates and click{' '}
              <strong>EXPLAIN WINDOW</strong>—to decompose how Credit OAS, Real Yields, Fed Liquidity, VIX Term Structure,
              and FOMC/CPI releases drove {symbol}.
            </div>
          ) : attribution.error ? (
            <div className="mono neg" style={{ padding: 10 }}>
              {attribution.error}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                className="mono"
                style={{
                  padding: 8,
                  background: '#0d1524',
                  borderLeft: `3px solid ${attribution.return_pct >= 0 ? '#00e676' : '#ff3b5c'}`,
                  fontSize: 12
                }}
              >
                <strong>
                  {attribution.symbol} ({attribution.start_date} → {attribution.end_date}):{' '}
                  <span className={attribution.return_pct >= 0 ? 'pos' : 'neg'}>
                    {attribution.return_pct >= 0 ? '+' : ''}
                    {attribution.return_pct}%
                  </span>
                </strong>{' '}
                (Intra-window Max DD: <span className="neg">{attribution.max_drawdown_in_window_pct}%</span>) —{' '}
                {attribution.narrative}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.45fr 1fr', gap: 8 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Cross-Asset Driver</th>
                      <th className="num">Start → End</th>
                      <th className="num">Window Δ</th>
                      <th className="num">2Y Z-Score</th>
                      <th>T-5 Lead Precursor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attribution.factors.map((f) => (
                      <tr key={f.factor}>
                        <td>
                          <span className="badge badge-amber">{f.domain}</span>
                        </td>
                        <td style={{ fontWeight: 600 }}>{f.factor}</td>
                        <td className="num muted">
                          {f.start_val} → {f.end_val}
                        </td>
                        <td className={`num ${f.change > 0 ? 'amber' : 'cyan'}`} style={{ fontWeight: 700 }}>
                          {f.change > 0 ? '+' : ''}
                          {f.change} {f.unit}
                        </td>
                        <td className="num">{f.zscore_2y !== null ? `${f.zscore_2y}σ` : '—'}</td>
                        <td className="mono" style={{ fontSize: 10.5, color: f.early_warning ? '#ffb000' : '#64748b' }}>
                          {f.early_warning || 'Coincident'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div style={{ maxHeight: 230, overflow: 'auto', border: '1px solid var(--border-subtle)', padding: 6 }}>
                  <div className="kpi-label" style={{ marginBottom: 6 }}>
                    CHRONOLOGICAL FOMC & MACRO RELEASES IN WINDOW
                  </div>
                  {attribution.catalysts.length === 0 ? (
                    <div className="mono muted">No scheduled FOMC hike/cut or major CPI/NFP release fell inside this window.</div>
                  ) : (
                    attribution.catalysts.map((c, idx) => (
                      <div key={idx} style={{ padding: '4px 0', borderBottom: '1px solid #162032' }}>
                        <span className="mono amber">{c.date}</span>{' '}
                        <span className="badge badge-cyan">{c.category}</span> <strong>{c.title}</strong>
                        <div className="mono muted" style={{ fontSize: 10 }}>
                          {c.detail}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: VISUAL NO-CODE MULTI-DATASET STRATEGY BUILDER & TEAR-SHEET */}
      {activeTab === 'BT' && (
        <>
          <div className="section-card">
            <div className="section-title">
              <span>NO-CODE MULTI-DATA STRATEGY BUILDER (VECTORBT + POINT-IN-TIME ASOF ENGINE)</span>
              <span className="muted">ZERO LOOKAHEAD BIAS</span>
            </div>

            {/* 1-Click Institutional Strategy Templates */}
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
              <span className="mono muted" style={{ alignSelf: 'center' }}>
                Templates:
              </span>
              {(meta?.strategy_templates || []).map((tpl) => (
                <button
                  key={tpl.template_id}
                  className="terminal-btn"
                  title={tpl.description}
                  onClick={() => {
                    setSpec(tpl.spec)
                    if (tpl.spec.target_symbol !== symbol) {
                      onChangeSymbol(tpl.spec.target_symbol)
                    }
                  }}
                >
                  {tpl.title}
                </button>
              ))}
            </div>

            {/* Strategy Parameters Bar */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
              <label className="mono">
                Name:{' '}
                <input
                  className="input-dark"
                  style={{ width: 220 }}
                  value={spec.name}
                  onChange={(e) => setSpec({ ...spec, name: e.target.value })}
                />
              </label>
              <label className="mono">
                Asset:{' '}
                <input
                  className="input-dark"
                  style={{ width: 72 }}
                  value={spec.target_symbol}
                  onChange={(e) => {
                    const up = e.target.value.toUpperCase()
                    setSpec({ ...spec, target_symbol: up })
                  }}
                />
              </label>
              <label className="mono">
                Stop-Loss %:{' '}
                <input
                  className="input-dark"
                  type="number"
                  step="0.5"
                  style={{ width: 64 }}
                  value={spec.stop_loss_pct ?? ''}
                  placeholder="None"
                  onChange={(e) =>
                    setSpec({ ...spec, stop_loss_pct: e.target.value ? Number(e.target.value) : null })
                  }
                />
              </label>
              <label className="mono">
                Take-Profit %:{' '}
                <input
                  className="input-dark"
                  type="number"
                  step="0.5"
                  style={{ width: 64 }}
                  value={spec.take_profit_pct ?? ''}
                  placeholder="None"
                  onChange={(e) =>
                    setSpec({ ...spec, take_profit_pct: e.target.value ? Number(e.target.value) : null })
                  }
                />
              </label>
              <label className="mono">
                Fees (bps):{' '}
                <input
                  className="input-dark"
                  type="number"
                  style={{ width: 54 }}
                  value={spec.fees_bps}
                  onChange={(e) => setSpec({ ...spec, fees_bps: Number(e.target.value) || 0 })}
                />
              </label>
              <button
                className="go-btn"
                style={{ height: 30, padding: '0 16px', fontSize: 11.5 }}
                onClick={handleRunBacktest}
                disabled={runningBt}
              >
                {runningBt ? 'SIMULATING...' : '▶ RUN BACKTEST <GO>'}
              </button>
            </div>

            {btError && <div className="mono neg" style={{ marginBottom: 8 }}>{btError}</div>}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {renderRuleBuilderSection('ENTRY CONDITIONS (BUY SIGNAL)', 'entry_rules')}
              {renderRuleBuilderSection('EXIT CONDITIONS (CLOSE / HEDGE SIGNAL)', 'exit_rules')}
            </div>
          </div>

          {/* Tear-Sheet Results & Click-to-Inspect Trade Log */}
          {btResult && (
            <div className="section-card">
              <div className="section-title">
                <span>
                  BACKTEST TEAR-SHEET: {btResult.strategy_name} ({btResult.start_date} → {btResult.end_date})
                </span>
                <span className="pos">
                  Final Equity: ${btResult.metrics.final_equity.toLocaleString()} ($100k Initial)
                </span>
              </div>

              <div className="kpi-grid" style={{ marginBottom: 10 }}>
                <div className="kpi-card">
                  <div className="kpi-label">Strategy Return</div>
                  <div className={`kpi-value ${btResult.metrics.total_return_pct >= 0 ? 'pos' : 'neg'}`}>
                    {btResult.metrics.total_return_pct >= 0 ? '+' : ''}
                    {btResult.metrics.total_return_pct}%
                  </div>
                  <div className="kpi-sub">Bench ({btResult.benchmark_symbol}): {btResult.metrics.benchmark_return_pct}%</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Alpha vs Bench</div>
                  <div className={`kpi-value ${btResult.metrics.alpha_vs_benchmark_pct >= 0 ? 'pos' : 'neg'}`}>
                    {btResult.metrics.alpha_vs_benchmark_pct >= 0 ? '+' : ''}
                    {btResult.metrics.alpha_vs_benchmark_pct}%
                  </div>
                  <div className="kpi-sub">CAGR: {btResult.metrics.cagr_pct}%</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Sharpe / Sortino</div>
                  <div className="kpi-value cyan">
                    {btResult.metrics.sharpe_ratio} / {btResult.metrics.sortino_ratio}
                  </div>
                  <div className="kpi-sub">Calmar: {btResult.metrics.calmar_ratio}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Max Drawdown</div>
                  <div className="kpi-value neg">-{Math.abs(btResult.metrics.max_drawdown_pct)}%</div>
                  <div className="kpi-sub">Time in Mkt: {btResult.metrics.exposure_time_pct}%</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Win Rate / Trades</div>
                  <div className="kpi-value amber">
                    {btResult.metrics.win_rate_pct}% ({btResult.metrics.total_trades})
                  </div>
                  <div className="kpi-sub">Profit Factor: {btResult.metrics.profit_factor}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Equity Trajectory</div>
                  {(() => {
                    const sampled = btResult.equity_curve.filter((_, i) => i % 4 === 0 || i === btResult.equity_curve.length - 1)
                    return (
                      <SparklineSvg
                        values={sampled.map((e) => e.strategy)}
                        labels={sampled.map((e) => new Date(e.time * 1000).toISOString().slice(0, 10))}
                        title={`${btResult.target_symbol} Strategy Equity`}
                        prefix="$"
                        decimals={0}
                        color="#00e676"
                        width={130}
                        height={34}
                      />
                    )
                  })()}
                </div>
              </div>

              <div style={{ maxHeight: 240, overflow: 'auto' }}>
                <div className="kpi-label" style={{ marginBottom: 4 }}>
                  EXECUTION TRADE LOG — CLICK ANY TRADE TO ZOOM CAUSAL OVERLAY & EXPLAIN MACRO/CREDIT CONTEXT
                </div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Entry Date</th>
                      <th className="num">Entry Px</th>
                      <th>Exit Date</th>
                      <th className="num">Exit Px</th>
                      <th className="num">Return %</th>
                      <th className="num">Net PnL</th>
                      <th className="num">Inspect Context</th>
                    </tr>
                  </thead>
                  <tbody>
                    {btResult.trades.map((tr) => (
                      <tr
                        key={tr.trade_id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setFocusTs(tr.entry_time)}
                      >
                        <td className="mono muted">#{tr.trade_id}</td>
                        <td className="mono cyan">{tr.entry_date}</td>
                        <td className="num">${tr.entry_price.toFixed(2)}</td>
                        <td className="mono">{tr.exit_date}</td>
                        <td className="num">${tr.exit_price.toFixed(2)}</td>
                        <td className={`num ${tr.return_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                          {tr.return_pct >= 0 ? '+' : ''}
                          {tr.return_pct}%
                        </td>
                        <td className={`num ${tr.pnl >= 0 ? 'pos' : 'neg'}`}>
                          {tr.pnl >= 0 ? '+' : ''}${tr.pnl.toLocaleString()}
                        </td>
                        <td className="num" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="terminal-btn"
                            style={{ fontSize: 10, padding: '1px 6px' }}
                            onClick={() => {
                              setFocusTs(tr.entry_time)
                              if (tr.exit_date !== 'OPEN') {
                                setActiveTab('OVRL')
                                triggerExplainWindow(tr.entry_date, tr.exit_date, btResult.target_symbol)
                              }
                            }}
                          >
                            Why It Moved →
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 3: HISTORICAL MACRO, CREDIT & VOLATILITY EVENT STUDY LAB */}
      {activeTab === 'EVNT' && (
        <div className="section-card">
          <div className="section-title">
            <span>HISTORICAL EVENT STUDY LAB — {symbol} CUMULATIVE DRIFT (T−10 TO T+30 TRADING DAYS)</span>
            <span className="muted">{loadingEvent ? 'COMPUTING CONES...' : `${eventStudy?.count ?? 0} HISTORICAL EVENTS`}</span>
          </div>

          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
            {(meta?.event_presets || []).map((ep) => (
              <button
                key={ep.id}
                className={`terminal-btn ${eventType === ep.id ? 'active' : ''}`}
                title={ep.description}
                onClick={() => setEventType(ep.id)}
              >
                {ep.label}
              </button>
            ))}
          </div>

          {eventError && (
            <WorkspaceErrorBanner
              title={`Event Study Load Error (${symbol})`}
              message={eventError}
              onRetry={() => setEventRetry((r) => r + 1)}
            />
          )}

          {eventStudy && eventStudy.count > 0 ? (
            <>
              <div className="kpi-grid" style={{ marginBottom: 8 }}>
                <div className="kpi-card">
                  <div className="kpi-label">Sample Occurrences</div>
                  <div className="kpi-value amber">{eventStudy.count}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">T+30 Win Rate</div>
                  <div className={`kpi-value ${eventStudy.stats.win_rate_pct >= 50 ? 'pos' : 'neg'}`}>
                    {eventStudy.stats.win_rate_pct}%
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Median T+30 Drift</div>
                  <div className={`kpi-value ${eventStudy.stats.median_end_return_pct >= 0 ? 'cyan' : 'neg'}`}>
                    {eventStudy.stats.median_end_return_pct >= 0 ? '+' : ''}
                    {eventStudy.stats.median_end_return_pct}%
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Mean T+30 Drift</div>
                  <div className="kpi-value">
                    {eventStudy.stats.mean_end_return_pct >= 0 ? '+' : ''}
                    {eventStudy.stats.mean_end_return_pct}%
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Best / Worst T+30</div>
                  <div className="kpi-value">
                    <span className={eventStudy.stats.best_end_return_pct >= 0 ? 'pos' : 'neg'}>
                      {eventStudy.stats.best_end_return_pct >= 0 ? '+' : ''}
                      {eventStudy.stats.best_end_return_pct}%
                    </span>{' '}
                    /{' '}
                    <span className={eventStudy.stats.worst_end_return_pct >= 0 ? 'pos' : 'neg'}>
                      {eventStudy.stats.worst_end_return_pct >= 0 ? '+' : ''}
                      {eventStudy.stats.worst_end_return_pct}%
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: 8 }}>
                <div className="mono muted" style={{ fontSize: 10, marginBottom: 4 }}>
                  <span className="cyan">━ Median Return Path</span> &nbsp;
                  <span className="amber">┅ Mean Return Path</span> &nbsp;
                  <span>▒ 25th–75th Interquartile Shaded Range</span>
                </div>
                <EventStudyConeSvg cone={eventStudy.aggregate_cone} />
              </div>

              <div style={{ maxHeight: 220, overflow: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Event Date</th>
                      <th>Catalyst Print</th>
                      <th className="num">T+5 Return</th>
                      <th className="num">T+10 Return</th>
                      <th className="num">T+30 Return</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...eventStudy.occurrences].reverse().map((occ) => (
                      <tr key={occ.event_date}>
                        <td className="mono amber">{occ.event_date}</td>
                        <td>{occ.label}</td>
                        <td className={`num ${occ.t_plus_5_pct >= 0 ? 'pos' : 'neg'}`}>
                          {occ.t_plus_5_pct >= 0 ? '+' : ''}
                          {occ.t_plus_5_pct}%
                        </td>
                        <td className={`num ${occ.t_plus_10_pct >= 0 ? 'pos' : 'neg'}`}>
                          {occ.t_plus_10_pct >= 0 ? '+' : ''}
                          {occ.t_plus_10_pct}%
                        </td>
                        <td className={`num ${occ.t_plus_end_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                          {occ.t_plus_end_pct >= 0 ? '+' : ''}
                          {occ.t_plus_end_pct}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="mono muted" style={{ padding: 20 }}>
              {loadingEvent ? 'Running historical event study...' : 'No matching historical occurrences in sample range.'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
