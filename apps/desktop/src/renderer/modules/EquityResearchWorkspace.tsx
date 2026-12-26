import React, { useEffect, useState } from 'react'
import { TradingViewAdvancedWidget } from '../components/TradingViewAdvancedWidget'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { terminalApi } from '../lib/api'

interface EquityResearchWorkspaceProps {
  symbol: string
  isActive?: boolean
  onChangeSymbol: (sym: string) => void
  onAskAiAnalyst: (sym: string, prompt: string) => void
  onOpenOptionsLab: (sym: string) => void
  onOpenFinancials: (sym: string) => void
  onOpenRatios?: (sym: string) => void
  onOpenValuationModels: (sym: string) => void
  onOpenWallStConsensus: (sym: string) => void
  onOpenCausalOverlay?: (sym: string) => void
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

export const EquityResearchWorkspace: React.FC<EquityResearchWorkspaceProps> = ({
  symbol,
  isActive = true,
  onAskAiAnalyst,
  onOpenOptionsLab,
  onOpenFinancials,
  onOpenRatios,
  onOpenValuationModels,
  onOpenWallStConsensus,
  onOpenCausalOverlay
}) => {
  const [research, setResearch] = useState<Awaited<ReturnType<typeof terminalApi.getFullEquityResearch>> | null>(null)
  const [loadedSym, setLoadedSym] = useState('')
  const [loadingResearch, setLoadingResearch] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [showDes, setShowDes] = useState(false)

  useEffect(() => {
    if (!isActive) return
    if (loadedSym === symbol && research && retryKey === 0) return
    let cancelled = false
    const isRetry = retryKey > 0
    setLoadingResearch(true)
    setError('')
    terminalApi
      .getFullEquityResearch(symbol)
      .then((res) => {
        if (!cancelled) {
          setResearch(res)
          setLoadedSym(symbol)
          setError('')
          if (isRetry) setRetryKey(0)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : `Failed to load quote strip for ${symbol}`)
          if (isRetry) setRetryKey(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingResearch(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, retryKey])

  const prof = research?.profile
  const targets = research?.consensus?.price_targets

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', height: '100%', minHeight: 0 }}>
      {/* Dedicated Charts Workstation Header & Cross-Desk Jumps */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span style={{ fontWeight: 700, fontSize: 12.5, color: '#f8fafc', letterSpacing: '0.02em' }}>
            <span className="muted" style={{ fontWeight: 500 }}>CHARTS //</span> {symbol}{' '}
            {prof?.name && loadedSym === symbol ? `— ${prof.name}` : ''}
          </span>
          {prof && loadedSym === symbol && (
            <button className="terminal-btn" style={{ fontSize: 10.5 }} onClick={() => setShowDes((v) => !v)}>
              {showDes ? 'Hide DES Profile ▲' : 'DES Profile ▼'}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="terminal-btn" onClick={() => onOpenFinancials(symbol)}>
            3-Statements (SEC) →
          </button>
          {onOpenRatios && (
            <button className="terminal-btn" onClick={() => onOpenRatios(symbol)}>
              Ratios vs Price →
            </button>
          )}
          <button className="terminal-btn" onClick={() => onOpenValuationModels(symbol)}>
            Valuation & M&A →
          </button>
          <button className="terminal-btn" onClick={() => onOpenWallStConsensus(symbol)}>
            Wall St. Consensus →
          </button>
          <button className="terminal-btn" onClick={() => onOpenOptionsLab(symbol)}>
            Options & GEX →
          </button>
          {onOpenCausalOverlay && (
            <button className="terminal-btn" onClick={() => onOpenCausalOverlay(symbol)}>
              Causal Overlay →
            </button>
          )}
          <button
            className="ai-glow-btn"
            onClick={() =>
              onAskAiAnalyst(
                symbol,
                `Write a concise technical + fundamental brief for ${symbol} comparing trend structure, valuation multiples, Wall Street targets, options GEX levels, and macro rate sensitivities.`
              )
            }
          >
            ✦ AI Brief
          </button>
        </div>
      </div>

      {/* Compact Live Quote & Valuation Strip */}
      {!loadingResearch && error && (
        <WorkspaceErrorBanner
          title={`Quote Strip Error (${symbol})`}
          message={error}
          onRetry={() => setRetryKey((k) => k + 1)}
        />
      )}

      {prof && loadedSym === symbol && (
        <div className="kpi-strip-bar" style={{ flexShrink: 0 }}>
          <div className="kpi-cell">
            <div className="kpi-label">{prof.symbol} Spot</div>
            <div className="kpi-value pos">${Number(prof.spot_price || 0).toFixed(2)}</div>
            <div className="kpi-sub">
              52W: ${prof.week52_low ?? '—'} – ${prof.week52_high ?? '—'}
            </div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Market Cap / EV</div>
            <div className="kpi-value">{fmtUsd(prof.market_cap)}</div>
            <div className="kpi-sub">EV: {fmtUsd(prof.enterprise_value)}</div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">P/E (TTM / Fwd)</div>
            <div className="kpi-value">
              {prof.trailing_pe ? `${Number(prof.trailing_pe).toFixed(1)}x` : '—'} /{' '}
              <span className="muted">{prof.forward_pe ? `${Number(prof.forward_pe).toFixed(1)}x` : '—'}</span>
            </div>
            <div className="kpi-sub">
              EV/EBITDA: {prof.ev_to_ebitda ? `${Number(prof.ev_to_ebitda).toFixed(1)}x` : '—'}
            </div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Margins (Gr / Op / Net)</div>
            <div className="kpi-value" style={{ fontSize: 14 }}>
              {prof.gross_margin != null ? `${(Number(prof.gross_margin) * 100).toFixed(0)}%` : '—'} /{' '}
              {prof.operating_margin != null ? `${(Number(prof.operating_margin) * 100).toFixed(0)}%` : '—'} /{' '}
              {prof.profit_margin != null ? `${(Number(prof.profit_margin) * 100).toFixed(0)}%` : '—'}
            </div>
            <div className="kpi-sub">ROE: {prof.roe != null ? `${(Number(prof.roe) * 100).toFixed(1)}%` : '—'}</div>
          </div>
          <div
            className="kpi-cell"
            style={{ cursor: 'pointer' }}
            title="Inspect full Wall St. Consensus in News & Consensus"
            onClick={() => onOpenWallStConsensus(symbol)}
          >
            <div className="kpi-label">Wall St Target ↗</div>
            <div className="kpi-value">{targets?.mean != null ? `$${targets.mean.toFixed(2)}` : '—'}</div>
            <div className={`kpi-sub ${(targets?.upside_mean_pct ?? 0) >= 0 ? 'pos' : 'neg'}`}>
              {targets?.recommendation_key} (
              {targets?.upside_mean_pct !== null && targets?.upside_mean_pct !== undefined
                ? `${targets.upside_mean_pct >= 0 ? '+' : ''}${targets.upside_mean_pct}%`
                : '—'}
              )
            </div>
          </div>
          <div className="kpi-cell">
            <div className="kpi-label">Beta / Short Float</div>
            <div className="kpi-value">{prof.beta != null ? Number(prof.beta).toFixed(2) : '—'}</div>
            <div className="kpi-sub">
              Short: {prof.short_pct_float != null ? `${(Number(prof.short_pct_float) * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
        </div>
      )}

      {/* Full-Viewport TradingView Advanced Chart + Local DuckDB Candlesticks */}
      <div style={{ flex: 1, minHeight: 500, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
        <TradingViewAdvancedWidget symbol={symbol} height="100%" />
      </div>

      {/* Collapsible DES Summary */}
      {showDes && prof && loadedSym === symbol && (
        <div className="section-card" style={{ flexShrink: 0 }}>
          <div className="section-title">
            <span>
              DES // {prof.name} ({prof.sector} · {prof.industry})
            </span>
          </div>
          <div className="muted" style={{ lineHeight: 1.55 }}>
            {String(prof.summary || 'No company description available.')}
          </div>
        </div>
      )}
    </div>
  )
}
