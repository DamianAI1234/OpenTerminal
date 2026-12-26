"""Multi-Layer Point-in-Time Causal Overlay Builder & 'Why Did Price Move?' Range Attribution."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import numpy as np
import pandas as pd

from app.db.warehouse import WarehouseManager
from app.providers.fred_treasury_provider import FRED_CATALOG, SYNTHETIC_SERIES, FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider


AVAILABLE_OVERLAY_LAYERS: list[dict[str, str]] = [
    # Macro & Fed
    {"id": "MACRO:CPIAUCSL:YOY_PCT", "label": "Headline CPI YoY %", "group": "Macro & Fed", "color": "#FFB000"},
    {"id": "MACRO:PCEPILFE:YOY_PCT", "label": "Core PCE YoY % (Fed Target)", "group": "Macro & Fed", "color": "#FF8C42"},
    {"id": "MACRO:PPIFIS:YOY_PCT", "label": "PPI Final Demand YoY %", "group": "Macro & Fed", "color": "#F59E0B"},
    {"id": "MACRO:NFP_CHANGE:LEVEL", "label": "Nonfarm Payrolls Δ (k)", "group": "Macro & Fed", "color": "#38BDF8"},
    {"id": "MACRO:UNRATE:LEVEL", "label": "Unemployment Rate %", "group": "Macro & Fed", "color": "#60A5FA"},
    {"id": "MACRO:COMPOSITE_PMI:LEVEL", "label": "Manufacturing PMI Proxy", "group": "Macro & Fed", "color": "#34D399"},
    {"id": "MACRO:COMPOSITE_SERVICES_PMI:LEVEL", "label": "ISM Services PMI Proxy", "group": "Macro & Fed", "color": "#2EE8A5"},
    {"id": "MACRO:USALOLITONOSTSAM:LEVEL", "label": "OECD US Leading Index (CLI)", "group": "Business & Credit Cycles", "color": "#38BDF8"},
    {"id": "MACRO:CFNAIMA3:LEVEL", "label": "Chicago Fed CFNAI (3M Avg)", "group": "Business & Credit Cycles", "color": "#A78BFA"},
    {"id": "MACRO:RRSFS:YOY_PCT", "label": "Real Retail Sales YoY %", "group": "Business & Credit Cycles", "color": "#FBBF24"},
    {"id": "MACRO:UMCSENT:LEVEL", "label": "Consumer Confidence (UMich)", "group": "Business & Credit Cycles", "color": "#60A5FA"},
    {"id": "MACRO:DRTSCILM:LEVEL", "label": "Fed SLOOS Bank Tightening %", "group": "Business & Credit Cycles", "color": "#F87171"},
    {"id": "MACRO:NFCI:LEVEL", "label": "Chicago Fed Financial Cond. (NFCI)", "group": "Business & Credit Cycles", "color": "#FB7185"},
    {"id": "MACRO:DFEDTARU:LEVEL", "label": "Fed Funds Target Upper %", "group": "Macro & Fed", "color": "#E879F9"},
    {"id": "MACRO:NET_FED_LIQ:LEVEL", "label": "Net Fed Liquidity ($B)", "group": "Macro & Fed", "color": "#22D3EE"},
    # Fixed Income & Credit
    {"id": "MACRO:BAMLH0A0HYM2:LEVEL", "label": "US High Yield Credit OAS %", "group": "Credit & Rates", "color": "#FF3B5C"},
    {"id": "MACRO:BAMLC0A0CM:LEVEL", "label": "US Inv Grade Credit OAS %", "group": "Credit & Rates", "color": "#FB7185"},
    {"id": "MACRO:DGS10:LEVEL", "label": "US 10Y Treasury Yield %", "group": "Credit & Rates", "color": "#A78BFA"},
    {"id": "MACRO:DFII10:LEVEL", "label": "10Y TIPS Real Yield %", "group": "Credit & Rates", "color": "#818CF8"},
    {"id": "MACRO:T10Y2Y:LEVEL", "label": "2s10s Yield Curve Spread %", "group": "Credit & Rates", "color": "#C084FC"},
    # Derivatives & Volatility
    {"id": "VOL:VIX", "label": "CBOE VIX (30D IV)", "group": "Derivatives & Vol", "color": "#F43F5E"},
    {"id": "VOL:VIX_TERM_RATIO", "label": "VIX / VIX3M Term Structure Ratio", "group": "Derivatives & Vol", "color": "#FB923C"},
    {"id": "VOL:VIX9D_VIX_RATIO", "label": "VIX9D / VIX Event Vol Ratio", "group": "Derivatives & Vol", "color": "#FACC15"},
    {"id": "VOL:SKEW", "label": "CBOE SKEW Tail-Risk Index", "group": "Derivatives & Vol", "color": "#2DD4BF"},
    {"id": "VOL:REALIZED_VOL_20D", "label": "20D Realized Volatility %", "group": "Derivatives & Vol", "color": "#94A3B8"},
]


def prepare_causal_overlay_dataset(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    base_symbol: str = "SPY",
    timeframe: str = "1d",
    layer_ids: list[str] | None = None,
    start_ts: str = "2019-01-01",
    end_ts: str | None = None,
) -> dict[str, Any]:
    chosen_layers = layer_ids or [
        "MACRO:CPIAUCSL:YOY_PCT",
        "MACRO:BAMLH0A0HYM2:LEVEL",
        "MACRO:DFII10:LEVEL",
        "VOL:VIX_TERM_RATIO",
    ]

    # Ensure base symbol & required macro/vol series are synced into DuckDB
    market.fetch_ohlcv(base_symbol, timeframe=timeframe, lookback_days=3650)

    macro_ids: set[str] = set()
    mkt_syms: set[str] = set()
    for lid in chosen_layers:
        parts = lid.split(":")
        if parts[0] == "MACRO" and len(parts) >= 2:
            macro_ids.add(parts[1])
        elif parts[0] == "VOL" and len(parts) >= 2:
            if parts[1] == "VIX":
                mkt_syms.add("^VIX")
            elif parts[1] == "VIX_TERM_RATIO":
                mkt_syms.update(["^VIX", "^VIX3M"])
            elif parts[1] == "VIX9D_VIX_RATIO":
                mkt_syms.update(["^VIX9D", "^VIX"])
            elif parts[1] == "SKEW":
                mkt_syms.add("^SKEW")
        elif parts[0] == "MKT" and len(parts) >= 2:
            mkt_syms.add(parts[1])

    # Sync all required FRED and market overlay series concurrently
    fred.sync_many(sorted(macro_ids.union({"DFEDTARU", "CPIAUCSL"})))
    market.fetch_ohlcv_many(sorted(mkt_syms.union({base_symbol.upper()})), timeframe=timeframe, lookback_days=3650)

    df = warehouse.load_pit_aligned_frame(
        base_symbol=base_symbol,
        timeframe=timeframe,
        macro_series_ids=sorted(macro_ids),
        market_overlay_symbols=sorted(mkt_syms),
        start_ts=start_ts,
        end_ts=end_ts,
    )

    if df.empty:
        return {"symbol": base_symbol, "bars": [], "tracks": [], "events": []}

    # Compute derived Volatility columns
    log_ret = np.log(df["close"] / df["close"].shift(1))
    df["VOL:REALIZED_VOL_20D"] = log_ret.rolling(20, min_periods=5).std() * np.sqrt(252) * 100.0
    if "MKT:^VIX:CLOSE" in df.columns:
        df["VOL:VIX"] = df["MKT:^VIX:CLOSE"]
    if "MKT:^VIX:CLOSE" in df.columns and "MKT:^VIX3M:CLOSE" in df.columns:
        df["VOL:VIX_TERM_RATIO"] = df["MKT:^VIX:CLOSE"] / df["MKT:^VIX3M:CLOSE"].replace(0, np.nan)
    if "MKT:^VIX9D:CLOSE" in df.columns and "MKT:^VIX:CLOSE" in df.columns:
        df["VOL:VIX9D_VIX_RATIO"] = df["MKT:^VIX9D:CLOSE"] / df["MKT:^VIX:CLOSE"].replace(0, np.nan)
    if "MKT:^SKEW:CLOSE" in df.columns:
        df["VOL:SKEW"] = df["MKT:^SKEW:CLOSE"]

    ts_unix = pd.to_datetime(df["ts"], utc=True).dt.as_unit("s").astype("int64")
    bars_out = [
        {
            "time": int(t),
            "open": round(float(o), 4),
            "high": round(float(h), 4),
            "low": round(float(l), 4),
            "close": round(float(c), 4),
            "volume": float(v),
        }
        for t, o, h, l, c, v in zip(
            ts_unix, df["open"], df["high"], df["low"], df["close"], df["volume"]
        )
    ]

    meta_lookup = {item["id"]: item for item in AVAILABLE_OVERLAY_LAYERS}
    tracks_out = []
    for lid in chosen_layers:
        if lid not in df.columns:
            continue
        s = df[lid]
        pts = [
            {"time": int(t), "value": round(float(val), 4)}
            for t, val in zip(ts_unix, s)
            if pd.notna(val) and np.isfinite(val)
        ]
        info = meta_lookup.get(lid, {"id": lid, "label": lid, "group": "Custom", "color": "#00D2FF"})
        tracks_out.append(
            {
                "id": lid,
                "label": info["label"],
                "group": info["group"],
                "color": info["color"],
                "points": pts,
            }
        )

    # Event Pins: FOMC Hikes/Cuts + Major CPI Shock Releases within [min_ts, max_ts]
    min_dt = pd.to_datetime(df["ts"].min())
    max_dt = pd.to_datetime(df["ts"].max())
    events_out: list[dict[str, Any]] = []

    with warehouse.connection() as con:
        fomc_rows = con.execute(
            """
            SELECT event_date, effective_ts, decision_bps, action_type, label, summary
            FROM fomc_events
            WHERE effective_ts BETWEEN ? AND ?
            ORDER BY effective_ts ASC
            """,
            [min_dt, max_dt],
        ).fetchall()

        cpi_rows = con.execute(
            """
            SELECT period_date, effective_release_ts, yoy_pct
            FROM macro_observations
            WHERE series_id = 'CPIAUCSL' AND effective_release_ts BETWEEN ? AND ?
            ORDER BY effective_release_ts ASC
            """,
            [min_dt, max_dt],
        ).fetchall()

    # Snap event timestamps to nearest trading bar timestamp so markers render cleanly on candlesticks
    bar_ts_arr = ts_unix.to_numpy()

    def _snap_unix(dt_val: Any) -> int:
        u = int(pd.Timestamp(dt_val, tz="UTC").timestamp())
        idx = int(np.clip(np.searchsorted(bar_ts_arr, u), 0, len(bar_ts_arr) - 1))
        return int(bar_ts_arr[idx])

    for r in fomc_rows:
        events_out.append(
            {
                "time": _snap_unix(r[1]),
                "date": str(r[0]),
                "type": f"FOMC_{r[3]}",
                "label": r[4],
                "detail": r[5],
                "color": "#00E676" if r[3] == "CUT" else "#FF3B5C",
            }
        )

    for r in cpi_rows:
        if r[2] is None or not np.isfinite(r[2]):
            continue
        events_out.append(
            {
                "time": _snap_unix(r[1]),
                "date": str(pd.to_datetime(r[1]).date()),
                "type": "CPI_RELEASE",
                "label": f"CPI {float(r[2]):.1f}%",
                "detail": f"Headline CPI YoY released at {float(r[2]):.2f}% (period {r[0]})",
                "color": "#FFB000",
            }
        )

    return {
        "symbol": base_symbol.upper(),
        "timeframe": timeframe,
        "available_layers": AVAILABLE_OVERLAY_LAYERS,
        "bars": bars_out,
        "tracks": tracks_out,
        "events": sorted(events_out, key=lambda x: x["time"]),
    }


def explain_price_move_window(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    symbol: str,
    start_ts: str,
    end_ts: str,
) -> dict[str, Any]:
    """
    'Why Did Price Move?' Multi-Factor Causal Window Attribution.
    Evaluates Rates, Credit OAS, Net Fed Liquidity, Volatility Term Structure,
    Pre-Move (T-5) Lead/Lag warnings, and Macro Releases inside [start_ts, end_ts].
    """
    diagnostic_macros = [
        "BAMLH0A0HYM2",  # HY Credit OAS
        "BAMLC0A0CM",    # IG Credit OAS
        "DGS10",         # 10Y Nominal Yield
        "DGS2",          # 2Y Yield
        "DFII10",        # 10Y Real Yield
        "T10Y2Y",        # 2s10s Spread
        "NET_FED_LIQ",   # Net Fed Liquidity
        "CPIAUCSL",      # Headline CPI
        "PCEPILFE",      # Core PCE
        "COMPOSITE_PMI", # PMI Proxy
    ]
    diagnostic_mkts = ["^VIX", "^VIX3M", "^VIX9D", "^SKEW"]

    fred.sync_many(diagnostic_macros)
    market.fetch_ohlcv_many([symbol.upper()] + diagnostic_mkts, "1d", lookback_days=3650)

    try:
        s_dt = pd.to_datetime(start_ts)
        e_dt = pd.to_datetime(end_ts)
    except Exception:
        return {
            "symbol": symbol.upper(),
            "start_date": str(start_ts),
            "end_date": str(end_ts),
            "return_pct": 0.0,
            "max_drawdown_in_window_pct": 0.0,
            "narrative": "Invalid date format for causal attribution window.",
            "factors": [],
            "catalysts": [],
            "error": "Invalid date format for causal attribution window.",
        }

    if s_dt > e_dt:
        s_dt, e_dt = e_dt, s_dt
    start_iso = s_dt.strftime("%Y-%m-%d")
    end_iso = e_dt.strftime("%Y-%m-%d")

    # Pull 60 days before start_ts to inspect T-5 lead-lag precursors & baseline vol
    pad_start = (s_dt - timedelta(days=60)).strftime("%Y-%m-%d")
    frame = warehouse.load_pit_aligned_frame(
        base_symbol=symbol,
        timeframe="1d",
        macro_series_ids=diagnostic_macros,
        market_overlay_symbols=diagnostic_mkts,
        start_ts=pad_start,
        end_ts=end_iso,
    )
    if frame.empty or len(frame) < 3:
        return {
            "symbol": symbol.upper(),
            "start_date": start_iso,
            "end_date": end_iso,
            "return_pct": 0.0,
            "max_drawdown_in_window_pct": 0.0,
            "narrative": f"Insufficient price bars for {symbol.upper()} in {start_iso} → {end_iso}.",
            "factors": [],
            "catalysts": [],
            "error": "Insufficient bars in selected date window.",
        }

    win_mask = pd.to_datetime(frame["ts"]) >= s_dt
    win = frame[win_mask].copy()
    if len(win) < 2:
        return {
            "symbol": symbol.upper(),
            "start_date": start_iso,
            "end_date": end_iso,
            "return_pct": 0.0,
            "max_drawdown_in_window_pct": 0.0,
            "narrative": f"Select at least 2 trading days with available price history for {symbol.upper()} ({start_iso} → {end_iso}).",
            "factors": [],
            "catalysts": [],
            "error": "Insufficient trading days inside selected window.",
        }

    pre = frame[~win_mask].tail(6).copy()

    p_start = float(win["close"].iloc[0])
    p_end = float(win["close"].iloc[-1])
    ret_pct = (((p_end / p_start) - 1.0) * 100.0) if p_start > 1e-9 else 0.0
    roll_max = win["close"].cummax().replace(0, np.nan)
    dd_series = ((win["close"] / roll_max) - 1.0) * 100.0
    max_dd_pct = float(dd_series.min()) if dd_series.notna().any() else 0.0

    factors: list[dict[str, Any]] = []

    def _add_factor(
        domain: str,
        name: str,
        col: str,
        unit: str,
        scale: float = 1.0,
        inverse_equity_corr: bool = True,
        z_col: str | None = None,
    ) -> None:
        if col not in win.columns:
            return
        s = win[col].dropna()
        if len(s) < 2:
            return
        v0 = float(s.iloc[0])
        v1 = float(s.iloc[-1])
        delta = (v1 - v0) * scale
        z_val = float(win[z_col].dropna().iloc[-1]) if (z_col and z_col in win.columns and not win[z_col].dropna().empty) else None

        # Pre-window T-5 early warning lead check
        lead_signal = None
        if not pre.empty and col in pre.columns and len(pre[col].dropna()) >= 2:
            pre_delta = (float(pre[col].dropna().iloc[-1]) - float(pre[col].dropna().iloc[0])) * scale
            if ret_pct < -1.0 and inverse_equity_corr and pre_delta > 0 and abs(pre_delta) > abs(delta) * 0.25:
                lead_signal = f"Moved +{pre_delta:.1f} {unit} in the 5 days BEFORE selloff began"
            elif ret_pct > 1.0 and inverse_equity_corr and pre_delta < 0 and abs(pre_delta) > abs(delta) * 0.25:
                lead_signal = f"Eased {pre_delta:.1f} {unit} in the 5 days BEFORE rally began"

        impact_score = abs(delta) / (50.0 if unit == "bps" else (150.0 if unit == "$B" else 3.0))
        if z_val is not None:
            impact_score += abs(z_val) * 0.35

        factors.append(
            {
                "domain": domain,
                "factor": name,
                "start_val": round(v0, 2),
                "end_val": round(v1, 2),
                "change": round(delta, 2),
                "unit": unit,
                "zscore_2y": round(z_val, 2) if z_val is not None else None,
                "early_warning": lead_signal,
                "impact_score": round(float(impact_score), 2),
            }
        )

    _add_factor("CREDIT", "US High Yield Credit OAS", "MACRO:BAMLH0A0HYM2:LEVEL", "bps", 100.0, True, "MACRO:BAMLH0A0HYM2:ZSCORE")
    _add_factor("CREDIT", "US Investment Grade OAS", "MACRO:BAMLC0A0CM:LEVEL", "bps", 100.0, True, "MACRO:BAMLC0A0CM:ZSCORE")
    _add_factor("RATES", "10Y TIPS Real Yield", "MACRO:DFII10:LEVEL", "bps", 100.0, True, "MACRO:DFII10:ZSCORE")
    _add_factor("RATES", "US 10Y Nominal Treasury", "MACRO:DGS10:LEVEL", "bps", 100.0, True, "MACRO:DGS10:ZSCORE")
    _add_factor("RATES", "US 2Y Policy-Sensitive Yield", "MACRO:DGS2:LEVEL", "bps", 100.0, True, "MACRO:DGS2:ZSCORE")
    _add_factor("FED_LIQUIDITY", "Net Fed Liquidity (Assets-TGA-RRP)", "MACRO:NET_FED_LIQ:LEVEL", "$B", 1.0, False, "MACRO:NET_FED_LIQ:ZSCORE")
    _add_factor("DERIVATIVES", "CBOE VIX (30D Implied Vol)", "MKT:^VIX:CLOSE", "pts", 1.0, True)
    _add_factor("DERIVATIVES", "CBOE SKEW Tail Risk", "MKT:^SKEW:CLOSE", "pts", 1.0, True)

    if "MKT:^VIX:CLOSE" in win.columns and "MKT:^VIX3M:CLOSE" in win.columns:
        win["__vix_ratio"] = win["MKT:^VIX:CLOSE"] / win["MKT:^VIX3M:CLOSE"].replace(0, np.nan)
        if not pre.empty:
            pre["__vix_ratio"] = pre["MKT:^VIX:CLOSE"] / pre["MKT:^VIX3M:CLOSE"].replace(0, np.nan)
        _add_factor("DERIVATIVES", "VIX / VIX3M Term Ratio (>1 = Panic)", "__vix_ratio", "x", 1.0, True)

    factors.sort(key=lambda x: x["impact_score"], reverse=True)

    # Pull Macro Releases & FOMC Events inside [start_ts - 4d, end_ts]
    ev_start = pd.to_datetime(win["ts"].iloc[0]) - timedelta(days=4)
    ev_end = pd.to_datetime(win["ts"].iloc[-1]) + timedelta(days=1)
    catalysts: list[dict[str, Any]] = []

    with warehouse.connection() as con:
        fomc_hits = con.execute(
            "SELECT event_date, label, summary FROM fomc_events WHERE effective_ts BETWEEN ? AND ? ORDER BY effective_ts ASC",
            [ev_start, ev_end],
        ).fetchall()
        for fh in fomc_hits:
            catalysts.append({"date": str(fh[0]), "category": "FOMC", "title": fh[1], "detail": fh[2]})

        macro_hits = con.execute(
            """
            SELECT m.effective_release_ts, s.name, m.value, m.yoy_pct, s.units
            FROM macro_observations m
            JOIN macro_series s ON s.series_id = m.series_id
            WHERE s.series_id IN ('CPIAUCSL', 'CPILFESL', 'PPIFIS', 'PCEPILFE', 'NFP_CHANGE', 'UNRATE', 'COMPOSITE_PMI')
              AND m.effective_release_ts BETWEEN ? AND ?
            ORDER BY m.effective_release_ts ASC
            """,
            [ev_start, ev_end],
        ).fetchall()
        for mh in macro_hits:
            yoy_txt = f" (YoY {float(mh[3]):.2f}%)" if mh[3] is not None and np.isfinite(mh[3]) else ""
            catalysts.append(
                {
                    "date": str(pd.to_datetime(mh[0]).date()),
                    "category": "MACRO_RELEASE",
                    "title": f"{mh[1]} Released",
                    "detail": f"Print: {float(mh[2]):.2f} {mh[4]}{yoy_txt}",
                }
            )

    primary_driver = factors[0]["factor"] if factors else "Idiosyncratic / Technical Flow"
    direction_word = "rallied" if ret_pct >= 0 else "declined"
    narrative = (
        f"{symbol.upper()} {direction_word} {ret_pct:+.2f}% between "
        f"{str(pd.to_datetime(win['ts'].iloc[0]).date())} and {str(pd.to_datetime(win['ts'].iloc[-1]).date())}. "
        f"Top cross-asset co-movement was {primary_driver} "
        f"({factors[0]['change']:+.2f} {factors[0]['unit']})."
        if factors
        else f"{symbol.upper()} {direction_word} {ret_pct:+.2f}% over the selected window."
    )

    return {
        "symbol": symbol.upper(),
        "start_date": str(pd.to_datetime(win["ts"].iloc[0]).date()),
        "end_date": str(pd.to_datetime(win["ts"].iloc[-1]).date()),
        "bars_count": len(win),
        "return_pct": round(ret_pct, 2),
        "max_drawdown_in_window_pct": round(max_dd_pct, 2),
        "narrative": narrative,
        "factors": factors,
        "catalysts": catalysts,
    }
