import React, { useEffect, useMemo, useRef, useState } from 'react'
import { terminalApi, WholeMarketMoverRow, WholeMarketMoversPayload } from '../lib/api'
import {
  addToSharedWatchlist,
  getCachedPreferences,
  getSharedWatchlist,
  MoversPrefs,
  subscribePreferences,
  updatePreferences
} from '../lib/preferences'
import { WorkspaceErrorBanner } from './WorkspaceErrorBanner'

interface WholeMarketMoversBoardProps {
  filterText?: string
  refreshToken?: number
  onSelectSymbol: (sym: string) => void
  onOpenEquityResearch: (sym: string) => void
}

function normalizeMoversPrefs(raw?: Partial<MoversPrefs> | null): MoversPrefs {
  return {
    market: raw?.market === 'USD' || raw?.market === 'CAD' || raw?.market === 'ALL' ? raw.market : 'ALL',
    capTier: raw?.capTier === 'ALL_CAPS' || raw?.capTier === 'MID_LARGE' ? raw.capTier : 'MID_LARGE'
  }
}

function fmtCap(capB: number): string {
  if (!Number.isFinite(capB) || capB <= 0) return '—'
  if (capB >= 1000) return `$${(capB / 1000).toFixed(2)}T`
  if (capB >= 1) return `$${capB.toFixed(1)}B`
  return `$${(capB * 1000).toFixed(0)}M`
}

function fmtVol(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return '—'
  if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(1)}M`
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(0)}K`
  return String(Math.round(vol))
}

function heatCellClass(pct: number): string {
  if (pct >= 4.0) return 'heat-pos-strong'
  if (pct > 0.05) return 'heat-pos'
  if (pct <= -4.0) return 'heat-neg-strong'
  if (pct < -0.05) return 'heat-neg'
  return ''
}

export const WholeMarketMoversBoard: React.FC<WholeMarketMoversBoardProps> = ({
  filterText = '',
  refreshToken = 0,
  onSelectSymbol,
  onOpenEquityResearch
}) => {
  const [prefs, setPrefs] = useState<MoversPrefs>(() => normalizeMoversPrefs(getCachedPreferences().moversPrefs))
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs

  const [cacheMap, setCacheMap] = useState<Record<string, WholeMarketMoversPayload>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [watchlist, setWatchlist] = useState<string[]>(() => getSharedWatchlist())
  const lastRefreshTokenRef = useRef(refreshToken)

  useEffect(() => {
    return subscribePreferences((all) => {
      if (all.moversPrefs) {
        const next = normalizeMoversPrefs(all.moversPrefs)
        setPrefs((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }
      const nextWatch = getSharedWatchlist(all)
      setWatchlist((prev) => (JSON.stringify(prev) === JSON.stringify(nextWatch) ? prev : nextWatch))
    })
  }, [])

  const applyPrefs = (updater: MoversPrefs | ((prev: MoversPrefs) => MoversPrefs)): void => {
    const next = typeof updater === 'function' ? updater(prefsRef.current) : updater
    prefsRef.current = next
    setPrefs(next)
    updatePreferences({ moversPrefs: next })
  }

  const cacheKey = `${prefs.market}:${prefs.capTier}`
  const activeData = cacheMap[cacheKey] || null

  const loadMovers = (market: MoversPrefs['market'], capTier: MoversPrefs['capTier'], force = false): void => {
    const key = `${market}:${capTier}`
    setLoading(true)
    setError('')
    terminalApi
      .getWholeMarketMovers(market, capTier, force)
      .then((res) => {
        setCacheMap((prev) => ({ ...prev, [key]: res }))
        setError('')
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load whole-market movers')
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!cacheMap[cacheKey]) {
      loadMovers(prefs.market, prefs.capTier, false)
    }
  }, [cacheKey])

  useEffect(() => {
    if (refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken
      loadMovers(prefsRef.current.market, prefsRef.current.capTier, true)
    }
  }, [refreshToken])

  const watchSet = useMemo(() => new Set(watchlist.map((s) => s.toUpperCase())), [watchlist])

  const filterRows = (rows: WholeMarketMoverRow[]): WholeMarketMoverRow[] => {
    const q = filterText.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (r) =>
        r.symbol.toLowerCase().includes(q) ||
        r.display_symbol.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.exchange.toLowerCase().includes(q) ||
        r.currency.toLowerCase().includes(q)
    )
  }

  const panels = useMemo(() => {
    if (!activeData) return []
    return [
      {
        id: 'GAINERS',
        title: 'TOP GAINERS (WHOLE MARKET)',
        accent: '#00e676',
        extraColLabel: 'Mkt Cap',
        rows: filterRows(activeData.gainers)
      },
      {
        id: 'LOSERS',
        title: 'TOP LOSERS (WHOLE MARKET)',
        accent: '#ff3b5c',
        extraColLabel: 'Mkt Cap',
        rows: filterRows(activeData.losers)
      },
      {
        id: 'ACTIVES',
        title: 'MOST ACTIVE BY VOLUME (WHOLE MARKET)',
        accent: '#00d2ff',
        extraColLabel: 'Volume',
        rows: filterRows(activeData.most_active)
      },
      {
        id: 'EXTENDED',
        title: 'MOST EXTENDED (VS 50D MA)',
        accent: '#ffb000',
        extraColLabel: '50D Ext',
        rows: filterRows(activeData.extended)
      }
    ]
  }, [activeData, filterText])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 6, minHeight: '100%' }}>
      {/* Whole-Market Movers Toolbar */}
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
            | WHOLE-MARKET MOVERS SCANNER
          </span>

          {/* Market / Currency Filter */}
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
                ['ALL', 'USD + CAD (All)'],
                ['USD', '🇺🇸 US Market'],
                ['CAD', '🇨🇦 Canada (TSX)']
              ] as const
            ).map(([mid, mlbl]) => {
              const active = prefs.market === mid
              return (
                <button
                  key={mid}
                  type="button"
                  className="mono"
                  onClick={() => applyPrefs((prev) => ({ ...prev, market: mid }))}
                  style={{
                    border: 'none',
                    borderRadius: 12,
                    padding: '2px 9px',
                    fontSize: 10,
                    fontWeight: active ? 800 : 600,
                    cursor: 'pointer',
                    background: active ? (mid === 'CAD' ? '#7f1d1d' : mid === 'USD' ? '#1e3a5f' : '#252b3b') : 'transparent',
                    color: active ? '#fff' : '#94a3b8'
                  }}
                >
                  {mlbl}
                </button>
              )
            })}
          </div>

          {/* Cap Tier Filter */}
          <div style={{ display: 'inline-flex', gap: 3 }}>
            {(
              [
                ['MID_LARGE', 'Mid & Large ($2B+)'],
                ['ALL_CAPS', 'All Caps ($300M+)']
              ] as const
            ).map(([tid, tlbl]) => (
              <button
                key={tid}
                type="button"
                className={`terminal-btn ${prefs.capTier === tid ? 'cyan-active' : ''}`}
                style={{ fontSize: 9.5, padding: '2px 7px' }}
                onClick={() => applyPrefs((prev) => ({ ...prev, capTier: tid }))}
              >
                {tlbl}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {activeData && (
            <span className="mono muted" style={{ fontSize: 9.5 }}>
              Source: <strong style={{ color: '#cbd5e1' }}>{activeData.source.replace(/_/g, ' ')}</strong> ·{' '}
              {activeData.counts.usd} US / {activeData.counts.cad} CA scanned
            </span>
          )}
          <button
            type="button"
            className="terminal-btn"
            style={{ fontSize: 10, padding: '2px 7px' }}
            onClick={() => loadMovers(prefs.market, prefs.capTier, true)}
          >
            {loading ? 'SCANNING...' : '↻ RESCAN'}
          </button>
        </div>
      </div>

      {error && (
        <WorkspaceErrorBanner
          title="Whole-Market Movers Error"
          message={error}
          onRetry={() => loadMovers(prefs.market, prefs.capTier, true)}
        />
      )}

      {loading && !activeData ? (
        <div className="section-card mono muted" style={{ padding: 36, textAlign: 'center', fontSize: 11 }}>
          Scanning entire US (NYSE / NASDAQ / AMEX) &amp; Canadian (TSX / TSXV) markets for top gainers, losers, volume &amp; extensions...
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))',
            gap: 6,
            flex: 1
          }}
        >
          {panels.map((col) => (
            <div key={col.id} className="fincept-box" style={{ display: 'flex', flexDirection: 'column', minHeight: 340 }}>
              <div className="fincept-box-header">
                <span>
                  <span style={{ color: col.accent, fontWeight: 900, marginRight: 5 }}>|</span>
                  {col.title}
                </span>
                <span className="mono muted" style={{ fontSize: 9.5 }}>
                  {col.rows.length} names
                </span>
              </div>
              <div style={{ flex: 1, overflow: 'auto', maxHeight: 420 }}>
                <table className="data-table">
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2, background: '#0c0e14' }}>
                    <tr>
                      <th>Ticker / Name</th>
                      <th className="num">Last</th>
                      <th className="num">Chg %</th>
                      <th className="num">{col.extraColLabel}</th>
                      <th className="num">Rel Vol</th>
                      <th style={{ width: 26 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {col.rows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="mono muted" style={{ padding: 18, textAlign: 'center', fontSize: 10.5 }}>
                          No whole-market movers match the active filter.
                        </td>
                      </tr>
                    ) : (
                      col.rows.map((r) => {
                        const inWatch = watchSet.has(r.symbol.toUpperCase())
                        return (
                          <tr
                            key={`${col.id}-${r.symbol}`}
                            style={{ cursor: 'pointer' }}
                            title={`${r.symbol} — ${r.name} (${r.exchange}) | Click: Select Chart · Double-click: Full Charts Tab`}
                            onClick={() => onSelectSymbol(r.symbol)}
                            onDoubleClick={() => onOpenEquityResearch(r.symbol)}
                          >
                            <td style={{ maxWidth: 195, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              <span
                                className="mono"
                                style={{
                                  fontWeight: 800,
                                  fontSize: 10.5,
                                  color: '#00d2ff',
                                  marginRight: 5
                                }}
                              >
                                {r.display_symbol}
                              </span>
                              <span
                                className="mono"
                                style={{
                                  fontSize: 8,
                                  padding: '0 3px',
                                  borderRadius: 2,
                                  marginRight: 5,
                                  background: r.currency === 'CAD' ? 'rgba(239,68,68,0.22)' : 'rgba(56,189,248,0.14)',
                                  color: r.currency === 'CAD' ? '#fca5a5' : '#7dd3fc'
                                }}
                              >
                                {r.currency}
                              </span>
                              <span className="muted" style={{ fontSize: 10 }}>
                                {r.name}
                              </span>
                            </td>
                            <td className="num" style={{ fontWeight: 700 }}>
                              {r.currency === 'CAD' ? 'C$' : '$'}
                              {r.last.toFixed(2)}
                            </td>
                            <td className={`num ${heatCellClass(r.chg_pct)}`} style={{ fontWeight: 700 }}>
                              {r.chg_pct >= 0 ? '+' : ''}
                              {r.chg_pct.toFixed(2)}%
                            </td>
                            <td className="num mono" style={{ fontSize: 10 }}>
                              {col.id === 'ACTIVES' ? (
                                <span className="amber">{fmtVol(r.volume)}</span>
                              ) : col.id === 'EXTENDED' ? (
                                <span className={r.ext_50d_pct >= 0 ? 'pos' : 'neg'} style={{ fontWeight: 700 }}>
                                  {r.ext_50d_pct >= 0 ? '+' : ''}
                                  {r.ext_50d_pct.toFixed(1)}%
                                </span>
                              ) : (
                                <span className="muted">{fmtCap(r.market_cap_b)}</span>
                              )}
                            </td>
                            <td className="num mono" style={{ fontSize: 10 }}>
                              {r.rel_vol > 0 ? (
                                <span style={{ color: r.rel_vol >= 2.0 ? '#ffb000' : '#94a3b8', fontWeight: r.rel_vol >= 2.0 ? 800 : 500 }}>
                                  {r.rel_vol.toFixed(1)}x
                                </span>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                className="terminal-btn"
                                disabled={inWatch}
                                title={inWatch ? `${r.symbol} is already in your Watchlist` : `Add ${r.symbol} to Synced Watchlist`}
                                style={{
                                  padding: '0 4px',
                                  fontSize: 9,
                                  color: inWatch ? '#475569' : '#c084fc',
                                  borderColor: inWatch ? '#1e293b' : 'rgba(192, 132, 252, 0.4)'
                                }}
                                onClick={() => addToSharedWatchlist(r.symbol)}
                              >
                                {inWatch ? '✓' : '+W'}
                              </button>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
