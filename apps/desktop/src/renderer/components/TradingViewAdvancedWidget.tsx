import React, { useEffect, useRef, useState } from 'react'
import { OhlcvBar, terminalApi } from '../lib/api'
import { resolveTradingViewSymbol, TV_ADVANCED_SCRIPT } from '../lib/tvSymbols'
import { SynchronizedCausalCanvas } from './SynchronizedCausalCanvas'

interface TradingViewAdvancedWidgetProps {
  symbol: string
  interval?: string
  height?: number | string
  hideSideToolbar?: boolean
}

const TV_INTERVALS = [
  { id: '15', label: '15m', localTf: '15m' },
  { id: '60', label: '1H', localTf: '1h' },
  { id: 'D', label: '1D', localTf: '1d' },
  { id: 'W', label: '1W', localTf: '1w' }
] as const

export const TradingViewAdvancedWidget: React.FC<TradingViewAdvancedWidgetProps> = ({
  symbol,
  interval = 'D',
  height = 480,
  hideSideToolbar = false
}) => {
  const [chartEngine, setChartEngine] = useState<'TRADINGVIEW' | 'LOCAL'>('TRADINGVIEW')
  const [activeInterval, setActiveInterval] = useState<string>(interval)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [tvStatus, setTvStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const hostRef = useRef<HTMLDivElement | null>(null)

  // Local DuckDB Candlestick fallback state
  const [localBars, setLocalBars] = useState<OhlcvBar[]>([])
  const [localLoading, setLocalLoading] = useState(false)
  const [localErr, setLocalErr] = useState('')

  const tvSymbol = resolveTradingViewSymbol(symbol)

  // Official TradingView embed-widget-advanced-chart.js script mount (matches proven tv-impl architecture)
  useEffect(() => {
    if (chartEngine !== 'TRADINGVIEW') return
    const host = hostRef.current
    if (!host) return

    setTvStatus('loading')

    const container = document.createElement('div')
    container.className = 'tradingview-widget-container'
    container.style.width = '100%'
    container.style.height = '100%'

    const widget = document.createElement('div')
    widget.className = 'tradingview-widget-container__widget'
    widget.style.width = '100%'
    widget.style.height = 'calc(100% - 20px)'

    const credit = document.createElement('div')
    credit.className = 'tradingview-widget-copyright'
    credit.style.fontSize = '10px'
    credit.style.lineHeight = '18px'
    credit.style.textAlign = 'right'
    credit.style.paddingRight = '8px'
    credit.style.color = '#64748b'
    const link = document.createElement('a')
    link.href = `https://www.tradingview.com/symbols/${encodeURIComponent(tvSymbol.replace(/:/g, '-'))}/`
    link.rel = 'noopener nofollow'
    link.target = '_blank'
    link.style.color = '#00d2ff'
    link.textContent = `${tvSymbol} Chart`
    const by = document.createElement('span')
    by.textContent = ' by TradingView'
    credit.append(link, by)

    const script = document.createElement('script')
    script.src = TV_ADVANCED_SCRIPT
    script.async = true
    script.type = 'text/javascript'
    script.text = JSON.stringify({
      autosize: true,
      symbol: tvSymbol,
      interval: activeInterval,
      timezone: 'America/New_York',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#000000',
      gridColor: 'rgba(255, 255, 255, 0.045)',
      hide_top_toolbar: false,
      hide_side_toolbar: hideSideToolbar,
      hide_legend: false,
      allow_symbol_change: true,
      calendar: false,
      hide_volume: false,
      withdateranges: true,
      support_host: 'https://www.tradingview.com'
    })

    script.onerror = () => setTvStatus('failed')
    container.append(widget, credit, script)
    host.replaceChildren(container)

    const poll = window.setInterval(() => {
      const iframe = container.querySelector('iframe')
      if (iframe) {
        setTvStatus('ready')
        window.clearInterval(poll)
      }
    }, 250)

    const timeout = window.setTimeout(() => {
      window.clearInterval(poll)
      if (!container.querySelector('iframe')) {
        setTvStatus('failed')
      }
    }, 15000)

    return () => {
      window.clearInterval(poll)
      window.clearTimeout(timeout)
      host.replaceChildren()
    }
  }, [chartEngine, tvSymbol, activeInterval, hideSideToolbar, reloadNonce])

  // Local DuckDB Candlesticks Loader
  useEffect(() => {
    if (chartEngine !== 'LOCAL') return
    let cancelled = false
    const tfObj = TV_INTERVALS.find((x) => x.id === activeInterval) || TV_INTERVALS[2]
    const force = reloadNonce > 0
    setLocalLoading(true)
    setLocalErr('')
    terminalApi
      .getOhlcv(symbol, tfObj.localTf, tfObj.localTf === '1d' || tfObj.localTf === '1w' ? 1825 : 90, force)
      .then((res) => {
        if (!cancelled) {
          setLocalBars(res.bars || [])
          if (force) setReloadNonce(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLocalErr(err instanceof Error ? err.message : 'Failed to load OHLCV')
          if (force) setReloadNonce(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLocalLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chartEngine, symbol, activeInterval, reloadNonce])

  const numericHeight = typeof height === 'number' ? height : 480

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: typeof height === 'number' ? `${height}px` : height,
        background: '#050507',
        border: '1px solid var(--border-subtle)',
        overflow: 'hidden'
      }}
    >
      {/* Chart Mode & Timeframe Control Strip */}
      <div
        style={{
          height: 27,
          background: '#090b10',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 6px',
          gap: 6,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className={`terminal-btn ${chartEngine === 'TRADINGVIEW' ? 'active' : ''}`}
            style={{ padding: '1px 6px', fontSize: 10 }}
            onClick={() => setChartEngine('TRADINGVIEW')}
          >
            TRADINGVIEW ({tvSymbol})
          </button>
          <button
            className={`terminal-btn ${chartEngine === 'LOCAL' ? 'cyan-active' : ''}`}
            style={{ padding: '1px 6px', fontSize: 10 }}
            onClick={() => setChartEngine('LOCAL')}
          >
            LOCAL CANDLES (DUCKDB)
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {TV_INTERVALS.map((iv) => (
            <button
              key={iv.id}
              className={`terminal-btn ${activeInterval === iv.id ? 'cyan-active' : ''}`}
              style={{ padding: '1px 5px', fontSize: 9.5 }}
              onClick={() => setActiveInterval(iv.id)}
            >
              {iv.label}
            </button>
          ))}
          <button
            className="terminal-btn"
            style={{ padding: '1px 6px', fontSize: 10, marginLeft: 3 }}
            title="Reload Chart"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            ↻
          </button>
        </div>
      </div>

      {/* Chart Canvas Area */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0, width: '100%' }}>
        {chartEngine === 'TRADINGVIEW' ? (
          <>
            <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
            {tvStatus === 'loading' && (
              <div
                className="mono muted"
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(5, 5, 7, 0.9)',
                  pointerEvents: 'none'
                }}
              >
                Connecting TradingView Advanced Chart ({tvSymbol})...
              </div>
            )}
            {tvStatus === 'failed' && (
              <div
                className="mono muted"
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  background: '#050507'
                }}
              >
                <span>TradingView widget could not load for {tvSymbol}.</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="terminal-btn" onClick={() => setReloadNonce((n) => n + 1)}>
                    ↻ Retry TradingView
                  </button>
                  <button className="terminal-btn active" onClick={() => setChartEngine('LOCAL')}>
                    Switch to Local DuckDB Candlesticks
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div style={{ width: '100%', height: '100%', overflow: 'auto', padding: 4 }}>
            {localLoading && localBars.length === 0 ? (
              <div className="mono muted" style={{ padding: 28, textAlign: 'center' }}>
                Loading local DuckDB OHLCV bars for {symbol}...
              </div>
            ) : localErr ? (
              <div className="mono neg" style={{ padding: 20, textAlign: 'center' }}>
                {localErr}
              </div>
            ) : (
              <SynchronizedCausalCanvas
                symbol={symbol}
                bars={localBars}
                showSma50
                showSma200
                height={Math.max(260, numericHeight - 72)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
