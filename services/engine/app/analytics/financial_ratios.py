"""10-Year Historical 5-Family Financial Ratios Engine (Split-Adjusted Daily/Weekly Alignment vs Stock Price)."""

from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd
import yfinance as yf


RATIO_FAMILIES: list[dict[str, str]] = [
    {
        "id": "LIQUIDITY",
        "label": "Liquidity Ratios",
        "short": "LIQUIDITY",
        "description": "Short-term balance sheet cash & working capital capacity to meet near-term obligations.",
    },
    {
        "id": "SOLVENCY",
        "label": "Solvency & Leverage Ratios",
        "short": "SOLVENCY & LEVERAGE",
        "description": "Long-term debt load, capital structure leverage, and operating interest coverage.",
    },
    {
        "id": "EFFICIENCY",
        "label": "Efficiency & Activity Ratios",
        "short": "EFFICIENCY",
        "description": "How effectively assets, inventory, receivables, and CapEx generate revenue.",
    },
    {
        "id": "PROFITABILITY",
        "label": "Profitability Ratios",
        "short": "PROFITABILITY",
        "description": "Margin structure and returns generated on equity, assets, and invested capital.",
    },
    {
        "id": "VALUATION",
        "label": "Market Value & Valuation Ratios",
        "short": "MARKET VALUE & VALUATION",
        "description": "Historical price & enterprise multiples computed daily/weekly vs split-adjusted stock price.",
    },
]


RATIO_CATALOG: list[dict[str, Any]] = [
    # 1. LIQUIDITY RATIOS
    {"id": "current_ratio", "family": "LIQUIDITY", "label": "Current Ratio", "unit": "x", "formula": "Current Assets / Current Liabilities", "higher_is_better": True},
    {"id": "quick_ratio", "family": "LIQUIDITY", "label": "Quick Ratio (Acid-Test)", "unit": "x", "formula": "(Cash + ST Inv + Receivables) / Current Liabilities", "higher_is_better": True},
    {"id": "cash_ratio", "family": "LIQUIDITY", "label": "Cash Ratio", "unit": "x", "formula": "Total Cash & ST Inv / Current Liabilities", "higher_is_better": True},
    {"id": "ocf_ratio", "family": "LIQUIDITY", "label": "Operating Cash Flow Ratio", "unit": "x", "formula": "TTM Operating Cash Flow / Current Liabilities", "higher_is_better": True},
    {"id": "nwc_to_assets_pct", "family": "LIQUIDITY", "label": "Net Working Capital / Assets", "unit": "%", "formula": "(Current Assets − Current Liab) / Total Assets", "higher_is_better": True},
    # 2. SOLVENCY & LEVERAGE RATIOS
    {"id": "debt_to_equity", "family": "SOLVENCY", "label": "Debt-to-Equity (D/E)", "unit": "x", "formula": "Total Debt / Stockholders' Equity", "higher_is_better": False},
    {"id": "debt_to_assets_pct", "family": "SOLVENCY", "label": "Debt-to-Assets %", "unit": "%", "formula": "Total Debt / Total Assets", "higher_is_better": False},
    {"id": "net_debt_to_ebitda", "family": "SOLVENCY", "label": "Net Debt / EBITDA", "unit": "x", "formula": "(Total Debt − Cash) / TTM EBITDA", "higher_is_better": False},
    {"id": "interest_coverage", "family": "SOLVENCY", "label": "Interest Coverage (EBIT/Int)", "unit": "x", "formula": "TTM Operating Income / |TTM Interest Expense|", "higher_is_better": True},
    {"id": "equity_multiplier", "family": "SOLVENCY", "label": "Financial Leverage (Assets/Eq)", "unit": "x", "formula": "Total Assets / Stockholders' Equity", "higher_is_better": False},
    {"id": "cash_to_debt_pct", "family": "SOLVENCY", "label": "Cash-to-Debt Coverage %", "unit": "%", "formula": "Total Cash & ST Inv / Total Debt", "higher_is_better": True},
    # 3. EFFICIENCY RATIOS
    {"id": "asset_turnover", "family": "EFFICIENCY", "label": "Total Asset Turnover", "unit": "x", "formula": "TTM Revenue / Total Assets", "higher_is_better": True},
    {"id": "inventory_turnover", "family": "EFFICIENCY", "label": "Inventory Turnover", "unit": "x", "formula": "TTM Cost of Revenue / Inventory", "higher_is_better": True},
    {"id": "receivables_turnover", "family": "EFFICIENCY", "label": "Receivables Turnover", "unit": "x", "formula": "TTM Revenue / Accounts Receivable", "higher_is_better": True},
    {"id": "dso_days", "family": "EFFICIENCY", "label": "Days Sales Outstanding (DSO)", "unit": "d", "formula": "365 / Receivables Turnover", "higher_is_better": False},
    {"id": "dio_days", "family": "EFFICIENCY", "label": "Days Inventory Outstanding (DIO)", "unit": "d", "formula": "365 / Inventory Turnover", "higher_is_better": False},
    {"id": "capex_to_rev_pct", "family": "EFFICIENCY", "label": "CapEx / Revenue Intensity", "unit": "%", "formula": "|TTM CapEx| / TTM Revenue", "higher_is_better": False},
    # 4. PROFITABILITY RATIOS
    {"id": "gross_margin_pct", "family": "PROFITABILITY", "label": "Gross Profit Margin", "unit": "%", "formula": "TTM Gross Profit / TTM Revenue", "higher_is_better": True},
    {"id": "operating_margin_pct", "family": "PROFITABILITY", "label": "Operating Margin (EBIT)", "unit": "%", "formula": "TTM EBIT / TTM Revenue", "higher_is_better": True},
    {"id": "ebitda_margin_pct", "family": "PROFITABILITY", "label": "EBITDA Margin", "unit": "%", "formula": "TTM EBITDA / TTM Revenue", "higher_is_better": True},
    {"id": "net_margin_pct", "family": "PROFITABILITY", "label": "Net Profit Margin", "unit": "%", "formula": "TTM Net Income / TTM Revenue", "higher_is_better": True},
    {"id": "roe_pct", "family": "PROFITABILITY", "label": "Return on Equity (ROE)", "unit": "%", "formula": "TTM Net Income / Stockholders' Equity", "higher_is_better": True},
    {"id": "roa_pct", "family": "PROFITABILITY", "label": "Return on Assets (ROA)", "unit": "%", "formula": "TTM Net Income / Total Assets", "higher_is_better": True},
    {"id": "roic_pct", "family": "PROFITABILITY", "label": "Return on Invested Capital (ROIC)", "unit": "%", "formula": "TTM NOPAT / (Debt + Equity − Cash)", "higher_is_better": True},
    {"id": "fcf_margin_pct", "family": "PROFITABILITY", "label": "Free Cash Flow Margin", "unit": "%", "formula": "TTM Free Cash Flow / TTM Revenue", "higher_is_better": True},
    # 5. MARKET VALUE & VALUATION RATIOS
    {"id": "pe_ratio", "family": "VALUATION", "label": "Price / Earnings (P/E TTM)", "unit": "x", "formula": "Market Cap / TTM Net Income", "higher_is_better": False},
    {"id": "ps_ratio", "family": "VALUATION", "label": "Price / Sales (P/S TTM)", "unit": "x", "formula": "Market Cap / TTM Revenue", "higher_is_better": False},
    {"id": "pb_ratio", "family": "VALUATION", "label": "Price / Book (P/B)", "unit": "x", "formula": "Market Cap / Stockholders' Equity", "higher_is_better": False},
    {"id": "p_fcf_ratio", "family": "VALUATION", "label": "Price / Free Cash Flow (P/FCF)", "unit": "x", "formula": "Market Cap / TTM Free Cash Flow", "higher_is_better": False},
    {"id": "ev_to_ebitda", "family": "VALUATION", "label": "EV / EBITDA", "unit": "x", "formula": "Enterprise Value / TTM EBITDA", "higher_is_better": False},
    {"id": "ev_to_sales", "family": "VALUATION", "label": "EV / Sales", "unit": "x", "formula": "Enterprise Value / TTM Revenue", "higher_is_better": False},
    {"id": "earnings_yield_pct", "family": "VALUATION", "label": "Earnings Yield (E/P)", "unit": "%", "formula": "TTM Net Income / Market Cap", "higher_is_better": True},
    {"id": "fcf_yield_pct", "family": "VALUATION", "label": "Free Cash Flow Yield", "unit": "%", "formula": "TTM Free Cash Flow / Market Cap", "higher_is_better": True},
]


def _safe_div(num: float | None, den: float | None, scale: float = 1.0, lo: float = -500.0, hi: float = 500.0) -> float | None:
    if num is None or den is None or not np.isfinite(num) or not np.isfinite(den):
        return None
    if abs(den) < 1e-6:
        return None
    v = (num / den) * scale
    if not np.isfinite(v) or v < lo or v > hi:
        return None
    return round(float(v), 2)


def _matrix_to_period_dict(stmt: dict[str, Any] | None) -> dict[str, dict[str, float | None]]:
    """Map {period_end_iso: {row_key: value}} from a StatementMatrix."""
    if not stmt:
        return {}
    periods = stmt.get("periods") or []
    rows = stmt.get("rows") or []
    out: dict[str, dict[str, float | None]] = {p: {} for p in periods}
    for row in rows:
        key = row.get("key")
        vals = row.get("values") or {}
        for p in periods:
            v = vals.get(p)
            out[p][key] = float(v) if v is not None else None
    return out


def _forward_split_multiplier(filed_iso: str, splits: list[tuple[str, float]]) -> float:
    """Product of all stock splits occurring strictly AFTER the filing date so shares match split-adjusted price."""
    if not splits or not filed_iso:
        return 1.0
    mult = 1.0
    for s_date, ratio in splits:
        if s_date > filed_iso and ratio > 0:
            mult *= ratio
    return mult


def build_historical_ratios_dataset(
    symbol: str,
    statements_bundle: dict[str, Any],
    price_bars_df: pd.DataFrame,
    splits: list[tuple[str, float]] | None = None,
    current_shares_m: float | None = None,
    company_name: str | None = None,
) -> dict[str, Any]:
    """
    Constructs a 10-year weekly point-in-time dataset aligning stock price with all 33 ratios
    across Liquidity, Solvency/Leverage, Efficiency, Profitability, and Market Value/Valuation.
    """
    sym = symbol.upper()
    splits_list = splits or []

    # 1. Prepare clean weekly Friday-close stock price timeline (up to 10 years)
    if price_bars_df is None or price_bars_df.empty:
        return {
            "symbol": sym,
            "name": company_name or sym,
            "source": statements_bundle.get("source", "UNAVAILABLE"),
            "dates": [],
            "prices": [],
            "families": RATIO_FAMILIES,
            "catalog": RATIO_CATALOG,
            "series": {r["id"]: [] for r in RATIO_CATALOG},
        }

    px_df = price_bars_df.copy()
    px_df["ts"] = pd.to_datetime(px_df["ts"])
    px_df = px_df.sort_values("ts").dropna(subset=["close"])
    cutoff_10y = px_df["ts"].max() - pd.Timedelta(days=3665)
    px_df = px_df[px_df["ts"] >= cutoff_10y]
    weekly_px = (
        px_df.set_index("ts")["close"]
        .resample("W-FRI")
        .last()
        .dropna()
        .reset_index()
        .rename(columns={"ts": "dt", "close": "price"})
    )
    if weekly_px.empty:
        weekly_px = px_df[["ts", "close"]].rename(columns={"ts": "dt", "close": "price"})

    # 2. Extract Annual (10-K) and Quarterly (10-Q + Q4) maps
    stmts = statements_bundle.get("statements") or statements_bundle
    annual_grp = stmts.get("annual") or {}
    quarterly_grp = stmts.get("quarterly") or {}

    inc_a = _matrix_to_period_dict(annual_grp.get("income"))
    bal_a = _matrix_to_period_dict(annual_grp.get("balance"))
    cf_a = _matrix_to_period_dict(annual_grp.get("cashflow"))
    meta_a = (annual_grp.get("income") or {}).get("period_meta") or {}

    inc_q = _matrix_to_period_dict(quarterly_grp.get("income"))
    bal_q = _matrix_to_period_dict(quarterly_grp.get("balance"))
    cf_q = _matrix_to_period_dict(quarterly_grp.get("cashflow"))
    meta_q = (quarterly_grp.get("income") or {}).get("period_meta") or {}

    flow_keys = (
        "total_revenue",
        "cost_of_revenue",
        "gross_profit",
        "operating_income",
        "da_expense",
        "ebitda",
        "interest_expense",
        "pretax_income",
        "tax_provision",
        "net_income",
        "operating_cf",
        "capex",
        "free_cf",
    )

    # 3. Build chronological fundamental snapshots (TTMs from 4 consecutive quarters + Annual 10-K stitched cleanly)
    snapshots_by_date: dict[str, dict[str, float | None]] = {}

    def _extract_balance_and_shares(
        p: str,
        bal_map: dict[str, dict[str, float | None]],
        inc_map: dict[str, dict[str, float | None]],
        filed_iso: str,
    ) -> dict[str, float | None]:
        b = bal_map.get(p) or {}
        inc = inc_map.get(p) or {}
        cash = b.get("total_cash")
        if cash is None:
            c1 = b.get("cash_equiv")
            c2 = b.get("short_term_inv")
            if c1 is not None:
                cash = c1 + (c2 or 0.0)
        tot_debt = b.get("total_debt")
        if tot_debt is None and (b.get("short_term_debt") is not None or b.get("long_term_debt") is not None):
            tot_debt = (b.get("short_term_debt") or 0.0) + (b.get("long_term_debt") or 0.0)

        raw_shares = inc.get("diluted_shares_m") or inc.get("basic_shares_m") or b.get("shares_ending_m")
        adj_shares: float | None = None
        if raw_shares is not None and raw_shares > 0:
            mult = _forward_split_multiplier(filed_iso or p, splits_list)
            adj_shares = raw_shares * mult
            # Guard against SEC restated shares getting double-multiplied if latest shares are known
            if current_shares_m and current_shares_m > 0:
                if abs(raw_shares - current_shares_m) / current_shares_m < 0.35 and mult > 1.5:
                    adj_shares = raw_shares
                elif adj_shares > current_shares_m * 3.5 and mult > 1.5:
                    adj_shares = raw_shares

        return {
            "total_cash": cash,
            "receivables": b.get("receivables"),
            "inventory": b.get("inventory"),
            "current_assets": b.get("current_assets"),
            "total_assets": b.get("total_assets"),
            "current_liabilities": b.get("current_liabilities"),
            "total_debt": tot_debt,
            "total_liabilities": b.get("total_liabilities"),
            "stockholders_equity": b.get("stockholders_equity"),
            "adj_shares_m": adj_shares,
        }

    # First seed from Annual 10-K filings (covers deep 10Y+ history cleanly)
    for p in sorted(set(inc_a.keys()) | set(bal_a.keys())):
        i_row = inc_a.get(p) or {}
        c_row = cf_a.get(p) or {}
        filed_iso = str((meta_a.get(p) or {}).get("filed") or p)
        snap = _extract_balance_and_shares(p, bal_a, inc_a, filed_iso)
        for fk in flow_keys:
            snap[fk] = i_row.get(fk) if i_row.get(fk) is not None else c_row.get(fk)
        # Ensure derived EBITDA / FCF if missing
        if snap.get("ebitda") is None and snap.get("operating_income") is not None:
            da_v = snap.get("da_expense") or c_row.get("da_cf") or 0.0
            snap["ebitda"] = snap["operating_income"] + abs(da_v)
        if snap.get("free_cf") is None and snap.get("operating_cf") is not None and snap.get("capex") is not None:
            snap["free_cf"] = snap["operating_cf"] - abs(snap["capex"])
        snapshots_by_date[p] = snap

    # Next overlay Rolling 4-Quarter TTM snapshots for higher quarterly granularity
    q_dates_asc = sorted(set(inc_q.keys()) | set(bal_q.keys()))
    for idx, p in enumerate(q_dates_asc):
        if idx < 3:
            continue
        win = q_dates_asc[idx - 3 : idx + 1]
        try:
            span_days = (date.fromisoformat(win[-1]) - date.fromisoformat(win[0])).days
        except Exception:
            continue
        # Ensure the 4 quarters actually span ~1 year (240 to 420 days), not a multi-year gap
        if not (240 <= span_days <= 420):
            continue
        filed_iso = str((meta_q.get(p) or {}).get("filed") or p)
        snap = _extract_balance_and_shares(p, bal_q, inc_q, filed_iso)
        for fk in flow_keys:
            vals = []
            for qp in win:
                v = (inc_q.get(qp) or {}).get(fk)
                if v is None:
                    v = (cf_q.get(qp) or {}).get(fk)
                if v is not None:
                    vals.append(v)
            snap[fk] = round(sum(vals), 2) if len(vals) == 4 else None
        if snap.get("ebitda") is None and snap.get("operating_income") is not None:
            da_vals = [
                (inc_q.get(qp) or {}).get("da_expense") or (cf_q.get(qp) or {}).get("da_cf")
                for qp in win
            ]
            da_clean = [abs(x) for x in da_vals if x is not None]
            if len(da_clean) == 4:
                snap["ebitda"] = round(snap["operating_income"] + sum(da_clean), 2)
        if snap.get("free_cf") is None and snap.get("operating_cf") is not None and snap.get("capex") is not None:
            snap["free_cf"] = round(snap["operating_cf"] - abs(snap["capex"]), 2)
        # Prefer quarterly TTM snapshot for mid-year quarters, but NEVER overwrite audited 10-K FY fields with None!
        if snap.get("total_revenue") is not None or snap.get("total_assets") is not None:
            existing_fy = snapshots_by_date.get(p)
            if existing_fy is not None:
                merged_snap = dict(existing_fy)
                for k, v in snap.items():
                    if merged_snap.get(k) is None and v is not None:
                        merged_snap[k] = v
                snapshots_by_date[p] = merged_snap
            else:
                snapshots_by_date[p] = snap

    if not snapshots_by_date:
        return {
            "symbol": sym,
            "name": company_name or sym,
            "source": statements_bundle.get("source", "UNAVAILABLE"),
            "dates": [str(d.date()) for d in weekly_px["dt"]],
            "prices": [round(float(x), 2) for x in weekly_px["price"]],
            "families": RATIO_FAMILIES,
            "catalog": RATIO_CATALOG,
            "series": {r["id"]: [None] * len(weekly_px) for r in RATIO_CATALOG},
        }

    # Build chronological DataFrame of fundamental snapshots & forward-fill short unfiled quarterly gaps (up to 4 quarters)
    snap_rows = []
    for dt_iso in sorted(snapshots_by_date.keys()):
        row = {"dt": pd.to_datetime(dt_iso), **snapshots_by_date[dt_iso]}
        snap_rows.append(row)
    fund_df = pd.DataFrame(snap_rows).sort_values("dt").reset_index(drop=True)

    # Carry forward isolated annual-only raw lines (e.g. D&A, Total Debt, OCF, CapEx when omitted in 10-Q) up to 4 snapshots
    ffill_cols = [
        "total_cash",
        "receivables",
        "inventory",
        "current_assets",
        "total_assets",
        "current_liabilities",
        "total_debt",
        "total_liabilities",
        "stockholders_equity",
        "da_expense",
        "interest_expense",
        "operating_cf",
        "capex",
    ]
    for col in ffill_cols:
        if col in fund_df.columns:
            fund_df[col] = fund_df[col].ffill(limit=4)

    # Recompute derived EBITDA & Free Cash Flow from fresh EBIT/OCF + component D&A/CapEx so EBITDA >= EBIT always holds
    if "operating_income" in fund_df.columns and "da_expense" in fund_df.columns:
        if "ebitda" not in fund_df.columns:
            fund_df["ebitda"] = np.nan
        missing_ebitda = fund_df["ebitda"].isna() & fund_df["operating_income"].notna() & fund_df["da_expense"].notna()
        fund_df.loc[missing_ebitda, "ebitda"] = (
            fund_df.loc[missing_ebitda, "operating_income"] + fund_df.loc[missing_ebitda, "da_expense"].abs()
        )
    if "operating_cf" in fund_df.columns and "capex" in fund_df.columns:
        if "free_cf" not in fund_df.columns:
            fund_df["free_cf"] = np.nan
        missing_fcf = fund_df["free_cf"].isna() & fund_df["operating_cf"].notna() & fund_df["capex"].notna()
        fund_df.loc[missing_fcf, "free_cf"] = (
            fund_df.loc[missing_fcf, "operating_cf"] - fund_df.loc[missing_fcf, "capex"].abs()
        )

    # Forward-fill shares if missing on isolated quarters, fallback to current shares
    if "adj_shares_m" in fund_df.columns:
        fund_df["adj_shares_m"] = fund_df["adj_shares_m"].ffill().bfill()
    if current_shares_m and current_shares_m > 0:
        if "adj_shares_m" not in fund_df.columns or fund_df["adj_shares_m"].isna().all():
            fund_df["adj_shares_m"] = current_shares_m
        else:
            fund_df["adj_shares_m"] = fund_df["adj_shares_m"].fillna(current_shares_m)

    # 4. Point-in-time ASOF join of weekly stock prices onto fundamental snapshots
    aligned = pd.merge_asof(
        weekly_px.sort_values("dt"),
        fund_df.sort_values("dt"),
        on="dt",
        direction="backward",
    )

    dates_out = [str(d.date()) for d in aligned["dt"]]
    prices_out = [round(float(p), 2) for p in aligned["price"]]
    series_out: dict[str, list[float | None]] = {r["id"]: [] for r in RATIO_CATALOG}

    def _f(rec: Any, col: str) -> float | None:
        v = rec.get(col)
        if v is None or pd.isna(v):
            return None
        fv = float(v)
        return fv if np.isfinite(fv) else None

    for _, row in aligned.iterrows():
        px = _f(row, "price")
        rev = _f(row, "total_revenue")
        cor = _f(row, "cost_of_revenue")
        gp = _f(row, "gross_profit")
        if gp is None and rev is not None and cor is not None:
            gp = rev - cor
        ebit = _f(row, "operating_income")
        ebitda = _f(row, "ebitda")
        int_exp = _f(row, "interest_expense")
        ebt = _f(row, "pretax_income")
        tax = _f(row, "tax_provision")
        ni = _f(row, "net_income")
        ocf = _f(row, "operating_cf")
        capex = _f(row, "capex")
        fcf = _f(row, "free_cf")

        cash = _f(row, "total_cash")
        ar = _f(row, "receivables")
        inv = _f(row, "inventory")
        ca = _f(row, "current_assets")
        ta = _f(row, "total_assets")
        cl = _f(row, "current_liabilities")
        debt = _f(row, "total_debt")
        eq = _f(row, "stockholders_equity")
        sh = _f(row, "adj_shares_m")

        net_debt = (debt - cash) if (debt is not None and cash is not None) else None
        nwc = (ca - cl) if (ca is not None and cl is not None) else None
        eff_tax = float(np.clip((tax / ebt), 0.0, 0.45)) if (ebt and ebt > 0 and tax is not None) else 0.21
        nopat = ebit * (1.0 - eff_tax) if ebit is not None else None
        inv_cap = (debt + eq - cash) if (debt is not None and eq is not None and cash is not None) else (
            (debt + eq) if (debt is not None and eq is not None) else eq
        )

        mkt_cap = (px * sh) if (px is not None and px > 0 and sh is not None and sh > 0) else None
        ev = (mkt_cap + (debt or 0.0) - (cash or 0.0)) if mkt_cap is not None else None

        # 1. LIQUIDITY
        quick_num = (cash or 0.0) + (ar or 0.0) if (cash is not None or ar is not None) else None
        series_out["current_ratio"].append(_safe_div(ca, cl, 1.0, 0.0, 200.0))
        series_out["quick_ratio"].append(_safe_div(quick_num, cl, 1.0, 0.0, 200.0))
        series_out["cash_ratio"].append(_safe_div(cash, cl, 1.0, 0.0, 200.0))
        series_out["ocf_ratio"].append(_safe_div(ocf, cl, 1.0, -50.0, 200.0))
        series_out["nwc_to_assets_pct"].append(_safe_div(nwc, ta, 100.0, -200.0, 200.0))

        # 2. SOLVENCY & LEVERAGE
        series_out["debt_to_equity"].append(_safe_div(debt, eq if (eq and eq > 0) else None, 1.0, 0.0, 200.0))
        series_out["debt_to_assets_pct"].append(_safe_div(debt, ta, 100.0, 0.0, 300.0))
        series_out["net_debt_to_ebitda"].append(_safe_div(net_debt, ebitda if (ebitda and ebitda > 0) else None, 1.0, -50.0, 100.0))
        series_out["interest_coverage"].append(
            _safe_div(ebit, abs(int_exp) if (int_exp is not None and abs(int_exp) > 0.1) else None, 1.0, -500.0, 5000.0)
        )
        series_out["equity_multiplier"].append(_safe_div(ta, eq if (eq and eq > 0) else None, 1.0, 0.0, 200.0))
        series_out["cash_to_debt_pct"].append(_safe_div(cash, debt if (debt and debt > 0) else None, 100.0, 0.0, 10000.0))

        # 3. EFFICIENCY
        inv_turn = _safe_div(abs(cor) if cor is not None else None, inv if (inv and inv > 0) else None, 1.0, 0.0, 500.0)
        rec_turn = _safe_div(rev, ar if (ar and ar > 0) else None, 1.0, 0.0, 500.0)
        series_out["asset_turnover"].append(_safe_div(rev, ta, 1.0, 0.0, 50.0))
        series_out["inventory_turnover"].append(inv_turn)
        series_out["receivables_turnover"].append(rec_turn)
        series_out["dso_days"].append(_safe_div(365.0, rec_turn, 1.0, 0.0, 1000.0))
        series_out["dio_days"].append(_safe_div(365.0, inv_turn, 1.0, 0.0, 1000.0))
        series_out["capex_to_rev_pct"].append(_safe_div(abs(capex) if capex is not None else None, rev, 100.0, 0.0, 300.0))

        # 4. PROFITABILITY
        series_out["gross_margin_pct"].append(_safe_div(gp, rev, 100.0, -500.0, 500.0))
        series_out["operating_margin_pct"].append(_safe_div(ebit, rev, 100.0, -500.0, 500.0))
        series_out["ebitda_margin_pct"].append(_safe_div(ebitda, rev, 100.0, -500.0, 500.0))
        series_out["net_margin_pct"].append(_safe_div(ni, rev, 100.0, -500.0, 500.0))
        series_out["roe_pct"].append(_safe_div(ni, eq if (eq and eq > 0) else None, 100.0, -1000.0, 2000.0))
        series_out["roa_pct"].append(_safe_div(ni, ta, 100.0, -500.0, 500.0))
        series_out["roic_pct"].append(_safe_div(nopat, inv_cap if (inv_cap and inv_cap > 0) else None, 100.0, -500.0, 1000.0))
        series_out["fcf_margin_pct"].append(_safe_div(fcf, rev, 100.0, -500.0, 500.0))

        # 5. MARKET VALUE & VALUATION
        series_out["pe_ratio"].append(_safe_div(mkt_cap, ni if (ni and ni > 0) else None, 1.0, 0.5, 2000.0))
        series_out["ps_ratio"].append(_safe_div(mkt_cap, rev if (rev and rev > 0) else None, 1.0, 0.05, 500.0))
        series_out["pb_ratio"].append(_safe_div(mkt_cap, eq if (eq and eq > 0) else None, 1.0, 0.05, 500.0))
        series_out["p_fcf_ratio"].append(_safe_div(mkt_cap, fcf if (fcf and fcf > 0) else None, 1.0, 0.5, 2000.0))
        series_out["ev_to_ebitda"].append(_safe_div(ev if (ev and ev > 0) else None, ebitda if (ebitda and ebitda > 0) else None, 1.0, 0.5, 1500.0))
        series_out["ev_to_sales"].append(_safe_div(ev if (ev and ev > 0) else None, rev if (rev and rev > 0) else None, 1.0, 0.05, 500.0))
        series_out["earnings_yield_pct"].append(_safe_div(ni, mkt_cap, 100.0, -100.0, 100.0))
        series_out["fcf_yield_pct"].append(_safe_div(fcf, mkt_cap, 100.0, -100.0, 100.0))

    return {
        "symbol": sym,
        "name": company_name or statements_bundle.get("entity_name") or sym,
        "source": statements_bundle.get("source", "SEC_EDGAR_XBRL"),
        "dates": dates_out,
        "prices": prices_out,
        "families": RATIO_FAMILIES,
        "catalog": RATIO_CATALOG,
        "series": series_out,
    }


def fetch_stock_splits_list(symbol: str) -> tuple[list[tuple[str, float]], float | None]:
    """Fetch historical stock split dates/ratios and latest shares outstanding (in millions)."""
    splits_out: list[tuple[str, float]] = []
    cur_shares_m: float | None = None
    try:
        tkr = yf.Ticker(symbol.upper())
        sp = tkr.splits
        if sp is not None and not sp.empty:
            for idx_dt, ratio in sp.items():
                r = float(ratio)
                if r > 0 and r != 1.0:
                    splits_out.append((str(idx_dt)[:10], r))
        fi = getattr(tkr, "fast_info", None)
        if fi is not None:
            sh = fi.get("shares") if isinstance(fi, dict) else getattr(fi, "shares", None)
            if sh and float(sh) > 0:
                cur_shares_m = float(sh) / 1e6
    except Exception:
        pass
    return splits_out, cur_shares_m
