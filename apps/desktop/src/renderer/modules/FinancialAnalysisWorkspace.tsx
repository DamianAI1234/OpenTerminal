import React, { useEffect, useMemo, useState } from 'react'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { StatementMatrix, terminalApi } from '../lib/api'
import { getCachedPreferences, subscribePreferences, updatePreferences } from '../lib/preferences'

interface FinancialAnalysisWorkspaceProps {
  symbol: string
  isActive?: boolean
  compact?: boolean
  onOpenRatios?: (sym: string) => void
  onOpenValuationModels?: (sym: string) => void
  onAskAiAnalyst?: (sym: string, prompt: string) => void
}

function fmtUsd(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—'
  const n = Number(val)
  if (!Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
  return `$${n.toLocaleString()}`
}

function formatCellValue(
  v: number | null | undefined,
  mode: 'values' | 'common_size' | 'yoy',
  unitKind: string | undefined,
  rowKey: string
): string {
  if (v === null || v === undefined) return '—'
  if (mode === 'yoy') {
    const suffix = unitKind === 'PCT' ? 'pt' : unitKind === 'RATIO_X' ? 'x' : '%'
    return `${v > 0 ? '+' : ''}${v.toFixed(1)}${suffix}`
  }
  if (mode === 'common_size') {
    if (unitKind === 'USD_M' || (!unitKind && !rowKey.endsWith('_pct'))) {
      return `${v.toFixed(1)}%`
    }
  }
  if (unitKind === 'PCT' || rowKey.endsWith('_pct')) return `${v.toFixed(1)}%`
  if (unitKind === 'PER_SHARE') return `$${v.toFixed(2)}`
  if (unitKind === 'RATIO_X') return `${v.toFixed(2)}x`
  if (unitKind === 'SHARES_M') return `${v.toLocaleString(undefined, { maximumFractionDigits: 1 })}M`
  return v.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

export const FinancialAnalysisWorkspace: React.FC<FinancialAnalysisWorkspaceProps> = ({
  symbol,
  isActive = true,
  compact = false,
  onOpenRatios,
  onOpenValuationModels,
  onAskAiAnalyst
}) => {
  const initFin = getCachedPreferences().financialsPrefs
  const [stmtKind, setStmtKind] = useState<'income' | 'balance' | 'cashflow'>(() => initFin?.stmtKind || 'income')
  const [stmtFreq, setStmtFreq] = useState<'annual' | 'quarterly'>(() => initFin?.stmtFreq || 'annual')
  const [stmtMode, setStmtMode] = useState<'values' | 'common_size' | 'yoy'>(() => initFin?.stmtMode || 'values')
  const [hideEmptyRows, setHideEmptyRows] = useState(() => initFin?.hideEmptyRows ?? true)

  // 20-Year / Max SEC History Window Controls (always defaults to newest 8 periods!)
  const [windowSize, setWindowSize] = useState<8 | 12 | 999>(() => initFin?.windowSize || 8)
  const [anchorPeriod, setAnchorPeriod] = useState<string>('LATEST')
  const [selectedYearFilter, setSelectedYearFilter] = useState<string>('ALL')

  // Hydrate statement view prefs from permanent disk vault if they finish loading after mount
  useEffect(() => {
    return subscribePreferences((prefs) => {
      const fp = prefs.financialsPrefs
      if (!fp) return
      if (fp.stmtKind) setStmtKind(fp.stmtKind)
      if (fp.stmtFreq) setStmtFreq(fp.stmtFreq)
      if (fp.stmtMode) setStmtMode(fp.stmtMode)
      if (fp.windowSize) setWindowSize(fp.windowSize)
      if (typeof fp.hideEmptyRows === 'boolean') setHideEmptyRows(fp.hideEmptyRows)
    })
  }, [])

  const saveFinPrefs = (patch: {
    stmtKind?: 'income' | 'balance' | 'cashflow'
    stmtFreq?: 'annual' | 'quarterly'
    stmtMode?: 'values' | 'common_size' | 'yoy'
    windowSize?: 8 | 12 | 999
    hideEmptyRows?: boolean
  }): void => {
    updatePreferences({
      financialsPrefs: {
        stmtKind: patch.stmtKind ?? stmtKind,
        stmtFreq: patch.stmtFreq ?? stmtFreq,
        stmtMode: patch.stmtMode ?? stmtMode,
        windowSize: patch.windowSize ?? windowSize,
        hideEmptyRows: patch.hideEmptyRows ?? hideEmptyRows
      }
    })
  }

  const [secData, setSecData] = useState<Awaited<ReturnType<typeof terminalApi.getSecFinancialStatements>> | null>(null)
  const [loadedSym, setLoadedSym] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)

  const openExternal = (url: string): void => {
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  // Reset viewing window back to newest 8 periods whenever symbol or annual/quarterly changes
  useEffect(() => {
    setAnchorPeriod('LATEST')
    setSelectedYearFilter('ALL')
  }, [symbol, stmtFreq])

  useEffect(() => {
    if (!isActive) return
    if (loadedSym === symbol && secData && retryKey === 0) return
    let cancelled = false
    const force = retryKey > 0
    setLoading(true)
    setError('')
    terminalApi
      .getSecFinancialStatements(symbol, force)
      .then((res) => {
        if (!cancelled) {
          setSecData(res)
          setLoadedSym(symbol)
          setError('')
          if (force) setRetryKey(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : `Failed to load SEC EDGAR statements for ${symbol}`)
          if (force) setRetryKey(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, retryKey])

  const activeMatrix = secData?.statements[stmtFreq][stmtKind]
  const allPeriods = activeMatrix?.periods || []

  // Distinct years available in the current frequency (10-K or 10-Q)
  const availableYears = useMemo(() => {
    const yrs = new Set<string>()
    for (const p of allPeriods) {
      if (p.length >= 4) yrs.add(p.slice(0, 4))
    }
    return Array.from(yrs).sort((a, b) => Number(b) - Number(a))
  }, [allPeriods])

  // Quarters available for the currently chosen year (or all quarters if ALL)
  const quartersForDropdown = useMemo(() => {
    if (selectedYearFilter === 'ALL') return allPeriods
    return allPeriods.filter((p) => p.startsWith(selectedYearFilter))
  }, [allPeriods, selectedYearFilter])

  // Compute the visible slice of periods (defaulting to newest 8 periods!)
  const { visiblePeriods, startIndex } = useMemo(() => {
    if (!allPeriods.length) return { visiblePeriods: [] as string[], startIndex: 0 }
    if (windowSize >= 999) return { visiblePeriods: allPeriods, startIndex: 0 }
    let idx = 0
    if (anchorPeriod !== 'LATEST') {
      const found = allPeriods.indexOf(anchorPeriod)
      if (found >= 0) idx = found
    }
    return {
      visiblePeriods: allPeriods.slice(idx, idx + windowSize),
      startIndex: idx
    }
  }, [allPeriods, anchorPeriod, windowSize])

  const jumpToYear = (yr: string): void => {
    setSelectedYearFilter(yr)
    if (yr === 'ALL') {
      setAnchorPeriod('LATEST')
      return
    }
    if (windowSize >= 999) {
      setWindowSize(8)
      saveFinPrefs({ windowSize: 8 })
    }
    const firstMatch = allPeriods.find((p) => p.startsWith(yr))
    if (firstMatch) setAnchorPeriod(firstMatch)
  }

  const pageWindow = (delta: number): void => {
    if (!allPeriods.length) return
    const step = windowSize >= 999 ? 8 : windowSize
    const nextIdx = Math.max(0, Math.min(Math.max(0, allPeriods.length - step), startIndex + delta * step))
    const nextAnchor = nextIdx === 0 ? 'LATEST' : allPeriods[nextIdx]
    setAnchorPeriod(nextAnchor)
    setSelectedYearFilter(nextIdx === 0 ? 'ALL' : allPeriods[nextIdx].slice(0, 4))
  }

  const renderStatementTable = (mat: StatementMatrix): React.ReactNode => {
    if (!visiblePeriods.length) {
      return (
        <div className="mono muted" style={{ padding: 20 }}>
          No SEC EDGAR US-GAAP 3-statement filings found for {symbol}. Switch to a US-listed operating company (e.g.
          NVDA, AAPL, MSFT, AMZN, JPM, META, TSLA).
        </div>
      )
    }

    const visibleRows = hideEmptyRows
      ? mat.rows.filter((r) => visiblePeriods.some((p) => r.values[p] !== null && r.values[p] !== undefined))
      : mat.rows

    let lastSection = ''

    return (
      <table className="data-table">
        <thead>
          <tr>
            <th style={{ minWidth: 265 }}>
              SEC US-GAAP Line Item (
              {stmtMode === 'values'
                ? '$ Millions'
                : stmtMode === 'common_size'
                  ? stmtKind === 'balance'
                    ? '% of Total Assets'
                    : '% of Total Revenue'
                  : stmtFreq === 'annual'
                    ? 'YoY Growth %'
                    : 'YoY / QoQ Δ'}
              )
            </th>
            {visiblePeriods.map((p) => {
              const meta = mat.period_meta?.[p]
              return (
                <th key={p} className="num" style={{ minWidth: 94 }}>
                  <div className="orange" style={{ fontWeight: 800 }}>
                    {p}
                  </div>
                  {meta?.form && (
                    <div className="muted" style={{ fontSize: 9, fontWeight: 500 }}>
                      {meta.form}
                      {meta.fp && meta.fp !== 'FY' ? ` · ${meta.fp}` : ''}
                    </div>
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row) => {
            const showSectionBanner = row.section && row.section !== lastSection
            if (row.section) lastSection = row.section
            const isHl = Boolean(row.highlight)
            return (
              <React.Fragment key={row.key}>
                {showSectionBanner && (
                  <tr style={{ background: 'rgba(255, 255, 255, 0.025)' }}>
                    <td
                      colSpan={visiblePeriods.length + 1}
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: '0.07em',
                        color: '#94a3b8',
                        padding: '6px 10px',
                        borderTop: '1px solid rgba(255, 255, 255, 0.07)'
                      }}
                    >
                      ▸ {row.section}
                    </td>
                  </tr>
                )}
                <tr
                  style={{ background: isHl ? 'rgba(255, 255, 255, 0.03)' : undefined }}
                  title={row.xbrl_tag ? `SEC XBRL Tag: us-gaap:${row.xbrl_tag}` : 'Derived Institutional Metric'}
                >
                  <td
                    style={{
                      fontWeight: isHl ? 700 : 400,
                      color: isHl ? '#f8fafc' : row.is_ratio ? '#94a3b8' : '#cbd5e1',
                      paddingLeft: row.is_ratio ? 20 : 10
                    }}
                  >
                    <span style={{ color: '#64748b', marginRight: 6 }}>•</span>
                    {row.label}
                  </td>
                  {visiblePeriods.map((p) => {
                    const v = row[stmtMode][p]
                    const cls =
                      stmtMode === 'yoy' && v !== null && v !== undefined
                        ? v >= 0
                          ? 'pos'
                          : 'neg'
                        : ''
                    return (
                      <td
                        key={p}
                        className={`num ${cls}`}
                        style={{ fontWeight: isHl ? 700 : 400, color: isHl && !cls ? '#f8fafc' : undefined }}
                      >
                        {formatCellValue(v, stmtMode, row.unit_kind, row.key)}
                      </td>
                    )
                  })}
                </tr>
              </React.Fragment>
            )
          })}
        </tbody>
      </table>
    )
  }

  const hasCurrentSec = Boolean(secData && loadedSym === symbol)
  const prof = hasCurrentSec ? secData?.profile : undefined
  const stats = hasCurrentSec ? secData?.history_stats : undefined
  const populatedRowCount = activeMatrix
    ? activeMatrix.rows.filter((r) => visiblePeriods.some((p) => r.values[p] !== null && r.values[p] !== undefined))
        .length
    : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: compact ? 0 : 8 }}>
      {/* Row 1: Statement Type, Annual/Quarterly, Units & Action Buttons */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          {(
            [
              ['income', 'INCOME STATEMENT'],
              ['balance', 'BALANCE SHEET'],
              ['cashflow', 'CASH FLOW STATEMENT']
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              className={`terminal-btn ${stmtKind === id ? 'active' : ''}`}
              onClick={() => {
                setStmtKind(id)
                saveFinPrefs({ stmtKind: id })
              }}
            >
              {lbl}
            </button>
          ))}

          <span style={{ width: 6 }} />
          <button
            className={`terminal-btn ${stmtFreq === 'annual' ? 'cyan-active' : ''}`}
            onClick={() => {
              setStmtFreq('annual')
              saveFinPrefs({ stmtFreq: 'annual' })
            }}
          >
            ANNUAL 10-K ({stats?.annual_count ?? secData?.statements.annual.income.periods.length ?? 0}Y)
          </button>
          <button
            className={`terminal-btn ${stmtFreq === 'quarterly' ? 'cyan-active' : ''}`}
            onClick={() => {
              setStmtFreq('quarterly')
              saveFinPrefs({ stmtFreq: 'quarterly' })
            }}
          >
            QUARTERLY 10-Q ({stats?.quarterly_count ?? secData?.statements.quarterly.income.periods.length ?? 0}Q)
          </button>

          <span style={{ width: 6 }} />
          {(
            [
              ['values', '$ MILLIONS'],
              ['common_size', 'COMMON-SIZE %'],
              ['yoy', 'YoY GROWTH %']
            ] as const
          ).map(([m, lbl]) => (
            <button
              key={m}
              className={`terminal-btn ${stmtMode === m ? 'active' : ''}`}
              onClick={() => {
                setStmtMode(m)
                saveFinPrefs({ stmtMode: m })
              }}
            >
              {lbl}
            </button>
          ))}

          <button
            className={`terminal-btn ${!hideEmptyRows ? 'cyan-active' : ''}`}
            style={{ marginLeft: 4 }}
            onClick={() => {
              const next = !hideEmptyRows
              setHideEmptyRows(next)
              saveFinPrefs({ hideEmptyRows: next })
            }}
          >
            {hideEmptyRows ? `POPULATED (${populatedRowCount})` : 'SHOW ALL LINES'}
          </button>
        </div>

        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          {hasCurrentSec && secData?.source === 'SEC_EDGAR_XBRL' && (
            <button className="terminal-btn" onClick={() => openExternal(secData.sec_url)}>
              <span className="pos">●</span> SEC EDGAR CIK {secData.cik} ↗
            </button>
          )}
          {!compact && onOpenRatios && (
            <button className="terminal-btn" onClick={() => onOpenRatios(symbol)}>
              5-Family Ratios vs Price →
            </button>
          )}
          {!compact && onOpenValuationModels && (
            <button className="terminal-btn cyan-active" onClick={() => onOpenValuationModels(symbol)}>
              Feed Into Valuation Models →
            </button>
          )}
          {!compact && onAskAiAnalyst && (
            <button
              className="ai-glow-btn"
              onClick={() =>
                onAskAiAnalyst(
                  symbol,
                  `Perform an institutional SEC 10-K / 10-Q 3-statement financial audit on ${symbol}: analyze long-term revenue acceleration, gross/operating margin trajectory, balance sheet leverage & liquidity, stock-based compensation vs free cash flow conversion, and accounting red flags.`
                )
              }
            >
              ✦ AI 3-Statement Audit
            </button>
          )}
        </div>
      </div>

      {/* Row 2: 20-Year / Max SEC Historical Window Selector (Year & Quarter Dropdowns — Defaults to Newest 8 Periods) */}
      <div
        className="section-card mono"
        style={{
          padding: '8px 11px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          background: 'var(--bg-panel)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ color: '#e2e8f0', fontWeight: 700, fontSize: 10.5 }}>
            SEC 20Y/MAX ARCHIVE WINDOW:
          </span>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
            <span className="muted">Year:</span>
            <select
              className="select-dark"
              value={selectedYearFilter}
              onChange={(e) => jumpToYear(e.target.value)}
            >
              <option value="ALL">Latest ({availableYears[0] || 'Current'} → Older)</option>
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  FY / Calendar {yr}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
            <span className="muted">{stmtFreq === 'annual' ? '10-K End Date:' : 'Quarter / Filing:'}</span>
            <select
              className="select-dark"
              value={anchorPeriod}
              onChange={(e) => {
                const nextP = e.target.value
                if (nextP !== 'LATEST' && windowSize >= 999) {
                  setWindowSize(8)
                  saveFinPrefs({ windowSize: 8 })
                }
                setAnchorPeriod(nextP)
              }}
            >
              <option value="LATEST">Newest 8 {stmtFreq === 'annual' ? 'Years' : 'Quarters'} (Default)</option>
              {quartersForDropdown.map((p) => {
                const m = activeMatrix?.period_meta?.[p]
                const tag = m?.fp && m.fp !== 'FY' ? `${m.fp} · ${m.form || '10-Q'}` : m?.form || '10-K'
                return (
                  <option key={p} value={p}>
                    {p} ({tag})
                  </option>
                )
              })}
            </select>
          </label>

          <div style={{ display: 'flex', gap: 3 }}>
            <button
              className="terminal-btn"
              style={{ padding: '1px 6px', fontSize: 10 }}
              disabled={startIndex <= 0 || windowSize >= 999}
              onClick={() => pageWindow(-1)}
            >
              ◀ Newer
            </button>
            <button
              className="terminal-btn"
              style={{ padding: '1px 6px', fontSize: 10 }}
              disabled={startIndex + windowSize >= allPeriods.length || windowSize >= 999}
              onClick={() => pageWindow(1)}
            >
              Older ▶
            </button>
            {anchorPeriod !== 'LATEST' && (
              <button
                className="terminal-btn active"
                style={{ padding: '1px 6px', fontSize: 10 }}
                onClick={() => {
                  setSelectedYearFilter('ALL')
                  setAnchorPeriod('LATEST')
                }}
              >
                Jump to Latest 8
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="muted" style={{ fontSize: 10 }}>
            Columns:
          </span>
          {(
            [
              [8, '8 (Default)'],
              [12, '12'],
              [999, `ALL (${allPeriods.length})`]
            ] as const
          ).map(([n, lbl]) => (
            <button
              key={n}
              className={`terminal-btn ${windowSize === n ? 'cyan-active' : ''}`}
              style={{ padding: '1px 6px', fontSize: 10 }}
              onClick={() => {
                setWindowSize(n)
                saveFinPrefs({ windowSize: n })
              }}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Profitability, Liquidity & Capital Structure Strip (Full Tab Mode Only) */}
      {!compact && prof && loadedSym === symbol && (
        <div className="kpi-strip-bar">
          <div className="kpi-cell">
            <div className="kpi-label">SEC Filing Entity</div>
            <div className="kpi-value" style={{ fontSize: 13.5, color: '#f8fafc' }}>
              {symbol} · {(secData?.entity_name || String(prof.name || symbol)).slice(0, 24)}
            </div>
            <div className="kpi-sub">
              {stats?.earliest_period && stats?.latest_period
                ? `● SEC Archive: ${stats.earliest_period.slice(0, 4)}–${stats.latest_period.slice(0, 4)}`
                : secData?.source === 'SEC_EDGAR_XBRL'
                  ? `● Audited SEC EDGAR XBRL (CIK ${secData.cik})`
                  : 'Yahoo Fallback'}
            </div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Gross / Op Margin</div>
            <div className="kpi-value" style={{ color: '#f8fafc' }}>
              {prof.gross_margin != null ? `${(Number(prof.gross_margin) * 100).toFixed(1)}%` : '—'} /{' '}
              {prof.operating_margin != null ? `${(Number(prof.operating_margin) * 100).toFixed(1)}%` : '—'}
            </div>
            <div className="kpi-sub">
              Net Margin: {prof.profit_margin != null ? `${(Number(prof.profit_margin) * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">ROE / ROA</div>
            <div className="kpi-value" style={{ color: '#f8fafc' }}>
              {prof.roe != null ? `${(Number(prof.roe) * 100).toFixed(1)}%` : '—'} /{' '}
              {prof.roa != null ? `${(Number(prof.roa) * 100).toFixed(1)}%` : '—'}
            </div>
            <div className="kpi-sub">Return on Equity · Return on Assets</div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Free Cash Flow</div>
            <div className="kpi-value" style={{ color: '#f8fafc' }}>{fmtUsd(prof.free_cashflow)}</div>
            <div className="kpi-sub">EV: {fmtUsd(prof.enterprise_value)}</div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Debt / Equity &amp; Curr Ratio</div>
            <div className="kpi-value" style={{ color: '#f8fafc' }}>
              {prof.debt_to_equity != null ? `${Number(prof.debt_to_equity).toFixed(1)}%` : '—'} /{' '}
              <span>{prof.current_ratio != null ? `${Number(prof.current_ratio).toFixed(2)}x` : '—'}</span>
            </div>
            <div className="kpi-sub">Capital structure &amp; short-term liquidity</div>
          </div>
        </div>
      )}

      {/* Full Audited SEC EDGAR Financial Table */}
      <div className="section-card" style={{ overflowX: 'auto' }}>
        <div className="section-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <span style={{ width: 2.5, height: 13, borderRadius: 2, background: 'var(--accent)', display: 'inline-block' }} />
            FA // {symbol} FULL SEC EDGAR {stmtKind.toUpperCase()} (
            {stmtFreq === 'annual' ? '10-K ANNUAL' : '10-Q STANDALONE + Q4'}) — SHOWING {visiblePeriods.length} OF{' '}
            {allPeriods.length} ARCHIVED PERIODS
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={secData?.source === 'SEC_EDGAR_XBRL' ? 'pos mono' : 'muted mono'} style={{ fontSize: 10 }}>
              {loading
                ? 'FETCHING OFFICIAL 20Y/MAX SEC EDGAR XBRL...'
                : secData?.source === 'SEC_EDGAR_XBRL'
                  ? `● SEC EDGAR VERIFIED (${populatedRowCount} LINES)`
                  : 'YAHOO FINANCE FALLBACK'}
            </span>
            <button
              className="terminal-btn"
              style={{ padding: '2px 8px', fontSize: 10 }}
              onClick={() => setRetryKey((k) => k + 1)}
            >
              ↻ Re-Sync SEC
            </button>
          </div>
        </div>

        {loading && (!secData || loadedSym !== symbol) ? (
          <div className="mono muted" style={{ padding: 28, textAlign: 'center' }}>
            Downloading full audited 10-K & 10-Q XBRL history (up to 20+ years) from data.sec.gov for {symbol}...
          </div>
        ) : !loading && error ? (
          <WorkspaceErrorBanner
            title={`SEC EDGAR Financials Error (${symbol})`}
            message={error}
            onRetry={() => setRetryKey((k) => k + 1)}
          />
        ) : (
          activeMatrix && renderStatementTable(activeMatrix)
        )}
      </div>
    </div>
  )
}
