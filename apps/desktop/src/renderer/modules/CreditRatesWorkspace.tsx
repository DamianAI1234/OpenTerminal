import React, { useEffect, useMemo, useState } from 'react'
import { CorporateBondCurveSvg, SparklineSvg, YieldCurveComparisonSvg } from '../components/MiniSvgCharts'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { CorporateBondIssue, CorporateBondsComparisonPayload, terminalApi } from '../lib/api'

interface CreditRatesWorkspaceProps {
  symbol?: string
  isActive?: boolean
  onChangeSymbol?: (sym: string) => void
  onOpenSymbolChart: (sym: string) => void
  onOpenCausalOverlay: (sym: string) => void
}

const PEER_COLORS = ['#c084fc', '#38bdf8', '#f472b6', '#a3e635', '#facc15'] as const
const QUICK_COMPARE_ISSUERS = ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'ORCL', 'JPM', 'XOM', 'LLY', 'F', 'BA', 'T', 'CHTR']

export const CreditRatesWorkspace: React.FC<CreditRatesWorkspaceProps> = ({
  symbol = 'NVDA',
  isActive = true,
  onChangeSymbol,
  onOpenSymbolChart,
  onOpenCausalOverlay
}) => {
  const [subTab, setSubTab] = useState<'CORP_BONDS' | 'MACRO_RATES'>('CORP_BONDS')

  // Macro Rates & 8-Tier Credit Spreads State
  const [data, setData] = useState<Awaited<ReturnType<typeof terminalApi.getRatesCreditOverview>> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // Corporate Bonds & Relative Value Comparator State
  const [corpData, setCorpData] = useState<CorporateBondsComparisonPayload | null>(null)
  const [loadedCorpKey, setLoadedCorpKey] = useState('')
  const [corpLoading, setCorpLoading] = useState(false)
  const [corpError, setCorpError] = useState('')
  const [customPeers, setCustomPeers] = useState<string[] | undefined>(undefined)
  const [peerInput, setPeerInput] = useState('')
  const [curveMode, setCurveMode] = useState<'YTM' | 'OAS'>('YTM')
  const [activeBenchmarks, setActiveBenchmarks] = useState<string[]>(['UST', 'IG_MASTER', 'IG_BBB', 'HY_MASTER'])
  const [bondTableScope, setBondTableScope] = useState<'PRIMARY' | 'ALL'>('PRIMARY')
  const [maturityBucket, setMaturityBucket] = useState<'ALL' | 'SHORT' | 'BELLY' | 'LONG'>('ALL')
  const [bondFilter, setBondFilter] = useState('')
  const [selectedBondId, setSelectedBondId] = useState<string | null>(null)
  const [pinnedBonds, setPinnedBonds] = useState<CorporateBondIssue[]>([])
  const [pinBaseBondId, setPinBaseBondId] = useState<string | null>(null)
  const [corpRetryKey, setCorpRetryKey] = useState(0)

  // Reset custom peers & table filter when active top-bar symbol changes (preserve pinnedBonds for cross-issuer H2H compare!)
  useEffect(() => {
    setCustomPeers(undefined)
    setSelectedBondId(null)
    setBondFilter('')
  }, [symbol])

  const loadCredit = (): void => {
    setLoading(true)
    setError('')
    terminalApi
      .getRatesCreditOverview()
      .then((res) => {
        setData(res)
        setError('')
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load Credit OAS & Yield Curve')
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (isActive && subTab === 'MACRO_RATES' && !data && !loading) {
      loadCredit()
    }
  }, [isActive, subTab])

  const corpReqKey = `${symbol}|${customPeers !== undefined ? customPeers.join(',') : 'default'}`

  useEffect(() => {
    if (!isActive || subTab !== 'CORP_BONDS') return
    if (loadedCorpKey === corpReqKey && corpData && corpRetryKey === 0) return
    let cancelled = false
    const force = corpRetryKey > 0
    setCorpLoading(true)
    setCorpError('')
    terminalApi
      .getCorporateBonds(symbol, customPeers, force)
      .then((res) => {
        if (cancelled) return
        setCorpData(res)
        setLoadedCorpKey(corpReqKey)
        setCorpError('')
        if (force) setCorpRetryKey(0)
        // Auto-select closest-to-10Y benchmark note for instant Rate-Shock Stress Matrix inspection
        if (res.primary.bonds.length > 0) {
          const near10 = res.primary.bonds.reduce((best, cur) =>
            Math.abs(cur.years_to_maturity - 10) < Math.abs(best.years_to_maturity - 10) ? cur : best
          )
          setSelectedBondId((prev) => {
            const allIds = new Set([
              ...res.primary.bonds.map((b) => b.id),
              ...res.peers.flatMap((p) => p.bonds.map((b) => b.id))
            ])
            return prev && allIds.has(prev) ? prev : near10.id
          })
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setCorpError(err instanceof Error ? err.message : `Failed to load corporate bonds for ${symbol}`)
          if (force) setCorpRetryKey(0)
        }
      })
      .finally(() => {
        if (!cancelled) setCorpLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, subTab, symbol, customPeers, corpReqKey, corpRetryKey])

  const currentPeerSymbols = useMemo(() => {
    if (customPeers !== undefined) return customPeers
    return corpData?.peers.map((p) => p.symbol) || []
  }, [customPeers, corpData])

  const addComparePeer = (raw: string): void => {
    const clean = raw.trim().toUpperCase()
    if (!clean || clean === symbol.toUpperCase()) return
    const base = customPeers !== undefined ? customPeers : corpData?.peers.map((p) => p.symbol) || []
    if (base.includes(clean)) return
    setCustomPeers([...base, clean].slice(0, 5))
    setPeerInput('')
  }

  const removeComparePeer = (symToRemove: string): void => {
    const base = customPeers !== undefined ? customPeers : corpData?.peers.map((p) => p.symbol) || []
    setCustomPeers(base.filter((s) => s !== symToRemove))
  }

  const toggleBenchmark = (bid: string): void => {
    setActiveBenchmarks((prev) => (prev.includes(bid) ? prev.filter((x) => x !== bid) : [...prev, bid]))
  }

  const openExternalUrl = (url?: string | null): void => {
    if (!url) return
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const isBondPinned = (bondId: string): boolean => pinnedBonds.some((b) => b.id === bondId)

  const togglePinBond = (bond: CorporateBondIssue): void => {
    setPinnedBonds((prev) => {
      if (prev.some((b) => b.id === bond.id)) {
        const next = prev.filter((b) => b.id !== bond.id)
        if (pinBaseBondId === bond.id) {
          setPinBaseBondId(next[0]?.id ?? null)
        }
        return next
      }
      if (prev.length >= 4) return prev
      const next = [...prev, bond]
      if (!pinBaseBondId || !next.some((b) => b.id === pinBaseBondId)) {
        setPinBaseBondId(next[0].id)
      }
      return next
    })
  }

  const clearPinnedBonds = (): void => {
    setPinnedBonds([])
    setPinBaseBondId(null)
  }

  const activePinBase = useMemo(() => {
    if (!pinnedBonds.length) return null
    return pinnedBonds.find((b) => b.id === pinBaseBondId) || pinnedBonds[0]
  }, [pinnedBonds, pinBaseBondId])

  const chartIssuers = useMemo(() => {
    if (!corpData) return []
    return [
      {
        symbol: corpData.primary.symbol,
        name: corpData.primary.name,
        color: '#ff8c00',
        isPrimary: true,
        bonds: corpData.primary.bonds
      },
      ...corpData.peers.map((p, idx) => ({
        symbol: p.symbol,
        name: p.name,
        color: PEER_COLORS[idx % PEER_COLORS.length],
        isPrimary: false,
        bonds: p.bonds
      }))
    ]
  }, [corpData])

  const filteredBenchmarks = useMemo(() => {
    if (!corpData) return []
    return corpData.benchmarks.filter((bm) => activeBenchmarks.includes(bm.id))
  }, [corpData, activeBenchmarks])

  const visibleBonds = useMemo(() => {
    if (!corpData) return []
    const pool: CorporateBondIssue[] =
      bondTableScope === 'PRIMARY'
        ? corpData.primary.bonds
        : [...corpData.primary.bonds, ...corpData.peers.flatMap((p) => p.bonds)]
    const q = bondFilter.trim().toLowerCase()
    return pool
      .filter((b) => {
        if (maturityBucket === 'SHORT') {
          if (b.years_to_maturity > 5) return false
        } else if (maturityBucket === 'BELLY') {
          if (b.years_to_maturity <= 5 || b.years_to_maturity > 12) return false
        } else if (maturityBucket === 'LONG') {
          if (b.years_to_maturity <= 12) return false
        }
        if (q) {
          const hay = `${b.label} ${b.issuer} ${b.issuer_name} ${b.maturity_date} ${b.coupon_pct.toFixed(3)} ${b.cusip ?? ''} ${b.seniority}`.toLowerCase()
          return hay.includes(q)
        }
        return true
      })
      .sort((a, b) => a.years_to_maturity - b.years_to_maturity)
  }, [corpData, bondTableScope, maturityBucket, bondFilter])

  const selectedBond = useMemo(() => {
    if (!corpData) return pinnedBonds.find((b) => b.id === selectedBondId) || null
    const all = [...corpData.primary.bonds, ...corpData.peers.flatMap((p) => p.bonds), ...pinnedBonds]
    return all.find((b) => b.id === selectedBondId) || corpData.primary.bonds[0] || null
  }, [corpData, selectedBondId, pinnedBonds])

  const lastVal = (key: string): number | null => {
    const arr = data?.history[key]
    return arr && arr.length ? arr[arr.length - 1].value : null
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8 }}>
      {/* Top Sub-Tab Navigation Strip */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className={`terminal-btn ${subTab === 'CORP_BONDS' ? 'active' : ''}`}
            onClick={() => setSubTab('CORP_BONDS')}
          >
            CORPORATE BONDS &amp; COMPARE ({symbol})
          </button>
          <button
            className={`terminal-btn ${subTab === 'MACRO_RATES' ? 'active' : ''}`}
            onClick={() => setSubTab('MACRO_RATES')}
          >
            CREDIT SPREADS &amp; TREASURIES (8-TIER OAS)
          </button>
        </div>

        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          {subTab === 'CORP_BONDS' && corpData && (
            <>
              <span
                className={`badge ${
                  corpData.primary.source === 'SEC_EDGAR_LIVE'
                    ? 'badge-green'
                    : corpData.primary.source === 'SEC_10K_DEBT_SCHEDULE'
                      ? 'badge-cyan'
                      : 'badge-amber'
                }`}
                title={corpData.pricing_basis}
              >
                {corpData.primary.source === 'SEC_EDGAR_LIVE'
                  ? `SEC EDGAR LIVE · ${corpData.primary.sec_filing_label || '10-K/424B5'}`
                  : corpData.primary.source === 'SEC_10K_DEBT_SCHEDULE'
                    ? 'SEC 10-K SCHEDULE'
                    : 'BALANCE-SHEET IMPLIED'}{' '}
                · {corpData.as_of}
              </span>
              {corpData.primary.sec_filing_url && (
                <button
                  type="button"
                  className="terminal-btn"
                  style={{ fontSize: 9.5, padding: '1px 6px' }}
                  title={`Open official SEC EDGAR filing (${corpData.primary.sec_filing_label || 'SEC EDGAR'})`}
                  onClick={() => openExternalUrl(corpData.primary.sec_filing_url)}
                >
                  View SEC Filing ↗
                </button>
              )}
              <button
                type="button"
                className="terminal-btn"
                style={{ fontSize: 9.5, padding: '1px 6px' }}
                disabled={corpLoading}
                title="Bypass cache and pull latest 10-K / 10-Q / 424B5 / FWP bond filings directly from SEC EDGAR"
                onClick={() => setCorpRetryKey((k) => k + 1)}
              >
                {corpLoading ? 'Syncing SEC...' : '↻ Sync Live SEC'}
              </button>
            </>
          )}
          <button className="terminal-btn" style={{ fontSize: 10 }} onClick={() => onOpenCausalOverlay(symbol)}>
            Overlay Credit OAS on {symbol} →
          </button>
        </div>
      </div>

      {/* ========================================================================
          SUB-TAB 1: CORPORATE BONDS & RELATIVE BOND COMPARATOR (VS IG, HY, UST & PEERS)
         ======================================================================== */}
      {subTab === 'CORP_BONDS' && (
        <>
          {corpLoading && (!corpData || corpData.primary.symbol !== symbol) && (
            <div className="section-card mono muted" style={{ padding: 28, textAlign: 'center' }}>
              Pricing {symbol} Corporate Bonds &amp; Relative Credit Curves vs US Treasuries, Investment Grade &amp; Peers...
            </div>
          )}

          {!corpLoading && corpError && (!corpData || corpData.primary.symbol !== symbol) && (
            <WorkspaceErrorBanner
              title={`Corporate Bonds Feed Error (${symbol})`}
              message={corpError}
              onRetry={() => setCorpRetryKey((k) => k + 1)}
            />
          )}

          {corpData && (
            <>
              {/* Issuer Credit Profile KPI Strip */}
              <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)' }}>
                <div className="kpi-cell">
                  <div className="kpi-label">
                    {corpData.primary.symbol} Credit Rating
                  </div>
                  <div className="kpi-value orange">
                    {corpData.primary.sp_rating} / {corpData.primary.moodys_rating}
                  </div>
                  <div className="kpi-sub">
                    {corpData.primary.name} · {corpData.primary.sector}
                  </div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Weighted Avg YTM</div>
                  <div className="kpi-value pos">{corpData.primary.summary.avg_ytm_pct.toFixed(2)}%</div>
                  <div className="kpi-sub">
                    {corpData.primary.summary.bond_count} notes · ${corpData.primary.summary.total_face_b.toFixed(2)}B face
                  </div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Avg Spread vs UST</div>
                  <div className="kpi-value pos">+{corpData.primary.summary.avg_spread_ust_bps.toFixed(0)} bps</div>
                  <div className="kpi-sub">Over live Par Treasury curve</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">vs ICE BofA IG Master</div>
                  <div
                    className={`kpi-value ${corpData.primary.summary.avg_vs_ig_bps <= 0 ? 'pos' : corpData.primary.summary.avg_vs_ig_bps <= 45 ? 'amber' : 'neg'}`}
                  >
                    {corpData.primary.summary.avg_vs_ig_bps >= 0 ? '+' : ''}
                    {corpData.primary.summary.avg_vs_ig_bps.toFixed(0)} bps
                  </div>
                  <div className="kpi-sub">
                    {corpData.primary.summary.avg_vs_ig_bps <= 0 ? 'Tighter (Higher Quality)' : 'Wider (More Yield Pickup)'}
                  </div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Avg Mod Duration</div>
                  <div className="kpi-value pos">{corpData.primary.summary.avg_mod_duration.toFixed(2)} yrs</div>
                  <div className="kpi-sub">
                    Total Debt: ${corpData.primary.total_debt_b.toFixed(1)}B
                    {corpData.primary.net_debt_to_ebitda !== null ? ` · ND/EBITDA ${corpData.primary.net_debt_to_ebitda}x` : ''}
                  </div>
                </div>
              </div>

              {/* Peer Issuer & Benchmark Comparator Controls */}
              <div
                className="section-card"
                style={{
                  padding: '9px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>
                      COMPARE ISSUERS:
                    </span>
                    <span
                      className="mono"
                      style={{
                        padding: '2px 10px',
                        borderRadius: 999,
                        fontSize: 10,
                        fontWeight: 700,
                        background: 'rgba(251, 191, 36, 0.14)',
                        border: '1px solid rgba(251, 191, 36, 0.55)',
                        color: '#fbbf24'
                      }}
                    >
                      ● {corpData.primary.symbol} (PRIMARY)
                    </span>
                    {corpData.peers.map((pr, idx) => {
                      const col = PEER_COLORS[idx % PEER_COLORS.length]
                      return (
                        <span
                          key={pr.symbol}
                          className="mono"
                          title={`${pr.name} · ${
                            pr.source === 'SEC_EDGAR_LIVE'
                              ? `SEC EDGAR LIVE (${pr.sec_filing_label || '10-K'})`
                              : pr.source === 'SEC_10K_DEBT_SCHEDULE'
                                ? 'SEC 10-K Verified Schedule'
                                : 'Balance-Sheet Implied'
                          }`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '2px 9px',
                            borderRadius: 999,
                            fontSize: 10,
                            fontWeight: 700,
                            background: 'rgba(255, 255, 255, 0.04)',
                            border: `1px solid ${col}`,
                            color: col
                          }}
                        >
                          ● {pr.symbol} ({pr.sp_rating})
                          {pr.source === 'SEC_EDGAR_LIVE' && (
                            <span style={{ fontSize: 8, color: '#2ee8a5', fontWeight: 800 }}>SEC</span>
                          )}
                          <button
                            type="button"
                            title={`Remove ${pr.symbol}`}
                            onClick={() => removeComparePeer(pr.symbol)}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#94a3b8',
                              cursor: 'pointer',
                              fontSize: 10,
                              padding: '0 2px'
                            }}
                          >
                            ✕
                          </button>
                        </span>
                      )
                    })}

                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        addComparePeer(peerInput)
                      }}
                      style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}
                    >
                      <input
                        className="input-dark"
                        style={{ width: 115, fontSize: 10 }}
                        placeholder="+ Compare ticker..."
                        value={peerInput}
                        onChange={(e) => setPeerInput(e.target.value.toUpperCase())}
                      />
                      <button type="submit" className="terminal-btn cyan-active" style={{ padding: '1px 6px', fontSize: 9.5 }}>
                        + Add
                      </button>
                    </form>
                    {customPeers !== undefined && (
                      <button
                        type="button"
                        className="terminal-btn"
                        style={{ padding: '1px 6px', fontSize: 9.5 }}
                        onClick={() => setCustomPeers(undefined)}
                      >
                        Reset Peers
                      </button>
                    )}
                  </div>

                  {/* Curve Mode Toggle */}
                  <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                    <button
                      type="button"
                      className={`terminal-btn ${curveMode === 'YTM' ? 'active' : ''}`}
                      style={{ fontSize: 9.5 }}
                      onClick={() => setCurveMode('YTM')}
                    >
                      YIELD CURVE (YTM %)
                    </button>
                    <button
                      type="button"
                      className={`terminal-btn ${curveMode === 'OAS' ? 'active' : ''}`}
                      style={{ fontSize: 9.5 }}
                      onClick={() => setCurveMode('OAS')}
                    >
                      CREDIT SPREAD (OAS bps)
                    </button>
                  </div>
                </div>

                {/* Benchmark Curve Toggles + Quick Corporate Bond Issuers */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>
                      BENCHMARKS:
                    </span>
                    {corpData.benchmarks.map((bm) => {
                      const on = activeBenchmarks.includes(bm.id)
                      return (
                        <button
                          key={bm.id}
                          type="button"
                          className={`terminal-btn ${on ? 'cyan-active' : ''}`}
                          style={{
                            padding: '1px 6px',
                            fontSize: 9.5,
                            borderColor: on ? bm.color : undefined,
                            color: on ? bm.color : undefined
                          }}
                          onClick={() => toggleBenchmark(bm.id)}
                        >
                          {on ? '✓ ' : ''}
                          {bm.label}
                          {bm.index_oas_bps > 0 ? ` (+${bm.index_oas_bps.toFixed(0)}bp)` : ''}
                        </button>
                      )
                    })}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
                    <span className="mono muted" style={{ fontSize: 9 }}>
                      QUICK ADD:
                    </span>
                    {QUICK_COMPARE_ISSUERS.filter((tk) => tk !== corpData.primary.symbol && !currentPeerSymbols.includes(tk))
                      .slice(0, 8)
                      .map((tk) => (
                        <button
                          key={tk}
                          type="button"
                          className="terminal-btn"
                          style={{ padding: '0 5px', fontSize: 9 }}
                          onClick={() => addComparePeer(tk)}
                        >
                          +{tk}
                        </button>
                      ))}
                  </div>
                </div>
              </div>

              {/* Multi-Issuer Yield / Spread Curve Chart + Key-Tenor Relative Value Comparison Table */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 8 }}>
                <div className="section-card">
                  <div className="section-title">
                    <span>
                      {corpData.primary.symbol} CORPORATE BOND {curveMode === 'YTM' ? 'YIELD' : 'CREDIT SPREAD'} CURVE VS PEERS &amp;
                      BENCHMARKS
                    </span>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>
                      Hover or click any bond node
                    </span>
                  </div>
                  <CorporateBondCurveSvg
                    mode={curveMode}
                    issuers={chartIssuers}
                    benchmarks={filteredBenchmarks}
                    selectedBondId={selectedBond?.id}
                    onSelectBond={(b) => setSelectedBondId(b.id)}
                  />
                </div>

                <div className="section-card" style={{ overflow: 'auto' }}>
                  <div className="section-title">
                    <span>RELATIVE VALUE MATRIX (KEY TENORS: 2Y · 5Y · 10Y · 30Y)</span>
                    <span className="mono muted" style={{ fontSize: 9 }}>
                      {curveMode === 'YTM' ? 'YTM % (OAS)' : 'OAS bps (YTM)'}
                    </span>
                  </div>
                  <table className="data-table" style={{ fontSize: 10 }}>
                    <thead>
                      <tr>
                        <th>Issuer / Index</th>
                        <th>Rtg</th>
                        <th className="num">2Y</th>
                        <th className="num">5Y</th>
                        <th className="num">10Y</th>
                        <th className="num">30Y</th>
                        <th className="num" title={`10Y Spread difference relative to ${corpData.primary.symbol}`}>
                          Δ10Y vs {corpData.primary.symbol}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {corpData.comparison_matrix.map((row) => {
                        const isPrimary = row.kind === 'PRIMARY'
                        const isPeer = row.kind === 'PEER'
                        const fmtCell = (ytm: number, oas: number): string =>
                          curveMode === 'YTM' ? `${ytm.toFixed(2)}%` : `${oas.toFixed(0)}bp`
                        return (
                          <tr
                            key={`${row.kind}-${row.code}`}
                            style={{
                              background: isPrimary ? 'rgba(255, 140, 0, 0.1)' : undefined,
                              cursor: isPeer && onChangeSymbol ? 'pointer' : undefined
                            }}
                            title={isPeer ? `Click to switch primary issuer to ${row.code}` : row.name}
                            onClick={() => {
                              if (isPeer && onChangeSymbol) onChangeSymbol(row.code)
                            }}
                          >
                            <td style={{ fontWeight: isPrimary ? 800 : 600 }}>
                              <span className={isPrimary ? 'orange' : isPeer ? 'cyan' : 'muted'}>{row.code}</span>
                              {row.kind === 'BENCHMARK' && (
                                <span className="muted" style={{ fontSize: 9, marginLeft: 4 }}>
                                  {row.name.replace('ICE BofA ', '')}
                                </span>
                              )}
                            </td>
                            <td className="mono muted" style={{ fontSize: 9.5 }}>
                              {row.rating}
                            </td>
                            <td className="num">{fmtCell(row.y2_ytm, row.y2_oas)}</td>
                            <td className="num">{fmtCell(row.y5_ytm, row.y5_oas)}</td>
                            <td className="num" style={{ fontWeight: 700 }}>
                              {fmtCell(row.y10_ytm, row.y10_oas)}
                            </td>
                            <td className="num">{fmtCell(row.y30_ytm, row.y30_oas)}</td>
                            <td
                              className={`num ${
                                isPrimary
                                  ? 'muted'
                                  : row.delta_10y_vs_primary_bps > 0
                                    ? 'amber'
                                    : row.delta_10y_vs_primary_bps < 0
                                      ? 'pos'
                                      : 'muted'
                              }`}
                              style={{ fontWeight: 700 }}
                            >
                              {isPrimary
                                ? 'BASE'
                                : `${row.delta_10y_vs_primary_bps >= 0 ? '+' : ''}${row.delta_10y_vs_primary_bps.toFixed(0)}bp`}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Individual Corporate Bond Issues Table + Selected Bond Rate-Shock Inspector */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.55fr 1fr', gap: 8 }}>
                <div className="section-card" style={{ overflow: 'auto' }}>
                  <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span>
                      INDIVIDUAL CORPORATE BOND ISSUES ({visibleBonds.length} NOTES)
                    </span>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        className="input-dark"
                        style={{ width: 148, fontSize: 9.5, padding: '2px 6px' }}
                        placeholder="Filter coupon, year, CUSIP..."
                        value={bondFilter}
                        onChange={(e) => setBondFilter(e.target.value)}
                      />
                      {bondFilter && (
                        <button
                          type="button"
                          className="terminal-btn"
                          style={{ padding: '1px 5px', fontSize: 9 }}
                          onClick={() => setBondFilter('')}
                        >
                          ✕
                        </button>
                      )}
                      <button
                        type="button"
                        className={`terminal-btn ${bondTableScope === 'PRIMARY' ? 'active' : ''}`}
                        style={{ padding: '1px 6px', fontSize: 9.5 }}
                        onClick={() => setBondTableScope('PRIMARY')}
                      >
                        {corpData.primary.symbol} Only ({corpData.primary.bonds.length})
                      </button>
                      <button
                        type="button"
                        className={`terminal-btn ${bondTableScope === 'ALL' ? 'active' : ''}`}
                        style={{ padding: '1px 6px', fontSize: 9.5 }}
                        onClick={() => setBondTableScope('ALL')}
                      >
                        All Compared ({corpData.primary.bonds.length + corpData.peers.reduce((a, p) => a + p.bonds.length, 0)})
                      </button>
                      <span style={{ width: 4 }} />
                      {(
                        [
                          ['ALL', 'All Mat'],
                          ['SHORT', '≤5Y'],
                          ['BELLY', '5–12Y'],
                          ['LONG', '>12Y']
                        ] as const
                      ).map(([bk, lbl]) => (
                        <button
                          key={bk}
                          type="button"
                          className={`terminal-btn ${maturityBucket === bk ? 'cyan-active' : ''}`}
                          style={{ padding: '1px 5px', fontSize: 9 }}
                          onClick={() => setMaturityBucket(bk)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ maxHeight: 330, overflow: 'auto' }}>
                    <table className="data-table options-chain-table">
                      <thead>
                        <tr>
                          <th>Bond Issue</th>
                          <th>Rtg</th>
                          <th className="num">Yrs</th>
                          <th className="num">Price</th>
                          <th className="num">YTM %</th>
                          <th className="num">UST %</th>
                          <th className="num">OAS (bp)</th>
                          <th className="num" title="Spread relative to ICE BofA US Investment Grade Master at same tenor">
                            vs IG
                          </th>
                          <th className="num" title="Spread relative to same credit-rating peer index">
                            vs Rtg
                          </th>
                          <th className="num">Mod Dur</th>
                          <th className="num">DV01</th>
                          <th className="num">Size $M</th>
                          <th style={{ textAlign: 'center' }} title="Pin up to 4 individual bonds across ANY issuers for head-to-head comparison">
                            Pin ({pinnedBonds.length}/4)
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleBonds.length === 0 ? (
                          <tr>
                            <td colSpan={13} className="mono muted" style={{ textAlign: 'center', padding: 14 }}>
                              No bond issues match the current filter.
                            </td>
                          </tr>
                        ) : (
                          visibleBonds.map((b) => {
                            const isSel = selectedBond?.id === b.id
                            const isPrimaryBond = b.issuer === corpData.primary.symbol
                            const pinned = isBondPinned(b.id)
                            const pinDisabled = !pinned && pinnedBonds.length >= 4
                            return (
                              <tr
                                key={b.id}
                                onClick={() => setSelectedBondId(b.id)}
                                style={{
                                  cursor: 'pointer',
                                  background: isSel ? 'rgba(0, 210, 255, 0.13)' : undefined,
                                  boxShadow: isSel ? 'inset 3px 0 0 #00d2ff' : undefined
                                }}
                              >
                                <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                                  <span className={isPrimaryBond ? 'orange' : 'cyan'}>{b.label}</span>
                                  {b.cusip && (
                                    <span
                                      className="mono muted"
                                      style={{ fontSize: 8.5, marginLeft: 5, padding: '0 3px', border: '1px solid #1e293b' }}
                                      title={`CUSIP ${b.cusip}`}
                                    >
                                      {b.cusip}
                                    </span>
                                  )}
                                </td>
                                <td className="mono muted">{b.sp_rating}</td>
                                <td className="num muted">{b.years_to_maturity.toFixed(1)}y</td>
                                <td className="num">${b.price.toFixed(2)}</td>
                                <td className="num cyan" style={{ fontWeight: 800 }}>
                                  {b.ytm_pct.toFixed(2)}%
                                </td>
                                <td className="num muted">{b.ust_yield_pct.toFixed(2)}%</td>
                                <td className="num amber" style={{ fontWeight: 700 }}>
                                  +{b.spread_ust_bps.toFixed(0)}
                                </td>
                                <td className={`num ${b.vs_ig_bps <= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                                  {b.vs_ig_bps >= 0 ? '+' : ''}
                                  {b.vs_ig_bps.toFixed(0)}bp
                                </td>
                                <td className={`num ${b.vs_rating_bps <= 0 ? 'pos' : 'amber'}`}>
                                  {b.vs_rating_bps >= 0 ? '+' : ''}
                                  {b.vs_rating_bps.toFixed(0)}bp
                                </td>
                                <td className="num">{b.mod_duration.toFixed(2)}</td>
                                <td className="num muted">${b.dv01_per_10k.toFixed(2)}</td>
                                <td className="num muted">${b.principal_m.toLocaleString()}</td>
                                <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                                  <button
                                    type="button"
                                    className={`terminal-btn ${pinned ? 'cyan-active' : ''}`}
                                    style={{ padding: '0 5px', fontSize: 9 }}
                                    disabled={pinDisabled}
                                    title={
                                      pinned
                                        ? 'Remove from Head-to-Head Bond Comparator'
                                        : pinDisabled
                                          ? 'Maximum 4 bonds pinned — remove one to pin another'
                                          : 'Pin bond for cross-issuer Head-to-Head comparison'
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      togglePinBond(b)
                                    }}
                                  >
                                    {pinned ? '✓ Pinned' : '+ Pin'}
                                  </button>
                                </td>
                              </tr>
                            )
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Selected Bond Cash-Flow, Relative Spread Breakdown & Rate-Shock Stress Matrix */}
                <div className="section-card">
                  <div className="section-title">
                    <span>BOND INSPECTOR &amp; RATE-SHOCK STRESS</span>
                    {selectedBond && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <button
                          type="button"
                          className={`terminal-btn ${isBondPinned(selectedBond.id) ? 'cyan-active' : ''}`}
                          style={{ padding: '1px 6px', fontSize: 9 }}
                          disabled={!isBondPinned(selectedBond.id) && pinnedBonds.length >= 4}
                          onClick={() => togglePinBond(selectedBond)}
                        >
                          {isBondPinned(selectedBond.id) ? '✓ Pinned to H2H' : '+ Pin to Compare'}
                        </button>
                        <span className="badge badge-amber">{selectedBond.sp_rating}</span>
                      </div>
                    )}
                  </div>
                  {selectedBond ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ padding: '8px 10px', background: '#07090d', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
                        <div
                          className="mono orange"
                          style={{
                            fontWeight: 800,
                            fontSize: 11.5,
                            marginBottom: 4,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap'
                          }}
                        >
                          <span>
                            {selectedBond.label} · {selectedBond.seniority}
                          </span>
                          {selectedBond.cusip && (
                            <span className="badge badge-cyan" style={{ fontSize: 8.5 }}>
                              CUSIP {selectedBond.cusip}
                            </span>
                          )}
                        </div>
                        <div className="mono" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 10 }}>
                          <span>
                            Clean Px: <strong>${selectedBond.price.toFixed(2)}</strong>
                          </span>
                          <span>
                            YTM / CY: <strong className="cyan">{selectedBond.ytm_pct.toFixed(2)}%</strong> /{' '}
                            {selectedBond.current_yield_pct.toFixed(2)}%
                          </span>
                          <span>
                            Maturity: <strong>{selectedBond.maturity_date}</strong> ({selectedBond.years_to_maturity}y)
                          </span>
                          <span>
                            Issue Size: <strong>${selectedBond.principal_m.toLocaleString()}M</strong> (
                            {selectedBond.callable ? 'Callable' : 'Bullet'})
                          </span>
                          <span>
                            Mod Dur / Mac Dur: <strong>{selectedBond.mod_duration.toFixed(2)}y</strong> /{' '}
                            {selectedBond.macaulay_duration.toFixed(2)}y
                          </span>
                          <span>
                            DV01 / Conv: <strong>${selectedBond.dv01_per_10k.toFixed(2)}</strong> / {selectedBond.convexity}
                          </span>
                        </div>
                      </div>

                      {/* Relative Spread Comparison Pills */}
                      <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, fontSize: 9.5 }}>
                        {[
                          { lbl: 'vs UST', val: selectedBond.spread_ust_bps, forcePos: false },
                          { lbl: 'vs AAA', val: selectedBond.vs_aaa_bps, forcePos: true },
                          { lbl: 'vs IG', val: selectedBond.vs_ig_bps, forcePos: true },
                          { lbl: 'vs HY', val: selectedBond.vs_hy_bps, forcePos: true }
                        ].map((s) => (
                          <div
                            key={s.lbl}
                            style={{
                              padding: '4px 5px',
                              background: '#080b12',
                              border: '1px solid var(--border-subtle)',
                              textAlign: 'center'
                            }}
                          >
                            <div className="muted" style={{ fontSize: 8.5 }}>
                              {s.lbl}
                            </div>
                            <strong
                              className={
                                !s.forcePos ? 'cyan' : s.val <= 0 ? 'pos' : s.val <= 45 ? 'amber' : 'neg'
                              }
                            >
                              {s.val >= 0 ? '+' : ''}
                              {s.val.toFixed(0)}bp
                            </strong>
                          </div>
                        ))}
                      </div>

                      {/* Parallel Interest-Rate Shock Re-Pricing Table */}
                      <div>
                        <div className="kpi-label" style={{ marginBottom: 3 }}>
                          PARALLEL YIELD SHOCK STRESS MATRIX (EXACT SEMI-ANNUAL RE-PRICING)
                        </div>
                        <table className="data-table" style={{ fontSize: 10 }}>
                          <thead>
                            <tr>
                              <th>Yield Shock</th>
                              <th className="num">New YTM</th>
                              <th className="num">New Price</th>
                              <th className="num">Price Chg %</th>
                              <th className="num">1Y Tot Ret %</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedBond.rate_shocks.map((sk) => (
                              <tr
                                key={sk.shock_bps}
                                style={sk.shock_bps === 0 ? { background: 'rgba(0, 210, 255, 0.08)' } : undefined}
                              >
                                <td className="mono" style={{ fontWeight: 700 }}>
                                  {sk.shock_bps === 0 ? 'BASE (0bp)' : `${sk.shock_bps > 0 ? '+' : ''}${sk.shock_bps} bps`}
                                </td>
                                <td className="num">{sk.new_ytm_pct.toFixed(2)}%</td>
                                <td className="num cyan">${sk.new_price.toFixed(2)}</td>
                                <td className={`num ${sk.price_return_pct > 0 ? 'pos' : sk.price_return_pct < 0 ? 'neg' : 'muted'}`}>
                                  {sk.price_return_pct >= 0 ? '+' : ''}
                                  {sk.price_return_pct.toFixed(2)}%
                                </td>
                                <td
                                  className={`num ${sk.total_return_1y_pct >= 0 ? 'pos' : 'neg'}`}
                                  style={{ fontWeight: 700 }}
                                >
                                  {sk.total_return_1y_pct >= 0 ? '+' : ''}
                                  {sk.total_return_1y_pct.toFixed(2)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <div className="mono muted" style={{ padding: 14 }}>
                      Select any corporate bond on the curve or table to inspect spreads &amp; rate-shock sensitivity.
                    </div>
                  )}
                </div>
              </div>

              {/* Head-to-Head Pinned Bonds Comparator (persists across top-bar issuer searches!) */}
              {pinnedBonds.length > 0 && activePinBase && (
                <div className="section-card" style={{ borderColor: 'rgba(56, 189, 248, 0.42)', overflow: 'auto' }}>
                  <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span>
                      PINNED BONDS HEAD-TO-HEAD COMPARATOR ({pinnedBonds.length}/4 · PERSISTS ACROSS ISSUER SEARCHES)
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="mono muted" style={{ fontSize: 9.5 }}>
                        BASE: <strong className="orange">{activePinBase.label}</strong> ({activePinBase.ytm_pct.toFixed(2)}% YTM / +
                        {activePinBase.spread_ust_bps.toFixed(0)}bp OAS)
                      </span>
                      <button
                        type="button"
                        className="terminal-btn"
                        style={{ padding: '1px 6px', fontSize: 9.5 }}
                        onClick={clearPinnedBonds}
                      >
                        Clear Pins
                      </button>
                    </div>
                  </div>
                  <table className="data-table" style={{ fontSize: 10 }}>
                    <thead>
                      <tr>
                        <th>Pinned Bond Issue</th>
                        <th>Rating</th>
                        <th>CUSIP</th>
                        <th className="num">Mat / Yrs</th>
                        <th className="num">Clean Px</th>
                        <th className="num">YTM %</th>
                        <th className="num">OAS (bp)</th>
                        <th className="num">vs IG</th>
                        <th className="num" title={`Yield difference relative to ${activePinBase.label}`}>
                          Δ YTM vs Base
                        </th>
                        <th className="num" title={`OAS spread difference relative to ${activePinBase.label}`}>
                          Δ OAS vs Base
                        </th>
                        <th className="num">Mod Dur</th>
                        <th className="num">DV01</th>
                        <th className="num">Conv.</th>
                        <th className="num">−100bp / +100bp Px</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pinnedBonds.map((pb) => {
                        const isBase = pb.id === activePinBase.id
                        const dYtm = (pb.ytm_pct - activePinBase.ytm_pct) * 100
                        const dOas = pb.spread_ust_bps - activePinBase.spread_ust_bps
                        const shockDown = pb.rate_shocks.find((s) => s.shock_bps === -100)
                        const shockUp = pb.rate_shocks.find((s) => s.shock_bps === 100)
                        return (
                          <tr
                            key={pb.id}
                            style={{
                              background: isBase
                                ? 'rgba(255, 140, 0, 0.1)'
                                : selectedBond?.id === pb.id
                                  ? 'rgba(0, 210, 255, 0.1)'
                                  : undefined
                            }}
                          >
                            <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                              <span className={isBase ? 'orange' : 'cyan'}>{pb.label}</span>
                              {isBase && (
                                <span
                                  className="mono"
                                  style={{
                                    marginLeft: 5,
                                    fontSize: 8.5,
                                    padding: '0 4px',
                                    borderRadius: 2,
                                    background: 'rgba(255, 140, 0, 0.2)',
                                    color: '#ff8c00'
                                  }}
                                >
                                  BASE
                                </span>
                              )}
                              <div className="muted" style={{ fontSize: 8.5, fontWeight: 400 }}>
                                {pb.issuer_name} · {pb.seniority}
                              </div>
                            </td>
                            <td className="mono muted">
                              {pb.sp_rating} / {pb.moodys_rating}
                            </td>
                            <td className="mono muted" style={{ fontSize: 9.5 }}>
                              {pb.cusip || '—'}
                            </td>
                            <td className="num muted">
                              {pb.maturity_date.slice(0, 7)} ({pb.years_to_maturity.toFixed(1)}y)
                            </td>
                            <td className="num">${pb.price.toFixed(2)}</td>
                            <td className="num cyan" style={{ fontWeight: 800 }}>
                              {pb.ytm_pct.toFixed(2)}%
                            </td>
                            <td className="num amber" style={{ fontWeight: 700 }}>
                              +{pb.spread_ust_bps.toFixed(0)}
                            </td>
                            <td className={`num ${pb.vs_ig_bps <= 0 ? 'pos' : 'neg'}`}>
                              {pb.vs_ig_bps >= 0 ? '+' : ''}
                              {pb.vs_ig_bps.toFixed(0)}bp
                            </td>
                            <td
                              className={`num ${isBase ? 'muted' : dYtm > 0 ? 'amber' : dYtm < 0 ? 'pos' : 'muted'}`}
                              style={{ fontWeight: 700 }}
                            >
                              {isBase ? 'BASE' : `${dYtm >= 0 ? '+' : ''}${dYtm.toFixed(0)}bp`}
                            </td>
                            <td
                              className={`num ${isBase ? 'muted' : dOas > 0 ? 'amber' : dOas < 0 ? 'pos' : 'muted'}`}
                              style={{ fontWeight: 700 }}
                            >
                              {isBase ? 'BASE' : `${dOas >= 0 ? '+' : ''}${dOas.toFixed(0)}bp`}
                            </td>
                            <td className="num">{pb.mod_duration.toFixed(2)}y</td>
                            <td className="num muted">${pb.dv01_per_10k.toFixed(2)}</td>
                            <td className="num muted">{pb.convexity.toFixed(1)}</td>
                            <td className="num" style={{ whiteSpace: 'nowrap' }}>
                              <span className="pos">
                                {shockDown ? `${shockDown.price_return_pct >= 0 ? '+' : ''}${shockDown.price_return_pct.toFixed(1)}%` : '—'}
                              </span>
                              {' / '}
                              <span className="neg">
                                {shockUp ? `${shockUp.price_return_pct >= 0 ? '+' : ''}${shockUp.price_return_pct.toFixed(1)}%` : '—'}
                              </span>
                            </td>
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <div style={{ display: 'inline-flex', gap: 3 }}>
                                {!isBase && (
                                  <button
                                    type="button"
                                    className="terminal-btn"
                                    style={{ padding: '0 5px', fontSize: 8.5 }}
                                    title="Set as comparison base bond"
                                    onClick={() => setPinBaseBondId(pb.id)}
                                  >
                                    Base
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="terminal-btn"
                                  style={{ padding: '0 5px', fontSize: 8.5 }}
                                  title="Inspect full cash-flow & shock stress matrix"
                                  onClick={() => setSelectedBondId(pb.id)}
                                >
                                  Inspect
                                </button>
                                <button
                                  type="button"
                                  className="terminal-btn"
                                  style={{ padding: '0 5px', fontSize: 8.5 }}
                                  title="Unpin bond"
                                  onClick={() => togglePinBond(pb)}
                                >
                                  ✕
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ========================================================================
          SUB-TAB 2: MACRO 8-TIER CREDIT SPREADS & US TREASURY YIELD CURVE
         ======================================================================== */}
      {subTab === 'MACRO_RATES' && (
        <>
          {loading && !data && (
            <div className="mono muted" style={{ padding: 32, textAlign: 'center' }}>
              Syncing 8-Tier ICE BofA Credit Spread OAS Ladder &amp; US Treasury Par Yield Curve...
            </div>
          )}
          {!data && error && (
            <WorkspaceErrorBanner title="Credit Spreads & Yield Curve Load Error" message={error} onRetry={loadCredit} />
          )}
          {data && (() => {
            const s2s10s = lastVal('spread_2s10s')
            const s3m10y = lastVal('spread_3m10y')
            const real10 = lastVal('real_yield_10y')
            const be10 = lastVal('breakeven_10y')
            const hyOas = lastVal('hy_oas')
            const igOas = lastVal('ig_oas')
            const cccOas = lastVal('ccc_oas')
            const cccBb = lastVal('ccc_minus_bb')
            const hyIg = lastVal('hy_minus_ig')

            return (
              <>
                <div className="kpi-strip-bar" style={{ border: '1px solid var(--border-subtle)' }}>
                  <div className="kpi-cell">
                    <div className="kpi-label">US High Yield OAS</div>
                    <div className={`kpi-value ${(hyOas ?? 0) > 4.5 ? 'neg' : 'orange'}`}>
                      {hyOas !== null ? `${(hyOas * 100).toFixed(0)} bps` : '—'}
                    </div>
                    <div className="kpi-sub">ICE BofA Master II</div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">US Inv Grade OAS</div>
                    <div className="kpi-value cyan">{igOas !== null ? `${(igOas * 100).toFixed(0)} bps` : '—'}</div>
                    <div className="kpi-sub">HY − IG: {hyIg !== null ? `${(hyIg * 100).toFixed(0)} bp` : '—'}</div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">CCC Distressed OAS</div>
                    <div className={`kpi-value ${(cccOas ?? 0) > 10 ? 'neg' : 'amber'}`}>
                      {cccOas !== null ? `${(cccOas * 100).toFixed(0)} bps` : '—'}
                    </div>
                    <div className="kpi-sub">CCC − BB: {cccBb !== null ? `${(cccBb * 100).toFixed(0)} bp` : '—'}</div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">2s10s Curve</div>
                    <div className={`kpi-value ${(s2s10s ?? 0) < 0 ? 'neg' : 'pos'}`}>
                      {s2s10s !== null ? `${(s2s10s * 100).toFixed(0)} bps` : '—'}
                    </div>
                    <div className="kpi-sub">3m10y: {s3m10y !== null ? `${(s3m10y * 100).toFixed(0)} bp` : '—'}</div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">10Y TIPS Real Yield</div>
                    <div className="kpi-value cyan">{real10 !== null ? `${real10.toFixed(2)}%` : '—'}</div>
                    <div className="kpi-sub">10Y Breakeven: {be10 !== null ? `${be10.toFixed(2)}%` : '—'}</div>
                  </div>
                  <div className="kpi-cell">
                    <div className="kpi-label">HYG / IEF Ratio</div>
                    <div className="kpi-value">{data.credit_ratios?.hyg_to_ief?.toFixed(4) ?? '—'}</div>
                    <div className="kpi-sub">LQD/IEF: {data.credit_ratios?.lqd_to_ief?.toFixed(4) ?? '—'}</div>
                  </div>
                </div>

                {/* FULL 8-TIER CORPORATE CREDIT SPREADS OAS LADDER */}
                <div className="section-card">
                  <div className="section-title">
                    <span>CORPORATE CREDIT SPREADS — 8-TIER OPTION-ADJUSTED SPREAD (OAS) LADDER (BPS)</span>
                    <button className="terminal-btn active" onClick={() => onOpenCausalOverlay('SPY')}>
                      Overlay Credit OAS on S&amp;P 500 →
                    </button>
                  </div>

                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Credit Quality Tier</th>
                        <th>Bucket</th>
                        <th>FRED ID</th>
                        <th className="num">OAS (bps)</th>
                        <th className="num">1W Δ bp</th>
                        <th className="num">1M Δ bp</th>
                        <th className="num">1Y Δ bp</th>
                        <th className="num">2Y Z-Score</th>
                        <th className="num">3Y %ile</th>
                        <th>90D Spread Trend</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.credit_ladder || []).map((row) => (
                        <tr key={row.series_id}>
                          <td style={{ fontWeight: 700 }}>{row.tier}</td>
                          <td>
                            <span className="badge badge-amber">{row.bucket}</span>
                          </td>
                          <td className="mono muted">{row.series_id}</td>
                          <td className="num orange" style={{ fontWeight: 800 }}>
                            {row.oas_bps.toFixed(0)} bp
                          </td>
                          <td className={`num ${row.chg_1w_bps > 0 ? 'neg' : 'pos'}`}>
                            {row.chg_1w_bps > 0 ? '+' : ''}
                            {row.chg_1w_bps.toFixed(1)}
                          </td>
                          <td className={`num ${row.chg_1m_bps > 0 ? 'neg' : 'pos'}`}>
                            {row.chg_1m_bps > 0 ? '+' : ''}
                            {row.chg_1m_bps.toFixed(1)}
                          </td>
                          <td className={`num ${row.chg_1y_bps > 0 ? 'neg' : 'pos'}`}>
                            {row.chg_1y_bps > 0 ? '+' : ''}
                            {row.chg_1y_bps.toFixed(1)}
                          </td>
                          <td className="num">
                            <span
                              className={`badge ${row.zscore_2y > 1.2 ? 'badge-red' : row.zscore_2y < -0.8 ? 'badge-green' : 'badge-cyan'}`}
                            >
                              {row.zscore_2y > 0 ? `+${row.zscore_2y.toFixed(2)}σ` : `${row.zscore_2y.toFixed(2)}σ`}
                            </span>
                          </td>
                          <td className="num muted">{row.percentile_3y}%</td>
                          <td>
                            <SparklineSvg
                              values={row.sparkline}
                              title={`${row.tier} OAS (90D)`}
                              unit=" bp"
                              decimals={0}
                              color={row.chg_1m_bps > 0 ? '#ff3b5c' : '#00e676'}
                              width={105}
                              height={20}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* US Treasury Curve Comparison + Live Fixed Income / Credit ETFs */}
                <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 8 }}>
                  <div className="section-card">
                    <div className="section-title">
                      <span>US TREASURY PAR YIELD CURVE (1M – 30Y HISTORICAL COMPARISON)</span>
                      <span className="mono" style={{ fontSize: 10 }}>
                        <span className="orange">━ Now ({data.dates.current})</span> &nbsp;
                        <span className="cyan">━ 1M ({data.dates.ago_1m})</span> &nbsp;
                        <span className="muted">┅ 1Y ({data.dates.ago_1y})</span>
                      </span>
                    </div>
                    <YieldCurveComparisonSvg points={data.curve} />
                    <table className="data-table" style={{ marginTop: 6 }}>
                      <thead>
                        <tr>
                          <th>Tenor</th>
                          <th className="num">Current</th>
                          <th className="num">1W Ago</th>
                          <th className="num">1M Ago</th>
                          <th className="num">1Y Ago</th>
                          <th className="num">1M Δ bps</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.curve.map((c) => {
                          const d1m = c.current !== null && c.ago_1m !== null ? (c.current - c.ago_1m) * 100 : null
                          return (
                            <tr key={c.tenor}>
                              <td className="mono orange" style={{ fontWeight: 700 }}>
                                US {c.tenor}
                              </td>
                              <td className="num" style={{ fontWeight: 700 }}>
                                {c.current != null ? `${c.current.toFixed(2)}%` : '—'}
                              </td>
                              <td className="num muted">{c.ago_1w != null ? `${c.ago_1w.toFixed(2)}%` : '—'}</td>
                              <td className="num">{c.ago_1m != null ? `${c.ago_1m.toFixed(2)}%` : '—'}</td>
                              <td className="num muted">{c.ago_1y != null ? `${c.ago_1y.toFixed(2)}%` : '—'}</td>
                              <td className={`num ${(d1m ?? 0) >= 0 ? 'neg' : 'pos'}`}>
                                {d1m !== null ? `${d1m >= 0 ? '+' : ''}${d1m.toFixed(1)}` : '—'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="section-card">
                    <div className="section-title">
                      <span>LIVE FIXED INCOME, SOVEREIGN &amp; CREDIT ETFS</span>
                    </div>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>ETF</th>
                          <th>Mandate</th>
                          <th className="num">Last</th>
                          <th className="num">Chg %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.credit_etfs.map((q) => (
                          <tr key={q.symbol} style={{ cursor: 'pointer' }} onClick={() => onOpenSymbolChart(q.symbol)}>
                            <td className="mono cyan" style={{ fontWeight: 700 }}>
                              {q.symbol}
                            </td>
                            <td>{q.name}</td>
                            <td className="num">${q.price.toFixed(2)}</td>
                            <td className={`num ${q.change_pct >= 0 ? 'heat-pos' : 'heat-neg'}`}>
                              {q.change_pct >= 0 ? '+' : ''}
                              {q.change_pct.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="kpi-label">KEY CREDIT DISTRESS &amp; COMPRESSION GAUGES (3Y)</div>
                      {[
                        { label: 'HY − IG Credit Risk Premium', key: 'hy_minus_ig', color: '#ff8c00' },
                        { label: 'CCC − BB Distressed Tail Spread', key: 'ccc_minus_bb', color: '#ff3b5c' },
                        { label: '10Y TIPS Real Yield', key: 'real_yield_10y', color: '#00d2ff' }
                      ].map((item) => {
                        const pts = data.history[item.key] || []
                        const sliced = pts.slice(-180)
                        const cur = pts.length ? pts[pts.length - 1].value : null
                        return (
                          <div
                            key={item.key}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '4px 6px',
                              background: '#07080b',
                              border: '1px solid var(--border-subtle)'
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 600 }}>{item.label}</div>
                              <div className="mono muted" style={{ fontSize: 10 }}>
                                Current: {cur !== null ? `${cur.toFixed(2)}% (${(cur * 100).toFixed(0)} bp)` : '—'}
                              </div>
                            </div>
                            <SparklineSvg
                              values={sliced.map((p) => p.value)}
                              labels={sliced.map((p) => p.date)}
                              title={item.label}
                              unit="%"
                              decimals={2}
                              color={item.color}
                              width={120}
                              height={28}
                            />
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </>
            )
          })()}
        </>
      )}
    </div>
  )
}
