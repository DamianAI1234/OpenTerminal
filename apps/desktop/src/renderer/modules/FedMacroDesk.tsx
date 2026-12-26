import React, { useEffect, useState } from 'react'
import { BusinessCreditCycleSvg, FomcRatePathSvg, SparklineSvg } from '../components/MiniSvgCharts'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { MacroCycleIndicator, MacroCyclesPayload, terminalApi } from '../lib/api'
import { ModuleMnemonic } from '../lib/commandParser'

interface FedMacroDeskProps {
  mode: 'FOMC' | 'ECO' | 'CYCLE'
  subModeNonce?: number
  isActive?: boolean
  onOpenSymbolChart?: (symbol: string) => void
  onNavigateModule: (mnemonic: ModuleMnemonic, symbol?: string) => void
}

const ECO_CATEGORIES = ['ALL', 'CYCLES', 'CONSUMER', 'INFLATION', 'LABOR', 'GROWTH_PMI', 'FED', 'RATES', 'CREDIT'] as const
const CYCLE_PILLARS = ['ALL', 'LEADING', 'COINCIDENT', 'LAGGING', 'CREDIT'] as const

function fmtVal(ind: MacroCycleIndicator | null | undefined, digits = 2): string {
  if (!ind) return '—'
  const v = ind.latest
  if (Math.abs(v) >= 10000) return v.toLocaleString(undefined, { maximumFractionDigits: 0 })
  return v.toFixed(digits)
}

function signalBadgeClass(sig: string): string {
  if (sig === 'EXPANDING') return 'badge-green'
  if (sig === 'CONTRACTING') return 'badge-red'
  if (sig === 'WARNING') return 'badge-amber'
  return 'badge-cyan'
}

function phaseTone(phaseId: string): { border: string; bg: string; badge: string; text: string } {
  if (phaseId === 'RECESSION') {
    return {
      border: 'rgba(248, 113, 113, 0.48)',
      bg: 'rgba(248, 113, 113, 0.07)',
      badge: 'badge-red',
      text: '#f87171'
    }
  }
  if (phaseId === 'ENTERING_RECESSION' || phaseId === 'LATE_CYCLE_BOOM') {
    return {
      border: 'rgba(251, 191, 36, 0.45)',
      bg: 'rgba(251, 191, 36, 0.06)',
      badge: 'badge-amber',
      text: '#fbbf24'
    }
  }
  if (phaseId === 'EARLY_RECOVERY') {
    return {
      border: 'rgba(56, 189, 248, 0.48)',
      bg: 'rgba(56, 189, 248, 0.07)',
      badge: 'badge-cyan',
      text: '#38bdf8'
    }
  }
  return {
    border: 'rgba(46, 232, 165, 0.45)',
    bg: 'rgba(46, 232, 165, 0.065)',
    badge: 'badge-green',
    text: '#2ee8a5'
  }
}

export const FedMacroDesk: React.FC<FedMacroDeskProps> = ({
  mode,
  subModeNonce = 0,
  isActive = true,
  onOpenSymbolChart,
  onNavigateModule
}) => {
  const [activeTab, setActiveTab] = useState<'FOMC' | 'ECO' | 'CYCLE'>(mode)
  const [rStar, setRStar] = useState(1.0)
  const [piTarget, setPiTarget] = useState(2.0)
  const [fomcData, setFomcData] = useState<Awaited<ReturnType<typeof terminalApi.getFomcDashboard>> | null>(null)
  const [ecoData, setEcoData] = useState<Awaited<ReturnType<typeof terminalApi.getMacroEco>> | null>(null)
  const [cyclesData, setCyclesData] = useState<MacroCyclesPayload | null>(null)
  const [ecoFilter, setEcoFilter] = useState<string>('ALL')
  const [cyclePillar, setCyclePillar] = useState<(typeof CYCLE_PILLARS)[number]>('ALL')
  const [selectedPlaybookPhase, setSelectedPlaybookPhase] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    setActiveTab(mode)
  }, [mode, subModeNonce])

  useEffect(() => {
    if (!isActive) return
    let cancelled = false
    const force = retryKey > 0
    setLoading(true)
    setError('')
    if (activeTab === 'FOMC') {
      terminalApi
        .getFomcDashboard(rStar, piTarget, 4.2)
        .then((res) => {
          if (!cancelled) {
            setFomcData(res)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load FOMC Fed Policy dashboard')
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    } else if (activeTab === 'CYCLE') {
      terminalApi
        .getMacroCycles(force)
        .then((res) => {
          if (!cancelled) {
            setCyclesData(res)
            setSelectedPlaybookPhase((prev) => prev || res.summary.current_phase)
            setError('')
            if (force) setRetryKey(0)
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : 'Failed to load Business & Credit Cycles engine')
            if (force) setRetryKey(0)
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    } else {
      terminalApi
        .getMacroEco()
        .then((res) => {
          if (!cancelled) {
            setEcoData(res)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load FRED Macroeconomic Matrix')
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }
    return () => {
      cancelled = true
    }
  }, [isActive, activeTab, rStar, piTarget, retryKey])

  const activePlaybook = cyclesData
    ? cyclesData.sector_playbook.find((p) => p.phase_id === (selectedPlaybookPhase || cyclesData.summary.current_phase)) ||
      cyclesData.sector_playbook[0]
    : null

  const allCycleIndicators: MacroCycleIndicator[] = cyclesData
    ? [
        ...cyclesData.buckets.LEADING,
        ...cyclesData.buckets.COINCIDENT,
        ...cyclesData.buckets.LAGGING,
        ...cyclesData.buckets.CREDIT
      ]
    : []

  const visibleCycleIndicators =
    cyclePillar === 'ALL'
      ? allCycleIndicators
      : cyclesData
        ? cyclesData.buckets[cyclePillar]
        : []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Top Macro Sub-Navigation Strip */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          <button className={`terminal-btn ${activeTab === 'FOMC' ? 'active' : ''}`} onClick={() => setActiveTab('FOMC')}>
            FOMC // FED POLICY &amp; IMPLIED PATH
          </button>
          <button className={`terminal-btn ${activeTab === 'CYCLE' ? 'active' : ''}`} onClick={() => setActiveTab('CYCLE')}>
            CYCLES // BUSINESS &amp; CREDIT CYCLES
          </button>
          <button className={`terminal-btn ${activeTab === 'ECO' ? 'active' : ''}`} onClick={() => setActiveTab('ECO')}>
            ECO // MACRO MATRIX (CPI, RETAIL, PMI, SERVICES, CLI)
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {activeTab === 'CYCLE' && (
            <button
              type="button"
              className="terminal-btn"
              disabled={loading}
              onClick={() => setRetryKey((k) => k + 1)}
            >
              {loading ? 'Syncing FRED...' : '↻ Re-Sync Cycles'}
            </button>
          )}
          <button className="terminal-btn" onClick={() => onNavigateModule('EVNT', 'SPY')}>
            Run FOMC / CPI Event Study →
          </button>
        </div>
      </div>

      {loading &&
        ((activeTab === 'FOMC' && !fomcData) ||
          (activeTab === 'ECO' && !ecoData) ||
          (activeTab === 'CYCLE' && !cyclesData)) && (
          <div className="section-card mono muted" style={{ padding: 28, textAlign: 'center' }}>
            Syncing Federal Reserve, OECD CLI, Chicago Fed CFNAI, Atlanta Fed GDPNow &amp; Credit Cycle Indicators into DuckDB...
          </div>
        )}

      {!loading &&
        error &&
        ((activeTab === 'FOMC' && !fomcData) ||
          (activeTab === 'ECO' && !ecoData) ||
          (activeTab === 'CYCLE' && !cyclesData)) && (
          <WorkspaceErrorBanner
            title="Macro & Fed Engine Load Error"
            message={error}
            onRetry={() => setRetryKey((k) => k + 1)}
          />
        )}

      {/* ========================================================================
          SUB-TAB 1: FOMC // FED POLICY & IMPLIED PATH
         ======================================================================== */}
      {activeTab === 'FOMC' && fomcData && (
        <>
          {fomcData.regime && (
            <div
              className="section-card"
              style={{
                borderColor:
                  fomcData.regime.quadrant.includes('STAGFLATION') || fomcData.regime.quadrant.includes('RECESSION')
                    ? 'rgba(248, 113, 113, 0.38)'
                    : 'rgba(46, 232, 165, 0.35)',
                background:
                  fomcData.regime.quadrant.includes('STAGFLATION') || fomcData.regime.quadrant.includes('RECESSION')
                    ? 'rgba(248, 113, 113, 0.055)'
                    : 'rgba(46, 232, 165, 0.055)'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div className="mono">
                  <span
                    className={`badge ${
                      fomcData.regime.quadrant.includes('STAGFLATION') || fomcData.regime.quadrant.includes('RECESSION')
                        ? 'badge-red'
                        : 'badge-green'
                    }`}
                    style={{ marginRight: 8 }}
                  >
                    MACRO REGIME: {fomcData.regime.quadrant}
                  </span>
                  <span>
                    Growth PMI: <strong style={{ color: '#f8fafc' }}>{fomcData.regime.growth_pmi}</strong> ({fomcData.regime.growth_trend}) · CPI YoY:{' '}
                    <strong style={{ color: '#f8fafc' }}>{fomcData.regime.inflation_cpi_yoy}%</strong> ({fomcData.regime.inflation_trend}) · HY OAS:{' '}
                    <strong style={{ color: '#f8fafc' }}>{fomcData.regime.hy_oas_bps}bp</strong>
                  </span>
                </div>
                <div className="mono pos" style={{ fontSize: 10.5 }}>
                  Favored: {fomcData.regime.favored_assets.join(' · ')}
                </div>
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {fomcData.regime.desk_note}
              </div>
            </div>
          )}

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Fed Target Range</div>
              <div className="kpi-value" style={{ color: '#f8fafc' }}>{fomcData.summary.target_range}</div>
              <div className="kpi-sub">EFFR: {fomcData.summary.effr}% | SOFR: {fomcData.summary.sofr}%</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">ZQ=F Front Implied</div>
              <div className="kpi-value" style={{ color: '#f8fafc' }}>{fomcData.summary.zq_front_implied_rate}%</div>
              <div className="kpi-sub">30D Fed Funds Futures</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">2Y Treasury vs EFFR</div>
              <div className={`kpi-value ${Number(fomcData.summary.market_2y_vs_effr_bps) < 0 ? 'pos' : 'neg'}`}>
                {Number(fomcData.summary.market_2y_vs_effr_bps) > 0 ? '+' : ''}
                {fomcData.summary.market_2y_vs_effr_bps} bps
              </div>
              <div className="kpi-sub">Implies {fomcData.summary.implied_25bp_moves_12m}x 25bp moves</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Taylor Rule Model</div>
              <div className="kpi-value" style={{ color: '#f8fafc' }}>{fomcData.summary.taylor_rule_rate}%</div>
              <div className="kpi-sub">
                Stance:{' '}
                <span className={fomcData.summary.stance === 'RESTRICTIVE' ? 'neg' : 'pos'}>
                  {fomcData.summary.stance} ({Number(fomcData.summary.policy_restrictiveness_bps) > 0 ? '+' : ''}
                  {fomcData.summary.policy_restrictiveness_bps}bp)
                </span>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Net Fed Liquidity</div>
              <div className="kpi-value pos">${fomcData.liquidity.net_liquidity_b.toLocaleString()}B</div>
              <div className="kpi-sub">
                Assets ${fomcData.liquidity.fed_assets_b}B − TGA ${fomcData.liquidity.tga_balance_b}B − RRP $
                {fomcData.liquidity.on_rrp_b}B
              </div>
            </div>
          </div>

          <div className="section-card">
            <div className="section-title">
              <span>UPCOMING FOMC SCHEDULE &amp; MARKET-IMPLIED RATE CUT / HIKE TRAJECTORY</span>
              <span className="muted">Core PCE YoY: {fomcData.summary.core_pce_yoy}% | U-3: {fomcData.summary.unrate}%</span>
            </div>
            <FomcRatePathSvg
              meetings={fomcData.upcoming_meetings}
              currentEffr={Number(fomcData.summary.effr)}
            />
            <table className="data-table">
              <thead>
                <tr>
                  <th>FOMC Date</th>
                  <th className="num">Countdown</th>
                  <th>Meeting</th>
                  <th className="num">Implied Rate</th>
                  <th className="num">Cum Δ bps</th>
                  <th className="num">Cut Prob</th>
                  <th className="num">Hold Prob</th>
                  <th className="num">Hike Prob</th>
                </tr>
              </thead>
              <tbody>
                {fomcData.upcoming_meetings.map((m) => (
                  <tr key={m.meeting_date}>
                    <td className="mono" style={{ fontWeight: 600, color: '#f1f5f9' }}>
                      {m.meeting_date}
                    </td>
                    <td className="num">{m.days_away}d</td>
                    <td>{m.description}</td>
                    <td className="num cyan" style={{ fontWeight: 700 }}>
                      {m.implied_rate.toFixed(2)}%
                    </td>
                    <td className={`num ${m.cumulative_bps <= 0 ? 'pos' : 'neg'}`}>
                      {m.cumulative_bps > 0 ? '+' : ''}
                      {m.cumulative_bps.toFixed(1)} bp
                    </td>
                    <td className="num pos">{m.prob_cut_pct}%</td>
                    <td className="num muted">{m.prob_hold_pct}%</td>
                    <td className="num neg">{m.prob_hike_pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: 10 }}>
            <div className="section-card">
              <div className="section-title">
                <span>TAYLOR RULE CALIBRATION &amp; LIQUIDITY TREND</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Neutral Real Rate (r*): {rStar.toFixed(2)}%</span>
                  <input
                    type="range"
                    min="-0.5"
                    max="2.5"
                    step="0.25"
                    value={rStar}
                    onChange={(e) => setRStar(Number(e.target.value))}
                  />
                </label>
                <label className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Fed Inflation Target (π*): {piTarget.toFixed(2)}%</span>
                  <input
                    type="range"
                    min="1.5"
                    max="3.0"
                    step="0.25"
                    value={piTarget}
                    onChange={(e) => setPiTarget(Number(e.target.value))}
                  />
                </label>
                <div style={{ marginTop: 6 }}>
                  <div className="kpi-label">Net Fed Liquidity 5Y Trajectory ($B)</div>
                  <SparklineSvg
                    values={fomcData.liquidity.history.map((h) => h.net_liquidity_b)}
                    labels={fomcData.liquidity.history.map((h) => h.date)}
                    title="Net Fed Liquidity"
                    prefix="$"
                    unit="B"
                    decimals={0}
                    color="#2ee8a5"
                    width={260}
                    height={54}
                  />
                </div>
              </div>
            </div>

            <div className="section-card" style={{ maxHeight: 230, overflow: 'auto' }}>
              <div className="section-title">
                <span>HISTORICAL FOMC RATE CUT &amp; HIKE DECISIONS</span>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Action</th>
                    <th className="num">Move</th>
                    <th className="num">New Target</th>
                  </tr>
                </thead>
                <tbody>
                  {fomcData.past_decisions.map((d) => (
                    <tr key={d.event_date}>
                      <td className="mono">{d.event_date}</td>
                      <td>
                        <span className={`badge ${d.action_type === 'CUT' ? 'badge-green' : 'badge-red'}`}>
                          {d.label}
                        </span>
                      </td>
                      <td className={`num ${d.decision_bps < 0 ? 'pos' : 'neg'}`}>
                        {d.decision_bps > 0 ? '+' : ''}
                        {d.decision_bps} bp
                      </td>
                      <td className="num">{d.target_range}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ========================================================================
          SUB-TAB 2: BUSINESS CYCLE, CREDIT CYCLE, RECESSION/BOOM & SECTOR PLAYBOOK
         ======================================================================== */}
      {activeTab === 'CYCLE' && cyclesData && (() => {
        const s = cyclesData.summary
        const biz = s.business_cycle
        const crd = s.credit_cycle
        const rb = s.recession_boom
        const nw = cyclesData.nowcasts
        const tone = phaseTone(s.current_phase)

        return (
          <>
            {/* Row 1: Current Cycle Phase Verdict Banner + Business/Credit/Recession/Boom KPI Strip */}
            <div
              className="section-card"
              style={{
                borderColor: tone.border,
                background: tone.bg,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className={`badge ${tone.badge}`} style={{ fontSize: 10 }}>
                    ● CURRENT PHASE: {s.phase_title.toUpperCase()}
                  </span>
                  <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: '#f8fafc' }}>
                    {s.phase_subtitle}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {rb.matrix_label}
                </div>
              </div>

              <div className="mono" style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                <div>
                  <div className="kpi-label" style={{ marginBottom: 2 }}>Recession Risk</div>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 800,
                      color: rb.recession_probability_pct >= 55 ? '#f87171' : rb.recession_probability_pct >= 35 ? '#fbbf24' : '#2ee8a5'
                    }}
                  >
                    {rb.recession_probability_pct}%
                  </div>
                </div>
                <div style={{ width: 1, height: 28, background: 'rgba(255,255,255,0.1)' }} />
                <div>
                  <div className="kpi-label" style={{ marginBottom: 2 }}>Boom Strength</div>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 800,
                      color: rb.boom_score_pct >= 60 ? '#2ee8a5' : rb.boom_score_pct >= 40 ? '#fbbf24' : '#f87171'
                    }}
                  >
                    {rb.boom_score_pct}/100
                  </div>
                </div>
              </div>
            </div>

            {/* Row 2: 5 Core Cycle Pillars KPI Strip */}
            <div className="kpi-strip-bar">
              <div className="kpi-cell">
                <div className="kpi-label">Business Cycle Composite</div>
                <div className={`kpi-value ${biz.score >= 0 ? 'pos' : 'neg'}`}>
                  {biz.score >= 0 ? '+' : ''}
                  {biz.score.toFixed(1)} · {biz.state}
                </div>
                <div className="kpi-sub">
                  Lead {biz.leading_score >= 0 ? '+' : ''}{biz.leading_score} · Coinc {biz.coincident_score >= 0 ? '+' : ''}{biz.coincident_score} · Lag {biz.lagging_score >= 0 ? '+' : ''}{biz.lagging_score}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Credit Cycle Composite</div>
                <div className={`kpi-value ${crd.score >= 0 ? 'purple' : 'neg'}`}>
                  {crd.score >= 0 ? '+' : ''}
                  {crd.score.toFixed(1)} · {crd.state}
                </div>
                <div className="kpi-sub">
                  SLOOS {crd.sloos_tightening_pct !== null ? `${crd.sloos_tightening_pct >= 0 ? '+' : ''}${crd.sloos_tightening_pct.toFixed(1)}%` : '—'} · HY OAS {crd.hy_oas_bps !== null ? `${crd.hy_oas_bps.toFixed(0)}bp` : '—'} · NFCI {crd.nfci !== null ? crd.nfci.toFixed(2) : '—'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">OECD US CLI (Leading)</div>
                <div className={`kpi-value ${(nw.oecd_cli?.latest ?? 100) >= 100 ? 'pos' : 'amber'}`}>
                  {fmtVal(nw.oecd_cli, 2)}
                </div>
                <div className="kpi-sub">
                  100 = Trend · 3M Δ {nw.oecd_cli?.delta_3m !== null && nw.oecd_cli?.delta_3m !== undefined ? `${nw.oecd_cli.delta_3m >= 0 ? '+' : ''}${nw.oecd_cli.delta_3m.toFixed(2)}` : '—'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Chicago Fed CFNAI (3M)</div>
                <div className={`kpi-value ${(nw.cfnai_ma3?.latest ?? 0) <= -0.7 ? 'neg' : (nw.cfnai_ma3?.latest ?? 0) >= 0 ? 'pos' : 'amber'}`}>
                  {nw.cfnai_ma3 ? `${nw.cfnai_ma3.latest >= 0 ? '+' : ''}${nw.cfnai_ma3.latest.toFixed(2)}` : '—'}
                </div>
                <div className="kpi-sub">
                  Recession ≤ −0.70 · Monthly: {nw.cfnai_monthly ? `${nw.cfnai_monthly.latest >= 0 ? '+' : ''}${nw.cfnai_monthly.latest.toFixed(2)}` : '—'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Atlanta Fed GDPNow</div>
                <div className={`kpi-value ${(nw.gdp_now?.latest ?? 0) >= 2 ? 'pos' : (nw.gdp_now?.latest ?? 0) < 0 ? 'neg' : 'amber'}`}>
                  {nw.gdp_now ? `${nw.gdp_now.latest >= 0 ? '+' : ''}${nw.gdp_now.latest.toFixed(2)}%` : '—'}
                </div>
                <div className="kpi-sub">
                  Real-time Qtr SAAR · {nw.gdp_now?.period_date || 'Latest'}
                </div>
              </div>
            </div>

            {/* Row 3: Consumer Spending, Confidence, Services/Mfg PMI & Inflation Gauges */}
            <div className="kpi-strip-bar">
              <div className="kpi-cell">
                <div className="kpi-label">Real Retail Sales (YoY)</div>
                <div className={`kpi-value ${(nw.retail_sales_real?.yoy ?? 0) >= 0 ? 'pos' : 'neg'}`}>
                  {nw.retail_sales_real?.yoy !== null && nw.retail_sales_real?.yoy !== undefined
                    ? `${nw.retail_sales_real.yoy >= 0 ? '+' : ''}${nw.retail_sales_real.yoy.toFixed(2)}%`
                    : '—'}
                </div>
                <div className="kpi-sub">
                  Nominal Retail YoY: {nw.retail_sales_nom?.yoy !== null && nw.retail_sales_nom?.yoy !== undefined ? `${nw.retail_sales_nom.yoy >= 0 ? '+' : ''}${nw.retail_sales_nom.yoy.toFixed(2)}%` : '—'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Consumer Confidence</div>
                <div className="kpi-value" style={{ color: '#f8fafc' }}>
                  {fmtVal(nw.consumer_confidence, 1)}
                </div>
                <div className="kpi-sub">
                  UMich Sentiment · OECD Conf: {fmtVal(nw.oecd_consumer_conf, 2)}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">ISM Services PMI Proxy</div>
                <div className={`kpi-value ${(nw.ism_services?.latest ?? 50) >= 50 ? 'pos' : 'neg'}`}>
                  {fmtVal(nw.ism_services, 1)}
                </div>
                <div className="kpi-sub">
                  &gt; 50 = Expansion (~70% of US GDP)
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Manufacturing PMI Proxy</div>
                <div className={`kpi-value ${(nw.mfg_pmi?.latest ?? 50) >= 50 ? 'pos' : 'amber'}`}>
                  {fmtVal(nw.mfg_pmi, 1)}
                </div>
                <div className="kpi-sub">
                  Empire / Philly / Dallas Composite
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Headline / Core CPI YoY</div>
                <div className={`kpi-value ${(nw.cpi?.yoy ?? 2.5) >= 3.3 ? 'neg' : 'cyan'}`}>
                  {nw.cpi?.yoy !== null && nw.cpi?.yoy !== undefined ? `${nw.cpi.yoy.toFixed(2)}%` : '—'} /{' '}
                  {nw.core_cpi?.yoy !== null && nw.core_cpi?.yoy !== undefined ? `${nw.core_cpi.yoy.toFixed(2)}%` : '—'}
                </div>
                <div className="kpi-sub">
                  Lagging inflation pressure · Target 2.0%
                </div>
              </div>
            </div>

            {/* Row 4: 10Y Business vs Credit Cycle Chart + Fact-Checked 2x2 Matrix & Hard Recession Triggers */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 10 }}>
              <div className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="section-title" style={{ marginBottom: 0 }}>
                  <span>10-YEAR BUSINESS CYCLE vs CREDIT CYCLE TRAJECTORY</span>
                  <span className="mono" style={{ fontSize: 9.5, fontWeight: 500 }}>
                    <span className="pos">━ Business Cycle</span> &nbsp; <span className="purple">━ Credit Cycle</span> &nbsp;{' '}
                    <span className="neg">■ Dual Contraction</span>
                  </span>
                </div>
                <BusinessCreditCycleSvg history={cyclesData.history} />

                {/* Hard NBER / Federal Reserve Recession Trigger Checklist */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 6,
                    marginTop: 2
                  }}
                >
                  {rb.hard_triggers.map((tr) => (
                    <div
                      key={tr.label}
                      className="mono"
                      style={{
                        padding: '6px 8px',
                        borderRadius: 7,
                        background: tr.triggered ? 'rgba(248, 113, 113, 0.1)' : '#07090d',
                        border: `1px solid ${tr.triggered ? 'rgba(248, 113, 113, 0.45)' : 'var(--border-subtle)'}`,
                        fontSize: 10
                      }}
                    >
                      <div className="muted" style={{ fontSize: 8.5, marginBottom: 2 }}>
                        {tr.label}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong className={tr.triggered ? 'neg' : 'pos'}>{tr.value}</strong>
                        <span style={{ fontSize: 8.5, color: tr.triggered ? '#f87171' : '#64748b' }}>
                          {tr.triggered ? 'TRIGGERED' : tr.threshold}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 2x2 Credit Cycle x Business Cycle Recession & Boom Matrix + Fact Check */}
              <div className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="section-title" style={{ marginBottom: 0 }}>
                  <span>RECESSION &amp; BOOM MATRIX (BUSINESS × CREDIT CYCLE)</span>
                  <span className="badge badge-cyan" style={{ fontSize: 9 }}>FACT-CHECKED</span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  {cyclesData.matrix_2x2.map((cell) => {
                    const accentCol =
                      cell.tone === 'green'
                        ? '#2ee8a5'
                        : cell.tone === 'amber'
                          ? '#fbbf24'
                          : cell.tone === 'cyan'
                            ? '#38bdf8'
                            : '#f87171'
                    const bgCol = cell.is_active
                      ? cell.tone === 'green'
                        ? 'rgba(46, 232, 165, 0.1)'
                        : cell.tone === 'amber'
                          ? 'rgba(251, 191, 36, 0.1)'
                          : cell.tone === 'cyan'
                            ? 'rgba(56, 189, 248, 0.1)'
                            : 'rgba(248, 113, 113, 0.12)'
                      : '#07090d'
                    return (
                      <div
                        key={cell.id}
                        style={{
                          padding: '9px 10px',
                          borderRadius: 8,
                          background: bgCol,
                          border: cell.is_active ? `1.5px solid ${accentCol}` : '1px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                          <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: accentCol }}>
                            {cell.title}
                          </span>
                          {cell.is_active && (
                            <span className="badge badge-green" style={{ fontSize: 8, padding: '1px 5px' }}>
                              NOW
                            </span>
                          )}
                        </div>
                        <div className="mono muted" style={{ fontSize: 9 }}>
                          Biz: <strong style={{ color: '#e2e8f0' }}>{cell.business_state}</strong> · Credit:{' '}
                          <strong style={{ color: '#e2e8f0' }}>{cell.credit_state}</strong>
                        </div>
                        <div className="muted" style={{ fontSize: 10, lineHeight: 1.4 }}>
                          {cell.summary}
                        </div>
                        <div className="mono" style={{ fontSize: 9, color: '#64748b', marginTop: 'auto' }}>
                          History: {cell.examples}
                        </div>
                      </div>
                    )
                  })}
                </div>

                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 7,
                    background: 'rgba(56, 189, 248, 0.06)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    fontSize: 10.5,
                    lineHeight: 1.45,
                    color: '#cbd5e1'
                  }}
                >
                  <strong className="cyan">Economic Fact-Check:</strong> {rb.fact_check_note}
                </div>
              </div>
            </div>

            {/* Row 5: Cycle-Phase Sector & Company Playbook (Recession, Recovery, Booms — Clickable Tickers!) */}
            <div className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="section-title" style={{ marginBottom: 0, flexWrap: 'wrap' }}>
                <span>SECTOR &amp; COMPANY CYCLE ROTATION PLAYBOOK (HISTORICAL NBER &amp; FIDELITY FRAMEWORK)</span>
                <span className="muted mono" style={{ fontSize: 9.5 }}>Click any phase to inspect · Click any ticker to open Chart</span>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {cyclesData.sector_playbook.map((ph) => {
                  const isSel = activePlaybook?.phase_id === ph.phase_id
                  return (
                    <button
                      key={ph.phase_id}
                      type="button"
                      className={`terminal-btn ${isSel ? 'active' : ''}`}
                      onClick={() => setSelectedPlaybookPhase(ph.phase_id)}
                    >
                      {ph.is_current && <span style={{ color: '#2ee8a5' }}>●</span>}
                      {ph.title}
                      {ph.is_current && <span className="badge badge-green" style={{ fontSize: 8, marginLeft: 3 }}>CURRENT</span>}
                    </button>
                  )
                })}
              </div>

              {activePlaybook && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 10,
                      padding: '9px 11px',
                      borderRadius: 8,
                      background: '#07090d',
                      border: '1px solid var(--border-subtle)'
                    }}
                  >
                    <div>
                      <div className="kpi-label">Business Cycle Backdrop ({activePlaybook.cycle_combo})</div>
                      <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.45 }}>
                        {activePlaybook.macro_backdrop}
                      </div>
                    </div>
                    <div>
                      <div className="kpi-label">Credit Cycle Backdrop</div>
                      <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.45 }}>
                        {activePlaybook.credit_backdrop}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
                    {activePlaybook.winning_sectors.map((sec) => (
                      <div
                        key={sec.sector}
                        style={{
                          padding: '10px 11px',
                          borderRadius: 8,
                          background: 'rgba(46, 232, 165, 0.045)',
                          border: '1px solid rgba(46, 232, 165, 0.22)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 12, color: '#2ee8a5' }}>
                          ▲ {sec.sector}
                        </div>
                        <div style={{ fontSize: 11, color: '#cbd5e1', lineHeight: 1.45 }}>
                          {sec.rationale}
                        </div>
                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 4 }}>
                          {sec.tickers.map((tk) => (
                            <button
                              key={tk.symbol}
                              type="button"
                              className="terminal-btn mono"
                              style={{ padding: '2px 8px', fontSize: 10 }}
                              title={`Open ${tk.symbol} (${tk.name}) in Charts`}
                              onClick={() => onOpenSymbolChart?.(tk.symbol)}
                            >
                              <strong style={{ color: '#f8fafc' }}>{tk.symbol}</strong>
                              <span className="muted" style={{ fontSize: 9.5 }}>{tk.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'rgba(248, 113, 113, 0.05)',
                      border: '1px solid rgba(248, 113, 113, 0.22)',
                      fontSize: 11
                    }}
                  >
                    <div>
                      <strong className="neg">Underweight / Avoid in {activePlaybook.title}:</strong>{' '}
                      <span className="muted">{activePlaybook.lagging_sectors.join(' · ')}</span>
                    </div>
                    <div className="muted" style={{ fontSize: 10.5 }}>
                      {activePlaybook.historical_note}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Row 6: Full Leading / Coincident / Lagging / Credit Cycle Indicators Table */}
            <div className="section-card" style={{ overflowX: 'auto' }}>
              <div className="section-title" style={{ flexWrap: 'wrap' }}>
                <span>LEADING, COINCIDENT, LAGGING &amp; CREDIT CYCLE INDICATORS ({visibleCycleIndicators.length} LIVE SERIES)</span>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {CYCLE_PILLARS.map((pl) => {
                    const sc =
                      pl === 'LEADING'
                        ? biz.leading_score
                        : pl === 'COINCIDENT'
                          ? biz.coincident_score
                          : pl === 'LAGGING'
                            ? biz.lagging_score
                            : pl === 'CREDIT'
                              ? crd.score
                              : null
                    return (
                      <button
                        key={pl}
                        type="button"
                        className={`terminal-btn ${cyclePillar === pl ? 'active' : ''}`}
                        style={{ fontSize: 10 }}
                        onClick={() => setCyclePillar(pl)}
                      >
                        {pl === 'CREDIT' ? 'CREDIT CYCLE' : pl}
                        {sc !== null && (
                          <span className="mono" style={{ opacity: 0.85 }}>
                            ({sc >= 0 ? '+' : ''}{sc.toFixed(0)})
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              <table className="data-table">
                <thead>
                  <tr>
                    <th>Pillar</th>
                    <th>Indicator</th>
                    <th>Period</th>
                    <th className="num">Latest</th>
                    <th className="num">Prior</th>
                    <th className="num">YoY %</th>
                    <th className="num">Signal / Score</th>
                    <th>24-Obs Trend</th>
                    <th>Institutional Rule / Threshold</th>
                    <th className="num">Overlay</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleCycleIndicators.map((ind) => (
                    <tr key={`${ind.bucket}-${ind.series_id}`}>
                      <td>
                        <span
                          className={`badge ${
                            ind.bucket === 'LEADING'
                              ? 'badge-cyan'
                              : ind.bucket === 'COINCIDENT'
                                ? 'badge-green'
                                : ind.bucket === 'CREDIT'
                                  ? 'badge-purple'
                                  : 'badge-amber'
                          }`}
                          style={{ fontSize: 8.5 }}
                        >
                          {ind.bucket}
                        </span>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600, color: '#f1f5f9' }}>{ind.name}</div>
                        <div className="mono muted" style={{ fontSize: 9.5 }}>
                          {ind.series_id} ({ind.units})
                        </div>
                      </td>
                      <td className="mono muted">{ind.period_date}</td>
                      <td className="num" style={{ fontWeight: 700, color: '#f8fafc' }}>
                        {ind.latest.toLocaleString()}
                      </td>
                      <td className="num muted">{ind.prior.toLocaleString()}</td>
                      <td className={`num ${ind.yoy !== null ? (ind.yoy >= 0 ? 'pos' : 'neg') : 'muted'}`}>
                        {ind.yoy !== null ? `${ind.yoy > 0 ? '+' : ''}${ind.yoy.toFixed(2)}%` : '—'}
                      </td>
                      <td className="num">
                        <span className={`badge ${signalBadgeClass(ind.signal)}`}>
                          {ind.signal} ({ind.score >= 0 ? '+' : ''}{ind.score.toFixed(0)})
                        </span>
                      </td>
                      <td>
                        <SparklineSvg
                          values={ind.sparkline.map((sp) => sp.value)}
                          labels={ind.sparkline.map((sp) => sp.date)}
                          title={`${ind.name} (${ind.series_id})`}
                          unit={ind.units === '%' ? '%' : ind.units ? ` ${ind.units}` : ''}
                          decimals={2}
                          color={ind.score >= 15 ? '#2ee8a5' : ind.score <= -20 ? '#f87171' : '#38bdf8'}
                        />
                      </td>
                      <td className="muted" style={{ fontSize: 10.5, maxWidth: 280 }}>
                        {ind.benchmark_note}
                      </td>
                      <td className="num">
                        <button
                          className="terminal-btn"
                          style={{ padding: '2px 7px', fontSize: 9.5 }}
                          onClick={() => onNavigateModule('OVRL', 'SPY')}
                        >
                          OVRL
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )
      })()}

      {/* ========================================================================
          SUB-TAB 3: ECO // FULL MACROECONOMIC RELEASE & REGIME MATRIX
         ======================================================================== */}
      {activeTab === 'ECO' && ecoData && (
        <div className="section-card">
          <div className="section-title">
            <span>MACROECONOMIC RELEASE &amp; REGIME MATRIX (POINT-IN-TIME ALIGNED)</span>
            <span className="muted">{ecoData.indicators.length} SERIES</span>
          </div>

          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
            {ECO_CATEGORIES.map((cat) => (
              <button
                key={cat}
                className={`terminal-btn ${ecoFilter === cat ? 'active' : ''}`}
                onClick={() => setEcoFilter(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Indicator</th>
                <th>Category</th>
                <th>Period</th>
                <th className="num">Latest</th>
                <th className="num">Prior</th>
                <th className="num">YoY</th>
                <th className="num">3M Ann</th>
                <th className="num">2Y Z-Score</th>
                <th>24-Obs Trend</th>
                <th className="num">Overlay</th>
              </tr>
            </thead>
            <tbody>
              {ecoData.indicators
                .filter((ind) => ecoFilter === 'ALL' || ind.category === ecoFilter)
                .map((ind) => {
                  const z = ind.zscore_2y
                  const zBadge =
                    Math.abs(z) >= 1.5 ? (z > 0 ? 'badge-red' : 'badge-green') : 'badge-cyan'
                  return (
                    <tr key={ind.series_id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{ind.name}</div>
                        <div className="mono muted" style={{ fontSize: 9.5 }}>
                          {ind.series_id} ({ind.units})
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-amber">{ind.category}</span>
                      </td>
                      <td className="mono muted">{ind.period_date}</td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        {ind.latest.toLocaleString()}
                      </td>
                      <td className="num muted">{ind.prior.toLocaleString()}</td>
                      <td className="num">
                        {ind.yoy !== null ? `${ind.yoy > 0 ? '+' : ''}${ind.yoy.toFixed(2)}%` : '—'}
                      </td>
                      <td className="num muted">
                        {ind.ann_3m !== null ? `${ind.ann_3m > 0 ? '+' : ''}${ind.ann_3m.toFixed(2)}%` : '—'}
                      </td>
                      <td className="num">
                        <span className={`badge ${zBadge}`}>{z > 0 ? `+${z.toFixed(2)}σ` : `${z.toFixed(2)}σ`}</span>
                      </td>
                      <td>
                        <SparklineSvg
                          values={ind.sparkline.map((s) => s.value)}
                          labels={ind.sparkline.map((s) => s.date)}
                          title={`${ind.name} (${ind.series_id})`}
                          unit={ind.units === '%' ? '%' : ind.units ? ` ${ind.units}` : ''}
                          decimals={2}
                          color={z > 1 ? '#fbbf24' : '#38bdf8'}
                        />
                      </td>
                      <td className="num">
                        <button
                          className="terminal-btn"
                          style={{ padding: '1px 6px', fontSize: 10 }}
                          onClick={() => onNavigateModule('OVRL', 'SPY')}
                        >
                          OVRL
                        </button>
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
