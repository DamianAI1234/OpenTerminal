import React, { useEffect, useMemo, useState } from 'react'
import {
  LineItemExplanation,
  RowNoteLink,
  SecExtractedNote,
  SecFilingRef,
  SecFootnotesBundle,
  StatementMatrix
} from '../lib/api'

interface LineItemFootnoteModalProps {
  symbol: string
  entityName: string
  statementKind: 'income' | 'balance' | 'cashflow'
  row: StatementMatrix['rows'][number]
  periods: string[]
  footnotesBundle: SecFootnotesBundle | null
  footnotesLoading: boolean
  synthesizingFiling: boolean
  synthesizingRow: boolean
  onClose: () => void
  onRequestRowSynthesis: (rowKey: string, rowLabel: string, force?: boolean) => void
  onJumpToRow?: (rowKey: string, preferredStatement?: 'income' | 'balance' | 'cashflow') => void
  onOpenFootnoteIntelligence?: (focusNoteId?: string) => void
  onAskAiAnalyst?: (sym: string, prompt: string) => void
  onOpenExternal: (url: string) => void
}

function fmtCompactVal(val: number | null | undefined, unitKind?: string, rowKey = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  if (unitKind === 'PCT' || rowKey.endsWith('_pct')) return `${val.toFixed(1)}%`
  if (unitKind === 'PER_SHARE') return `$${val.toFixed(2)}`
  if (unitKind === 'RATIO_X') return `${val.toFixed(2)}x`
  if (unitKind === 'SHARES_M') return `${val.toLocaleString(undefined, { maximumFractionDigits: 1 })}M`
  const av = Math.abs(val)
  const sign = val < 0 ? '-' : ''
  if (av >= 1000) return `${sign}$${(av / 1000).toFixed(2)}B`
  return `${sign}$${av.toLocaleString(undefined, { maximumFractionDigits: 1 })}M`
}

function fmtDeltaVal(delta: number | null | undefined, unitKind?: string, rowKey = ''): string {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return '—'
  const sign = delta >= 0 ? '+' : '-'
  const av = Math.abs(delta)
  if (unitKind === 'PCT' || rowKey.endsWith('_pct')) return `${sign}${av.toFixed(1)}pp`
  if (unitKind === 'PER_SHARE') return `${sign}$${av.toFixed(2)}`
  if (unitKind === 'RATIO_X') return `${sign}${av.toFixed(2)}x`
  if (unitKind === 'SHARES_M') return `${sign}${av.toLocaleString(undefined, { maximumFractionDigits: 1 })}M`
  if (av >= 1000) return `${sign}$${(av / 1000).toFixed(2)}B`
  return `${sign}$${av.toLocaleString(undefined, { maximumFractionDigits: 1 })}M`
}

const STMT_LABEL: Record<'income' | 'balance' | 'cashflow', string> = {
  income: 'Income Statement',
  balance: 'Balance Sheet',
  cashflow: 'Cash Flow Statement'
}

export const LineItemFootnoteModal: React.FC<LineItemFootnoteModalProps> = ({
  symbol,
  entityName,
  statementKind,
  row,
  periods,
  footnotesBundle,
  footnotesLoading,
  synthesizingFiling,
  synthesizingRow,
  onClose,
  onRequestRowSynthesis,
  onJumpToRow,
  onOpenFootnoteIntelligence,
  onAskAiAnalyst,
  onOpenExternal
}) => {
  const [activeNoteId, setActiveNoteId] = useState<string>('')
  const [showRawTables, setShowRawTables] = useState(true)

  // Close cleanly on Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const pairedLinks: RowNoteLink[] = useMemo(() => {
    return footnotesBundle?.row_note_map?.[row.key] || []
  }, [footnotesBundle, row.key])

  const explanation: LineItemExplanation | null = useMemo(() => {
    return footnotesBundle?.intelligence?.line_item_explanations?.[row.key] || null
  }, [footnotesBundle, row.key])

  const pairedNotes: SecExtractedNote[] = useMemo(() => {
    if (!footnotesBundle?.notes?.length) return []
    const byId = new Map(footnotesBundle.notes.map((n) => [n.note_id, n]))
    const orderedIds = Array.from(
      new Set([
        ...(explanation?.note_refs || []),
        ...pairedLinks.map((l) => l.note_id)
      ])
    )
    return orderedIds.map((id) => byId.get(id)).filter((n): n is SecExtractedNote => Boolean(n))
  }, [footnotesBundle, pairedLinks, explanation])

  useEffect(() => {
    if (pairedNotes.length > 0 && !pairedNotes.some((n) => n.note_id === activeNoteId)) {
      setActiveNoteId(pairedNotes[0].note_id)
    } else if (pairedNotes.length === 0) {
      setActiveNoteId('')
    }
  }, [pairedNotes, activeNoteId])

  const selectedNote = pairedNotes.find((n) => n.note_id === activeNoteId) || pairedNotes[0] || null
  const activeFiling: SecFilingRef | null = footnotesBundle?.active_filing || null

  const p0 = periods[0]
  const p1 = periods[1]
  const v0 = p0 ? row.values[p0] : null
  const v1 = p1 ? row.values[p1] : null
  const delta = v0 !== null && v0 !== undefined && v1 !== null && v1 !== undefined ? v0 - v1 : null
  const yoy0 = p0 ? row.yoy[p0] : null

  const needsDedicatedRowAi =
    Boolean(footnotesBundle && footnotesBundle.status === 'OK') &&
    !synthesizingFiling &&
    !synthesizingRow &&
    (!explanation || !explanation.is_ai_synthesized)

  const handleJumpNote = (noteRef?: string): void => {
    if (!noteRef) return
    if (pairedNotes.some((n) => n.note_id === noteRef)) {
      setActiveNoteId(noteRef)
      setShowRawTables(true)
    } else if (onOpenFootnoteIntelligence) {
      onClose()
      onOpenFootnoteIntelligence(noteRef)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${row.label} Footnote Breakdown`}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        background: 'rgba(0, 0, 0, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        justifyContent: 'flex-end',
        alignItems: 'stretch'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(700px, 94vw)',
          height: '100%',
          background: '#0d0f14',
          borderLeft: '1px solid rgba(255, 255, 255, 0.09)',
          boxShadow: '-24px 0 60px rgba(0, 0, 0, 0.65)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '18px 22px 14px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            background: '#10131a'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <span
                  className="mono"
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: 'rgba(255, 255, 255, 0.07)',
                    color: '#cbd5e1'
                  }}
                >
                  {symbol} · {STMT_LABEL[statementKind]}
                </span>
                {activeFiling && (
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: 'rgba(16, 185, 129, 0.12)',
                      color: '#6ee7b7',
                      border: '1px solid rgba(16, 185, 129, 0.25)'
                    }}
                  >
                    {activeFiling.label} · Filed {activeFiling.filing_date}
                  </span>
                )}
                {row.xbrl_tag && (
                  <span className="mono muted" style={{ fontSize: 10 }}>
                    us-gaap:{row.xbrl_tag}
                  </span>
                )}
              </div>
              <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.01em' }}>
                {row.label}
              </h2>
            </div>

            <button
              onClick={onClose}
              title="Close (Esc)"
              style={{
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                color: '#cbd5e1',
                borderRadius: 8,
                padding: '5px 10px',
                fontSize: 12,
                cursor: 'pointer'
              }}
            >
              ✕ Esc
            </button>
          </div>

          {/* Numeric Snapshot Strip */}
          <div style={{ display: 'flex', gap: 18, marginTop: 14, flexWrap: 'wrap', alignItems: 'baseline' }}>
            <div>
              <div className="mono muted" style={{ fontSize: 10 }}>
                LATEST ({p0 || 'N/A'})
              </div>
              <div className="mono" style={{ fontSize: 22, fontWeight: 700, color: '#f8fafc' }}>
                {fmtCompactVal(v0, row.unit_kind, row.key)}
              </div>
            </div>
            {p1 && v1 !== null && v1 !== undefined && (
              <div>
                <div className="mono muted" style={{ fontSize: 10 }}>
                  PRIOR ({p1})
                </div>
                <div className="mono" style={{ fontSize: 16, fontWeight: 600, color: '#94a3b8' }}>
                  {fmtCompactVal(v1, row.unit_kind, row.key)}
                </div>
              </div>
            )}
            {delta !== null && (
              <div>
                <div className="mono muted" style={{ fontSize: 10 }}>
                  NET CHANGE
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: 16,
                    fontWeight: 700,
                    color: delta >= 0 ? '#34d399' : '#fb7185'
                  }}
                >
                  {fmtDeltaVal(delta, row.unit_kind, row.key)}
                  {yoy0 !== null && yoy0 !== undefined && (
                    <span style={{ fontSize: 12, marginLeft: 6, opacity: 0.9 }}>
                      ({yoy0 >= 0 ? '+' : ''}
                      {yoy0.toFixed(1)}
                      {row.unit_kind === 'PCT' ? 'pp' : '%'})
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Paired Footnote Chips */}
          {pairedNotes.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, flexWrap: 'wrap' }}>
              <span className="mono muted" style={{ fontSize: 10 }}>
                BACKED BY:
              </span>
              {pairedNotes.map((n) => {
                const isAct = selectedNote?.note_id === n.note_id
                return (
                  <button
                    key={n.note_id}
                    onClick={() => {
                      setActiveNoteId(n.note_id)
                      setShowRawTables(true)
                    }}
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      padding: '3px 9px',
                      borderRadius: 999,
                      border: isAct
                        ? '1px solid rgba(56, 189, 248, 0.55)'
                        : '1px solid rgba(255, 255, 255, 0.12)',
                      background: isAct ? 'rgba(56, 189, 248, 0.14)' : 'rgba(255, 255, 255, 0.04)',
                      color: isAct ? '#7dd3fc' : '#cbd5e1',
                      cursor: 'pointer'
                    }}
                  >
                    {n.note_id} · {n.title.length > 34 ? `${n.title.slice(0, 34)}…` : n.title}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Scrollable Body */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '18px 22px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16
          }}
        >
          {/* Loading / Synthesizing Banner */}
          {(footnotesLoading || synthesizingFiling || synthesizingRow) && (
            <div
              className="mono"
              style={{
                padding: '10px 13px',
                borderRadius: 10,
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                color: '#7dd3fc',
                fontSize: 11.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8
              }}
            >
              <span>
                ✦{' '}
                {footnotesLoading
                  ? `Extracting official SEC 10-K/10-Q footnotes for ${symbol}...`
                  : synthesizingRow
                    ? `Synthesizing dedicated footnote breakdown for ${row.label}...`
                    : `Synthesizing plain-English Footnote Intelligence for ${symbol} (cached once per filing)...`}
              </span>
            </div>
          )}

          {/* Section 1: What Happened & Why + Investor Inference */}
          <div
            style={{
              background: '#13161f',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 12,
              padding: '14px 16px'
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
                gap: 8
              }}
            >
              <span
                className="mono"
                style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#94a3b8' }}
              >
                WHAT HAPPENED &amp; WHY
              </span>
              {needsDedicatedRowAi && (
                <button
                  onClick={() => onRequestRowSynthesis(row.key, row.label, false)}
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '4px 10px',
                    borderRadius: 7,
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: '#7dd3fc',
                    cursor: 'pointer'
                  }}
                >
                  ✦ Synthesize Full Bridge
                </button>
              )}
              {explanation?.is_ai_synthesized && (
                <span className="mono" style={{ fontSize: 10, color: '#34d399' }}>
                  ● AI Footnote Synthesis
                </span>
              )}
            </div>

            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: '#e2e8f0' }}>
              {explanation?.what_and_why ||
                (pairedNotes.length > 0 && pairedNotes[0].highlights?.[0]
                  ? pairedNotes[0].highlights[0]
                  : `Audited SEC EDGAR line item for ${entityName}. Click "Synthesize Full Bridge" or inspect the paired official SEC footnotes below to see every dollar component.`)}
            </p>

            {explanation?.inference && (
              <div
                style={{
                  marginTop: 12,
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'rgba(16, 185, 129, 0.07)',
                  border: '1px solid rgba(16, 185, 129, 0.2)'
                }}
              >
                <div
                  className="mono"
                  style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: '#6ee7b7', marginBottom: 4 }}
                >
                  INVESTOR INFERENCE
                </div>
                <div style={{ fontSize: 12.8, lineHeight: 1.55, color: '#d1fae5' }}>{explanation.inference}</div>
              </div>
            )}
          </div>

          {/* Section 2: Where the $ Was Added / Subtracted (Dollar Bridge) */}
          {explanation?.dollar_bridge && explanation.dollar_bridge.length > 0 && (
            <div
              style={{
                background: '#13161f',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 12,
                padding: '14px 16px'
              }}
            >
              <div
                className="mono"
                style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#94a3b8', marginBottom: 10 }}
              >
                WHERE THE $ WAS ADDED / SUBTRACTED
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {explanation.dollar_bridge.map((item, idx) => {
                  const dir = String(item.direction || 'NEUTRAL').toUpperCase()
                  const isAdd = dir === 'ADD'
                  const isSub = dir === 'SUBTRACT'
                  const accent = isAdd ? '#34d399' : isSub ? '#fb7185' : '#94a3b8'
                  const bg = isAdd
                    ? 'rgba(16, 185, 129, 0.08)'
                    : isSub
                      ? 'rgba(244, 63, 94, 0.08)'
                      : 'rgba(255, 255, 255, 0.03)'
                  return (
                    <div
                      key={`${item.label}-${idx}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        padding: '9px 12px',
                        borderRadius: 9,
                        background: bg,
                        border: '1px solid rgba(255, 255, 255, 0.06)'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9, minWidth: 0 }}>
                        <span
                          className="mono"
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 6,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 800,
                            fontSize: 13,
                            flexShrink: 0,
                            background: 'rgba(0, 0, 0, 0.35)',
                            color: accent
                          }}
                        >
                          {isAdd ? '+' : isSub ? '−' : '•'}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: '#f1f5f9' }}>{item.label}</div>
                          {item.detail && (
                            <div style={{ fontSize: 11.8, color: '#94a3b8', marginTop: 2, lineHeight: 1.4 }}>
                              {item.detail}
                            </div>
                          )}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <span className="mono" style={{ fontSize: 13.5, fontWeight: 700, color: accent }}>
                          {item.amount}
                        </span>
                        {item.note_ref && (
                          <button
                            onClick={() => handleJumpNote(item.note_ref)}
                            className="mono"
                            style={{
                              fontSize: 10,
                              padding: '2px 6px',
                              borderRadius: 5,
                              background: 'rgba(255, 255, 255, 0.07)',
                              border: '1px solid rgba(255, 255, 255, 0.1)',
                              color: '#cbd5e1',
                              cursor: 'pointer'
                            }}
                          >
                            {item.note_ref}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Section 3: 3-Statement Ripple ("Follow the Dollar") */}
          {explanation?.three_statement_ripple && explanation.three_statement_ripple.length > 0 && (
            <div
              style={{
                background: '#13161f',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 12,
                padding: '14px 16px'
              }}
            >
              <div
                className="mono"
                style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#94a3b8', marginBottom: 10 }}
              >
                3-STATEMENT RIPPLE — FOLLOW THE DOLLAR
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 9 }}>
                {explanation.three_statement_ripple.map((rip, idx) => {
                  const st = String(rip.statement || '').toUpperCase()
                  const targetStmt =
                    st === 'BALANCE' ? 'balance' : st === 'CASHFLOW' ? 'cashflow' : 'income'
                  return (
                    <button
                      key={`${rip.row_key}-${idx}`}
                      onClick={() => onJumpToRow && onJumpToRow(rip.row_key, targetStmt)}
                      style={{
                        textAlign: 'left',
                        background: 'rgba(255, 255, 255, 0.03)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        borderRadius: 10,
                        padding: '10px 12px',
                        cursor: onJumpToRow ? 'pointer' : 'default'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="mono" style={{ fontSize: 9.5, fontWeight: 700, color: '#7dd3fc' }}>
                          {st}
                        </span>
                        <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: '#f8fafc' }}>
                          {rip.impact}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#e2e8f0', marginTop: 4 }}>
                        {rip.row_key.replace(/_/g, ' ')}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 3, lineHeight: 1.4 }}>
                        {rip.explanation}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Section 4: Official SEC Footnote Source & Extracted Tables */}
          <div
            style={{
              background: '#13161f',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 12,
              padding: '14px 16px'
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <span
                className="mono"
                style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: '#94a3b8' }}
              >
                OFFICIAL SEC FOOTNOTE SOURCE {selectedNote ? `— ${selectedNote.note_id} · ${selectedNote.title}` : ''}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {selectedNote && (
                  <button
                    onClick={() => setShowRawTables((v) => !v)}
                    className="mono"
                    style={{
                      fontSize: 10,
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      color: '#cbd5e1',
                      cursor: 'pointer'
                    }}
                  >
                    {showRawTables ? 'Hide Source' : 'Show Source'}
                  </button>
                )}
                {selectedNote?.sec_url && (
                  <button
                    onClick={() => onOpenExternal(selectedNote.sec_url)}
                    className="mono"
                    style={{
                      fontSize: 10,
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      color: '#7dd3fc',
                      cursor: 'pointer'
                    }}
                  >
                    SEC.gov ↗
                  </button>
                )}
              </div>
            </div>

            {!selectedNote ? (
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                {footnotesBundle?.status === 'UNAVAILABLE'
                  ? footnotesBundle.reason
                  : 'No standalone footnote matched this line item directly. Click "Synthesize Full Bridge" or inspect the Footnote Intelligence view for full filing context.'}
              </div>
            ) : (
              showRawTables && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {/* Note AI TL;DR if available */}
                  {footnotesBundle?.intelligence?.note_summaries?.[selectedNote.note_id]?.tldr && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'rgba(255, 255, 255, 0.03)',
                        border: '1px solid rgba(255, 255, 255, 0.06)',
                        fontSize: 12.5,
                        color: '#cbd5e1',
                        lineHeight: 1.55
                      }}
                    >
                      <strong style={{ color: '#f8fafc' }}>Note Summary: </strong>
                      {footnotesBundle.intelligence.note_summaries[selectedNote.note_id].tldr}
                    </div>
                  )}

                  {/* Official Extracted SEC Tables */}
                  {selectedNote.tables && selectedNote.tables.length > 0 ? (
                    selectedNote.tables.slice(0, 3).map((tbl, tIdx) => (
                      <div key={tIdx} style={{ overflowX: 'auto' }}>
                        {tbl.unit_hint && (
                          <div className="mono muted" style={{ fontSize: 10, marginBottom: 4 }}>
                            Schedule {tIdx + 1} ({tbl.unit_hint})
                          </div>
                        )}
                        <table
                          className="data-table"
                          style={{ fontSize: 11.5, background: '#0c0e13', borderRadius: 8 }}
                        >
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
                                      fontWeight:
                                        cIdx === 0 && /total|net/i.test(cell) ? 700 : 400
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
                    ))
                  ) : (
                    <div style={{ fontSize: 12.5, color: '#94a3b8', lineHeight: 1.55 }}>
                      {selectedNote.highlights?.slice(0, 3).map((h, i) => (
                        <p key={i} style={{ margin: '0 0 8px' }}>
                          • {h}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div
          style={{
            padding: '12px 22px',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            background: '#10131a',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', gap: 8 }}>
            {onOpenFootnoteIntelligence && (
              <button
                className="terminal-btn"
                onClick={() => {
                  onClose()
                  onOpenFootnoteIntelligence(selectedNote?.note_id)
                }}
              >
                Open Footnote Intelligence →
              </button>
            )}
            {explanation?.is_ai_synthesized && (
              <button
                className="terminal-btn"
                disabled={synthesizingRow}
                onClick={() => onRequestRowSynthesis(row.key, row.label, true)}
              >
                ↻ Refresh Row
              </button>
            )}
          </div>

          {onAskAiAnalyst && (
            <button
              className="ai-glow-btn"
              onClick={() => {
                const noteHint = pairedNotes
                  .slice(0, 3)
                  .map((n) => `${n.note_id} (${n.title})`)
                  .join(', ')
                onClose()
                onAskAiAnalyst(
                  symbol,
                  `Deep-dive on ${symbol}'s "${row.label}" (${p0 || 'latest'}: ${fmtCompactVal(v0, row.unit_kind, row.key)}, change ${fmtDeltaVal(delta, row.unit_kind, row.key)}) using ${activeFiling?.label || 'SEC 10-K'} footnotes${noteHint ? ` (${noteHint})` : ''}. Break down exact dollar drivers, accounting quality, and forward implications.`
                )
              }}
            >
              ✦ Ask AI Copilot Deeper
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
