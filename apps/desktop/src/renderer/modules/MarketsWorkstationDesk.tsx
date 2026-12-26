import React, { useEffect, useState } from 'react'
import { SynchronizedCausalCanvas } from '../components/SynchronizedCausalCanvas'
import { OhlcvBar, QuoteItem, terminalApi } from '../lib/api'
import { ModuleMnemonic } from '../lib/commandParser'

interface MarketsDeskProps {
  mode: 'GP' | 'WEI'
  symbol: string
  timeframe: string
  onChangeSymbol: (sym: string) => void
  onChangeTimeframe: (tf: string) => void
  onNavigateModule: (mnemonic: ModuleMnemonic, sym?: string) => void
  onCrosshairSync?: (unixTs: number | null) => void
}

const WATCHLIST_TABS = [
  { id: 'EQUITIES', label: 'US Equities' },
  { id: 'WEI', label: 'World Indices (WEI)' },
  { id: 'FX', label: 'FX Spot (FXC)' },
  { id: 'FUTURES', label: 'Futures (CT)' },
  { id: 'CREDIT_RATES_ETFS', label: 'Rates & Credit ETFs' },
  { id: 'VOLATILITY', label: 'Vol Indices' }
] as const

const TIMEFRAMES = ['5m', '15m', '1h', '1d', '1w'] as const

export const MarketsWorkstationDesk: React.FC<MarketsDeskProps> = ({
  mode,
  symbol,
  timeframe,
  onChangeSymbol,
  onChangeTimeframe,
  onNavigateModule,
  onCrosshairSync
}) => {
  const [activeCategory, setActiveCategory] = useState<string>(mode === 'WEI' ? 'WEI' : 'EQUITIES')
  const [quotes, setQuotes] = useState<QuoteItem[]>([])
  const [bars, setBars] = useState<OhlcvBar[]>([])
  const [showSma50, setShowSma50] = useState(true)
  const [showSma200, setShowSma200] = useState(true)
  const [loadingChart, setLoadingChart] = useState(false)
  const [loadingQuotes, setLoadingQuotes] = useState(false)

  useEffect(() => {
    if (mode === 'WEI' && activeCategory === 'EQUITIES') {
      setActiveCategory('WEI')
    }
  }, [mode])

  useEffect(() => {
    let cancelled = false
    setLoadingChart(true)
    terminalApi
      .getOhlcv(symbol, timeframe, timeframe === '1d' || timeframe === '1w' ? 2500 : 90)
      .then((res) => {
        if (!cancelled) setBars(res.bars)
      })
      .catch(() => {
        if (!cancelled) setBars([])
      })
      .finally(() => {
        if (!cancelled) setLoadingChart(false)
      })
    return () => {
      cancelled = true
    }
  }, [symbol, timeframe])

  useEffect(() => {
    let cancelled = false
    setLoadingQuotes(true)
    terminalApi
      .getQuotes(activeCategory)
      .then((res) => {
        if (!cancelled) setQuotes(res.quotes)
      })
      .catch(() => {
        if (!cancelled) setQuotes([])
      })
      .finally(() => {
        if (!cancelled) setLoadingQuotes(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeCategory])

  const latestBar = bars.length ? bars[bars.length - 1] : null
  const prevBar = bars.length > 1 ? bars[bars.length - 2] : latestBar
  const dayChg = latestBar && prevBar ? latestBar.close - prevBar.close : 0
  const dayChgPct = latestBar && prevBar && prevBar.close ? (dayChg / prevBar.close) * 100 : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {mode === 'GP' && (
        <div className="section-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span className="mono cyan" style={{ fontSize: 16, fontWeight: 800 }}>
                {symbol}
              </span>
              {latestBar && (
                <>
                  <span className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                    {latestBar.close.toFixed(symbol.includes('=X') ? 4 : 2)}
                  </span>
                  <span className={`mono ${dayChg >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                    {dayChg >= 0 ? '+' : ''}
                    {dayChg.toFixed(symbol.includes('=X') ? 4 : 2)} ({dayChgPct >= 0 ? '+' : ''}
                    {dayChgPct.toFixed(2)}%)
                  </span>
                </>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  className={`terminal-btn ${timeframe === tf ? 'active' : ''}`}
                  onClick={() => onChangeTimeframe(tf)}
                >
                  {tf.toUpperCase()}
                </button>
              ))}
              <button className={`terminal-btn ${showSma50 ? 'cyan-active' : ''}`} onClick={() => setShowSma50((v) => !v)}>
                SMA50
              </button>
              <button className={`terminal-btn ${showSma200 ? 'cyan-active' : ''}`} onClick={() => setShowSma200((v) => !v)}>
                SMA200
              </button>
              <button className="terminal-btn" onClick={() => onNavigateModule('OVRL', symbol)}>
                + Causal Overlay
              </button>
              <button className="terminal-btn" onClick={() => onNavigateModule('OMON', symbol)}>
                OMON
              </button>
              <button className="terminal-btn" onClick={() => onNavigateModule('FA', symbol)}>
                FA
              </button>
            </div>
          </div>

          {loadingChart && bars.length === 0 ? (
            <div className="mono muted" style={{ padding: 28, textAlign: 'center' }}>
              Loading {symbol} ({timeframe}) bars from DuckDB / Market Feed...
            </div>
          ) : (
            <SynchronizedCausalCanvas
              symbol={symbol}
              bars={bars}
              showSma50={showSma50}
              showSma200={showSma200}
              onCrosshairTimeChange={onCrosshairSync}
              height={285}
            />
          )}
        </div>
      )}

      {/* Multi-Asset Cross-Market Monitor */}
      <div className="section-card">
        <div className="section-title">
          <span>CROSS-ASSET LIVE & HISTORICAL MONITOR ({activeCategory})</span>
          <span className="muted">{loadingQuotes ? 'SYNCING...' : `${quotes.length} INSTRUMENTS`}</span>
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
          {WATCHLIST_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`terminal-btn ${activeCategory === tab.id ? 'active' : ''}`}
              onClick={() => setActiveCategory(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Instrument</th>
              <th>Desk</th>
              <th className="num">Last</th>
              <th className="num">Chg</th>
              <th className="num">Chg %</th>
              <th className="num">High</th>
              <th className="num">Low</th>
              <th className="num">Actions</th>
            </tr>
          </thead>
          <tbody>
            {quotes.map((q) => (
              <tr
                key={q.symbol}
                style={{ cursor: 'pointer', background: q.symbol === symbol ? 'rgba(0, 210, 255, 0.08)' : undefined }}
                onClick={() => onChangeSymbol(q.symbol)}
              >
                <td className="mono cyan" style={{ fontWeight: 700 }}>
                  {q.symbol}
                </td>
                <td>{q.name}</td>
                <td>
                  <span className="badge badge-amber">{q.group}</span>
                </td>
                <td className="num" style={{ fontWeight: 700 }}>
                  {q.price.toFixed(q.symbol.includes('=X') ? 4 : 2)}
                </td>
                <td className={`num ${q.change >= 0 ? 'pos' : 'neg'}`}>
                  {q.change >= 0 ? '+' : ''}
                  {q.change.toFixed(q.symbol.includes('=X') ? 4 : 2)}
                </td>
                <td className={`num ${q.change_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                  {q.change_pct >= 0 ? '+' : ''}
                  {q.change_pct.toFixed(2)}%
                </td>
                <td className="num muted">{q.high.toFixed(q.symbol.includes('=X') ? 4 : 2)}</td>
                <td className="num muted">{q.low.toFixed(q.symbol.includes('=X') ? 4 : 2)}</td>
                <td className="num" onClick={(e) => e.stopPropagation()}>
                  <button className="terminal-btn" style={{ padding: '1px 5px', fontSize: 10 }} onClick={() => onNavigateModule('GP', q.symbol)}>
                    GP
                  </button>{' '}
                  <button className="terminal-btn" style={{ padding: '1px 5px', fontSize: 10 }} onClick={() => onNavigateModule('OVRL', q.symbol)}>
                    OVRL
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
