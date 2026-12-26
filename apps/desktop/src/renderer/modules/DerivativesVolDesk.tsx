import React, { useEffect, useState } from 'react'
import { terminalApi } from '../lib/api'
import { ModuleMnemonic } from '../lib/commandParser'

interface DerivativesVolDeskProps {
  mode: 'OMON' | 'VOL'
  symbol: string
  onNavigateModule: (mnemonic: ModuleMnemonic, symbol?: string) => void
}

export const DerivativesVolDesk: React.FC<DerivativesVolDeskProps> = ({ mode, symbol, onNavigateModule }) => {
  const [activeTab, setActiveTab] = useState<'OMON' | 'VOL'>(mode)
  const [selectedExp, setSelectedExp] = useState<string>('')
  const [chainData, setChainData] = useState<Awaited<ReturnType<typeof terminalApi.getOptionsChain>> | null>(null)
  const [volData, setVolData] = useState<Awaited<ReturnType<typeof terminalApi.getVolRegime>> | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setActiveTab(mode)
  }, [mode])

  useEffect(() => {
    setSelectedExp('')
  }, [symbol])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    Promise.all([
      terminalApi.getOptionsChain(symbol, selectedExp || undefined),
      terminalApi.getVolRegime()
    ])
      .then(([chainRes, volRes]) => {
        if (!cancelled) {
          setChainData(chainRes)
          setVolData(volRes)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [symbol, selectedExp])

  const maxAbsGex =
    chainData && chainData.strike_profile.length
      ? Math.max(...chainData.strike_profile.map((p) => Math.abs(p.net_gex_m)), 0.01)
      : 1

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 5 }}>
          <button className={`terminal-btn ${activeTab === 'OMON' ? 'active' : ''}`} onClick={() => setActiveTab('OMON')}>
            OMON // {symbol} OPTIONS CHAIN, GREEKS & NET GEX
          </button>
          <button className={`terminal-btn ${activeTab === 'VOL' ? 'active' : ''}`} onClick={() => setActiveTab('VOL')}>
            VOL // VIX TERM STRUCTURE & CBOE SKEW
          </button>
        </div>
        <button className="terminal-btn" onClick={() => onNavigateModule('OVRL', symbol)}>
          Overlay Vol on {symbol} →
        </button>
      </div>

      {loading && !chainData && (
        <div className="section-card mono muted" style={{ padding: 24, textAlign: 'center' }}>
          Computing Black-Scholes Greeks (Δ, Γ, Θ, V), IV Skew & Dealer Net GEX for {symbol}...
        </div>
      )}

      {chainData && activeTab === 'OMON' && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">{chainData.symbol} Spot / DTE</div>
              <div className="kpi-value cyan">${chainData.spot.toFixed(2)}</div>
              <div className="kpi-sub">
                Exp {chainData.expiration} ({chainData.dte} DTE)
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">ATM Implied vs 20D RV</div>
              <div className="kpi-value amber">{chainData.summary.atm_iv_pct.toFixed(1)}% IV</div>
              <div className="kpi-sub">
                20D RV: {chainData.summary.realized_vol_20d_pct.toFixed(1)}% (VRP{' '}
                {chainData.summary.variance_risk_premium_pct >= 0 ? '+' : ''}
                {chainData.summary.variance_risk_premium_pct.toFixed(1)}%)
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Call Wall / Put Wall</div>
              <div className="kpi-value">
                <span className="pos">{chainData.summary.call_wall_strike}</span> /{' '}
                <span className="neg">{chainData.summary.put_wall_strike}</span>
              </div>
              <div className="kpi-sub">P/C OI Ratio: {chainData.summary.put_call_oi_ratio}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Total Dealer Net GEX</div>
              <div className={`kpi-value ${chainData.summary.net_gex_total_m >= 0 ? 'pos' : 'neg'}`}>
                {chainData.summary.net_gex_total_m >= 0 ? '+' : ''}${chainData.summary.net_gex_total_m.toFixed(1)}M
              </div>
              <div className="kpi-sub">{chainData.summary.gamma_regime.replace(/_/g, ' ')}</div>
            </div>
          </div>

          {/* Expiration Bar + Net GEX Strike Bar Profile */}
          <div className="section-card">
            <div className="section-title">
              <span>EXPIRATION SELECTOR & DEALER NET GAMMA EXPOSURE (GEX) BY STRIKE</span>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
              {chainData.available_expirations.map((exp) => (
                <button
                  key={exp}
                  className={`terminal-btn ${exp === chainData.expiration ? 'active' : ''}`}
                  onClick={() => setSelectedExp(exp)}
                >
                  {exp}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(30px, 1fr))', gap: 3, alignItems: 'end', height: 92, padding: '6px 4px', background: '#070b12', borderRadius: 3 }}>
              {chainData.strike_profile.slice(0, 28).map((sp) => {
                const pct = Math.min(100, (Math.abs(sp.net_gex_m) / maxAbsGex) * 100)
                const isPos = sp.net_gex_m >= 0
                return (
                  <div
                    key={sp.strike}
                    title={`Strike ${sp.strike}: Net GEX $${sp.net_gex_m}M | Call OI ${sp.call_oi} | Put OI ${sp.put_oi}`}
                    style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}
                  >
                    <div
                      style={{
                        width: '100%',
                        height: `${Math.max(4, pct * 0.65)}px`,
                        background: isPos ? '#00e676' : '#ff3b5c',
                        borderRadius: 1
                      }}
                    />
                    <span className="mono muted" style={{ fontSize: 8.5 }}>
                      {sp.strike}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Straddle Options Chain Table */}
          <div className="section-card" style={{ maxHeight: 350, overflow: 'auto' }}>
            <div className="section-title">
              <span>STRADDLE OPTIONS MONITOR (CALLS | STRIKE | PUTS)</span>
              <span className="muted">SPOT ${chainData.spot.toFixed(2)}</span>
            </div>
            <table className="data-table">
              <thead>
                <tr>
                  <th className="num">C OI</th>
                  <th className="num">C Δ</th>
                  <th className="num">C IV%</th>
                  <th className="num">C Bid/Ask</th>
                  <th className="num" style={{ textAlign: 'center', color: '#ffb000' }}>
                    STRIKE
                  </th>
                  <th className="num">P Bid/Ask</th>
                  <th className="num">P IV%</th>
                  <th className="num">P Δ</th>
                  <th className="num">P OI</th>
                  <th className="num">Net GEX ($M)</th>
                </tr>
              </thead>
              <tbody>
                {chainData.chain.map((r) => {
                  const k = Number(r.strike)
                  const isAtm = Math.abs(k - chainData.spot) / chainData.spot < 0.008
                  return (
                    <tr key={k} style={{ background: isAtm ? 'rgba(255, 176, 0, 0.12)' : undefined }}>
                      <td className="num muted">{r.call_oi?.toLocaleString()}</td>
                      <td className="num pos">{r.call_delta?.toFixed(2) ?? '—'}</td>
                      <td className="num">{r.call_iv ? `${r.call_iv.toFixed(1)}%` : '—'}</td>
                      <td className="num">
                        {r.call_bid?.toFixed(2)} / {r.call_ask?.toFixed(2)}
                      </td>
                      <td className="num amber" style={{ textAlign: 'center', fontWeight: 800 }}>
                        {k.toFixed(1)}
                      </td>
                      <td className="num">
                        {r.put_bid?.toFixed(2)} / {r.put_ask?.toFixed(2)}
                      </td>
                      <td className="num">{r.put_iv ? `${r.put_iv.toFixed(1)}%` : '—'}</td>
                      <td className="num neg">{r.put_delta?.toFixed(2) ?? '—'}</td>
                      <td className="num muted">{r.put_oi?.toLocaleString()}</td>
                      <td className={`num ${(r.net_gex_m ?? 0) >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                        {(r.net_gex_m ?? 0) >= 0 ? '+' : ''}
                        {r.net_gex_m?.toFixed(2)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {volData && activeTab === 'VOL' && (
        <div className="section-card">
          <div className="section-title">
            <span>CBOE VIX TERM STRUCTURE & TAIL-RISK REGIME</span>
            <span className={`badge ${volData.regime === 'CONTANGO_NORMAL' ? 'badge-green' : 'badge-red'}`}>
              {volData.regime}
            </span>
          </div>

          <div className="kpi-grid" style={{ marginBottom: 12 }}>
            <div className="kpi-card">
              <div className="kpi-label">VIX / VIX3M Ratio</div>
              <div className={`kpi-value ${(volData.ratio_vix_vix3m ?? 0) > 1 ? 'neg' : 'pos'}`}>
                {volData.ratio_vix_vix3m?.toFixed(3) ?? '—'}x
              </div>
              <div className="kpi-sub">&gt; 1.00 = Backwardation Stress</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">VIX9D / VIX Ratio</div>
              <div className={`kpi-value ${(volData.ratio_vix9d_vix ?? 0) > 1.05 ? 'amber' : 'cyan'}`}>
                {volData.ratio_vix9d_vix?.toFixed(3) ?? '—'}x
              </div>
              <div className="kpi-sub">Short-Dated FOMC/CPI Event Vol</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">CBOE VVIX (Vol of Vol)</div>
              <div className="kpi-value">{volData.vvix?.toFixed(2) ?? '—'}</div>
              <div className="kpi-sub">Convexity Demand</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">CBOE SKEW Index</div>
              <div className="kpi-value amber">{volData.skew?.toFixed(2) ?? '—'}</div>
              <div className="kpi-sub">OTM Put Tail-Risk Pricing</div>
            </div>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Tenor</th>
                <th>Index Symbol</th>
                <th className="num">Implied Vol Level</th>
                <th className="num">Chart</th>
              </tr>
            </thead>
            <tbody>
              {volData.term_curve.map((tc) => (
                <tr key={tc.symbol}>
                  <td className="mono amber" style={{ fontWeight: 700 }}>
                    {tc.tenor}
                  </td>
                  <td className="mono cyan">{tc.symbol}</td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {tc.value !== null ? tc.value.toFixed(2) : '—'}
                  </td>
                  <td className="num">
                    <button className="terminal-btn" style={{ fontSize: 10, padding: '1px 6px' }} onClick={() => onNavigateModule('GP', tc.symbol)}>
                      GP
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
