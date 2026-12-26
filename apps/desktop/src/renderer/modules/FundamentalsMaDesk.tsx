import React, { useEffect, useState } from 'react'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'
import { ModuleMnemonic } from '../lib/commandParser'

interface FundamentalsMaDeskProps {
  mode: 'FA' | 'MA'
  symbol: string
  onNavigateModule: (mnemonic: ModuleMnemonic, symbol?: string) => void
}

function fmtLargeUsd(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—'
  const n = Number(val)
  if (!Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
  return `$${n.toLocaleString()}`
}

export const FundamentalsMaDesk: React.FC<FundamentalsMaDeskProps> = ({ mode, symbol, onNavigateModule }) => {
  const [activeTab, setActiveTab] = useState<'FA' | 'MA'>(mode)
  const [periodMode, setPeriodMode] = useState<'ANNUAL' | 'QUARTERLY'>('ANNUAL')
  const [faData, setFaData] = useState<Awaited<ReturnType<typeof terminalApi.getCompanyFundamentals>> | null>(null)
  const [maData, setMaData] = useState<Awaited<ReturnType<typeof terminalApi.getMaDesk>> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [showAddDeal, setShowAddDeal] = useState(false)
  const [newDeal, setNewDeal] = useState({
    target_ticker: '',
    target_name: '',
    acquirer_ticker: 'PRIVATE',
    acquirer_name: '',
    deal_type: 'ALL_CASH',
    cash_per_share: '50.0',
    stock_ratio: '0.0',
    expected_close_date: '2027-06-30'
  })

  useEffect(() => {
    setActiveTab(mode)
  }, [mode])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    if (activeTab === 'FA') {
      terminalApi
        .getCompanyFundamentals(symbol)
        .then((res) => {
          if (!cancelled) {
            setFaData(res)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : `Failed to load SEC fundamentals for ${symbol}`)
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    } else {
      terminalApi
        .getMaDesk()
        .then((res) => {
          if (!cancelled) {
            setMaData(res)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load M&A Filings & Merger Arb table')
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }
    return () => {
      cancelled = true
    }
  }, [activeTab, symbol, retryKey])

  const openExternalLink = (url: string): void => {
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleSaveDeal = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!newDeal.target_ticker.trim()) return
    setError('')
    const cashVal = Number(newDeal.cash_per_share) || 0
    const stockVal = Number(newDeal.stock_ratio) || 0
    const inferredType =
      cashVal > 0 && stockVal > 0 ? 'MIXED' : stockVal > 0 ? 'ALL_STOCK' : 'ALL_CASH'
    try {
      await terminalApi.upsertArbDeal({
        target_ticker: newDeal.target_ticker.trim().toUpperCase(),
        target_name: newDeal.target_name.trim() || newDeal.target_ticker.trim().toUpperCase(),
        acquirer_ticker: newDeal.acquirer_ticker.trim().toUpperCase() || 'PRIVATE',
        acquirer_name: newDeal.acquirer_name.trim() || newDeal.acquirer_ticker.trim() || 'PRIVATE',
        deal_type: inferredType,
        cash_per_share: cashVal,
        stock_ratio: stockVal,
        announced_date: new Date().toISOString().slice(0, 10),
        expected_close_date: newDeal.expected_close_date,
        status: 'ANNOUNCED',
        notes: 'Custom desk merger-arb entry'
      })
      const refreshed = await terminalApi.getMaDesk()
      setMaData(refreshed)
      setShowAddDeal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save M&A deal')
    }
  }

  const statements =
    faData && (periodMode === 'ANNUAL' ? faData.annual_statements : faData.quarterly_statements)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 5 }}>
        <button className={`terminal-btn ${activeTab === 'FA' ? 'active' : ''}`} onClick={() => setActiveTab('FA')}>
          FA & DES // {symbol} SEC EDGAR XBRL FUNDAMENTALS
        </button>
        <button className={`terminal-btn ${activeTab === 'MA' ? 'active' : ''}`} onClick={() => setActiveTab('MA')}>
          MA // LIVE SEC M&A FILINGS & MERGER ARBITRAGE SPREADS
        </button>
      </div>

      {loading && ((activeTab === 'FA' && !faData) || (activeTab === 'MA' && !maData)) && (
        <div className="section-card mono muted" style={{ padding: 24, textAlign: 'center' }}>
          Querying Official SEC EDGAR XBRL & Corporate Control Submissions...
        </div>
      )}

      {!loading && error && (
        <WorkspaceErrorBanner
          title={activeTab === 'MA' ? 'M&A Filings & Merger Arb Error' : `SEC Fundamentals Error (${symbol})`}
          message={error}
          onRetry={() => setRetryKey((k) => k + 1)}
        />
      )}

      {activeTab === 'FA' && faData && (
        <>
          <div className="section-card">
            <div className="section-title">
              <span>
                DES // {faData.profile.name} ({faData.profile.symbol})
              </span>
              <span className="muted">
                {faData.profile.sector || 'Equity'} | SEC CIK: {faData.profile.cik || 'N/A'}
              </span>
            </div>

            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-label">Market Cap / EV</div>
                <div className="kpi-value cyan">{fmtLargeUsd(faData.profile.market_cap)}</div>
                <div className="kpi-sub">EV: {fmtLargeUsd(faData.profile.enterprise_value)}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Trailing / Fwd P/E</div>
                <div className="kpi-value amber">
                  {faData.profile.trailing_pe ? Number(faData.profile.trailing_pe).toFixed(1) : '—'}x /{' '}
                  {faData.profile.forward_pe ? Number(faData.profile.forward_pe).toFixed(1) : '—'}x
                </div>
                <div className="kpi-sub">
                  EV/EBITDA: {faData.profile.ev_to_ebitda ? `${Number(faData.profile.ev_to_ebitda).toFixed(1)}x` : '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Operating / Net Margin</div>
                <div className="kpi-value pos">
                  {faData.profile.operating_margin ? `${(Number(faData.profile.operating_margin) * 100).toFixed(1)}%` : '—'} /{' '}
                  {faData.profile.profit_margin ? `${(Number(faData.profile.profit_margin) * 100).toFixed(1)}%` : '—'}
                </div>
                <div className="kpi-sub">
                  ROE: {faData.profile.roe ? `${(Number(faData.profile.roe) * 100).toFixed(1)}%` : '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Price/Sales & Beta</div>
                <div className="kpi-value">
                  {faData.profile.price_to_sales ? `${Number(faData.profile.price_to_sales).toFixed(2)}x` : '—'}
                </div>
                <div className="kpi-sub">Beta: {faData.profile.beta ? Number(faData.profile.beta).toFixed(2) : '—'}</div>
              </div>
            </div>
          </div>

          <div className="section-card" style={{ overflowX: 'auto' }}>
            <div className="section-title">
              <span>SEC EDGAR XBRL STANDARDIZED FINANCIAL STATEMENTS ($ MILLIONS)</span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className={`terminal-btn ${periodMode === 'ANNUAL' ? 'active' : ''}`}
                  onClick={() => setPeriodMode('ANNUAL')}
                >
                  10-K Annual
                </button>
                <button
                  className={`terminal-btn ${periodMode === 'QUARTERLY' ? 'active' : ''}`}
                  onClick={() => setPeriodMode('QUARTERLY')}
                >
                  10-Q Quarterly
                </button>
              </div>
            </div>

            {statements && statements.length > 0 ? (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Period End</th>
                    <th className="num">Revenue</th>
                    <th className="num">Op Income</th>
                    <th className="num">Net Income</th>
                    <th className="num">Op Margin</th>
                    <th className="num">Cash</th>
                    <th className="num">LT Debt</th>
                    <th className="num">Op Cash Flow</th>
                    <th className="num">Free CF</th>
                  </tr>
                </thead>
                <tbody>
                  {[...statements].reverse().map((row) => (
                    <tr key={String(row.period_end)}>
                      <td className="mono amber" style={{ fontWeight: 700 }}>
                        {row.period_end}
                      </td>
                      <td className="num">{row.revenue_m?.toLocaleString() ?? '—'}</td>
                      <td className="num">{row.operating_income_m?.toLocaleString() ?? '—'}</td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        {row.net_income_m?.toLocaleString() ?? '—'}
                      </td>
                      <td className="num pos">
                        {row.operating_margin_pct !== null ? `${row.operating_margin_pct}%` : '—'}
                      </td>
                      <td className="num cyan">{row.cash_m?.toLocaleString() ?? '—'}</td>
                      <td className="num muted">{row.long_term_debt_m?.toLocaleString() ?? '—'}</td>
                      <td className="num">{row.operating_cf_m?.toLocaleString() ?? '—'}</td>
                      <td className="num pos" style={{ fontWeight: 700 }}>
                        {row.free_cf_m?.toLocaleString() ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="mono muted" style={{ padding: 14 }}>
                No US-GAAP XBRL statement facts found for {symbol} (ETFs/Indices/FX do not file 10-K/10-Q; try AAPL, NVDA, MSFT, JPM).
              </div>
            )}
          </div>
        </>
      )}

      {activeTab === 'MA' && maData && (
        <>
          {/* Live Merger Arbitrage Deal Spread & IRR Table */}
          <div className="section-card">
            <div className="section-title">
              <span>MERGER ARBITRAGE DEAL SPREAD & ANNUALIZED IRR TRACKER (LIVE QUOTES)</span>
              <button className="terminal-btn" onClick={() => setShowAddDeal((v) => !v)}>
                {showAddDeal ? 'Cancel' : '+ Add M&A Deal'}
              </button>
            </div>

            {showAddDeal && (
              <form
                onSubmit={handleSaveDeal}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                  gap: 6,
                  marginBottom: 10,
                  padding: 8,
                  background: '#080c13',
                  border: '1px solid var(--border-strong)'
                }}
              >
                <input
                  className="input-dark"
                  placeholder="Target Ticker (e.g. EA)"
                  value={newDeal.target_ticker}
                  onChange={(e) => setNewDeal({ ...newDeal, target_ticker: e.target.value })}
                  required
                />
                <input
                  className="input-dark"
                  placeholder="Acquirer Ticker or PRIVATE"
                  value={newDeal.acquirer_ticker}
                  onChange={(e) => setNewDeal({ ...newDeal, acquirer_ticker: e.target.value })}
                />
                <input
                  className="input-dark"
                  placeholder="Cash $/sh"
                  value={newDeal.cash_per_share}
                  onChange={(e) => setNewDeal({ ...newDeal, cash_per_share: e.target.value })}
                />
                <input
                  className="input-dark"
                  placeholder="Stock Ratio"
                  value={newDeal.stock_ratio}
                  onChange={(e) => setNewDeal({ ...newDeal, stock_ratio: e.target.value })}
                />
                <input
                  className="input-dark"
                  type="date"
                  value={newDeal.expected_close_date}
                  onChange={(e) => setNewDeal({ ...newDeal, expected_close_date: e.target.value })}
                />
                <button type="submit" className="go-btn" style={{ height: 28 }}>
                  SAVE DEAL
                </button>
              </form>
            )}

            <table className="data-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>Acquirer</th>
                  <th>Terms</th>
                  <th className="num">Live Px</th>
                  <th className="num">Offer Val</th>
                  <th className="num">Gross Spread</th>
                  <th className="num">Ann. IRR</th>
                  <th className="num">Est. Close</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {maData.arb_deals.map((d) => (
                  <tr key={d.deal_id}>
                    <td
                      className="mono cyan"
                      style={{ fontWeight: 700, cursor: 'pointer' }}
                      onClick={() => onNavigateModule('GP', d.target_ticker)}
                    >
                      {d.target_ticker}
                    </td>
                    <td>
                      {d.acquirer_name} ({d.acquirer_ticker})
                    </td>
                    <td className="mono muted">
                      {d.cash_per_share > 0 ? `$${d.cash_per_share.toFixed(2)}` : ''}
                      {d.cash_per_share > 0 && d.stock_ratio > 0 ? ' + ' : ''}
                      {d.stock_ratio > 0 ? `${d.stock_ratio}x ${d.acquirer_ticker}` : ''}
                    </td>
                    <td className="num">{d.target_price ? `$${d.target_price.toFixed(2)}` : '—'}</td>
                    <td className="num amber" style={{ fontWeight: 700 }}>
                      ${d.implied_offer_price.toFixed(2)}
                    </td>
                    <td className={`num ${(d.gross_spread_pct ?? 0) >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                      {d.gross_spread_pct !== null ? `${d.gross_spread_pct >= 0 ? '+' : ''}${d.gross_spread_pct}%` : '—'}
                    </td>
                    <td className="num cyan">
                      {d.annualized_irr_pct !== null ? `${d.annualized_irr_pct.toFixed(1)}%` : '—'}
                    </td>
                    <td className="num muted">
                      {d.expected_close_date} ({d.days_to_close}d)
                    </td>
                    <td>
                      <span className="badge badge-amber">{d.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Live SEC EDGAR M&A & Activist Filings Wire */}
          <div className="section-card" style={{ maxHeight: 330, overflow: 'auto' }}>
            <div className="section-title">
              <span>LIVE SEC EDGAR M&A, MERGER PROXY, TENDER OFFER & 13D ACTIVIST STREAM</span>
              <span className="muted">{maData.sec_filings.length} FILINGS</span>
            </div>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Filed (UTC)</th>
                  <th>Form</th>
                  <th>Category</th>
                  <th>Company / SEC Headline</th>
                  <th className="num">EDGAR</th>
                </tr>
              </thead>
              <tbody>
                {maData.sec_filings.map((f) => (
                  <tr key={f.accession_no}>
                    <td className="mono muted">{f.filed_ts.slice(0, 16).replace('T', ' ')}</td>
                    <td>
                      <span className="badge badge-cyan">{f.form_type}</span>
                    </td>
                    <td>
                      <span className="badge badge-amber">{f.deal_category}</span>
                    </td>
                    <td>{f.headline}</td>
                    <td className="num">
                      <button
                        className="terminal-btn"
                        style={{ fontSize: 10, padding: '1px 6px' }}
                        onClick={() => openExternalLink(f.filing_url)}
                      >
                        SEC ↗
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
