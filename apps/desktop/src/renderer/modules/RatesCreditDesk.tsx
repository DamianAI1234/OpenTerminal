import React, { useEffect, useState } from 'react'
import { SparklineSvg, YieldCurveComparisonSvg } from '../components/MiniSvgCharts'
import { terminalApi } from '../lib/api'
import { ModuleMnemonic } from '../lib/commandParser'

interface RatesCreditDeskProps {
  mode: 'YCRV' | 'CRDT'
  onNavigateModule: (mnemonic: ModuleMnemonic, symbol?: string) => void
}

export const RatesCreditDesk: React.FC<RatesCreditDeskProps> = ({ mode, onNavigateModule }) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof terminalApi.getRatesCreditOverview>> | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    terminalApi
      .getRatesCreditOverview()
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [mode])

  if (loading && !data) {
    return (
      <div className="section-card mono muted" style={{ padding: 24, textAlign: 'center' }}>
        Loading US Treasury Yield Curve & ICE BofA Corporate Credit OAS Spreads...
      </div>
    )
  }

  if (!data) return null

  const lastVal = (key: string): number | null => {
    const arr = data.history[key]
    return arr && arr.length ? arr[arr.length - 1].value : null
  }

  const s2s10s = lastVal('spread_2s10s')
  const s3m10y = lastVal('spread_3m10y')
  const real10 = lastVal('real_yield_10y')
  const be10 = lastVal('breakeven_10y')
  const hyOas = lastVal('hy_oas')
  const igOas = lastVal('ig_oas')
  const cccOas = lastVal('ccc_oas')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">2s10s Curve Spread</div>
          <div className={`kpi-value ${(s2s10s ?? 0) < 0 ? 'neg' : 'pos'}`}>
            {s2s10s !== null ? `${(s2s10s * 100).toFixed(0)} bps` : '—'}
          </div>
          <div className="kpi-sub">{(s2s10s ?? 0) < 0 ? 'INVERTED' : 'POSITIVE SLOPE'}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">3m10y Fed Recession Gauge</div>
          <div className={`kpi-value ${(s3m10y ?? 0) < 0 ? 'neg' : 'pos'}`}>
            {s3m10y !== null ? `${(s3m10y * 100).toFixed(0)} bps` : '—'}
          </div>
          <div className="kpi-sub">10Y minus 3M Bill</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">10Y Real Yield (TIPS)</div>
          <div className="kpi-value cyan">{real10 !== null ? `${real10.toFixed(2)}%` : '—'}</div>
          <div className="kpi-sub">10Y Breakeven: {be10 !== null ? `${be10.toFixed(2)}%` : '—'}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">US High Yield OAS</div>
          <div className={`kpi-value ${(hyOas ?? 0) > 4.5 ? 'neg' : 'amber'}`}>
            {hyOas !== null ? `${(hyOas * 100).toFixed(0)} bps` : '—'}
          </div>
          <div className="kpi-sub">({hyOas?.toFixed(2)}% over Treasuries)</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">US Inv Grade OAS</div>
          <div className="kpi-value">{igOas !== null ? `${(igOas * 100).toFixed(0)} bps` : '—'}</div>
          <div className="kpi-sub">CCC Distress: {cccOas !== null ? `${(cccOas * 100).toFixed(0)} bps` : '—'}</div>
        </div>
      </div>

      {/* Dynamic US Treasury Yield Curve Historical Comparison */}
      <div className="section-card">
        <div className="section-title">
          <span>US TREASURY PAR YIELD CURVE (1M – 30Y HISTORICAL COMPARISON)</span>
          <span className="mono" style={{ fontSize: 10 }}>
            <span className="amber">━ Current ({data.dates.current})</span> &nbsp;
            <span className="cyan">━ 1M Ago ({data.dates.ago_1m})</span> &nbsp;
            <span className="muted">┅ 1Y Ago ({data.dates.ago_1y})</span>
          </span>
        </div>
        <YieldCurveComparisonSvg points={data.curve} />

        <table className="data-table" style={{ marginTop: 6 }}>
          <thead>
            <tr>
              <th>Tenor</th>
              <th className="num">Current %</th>
              <th className="num">1W Ago %</th>
              <th className="num">1M Ago %</th>
              <th className="num">1Y Ago %</th>
              <th className="num">1M Δ (bps)</th>
              <th className="num">1Y Δ (bps)</th>
            </tr>
          </thead>
          <tbody>
            {data.curve.map((c) => {
              const d1m = c.current !== null && c.ago_1m !== null ? (c.current - c.ago_1m) * 100 : null
              const d1y = c.current !== null && c.ago_1y !== null ? (c.current - c.ago_1y) * 100 : null
              return (
                <tr key={c.tenor}>
                  <td className="mono amber" style={{ fontWeight: 700 }}>
                    US {c.tenor}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {c.current?.toFixed(2)}%
                  </td>
                  <td className="num muted">{c.ago_1w?.toFixed(2)}%</td>
                  <td className="num">{c.ago_1m?.toFixed(2)}%</td>
                  <td className="num muted">{c.ago_1y?.toFixed(2)}%</td>
                  <td className={`num ${(d1m ?? 0) >= 0 ? 'neg' : 'pos'}`}>
                    {d1m !== null ? `${d1m >= 0 ? '+' : ''}${d1m.toFixed(1)}` : '—'}
                  </td>
                  <td className={`num ${(d1y ?? 0) >= 0 ? 'neg' : 'pos'}`}>
                    {d1y !== null ? `${d1y >= 0 ? '+' : ''}${d1y.toFixed(1)}` : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Corporate Credit Markets OAS & Live Credit ETFs */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 8 }}>
        <div className="section-card">
          <div className="section-title">
            <span>CORPORATE CREDIT OPTION-ADJUSTED SPREADS (3Y TREND)</span>
            <button className="terminal-btn" style={{ fontSize: 10, padding: '1px 6px' }} onClick={() => onNavigateModule('OVRL', 'SPY')}>
              Overlay Credit on S&P 500 →
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[
              { label: 'ICE BofA High Yield OAS (BAMLH0A0HYM2)', key: 'hy_oas', color: '#ff3b5c' },
              { label: 'ICE BofA Inv Grade OAS (BAMLC0A0CM)', key: 'ig_oas', color: '#00d2ff' },
              { label: 'ICE BofA CCC Distressed OAS (BAMLH0A3HYC)', key: 'ccc_oas', color: '#ffb000' }
            ].map((row) => {
              const pts = data.history[row.key] || []
              const cur = pts.length ? pts[pts.length - 1].value : null
              return (
                <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{row.label}</div>
                    <div className="mono muted" style={{ fontSize: 10 }}>
                      Current: {cur !== null ? `${(cur * 100).toFixed(0)} bps (${cur.toFixed(2)}%)` : '—'}
                    </div>
                  </div>
                  <SparklineSvg values={pts.slice(-180).map((p) => p.value)} color={row.color} width={150} height={32} />
                </div>
              )
            })}
          </div>
        </div>

        <div className="section-card">
          <div className="section-title">
            <span>LIVE FIXED INCOME & CREDIT BENCHMARK ETFS</span>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>ETF</th>
                <th>Benchmark</th>
                <th className="num">Price</th>
                <th className="num">Chg %</th>
              </tr>
            </thead>
            <tbody>
              {data.credit_etfs.map((q) => (
                <tr key={q.symbol} style={{ cursor: 'pointer' }} onClick={() => onNavigateModule('GP', q.symbol)}>
                  <td className="mono cyan" style={{ fontWeight: 700 }}>
                    {q.symbol}
                  </td>
                  <td>{q.name}</td>
                  <td className="num">{q.price.toFixed(2)}</td>
                  <td className={`num ${q.change_pct >= 0 ? 'pos' : 'neg'}`}>
                    {q.change_pct >= 0 ? '+' : ''}
                    {q.change_pct.toFixed(2)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
