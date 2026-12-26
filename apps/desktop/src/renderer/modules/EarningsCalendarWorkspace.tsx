import React, { useEffect, useMemo, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'

type EarningsCalendarPayload = Awaited<ReturnType<typeof terminalApi.getSp500EarningsCalendar>>
type EarningsEventItem = EarningsCalendarPayload['events'][number]

interface EarningsCalendarWorkspaceProps {
  isActive?: boolean
  onOpenCharts: (sym: string) => void
  onOpenFinancials: (sym: string) => void
  onOpenModels: (sym: string) => void
  onOpenOptions: (sym: string) => void
  onOpenConsensus: (sym: string) => void
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
]

const SECTOR_COLORS: Record<string, string> = {
  'Information Technology': '#0284c7',
  Financials: '#d97706',
  'Health Care': '#059669',
  'Consumer Discretionary': '#9333ea',
  'Communication Services': '#e11d48',
  Industrials: '#4f46e5',
  'Consumer Staples': '#0d9488',
  Energy: '#ea580c',
  Utilities: '#0891b2',
  'Real Estate': '#65a30d',
  Materials: '#b45309'
}

const CompanyLogo: React.FC<{
  symbol: string
  sector: string
  primaryUrl: string
  fallbackUrl: string
  size?: number
}> = ({ symbol, sector, primaryUrl, fallbackUrl, size = 18 }) => {
  const [stage, setStage] = useState<0 | 1 | 2>(0)

  useEffect(() => {
    setStage(0)
  }, [symbol, primaryUrl])

  if (stage === 2) {
    return (
      <span
        className="mono"
        style={{
          width: size,
          height: size,
          borderRadius: 3,
          background: SECTOR_COLORS[sector] || '#334155',
          color: '#fff',
          fontSize: Math.max(8, Math.floor(size * 0.44)),
          fontWeight: 800,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0
        }}
      >
        {symbol.slice(0, 2)}
      </span>
    )
  }

  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: 3,
        background: '#f8fafc',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0,
        padding: 1.5
      }}
    >
      <img
        src={stage === 0 ? primaryUrl : fallbackUrl}
        alt={symbol}
        width={size - 3}
        height={size - 3}
        style={{ objectFit: 'contain', display: 'block', width: '100%', height: '100%' }}
        loading="lazy"
        onError={() => setStage((s) => (s === 0 ? 1 : 2))}
      />
    </span>
  )
}

export const EarningsCalendarWorkspace: React.FC<EarningsCalendarWorkspaceProps> = ({
  isActive = true,
  onOpenCharts,
  onOpenFinancials,
  onOpenModels,
  onOpenOptions,
  onOpenConsensus
}) => {
  const now = useMemo(() => new Date(), [])
  const todayIso = useMemo(
    () =>
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    [now]
  )

  const [year, setYear] = useState<number>(now.getFullYear())
  const [month, setMonth] = useState<number>(now.getMonth() + 1)
  const [includeWeekends, setIncludeWeekends] = useState(false)
  const [search, setSearch] = useState('')
  const [sectorFilter, setSectorFilter] = useState('ALL')
  const [timeFilter, setTimeFilter] = useState<'ALL' | 'BMO' | 'AMC'>('ALL')

  const [data, setData] = useState<EarningsCalendarPayload | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [hoverEvent, setHoverEvent] = useState<{ ev: EarningsEventItem; clientX: number; clientY: number } | null>(null)
  const [error, setError] = useState('')
  const [forceNonce, setForceNonce] = useState(0)

  const [selectedEvent, setSelectedEvent] = useState<EarningsEventItem | null>(null)
  const [focusedDate, setFocusedDate] = useState<string | null>(null)

  const reqKey = `${year}-${String(month).padStart(2, '0')}`

  useEffect(() => {
    if (!isActive) return
    if (loadedKey === reqKey && data && forceNonce === 0) return
    let cancelled = false
    setLoading(true)
    setError('')
    terminalApi
      .getSp500EarningsCalendar(year, month, forceNonce > 0)
      .then((res) => {
        if (!cancelled) {
          setData(res)
          setLoadedKey(reqKey)
          setError('')
          setForceNonce(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load S&P 500 Earnings Calendar')
          setForceNonce(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, year, month, forceNonce])

  const shiftMonth = (delta: number): void => {
    let nextM = month + delta
    let nextY = year
    if (nextM < 1) {
      nextM = 12
      nextY -= 1
    } else if (nextM > 12) {
      nextM = 1
      nextY += 1
    }
    setYear(nextY)
    setMonth(nextM)
    setFocusedDate(null)
  }

  // Filter events by search, sector & BMO/AMC timing
  const filteredByDate = useMemo(() => {
    const map: Record<string, EarningsEventItem[]> = {}
    const q = search.trim().toLowerCase()
    for (const ev of data?.events || []) {
      if (sectorFilter !== 'ALL' && ev.sector !== sectorFilter) continue
      if (timeFilter !== 'ALL' && ev.time !== timeFilter) continue
      if (q && !ev.symbol.toLowerCase().includes(q) && !ev.name.toLowerCase().includes(q)) continue
      if (!map[ev.date]) map[ev.date] = []
      map[ev.date].push(ev)
    }
    return map
  }, [data, search, sectorFilter, timeFilter])

  const filteredTotal = useMemo(
    () => Object.values(filteredByDate).reduce((acc, arr) => acc + arr.length, 0),
    [filteredByDate]
  )

  // Build calendar week rows for the selected month
  const calendarWeeks = useMemo(() => {
    const firstOfMonth = new Date(year, month - 1, 1)
    const daysInMonth = new Date(year, month, 0).getDate()
    const weeks: Array<Array<{ dateIso: string; dayNum: number; inMonth: boolean; dow: number }>> = []

    // Start on Sunday of the first week (dow = 0..6)
    const startCursor = new Date(firstOfMonth)
    startCursor.setDate(1 - firstOfMonth.getDay())

    const endOfMonth = new Date(year, month - 1, daysInMonth)
    const endCursor = new Date(endOfMonth)
    endCursor.setDate(daysInMonth + (6 - endOfMonth.getDay()))

    const cur = new Date(startCursor)
    while (cur <= endCursor) {
      const week: Array<{ dateIso: string; dayNum: number; inMonth: boolean; dow: number }> = []
      for (let d = 0; d < 7; d++) {
        const y = cur.getFullYear()
        const m = cur.getMonth() + 1
        const day = cur.getDate()
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        week.push({
          dateIso: iso,
          dayNum: day,
          inMonth: m === month,
          dow: d
        })
        cur.setDate(cur.getDate() + 1)
      }
      const sliced = includeWeekends ? week : week.filter((cell) => cell.dow >= 1 && cell.dow <= 5)
      if (sliced.some((c) => c.inMonth)) {
        weeks.push(sliced)
      }
    }
    return weeks
  }, [year, month, includeWeekends])

  const colHeaders = includeWeekends
    ? ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
    : ['MON', 'TUE', 'WED', 'THU', 'FRI']

  const focusedDayEvents = focusedDate ? filteredByDate[focusedDate] || [] : []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: 8, gap: 8 }}>
      {/* Top Month Navigation & S&P 500 Filter Toolbar */}
      <div
        className="section-card"
        style={{
          padding: '6px 8px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span className="badge badge-amber">S&amp;P 500 ONLY</span>
          <button className="terminal-btn" onClick={() => shiftMonth(-1)}>
            ◀ PREV
          </button>
          <select
            className="select-dark"
            style={{ fontWeight: 700, color: '#ff8c00' }}
            value={month}
            onChange={(e) => {
              setMonth(Number(e.target.value))
              setFocusedDate(null)
            }}
          >
            {MONTH_NAMES.map((nm, idx) => (
              <option key={nm} value={idx + 1}>
                {nm.toUpperCase()}
              </option>
            ))}
          </select>
          <select
            className="select-dark"
            style={{ fontWeight: 700 }}
            value={year}
            onChange={(e) => {
              setYear(Number(e.target.value))
              setFocusedDate(null)
            }}
          >
            {Array.from(new Set([now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1, year]))
              .sort((a, b) => a - b)
              .map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
          </select>
          <button className="terminal-btn" onClick={() => shiftMonth(1)}>
            NEXT ▶
          </button>
          <button
            className="terminal-btn cyan-active"
            onClick={() => {
              setYear(now.getFullYear())
              setMonth(now.getMonth() + 1)
              setFocusedDate(null)
            }}
          >
            TODAY
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <input
            className="input-dark"
            style={{ width: 155 }}
            placeholder="Search S&P 500 ticker/name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="select-dark"
            value={sectorFilter}
            onChange={(e) => setSectorFilter(e.target.value)}
          >
            <option value="ALL">All GICS Sectors</option>
            {(data?.sectors || []).map((sec) => (
              <option key={sec} value={sec}>
                {sec}
              </option>
            ))}
          </select>
          {(['ALL', 'BMO', 'AMC'] as const).map((t) => (
            <button
              key={t}
              className={`terminal-btn ${timeFilter === t ? 'active' : ''}`}
              style={{ padding: '2px 6px', fontSize: 10 }}
              onClick={() => setTimeFilter(t)}
            >
              {t === 'BMO' ? '☀ BMO' : t === 'AMC' ? '☾ AMC' : 'ALL'}
            </button>
          ))}
          <button
            className={`terminal-btn ${includeWeekends ? 'cyan-active' : ''}`}
            style={{ padding: '2px 6px', fontSize: 10 }}
            onClick={() => setIncludeWeekends((v) => !v)}
          >
            {includeWeekends ? '7D GRID' : '5D M–F'}
          </button>
          <button
            className="terminal-btn"
            onClick={() => setForceNonce((n) => n + 1)}
            disabled={loading}
          >
            {loading ? 'SYNCING...' : '↻ REFRESH'}
          </button>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)', flexShrink: 0 }}>
        <div className="kpi-cell">
          <div className="kpi-label">Calendar Window</div>
          <div className="kpi-value orange">{MONTH_NAMES[month - 1].toUpperCase()} {year}</div>
          <div className="kpi-sub">Universe: {data?.sp500_universe_size ?? 500} S&amp;P 500 Constituents</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">S&amp;P 500 Reports Shown</div>
          <div className="kpi-value cyan">{filteredTotal}</div>
          <div className="kpi-sub">Total in month: {data?.total_events ?? 0}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Timing Split (BMO / AMC)</div>
          <div className="kpi-value">
            <span className="amber">☀ {data?.bmo_count ?? 0}</span> /{' '}
            <span style={{ color: '#c084fc' }}>☾ {data?.amc_count ?? 0}</span>
          </div>
          <div className="kpi-sub">Before Open vs After Close</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Peak Earnings Day</div>
          <div className="kpi-value pos">{data?.busiest_date || '—'}</div>
          <div className="kpi-sub">{data?.busiest_count ? `${data.busiest_count} S&P 500 companies` : 'Light calendar'}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Feed Source</div>
          <div className="kpi-value" style={{ fontSize: 11.5 }}>{data?.source || (loading ? 'SYNCING...' : 'READY')}</div>
          <div className="kpi-sub">Click any company to inspect or jump</div>
        </div>
      </div>

      {/* Selected Company Quick Action Banner */}
      {selectedEvent && (
        <div
          className="section-card"
          style={{
            padding: '7px 10px',
            borderColor: 'var(--orange)',
            background: '#0b0e16',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CompanyLogo
              symbol={selectedEvent.symbol}
              sector={selectedEvent.sector}
              primaryUrl={selectedEvent.logo_url}
              fallbackUrl={selectedEvent.logo_fallback_url}
              size={28}
            />
            <div>
              <div className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <strong className="cyan" style={{ fontSize: 13 }}>
                  {selectedEvent.symbol}
                </strong>
                <strong style={{ color: '#fff', fontSize: 12.5 }}>{selectedEvent.name}</strong>
                <span className="badge badge-amber">{selectedEvent.sector}</span>
                <span className={`badge ${selectedEvent.time === 'BMO' ? 'badge-amber' : 'badge-cyan'}`}>
                  {selectedEvent.date} · {selectedEvent.time}
                </span>
              </div>
              <div className="mono muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                EPS Est: <strong className="orange">{selectedEvent.eps_estimate !== null ? `$${selectedEvent.eps_estimate.toFixed(2)}` : '—'}</strong>
                {selectedEvent.eps_actual !== null && (
                  <>
                    {' '}· EPS Actual: <strong className="pos">${selectedEvent.eps_actual.toFixed(2)}</strong>
                  </>
                )}
                {selectedEvent.revenue_estimate_m !== null && (
                  <> · Rev Est: <strong className="cyan">${selectedEvent.revenue_estimate_m.toLocaleString()}M</strong></>
                )}
                {selectedEvent.fiscal_quarter && <> · Period: {selectedEvent.fiscal_quarter}</>}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <button className="terminal-btn active" onClick={() => onOpenCharts(selectedEvent.symbol)}>
              Chart →
            </button>
            <button className="terminal-btn" onClick={() => onOpenFinancials(selectedEvent.symbol)}>
              SEC 3-Stmt →
            </button>
            <button className="terminal-btn" onClick={() => onOpenModels(selectedEvent.symbol)}>
              Valuation Models →
            </button>
            <button className="terminal-btn" onClick={() => onOpenOptions(selectedEvent.symbol)}>
              Options / IV →
            </button>
            <button className="terminal-btn" onClick={() => onOpenConsensus(selectedEvent.symbol)}>
              Street Consensus →
            </button>
            <button className="terminal-btn" style={{ color: '#ff3b5c' }} onClick={() => setSelectedEvent(null)}>
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main Monthly Grid Calendar Viewport */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {loading && (!data || loadedKey !== reqKey) ? (
            <div className="section-card mono muted" style={{ padding: 40, textAlign: 'center' }}>
              Fetching {MONTH_NAMES[month - 1]} {year} S&amp;P 500 Earnings Schedule &amp; Logos...
            </div>
          ) : !loading && error && (!data || loadedKey !== reqKey) ? (
            <WorkspaceErrorBanner
              title="S&P 500 Earnings Calendar Load Error"
              message={error}
              onRetry={() => setForceNonce((n) => n + 1)}
            />
          ) : (
            <div
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 10,
                overflow: 'hidden',
                background: 'rgba(255, 255, 255, 0.06)',
                display: 'flex',
                flexDirection: 'column',
                gap: 1,
                flex: 1
              }}
            >
              {/* Day-of-Week Header Row */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${colHeaders.length}, minmax(0, 1fr))`,
                  gap: 1,
                  background: 'rgba(255, 255, 255, 0.06)'
                }}
              >
                {colHeaders.map((dayName) => (
                  <div
                    key={dayName}
                    style={{
                      background: '#0d1017',
                      color: '#94a3b8',
                      padding: '8px 10px',
                      fontWeight: 600,
                      fontSize: 10.5,
                      letterSpacing: '0.08em',
                      textAlign: 'center'
                    }}
                  >
                    {dayName}
                  </div>
                ))}
              </div>

              {/* Calendar Week Rows */}
              {calendarWeeks.map((week, wIdx) => (
                <div
                  key={wIdx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${colHeaders.length}, minmax(0, 1fr))`,
                    gap: 1,
                    background: 'rgba(255, 255, 255, 0.06)',
                    flex: 1,
                    minHeight: 146
                  }}
                >
                  {week.map((cell) => {
                    const dayEvents = filteredByDate[cell.dateIso] || []
                    const isToday = cell.dateIso === todayIso
                    const isFocused = focusedDate === cell.dateIso
                    const visibleCards = dayEvents.slice(0, 6)
                    const overflowCount = dayEvents.length - visibleCards.length

                    return (
                      <div
                        key={cell.dateIso}
                        style={{
                          background: !cell.inMonth
                            ? '#050609'
                            : isToday
                              ? 'linear-gradient(180deg, rgba(56, 189, 248, 0.14) 0%, #090c12 38%)'
                              : isFocused
                                ? '#0f141e'
                                : '#080a0f',
                          boxShadow: isToday ? 'inset 0 2px 0 #38bdf8' : undefined,
                          padding: '8px 9px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                          minWidth: 0,
                          opacity: cell.inMonth ? 1 : 0.42
                        }}
                      >
                        {/* Cell Date Header */}
                        <div
                          className="mono"
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            cursor: dayEvents.length > 0 ? 'pointer' : 'default',
                            paddingBottom: 2
                          }}
                          onClick={() => dayEvents.length > 0 && setFocusedDate(isFocused ? null : cell.dateIso)}
                        >
                          <span
                            style={{
                              fontWeight: 700,
                              fontSize: 12,
                              color: isToday ? '#f8fafc' : cell.inMonth ? '#e2e8f0' : '#475569'
                            }}
                          >
                            {cell.dayNum}
                            {isToday && (
                              <span
                                style={{
                                  fontSize: 8.5,
                                  marginLeft: 6,
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  background: 'rgba(56, 189, 248, 0.2)',
                                  border: '1px solid rgba(56, 189, 248, 0.45)',
                                  color: '#7dd3fc',
                                  fontWeight: 700
                                }}
                              >
                                TODAY
                              </span>
                            )}
                          </span>
                          {dayEvents.length > 0 && (
                            <span
                              className="badge badge-cyan"
                              style={{ fontSize: 9, padding: '1px 6px', borderRadius: 5 }}
                            >
                              {dayEvents.length}
                            </span>
                          )}
                        </div>

                        {/* S&P 500 Single-Line Sleek OLED Company Rows (Logo + Ticker + Name + Mint EPS) */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, overflow: 'hidden' }}>
                          {visibleCards.map((ev) => {
                            const isSel = selectedEvent?.symbol === ev.symbol && selectedEvent?.date === ev.date
                            const isHov = hoverEvent?.ev.symbol === ev.symbol && hoverEvent?.ev.date === ev.date
                            return (
                              <div
                                key={`${ev.date}-${ev.symbol}`}
                                onClick={() => setSelectedEvent(ev)}
                                onDoubleClick={() => onOpenCharts(ev.symbol)}
                                onMouseMove={(e) => setHoverEvent({ ev, clientX: e.clientX, clientY: e.clientY })}
                                onMouseLeave={() => setHoverEvent(null)}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                  padding: '4px 7px',
                                  background: isSel
                                    ? 'rgba(46, 232, 165, 0.14)'
                                    : isHov
                                      ? 'rgba(255, 255, 255, 0.08)'
                                      : 'rgba(255, 255, 255, 0.03)',
                                  border: `1px solid ${
                                    isSel
                                      ? 'rgba(46, 232, 165, 0.55)'
                                      : isHov
                                        ? 'rgba(255, 255, 255, 0.18)'
                                        : 'rgba(255, 255, 255, 0.06)'
                                  }`,
                                  borderRadius: 6,
                                  cursor: 'pointer',
                                  minWidth: 0
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                                  <CompanyLogo
                                    symbol={ev.symbol}
                                    sector={ev.sector}
                                    primaryUrl={ev.logo_url}
                                    fallbackUrl={ev.logo_fallback_url}
                                    size={17}
                                  />
                                  <span className="mono" style={{ fontWeight: 700, fontSize: 10.5, color: '#f8fafc', flexShrink: 0 }}>
                                    {ev.symbol}
                                  </span>
                                  <span
                                    className="muted"
                                    style={{
                                      fontSize: 10,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap'
                                    }}
                                  >
                                    {ev.name}
                                  </span>
                                </div>
                                <span
                                  className="mono pos"
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 700,
                                    flexShrink: 0
                                  }}
                                >
                                  {ev.eps_estimate !== null ? `$${ev.eps_estimate.toFixed(2)}` : ev.time}
                                </span>
                              </div>
                            )
                          })}

                          {overflowCount > 0 && (
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ fontSize: 9.5, padding: '2px 4px', width: '100%', textAlign: 'center' }}
                              onClick={() => setFocusedDate(cell.dateIso)}
                            >
                              + {overflowCount} more S&amp;P 500 ({dayEvents.length} total)
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Side Day Schedule Drawer (when clicking any busy day cell or "+N more") */}
        {focusedDate && focusedDayEvents.length > 0 && (
          <div
            className="section-card"
            style={{
              width: 310,
              flexShrink: 0,
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              borderColor: 'var(--cyan)'
            }}
          >
            <div className="section-title" style={{ marginBottom: 0 }}>
              <span>
                {focusedDate} ({focusedDayEvents.length} S&amp;P 500)
              </span>
              <button className="terminal-btn" style={{ padding: '0 5px' }} onClick={() => setFocusedDate(null)}>
                ✕
              </button>
            </div>
            {focusedDayEvents.map((ev) => (
              <div
                key={`drawer-${ev.symbol}`}
                onClick={() => setSelectedEvent(ev)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: 6,
                  background: selectedEvent?.symbol === ev.symbol ? 'rgba(255,140,0,0.16)' : '#07090e',
                  border: '1px solid var(--border-subtle)',
                  cursor: 'pointer'
                }}
              >
                <CompanyLogo
                  symbol={ev.symbol}
                  sector={ev.sector}
                  primaryUrl={ev.logo_url}
                  fallbackUrl={ev.logo_fallback_url}
                  size={24}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="mono" style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <strong className="cyan">{ev.symbol}</strong>
                    <span className={ev.time === 'BMO' ? 'amber' : 'muted'} style={{ fontSize: 10 }}>
                      {ev.time} {ev.eps_estimate !== null ? `· Est $${ev.eps_estimate.toFixed(2)}` : ''}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ev.name}
                  </div>
                  <div className="muted" style={{ fontSize: 9.5 }}>
                    {ev.sector}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {hoverEvent && (
        <FloatingDataTooltip
          visible
          clientX={hoverEvent.clientX}
          clientY={hoverEvent.clientY}
          title={`${hoverEvent.ev.symbol} — ${hoverEvent.ev.name}`}
          subtitle={hoverEvent.ev.date}
          maxWidth={250}
          rows={[
            { label: 'Sector', value: hoverEvent.ev.sector, color: '#00d2ff' },
            {
              label: 'Release Timing',
              value:
                hoverEvent.ev.time === 'BMO'
                  ? 'Before Market Open (BMO)'
                  : hoverEvent.ev.time === 'AMC'
                    ? 'After Market Close (AMC)'
                    : hoverEvent.ev.time,
              color: hoverEvent.ev.time === 'BMO' ? '#ffb000' : '#c084fc'
            },
            {
              label: 'Consensus EPS Est',
              value: hoverEvent.ev.eps_estimate !== null ? `$${hoverEvent.ev.eps_estimate.toFixed(2)}` : 'Pending',
              color: '#ff8c00'
            }
          ]}
          footer="Click: Inspect · Double-click: Open Charts"
        />
      )}
    </div>
  )
}
