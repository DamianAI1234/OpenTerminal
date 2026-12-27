import React, { useEffect, useMemo, useState } from 'react'
import { SecExtractedNote, SecFootnotesBundle } from '../lib/api'

interface FootnoteIntelligenceViewProps {
  symbol: string
  bundle: SecFootnotesBundle | null
  loading: boolean
  synthesizing: boolean
  error: string
  focusNoteId?: string | null
  onSelectFiling: (filingKind: string, accession: string) => void
  onResynthesize: () => void
  onRetry: () => void
  onInspectRowKey: (rowKey: string) => void
  onOpenExternal: (url: string) => void
  onAskAiAnalyst?: (sym: string, prompt: string) => void
}

const STANCE_META: Record<string, { label: string; color: string; bg: string }> = {
  AGGRESSIVE_GROWTH: { label: 'Aggressive Growth', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)' },
  BALANCED_COMPOUNDER: { label: 'Balanced Compounder', color: '#34d399', bg: 'rgba(16, 185, 129, 0.14)' },
  CASH_RETURN: { label: 'Cash Return & Buybacks', color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.14)' },
  DEFENSIVE_DELEVERAGING: { label: 'Defensive / Deleveraging', color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.14)' },
  TURNAROUND: { label: 'Turnaround / Restructuring', color: '#fb7185', bg: 'rgba(244, 63, 94, 0.14)' }
}

const SEVERITY_STYLE: Record<string, { color: string; bg: string; border: string }> = {
  HIGH: { color: '#fb7185', bg: 'rgba(244, 63, 94, 0.1)', border: 'rgba(244, 63, 94, 0.3)' },
  MEDIUM: { color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.09)', border: 'rgba(251, 191, 36, 0.28)' },
  WATCH: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.09)', border: 'rgba(56, 189, 248, 0.26)' },
  POSITIVE: { color: '#34d399', bg: 'rgba(16, 185, 129, 0.09)', border: 'rgba(16, 185, 129, 0.28)' }
}

const THEME_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All Notes' },
  { id: 'REVENUE_SEGMENTS', label: 'Revenue & Segments' },
  { id: 'SPENDING_CAPEX_RD', label: 'Spending & CapEx' },
  { id: 'DEBT_LIQUIDITY', label: 'Debt & Liquidity' },
  { id: 'LEASES_COMMITMENTS', label: 'Leases & Commitments' },
  { id: 'ACQUISITIONS_GOODWILL', label: 'M&A & Goodwill' },
  { id: 'SBC_DILUTION', label: 'SBC & Dilution' },
  { id: 'TAXES', label: 'Taxes' },
  { id: 'ACCOUNTING_POLICIES', label: 'Policies' }
]

export const FootnoteIntelligenceView: React.FC<FootnoteIntelligenceViewProps> = ({
  symbol,
  bundle,
  loading,
  synthesizing,
  error,
  focusNoteId,
  onSelectFiling,
  onResynthesize,
  onRetry,
  onInspectRowKey,
  onOpenExternal,
  onAskAiAnalyst
}) => {
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (focusNoteId) {
      setCategoryFilter('ALL')
      setSearchQuery('')
      setExpandedNotes((prev) => ({ ...prev, [focusNoteId]: true }))
      const el = document.getElementById(`ot-sec-note-${focusNoteId}`)
      if (el) {
        setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
      }
    }
  }, [focusNoteId])

  const jumpToNote = (noteId?: string): void => {
    if (!noteId) return
    setCategoryFilter('ALL')
    setSearchQuery('')
    setExpandedNotes((prev) => ({ ...prev, [noteId]: true }))
    setTimeout(() => {
      const el = document.getElementById(`ot-sec-note-${noteId}`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 60)
  }

  const toggleNote = (noteId: string): void => {
    setExpandedNotes((prev) => ({ ...prev, [noteId]: !prev[noteId] }))
  }

  const notes: SecExtractedNote[] = bundle?.notes || []
  const intel = bundle?.intelligence || null
  const activeFiling = bundle?.active_filing || null

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return notes.filter((n) => {
      if (categoryFilter !== 'ALL' && n.category !== categoryFilter) return false
      if (!q) return true
      const sum = intel?.note_summaries?.[n.note_id]
      const hay = `${n.note_id} ${n.title} ${n.category_label} ${sum?.tldr || ''} ${n.excerpt.slice(0, 600)}`.toLowerCase()
      return hay.includes(q)
    })
  }, [notes, categoryFilter, searchQuery, intel])

  if (loading && !bundle) {
    return (
      <div
        className="section-card mono"
        style={{ padding: 36, textAlign: 'center', color: '#94a3b8', background: '#0e1016' }}
      >
        <div style={{ fontSize: 14, color: '#f8fafc', marginBottom: 6 }}>
          Extracting official SEC 10-K / 10-Q Footnotes for {symbol}...
        </div>
        <div style={{ fontSize: 11.5 }}>
          Reading FilingSummary.xml, parsing individual Note schedules &amp; mapping XBRL line items.
        </div>
      </div>
    )
  }

  if (error && !bundle) {
    return (
      <div
        className="section-card"
        style={{
          padding: 24,
          background: '#11131a',
          border: '1px solid rgba(244, 63, 94, 0.3)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12
        }}
      >
        <div>
          <div style={{ fontWeight: 700, color: '#fda4af', marginBottom: 4 }}>
            Footnote Intelligence Unavailable ({symbol})
          </div>
          <div className="muted" style={{ fontSize: 12.5 }}>
            {error}
          </div>
        </div>
        <button className="terminal-btn active" onClick={onRetry}>
          ↻ Retry SEC
        </button>
      </div>
    )
  }

  if (!bundle || bundle.status !== 'OK') {
    return (
      <div className="section-card" style={{ padding: 28, background: '#0e1016', textAlign: 'center' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#f8fafc', marginBottom: 6 }}>
          No SEC 10-K / 10-Q Footnotes Available for {symbol}
        </div>
        <div className="muted" style={{ fontSize: 12.5, maxWidth: 540, margin: '0 auto' }}>
          {bundle?.reason ||
            'Footnote Intelligence parses official US SEC EDGAR 10-K and 10-Q filings. Switch to a US-listed operating company (e.g. NVDA, AAPL, MSFT, AMZN, META, GOOGL, JPM).'}
        </div>
      </div>
    )
  }

  const stanceKey = intel?.executive_brief?.capital_allocation_stance || 'BALANCED_COMPOUNDER'
  const stanceMeta = STANCE_META[stanceKey] || {
    label: stanceKey.replace(/_/g, ' '),
    color: '#94a3b8',
    bg: 'rgba(255,255,255,0.08)'
  }

  const cacheBadge = (() => {
    if (synthesizing) return { text: '✦ Synthesizing Brief...', color: '#7dd3fc' }
    if (!intel) return { text: '● Deterministic SEC Mode', color: '#94a3b8' }
    if (intel.cache_hit === 'SUPABASE_SHARED')
      return { text: `● Shared Cloud Cache · ${intel.model || intel.provider}`, color: '#34d399' }
    if (intel.cache_hit === 'LOCAL_DUCKDB')
      return { text: `● Instant Cache · ${intel.model || intel.provider}`, color: '#34d399' }
    if (intel.is_ai_generated) return { text: `● ${intel.provider} · ${intel.model}`, color: '#6ee7b7' }
    return { text: '● Local Deterministic Brief', color: '#fbbf24' }
  })()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Top Filing Selector & Status Bar */}
      <div
        className="section-card"
        style={{
          padding: '10px 14px',
          background: '#101218',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className="mono muted" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.07em', marginRight: 4 }}>
            FILING:
          </span>
          {(bundle.available_filings || []).map((f) => {
            const isActive = f.accession_number === activeFiling?.accession_number
            return (
              <button
                key={f.accession_number}
                onClick={() => !isActive && onSelectFiling(f.form, f.accession_number)}
                className={`terminal-btn ${isActive ? 'active' : ''}`}
                style={{
                  borderRadius: 999,
                  padding: '4px 11px',
                  fontSize: 11,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <span>{f.label}</span>
                {f.is_newer_update && (
                  <span
                    style={{
                      fontSize: 9,
                      padding: '1px 5px',
                      borderRadius: 999,
                      background: 'rgba(16, 185, 129, 0.2)',
                      color: '#6ee7b7'
                    }}
                  >
                    NEW
                  </span>
                )}
              </button>
            )
          })}
          {activeFiling && (
            <span className="mono muted" style={{ fontSize: 10.5, marginLeft: 4 }}>
              Filed {activeFiling.filing_date} · {notes.length} Notes Extracted
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ fontSize: 10.5, color: cacheBadge.color }}>
            {cacheBadge.text}
          </span>
          <button
            className="terminal-btn"
            disabled={synthesizing}
            onClick={onResynthesize}
            style={{ fontSize: 10.5, padding: '3px 9px' }}
          >
            {synthesizing ? 'Synthesizing...' : '↻ Re-Synthesize'}
          </button>
          {activeFiling?.sec_url && (
            <button
              className="terminal-btn"
              onClick={() => onOpenExternal(activeFiling.sec_url!)}
              style={{ fontSize: 10.5, padding: '3px 9px' }}
            >
              SEC Filing ↗
            </button>
          )}
        </div>
      </div>

      {/* Non-SEC International Mode Banner OR Live AI Synthesis Progress Banner */}
      {bundle.data_mode === 'NON_SEC_STATEMENTS' && (
        <div
          className="mono"
          style={{
            padding: '9px 13px',
            borderRadius: 10,
            background: 'rgba(251, 191, 36, 0.08)',
            border: '1px solid rgba(251, 191, 36, 0.25)',
            color: '#fde68a',
            fontSize: 11.5
          }}
        >
          ● International / Non-SEC Issuer ({symbol}) — Synthesized directly from audited 3-Statement Financials (this ticker does not file US SEC 10-K/10-Q footnotes).
        </div>
      )}

      {synthesizing && (
        <div
          className="mono"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(56, 189, 248, 0.09)',
            border: '1px solid rgba(56, 189, 248, 0.28)',
            color: '#7dd3fc',
            fontSize: 11.5
          }}
        >
          ✦ Synthesizing plain-English Footnote Intelligence, Dollar Bridges &amp; Red Flags for {symbol} (first-time filing analysis — cached permanently once complete)...
        </div>
      )}

      {/* Hero Card: Executive Brief */}
      <div
        className="section-card"
        style={{
          padding: '18px 20px',
          background: 'linear-gradient(180deg, #13161f 0%, #0e1016 100%)',
          border: '1px solid rgba(255, 255, 255, 0.09)'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 10
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="mono"
              style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#94a3b8' }}
            >
              FOOTNOTE INTELLIGENCE // EXECUTIVE DOSSIER
            </span>
            <span
              className="mono"
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 9px',
                borderRadius: 999,
                color: stanceMeta.color,
                background: stanceMeta.bg
              }}
            >
              {stanceMeta.label}
            </span>
          </div>

          {onAskAiAnalyst && (
            <button
              className="ai-glow-btn"
              style={{ fontSize: 11, padding: '4px 11px' }}
              onClick={() =>
                onAskAiAnalyst(
                  symbol,
                  `Using ${symbol}'s ${activeFiling?.label || 'latest 10-K'} Footnote Intelligence, synthesize the 3 biggest hidden drivers of cash flow, CapEx/spending strategy, and accounting quality risks investors should watch next quarter.`
                )
              }
            >
              ✦ Interrogate Filing in AI Chat
            </button>
          )}
        </div>

        <h2 style={{ margin: '0 0 8px', fontSize: 19, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.015em' }}>
          {intel?.executive_brief?.headline ||
            (synthesizing
              ? `Synthesizing ${bundle.entity_name} (${symbol}) Footnote Brief...`
              : `${bundle.entity_name} (${symbol}) — ${activeFiling?.label || 'SEC Filing'} Notes`)}
        </h2>

        <p style={{ margin: 0, fontSize: 13.8, lineHeight: 1.65, color: '#cbd5e1', maxWidth: 980 }}>
          {intel?.executive_brief?.story_summary ||
            (synthesizing
              ? 'Reading distilled SEC footnotes, reconciling dollar bridges against the 3 financial statements, and scanning for hidden accounting shifts...'
              : 'All official SEC footnotes and tables are extracted below. Click Re-Synthesize to build an AI plain-English executive narrative.')}
        </p>

        {/* Key Takeaway Strip */}
        {intel?.executive_brief?.key_takeaways && intel.executive_brief.key_takeaways.length > 0 && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
              gap: 10,
              marginTop: 16
            }}
          >
            {intel.executive_brief.key_takeaways.slice(0, 5).map((kt, idx) => (
              <div
                key={`${kt.title}-${idx}`}
                style={{
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid rgba(255, 255, 255, 0.07)',
                  borderRadius: 10,
                  padding: '11px 13px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="mono" style={{ fontSize: 9.5, fontWeight: 700, color: '#94a3b8' }}>
                    {kt.theme}
                  </span>
                  {kt.dollar_impact && (
                    <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: '#f8fafc' }}>
                      {kt.dollar_impact}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#f1f5f9' }}>{kt.title}</div>
                <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.48 }}>{kt.summary}</div>
                {kt.note_refs && kt.note_refs.length > 0 && (
                  <div style={{ display: 'flex', gap: 5, marginTop: 4, flexWrap: 'wrap' }}>
                    {kt.note_refs.map((nr) => (
                      <button
                        key={nr}
                        onClick={() => jumpToNote(nr)}
                        className="mono"
                        style={{
                          fontSize: 9.5,
                          padding: '2px 6px',
                          borderRadius: 5,
                          background: 'rgba(56, 189, 248, 0.1)',
                          border: '1px solid rgba(56, 189, 248, 0.24)',
                          color: '#7dd3fc',
                          cursor: 'pointer'
                        }}
                      >
                        {nr}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3-Column Money-Flow Pillars */}
      {intel?.money_flow_pillars && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
            gap: 12
          }}
        >
          {(
            [
              ['where_revenue_comes_from', 'WHERE REVENUE COMES FROM', '#34d399'],
              ['where_money_is_spent', 'WHERE MONEY IS SPENT', '#38bdf8'],
              ['debt_and_commitments', 'DEBT, CAPITAL & COMMITMENTS', '#c084fc']
            ] as const
          ).map(([key, title, accent]) => {
            const pillar = intel.money_flow_pillars[key]
            if (!pillar) return null
            return (
              <div
                key={key}
                className="section-card"
                style={{
                  padding: '15px 16px',
                  background: '#11131a',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <span style={{ width: 3, height: 13, borderRadius: 2, background: accent, display: 'inline-block' }} />
                  <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#e2e8f0' }}>
                    {title}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12.6, lineHeight: 1.55, color: '#94a3b8' }}>{pillar.summary}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {(pillar.drivers || []).slice(0, 5).map((drv, dIdx) => {
                    const dir = String(drv.direction || 'NEUTRAL').toUpperCase()
                    const dColor = dir === 'ADD' ? '#34d399' : dir === 'SUBTRACT' ? '#fb7185' : '#e2e8f0'
                    return (
                      <div
                        key={`${drv.label}-${dIdx}`}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: 'rgba(255, 255, 255, 0.03)',
                          border: '1px solid rgba(255, 255, 255, 0.06)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: 10
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.4, fontWeight: 600, color: '#f1f5f9' }}>{drv.label}</div>
                          {drv.why && (
                            <div style={{ fontSize: 11.4, color: '#94a3b8', marginTop: 2, lineHeight: 1.4 }}>
                              {drv.why}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: dColor }}>
                            {drv.amount}
                          </span>
                          {drv.note_ref && (
                            <button
                              onClick={() => jumpToNote(drv.note_ref)}
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                padding: '2px 5px',
                                borderRadius: 4,
                                background: 'rgba(255, 255, 255, 0.07)',
                                border: 'none',
                                color: '#cbd5e1',
                                cursor: 'pointer'
                              }}
                            >
                              {drv.note_ref}
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Accounting Quality Flags + What Changed vs Prior Filing (2-Col Row) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 12 }}>
        {/* Accounting Quality & Hidden Moves */}
        <div
          className="section-card"
          style={{
            padding: '15px 16px',
            background: '#11131a',
            border: '1px solid rgba(255, 255, 255, 0.08)'
          }}
        >
          <div
            className="mono"
            style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#e2e8f0', marginBottom: 10 }}
          >
            ACCOUNTING QUALITY &amp; HIDDEN MOVES SCANNER
          </div>
          {!intel?.accounting_quality_flags?.length ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              No major accounting quality red flags detected in this filing’s primary notes.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {intel.accounting_quality_flags.map((flag, idx) => {
                const st = SEVERITY_STYLE[String(flag.severity || 'WATCH').toUpperCase()] || SEVERITY_STYLE.WATCH
                return (
                  <div
                    key={`${flag.title}-${idx}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: st.bg,
                      border: `1px solid ${st.border}`
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 4,
                        flexWrap: 'wrap'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          className="mono"
                          style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'rgba(0,0,0,0.35)',
                            color: st.color
                          }}
                        >
                          {flag.severity}
                        </span>
                        <span className="mono muted" style={{ fontSize: 9.5 }}>
                          {String(flag.category || '').replace(/_/g, ' ')}
                        </span>
                      </div>
                      {flag.dollar_impact && (
                        <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: '#f8fafc' }}>
                          {flag.dollar_impact}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc' }}>{flag.title}</div>
                    <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 3, lineHeight: 1.5 }}>
                      {flag.explanation}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 7, flexWrap: 'wrap', alignItems: 'center' }}>
                      {flag.note_ref && (
                        <button
                          onClick={() => jumpToNote(flag.note_ref)}
                          className="mono"
                          style={{
                            fontSize: 10,
                            padding: '2px 7px',
                            borderRadius: 5,
                            background: 'rgba(0,0,0,0.35)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            color: '#7dd3fc',
                            cursor: 'pointer'
                          }}
                        >
                          Read {flag.note_ref}
                        </button>
                      )}
                      {(flag.affected_rows || []).slice(0, 3).map((rk) => (
                        <button
                          key={rk}
                          onClick={() => onInspectRowKey(rk)}
                          className="mono"
                          style={{
                            fontSize: 10,
                            padding: '2px 7px',
                            borderRadius: 5,
                            background: 'rgba(255,255,255,0.06)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            color: '#e2e8f0',
                            cursor: 'pointer'
                          }}
                        >
                          Inspect {rk.replace(/_/g, ' ')} ↗
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* What Changed vs Prior Filing */}
        <div
          className="section-card"
          style={{
            padding: '15px 16px',
            background: '#11131a',
            border: '1px solid rgba(255, 255, 255, 0.08)'
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 10,
              gap: 8
            }}
          >
            <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#e2e8f0' }}>
              WHAT CHANGED vs. {bundle.filing_diff?.prior_filing?.label || 'PRIOR FILING'}
            </span>
            {bundle.filing_diff?.available && (
              <span className="mono muted" style={{ fontSize: 10 }}>
                +{bundle.filing_diff.added_notes.length} New · −{bundle.filing_diff.removed_notes.length} Removed ·{' '}
                {bundle.filing_diff.continuing_count} Continuing
              </span>
            )}
          </div>

          {!intel?.what_changed?.length ? (
            <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
              Footnote structure remained consistent with the prior filing (no new standalone disclosure notes added).
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {intel.what_changed.map((ch, idx) => {
                const ct = String(ch.change_type || 'MAJOR_SHIFT').toUpperCase()
                const badgeColor =
                  ct === 'NEW_NOTE'
                    ? '#34d399'
                    : ct === 'REMOVED_NOTE'
                      ? '#94a3b8'
                      : ct === 'POLICY_CHANGE'
                        ? '#fb7185'
                        : '#38bdf8'
                return (
                  <div
                    key={`${ch.title}-${idx}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'rgba(255, 255, 255, 0.03)',
                      border: '1px solid rgba(255, 255, 255, 0.07)'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 4
                      }}
                    >
                      <span
                        className="mono"
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'rgba(255,255,255,0.06)',
                          color: badgeColor
                        }}
                      >
                        {ct.replace(/_/g, ' ')}
                      </span>
                      {ch.dollar_impact && (
                        <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: '#f8fafc' }}>
                          {ch.dollar_impact}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#f1f5f9' }}>{ch.title}</div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3, lineHeight: 1.48 }}>{ch.summary}</div>
                    {ch.note_ref && (
                      <button
                        onClick={() => jumpToNote(ch.note_ref)}
                        className="mono"
                        style={{
                          marginTop: 6,
                          fontSize: 10,
                          padding: '2px 7px',
                          borderRadius: 5,
                          background: 'rgba(56, 189, 248, 0.1)',
                          border: '1px solid rgba(56, 189, 248, 0.25)',
                          color: '#7dd3fc',
                          cursor: 'pointer'
                        }}
                      >
                        Open {ch.note_ref}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* All Footnotes Explorer (Searchable & Filterable Dossiers + Raw SEC Tables) */}
      <div
        className="section-card"
        style={{
          padding: '16px 18px',
          background: '#101218',
          border: '1px solid rgba(255, 255, 255, 0.08)'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            marginBottom: 12
          }}
        >
          <span className="mono" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', color: '#f1f5f9' }}>
            ALL FOOTNOTE BRIEFS &amp; OFFICIAL SEC TABLES ({filteredNotes.length} / {notes.length})
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search notes (e.g. CapEx, debt, lease, customer, SBC)..."
            style={{
              width: 'min(320px, 100%)',
              background: '#0a0c10',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 8,
              padding: '6px 11px',
              color: '#f8fafc',
              fontSize: 12
            }}
          />
        </div>

        {/* Theme Filter Pills */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
          {THEME_FILTERS.map((tf) => {
            const active = categoryFilter === tf.id
            return (
              <button
                key={tf.id}
                onClick={() => setCategoryFilter(tf.id)}
                className="mono"
                style={{
                  fontSize: 10.5,
                  padding: '4px 10px',
                  borderRadius: 999,
                  border: active ? '1px solid rgba(255, 255, 255, 0.35)' : '1px solid rgba(255, 255, 255, 0.09)',
                  background: active ? '#f8fafc' : 'rgba(255, 255, 255, 0.04)',
                  color: active ? '#090b10' : '#cbd5e1',
                  fontWeight: active ? 700 : 500,
                  cursor: 'pointer'
                }}
              >
                {tf.label}
              </button>
            )
          })}
        </div>

        {/* Individual Expandable Note Dossiers */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {filteredNotes.map((note) => {
            const isOpen = Boolean(expandedNotes[note.note_id])
            const summary = intel?.note_summaries?.[note.note_id]
            const isNew = Boolean(note.prior_match?.is_new)

            return (
              <div
                key={note.note_id}
                id={`ot-sec-note-${note.note_id}`}
                style={{
                  borderRadius: 11,
                  background: isOpen ? '#141822' : '#0c0e14',
                  border: isOpen
                    ? '1px solid rgba(56, 189, 248, 0.3)'
                    : '1px solid rgba(255, 255, 255, 0.07)',
                  overflow: 'hidden'
                }}
              >
                <button
                  onClick={() => toggleNote(note.note_id)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    background: 'transparent',
                    border: 'none',
                    padding: '12px 15px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 6,
                          background: 'rgba(56, 189, 248, 0.14)',
                          color: '#7dd3fc'
                        }}
                      >
                        {note.note_id}
                      </span>
                      <span style={{ fontSize: 14, fontWeight: 700, color: '#f8fafc' }}>{note.title}</span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 9.5,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: 'rgba(255, 255, 255, 0.06)',
                          color: '#94a3b8'
                        }}
                      >
                        {note.category_label}
                      </span>
                      {isNew && (
                        <span
                          className="mono"
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: 999,
                            background: 'rgba(16, 185, 129, 0.16)',
                            color: '#6ee7b7'
                          }}
                        >
                          NEW vs PRIOR 10-K
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      {note.tables?.length > 0 && (
                        <span className="mono muted" style={{ fontSize: 10 }}>
                          {note.tables.length} table{note.tables.length > 1 ? 's' : ''}
                        </span>
                      )}
                      <span className="mono muted" style={{ fontSize: 12 }}>
                        {isOpen ? '▾' : '▸'}
                      </span>
                    </div>
                  </div>

                  {/* 1-Line Digestible Preview even when collapsed */}
                  <div style={{ fontSize: 12.4, color: '#94a3b8', lineHeight: 1.48 }}>
                    {summary?.tldr || note.highlights?.[0] || note.excerpt.slice(0, 200)}
                  </div>
                </button>

                {isOpen && (
                  <div
                    style={{
                      padding: '0 15px 15px',
                      borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12
                    }}
                  >
                    {/* Why It Matters (AI Strategic Inference) */}
                    {summary?.why_it_matters && (
                      <div
                        style={{
                          marginTop: 12,
                          padding: '10px 12px',
                          borderRadius: 8,
                          background: 'rgba(16, 185, 129, 0.07)',
                          border: '1px solid rgba(16, 185, 129, 0.2)',
                          fontSize: 12.6,
                          color: '#d1fae5',
                          lineHeight: 1.5
                        }}
                      >
                        <strong className="mono" style={{ fontSize: 10, color: '#6ee7b7', marginRight: 6 }}>
                          WHY IT MATTERS:
                        </strong>
                        {summary.why_it_matters}
                      </div>
                    )}

                    {/* Money Moves Pills */}
                    {summary?.money_moves && summary.money_moves.length > 0 && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: summary?.why_it_matters ? 0 : 12 }}>
                        {summary.money_moves.map((mm, mIdx) => {
                          const dir = String(mm.direction || 'NEUTRAL').toUpperCase()
                          const col = dir === 'ADD' ? '#34d399' : dir === 'SUBTRACT' ? '#fb7185' : '#e2e8f0'
                          return (
                            <button
                              key={`${mm.item}-${mIdx}`}
                              onClick={() => mm.statement_row && onInspectRowKey(mm.statement_row)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 7,
                                padding: '6px 10px',
                                borderRadius: 8,
                                background: 'rgba(255,255,255,0.04)',
                                border: '1px solid rgba(255,255,255,0.09)',
                                cursor: mm.statement_row ? 'pointer' : 'default'
                              }}
                            >
                              <span style={{ fontSize: 12, color: '#cbd5e1' }}>{mm.item}</span>
                              <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: col }}>
                                {mm.amount}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}

                    {/* Paired Statement Rows (Clickable -> Opens Row Pop-Up!) */}
                    {note.mapped_rows && note.mapped_rows.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                          marginTop: !summary?.why_it_matters && !summary?.money_moves?.length ? 12 : 0
                        }}
                      >
                        <span className="mono muted" style={{ fontSize: 10 }}>
                          LINKED STATEMENT LINES:
                        </span>
                        {note.mapped_rows.slice(0, 8).map((rk) => (
                          <button
                            key={rk}
                            onClick={() => onInspectRowKey(rk)}
                            className="mono"
                            style={{
                              fontSize: 10,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: 'rgba(255, 255, 255, 0.06)',
                              border: '1px solid rgba(255, 255, 255, 0.1)',
                              color: '#e2e8f0',
                              cursor: 'pointer'
                            }}
                          >
                            {rk.replace(/_/g, ' ')} ↗
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Key Extracted Footnote Disclosures (Ensures prose-only notes like N1/N2/N5 are NEVER blank!) */}
                    {note.highlights && note.highlights.length > 0 && (
                      <div
                        style={{
                          marginTop:
                            !summary?.why_it_matters && !summary?.money_moves?.length && !note.mapped_rows?.length
                              ? 12
                              : 0,
                          padding: '11px 13px',
                          borderRadius: 9,
                          background: 'rgba(255, 255, 255, 0.025)',
                          border: '1px solid rgba(255, 255, 255, 0.06)'
                        }}
                      >
                        <div
                          className="mono muted"
                          style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.07em', marginBottom: 7 }}
                        >
                          KEY DISCLOSURES FROM {note.note_id}
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {note.highlights.slice(0, note.tables?.length ? 4 : 8).map((hl, hIdx) => (
                            <li key={hIdx} style={{ fontSize: 12.4, color: '#cbd5e1', lineHeight: 1.55 }}>
                              {hl}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Full Clean Footnote Text for prose-heavy notes with no tables (e.g. Policies, Groq, Goodwill) */}
                    {(!note.tables || note.tables.length === 0) && note.excerpt && (
                      <div
                        style={{
                          padding: '11px 13px',
                          borderRadius: 9,
                          background: '#090b10',
                          border: '1px solid rgba(255, 255, 255, 0.06)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8
                        }}
                      >
                        <div className="mono muted" style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.07em' }}>
                          OFFICIAL NOTE TEXT EXCERPT
                        </div>
                        {note.excerpt
                          .split(/\n{2,}/)
                          .filter(
                            (p) =>
                              p.trim().length > 0 &&
                              !/^\s*xml\s+\d+\s+r\d+\.htm/i.test(p) &&
                              !/idea:\s*xbrl\s+document/i.test(p)
                          )
                          .slice(0, 6)
                          .map((para, pIdx) => (
                            <p key={pIdx} style={{ margin: 0, fontSize: 12.3, color: '#94a3b8', lineHeight: 1.58 }}>
                              {para}
                            </p>
                          ))}
                      </div>
                    )}

                    {/* Official Extracted SEC Data Tables */}
                    {note.tables && note.tables.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {note.tables.slice(0, 3).map((tbl, tIdx) => (
                          <div key={tIdx} style={{ overflowX: 'auto' }}>
                            {tbl.unit_hint && (
                              <div className="mono muted" style={{ fontSize: 10, marginBottom: 4 }}>
                                Official SEC Table {tIdx + 1} ({tbl.unit_hint})
                              </div>
                            )}
                            <table className="data-table" style={{ fontSize: 11.5, background: '#090b10' }}>
                              <thead>
                                <tr>
                                  {tbl.headers.map((h, hIdx) => (
                                    <th key={hIdx} className={hIdx > 0 ? 'num' : ''}>
                                      {h || (hIdx === 0 ? 'Line Item' : '—')}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {tbl.rows.slice(0, 14).map((r, rIdx) => (
                                  <tr key={rIdx}>
                                    {r.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className={cIdx > 0 ? 'num' : ''}
                                        style={{
                                          color: cIdx === 0 ? '#cbd5e1' : '#f1f5f9',
                                          fontWeight: cIdx === 0 && /total|net/i.test(cell) ? 700 : 400
                                        }}
                                      >
                                        {cell || '—'}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Raw SEC Note Link */}
                    {note.sec_url && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          className="terminal-btn"
                          style={{ fontSize: 10.5, padding: '3px 10px' }}
                          onClick={() => onOpenExternal(note.sec_url)}
                        >
                          View Official {note.note_id} on SEC.gov ↗
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
