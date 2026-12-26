import { describe, expect, it } from 'vitest'
import {
  bsGreeks,
  bsPrice,
  buildStrategyPresetLegsLocal,
  computeStrategyAnalysisLocal,
  computeThetaDecayLocal
} from './blackScholes'

describe('Client-Side 60FPS Black-Scholes & Full-Lifetime Theta Engine', () => {
  it('satisfies put-call parity and accurate ATM Greeks', () => {
    const s = 500
    const k = 500
    const t = 180 / 365
    const r = 0.043
    const iv = 0.25

    const c = bsPrice(s, k, t, r, iv, true)
    const p = bsPrice(s, k, t, r, iv, false)
    const parity = s - k * Math.exp(-r * t)
    expect(Math.abs(c - p - parity)).toBeLessThan(0.005)

    const gc = bsGreeks(s, k, t, r, iv, true)
    const gp = bsGreeks(s, k, t, r, iv, false)
    expect(gc.delta - gp.delta).toBeCloseTo(1.0, 5)
    expect(gc.gamma).toBeCloseTo(gp.gamma, 5)
    expect(gc.theta).toBeLessThan(0)
  })

  it('computes 730 DTE LEAP and 10 DTE short-dated Theta Decay schedules accurately', () => {
    const leap = computeThetaDecayLocal({
      symbol: 'SPY',
      spot: 600,
      strike: 600,
      option_type: 'CALL',
      action: 'BUY',
      qty: 1,
      dte: 730,
      iv: 0.22
    })
    expect(leap.dte_total).toBe(730)
    expect(leap.schedule.length).toBe(731)
    expect(leap.schedule[0].dte_remaining).toBe(730)
    expect(leap.schedule[730].dte_remaining).toBe(0)
    expect(leap.schedule[730].extrinsic).toBe(0)
    expect(leap.summary.total_theta_decay_dollars).toBeLessThan(0)
    expect(leap.summary.half_life_day).not.toBeNull()
    expect(leap.phases.length).toBe(3)
    // Final acceleration phase must carry a larger share of total decay than early phase
    expect(leap.phases[2].pct_of_total_decay).toBeGreaterThan(leap.phases[0].pct_of_total_decay)

    const shortDte = computeThetaDecayLocal({
      symbol: 'NVDA',
      spot: 140,
      strike: 140,
      option_type: 'PUT',
      action: 'SELL',
      qty: 2,
      dte: 10,
      iv: 0.45
    })
    expect(shortDte.schedule.length).toBe(11)
    expect(shortDte.summary.total_theta_decay_dollars).toBeGreaterThan(0)
  })

  it('evaluates multi-leg iron condor payoff, breakevens, and theta forward progression cleanly', () => {
    const legs = [
      { action: 'BUY' as const, option_type: 'PUT' as const, strike: 570, dte: 45, qty: 1, premium: 2.1, iv: 0.24 },
      { action: 'SELL' as const, option_type: 'PUT' as const, strike: 585, dte: 45, qty: 1, premium: 4.5, iv: 0.22 },
      { action: 'SELL' as const, option_type: 'CALL' as const, strike: 615, dte: 45, qty: 1, premium: 4.2, iv: 0.21 },
      { action: 'BUY' as const, option_type: 'CALL' as const, strike: 630, dte: 45, qty: 1, premium: 1.8, iv: 0.20 }
    ]
    const t0 = computeStrategyAnalysisLocal({ symbol: 'SPY', spot: 600, legs, ivShiftPct: 0, daysForward: 0 })
    const t30 = computeStrategyAnalysisLocal({ symbol: 'SPY', spot: 600, legs, ivShiftPct: 0, daysForward: 30 })

    expect(t0).not.toBeNull()
    expect(t30).not.toBeNull()
    expect(t0!.cost_label).toBe('NET CREDIT')
    expect(t0!.breakevens.length).toBe(2)
    expect(t0!.greeks.theta_per_day).toBeGreaterThan(0)
    // At spot = 600, passing 30 days on a credit Iron Condor must increase T+N theoretical P&L!
    const midIdx = Math.floor(t0!.payoff_curve.length / 2)
    expect(t30!.payoff_curve[midIdx].t0).toBeGreaterThan(t0!.payoff_curve[midIdx].t0)
  })

  it('bounds Long Put Max Profit at $0, evaluates exact Short Put $0 Max Loss, and computes non-zero 1095D LEAPS PoP', () => {
    const longPut = computeStrategyAnalysisLocal({
      symbol: 'SPY',
      spot: 100,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'BUY', option_type: 'PUT', strike: 100, dte: 30, qty: 1, premium: 5, iv: 0.25 }]
    })
    expect(longPut).not.toBeNull()
    expect(longPut!.max_profit).not.toBeNull()
    expect(longPut!.max_profit!).toBeCloseTo(9500, 0)
    expect(longPut!.max_loss!).toBeCloseTo(-500, 0)

    const shortPut = computeStrategyAnalysisLocal({
      symbol: 'SPY',
      spot: 100,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'SELL', option_type: 'PUT', strike: 100, dte: 30, qty: 1, premium: 5, iv: 0.25 }]
    })
    expect(shortPut).not.toBeNull()
    expect(shortPut!.max_loss).not.toBeNull()
    expect(shortPut!.max_loss!).toBeCloseTo(-9500, 0)

    const leapCall = computeStrategyAnalysisLocal({
      symbol: 'NVDA',
      spot: 130,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'BUY', option_type: 'CALL', strike: 130, dte: 1095, qty: 1, premium: 42, iv: 0.45 }]
    })
    expect(leapCall).not.toBeNull()
    expect(leapCall!.pop_pct).toBeGreaterThan(15)
    expect(leapCall!.pop_pct).toBeLessThan(85)

    // NaN / invalid leg inputs must never produce NaN outputs
    const nanSafe = computeStrategyAnalysisLocal({
      symbol: 'SPY',
      spot: 100,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'BUY', option_type: 'CALL', strike: Number.NaN, dte: Number.NaN, qty: 1, premium: Number.NaN, iv: Number.NaN }]
    })
    expect(nanSafe).not.toBeNull()
    expect(Number.isFinite(nanSafe!.pop_pct)).toBe(true)
    expect(Number.isFinite(nanSafe!.greeks.delta)).toBe(true)
  })

  it('enforces American intrinsic floor on deep-ITM puts and exposes accurate Day-0 185D theta', () => {
    const deepPut = computeThetaDecayLocal({
      symbol: 'NVDA',
      spot: 140,
      strike: 200,
      option_type: 'PUT',
      action: 'BUY',
      qty: 1,
      dte: 185,
      iv: 0.45
    })
    for (const row of deepPut.schedule) {
      expect(row.option_price).toBeGreaterThanOrEqual(60 - 1e-6)
    }
    for (const ph of deepPut.phases) {
      expect(ph.pct_of_total_decay).toBeGreaterThanOrEqual(0)
      expect(ph.pct_of_total_decay).toBeLessThanOrEqual(100)
    }

    const atmCall = computeThetaDecayLocal({
      symbol: 'NVDA',
      spot: 180,
      strike: 180,
      option_type: 'CALL',
      action: 'BUY',
      qty: 1,
      dte: 185,
      iv: 0.5
    })
    expect(atmCall.summary.day0_theta_per_share).toBeLessThan(-0.05)
    expect(atmCall.summary.day0_theta_per_share).toBeGreaterThan(-0.10)
    expect(Math.abs(atmCall.summary.day0_theta_dollars)).toBeLessThan(Math.abs(atmCall.summary.avg_daily_theta_dollars))
    expect(atmCall.phases[0].pct_of_total_decay).toBeLessThan(25)
    expect(atmCall.phases[2].pct_of_total_decay).toBeGreaterThan(50)
  })

  it('computes exact Rho put-call parity, Strategy effective leverage, and Theta Lab Rho & Lambda', () => {
    const s = 180
    const k = 185
    const t = 180 / 365
    const r = 0.043
    const iv = 0.38

    const gc = bsGreeks(s, k, t, r, iv, true)
    const gp = bsGreeks(s, k, t, r, iv, false)
    const expectedRhoParity = (k * t * Math.exp(-r * t)) / 100
    expect(gc.rho).toBeGreaterThan(0)
    expect(gp.rho).toBeLessThan(0)
    expect(gc.rho - gp.rho).toBeCloseTo(expectedRhoParity, 4)

    const longCall = computeStrategyAnalysisLocal({
      symbol: 'NVDA',
      spot: 180,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'BUY', option_type: 'CALL', strike: 180, dte: 180, qty: 1, premium: 20, iv: 0.4 }]
    })
    expect(longCall).not.toBeNull()
    expect(longCall!.greeks.rho_per_1pct).toBeGreaterThan(0)
    expect(longCall!.effective_leverage).toBeCloseTo((longCall!.greeks.delta * 180) / 2000, 1)

    const longStock = computeStrategyAnalysisLocal({
      symbol: 'NVDA',
      spot: 180,
      ivShiftPct: 0,
      daysForward: 0,
      legs: [{ action: 'BUY', option_type: 'STOCK', strike: 180, dte: 30, qty: 1, premium: 180, iv: 0.4 }]
    })
    expect(longStock).not.toBeNull()
    expect(longStock!.effective_leverage).toBeCloseTo(1.0, 2)

    const thetaRes = computeThetaDecayLocal({
      symbol: 'NVDA',
      spot: 180,
      strike: 180,
      option_type: 'CALL',
      action: 'BUY',
      qty: 1,
      dte: 180,
      iv: 0.4
    })
    expect(thetaRes.summary.day0_rho_per_share).toBeGreaterThan(0)
    expect(thetaRes.summary.day0_leverage).not.toBeNull()
    expect(thetaRes.summary.day0_leverage!).toBeGreaterThan(1)
    expect(thetaRes.schedule[0].rho).toBeGreaterThan(0)
    expect(thetaRes.schedule[180].rho).toBe(0)
    expect(thetaRes.schedule[0].leverage).not.toBeNull()
  })

  it('builds all 10 Strategy Presets instantly from a wide 140-strike chain with realistic expected-move wings', () => {
    const spot = 180
    // Wide 140-strike chain ($40 to $318 in $2 increments) — previously broke step = len/14!
    const chain = Array.from({ length: 140 }, (_, i) => {
      const k = 40 + i * 2
      return {
        strike: k,
        call_mid: Math.max(0.05, bsPrice(spot, k, 30 / 365, 0.043, 0.4, true)),
        put_mid: Math.max(0.05, bsPrice(spot, k, 30 / 365, 0.043, 0.4, false)),
        call_iv: 40,
        put_iv: 41
      }
    })

    const allPresets = [
      'IRON_CONDOR',
      'IRON_BUTTERFLY',
      'BULL_CALL_SPREAD',
      'BEAR_PUT_SPREAD',
      'BULL_PUT_CREDIT_SPREAD',
      'BEAR_CALL_CREDIT_SPREAD',
      'LONG_STRADDLE',
      'LONG_STRANGLE',
      'COVERED_CALL',
      'PROTECTIVE_COLLAR'
    ]

    for (const presetId of allPresets) {
      const legs = buildStrategyPresetLegsLocal({
        presetId,
        spot,
        chain,
        dte: 30,
        expectedMoveDollars: 20,
        atmIvPct: 40
      })
      expect(legs.length).toBeGreaterThanOrEqual(2)
      // All option strikes must stay within realistic distance of spot (never ±40% far OTM!)
      for (const lg of legs) {
        expect(Math.abs(lg.strike - spot) / spot).toBeLessThan(0.25)
        expect(lg.premium).toBeGreaterThan(0)
      }
      const analysis = computeStrategyAnalysisLocal({
        symbol: 'NVDA',
        spot,
        legs,
        ivShiftPct: 0,
        daysForward: 0
      })
      expect(analysis).not.toBeNull()
      expect(Number.isFinite(analysis!.greeks.rho_per_1pct)).toBe(true)
      expect(Number.isFinite(analysis!.effective_leverage)).toBe(true)
    }

    // Iron Condor must have 4 strictly ordered distinct strikes (dn2 < dn1 < up1 < up2)
    const ic = buildStrategyPresetLegsLocal({
      presetId: 'IRON_CONDOR',
      spot,
      chain,
      dte: 30,
      expectedMoveDollars: 20,
      atmIvPct: 40
    })
    expect(ic.map((l) => l.strike)).toEqual([...ic.map((l) => l.strike)].sort((a, b) => a - b))
    expect(new Set(ic.map((l) => l.strike)).size).toBe(4)
  })
})
