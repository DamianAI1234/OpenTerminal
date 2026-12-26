import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FloatingDataTooltip } from '../components/ChartTooltip'
import { OptionsPayoffSvg, ThetaDecaySvg, VixTermCurveSvg } from '../components/MiniSvgCharts'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import { OptionLegSpec, terminalApi } from '../lib/api'
import {
  bsGreeks,
  buildStrategyPresetLegsLocal,
  computeStrategyAnalysisLocal,
  computeThetaDecayLocal
} from '../lib/blackScholes'

interface NumericDraftInputProps {
  value: number
  onCommit: (next: number) => void
  min?: number
  max?: number
  step?: number | string
  integer?: boolean
  style?: React.CSSProperties
  className?: string
}

/** Smooth numeric input that never fights backspaces/empty drafts mid-keystroke and clamps cleanly on blur. */
const NumericDraftInput: React.FC<NumericDraftInputProps> = ({
  value,
  onCommit,
  min,
  max,
  step,
  integer = false,
  style,
  className = 'input-dark'
}) => {
  const [draft, setDraft] = useState<string>(() => (Number.isFinite(value) ? String(value) : ''))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) {
      setDraft(Number.isFinite(value) ? String(value) : '')
    }
  }, [value, focused])

  const clampNum = (n: number): number => {
    let out = integer ? Math.round(n) : n
    if (min !== undefined) out = Math.max(min, out)
    if (max !== undefined) out = Math.min(max, out)
    return out
  }

  return (
    <input
      className={className}
      type="number"
      min={min}
      max={max}
      step={step}
      style={style}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        if (raw.trim() === '' || raw === '-' || raw === '.' || raw === '-.') return
        const parsed = Number(raw)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        onCommit(integer ? Math.round(parsed) : parsed)
      }}
      onBlur={() => {
        setFocused(false)
        const parsed = Number(draft)
        if (draft.trim() === '' || !Number.isFinite(parsed)) {
          setDraft(Number.isFinite(value) ? String(value) : '')
          return
        }
        const clamped = clampNum(parsed)
        setDraft(String(clamped))
        if (clamped !== value) onCommit(clamped)
      }}
    />
  )
}

interface OptionsStrategyWorkspaceProps {
  symbol: string
  isActive?: boolean
  onChangeSymbol: (sym: string) => void
  onOpenCausalOverlay: (sym: string) => void
}

type ChainPayload = Awaited<ReturnType<typeof terminalApi.getOptionsChain>>
type ExpMetaItem = { expiration: string; dte: number; kind?: string }

const STRATEGY_PRESETS = [
  { id: 'BULL_CALL_SPREAD', label: 'Bull Call Spread' },
  { id: 'BEAR_PUT_SPREAD', label: 'Bear Put Spread' },
  { id: 'BULL_PUT_CREDIT_SPREAD', label: 'Bull Put Credit' },
  { id: 'BEAR_CALL_CREDIT_SPREAD', label: 'Bear Call Credit' },
  { id: 'IRON_CONDOR', label: 'Iron Condor' },
  { id: 'IRON_BUTTERFLY', label: 'Iron Butterfly' },
  { id: 'LONG_STRADDLE', label: 'Long Straddle' },
  { id: 'LONG_STRANGLE', label: 'Long Strangle' },
  { id: 'COVERED_CALL', label: 'Covered Call' },
  { id: 'PROTECTIVE_COLLAR', label: 'Collar' }
] as const

function formatExpHuman(iso: string): string {
  const parts = iso.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return iso
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0))
  return d.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
}

function formatExpShort(iso: string): string {
  const parts = iso.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return iso
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0))
  const curYear = new Date().getUTCFullYear()
  return d.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(parts[0] !== curYear ? { year: '2-digit' } : {})
  })
}

function classifyKind(dte: number, iso: string): '0DTE' | 'WK' | 'MO' | 'LEAP' {
  if (dte <= 1) return '0DTE'
  if (dte >= 180) return 'LEAP'
  const parts = iso.split('-').map(Number)
  if (parts.length === 3) {
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0))
    if (dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21 && dt.getUTCDay() === 5) return 'MO'
  }
  return 'WK'
}

export const OptionsStrategyWorkspace: React.FC<OptionsStrategyWorkspaceProps> = ({
  symbol,
  isActive = true,
  onOpenCausalOverlay
}) => {
  const [subTab, setSubTab] = useState<'CHAIN' | 'ARCHITECT' | 'THETA_LAB' | 'IV_SURFACE'>('CHAIN')
  const [chainSide, setChainSide] = useState<'CALL' | 'PUT' | 'STRADDLE'>('CALL')
  const [chainColPreset, setChainColPreset] = useState<'FULL' | 'COMPACT'>('FULL')
  const [strikeRangePct, setStrikeRangePct] = useState<number>(20) // 10, 20, 40, or 999 (ALL)
  const [strikeDesc, setStrikeDesc] = useState<boolean>(true) // Wealthsimple default: high strike at top -> ITM below
  const [showGexStrip, setShowGexStrip] = useState<boolean>(false)
  const [expMenuOpen, setExpMenuOpen] = useState<boolean>(false)
  const [expHorizonFilter, setExpHorizonFilter] = useState<'ALL' | 'SHORT' | 'MID' | 'LONG' | 'LEAPS'>('ALL')

  // Live Chain + Vol Regime State
  const [selectedExp, setSelectedExp] = useState('')
  const [chainData, setChainData] = useState<ChainPayload | null>(null)
  const [loadedReqSym, setLoadedReqSym] = useState('')
  const [volData, setVolData] = useState<Awaited<ReturnType<typeof terminalApi.getVolRegime>> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [toastMsg, setToastMsg] = useState('')
  const lastFetchedSymRef = useRef(symbol)

  // Strategy Architect State (100% 60FPS client-side Black-Scholes — zero lag, zero slider breaks!)
  const [activePreset, setActivePreset] = useState('IRON_CONDOR')
  const [legs, setLegs] = useState<OptionLegSpec[]>([])
  const [customLegsLocked, setCustomLegsLocked] = useState(false)
  const [ivShiftPct, setIvShiftPct] = useState(0)
  const [daysForward, setDaysForward] = useState(0)

  // Full-Lifetime Theta Decay Lab State (1 to 1,095 DTE LEAPS, 100% 60FPS client-side Black-Scholes!)
  const [thetaContract, setThetaContract] = useState({
    option_type: 'CALL' as 'CALL' | 'PUT',
    action: 'BUY' as 'BUY' | 'SELL',
    strike: 500,
    dte: 180,
    qty: 1,
    iv_pct: 22.0,
    entry_premium: 0,
    spot_shock_pct: 0,
    iv_shock_pct: 0,
    expiration_label: ''
  })
  const [inspectDay, setInspectDay] = useState(0)
  const [hoverGex, setHoverGex] = useState<{
    strike: number
    netGexM: number
    callOi: number
    putOi: number
    clientX: number
    clientY: number
  } | null>(null)
  const [hoverIvCell, setHoverIvCell] = useState<{
    expiration: string
    dte: number
    moneyness: string
    iv: number
    atmIv: number | null
    clientX: number
    clientY: number
  } | null>(null)
  const [hoverChainRow, setHoverChainRow] = useState<{
    optType: 'CALL' | 'PUT'
    strike: number
    bid: number | null
    ask: number | null
    mid: number | null
    spread: number | null
    spreadPct: number | null
    iv: number | null
    delta: number | null
    gamma: number | null
    theta: number | null
    vega: number | null
    rho: number | null
    lambda: number | null
    oi: number
    vol: number
    volOi: number | null
    clientX: number
    clientY: number
  } | null>(null)

  const chainScrollRef = useRef<HTMLDivElement | null>(null)
  const spotDividerRef = useRef<HTMLTableRowElement | null>(null)
  const expMenuRef = useRef<HTMLDivElement | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const showToast = (msg: string): void => {
    setToastMsg(msg)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2600)
  }

  // Close expiration dropdown on outside click
  useEffect(() => {
    if (!expMenuOpen) return
    const onDocClick = (e: MouseEvent): void => {
      if (expMenuRef.current && !expMenuRef.current.contains(e.target as Node)) {
        setExpMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [expMenuOpen])

  // Fetch VIX term structure independently so it NEVER blocks loading the Options Chain
  useEffect(() => {
    if (!isActive || volData) return
    let cancelled = false
    terminalApi
      .getVolRegime()
      .then((vRes) => {
        if (!cancelled && vRes) setVolData(vRes)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isActive, volData])

  // Fetch full CBOE + Yahoo LEAPS options chain whenever symbol or expiration changes
  useEffect(() => {
    if (!isActive) return
    const symChanged = lastFetchedSymRef.current !== symbol
    if (symChanged) {
      lastFetchedSymRef.current = symbol
      setCustomLegsLocked(false)
      setExpMenuOpen(false)
      if (selectedExp !== '') {
        setSelectedExp('')
        return
      }
    }
    let cancelled = false
    const force = retryKey > 0
    const expParam = symChanged ? undefined : selectedExp || undefined
    setLoading(true)
    setError('')
    terminalApi
      .getOptionsChain(symbol, expParam, force)
      .then((cRes) => {
        if (cancelled) return
        setChainData(cRes)
        setLoadedReqSym(symbol)
        setError('')
        if (force) setRetryKey(0)

        // Always keep Theta Lab contract synced to the newly loaded symbol & expiration's real DTE & live ATM strike!
        if (cRes.chain.length > 0) {
          const atmRow = cRes.chain.reduce((best, cur) =>
            Math.abs(Number(cur.strike) - cRes.spot) < Math.abs(Number(best.strike) - cRes.spot) ? cur : best
          )
          const liveDte = Math.max(1, cRes.dte)
          setThetaContract((prev) => {
            const isC = prev.option_type === 'CALL'
            // If user stayed on same symbol & has a strike still inside this expiration, preserve their chosen strike; else snap to ATM
            const matchedRow =
              !symChanged && expParam
                ? cRes.chain.find((r) => Number(r.strike) === prev.strike) || atmRow
                : atmRow
            const mid = Number(matchedRow[isC ? 'call_mid' : 'put_mid'] || matchedRow[isC ? 'call_last' : 'put_last'] || 0)
            const iv = Number(matchedRow[isC ? 'call_iv' : 'put_iv'] || cRes.summary.atm_iv_pct || 22)
            return {
              ...prev,
              strike: Number(matchedRow.strike),
              dte: liveDte,
              iv_pct: Number.isFinite(iv) && iv > 1 ? Number(iv.toFixed(1)) : 22.0,
              entry_premium: Number.isFinite(mid) ? mid : 0,
              expiration_label: cRes.expiration
            }
          })
          setInspectDay(Math.floor(liveDte * 0.5))
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : `Failed to load options chain for ${symbol}`)
          if (force) setRetryKey(0)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, symbol, selectedExp, retryKey])

  // INSTANT 0ms client-side Strategy Preset builder (zero HTTP calls!)
  const applyPresetInstant = (presetId: string, data: ChainPayload | null = chainData): void => {
    setCustomLegsLocked(false)
    setActivePreset(presetId)
    if (!data || !data.chain.length) return
    const nextLegs = buildStrategyPresetLegsLocal({
      presetId,
      spot: data.spot,
      chain: data.chain,
      dte: data.dte,
      expectedMoveDollars: data.expected_move_dollars,
      atmIvPct: data.summary?.atm_iv_pct
    })
    setLegs(nextLegs)
    setDaysForward(0)
    setIvShiftPct(0)
  }

  // Auto-sync preset legs instantaneously when chainData/symbol/expiration loads (unless user built custom legs)
  useEffect(() => {
    if (!chainData || loadedReqSym !== symbol || customLegsLocked) return
    const nextLegs = buildStrategyPresetLegsLocal({
      presetId: activePreset,
      spot: chainData.spot,
      chain: chainData.chain,
      dte: chainData.dte,
      expectedMoveDollars: chainData.expected_move_dollars,
      atmIvPct: chainData.summary?.atm_iv_pct
    })
    setLegs(nextLegs)
    setDaysForward(0)
    setIvShiftPct(0)
  }, [symbol, loadedReqSym, chainData, activePreset, customLegsLocked])

  // Center ATM spot divider smoothly when switching symbol/expiration/side
  const centerAtmRow = (): void => {
    window.requestAnimationFrame(() => {
      spotDividerRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  useEffect(() => {
    if (subTab === 'CHAIN' && chainData) {
      window.setTimeout(() => {
        spotDividerRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' })
      }, 40)
    }
  }, [chainData?.symbol, chainData?.expiration, chainSide, subTab])

  // Dynamic Strategy Architect DTE max (tracks legs' actual DTE accurately — never lags behind!)
  const maxStrategyDte = useMemo(() => {
    const optDtes = legs.filter((l) => l.option_type !== 'STOCK').map((l) => Math.max(1, Math.round(l.dte || 1)))
    if (optDtes.length > 0) return Math.max(...optDtes)
    return Math.max(1, chainData?.dte || 30)
  }, [legs, chainData?.dte])

  const safeDaysForward = Math.min(Math.max(0, daysForward), maxStrategyDte)

  // INSTANT 60FPS Strategy Payoff & Portfolio Greeks (zero HTTP flood, zero slider breaks!)
  const analysis = useMemo(() => {
    if (!chainData || legs.length === 0) return null
    return computeStrategyAnalysisLocal({
      symbol,
      spot: chainData.spot,
      legs,
      ivShiftPct,
      daysForward: safeDaysForward
    })
  }, [symbol, chainData?.spot, legs, ivShiftPct, safeDaysForward])

  // INSTANT 60FPS Full-Lifetime Theta Decay Schedule (1..1,095 DTE — zero HTTP flood, zero slider breaks!)
  const thetaData = useMemo(() => {
    if (!chainData) return null
    return computeThetaDecayLocal({
      symbol,
      spot: chainData.spot,
      strike: thetaContract.strike,
      option_type: thetaContract.option_type,
      action: thetaContract.action,
      qty: thetaContract.qty,
      dte: Math.max(1, Math.min(1095, Math.round(thetaContract.dte || 1))),
      iv: Math.max(0.02, (thetaContract.iv_pct || 22) / 100),
      entry_premium: thetaContract.entry_premium > 0 ? thetaContract.entry_premium : null,
      spot_shock_pct: thetaContract.spot_shock_pct,
      iv_shock_pct: thetaContract.iv_shock_pct
    })
  }, [symbol, chainData?.spot, thetaContract])

  const safeInspectDay = thetaData ? Math.min(Math.max(0, inspectDay), thetaData.dte_total) : 0
  const selectedDayRow =
    thetaData && thetaData.schedule.length
      ? thetaData.schedule[Math.min(safeInspectDay, thetaData.schedule.length - 1)]
      : null

  // Normalized Expiration List with DTE & Kind badges (0DTE / WK / MO / LEAP)
  const expOptions: ExpMetaItem[] = useMemo(() => {
    if (!chainData) return []
    if (chainData.available_expirations_meta?.length) {
      return chainData.available_expirations_meta.map((m) => ({
        expiration: m.expiration,
        dte: m.dte,
        kind: m.kind || classifyKind(m.dte, m.expiration)
      }))
    }
    const todayMs = Date.now()
    return (chainData.available_expirations || []).map((e) => {
      const dte = Math.max(0, Math.round((new Date(`${e}T12:00:00Z`).getTime() - todayMs) / 86_400_000))
      return { expiration: e, dte, kind: classifyKind(dte, e) }
    })
  }, [chainData])

  const filteredExps = useMemo(() => {
    return expOptions.filter((item) => {
      if (expHorizonFilter === 'SHORT') return item.dte <= 14
      if (expHorizonFilter === 'MID') return item.dte > 14 && item.dte <= 60
      if (expHorizonFilter === 'LONG') return item.dte > 60 && item.dte < 180
      if (expHorizonFilter === 'LEAPS') return item.dte >= 180
      return true
    })
  }, [expOptions, expHorizonFilter])

  const maxAvailableDte = useMemo(
    () => (expOptions.length ? Math.max(...expOptions.map((e) => e.dte)) : 0),
    [expOptions]
  )
  const leapCount = useMemo(() => expOptions.filter((e) => e.dte >= 180).length, [expOptions])

  // Filtered & sorted strikes for the Wealthsimple / Straddle chain table
  const displayChainRows = useMemo(() => {
    if (!chainData) return []
    const sp = chainData.spot
    let rows = chainData.chain.filter((r) => {
      const k = Number(r.strike)
      if (!Number.isFinite(k)) return false
      if (strikeRangePct >= 999) return true
      return Math.abs(k - sp) / Math.max(sp, 1) <= strikeRangePct / 100
    })
    if (rows.length === 0) rows = chainData.chain
    return [...rows].sort((a, b) => (strikeDesc ? Number(b.strike) - Number(a.strike) : Number(a.strike) - Number(b.strike)))
  }, [chainData, strikeRangePct, strikeDesc])

  // Determine exact index where the Spot Price divider row belongs
  const spotInsertIndex = useMemo(() => {
    if (!chainData || displayChainRows.length === 0) return -1
    const sp = chainData.spot
    if (strikeDesc) {
      const idx = displayChainRows.findIndex((r) => Number(r.strike) <= sp)
      return idx === -1 ? displayChainRows.length : idx
    }
    const idx = displayChainRows.findIndex((r) => Number(r.strike) >= sp)
    return idx === -1 ? displayChainRows.length : idx
  }, [chainData, displayChainRows, strikeDesc])

  const matchesChainLeg = (
    lg: OptionLegSpec,
    action: 'BUY' | 'SELL',
    optType: 'CALL' | 'PUT',
    strike: number,
    dte: number,
    expiration?: string
  ): boolean => {
    if (lg.action !== action || lg.option_type !== optType || Math.abs(lg.strike - strike) > 1e-4) return false
    if (lg.expiration && expiration) return lg.expiration === expiration
    return lg.dte === dte
  }

  const getStagedQty = (action: 'BUY' | 'SELL', optType: 'CALL' | 'PUT', strike: number): number => {
    if (!customLegsLocked || !chainData) return 0
    const legDte = Math.max(1, chainData.dte)
    return legs
      .filter((lg) => matchesChainLeg(lg, action, optType, strike, legDte, chainData.expiration))
      .reduce((acc, lg) => acc + Math.max(1, Math.round(lg.qty || 1)), 0)
  }

  const addLegFromChain = (
    action: 'BUY' | 'SELL',
    optType: 'CALL' | 'PUT',
    row: Record<string, number | null>,
    jumpToArchitect = false
  ): void => {
    if (!chainData) return
    const isC = optType === 'CALL'
    const fillPx =
      action === 'BUY'
        ? row[isC ? 'call_ask' : 'put_ask'] ?? row[isC ? 'call_mid' : 'put_mid'] ?? row[isC ? 'call_last' : 'put_last'] ?? 2.0
        : row[isC ? 'call_bid' : 'put_bid'] ?? row[isC ? 'call_mid' : 'put_mid'] ?? row[isC ? 'call_last' : 'put_last'] ?? 2.0
    const ivPct = row[isC ? 'call_iv' : 'put_iv'] ?? chainData.summary.atm_iv_pct ?? 22.0
    const legDte = Math.max(1, chainData.dte)
    const strikeNum = Number(row.strike)
    const newLeg: OptionLegSpec = {
      action,
      option_type: optType,
      strike: strikeNum,
      dte: legDte,
      qty: 1,
      premium: Math.max(0.01, Number(fillPx)),
      iv: Math.max(0.05, Number(ivPct) / 100),
      expiration: chainData.expiration
    }
    const startFresh = !customLegsLocked
    setCustomLegsLocked(true)
    setLegs((prev) => {
      if (startFresh) return [newLeg]
      const existingIdx = prev.findIndex((lg) =>
        matchesChainLeg(lg, action, optType, strikeNum, legDte, chainData.expiration)
      )
      if (existingIdx >= 0) {
        return prev.map((lg, i) => (i === existingIdx ? { ...lg, qty: Math.max(1, Math.round(lg.qty || 1)) + 1 } : lg))
      }
      return [...prev, newLeg]
    })
    showToast(
      `${startFresh ? 'Started Strategy:' : 'Staged'} ${action} $${strikeNum} ${optType} (${legDte}d) @ $${newLeg.premium.toFixed(2)}`
    )
    if (jumpToArchitect) setSubTab('ARCHITECT')
  }

  const adjustStagedLegQty = (idx: number, delta: number): void => {
    setCustomLegsLocked(true)
    setLegs((prev) =>
      prev
        .map((lg, i) => (i === idx ? { ...lg, qty: Math.round(lg.qty || 1) + delta } : lg))
        .filter((lg) => lg.qty >= 1)
    )
  }

  const flipStagedLegAction = (idx: number): void => {
    setCustomLegsLocked(true)
    setLegs((prev) =>
      prev.map((lg, i) => (i === idx ? { ...lg, action: lg.action === 'BUY' ? 'SELL' : 'BUY' } : lg))
    )
  }

  const removeStagedLeg = (idx: number): void => {
    setCustomLegsLocked(true)
    setLegs((prev) => prev.filter((_, i) => i !== idx))
  }

  const openContractInThetaLab = (optType: 'CALL' | 'PUT', row: Record<string, number | null>): void => {
    if (!chainData) return
    const isC = optType === 'CALL'
    const mid = row[isC ? 'call_mid' : 'put_mid'] ?? row[isC ? 'call_last' : 'put_last'] ?? 0
    const rawIv = Number(row[isC ? 'call_iv' : 'put_iv'])
    const fallbackIv = Number(chainData.summary.atm_iv_pct || 22)
    const ivPct = Number.isFinite(rawIv) && rawIv > 1 ? rawIv : Number.isFinite(fallbackIv) && fallbackIv > 1 ? fallbackIv : 22
    const liveDte = Math.max(1, chainData.dte)
    setThetaContract({
      option_type: optType,
      action: 'BUY',
      strike: Number(row.strike),
      dte: liveDte,
      qty: 1,
      iv_pct: Number(ivPct.toFixed(1)),
      entry_premium: Number(mid),
      spot_shock_pct: 0,
      iv_shock_pct: 0,
      expiration_label: chainData.expiration
    })
    setInspectDay(Math.floor(liveDte * 0.5))
    setSubTab('THETA_LAB')
  }

  const maxAbsGex =
    chainData && chainData.strike_profile.length
      ? Math.max(...chainData.strike_profile.map((p) => Math.abs(p.net_gex_m)), 0.01)
      : 1

  const spotUp = (chainData?.spot_change_pct ?? 0) >= 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: 8 }}>
      {/* Row 1: Sub-Tab Navigation + Feed Badge (Controlled by the Single Primary Top Search Bar) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          {(
            [
              ['CHAIN', `OPTIONS CHAIN (${symbol})`],
              ['ARCHITECT', `STRATEGY ARCHITECT${legs.length ? ` (${legs.length})` : ''}`],
              ['THETA_LAB', 'Θ THETA DECAY LAB (1D–1095D)'],
              ['IV_SURFACE', 'IV SURFACE & VIX TERM']
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={`terminal-btn ${subTab === id ? 'active' : ''}`} onClick={() => setSubTab(id)}>
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          {toastMsg && <span className="badge badge-green">{toastMsg}</span>}
          {chainData?.source && (
            <span className="badge badge-green">
              {chainData.source} · {expOptions.length} EXPS (MAX {maxAvailableDte}D)
            </span>
          )}
          <button
            className="terminal-btn"
            style={{ fontSize: 10 }}
            onClick={() => setRetryKey((k) => k + 1)}
            title="Force fresh chain download"
          >
            {loading ? 'SYNCING...' : '↻ REFRESH'}
          </button>
          <button className="terminal-btn" style={{ fontSize: 10 }} onClick={() => onOpenCausalOverlay(symbol)}>
            Overlay Vol →
          </button>
        </div>
      </div>

      {loading && (!chainData || loadedReqSym !== symbol) && (
        <div className="section-card mono muted" style={{ padding: 28, textAlign: 'center' }}>
          Loading Full Options Chain (0DTE → 3Y LEAPS) & Computing Greeks / GEX for {symbol}...
        </div>
      )}

      {!loading && error && (!chainData || loadedReqSym !== symbol) && (
        <WorkspaceErrorBanner
          title={`Options Chain Feed Error (${symbol})`}
          message={error}
          onRetry={() => setRetryKey((k) => k + 1)}
        />
      )}

      {chainData && loadedReqSym === symbol && (
        <>
          {/* Wealthsimple × Institutional Underlying Header Bar + Global Expiration Selector */}
          <div
            className="section-card mono"
            style={{
              padding: '9px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
                <span style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc' }}>{chainData.symbol}</span>
                <span style={{ fontSize: 16, fontWeight: 700, color: '#38bdf8' }}>${chainData.spot.toFixed(2)}</span>
                {chainData.spot_change !== undefined && chainData.spot_change_pct !== undefined && (
                  <span className={spotUp ? 'pos' : 'neg'} style={{ fontSize: 11.5, fontWeight: 700 }}>
                    {spotUp ? '+' : ''}
                    {chainData.spot_change.toFixed(2)} ({spotUp ? '+' : ''}
                    {chainData.spot_change_pct.toFixed(2)}%)
                  </span>
                )}
              </div>

              {chainData.day_open !== undefined && (
                <div className="muted" style={{ display: 'flex', gap: 8, fontSize: 10.5 }}>
                  <span>
                    O <strong style={{ color: '#cbd5e1' }}>${chainData.day_open.toFixed(2)}</strong>
                  </span>
                  <span>
                    H <strong style={{ color: '#cbd5e1' }}>${chainData.day_high?.toFixed(2)}</strong>
                  </span>
                  <span>
                    L <strong style={{ color: '#cbd5e1' }}>${chainData.day_low?.toFixed(2)}</strong>
                  </span>
                  <span>
                    C <strong style={{ color: '#cbd5e1' }}>${chainData.prev_close?.toFixed(2)}</strong>
                  </span>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 11, flexWrap: 'wrap', fontSize: 10.5 }}>
              <span>
                <span className="muted">DTE:</span>{' '}
                <strong className="cyan">{chainData.dte}d</strong>
              </span>
              <span>
                <span className="muted">ATM IV:</span>{' '}
                <strong className="orange">{chainData.summary.atm_iv_pct.toFixed(1)}%</strong>{' '}
                <span className="muted">(RV {chainData.summary.realized_vol_20d_pct.toFixed(1)}%)</span>
              </span>
              {(() => {
                const hasIvr =
                  chainData.summary.iv_rank_pct !== undefined &&
                  chainData.summary.iv_rank_pct !== null &&
                  chainData.summary.iv_percentile_pct !== undefined &&
                  chainData.summary.iv_percentile_pct !== null
                const ivr = hasIvr ? Number(chainData.summary.iv_rank_pct) : null
                const ivp = hasIvr ? Number(chainData.summary.iv_percentile_pct) : null
                const ivrColor = ivr === null ? '#94a3b8' : ivr < 30 ? '#2ee8a5' : ivr <= 70 ? '#fbbf24' : '#f87171'
                const ivpColor = ivp === null ? '#94a3b8' : ivp < 30 ? '#2ee8a5' : ivp <= 70 ? '#fbbf24' : '#f87171'
                const tip = hasIvr
                  ? `52W Vol Range: ${chainData.summary.iv_52w_low ?? '—'}% – ${chainData.summary.iv_52w_high ?? '—'}% · Basis: ${chainData.summary.iv_rank_source || '52W'} (${chainData.summary.iv_obs_count ?? 0} obs). Low (<30%) = cheap vol; High (>70%) = rich vol.`
                  : 'IV Rank / Percentile — click Refresh if syncing from a freshly upgraded engine.'
                return (
                  <span
                    title={tip}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '1px 7px',
                      borderRadius: 4,
                      background: 'rgba(15, 23, 42, 0.72)',
                      border: '1px solid rgba(148, 163, 184, 0.28)',
                      cursor: 'help'
                    }}
                  >
                    <span>
                      <span className="muted">IVR:</span>{' '}
                      <strong style={{ color: ivrColor }}>{ivr !== null ? `${ivr.toFixed(0)}%` : '—'}</strong>
                    </span>
                    <span>
                      <span className="muted">IVP:</span>{' '}
                      <strong style={{ color: ivpColor }}>{ivp !== null ? `${ivp.toFixed(0)}%` : '—'}</strong>
                    </span>
                    {chainData.summary.iv_rank_source && (
                      <span
                        style={{
                          fontSize: 8.5,
                          padding: '0 4px',
                          borderRadius: 3,
                          background: 'rgba(0, 210, 255, 0.1)',
                          border: '1px solid rgba(0, 210, 255, 0.3)',
                          color: '#38bdf8'
                        }}
                      >
                        {chainData.summary.iv_rank_source}
                      </span>
                    )}
                  </span>
                )
              })()}
              {chainData.expected_move_dollars !== undefined && (
                <span>
                  <span className="muted">Exp Move:</span>{' '}
                  <strong className="amber">
                    ±${chainData.expected_move_dollars.toFixed(2)} (±{chainData.expected_move_pct?.toFixed(1)}%)
                  </strong>
                </span>
              )}
              <span>
                <span className="muted">Walls:</span>{' '}
                <strong className="pos">C${chainData.summary.call_wall_strike}</strong> /{' '}
                <strong className="neg">P${chainData.summary.put_wall_strike}</strong>
              </span>
              <span>
                <span className="muted">Net GEX:</span>{' '}
                <strong className={chainData.summary.net_gex_total_m >= 0 ? 'pos' : 'neg'}>
                  {chainData.summary.net_gex_total_m >= 0 ? '+' : ''}${chainData.summary.net_gex_total_m.toFixed(1)}M
                </strong>
              </span>
            </div>
          </div>

          {/* Wealthsimple-Style Expiration Picker + Chain Controls Strip (Shared Across Chain / Architect / Theta Lab) */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              padding: '4px 6px',
              background: '#0a0c12',
              border: '1px solid var(--border-subtle)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {/* Call | Put | Straddle Segmented Pill (Wealthsimple Style) */}
              {subTab === 'CHAIN' && (
                <div
                  style={{
                    display: 'inline-flex',
                    background: '#050609',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 16,
                    padding: 2,
                    gap: 2
                  }}
                >
                  {(
                    [
                      ['CALL', 'Call'],
                      ['PUT', 'Put'],
                      ['STRADDLE', 'Straddle (C+P)']
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      className="mono"
                      style={{
                        border: 'none',
                        borderRadius: 14,
                        padding: '3px 11px',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: chainSide === id ? '#232836' : 'transparent',
                        color: chainSide === id ? '#ffffff' : '#94a3b8'
                      }}
                      onClick={() => setChainSide(id)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {/* Rich Wealthsimple-Style Custom Expiration Dropdown (Shows 0DTE -> 3Y LEAPS!) */}
              <div ref={expMenuRef} style={{ position: 'relative' }}>
                <button
                  type="button"
                  className="mono"
                  onClick={() => setExpMenuOpen((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 12px',
                    borderRadius: 16,
                    background: '#141822',
                    border: `1px solid ${expMenuOpen ? 'var(--orange)' : 'var(--border-strong)'}`,
                    color: '#fff',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  <span>
                    {formatExpShort(chainData.expiration)} ({chainData.dte}d)
                  </span>
                  <span className="muted" style={{ fontSize: 9 }}>
                    {expMenuOpen ? '▲' : '▼'}
                  </span>
                </button>

                {expMenuOpen && (
                  <div
                    className="mono"
                    style={{
                      position: 'absolute',
                      top: 32,
                      left: 0,
                      width: 300,
                      background: '#0d0f16',
                      border: '1px solid #2b354b',
                      borderRadius: 8,
                      boxShadow: '0 16px 40px rgba(0,0,0,0.88)',
                      zIndex: 60,
                      overflow: 'hidden'
                    }}
                  >
                    {/* Horizon Quick Filter Header inside Dropdown */}
                    <div
                      style={{
                        display: 'flex',
                        gap: 3,
                        padding: '6px 7px',
                        borderBottom: '1px solid #1b2232',
                        background: '#080a10',
                        flexWrap: 'wrap'
                      }}
                    >
                      {(
                        [
                          ['ALL', `ALL (${expOptions.length})`],
                          ['SHORT', '≤14D'],
                          ['MID', '15–60D'],
                          ['LONG', '61–179D'],
                          ['LEAPS', `LEAPS (${leapCount})`]
                        ] as const
                      ).map(([hid, hlbl]) => (
                        <button
                          key={hid}
                          type="button"
                          className={`terminal-btn ${expHorizonFilter === hid ? 'cyan-active' : ''}`}
                          style={{ padding: '1px 5px', fontSize: 9 }}
                          onClick={() => setExpHorizonFilter(hid)}
                        >
                          {hlbl}
                        </button>
                      ))}
                    </div>

                    {/* Scrollable Radio Expiration Rows (Wealthsimple Style) */}
                    <div style={{ maxHeight: 370, overflowY: 'auto' }}>
                      {filteredExps.length === 0 ? (
                        <div className="muted" style={{ padding: 14, textAlign: 'center', fontSize: 10 }}>
                          No expirations in this DTE bucket. Click ALL.
                        </div>
                      ) : (
                        filteredExps.map((item) => {
                          const isSel = item.expiration === chainData.expiration
                          const tagColor =
                            item.kind === 'LEAP'
                              ? '#c084fc'
                              : item.kind === 'MO'
                                ? '#00d2ff'
                                : item.kind === '0DTE'
                                  ? '#ff3b5c'
                                  : '#94a3b8'
                          return (
                            <button
                              key={item.expiration}
                              type="button"
                              onClick={() => {
                                setSelectedExp(item.expiration)
                                setExpMenuOpen(false)
                              }}
                              style={{
                                width: '100%',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '7px 11px',
                                background: isSel ? 'rgba(0, 210, 255, 0.1)' : 'transparent',
                                border: 'none',
                                borderBottom: '1px solid #141926',
                                color: isSel ? '#fff' : '#cbd5e1',
                                cursor: 'pointer',
                                fontSize: 11,
                                textAlign: 'left'
                              }}
                            >
                              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                                <span style={{ fontWeight: isSel ? 800 : 500 }}>
                                  {formatExpHuman(item.expiration)}{' '}
                                  <span className={isSel ? 'cyan' : 'muted'}>({item.dte}d)</span>
                                </span>
                                {item.kind && (
                                  <span
                                    style={{
                                      fontSize: 8.5,
                                      fontWeight: 800,
                                      padding: '0 4px',
                                      borderRadius: 3,
                                      color: tagColor,
                                      border: `1px solid ${tagColor}55`
                                    }}
                                  >
                                    {item.kind}
                                  </span>
                                )}
                              </span>
                              <span
                                style={{
                                  width: 13,
                                  height: 13,
                                  borderRadius: '50%',
                                  border: isSel ? '4px solid #fff' : '1.5px solid #475569',
                                  background: isSel ? '#0d0f16' : 'transparent',
                                  flexShrink: 0
                                }}
                              />
                            </button>
                          )
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 1-Click Jump to Nearest LEAP if available */}
              {leapCount > 0 && chainData.dte < 180 && (
                <button
                  type="button"
                  className="terminal-btn"
                  style={{ fontSize: 9.5, color: '#c084fc', borderColor: 'rgba(192, 132, 252, 0.4)' }}
                  onClick={() => {
                    const firstLeap = expOptions.find((e) => e.dte >= 180)
                    if (firstLeap) setSelectedExp(firstLeap.expiration)
                  }}
                >
                  ↗ Jump to LEAPS ({expOptions.find((e) => e.dte >= 180)?.dte}d–{maxAvailableDte}d)
                </button>
              )}

              {loading && (
                <span className="mono amber" style={{ fontSize: 10 }}>
                  Loading {selectedExp || symbol}...
                </span>
              )}
            </div>

            {/* Right Controls for Chain View: Strike Range, Sort, Center ATM, GEX Toggle */}
            {subTab === 'CHAIN' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <span
                  className="mono muted"
                  style={{ fontSize: 9.5 }}
                  title={`Filter listed strikes by distance above/below ${chainData.symbol}'s current price ($${chainData.spot.toFixed(2)})`}
                >
                  Strike Range Rel. Price:
                </span>
                {(
                  [
                    [10, '±10%'],
                    [20, '±20%'],
                    [40, '±40%'],
                    [999, `All (${chainData.chain.length})`]
                  ] as const
                ).map(([pct, lbl]) => {
                  const lo = Math.max(0, chainData.spot * (1 - pct / 100))
                  const hi = chainData.spot * (1 + pct / 100)
                  const tip =
                    pct >= 999
                      ? `Show all ${chainData.chain.length} listed strikes for ${chainData.expiration}`
                      : `Show strikes within ±${pct}% of $${chainData.spot.toFixed(2)} ($${lo.toFixed(0)} – $${hi.toFixed(0)})`
                  return (
                    <button
                      key={pct}
                      className={`terminal-btn ${strikeRangePct === pct ? 'cyan-active' : ''}`}
                      style={{ padding: '1px 5px', fontSize: 9.5 }}
                      title={tip}
                      onClick={() => setStrikeRangePct(pct)}
                    >
                      {lbl}
                    </button>
                  )
                })}
                <span
                  className="mono muted"
                  style={{ fontSize: 9.5, marginRight: 2 }}
                  title={`Showing ${displayChainRows.length} of ${chainData.chain.length} total listed strikes in ${chainData.expiration}`}
                >
                  ({displayChainRows.length} of {chainData.chain.length})
                </span>
                <button
                  className="terminal-btn"
                  style={{ padding: '1px 6px', fontSize: 9.5 }}
                  onClick={() => setStrikeDesc((v) => !v)}
                  title="Toggle Strike sort order (High→Low or Low→High)"
                >
                  Strike {strikeDesc ? '↓' : '↑'}
                </button>
                <button
                  className="terminal-btn"
                  style={{ padding: '1px 6px', fontSize: 9.5 }}
                  onClick={centerAtmRow}
                >
                  ◎ ATM
                </button>
                <button
                  className={`terminal-btn ${showGexStrip ? 'active' : ''}`}
                  style={{ padding: '1px 6px', fontSize: 9.5 }}
                  onClick={() => setShowGexStrip((v) => !v)}
                >
                  GEX Profile
                </button>
                {chainSide !== 'STRADDLE' && (
                  <button
                    type="button"
                    className={`terminal-btn ${chainColPreset === 'FULL' ? 'cyan-active' : ''}`}
                    style={{ padding: '1px 6px', fontSize: 9.5 }}
                    title="Toggle between Full Desk (all 5 Greeks: Δ, Γ, Θ, V, ρ + Spread + Leverage Λ) and Compact columns"
                    onClick={() => setChainColPreset((p) => (p === 'FULL' ? 'COMPACT' : 'FULL'))}
                  >
                    {chainColPreset === 'FULL' ? 'Cols: Full 5-Greek' : 'Cols: Compact'}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ========================================================================
              SUB-TAB 1: WEALTHSIMPLE × INSTITUTIONAL OPTIONS CHAIN
             ======================================================================== */}
          {subTab === 'CHAIN' && (
            <>
              {showGexStrip && (
                <div className="section-card">
                  <div className="section-title">
                    <span>
                      DEALER NET GAMMA EXPOSURE (GEX $M) BY STRIKE — ZERO-GAMMA FLIP ${chainData.zero_gamma_flip ?? chainData.spot}
                    </span>
                    <span className="muted">P/C OI Ratio: {chainData.summary.put_call_oi_ratio}</span>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(26px, 1fr))',
                      gap: 3,
                      alignItems: 'end',
                      height: 86,
                      padding: '6px 4px',
                      background: '#050507',
                      border: '1px solid var(--border-subtle)'
                    }}
                  >
                    {chainData.strike_profile
                      .filter((sp) => Math.abs(sp.strike - chainData.spot) / Math.max(chainData.spot, 1) <= 0.18)
                      .slice(0, 34)
                      .map((sp) => {
                        const pct = Math.min(100, (Math.abs(sp.net_gex_m) / maxAbsGex) * 100)
                        const isPos = sp.net_gex_m >= 0
                        const isHov = hoverGex?.strike === sp.strike
                        return (
                          <div
                            key={sp.strike}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: 2
                            }}
                          >
                            <div
                              onMouseMove={(e) =>
                                setHoverGex({
                                  strike: sp.strike,
                                  netGexM: sp.net_gex_m,
                                  callOi: sp.call_oi,
                                  putOi: sp.put_oi,
                                  clientX: e.clientX,
                                  clientY: e.clientY
                                })
                              }
                              onMouseLeave={() => setHoverGex(null)}
                              style={{
                                width: '100%',
                                height: `${Math.max(6, pct * 0.6)}px`,
                                background: isPos ? '#00e676' : '#ff3b5c',
                                outline: isHov ? '1.5px solid #fff' : undefined,
                                cursor: 'pointer'
                              }}
                            />
                            <span
                              className="mono"
                              style={{
                                fontSize: 8,
                                color: isHov ? '#ff8c00' : '#94a3b8',
                                fontWeight: isHov ? 800 : 400
                              }}
                            >
                              {sp.strike}
                            </span>
                          </div>
                        )
                      })}
                  </div>
                  {hoverGex && (
                    <FloatingDataTooltip
                      visible
                      clientX={hoverGex.clientX}
                      clientY={hoverGex.clientY}
                      title={`${symbol} Strike $${hoverGex.strike}`}
                      subtitle={`${((hoverGex.strike - chainData.spot) / Math.max(chainData.spot, 1) * 100) >= 0 ? '+' : ''}${(((hoverGex.strike - chainData.spot) / Math.max(chainData.spot, 1)) * 100).toFixed(1)}% vs Spot`}
                      maxWidth={235}
                      rows={[
                        {
                          label: 'Dealer Net GEX',
                          value: `${hoverGex.netGexM >= 0 ? '+' : ''}$${hoverGex.netGexM.toFixed(2)}M`,
                          color: hoverGex.netGexM >= 0 ? '#00e676' : '#ff3b5c'
                        },
                        {
                          label: 'Gamma Regime',
                          value: hoverGex.netGexM >= 0 ? 'Long Gamma (Pinning)' : 'Short Gamma (Trend/Vol)',
                          color: '#ffb000'
                        },
                        { label: 'Call Open Int', value: hoverGex.callOi.toLocaleString(), color: '#00e676' },
                        { label: 'Put Open Int', value: hoverGex.putOi.toLocaleString(), color: '#ff3b5c' }
                      ]}
                    />
                  )}
                </div>
              )}

              {/* WEALTHSIMPLE × FULL 5-GREEK SINGLE-SIDE VIEW (CALL OR PUT) */}
              {chainSide !== 'STRADDLE' ? (
                <div
                  ref={chainScrollRef}
                  className="section-card"
                  style={{
                    maxHeight: customLegsLocked && legs.length > 0 ? 'calc(100vh - 375px)' : 'calc(100vh - 295px)',
                    minHeight: 310,
                    overflow: 'auto',
                    padding: 0
                  }}
                >
                  <table className="data-table options-chain-table" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    <thead style={{ position: 'sticky', top: 0, zIndex: 5, background: '#0c0e14' }}>
                      <tr>
                        <th style={{ cursor: 'pointer', paddingLeft: 10 }} onClick={() => setStrikeDesc((v) => !v)}>
                          Strike {strikeDesc ? '↓' : '↑'}
                        </th>
                        <th className="num" title="Open Interest (contracts)">OI</th>
                        <th className="num" title="Today's Contract Volume">Vol</th>
                        <th className="num" title="Bid-Ask Spread ($ and % of Mid). Green ≤3%, Amber ≤10%, Red >10%">
                          Spread
                        </th>
                        <th className="num" title="Implied Volatility (%)">IV</th>
                        <th className="num" title="Delta (Δ): Option price move per $1 stock move">Δ</th>
                        {chainColPreset === 'FULL' && (
                          <th className="num" title="Gamma (Γ): Rate of Delta change per $1 stock move">Γ</th>
                        )}
                        <th className="num" title="Daily Theta (Θ): $/share/day decay. Multiply by 100 for 1 contract.">
                          Θ ($/sh)
                        </th>
                        {chainColPreset === 'FULL' && (
                          <th className="num" title="Vega (V): Option price move per +1% IV change">V</th>
                        )}
                        {chainColPreset === 'FULL' && (
                          <th className="num" title="Rho (ρ): Option price move per +1% interest rate change">ρ</th>
                        )}
                        <th className="num" title="Leverage / Elasticity (Λ = Δ × Spot / Mid): % option move per 1% stock move">
                          Λ (Lev)
                        </th>
                        <th className="num">Mid</th>
                        <th className="num" style={{ textAlign: 'center' }}>
                          Bid (Sell)
                        </th>
                        <th className="num" style={{ textAlign: 'center' }}>
                          Ask (Buy)
                        </th>
                        <th style={{ textAlign: 'center' }}>Θ Lab</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayChainRows.map((r, idx) => {
                        const k = Number(r.strike)
                        const isCall = chainSide === 'CALL'
                        const isItm = isCall ? k < chainData.spot : k > chainData.spot
                        const oi = Number(r[isCall ? 'call_oi' : 'put_oi'] ?? 0)
                        const vol = Number(r[isCall ? 'call_vol' : 'put_vol'] ?? 0)
                        const iv = r[isCall ? 'call_iv' : 'put_iv']
                        const delta = r[isCall ? 'call_delta' : 'put_delta']
                        const gamma = r[isCall ? 'call_gamma' : 'put_gamma']
                        const theta = r[isCall ? 'call_theta' : 'put_theta']
                        const vega = r[isCall ? 'call_vega' : 'put_vega']
                        const rawRho = r[isCall ? 'call_rho' : 'put_rho']
                        const rho =
                          rawRho !== null && rawRho !== undefined
                            ? Number(rawRho)
                            : iv !== null && iv !== undefined && Number(iv) > 0
                              ? Number(
                                  bsGreeks(
                                    chainData.spot,
                                    k,
                                    Math.max(chainData.dte, 1) / 365,
                                    0.043,
                                    Number(iv) / 100,
                                    isCall
                                  ).rho.toFixed(4)
                                )
                              : null
                        const bid = r[isCall ? 'call_bid' : 'put_bid']
                        const ask = r[isCall ? 'call_ask' : 'put_ask']
                        const mid = r[isCall ? 'call_mid' : 'put_mid'] ?? r[isCall ? 'call_last' : 'put_last']
                        const rawSpread = r[isCall ? 'call_spread' : 'put_spread']
                        const rawSpreadPct = r[isCall ? 'call_spread_pct' : 'put_spread_pct']
                        const spreadVal =
                          rawSpread !== null && rawSpread !== undefined
                            ? Number(rawSpread)
                            : bid !== null && ask !== null && Number(bid) > 0 && Number(ask) >= Number(bid)
                              ? Number((Number(ask) - Number(bid)).toFixed(2))
                              : null
                        const spreadPctVal =
                          rawSpreadPct !== null && rawSpreadPct !== undefined
                            ? Number(rawSpreadPct)
                            : spreadVal !== null && mid !== null && Number(mid) > 0
                              ? Number(((spreadVal / Number(mid)) * 100).toFixed(1))
                              : null
                        const rawLambda = r[isCall ? 'call_lambda' : 'put_lambda']
                        const lambdaVal =
                          rawLambda !== null && rawLambda !== undefined
                            ? Number(rawLambda)
                            : delta !== null && mid !== null && Number(mid) >= 0.02
                              ? Number(((Number(delta) * chainData.spot) / Number(mid)).toFixed(2))
                              : null
                        const rawVolOi = r[isCall ? 'call_vol_oi' : 'put_vol_oi']
                        const volOiVal =
                          rawVolOi !== null && rawVolOi !== undefined
                            ? Number(rawVolOi)
                            : oi > 0
                              ? Number((vol / oi).toFixed(2))
                              : null
                        const spreadColor =
                          spreadPctVal === null
                            ? '#64748b'
                            : spreadPctVal <= 3.0
                              ? '#2ee8a5'
                              : spreadPctVal <= 10.0
                                ? '#fbbf24'
                                : '#f87171'
                        const colCount = chainColPreset === 'FULL' ? 15 : 12

                        const dividerRow =
                          idx === spotInsertIndex ? (
                            <tr
                              key="spot-divider"
                              ref={spotDividerRef}
                              style={{ background: '#071713', borderTop: '1px solid rgba(46, 232, 165, 0.34)', borderBottom: '1px solid rgba(46, 232, 165, 0.34)' }}
                            >
                              <td colSpan={colCount} style={{ padding: '6px 10px' }}>
                                <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 6,
                                      padding: '2px 10px',
                                      borderRadius: 999,
                                      background: spotUp ? 'rgba(46, 232, 165, 0.14)' : 'rgba(248, 113, 113, 0.15)',
                                      border: `1px solid ${spotUp ? 'rgba(46, 232, 165, 0.45)' : 'rgba(248, 113, 113, 0.45)'}`,
                                      fontSize: 11,
                                      fontWeight: 700,
                                      color: spotUp ? '#2ee8a5' : '#f87171'
                                    }}
                                  >
                                    ${chainData.spot.toFixed(2)}
                                    {chainData.spot_change_pct !== undefined && (
                                      <span>
                                        ({spotUp ? '+' : ''}
                                        {chainData.spot_change_pct.toFixed(2)}%)
                                      </span>
                                    )}
                                  </span>

                                  <span className="muted" style={{ fontSize: 10 }}>
                                    {chainData.expiration} · {chainData.dte} DTE
                                    {chainData.expected_move_dollars !== undefined
                                      ? ` · Expected Move ±$${chainData.expected_move_dollars.toFixed(2)} (±${chainData.expected_move_pct?.toFixed(1)}%)`
                                      : ''}
                                  </span>

                                  <span className="muted" style={{ fontSize: 10, fontWeight: 700 }}>
                                    {isCall
                                      ? strikeDesc
                                        ? 'OTM ▲  /  ITM ▼'
                                        : 'ITM ▲  /  OTM ▼'
                                      : strikeDesc
                                        ? 'ITM ▲  /  OTM ▼'
                                        : 'OTM ▲  /  ITM ▼'}
                                  </span>
                                </div>
                              </td>
                            </tr>
                          ) : null

                        const sellQty = getStagedQty('SELL', chainSide, k)
                        const buyQty = getStagedQty('BUY', chainSide, k)
                        const isStagedRow = sellQty > 0 || buyQty > 0
                        return (
                          <React.Fragment key={k}>
                            {dividerRow}
                            <tr
                              style={{
                                background: isStagedRow
                                  ? 'rgba(0, 210, 255, 0.09)'
                                  : isItm
                                    ? 'rgba(20, 32, 46, 0.38)'
                                    : undefined,
                                boxShadow: isStagedRow ? 'inset 3px 0 0 #00d2ff' : undefined
                              }}
                              onMouseMove={(e) =>
                                setHoverChainRow({
                                  optType: chainSide,
                                  strike: k,
                                  bid: bid !== null && bid !== undefined ? Number(bid) : null,
                                  ask: ask !== null && ask !== undefined ? Number(ask) : null,
                                  mid: mid !== null && mid !== undefined ? Number(mid) : null,
                                  spread: spreadVal,
                                  spreadPct: spreadPctVal,
                                  iv: iv !== null && iv !== undefined ? Number(iv) : null,
                                  delta: delta !== null && delta !== undefined ? Number(delta) : null,
                                  gamma: gamma !== null && gamma !== undefined ? Number(gamma) : null,
                                  theta: theta !== null && theta !== undefined ? Number(theta) : null,
                                  vega: vega !== null && vega !== undefined ? Number(vega) : null,
                                  rho: rho !== null && rho !== undefined ? Number(rho) : null,
                                  lambda: lambdaVal,
                                  oi,
                                  vol,
                                  volOi: volOiVal,
                                  clientX: e.clientX,
                                  clientY: e.clientY
                                })
                              }
                              onMouseLeave={() => setHoverChainRow(null)}
                            >
                              <td className="mono" style={{ fontWeight: 800, color: '#fff', paddingLeft: 10 }}>
                                ${k % 1 === 0 ? k.toFixed(0) : k.toFixed(2)}
                                {isItm && (
                                  <span
                                    style={{
                                      marginLeft: 5,
                                      fontSize: 8,
                                      padding: '0 3px',
                                      borderRadius: 2,
                                      background: 'rgba(0, 210, 255, 0.12)',
                                      color: '#00d2ff'
                                    }}
                                  >
                                    ITM
                                  </span>
                                )}
                              </td>
                              <td className="num muted">{oi.toLocaleString()}</td>
                              <td className="num">
                                {vol.toLocaleString()}
                                {volOiVal !== null && volOiVal >= 1.0 && vol >= 50 && (
                                  <span style={{ color: '#ffb000', fontSize: 8.5, marginLeft: 3 }} title={`Unusual activity: Vol/OI = ${volOiVal.toFixed(1)}x`}>
                                    ★
                                  </span>
                                )}
                              </td>
                              <td className="num mono" style={{ color: spreadColor, fontSize: 10 }}>
                                {spreadVal !== null && spreadPctVal !== null
                                  ? chainColPreset === 'FULL'
                                    ? `$${spreadVal.toFixed(2)} (${spreadPctVal.toFixed(1)}%)`
                                    : `${spreadPctVal.toFixed(1)}%`
                                  : '—'}
                              </td>
                              <td className="num">{iv !== null && iv !== undefined ? `${Number(iv).toFixed(1)}%` : '—'}</td>
                              <td className={`num ${isCall ? 'pos' : 'neg'}`}>
                                {delta !== null && delta !== undefined ? Number(delta).toFixed(3) : '—'}
                              </td>
                              {chainColPreset === 'FULL' && (
                                <td className="num muted">
                                  {gamma !== null && gamma !== undefined ? Number(gamma).toFixed(4) : '—'}
                                </td>
                              )}
                              <td className="num muted">
                                {theta !== null && theta !== undefined ? Number(theta).toFixed(3) : '—'}
                              </td>
                              {chainColPreset === 'FULL' && (
                                <td className="num muted">
                                  {vega !== null && vega !== undefined ? Number(vega).toFixed(3) : '—'}
                                </td>
                              )}
                              {chainColPreset === 'FULL' && (
                                <td className="num muted">
                                  {rho !== null && rho !== undefined ? Number(rho).toFixed(3) : '—'}
                                </td>
                              )}
                              <td className="num mono" style={{ color: lambdaVal !== null ? (lambdaVal >= 0 ? '#38bdf8' : '#f472b6') : '#64748b', fontWeight: 700 }}>
                                {lambdaVal !== null ? `${lambdaVal >= 0 ? '+' : ''}${lambdaVal.toFixed(1)}x` : '—'}
                              </td>
                              <td className="num" style={{ fontWeight: 700, color: '#e2e8f0' }}>
                                {mid !== null && mid !== undefined ? `$${Number(mid).toFixed(2)}` : '—'}
                              </td>
                              <td style={{ textAlign: 'center', padding: '2px 3px' }}>
                                <button
                                  type="button"
                                  className="mono"
                                  title={`Sell $${k} ${chainSide} (${chainData.dte}d) @ Bid — click to stage (+1 ct) in Strategy Builder`}
                                  onClick={() => addLegFromChain('SELL', chainSide, r, false)}
                                  style={{
                                    minWidth: 56,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    background: sellQty > 0 ? '#f87171' : 'rgba(248, 113, 113, 0.16)',
                                    border: `1px solid ${sellQty > 0 ? '#fecaca' : 'rgba(248, 113, 113, 0.36)'}`,
                                    color: sellQty > 0 ? '#050609' : '#fda4af',
                                    fontSize: 10.5,
                                    fontWeight: sellQty > 0 ? 800 : 700,
                                    cursor: 'pointer'
                                  }}
                                >
                                  {sellQty > 0 ? `✓ ×${sellQty} ` : ''}
                                  {bid !== null && bid !== undefined ? `$${Number(bid).toFixed(2)}` : '—'}
                                </button>
                              </td>
                              <td style={{ textAlign: 'center', padding: '2px 3px' }}>
                                <button
                                  type="button"
                                  className="mono"
                                  title={`Buy $${k} ${chainSide} (${chainData.dte}d) @ Ask — click to stage (+1 ct) in Strategy Builder`}
                                  onClick={() => addLegFromChain('BUY', chainSide, r, false)}
                                  style={{
                                    minWidth: 56,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    background: buyQty > 0 ? '#2ee8a5' : 'rgba(46, 232, 165, 0.15)',
                                    border: `1px solid ${buyQty > 0 ? '#a7f3d0' : 'rgba(46, 232, 165, 0.38)'}`,
                                    color: buyQty > 0 ? '#050609' : '#5eead4',
                                    fontSize: 10.5,
                                    fontWeight: buyQty > 0 ? 800 : 700,
                                    cursor: 'pointer'
                                  }}
                                >
                                  {buyQty > 0 ? `✓ ×${buyQty} ` : ''}
                                  {ask !== null && ask !== undefined ? `$${Number(ask).toFixed(2)}` : '—'}
                                </button>
                              </td>
                              <td style={{ textAlign: 'center', padding: '3px 6px' }}>
                                <button
                                  type="button"
                                  className="terminal-btn active"
                                  style={{ padding: '2px 7px', fontSize: 10 }}
                                  title={`Inspect Full ${chainData.dte}-Day Theta Decay for $${k} ${chainSide}`}
                                  onClick={() => openContractInThetaLab(chainSide, r)}
                                >
                                  Θ
                                </button>
                              </td>
                            </tr>
                          </React.Fragment>
                        )
                      })}
                      {spotInsertIndex === displayChainRows.length && displayChainRows.length > 0 && (
                        <tr
                          key="spot-divider-end"
                          ref={spotDividerRef}
                          style={{ background: '#071713', borderTop: '1px solid rgba(46, 232, 165, 0.34)', borderBottom: '1px solid rgba(46, 232, 165, 0.34)' }}
                        >
                          <td colSpan={chainColPreset === 'FULL' ? 15 : 12} style={{ padding: '5px 10px' }}>
                            <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '2px 9px',
                                  borderRadius: 12,
                                  background: spotUp ? 'rgba(0, 230, 118, 0.14)' : 'rgba(255, 59, 92, 0.14)',
                                  border: `1px solid ${spotUp ? 'rgba(0, 230, 118, 0.45)' : 'rgba(255, 59, 92, 0.45)'}`,
                                  fontSize: 11,
                                  fontWeight: 800,
                                  color: spotUp ? '#00e676' : '#ff3b5c'
                                }}
                              >
                                ${chainData.spot.toFixed(2)}
                              </span>
                              <span className="muted" style={{ fontSize: 10 }}>
                                {chainData.expiration} · {chainData.dte} DTE
                              </span>
                              <span className="muted" style={{ fontSize: 10, fontWeight: 700 }}>
                                SPOT BELOW/ABOVE DISPLAYED RANGE
                              </span>
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* INSTITUTIONAL SIDE-BY-SIDE STRADDLE VIEW (CALLS | STRIKE | PUTS + GEX) */
                <div
                  ref={chainScrollRef}
                  className="section-card"
                  style={{
                    maxHeight: customLegsLocked && legs.length > 0 ? 'calc(100vh - 375px)' : 'calc(100vh - 295px)',
                    minHeight: 310,
                    overflow: 'auto',
                    padding: 0
                  }}
                >
                  <table className="data-table options-chain-table" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    <thead style={{ position: 'sticky', top: 0, zIndex: 5, background: '#0c0e14' }}>
                      <tr>
                        <th>Call Act</th>
                        <th className="num">C OI</th>
                        <th className="num">C Vol</th>
                        <th className="num">C Δ</th>
                        <th className="num">C Θ</th>
                        <th className="num">C IV%</th>
                        <th className="num">C Bid / Ask</th>
                        <th className="num" style={{ textAlign: 'center', color: '#ff8c00' }}>
                          STRIKE {strikeDesc ? '↓' : '↑'}
                        </th>
                        <th className="num">P Bid / Ask</th>
                        <th className="num">P IV%</th>
                        <th className="num">P Θ</th>
                        <th className="num">P Δ</th>
                        <th className="num">P OI</th>
                        <th className="num">GEX $M</th>
                        <th>Put Act</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayChainRows.map((r, idx) => {
                        const k = Number(r.strike)
                        const dividerRow =
                          idx === spotInsertIndex ? (
                            <tr
                              key="spot-divider-straddle"
                              ref={spotDividerRef}
                              style={{ background: '#071713', borderTop: '1px solid rgba(46, 232, 165, 0.34)', borderBottom: '1px solid rgba(46, 232, 165, 0.34)' }}
                            >
                              <td colSpan={15} className="mono" style={{ textAlign: 'center', padding: '4px 8px', fontSize: 10.5 }}>
                                <strong className={spotUp ? 'pos' : 'neg'}>
                                  SPOT ${chainData.spot.toFixed(2)} ({spotUp ? '+' : ''}
                                  {(chainData.spot_change_pct ?? 0).toFixed(2)}%)
                                </strong>{' '}
                                <span className="muted">
                                  · {chainData.expiration} ({chainData.dte} DTE) · Expected Move ±$
                                  {(chainData.expected_move_dollars ?? 0).toFixed(2)}
                                </span>
                              </td>
                            </tr>
                          ) : null

                        const openStraddleHover = (side: 'CALL' | 'PUT', e: React.MouseEvent) => {
                          const sideCall = side === 'CALL'
                          const sBid = r[sideCall ? 'call_bid' : 'put_bid']
                          const sAsk = r[sideCall ? 'call_ask' : 'put_ask']
                          const sMid = r[sideCall ? 'call_mid' : 'put_mid'] ?? r[sideCall ? 'call_last' : 'put_last']
                          const sIv = r[sideCall ? 'call_iv' : 'put_iv']
                          const sDelta = r[sideCall ? 'call_delta' : 'put_delta']
                          const sGamma = r[sideCall ? 'call_gamma' : 'put_gamma']
                          const sTheta = r[sideCall ? 'call_theta' : 'put_theta']
                          const sVega = r[sideCall ? 'call_vega' : 'put_vega']
                          const sRawRho = r[sideCall ? 'call_rho' : 'put_rho']
                          const sRho =
                            sRawRho !== null && sRawRho !== undefined
                              ? Number(sRawRho)
                              : sIv !== null && sIv !== undefined && Number(sIv) > 0
                                ? Number(
                                    bsGreeks(
                                      chainData.spot,
                                      k,
                                      Math.max(chainData.dte, 1) / 365,
                                      0.043,
                                      Number(sIv) / 100,
                                      sideCall
                                    ).rho.toFixed(4)
                                  )
                                : null
                          const sOi = Number(r[sideCall ? 'call_oi' : 'put_oi'] ?? 0)
                          const sVol = Number(r[sideCall ? 'call_vol' : 'put_vol'] ?? 0)
                          const sRawSpread = r[sideCall ? 'call_spread' : 'put_spread']
                          const sSpread =
                            sRawSpread !== null && sRawSpread !== undefined
                              ? Number(sRawSpread)
                              : sBid !== null && sAsk !== null && Number(sBid) > 0 && Number(sAsk) >= Number(sBid)
                                ? Number((Number(sAsk) - Number(sBid)).toFixed(2))
                                : null
                          const sRawSpreadPct = r[sideCall ? 'call_spread_pct' : 'put_spread_pct']
                          const sSpreadPct =
                            sRawSpreadPct !== null && sRawSpreadPct !== undefined
                              ? Number(sRawSpreadPct)
                              : sSpread !== null && sMid !== null && Number(sMid) > 0
                                ? Number(((sSpread / Number(sMid)) * 100).toFixed(1))
                                : null
                          const sRawLambda = r[sideCall ? 'call_lambda' : 'put_lambda']
                          const sLambda =
                            sRawLambda !== null && sRawLambda !== undefined
                              ? Number(sRawLambda)
                              : sDelta !== null && sMid !== null && Number(sMid) >= 0.02
                                ? Number(((Number(sDelta) * chainData.spot) / Number(sMid)).toFixed(2))
                                : null
                          const sRawVolOi = r[sideCall ? 'call_vol_oi' : 'put_vol_oi']
                          const sVolOi =
                            sRawVolOi !== null && sRawVolOi !== undefined
                              ? Number(sRawVolOi)
                              : sOi > 0
                                ? Number((sVol / sOi).toFixed(2))
                                : null
                          setHoverChainRow({
                            optType: side,
                            strike: k,
                            bid: sBid !== null && sBid !== undefined ? Number(sBid) : null,
                            ask: sAsk !== null && sAsk !== undefined ? Number(sAsk) : null,
                            mid: sMid !== null && sMid !== undefined ? Number(sMid) : null,
                            spread: sSpread,
                            spreadPct: sSpreadPct,
                            iv: sIv !== null && sIv !== undefined ? Number(sIv) : null,
                            delta: sDelta !== null && sDelta !== undefined ? Number(sDelta) : null,
                            gamma: sGamma !== null && sGamma !== undefined ? Number(sGamma) : null,
                            theta: sTheta !== null && sTheta !== undefined ? Number(sTheta) : null,
                            vega: sVega !== null && sVega !== undefined ? Number(sVega) : null,
                            rho: sRho,
                            lambda: sLambda,
                            oi: sOi,
                            vol: sVol,
                            volOi: sVolOi,
                            clientX: e.clientX,
                            clientY: e.clientY
                          })
                        }

                        const cBuyQty = getStagedQty('BUY', 'CALL', k)
                        const cSellQty = getStagedQty('SELL', 'CALL', k)
                        const pBuyQty = getStagedQty('BUY', 'PUT', k)
                        const pSellQty = getStagedQty('SELL', 'PUT', k)
                        const isStraddleStaged = cBuyQty + cSellQty + pBuyQty + pSellQty > 0

                        return (
                          <React.Fragment key={k}>
                            {dividerRow}
                            <tr
                              onMouseLeave={() => setHoverChainRow(null)}
                              style={
                                isStraddleStaged
                                  ? { background: 'rgba(0, 210, 255, 0.09)', boxShadow: 'inset 3px 0 0 #00d2ff' }
                                  : undefined
                              }
                            >
                              <td style={{ whiteSpace: 'nowrap' }} onMouseMove={(e) => openStraddleHover('CALL', e)}>
                                <button
                                  className="terminal-btn active"
                                  style={{ padding: '1px 4px', fontSize: 9 }}
                                  title={`Full ${chainData.dte}D Theta Decay for $${k} Call`}
                                  onClick={() => openContractInThetaLab('CALL', r)}
                                >
                                  Θ
                                </button>{' '}
                                <button
                                  className={`terminal-btn ${cBuyQty > 0 ? 'cyan-active' : ''}`}
                                  style={{
                                    padding: '1px 4px',
                                    fontSize: 9,
                                    ...(cBuyQty > 0 ? { background: '#00e676', color: '#050609', fontWeight: 800 } : {})
                                  }}
                                  onClick={() => addLegFromChain('BUY', 'CALL', r, false)}
                                >
                                  {cBuyQty > 0 ? `✓B${cBuyQty}` : '+B'}
                                </button>{' '}
                                <button
                                  className={`terminal-btn ${cSellQty > 0 ? 'active' : ''}`}
                                  style={{
                                    padding: '1px 4px',
                                    fontSize: 9,
                                    ...(cSellQty > 0 ? { background: '#ff3b5c', color: '#050609', fontWeight: 800 } : {})
                                  }}
                                  onClick={() => addLegFromChain('SELL', 'CALL', r, false)}
                                >
                                  {cSellQty > 0 ? `✓S${cSellQty}` : '+S'}
                                </button>
                              </td>
                              <td className="num muted" onMouseMove={(e) => openStraddleHover('CALL', e)}>{r.call_oi?.toLocaleString()}</td>
                              <td className="num muted" onMouseMove={(e) => openStraddleHover('CALL', e)}>{r.call_vol?.toLocaleString()}</td>
                              <td className="num pos" onMouseMove={(e) => openStraddleHover('CALL', e)}>{r.call_delta?.toFixed(2) ?? '—'}</td>
                              <td className="num muted" onMouseMove={(e) => openStraddleHover('CALL', e)}>{r.call_theta?.toFixed(2) ?? '—'}</td>
                              <td className="num" onMouseMove={(e) => openStraddleHover('CALL', e)}>{r.call_iv ? `${r.call_iv.toFixed(1)}%` : '—'}</td>
                              <td className="num" onMouseMove={(e) => openStraddleHover('CALL', e)}>
                                {r.call_bid?.toFixed(2) ?? '—'} / {r.call_ask?.toFixed(2) ?? '—'}
                              </td>
                              <td className="num orange" style={{ textAlign: 'center', fontWeight: 800 }}>
                                {k.toFixed(1)}
                              </td>
                              <td className="num" onMouseMove={(e) => openStraddleHover('PUT', e)}>
                                {r.put_bid?.toFixed(2) ?? '—'} / {r.put_ask?.toFixed(2) ?? '—'}
                              </td>
                              <td className="num" onMouseMove={(e) => openStraddleHover('PUT', e)}>{r.put_iv ? `${r.put_iv.toFixed(1)}%` : '—'}</td>
                              <td className="num muted" onMouseMove={(e) => openStraddleHover('PUT', e)}>{r.put_theta?.toFixed(2) ?? '—'}</td>
                              <td className="num neg" onMouseMove={(e) => openStraddleHover('PUT', e)}>{r.put_delta?.toFixed(2) ?? '—'}</td>
                              <td className="num muted" onMouseMove={(e) => openStraddleHover('PUT', e)}>{r.put_oi?.toLocaleString()}</td>
                              <td className={`num ${r.net_gex_m != null ? (r.net_gex_m >= 0 ? 'pos' : 'neg') : 'muted'}`} onMouseMove={(e) => openStraddleHover('PUT', e)}>
                                {r.net_gex_m != null ? `${r.net_gex_m >= 0 ? '+' : ''}${r.net_gex_m.toFixed(2)}` : '—'}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }} onMouseMove={(e) => openStraddleHover('PUT', e)}>
                                <button
                                  className="terminal-btn active"
                                  style={{ padding: '1px 4px', fontSize: 9 }}
                                  title={`Full ${chainData.dte}D Theta Decay for $${k} Put`}
                                  onClick={() => openContractInThetaLab('PUT', r)}
                                >
                                  Θ
                                </button>{' '}
                                <button
                                  className={`terminal-btn ${pBuyQty > 0 ? 'cyan-active' : ''}`}
                                  style={{
                                    padding: '1px 4px',
                                    fontSize: 9,
                                    ...(pBuyQty > 0 ? { background: '#00e676', color: '#050609', fontWeight: 800 } : {})
                                  }}
                                  onClick={() => addLegFromChain('BUY', 'PUT', r, false)}
                                >
                                  {pBuyQty > 0 ? `✓B${pBuyQty}` : '+B'}
                                </button>{' '}
                                <button
                                  className={`terminal-btn ${pSellQty > 0 ? 'active' : ''}`}
                                  style={{
                                    padding: '1px 4px',
                                    fontSize: 9,
                                    ...(pSellQty > 0 ? { background: '#ff3b5c', color: '#050609', fontWeight: 800 } : {})
                                  }}
                                  onClick={() => addLegFromChain('SELL', 'PUT', r, false)}
                                >
                                  {pSellQty > 0 ? `✓S${pSellQty}` : '+S'}
                                </button>
                              </td>
                            </tr>
                          </React.Fragment>
                        )
                      })}
                      {spotInsertIndex === displayChainRows.length && displayChainRows.length > 0 && (
                        <tr
                          key="spot-divider-straddle-end"
                          ref={spotDividerRef}
                          style={{ background: '#071713', borderTop: '1px solid rgba(46, 232, 165, 0.34)', borderBottom: '1px solid rgba(46, 232, 165, 0.34)' }}
                        >
                          <td colSpan={15} className="mono" style={{ textAlign: 'center', padding: '4px 8px', fontSize: 10.5 }}>
                            <strong className={spotUp ? 'pos' : 'neg'}>
                              SPOT ${chainData.spot.toFixed(2)} ({spotUp ? '+' : ''}
                              {(chainData.spot_change_pct ?? 0).toFixed(2)}%)
                            </strong>{' '}
                            <span className="muted">· {chainData.expiration} ({chainData.dte} DTE)</span>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* DOCKED LIVE CONTRACT STRATEGY BUILDER TRAY (Multi-Leg & Multi-Expiration Selection Directly on Chain!) */}
              {customLegsLocked && legs.length > 0 ? (
                <div
                  className="section-card mono"
                  style={{
                    padding: '7px 10px',
                    background: '#080c14',
                    border: '1px solid rgba(0, 210, 255, 0.45)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 10.5 }}>
                      <strong className="cyan" style={{ letterSpacing: '0.04em' }}>
                        | STRATEGY BUILDER ({legs.length} {legs.length === 1 ? 'LEG' : 'LEGS'})
                      </strong>
                      {analysis && (
                        <>
                          <span>
                            <span className="muted">{analysis.cost_label}:</span>{' '}
                            <strong className={analysis.net_debit_credit <= 0 ? 'pos' : 'orange'}>
                              ${Math.abs(analysis.net_debit_credit).toLocaleString()}
                            </strong>
                          </span>
                          <span>
                            <span className="muted">Max P/L:</span>{' '}
                            <strong className="pos">
                              {analysis.max_profit === null ? 'UNL' : `+$${analysis.max_profit.toLocaleString()}`}
                            </strong>
                            {' / '}
                            <strong className="neg">
                              {analysis.max_loss === null ? 'UNL' : `-$${Math.abs(analysis.max_loss).toLocaleString()}`}
                            </strong>
                          </span>
                          <span>
                            <span className="muted">PoP:</span>{' '}
                            <strong className={analysis.pop_pct >= 50 ? 'pos' : 'neg'}>{analysis.pop_pct}%</strong>
                          </span>
                          <span>
                            <span className="muted">Δ/Θ/V/ρ:</span>{' '}
                            <strong style={{ color: '#e2e8f0' }}>
                              {analysis.greeks.delta} / {analysis.greeks.theta_per_day >= 0 ? '+' : ''}
                              ${analysis.greeks.theta_per_day.toFixed(1)} / {analysis.greeks.vega_per_1pct >= 0 ? '+' : ''}
                              ${analysis.greeks.vega_per_1pct.toFixed(1)} / {analysis.greeks.rho_per_1pct >= 0 ? '+' : ''}
                              ${analysis.greeks.rho_per_1pct.toFixed(1)}
                            </strong>
                          </span>
                          <span>
                            <span className="muted">Λ:</span>{' '}
                            <strong className="cyan">
                              {analysis.effective_leverage >= 0 ? '+' : ''}
                              {analysis.effective_leverage.toFixed(1)}x
                            </strong>
                          </span>
                        </>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="terminal-btn"
                        style={{ fontSize: 10, color: '#ff3b5c' }}
                        onClick={() => {
                          setLegs([])
                          setCustomLegsLocked(false)
                          setDaysForward(0)
                        }}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="terminal-btn active"
                        style={{ fontSize: 10, fontWeight: 800 }}
                        onClick={() => setSubTab('ARCHITECT')}
                      >
                        Analyze Payoff &amp; Greeks →
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {legs.map((lg, idx) => {
                      const isBuy = lg.action === 'BUY'
                      return (
                        <div
                          key={`${lg.action}-${lg.option_type}-${lg.strike}-${lg.dte}-${idx}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '3px 7px',
                            borderRadius: 4,
                            background: isBuy ? 'rgba(0, 230, 118, 0.1)' : 'rgba(255, 59, 92, 0.1)',
                            border: `1px solid ${isBuy ? 'rgba(0, 230, 118, 0.4)' : 'rgba(255, 59, 92, 0.4)'}`,
                            fontSize: 10.5
                          }}
                        >
                          <button
                            type="button"
                            title="Click to flip BUY / SELL"
                            onClick={() => flipStagedLegAction(idx)}
                            style={{
                              background: isBuy ? '#00e676' : '#ff3b5c',
                              color: '#050609',
                              border: 'none',
                              borderRadius: 3,
                              padding: '0 4px',
                              fontSize: 9,
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            {lg.action}
                          </button>
                          <span style={{ fontWeight: 700, color: '#fff' }}>
                            ${lg.strike} {lg.option_type}
                          </span>
                          <span className="muted" style={{ fontSize: 9.5 }}>
                            {lg.expiration ? `${formatExpShort(lg.expiration)} (${lg.dte}d)` : `${lg.dte}d`} @ $
                            {lg.premium.toFixed(2)}
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 2 }}>
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '0 4px', fontSize: 9.5, lineHeight: '14px' }}
                              title="Decrease contracts"
                              onClick={() => adjustStagedLegQty(idx, -1)}
                            >
                              −
                            </button>
                            <strong className="cyan" style={{ minWidth: 18, textAlign: 'center', fontSize: 10 }}>
                              ×{lg.qty}
                            </strong>
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '0 4px', fontSize: 9.5, lineHeight: '14px' }}
                              title="Increase contracts"
                              onClick={() => adjustStagedLegQty(idx, 1)}
                            >
                              +
                            </button>
                          </span>
                          <button
                            type="button"
                            title="Remove leg"
                            onClick={() => removeStagedLeg(idx)}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#94a3b8',
                              cursor: 'pointer',
                              fontSize: 11,
                              padding: '0 2px',
                              marginLeft: 2
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div
                  className="mono muted"
                  style={{
                    padding: '5px 10px',
                    background: '#080a10',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6
                  }}
                >
                  <span>
                    <strong className="cyan">STRATEGY BUILDER:</strong> Click any <span className="neg">Bid (Sell)</span> or{' '}
                    <span className="pos">Ask (Buy)</span> contract above to stage a custom multi-leg strategy (switch
                    expirations freely for calendars/diagonals).
                  </span>
                  <button
                    type="button"
                    className="terminal-btn"
                    style={{ fontSize: 9.5, padding: '1px 7px' }}
                    onClick={() => setSubTab('ARCHITECT')}
                  >
                    Open Strategy Presets →
                  </button>
                </div>
              )}

              {/* Rich 5-Greek + Liquidity + Leverage Hover Inspector Tooltip */}
              {hoverChainRow && (() => {
                const intr =
                  hoverChainRow.optType === 'CALL'
                    ? Math.max(0, chainData.spot - hoverChainRow.strike)
                    : Math.max(0, hoverChainRow.strike - chainData.spot)
                const extr = hoverChainRow.mid !== null ? Math.max(0, hoverChainRow.mid - intr) : null
                return (
                  <FloatingDataTooltip
                    visible
                    clientX={hoverChainRow.clientX}
                    clientY={hoverChainRow.clientY}
                    title={`${chainData.symbol} $${hoverChainRow.strike} ${hoverChainRow.optType} (${chainData.dte} DTE)`}
                    subtitle={`${chainData.expiration} · Bid $${hoverChainRow.bid?.toFixed(2) ?? '—'} / Ask $${hoverChainRow.ask?.toFixed(2) ?? '—'}`}
                    maxWidth={290}
                    rows={[
                      {
                        label: 'Δ / Γ (per $1)',
                        value: `${hoverChainRow.delta?.toFixed(3) ?? '—'} / ${hoverChainRow.gamma?.toFixed(4) ?? '—'}`,
                        color: '#00d2ff'
                      },
                      {
                        label: 'Θ (Day · /sh · ×100)',
                        value:
                          hoverChainRow.theta !== null
                            ? `${hoverChainRow.theta.toFixed(3)}/sh (${hoverChainRow.theta >= 0 ? '+' : '-'}$${Math.abs(hoverChainRow.theta * 100).toFixed(2)}/ct)`
                            : '—',
                        color: '#ff8c00'
                      },
                      {
                        label: 'Vega (+1% IV) / Rho (+1% r)',
                        value: `${hoverChainRow.vega?.toFixed(3) ?? '—'} / ${hoverChainRow.rho !== null ? `${hoverChainRow.rho >= 0 ? '+' : ''}${hoverChainRow.rho.toFixed(3)}` : '—'}`,
                        color: '#cbd5e1'
                      },
                      {
                        label: 'Leverage / Elasticity (Λ)',
                        value:
                          hoverChainRow.lambda !== null
                            ? `${hoverChainRow.lambda >= 0 ? '+' : ''}${hoverChainRow.lambda.toFixed(2)}x`
                            : '—',
                        color: '#38bdf8'
                      },
                      {
                        label: 'Bid-Ask Spread',
                        value:
                          hoverChainRow.spread !== null && hoverChainRow.spreadPct !== null
                            ? `$${hoverChainRow.spread.toFixed(2)} (${hoverChainRow.spreadPct.toFixed(1)}%)`
                            : '—',
                        color:
                          hoverChainRow.spreadPct !== null
                            ? hoverChainRow.spreadPct <= 3
                              ? '#00e676'
                              : hoverChainRow.spreadPct <= 10
                                ? '#ffb000'
                                : '#ff3b5c'
                            : '#94a3b8'
                      },
                      {
                        label: 'Vol / OI (Ratio)',
                        value: `${hoverChainRow.vol.toLocaleString()} / ${hoverChainRow.oi.toLocaleString()}${
                          hoverChainRow.volOi !== null ? ` (${hoverChainRow.volOi.toFixed(2)}x)` : ''
                        }`,
                        color: hoverChainRow.volOi !== null && hoverChainRow.volOi >= 1 ? '#ffb000' : '#94a3b8'
                      },
                      {
                        label: 'Intrinsic / Extrinsic',
                        value: `$${intr.toFixed(2)} / ${extr !== null ? `$${extr.toFixed(2)}` : '—'}`,
                        color: '#eab308'
                      }
                    ]}
                    footer="Click Bid/Ask to build Strategy · Click Θ for Full Decay Curve"
                  />
                )
              })()}
            </>
          )}

          {/* ========================================================================
              SUB-TAB 2: 60FPS MULTI-LEG OPTIONS STRATEGY ARCHITECT (PER-LEG DTE!)
             ======================================================================== */}
          {subTab === 'ARCHITECT' && (
            <div className="section-card">
              <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span>1-CLICK MULTI-LEG STRATEGY ARCHITECT ({chainData.expiration} · {chainData.dte} DTE)</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  {legs.length > 0 && (
                    <button
                      className="terminal-btn"
                      style={{ color: '#ff3b5c' }}
                      onClick={() => {
                        setCustomLegsLocked(true)
                        setLegs([])
                        setDaysForward(0)
                      }}
                    >
                      Clear Legs
                    </button>
                  )}
                  <button
                    className="terminal-btn cyan-active"
                    onClick={() => {
                      setCustomLegsLocked(true)
                      setLegs((prev) => [
                        ...prev,
                        {
                          action: 'BUY',
                          option_type: 'CALL',
                          strike: Math.round(chainData.spot),
                          dte: Math.max(1, chainData.dte),
                          qty: 1,
                          premium: 4.5,
                          iv: Math.max(0.05, chainData.summary.atm_iv_pct / 100)
                        }
                      ])
                    }}
                  >
                    + Add Custom Leg
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 10 }}>
                {STRATEGY_PRESETS.map((pr) => (
                  <button
                    key={pr.id}
                    className={`terminal-btn ${!customLegsLocked && activePreset === pr.id ? 'active' : ''}`}
                    onClick={() => applyPresetInstant(pr.id)}
                  >
                    {pr.label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 10 }}>
                <div style={{ border: '1px solid var(--border-subtle)', padding: 8, background: '#050507' }}>
                  <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, marginBottom: 6 }}>
                    <span>
                      <span style={{ color: '#eaecef' }}>━ Expiration</span> &nbsp;
                      <span className="cyan">┅ T+{safeDaysForward} Theoretical</span> &nbsp;
                      <span style={{ color: '#c084fc' }}>··· Mid-Life</span>
                    </span>
                    <span className="orange">
                      IV Shock: {ivShiftPct >= 0 ? `+${ivShiftPct}` : ivShiftPct}% | +{safeDaysForward} / {maxStrategyDte}d Theta
                    </span>
                  </div>

                  {analysis ? (
                    <OptionsPayoffSvg
                      spot={chainData.spot}
                      breakevens={analysis.breakevens}
                      curve={analysis.payoff_curve}
                      daysForward={safeDaysForward}
                    />
                  ) : (
                    <div className="mono muted" style={{ height: 245, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      Add legs from the Options Chain or select a strategy preset above.
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 8 }}>
                    <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span>
                        IV Crush / Spike Shock:{' '}
                        <strong className={ivShiftPct >= 0 ? 'orange' : 'cyan'}>
                          {ivShiftPct >= 0 ? `+${ivShiftPct}` : ivShiftPct} vol pts
                        </strong>
                      </span>
                      <input
                        type="range"
                        min="-30"
                        max="40"
                        step="1"
                        value={ivShiftPct}
                        onChange={(e) => setIvShiftPct(Number(e.target.value))}
                      />
                    </label>
                    <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span>
                        Days Elapsed (Theta Decay):{' '}
                        <strong className="cyan">
                          +{safeDaysForward} / {maxStrategyDte} days ({Math.max(0, maxStrategyDte - safeDaysForward)} DTE left)
                        </strong>
                      </span>
                      <input
                        type="range"
                        min="0"
                        max={maxStrategyDte}
                        step="1"
                        value={safeDaysForward}
                        onChange={(e) => setDaysForward(Number(e.target.value))}
                      />
                    </label>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {analysis && (
                    <div className="kpi-grid">
                      <div className="kpi-card">
                        <div className="kpi-label">{analysis.cost_label}</div>
                        <div className={`kpi-value ${analysis.net_debit_credit <= 0 ? 'pos' : 'orange'}`}>
                          ${Math.abs(analysis.net_debit_credit).toLocaleString()}
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Prob of Profit (PoP)</div>
                        <div className={`kpi-value ${analysis.pop_pct >= 50 ? 'pos' : 'neg'}`}>{analysis.pop_pct}%</div>
                        <div className="kpi-sub">EV: ${analysis.expected_value.toFixed(0)}</div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Max Profit</div>
                        <div className="kpi-value pos">
                          {analysis.max_profit === null ? 'UNLIMITED' : `+$${analysis.max_profit.toLocaleString()}`}
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Max Risk / Loss</div>
                        <div className="kpi-value neg">
                          {analysis.max_loss === null ? 'UNLIMITED' : `-$${Math.abs(analysis.max_loss).toLocaleString()}`}
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Breakevens</div>
                        <div className="kpi-value amber" style={{ fontSize: 12 }}>
                          {analysis.breakevens.length ? analysis.breakevens.map((b) => `$${b}`).join(' / ') : '—'}
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Net Δ / Γ</div>
                        <div className="kpi-value cyan" style={{ fontSize: 12 }}>
                          Δ {analysis.greeks.delta} | Γ {analysis.greeks.gamma}
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Net Θ / Day (Pos ×100)</div>
                        <div className={`kpi-value ${analysis.greeks.theta_per_day >= 0 ? 'pos' : 'neg'}`}>
                          {analysis.greeks.theta_per_day >= 0 ? '+' : '-'}$
                          {Math.abs(analysis.greeks.theta_per_day).toFixed(2)}/d
                        </div>
                        <div className="kpi-sub">
                          {analysis.greeks.theta_per_day >= 0 ? '+' : '-'}$
                          {(Math.abs(analysis.greeks.theta_per_day) / 100).toFixed(4)}/sh (1-ct eq)
                        </div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Net Vega / 1% IV</div>
                        <div className="kpi-value">
                          {analysis.greeks.vega_per_1pct >= 0 ? '+' : '-'}$
                          {Math.abs(analysis.greeks.vega_per_1pct).toFixed(2)}
                        </div>
                        <div className="kpi-sub">Vol sensitivity</div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Net Rho (ρ / +1% r)</div>
                        <div className={`kpi-value ${analysis.greeks.rho_per_1pct >= 0 ? 'pos' : 'neg'}`}>
                          {analysis.greeks.rho_per_1pct >= 0 ? '+' : '-'}$
                          {Math.abs(analysis.greeks.rho_per_1pct).toFixed(2)}
                        </div>
                        <div className="kpi-sub">Rate sensitivity</div>
                      </div>
                      <div className="kpi-card">
                        <div className="kpi-label">Effective Leverage (Λ)</div>
                        <div className={`kpi-value ${analysis.effective_leverage >= 0 ? 'cyan' : 'orange'}`}>
                          {analysis.effective_leverage >= 0 ? '+' : ''}
                          {analysis.effective_leverage.toFixed(2)}x
                        </div>
                        <div className="kpi-sub">
                          $Δ: ${Math.round(analysis.greeks.delta * analysis.spot).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  )}

                  <div style={{ border: '1px solid var(--border-subtle)', padding: 6, background: '#07080b', overflow: 'auto' }}>
                    <div className="kpi-label" style={{ marginBottom: 4 }}>
                      STRATEGY LEGS TICKET (EDITABLE STRIKE, DTE, QTY, PREMIUM & IV)
                    </div>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Side</th>
                          <th>Type</th>
                          <th>Strike</th>
                          <th>DTE</th>
                          <th>Qty</th>
                          <th>Prem $</th>
                          <th>IV %</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {legs.map((lg, idx) => (
                          <tr key={idx}>
                            <td>
                              <select
                                className="select-dark"
                                value={lg.action}
                                onChange={(e) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, action: e.target.value as 'BUY' | 'SELL' } : x))
                                  )
                                }}
                              >
                                <option value="BUY">BUY</option>
                                <option value="SELL">SELL</option>
                              </select>
                            </td>
                            <td>
                              <select
                                className="select-dark"
                                value={lg.option_type}
                                onChange={(e) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, option_type: e.target.value as 'CALL' | 'PUT' | 'STOCK' } : x
                                    )
                                  )
                                }}
                              >
                                <option value="CALL">CALL</option>
                                <option value="PUT">PUT</option>
                                <option value="STOCK">STOCK</option>
                              </select>
                            </td>
                            <td>
                              <NumericDraftInput
                                step="0.5"
                                min={0.01}
                                style={{ width: 62 }}
                                value={lg.strike}
                                onCommit={(val) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.map((x, i) => (i === idx ? { ...x, strike: val } : x)))
                                }}
                              />
                            </td>
                            <td>
                              <NumericDraftInput
                                min={1}
                                max={1095}
                                integer
                                style={{ width: 52 }}
                                value={lg.dte}
                                onCommit={(nextDte) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.map((x, i) => (i === idx ? { ...x, dte: nextDte } : x)))
                                }}
                              />
                            </td>
                            <td>
                              <NumericDraftInput
                                min={1}
                                integer
                                style={{ width: 42 }}
                                value={lg.qty}
                                onCommit={(val) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: val } : x)))
                                }}
                              />
                            </td>
                            <td>
                              <NumericDraftInput
                                step="0.05"
                                min={0}
                                style={{ width: 56 }}
                                value={lg.premium}
                                onCommit={(val) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.map((x, i) => (i === idx ? { ...x, premium: val } : x)))
                                }}
                              />
                            </td>
                            <td>
                              <NumericDraftInput
                                step="1"
                                min={2}
                                max={400}
                                style={{ width: 48 }}
                                value={Number((lg.iv * 100).toFixed(1))}
                                onCommit={(val) => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.map((x, i) => (i === idx ? { ...x, iv: val / 100 } : x)))
                                }}
                              />
                            </td>
                            <td>
                              <button
                                className="terminal-btn"
                                style={{ color: '#ff3b5c', padding: '1px 5px' }}
                                onClick={() => {
                                  setCustomLegsLocked(true)
                                  setLegs((prev) => prev.filter((_, i) => i !== idx))
                                }}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================
              SUB-TAB 3: 60FPS FULL-LIFETIME THETA DECAY LAB (1D → 1,095D LEAPS)
             ======================================================================== */}
          {subTab === 'THETA_LAB' && (
            <div className="section-card">
              <div className="section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span>
                  FULL-LIFETIME OPTION THETA DECAY CALCULATOR — {symbol} ${thetaContract.strike}{' '}
                  {thetaContract.option_type} ({thetaContract.dte} DTE)
                </span>
                <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 10 }}>
                    Quick DTE:
                  </span>
                  {[7, 14, 30, 60, 90, 180, 365, 540, 730].map((d) => (
                    <button
                      key={d}
                      className={`terminal-btn ${thetaContract.dte === d ? 'active' : ''}`}
                      style={{ padding: '1px 6px', fontSize: 10 }}
                      onClick={() => {
                        setThetaContract((prev) => ({ ...prev, dte: d, entry_premium: 0 }))
                        setInspectDay((cur) => Math.min(cur, d))
                      }}
                    >
                      {d}D
                    </button>
                  ))}
                </div>
              </div>

              {/* Specific Option Contract Picker + Custom Parameters */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 6, marginBottom: 10 }}>
                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Position Side</span>
                  <select
                    className="select-dark"
                    value={thetaContract.action}
                    onChange={(e) => setThetaContract({ ...thetaContract, action: e.target.value as 'BUY' | 'SELL' })}
                  >
                    <option value="BUY">LONG (Buyer — Pays Θ)</option>
                    <option value="SELL">SHORT (Seller — Collects Θ)</option>
                  </select>
                </label>

                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Option Type</span>
                  <select
                    className="select-dark"
                    value={thetaContract.option_type}
                    onChange={(e) => {
                      const nextType = e.target.value as 'CALL' | 'PUT'
                      const matchRow = chainData.chain.find((r) => Number(r.strike) === thetaContract.strike)
                      const nextMid = matchRow
                        ? Number(matchRow[nextType === 'CALL' ? 'call_mid' : 'put_mid'] || 0)
                        : 0
                      const nextIv = matchRow
                        ? Number(matchRow[nextType === 'CALL' ? 'call_iv' : 'put_iv'] || thetaContract.iv_pct)
                        : thetaContract.iv_pct
                      setThetaContract({ ...thetaContract, option_type: nextType, entry_premium: nextMid, iv_pct: Number(nextIv.toFixed(1)) })
                    }}
                  >
                    <option value="CALL">CALL</option>
                    <option value="PUT">PUT</option>
                  </select>
                </label>

                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Pick Live Strike ({chainData.expiration})</span>
                  <select
                    className="select-dark"
                    value={thetaContract.strike}
                    onChange={(e) => {
                      const k = Number(e.target.value)
                      const matchRow = chainData.chain.find((r) => Number(r.strike) === k)
                      const isC = thetaContract.option_type === 'CALL'
                      setThetaContract({
                        ...thetaContract,
                        strike: k,
                        entry_premium: matchRow ? Number(matchRow[isC ? 'call_mid' : 'put_mid'] || 0) : 0,
                        iv_pct: matchRow
                          ? Number(Number(matchRow[isC ? 'call_iv' : 'put_iv'] || thetaContract.iv_pct).toFixed(1))
                          : thetaContract.iv_pct
                      })
                    }}
                  >
                    {chainData.chain.map((r) => (
                      <option key={Number(r.strike)} value={Number(r.strike)}>
                        ${Number(r.strike).toFixed(1)} (C ${r.call_mid ?? '—'} / P ${r.put_mid ?? '—'})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Total DTE (1–1,095)</span>
                  <NumericDraftInput
                    min={1}
                    max={1095}
                    integer
                    value={thetaContract.dte}
                    onCommit={(nextDte) => {
                      setThetaContract((prev) => ({ ...prev, dte: nextDte, entry_premium: 0 }))
                      setInspectDay((cur) => Math.min(cur, nextDte))
                    }}
                  />
                </label>

                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Implied Vol %</span>
                  <NumericDraftInput
                    min={2}
                    max={400}
                    step="0.5"
                    value={thetaContract.iv_pct}
                    onCommit={(val) => setThetaContract((prev) => ({ ...prev, iv_pct: val }))}
                  />
                </label>

                <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="muted" style={{ fontSize: 9.5 }}>Contracts (Qty)</span>
                  <NumericDraftInput
                    min={1}
                    integer
                    value={thetaContract.qty}
                    onCommit={(val) => setThetaContract((prev) => ({ ...prev, qty: val }))}
                  />
                </label>
              </div>

              {/* Summary KPI Cards + Phase Breakdown */}
              {thetaData && (
                <>
                  <div
                    className="mono muted"
                    style={{
                      fontSize: 9.5,
                      marginBottom: 7,
                      padding: '4px 7px',
                      background: '#080a10',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 6
                    }}
                  >
                    <span>
                      Model: Black-Scholes (r = 4.3%, 365 cal days, spot &amp; IV held constant · American intrinsic floor)
                    </span>
                    <span>
                      Units: Option Prices = <strong style={{ color: '#cbd5e1' }}>$/share</strong> · Position Decay ={' '}
                      <strong style={{ color: '#cbd5e1' }}>
                        ×{thetaData.qty * 100} ({thetaData.qty} ct)
                      </strong>
                    </span>
                  </div>

                  <div className="kpi-grid" style={{ marginBottom: 10 }}>
                    <div className="kpi-card">
                      <div className="kpi-label">Day 0 Value ($/sh · Pos)</div>
                      <div className="kpi-value cyan">${thetaData.summary.initial_model_price.toFixed(2)}/sh</div>
                      <div className="kpi-sub">
                        ${Math.round(thetaData.summary.initial_model_price * thetaData.qty * 100).toLocaleString()} pos · Intr $
                        {thetaData.summary.intrinsic_value.toFixed(2)} + Time $
                        {thetaData.summary.initial_extrinsic_value.toFixed(2)}
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Today&apos;s Θ (Day 0 · ×{thetaData.qty * 100})</div>
                      <div className={`kpi-value ${thetaData.summary.day0_theta_dollars >= 0 ? 'pos' : 'orange'}`}>
                        {thetaData.summary.day0_theta_dollars >= 0 ? '+' : '-'}$
                        {Math.abs(thetaData.summary.day0_theta_dollars).toFixed(2)}/d
                      </div>
                      <div className="kpi-sub">
                        {thetaData.summary.day0_theta_dollars >= 0 ? '+' : '-'}$
                        {Math.abs(thetaData.summary.day0_theta_per_share).toFixed(4)}/sh/d (live BS Θ)
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Full {thetaData.dte_total}D Decay (×{thetaData.qty * 100})</div>
                      <div className={`kpi-value ${thetaData.summary.total_theta_decay_dollars >= 0 ? 'pos' : 'neg'}`}>
                        {thetaData.summary.total_theta_decay_dollars >= 0 ? '+' : '-'}$
                        {Math.abs(thetaData.summary.total_theta_decay_dollars).toLocaleString()}
                      </div>
                      <div className="kpi-sub">
                        {thetaData.summary.total_theta_decay_per_share.toFixed(2)}/sh × {thetaData.qty * 100}
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Avg Daily Burn (×{thetaData.qty * 100})</div>
                      <div className={`kpi-value ${thetaData.summary.avg_daily_theta_dollars >= 0 ? 'pos' : 'orange'}`}>
                        {thetaData.summary.avg_daily_theta_dollars >= 0 ? '+' : '-'}$
                        {Math.abs(thetaData.summary.avg_daily_theta_dollars).toFixed(2)}/d
                      </div>
                      <div className="kpi-sub">
                        {thetaData.summary.avg_daily_theta_dollars >= 0 ? '+' : '-'}$
                        {(Math.abs(thetaData.summary.avg_daily_theta_dollars) / (thetaData.qty * 100)).toFixed(4)}/sh · all{' '}
                        {thetaData.dte_total}d
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">Peak Daily Burn (×{thetaData.qty * 100})</div>
                      <div className={`kpi-value ${thetaData.summary.peak_daily_theta_dollars >= 0 ? 'pos' : 'neg'}`}>
                        {thetaData.summary.peak_daily_theta_dollars >= 0 ? '+' : '-'}$
                        {Math.abs(thetaData.summary.peak_daily_theta_dollars).toFixed(2)}/d
                      </div>
                      <div className="kpi-sub">
                        Day {thetaData.summary.peak_theta_day} ({thetaData.summary.peak_theta_dte_left} DTE left)
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">50% Time-Value Half-Life</div>
                      <div className="kpi-value amber">
                        {thetaData.summary.half_life_day !== null ? `Day ${thetaData.summary.half_life_day}` : '—'}
                      </div>
                      <div className="kpi-sub">
                        {thetaData.summary.half_life_dte_left !== null
                          ? `${thetaData.summary.half_life_dte_left} DTE remaining`
                          : 'Zero extrinsic'}
                      </div>
                    </div>
                  </div>

                  {/* Interactive 60FPS Decay Chart + Zero-Lag Sliders */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1.65fr 1fr', gap: 10 }}>
                    <div>
                      <ThetaDecaySvg
                        schedule={thetaData.schedule}
                        halfLifeDay={thetaData.summary.half_life_day}
                        selectedDay={safeInspectDay}
                        isShort={thetaContract.action === 'SELL'}
                        qty={thetaData.qty}
                        onSelectDay={(d) => setInspectDay(d)}
                      />

                      <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr', gap: 10, marginTop: 8 }}>
                        <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span>
                            Inspect Specific Day:{' '}
                            <strong className="cyan">
                              Day {safeInspectDay} ({thetaData.dte_total - safeInspectDay} DTE left · {selectedDayRow?.date})
                            </strong>
                          </span>
                          <input
                            type="range"
                            min="0"
                            max={thetaData.dte_total}
                            step="1"
                            value={safeInspectDay}
                            onChange={(e) => setInspectDay(Number(e.target.value))}
                          />
                        </label>
                        <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span>
                            Spot Drift Scenario:{' '}
                            <strong className="orange">
                              {thetaContract.spot_shock_pct >= 0 ? `+${thetaContract.spot_shock_pct}` : thetaContract.spot_shock_pct}% (${thetaData.eval_spot})
                            </strong>
                          </span>
                          <input
                            type="range"
                            min="-40"
                            max="40"
                            step="1"
                            value={thetaContract.spot_shock_pct}
                            onChange={(e) => setThetaContract((prev) => ({ ...prev, spot_shock_pct: Number(e.target.value) }))}
                          />
                        </label>
                        <label className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span>
                            IV Shock Scenario:{' '}
                            <strong className="cyan">
                              {thetaContract.iv_shock_pct >= 0 ? `+${thetaContract.iv_shock_pct}` : thetaContract.iv_shock_pct} pts ({thetaData.eval_iv_pct}%)
                            </strong>
                          </span>
                          <input
                            type="range"
                            min="-25"
                            max="40"
                            step="1"
                            value={thetaContract.iv_shock_pct}
                            onChange={(e) => setThetaContract((prev) => ({ ...prev, iv_shock_pct: Number(e.target.value) }))}
                          />
                        </label>
                      </div>
                    </div>

                    {/* Right Column: Selected Day Snapshot + 3-Phase Decay Breakdown */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {selectedDayRow && (() => {
                        const posMult = thetaData.qty * 100
                        const posSign = thetaContract.action === 'BUY' ? 1 : -1
                        const snapDailyPos =
                          selectedDayRow.day === 0
                            ? posSign * posMult * selectedDayRow.daily_theta_bs
                            : selectedDayRow.daily_decay_dollars
                        const snapDailySh =
                          selectedDayRow.day === 0
                            ? posSign * selectedDayRow.daily_theta_bs
                            : posSign * selectedDayRow.daily_decay_per_share
                        return (
                          <div style={{ border: '1px solid var(--cyan)', padding: 8, background: '#070a10' }}>
                            <div className="mono cyan" style={{ fontWeight: 800, marginBottom: 4 }}>
                              DAY {selectedDayRow.day} SNAPSHOT ({selectedDayRow.date} · {selectedDayRow.dte_remaining} DTE LEFT)
                            </div>
                            <div className="mono" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 11 }}>
                              <span>Option Price: <strong>${selectedDayRow.option_price.toFixed(2)}/sh</strong></span>
                              <span>Time Val Left: <strong className="amber">{selectedDayRow.time_value_remaining_pct}%</strong></span>
                              <span>Extrinsic: <strong>${selectedDayRow.extrinsic.toFixed(2)}/sh</strong></span>
                              <span>
                                Daily Θ (×{posMult}):{' '}
                                <strong className={snapDailyPos >= 0 ? 'pos' : 'neg'}>
                                  {snapDailyPos >= 0 ? '+' : '-'}${Math.abs(snapDailyPos).toFixed(2)}/d
                                </strong>{' '}
                                <span className="muted" style={{ fontSize: 9.5 }}>
                                  ({snapDailySh >= 0 ? '+' : '-'}${Math.abs(snapDailySh).toFixed(3)}/sh)
                                </span>
                              </span>
                              <span>
                                Cum Decay (×{posMult}):{' '}
                                <strong className={selectedDayRow.cum_decay_dollars >= 0 ? 'pos' : 'neg'}>
                                  {selectedDayRow.cum_decay_dollars >= 0 ? '+' : '-'}$
                                  {Math.abs(selectedDayRow.cum_decay_dollars).toLocaleString()}
                                </strong>
                              </span>
                              <span>
                                Δ / Γ / V / ρ:{' '}
                                <strong>
                                  {selectedDayRow.delta.toFixed(2)} / {selectedDayRow.gamma.toFixed(4)} /{' '}
                                  {selectedDayRow.vega.toFixed(2)} / {selectedDayRow.rho >= 0 ? '+' : ''}
                                  {selectedDayRow.rho.toFixed(3)}
                                </strong>
                              </span>
                              <span>
                                Leverage / Elasticity (Λ):{' '}
                                <strong className="cyan">
                                  {selectedDayRow.leverage !== null
                                    ? `${selectedDayRow.leverage >= 0 ? '+' : ''}${selectedDayRow.leverage.toFixed(2)}x`
                                    : '—'}
                                </strong>
                              </span>
                            </div>
                          </div>
                        )
                      })()}

                      <div style={{ border: '1px solid var(--border-subtle)', padding: 6, background: '#07080b' }}>
                        <div className="kpi-label" style={{ marginBottom: 4 }}>
                          3-PHASE THETA ACCELERATION BREAKDOWN ({thetaData.dte_total} DAYS · POS ×{thetaData.qty * 100})
                        </div>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Phase</th>
                              <th>DTE Span</th>
                              <th className="num">Decay $</th>
                              <th className="num">Avg $/d</th>
                              <th className="num">% Share</th>
                            </tr>
                          </thead>
                          <tbody>
                            {thetaData.phases.map((ph) => (
                              <tr key={ph.phase}>
                                <td style={{ fontWeight: 700 }}>{ph.phase}</td>
                                <td className="mono muted">{ph.dte_range}</td>
                                <td className={`num ${ph.decay_dollars >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                                  {ph.decay_dollars >= 0 ? '+' : '-'}${Math.abs(ph.decay_dollars).toLocaleString()}
                                </td>
                                <td className="num muted">
                                  {ph.avg_per_day_dollars >= 0 ? '+' : '-'}${Math.abs(ph.avg_per_day_dollars).toFixed(1)}
                                </td>
                                <td className="num orange" style={{ fontWeight: 800 }}>
                                  {ph.pct_of_total_decay}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  {/* Full Scrollable Day-by-Day Theta Decay Schedule Table (Day 0 .. Day N) */}
                  <div style={{ marginTop: 10, maxHeight: 270, overflow: 'auto', border: '1px solid var(--border-subtle)' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Day</th>
                          <th>Date</th>
                          <th className="num">DTE Left</th>
                          <th className="num">Model Px</th>
                          <th className="num">Extrinsic</th>
                          <th className="num">Time Val %</th>
                          <th className="num">Daily Θ ($/sh)</th>
                          <th className="num">Daily Decay ($)</th>
                          <th className="num">Cum Decay ($)</th>
                          <th className="num">Delta</th>
                          <th className="num">Gamma</th>
                          <th className="num">Vega</th>
                          <th className="num">Rho (ρ)</th>
                          <th className="num">Lev (Λ)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {thetaData.schedule.map((row) => (
                          <tr
                            key={row.day}
                            style={{
                              cursor: 'pointer',
                              background: row.day === safeInspectDay ? 'rgba(0, 210, 255, 0.14)' : undefined
                            }}
                            onClick={() => setInspectDay(row.day)}
                          >
                            <td className="mono orange" style={{ fontWeight: 700 }}>
                              D{row.day}
                            </td>
                            <td className="mono muted">{row.date}</td>
                            <td className="num">{row.dte_remaining}d</td>
                            <td className="num cyan" style={{ fontWeight: 700 }}>
                              ${row.option_price.toFixed(2)}
                            </td>
                            <td className="num">${row.extrinsic.toFixed(2)}</td>
                            <td className="num amber">{row.time_value_remaining_pct.toFixed(1)}%</td>
                            <td className="num muted">{row.daily_theta_bs.toFixed(4)}</td>
                            <td className={`num ${row.daily_decay_dollars >= 0 ? 'pos' : 'neg'}`}>
                              {row.daily_decay_dollars >= 0 ? '+' : '-'}${Math.abs(row.daily_decay_dollars).toFixed(2)}
                            </td>
                            <td className={`num ${row.cum_decay_dollars >= 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 700 }}>
                              {row.cum_decay_dollars >= 0 ? '+' : '-'}${Math.abs(row.cum_decay_dollars).toLocaleString()}
                            </td>
                            <td className="num muted">{row.delta.toFixed(3)}</td>
                            <td className="num muted">{row.gamma.toFixed(5)}</td>
                            <td className="num muted">{row.vega.toFixed(3)}</td>
                            <td className="num muted">
                              {row.rho >= 0 ? '+' : ''}
                              {row.rho.toFixed(3)}
                            </td>
                            <td className="num cyan">
                              {row.leverage !== null ? `${row.leverage >= 0 ? '+' : ''}${row.leverage.toFixed(1)}x` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ========================================================================
              SUB-TAB 4: MULTI-EXPIRATION IV SURFACE HEATMAP + VIX TERM STRUCTURE
             ======================================================================== */}
          {subTab === 'IV_SURFACE' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 8 }}>
              <div className="section-card">
                <div className="section-title">
                  <span>{symbol} IMPLIED VOLATILITY SURFACE MATRIX (NEAR-TERM → LEAPS × MONEYNESS)</span>
                </div>
                {chainData.iv_surface && chainData.iv_surface.length > 0 ? (
                  <>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Expiration</th>
                        <th className="num">DTE</th>
                        {['90%', '94%', '97%', '100%', '103%', '106%', '110%'].map((m) => (
                          <th key={m} className="num">
                            {m}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {chainData.iv_surface.map((row) => (
                        <tr
                          key={String(row.expiration)}
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            setSelectedExp(String(row.expiration))
                            setSubTab('CHAIN')
                          }}
                          title="Click row to open this expiration in Options Chain"
                        >
                          <td className="mono orange" style={{ fontWeight: 700 }}>
                            {row.expiration}
                          </td>
                          <td className="num muted">{row.dte}d</td>
                          {['90%', '94%', '97%', '100%', '103%', '106%', '110%'].map((m) => {
                            const rawVal = row[m]
                            const val = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : null
                            const rawAtm = row['100%']
                            const atmVal = typeof rawAtm === 'number' && Number.isFinite(rawAtm) ? rawAtm : null
                            const bg =
                              val !== null
                                ? `rgba(255, 140, 0, ${Math.min(0.65, Math.max(0.08, (val - 12) / 55)).toFixed(2)})`
                                : undefined
                            const isHov = hoverIvCell?.expiration === String(row.expiration) && hoverIvCell?.moneyness === m
                            return (
                              <td
                                key={m}
                                className="num"
                                style={{
                                  background: bg,
                                  fontWeight: m === '100%' ? 800 : 600,
                                  outline: isHov ? '1.5px solid #00d2ff' : undefined,
                                  cursor: val !== null ? 'crosshair' : 'pointer'
                                }}
                                onMouseMove={(e) => {
                                  if (val !== null) {
                                    setHoverIvCell({
                                      expiration: String(row.expiration),
                                      dte: Number(row.dte),
                                      moneyness: m,
                                      iv: val,
                                      atmIv: atmVal,
                                      clientX: e.clientX,
                                      clientY: e.clientY
                                    })
                                  }
                                }}
                                onMouseLeave={() => setHoverIvCell(null)}
                              >
                                {val !== null ? `${val.toFixed(1)}%` : '—'}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {hoverIvCell && (
                    <FloatingDataTooltip
                      visible
                      clientX={hoverIvCell.clientX}
                      clientY={hoverIvCell.clientY}
                      title={`${symbol} ${hoverIvCell.expiration} (${hoverIvCell.dte}D)`}
                      subtitle={`${hoverIvCell.moneyness} Moneyness`}
                      maxWidth={235}
                      rows={[
                        { label: 'Implied Vol (IV)', value: `${hoverIvCell.iv.toFixed(2)}%`, color: '#ff8c00' },
                        {
                          label: 'Approx Strike',
                          value: `$${((chainData.spot * parseFloat(hoverIvCell.moneyness)) / 100).toFixed(1)}`,
                          color: '#00d2ff'
                        },
                        ...(hoverIvCell.atmIv !== null
                          ? [
                              {
                                label: 'Skew vs ATM (100%)',
                                value: `${hoverIvCell.iv - hoverIvCell.atmIv >= 0 ? '+' : ''}${(
                                  hoverIvCell.iv - hoverIvCell.atmIv
                                ).toFixed(2)} pts`,
                                color: hoverIvCell.iv >= hoverIvCell.atmIv ? '#ffb000' : '#00e676'
                              }
                            ]
                          : [])
                      ]}
                      footer="Click row to open expiration in Options Chain"
                    />
                  )}
                  </>
                ) : (
                  <div className="mono muted" style={{ padding: 14 }}>
                    Multi-expiration IV surface available on CBOE-listed equities & indices (SPY, SPX, QQQ, NVDA, AAPL).
                  </div>
                )}
              </div>

              {volData && (
                <div className="section-card">
                  <div className="section-title">
                    <span>CBOE VIX TERM STRUCTURE & SKEW</span>
                    <span className={`badge ${volData.regime === 'CONTANGO_NORMAL' ? 'badge-green' : 'badge-red'}`}>
                      {volData.regime}
                    </span>
                  </div>
                  <div className="kpi-grid" style={{ marginBottom: 10 }}>
                    <div className="kpi-card">
                      <div className="kpi-label">VIX / VIX3M</div>
                      <div className={`kpi-value ${(volData.ratio_vix_vix3m ?? 0) > 1 ? 'neg' : 'pos'}`}>
                        {volData.ratio_vix_vix3m != null ? `${volData.ratio_vix_vix3m.toFixed(3)}x` : '—'}
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">VIX9D / VIX</div>
                      <div className="kpi-value orange">
                        {volData.ratio_vix9d_vix != null ? `${volData.ratio_vix9d_vix.toFixed(3)}x` : '—'}
                      </div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">CBOE SKEW</div>
                      <div className="kpi-value cyan">{volData.skew != null ? volData.skew.toFixed(1) : '—'}</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">VVIX</div>
                      <div className="kpi-value">{volData.vvix != null ? volData.vvix.toFixed(1) : '—'}</div>
                    </div>
                  </div>
                  <VixTermCurveSvg termCurve={volData.term_curve} />
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Tenor</th>
                        <th>Symbol</th>
                        <th className="num">Implied Vol</th>
                      </tr>
                    </thead>
                    <tbody>
                      {volData.term_curve.map((t) => (
                        <tr key={t.symbol}>
                          <td className="mono orange">{t.tenor}</td>
                          <td className="mono cyan">{t.symbol}</td>
                          <td className="num" style={{ fontWeight: 700 }}>
                            {t.value?.toFixed(2) ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
