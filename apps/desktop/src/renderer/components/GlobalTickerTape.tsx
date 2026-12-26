import React, { useEffect, useMemo, useRef, useState } from 'react'
import { SparklineSvg } from './MiniSvgCharts'
import { terminalApi, TickerTapeItem } from '../lib/api'
import {
  addToSharedWatchlist,
  getCachedPreferences,
  getSharedWatchlist,
  getTickerTapePrefs,
  removeFromSharedWatchlist,
  subscribePreferences,
  TickerTapePrefs,
  updatePreferences
} from '../lib/preferences'

interface GlobalTickerTapeProps {
  activeSymbol: string
  onSelectSymbol: (sym: string) => void
  onOpenChart: (sym: string) => void
}

const LIVE_TAPE_REFRESH_MS = 3 * 60 * 1000 // Live quote refresh every 3 minutes while OpenTerminal is open

const SPEED_CYCLE: Array<TickerTapePrefs['speed']> = ['SLOW', 'NORMAL', 'FAST']
const SPEED_LABEL: Record<TickerTapePrefs['speed'], string> = {
  SLOW: '0.7x',
  NORMAL: '1.0x',
  FAST: '1.6x'
}
const SEC_PER_CHIP: Record<TickerTapePrefs['speed'], number> = {
  SLOW: 4.5,
  NORMAL: 2.9,
  FAST: 1.75
}

function fmtTapePrice(val: number): string {
  if (!Number.isFinite(val)) return '—'
  if (val >= 1000) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (val >= 1) return val.toFixed(2)
  return val.toFixed(4)
}

function badgeMeta(item: TickerTapeItem): { label: string; cls: string } {
  if (item.group === 'HOLDING') return { label: 'HOLD', cls: 'tape-tag-hold' }
  if (item.group === 'WATCHLIST') return { label: 'WATCH', cls: 'tape-tag-watch' }
  if (item.symbol.startsWith('^')) return { label: 'IDX', cls: 'tape-tag-idx' }
  return { label: 'CORE', cls: 'tape-tag-idx' }
}

export const GlobalTickerTape: React.FC<GlobalTickerTapeProps> = ({
  activeSymbol,
  onSelectSymbol,
  onOpenChart
}) => {
  const [tapePrefs, setTapePrefs] = useState<TickerTapePrefs>(() => getTickerTapePrefs())
  const [watchlist, setWatchlist] = useState<string[]>(() => getSharedWatchlist())
  const [items, setItems] = useState<TickerTapeItem[]>([])
  const [holdingsList, setHoldingsList] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [newWatchInput, setNewWatchInput] = useState('')
  const [newCoreInput, setNewCoreInput] = useState('')
  const [flashMap, setFlashMap] = useState<Record<string, 'up' | 'down'>>({})

  const prevPricesRef = useRef<Record<string, number>>({})
  const flashTimerRef = useRef<number | null>(null)
  const fetchSeqRef = useRef(0)

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
      }
    }
  }, [])

  // Live 3-way sync with Portfolio Watchlist, Markets "MY WATCHLIST" & permanent ~/.config/open-terminal/preferences.json
  useEffect(() => {
    return subscribePreferences((prefs) => {
      const nextTape = getTickerTapePrefs(prefs)
      const nextWatch = getSharedWatchlist(prefs)
      setTapePrefs((prev) => (JSON.stringify(prev) === JSON.stringify(nextTape) ? prev : nextTape))
      setWatchlist((prev) => (JSON.stringify(prev) === JSON.stringify(nextWatch) ? prev : nextWatch))
    })
  }, [])

  const saveTapePrefs = (patch: Partial<TickerTapePrefs>): void => {
    const next: TickerTapePrefs = { ...tapePrefs, ...patch }
    setTapePrefs(next)
    updatePreferences({ tickerTapePrefs: next })
  }

  // Merge core + synced watchlist (respecting group toggles)
  const effectiveCore = useMemo(
    () => (tapePrefs.showCore ? tapePrefs.coreSymbols : []),
    [tapePrefs.showCore, tapePrefs.coreSymbols]
  )
  const effectiveWatch = useMemo(
    () => (tapePrefs.showWatchlist ? watchlist : []),
    [tapePrefs.showWatchlist, watchlist]
  )
  const querySig = `${effectiveCore.join(',')}|${effectiveWatch.join(',')}|${tapePrefs.showHoldings}`

  const fetchTape = (force = false): void => {
    if (tapePrefs.hidden) return
    const reqSeq = ++fetchSeqRef.current
    setLoading(true)
    terminalApi
      .getGlobalTickerTape({
        coreSymbols: effectiveCore,
        watchlist: effectiveWatch,
        includeHoldings: tapePrefs.showHoldings,
        force
      })
      .then((res) => {
        if (fetchSeqRef.current !== reqSeq) return
        const nextItems = res.items || []
        // Detect real price ticks for subtle emerald/crimson flash micro-interaction
        const flashes: Record<string, 'up' | 'down'> = {}
        for (const it of nextItems) {
          const prev = prevPricesRef.current[it.symbol]
          if (prev !== undefined && Math.abs(it.last - prev) > 1e-6) {
            flashes[it.symbol] = it.last > prev ? 'up' : 'down'
          }
          prevPricesRef.current[it.symbol] = it.last
        }
        setItems(nextItems)
        setHoldingsList(res.holdings || [])
        if (Object.keys(flashes).length > 0) {
          setFlashMap(flashes)
          if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
          flashTimerRef.current = window.setTimeout(() => setFlashMap({}), 800)
        }
      })
      .catch(() => {
        // Keep last good tape on transient offline/boot ticks
      })
      .finally(() => {
        if (fetchSeqRef.current === reqSeq) setLoading(false)
      })
  }

  // Fetch on mount & whenever Core / Watchlist / Holdings toggle changes
  useEffect(() => {
    if (tapePrefs.hidden) return
    fetchTape(false)
  }, [querySig, tapePrefs.hidden])

  // Periodic live refresh every 3 minutes while OpenTerminal is open
  useEffect(() => {
    if (tapePrefs.hidden) return
    const id = window.setInterval(() => fetchTape(true), LIVE_TAPE_REFRESH_MS)
    return () => window.clearInterval(id)
  }, [querySig, tapePrefs.hidden])

  // Instant sync when user books/edits a position in Portfolio tab (same window + across Pop-Out windows)
  useEffect(() => {
    const onPortfolioChange = (): void => {
      fetchTape(true)
    }
    window.addEventListener('openterminal:portfolio-updated', onPortfolioChange)
    let bc: BroadcastChannel | null = null
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('open-terminal-portfolio-sync')
        bc.onmessage = () => onPortfolioChange()
      }
    } catch {
      bc = null
    }
    return () => {
      window.removeEventListener('openterminal:portfolio-updated', onPortfolioChange)
      bc?.close()
    }
  }, [querySig, tapePrefs.hidden])

  // Build mathematically guaranteed seamless half-track (>= 12 chips per half so 0% -> -50% NEVER shows a gap on 4K/5K monitors)
  const halfTrack = useMemo(() => {
    if (items.length === 0) return []
    const reps = Math.max(1, Math.ceil(12 / items.length))
    const out: TickerTapeItem[] = []
    for (let r = 0; r < reps; r++) {
      out.push(...items)
    }
    return out
  }, [items])

  const durationSec = Math.max(16, Math.round(halfTrack.length * SEC_PER_CHIP[tapePrefs.speed]))

  const addCoreSymbols = (raw: string): void => {
    const parsed = raw
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
    if (!parsed.length) return
    const next = Array.from(new Set([...tapePrefs.coreSymbols, ...parsed])).slice(0, 12)
    saveTapePrefs({ coreSymbols: next, showCore: true })
    setNewCoreInput('')
  }

  const removeCoreSymbol = (sym: string): void => {
    saveTapePrefs({ coreSymbols: tapePrefs.coreSymbols.filter((s) => s !== sym) })
  }

  // If user collapsed the tape, render nothing here (App sub-bar renders a tiny restore pill)
  if (tapePrefs.hidden) {
    return null
  }

  const renderChip = (item: TickerTapeItem, keyStr: string): React.ReactNode => {
    const isPos = item.chg_pct > 0.005
    const isNeg = item.chg_pct < -0.005
    const dirCls = isPos ? 'up' : isNeg ? 'down' : 'flat'
    const flash = flashMap[item.symbol]
    const isFocused = item.symbol.toUpperCase() === activeSymbol.toUpperCase()
    const tag = badgeMeta(item)

    return (
      <button
        key={keyStr}
        type="button"
        className={`ticker-chip ${dirCls} ${isFocused ? 'active-sym' : ''} ${flash ? `flash-${flash}` : ''}`}
        title={`${item.name} (${item.symbol}) · ${item.group} · ${item.chg >= 0 ? '+' : ''}${item.chg.toFixed(2)} (${item.chg_pct >= 0 ? '+' : ''}${item.chg_pct.toFixed(2)}%) — Click: Sync Active Ticker · Double-Click: Open Chart`}
        onClick={() => onSelectSymbol(item.symbol)}
        onDoubleClick={() => onOpenChart(item.symbol)}
      >
        <span className={`tape-tag ${tag.cls}`}>{tag.label}</span>
        <span className="ticker-chip-sym">{item.display_label}</span>
        <span className="ticker-chip-px">{fmtTapePrice(item.last)}</span>
        <span className={`ticker-chip-chg ${isPos ? 'pos' : isNeg ? 'neg' : 'muted'}`}>
          {isPos ? '+' : isNeg ? '-' : ''}
          {Math.abs(item.chg_pct).toFixed(2)}%
        </span>
        {item.trend_5d && item.trend_5d.length >= 2 && (
          <span className="ticker-chip-spark">
            <SparklineSvg
              values={item.trend_5d}
              color={isPos ? '#2ee8a5' : isNeg ? '#f87171' : '#64748b'}
              width={40}
              height={15}
              interactive={false}
            />
          </span>
        )}
      </button>
    )
  }

  // Read cached preferences only for quick display count
  void getCachedPreferences

  return (
    <div className="global-ticker-bar">
      {/* Left Anchor Pill */}
      <div className="ticker-tape-lead mono">
        <span className="pos">●</span>
        <span>LIVE TAPE</span>
      </div>

      {/* Smooth Right-to-Left GPU Marquee Viewport (Pauses Immediately on Hover or Focus) */}
      <div className={`ticker-tape-viewport ${tapePrefs.paused ? 'is-paused' : ''}`}>
        {halfTrack.length === 0 ? (
          <div className="mono muted" style={{ fontSize: 10, paddingLeft: 28 }}>
            {loading
              ? 'Syncing S&P 500, NASDAQ, TSM, VIX, Portfolio Holdings & Watchlist...'
              : 'No ticker tape symbols enabled — click ⚙ on the right to add tickers.'}
          </div>
        ) : (
          <div
            className="ticker-tape-track"
            style={{ animationDuration: `${durationSec}s` }}
          >
            <div className="ticker-tape-group">
              {halfTrack.map((item, idx) => renderChip(item, `a-${idx}-${item.symbol}`))}
            </div>
            <div className="ticker-tape-group" aria-hidden="true">
              {halfTrack.map((item, idx) => renderChip(item, `b-${idx}-${item.symbol}`))}
            </div>
          </div>
        )}
      </div>

      {/* Right-Docked Minimalist Controls (Pause, Speed, Refresh, Tape & Watchlist Settings) */}
      <div className="ticker-tape-controls">
        <button
          type="button"
          className={`terminal-btn ${tapePrefs.paused ? 'active' : ''}`}
          style={{ padding: '1px 5px', fontSize: 9.5 }}
          title={tapePrefs.paused ? 'Resume scrolling tape' : 'Pause scrolling tape (also pauses automatically on hover)'}
          onClick={() => saveTapePrefs({ paused: !tapePrefs.paused })}
        >
          {tapePrefs.paused ? '▶' : '⏸'}
        </button>

        <button
          type="button"
          className="terminal-btn"
          style={{ padding: '1px 5px', fontSize: 9.5, minWidth: 32 }}
          title="Cycle scroll speed (Slow 0.7x · Normal 1.0x · Fast 1.6x)"
          onClick={() => {
            const next = SPEED_CYCLE[(SPEED_CYCLE.indexOf(tapePrefs.speed) + 1) % SPEED_CYCLE.length]
            saveTapePrefs({ speed: next })
          }}
        >
          {SPEED_LABEL[tapePrefs.speed]}
        </button>

        <button
          type="button"
          className="terminal-btn"
          style={{ padding: '1px 5px', fontSize: 9.5 }}
          title="Refresh live tape quotes now"
          onClick={() => fetchTape(true)}
        >
          {loading ? '…' : '↻'}
        </button>

        <button
          type="button"
          className={`terminal-btn ${configOpen ? 'cyan-active' : ''}`}
          style={{ padding: '1px 6px', fontSize: 9.5 }}
          title="Configure Banner Streams, Core Indices & Synced Watchlist"
          onClick={() => setConfigOpen((v) => !v)}
        >
          ⚙
        </button>
      </div>

      {/* Floating Tape & Synced Watchlist Customizer Popover */}
      {configOpen && (
        <div className="ticker-tape-popover mono">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span className="orange" style={{ fontWeight: 800, fontSize: 10.5 }}>
              ⚙ GLOBAL TICKER TAPE & SYNCED WATCHLIST
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="terminal-btn"
                style={{ fontSize: 9.5, padding: '1px 6px' }}
                onClick={() => {
                  setConfigOpen(false)
                  saveTapePrefs({ hidden: true })
                }}
              >
                Hide Tape
              </button>
              <button
                type="button"
                className="terminal-btn active"
                style={{ fontSize: 9.5, padding: '1px 6px' }}
                onClick={() => setConfigOpen(false)}
              >
                Done
              </button>
            </div>
          </div>

          {/* Stream Toggles */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 8, fontSize: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={tapePrefs.showCore}
                onChange={(e) => saveTapePrefs({ showCore: e.target.checked })}
              />
              <span className="amber">Core ({tapePrefs.coreSymbols.length})</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={tapePrefs.showHoldings}
                onChange={(e) => saveTapePrefs({ showHoldings: e.target.checked })}
              />
              <span className="cyan">Portfolio Holdings ({holdingsList.length})</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={tapePrefs.showWatchlist}
                onChange={(e) => saveTapePrefs({ showWatchlist: e.target.checked })}
              />
              <span style={{ color: '#c084fc' }}>Synced Watchlist ({watchlist.length})</span>
            </label>
          </div>

          {/* Core Symbols Editor */}
          <div style={{ marginBottom: 8 }}>
            <div className="muted" style={{ fontSize: 9.5, marginBottom: 4 }}>
              CORE ANCHORS (S&P 500, NASDAQ, TSM, VIX — Add e.g. ^GSPTSE, BTC-USD):
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
              {tapePrefs.coreSymbols.map((s) => (
                <span key={s} className="tape-pill-chip">
                  <span className="amber">{s}</span>
                  <button type="button" onClick={() => removeCoreSymbol(s)}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            <form
              style={{ display: 'flex', gap: 4 }}
              onSubmit={(e) => {
                e.preventDefault()
                addCoreSymbols(newCoreInput)
              }}
            >
              <input
                className="input-dark"
                style={{ flex: 1, fontSize: 10 }}
                placeholder="Add core symbol e.g. ^GSPTSE, GC=F, BTC-USD"
                value={newCoreInput}
                onChange={(e) => setNewCoreInput(e.target.value.toUpperCase())}
              />
              <button type="submit" className="terminal-btn" style={{ fontSize: 9.5 }}>
                + CORE
              </button>
            </form>
          </div>

          {/* Synced Watchlist Editor (Synced live with Portfolio Tab + Markets "MY WATCHLIST") */}
          <div>
            <div className="muted" style={{ fontSize: 9.5, marginBottom: 4 }}>
              SYNCED WATCHLIST (SHARED LIVE WITH PORTFOLIO & MARKETS):
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
              {watchlist.map((s) => (
                <span key={s} className="tape-pill-chip">
                  <span style={{ color: '#c084fc' }}>{s}</span>
                  <button type="button" onClick={() => removeFromSharedWatchlist(s)}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            <form
              style={{ display: 'flex', gap: 4 }}
              onSubmit={(e) => {
                e.preventDefault()
                addToSharedWatchlist(newWatchInput)
                setNewWatchInput('')
              }}
            >
              <input
                className="input-dark"
                style={{ flex: 1, fontSize: 10 }}
                placeholder="Add watchlist tickers e.g. PLTR, AMD, AVGO, RY.TO"
                value={newWatchInput}
                onChange={(e) => setNewWatchInput(e.target.value.toUpperCase())}
              />
              <button type="submit" className="terminal-btn cyan-active" style={{ fontSize: 9.5 }}>
                + WATCH
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
