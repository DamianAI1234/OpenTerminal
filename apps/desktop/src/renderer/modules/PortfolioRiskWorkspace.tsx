import React, { useEffect, useMemo, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { NavAreaSvg, SectorDonutSvg, SparklineSvg } from '../components/MiniSvgCharts'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { MarketHubRow, terminalApi } from '../lib/api'
import {
  addToSharedWatchlist,
  getSharedWatchlist,
  removeFromSharedWatchlist,
  subscribePreferences
} from '../lib/preferences'

interface PortfolioRiskWorkspaceProps {
  isActive?: boolean
  onOpenEquityResearch: (sym: string) => void
}

function corrCellBg(val: number): string {
  if (val >= 0.75) return 'rgba(255, 140, 0, 0.45)'
  if (val >= 0.35) return 'rgba(0, 210, 255, 0.25)'
  if (val <= -0.25) return 'rgba(0, 230, 118, 0.30)'
  return '#0c0d12'
}

export const PortfolioRiskWorkspace: React.FC<PortfolioRiskWorkspaceProps> = ({
  isActive = true,
  onOpenEquityResearch
}) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof terminalApi.getPortfolioDashboard>> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showTradeForm, setShowTradeForm] = useState(false)
  const [txForm, setTxForm] = useState({ symbol: 'NVDA', tx_type: 'BUY' as 'BUY' | 'SELL', qty: '10', price: '135.0', notes: '' })
  const [editingSym, setEditingSym] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState({ qty: '', avg_cost: '', sector: '' })
  const [mutating, setMutating] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [actionError, setActionError] = useState('')

  // Portfolio Sub-View: Full Risk Overview vs Personal Holdings & Watchlist Movers
  const [portfolioSubView, setPortfolioSubView] = useState<'OVERVIEW' | 'MOVERS'>('OVERVIEW')
  const [moverScope, setMoverScope] = useState<'ALL' | 'HOLDINGS' | 'WATCHLIST'>('ALL')

  // 3-Way Synced Watchlist (shared instantaneously with Markets "MY WATCHLIST" panel & Global Top Banner)
  const [watchlist, setWatchlist] = useState<string[]>(() => getSharedWatchlist())
  const [watchRows, setWatchRows] = useState<Record<string, MarketHubRow>>({})
  const [watchInput, setWatchInput] = useState('')
  const [watchLoading, setWatchLoading] = useState(false)
  const [hoverHolding, setHoverHolding] = useState<{
    symbol: string
    sector: string
    qty: number
    lastPrice: number
    avgCost: number
    marketValue: number
    weightPct: number
    dayChgPct: number
    pnl: number
    pnlPct: number
    clientX: number
    clientY: number
  } | null>(null)
  const [hoverCorr, setHoverCorr] = useState<{
    rowSym: string
    colSym: string
    val: number
    clientX: number
    clientY: number
  } | null>(null)

  useEffect(() => {
    return subscribePreferences((prefs) => {
      const next = getSharedWatchlist(prefs)
      setWatchlist((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    })
  }, [])

  const loadWatchlistQuotes = (syms: string[], force = false): void => {
    if (!syms.length) return
    setWatchLoading(true)
    terminalApi
      .getCustomPanelQuotes(syms, force)
      .then((res) => {
        const map: Record<string, MarketHubRow> = {}
        for (const r of res.rows) {
          map[r.symbol.toUpperCase()] = r
        }
        setWatchRows((prev) => ({ ...prev, ...map }))
      })
      .catch(() => {})
      .finally(() => setWatchLoading(false))
  }

  const trackedSymbolsKey = useMemo(() => {
    const syms = new Set<string>()
    for (const s of watchlist) {
      const clean = s.trim().toUpperCase()
      if (clean) syms.add(clean)
    }
    for (const p of data?.positions || []) {
      const clean = p.symbol.trim().toUpperCase()
      if (clean) syms.add(clean)
    }
    return Array.from(syms).sort().join(',')
  }, [watchlist, data?.positions])

  useEffect(() => {
    if (!isActive || !trackedSymbolsKey) return
    loadWatchlistQuotes(trackedSymbolsKey.split(','), false)
  }, [isActive, trackedSymbolsKey])

  const portfolioMovers = useMemo(() => {
    const posMap = new Map((data?.positions || []).map((p) => [p.symbol.trim().toUpperCase(), p]))
    const watchSet = new Set(watchlist.map((s) => s.trim().toUpperCase()))
    const allSyms = Array.from(new Set([...posMap.keys(), ...watchSet])).filter(Boolean)

    const items = allSyms
      .map((sym) => {
        const pos = posMap.get(sym)
        const quote = watchRows[sym]
        const inHoldings = Boolean(pos)
        const inWatch = watchSet.has(sym)
        const source: 'BOTH' | 'HOLDING' | 'WATCHLIST' =
          inHoldings && inWatch ? 'BOTH' : inHoldings ? 'HOLDING' : 'WATCHLIST'
        const last = quote?.last && quote.last > 0 ? quote.last : pos?.last_price ?? 0
        const chgPct = quote?.last && quote.last > 0 ? quote.chg_pct : pos?.day_chg_pct ?? 0
        const chg = quote?.last && quote.last > 0 ? quote.chg : last > 0 ? (last * chgPct) / (100 + chgPct) : 0
        return {
          symbol: sym,
          name: quote?.name && quote.name !== sym ? quote.name : pos?.sector || sym,
          source,
          last,
          chg,
          chg_pct: chgPct,
          ext_pct: quote?.ext_pct ?? 0,
          volume: quote?.volume ?? 0,
          trend_5d: quote?.trend_5d || [],
          weight_pct: pos?.weight_pct ?? 0,
          day_pnl: pos?.day_pnl ?? 0
        }
      })
      .filter((r) => {
        if (moverScope === 'HOLDINGS') return r.source === 'HOLDING' || r.source === 'BOTH'
        if (moverScope === 'WATCHLIST') return r.source === 'WATCHLIST' || r.source === 'BOTH'
        return true
      })

    const active = items.filter((r) => r.last > 0)
    const gainers = [...active].sort((a, b) => b.chg_pct - a.chg_pct)
    const losers = [...active].sort((a, b) => a.chg_pct - b.chg_pct)
    const extended = [...active].sort((a, b) => Math.abs(b.ext_pct) - Math.abs(a.ext_pct))
    const adv = active.filter((r) => r.chg_pct > 0.05).length
    const dec = active.filter((r) => r.chg_pct < -0.05).length
    return {
      totalCount: allSyms.length,
      scopedCount: items.length,
      holdingsCount: posMap.size,
      watchlistCount: watchSet.size,
      adv,
      dec,
      gainers,
      losers,
      extended
    }
  }, [data?.positions, watchlist, watchRows, moverScope])

  const loadPortfolio = (force = false): void => {
    setLoading(true)
    setError('')
    terminalApi
      .getPortfolioDashboard(force)
      .then((res) => {
        setData(res)
        setError('')
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to compute Portfolio & Risk metrics')
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (isActive && !data && !loading) {
      loadPortfolio(false)
    }
  }, [isActive])

  const notifyPortfolioChanged = (nextDash: Awaited<ReturnType<typeof terminalApi.getPortfolioDashboard>>): void => {
    setData(nextDash)
    setActionError('')
    window.dispatchEvent(new CustomEvent('openterminal:portfolio-updated'))
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('open-terminal-portfolio-sync')
        ch.postMessage({ type: 'PORTFOLIO_UPDATED', ts: Date.now() })
        ch.close()
      }
    } catch {
      // ignore if BroadcastChannel unavailable
    }
  }

  const submitTx = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const cleanSym = txForm.symbol.trim().toUpperCase()
    const qtyNum = Number(txForm.qty)
    const pxNum = Number(txForm.price)
    if (!cleanSym) return
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setActionError('Trade quantity must be a positive number.')
      return
    }
    if (!Number.isFinite(pxNum) || pxNum < 0) {
      setActionError('Execution price must be 0 or greater.')
      return
    }
    setMutating(true)
    setActionError('')
    try {
      const updated = await terminalApi.addPortfolioTransaction({
        symbol: cleanSym,
        tx_type: txForm.tx_type,
        qty: qtyNum,
        price: pxNum,
        notes: txForm.notes
      })
      setShowTradeForm(false)
      notifyPortfolioChanged(updated)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save trade')
    } finally {
      setMutating(false)
    }
  }

  const startEditPosition = (pos: { symbol: string; qty: number; avg_cost: number; sector: string }): void => {
    setEditingSym(pos.symbol)
    setEditDraft({
      qty: String(pos.qty),
      avg_cost: String(pos.avg_cost),
      sector: pos.sector || 'Equities'
    })
    setActionError('')
  }

  const saveEditPosition = async (sym: string): Promise<void> => {
    const qty = Number(editDraft.qty)
    const avgCost = Number(editDraft.avg_cost)
    if (!Number.isFinite(qty) || qty < 0) {
      setActionError('Quantity must be 0 or greater (enter 0 to remove position).')
      return
    }
    if (!Number.isFinite(avgCost) || avgCost < 0) {
      setActionError('Average cost must be 0 or greater.')
      return
    }
    setMutating(true)
    setActionError('')
    try {
      const updated = await terminalApi.updatePortfolioPosition(sym, {
        qty,
        avg_cost: avgCost,
        sector: editDraft.sector.trim() || 'Equities'
      })
      setEditingSym(null)
      notifyPortfolioChanged(updated)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to update ${sym}`)
    } finally {
      setMutating(false)
    }
  }

  const handleDeletePosition = async (sym: string): Promise<void> => {
    setMutating(true)
    setActionError('')
    try {
      const updated = await terminalApi.deletePortfolioPosition(sym)
      if (editingSym === sym) setEditingSym(null)
      notifyPortfolioChanged(updated)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to delete ${sym}`)
    } finally {
      setMutating(false)
    }
  }

  const handleDeleteTransaction = async (txId: string): Promise<void> => {
    setMutating(true)
    setActionError('')
    try {
      const updated = await terminalApi.deletePortfolioTransaction(txId)
      notifyPortfolioChanged(updated)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete transaction')
    } finally {
      setMutating(false)
    }
  }

  const handleClearPortfolio = async (): Promise<void> => {
    setMutating(true)
    setActionError('')
    try {
      const updated = await terminalApi.clearPortfolio()
      setConfirmClear(false)
      setEditingSym(null)
      notifyPortfolioChanged(updated)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to clear portfolio')
    } finally {
      setMutating(false)
    }
  }

  if (loading && !data) {
    return (
      <div className="mono muted" style={{ padding: 32, textAlign: 'center' }}>
        Computing Portfolio NAV, Risk Metrics, Sector Allocation & Rolling 63D Correlation Matrix...
      </div>
    )
  }
  if (!data && error) {
    return <WorkspaceErrorBanner title="Portfolio & Risk Engine Error" message={error} onRetry={() => loadPortfolio(true)} />
  }
  if (!data) return null

  const k = data.kpis

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, height: '100%', overflow: 'auto', padding: 6 }}>
      {/* Action Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', gap: 3, marginRight: 4 }}>
            <button
              type="button"
              className={`terminal-btn ${portfolioSubView === 'OVERVIEW' ? 'active' : ''}`}
              onClick={() => setPortfolioSubView('OVERVIEW')}
            >
              OVERVIEW
            </button>
            <button
              type="button"
              className={`terminal-btn ${portfolioSubView === 'MOVERS' ? 'active' : ''}`}
              onClick={() => setPortfolioSubView('MOVERS')}
            >
              MOVERS ({portfolioMovers.totalCount})
            </button>
          </div>
          <button
            className="terminal-btn"
            style={{ background: '#16a34a', color: '#fff', borderColor: '#16a34a' }}
            onClick={() => {
              setTxForm({ ...txForm, tx_type: 'BUY' })
              setShowTradeForm(true)
            }}
          >
            + ADD / BUY
          </button>
          <button
            className="terminal-btn"
            style={{ background: '#dc2626', color: '#fff', borderColor: '#dc2626' }}
            onClick={() => {
              setTxForm({ ...txForm, tx_type: 'SELL' })
              setShowTradeForm(true)
            }}
          >
            − SELL
          </button>
          {data.positions.length > 0 && (
            confirmClear ? (
              <>
                <button
                  type="button"
                  className="terminal-btn"
                  style={{ background: '#b91c1c', color: '#fff', borderColor: '#ef4444' }}
                  disabled={mutating}
                  onClick={handleClearPortfolio}
                >
                  Confirm Clear All ({data.positions.length})?
                </button>
                <button
                  type="button"
                  className="terminal-btn"
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="terminal-btn"
                style={{ color: '#ff3b5c' }}
                title="Remove all demo/existing positions and start your real portfolio fresh"
                onClick={() => setConfirmClear(true)}
              >
                Clear All
              </button>
            )
          )}
          <span className="mono muted" style={{ alignSelf: 'center', marginLeft: 4, fontSize: 10 }}>
            PERMANENT VAULT (~/.config/open-terminal/portfolio.json) · CLICK &ldquo;EDIT&rdquo; ON ANY POSITION
          </span>
        </div>
        <button
          className="terminal-btn"
          onClick={() => {
            loadPortfolio(true)
            if (trackedSymbolsKey) loadWatchlistQuotes(trackedSymbolsKey.split(','), true)
          }}
          disabled={mutating || loading}
        >
          {mutating ? 'SAVING...' : loading ? 'COMPUTING...' : '↻ RECOMPUTE RISK'}
        </button>
      </div>

      {actionError && (
        <div
          className="mono"
          style={{
            padding: '5px 8px',
            background: 'rgba(255, 59, 92, 0.1)',
            border: '1px solid rgba(255, 59, 92, 0.45)',
            color: '#ff3b5c',
            fontSize: 10.5
          }}
        >
          {actionError}
        </div>
      )}

      {showTradeForm && (
        <form
          onSubmit={submitTx}
          style={{
            display: 'flex',
            gap: 6,
            flexWrap: 'wrap',
            padding: 8,
            background: '#0c0d12',
            border: '1px solid var(--orange)'
          }}
        >
          <select
            className="select-dark"
            value={txForm.tx_type}
            onChange={(e) => setTxForm({ ...txForm, tx_type: e.target.value as 'BUY' | 'SELL' })}
          >
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
          </select>
          <input
            className="input-dark"
            placeholder="Ticker"
            style={{ width: 85 }}
            value={txForm.symbol}
            onChange={(e) => setTxForm({ ...txForm, symbol: e.target.value.toUpperCase() })}
            required
          />
          <input
            className="input-dark"
            type="number"
            step="0.1"
            placeholder="Qty"
            style={{ width: 75 }}
            value={txForm.qty}
            onChange={(e) => setTxForm({ ...txForm, qty: e.target.value })}
            required
          />
          <input
            className="input-dark"
            type="number"
            step="0.01"
            placeholder="Price"
            style={{ width: 90 }}
            value={txForm.price}
            onChange={(e) => setTxForm({ ...txForm, price: e.target.value })}
            required
          />
          <input
            className="input-dark"
            placeholder="Trade notes"
            style={{ flex: 1 }}
            value={txForm.notes}
            onChange={(e) => setTxForm({ ...txForm, notes: e.target.value })}
          />
          <button type="submit" className="go-btn" disabled={mutating}>
            {mutating ? 'SAVING...' : 'BOOK TRADE'}
          </button>
          <button type="button" className="terminal-btn" onClick={() => setShowTradeForm(false)}>
            CANCEL
          </button>
        </form>
      )}

      {/* PORTFOLIO & WATCHLIST MOVERS SUB-VIEW */}
      {portfolioSubView === 'MOVERS' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              padding: '5px 8px',
              background: '#090b10',
              border: '1px solid var(--border-subtle)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="mono orange" style={{ fontWeight: 800, fontSize: 11 }}>
                PORTFOLIO &amp; WATCHLIST MOVERS
              </span>
              <div
                style={{
                  display: 'inline-flex',
                  background: '#050609',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 14,
                  padding: 2,
                  gap: 2
                }}
              >
                {(
                  [
                    ['ALL', `Holdings + Watchlist (${portfolioMovers.totalCount})`],
                    ['HOLDINGS', `Holdings (${portfolioMovers.holdingsCount})`],
                    ['WATCHLIST', `Watchlist (${portfolioMovers.watchlistCount})`]
                  ] as const
                ).map(([sid, slbl]) => (
                  <button
                    key={sid}
                    type="button"
                    className="mono"
                    onClick={() => setMoverScope(sid)}
                    style={{
                      border: 'none',
                      borderRadius: 12,
                      padding: '2px 9px',
                      fontSize: 10,
                      fontWeight: moverScope === sid ? 800 : 600,
                      cursor: 'pointer',
                      background: moverScope === sid ? '#252b3b' : 'transparent',
                      color: moverScope === sid ? '#fff' : '#94a3b8'
                    }}
                  >
                    {slbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="mono" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 10 }}>
              <span>
                <strong className="pos">▲ {portfolioMovers.adv}</strong>{' '}
                <span className="muted">/</span>{' '}
                <strong className="neg">▼ {portfolioMovers.dec}</strong>
              </span>
              <button
                type="button"
                className="terminal-btn"
                style={{ fontSize: 10, padding: '2px 7px' }}
                onClick={() => trackedSymbolsKey && loadWatchlistQuotes(trackedSymbolsKey.split(','), true)}
              >
                {watchLoading ? 'SYNCING...' : '↻ SYNC QUOTES'}
              </button>
            </div>
          </div>

          {portfolioMovers.scopedCount === 0 ? (
            <div className="section-card mono muted" style={{ padding: 32, textAlign: 'center', fontSize: 11 }}>
              No holdings or watchlist tickers in this filter yet. Add positions with <strong>+ ADD / BUY</strong> or add tickers to your Watchlist.
            </div>
          ) : (
            <div className="fincept-grid-3" style={{ flex: 1 }}>
              {[
                {
                  id: 'GAINERS',
                  title: 'TOP GAINERS (YOUR NAMES)',
                  accent: '#00e676',
                  rows: portfolioMovers.gainers
                },
                {
                  id: 'LOSERS',
                  title: 'TOP LOSERS (YOUR NAMES)',
                  accent: '#ff3b5c',
                  rows: portfolioMovers.losers
                },
                {
                  id: 'EXTENDED',
                  title: 'MOST EXTENDED (5D DEVIATION)',
                  accent: '#ffb000',
                  rows: portfolioMovers.extended
                }
              ].map((col) => (
                <div key={col.id} className="fincept-box" style={{ display: 'flex', flexDirection: 'column', minHeight: 360 }}>
                  <div className="fincept-box-header">
                    <span>
                      <span style={{ color: col.accent, fontWeight: 900, marginRight: 5 }}>|</span>
                      {col.title}
                    </span>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>
                      {col.rows.length} names
                    </span>
                  </div>
                  <div style={{ flex: 1, overflow: 'auto' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Ticker / Source</th>
                          <th className="num">Last</th>
                          <th className="num">{col.id === 'EXTENDED' ? '5D Dev' : 'Chg %'}</th>
                          <th>5D Trend</th>
                          <th className="num">Day P&amp;L / Tag</th>
                        </tr>
                      </thead>
                      <tbody>
                        {col.rows.map((r) => {
                          const valPct = col.id === 'EXTENDED' ? r.ext_pct : r.chg_pct
                          const badgeBg =
                            r.source === 'BOTH'
                              ? 'rgba(255, 176, 0, 0.18)'
                              : r.source === 'HOLDING'
                                ? 'rgba(0, 210, 255, 0.16)'
                                : 'rgba(192, 132, 252, 0.16)'
                          const badgeCol =
                            r.source === 'BOTH' ? '#ffb000' : r.source === 'HOLDING' ? '#00d2ff' : '#c084fc'
                          return (
                            <tr
                              key={`${col.id}-${r.symbol}`}
                              style={{ cursor: 'pointer' }}
                              title={`Click to open ${r.symbol} Chart`}
                              onClick={() => onOpenEquityResearch(r.symbol)}
                            >
                              <td style={{ maxWidth: 155, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                <span className="mono cyan" style={{ fontWeight: 800, fontSize: 10.5, marginRight: 5 }}>
                                  {r.symbol}
                                </span>
                                <span
                                  className="mono"
                                  style={{
                                    fontSize: 8,
                                    fontWeight: 700,
                                    padding: '0 4px',
                                    borderRadius: 2,
                                    background: badgeBg,
                                    color: badgeCol
                                  }}
                                >
                                  {r.source === 'WATCHLIST' ? 'WATCH' : r.source}
                                </span>
                              </td>
                              <td className="num" style={{ fontWeight: 700 }}>
                                ${r.last.toFixed(2)}
                              </td>
                              <td
                                className={`num ${
                                  valPct >= 2
                                    ? 'heat-pos-strong'
                                    : valPct > 0.05
                                      ? 'heat-pos'
                                      : valPct <= -2
                                        ? 'heat-neg-strong'
                                        : valPct < -0.05
                                          ? 'heat-neg'
                                          : ''
                                }`}
                                style={{ fontWeight: 700 }}
                              >
                                {valPct >= 0 ? '+' : ''}
                                {valPct.toFixed(2)}%
                              </td>
                              <td style={{ width: 64 }}>
                                {r.trend_5d.length >= 2 ? (
                                  <SparklineSvg
                                    values={r.trend_5d}
                                    title={`${r.symbol} 5D Trend`}
                                    prefix="$"
                                    decimals={2}
                                    color={r.chg_pct >= 0 ? '#2ee8a5' : '#f87171'}
                                    width={56}
                                    height={16}
                                  />
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td className="num mono" style={{ fontSize: 10 }}>
                                {r.source !== 'WATCHLIST' ? (
                                  <span className={r.day_pnl >= 0 ? 'pos' : 'neg'}>
                                    {r.day_pnl >= 0 ? '+' : '-'}${Math.abs(r.day_pnl).toLocaleString()}
                                  </span>
                                ) : (
                                  <span className="muted">Watchlist</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PORTFOLIO OVERVIEW SUB-VIEW */}
      {portfolioSubView === 'OVERVIEW' && (
        <>
      {/* Top 9 KPI Strip matching Fincept Screenshot 3 */}
      <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)' }}>
        <div className="kpi-cell">
          <div className="kpi-label">NAV</div>
          <div className="kpi-value">${k.nav.toLocaleString()}</div>
          <div className="kpi-sub">{k.positions_count} positions</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Today</div>
          <div className={`kpi-value ${k.today_pnl >= 0 ? 'pos' : 'neg'}`}>
            {k.today_pnl >= 0 ? '+' : '-'}${Math.abs(k.today_pnl).toLocaleString()}
          </div>
          <div className={`kpi-sub ${k.today_pct >= 0 ? 'pos' : 'neg'}`}>
            {k.today_pct >= 0 ? '+' : ''}
            {k.today_pct}%
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Return YTD</div>
          <div className={`kpi-value ${k.return_ytd_pct >= 0 ? 'pos' : 'neg'}`}>
            {k.return_ytd_pct >= 0 ? '+' : ''}
            {k.return_ytd_pct}%
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Unrealised P&L</div>
          <div className={`kpi-value ${k.unrealized_pnl >= 0 ? 'pos' : 'neg'}`}>
            {k.unrealized_pnl >= 0 ? '+' : '-'}${Math.abs(k.unrealized_pnl).toLocaleString()}
          </div>
          <div className="kpi-sub">
            {k.unrealized_pct >= 0 ? '+' : ''}
            {k.unrealized_pct}%
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Realised P&L</div>
          <div className="kpi-value">${k.realized_pnl.toLocaleString()}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Volatility (Ann)</div>
          <div className="kpi-value">{k.volatility_pct}%</div>
          <div className="kpi-sub">Realised 1Y</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Sharpe</div>
          <div className={`kpi-value ${k.sharpe >= 0 ? 'pos' : 'neg'}`}>{k.sharpe}</div>
          <div className="kpi-sub">rf 4.2%</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Beta vs SPY</div>
          <div className="kpi-value" style={{ color: '#f8fafc' }}>{k.beta_spy}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Max Drawdown</div>
          <div className="kpi-value neg">{k.max_drawdown_pct}%</div>
        </div>
      </div>

      {/* Center 4-Column OLED Analytics Grid (Matches 11_Portfolio.jpg: Holdings Map | NAV vs SPY | Sector Donut | Correlation Matrix) */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1.55fr 0.9fr 1.05fr', gap: 10 }}>
        {/* Holdings Map Treemap */}
        <div className="section-card">
          <div className="section-title">
            <span>HOLDINGS MAP</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {data.positions.map((p) => {
              const bg =
                p.day_chg_pct >= 1.5
                  ? 'linear-gradient(145deg, rgba(16, 120, 82, 0.55), rgba(14, 62, 48, 0.72))'
                  : p.day_chg_pct >= 0
                    ? 'linear-gradient(145deg, rgba(17, 74, 58, 0.58), rgba(12, 44, 36, 0.78))'
                    : p.day_chg_pct <= -1.5
                      ? 'linear-gradient(145deg, rgba(135, 38, 52, 0.62), rgba(74, 24, 34, 0.8))'
                      : 'linear-gradient(145deg, rgba(84, 31, 42, 0.58), rgba(48, 20, 28, 0.8))'
              const isHov = hoverHolding?.symbol === p.symbol
              return (
                <div
                  key={p.symbol}
                  onClick={() => onOpenEquityResearch(p.symbol)}
                  onMouseMove={(e) =>
                    setHoverHolding({
                      symbol: p.symbol,
                      sector: p.sector,
                      qty: p.qty,
                      lastPrice: p.last_price,
                      avgCost: p.avg_cost,
                      marketValue: p.market_value,
                      weightPct: p.weight_pct,
                      dayChgPct: p.day_chg_pct,
                      pnl: p.pnl,
                      pnlPct: p.pnl_pct,
                      clientX: e.clientX,
                      clientY: e.clientY
                    })
                  }
                  onMouseLeave={() => setHoverHolding(null)}
                  style={{
                    flexGrow: Math.max(1, Math.round(p.weight_pct * 2)),
                    flexBasis: `${Math.max(28, Math.min(48, p.weight_pct * 2.5))}%`,
                    minHeight: 68,
                    background: bg,
                    padding: '8px 9px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'flex-start',
                    alignItems: 'flex-start',
                    gap: 2,
                    borderRadius: 7,
                    border: isHov
                      ? '1.5px solid rgba(255,255,255,0.75)'
                      : `1px solid ${p.day_chg_pct >= 0 ? 'rgba(46, 232, 165, 0.24)' : 'rgba(248, 113, 113, 0.24)'}`
                  }}
                >
                  <div className="mono" style={{ fontWeight: 700, fontSize: 11.5, color: '#f8fafc' }}>
                    {p.symbol}
                  </div>
                  <div className="mono muted" style={{ fontSize: 9.5 }}>
                    {p.weight_pct}%
                  </div>
                  <div className={`mono ${p.day_chg_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontSize: 10, fontWeight: 600 }}>
                    {p.day_chg_pct >= 0 ? '+' : ''}
                    {p.day_chg_pct.toFixed(2)}%
                  </div>
                </div>
              )
            })}
          </div>
          {hoverHolding && (
            <FloatingDataTooltip
              visible
              clientX={hoverHolding.clientX}
              clientY={hoverHolding.clientY}
              title={`${hoverHolding.symbol} (${hoverHolding.sector})`}
              subtitle={`Weight ${hoverHolding.weightPct}%`}
              maxWidth={240}
              rows={[
                { label: 'Last / Avg Cost', value: `$${hoverHolding.lastPrice.toFixed(2)} / $${hoverHolding.avgCost.toFixed(2)}`, color: '#38bdf8' },
                { label: 'Position Value', value: `$${hoverHolding.marketValue.toLocaleString()} (${hoverHolding.qty} sh)`, color: '#f8fafc' },
                {
                  label: 'Day Change',
                  value: `${hoverHolding.dayChgPct >= 0 ? '+' : ''}${hoverHolding.dayChgPct.toFixed(2)}%`,
                  color: hoverHolding.dayChgPct >= 0 ? '#2ee8a5' : '#f87171'
                },
                {
                  label: 'Unrealized P&L',
                  value: `${hoverHolding.pnl >= 0 ? '+' : '-'}$${Math.abs(hoverHolding.pnl).toLocaleString()} (${hoverHolding.pnlPct >= 0 ? '+' : ''}${hoverHolding.pnlPct}%)`,
                  color: hoverHolding.pnl >= 0 ? '#2ee8a5' : '#f87171'
                }
              ]}
              footer="Click tile to open Chart"
            />
          )}
        </div>

        {/* Performance Area Chart vs SPY */}
        <div className="section-card">
          <div className="section-title">
            <span>PERFORMANCE — NAV vs SPY BENCHMARK</span>
            <span className="mono" style={{ fontSize: 9.5, fontWeight: 500 }}>
              <span className="pos">● NAV</span> &nbsp; <span className="amber">● SPY Benchmark</span>
            </span>
          </div>
          <NavAreaSvg series={data.nav_curve} />
        </div>

        {/* Sector Allocation Donut */}
        <div className="section-card">
          <div className="section-title">
            <span>SECTOR ALLOCATION</span>
          </div>
          <SectorDonutSvg sectors={data.sectors} totalNav={k.nav} />
        </div>

        {/* Rolling 63D Correlation Matrix (Rounded Heatmap Tiles — Matches 11_Portfolio.jpg!) */}
        <div className="section-card" style={{ overflow: 'auto' }}>
          <div className="section-title" style={{ marginBottom: 4 }}>
            <span>CORRELATION MATRIX</span>
          </div>
          <div className="muted mono" style={{ fontSize: 9, marginBottom: 8 }}>
            (63 TRADING DAYS)
          </div>
          {data.correlation_63d.symbols.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 3, fontSize: 9.5 }}>
              <thead>
                <tr>
                  <th style={{ background: 'transparent', border: 'none' }} />
                  {data.correlation_63d.symbols.map((s) => (
                    <th
                      key={s}
                      className="mono muted"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        textAlign: 'center',
                        fontSize: 9,
                        fontWeight: 600,
                        padding: '2px 2px'
                      }}
                    >
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.correlation_63d.symbols.map((rowSym, ri) => (
                  <tr key={rowSym}>
                    <td className="mono muted" style={{ fontWeight: 600, fontSize: 9, paddingRight: 4, border: 'none' }}>
                      {rowSym}
                    </td>
                    {data.correlation_63d.matrix[ri].map((val, ci) => {
                      const colSym = data.correlation_63d.symbols[ci]
                      const isHov = hoverCorr?.rowSym === rowSym && hoverCorr?.colSym === colSym
                      const isDiag = ri === ci
                      const tileBg = isDiag
                        ? '#2ee8a5'
                        : val >= 0.65
                          ? 'rgba(46, 232, 165, 0.58)'
                          : val >= 0.25
                            ? 'rgba(46, 232, 165, 0.30)'
                            : val >= 0
                              ? 'rgba(46, 232, 165, 0.14)'
                              : val <= -0.25
                                ? 'rgba(248, 113, 113, 0.42)'
                                : 'rgba(248, 113, 113, 0.22)'
                      const tileFg = isDiag || val >= 0.65 ? '#03150e' : '#f1f5f9'
                      return (
                        <td
                          key={ci}
                          className="mono"
                          style={{
                            textAlign: 'center',
                            background: tileBg,
                            color: tileFg,
                            fontWeight: 700,
                            borderRadius: 5,
                            padding: '6px 3px',
                            border: isHov ? '1.5px solid #ffffff' : '1px solid rgba(255,255,255,0.06)',
                            cursor: 'crosshair'
                          }}
                          onMouseMove={(e) =>
                            setHoverCorr({
                              rowSym,
                              colSym,
                              val,
                              clientX: e.clientX,
                              clientY: e.clientY
                            })
                          }
                          onMouseLeave={() => setHoverCorr(null)}
                        >
                          {val >= 0 && !isDiag ? `+${val.toFixed(2)}` : val.toFixed(2)}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
            {hoverCorr && (
              <FloatingDataTooltip
                visible
                clientX={hoverCorr.clientX}
                clientY={hoverCorr.clientY}
                title={`${hoverCorr.rowSym} × ${hoverCorr.colSym}`}
                subtitle="63D Rolling Corr"
                maxWidth={225}
                rows={[
                  {
                    label: 'Pearson r',
                    value: `${hoverCorr.val >= 0 ? '+' : ''}${hoverCorr.val.toFixed(3)}`,
                    color: hoverCorr.val >= 0.75 ? '#ff8c00' : hoverCorr.val <= -0.25 ? '#00e676' : '#00d2ff'
                  },
                  {
                    label: 'Co-Movement',
                    value:
                      hoverCorr.rowSym === hoverCorr.colSym
                        ? 'Self (1.00)'
                        : hoverCorr.val >= 0.75
                          ? 'High Positive (Clustered Risk)'
                          : hoverCorr.val >= 0.35
                            ? 'Moderate Positive'
                            : hoverCorr.val <= -0.25
                              ? 'Negative (Natural Hedge)'
                              : 'Low / Uncorrelated',
                    color: '#cbd5e1'
                  }
                ]}
              />
            )}
          </div>
      </div>

      {/* Bottom Split: Positions Table | Synced Watchlist (Markets + Top Banner) */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 10 }}>
        <div className="section-card" style={{ maxHeight: 330, overflow: 'auto' }}>
          <div className="section-title">
            <span>POSITIONS ({data.positions.length} HOLDINGS)</span>
            <span className="pos" style={{ fontSize: 9.5 }}>
              ● STREAMING TO LIVE TAPE
            </span>
          </div>
          {data.positions.length === 0 ? (
            <div className="mono muted" style={{ padding: 24, textAlign: 'center', fontSize: 10.5 }}>
              No holdings yet — click <strong className="pos">+ ADD / BUY</strong> above or click{' '}
              <strong className="pos">+ Buy</strong> on any stock in your Watchlist to build your portfolio.
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Sector</th>
                  <th className="num">Qty</th>
                  <th className="num">Last</th>
                  <th className="num">Avg Cost</th>
                  <th className="num">Value</th>
                  <th className="num">P&L</th>
                  <th className="num">P&L %</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.positions.map((p) => {
                  const isEditing = editingSym === p.symbol
                  return (
                    <tr
                      key={p.symbol}
                      style={{ cursor: isEditing ? 'default' : 'pointer', background: isEditing ? 'rgba(0, 210, 255, 0.06)' : undefined }}
                      onClick={() => {
                        if (!isEditing) onOpenEquityResearch(p.symbol)
                      }}
                    >
                      <td className="mono cyan" style={{ fontWeight: 700 }}>
                        {p.symbol}
                      </td>
                      <td className="muted" onClick={(e) => isEditing && e.stopPropagation()}>
                        {isEditing ? (
                          <input
                            className="input-dark"
                            style={{ width: 92, fontSize: 10, padding: '1px 4px' }}
                            value={editDraft.sector}
                            onChange={(e) => setEditDraft({ ...editDraft, sector: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveEditPosition(p.symbol)
                              if (e.key === 'Escape') setEditingSym(null)
                            }}
                          />
                        ) : (
                          p.sector
                        )}
                      </td>
                      <td className="num" onClick={(e) => isEditing && e.stopPropagation()}>
                        {isEditing ? (
                          <input
                            className="input-dark"
                            type="number"
                            step="any"
                            min="0"
                            style={{ width: 64, fontSize: 10.5, padding: '1px 4px', textAlign: 'right' }}
                            value={editDraft.qty}
                            onChange={(e) => setEditDraft({ ...editDraft, qty: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveEditPosition(p.symbol)
                              if (e.key === 'Escape') setEditingSym(null)
                            }}
                            autoFocus
                          />
                        ) : (
                          p.qty
                        )}
                      </td>
                      <td className="num">${p.last_price.toFixed(2)}</td>
                      <td className="num muted" onClick={(e) => isEditing && e.stopPropagation()}>
                        {isEditing ? (
                          <input
                            className="input-dark"
                            type="number"
                            step="0.01"
                            min="0"
                            style={{ width: 72, fontSize: 10.5, padding: '1px 4px', textAlign: 'right' }}
                            value={editDraft.avg_cost}
                            onChange={(e) => setEditDraft({ ...editDraft, avg_cost: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveEditPosition(p.symbol)
                              if (e.key === 'Escape') setEditingSym(null)
                            }}
                          />
                        ) : (
                          `$${p.avg_cost.toFixed(2)}`
                        )}
                      </td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        ${p.market_value.toLocaleString()}
                      </td>
                      <td className={`num ${p.pnl >= 0 ? 'pos' : 'neg'}`}>
                        {p.pnl >= 0 ? '+' : '-'}${Math.abs(p.pnl).toLocaleString()}
                      </td>
                      <td className={`num ${p.pnl_pct >= 0 ? 'heat-pos' : 'heat-neg'}`}>
                        {p.pnl_pct >= 0 ? '+' : ''}
                        {p.pnl_pct}%
                      </td>
                      <td
                        style={{ textAlign: 'right', whiteSpace: 'nowrap' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              className="terminal-btn cyan-active"
                              style={{ padding: '0 5px', fontSize: 9.5, marginRight: 3 }}
                              disabled={mutating}
                              onClick={() => saveEditPosition(p.symbol)}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '0 4px', fontSize: 9.5 }}
                              onClick={() => setEditingSym(null)}
                            >
                              Esc
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '0 5px', fontSize: 9.5, marginRight: 3 }}
                              title={`Edit ${p.symbol} shares, avg cost & sector`}
                              onClick={() => startEditPosition(p)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '0 4px', fontSize: 9.5, color: '#ff3b5c' }}
                              title={`Delete ${p.symbol} from portfolio`}
                              disabled={mutating}
                              onClick={() => handleDeletePosition(p.symbol)}
                            >
                              ×
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Synced Watchlist Panel (Shared Live With Markets "MY WATCHLIST" & Top Scrolling Banner) */}
        <div className="section-card" style={{ maxHeight: 300, display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="section-title" style={{ flexShrink: 0 }}>
            <span>MY WATCHLIST ({watchlist.length})</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ color: '#c084fc', fontSize: 9.5 }}>● SYNCED → MARKETS & BANNER</span>
              <button
                type="button"
                className="terminal-btn"
                style={{ padding: '0 5px', fontSize: 9.5 }}
                onClick={() => loadWatchlistQuotes(watchlist, true)}
              >
                {watchLoading ? '…' : '↻'}
              </button>
            </div>
          </div>

          <form
            style={{ display: 'flex', gap: 4, flexShrink: 0 }}
            onSubmit={(e) => {
              e.preventDefault()
              const next = addToSharedWatchlist(watchInput)
              setWatchInput('')
              loadWatchlistQuotes(next, false)
            }}
          >
            <input
              className="input-dark"
              style={{ flex: 1, fontSize: 10.5 }}
              placeholder="Add watchlist tickers (e.g. PLTR, AMD, AVGO, SHOP.TO)..."
              value={watchInput}
              onChange={(e) => setWatchInput(e.target.value.toUpperCase())}
            />
            <button type="submit" className="terminal-btn cyan-active" style={{ fontSize: 10 }}>
              + WATCH
            </button>
          </form>

          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
            {watchlist.length === 0 ? (
              <div className="mono muted" style={{ padding: 18, textAlign: 'center', fontSize: 10.5 }}>
                Your watchlist is empty. Add tickers above to sync them to the Markets tab & Top Scrolling Banner.
              </div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ticker</th>
                    <th className="num">Last</th>
                    <th className="num">Chg %</th>
                    <th>5D</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {watchlist.map((sym) => {
                    const row = watchRows[sym.toUpperCase()]
                    const chgPct = row?.chg_pct ?? 0
                    const lastPx = row?.last ?? 0
                    return (
                      <tr
                        key={sym}
                        style={{ cursor: 'pointer' }}
                        onClick={() => onOpenEquityResearch(sym)}
                        title={`Click to open ${sym} Chart`}
                      >
                        <td>
                          <div className="mono" style={{ fontWeight: 700, color: '#c084fc' }}>
                            {sym}
                          </div>
                          {row?.name && row.name !== sym && (
                            <div className="muted" style={{ fontSize: 9, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {row.name}
                            </div>
                          )}
                        </td>
                        <td className="num">{lastPx > 0 ? `$${lastPx.toFixed(2)}` : '—'}</td>
                        <td className={`num ${chgPct >= 0 ? 'pos' : 'neg'}`}>
                          {lastPx > 0 ? `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%` : '—'}
                        </td>
                        <td>
                          {row?.trend_5d && row.trend_5d.length >= 2 ? (
                            <SparklineSvg
                              values={row.trend_5d}
                              title={`${sym} 5D Trend`}
                              prefix="$"
                              decimals={2}
                              color={chgPct >= 0 ? '#2ee8a5' : '#f87171'}
                              width={44}
                              height={14}
                            />
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="terminal-btn"
                            style={{ padding: '0 5px', fontSize: 9, color: '#00e676', marginRight: 3 }}
                            title={`Buy ${sym} into Portfolio`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setTxForm({
                                symbol: sym,
                                tx_type: 'BUY',
                                qty: '10',
                                price: lastPx > 0 ? lastPx.toFixed(2) : '100',
                                notes: 'Bought from Watchlist'
                              })
                              setShowTradeForm(true)
                            }}
                          >
                            + Buy
                          </button>
                          <button
                            type="button"
                            className="terminal-btn"
                            style={{ padding: '0 4px', fontSize: 9, color: '#ff3b5c' }}
                            title={`Remove ${sym} from Watchlist`}
                            onClick={(e) => {
                              e.stopPropagation()
                              removeFromSharedWatchlist(sym)
                            }}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Transaction Ledger */}
      <div className="section-card" style={{ maxHeight: 220, overflow: 'auto' }}>
        <div className="section-title">
          <span>TRANSACTION HISTORY ({data.transactions.length})</span>
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Symbol</th>
              <th className="num">Qty</th>
              <th className="num">Price</th>
              <th className="num">Gross</th>
              <th style={{ width: 32 }} />
            </tr>
          </thead>
          <tbody>
            {data.transactions.map((t) => (
              <tr key={t.tx_id}>
                <td className="mono muted">{t.date}</td>
                <td>
                  <span className={`badge ${t.type === 'BUY' ? 'badge-green' : 'badge-red'}`}>{t.type}</span>
                </td>
                <td className="mono cyan" style={{ fontWeight: 700 }}>
                  {t.symbol}
                </td>
                <td className="num">{t.qty}</td>
                <td className="num">${t.price.toFixed(2)}</td>
                <td className="num">${t.gross.toLocaleString()}</td>
                <td style={{ textAlign: 'right' }}>
                  <button
                    type="button"
                    className="terminal-btn"
                    style={{ padding: '0 4px', fontSize: 9.5, color: '#ff3b5c' }}
                    title={`Delete transaction ${t.tx_id}`}
                    disabled={mutating}
                    onClick={() => handleDeleteTransaction(t.tx_id)}
                  >
                    ×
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
