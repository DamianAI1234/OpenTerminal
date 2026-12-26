import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ListFilter, RefreshCw, Search, X } from 'lucide-react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'
import { getSharedWatchlist } from '../lib/preferences'

type EarningsCalendarPayload = Awaited<ReturnType<typeof terminalApi.getSp500EarningsCalendar>>
type EarningsEventItem = EarningsCalendarPayload['events'][number]
type ViewMode = 'LIST' | 'MONTH'
type UniverseFilter = 'ALL' | 'SP500' | 'CA' | 'WATCHLIST'
type OutcomeFilter = 'ALL' | 'BEAT' | 'MISS' | 'MET' | 'UPCOMING'
type TimeFilter = 'ALL' | 'BMO' | 'AMC'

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

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS_FULL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const SECTOR_COLORS: Record<string, string> = {
  'Information Technology': '#0284c7',
  Financials: '#b45309',
  'Health Care': '#059669',
  'Consumer Discretionary': '#7e22ce',
  'Communication Services': '#be123c',
  Industrials: '#4338ca',
  'Consumer Staples': '#0f766e',
  Energy: '#c2410c',
  Utilities: '#0e7490',
  'Real Estate': '#4d7c0f',
  Materials: '#a16207'
}

function resolveStatusLabel(ev: EarningsEventItem): { text: string; color: string } {
  const outcome = ev.outcome || (ev.eps_actual !== null ? 'MET' : 'UPCOMING')
  if (outcome === 'BEAT') return { text: 'Beat', color: '#4ade80' }
  if (outcome === 'MISS') return { text: 'Miss', color: '#f87171' }
  if (outcome === 'MET') return { text: 'Met', color: '#a1a1aa' }
  if (ev.time === 'BMO') return { text: 'Pre-market', color: '#8e8e93' }
  if (ev.time === 'AMC') return { text: 'Post-market', color: '#8e8e93' }
  return { text: 'Upcoming', color: '#71717a' }
}

function fmtMarketCap(mcapB?: number | null): string {
  if (mcapB === null || mcapB === undefined || !Number.isFinite(mcapB) || mcapB <= 0) return '—'
  if (mcapB >= 1000) return `$${(mcapB / 1000).toFixed(2)}T`
  if (mcapB >= 1) return `$${mcapB.toFixed(1)}B`
  return `$${(mcapB * 1000).toFixed(0)}M`
}

function fmtRevenue(revM?: number | null): string {
  if (revM === null || revM === undefined || !Number.isFinite(revM)) return '—'
  if (Math.abs(revM) >= 1000) return `$${(revM / 1000).toFixed(2)}B`
  return `$${revM.toFixed(1)}M`
}

function fmtLongDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  const dt = new Date(y, m - 1, d)
  return dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

const CompanyCircleLogo: React.FC<{
  symbol: string
  sector: string
  primaryUrl: string
  fallbackUrl: string
  size?: number
}> = React.memo(({ symbol, sector, primaryUrl, fallbackUrl, size = 17 }) => {
  const [stage, setStage] = useState<0 | 1 | 2>(0)

  useEffect(() => {
    setStage(0)
  }, [symbol, primaryUrl])

  if (stage === 2) {
    const label = symbol.replace(/\.TO$/i, '').slice(0, 3)
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          background: SECTOR_COLORS[sector] || '#27272a',
          color: '#ffffff',
          fontSize: Math.max(7, Math.floor(size * (label.length >= 3 ? 0.34 : 0.42))),
          fontWeight: 700,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          letterSpacing: '-0.03em'
        }}
      >
        {label}
      </span>
    )
  }

  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: '#ffffff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0,
        padding: Math.max(1.5, Math.round(size * 0.1))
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
})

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
  const [viewMode, setViewMode] = useState<ViewMode>('MONTH')

  // Filters tucked cleanly inside the circular Filter popover (matches uploaded Wealthsimple layout)
  const [filterOpen, setFilterOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [universeFilter, setUniverseFilter] = useState<UniverseFilter>('ALL')
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('ALL')
  const [sectorFilter, setSectorFilter] = useState('ALL')
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('ALL')

  const [data, setData] = useState<EarningsCalendarPayload | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [forceNonce, setForceNonce] = useState(0)

  const [hoverEvent, setHoverEvent] = useState<{ ev: EarningsEventItem; clientX: number; clientY: number } | null>(null)
  const [selectedEvent, setSelectedEvent] = useState<EarningsEventItem | null>(null)
  const [focusedDate, setFocusedDate] = useState<string | null>(null)

  const filterPopoverRef = useRef<HTMLDivElement | null>(null)
  const reqKey = `${year}-${String(month).padStart(2, '0')}`

  const watchlistSet = useMemo(() => {
    const raw = getSharedWatchlist()
    const s = new Set<string>()
    for (const tk of raw) {
      const u = tk.trim().toUpperCase()
      if (!u) continue
      s.add(u)
      if (u.endsWith('.TO')) s.add(u.slice(0, -3))
      else s.add(`${u}.TO`)
    }
    return s
  }, [filterOpen])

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
          setError(err instanceof Error ? err.message : 'Failed to load Earnings Calendar')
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

  // Close popovers/drawers cleanly on Escape or outside click
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (selectedEvent) setSelectedEvent(null)
      else if (focusedDate) setFocusedDate(null)
      else if (filterOpen) setFilterOpen(false)
    }
    const onMouseDown = (e: MouseEvent): void => {
      if (filterOpen && filterPopoverRef.current && !filterPopoverRef.current.contains(e.target as Node)) {
        setFilterOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onMouseDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onMouseDown)
    }
  }, [selectedEvent, focusedDate, filterOpen])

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
    setSelectedEvent(null)
  }

  const jumpToToday = (): void => {
    setYear(now.getFullYear())
    setMonth(now.getMonth() + 1)
    setFocusedDate(null)
  }

  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1

  const activeFilterCount =
    (search.trim() ? 1 : 0) +
    (universeFilter !== 'ALL' ? 1 : 0) +
    (outcomeFilter !== 'ALL' ? 1 : 0) +
    (sectorFilter !== 'ALL' ? 1 : 0) +
    (timeFilter !== 'ALL' ? 1 : 0)

  const resetFilters = (): void => {
    setSearch('')
    setUniverseFilter('ALL')
    setOutcomeFilter('ALL')
    setSectorFilter('ALL')
    setTimeFilter('ALL')
  }

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.events || []).filter((ev) => {
      if (universeFilter === 'SP500' && !ev.is_sp500) return false
      if (universeFilter === 'CA' && ev.country !== 'CA') return false
      if (
        universeFilter === 'WATCHLIST' &&
        !watchlistSet.has(ev.symbol.toUpperCase()) &&
        !watchlistSet.has((ev.us_symbol || ev.symbol).toUpperCase())
      ) {
        return false
      }
      const outcome = ev.outcome || (ev.eps_actual !== null ? 'MET' : 'UPCOMING')
      if (outcomeFilter !== 'ALL' && outcome !== outcomeFilter) return false
      if (sectorFilter !== 'ALL' && ev.sector !== sectorFilter) return false
      if (timeFilter !== 'ALL' && ev.time !== timeFilter) return false
      if (q) {
        const hay = `${ev.symbol} ${ev.display_symbol || ''} ${ev.us_symbol || ''} ${ev.name} ${ev.sector}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [data, search, universeFilter, outcomeFilter, sectorFilter, timeFilter, watchlistSet])

  const filteredByDate = useMemo(() => {
    const map: Record<string, EarningsEventItem[]> = {}
    for (const ev of filteredEvents) {
      if (!map[ev.date]) map[ev.date] = []
      map[ev.date].push(ev)
    }
    return map
  }, [filteredEvents])

  // Full 7-column Sun..Sat grid matching the uploaded calendar screenshot
  const calendarWeeks = useMemo(() => {
    const firstOfMonth = new Date(year, month - 1, 1)
    const daysInMonth = new Date(year, month, 0).getDate()
    const weeks: Array<Array<{ dateIso: string; dayNum: number; monthIdx: number; inMonth: boolean }>> = []

    const startCursor = new Date(firstOfMonth)
    startCursor.setDate(1 - firstOfMonth.getDay())

    const endOfMonth = new Date(year, month - 1, daysInMonth)
    const endCursor = new Date(endOfMonth)
    endCursor.setDate(daysInMonth + (6 - endOfMonth.getDay()))

    const cur = new Date(startCursor)
    while (cur <= endCursor) {
      const week: Array<{ dateIso: string; dayNum: number; monthIdx: number; inMonth: boolean }> = []
      for (let d = 0; d < 7; d++) {
        const cy = cur.getFullYear()
        const cm = cur.getMonth() + 1
        const cd = cur.getDate()
        week.push({
          dateIso: `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`,
          dayNum: cd,
          monthIdx: cm - 1,
          inMonth: cm === month && cy === year
        })
        cur.setDate(cur.getDate() + 1)
      }
      weeks.push(week)
    }
    return weeks
  }, [year, month])

  const listDates = useMemo(() => {
    const monthStart = `${year}-${String(month).padStart(2, '0')}-01`
    const monthEnd = `${year}-${String(month).padStart(2, '0')}-31`
    return Object.keys(filteredByDate)
      .filter((d) => d >= monthStart && d <= monthEnd)
      .sort()
  }, [filteredByDate, year, month])

  const focusedDayEvents = focusedDate ? filteredByDate[focusedDate] || [] : []

  const renderEventPill = (ev: EarningsEventItem, compact = true): React.ReactNode => {
    const status = resolveStatusLabel(ev)
    const tickerLabel = ev.display_symbol || ev.symbol
    const isSel = selectedEvent?.symbol === ev.symbol && selectedEvent?.date === ev.date
    return (
      <button
        key={`${ev.date}-${ev.symbol}`}
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setSelectedEvent(ev)
        }}
        onMouseEnter={(e) => setHoverEvent({ ev, clientX: e.clientX, clientY: e.clientY })}
        onMouseMove={(e) => setHoverEvent({ ev, clientX: e.clientX, clientY: e.clientY })}
        onMouseLeave={() => setHoverEvent(null)}
        style={{
          width: '100%',
          height: compact ? 25 : 32,
          padding: compact ? '0 7px' : '0 10px',
          borderRadius: 6,
          background: isSel ? '#27272c' : '#17171a',
          border: `1px solid ${isSel ? 'rgba(255,255,255,0.28)' : '#232327'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          cursor: 'pointer',
          transition: 'background 120ms ease, border-color 120ms ease',
          textAlign: 'left'
        }}
        onMouseOver={(e) => {
          if (!isSel) {
            e.currentTarget.style.background = '#202025'
            e.currentTarget.style.borderColor = '#323238'
          }
        }}
        onMouseOut={(e) => {
          if (!isSel) {
            e.currentTarget.style.background = '#17171a'
            e.currentTarget.style.borderColor = '#232327'
          }
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
          <CompanyCircleLogo
            symbol={tickerLabel}
            sector={ev.sector}
            primaryUrl={ev.logo_url}
            fallbackUrl={ev.logo_fallback_url}
            size={compact ? 16 : 20}
          />
          <span
            style={{
              fontSize: compact ? 11.5 : 12.5,
              fontWeight: 600,
              color: '#f4f4f5',
              letterSpacing: '-0.01em',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis'
            }}
          >
            {tickerLabel}
          </span>
        </span>
        <span
          style={{
            fontSize: compact ? 11 : 12,
            fontWeight: 500,
            color: status.color,
            whiteSpace: 'nowrap',
            flexShrink: 0
          }}
        >
          {status.text}
        </span>
      </button>
    )
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        background: '#09090b',
        color: '#f4f4f5',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", sans-serif)'
      }}
    >
      {/* CLEAN MATTE OLED HEADER (Exact match to uploaded Calendar layout) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 18px 10px',
          gap: 14,
          flexShrink: 0,
          position: 'relative',
          zIndex: 25
        }}
      >
        {/* Left: Clean "Calendar" Title + subtle active filter / loading hint */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#fafafa', letterSpacing: '-0.02em' }}>
            Calendar
          </h1>
          {loading && (
            <span className="mono" style={{ fontSize: 10.5, color: '#71717a' }}>
              Syncing live earnings...
            </span>
          )}
          {!loading && activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 9px',
                borderRadius: 999,
                background: 'rgba(46, 232, 165, 0.12)',
                border: '1px solid rgba(46, 232, 165, 0.35)',
                color: '#4ade80',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              {activeFilterCount} filter{activeFilterCount > 1 ? 's' : ''} active
              <X size={11} />
            </button>
          )}
        </div>

        {/* Right: Month Year < >  [Filter]  [List | Month] */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {!isCurrentMonth && (
            <button
              type="button"
              onClick={jumpToToday}
              style={{
                padding: '5px 11px',
                borderRadius: 999,
                background: '#18181b',
                border: '1px solid #27272a',
                color: '#d4d4d8',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Today
            </button>
          )}

          {/* Month + Year Title */}
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginRight: 2, userSelect: 'none' }}>
            <span style={{ fontSize: 21, fontWeight: 700, color: '#fafafa', letterSpacing: '-0.025em' }}>
              {MONTH_NAMES[month - 1]}
            </span>
            <span style={{ fontSize: 21, fontWeight: 500, color: '#71717a', letterSpacing: '-0.02em' }}>
              {year}
            </span>
          </div>

          {/* Circular Prev / Next Chevrons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              title="Previous Month"
              onClick={() => shiftMonth(-1)}
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: '#18181b',
                border: '1px solid #27272a',
                color: '#e4e4e7',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer'
              }}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              title="Next Month"
              onClick={() => shiftMonth(1)}
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: '#18181b',
                border: '1px solid #27272a',
                color: '#e4e4e7',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer'
              }}
            >
              <ChevronRight size={15} />
            </button>
          </div>

          {/* Circular Filter Button + Sleek Matte OLED Popover */}
          <div ref={filterPopoverRef} style={{ position: 'relative' }}>
            <button
              type="button"
              title="Filter & Search Earnings Calendar"
              onClick={() => setFilterOpen((v) => !v)}
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: filterOpen || activeFilterCount > 0 ? '#27272c' : '#18181b',
                border: `1px solid ${activeFilterCount > 0 ? 'rgba(74, 222, 128, 0.55)' : '#27272a'}`,
                color: activeFilterCount > 0 ? '#4ade80' : '#e4e4e7',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                position: 'relative'
              }}
            >
              <ListFilter size={15} />
              {activeFilterCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: 5,
                    right: 5,
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: '#4ade80'
                  }}
                />
              )}
            </button>

            {filterOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 42,
                  right: 0,
                  width: 320,
                  background: '#111114',
                  border: '1px solid #27272c',
                  borderRadius: 12,
                  boxShadow: '0 22px 60px rgba(0, 0, 0, 0.78)',
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  zIndex: 60
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: '#fafafa' }}>Filter Calendar</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{ fontSize: 10.5, padding: '3px 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onClick={() => setForceNonce((n) => n + 1)}
                      disabled={loading}
                    >
                      <RefreshCw size={11} />
                      {loading ? 'Syncing' : 'Refresh'}
                    </button>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        className="terminal-btn"
                        style={{ fontSize: 10.5, padding: '3px 8px', color: '#f87171' }}
                        onClick={resetFilters}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                {/* Search Input */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    background: '#09090b',
                    border: '1px solid #27272c',
                    borderRadius: 8,
                    padding: '6px 9px'
                  }}
                >
                  <Search size={13} style={{ color: '#71717a', flexShrink: 0 }} />
                  <input
                    style={{
                      flex: 1,
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                      color: '#fafafa',
                      fontSize: 12
                    }}
                    placeholder="Ticker or company (e.g. NVDA, BMO.TO)..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      style={{ background: 'none', border: 'none', color: '#71717a', cursor: 'pointer', padding: 0 }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Universe */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span className="mono" style={{ fontSize: 9.5, color: '#71717a', letterSpacing: '0.06em' }}>
                    MARKET UNIVERSE
                  </span>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    {(
                      [
                        ['ALL', `All Major (${data?.total_events ?? 0})`],
                        ['SP500', 'S&P 500'],
                        ['CA', `Canadian TSX (${data?.ca_count ?? 0})`],
                        ['WATCHLIST', 'My Watchlist']
                      ] as const
                    ).map(([id, lbl]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setUniverseFilter(id)}
                        style={{
                          padding: '5px 8px',
                          borderRadius: 7,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          background: universeFilter === id ? '#27272c' : '#161619',
                          border: `1px solid ${universeFilter === id ? 'rgba(255,255,255,0.28)' : '#232327'}`,
                          color: universeFilter === id ? '#ffffff' : '#a1a1aa'
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Outcome */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span className="mono" style={{ fontSize: 9.5, color: '#71717a', letterSpacing: '0.06em' }}>
                    REPORT STATUS
                  </span>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {(
                      [
                        ['ALL', 'All'],
                        ['BEAT', 'Beat'],
                        ['MISS', 'Miss'],
                        ['MET', 'Met'],
                        ['UPCOMING', 'Upcoming']
                      ] as const
                    ).map(([id, lbl]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setOutcomeFilter(id)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          background: outcomeFilter === id ? '#27272c' : '#161619',
                          border: `1px solid ${outcomeFilter === id ? 'rgba(255,255,255,0.28)' : '#232327'}`,
                          color:
                            outcomeFilter === id
                              ? id === 'BEAT'
                                ? '#4ade80'
                                : id === 'MISS'
                                  ? '#f87171'
                                  : '#ffffff'
                              : '#a1a1aa'
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Timing + Sector */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="mono" style={{ fontSize: 9.5, color: '#71717a' }}>
                      TIMING
                    </span>
                    <select
                      className="select-dark"
                      style={{ width: '100%', padding: '5px 7px', borderRadius: 7 }}
                      value={timeFilter}
                      onChange={(e) => setTimeFilter(e.target.value as TimeFilter)}
                    >
                      <option value="ALL">All Hours</option>
                      <option value="BMO">Pre-market</option>
                      <option value="AMC">Post-market</option>
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="mono" style={{ fontSize: 9.5, color: '#71717a' }}>
                      SECTOR
                    </span>
                    <select
                      className="select-dark"
                      style={{ width: '100%', padding: '5px 7px', borderRadius: 7 }}
                      value={sectorFilter}
                      onChange={(e) => setSectorFilter(e.target.value)}
                    >
                      <option value="ALL">All Sectors</option>
                      {(data?.sectors || []).map((sec) => (
                        <option key={sec} value={sec}>
                          {sec}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* Live Data Provenance Footer */}
                <div
                  className="mono"
                  style={{
                    fontSize: 9.5,
                    color: '#71717a',
                    paddingTop: 8,
                    borderTop: '1px solid #202024',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8
                  }}
                >
                  <span>FEED: {data?.source || 'NASDAQ_ZACKS + TSX'}</span>
                  <span>
                    {data?.beat_count ?? 0}B / {data?.miss_count ?? 0}M
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Segmented List | Month Pill Toggle (Exact Wealthsimple design) */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              background: '#141416',
              border: '1px solid #26262a',
              borderRadius: 999,
              padding: 3,
              gap: 2
            }}
          >
            {(
              [
                ['LIST', 'List'],
                ['MONTH', 'Month']
              ] as const
            ).map(([mode, label]) => {
              const active = viewMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  style={{
                    border: 'none',
                    borderRadius: 999,
                    padding: '5px 18px',
                    fontSize: 12.5,
                    fontWeight: active ? 600 : 500,
                    background: active ? '#2b2b30' : 'transparent',
                    color: active ? '#ffffff' : '#8e8e93',
                    cursor: 'pointer',
                    transition: 'background 140ms ease, color 140ms ease'
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {error && (
        <div style={{ padding: '0 18px 8px' }}>
          <WorkspaceErrorBanner
            title="Earnings Calendar Load Error"
            message={error}
            onRetry={() => setForceNonce((n) => n + 1)}
          />
        </div>
      )}

      {/* MAIN BODY: MONTH GRID OR LIST VIEW */}
      {viewMode === 'MONTH' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Weekday Column Headers (Sun .. Sat) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
              borderBottom: '1px solid #1c1c20',
              padding: '4px 0 8px',
              flexShrink: 0
            }}
          >
            {WEEKDAYS_FULL.map((wd) => (
              <div
                key={wd}
                style={{
                  textAlign: 'center',
                  fontSize: 12,
                  fontWeight: 500,
                  color: '#71717a'
                }}
              >
                {wd}
              </div>
            ))}
          </div>

          {/* 7-Column Responsive Month Grid */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'grid',
              gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
              gridTemplateRows: `repeat(${calendarWeeks.length}, minmax(108px, 1fr))`,
              overflowY: 'auto'
            }}
          >
            {calendarWeeks.flat().map((cell, idx) => {
              const dayEvents = filteredByDate[cell.dateIso] || []
              const visibleEvents = dayEvents.slice(0, 3)
              const overflowCount = Math.max(0, dayEvents.length - visibleEvents.length)
              const isToday = cell.dateIso === todayIso
              const isLastCol = idx % 7 === 6
              const isFirstOfAnyMonth = cell.dayNum === 1

              return (
                <div
                  key={cell.dateIso}
                  onClick={() => {
                    if (dayEvents.length > 0) setFocusedDate(cell.dateIso)
                  }}
                  style={{
                    borderRight: isLastCol ? 'none' : '1px solid #1b1b1f',
                    borderBottom: '1px solid #1b1b1f',
                    padding: '6px 7px 6px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    minWidth: 0,
                    minHeight: 108,
                    background: isToday ? '#0e0e11' : cell.inMonth ? '#0a0a0c' : '#070709',
                    boxShadow: isToday ? 'inset 0 0 0 1px rgba(255, 255, 255, 0.22)' : 'none',
                    cursor: dayEvents.length > 0 ? 'pointer' : 'default',
                    overflow: 'hidden'
                  }}
                >
                  {/* Cell Day Header Row */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      minHeight: 22,
                      marginBottom: 2
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: isToday ? '#e4e4e7' : cell.inMonth ? '#d4d4d8' : '#71717a'
                      }}
                    >
                      {isToday ? 'Today' : isFirstOfAnyMonth ? MONTH_SHORT[cell.monthIdx] : ''}
                    </span>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: isToday ? 700 : 500,
                        width: isToday ? 22 : 'auto',
                        height: isToday ? 22 : 'auto',
                        borderRadius: isToday ? '50%' : 0,
                        background: isToday ? '#ffffff' : 'transparent',
                        color: isToday ? '#09090b' : cell.inMonth ? '#d4d4d8' : '#52525b',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        lineHeight: 1
                      }}
                    >
                      {cell.dayNum}
                    </span>
                  </div>

                  {/* Up to 3 Sleek Event Pills */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                    {visibleEvents.map((ev) => renderEventPill(ev, true))}
                  </div>

                  {/* Subtle "+N more" Overflow Link */}
                  {overflowCount > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setFocusedDate(cell.dateIso)
                      }}
                      style={{
                        marginTop: 1,
                        padding: '1px 3px',
                        background: 'transparent',
                        border: 'none',
                        color: '#71717a',
                        fontSize: 11,
                        fontWeight: 500,
                        textAlign: 'left',
                        cursor: 'pointer',
                        alignSelf: 'flex-start'
                      }}
                      onMouseOver={(e) => {
                        e.currentTarget.style.color = '#d4d4d8'
                      }}
                      onMouseOut={(e) => {
                        e.currentTarget.style.color = '#71717a'
                      }}
                    >
                      +{overflowCount} more
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        /* CHRONOLOGICAL LIST VIEW (Matches matte OLED pill aesthetic) */
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '4px 18px 28px' }}>
          {listDates.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: '#71717a', fontSize: 13 }}>
              {loading ? 'Loading live earnings schedule...' : 'No earnings match your current filters for this month.'}
            </div>
          ) : (
            <div style={{ maxWidth: 1080, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {listDates.map((dIso) => {
                const evs = filteredByDate[dIso] || []
                const isToday = dIso === todayIso
                return (
                  <div key={dIso} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingBottom: 5,
                        borderBottom: '1px solid #1d1d21'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, color: isToday ? '#ffffff' : '#e4e4e7' }}>
                          {fmtLongDate(dIso)}
                        </span>
                        {isToday && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '1px 8px',
                              borderRadius: 999,
                              background: '#ffffff',
                              color: '#09090b'
                            }}
                          >
                            Today
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11.5, color: '#71717a' }}>
                        {evs.length} report{evs.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {evs.map((ev) => {
                        const status = resolveStatusLabel(ev)
                        const tickerLabel = ev.display_symbol || ev.symbol
                        return (
                          <button
                            key={`${ev.date}-${ev.symbol}`}
                            type="button"
                            onClick={() => setSelectedEvent(ev)}
                            style={{
                              width: '100%',
                              padding: '9px 12px',
                              borderRadius: 8,
                              background: '#141417',
                              border: '1px solid #222226',
                              display: 'grid',
                              gridTemplateColumns: 'minmax(190px, 1.5fr) 120px 120px 110px 96px',
                              alignItems: 'center',
                              gap: 12,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                            onMouseOver={(e) => {
                              e.currentTarget.style.background = '#1b1b20'
                            }}
                            onMouseOut={(e) => {
                              e.currentTarget.style.background = '#141417'
                            }}
                          >
                            <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                              <CompanyCircleLogo
                                symbol={tickerLabel}
                                sector={ev.sector}
                                primaryUrl={ev.logo_url}
                                fallbackUrl={ev.logo_fallback_url}
                                size={22}
                              />
                              <span style={{ minWidth: 0 }}>
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span style={{ fontSize: 13, fontWeight: 700, color: '#fafafa' }}>{tickerLabel}</span>
                                  {ev.country === 'CA' && (
                                    <span
                                      className="mono"
                                      style={{
                                        fontSize: 9,
                                        padding: '1px 5px',
                                        borderRadius: 4,
                                        background: 'rgba(239, 68, 68, 0.14)',
                                        color: '#fca5a5'
                                      }}
                                    >
                                      TSX
                                    </span>
                                  )}
                                </span>
                                <span
                                  style={{
                                    display: 'block',
                                    fontSize: 11,
                                    color: '#71717a',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis'
                                  }}
                                >
                                  {ev.name}
                                </span>
                              </span>
                            </span>

                            <span className="mono" style={{ fontSize: 11.5, color: '#a1a1aa' }}>
                              Est: {ev.eps_estimate !== null ? `$${ev.eps_estimate.toFixed(2)}` : '—'}
                            </span>

                            <span
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                color:
                                  ev.outcome === 'BEAT'
                                    ? '#4ade80'
                                    : ev.outcome === 'MISS'
                                      ? '#f87171'
                                      : '#e4e4e7'
                              }}
                            >
                              Act: {ev.eps_actual !== null ? `$${ev.eps_actual.toFixed(2)}` : '—'}
                              {ev.eps_surprise_pct !== null && ev.eps_surprise_pct !== undefined
                                ? ` (${ev.eps_surprise_pct >= 0 ? '+' : ''}${ev.eps_surprise_pct.toFixed(1)}%)`
                                : ''}
                            </span>

                            <span className="mono" style={{ fontSize: 11, color: '#71717a' }}>
                              {fmtMarketCap(ev.market_cap_b)}
                            </span>

                            <span
                              style={{
                                textAlign: 'right',
                                fontSize: 12,
                                fontWeight: 600,
                                color: status.color
                              }}
                            >
                              {status.text}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* "+N MORE" FULL DAY MODAL */}
      {focusedDate && (
        <div
          onClick={() => setFocusedDate(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 80,
            background: 'rgba(0, 0, 0, 0.72)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 480,
              maxHeight: '78vh',
              background: '#111114',
              border: '1px solid #27272c',
              borderRadius: 14,
              boxShadow: '0 28px 80px rgba(0, 0, 0, 0.85)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div
              style={{
                padding: '13px 16px',
                borderBottom: '1px solid #202024',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}
            >
              <div>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: '#fafafa' }}>{fmtLongDate(focusedDate)}</div>
                <div style={{ fontSize: 11.5, color: '#71717a', marginTop: 2 }}>
                  {focusedDayEvents.length} scheduled earnings report{focusedDayEvents.length === 1 ? '' : 's'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFocusedDate(null)}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: '#1c1c20',
                  border: '1px solid #2c2c32',
                  color: '#d4d4d8',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                <X size={14} />
              </button>
            </div>
            <div style={{ padding: 12, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {focusedDayEvents.map((ev) => renderEventPill(ev, false))}
            </div>
          </div>
        </div>
      )}

      {/* COMPANY EARNINGS DETAIL MODAL (Click any ticker pill) */}
      {selectedEvent && (
        <div
          onClick={() => setSelectedEvent(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 90,
            background: 'rgba(0, 0, 0, 0.72)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 460,
              background: '#111114',
              border: '1px solid #2a2a30',
              borderRadius: 16,
              boxShadow: '0 30px 90px rgba(0, 0, 0, 0.88)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14
            }}
          >
            {(() => {
              const ev = selectedEvent
              const st = resolveStatusLabel(ev)
              const tickerLabel = ev.display_symbol || ev.symbol
              const navSym = ev.symbol
              const optionsSym = ev.us_symbol || ev.symbol
              return (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                      <CompanyCircleLogo
                        symbol={tickerLabel}
                        sector={ev.sector}
                        primaryUrl={ev.logo_url}
                        fallbackUrl={ev.logo_fallback_url}
                        size={36}
                      />
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 17, fontWeight: 700, color: '#fafafa' }}>{tickerLabel}</span>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              background:
                                ev.outcome === 'BEAT'
                                  ? 'rgba(74, 222, 128, 0.14)'
                                  : ev.outcome === 'MISS'
                                    ? 'rgba(248, 113, 113, 0.14)'
                                    : '#1e1e23',
                              color: st.color
                            }}
                          >
                            {st.text}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: '#a1a1aa', marginTop: 2 }}>{ev.name}</div>
                        <div style={{ fontSize: 11, color: '#71717a', marginTop: 1 }}>
                          {ev.sector} · {ev.country === 'CA' ? 'Canada (TSX)' : ev.is_sp500 ? 'US · S&P 500' : 'US Equity'} ·{' '}
                          {fmtMarketCap(ev.market_cap_b)}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedEvent(null)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: '50%',
                        background: '#1c1c20',
                        border: '1px solid #2c2c32',
                        color: '#d4d4d8',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer'
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  {/* Metrics Grid */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 8
                    }}
                  >
                    {[
                      { label: 'REPORT DATE', value: fmtLongDate(ev.date) },
                      {
                        label: 'RELEASE WINDOW',
                        value:
                          ev.time === 'BMO'
                            ? 'Pre-market (BMO)'
                            : ev.time === 'AMC'
                              ? 'Post-market (AMC)'
                              : ev.fiscal_quarter || 'Time TBD'
                      },
                      {
                        label: 'EPS ESTIMATE',
                        value: ev.eps_estimate !== null ? `$${ev.eps_estimate.toFixed(2)}` : '—'
                      },
                      {
                        label: 'REPORTED EPS',
                        value:
                          ev.eps_actual !== null
                            ? `$${ev.eps_actual.toFixed(2)}${
                                ev.eps_surprise_pct !== null && ev.eps_surprise_pct !== undefined
                                  ? ` (${ev.eps_surprise_pct >= 0 ? '+' : ''}${ev.eps_surprise_pct.toFixed(1)}%)`
                                  : ''
                              }`
                            : 'Pending',
                        color: st.color
                      },
                      { label: 'REVENUE EST.', value: fmtRevenue(ev.revenue_estimate_m) },
                      { label: 'FISCAL PERIOD', value: ev.fiscal_quarter || '—' }
                    ].map((cell) => (
                      <div
                        key={cell.label}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#0b0b0e',
                          border: '1px solid #1f1f24'
                        }}
                      >
                        <div className="mono" style={{ fontSize: 9.5, color: '#71717a', marginBottom: 3 }}>
                          {cell.label}
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: cell.color || '#f4f4f5'
                          }}
                        >
                          {cell.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 1-Click Terminal Jump Actions */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                    <button
                      type="button"
                      className="terminal-btn active"
                      style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setSelectedEvent(null)
                        setFocusedDate(null)
                        onOpenCharts(navSym)
                      }}
                    >
                      Charts
                    </button>
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setSelectedEvent(null)
                        setFocusedDate(null)
                        onOpenFinancials(navSym)
                      }}
                    >
                      Financials
                    </button>
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setSelectedEvent(null)
                        setFocusedDate(null)
                        onOpenModels(navSym)
                      }}
                    >
                      Models
                    </button>
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setSelectedEvent(null)
                        setFocusedDate(null)
                        onOpenOptions(optionsSym)
                      }}
                    >
                      Options
                    </button>
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setSelectedEvent(null)
                        setFocusedDate(null)
                        onOpenConsensus(navSym)
                      }}
                    >
                      Consensus
                    </button>
                  </div>
                </>
              )
            })()}
          </div>
        </div>
      )}

      {/* FLOATING HOVER TOOLTIP */}
      {hoverEvent && !selectedEvent && (
        <FloatingDataTooltip
          visible={true}
          clientX={hoverEvent.clientX}
          clientY={hoverEvent.clientY}
          title={`${hoverEvent.ev.display_symbol || hoverEvent.ev.symbol} · ${hoverEvent.ev.name}`}
          subtitle={`${hoverEvent.ev.sector} · ${fmtMarketCap(hoverEvent.ev.market_cap_b)}`}
          rows={[
            {
              label: 'Status',
              value: resolveStatusLabel(hoverEvent.ev).text,
              color: resolveStatusLabel(hoverEvent.ev).color
            },
            {
              label: 'EPS Est / Actual',
              value: `${hoverEvent.ev.eps_estimate !== null ? `$${hoverEvent.ev.eps_estimate.toFixed(2)}` : '—'} / ${
                hoverEvent.ev.eps_actual !== null ? `$${hoverEvent.ev.eps_actual.toFixed(2)}` : 'Pending'
              }`
            },
            ...(hoverEvent.ev.eps_surprise_pct !== null && hoverEvent.ev.eps_surprise_pct !== undefined
              ? [
                  {
                    label: 'EPS Surprise',
                    value: `${hoverEvent.ev.eps_surprise_pct >= 0 ? '+' : ''}${hoverEvent.ev.eps_surprise_pct.toFixed(1)}%`,
                    color: hoverEvent.ev.eps_surprise_pct >= 0 ? '#4ade80' : '#f87171'
                  }
                ]
              : []),
            ...(hoverEvent.ev.revenue_estimate_m !== null
              ? [{ label: 'Revenue Est', value: fmtRevenue(hoverEvent.ev.revenue_estimate_m) }]
              : []),
            ...(hoverEvent.ev.fiscal_quarter ? [{ label: 'Quarter', value: hoverEvent.ev.fiscal_quarter }] : [])
          ]}
        />
      )}
    </div>
  )
}
