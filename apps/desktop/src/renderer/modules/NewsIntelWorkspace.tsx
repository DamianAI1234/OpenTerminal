import React, { useEffect, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'

interface NewsIntelWorkspaceProps {
  symbol: string
  isActive?: boolean
  initialSection?: 'WIRE' | 'CONSENSUS'
  subModeNonce?: number
  onAskAiMacroBrief: (prompt: string, workflow?: 'CHAT' | 'EQUITY_BRIEF' | 'MACRO_REGIME' | 'OPTIONS_CHECK') => void
  onOpenValuationModels?: (sym: string) => void
}

const CAT_FILTERS = ['ALL', 'FED', 'INFLATION', 'LABOR_PMI', 'RATES_CREDIT', 'M&A', 'DERIVATIVES', 'EARNINGS'] as const

function fmtUsd(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—'
  const n = Number(val)
  if (!Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
  return `$${n.toLocaleString()}`
}

export const NewsIntelWorkspace: React.FC<NewsIntelWorkspaceProps> = ({
  symbol,
  isActive = true,
  initialSection = 'WIRE',
  subModeNonce = 0,
  onAskAiMacroBrief,
  onOpenValuationModels
}) => {
  const [section, setSection] = useState<'WIRE' | 'CONSENSUS'>(initialSection)
  const [scope, setScope] = useState<'ALL_WIRE' | 'TICKER'>('ALL_WIRE')
  const [category, setCategory] = useState<string>('ALL')
  const [search, setSearch] = useState('')
  const [feed, setFeed] = useState<Awaited<ReturnType<typeof terminalApi.getNewsFeed>> | null>(null)
  const [notes, setNotes] = useState<Awaited<ReturnType<typeof terminalApi.getResearchNotes>>['notes']>([])
  const [noteTitle, setNoteTitle] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [loadingWire, setLoadingWire] = useState(false)
  const [wireError, setWireError] = useState('')
  const [wireRetry, setWireRetry] = useState(0)

  // Wall Street Consensus & Estimates State (Housed inside News & Consensus tab)
  const [equityResearch, setEquityResearch] = useState<
    Awaited<ReturnType<typeof terminalApi.getFullEquityResearch>> | null
  >(null)
  const [loadedConsensusSym, setLoadedConsensusSym] = useState('')
  const [loadingConsensus, setLoadingConsensus] = useState(false)
  const [consensusError, setConsensusError] = useState('')
  const [consensusRetry, setConsensusRetry] = useState(0)
  const [hoverTone, setHoverTone] = useState<{ clientX: number; clientY: number } | null>(null)
  const [hoverTargetPin, setHoverTargetPin] = useState<{
    label: string
    price: number
    color: string
    clientX: number
    clientY: number
  } | null>(null)

  const [noteError, setNoteError] = useState('')

  useEffect(() => {
    setSection(initialSection)
  }, [initialSection, subModeNonce])

  // Load News Wire & Research Notes when active on WIRE
  useEffect(() => {
    if (!isActive || section !== 'WIRE') return
    let cancelled = false
    setLoadingWire(true)
    setWireError('')
    setFeed(null)
    Promise.all([
      terminalApi.getNewsFeed(scope === 'TICKER' ? symbol : undefined, category),
      terminalApi.getResearchNotes(scope === 'TICKER' ? symbol : undefined).catch(() => ({ notes: [] }))
    ])
      .then(([nRes, noteRes]) => {
        if (!cancelled) {
          setFeed(nRes)
          setNotes(noteRes.notes)
          setWireError('')
        }
      })
      .catch((err) => {
        if (!cancelled) setWireError(err instanceof Error ? err.message : 'Failed to load News & Macro Wire')
      })
      .finally(() => {
        if (!cancelled) setLoadingWire(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, section, scope, symbol, category, wireRetry])

  // Load Wall Street Consensus & Analyst Estimates when active on CONSENSUS
  useEffect(() => {
    if (!isActive || section !== 'CONSENSUS') return
    if (loadedConsensusSym === symbol && equityResearch && consensusRetry === 0) return
    let cancelled = false
    const isRetry = consensusRetry > 0
    setLoadingConsensus(true)
    setConsensusError('')
    terminalApi
      .getFullEquityResearch(symbol)
      .then((res) => {
        if (!cancelled) {
          setEquityResearch(res)
          setLoadedConsensusSym(symbol)
          setConsensusError('')
          if (isRetry) setConsensusRetry(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setConsensusError(err instanceof Error ? err.message : `Failed to load Wall St. Consensus for ${symbol}`)
          if (isRetry) setConsensusRetry(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingConsensus(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, section, symbol, consensusRetry])

  const openUrl = (url: string): void => {
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleAddNote = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!noteTitle.trim()) return
    setNoteError('')
    try {
      await terminalApi.addResearchNote({ symbol, title: noteTitle.trim(), body_md: noteBody })
      setNoteTitle('')
      setNoteBody('')
      const res = await terminalApi.getResearchNotes(scope === 'TICKER' ? symbol : undefined)
      setNotes(res.notes)
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : 'Failed to save research note')
    }
  }

  const items = (feed?.items || []).filter(
    (it) =>
      !search.trim() ||
      it.headline.toLowerCase().includes(search.toLowerCase()) ||
      it.source.toLowerCase().includes(search.toLowerCase())
  )
  const m = feed?.metrics
  const bullPct = m && m.total ? Math.round((m.bullish / m.total) * 100) : 33
  const bearPct = m && m.total ? Math.round((m.bearish / m.total) * 100) : 33
  const neutPct = Math.max(0, 100 - bullPct - bearPct)
  const targets = equityResearch?.consensus?.price_targets

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Top Subsection Switcher: NEWS & MACRO WIRE | WALL ST. CONSENSUS & ESTIMATES */}
      <div
        style={{
          background: '#08090c',
          borderBottom: '1px solid var(--border-subtle)',
          padding: '5px 8px',
          display: 'flex',
          flexDirection: 'column',
          gap: 5
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <button
              className={`terminal-btn ${section === 'WIRE' ? 'active' : ''}`}
              onClick={() => setSection('WIRE')}
            >
              NEWS & MACRO WIRE
            </button>
            <button
              className={`terminal-btn ${section === 'CONSENSUS' ? 'active' : ''}`}
              onClick={() => setSection('CONSENSUS')}
            >
              WALL ST. CONSENSUS & ESTIMATES ({symbol})
            </button>

            {section === 'WIRE' && (
              <>
                <span style={{ width: 6 }} />
                <input
                  className="input-dark"
                  style={{ width: 155 }}
                  placeholder="Search wire..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button
                  className={`terminal-btn ${scope === 'ALL_WIRE' ? 'cyan-active' : ''}`}
                  onClick={() => setScope('ALL_WIRE')}
                >
                  GLOBAL WIRE
                </button>
                <button
                  className={`terminal-btn ${scope === 'TICKER' ? 'cyan-active' : ''}`}
                  onClick={() => setScope('TICKER')}
                >
                  ${symbol} ONLY
                </button>
                {CAT_FILTERS.map((c) => (
                  <button
                    key={c}
                    className={`terminal-btn ${category === c ? 'cyan-active' : ''}`}
                    style={{ padding: '2px 5px', fontSize: 10 }}
                    onClick={() => setCategory(c)}
                  >
                    {c}
                  </button>
                ))}
              </>
            )}
          </div>

          <div style={{ display: 'flex', gap: 5 }}>
            {section === 'CONSENSUS' && onOpenValuationModels && (
              <button className="terminal-btn" onClick={() => onOpenValuationModels(symbol)}>
                Compare vs Valuation Models ({symbol}) →
              </button>
            )}
            <button
              className="ai-glow-btn"
              onClick={() =>
                onAskAiMacroBrief(
                  section === 'CONSENSUS'
                    ? `Analyze Wall Street consensus targets, analyst ratings, EPS/revenue estimates, and recent bank upgrades/downgrades for ${symbol} in the context of today's macro regime.`
                    : 'Synthesize today’s live macro regime (PMI, CPI, Credit OAS, 2s10s) and breaking news wire into an actionable Fed rate-cut & cross-asset positioning brief.',
                  section === 'CONSENSUS' ? 'EQUITY_BRIEF' : 'MACRO_REGIME'
                )
              }
            >
              ✦ AI {section === 'CONSENSUS' ? `${symbol} Consensus` : 'Macro Context'} Brief
            </button>
          </div>
        </div>

        {/* Aggregate Sentiment / Tone Gauge Bar + Live Macro Regime Banner */}
        {section === 'WIRE' && (
          <div
            className="mono"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 10.5,
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="muted">
                SOURCES <strong className="cyan">{m?.sources ?? 0}</strong> · ARTICLES{' '}
                <strong className="orange">{items.length}</strong>
              </span>
              <span>TONE</span>
              <div
                style={{
                  width: 145,
                  height: 7,
                  borderRadius: 999,
                  display: 'flex',
                  background: '#141822',
                  overflow: 'hidden',
                  cursor: 'crosshair',
                  border: hoverTone ? '1px solid #2ee8a5' : '1px solid transparent'
                }}
                onMouseMove={(e) => setHoverTone({ clientX: e.clientX, clientY: e.clientY })}
                onMouseLeave={() => setHoverTone(null)}
              >
                <div style={{ width: `${bullPct}%`, background: '#2ee8a5' }} />
                <div style={{ width: `${neutPct}%`, background: '#fbbf24' }} />
                <div style={{ width: `${bearPct}%`, background: '#f87171' }} />
              </div>
              {hoverTone && (
                <FloatingDataTooltip
                  visible
                  clientX={hoverTone.clientX}
                  clientY={hoverTone.clientY}
                  title="Wire Sentiment Distribution"
                  subtitle={`${m?.total ?? 0} stories`}
                  maxWidth={225}
                  rows={[
                    { label: 'Bullish', value: `${m?.bullish ?? 0} (${bullPct}%)`, color: '#00e676' },
                    { label: 'Neutral', value: `${Math.max(0, (m?.total ?? 0) - (m?.bullish ?? 0) - (m?.bearish ?? 0))} (${neutPct}%)`, color: '#eab308' },
                    { label: 'Bearish', value: `${m?.bearish ?? 0} (${bearPct}%)`, color: '#ff3b5c' },
                    { label: 'Net Tone Score', value: `${(m?.tone_score ?? 0) >= 0 ? '+' : ''}${(m?.tone_score ?? 0).toFixed(2)}`, color: '#00d2ff' }
                  ]}
                />
              )}
              <span className={(m?.tone_score ?? 0) >= 0 ? 'pos' : 'neg'} style={{ fontWeight: 700 }}>
                {m?.tone_score != null
                  ? `${m.tone_score >= 0 ? '+' : ''}${m.tone_score.toFixed(2)}`
                  : '—'}
              </span>
              <span className="pos">{m?.bullish ?? 0}▲</span>
              <span className="neg">{m?.bearish ?? 0}▼</span>
            </div>

            {feed?.regime && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="badge badge-amber">MACRO REGIME: {feed.regime.quadrant}</span>
                <span className="muted">
                  PMI {feed.regime.growth_pmi} · CPI {feed.regime.inflation_cpi_yoy}% · HY OAS {feed.regime.hy_oas_bps}
                  bp
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SUBSECTION 1: OLED NEWS WIRE + VIOLET-CYAN GLOWING RESEARCH PAD */}
      {section === 'WIRE' && (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'grid',
            gridTemplateColumns: '1.85fr 1fr',
            gap: 10,
            padding: 10,
            background: 'var(--bg-void)'
          }}
        >
          <div className="section-card" style={{ padding: 0, overflow: 'auto' }}>
            {loadingWire && items.length === 0 ? (
              <div className="mono muted" style={{ padding: 24, textAlign: 'center' }}>
                Streaming Federal Reserve, Macro, Financial Wire & Ticker Headlines...
              </div>
            ) : !loadingWire && wireError && items.length === 0 ? (
              <WorkspaceErrorBanner
                title="News Wire Feed Error"
                message={wireError}
                onRetry={() => setWireRetry((r) => r + 1)}
              />
            ) : (
              <table className="data-table">
                <tbody>
                  {items.map((n) => (
                    <tr key={n.item_id} style={{ cursor: 'pointer' }} onClick={() => openUrl(n.url)}>
                      <td className="mono muted" style={{ width: 88, whiteSpace: 'nowrap', fontSize: 10 }}>
                        {n.published_ts.slice(5, 16).replace('T', ' ')}
                      </td>
                      <td className="mono cyan" style={{ width: 120, whiteSpace: 'nowrap', fontWeight: 700, fontSize: 10 }}>
                        ● {n.source.toUpperCase()}
                      </td>
                      <td style={{ fontSize: 11.5, color: '#e6ebf5' }}>{n.headline}</td>
                      <td style={{ width: 140, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {n.tags.slice(0, 2).map((t) => (
                          <span
                            key={t}
                            className={`badge ${n.sentiment === 'BULLISH' ? 'badge-green' : n.sentiment === 'BEARISH' ? 'badge-red' : 'badge-amber'}`}
                            style={{ marginLeft: 3 }}
                          >
                            {t}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Desk Research Notes Pad (Signature OLED Violet-Cyan Glow Card — Page 10) */}
          <div className="section-card ai-glow-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto' }}>
            <div className="section-title" style={{ marginBottom: 0 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: '#fbbf24' }}>
                <span style={{ width: 2.5, height: 14, borderRadius: 2, background: '#fbbf24', display: 'inline-block' }} />
                ANALYST RESEARCH PAD ({symbol})
              </span>
            </div>
            <form onSubmit={handleAddNote} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="input-dark"
                style={{ padding: '7px 10px' }}
                placeholder={`Note headline for ${symbol}...`}
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
              />
              <textarea
                className="input-dark"
                style={{ padding: '8px 10px' }}
                rows={4}
                placeholder="Capture macro context, credit signal, or trade thesis..."
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
              />
              <button type="submit" className="ai-glow-btn" style={{ width: '100%', justifyContent: 'center', padding: '7px 12px' }}>
                + SAVE NOTE TO DUCKDB
              </button>
              {noteError && (
                <div className="mono neg" style={{ fontSize: 10 }}>
                  {noteError}
                </div>
              )}
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {notes.map((nt) => (
                <div key={nt.note_id} style={{ padding: 8, background: '#07090d', border: '1px solid var(--border-subtle)', borderRadius: 7 }}>
                  <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                    <span className="orange" style={{ fontWeight: 700 }}>
                      [{nt.symbol}] {nt.title}
                    </span>
                    <span className="muted" style={{ fontSize: 9.5 }}>
                      {nt.created_ts.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>
                    {nt.body_md}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SUBSECTION 2: WALL STREET CONSENSUS, ANALYST TARGETS, FORWARD ESTIMATES & EARNINGS SURPRISES */}
      {section === 'CONSENSUS' && (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {loadingConsensus && (!equityResearch || loadedConsensusSym !== symbol) && (
            <div className="section-card mono muted" style={{ padding: 28, textAlign: 'center' }}>
              Loading Wall Street Price Targets, Forward EPS/Revenue Estimates, Revisions & Bank Ratings for {symbol}...
            </div>
          )}

          {!loadingConsensus && consensusError && (
            <WorkspaceErrorBanner
              title={`Wall Street Consensus Load Error (${symbol})`}
              message={consensusError}
              onRetry={() => setConsensusRetry((r) => r + 1)}
            />
          )}

          {equityResearch && loadedConsensusSym === symbol && targets && (
            <>
              <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)' }}>
                <div className="kpi-cell">
                  <div className="kpi-label">{symbol} Consensus Rating</div>
                  <div className="kpi-value pos">{targets.recommendation_key}</div>
                  <div className="kpi-sub">{targets.analyst_count ?? '—'} Covering Analysts</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Spot Price</div>
                  <div className="kpi-value cyan">{targets.current ? `$${targets.current.toFixed(2)}` : '—'}</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Street Target Low</div>
                  <div className="kpi-value neg">{targets.low ? `$${targets.low.toFixed(2)}` : '—'}</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Target Mean / Median</div>
                  <div className="kpi-value orange">
                    {targets.mean ? `$${targets.mean.toFixed(2)}` : '—'} /{' '}
                    {targets.median ? `$${targets.median.toFixed(2)}` : '—'}
                  </div>
                  <div className={`kpi-sub ${(targets.upside_mean_pct ?? 0) >= 0 ? 'pos' : 'neg'}`}>
                    Implied vs Spot:{' '}
                    {targets.upside_mean_pct !== null
                      ? `${targets.upside_mean_pct >= 0 ? '+' : ''}${targets.upside_mean_pct}%`
                      : '—'}
                  </div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Street Target High</div>
                  <div className="kpi-value pos">{targets.high ? `$${targets.high.toFixed(2)}` : '—'}</div>
                </div>
              </div>

              {/* Interactive Wall Street Price Target Dispersion Bar */}
              {targets.low && targets.high && targets.high > targets.low && (
                <div className="section-card" style={{ padding: '7px 10px' }}>
                  <div className="section-title" style={{ marginBottom: 6 }}>
                    <span>STREET TARGET RANGE DISPERSION ({symbol})</span>
                    <span className="muted">Hover dots to inspect implied upside / downside vs Spot</span>
                  </div>
                  {(() => {
                    const pins = [
                      { label: 'Street Low', price: targets.low, color: '#ff3b5c' },
                      ...(targets.current ? [{ label: 'Current Spot', price: targets.current, color: '#00d2ff' }] : []),
                      ...(targets.median ? [{ label: 'Street Median', price: targets.median, color: '#ffb000' }] : []),
                      ...(targets.mean ? [{ label: 'Street Mean', price: targets.mean, color: '#ff8c00' }] : []),
                      { label: 'Street High', price: targets.high, color: '#00e676' }
                    ]
                    const minP = Math.min(...pins.map((p) => p.price)) * 0.96
                    const maxP = Math.max(...pins.map((p) => p.price)) * 1.04
                    const spanP = Math.max(maxP - minP, 1)
                    const posOf = (px: number): number => Math.max(2, Math.min(98, ((px - minP) / spanP) * 100))
                    const lowPos = posOf(targets.low)
                    const highPos = posOf(targets.high)
                    return (
                      <div style={{ position: 'relative', height: 42, marginTop: 4 }}>
                        <div
                          style={{
                            position: 'absolute',
                            top: 16,
                            left: `${lowPos}%`,
                            width: `${Math.max(2, highPos - lowPos)}%`,
                            height: 6,
                            borderRadius: 3,
                            background: 'linear-gradient(90deg, rgba(255,59,92,0.5), rgba(255,140,0,0.55), rgba(0,230,118,0.55))'
                          }}
                        />
                        {pins.map((pin) => {
                          const leftPct = posOf(pin.price)
                          const isHov = hoverTargetPin?.label === pin.label
                          return (
                            <div
                              key={pin.label}
                              style={{
                                position: 'absolute',
                                left: `${leftPct}%`,
                                top: 9,
                                transform: 'translateX(-50%)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                cursor: 'crosshair',
                                zIndex: isHov ? 6 : pin.label === 'Current Spot' ? 4 : 3
                              }}
                              onMouseMove={(e) =>
                                setHoverTargetPin({
                                  label: pin.label,
                                  price: pin.price,
                                  color: pin.color,
                                  clientX: e.clientX,
                                  clientY: e.clientY
                                })
                              }
                              onMouseLeave={() => setHoverTargetPin(null)}
                            >
                              <div
                                style={{
                                  width: isHov ? 14 : 11,
                                  height: isHov ? 14 : 11,
                                  borderRadius: '50%',
                                  background: pin.color,
                                  border: isHov ? '2px solid #fff' : '1.5px solid #050507',
                                  marginTop: isHov ? 3 : 4
                                }}
                              />
                              <span
                                className="mono"
                                style={{
                                  fontSize: 8.5,
                                  color: pin.color,
                                  fontWeight: 700,
                                  marginTop: 4,
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                ${pin.price.toFixed(0)}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })()}
                  {hoverTargetPin && (
                    <FloatingDataTooltip
                      visible
                      clientX={hoverTargetPin.clientX}
                      clientY={hoverTargetPin.clientY}
                      title={`${symbol} · ${hoverTargetPin.label}`}
                      subtitle={`${targets.analyst_count ?? '—'} Analysts`}
                      maxWidth={225}
                      rows={[
                        { label: 'Target / Level', value: `$${hoverTargetPin.price.toFixed(2)}`, color: hoverTargetPin.color },
                        ...(targets.current
                          ? [
                              {
                                label: 'vs Current Spot',
                                value: `${hoverTargetPin.price >= targets.current ? '+' : ''}${(
                                  ((hoverTargetPin.price - targets.current) / Math.max(targets.current, 1e-6)) *
                                  100
                                ).toFixed(2)}%`,
                                color: hoverTargetPin.price >= targets.current ? '#00e676' : '#ff3b5c'
                              }
                            ]
                          : [])
                      ]}
                    />
                  )}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="section-card">
                  <div className="section-title">
                    <span>CONSENSUS EPS ESTIMATES (0Q, +1Q, 0Y, +1Y)</span>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th className="num">Avg EPS</th>
                        <th className="num">Low</th>
                        <th className="num">High</th>
                        <th className="num">Growth</th>
                        <th className="num"># Analysts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {equityResearch.consensus.earnings_estimate.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="mono muted" style={{ textAlign: 'center', padding: 12 }}>
                            No forward EPS consensus estimates available for {symbol}.
                          </td>
                        </tr>
                      ) : (
                        equityResearch.consensus.earnings_estimate.map((r, i) => (
                          <tr key={i}>
                            <td className="mono orange" style={{ fontWeight: 700 }}>
                              {r.period}
                            </td>
                            <td className="num cyan" style={{ fontWeight: 700 }}>
                              {r.avg ?? '—'}
                            </td>
                            <td className="num muted">{r.low ?? '—'}</td>
                            <td className="num muted">{r.high ?? '—'}</td>
                            <td className={`num ${Number(r.growth || 0) >= 0 ? 'pos' : 'neg'}`}>
                              {r.growth !== null && r.growth !== undefined
                                ? `${(Number(r.growth) * 100).toFixed(1)}%`
                                : '—'}
                            </td>
                            <td className="num">{r.numberOfAnalysts ?? '—'}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="section-card">
                  <div className="section-title">
                    <span>CONSENSUS REVENUE ESTIMATES</span>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th className="num">Avg Rev</th>
                        <th className="num">Low</th>
                        <th className="num">High</th>
                        <th className="num">Growth</th>
                      </tr>
                    </thead>
                    <tbody>
                      {equityResearch.consensus.revenue_estimate.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="mono muted" style={{ textAlign: 'center', padding: 12 }}>
                            No forward revenue consensus estimates available for {symbol}.
                          </td>
                        </tr>
                      ) : (
                        equityResearch.consensus.revenue_estimate.map((r, i) => (
                          <tr key={i}>
                            <td className="mono orange" style={{ fontWeight: 700 }}>
                              {r.period}
                            </td>
                            <td className="num cyan" style={{ fontWeight: 700 }}>
                              {fmtUsd(r.avg)}
                            </td>
                            <td className="num muted">{fmtUsd(r.low)}</td>
                            <td className="num muted">{fmtUsd(r.high)}</td>
                            <td className={`num ${Number(r.growth || 0) >= 0 ? 'pos' : 'neg'}`}>
                              {r.growth !== null && r.growth !== undefined
                                ? `${(Number(r.growth) * 100).toFixed(1)}%`
                                : '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 8 }}>
                <div className="section-card">
                  <div className="section-title">
                    <span>HISTORICAL QUARTERLY EARNINGS SURPRISES (BEAT / MISS)</span>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Quarter</th>
                        <th className="num">EPS Est</th>
                        <th className="num">EPS Actual</th>
                        <th className="num">Surprise $</th>
                        <th className="num">Surprise %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {equityResearch.consensus.earnings_history.map((r, i) => {
                        const surp = Number(r.surprisePercent ?? 0) * 100
                        return (
                          <tr key={i}>
                            <td className="mono orange">{r.quarter}</td>
                            <td className="num muted">{r.epsEstimate ?? '—'}</td>
                            <td className="num" style={{ fontWeight: 700 }}>
                              {r.epsActual ?? '—'}
                            </td>
                            <td className={`num ${Number(r.epsDifference || 0) >= 0 ? 'pos' : 'neg'}`}>
                              {r.epsDifference ?? '—'}
                            </td>
                            <td className={`num ${surp >= 0 ? 'heat-pos' : 'heat-neg'}`}>
                              {r.surprisePercent !== null && r.surprisePercent !== undefined
                                ? `${surp >= 0 ? '+' : ''}${surp.toFixed(2)}%`
                                : '—'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="section-card" style={{ maxHeight: 320, overflow: 'auto' }}>
                  <div className="section-title">
                    <span>RECENT WALL STREET BANK UPGRADES / DOWNGRADES</span>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Firm</th>
                        <th>Action</th>
                        <th>From → To</th>
                      </tr>
                    </thead>
                    <tbody>
                      {equityResearch.consensus.upgrades_downgrades.map((u, i) => (
                        <tr key={i}>
                          <td className="mono muted">{u.GradeDate}</td>
                          <td style={{ fontWeight: 700 }}>{u.Firm}</td>
                          <td>
                            <span
                              className={`badge ${String(u.Action).toLowerCase().includes('up') ? 'badge-green' : String(u.Action).toLowerCase().includes('down') ? 'badge-red' : 'badge-amber'}`}
                            >
                              {u.Action}
                            </span>
                          </td>
                          <td className="mono">
                            {u.FromGrade || '—'} → <span className="cyan">{u.ToGrade}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
