"""Visual No-Code Condition Tree Compiler & Point-in-Time vectorbt Backtesting Engine."""

from __future__ import annotations

from typing import Any, Literal, Union

import numpy as np
import pandas as pd
import vectorbt as vbt
from pydantic import BaseModel, Field

from app.db.warehouse import WarehouseManager
from app.providers.fred_treasury_provider import FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider


TransformType = Literal[
    "LEVEL",
    "YOY_PCT",
    "MOM_PCT",
    "ZSCORE",
    "SMA",
    "EMA",
    "RSI",
    "ROC_PCT",
    "DIFF_ND",
]

OperatorType = Literal[
    "LT",
    "GT",
    "LTE",
    "GTE",
    "CROSSES_ABOVE",
    "CROSSES_BELOW",
]


class ConditionLeaf(BaseModel):
    kind: Literal["CONDITION"] = "CONDITION"
    left_source: str = Field(..., description="e.g. PRICE:SPY, MACRO:BAMLH0A0HYM2, MACRO:CPIAUCSL, VOL:VIX_TERM_RATIO")
    left_transform: TransformType = "LEVEL"
    left_window: int = 20
    operator: OperatorType = "LT"
    compare_to: Literal["CONSTANT", "SERIES"] = "CONSTANT"
    right_constant: float = 0.0
    right_source: str | None = None
    right_transform: TransformType = "SMA"
    right_window: int = 200


class RuleGroup(BaseModel):
    kind: Literal["GROUP"] = "GROUP"
    logic: Literal["AND", "OR"] = "AND"
    conditions: list[Union[ConditionLeaf, "RuleGroup"]] = Field(default_factory=list)


RuleGroup.model_rebuild()


class VisualStrategySpec(BaseModel):
    name: str = "Macro-Credit Disinflation Risk-On"
    target_symbol: str = "SPY"
    benchmark_symbol: str = "SPY"
    timeframe: Literal["1d", "1h"] = "1d"
    start_date: str = "2018-01-01"
    end_date: str | None = None
    initial_capital: float = 100_000.0
    entry_rules: RuleGroup
    exit_rules: RuleGroup
    stop_loss_pct: float | None = None
    take_profit_pct: float | None = None
    max_holding_bars: int | None = None
    fees_bps: float = 5.0
    slippage_bps: float = 5.0


STRATEGY_TEMPLATES: list[dict[str, Any]] = [
    {
        "template_id": "macro-credit-risk-on",
        "title": "Macro-Credit & Vol Contango Regime Filter",
        "description": "Long S&P 500 when High Yield Credit OAS is calm (Z-Score < 1.0) AND VIX Term Structure is in normal contango (< 1.02); exit to cash when credit stress spikes or vol term structure inverts.",
        "spec": {
            "name": "Macro-Credit & Vol Contango Regime Filter",
            "target_symbol": "SPY",
            "benchmark_symbol": "SPY",
            "timeframe": "1d",
            "start_date": "2018-01-01",
            "initial_capital": 100000.0,
            "entry_rules": {
                "kind": "GROUP",
                "logic": "AND",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "MACRO:BAMLH0A0HYM2",
                        "left_transform": "ZSCORE",
                        "left_window": 20,
                        "operator": "LT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.0,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "VOL:VIX_TERM_RATIO",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "LT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.02,
                    },
                ],
            },
            "exit_rules": {
                "kind": "GROUP",
                "logic": "OR",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "MACRO:BAMLH0A0HYM2",
                        "left_transform": "ZSCORE",
                        "left_window": 20,
                        "operator": "GT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.35,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "VOL:VIX_TERM_RATIO",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "GT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.06,
                    },
                ],
            },
            "stop_loss_pct": None,
            "take_profit_pct": None,
            "fees_bps": 5.0,
            "slippage_bps": 5.0,
        },
    },
    {
        "template_id": "vol-panic-no-credit-contagion",
        "title": "Options Panic Mean-Reversion (Without Credit Contagion)",
        "description": "Buys short-term equity options panic (VIX9D / VIX > 1.07) ONLY when corporate credit spreads are NOT blowing out (HY OAS Z-Score < 1.25); exits when short-term vol normalizes.",
        "spec": {
            "name": "Options Panic Without Credit Contagion",
            "target_symbol": "SPY",
            "benchmark_symbol": "SPY",
            "timeframe": "1d",
            "start_date": "2018-01-01",
            "initial_capital": 100000.0,
            "entry_rules": {
                "kind": "GROUP",
                "logic": "AND",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "VOL:VIX9D_VIX_RATIO",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "GT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.07,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "MACRO:BAMLH0A0HYM2",
                        "left_transform": "ZSCORE",
                        "left_window": 20,
                        "operator": "LT",
                        "compare_to": "CONSTANT",
                        "right_constant": 1.25,
                    },
                ],
            },
            "exit_rules": {
                "kind": "GROUP",
                "logic": "OR",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "VOL:VIX9D_VIX_RATIO",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "LT",
                        "compare_to": "CONSTANT",
                        "right_constant": 0.94,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "PRICE:SPY",
                        "left_transform": "RSI",
                        "left_window": 14,
                        "operator": "GT",
                        "compare_to": "CONSTANT",
                        "right_constant": 66.0,
                    },
                ],
            },
            "stop_loss_pct": 5.0,
            "take_profit_pct": 7.5,
            "fees_bps": 5.0,
            "slippage_bps": 5.0,
        },
    },
    {
        "template_id": "disinflation-liquidity-trend",
        "title": "Disinflation + Expanding Fed Liquidity Trend",
        "description": "Long QQQ when Headline CPI YoY is decelerating over 3 months (63D change <= 0) OR Net Fed Liquidity is rising (20D change > 0), confirmed by price above 100D SMA.",
        "spec": {
            "name": "Disinflation + Expanding Fed Liquidity",
            "target_symbol": "QQQ",
            "benchmark_symbol": "SPY",
            "timeframe": "1d",
            "start_date": "2018-01-01",
            "initial_capital": 100000.0,
            "entry_rules": {
                "kind": "GROUP",
                "logic": "AND",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "PRICE:QQQ",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "GT",
                        "compare_to": "SERIES",
                        "right_source": "PRICE:QQQ",
                        "right_transform": "SMA",
                        "right_window": 100,
                    },
                    {
                        "kind": "GROUP",
                        "logic": "OR",
                        "conditions": [
                            {
                                "kind": "CONDITION",
                                "left_source": "MACRO:CPIAUCSL",
                                "left_transform": "DIFF_ND",
                                "left_window": 63,
                                "operator": "LTE",
                                "compare_to": "CONSTANT",
                                "right_constant": 0.0,
                            },
                            {
                                "kind": "CONDITION",
                                "left_source": "MACRO:NET_FED_LIQ",
                                "left_transform": "DIFF_ND",
                                "left_window": 20,
                                "operator": "GT",
                                "compare_to": "CONSTANT",
                                "right_constant": 0.0,
                            },
                        ],
                    },
                ],
            },
            "exit_rules": {
                "kind": "GROUP",
                "logic": "AND",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "PRICE:QQQ",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "CROSSES_BELOW",
                        "compare_to": "SERIES",
                        "right_source": "PRICE:QQQ",
                        "right_transform": "SMA",
                        "right_window": 100,
                    }
                ],
            },
            "stop_loss_pct": 9.0,
            "fees_bps": 5.0,
            "slippage_bps": 5.0,
        },
    },
    {
        "template_id": "duration-bond-real-rate-peak",
        "title": "Treasury Duration (TLT) Falling Real-Rate & Fed Easing Cycle",
        "description": "Long TLT (20+ Yr Treasuries) when 10Y Real Yield 20D momentum turns negative AND Composite PMI < 51.",
        "spec": {
            "name": "Treasury Duration Falling Real-Rate Cycle",
            "target_symbol": "TLT",
            "benchmark_symbol": "TLT",
            "timeframe": "1d",
            "start_date": "2018-01-01",
            "initial_capital": 100000.0,
            "entry_rules": {
                "kind": "GROUP",
                "logic": "AND",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "MACRO:DFII10",
                        "left_transform": "DIFF_ND",
                        "left_window": 20,
                        "operator": "LT",
                        "compare_to": "CONSTANT",
                        "right_constant": -0.05,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "PRICE:TLT",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "GT",
                        "compare_to": "SERIES",
                        "right_source": "PRICE:TLT",
                        "right_transform": "EMA",
                        "right_window": 40,
                    },
                ],
            },
            "exit_rules": {
                "kind": "GROUP",
                "logic": "OR",
                "conditions": [
                    {
                        "kind": "CONDITION",
                        "left_source": "MACRO:DFII10",
                        "left_transform": "DIFF_ND",
                        "left_window": 20,
                        "operator": "GT",
                        "compare_to": "CONSTANT",
                        "right_constant": 0.12,
                    },
                    {
                        "kind": "CONDITION",
                        "left_source": "PRICE:TLT",
                        "left_transform": "LEVEL",
                        "left_window": 1,
                        "operator": "CROSSES_BELOW",
                        "compare_to": "SERIES",
                        "right_source": "PRICE:TLT",
                        "right_transform": "EMA",
                        "right_window": 40,
                    },
                ],
            },
            "stop_loss_pct": 6.0,
            "fees_bps": 5.0,
            "slippage_bps": 5.0,
        },
    },
]


BUILDER_DATA_SOURCES: list[dict[str, str]] = [
    {"id": "PRICE:TARGET", "label": "Target Asset Price (Close)", "group": "Price & Technicals"},
    {"id": "PRICE:SPY", "label": "S&P 500 (SPY) Price", "group": "Price & Technicals"},
    {"id": "PRICE:HYG", "label": "High Yield Bond ETF (HYG)", "group": "Price & Technicals"},
    {"id": "PRICE:TLT", "label": "20+ Yr Treasury ETF (TLT)", "group": "Price & Technicals"},
    {"id": "MACRO:BAMLH0A0HYM2", "label": "US High Yield Credit OAS %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:BAMLC0A0CM", "label": "US Inv Grade Credit OAS %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:DGS10", "label": "US 10Y Treasury Yield %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:DGS2", "label": "US 2Y Treasury Yield %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:DFII10", "label": "10Y TIPS Real Yield %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:T10Y2Y", "label": "2s10s Yield Curve Spread %", "group": "Credit & Fixed Income"},
    {"id": "MACRO:CPIAUCSL", "label": "Headline CPI Inflation", "group": "Macro & Fed"},
    {"id": "MACRO:PCEPILFE", "label": "Core PCE Inflation (Fed Target)", "group": "Macro & Fed"},
    {"id": "MACRO:PPIFIS", "label": "Headline PPI Final Demand", "group": "Macro & Fed"},
    {"id": "MACRO:UNRATE", "label": "US Unemployment Rate %", "group": "Macro & Fed"},
    {"id": "MACRO:NFP_CHANGE", "label": "Nonfarm Payrolls Monthly Δ (k)", "group": "Macro & Fed"},
    {"id": "MACRO:COMPOSITE_PMI", "label": "Composite Regional Fed PMI", "group": "Macro & Fed"},
    {"id": "MACRO:DFEDTARU", "label": "Fed Funds Target Upper %", "group": "Macro & Fed"},
    {"id": "MACRO:NET_FED_LIQ", "label": "Net Fed Liquidity ($B)", "group": "Macro & Fed"},
    {"id": "VOL:VIX", "label": "CBOE VIX (30D Implied Vol)", "group": "Derivatives & Vol"},
    {"id": "VOL:VIX_TERM_RATIO", "label": "VIX / VIX3M Term Structure Ratio", "group": "Derivatives & Vol"},
    {"id": "VOL:VIX9D_VIX_RATIO", "label": "VIX9D / VIX Event Vol Ratio", "group": "Derivatives & Vol"},
    {"id": "VOL:SKEW", "label": "CBOE SKEW Tail-Risk Index", "group": "Derivatives & Vol"},
    {"id": "VOL:REALIZED_VOL_20D", "label": "20D Realized Volatility %", "group": "Derivatives & Vol"},
]


def _compute_rsi(series: pd.Series, window: int = 14) -> pd.Series:
    win = max(2, int(window))
    delta = series.diff()
    gain = delta.clip(lower=0.0).rolling(win, min_periods=win).mean()
    loss = (-delta.clip(upper=0.0)).rolling(win, min_periods=win).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    # Monotonic rally (0 down bars, positive gain) -> RSI = 100; completely flat -> RSI = 50
    zero_loss = loss == 0
    rsi = rsi.mask(zero_loss & (gain > 0), 100.0)
    rsi = rsi.mask(zero_loss & (gain == 0), 50.0)
    return rsi


def _collect_sources(group: RuleGroup, out_macros: set[str], out_mkts: set[str], target_symbol: str) -> None:
    for item in group.conditions:
        if isinstance(item, RuleGroup):
            _collect_sources(item, out_macros, out_mkts, target_symbol)
        else:
            for src in [item.left_source, item.right_source]:
                if not src:
                    continue
                resolved = f"PRICE:{target_symbol}" if src == "PRICE:TARGET" else src
                parts = resolved.split(":")
                if parts[0] == "MACRO" and len(parts) >= 2:
                    out_macros.add(parts[1])
                elif parts[0] == "PRICE" and len(parts) >= 2 and parts[1].upper() != target_symbol.upper():
                    out_mkts.add(parts[1].upper())
                elif parts[0] == "VOL":
                    if parts[1] == "VIX":
                        out_mkts.add("^VIX")
                    elif parts[1] == "VIX_TERM_RATIO":
                        out_mkts.update(["^VIX", "^VIX3M"])
                    elif parts[1] == "VIX9D_VIX_RATIO":
                        out_mkts.update(["^VIX9D", "^VIX"])
                    elif parts[1] == "SKEW":
                        out_mkts.add("^SKEW")


def _extract_transformed_series(
    frame: pd.DataFrame,
    source: str,
    transform: TransformType,
    window: int,
    target_symbol: str,
) -> pd.Series:
    src = f"PRICE:{target_symbol.upper()}" if source == "PRICE:TARGET" else source
    parts = src.split(":")
    win = max(1, int(window))

    # Direct precomputed macro transforms when available
    if parts[0] == "MACRO" and len(parts) >= 2:
        sid = parts[1]
        if transform == "YOY_PCT" and f"MACRO:{sid}:YOY_PCT" in frame.columns:
            return frame[f"MACRO:{sid}:YOY_PCT"].ffill()
        if transform == "MOM_PCT" and f"MACRO:{sid}:MOM_PCT" in frame.columns:
            return frame[f"MACRO:{sid}:MOM_PCT"].ffill()
        if transform == "ZSCORE" and f"MACRO:{sid}:ZSCORE" in frame.columns:
            return frame[f"MACRO:{sid}:ZSCORE"].ffill()
        # For DIFF_ND on CPI/PCE inflation indices, diff the YoY rate if CPI/PCE index, else level
        if sid in ("CPIAUCSL", "CPILFESL", "PPIFIS", "PCEPI", "PCEPILFE") and transform == "DIFF_ND":
            base_s = frame[f"MACRO:{sid}:YOY_PCT"].ffill()
            return base_s - base_s.shift(win)
        base_s = frame[f"MACRO:{sid}:LEVEL"].ffill()
    elif parts[0] == "PRICE" and len(parts) >= 2:
        sym = parts[1].upper()
        if sym == target_symbol.upper():
            base_s = frame["close"]
        else:
            base_s = frame.get(f"MKT:{sym}:CLOSE", pd.Series(np.nan, index=frame.index)).ffill()
    elif parts[0] == "VOL" and src in frame.columns:
        base_s = frame[src].ffill()
    else:
        base_s = pd.Series(np.nan, index=frame.index)

    if transform == "LEVEL":
        return base_s
    if transform == "SMA":
        return base_s.rolling(win, min_periods=min(win, max(1, win // 2))).mean()
    if transform == "EMA":
        return base_s.ewm(span=win, adjust=False).mean()
    if transform == "RSI":
        return _compute_rsi(base_s, win)
    if transform == "ROC_PCT":
        return (base_s / base_s.shift(win).replace(0, np.nan) - 1.0) * 100.0
    if transform == "DIFF_ND":
        return base_s - base_s.shift(win)
    if transform == "YOY_PCT":
        return (base_s / base_s.shift(252).replace(0, np.nan) - 1.0) * 100.0
    if transform == "MOM_PCT":
        return (base_s / base_s.shift(21).replace(0, np.nan) - 1.0) * 100.0
    if transform == "ZSCORE":
        z_win = max(2, win)
        z_min = min(z_win, max(2, z_win // 2))
        m = base_s.rolling(z_win, min_periods=z_min).mean()
        sd = base_s.rolling(z_win, min_periods=z_min).std().replace(0, np.nan)
        return (base_s - m) / sd
    return base_s


def _eval_leaf(frame: pd.DataFrame, leaf: ConditionLeaf, target_symbol: str) -> pd.Series:
    left = _extract_transformed_series(
        frame, leaf.left_source, leaf.left_transform, leaf.left_window, target_symbol
    )
    if leaf.compare_to == "SERIES" and leaf.right_source:
        right = _extract_transformed_series(
            frame, leaf.right_source, leaf.right_transform, leaf.right_window, target_symbol
        )
    else:
        right = pd.Series(float(leaf.right_constant), index=frame.index)

    op = leaf.operator
    if op == "LT":
        res = left < right
    elif op == "GT":
        res = left > right
    elif op == "LTE":
        res = left <= right
    elif op == "GTE":
        res = left >= right
    elif op == "CROSSES_ABOVE":
        res = (left > right) & (left.shift(1) <= right.shift(1))
    elif op == "CROSSES_BELOW":
        res = (left < right) & (left.shift(1) >= right.shift(1))
    else:
        res = pd.Series(False, index=frame.index)
    return res.fillna(False).astype(bool)


def evaluate_rule_group(frame: pd.DataFrame, group: RuleGroup, target_symbol: str) -> pd.Series:
    if not group.conditions:
        return pd.Series(False, index=frame.index)

    evals = [
        evaluate_rule_group(frame, c, target_symbol)
        if isinstance(c, RuleGroup)
        else _eval_leaf(frame, c, target_symbol)
        for c in group.conditions
    ]
    combined = evals[0].copy()
    for s in evals[1:]:
        if group.logic == "AND":
            combined = combined & s
        else:
            combined = combined | s
    return combined.fillna(False).astype(bool)


def run_visual_strategy_backtest(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    spec: VisualStrategySpec,
) -> dict[str, Any]:
    target = spec.target_symbol.upper()
    bench = (spec.benchmark_symbol or target).upper()

    macros: set[str] = set()
    mkts: set[str] = set()
    if bench != target:
        mkts.add(bench)
    _collect_sources(spec.entry_rules, macros, mkts, target)
    _collect_sources(spec.exit_rules, macros, mkts, target)

    # Warm up DuckDB cache
    market.fetch_ohlcv(target, timeframe=spec.timeframe, lookback_days=4000)
    for msym in mkts:
        market.fetch_ohlcv(msym, timeframe=spec.timeframe, lookback_days=4000)
    for sid in macros:
        fred.sync_series(sid)

    if spec.initial_capital <= 0:
        raise ValueError("Initial capital must be greater than 0.")
    try:
        start_dt = pd.to_datetime(spec.start_date)
        end_dt = pd.to_datetime(spec.end_date) if spec.end_date else None
    except Exception as exc:
        raise ValueError(f"Invalid backtest date range: {exc}") from exc
    if end_dt is not None and start_dt >= end_dt:
        raise ValueError(f"Backtest start_date ({spec.start_date}) must be earlier than end_date ({spec.end_date}).")

    # Pull 370 days earlier than start_date so 200-bar SMA / 252-bar YoY warm up cleanly
    warm_start = (start_dt - pd.Timedelta(days=370)).strftime("%Y-%m-%d")
    frame = warehouse.load_pit_aligned_frame(
        base_symbol=target,
        timeframe=spec.timeframe,
        macro_series_ids=sorted(macros),
        market_overlay_symbols=sorted(mkts),
        start_ts=warm_start,
        end_ts=spec.end_date,
    )
    if frame.empty or len(frame) < 20:
        raise ValueError(f"Insufficient price history for {target} from {spec.start_date}.")

    # Derived volatility series
    log_ret = np.log(frame["close"] / frame["close"].shift(1))
    frame["VOL:REALIZED_VOL_20D"] = log_ret.rolling(20, min_periods=5).std() * np.sqrt(252) * 100.0
    if "MKT:^VIX:CLOSE" in frame.columns:
        frame["VOL:VIX"] = frame["MKT:^VIX:CLOSE"]
    if "MKT:^VIX:CLOSE" in frame.columns and "MKT:^VIX3M:CLOSE" in frame.columns:
        frame["VOL:VIX_TERM_RATIO"] = frame["MKT:^VIX:CLOSE"] / frame["MKT:^VIX3M:CLOSE"].replace(0, np.nan)
    if "MKT:^VIX9D:CLOSE" in frame.columns and "MKT:^VIX:CLOSE" in frame.columns:
        frame["VOL:VIX9D_VIX_RATIO"] = frame["MKT:^VIX9D:CLOSE"] / frame["MKT:^VIX:CLOSE"].replace(0, np.nan)
    if "MKT:^SKEW:CLOSE" in frame.columns:
        frame["VOL:SKEW"] = frame["MKT:^SKEW:CLOSE"]

    raw_entries = evaluate_rule_group(frame, spec.entry_rules, target)
    raw_exits = evaluate_rule_group(frame, spec.exit_rules, target)

    # Trim warm-up buffer to user's actual backtest start_date
    active_mask = pd.to_datetime(frame["ts"]) >= start_dt
    bt_frame = frame[active_mask].copy().reset_index(drop=True)
    if len(bt_frame) < 10:
        raise ValueError(f"Insufficient bars for {target} on or after {spec.start_date} (found {len(bt_frame)}).")
    entries = raw_entries[active_mask].reset_index(drop=True)
    exits = raw_exits[active_mask].reset_index(drop=True)

    # Optional max holding bars exit enforcement
    if spec.max_holding_bars and spec.max_holding_bars > 0:
        exits = exits | entries.shift(spec.max_holding_bars, fill_value=False)

    idx_dt = pd.DatetimeIndex(pd.to_datetime(bt_frame["ts"]))
    close_s = pd.Series(bt_frame["close"].to_numpy(dtype=float), index=idx_dt)
    entries_s = pd.Series(entries.to_numpy(dtype=bool), index=idx_dt)
    exits_s = pd.Series(exits.to_numpy(dtype=bool), index=idx_dt)

    pf_kwargs: dict[str, Any] = {
        "close": close_s,
        "entries": entries_s,
        "exits": exits_s,
        "init_cash": float(spec.initial_capital),
        "fees": float(spec.fees_bps) / 10_000.0,
        "slippage": float(spec.slippage_bps) / 10_000.0,
        "freq": "1h" if spec.timeframe == "1h" else "1D",
    }
    if spec.stop_loss_pct and spec.stop_loss_pct > 0:
        pf_kwargs["sl_stop"] = float(spec.stop_loss_pct) / 100.0
    if spec.take_profit_pct and spec.take_profit_pct > 0:
        pf_kwargs["tp_stop"] = float(spec.take_profit_pct) / 100.0

    pf = vbt.Portfolio.from_signals(**pf_kwargs)

    # Benchmark Buy & Hold equity curve (fall back cleanly to target close if benchmark is missing/NaN)
    if bench == target:
        bench_close = close_s
    else:
        b_col = bt_frame.get(f"MKT:{bench}:CLOSE")
        if b_col is not None and b_col.notna().any():
            bench_close = pd.Series(b_col.ffill().bfill().to_numpy(dtype=float), index=idx_dt)
        else:
            bench_close = close_s
    b0 = float(bench_close.iloc[0])
    bench_equity = (
        float(spec.initial_capital) * (bench_close / b0)
        if np.isfinite(b0) and b0 > 0
        else pd.Series(float(spec.initial_capital), index=idx_dt)
    )

    strat_eq = pf.value()
    strat_dd = pf.drawdown() * 100.0
    ts_unix = pd.to_datetime(bt_frame["ts"], utc=True).dt.as_unit("s").astype("int64")

    equity_curve = [
        {
            "time": int(t),
            "strategy": round(float(se), 2) if np.isfinite(se) else round(float(spec.initial_capital), 2),
            "benchmark": round(float(be), 2) if np.isfinite(be) else round(float(spec.initial_capital), 2),
            "drawdown_pct": round(float(dd), 2) if np.isfinite(dd) else 0.0,
        }
        for t, se, be, dd in zip(ts_unix, strat_eq.values, bench_equity.values, strat_dd.values)
    ]

    # Parse readable trades for Trade Log & Causal Chart Buy/Sell Markers
    trades_df = pf.trades.records_readable
    trades_out: list[dict[str, Any]] = []
    markers_out: list[dict[str, Any]] = []

    for idx_row, tr in trades_df.iterrows():
        ent_ts = pd.Timestamp(tr["Entry Timestamp"])
        ext_ts = pd.Timestamp(tr["Exit Timestamp"])
        ent_unix = int(ent_ts.tz_localize("UTC").timestamp()) if ent_ts.tzinfo is None else int(ent_ts.timestamp())
        ext_unix = int(ext_ts.tz_localize("UTC").timestamp()) if ext_ts.tzinfo is None else int(ext_ts.timestamp())
        ret_pct = round(float(tr["Return"]) * 100.0, 2)
        pnl_val = round(float(tr["PnL"]), 2)
        status = str(tr["Status"])

        trades_out.append(
            {
                "trade_id": int(idx_row) + 1,
                "entry_date": str(ent_ts.date()),
                "entry_time": ent_unix,
                "entry_price": round(float(tr["Avg Entry Price"]), 2),
                "exit_date": str(ext_ts.date()) if status == "Closed" else "OPEN",
                "exit_time": ext_unix,
                "exit_price": round(float(tr["Avg Exit Price"]), 2),
                "return_pct": ret_pct,
                "pnl": pnl_val,
                "status": status,
            }
        )
        markers_out.append(
            {
                "time": ent_unix,
                "type": "BUY",
                "price": round(float(tr["Avg Entry Price"]), 2),
                "label": f"BUY #{int(idx_row)+1}",
            }
        )
        if status == "Closed":
            markers_out.append(
                {
                    "time": ext_unix,
                    "type": "SELL",
                    "price": round(float(tr["Avg Exit Price"]), 2),
                    "label": f"EXIT {ret_pct:+.1f}%",
                }
            )

    def _safe_stat(val: Any, scale: float = 1.0) -> float:
        try:
            f = float(val) * scale
            return round(f, 2) if np.isfinite(f) else 0.0
        except Exception:
            return 0.0

    bench_total_ret = ((float(bench_equity.iloc[-1]) / float(spec.initial_capital)) - 1.0) * 100.0
    in_pos = (pf.assets() > 0).mean() * 100.0

    return {
        "strategy_name": spec.name,
        "target_symbol": target,
        "benchmark_symbol": bench,
        "start_date": str(idx_dt[0].date()),
        "end_date": str(idx_dt[-1].date()),
        "metrics": {
            "total_return_pct": _safe_stat(pf.total_return(), 100.0),
            "benchmark_return_pct": round(bench_total_ret, 2),
            "alpha_vs_benchmark_pct": round(_safe_stat(pf.total_return(), 100.0) - bench_total_ret, 2),
            "cagr_pct": _safe_stat(pf.annualized_return(), 100.0),
            "sharpe_ratio": _safe_stat(pf.sharpe_ratio()),
            "sortino_ratio": _safe_stat(pf.sortino_ratio()),
            "calmar_ratio": _safe_stat(pf.calmar_ratio()),
            "max_drawdown_pct": _safe_stat(pf.max_drawdown(), 100.0),
            "win_rate_pct": _safe_stat(pf.trades.win_rate(), 100.0) if len(trades_out) > 0 else 0.0,
            "profit_factor": _safe_stat(pf.trades.profit_factor()) if len(trades_out) > 0 else 0.0,
            "total_trades": len(trades_out),
            "exposure_time_pct": round(float(in_pos), 1),
            "final_equity": round(float(strat_eq.iloc[-1]), 2),
        },
        "equity_curve": equity_curve,
        "trades": list(reversed(trades_out)),
        "chart_markers": sorted(markers_out, key=lambda x: x["time"]),
    }
