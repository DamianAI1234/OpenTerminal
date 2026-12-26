"""Real 24/7 CBOE Delayed Options JSON Provider with IV Surface, Greeks & Dealer Net GEX."""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
import requests
import yfinance as yf

from app.db.warehouse import WarehouseManager
from app.providers.market_derivatives_provider import (
    CBOE_VOL_INDEX_MAP,
    YFinanceMarketDerivativesProvider,
    compute_black_scholes_greeks,
    compute_contract_microstructure,
    compute_iv_rank_and_percentile,
    repair_implied_volatility_from_market,
)

OCC_PATTERN = re.compile(r"^([A-Z0-9^._-]+?)(\d{6})([CP])(\d{8})$")

CBOE_INDEX_MAP = {
    "^GSPC": "_SPX",
    "SPX": "_SPX",
    "^VIX": "_VIX",
    "VIX": "_VIX",
    "^NDX": "_NDX",
    "NDX": "_NDX",
    "^RUT": "_RUT",
    "RUT": "_RUT",
    "^OEX": "_OEX",
    "OEX": "_OEX",
    "^DJI": "_DJX",
    "DJX": "_DJX",
}

YF_INDEX_MAP = {
    "SPX": "^SPX",
    "^GSPC": "^SPX",
    "NDX": "^NDX",
    "RUT": "^RUT",
    "VIX": "^VIX",
    "OEX": "^OEX",
    "DJX": "^DJI",
}

BARS_SYMBOL_MAP = {
    "SPX": "^GSPC",
    "^SPX": "^GSPC",
    "NDX": "^NDX",
    "RUT": "^RUT",
    "VIX": "^VIX",
    "OEX": "^OEX",
    "DJX": "^DJI",
}


def _classify_expiration_kind(exp_iso: str, today: date) -> tuple[int, str]:
    exp_dt = pd.to_datetime(exp_iso).date()
    dte = max(0, (exp_dt - today).days)
    if dte <= 1:
        return dte, "0DTE"
    if dte >= 180:
        return dte, "LEAP"
    if 15 <= exp_dt.day <= 21 and exp_dt.weekday() == 4:
        return dte, "MO"
    return dte, "WK"


def parse_occ_symbol(occ: str) -> tuple[str, str, float] | None:
    """Parse OCC option code like SPY261218C00700000 -> ('2026-12-18', 'CALL', 700.0)."""
    m = OCC_PATTERN.match(occ.strip().upper())
    if not m:
        return None
    yymmdd = m.group(2)
    cp = "CALL" if m.group(3) == "C" else "PUT"
    strike = int(m.group(4)) / 1000.0
    exp_iso = f"20{yymmdd[0:2]}-{yymmdd[2:4]}-{yymmdd[4:6]}"
    return exp_iso, cp, strike


class CboeOptionsProvider:
    """Fetches real 24/7 delayed options chains, IV surfaces, and Greeks from CBOE CDN with yfinance fallback."""

    def __init__(self, warehouse: WarehouseManager, fallback_market: YFinanceMarketDerivativesProvider) -> None:
        self.warehouse = warehouse
        self.fallback_market = fallback_market
        self.http = requests.Session()
        self.http.headers.update(
            {
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
                "Accept": "application/json",
            }
        )
        self._mem_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._yf_exps_cache: dict[str, tuple[float, list[str]]] = {}
        self._bars_cache: dict[str, tuple[float, pd.DataFrame]] = {}

    def _get_cached_bars(self, symbol: str) -> pd.DataFrame:
        sym = symbol.upper()
        now = datetime.now(timezone.utc).timestamp()
        cached = self._bars_cache.get(sym)
        if cached and (now - cached[0]) < 120:
            return cached[1]
        df = self.fallback_market.fetch_ohlcv(sym, "1d", 380)
        self._bars_cache[sym] = (now, df)
        return df

    def _get_yf_expirations(self, symbol: str) -> list[str]:
        """Fetch full Yahoo Finance expiration list (including 2-3Y LEAPS) with 10m RAM cache."""
        yf_sym = YF_INDEX_MAP.get(symbol.upper(), symbol.upper())
        now = datetime.now(timezone.utc).timestamp()
        cached = self._yf_exps_cache.get(yf_sym)
        if cached and (now - cached[0]) < 600:
            return cached[1]
        try:
            exps = list(yf.Ticker(yf_sym).options or [])
            self._yf_exps_cache[yf_sym] = (now, exps)
            return exps
        except Exception:
            return []

    def _fetch_cboe_raw(self, symbol: str) -> dict[str, Any] | None:
        sym = symbol.upper()
        cboe_sym = CBOE_INDEX_MAP.get(sym, sym.replace("^", "_"))
        now = datetime.now(timezone.utc).timestamp()
        cached = self._mem_cache.get(cboe_sym)
        if cached and (now - cached[0]) < 120:
            return cached[1]

        urls = [f"https://cdn.cboe.com/api/global/delayed_quotes/options/{cboe_sym}.json"]
        if not cboe_sym.startswith("_") and sym in ("SPX", "VIX", "NDX", "RUT"):
            urls.insert(0, f"https://cdn.cboe.com/api/global/delayed_quotes/options/_{sym}.json")

        for url in urls:
            try:
                resp = self.http.get(url, timeout=8)
                if resp.status_code == 200:
                    payload = resp.json()
                    if payload.get("data", {}).get("options"):
                        self._mem_cache[cboe_sym] = (now, payload)
                        return payload
            except Exception:
                continue
        return None

    def get_full_options_analytics(
        self,
        symbol: str,
        expiration: str | None = None,
        risk_free_rate: float = 0.043,
    ) -> dict[str, Any]:
        sym = symbol.upper()
        yf_sym = YF_INDEX_MAP.get(sym, sym)
        bars_sym = BARS_SYMBOL_MAP.get(sym, sym)

        # Fetch CBOE chain, 1Y bars (for RV20 + 52W IVR/IVP), CBOE Vol Index (if mapped), and Yahoo LEAPS expirations in parallel!
        vol_idx_sym = CBOE_VOL_INDEX_MAP.get(sym)
        with ThreadPoolExecutor(max_workers=4) as pool:
            f_cboe = pool.submit(self._fetch_cboe_raw, sym)
            f_bars = pool.submit(self._get_cached_bars, bars_sym)
            f_yf_exps = pool.submit(self._get_yf_expirations, sym)
            f_vol_idx = (
                pool.submit(self._get_cached_bars, vol_idx_sym)
                if vol_idx_sym
                else None
            )
            payload = f_cboe.result()
            bars = f_bars.result()
            yf_exps_raw = f_yf_exps.result()
            vol_idx_bars = f_vol_idx.result() if f_vol_idx is not None else None

        if not payload:
            # Graceful fallback to yfinance provider (full LEAPS + wide strikes)
            fb = self.fallback_market.fetch_option_chain_analytics(yf_sym, expiration=expiration, risk_free_rate=risk_free_rate)
            fb["symbol"] = sym
            fb["source"] = "YFINANCE_LIVE"
            fb["iv_surface"] = []
            fb["zero_gamma_flip"] = fb["spot"]
            return fb

        data = payload["data"]
        spot = float(data.get("current_price") or data.get("close") or 0.0)
        if spot <= 0:
            spot = float(bars["close"].iloc[-1]) if not bars.empty else 500.0

        # Realized 20D vol for VRP + Wealthsimple-style underlying header OHLC/Change
        if len(bars) >= 22:
            rv_20d = float(np.log(bars["close"] / bars["close"].shift(1)).dropna().tail(20).std() * np.sqrt(252) * 100.0)
        else:
            rv_20d = 16.5

        prev_close = float(data.get("prev_day_close") or (bars["close"].iloc[-2] if len(bars) >= 2 else spot))
        day_open = float(data.get("open") or (bars["open"].iloc[-1] if not bars.empty else spot))
        day_high = float(data.get("high") or (bars["high"].iloc[-1] if not bars.empty else spot))
        day_low = float(data.get("low") or (bars["low"].iloc[-1] if not bars.empty else spot))
        spot_chg = round(spot - prev_close, 2)
        spot_chg_pct = round(((spot - prev_close) / prev_close) * 100.0, 2) if prev_close > 0 else 0.0

        rows: list[dict[str, Any]] = []
        today = date.today()
        for opt in data.get("options", []):
            parsed = parse_occ_symbol(str(opt.get("option", "")))
            if not parsed:
                continue
            exp_iso, cp, strike = parsed
            # Wide coverage (0.20x..3.0x spot) so deep ITM & far OTM LEAPS are all preserved
            if strike < spot * 0.20 or strike > spot * 3.00:
                continue
            bid = float(opt.get("bid") or 0.0)
            ask = float(opt.get("ask") or 0.0)
            last_px = float(opt.get("last_trade_price") or ((bid + ask) / 2.0 if ask > 0 else 0.0))
            mid_px = round((bid + ask) / 2.0, 2) if (bid > 0 and ask > 0) else round(last_px, 2)
            prev_opt_close = float(opt.get("prev_day_close") or 0.0)
            raw_pct_chg = opt.get("percent_change")
            if raw_pct_chg is not None:
                try:
                    chg_pct = float(raw_pct_chg)
                except Exception:
                    chg_pct = 0.0
            elif prev_opt_close > 0.005 and mid_px > 0:
                chg_pct = ((mid_px - prev_opt_close) / prev_opt_close) * 100.0
            else:
                chg_pct = 0.0
            iv = float(opt.get("iv") or 0.0)
            if iv > 5.0:
                iv = iv / 100.0
            oi = int(opt.get("open_interest") or 0)
            vol = int(opt.get("volume") or 0)
            rows.append(
                {
                    "expiration": exp_iso,
                    "option_type": cp,
                    "strike": strike,
                    "bid": bid,
                    "ask": ask,
                    "mid": mid_px,
                    "last": last_px,
                    "change_pct": round(chg_pct, 2),
                    "iv": iv if iv > 0.01 else np.nan,
                    "oi": oi,
                    "volume": vol,
                    "delta": opt.get("delta"),
                    "gamma": opt.get("gamma"),
                    "theta": opt.get("theta"),
                    "vega": opt.get("vega"),
                    "rho": opt.get("rho"),
                }
            )

        if not rows:
            fb = self.fallback_market.fetch_option_chain_analytics(yf_sym, expiration=expiration, risk_free_rate=risk_free_rate)
            fb["symbol"] = sym
            fb["source"] = "YFINANCE_LIVE"
            fb["iv_surface"] = []
            fb["zero_gamma_flip"] = fb["spot"]
            return fb

        all_df = pd.DataFrame(rows)
        cboe_exps = sorted([e for e in all_df["expiration"].unique() if e >= today.isoformat()])
        if not cboe_exps:
            cboe_exps = sorted(all_df["expiration"].unique())

        # Union with Yahoo Finance expirations so 1Y-3Y LEAPS (up to 1,095 DTE) are ALWAYS listed!
        yf_exps = [e for e in yf_exps_raw if e >= today.isoformat()]
        expirations = sorted(set(cboe_exps) | set(yf_exps)) or cboe_exps

        # Default to nearest expiration >= 2 days out (or first available) so weekly/daily traders & LEAP traders both start cleanly
        if expiration and expiration in expirations:
            chosen_exp = expiration
        else:
            chosen_exp = expirations[min(1, len(expirations) - 1)]

        # If user selected a far LEAP expiration present on Yahoo Finance but absent from CBOE JSON, fetch it seamlessly!
        if chosen_exp not in set(cboe_exps):
            fb = self.fallback_market.fetch_option_chain_analytics(yf_sym, expiration=chosen_exp, risk_free_rate=risk_free_rate)
            fb["symbol"] = sym
            fb["source"] = "CBOE + YF_LEAPS"
            fb["available_expirations"] = expirations
            fb["available_expirations_meta"] = [
                {"expiration": e, "dte": _classify_expiration_kind(e, today)[0], "kind": _classify_expiration_kind(e, today)[1]}
                for e in expirations
            ]
            fb["iv_surface"] = []
            fb["zero_gamma_flip"] = fb["spot"]
            return fb

        exp_dt = pd.to_datetime(chosen_exp).date()
        dte = max(0, (exp_dt - today).days)
        tte_years = max(dte, 0.5) / 365.0

        # Build Multi-Expiration IV Surface Matrix spanning near-term through LEAPS (up to 10 spaced expirations)
        moneyness_buckets = [0.90, 0.94, 0.97, 1.00, 1.03, 1.06, 1.10]
        iv_surface: list[dict[str, Any]] = []
        if len(cboe_exps) <= 10:
            surface_exps = cboe_exps
        else:
            idxs = sorted(set(np.linspace(0, len(cboe_exps) - 1, 10).round().astype(int).tolist()))
            surface_exps = [cboe_exps[i] for i in idxs]
        for exp_str in surface_exps:
            sub_e = all_df[all_df["expiration"] == exp_str]
            e_dte = max(0, (pd.to_datetime(exp_str).date() - today).days)
            pts: dict[str, Any] = {"expiration": exp_str, "dte": e_dte}
            for m_ratio in moneyness_buckets:
                target_k = spot * m_ratio
                # Prefer OTM puts below spot, OTM calls at/above spot for clean skew surface
                side_df = sub_e[sub_e["option_type"] == ("PUT" if m_ratio < 1.0 else "CALL")]
                if side_df.empty:
                    side_df = sub_e
                nearest = side_df.iloc[(side_df["strike"] - target_k).abs().argsort()[:1]]
                lbl = f"{int(round(m_ratio * 100))}%"
                iv_val = float(nearest["iv"].iloc[0]) if (not nearest.empty and pd.notna(nearest["iv"].iloc[0])) else np.nan
                pts[lbl] = round(iv_val * 100.0, 1) if np.isfinite(iv_val) and iv_val > 0.01 else None
            iv_surface.append(pts)

        # Keep full strike range for chosen expiration (UI lets user filter ±10%, ±25%, ±50%, or ALL!)
        sub = all_df[all_df["expiration"] == chosen_exp].copy()
        is_call_arr = (sub["option_type"] == "CALL").to_numpy()
        sub["iv"] = repair_implied_volatility_from_market(
            spot=spot,
            strikes=sub["strike"].to_numpy(),
            tte_years=tte_years,
            risk_free_rate=risk_free_rate,
            reported_iv=pd.to_numeric(sub["iv"], errors="coerce").to_numpy(dtype=float),
            bid=sub["bid"].to_numpy(),
            ask=sub["ask"].to_numpy(),
            last_price=sub["last"].to_numpy(),
            is_call=is_call_arr,
        )

        # Fill any missing or stale-zero Greeks via Black-Scholes
        bs = compute_black_scholes_greeks(
            spot=spot,
            strikes=sub["strike"].to_numpy(),
            tte_years=tte_years,
            risk_free_rate=risk_free_rate,
            iv=sub["iv"].to_numpy(),
            is_call=is_call_arr,
        )
        for gcol in ("delta", "gamma", "theta", "vega", "rho"):
            raw_g = pd.to_numeric(sub[gcol], errors="coerce")
            bs_s = pd.Series(bs[gcol], index=sub.index)
            if gcol in ("theta", "rho"):
                stale_zero = (raw_g == 0.0) & (bs_s.abs() >= 0.002)
                raw_g = raw_g.mask(stale_zero)
            sub[gcol] = raw_g.fillna(bs_s)

        sub["sign"] = np.where(sub["option_type"] == "CALL", 1.0, -1.0)
        sub["gex_notional"] = sub["sign"] * sub["oi"] * sub["gamma"] * 100.0 * (spot**2) * 0.01

        calls = sub[sub["option_type"] == "CALL"].set_index("strike")
        puts = sub[sub["option_type"] == "PUT"].set_index("strike")
        all_strikes = sorted(set(calls.index).union(set(puts.index)))

        chain_rows = []
        strike_profile = []
        for k in all_strikes:
            c = calls.loc[k] if k in calls.index else None
            p = puts.loc[k] if k in puts.index else None
            if isinstance(c, pd.DataFrame):
                c = c.iloc[0]
            if isinstance(p, pd.DataFrame):
                p = p.iloc[0]

            c_oi = int(c["oi"]) if c is not None else 0
            p_oi = int(p["oi"]) if p is not None else 0
            c_gex = float(c["gex_notional"]) if c is not None else 0.0
            p_gex = float(p["gex_notional"]) if p is not None else 0.0
            c_iv = round(float(c["iv"]) * 100.0, 2) if c is not None else None
            p_iv = round(float(p["iv"]) * 100.0, 2) if p is not None else None

            c_bid = round(float(c["bid"]), 2) if c is not None else None
            c_ask = round(float(c["ask"]), 2) if c is not None else None
            c_mid = round(float(c["mid"]), 2) if c is not None else None
            c_delta = round(float(c["delta"]), 3) if c is not None else None
            c_vol = int(c["volume"]) if c is not None else 0
            c_micro = compute_contract_microstructure(spot, c_delta, c_bid, c_ask, c_mid, c_vol, c_oi)

            p_bid = round(float(p["bid"]), 2) if p is not None else None
            p_ask = round(float(p["ask"]), 2) if p is not None else None
            p_mid = round(float(p["mid"]), 2) if p is not None else None
            p_delta = round(float(p["delta"]), 3) if p is not None else None
            p_vol = int(p["volume"]) if p is not None else 0
            p_micro = compute_contract_microstructure(spot, p_delta, p_bid, p_ask, p_mid, p_vol, p_oi)

            chain_rows.append(
                {
                    "strike": float(k),
                    "call_bid": c_bid,
                    "call_ask": c_ask,
                    "call_mid": c_mid,
                    "call_last": round(float(c["last"]), 2) if c is not None else None,
                    "call_spread": c_micro["spread"],
                    "call_spread_pct": c_micro["spread_pct"],
                    "call_lambda": c_micro["lambda"],
                    "call_vol_oi": c_micro["vol_oi"],
                    "call_change_pct": round(float(c["change_pct"]), 2) if c is not None else None,
                    "call_iv": c_iv,
                    "call_delta": c_delta,
                    "call_gamma": round(float(c["gamma"]), 5) if c is not None else None,
                    "call_theta": round(float(c["theta"]), 3) if c is not None else None,
                    "call_vega": round(float(c["vega"]), 3) if c is not None else None,
                    "call_rho": round(float(c["rho"]), 3) if c is not None else None,
                    "call_oi": c_oi,
                    "call_vol": c_vol,
                    "put_bid": p_bid,
                    "put_ask": p_ask,
                    "put_mid": p_mid,
                    "put_last": round(float(p["last"]), 2) if p is not None else None,
                    "put_spread": p_micro["spread"],
                    "put_spread_pct": p_micro["spread_pct"],
                    "put_lambda": p_micro["lambda"],
                    "put_vol_oi": p_micro["vol_oi"],
                    "put_change_pct": round(float(p["change_pct"]), 2) if p is not None else None,
                    "put_iv": p_iv,
                    "put_delta": p_delta,
                    "put_gamma": round(float(p["gamma"]), 5) if p is not None else None,
                    "put_theta": round(float(p["theta"]), 3) if p is not None else None,
                    "put_vega": round(float(p["vega"]), 3) if p is not None else None,
                    "put_rho": round(float(p["rho"]), 3) if p is not None else None,
                    "put_oi": p_oi,
                    "put_vol": p_vol,
                    "net_gex_m": round((c_gex + p_gex) / 1e6, 3),
                }
            )
            strike_profile.append(
                {
                    "strike": float(k),
                    "call_oi": c_oi,
                    "put_oi": p_oi,
                    "net_gex_m": round((c_gex + p_gex) / 1e6, 3),
                    "call_iv": c_iv,
                    "put_iv": p_iv,
                }
            )

        # Estimate Zero-Gamma Flip strike (where cumulative GEX crosses 0 near spot)
        zero_gamma_flip = spot
        cum = 0.0
        prev_cum = None
        for sp in strike_profile:
            cum += sp["net_gex_m"]
            if prev_cum is not None and ((prev_cum < 0 <= cum) or (prev_cum > 0 >= cum)):
                zero_gamma_flip = sp["strike"]
                break
            prev_cum = cum

        total_call_oi = int(calls["oi"].sum()) if not calls.empty else 0
        total_put_oi = int(puts["oi"].sum()) if not puts.empty else 0
        call_wall = float(calls["oi"].idxmax()) if not calls.empty else spot
        put_wall = float(puts["oi"].idxmax()) if not puts.empty else spot
        net_gex_total_m = round(float(sub["gex_notional"].sum()) / 1e6, 2)

        atm_iv = 20.0
        if not calls.empty:
            atm_k = min(calls.index, key=lambda x: abs(x - spot))
            row_atm = calls.loc[atm_k]
            if isinstance(row_atm, pd.DataFrame):
                row_atm = row_atm.iloc[0]
            atm_iv = round(float(row_atm["iv"]) * 100.0, 2)

        iv_regime = compute_iv_rank_and_percentile(self.warehouse, sym, atm_iv, rv_20d, bars, vol_idx_bars)

        exp_meta = [
            {
                "expiration": e,
                "dte": _classify_expiration_kind(e, today)[0],
                "kind": _classify_expiration_kind(e, today)[1],
            }
            for e in expirations
        ]
        exp_move_dollars = round(spot * (atm_iv / 100.0) * float(np.sqrt(max(dte, 0.5) / 365.0)), 2)
        exp_move_pct = round((exp_move_dollars / max(spot, 1e-6)) * 100.0, 2)

        return {
            "source": "CBOE_LIVE_DELAYED",
            "symbol": sym,
            "spot": round(spot, 2),
            "spot_change": spot_chg,
            "spot_change_pct": spot_chg_pct,
            "day_open": round(day_open, 2),
            "day_high": round(day_high, 2),
            "day_low": round(day_low, 2),
            "prev_close": round(prev_close, 2),
            "expiration": chosen_exp,
            "dte": dte,
            "available_expirations": expirations,
            "available_expirations_meta": exp_meta,
            "expected_move_dollars": exp_move_dollars,
            "expected_move_pct": exp_move_pct,
            "zero_gamma_flip": round(zero_gamma_flip, 2),
            "summary": {
                "atm_iv_pct": atm_iv,
                "realized_vol_20d_pct": round(rv_20d, 2),
                "variance_risk_premium_pct": round(atm_iv - rv_20d, 2),
                **iv_regime,
                "put_call_oi_ratio": round(total_put_oi / max(total_call_oi, 1), 3),
                "total_call_oi": total_call_oi,
                "total_put_oi": total_put_oi,
                "call_wall_strike": call_wall,
                "put_wall_strike": put_wall,
                "net_gex_total_m": net_gex_total_m,
                "gamma_regime": "POSITIVE_GAMMA_PIN" if net_gex_total_m >= 0 else "NEGATIVE_GAMMA_ACCELERATION",
            },
            "iv_surface": iv_surface,
            "chain": chain_rows,
            "strike_profile": strike_profile,
        }
