/**
 * Instant 60FPS Client-Side Black-Scholes Engine for Options Strategy Architect & Full-Lifetime Theta Decay Lab.
 * Eliminates HTTP slider floods & out-of-order race conditions so every drag bar (0 -> 1,095 DTE) runs in <0.5ms.
 */

import type { OptionLegSpec } from './api'

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI)

export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x)
}

/** Abramowitz & Stegun 7.1.26 standard normal CDF (max error < 7.5e-8). */
export function normCdf(x: number): number {
  if (x < -10) return 0
  if (x > 10) return 1
  const sign = x < 0 ? -1 : 1
  const absX = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * absX)
  const poly =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  const erf = 1 - poly * Math.exp(-absX * absX)
  return 0.5 * (1 + sign * erf)
}

function safeFinite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback
}

export function bsPrice(
  spot: number,
  strike: number,
  tteYears: number,
  r: number,
  sigma: number,
  isCall: boolean
): number {
  const s = Math.max(safeFinite(spot, 1), 1e-4)
  const k = Math.max(safeFinite(strike, s), 1e-4)
  const t = Math.max(safeFinite(tteYears, 0), 0)
  const rf = safeFinite(r, 0.043)
  if (t <= 1e-6) {
    return isCall ? Math.max(s - k, 0) : Math.max(k - s, 0)
  }
  const sig = Math.max(safeFinite(sigma, 0.2), 0.01)
  const sqrtT = Math.sqrt(t)
  const d1 = (Math.log(s / k) + (rf + 0.5 * sig * sig) * t) / (sig * sqrtT)
  const d2 = d1 - sig * sqrtT
  const discK = k * Math.exp(-rf * t)
  if (isCall) {
    return Math.max(0, s * normCdf(d1) - discK * normCdf(d2))
  }
  return Math.max(0, discK * normCdf(-d2) - s * normCdf(-d1))
}

export function bsGreeks(
  spot: number,
  strike: number,
  tteYears: number,
  r: number,
  sigma: number,
  isCall: boolean
): { delta: number; gamma: number; theta: number; vega: number; rho: number } {
  const s = Math.max(safeFinite(spot, 1), 1e-4)
  const k = Math.max(safeFinite(strike, s), 1e-4)
  const t = Math.max(safeFinite(tteYears, 0), 0)
  const rf = safeFinite(r, 0.043)
  if (t <= 1e-6) {
    return {
      delta: isCall ? (s > k ? 1 : 0) : s < k ? -1 : 0,
      gamma: 0,
      theta: 0,
      vega: 0,
      rho: 0
    }
  }
  const sig = Math.max(safeFinite(sigma, 0.2), 0.01)
  const sqrtT = Math.sqrt(t)
  const d1 = (Math.log(s / k) + (rf + 0.5 * sig * sig) * t) / (sig * sqrtT)
  const d2 = d1 - sig * sqrtT
  const pdf = normPdf(d1)
  const discK = k * Math.exp(-rf * t)

  const delta = isCall ? normCdf(d1) : normCdf(d1) - 1
  const gamma = pdf / (s * sig * sqrtT)
  const thetaAnn = isCall
    ? -(s * pdf * sig) / (2 * sqrtT) - rf * discK * normCdf(d2)
    : -(s * pdf * sig) / (2 * sqrtT) + rf * discK * normCdf(-d2)
  const theta = thetaAnn / 365
  const vega = (s * pdf * sqrtT) / 100
  const rho = isCall ? (discK * t * normCdf(d2)) / 100 : (-discK * t * normCdf(-d2)) / 100
  return { delta, gamma, theta, vega, rho }
}

export interface StrategyAnalysisResult {
  symbol: string
  spot: number
  net_debit_credit: number
  cost_label: string
  max_profit: number | null
  max_loss: number | null
  breakevens: number[]
  pop_pct: number
  expected_value: number
  effective_leverage: number
  greeks: { delta: number; gamma: number; theta_per_day: number; vega_per_1pct: number; rho_per_1pct: number }
  payoff_curve: Array<{ price: number; expiration: number; t0: number; midpoint: number }>
}

export function computeStrategyAnalysisLocal(params: {
  symbol: string
  spot: number
  legs: OptionLegSpec[]
  ivShiftPct: number
  daysForward: number
  riskFreeRate?: number
}): StrategyAnalysisResult | null {
  const { symbol, legs, ivShiftPct, daysForward } = params
  const r = params.riskFreeRate ?? 0.043
  if (!legs.length) return null

  const spot = Math.max(safeFinite(params.spot, 1), 1)
  const ivShift = safeFinite(ivShiftPct, 0)
  const dFwd = Math.max(0, safeFinite(daysForward, 0))
  const optLegs = legs.filter((l) => l.option_type !== 'STOCK')
  const strikes = optLegs.map((l) => l.strike).filter((k) => Number.isFinite(k) && k > 0)
  const minK = strikes.length ? Math.min(...strikes) : spot
  const maxK = strikes.length ? Math.max(...strikes) : spot

  const minDte = optLegs.length ? Math.min(...optLegs.map((l) => Math.max(0, safeFinite(l.dte, 30)))) : 30
  const avgIv = optLegs.length
    ? optLegs.reduce((acc, l) => acc + Math.max(0.02, safeFinite(l.iv, 0.22)), 0) / optLegs.length
    : 0.2
  const tYr = Math.max(minDte, 1) / 365
  // Scale grid range with volatility * sqrt(T) so LEAPS (365-1095D) keep full distribution & breakevens inside grid
  const volSpan = Math.max(0.22, Math.min(0.85, 2.0 * avgIv * Math.sqrt(tYr)))
  const lowPx = Math.max(0.5, Math.min(spot * (1 - Math.min(volSpan, 0.85)), minK * 0.85))
  const highPx = Math.max(spot * (1 + volSpan), maxK * 1.15)
  const gridN = 141
  const dx = Math.max((highPx - lowPx) / (gridN - 1), 1e-4)
  const grid: number[] = Array.from({ length: gridN }, (_, i) => lowPx + i * dx)

  const expPnl = new Float64Array(gridN)
  const t0Pnl = new Float64Array(gridN)
  const midPnl = new Float64Array(gridN)
  let zeroPricePnl = 0

  let netCost = 0
  let netDelta = 0
  let netGamma = 0
  let netTheta = 0
  let netVega = 0
  let netRho = 0

  for (const leg of legs) {
    const sign = leg.action === 'BUY' ? 1 : -1
    const qty = Math.max(1, Math.round(safeFinite(leg.qty, 1)))
    const prem = safeFinite(leg.premium, 0)
    const strikeVal = Math.max(safeFinite(leg.strike, spot), 0.01)
    if (leg.option_type === 'STOCK') {
      for (let i = 0; i < gridN; i++) {
        const pnl = sign * qty * (grid[i] - prem)
        expPnl[i] += pnl
        t0Pnl[i] += pnl
        midPnl[i] += pnl
      }
      zeroPricePnl += sign * qty * (0 - prem)
      netCost += sign * qty * prem
      netDelta += sign * qty
      continue
    }

    const mult = 100 * qty
    const isCall = leg.option_type === 'CALL'
    const legDte = Math.max(0, safeFinite(leg.dte, 30))
    const legIv = Math.max(0.02, safeFinite(leg.iv, 0.22) + ivShift / 100)
    const remT0 = Math.max(0, legDte - dFwd)
    const remMid = Math.max(0, legDte * 0.5)
    const remExp = Math.max(0, legDte - minDte)

    for (let i = 0; i < gridN; i++) {
      const px = grid[i]
      const vExp = bsPrice(px, strikeVal, remExp / 365, r, legIv, isCall)
      const vT0 = bsPrice(px, strikeVal, remT0 / 365, r, legIv, isCall)
      const vMid = bsPrice(px, strikeVal, remMid / 365, r, legIv, isCall)
      expPnl[i] += sign * mult * (vExp - prem)
      t0Pnl[i] += sign * mult * (vT0 - prem)
      midPnl[i] += sign * mult * (vMid - prem)
    }
    const vZero = bsPrice(0.0001, strikeVal, remExp / 365, r, legIv, isCall)
    zeroPricePnl += sign * mult * (vZero - prem)

    netCost += sign * mult * prem
    const g = bsGreeks(spot, strikeVal, Math.max(remT0, 0.25) / 365, r, legIv, isCall)
    netDelta += sign * mult * g.delta
    netGamma += sign * mult * g.gamma
    netTheta += sign * mult * g.theta
    netVega += sign * mult * g.vega
    netRho += sign * mult * g.rho
  }

  const breakevens: number[] = []
  for (let i = 0; i < gridN - 1; i++) {
    const y1 = expPnl[i]
    const y2 = expPnl[i + 1]
    if ((y1 <= 0 && y2 >= 0) || (y1 >= 0 && y2 <= 0)) {
      if (Math.abs(y2 - y1) > 1e-9) {
        const be = grid[i] + ((0 - y1) * (grid[i + 1] - grid[i])) / (y2 - y1)
        if (!breakevens.length || Math.abs(be - breakevens[breakevens.length - 1]) > spot * 0.002) {
          breakevens.push(Math.round(be * 100) / 100)
        }
      }
    }
  }

  // Include exact S -> $0 payoff so Long Puts show bounded max profit & Short Puts/Covered Calls show exact max risk
  let maxProfit = zeroPricePnl
  let maxLoss = zeroPricePnl
  for (let i = 0; i < gridN; i++) {
    if (expPnl[i] > maxProfit) maxProfit = expPnl[i]
    if (expPnl[i] < maxLoss) maxLoss = expPnl[i]
  }
  const rightDelta = (expPnl[gridN - 1] - expPnl[gridN - 2]) / Math.max(grid[gridN - 1] - grid[gridN - 2], 1e-6)
  // Only right-tail dPnL/dSpot can be truly unlimited (underlying price is bounded below at $0)
  const unlimitedProfit = rightDelta > 0.5
  const unlimitedLoss = rightDelta < -0.5

  // Integrate log-normal PoP across a wide 4-sigma support so LEAPS PoP is exact even when breakeven > highPx
  const sigmaT = Math.max(avgIv * Math.sqrt(tYr), 1e-4)
  const popLow = Math.max(0.05, spot * Math.exp(-4.0 * sigmaT))
  const popHigh = Math.max(highPx, spot * Math.exp(4.0 * sigmaT))
  const popN = 200
  const popDx = (popHigh - popLow) / (popN - 1)
  let totalMass = 0
  let posMass = 0
  let evSum = 0
  for (let i = 0; i < popN; i++) {
    const px = popLow + i * popDx
    let pnlAtPx = 0
    for (const leg of legs) {
      const sign = leg.action === 'BUY' ? 1 : -1
      const qty = Math.max(1, Math.round(safeFinite(leg.qty, 1)))
      const prem = safeFinite(leg.premium, 0)
      if (leg.option_type === 'STOCK') {
        pnlAtPx += sign * qty * (px - prem)
      } else {
        const strikeVal = Math.max(safeFinite(leg.strike, spot), 0.01)
        const legDte = Math.max(0, safeFinite(leg.dte, 30))
        const legIv = Math.max(0.02, safeFinite(leg.iv, 0.22) + ivShift / 100)
        const remExp = Math.max(0, legDte - minDte)
        const v = bsPrice(px, strikeVal, remExp / 365, r, legIv, leg.option_type === 'CALL')
        pnlAtPx += sign * 100 * qty * (v - prem)
      }
    }
    const z = (Math.log(px / spot) - (r - 0.5 * avgIv * avgIv) * tYr) / sigmaT
    const pdf = Math.exp(-0.5 * z * z) / (px * sigmaT * Math.sqrt(2 * Math.PI))
    const w = pdf * popDx
    totalMass += w
    if (pnlAtPx > 0) posMass += w
    evSum += pnlAtPx * w
  }
  const popPct = totalMass > 1e-9 ? (posMass / totalMass) * 100 : 0
  const expectedVal = totalMass > 1e-9 ? evSum / totalMass : 0

  // Effective Portfolio Leverage (Lambda / Omega): Net Dollar Delta / Capital At Risk
  let capitalBase = Math.abs(netCost)
  if (capitalBase < 1 || (!unlimitedLoss && maxLoss < 0 && netCost < 0)) {
    capitalBase = Math.max(!unlimitedLoss ? Math.abs(maxLoss) : 0, Math.abs(netCost))
  }
  const effectiveLeverage = capitalBase >= 1 ? Math.round(((netDelta * spot) / capitalBase) * 100) / 100 : 0

  return {
    symbol: symbol.toUpperCase(),
    spot: Math.round(spot * 100) / 100,
    net_debit_credit: Math.round(netCost * 100) / 100,
    cost_label: netCost > 0 ? 'NET DEBIT' : netCost < 0 ? 'NET CREDIT' : 'EVEN',
    max_profit: unlimitedProfit ? null : Math.round(maxProfit * 100) / 100,
    max_loss: unlimitedLoss ? null : Math.round(maxLoss * 100) / 100,
    breakevens,
    pop_pct: Math.round(Math.max(0, Math.min(100, popPct)) * 10) / 10,
    expected_value: Math.round(expectedVal * 100) / 100,
    effective_leverage: effectiveLeverage,
    greeks: {
      delta: Math.round(netDelta * 100) / 100,
      gamma: Math.round(netGamma * 1000) / 1000,
      theta_per_day: Math.round(netTheta * 100) / 100,
      vega_per_1pct: Math.round(netVega * 100) / 100,
      rho_per_1pct: Math.round(netRho * 100) / 100
    },
    payoff_curve: grid.map((p, i) => ({
      price: Math.round(p * 100) / 100,
      expiration: Math.round(expPnl[i] * 100) / 100,
      t0: Math.round(t0Pnl[i] * 100) / 100,
      midpoint: Math.round(midPnl[i] * 100) / 100
    }))
  }
}

export interface ThetaScheduleRow {
  day: number
  date: string
  dte_remaining: number
  option_price: number
  intrinsic: number
  extrinsic: number
  time_value_remaining_pct: number
  daily_theta_bs: number
  daily_decay_per_share: number
  daily_decay_dollars: number
  cum_decay_per_share: number
  cum_decay_dollars: number
  position_pnl_dollars: number
  delta: number
  gamma: number
  vega: number
  rho: number
  leverage: number | null
}

export interface ThetaDecayResult {
  symbol: string
  option_type: 'CALL' | 'PUT'
  action: 'BUY' | 'SELL'
  qty: number
  strike: number
  eval_spot: number
  eval_iv_pct: number
  dte_total: number
  summary: {
    initial_model_price: number
    entry_premium: number
    expiration_price: number
    intrinsic_value: number
    initial_extrinsic_value: number
    day0_theta_per_share: number
    day0_theta_dollars: number
    day0_rho_per_share: number
    day0_leverage: number | null
    total_theta_decay_per_share: number
    total_theta_decay_dollars: number
    avg_daily_theta_dollars: number
    peak_daily_theta_dollars: number
    peak_theta_day: number
    peak_theta_dte_left: number
    half_life_day: number | null
    half_life_dte_left: number | null
  }
  phases: Array<{
    phase: string
    day_range: string
    dte_range: string
    days: number
    decay_per_share: number
    decay_dollars: number
    avg_per_day_dollars: number
    pct_of_total_decay: number
  }>
  schedule: ThetaScheduleRow[]
}

function addDaysIso(baseDate: Date, offsetDays: number): string {
  const d = new Date(baseDate.getTime() + offsetDays * 86_400_000)
  return d.toISOString().slice(0, 10)
}

export function computeThetaDecayLocal(params: {
  symbol: string
  spot: number
  strike: number
  option_type: 'CALL' | 'PUT'
  action: 'BUY' | 'SELL'
  qty: number
  dte: number
  iv: number
  entry_premium?: number | null
  spot_shock_pct?: number
  iv_shock_pct?: number
  risk_free_rate?: number
}): ThetaDecayResult {
  const dteTotal = Math.max(1, Math.min(Math.round(params.dte || 1), 1095))
  const isCall = params.option_type === 'CALL'
  const sign = params.action === 'BUY' ? 1 : -1
  const qty = Math.max(1, Math.round(params.qty || 1))
  const mult = 100 * qty
  const r = params.risk_free_rate ?? 0.043

  const evalSpot = Math.max(0.01, (params.spot || 100) * (1 + (params.spot_shock_pct || 0) / 100))
  const evalIv = Math.max(0.02, (params.iv || 0.22) + (params.iv_shock_pct || 0) / 100)
  const strike = Math.max(0.01, params.strike || evalSpot)
  const intrinsic = isCall ? Math.max(evalSpot - strike, 0) : Math.max(strike - evalSpot, 0)

  const n = dteTotal + 1
  const prices = new Float64Array(n)
  const deltas = new Float64Array(n)
  const gammas = new Float64Array(n)
  const thetasBs = new Float64Array(n)
  const vegas = new Float64Array(n)
  const rhos = new Float64Array(n)

  for (let i = 0; i < n; i++) {
    const rem = dteTotal - i
    const tte = rem / 365
    const rawPx = bsPrice(evalSpot, strike, tte, r, evalIv, isCall)
    // Enforce American no-arbitrage intrinsic floor so deep-ITM equity puts never trade below K - S
    prices[i] = Math.max(intrinsic, rawPx)
    const g = bsGreeks(evalSpot, strike, tte, r, evalIv, isCall)
    deltas[i] = g.delta
    gammas[i] = g.gamma
    thetasBs[i] = !isCall && rawPx <= intrinsic + 1e-9 ? Math.min(0, g.theta) : g.theta
    vegas[i] = g.vega
    rhos[i] = g.rho
  }

  const entryPx = params.entry_premium && params.entry_premium > 0 ? params.entry_premium : prices[0]
  const initExtrinsic = Math.max(0, prices[0] - intrinsic)
  const startDate = new Date()
  startDate.setUTCHours(12, 0, 0, 0)

  let halfLifeDay: number | null = null
  let peakIdx = 1
  let maxAbsDaily = -1
  const schedule: ThetaScheduleRow[] = []

  for (let i = 0; i < n; i++) {
    const rem = dteTotal - i
    const ext = Math.max(0, prices[i] - intrinsic)
    const tvPct = initExtrinsic > 1e-6 ? (ext / initExtrinsic) * 100 : 0
    if (halfLifeDay === null && initExtrinsic > 1e-6 && tvPct <= 50) {
      halfLifeDay = i
    }
    const dailyChg = i === 0 ? 0 : prices[i] - prices[i - 1]
    if (i >= 1 && Math.abs(dailyChg) > maxAbsDaily) {
      maxAbsDaily = Math.abs(dailyChg)
      peakIdx = i
    }
    const cumChg = prices[i] - prices[0]
    schedule.push({
      day: i,
      date: addDaysIso(startDate, i),
      dte_remaining: rem,
      option_price: Math.round(prices[i] * 10000) / 10000,
      intrinsic: Math.round(intrinsic * 10000) / 10000,
      extrinsic: Math.round(ext * 10000) / 10000,
      time_value_remaining_pct: Math.round(tvPct * 10) / 10,
      daily_theta_bs: Math.round(thetasBs[i] * 10000) / 10000,
      daily_decay_per_share: Math.round(dailyChg * 10000) / 10000,
      daily_decay_dollars: Math.round(sign * mult * dailyChg * 100) / 100,
      cum_decay_per_share: Math.round(cumChg * 10000) / 10000,
      cum_decay_dollars: Math.round(sign * mult * cumChg * 100) / 100,
      position_pnl_dollars: Math.round(sign * mult * (prices[i] - entryPx) * 100) / 100,
      delta: Math.round(deltas[i] * 10000) / 10000,
      gamma: Math.round(gammas[i] * 1e6) / 1e6,
      vega: Math.round(vegas[i] * 10000) / 10000,
      rho: Math.round(rhos[i] * 10000) / 10000,
      leverage: prices[i] >= 0.02 ? Math.round(((deltas[i] * evalSpot) / prices[i]) * 100) / 100 : null
    })
  }

  const totalDecaySh = prices[n - 1] - prices[0]
  const totalDecayDollars = sign * mult * totalDecaySh
  const avgDailyBurn = totalDecayDollars / Math.max(dteTotal, 1)
  const day0ThetaSh = thetasBs[0]
  const day0ThetaDollars = sign * mult * day0ThetaSh
  const peakDailyChg = dteTotal >= 1 ? prices[peakIdx] - prices[peakIdx - 1] : 0
  const peakDailyDollars = sign * mult * peakDailyChg

  const b1 = Math.max(1, Math.floor(dteTotal / 3))
  const b2 = dteTotal >= 3 ? Math.max(b1 + 1, Math.floor((2 * dteTotal) / 3)) : dteTotal
  const phaseDefs: Array<[number, number, string]> = [
    [0, b1, 'Early Phase'],
    [b1, b2, 'Mid Phase'],
    [b2, dteTotal, 'Final Acceleration']
  ]
  const phases = phaseDefs
    .filter(([s, e]) => e > s)
    .map(([s, e, name]) => {
      const segSh = prices[e] - prices[s]
      const segDollars = sign * mult * segSh
      const sharePct = Math.abs(totalDecaySh) > 1e-9 ? (segSh / totalDecaySh) * 100 : 0
      return {
        phase: name,
        day_range: `Day ${s} → ${e}`,
        dte_range: `${dteTotal - s} → ${dteTotal - e} DTE`,
        days: e - s,
        decay_per_share: Math.round(segSh * 10000) / 10000,
        decay_dollars: Math.round(segDollars * 100) / 100,
        avg_per_day_dollars: Math.round((segDollars / Math.max(e - s, 1)) * 100) / 100,
        pct_of_total_decay: Math.round(sharePct * 10) / 10
      }
    })

  return {
    symbol: params.symbol.toUpperCase(),
    option_type: params.option_type,
    action: params.action,
    qty,
    strike,
    eval_spot: Math.round(evalSpot * 100) / 100,
    eval_iv_pct: Math.round(evalIv * 10000) / 100,
    dte_total: dteTotal,
    summary: {
      initial_model_price: Math.round(prices[0] * 100) / 100,
      entry_premium: Math.round(entryPx * 100) / 100,
      expiration_price: Math.round(prices[n - 1] * 100) / 100,
      intrinsic_value: Math.round(intrinsic * 100) / 100,
      initial_extrinsic_value: Math.round(initExtrinsic * 100) / 100,
      day0_theta_per_share: Math.round(day0ThetaSh * 10000) / 10000,
      day0_theta_dollars: Math.round(day0ThetaDollars * 100) / 100,
      day0_rho_per_share: Math.round(rhos[0] * 10000) / 10000,
      day0_leverage: prices[0] >= 0.02 ? Math.round(((deltas[0] * evalSpot) / prices[0]) * 100) / 100 : null,
      total_theta_decay_per_share: Math.round(totalDecaySh * 100) / 100,
      total_theta_decay_dollars: Math.round(totalDecayDollars * 100) / 100,
      avg_daily_theta_dollars: Math.round(avgDailyBurn * 100) / 100,
      peak_daily_theta_dollars: Math.round(peakDailyDollars * 100) / 100,
      peak_theta_day: peakIdx,
      peak_theta_dte_left: dteTotal - peakIdx,
      half_life_day: halfLifeDay,
      half_life_dte_left: halfLifeDay !== null ? dteTotal - halfLifeDay : null
    },
    phases,
    schedule
  }
}

/**
 * Zero-latency (<0.1ms) client-side multi-leg strategy preset builder directly from the loaded live chain.
 * Picks strikes by realistic moneyness / 1σ expected-move wing width (clamped to 2.5%..12% of spot)
 * so switching presets in Strategy Architect is instantaneous with zero HTTP calls.
 */
export function buildStrategyPresetLegsLocal(params: {
  presetId: string
  spot: number
  chain: Array<Record<string, number | null>>
  dte: number
  expectedMoveDollars?: number | null
  atmIvPct?: number | null
}): OptionLegSpec[] {
  const { presetId, chain } = params
  if (!chain || chain.length === 0) return []

  const spot = Math.max(safeFinite(params.spot, 100), 0.5)
  const dte = Math.max(1, Math.round(safeFinite(params.dte, 30)))
  const fallbackIvPct =
    params.atmIvPct && Number.isFinite(params.atmIvPct) && params.atmIvPct > 2 ? params.atmIvPct : 22

  const sorted = [...chain]
    .filter((r) => Number.isFinite(Number(r.strike)) && Number(r.strike) > 0)
    .sort((a, b) => Number(a.strike) - Number(b.strike))
  if (sorted.length === 0) return []

  const strikes = sorted.map((r) => Number(r.strike))
  const n = sorted.length
  let atmIdx = 0
  let minDiff = Infinity
  for (let i = 0; i < n; i++) {
    const diff = Math.abs(strikes[i] - spot)
    if (diff < minDiff) {
      minDiff = diff
      atmIdx = i
    }
  }

  const baseEm =
    params.expectedMoveDollars && Number.isFinite(params.expectedMoveDollars) && params.expectedMoveDollars > 0
      ? params.expectedMoveDollars
      : spot * 0.06
  const wing = Math.max(spot * 0.025, Math.min(spot * 0.12, baseEm * 0.55))

  const pickTarget = (targetPx: number, minIdxDelta = 0): Record<string, number | null> => {
    let bestI = 0
    let bestD = Infinity
    for (let i = 0; i < n; i++) {
      const d = Math.abs(strikes[i] - targetPx)
      if (d < bestD) {
        bestD = d
        bestI = i
      }
    }
    if (minIdxDelta > 0) bestI = Math.max(bestI, Math.min(n - 1, atmIdx + minIdxDelta))
    else if (minIdxDelta < 0) bestI = Math.min(bestI, Math.max(0, atmIdx + minIdxDelta))
    return sorted[Math.max(0, Math.min(n - 1, bestI))]
  }

  const makeLeg = (
    action: 'BUY' | 'SELL',
    optType: 'CALL' | 'PUT',
    row: Record<string, number | null>,
    qty = 1
  ): OptionLegSpec => {
    const isC = optType === 'CALL'
    const k = Number(row.strike)
    const rawIv = Number(row[isC ? 'call_iv' : 'put_iv'])
    const ivPct = Number.isFinite(rawIv) && rawIv > 2 ? rawIv : fallbackIvPct
    const ivDec = Math.max(0.05, Math.round((ivPct / 100) * 10000) / 10000)
    const rawMid = Number(row[isC ? 'call_mid' : 'put_mid'] ?? row[isC ? 'call_last' : 'put_last'] ?? 0)
    const modelPx =
      Number.isFinite(rawMid) && rawMid >= 0.02
        ? rawMid
        : Math.max(0.05, bsPrice(spot, k, dte / 365, 0.043, ivDec, isC))
    return {
      action,
      option_type: optType,
      strike: k,
      dte,
      qty,
      premium: Math.round(Math.max(0.05, modelPx) * 100) / 100,
      iv: ivDec
    }
  }

  const stockLeg = (): OptionLegSpec => ({
    action: 'BUY',
    option_type: 'STOCK',
    strike: Math.round(spot * 100) / 100,
    dte,
    qty: 100,
    premium: Math.round(spot * 100) / 100,
    iv: Math.round((fallbackIvPct / 100) * 10000) / 10000
  })

  const atm = sorted[atmIdx]
  const up1 = pickTarget(spot + wing, +1)
  const up2 = pickTarget(spot + wing * 2, +2)
  const dn1 = pickTarget(spot - wing, -1)
  const dn2 = pickTarget(spot - wing * 2, -2)

  switch (presetId) {
    case 'BULL_CALL_SPREAD':
      return [makeLeg('BUY', 'CALL', atm), makeLeg('SELL', 'CALL', up1)]
    case 'BEAR_PUT_SPREAD':
      return [makeLeg('BUY', 'PUT', atm), makeLeg('SELL', 'PUT', dn1)]
    case 'BULL_PUT_CREDIT_SPREAD':
      return [makeLeg('SELL', 'PUT', dn1), makeLeg('BUY', 'PUT', dn2)]
    case 'BEAR_CALL_CREDIT_SPREAD':
      return [makeLeg('SELL', 'CALL', up1), makeLeg('BUY', 'CALL', up2)]
    case 'IRON_CONDOR':
      return [
        makeLeg('BUY', 'PUT', dn2),
        makeLeg('SELL', 'PUT', dn1),
        makeLeg('SELL', 'CALL', up1),
        makeLeg('BUY', 'CALL', up2)
      ]
    case 'IRON_BUTTERFLY':
      return [
        makeLeg('BUY', 'PUT', pickTarget(spot - wing * 1.5, -1)),
        makeLeg('SELL', 'PUT', atm),
        makeLeg('SELL', 'CALL', atm),
        makeLeg('BUY', 'CALL', pickTarget(spot + wing * 1.5, +1))
      ]
    case 'LONG_STRADDLE':
      return [makeLeg('BUY', 'CALL', atm), makeLeg('BUY', 'PUT', atm)]
    case 'LONG_STRANGLE':
      return [makeLeg('BUY', 'CALL', up1), makeLeg('BUY', 'PUT', dn1)]
    case 'COVERED_CALL':
      return [stockLeg(), makeLeg('SELL', 'CALL', up1)]
    case 'PROTECTIVE_COLLAR':
      return [stockLeg(), makeLeg('BUY', 'PUT', dn1), makeLeg('SELL', 'CALL', up1)]
    default:
      return [makeLeg('BUY', 'CALL', atm)]
  }
}
