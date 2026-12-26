"""Multi-Leg Options Strategy Architect: Black-Scholes T+0 / Expiration Payoff, Greeks, Breakevens & PoP."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, Field
from scipy.stats import norm

from app.providers.market_derivatives_provider import compute_black_scholes_greeks


class OptionLegSpec(BaseModel):
    action: Literal["BUY", "SELL"] = "BUY"
    option_type: Literal["CALL", "PUT", "STOCK"] = "CALL"
    strike: float = 500.0
    dte: int = 30
    qty: int = 1
    premium: float = 5.0
    iv: float = 0.22  # decimal e.g. 0.22 = 22%


class OptionsStrategyRequest(BaseModel):
    symbol: str = "SPY"
    spot: float = 500.0
    risk_free_rate: float = 0.043
    iv_shift_pct: float = 0.0      # e.g., -5.0 means -5 vol points IV crush
    days_forward: int = 0          # scenario theta decay days elapsed
    legs: list[OptionLegSpec] = Field(default_factory=list)


def bs_option_price(
    spot_arr: np.ndarray,
    strike: float,
    tte_years: float,
    r: float,
    sigma: float,
    is_call: bool,
) -> np.ndarray:
    """Vectorized Black-Scholes European option price across an underlying price grid."""
    if tte_years <= 1e-5:
        return np.maximum(spot_arr - strike, 0.0) if is_call else np.maximum(strike - spot_arr, 0.0)

    s = np.maximum(spot_arr.astype(float), 1e-4)
    k = max(float(strike), 1e-4)
    sig = max(float(sigma), 0.01)
    sqrt_t = np.sqrt(tte_years)
    d1 = (np.log(s / k) + (r + 0.5 * sig**2) * tte_years) / (sig * sqrt_t)
    d2 = d1 - sig * sqrt_t

    if is_call:
        return s * norm.cdf(d1) - k * np.exp(-r * tte_years) * norm.cdf(d2)
    return k * np.exp(-r * tte_years) * norm.cdf(-d2) - s * norm.cdf(-d1)


def analyze_options_strategy(req: OptionsStrategyRequest) -> dict[str, Any]:
    if not req.legs:
        return {"error": "Add at least one option or stock leg."}

    spot = max(float(req.spot), 0.05)
    strikes = [l.strike for l in req.legs if l.option_type != "STOCK"]
    min_k = min(strikes) if strikes else spot
    max_k = max(strikes) if strikes else spot

    min_dte = min((max(0, int(l.dte)) for l in req.legs if l.option_type != "STOCK"), default=30)
    opt_ivs = [max(0.02, float(l.iv) + float(req.iv_shift_pct) / 100.0) for l in req.legs if l.option_type != "STOCK"]
    avg_iv = float(np.mean(opt_ivs)) if opt_ivs else 0.20
    t_yr = max(min_dte, 1) / 365.0
    sigma_t = max(avg_iv * np.sqrt(t_yr), 0.02)
    span_mult = float(np.clip(2.0 * sigma_t, 0.22, 0.90))

    low_px = max(0.05, min(spot * (1.0 - span_mult), min_k * 0.85))
    high_px = max(spot * (1.0 + span_mult), max_k * 1.15)
    grid = np.linspace(low_px, high_px, 141)

    exp_pnl = np.zeros_like(grid)
    t0_pnl = np.zeros_like(grid)
    mid_pnl = np.zeros_like(grid)
    zero_exp_pnl = 0.0

    # Dedicated wide 4-sigma log-normal support for exact PoP & Expected Value (even for 1Y-3Y LEAPS!)
    drift = (req.risk_free_rate - 0.5 * avg_iv**2) * t_yr
    pop_lo = max(1e-4, min(low_px, spot * float(np.exp(drift - 4.0 * sigma_t))))
    pop_hi = max(high_px, spot * float(np.exp(drift + 4.0 * sigma_t)))
    pop_grid = np.linspace(pop_lo, pop_hi, 301)
    pop_exp_pnl = np.zeros_like(pop_grid)

    net_cost_dollars = 0.0  # > 0 debit, < 0 credit
    net_delta = 0.0
    net_gamma = 0.0
    net_theta = 0.0
    net_vega = 0.0
    net_rho = 0.0

    for leg in req.legs:
        sign = 1.0 if leg.action == "BUY" else -1.0
        qty_i = max(1, int(leg.qty))
        mult = 100.0 * qty_i
        if leg.option_type == "STOCK":
            leg_pnl = sign * qty_i * (grid - leg.premium)
            exp_pnl += leg_pnl
            t0_pnl += leg_pnl
            mid_pnl += leg_pnl
            zero_exp_pnl += sign * qty_i * (0.0 - leg.premium)
            pop_exp_pnl += sign * qty_i * (pop_grid - leg.premium)
            net_cost_dollars += sign * qty_i * leg.premium
            net_delta += sign * qty_i
            continue

        is_call = leg.option_type == "CALL"
        leg_iv = max(0.02, float(leg.iv) + float(req.iv_shift_pct) / 100.0)
        rem_dte_t0 = max(0.0, float(leg.dte) - float(req.days_forward))
        rem_dte_mid = max(0.0, float(leg.dte) * 0.5)
        rem_dte_exp = max(0.0, float(leg.dte) - float(min_dte))

        val_exp = bs_option_price(grid, leg.strike, rem_dte_exp / 365.0, req.risk_free_rate, leg_iv, is_call)
        val_t0 = bs_option_price(grid, leg.strike, rem_dte_t0 / 365.0, req.risk_free_rate, leg_iv, is_call)
        val_mid = bs_option_price(grid, leg.strike, rem_dte_mid / 365.0, req.risk_free_rate, leg_iv, is_call)
        val_zero = float(bs_option_price(np.array([1e-4]), leg.strike, rem_dte_exp / 365.0, req.risk_free_rate, leg_iv, is_call)[0])
        val_pop = bs_option_price(pop_grid, leg.strike, rem_dte_exp / 365.0, req.risk_free_rate, leg_iv, is_call)

        exp_pnl += sign * mult * (val_exp - leg.premium)
        t0_pnl += sign * mult * (val_t0 - leg.premium)
        mid_pnl += sign * mult * (val_mid - leg.premium)
        zero_exp_pnl += sign * mult * (val_zero - leg.premium)
        pop_exp_pnl += sign * mult * (val_pop - leg.premium)
        net_cost_dollars += sign * mult * leg.premium

        g = compute_black_scholes_greeks(
            spot=spot,
            strikes=np.array([leg.strike]),
            tte_years=max(rem_dte_t0, 0.5) / 365.0,
            risk_free_rate=req.risk_free_rate,
            iv=np.array([leg_iv]),
            is_call=np.array([is_call]),
        )
        net_delta += sign * mult * float(g["delta"][0])
        net_gamma += sign * mult * float(g["gamma"][0])
        net_theta += sign * mult * float(g["theta"][0])
        net_vega += sign * mult * float(g["vega"][0])
        net_rho += sign * mult * float(g["rho"][0])

    # Detect exact breakeven prices on expiration curve via linear interpolation
    breakevens: list[float] = []
    for i in range(len(grid) - 1):
        y1, y2 = exp_pnl[i], exp_pnl[i + 1]
        if (y1 <= 0 <= y2) or (y1 >= 0 >= y2):
            if abs(y2 - y1) > 1e-9:
                be = grid[i] + (0.0 - y1) * (grid[i + 1] - grid[i]) / (y2 - y1)
                if not breakevens or abs(be - breakevens[-1]) > spot * 0.002:
                    breakevens.append(round(float(be), 2))

    # Max profit / loss: include exact S=$0 boundary (underlying price cannot drop below $0, so Long Put profit is bounded!)
    max_profit = float(max(float(np.max(exp_pnl)), float(np.max(pop_exp_pnl)), zero_exp_pnl))
    max_loss = float(min(float(np.min(exp_pnl)), float(np.min(pop_exp_pnl)), zero_exp_pnl))
    right_delta = (exp_pnl[-1] - exp_pnl[-2]) / max(float(grid[-1] - grid[-2]), 1e-6)
    unlimited_profit = right_delta > 0.5
    unlimited_loss = right_delta < -0.5

    # Log-normal Probability of Profit (PoP %) over full 4-sigma distribution
    pdf = np.exp(-0.5 * ((np.log(pop_grid / spot) - drift) / sigma_t) ** 2) / (
        pop_grid * sigma_t * np.sqrt(2 * np.pi)
    )
    dx = pop_grid[1] - pop_grid[0]
    total_mass = float(np.sum(pdf * dx))
    if total_mass > 1e-12 and np.isfinite(total_mass):
        pop_pct = float(np.sum(pdf[pop_exp_pnl > 0] * dx) / total_mass * 100.0)
        expected_value = float(np.sum(pop_exp_pnl * pdf * dx) / total_mass)
    else:
        spot_idx = int(np.argmin(np.abs(pop_grid - spot)))
        pop_pct = 100.0 if pop_exp_pnl[spot_idx] > 0 else 0.0
        expected_value = float(pop_exp_pnl[spot_idx])

    # Effective Portfolio Leverage (Lambda / Omega): Net Dollar Delta / Capital At Risk
    capital_base = abs(net_cost_dollars)
    if capital_base < 1.0 or (not unlimited_loss and max_loss < 0 and net_cost_dollars < 0):
        capital_base = max(abs(max_loss) if not unlimited_loss else 0.0, abs(net_cost_dollars))
    effective_leverage = round((net_delta * spot) / capital_base, 2) if capital_base >= 1.0 else 0.0

    return {
        "symbol": req.symbol.upper(),
        "spot": round(spot, 2),
        "net_debit_credit": round(net_cost_dollars, 2),
        "cost_label": "NET DEBIT" if net_cost_dollars > 0 else ("NET CREDIT" if net_cost_dollars < 0 else "EVEN"),
        "max_profit": None if unlimited_profit else round(max_profit, 2),
        "max_loss": None if unlimited_loss else round(max_loss, 2),
        "breakevens": breakevens,
        "pop_pct": round(float(np.clip(pop_pct, 0.0, 100.0)), 1),
        "expected_value": round(expected_value, 2),
        "effective_leverage": effective_leverage,
        "greeks": {
            "delta": round(net_delta, 2),
            "gamma": round(net_gamma, 3),
            "theta_per_day": round(net_theta, 2),
            "vega_per_1pct": round(net_vega, 2),
            "rho_per_1pct": round(net_rho, 2),
        },
        "payoff_curve": [
            {
                "price": round(float(p), 2),
                "expiration": round(float(ep), 2),
                "t0": round(float(tp), 2),
                "midpoint": round(float(mp), 2),
            }
            for p, ep, tp, mp in zip(grid, exp_pnl, t0_pnl, mid_pnl)
        ],
    }


def build_strategy_preset_legs(
    preset_id: str,
    spot: float,
    chain: list[dict[str, Any]],
    dte: int,
    expected_move_dollars: float | None = None,
) -> list[dict[str, Any]]:
    """Auto-populates institutional multi-leg options strategies using realistic moneyness/1σ wing widths."""
    if not chain:
        return []

    sorted_chain = sorted(chain, key=lambda r: float(r["strike"]))
    strikes = [float(r["strike"]) for r in sorted_chain]
    atm_idx = min(range(len(strikes)), key=lambda i: abs(strikes[i] - spot))
    n = len(sorted_chain)

    # Wing width ~ 55% of 1σ Expected Move (clamped to 2.5%..12% of spot) so wings sit at realistic liquid strikes
    base_em = float(expected_move_dollars) if (expected_move_dollars and expected_move_dollars > 0) else spot * 0.06
    wing = max(spot * 0.025, min(spot * 0.12, base_em * 0.55))

    def _pick_target(target_px: float, min_idx_delta: int = 0) -> dict[str, Any]:
        best_i = min(range(n), key=lambda i: abs(strikes[i] - target_px))
        if min_idx_delta > 0:
            best_i = max(best_i, min(n - 1, atm_idx + min_idx_delta))
        elif min_idx_delta < 0:
            best_i = min(best_i, max(0, atm_idx + min_idx_delta))
        return sorted_chain[max(0, min(n - 1, best_i))]

    def _leg(action: str, opt_type: str, row: dict[str, Any], qty: int = 1) -> dict[str, Any]:
        is_c = opt_type == "CALL"
        mid = row.get("call_mid" if is_c else "put_mid") or row.get("call_last" if is_c else "put_last") or 2.0
        iv_pct = row.get("call_iv" if is_c else "put_iv") or 22.0
        return {
            "action": action,
            "option_type": opt_type,
            "strike": float(row["strike"]),
            "dte": max(1, int(dte)),
            "qty": qty,
            "premium": round(max(0.05, float(mid)), 2),
            "iv": round(max(0.05, float(iv_pct) / 100.0), 4),
        }

    atm = sorted_chain[atm_idx]
    up1 = _pick_target(spot + wing, +1)
    up2 = _pick_target(spot + wing * 2.0, +2)
    dn1 = _pick_target(spot - wing, -1)
    dn2 = _pick_target(spot - wing * 2.0, -2)

    if preset_id == "BULL_CALL_SPREAD":
        return [_leg("BUY", "CALL", atm), _leg("SELL", "CALL", up1)]
    if preset_id == "BEAR_PUT_SPREAD":
        return [_leg("BUY", "PUT", atm), _leg("SELL", "PUT", dn1)]
    if preset_id == "BULL_PUT_CREDIT_SPREAD":
        return [_leg("SELL", "PUT", dn1), _leg("BUY", "PUT", dn2)]
    if preset_id == "BEAR_CALL_CREDIT_SPREAD":
        return [_leg("SELL", "CALL", up1), _leg("BUY", "CALL", up2)]
    if preset_id == "IRON_CONDOR":
        return [
            _leg("BUY", "PUT", dn2),
            _leg("SELL", "PUT", dn1),
            _leg("SELL", "CALL", up1),
            _leg("BUY", "CALL", up2),
        ]
    if preset_id == "IRON_BUTTERFLY":
        up_bf = _pick_target(spot + wing * 1.5, +1)
        dn_bf = _pick_target(spot - wing * 1.5, -1)
        return [
            _leg("BUY", "PUT", dn_bf),
            _leg("SELL", "PUT", atm),
            _leg("SELL", "CALL", atm),
            _leg("BUY", "CALL", up_bf),
        ]
    if preset_id == "LONG_STRADDLE":
        return [_leg("BUY", "CALL", atm), _leg("BUY", "PUT", atm)]
    if preset_id == "LONG_STRANGLE":
        return [_leg("BUY", "CALL", up1), _leg("BUY", "PUT", dn1)]
    if preset_id == "COVERED_CALL":
        return [
            {"action": "BUY", "option_type": "STOCK", "strike": round(spot, 2), "dte": max(1, dte), "qty": 100, "premium": round(spot, 2), "iv": 0.2},
            _leg("SELL", "CALL", up1),
        ]
    if preset_id == "PROTECTIVE_COLLAR":
        return [
            {"action": "BUY", "option_type": "STOCK", "strike": round(spot, 2), "dte": max(1, dte), "qty": 100, "premium": round(spot, 2), "iv": 0.2},
            _leg("BUY", "PUT", dn1),
            _leg("SELL", "CALL", up1),
        ]
    return [_leg("BUY", "CALL", atm)]


class ThetaDecayRequest(BaseModel):
    symbol: str = "SPY"
    spot: float = 500.0
    strike: float = 500.0
    option_type: Literal["CALL", "PUT"] = "CALL"
    action: Literal["BUY", "SELL"] = "BUY"
    qty: int = 1
    dte: int = 180
    iv: float = 0.22               # decimal e.g. 0.22 = 22%
    entry_premium: float | None = None
    risk_free_rate: float = 0.043
    spot_shock_pct: float = 0.0    # e.g., +5.0 tests theta if stock sits +5% higher
    iv_shock_pct: float = 0.0      # e.g., -4.0 tests theta with -4 vol pt IV crush


def compute_theta_decay_schedule(req: ThetaDecayRequest) -> dict[str, Any]:
    """
    Computes exact day-by-day Black-Scholes Theta Decay schedule across the full option lifetime
    (e.g., Day 0..180 for a 180 DTE contract, or Day 0..10 for a 10 DTE contract).
    """
    dte_total = max(1, min(int(req.dte), 1095))
    is_call = req.option_type == "CALL"
    sign = 1.0 if req.action == "BUY" else -1.0
    qty = max(1, int(req.qty))
    mult = 100.0 * qty

    eval_spot = max(0.01, float(req.spot) * (1.0 + float(req.spot_shock_pct) / 100.0))
    eval_iv = max(0.02, float(req.iv) + float(req.iv_shock_pct) / 100.0)
    strike = max(0.01, float(req.strike))
    r = float(req.risk_free_rate)

    # Vectorized day grid: 0 .. dte_total inclusive (runs in <1ms even for 1,095 DTE LEAPS!)
    days_elapsed = np.arange(0, dte_total + 1, dtype=int)
    dte_rem = dte_total - days_elapsed

    prices = np.zeros(len(days_elapsed), dtype=float)
    deltas = np.zeros(len(days_elapsed), dtype=float)
    gammas = np.zeros(len(days_elapsed), dtype=float)
    thetas_bs = np.zeros(len(days_elapsed), dtype=float)
    vegas = np.zeros(len(days_elapsed), dtype=float)
    rhos = np.zeros(len(days_elapsed), dtype=float)

    intrinsic = max(eval_spot - strike, 0.0) if is_call else max(strike - eval_spot, 0.0)

    pos_mask = dte_rem > 0
    if np.any(pos_mask):
        t_pos = dte_rem[pos_mask].astype(float) / 365.0
        sqrt_t = np.sqrt(t_pos)
        d1 = (np.log(eval_spot / strike) + (r + 0.5 * eval_iv**2) * t_pos) / (eval_iv * sqrt_t)
        d2 = d1 - eval_iv * sqrt_t
        pdf_d1 = norm.pdf(d1)
        disc_k = strike * np.exp(-r * t_pos)

        if is_call:
            prices[pos_mask] = np.maximum(intrinsic, eval_spot * norm.cdf(d1) - disc_k * norm.cdf(d2))
            deltas[pos_mask] = norm.cdf(d1)
            theta_ann = -(eval_spot * pdf_d1 * eval_iv) / (2.0 * sqrt_t) - r * disc_k * norm.cdf(d2)
            rhos[pos_mask] = (disc_k * t_pos * norm.cdf(d2)) / 100.0
        else:
            raw_put = disc_k * norm.cdf(-d2) - eval_spot * norm.cdf(-d1)
            # Enforce American early-exercise intrinsic floor so deep-ITM equity puts never drop below K - S
            prices[pos_mask] = np.maximum(intrinsic, raw_put)
            deltas[pos_mask] = norm.cdf(d1) - 1.0
            theta_ann = -(eval_spot * pdf_d1 * eval_iv) / (2.0 * sqrt_t) + r * disc_k * norm.cdf(-d2)
            # When pinned at intrinsic floor, put carries zero positive decay artifact
            theta_ann = np.where(raw_put <= intrinsic + 1e-9, np.minimum(0.0, theta_ann), theta_ann)
            rhos[pos_mask] = (-disc_k * t_pos * norm.cdf(-d2)) / 100.0

        gammas[pos_mask] = pdf_d1 / (eval_spot * eval_iv * sqrt_t)
        thetas_bs[pos_mask] = theta_ann / 365.0
        vegas[pos_mask] = (eval_spot * pdf_d1 * sqrt_t) / 100.0

    # Expiration day (dte_rem == 0)
    zero_mask = ~pos_mask
    if np.any(zero_mask):
        prices[zero_mask] = intrinsic
        deltas[zero_mask] = (1.0 if eval_spot > strike else 0.0) if is_call else (-1.0 if eval_spot < strike else 0.0)
        gammas[zero_mask] = 0.0
        thetas_bs[zero_mask] = 0.0
        vegas[zero_mask] = 0.0
        rhos[zero_mask] = 0.0

    entry_px = float(req.entry_premium) if (req.entry_premium is not None and req.entry_premium > 0) else float(prices[0])
    extrinsics = np.maximum(0.0, prices - intrinsic)
    init_extrinsic = float(extrinsics[0])

    # Daily actual price decay step (day[i] - day[i-1]) so sum matches exact total decay
    daily_price_chg = np.zeros_like(prices)
    daily_price_chg[1:] = prices[1:] - prices[:-1]

    start_date = date.today()
    schedule: list[dict[str, Any]] = []
    half_life_day: int | None = None

    for i in range(len(days_elapsed)):
        d_el = int(days_elapsed[i])
        rem = int(dte_rem[i])
        cal_dt = (start_date + timedelta(days=d_el)).isoformat()
        ext_val = float(extrinsics[i])
        tv_rem_pct = (ext_val / init_extrinsic * 100.0) if init_extrinsic > 1e-6 else 0.0
        if half_life_day is None and init_extrinsic > 1e-6 and tv_rem_pct <= 50.0:
            half_life_day = d_el

        cum_decay_sh = float(prices[i] - prices[0])
        cum_decay_dollars = sign * mult * cum_decay_sh
        daily_decay_dollars = sign * mult * float(daily_price_chg[i])
        pos_pnl_dollars = sign * mult * (float(prices[i]) - entry_px)

        schedule.append(
            {
                "day": d_el,
                "date": cal_dt,
                "dte_remaining": rem,
                "option_price": round(float(prices[i]), 4),
                "intrinsic": round(intrinsic, 4),
                "extrinsic": round(ext_val, 4),
                "time_value_remaining_pct": round(tv_rem_pct, 1),
                "daily_theta_bs": round(float(thetas_bs[i]), 4),
                "daily_decay_per_share": round(float(daily_price_chg[i]), 4),
                "daily_decay_dollars": round(daily_decay_dollars, 2),
                "cum_decay_per_share": round(cum_decay_sh, 4),
                "cum_decay_dollars": round(cum_decay_dollars, 2),
                "position_pnl_dollars": round(pos_pnl_dollars, 2),
                "delta": round(float(deltas[i]), 4),
                "gamma": round(float(gammas[i]), 6),
                "vega": round(float(vegas[i]), 4),
                "rho": round(float(rhos[i]), 4),
                "leverage": round(float(deltas[i]) * eval_spot / float(prices[i]), 2) if float(prices[i]) >= 0.02 else None,
            }
        )

    total_decay_sh = float(prices[-1] - prices[0])
    total_decay_dollars = sign * mult * total_decay_sh
    avg_daily_burn_dollars = total_decay_dollars / max(dte_total, 1)
    day0_theta_sh = float(thetas_bs[0])
    day0_theta_dollars = sign * mult * day0_theta_sh
    peak_idx = int(np.argmax(np.abs(daily_price_chg[1:]))) + 1 if dte_total >= 1 else 0
    peak_daily_burn_dollars = sign * mult * float(daily_price_chg[peak_idx])

    # Split total lifetime into 3 equal phases (Early / Mid / Final Acceleration)
    b1 = max(1, dte_total // 3)
    b2 = max(b1 + 1, (2 * dte_total) // 3) if dte_total >= 3 else dte_total
    phase_bounds = [(0, b1, "Early Phase"), (b1, b2, "Mid Phase"), (b2, dte_total, "Final Acceleration")]
    phases: list[dict[str, Any]] = []
    for s_i, e_i, p_name in phase_bounds:
        if e_i <= s_i:
            continue
        seg_chg_sh = float(prices[e_i] - prices[s_i])
        seg_dollars = sign * mult * seg_chg_sh
        seg_share_pct = (seg_chg_sh / total_decay_sh) * 100.0 if abs(total_decay_sh) > 1e-9 else 0.0
        phases.append(
            {
                "phase": p_name,
                "day_range": f"Day {s_i} → {e_i}",
                "dte_range": f"{dte_total - s_i} → {dte_total - e_i} DTE",
                "days": e_i - s_i,
                "decay_per_share": round(seg_chg_sh, 4),
                "decay_dollars": round(seg_dollars, 2),
                "avg_per_day_dollars": round(seg_dollars / max(e_i - s_i, 1), 2),
                "pct_of_total_decay": round(seg_share_pct, 1),
            }
        )

    return {
        "symbol": req.symbol.upper(),
        "option_type": req.option_type,
        "action": req.action,
        "qty": qty,
        "strike": strike,
        "eval_spot": round(eval_spot, 2),
        "eval_iv_pct": round(eval_iv * 100.0, 2),
        "dte_total": dte_total,
        "summary": {
            "initial_model_price": round(float(prices[0]), 2),
            "entry_premium": round(entry_px, 2),
            "expiration_price": round(float(prices[-1]), 2),
            "intrinsic_value": round(intrinsic, 2),
            "initial_extrinsic_value": round(init_extrinsic, 2),
            "day0_theta_per_share": round(day0_theta_sh, 4),
            "day0_theta_dollars": round(day0_theta_dollars, 2),
            "day0_rho_per_share": round(float(rhos[0]), 4),
            "day0_leverage": round(float(deltas[0]) * eval_spot / float(prices[0]), 2) if float(prices[0]) >= 0.02 else None,
            "total_theta_decay_per_share": round(total_decay_sh, 2),
            "total_theta_decay_dollars": round(total_decay_dollars, 2),
            "avg_daily_theta_dollars": round(avg_daily_burn_dollars, 2),
            "peak_daily_theta_dollars": round(peak_daily_burn_dollars, 2),
            "peak_theta_day": peak_idx,
            "peak_theta_dte_left": dte_total - peak_idx,
            "half_life_day": half_life_day,
            "half_life_dte_left": (dte_total - half_life_day) if half_life_day is not None else None,
        },
        "phases": phases,
        "schedule": schedule,
    }
