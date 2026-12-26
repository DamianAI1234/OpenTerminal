"""Historical Multi-Asset Event Study Lab (FOMC, CPI, Credit Spikes & Vol Term Inversions)."""

from __future__ import annotations

from typing import Any, Literal

import numpy as np
import pandas as pd

from app.db.warehouse import WarehouseManager
from app.providers.fred_treasury_provider import FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider


EVENT_PRESETS: list[dict[str, str]] = [
    {
        "id": "FOMC_CUT",
        "label": "FOMC Rate Cuts",
        "category": "Fed Policy",
        "description": "Days when the Federal Reserve cut the Fed Funds Target Rate",
    },
    {
        "id": "FOMC_HIKE",
        "label": "FOMC Rate Hikes",
        "category": "Fed Policy",
        "description": "Days when the Federal Reserve raised the Fed Funds Target Rate",
    },
    {
        "id": "CPI_COOLING",
        "label": "Cooling CPI Releases (YoY Deceleration)",
        "category": "Inflation",
        "description": "BLS CPI release days where Headline CPI YoY came in lower than prior month",
    },
    {
        "id": "CPI_HOT",
        "label": "Hot CPI Releases (YoY Acceleration)",
        "category": "Inflation",
        "description": "BLS CPI release days where Headline CPI YoY accelerated vs prior month",
    },
    {
        "id": "VIX_BACKWARDATION",
        "label": "VIX Term-Structure Inversion (VIX > VIX3M)",
        "category": "Derivatives & Vol",
        "description": "Onset days where 30D VIX crossed above 3M VIX3M (>1.02x) after 15+ calm days",
    },
    {
        "id": "CREDIT_SPREAD_SPIKE",
        "label": "High Yield Credit OAS Stress Spike (Z > +1.5)",
        "category": "Credit Markets",
        "description": "Onset days where US High Yield Credit OAS 2Y Z-Score broke above +1.5",
    },
    {
        "id": "CURVE_2S10S_UNINVERSION",
        "label": "2s10s Yield Curve Un-Inversion (Cross > 0%)",
        "category": "Fixed Income",
        "description": "Onset days where the 2s10s Treasury spread crossed back above 0.00% after inversion",
    },
]


EventPresetId = Literal[
    "FOMC_CUT",
    "FOMC_HIKE",
    "CPI_COOLING",
    "CPI_HOT",
    "VIX_BACKWARDATION",
    "CREDIT_SPREAD_SPIKE",
    "CURVE_2S10S_UNINVERSION",
]


def _debounce_dates(dates: list[pd.Timestamp], cooldown_days: int = 20) -> list[pd.Timestamp]:
    out: list[pd.Timestamp] = []
    for d in sorted(dates):
        if not out or (d - out[-1]).days >= cooldown_days:
            out.append(d)
    return out


def run_historical_event_study(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    target_symbol: str = "SPY",
    event_type: str = "FOMC_CUT",
    pre_bars: int = 10,
    post_bars: int = 30,
    start_date: str = "2015-01-01",
) -> dict[str, Any]:
    sym = target_symbol.upper()
    pre_bars = max(0, min(int(pre_bars), 120))
    post_bars = max(0, min(int(post_bars), 120))
    try:
        start_dt = pd.to_datetime(start_date)
    except Exception:
        start_date = "2015-01-01"
        start_dt = pd.to_datetime(start_date)

    def _empty_result() -> dict[str, Any]:
        return {
            "symbol": sym,
            "event_type": event_type,
            "presets": EVENT_PRESETS,
            "count": 0,
            "pre_bars": pre_bars,
            "post_bars": post_bars,
            "aggregate_cone": [],
            "occurrences": [],
            "stats": {},
        }

    bars = market.fetch_ohlcv(sym, timeframe="1d", lookback_days=4000)
    if bars.empty:
        return _empty_result()

    bars = bars[pd.to_datetime(bars["ts"]) >= start_dt].sort_values("ts").reset_index(drop=True)
    if len(bars) < pre_bars + post_bars + 5:
        return _empty_result()

    bar_dates = pd.to_datetime(bars["ts"]).dt.normalize()

    # Sync underlying event driver series
    fred.sync_series("DFEDTARU")
    fred.sync_series("CPIAUCSL")
    fred.sync_series("BAMLH0A0HYM2")
    fred.sync_series("T10Y2Y")

    trigger_dates: list[tuple[pd.Timestamp, str]] = []

    if event_type in ("FOMC_CUT", "FOMC_HIKE"):
        action = "CUT" if event_type == "FOMC_CUT" else "HIKE"
        with warehouse.connection() as con:
            rows = con.execute(
                "SELECT event_date, label FROM fomc_events WHERE action_type = ? AND event_date >= ? ORDER BY event_date ASC",
                [action, start_date],
            ).fetchall()
        trigger_dates = [(pd.Timestamp(r[0]), str(r[1])) for r in rows]

    elif event_type in ("CPI_COOLING", "CPI_HOT"):
        cpi = fred.sync_series("CPIAUCSL")
        cpi = cpi.dropna(subset=["yoy_pct"]).sort_values("period_date").copy()
        cpi["yoy_diff"] = cpi["yoy_pct"].diff()
        cpi = cpi[pd.to_datetime(cpi["effective_release_ts"]) >= pd.to_datetime(start_date)]
        if event_type == "CPI_COOLING":
            sub = cpi[cpi["yoy_diff"] <= -0.15]
        else:
            sub = cpi[cpi["yoy_diff"] >= 0.15]
        trigger_dates = [
            (
                pd.to_datetime(r["effective_release_ts"]).normalize(),
                f"CPI YoY {float(r['yoy_pct']):.1f}% ({float(r['yoy_diff']):+.2f}%)",
            )
            for _, r in sub.iterrows()
        ]

    elif event_type == "VIX_BACKWARDATION":
        vix = market.fetch_ohlcv("^VIX", "1d", 4000)
        vix3m = market.fetch_ohlcv("^VIX3M", "1d", 4000)
        if not vix.empty and not vix3m.empty:
            m = pd.merge_asof(
                vix[["ts", "close"]].sort_values("ts"),
                vix3m[["ts", "close"]].sort_values("ts"),
                on="ts",
                suffixes=("_30", "_90"),
            ).dropna()
            m = m[pd.to_datetime(m["ts"]) >= pd.to_datetime(start_date)].copy()
            m["ratio"] = m["close_30"] / m["close_90"].replace(0, np.nan)
            cross = (m["ratio"] > 1.02) & (m["ratio"].shift(1) <= 1.02)
            raw_dts = [pd.to_datetime(t).normalize() for t in m.loc[cross, "ts"]]
            for d in _debounce_dates(raw_dts, cooldown_days=25):
                trigger_dates.append((d, "VIX/VIX3M > 1.02"))

    elif event_type == "CREDIT_SPREAD_SPIKE":
        hy = fred.sync_series("BAMLH0A0HYM2")
        hy = hy[pd.to_datetime(hy["period_date"]) >= pd.to_datetime(start_date)].dropna(subset=["zscore_2y"]).copy()
        cross = (hy["zscore_2y"] > 1.5) & (hy["zscore_2y"].shift(1) <= 1.5)
        raw_dts = [pd.to_datetime(d).normalize() for d in hy.loc[cross, "period_date"]]
        for d in _debounce_dates(raw_dts, cooldown_days=30):
            trigger_dates.append((d, "HY OAS Z > +1.5"))

    elif event_type == "CURVE_2S10S_UNINVERSION":
        c210 = fred.sync_series("T10Y2Y")
        c210 = c210[pd.to_datetime(c210["period_date"]) >= pd.to_datetime(start_date)].copy()
        # Require curve was inverted below -0.15% within prior 30 observations before crossing >= 0
        was_inv = c210["value"].rolling(30, min_periods=5).min() < -0.15
        cross = (c210["value"] >= 0.0) & (c210["value"].shift(1) < 0.0) & was_inv
        raw_dts = [pd.to_datetime(d).normalize() for d in c210.loc[cross, "period_date"]]
        for d in _debounce_dates(raw_dts, cooldown_days=60):
            trigger_dates.append((d, "2s10s Un-Inverted"))

    rel_offsets = list(range(-pre_bars, post_bars + 1))
    paths_matrix: list[np.ndarray] = []
    occurrences: list[dict[str, Any]] = []

    closes = bars["close"].to_numpy(dtype=float)
    b_dates_np = bar_dates.to_numpy()

    for ev_dt, ev_label in trigger_dates:
        idx = int(np.searchsorted(b_dates_np, ev_dt.to_datetime64(), side="left"))
        if idx < pre_bars or idx + post_bars >= len(closes):
            continue
        anchor_px = closes[idx]
        if anchor_px <= 0:
            continue
        window_px = closes[idx - pre_bars : idx + post_bars + 1]
        cum_ret_pct = ((window_px / anchor_px) - 1.0) * 100.0
        paths_matrix.append(cum_ret_pct)
        occurrences.append(
            {
                "event_date": str(bar_dates.iloc[idx].date()),
                "label": ev_label,
                "t_plus_5_pct": round(float(cum_ret_pct[pre_bars + min(5, post_bars)]), 2),
                "t_plus_10_pct": round(float(cum_ret_pct[pre_bars + min(10, post_bars)]), 2),
                "t_plus_end_pct": round(float(cum_ret_pct[-1]), 2),
                "series": [
                    {"offset": int(off), "cum_return_pct": round(float(val), 3)}
                    for off, val in zip(rel_offsets, cum_ret_pct)
                ],
            }
        )

    if not paths_matrix:
        return {
            "symbol": target_symbol.upper(),
            "event_type": event_type,
            "presets": EVENT_PRESETS,
            "count": 0,
            "aggregate_cone": [],
            "occurrences": [],
            "stats": {},
        }

    mat = np.vstack(paths_matrix)
    mean_path = np.mean(mat, axis=0)
    med_path = np.median(mat, axis=0)
    p25_path = np.percentile(mat, 25, axis=0)
    p75_path = np.percentile(mat, 75, axis=0)

    cone = [
        {
            "offset": int(off),
            "mean": round(float(mn), 3),
            "median": round(float(md), 3),
            "p25": round(float(q25), 3),
            "p75": round(float(q75), 3),
        }
        for off, mn, md, q25, q75 in zip(rel_offsets, mean_path, med_path, p25_path, p75_path)
    ]

    end_rets = mat[:, -1]
    win_rate = float(np.mean(end_rets > 0) * 100.0)

    return {
        "symbol": target_symbol.upper(),
        "event_type": event_type,
        "presets": EVENT_PRESETS,
        "count": len(occurrences),
        "pre_bars": pre_bars,
        "post_bars": post_bars,
        "stats": {
            "win_rate_pct": round(win_rate, 1),
            "mean_end_return_pct": round(float(mean_path[-1]), 2),
            "median_end_return_pct": round(float(med_path[-1]), 2),
            "best_end_return_pct": round(float(np.max(end_rets)), 2),
            "worst_end_return_pct": round(float(np.min(end_rets)), 2),
        },
        "aggregate_cone": cone,
        "occurrences": occurrences[-25:],
    }
