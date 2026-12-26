import React, { useEffect, useRef, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { DcfModelResult, terminalApi } from '../lib/api'
import { FinancialAnalysisWorkspace } from './FinancialAnalysisWorkspace'
import { FundamentalsMaDesk } from './FundamentalsMaDesk'

export type ValuationModelSubTab = 'TANDEM' | 'DCF' | 'COMPS' | 'SCORES' | 'MACRO_BETA' | 'SEC_HISTORY' | 'MA'

interface ValuationModelsWorkspaceProps {
  symbol: string
  isActive?: boolean
  initialSubTab?: ValuationModelSubTab
  subModeNonce?: number
  onChangeSymbol: (sym: string) => void
  onOpenCharts?: (sym: string) => void
  onOpenFinancials: (sym: string) => void
  onAskAiAnalyst: (sym: string, prompt: string) => void
}

export const ValuationModelsWorkspace: React.FC<ValuationModelsWorkspaceProps> = ({
  symbol,
  isActive = true,
  initialSubTab = 'TANDEM',
  subModeNonce = 0,
  onChangeSymbol,
  onOpenCharts,
  onOpenFinancials,
  onAskAiAnalyst
}) => {
  const [subTab, setSubTab] = useState<ValuationModelSubTab>(initialSubTab)
  const [suite, setSuite] = useState<Awaited<ReturnType<typeof terminalApi.getValuationModelSuite>> | null>(null)
  const [loadedSym, setLoadedSym] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const suiteReqIdRef = useRef(0)

  useEffect(() => {
    setSubTab(initialSubTab)
  }, [initialSubTab, subModeNonce])

  // Standalone Industry-Specific DCF Override State
  const [dcfModelType, setDcfModelType] = useState<string>('AUTO')
  const [dcfInputs, setDcfInputs] = useState<Record<string, number>>({
    revenue_growth_pct: 12.0,
    ebit_margin_pct: 25.0,
    wacc_pct: 9.5,
    terminal_growth_pct: 2.75,
    exit_ev_ebitda: 15.0
  })
  const [dcfLive, setDcfLive] = useState<DcfModelResult | null>(null)
  const [dcfBusy, setDcfBusy] = useState(false)

  const syncInputsFromDcf = (dcf: DcfModelResult): void => {
    const specs = dcf.input_specs || [
      { key: 'revenue_growth_pct', label: '5Y Rev CAGR %', step: 0.5, min: -20, max: 50 },
      { key: 'ebit_margin_pct', label: 'Target EBIT Margin %', step: 0.5, min: 2, max: 70 },
      { key: 'wacc_pct', label: 'WACC %', step: 0.25, min: 5, max: 20 },
      { key: 'terminal_growth_pct', label: 'Terminal Growth %', step: 0.25, min: 0.5, max: 5 },
      { key: 'exit_ev_ebitda', label: 'Exit EV/EBITDA (x)', step: 0.5, min: 4, max: 40 }
    ]
    const next: Record<string, number> = {}
    for (const sp of specs) {
      const val = dcf.assumptions[sp.key]
      if (typeof val === 'number' && Number.isFinite(val)) {
        next[sp.key] = val
      }
    }
    setDcfInputs(next)
  }

  // Custom Peer Comps Tickers
  const [peerInput, setPeerInput] = useState('')

  // Tandem Blending + Model-Relies-on-Model Chaining Controls
  const [tandemCfg, setTandemCfg] = useState({
    weight_dcf_perpetuity: 30,
    weight_dcf_exit_mult: 25,
    weight_comps_fwd_pe: 25,
    weight_comps_ev_ebitda: 20,
    weight_consensus_target: 0,
    chain_credit_beta_to_wacc: true,
    chain_comps_to_dcf_exit: true,
    chain_quality_to_margin: true,
    real_yield_shock_bps: 0,
    hy_oas_shock_bps: 0,
    terminal_growth_pct: 2.75
  })
  const [tandemRes, setTandemRes] = useState<Awaited<ReturnType<typeof terminalApi.runTandemValuationPipeline>> | null>(
    null
  )
  const [hoverModel, setHoverModel] = useState<{
    label: string
    low: number
    mid: number
    high: number
    upsidePct: number
    weightPct?: number
    clientX: number
    clientY: number
  } | null>(null)
  const [hoverSensCell, setHoverSensCell] = useState<{
    wacc: string
    tg: string
    val: number
    clientX: number
    clientY: number
  } | null>(null)

  const loadSuite = (customPeers?: string): void => {
    const reqId = ++suiteReqIdRef.current
    const targetSym = symbol
    setLoading(true)
    setError('')
    terminalApi
      .getValuationModelSuite(targetSym, customPeers)
      .then((res) => {
        if (suiteReqIdRef.current !== reqId) return
        setSuite(res)
        setLoadedSym(targetSym)
        setDcfLive(res.dcf)
        setDcfModelType(res.dcf.model_type || 'AUTO')
        setError('')
        syncInputsFromDcf(res.dcf)
      })
      .catch((err) => {
        if (suiteReqIdRef.current !== reqId) return
        setError(err instanceof Error ? err.message : `Failed to run Valuation Models for ${targetSym}`)
      })
      .finally(() => {
        if (suiteReqIdRef.current === reqId) setLoading(false)
      })
  }

  useEffect(() => {
    if (!isActive || subTab === 'MA' || subTab === 'SEC_HISTORY') return
    if (loadedSym === symbol && suite) return
    setPeerInput('')
    setSuite(null)
    setDcfLive(null)
    setTandemRes(null)
    loadSuite()
  }, [isActive, subTab, symbol])

  // Re-evaluate Tandem & Chained Pipeline instantaneously (<5ms server-side from cached suite)
  useEffect(() => {
    if (!isActive || !suite || loadedSym !== symbol) return
    let cancelled = false
    terminalApi
      .runTandemValuationPipeline(symbol, tandemCfg)
      .then((res) => {
        if (!cancelled) {
          setTandemRes(res)
          setError('')
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Tandem pipeline calculation failed')
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, loadedSym, suite, tandemCfg])

  const switchDcfTemplate = async (nextType: string): Promise<void> => {
    setError('')
    setDcfBusy(true)
    try {
      const res = await terminalApi.runDcfModel(symbol, { model_type: nextType })
      setDcfLive(res)
      setDcfModelType(res.model_type || nextType)
      syncInputsFromDcf(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to switch DCF model template for ${symbol}`)
    } finally {
      setDcfBusy(false)
    }
  }

  const recalcStandaloneDcf = async (): Promise<void> => {
    setError('')
    setDcfBusy(true)
    try {
      const res = await terminalApi.runDcfModel(symbol, {
        model_type: dcfModelType || 'AUTO',
        ...dcfInputs
      })
      setDcfLive(res)
      if (res.model_type) setDcfModelType(res.model_type)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Standalone DCF calculation failed for ${symbol}`)
    } finally {
      setDcfBusy(false)
    }
  }

  // Football Field scale helpers
  const modelLows = tandemRes?.models?.length ? tandemRes.models.map((m) => m.low) : []
  const modelHighs = tandemRes?.models?.length ? tandemRes.models.map((m) => m.high) : []
  const ffMin = tandemRes ? Math.min(tandemRes.spot_price, ...modelLows) * 0.92 : 0
  const ffMax = tandemRes ? Math.max(tandemRes.spot_price, ...modelHighs) * 1.08 : 100
  const ffSpan = Math.max(ffMax - ffMin, 1)
  const pctPos = (px: number): number => Math.max(0, Math.min(100, ((px - ffMin) / ffSpan) * 100))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8 }}>
      {/* Valuation Model Subsections Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(
            [
              ['TANDEM', '⚡ TANDEM & CHAINED'],
              ['DCF', 'DCF & REVERSE-DCF'],
              ['COMPS', 'PEER COMPS'],
              ['SCORES', 'ALTMAN Z / PIOTROSKI F'],
              ['MACRO_BETA', 'MACRO BETA OLS'],
              ['SEC_HISTORY', 'SEC 10-K / 10-Q (20Y)'],
              ['MA', 'M&A FILINGS & ARB']
            ] as const
          ).map(([id, lbl]) => (
            <button key={id} className={`terminal-btn ${subTab === id ? 'active' : ''}`} onClick={() => setSubTab(id)}>
              {lbl}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 5 }}>
          <button className="terminal-btn" onClick={() => onOpenFinancials(symbol)}>
            Inspect 3-Statements ({symbol}) →
          </button>
          <button
            className="ai-glow-btn"
            onClick={() =>
              onAskAiAnalyst(
                symbol,
                `Critique the chained valuation model output for ${symbol}: compare DCF fair value, Reverse-DCF implied growth, Peer Comps multiples, Altman Z / Piotroski F credit quality, and 6-Factor Macro Beta sensitivity.`
              )
            }
          >
            ✦ AI Model Critique
          </button>
        </div>
      </div>

      {loading && (!suite || loadedSym !== symbol) && subTab !== 'MA' && subTab !== 'SEC_HISTORY' && (
        <div className="section-card mono muted" style={{ padding: 28, textAlign: 'center' }}>
          Running Parallel Valuation Suite (DCF, Reverse-DCF, Peer Comps, Altman Z, Piotroski F & 6-Factor Macro Beta) for {symbol}...
        </div>
      )}

      {!loading && error && subTab !== 'MA' && subTab !== 'SEC_HISTORY' && (
        <WorkspaceErrorBanner
          title={`Valuation Model Suite Error (${symbol})`}
          message={error}
          onRetry={() => loadSuite(peerInput || undefined)}
        />
      )}

      {/* SUBSECTION 1: TANDEM MULTI-MODEL BLENDING & MODEL-RELIES-ON-MODEL CHAINING */}
      {subTab === 'TANDEM' && tandemRes && (
        <>
          <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)' }}>
            <div className="kpi-cell">
              <div className="kpi-label">{symbol} Market Spot</div>
              <div className="kpi-value cyan">${tandemRes.spot_price.toFixed(2)}</div>
              {suite?.dcf?.model_badge && (
                <div className="kpi-sub cyan" style={{ cursor: 'pointer' }} onClick={() => setSubTab('DCF')}>
                  DCF: {suite.dcf.model_badge} →
                </div>
              )}
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Tandem Fair Value</div>
              <div className="kpi-value orange">${tandemRes.tandem_fair_value.toFixed(2)}</div>
              <div className={`kpi-sub ${tandemRes.tandem_upside_pct >= 0 ? 'pos' : 'neg'}`}>
                {tandemRes.tandem_upside_pct >= 0 ? '+' : ''}
                {tandemRes.tandem_upside_pct}% vs Market
              </div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Model Verdict</div>
              <div
                className={`kpi-value ${
                  tandemRes.verdict === 'UNDERVALUED'
                    ? 'pos'
                    : tandemRes.verdict === 'OVERVALUED'
                      ? 'neg'
                      : 'amber'
                }`}
              >
                {tandemRes.verdict.replace('_', ' ')}
              </div>
              <div className="kpi-sub">Dispersion: ±{tandemRes.model_dispersion_pct}%</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Effective Chained WACC</div>
              <div className="kpi-value">{tandemRes.effective_inputs.wacc_pct}%</div>
              <div className="kpi-sub">Exit Mult: {tandemRes.effective_inputs.exit_ev_ebitda}x</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Chained EBIT Margin</div>
              <div className="kpi-value pos">{tandemRes.effective_inputs.ebit_margin_pct}%</div>
              <div className="kpi-sub">5Y Rev CAGR: {tandemRes.effective_inputs.revenue_growth_pct}%</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1.35fr', gap: 8 }}>
            {/* Left Column: Model Dependency Chains + Weight Mixer + Macro Stress Sliders */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-card">
                <div className="section-title">
                  <span>1. MODEL-TO-MODEL DEPENDENCY CHAINS (ONE MODEL FEEDS ANOTHER)</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label
                    className="mono"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: 6,
                      background: tandemCfg.chain_credit_beta_to_wacc ? 'rgba(255,140,0,0.1)' : '#07080b',
                      border: '1px solid var(--border-subtle)',
                      cursor: 'pointer'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={tandemCfg.chain_credit_beta_to_wacc}
                      onChange={(e) => setTandemCfg({ ...tandemCfg, chain_credit_beta_to_wacc: e.target.checked })}
                    />
                    <div>
                      <strong className="orange">Altman Z-Score + Macro Beta OLS ──▶ DCF WACC</strong>
                      <div className="muted" style={{ fontSize: 10 }}>
                        Replaces static WACC with OLS Beta + Credit Distress spread premium
                      </div>
                    </div>
                  </label>

                  <label
                    className="mono"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: 6,
                      background: tandemCfg.chain_comps_to_dcf_exit ? 'rgba(0,210,255,0.09)' : '#07080b',
                      border: '1px solid var(--border-subtle)',
                      cursor: 'pointer'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={tandemCfg.chain_comps_to_dcf_exit}
                      onChange={(e) => setTandemCfg({ ...tandemCfg, chain_comps_to_dcf_exit: e.target.checked })}
                    />
                    <div>
                      <strong className="cyan">Peer Comps Median EV/EBITDA ──▶ DCF Exit Multiple</strong>
                      <div className="muted" style={{ fontSize: 10 }}>
                        Anchors DCF terminal exit multiple directly to live peer group valuation
                      </div>
                    </div>
                  </label>

                  <label
                    className="mono"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: 6,
                      background: tandemCfg.chain_quality_to_margin ? 'rgba(0,230,118,0.09)' : '#07080b',
                      border: '1px solid var(--border-subtle)',
                      cursor: 'pointer'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={tandemCfg.chain_quality_to_margin}
                      onChange={(e) => setTandemCfg({ ...tandemCfg, chain_quality_to_margin: e.target.checked })}
                    />
                    <div>
                      <strong className="pos">Piotroski F-Score Quality ──▶ DCF Target EBIT Margin</strong>
                      <div className="muted" style={{ fontSize: 10 }}>
                        Adjusts projected operating margins up/down by fundamental momentum score
                      </div>
                    </div>
                  </label>
                </div>

                {/* Cross-Asset Macro Stress Sliders feeding into ALL models */}
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span>
                      10Y Real Yield Shock:{' '}
                      <strong className={tandemCfg.real_yield_shock_bps > 0 ? 'neg' : 'pos'}>
                        {tandemCfg.real_yield_shock_bps >= 0 ? `+${tandemCfg.real_yield_shock_bps}` : tandemCfg.real_yield_shock_bps} bps
                      </strong>
                    </span>
                    <input
                      type="range"
                      min="-75"
                      max="125"
                      step="5"
                      value={tandemCfg.real_yield_shock_bps}
                      onChange={(e) => setTandemCfg({ ...tandemCfg, real_yield_shock_bps: Number(e.target.value) })}
                    />
                  </label>
                  <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span>
                      HY Credit OAS Shock:{' '}
                      <strong className={tandemCfg.hy_oas_shock_bps > 0 ? 'neg' : 'pos'}>
                        {tandemCfg.hy_oas_shock_bps >= 0 ? `+${tandemCfg.hy_oas_shock_bps}` : tandemCfg.hy_oas_shock_bps} bps
                      </strong>
                    </span>
                    <input
                      type="range"
                      min="-100"
                      max="250"
                      step="10"
                      value={tandemCfg.hy_oas_shock_bps}
                      onChange={(e) => setTandemCfg({ ...tandemCfg, hy_oas_shock_bps: Number(e.target.value) })}
                    />
                  </label>
                </div>
              </div>

              {/* Tandem Weight Mixer */}
              <div className="section-card">
                <div className="section-title">
                  <span>2. TANDEM MODEL BLEND WEIGHTS (AUTO-NORMALIZED TO 100%)</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(
                    [
                      ['weight_dcf_perpetuity', 'Chained DCF (Perpetuity Growth)'],
                      ['weight_dcf_exit_mult', 'Chained DCF (Exit EV/EBITDA)'],
                      ['weight_comps_fwd_pe', 'Peer Comps (Median Forward P/E)'],
                      ['weight_comps_ev_ebitda', 'Peer Comps (Median EV/EBITDA)'],
                      ['weight_consensus_target', 'Wall St. Consensus Mean Target']
                    ] as const
                  ).map(([k, label]) => (
                    <div key={k} className="mono" style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 42px', alignItems: 'center', gap: 8 }}>
                      <span>{label}</span>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="5"
                        value={tandemCfg[k]}
                        onChange={(e) => setTandemCfg({ ...tandemCfg, [k]: Number(e.target.value) })}
                      />
                      <span className="orange" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {tandemCfg[k]}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right Column: Live Football Field Chart + Active Dependency Audit Log */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-card">
                <div className="section-title">
                  <span>VALUATION FOOTBALL FIELD — TANDEM MODEL COMPARISON VS SPOT (${tandemRes.spot_price})</span>
                </div>

                <div style={{ position: 'relative', padding: '12px 6px 8px', background: '#050507', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {tandemRes.models.map((m) => {
                      const leftP = pctPos(m.low)
                      const widthP = Math.max(2, pctPos(m.high) - leftP)
                      const midP = pctPos(m.implied_price)
                      const spotP = pctPos(tandemRes.spot_price)
                      const isHov = hoverModel?.label === m.label
                      return (
                        <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <div style={{ width: 170, flexShrink: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: 10.5, color: isHov ? '#ff8c00' : undefined }}>{m.label}</div>
                            <div className="mono muted" style={{ fontSize: 9.5 }}>
                              Wt {m.normalized_weight_pct}% ·{' '}
                              <span className={m.upside_pct >= 0 ? 'pos' : 'neg'}>
                                {m.upside_pct >= 0 ? '+' : ''}
                                {m.upside_pct}%
                              </span>
                            </div>
                          </div>
                          <div style={{ flex: 1, position: 'relative', height: 22, background: '#0d0f15' }}>
                            {/* Pixel-exact Spot Reference Line inside the shared bar coordinate space */}
                            <div
                              style={{
                                position: 'absolute',
                                top: -5,
                                bottom: -5,
                                left: `${spotP}%`,
                                borderLeft: '1.5px dashed #ff8c00',
                                zIndex: 2,
                                pointerEvents: 'none'
                              }}
                            />
                            <div
                              onMouseMove={(e) =>
                                setHoverModel({
                                  label: m.label,
                                  low: m.low,
                                  mid: m.implied_price,
                                  high: m.high,
                                  upsidePct: m.upside_pct,
                                  weightPct: m.normalized_weight_pct,
                                  clientX: e.clientX,
                                  clientY: e.clientY
                                })
                              }
                              onMouseLeave={() => setHoverModel(null)}
                              style={{
                                position: 'absolute',
                                top: 3,
                                bottom: 3,
                                left: `${leftP}%`,
                                width: `${widthP}%`,
                                cursor: 'pointer',
                                background: m.implied_price >= tandemRes.spot_price ? 'rgba(0, 230, 118, 0.34)' : 'rgba(255, 59, 92, 0.34)',
                                border: `1px solid ${isHov ? '#fff' : m.implied_price >= tandemRes.spot_price ? '#00e676' : '#ff3b5c'}`
                              }}
                            />
                            <div
                              className="mono"
                              onMouseMove={(e) =>
                                setHoverModel({
                                  label: m.label,
                                  low: m.low,
                                  mid: m.implied_price,
                                  high: m.high,
                                  upsidePct: m.upside_pct,
                                  weightPct: m.normalized_weight_pct,
                                  clientX: e.clientX,
                                  clientY: e.clientY
                                })
                              }
                              onMouseLeave={() => setHoverModel(null)}
                              style={{
                                position: 'absolute',
                                top: 2,
                                left: `${midP}%`,
                                transform: 'translateX(-50%)',
                                fontSize: 10,
                                fontWeight: 800,
                                color: '#fff',
                                background: '#050507',
                                padding: '0 4px',
                                cursor: 'pointer',
                                zIndex: 3
                              }}
                            >
                              ${m.implied_price.toFixed(0)}
                            </div>
                          </div>
                        </div>
                      )
                    })}

                    {/* Tandem Blended Highlight Row */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        paddingTop: 6,
                        borderTop: '1px solid var(--border-strong)'
                      }}
                    >
                      <div style={{ width: 170, flexShrink: 0 }}>
                        <div className="orange" style={{ fontWeight: 800 }}>
                          TANDEM BLENDED VALUE
                        </div>
                        <div className="mono muted" style={{ fontSize: 9.5 }}>
                          Spot ${tandemRes.spot_price} (dashed line)
                        </div>
                      </div>
                      <div style={{ flex: 1, position: 'relative', height: 24, background: '#12151f' }}>
                        <div
                          style={{
                            position: 'absolute',
                            top: -6,
                            bottom: 0,
                            left: `${pctPos(tandemRes.spot_price)}%`,
                            borderLeft: '1.5px dashed #ff8c00',
                            zIndex: 2,
                            pointerEvents: 'none'
                          }}
                        />
                        <div
                          className="mono"
                          onMouseMove={(e) =>
                            setHoverModel({
                              label: 'Tandem Blended Fair Value',
                              low: Math.min(...tandemRes.models.map((m) => m.low)),
                              mid: tandemRes.tandem_fair_value,
                              high: Math.max(...tandemRes.models.map((m) => m.high)),
                              upsidePct: tandemRes.tandem_upside_pct,
                              weightPct: 100,
                              clientX: e.clientX,
                              clientY: e.clientY
                            })
                          }
                          onMouseLeave={() => setHoverModel(null)}
                          style={{
                            position: 'absolute',
                            top: 2,
                            left: `${pctPos(tandemRes.tandem_fair_value)}%`,
                            transform: 'translateX(-50%)',
                            background: '#ff8c00',
                            color: '#000',
                            fontWeight: 900,
                            padding: '1px 7px',
                            borderRadius: 2,
                            cursor: 'pointer',
                            zIndex: 3
                          }}
                        >
                          ${tandemRes.tandem_fair_value.toFixed(2)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {hoverModel && (
                  <FloatingDataTooltip
                    visible
                    clientX={hoverModel.clientX}
                    clientY={hoverModel.clientY}
                    title={hoverModel.label}
                    subtitle={hoverModel.weightPct !== undefined ? `Wt ${hoverModel.weightPct}%` : undefined}
                    maxWidth={240}
                    rows={[
                      { label: 'Implied Fair Value', value: `$${hoverModel.mid.toFixed(2)}`, color: '#ff8c00' },
                      { label: 'Valuation Range', value: `$${hoverModel.low.toFixed(2)} – $${hoverModel.high.toFixed(2)}`, color: '#cbd5e1' },
                      { label: 'Current Spot', value: `$${tandemRes.spot_price.toFixed(2)}`, color: '#00d2ff' },
                      {
                        label: 'Implied Upside',
                        value: `${hoverModel.upsidePct >= 0 ? '+' : ''}${hoverModel.upsidePct.toFixed(1)}% (${
                          hoverModel.mid - tandemRes.spot_price >= 0 ? '+' : '-'
                        }$${Math.abs(hoverModel.mid - tandemRes.spot_price).toFixed(2)})`,
                        color: hoverModel.upsidePct >= 0 ? '#00e676' : '#ff3b5c'
                      }
                    ]}
                  />
                )}
              </div>

              {/* Active Chain Execution Trace */}
              <div className="section-card">
                <div className="section-title">
                  <span>ACTIVE MODEL-DEPENDENCY EXECUTION TRACE ({tandemRes.chain_steps.length} LINKS)</span>
                </div>
                {tandemRes.chain_steps.length === 0 ? (
                  <div className="mono muted">All models running independently. Enable dependency checkboxes on the left to chain models together.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {tandemRes.chain_steps.map((st, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: 7,
                          background: '#06070a',
                          borderLeft: '2px solid var(--cyan)',
                          border: '1px solid var(--border-subtle)'
                        }}
                      >
                        <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                          <span>
                            <strong className="cyan">{st.from_model}</strong> ──▶{' '}
                            <strong className="orange">{st.to_model}</strong>
                          </span>
                          <span className="badge badge-amber">{st.effect}</span>
                        </div>
                        <div className="muted" style={{ fontSize: 10.5 }}>
                          {st.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* SUBSECTION 2: INDUSTRY-SPECIFIC DCF & REVERSE-DCF MODELS */}
      {subTab === 'DCF' && dcfLive && (() => {
        const activeType = dcfLive.model_type || 'STANDARD'
        const detectedType = dcfLive.detected_model_type || activeType
        const templates = dcfLive.available_models || []
        const inputSpecs = dcfLive.input_specs || [
          { key: 'revenue_growth_pct', label: '5Y Rev CAGR %', step: 0.5, min: -20, max: 50 },
          { key: 'ebit_margin_pct', label: 'Target EBIT Margin %', step: 0.5, min: 2, max: 70 },
          { key: 'wacc_pct', label: `WACC % (Live Rf ${dcfLive.assumptions.risk_free_rate_pct}%)`, step: 0.25, min: 5, max: 20 },
          { key: 'terminal_growth_pct', label: 'Terminal Growth %', step: 0.25, min: 0.5, max: 5 },
          { key: 'exit_ev_ebitda', label: 'Exit EV/EBITDA (x)', step: 0.5, min: 4, max: 40 }
        ]
        const projCols = dcfLive.projection_columns || [
          { key: 'year', label: 'Year', fmt: 'text' },
          { key: 'revenue_m', label: 'Rev ($M)', fmt: 'currency_m' },
          { key: 'ebit_m', label: 'EBIT ($M)', fmt: 'currency_m' },
          { key: 'ufcf_m', label: 'UFCF ($M)', fmt: 'currency_m' },
          { key: 'pv_ufcf_m', label: 'PV UFCF ($M)', fmt: 'currency_m' }
        ]
        const discLbl = dcfLive.discount_rate_label || 'WACC'
        const reverseLbl = dcfLive.reverse_dcf_metric_label || 'Reverse-DCF Implied 5Y CAGR'

        return (
          <div className="section-card">
            <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <span>INDUSTRY-SPECIFIC DCF &amp; REVERSE-DCF ({symbol})</span>
                <span className="badge badge-cyan">{dcfLive.model_badge || activeType}</span>
                {(dcfLive.sector || dcfLive.industry) && (
                  <span className="mono muted" style={{ fontSize: 9.5, fontWeight: 500 }}>
                    {[dcfLive.sector, dcfLive.industry].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <button
                  type="button"
                  className="terminal-btn"
                  style={{ fontSize: 10 }}
                  disabled={dcfBusy}
                  onClick={() => switchDcfTemplate(activeType)}
                  title="Reset assumptions to industry-calibrated defaults for this model"
                >
                  Reset Defaults
                </button>
                <button type="button" className="terminal-btn active" disabled={dcfBusy} onClick={recalcStandaloneDcf}>
                  {dcfBusy ? 'Calculating...' : 'Recalculate DCF'}
                </button>
              </div>
            </div>

            {/* 6 Industry-Specific Model Templates Selector Bar */}
            {templates.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  flexWrap: 'wrap',
                  marginBottom: 9,
                  padding: '6px 9px',
                  background: '#07090d',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 8
                }}
              >
                <span className="mono muted" style={{ fontSize: 9.5, marginRight: 2 }}>
                  INDUSTRY MODEL:
                </span>
                {templates.map((tpl) => {
                  const isActiveTpl = activeType === tpl.id
                  const isAutoDetected = detectedType === tpl.id
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={dcfBusy}
                      title={tpl.summary}
                      className={`terminal-btn ${isActiveTpl ? 'active' : ''}`}
                      style={{
                        padding: '2px 7px',
                        fontSize: 10,
                        borderColor: !isActiveTpl && isAutoDetected ? 'rgba(0, 210, 255, 0.55)' : undefined
                      }}
                      onClick={() => switchDcfTemplate(tpl.id)}
                    >
                      {tpl.short}
                      {isAutoDetected ? ' ★' : ''}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Concise Sector Methodology Rationale Banner */}
            {dcfLive.methodology_note && (
              <div
                className="mono"
                style={{
                  fontSize: 10.5,
                  color: '#cbd5e1',
                  padding: '7px 10px',
                  marginBottom: 10,
                  background: 'rgba(46, 232, 165, 0.06)',
                  border: '1px solid rgba(46, 232, 165, 0.22)',
                  borderLeft: '2.5px solid var(--accent)',
                  borderRadius: 7
                }}
              >
                <strong className="pos">{dcfLive.model_name || activeType}:</strong> {dcfLive.methodology_note}
              </div>
            )}

            {/* Core Valuation KPIs + Industry-Specific Benchmark KPIs */}
            <div className="kpi-grid" style={{ marginBottom: 12 }}>
              <div className="kpi-card">
                <div className="kpi-label">Spot Price</div>
                <div className="kpi-value pos">${dcfLive.spot_price.toFixed(2)}</div>
                <div className="kpi-sub">
                  β {dcfLive.assumptions.beta} · Rf {dcfLive.assumptions.risk_free_rate_pct}%
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Blended Fair Value</div>
                <div className={`kpi-value ${dcfLive.upside_pct >= 0 ? 'pos' : 'neg'}`}>
                  ${dcfLive.intrinsic_blended.toFixed(2)}
                </div>
                <div className={`kpi-sub ${dcfLive.upside_pct >= 0 ? 'pos' : 'neg'}`}>
                  {dcfLive.upside_pct >= 0 ? '+' : ''}
                  {dcfLive.upside_pct}% vs spot
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">
                  {dcfLive.method1_label || 'Perpetuity'} / {dcfLive.method2_label || 'Exit Mult'}
                </div>
                <div className="kpi-value" style={{ fontSize: 13.5, color: '#f8fafc' }}>
                  ${dcfLive.intrinsic_perpetuity.toFixed(2)} / ${dcfLive.intrinsic_exit_multiple.toFixed(2)}
                </div>
                <div className="kpi-sub">50/50 Model Blend</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">{reverseLbl}</div>
                <div className="kpi-value pos">
                  {dcfLive.reverse_dcf_implied_cagr_pct !== null ? `${dcfLive.reverse_dcf_implied_cagr_pct}%` : '—'}
                </div>
                <div className="kpi-sub">Baked into market price</div>
              </div>
              {(dcfLive.industry_kpis || []).map((ik) => (
                <div key={ik.label} className="kpi-card">
                  <div className="kpi-label">{ik.label}</div>
                  <div className={`kpi-value ${ik.tone === 'orange' ? '' : ik.tone || 'pos'}`} style={{ fontSize: 13.5 }}>
                    {ik.value}
                  </div>
                  {ik.sub && <div className="kpi-sub">{ik.sub}</div>}
                </div>
              ))}
            </div>

            {/* Dynamic Industry-Specific Editable Levers */}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                recalcStandaloneDcf()
              }}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 8,
                marginBottom: 12
              }}
            >
              {inputSpecs.map((sp) => (
                <label key={sp.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="muted" style={{ fontSize: 10 }}>
                    {sp.label}
                  </span>
                  <input
                    className="input-dark"
                    style={{ padding: '6px 9px', fontSize: 11.5 }}
                    type="number"
                    step={sp.step}
                    min={sp.min}
                    max={sp.max}
                    value={dcfInputs[sp.key] ?? dcfLive.assumptions[sp.key] ?? 0}
                    onChange={(e) => setDcfInputs({ ...dcfInputs, [sp.key]: Number(e.target.value) })}
                  />
                </label>
              ))}
              <button type="submit" style={{ display: 'none' }} aria-hidden="true" />
            </form>

            {/* Dynamic Industry Projection Table (5Y or 10Y) + Smooth OLED 5x5 Sensitivity Matrix */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 12 }}>
              <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      {projCols.map((col, ci) => (
                        <th key={col.key} className={ci === 0 ? undefined : 'num'}>
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {dcfLive.projections.map((p) => (
                      <tr key={String(p.year)}>
                        {projCols.map((col, ci) => {
                          const raw = p[col.key]
                          const isLast = ci === projCols.length - 1
                          const isSecondLast = ci === projCols.length - 2
                          if (ci === 0) {
                            return (
                              <td key={col.key} className="mono" style={{ fontWeight: 700, color: '#f8fafc' }}>
                                {String(raw)}
                              </td>
                            )
                          }
                          const num = Number(raw)
                          return (
                            <td
                              key={col.key}
                              className={`num ${isLast || isSecondLast ? 'pos' : ''}`}
                              style={isLast || isSecondLast ? { fontWeight: 700 } : undefined}
                            >
                              {Number.isFinite(num) ? num.toLocaleString() : '—'}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="kpi-label" style={{ marginBottom: 6 }}>
                  5×5 SENSITIVITY MATRIX ({discLbl.toUpperCase()} × TERMINAL GROWTH)
                </div>
                <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, overflow: 'hidden' }}>
                  <table className="data-table" style={{ borderCollapse: 'collapse' }}>
                    <thead>
                      <tr>
                        <th>{discLbl} \ g</th>
                        {dcfLive.sensitivity_tg_headers.map((h) => (
                          <th key={h} className="num">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const allSens = dcfLive.sensitivity_matrix.flatMap((r) =>
                          dcfLive.sensitivity_tg_headers.map((hh) => r.values[hh])
                        )
                        const sMin = Math.min(...allSens)
                        const sMax = Math.max(...allSens)
                        const sSpan = Math.max(sMax - sMin, 1e-6)
                        return dcfLive.sensitivity_matrix.map((row) => (
                          <tr key={row.wacc}>
                            <td className="mono" style={{ fontWeight: 700, color: '#cbd5e1', background: '#0b0d12' }}>
                              {row.wacc}
                            </td>
                            {dcfLive.sensitivity_tg_headers.map((h) => {
                              const val = row.values[h]
                              const isHov = hoverSensCell?.wacc === row.wacc && hoverSensCell?.tg === h
                              const t = Math.max(0, Math.min(1, (val - sMin) / sSpan))
                              // Smooth OLED continuous crimson -> muted slate -> luminous emerald heat gradient (Page 5)
                              const rCol = Math.round(168 - t * 134)
                              const gCol = Math.round(52 + t * 112)
                              const bCol = Math.round(56 + t * 54)
                              return (
                                <td
                                  key={h}
                                  className="num"
                                  style={{
                                    cursor: 'crosshair',
                                    background: `rgba(${rCol}, ${gCol}, ${bCol}, 0.72)`,
                                    color: '#f8fafc',
                                    fontWeight: 700,
                                    borderBottom: '1px solid rgba(0, 0, 0, 0.25)',
                                    outline: isHov ? '1.5px solid #ffffff' : undefined
                                  }}
                                  onMouseMove={(e) =>
                                    setHoverSensCell({
                                      wacc: row.wacc,
                                      tg: h,
                                      val,
                                      clientX: e.clientX,
                                      clientY: e.clientY
                                    })
                                  }
                                  onMouseLeave={() => setHoverSensCell(null)}
                                >
                                  ${val.toFixed(0)}
                                </td>
                              )
                            })}
                          </tr>
                        ))
                      })()}
                    </tbody>
                  </table>
                </div>
                {hoverSensCell && (
                  <FloatingDataTooltip
                    visible
                    clientX={hoverSensCell.clientX}
                    clientY={hoverSensCell.clientY}
                    title={`${dcfLive.model_badge || 'DCF'} Sensitivity (${symbol})`}
                    subtitle={`${discLbl} ${hoverSensCell.wacc} · g ${hoverSensCell.tg}`}
                    maxWidth={225}
                    rows={[
                      { label: 'Implied Share Px', value: `$${hoverSensCell.val.toFixed(2)}`, color: '#ff8c00' },
                      { label: 'Spot Price', value: `$${dcfLive.spot_price.toFixed(2)}`, color: '#00d2ff' },
                      {
                        label: 'vs Spot',
                        value: `${hoverSensCell.val >= dcfLive.spot_price ? '+' : ''}${(
                          ((hoverSensCell.val - dcfLive.spot_price) / Math.max(dcfLive.spot_price, 1e-6)) *
                          100
                        ).toFixed(1)}%`,
                        color: hoverSensCell.val >= dcfLive.spot_price ? '#00e676' : '#ff3b5c'
                      }
                    ]}
                  />
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {/* SUBSECTION 3: PEER COMPARABLE MULTIPLES (CUSTOMIZABLE PEERS) */}
      {subTab === 'COMPS' && suite && (
        <div className="section-card">
          <div className="section-title" style={{ flexWrap: 'wrap' }}>
            <span>PEER COMPARABLE MULTIPLES ({symbol})</span>
            <form
              style={{ display: 'flex', gap: 5 }}
              onSubmit={(e) => {
                e.preventDefault()
                if (peerInput.trim()) loadSuite(peerInput.trim())
              }}
            >
              <input
                className="input-dark"
                style={{ width: 220 }}
                placeholder="Custom peers e.g. AMD,AVGO,TSM,QCOM"
                value={peerInput}
                onChange={(e) => setPeerInput(e.target.value.toUpperCase())}
              />
              <button type="submit" className="terminal-btn active">
                UPDATE PEERS
              </button>
            </form>
          </div>

          <div className="kpi-grid" style={{ marginBottom: 10 }}>
            <div className="kpi-card">
              <div className="kpi-label">Implied @ Peer Fwd P/E</div>
              <div className="kpi-value orange">
                {suite.comps.implied_price_peer_fwd_pe ? `$${suite.comps.implied_price_peer_fwd_pe}` : '—'}
              </div>
              <div className="kpi-sub">Peer Median: {suite.comps.peer_medians.forward_pe ?? '—'}x</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Implied @ Peer EV/EBITDA</div>
              <div className="kpi-value cyan">
                {suite.comps.implied_price_peer_ev_ebitda ? `$${suite.comps.implied_price_peer_ev_ebitda}` : '—'}
              </div>
              <div className="kpi-sub">Peer Median: {suite.comps.peer_medians.ev_ebitda ?? '—'}x</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Implied @ Peer EV/Sales</div>
              <div className="kpi-value">
                {suite.comps.implied_price_peer_ev_sales ? `$${suite.comps.implied_price_peer_ev_sales}` : '—'}
              </div>
              <div className="kpi-sub">Peer Median: {suite.comps.peer_medians.ev_sales ?? '—'}x</div>
            </div>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Ticker</th>
                <th>Company</th>
                <th className="num">Mkt Cap $B</th>
                <th className="num">EV/Sales</th>
                <th className="num">EV/EBITDA</th>
                <th className="num">TTM P/E</th>
                <th className="num">Fwd P/E</th>
                <th className="num">Rev Gr %</th>
                <th className="num">Op Mgn %</th>
                <th className="num">FCF Yield</th>
              </tr>
            </thead>
            <tbody>
              {suite.comps.peers.map((p) => (
                <tr
                  key={String(p.symbol)}
                  style={{ cursor: 'pointer', background: p.is_target ? 'rgba(255, 140, 0, 0.14)' : undefined }}
                  onClick={() => onChangeSymbol(String(p.symbol))}
                >
                  <td className="mono cyan" style={{ fontWeight: 800 }}>
                    {p.symbol}
                  </td>
                  <td>{p.name}</td>
                  <td className="num">${p.market_cap_b ?? '—'}B</td>
                  <td className="num">{p.ev_sales ?? '—'}x</td>
                  <td className="num">{p.ev_ebitda ?? '—'}x</td>
                  <td className="num">{p.trailing_pe ?? '—'}x</td>
                  <td className="num orange">{p.forward_pe ?? '—'}x</td>
                  <td className={`num ${Number(p.rev_growth_pct || 0) >= 0 ? 'pos' : 'neg'}`}>
                    {p.rev_growth_pct ?? '—'}%
                  </td>
                  <td className="num">{p.op_margin_pct ?? '—'}%</td>
                  <td className="num pos">{p.fcf_yield_pct ?? '—'}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* SUBSECTION 4: CREDIT & QUALITY SCORES */}
      {subTab === 'SCORES' && suite && (
        <div className="section-card">
          <div className="section-title">
            <span>CORPORATE CREDIT, BANKRUPTCY & EARNINGS QUALITY MODELS ({symbol})</span>
          </div>

          <div className="kpi-grid" style={{ marginBottom: 12 }}>
            <div className="kpi-card">
              <div className="kpi-label">Altman Z-Score</div>
              <div
                className={`kpi-value ${
                  suite.scores.altman_z.zone === 'SAFE'
                    ? 'pos'
                    : suite.scores.altman_z.zone === 'GREY_ZONE'
                      ? 'amber'
                      : 'neg'
                }`}
              >
                {suite.scores.altman_z.score}
              </div>
              <div className="kpi-sub">{suite.scores.altman_z.zone} (&gt;2.99 Safe)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Piotroski F-Score</div>
              <div className={`kpi-value ${suite.scores.piotroski_f.score >= 7 ? 'pos' : 'amber'}`}>
                {suite.scores.piotroski_f.score} / 9
              </div>
              <div className="kpi-sub">{suite.scores.piotroski_f.rating}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">DuPont 3-Factor ROE</div>
              <div className="kpi-value cyan">{suite.scores.dupont_roe.roe_pct}%</div>
              <div className="kpi-sub">
                {suite.scores.dupont_roe.net_margin_pct}% Mgn × {suite.scores.dupont_roe.asset_turnover}x Turn ×{' '}
                {suite.scores.dupont_roe.financial_leverage}x Lev
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Sloan Accrual Quality</div>
              <div className="kpi-value">{suite.scores.earnings_quality.sloan_accrual_ratio_pct}%</div>
              <div className="kpi-sub">{suite.scores.earnings_quality.status}</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr', gap: 10 }}>
            <div style={{ border: '1px solid var(--border-subtle)', padding: 8, background: '#06070a' }}>
              <div className="kpi-label" style={{ marginBottom: 6 }}>
                ALTMAN Z-SCORE FACTOR COMPONENTS
              </div>
              <table className="data-table">
                <tbody>
                  {Object.entries(suite.scores.altman_z.components).map(([k, v]) => (
                    <tr key={k}>
                      <td className="mono muted">{k.replace(/_/g, ' ').toUpperCase()}</td>
                      <td className="num orange" style={{ fontWeight: 700 }}>
                        {v}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ border: '1px solid var(--border-subtle)', padding: 8, background: '#06070a' }}>
              <div className="kpi-label" style={{ marginBottom: 6 }}>
                PIOTROSKI 9-POINT FUNDAMENTAL MOMENTUM CHECKLIST
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                {suite.scores.piotroski_f.checklist.map((item) => (
                  <div key={item.criterion} className="mono" style={{ fontSize: 10.5, padding: '4px 6px', background: '#0c0d12' }}>
                    <span className={item.passed ? 'pos' : 'neg'} style={{ fontWeight: 800 }}>
                      {item.passed ? '✓' : '✕'}
                    </span>{' '}
                    {item.criterion}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBSECTION 5: 6-FACTOR MACRO BETA OLS */}
      {subTab === 'MACRO_BETA' && suite && (
        <div className="section-card">
          <div className="section-title">
            <span>
              6-FACTOR CROSS-ASSET MACRO BETA OLS — {symbol} (R² = {suite.macro_betas.r_squared_pct}% · N ={' '}
              {suite.macro_betas.observations ?? '—'} DAYS)
            </span>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Macro / Credit Factor</th>
                <th className="num">OLS Beta</th>
                <th className="num">t-Statistic</th>
                <th>Statistically Sig?</th>
                <th>Standard Shock Scenario</th>
                <th className="num">Expected Stock Impact</th>
              </tr>
            </thead>
            <tbody>
              {suite.macro_betas.factors.map((f) => (
                <tr key={f.factor_id}>
                  <td style={{ fontWeight: 700 }}>{f.label}</td>
                  <td className="num cyan">{f.beta.toFixed(4)}</td>
                  <td className={`num ${f.significant ? 'orange' : 'muted'}`}>{f.t_stat}</td>
                  <td>
                    <span className={`badge ${f.significant ? 'badge-amber' : 'badge-cyan'}`}>
                      {f.significant ? 'SIGNIFICANT (|t|>=1.96)' : 'WEAK'}
                    </span>
                  </td>
                  <td className="mono muted">{f.shock_scenario}</td>
                  <td className={`num ${f.expected_stock_impact_pct >= 0 ? 'heat-pos' : 'heat-neg'}`}>
                    {f.expected_stock_impact_pct >= 0 ? '+' : ''}
                    {f.expected_stock_impact_pct}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* SUBSECTION 6: FULL 20-YEAR / MAX SEC 10-K & 10-Q ARCHIVE (WITH YEAR/QUARTER DROPDOWN FOR BACKTESTING) */}
      {subTab === 'SEC_HISTORY' && (
        <FinancialAnalysisWorkspace
          symbol={symbol}
          isActive={isActive && subTab === 'SEC_HISTORY'}
          compact
        />
      )}

      {/* SUBSECTION 7: M&A FILINGS & MERGER ARBITRAGE (MOVED FROM CHARTS) */}
      {subTab === 'MA' && (
        <FundamentalsMaDesk
          mode="MA"
          symbol={symbol}
          onNavigateModule={(m, sym) => {
            if (sym) {
              if (m === 'GP' && onOpenCharts) {
                onOpenCharts(sym)
              } else {
                onChangeSymbol(sym)
              }
            }
          }}
        />
      )}
    </div>
  )
}
