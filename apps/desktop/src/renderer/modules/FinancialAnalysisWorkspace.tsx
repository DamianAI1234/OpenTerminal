import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FootnoteIntelligenceView } from '../components/FootnoteIntelligenceView'
import { LineItemFootnoteModal } from '../components/LineItemFootnoteModal'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import {
  FootnoteIntelligencePayload,
  SecFootnotesBundle,
  StatementMatrix,
  terminalApi
} from '../lib/api'
import { getCachedPreferences, subscribePreferences, updatePreferences } from '../lib/preferences'
import { fetchSharedFootnoteCache, saveSharedFootnoteCache } from '../lib/supabaseAccount'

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
  const [stmtKind, setStmtKind] = useState<'income' | 'balance' | 'cashflow' | 'footnotes'>(
    () => initFin?.stmtKind || 'income'
  )
  const [stmtFreq, setStmtFreq] = useState<'annual' | 'quarterly'>(() => initFin?.stmtFreq || 'annual')
  const [stmtMode, setStmtMode] = useState<'values' | 'common_size' | 'yoy'>(() => initFin?.stmtMode || 'values')
  const [hideEmptyRows, setHideEmptyRows] = useState(() => initFin?.hideEmptyRows ?? true)

  // 20-Year / Max SEC History Window Controls (always defaults to newest 8 periods!)
  const [windowSize, setWindowSize] = useState<8 | 12 | 999>(() => initFin?.windowSize || 8)
  const [anchorPeriod, setAnchorPeriod] = useState<string>('LATEST')
  const [selectedYearFilter, setSelectedYearFilter] = useState<string>('ALL')

  // Footnote Intelligence & Click-Any-Row Pop-Up State
  const [footnotesBundle, setFootnotesBundle] = useState<SecFootnotesBundle | null>(null)
  const [footnotesSym, setFootnotesSym] = useState('')
  const [footnotesLoading, setFootnotesLoading] = useState(false)
  const [footnotesError, setFootnotesError] = useState('')
  const [synthesizingFiling, setSynthesizingFiling] = useState(false)
  const [synthesizingRow, setSynthesizingRow] = useState(false)
  const [selectedFilingReq, setSelectedFilingReq] = useState<{ kind: string; accession?: string }>({ kind: '10-K' })
  const [footnotesReloadKey, setFootnotesReloadKey] = useState(0)
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null)
  const [inspectedRow, setInspectedRow] = useState<{
    statementKind: 'income' | 'balance' | 'cashflow'
    row: StatementMatrix['rows'][number]
    periods: string[]
  } | null>(null)
  const fnReqIdRef = useRef(0)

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
    stmtKind?: 'income' | 'balance' | 'cashflow' | 'footnotes'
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

  // Reset footnote modal & selected filing when ticker changes
  useEffect(() => {
    setInspectedRow(null)
    setFocusNoteId(null)
    setSelectedFilingReq({ kind: '10-K' })
  }, [symbol])

  // Automatic 2-Layer Cached Footnote Intelligence Loader:
  //   1. Fast deterministic SEC extraction + DuckDB local cache check (<1.5s, $0)
  //   2. If not cached locally -> check Shared Supabase Cache (~80ms, $0) -> hydrate DuckDB
  //   3. If cache miss -> automatic 1-pass fast-AI synthesis (~$0-$0.01) -> share to Supabase!
  useEffect(() => {
    if (!isActive) return
    const reqId = ++fnReqIdRef.current
    let cancelled = false
    const isFreshSync = footnotesReloadKey > 0

    const run = async (): Promise<void> => {
      setFootnotesLoading(true)
      setFootnotesError('')
      try {
        const extracted = await terminalApi.getSecFootnotes(
          symbol,
          selectedFilingReq.kind,
          selectedFilingReq.accession,
          false
        )
        if (cancelled || reqId !== fnReqIdRef.current) return
        setFootnotesBundle(extracted)
        setFootnotesSym(symbol)
        setFootnotesLoading(false)

        if (extracted.status !== 'OK' || !extracted.active_filing?.accession_number || !extracted.cik) {
          return
        }

        // Already cached locally in DuckDB (and user didn't click Re-Synthesize)
        if (extracted.intelligence && !isFreshSync) {
          return
        }

        const af = extracted.active_filing
        const cacheKey = af.cache_key || `${extracted.cik}:${af.accession_number}:v1`

        // Layer 2: Check Shared Supabase Cache before invoking any AI tokens
        if (!isFreshSync) {
          const shared = await fetchSharedFootnoteCache(cacheKey)
          if (cancelled || reqId !== fnReqIdRef.current) return
          if (shared && typeof shared === 'object' && 'executive_brief' in shared) {
            const intel = shared as unknown as FootnoteIntelligencePayload
            setFootnotesBundle((prev) => (prev ? { ...prev, intelligence: intel } : prev))
            // Persist shared hit into local DuckDB so future opens are 0ms offline
            terminalApi
              .hydrateSecFootnotesCache(symbol, {
                cik: extracted.cik,
                accession_number: af.accession_number,
                intelligence: intel
              })
              .catch(() => {})
            return
          }
        }

        // Layer 3: Single-pass fast AI synthesis (automatic & cached forever per filing)
        setSynthesizingFiling(true)
        const synthesized = await terminalApi.synthesizeSecFootnotes(symbol, {
          filing_kind: af.form || selectedFilingReq.kind,
          accession: af.accession_number,
          force: isFreshSync
        })
        if (cancelled || reqId !== fnReqIdRef.current) return
        setFootnotesBundle(synthesized)
        setFootnotesSym(symbol)
        if (isFreshSync) setFootnotesReloadKey(0)

        // Share genuine AI syntheses to Supabase so other users get $0 instant loads
        if (synthesized.intelligence?.is_ai_generated && synthesized.cik && synthesized.active_filing) {
          saveSharedFootnoteCache({
            cache_key: synthesized.active_filing.cache_key || cacheKey,
            symbol,
            cik: synthesized.cik,
            accession_number: synthesized.active_filing.accession_number,
            form_type: synthesized.active_filing.form || '10-K',
            filing_date: synthesized.active_filing.filing_date || '',
            report_date: synthesized.active_filing.report_date || '',
            schema_version: synthesized.intelligence.schema_version || 1,
            provider: synthesized.intelligence.provider || 'AI',
            model: synthesized.intelligence.model || '',
            payload: synthesized.intelligence as unknown as Record<string, unknown>
          }).catch(() => {})
        }
      } catch (err) {
        if (!cancelled && reqId === fnReqIdRef.current) {
          setFootnotesError(err instanceof Error ? err.message : `Failed to load SEC footnotes for ${symbol}`)
        }
      } finally {
        if (!cancelled && reqId === fnReqIdRef.current) {
          setFootnotesLoading(false)
          setSynthesizingFiling(false)
        }
      }
    }

    run()
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, selectedFilingReq.kind, selectedFilingReq.accession, footnotesReloadKey])

  const handleRequestRowSynthesis = useCallback(
    async (rowKey: string, rowLabel: string, force = false): Promise<void> => {
      if (!footnotesBundle?.active_filing) return
      setSynthesizingRow(true)
      try {
        const res = await terminalApi.explainSecStatementRow(symbol, {
          row_key: rowKey,
          row_label: rowLabel,
          filing_kind: footnotesBundle.active_filing.form || '10-K',
          accession: footnotesBundle.active_filing.accession_number,
          force
        })
        setFootnotesBundle((prev) => {
          if (!prev) return prev
          const curIntel: FootnoteIntelligencePayload = prev.intelligence || {
            schema_version: 1,
            is_ai_generated: Boolean(res.explanation.is_ai_synthesized),
            provider: res.provider,
            model: res.model,
            generated_at: new Date().toISOString(),
            cache_hit: res.cache_hit,
            executive_brief: {
              headline: `${prev.entity_name || symbol} SEC Footnote Brief`,
              story_summary: '',
              capital_allocation_stance: 'BALANCED_COMPOUNDER',
              key_takeaways: []
            },
            money_flow_pillars: {
              where_revenue_comes_from: { summary: '', drivers: [] },
              where_money_is_spent: { summary: '', drivers: [] },
              debt_and_commitments: { summary: '', drivers: [] }
            },
            accounting_quality_flags: [],
            what_changed: [],
            note_summaries: {},
            line_item_explanations: {}
          }
          return {
            ...prev,
            intelligence: {
              ...curIntel,
              line_item_explanations: {
                ...curIntel.line_item_explanations,
                [rowKey]: res.explanation
              }
            }
          }
        })
      } catch {
        // non-fatal; deterministic SEC tables remain visible
      } finally {
        setSynthesizingRow(false)
      }
    },
    [footnotesBundle, symbol]
  )

  const handleInspectRowByKey = useCallback(
    (rowKey: string, preferredStatement?: 'income' | 'balance' | 'cashflow'): void => {
      if (!secData) return
      const freqBlock = secData.statements[stmtFreq]
      const order: Array<'income' | 'balance' | 'cashflow'> = preferredStatement
        ? [
            preferredStatement,
            ...(['income', 'balance', 'cashflow'] as const).filter((k) => k !== preferredStatement)
          ]
        : ['income', 'balance', 'cashflow']
      for (const sk of order) {
        const mat = freqBlock[sk]
        const found = mat?.rows?.find((r) => r.key === rowKey)
        if (found) {
          setInspectedRow({ statementKind: sk, row: found, periods: mat.periods || [] })
          return
        }
      }
    },
    [secData, stmtFreq]
  )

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

  const activeStmtKind: 'income' | 'balance' | 'cashflow' = stmtKind === 'footnotes' ? 'income' : stmtKind
  const activeMatrix = secData?.statements[stmtFreq][activeStmtKind]
  const allPeriods = activeMatrix?.periods || []
  const currentFootnotes = footnotesSym === symbol ? footnotesBundle : null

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
                  onClick={() =>
                    setInspectedRow({
                      statementKind: activeStmtKind,
                      row,
                      periods: visiblePeriods.length ? visiblePeriods : allPeriods
                    })
                  }
                  style={{
                    background: isHl ? 'rgba(255, 255, 255, 0.03)' : undefined,
                    cursor: 'pointer'
                  }}
                  title={`Click for Footnote Intelligence & $ Bridge${row.xbrl_tag ? ` · us-gaap:${row.xbrl_tag}` : ''}`}
                >
                  <td
                    style={{
                      fontWeight: isHl ? 700 : 400,
                      color: isHl ? '#f8fafc' : row.is_ratio ? '#94a3b8' : '#cbd5e1',
                      paddingLeft: row.is_ratio ? 20 : 10
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8
                      }}
                    >
                      <span>
                        <span style={{ color: '#64748b', marginRight: 6 }}>•</span>
                        {row.label}
                      </span>
                      {(() => {
                        const paired = currentFootnotes?.row_note_map?.[row.key] || []
                        const hasAi = Boolean(
                          currentFootnotes?.intelligence?.line_item_explanations?.[row.key]?.is_ai_synthesized
                        )
                        if (!paired.length && !hasAi) return null
                        return (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            {paired.slice(0, 2).map((lnk) => (
                              <span
                                key={lnk.note_id}
                                className="mono"
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background: hasAi ? 'rgba(56, 189, 248, 0.14)' : 'rgba(255, 255, 255, 0.07)',
                                  border: hasAi
                                    ? '1px solid rgba(56, 189, 248, 0.3)'
                                    : '1px solid rgba(255, 255, 255, 0.1)',
                                  color: hasAi ? '#7dd3fc' : '#94a3b8'
                                }}
                              >
                                {lnk.note_id}
                              </span>
                            ))}
                          </span>
                        )
                      })()}
                    </div>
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
              ['cashflow', 'CASH FLOW STATEMENT'],
              ['footnotes', 'FOOTNOTE INTELLIGENCE']
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              className={`terminal-btn ${stmtKind === id ? 'active' : ''}`}
              style={
                id === 'footnotes'
                  ? { display: 'inline-flex', alignItems: 'center', gap: 6 }
                  : undefined
              }
              onClick={() => {
                setStmtKind(id)
                saveFinPrefs({ stmtKind: id })
              }}
            >
              {id === 'footnotes' && (
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: synthesizingFiling
                      ? '#38bdf8'
                      : currentFootnotes?.intelligence?.is_ai_generated
                        ? '#34d399'
                        : '#94a3b8',
                    display: 'inline-block'
                  }}
                />
              )}
              {lbl}
            </button>
          ))}

          {stmtKind !== 'footnotes' && (
            <>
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
            </>
          )}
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

      {/* Row 2: 20-Year / Max SEC Historical Window Selector (Only in 3-Statement Table Modes) */}
      {stmtKind !== 'footnotes' && (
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
      )}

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

      {/* Main Workspace Body: Footnote Intelligence View OR Full Audited SEC 3-Statement Table */}
      {stmtKind === 'footnotes' ? (
        <FootnoteIntelligenceView
          symbol={symbol}
          bundle={currentFootnotes}
          loading={footnotesLoading}
          synthesizing={synthesizingFiling}
          error={footnotesError}
          focusNoteId={focusNoteId}
          onSelectFiling={(kind, accession) => setSelectedFilingReq({ kind, accession })}
          onResynthesize={() => setFootnotesReloadKey((k) => k + 1)}
          onRetry={() => setFootnotesReloadKey((k) => k + 1)}
          onInspectRowKey={(rk) => handleInspectRowByKey(rk)}
          onOpenExternal={openExternal}
          onAskAiAnalyst={onAskAiAnalyst}
        />
      ) : (
        <div className="section-card" style={{ overflowX: 'auto' }}>
          <div className="section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span style={{ width: 2.5, height: 13, borderRadius: 2, background: 'var(--accent)', display: 'inline-block' }} />
              FA // {symbol} FULL SEC EDGAR {activeStmtKind.toUpperCase()} (
              {stmtFreq === 'annual' ? '10-K ANNUAL' : '10-Q STANDALONE + Q4'}) — SHOWING {visiblePeriods.length} OF{' '}
              {allPeriods.length} ARCHIVED PERIODS
              <span className="mono muted" style={{ fontSize: 10, fontWeight: 500, marginLeft: 6 }}>
                · Click any row for Footnote Breakdown &amp; $ Bridge
              </span>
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
              Downloading full audited 10-K &amp; 10-Q XBRL history (up to 20+ years) from data.sec.gov for {symbol}...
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
      )}

      {/* Connected Experience #1: Click-Any-Row Footnote Pop-Up */}
      {inspectedRow && (
        <LineItemFootnoteModal
          symbol={symbol}
          entityName={secData?.entity_name || String(prof?.name || symbol)}
          statementKind={inspectedRow.statementKind}
          row={inspectedRow.row}
          periods={inspectedRow.periods}
          footnotesBundle={currentFootnotes}
          footnotesLoading={footnotesLoading}
          synthesizingFiling={synthesizingFiling}
          synthesizingRow={synthesizingRow}
          onClose={() => setInspectedRow(null)}
          onRequestRowSynthesis={handleRequestRowSynthesis}
          onJumpToRow={(rk, preferredStmt) => handleInspectRowByKey(rk, preferredStmt)}
          onOpenFootnoteIntelligence={(noteId) => {
            setFocusNoteId(noteId || null)
            setStmtKind('footnotes')
            saveFinPrefs({ stmtKind: 'footnotes' })
          }}
          onAskAiAnalyst={onAskAiAnalyst}
          onOpenExternal={openExternal}
        />
      )}
    </div>
  )
}
