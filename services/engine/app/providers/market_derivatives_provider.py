"""Multi-Asset Live & Historical Market Data + Options/Derivatives Greeks & Net GEX Provider."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
import threading
from typing import Any

import numpy as np
import pandas as pd
import yfinance as yf
from scipy.stats import norm

from app.db.warehouse import WarehouseManager
from app.providers.base import DerivativesProvider, MarketDataProvider

# yfinance.download() mutates module-global shared dicts and is NOT thread-safe across concurrent calls
YF_DOWNLOAD_LOCK = threading.Lock()


ASSET_CATALOG: dict[str, list[dict[str, str]]] = {
    "EQUITIES": [
        {"symbol": "SPY", "name": "SPDR S&P 500 ETF", "group": "US Core"},
        {"symbol": "QQQ", "name": "Invesco Nasdaq 100 ETF", "group": "US Core"},
        {"symbol": "IWM", "name": "iShares Russell 2000 ETF", "group": "US Core"},
        {"symbol": "DIA", "name": "SPDR Dow Jones ETF", "group": "US Core"},
        {"symbol": "NVDA", "name": "NVIDIA Corp.", "group": "Mega Cap"},
        {"symbol": "AAPL", "name": "Apple Inc.", "group": "Mega Cap"},
        {"symbol": "MSFT", "name": "Microsoft Corp.", "group": "Mega Cap"},
        {"symbol": "AMZN", "name": "Amazon.com Inc.", "group": "Mega Cap"},
        {"symbol": "GOOGL", "name": "Alphabet Inc.", "group": "Mega Cap"},
        {"symbol": "META", "name": "Meta Platforms Inc.", "group": "Mega Cap"},
        {"symbol": "TSLA", "name": "Tesla Inc.", "group": "Mega Cap"},
        {"symbol": "JPM", "name": "JPMorgan Chase & Co.", "group": "Financials"},
        {"symbol": "GS", "name": "Goldman Sachs Group", "group": "Financials"},
    ],
    "WEI": [
        {"symbol": "^GSPC", "name": "S&P 500 Index", "group": "Americas"},
        {"symbol": "^NDX", "name": "Nasdaq 100 Index", "group": "Americas"},
        {"symbol": "^DJI", "name": "Dow Jones Industrial", "group": "Americas"},
        {"symbol": "^RUT", "name": "Russell 2000 Index", "group": "Americas"},
        {"symbol": "^FTSE", "name": "FTSE 100 (UK)", "group": "EMEA"},
        {"symbol": "^GDAXI", "name": "DAX Performance (DE)", "group": "EMEA"},
        {"symbol": "^N225", "name": "Nikkei 225 (JP)", "group": "APAC"},
        {"symbol": "^HSI", "name": "Hang Seng Index (HK)", "group": "APAC"},
    ],
    "FX": [
        {"symbol": "DX-Y.NYB", "name": "US Dollar Index (DXY)", "group": "USD"},
        {"symbol": "EURUSD=X", "name": "EUR / USD Spot", "group": "G10"},
        {"symbol": "USDJPY=X", "name": "USD / JPY Spot", "group": "G10"},
        {"symbol": "GBPUSD=X", "name": "GBP / USD Spot", "group": "G10"},
        {"symbol": "USDCHF=X", "name": "USD / CHF Spot", "group": "G10"},
        {"symbol": "AUDUSD=X", "name": "AUD / USD Spot", "group": "G10"},
        {"symbol": "USDCAD=X", "name": "USD / CAD Spot", "group": "G10"},
        {"symbol": "USDCNH=X", "name": "USD / Offshore CNH", "group": "EM"},
    ],
    "FUTURES": [
        {"symbol": "ES=F", "name": "E-Mini S&P 500 Future", "group": "Equity Index"},
        {"symbol": "NQ=F", "name": "E-Mini Nasdaq 100 Future", "group": "Equity Index"},
        {"symbol": "RTY=F", "name": "E-Mini Russell 2000 Future", "group": "Equity Index"},
        {"symbol": "ZN=F", "name": "US 10Y T-Note Future", "group": "Rates"},
        {"symbol": "ZB=F", "name": "US 30Y T-Bond Future", "group": "Rates"},
        {"symbol": "ZT=F", "name": "US 2Y T-Note Future", "group": "Rates"},
        {"symbol": "ZQ=F", "name": "30-Day Fed Funds Future", "group": "Rates"},
        {"symbol": "CL=F", "name": "WTI Crude Oil Future", "group": "Energy"},
        {"symbol": "GC=F", "name": "COMEX Gold Future", "group": "Metals"},
        {"symbol": "SI=F", "name": "COMEX Silver Future", "group": "Metals"},
        {"symbol": "HG=F", "name": "COMEX Copper Future", "group": "Metals"},
    ],
    "CREDIT_RATES_ETFS": [
        {"symbol": "HYG", "name": "iShares iBoxx High Yield Corp Bond", "group": "Credit"},
        {"symbol": "LQD", "name": "iShares iBoxx Inv Grade Corp Bond", "group": "Credit"},
        {"symbol": "TLT", "name": "iShares 20+ Year Treasury Bond", "group": "Rates"},
        {"symbol": "IEF", "name": "iShares 7-10 Year Treasury Bond", "group": "Rates"},
        {"symbol": "TIP", "name": "iShares TIPS Bond ETF", "group": "Inflation"},
    ],
    "VOLATILITY": [
        {"symbol": "^VIX9D", "name": "CBOE 9-Day Volatility", "group": "Term Structure"},
        {"symbol": "^VIX", "name": "CBOE 30-Day Volatility (VIX)", "group": "Term Structure"},
        {"symbol": "^VIX3M", "name": "CBOE 3-Month Volatility", "group": "Term Structure"},
        {"symbol": "^VIX6M", "name": "CBOE 6-Month Volatility", "group": "Term Structure"},
        {"symbol": "^VVIX", "name": "CBOE Vol-of-Vol Index", "group": "Tail Risk"},
        {"symbol": "^SKEW", "name": "CBOE SKEW Tail Index", "group": "Tail Risk"},
    ],
}


def compute_black_scholes_greeks(
    spot: float,
    strikes: np.ndarray,
    tte_years: float,
    risk_free_rate: float,
    iv: np.ndarray,
    is_call: np.ndarray,
) -> dict[str, np.ndarray]:
    """Vectorized Black-Scholes Greeks (Delta, Gamma, Theta/day, Vega/1% IV)."""
    t = max(float(tte_years), 1.0 / 365.0)
    s = max(float(spot), 1e-4)
    k = np.maximum(strikes.astype(float), 1e-4)
    sigma = np.clip(iv.astype(float), 0.02, 5.0)
    r = float(risk_free_rate)

    sqrt_t = np.sqrt(t)
    d1 = (np.log(s / k) + (r + 0.5 * sigma**2) * t) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t

    pdf_d1 = norm.pdf(d1)
    cdf_d1 = norm.cdf(d1)
    cdf_neg_d1 = norm.cdf(-d1)

    delta = np.where(is_call, cdf_d1, cdf_d1 - 1.0)
    gamma = pdf_d1 / (s * sigma * sqrt_t)
    vega = (s * pdf_d1 * sqrt_t) / 100.0  # per 1 vol point

    call_theta = (-(s * pdf_d1 * sigma) / (2.0 * sqrt_t) - r * k * np.exp(-r * t) * norm.cdf(d2)) / 365.0
    put_theta = (-(s * pdf_d1 * sigma) / (2.0 * sqrt_t) + r * k * np.exp(-r * t) * norm.cdf(-d2)) / 365.0
    theta = np.where(is_call, call_theta, put_theta)

    # Rho: option price change per +1.0% (+0.01) move in risk-free interest rate
    disc_kt = k * t * np.exp(-r * t)
    call_rho = (disc_kt * norm.cdf(d2)) / 100.0
    put_rho = (-disc_kt * norm.cdf(-d2)) / 100.0
    rho = np.where(is_call, call_rho, put_rho)

    return {
        "delta": np.round(delta, 4),
        "gamma": np.round(gamma, 6),
        "theta": np.round(theta, 4),
        "vega": np.round(vega, 4),
        "rho": np.round(rho, 4),
    }


CBOE_VOL_INDEX_MAP: dict[str, str] = {
    "SPY": "^VIX",
    "SPX": "^VIX",
    "^GSPC": "^VIX",
    "QQQ": "^VXN",
    "NDX": "^VXN",
    "^NDX": "^VXN",
    "IWM": "^RVX",
    "RUT": "^RVX",
    "^RUT": "^RVX",
    "DIA": "^VXD",
    "GLD": "^GVZ",
    "USO": "^OVX",
    "AAPL": "^VXAPL",
    "AMZN": "^VXAZN",
    "GOOGL": "^VXGOG",
    "GOOG": "^VXGOG",
    "IBM": "^VXIBM",
    "GS": "^VXGS",
}


def compute_contract_microstructure(
    spot: float,
    delta: float | None,
    bid: float | None,
    ask: float | None,
    mid: float | None,
    volume: int,
    oi: int,
) -> dict[str, float | None]:
    """Compute Bid-Ask Spread ($ and %), Leverage / Elasticity (Lambda = Delta * S / Mid), and Vol/OI ratio."""
    spread_d: float | None = None
    spread_pct: float | None = None
    if bid is not None and ask is not None and bid > 0 and ask >= bid:
        spread_d = round(float(ask - bid), 2)
        denom = mid if (mid is not None and mid > 0) else (bid + ask) / 2.0
        if denom > 0:
            spread_pct = round((spread_d / denom) * 100.0, 1)

    lam: float | None = None
    if delta is not None and mid is not None and np.isfinite(delta) and np.isfinite(mid) and mid >= 0.02 and spot > 0:
        lam = round(float(delta) * (float(spot) / float(mid)), 2)

    vol_oi = round(float(volume) / float(oi), 2) if oi > 0 else None
    return {
        "spread": spread_d,
        "spread_pct": spread_pct,
        "lambda": lam,
        "vol_oi": vol_oi,
    }


def compute_iv_rank_and_percentile(
    warehouse: WarehouseManager,
    symbol: str,
    current_atm_iv_pct: float,
    rv_20d_pct: float,
    bars_1y: pd.DataFrame,
    vol_index_bars: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """
    3-tier 52-week IV Rank & IV Percentile calculator:
      1) Exact CBOE 52W Volatility Index (VIX/VXN/RVX/VXAPL/etc.) when mapped & populated
      2) Accumulated DuckDB iv_history (>= 30 trading days)
      3) 52W rolling 20D Realized Volatility distribution from 1Y OHLCV bars (immediate for all 500+ tickers)
    """
    sym = symbol.strip().upper()
    cur_iv = float(current_atm_iv_pct) if np.isfinite(current_atm_iv_pct) and current_atm_iv_pct > 0 else 20.0
    today_iso = date.today().isoformat()

    try:
        warehouse.upsert_iv_history(sym, today_iso, cur_iv, rv_20d_pct)
    except Exception:
        pass

    series: np.ndarray | None = None
    source_label = "52W HV-BAND"
    vol_idx_sym = CBOE_VOL_INDEX_MAP.get(sym)

    # Tier 1: Exact CBOE 52W Implied Volatility Index
    if vol_idx_sym and vol_index_bars is not None and not vol_index_bars.empty and "close" in vol_index_bars.columns:
        vals = pd.to_numeric(vol_index_bars["close"], errors="coerce").dropna().tail(252).to_numpy(dtype=float)
        vals = vals[np.isfinite(vals) & (vals > 1.0)]
        if len(vals) >= 40:
            series = vals
            source_label = f"52W {vol_idx_sym.lstrip('^')}"

    # Tier 2: Accumulated DuckDB historical ATM IV snapshots
    if series is None:
        try:
            hist = warehouse.get_iv_history(sym, limit=252)
            if len(hist) >= 30:
                series = np.asarray(hist, dtype=float)
                source_label = "52W IV HIST"
        except Exception:
            pass

    # Tier 3: 52W rolling 20D realized volatility distribution from 1Y daily closes
    if series is None and bars_1y is not None and len(bars_1y) >= 35 and "close" in bars_1y.columns:
        closes = pd.to_numeric(bars_1y["close"], errors="coerce").dropna()
        log_ret = np.log(closes / closes.shift(1)).dropna()
        rv_roll = (log_ret.rolling(20).std() * np.sqrt(252.0) * 100.0).dropna().tail(252).to_numpy(dtype=float)
        rv_roll = rv_roll[np.isfinite(rv_roll) & (rv_roll > 1.0)]
        if len(rv_roll) >= 20:
            series = rv_roll
            source_label = "52W HV-BAND"

    if series is None or len(series) < 5:
        return {
            "iv_rank_pct": 50.0,
            "iv_percentile_pct": 50.0,
            "iv_52w_low": round(cur_iv, 1),
            "iv_52w_high": round(cur_iv, 1),
            "iv_rank_source": "SNAPSHOT",
            "iv_obs_count": 1,
        }

    low = float(np.min(series))
    high = float(np.max(series))
    span = max(high - low, 1e-6)
    iv_rank = float(np.clip(((cur_iv - low) / span) * 100.0, 0.0, 100.0))
    iv_pct = float(np.mean(series < cur_iv) * 100.0)
    return {
        "iv_rank_pct": round(iv_rank, 1),
        "iv_percentile_pct": round(iv_pct, 1),
        "iv_52w_low": round(low, 1),
        "iv_52w_high": round(high, 1),
        "iv_rank_source": source_label,
        "iv_obs_count": int(len(series)),
    }


def _bs_price_vectorized(
    spot: float,
    strikes: np.ndarray,
    tte_years: float,
    risk_free_rate: float,
    sigma: np.ndarray,
    is_call: np.ndarray,
) -> np.ndarray:
    t = max(float(tte_years), 1.0 / 365.0)
    s = max(float(spot), 1e-4)
    k = np.maximum(strikes.astype(float), 1e-4)
    sig = np.clip(sigma.astype(float), 0.01, 5.0)
    sqrt_t = np.sqrt(t)
    d1 = (np.log(s / k) + (risk_free_rate + 0.5 * sig**2) * t) / (sig * sqrt_t)
    d2 = d1 - sig * sqrt_t
    disc_k = k * np.exp(-risk_free_rate * t)
    call_px = np.maximum(0.0, s * norm.cdf(d1) - disc_k * norm.cdf(d2))
    put_px = np.maximum(0.0, disc_k * norm.cdf(-d2) - s * norm.cdf(-d1))
    return np.where(is_call, call_px, put_px)


def repair_implied_volatility_from_market(
    spot: float,
    strikes: np.ndarray,
    tte_years: float,
    risk_free_rate: float,
    reported_iv: np.ndarray,
    bid: np.ndarray,
    ask: np.ndarray,
    last_price: np.ndarray,
    is_call: np.ndarray,
    fallback_iv: float = 0.25,
) -> np.ndarray:
    """
    Sanitize missing or wildly corrupted provider IVs (common on Yahoo LEAPS & after-hours chains)
    by solving exact Black-Scholes IV from live bid/ask mid prices via vectorized bisection.
    """
    n = len(strikes)
    if n == 0:
        return np.array([], dtype=float)

    s = max(float(spot), 1e-4)
    k = np.maximum(np.asarray(strikes, dtype=float), 1e-4)
    t = max(float(tte_years), 1.0 / 365.0)
    rep = np.asarray(reported_iv, dtype=float).copy()
    bid_a = np.asarray(bid, dtype=float)
    ask_a = np.asarray(ask, dtype=float)
    last_a = np.asarray(last_price, dtype=float)
    call_a = np.asarray(is_call, dtype=bool)

    two_sided = (bid_a > 0.0) & (ask_a > 0.0) & (ask_a >= bid_a)
    mid = np.where(two_sided, 0.5 * (bid_a + ask_a), np.where(last_a > 0.0, last_a, 0.0))
    intrinsic = np.where(call_a, np.maximum(s - k, 0.0), np.maximum(k - s, 0.0))
    # Lower European no-arbitrage bound for solvable positive IV
    disc_k = k * np.exp(-risk_free_rate * t)
    eur_floor = np.where(call_a, np.maximum(s - disc_k, 0.0), np.maximum(disc_k - s, 0.0))

    finite_rep = np.isfinite(rep) & (rep > 0.02) & (rep <= 2.5)
    safe_rep = np.where(finite_rep, rep, fallback_iv)
    model_px_at_rep = _bs_price_vectorized(s, k, t, risk_free_rate, safe_rep, call_a)
    rel_err = np.abs(model_px_at_rep - mid) / np.maximum(mid, 0.15)

    # Repair rows with missing/extreme IV OR live two-sided quotes whose reported IV contradicts the mid price (>25% off)
    solvable = (mid > np.maximum(intrinsic, eur_floor) + 0.02) & (mid < np.where(call_a, s, k))
    needs_solve = solvable & ((~finite_rep) | (two_sided & (rel_err > 0.25)))

    out = rep.copy()
    if np.any(needs_solve):
        idx = np.where(needs_solve)[0]
        lo = np.full(len(idx), 0.01, dtype=float)
        hi = np.full(len(idx), 4.0, dtype=float)
        target = mid[idx]
        k_sub = k[idx]
        c_sub = call_a[idx]
        for _ in range(40):
            m = 0.5 * (lo + hi)
            px = _bs_price_vectorized(s, k_sub, t, risk_free_rate, m, c_sub)
            lo = np.where(px < target, m, lo)
            hi = np.where(px >= target, m, hi)
        solved = 0.5 * (lo + hi)
        check_px = _bs_price_vectorized(s, k_sub, t, risk_free_rate, solved, c_sub)
        good_fit = np.abs(check_px - target) / np.maximum(target, 0.15) <= 0.08
        out[idx[good_fit]] = solved[good_fit]

    # Fill any still-missing/invalid IVs using the chain's real median valid IV (not hardcoded 20%)
    valid_mask = np.isfinite(out) & (out > 0.02) & (out <= 3.5)
    chain_med = float(np.median(out[valid_mask])) if np.any(valid_mask) else fallback_iv
    out = np.where(valid_mask, out, chain_med)
    return np.clip(out, 0.02, 4.0)


class YFinanceMarketDerivativesProvider(MarketDataProvider, DerivativesProvider):
    provider_name = "yfinance_core"

    def __init__(self, warehouse: WarehouseManager) -> None:
        self.warehouse = warehouse

    def _yf_interval_and_period(self, timeframe: str, lookback_days: int) -> tuple[str, str]:
        tf = timeframe.lower()
        if tf == "1m":
            return "1m", "5d"
        if tf == "5m":
            return "5m", "30d"
        if tf == "15m":
            return "15m", "60d"
        if tf == "1h":
            return "1h", f"{min(lookback_days, 720)}d"
        if tf == "1w":
            return "1wk", "10y"
        if lookback_days > 1825:
            return "1d", "10y"
        if lookback_days > 730:
            return "1d", "5y"
        return "1d", "2y"

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str = "1d",
        lookback_days: int = 3650,
        force: bool = False,
    ) -> pd.DataFrame:
        sym = symbol.upper()
        watermark_key = f"ohlcv:{sym}:{timeframe}"
        ttl_sec = 90 if timeframe in ("1m", "5m", "15m") else (300 if timeframe == "1h" else 1800)
        cached = self.warehouse.get_ohlcv(sym, timeframe=timeframe)
        if not force and not cached.empty and len(cached) >= 20:
            now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
            cached_span_days = (now_utc - pd.to_datetime(cached["ts"].min())).days
            # Ensure a short-lookback fetch (e.g., Options 120d) cannot poison a long-lookback request (e.g., Ratios 10Y)
            req_span_days = min(max(0, lookback_days - 45), 3400) if timeframe in ("1d", "1w") else 0
            span_sufficient = cached_span_days >= req_span_days
            if span_sufficient and self.warehouse.is_synced_within(watermark_key, ttl_sec):
                start_cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
                sliced = cached[pd.to_datetime(cached["ts"]) >= pd.to_datetime(start_cutoff)]
                return sliced if not sliced.empty else cached
            last_ts = pd.to_datetime(cached["ts"].max())
            # Weekends/holidays: daily bars from last 4 days are already fresh until next market session
            if span_sufficient and timeframe in ("1d", "1w") and (now_utc - last_ts).days <= 3 and now_utc.weekday() >= 5:
                self.warehouse.mark_synced(watermark_key)
                start_cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
                sliced = cached[pd.to_datetime(cached["ts"]) >= pd.to_datetime(start_cutoff)]
                return sliced if not sliced.empty else cached

        interval, period = self._yf_interval_and_period(timeframe, lookback_days)
        try:
            ticker = yf.Ticker(sym)
            hist = ticker.history(period=period, interval=interval, auto_adjust=True)
            if hist is not None and not hist.empty:
                hist = hist.reset_index()
                ts_col = "Datetime" if "Datetime" in hist.columns else "Date"
                out = pd.DataFrame(
                    {
                        "ts": pd.to_datetime(hist[ts_col], utc=True).dt.tz_localize(None),
                        "open": hist["Open"].astype(float),
                        "high": hist["High"].astype(float),
                        "low": hist["Low"].astype(float),
                        "close": hist["Close"].astype(float),
                        "volume": hist.get("Volume", pd.Series(0.0, index=hist.index)).fillna(0.0).astype(float),
                    }
                )
                self.warehouse.upsert_ohlcv(sym, timeframe, out)
                self.warehouse.mark_synced(watermark_key)
                start_cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
                return self.warehouse.get_ohlcv(sym, timeframe=timeframe, start_ts=start_cutoff)
        except Exception:
            pass

        self.warehouse.mark_synced(watermark_key)
        return cached

    def fetch_ohlcv_many(
        self,
        symbols: list[str],
        timeframe: str = "1d",
        lookback_days: int = 1825,
    ) -> dict[str, pd.DataFrame]:
        uniq = list(dict.fromkeys([s.upper() for s in symbols if s]))
        if not uniq:
            return {}
        with ThreadPoolExecutor(max_workers=min(8, len(uniq))) as pool:
            dfs = list(pool.map(lambda s: self.fetch_ohlcv(s, timeframe=timeframe, lookback_days=lookback_days), uniq))
        return dict(zip(uniq, dfs))

    def fetch_watchlist_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        from app.providers.fast_quotes import SHARED_FAST_QUOTES

        clean_syms = list(dict.fromkeys([s.upper() for s in symbols if s]))
        if not clean_syms:
            return []

        name_map = {
            item["symbol"]: (item["name"], cat, item["group"])
            for cat, items in ASSET_CATALOG.items()
            for item in items
        }

        qmap = SHARED_FAST_QUOTES.fetch_quotes_batch(clean_syms, force=False, range_str="1mo")
        quotes: list[dict[str, Any]] = []
        for sym in clean_syms:
            q = qmap.get(sym)
            if q:
                meta_name, cat, grp = name_map.get(sym, (sym, "CUSTOM", "Custom"))
                quotes.append(
                    {
                        "symbol": sym,
                        "name": meta_name,
                        "category": cat,
                        "group": grp,
                        "price": q["last"],
                        "change": q["chg"],
                        "change_pct": q["chg_pct"],
                        "high": q.get("high", q["last"]),
                        "low": q.get("low", q["last"]),
                        "volume": q["volume"],
                    }
                )
                continue

            cached = self.warehouse.get_ohlcv(sym, timeframe="1d", limit=5)
            if cached.empty:
                continue
            closes = cached["close"].dropna()
            if closes.empty:
                continue
            last_close = float(closes.iloc[-1])
            if not np.isfinite(last_close) or last_close <= 0:
                continue
            prev_raw = float(closes.iloc[-2]) if len(closes) > 1 else last_close
            prev_close = prev_raw if (np.isfinite(prev_raw) and prev_raw > 0) else last_close
            chg = last_close - prev_close
            chg_pct = (chg / prev_close * 100.0) if prev_close else 0.0
            raw_high = float(cached["high"].iloc[-1])
            raw_low = float(cached["low"].iloc[-1])
            raw_vol = float(cached["volume"].iloc[-1])
            safe_high = raw_high if np.isfinite(raw_high) else last_close
            safe_low = raw_low if np.isfinite(raw_low) else last_close
            safe_vol = raw_vol if np.isfinite(raw_vol) else 0.0
            meta_name, cat, grp = name_map.get(sym, (sym, "CUSTOM", "Custom"))
            quotes.append(
                {
                    "symbol": sym,
                    "name": meta_name,
                    "category": cat,
                    "group": grp,
                    "price": round(last_close, 4 if "=X" in sym else 2),
                    "change": round(chg, 4 if "=X" in sym else 2),
                    "change_pct": round(chg_pct, 2),
                    "high": round(safe_high, 4 if "=X" in sym else 2),
                    "low": round(safe_low, 4 if "=X" in sym else 2),
                    "volume": safe_vol,
                }
            )
        return quotes

    def fetch_option_chain_analytics(
        self,
        symbol: str,
        expiration: str | None = None,
        risk_free_rate: float = 0.043,
    ) -> dict[str, Any]:
        sym = symbol.upper()
        bars = self.fetch_ohlcv(sym, timeframe="1d", lookback_days=380)
        vol_idx_sym = CBOE_VOL_INDEX_MAP.get(sym)
        vol_idx_bars = self.fetch_ohlcv(vol_idx_sym, timeframe="1d", lookback_days=380) if vol_idx_sym else None
        spot = float(bars["close"].iloc[-1]) if not bars.empty else 500.0

        # Compute 20D annualized realized volatility for Variance Risk Premium (IV - RV)
        if len(bars) >= 22:
            log_ret = np.log(bars["close"] / bars["close"].shift(1)).dropna()
            rv_20d = float(log_ret.tail(20).std() * np.sqrt(252) * 100.0)
        else:
            rv_20d = 16.0

        tkr = yf.Ticker(sym)
        expirations: list[str] = []
        calls_raw = pd.DataFrame()
        puts_raw = pd.DataFrame()
        chosen_exp = expiration

        try:
            expirations = list(tkr.options or [])
            if expirations:
                if not chosen_exp or chosen_exp not in expirations:
                    # Pick nearest expiration at least 3 days out if available
                    today_str = date.today().isoformat()
                    valid = [e for e in expirations if e >= today_str]
                    chosen_exp = valid[min(1, len(valid) - 1)] if valid else expirations[0]
                chain = tkr.option_chain(chosen_exp)
                calls_raw = chain.calls.copy()
                puts_raw = chain.puts.copy()
        except Exception:
            expirations = []

        if calls_raw.empty or puts_raw.empty:
            # Deterministic synthetic BSM fallback if ticker lacks listed options (e.g., FX/Futures) or offline
            chosen_exp = chosen_exp or (date.today() + timedelta(days=21)).isoformat()
            expirations = expirations or [chosen_exp]
            safe_spot = max(spot, 0.05)
            if safe_spot < 5.0:
                step = max(0.01, round(safe_spot * 0.02, 4))
                lo_k = round(safe_spot * 0.88, 4)
                hi_k = round(safe_spot * 1.12, 4)
            elif safe_spot < 25.0:
                step = 0.5
                lo_k = round(safe_spot * 0.88 * 2) / 2.0
                hi_k = round(safe_spot * 1.12 * 2) / 2.0
            else:
                step = max(1.0, round(safe_spot * 0.01, 0))
                lo_k = round(safe_spot * 0.88)
                hi_k = round(safe_spot * 1.12)
            strikes = np.arange(max(step, lo_k), hi_k + step, step)
            strikes = strikes[strikes > 0]
            if len(strikes) == 0:
                strikes = np.array([safe_spot])
            moneyness = (strikes - safe_spot) / safe_spot
            skew_iv = np.clip(0.18 - 0.35 * moneyness + 0.8 * (moneyness**2), 0.09, 0.75)
            calls_raw = pd.DataFrame(
                {
                    "strike": strikes,
                    "bid": np.maximum(0.05, spot - strikes + spot * 0.015),
                    "ask": np.maximum(0.10, spot - strikes + spot * 0.017),
                    "lastPrice": np.maximum(0.08, spot - strikes + spot * 0.016),
                    "impliedVolatility": skew_iv,
                    "openInterest": (np.exp(-((moneyness / 0.05) ** 2)) * 18000).astype(int),
                    "volume": (np.exp(-((moneyness / 0.04) ** 2)) * 6500).astype(int),
                }
            )
            puts_raw = pd.DataFrame(
                {
                    "strike": strikes,
                    "bid": np.maximum(0.05, strikes - spot + spot * 0.015),
                    "ask": np.maximum(0.10, strikes - spot + spot * 0.017),
                    "lastPrice": np.maximum(0.08, strikes - spot + spot * 0.016),
                    "impliedVolatility": skew_iv + 0.015,
                    "openInterest": (np.exp(-(((moneyness + 0.02) / 0.05) ** 2)) * 21000).astype(int),
                    "volume": (np.exp(-(((moneyness + 0.02) / 0.04) ** 2)) * 7200).astype(int),
                }
            )

        exp_dt = pd.to_datetime(chosen_exp).date()
        dte = max(0, (exp_dt - date.today()).days)
        tte_years = max(dte, 0.5) / 365.0

        def _enrich(df: pd.DataFrame, is_call_flag: bool) -> pd.DataFrame:
            work = df.copy()
            # Keep deep ITM through far OTM strikes (0.20x..3.0x spot) so LEAPS & wide spreads are all available!
            work = work[(work["strike"] >= spot * 0.20) & (work["strike"] <= spot * 3.00)].copy()
            if work.empty:
                work = df.copy()
            work["openInterest"] = pd.to_numeric(work.get("openInterest", 0), errors="coerce").fillna(0).astype(int)
            work["volume"] = pd.to_numeric(work.get("volume", 0), errors="coerce").fillna(0).astype(int)
            work["bid"] = pd.to_numeric(work.get("bid", 0.0), errors="coerce").fillna(0.0)
            work["ask"] = pd.to_numeric(work.get("ask", 0.0), errors="coerce").fillna(0.0)
            work["lastPrice"] = pd.to_numeric(work.get("lastPrice", 0.0), errors="coerce").fillna(0.0)
            if "percentChange" in work.columns:
                work["percentChange"] = pd.to_numeric(work["percentChange"], errors="coerce").fillna(0.0)
            else:
                work["percentChange"] = 0.0
            raw_iv = pd.to_numeric(work.get("impliedVolatility", np.nan), errors="coerce").to_numpy(dtype=float)
            work["impliedVolatility"] = repair_implied_volatility_from_market(
                spot=spot,
                strikes=work["strike"].to_numpy(),
                tte_years=max(tte_years, 1.0 / 365.0),
                risk_free_rate=risk_free_rate,
                reported_iv=raw_iv,
                bid=work["bid"].to_numpy(),
                ask=work["ask"].to_numpy(),
                last_price=work["lastPrice"].to_numpy(),
                is_call=np.full(len(work), is_call_flag),
            )
            greeks = compute_black_scholes_greeks(
                spot=spot,
                strikes=work["strike"].to_numpy(),
                tte_years=max(tte_years, 1.0 / 365.0),
                risk_free_rate=risk_free_rate,
                iv=work["impliedVolatility"].to_numpy(),
                is_call=np.full(len(work), is_call_flag),
            )
            for k, arr in greeks.items():
                work[k] = arr
            # Dealer GEX convention: +Call OI * Gamma * 100 * S^2 * 0.01, -Put OI * Gamma * 100 * S^2 * 0.01
            sign = 1.0 if is_call_flag else -1.0
            work["gex_notional"] = sign * work["openInterest"] * work["gamma"] * 100.0 * (spot**2) * 0.01
            return work

        calls = _enrich(calls_raw, True)
        puts = _enrich(puts_raw, False)

        # Persist snapshot into DuckDB options_snapshots
        snap_ts = datetime.now(timezone.utc).replace(tzinfo=None, second=0, microsecond=0)
        snap_rows = []
        for opt_type, frame in (("CALL", calls), ("PUT", puts)):
            for _, r in frame.iterrows():
                snap_rows.append(
                    {
                        "underlying_symbol": sym,
                        "snapshot_ts": snap_ts,
                        "expiration": exp_dt,
                        "strike": float(r["strike"]),
                        "option_type": opt_type,
                        "bid": float(r.get("bid", 0.0) or 0.0),
                        "ask": float(r.get("ask", 0.0) or 0.0),
                        "last_price": float(r.get("lastPrice", 0.0) or 0.0),
                        "implied_vol": float(r["impliedVolatility"]),
                        "open_interest": int(r["openInterest"]),
                        "volume": int(r["volume"]),
                        "delta": float(r["delta"]),
                        "gamma": float(r["gamma"]),
                        "theta": float(r["theta"]),
                        "vega": float(r["vega"]),
                        "gex_notional": float(r["gex_notional"]),
                    }
                )
        if snap_rows:
            with self.warehouse.connection() as con:
                snap_df = pd.DataFrame(snap_rows)
                con.register("incoming_opts", snap_df)
                con.execute("INSERT OR REPLACE INTO options_snapshots SELECT * FROM incoming_opts")
                con.unregister("incoming_opts")

        # Build Straddle & Strike GEX / OI Wall Profile
        c_idx = calls.set_index("strike")
        p_idx = puts.set_index("strike")
        all_strikes = sorted(set(c_idx.index).union(set(p_idx.index)))

        chain_rows = []
        strike_profile = []
        for k in all_strikes:
            c = c_idx.loc[k] if k in c_idx.index else None
            p = p_idx.loc[k] if k in p_idx.index else None
            if isinstance(c, pd.DataFrame):
                c = c.iloc[0]
            if isinstance(p, pd.DataFrame):
                p = p.iloc[0]

            c_oi = int(c["openInterest"]) if c is not None else 0
            p_oi = int(p["openInterest"]) if p is not None else 0
            c_gex = float(c["gex_notional"]) if c is not None else 0.0
            p_gex = float(p["gex_notional"]) if p is not None else 0.0
            c_iv = round(float(c["impliedVolatility"]) * 100.0, 2) if c is not None else None
            p_iv = round(float(p["impliedVolatility"]) * 100.0, 2) if p is not None else None

            c_bid = round(float(c.get("bid", 0) or 0), 2) if c is not None else None
            c_ask = round(float(c.get("ask", 0) or 0), 2) if c is not None else None
            c_last = round(float(c.get("lastPrice", 0) or 0), 2) if c is not None else None
            c_mid = round((c_bid + c_ask) / 2.0, 2) if (c_bid is not None and c_ask is not None and (c_bid > 0 or c_ask > 0)) else c_last

            p_bid = round(float(p.get("bid", 0) or 0), 2) if p is not None else None
            p_ask = round(float(p.get("ask", 0) or 0), 2) if p is not None else None
            p_last = round(float(p.get("lastPrice", 0) or 0), 2) if p is not None else None
            p_mid = round((p_bid + p_ask) / 2.0, 2) if (p_bid is not None and p_ask is not None and (p_bid > 0 or p_ask > 0)) else p_last

            c_vol = int(c["volume"]) if c is not None else 0
            p_vol = int(p["volume"]) if p is not None else 0
            c_delta = round(float(c["delta"]), 3) if c is not None else None
            p_delta = round(float(p["delta"]), 3) if p is not None else None
            c_micro = compute_contract_microstructure(spot, c_delta, c_bid, c_ask, c_mid, c_vol, c_oi)
            p_micro = compute_contract_microstructure(spot, p_delta, p_bid, p_ask, p_mid, p_vol, p_oi)

            chain_rows.append(
                {
                    "strike": float(k),
                    "call_bid": c_bid,
                    "call_ask": c_ask,
                    "call_mid": c_mid,
                    "call_last": c_last,
                    "call_spread": c_micro["spread"],
                    "call_spread_pct": c_micro["spread_pct"],
                    "call_lambda": c_micro["lambda"],
                    "call_vol_oi": c_micro["vol_oi"],
                    "call_change_pct": round(float(c.get("percentChange", 0) or 0), 2) if c is not None else None,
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
                    "put_last": p_last,
                    "put_spread": p_micro["spread"],
                    "put_spread_pct": p_micro["spread_pct"],
                    "put_lambda": p_micro["lambda"],
                    "put_vol_oi": p_micro["vol_oi"],
                    "put_change_pct": round(float(p.get("percentChange", 0) or 0), 2) if p is not None else None,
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

        total_call_oi = int(calls["openInterest"].sum())
        total_put_oi = int(puts["openInterest"].sum())
        pc_oi_ratio = round(total_put_oi / max(total_call_oi, 1), 3)
        call_wall = float(calls.loc[calls["openInterest"].idxmax(), "strike"]) if not calls.empty else spot
        put_wall = float(puts.loc[puts["openInterest"].idxmax(), "strike"]) if not puts.empty else spot
        net_gex_total_m = round(float(calls["gex_notional"].sum() + puts["gex_notional"].sum()) / 1e6, 2)

        atm_idx = (calls["strike"] - spot).abs().idxmin()
        atm_iv = round(float(calls.loc[atm_idx, "impliedVolatility"]) * 100.0, 2)
        iv_regime = compute_iv_rank_and_percentile(self.warehouse, sym, atm_iv, rv_20d, bars, vol_idx_bars)

        today_dt = date.today()
        future_exps = sorted([e for e in expirations if e >= today_dt.isoformat()]) or sorted(expirations)
        exp_meta = [
            {
                "expiration": e,
                "dte": max(0, (pd.to_datetime(e).date() - today_dt).days),
                "kind": (
                    "0DTE"
                    if (pd.to_datetime(e).date() - today_dt).days <= 1
                    else "LEAP"
                    if (pd.to_datetime(e).date() - today_dt).days >= 180
                    else "MO"
                    if 15 <= pd.to_datetime(e).date().day <= 21 and pd.to_datetime(e).date().weekday() == 4
                    else "WK"
                ),
            }
            for e in future_exps
        ]

        prev_close = float(bars["close"].iloc[-2]) if len(bars) >= 2 else spot
        spot_chg = round(spot - prev_close, 2)
        spot_chg_pct = round(((spot - prev_close) / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
        day_open = round(float(bars["open"].iloc[-1]), 2) if not bars.empty else spot
        day_high = round(float(bars["high"].iloc[-1]), 2) if not bars.empty else spot
        day_low = round(float(bars["low"].iloc[-1]), 2) if not bars.empty else spot
        exp_move_dollars = round(spot * (atm_iv / 100.0) * float(np.sqrt(max(dte, 0.5) / 365.0)), 2)
        exp_move_pct = round((exp_move_dollars / max(spot, 1e-6)) * 100.0, 2)

        return {
            "symbol": sym,
            "spot": round(spot, 2),
            "spot_change": spot_chg,
            "spot_change_pct": spot_chg_pct,
            "day_open": day_open,
            "day_high": day_high,
            "day_low": day_low,
            "prev_close": round(prev_close, 2),
            "expiration": chosen_exp,
            "dte": dte,
            "available_expirations": future_exps,
            "available_expirations_meta": exp_meta,
            "expected_move_dollars": exp_move_dollars,
            "expected_move_pct": exp_move_pct,
            "summary": {
                "atm_iv_pct": atm_iv,
                "realized_vol_20d_pct": round(rv_20d, 2),
                "variance_risk_premium_pct": round(atm_iv - rv_20d, 2),
                **iv_regime,
                "put_call_oi_ratio": pc_oi_ratio,
                "total_call_oi": total_call_oi,
                "total_put_oi": total_put_oi,
                "call_wall_strike": call_wall,
                "put_wall_strike": put_wall,
                "net_gex_total_m": net_gex_total_m,
                "gamma_regime": "POSITIVE_GAMMA_PIN" if net_gex_total_m >= 0 else "NEGATIVE_GAMMA_ACCELERATION",
            },
            "chain": chain_rows,
            "strike_profile": strike_profile,
        }

    def fetch_vix_term_structure(self) -> dict[str, Any]:
        vol_syms = ["^VIX9D", "^VIX", "^VIX3M", "^VIX6M", "^VVIX", "^SKEW"]
        quotes = {q["symbol"]: q for q in self.fetch_watchlist_quotes(vol_syms)}
        v9 = quotes.get("^VIX9D", {}).get("price")
        v30 = quotes.get("^VIX", {}).get("price")
        v90 = quotes.get("^VIX3M", {}).get("price")
        v180 = quotes.get("^VIX6M", {}).get("price")

        ratio_9d_30d = round(v9 / v30, 3) if (v9 and v30) else None
        ratio_30d_3m = round(v30 / v90, 3) if (v30 and v90) else None
        regime = "CONTANGO_NORMAL"
        if ratio_30d_3m and ratio_30d_3m > 1.0:
            regime = "BACKWARDATION_STRESS"
        elif ratio_9d_30d and ratio_9d_30d > 1.05:
            regime = "NEAR_TERM_EVENT_RISK"

        return {
            "regime": regime,
            "ratio_vix_vix3m": ratio_30d_3m,
            "ratio_vix9d_vix": ratio_9d_30d,
            "vvix": quotes.get("^VVIX", {}).get("price"),
            "skew": quotes.get("^SKEW", {}).get("price"),
            "term_curve": [
                {"tenor": "9D", "symbol": "^VIX9D", "value": v9},
                {"tenor": "30D", "symbol": "^VIX", "value": v30},
                {"tenor": "3M", "symbol": "^VIX3M", "value": v90},
                {"tenor": "6M", "symbol": "^VIX6M", "value": v180},
            ],
        }
