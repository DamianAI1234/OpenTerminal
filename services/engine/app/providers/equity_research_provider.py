"""Standardized 3-Statement Company Financials & Wall Street Consensus Estimates Provider."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any

import numpy as np
import pandas as pd
import yfinance as yf


INCOME_LINE_SPEC: list[tuple[str, str, list[str], bool]] = [
    ("total_revenue", "Total Revenue", ["Total Revenue", "Operating Revenue"], False),
    ("cost_of_revenue", "Cost of Revenue", ["Cost Of Revenue", "Reconciled Cost Of Revenue"], False),
    ("gross_profit", "Gross Profit", ["Gross Profit"], False),
    ("gross_margin_pct", "Gross Margin %", [], True),
    ("rd_expense", "Research & Development", ["Research And Development"], False),
    ("sga_expense", "SG&A Expenses", ["Selling General And Administration"], False),
    ("operating_expense", "Total Operating Expenses", ["Operating Expense", "Total Expenses"], False),
    ("ebitda", "EBITDA", ["EBITDA", "Normalized EBITDA"], False),
    ("ebitda_margin_pct", "EBITDA Margin %", [], True),
    ("da_expense", "Depreciation & Amortization", ["Reconciled Depreciation", "Depreciation And Amortization In Income Statement"], False),
    ("operating_income", "Operating Income (EBIT)", ["Operating Income", "EBIT"], False),
    ("operating_margin_pct", "Operating Margin %", [], True),
    ("interest_expense", "Interest Expense", ["Interest Expense", "Interest Expense Non Operating"], False),
    ("pretax_income", "Pre-Tax Income (EBT)", ["Pretax Income"], False),
    ("tax_provision", "Income Tax Provision", ["Tax Provision"], False),
    ("net_income", "Net Income", ["Net Income", "Net Income Common Stockholders"], False),
    ("net_margin_pct", "Net Margin %", [], True),
    ("diluted_eps", "Diluted EPS ($)", ["Diluted EPS", "Basic EPS"], True),
    ("diluted_shares_m", "Diluted Shares (M)", ["Diluted Average Shares", "Basic Average Shares"], False),
]

BALANCE_LINE_SPEC: list[tuple[str, str, list[str], bool]] = [
    ("cash_equiv", "Cash & Equivalents", ["Cash And Cash Equivalents"], False),
    ("short_term_inv", "Short-Term Investments", ["Other Short Term Investments"], False),
    ("total_cash", "Total Cash & ST Investments", ["Cash Cash Equivalents And Short Term Investments"], False),
    ("receivables", "Accounts Receivable", ["Accounts Receivable", "Receivables"], False),
    ("inventory", "Inventory", ["Inventory"], False),
    ("current_assets", "Total Current Assets", ["Current Assets"], False),
    ("net_ppe", "Net PP&E", ["Net PPE"], False),
    ("goodwill_intang", "Goodwill & Intangibles", ["Goodwill And Other Intangible Assets", "Goodwill"], False),
    ("total_assets", "Total Assets", ["Total Assets"], False),
    ("accounts_payable", "Accounts Payable", ["Accounts Payable"], False),
    ("short_term_debt", "Short-Term / Current Debt", ["Current Debt", "Current Debt And Capital Lease Obligation"], False),
    ("current_liabilities", "Total Current Liabilities", ["Current Liabilities"], False),
    ("long_term_debt", "Long-Term Debt", ["Long Term Debt", "Long Term Debt And Capital Lease Obligation"], False),
    ("total_debt", "Total Debt", ["Total Debt"], False),
    ("total_liabilities", "Total Liabilities", ["Total Liabilities Net Minority Interest"], False),
    ("retained_earnings", "Retained Earnings", ["Retained Earnings"], False),
    ("stockholders_equity", "Total Stockholders' Equity", ["Stockholders Equity", "Common Stock Equity"], False),
    ("net_debt", "Net Debt (Debt - Cash)", ["Net Debt"], False),
    ("working_capital", "Working Capital", ["Working Capital"], False),
]

CASHFLOW_LINE_SPEC: list[tuple[str, str, list[str], bool]] = [
    ("operating_cf", "Cash from Operations (OCF)", ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"], False),
    ("da_cf", "Depreciation & Amortization", ["Depreciation And Amortization", "Depreciation Amortization Depletion"], False),
    ("sbc", "Stock-Based Compensation", ["Stock Based Compensation"], False),
    ("working_cap_chg", "Change in Working Capital", ["Change In Working Capital"], False),
    ("capex", "Capital Expenditures (CapEx)", ["Capital Expenditure"], False),
    ("free_cf", "Free Cash Flow (FCF)", ["Free Cash Flow"], False),
    ("fcf_margin_pct", "FCF Margin %", [], True),
    ("investing_cf", "Cash from Investing", ["Investing Cash Flow"], False),
    ("debt_issuance_net", "Net Debt Issuance / (Repayment)", ["Net Issuance Payments Of Debt", "Long Term Debt Issuance"], False),
    ("buybacks", "Common Stock Repurchases", ["Repurchase Of Capital Stock", "Common Stock Payments"], False),
    ("dividends_paid", "Cash Dividends Paid", ["Cash Dividends Paid", "Common Stock Dividend Paid"], False),
    ("financing_cf", "Cash from Financing", ["Financing Cash Flow"], False),
    ("net_cash_chg", "Net Change in Cash", ["Changes In Cash"], False),
]


def _safe_float(val: Any) -> float | None:
    try:
        if val is None or pd.isna(val):
            return None
        f = float(val)
        return f if np.isfinite(f) else None
    except Exception:
        return None


def _extract_statement_matrix(
    df: pd.DataFrame | None,
    spec: list[tuple[str, str, list[str], bool]],
    revenue_by_col: dict[str, float] | None = None,
    assets_by_col: dict[str, float] | None = None,
    scale_to_millions: bool = True,
) -> dict[str, Any]:
    if df is None or df.empty:
        return {"periods": [], "rows": []}

    cols = list(df.columns)[:6]
    period_labels = [str(c)[:10] for c in cols]
    raw_lookup: dict[str, dict[str, float | None]] = {}

    for key, _label, candidates, is_ratio in spec:
        per_map: dict[str, float | None] = {}
        for col, plbl in zip(cols, period_labels):
            found: float | None = None
            for cand in candidates:
                if cand in df.index:
                    found = _safe_float(df.loc[cand, col])
                    if found is not None:
                        break
            if found is not None and scale_to_millions and not is_ratio:
                found = round(found / 1e6, 2)
            elif found is not None and is_ratio:
                found = round(found, 2)
            per_map[plbl] = found
        raw_lookup[key] = per_map

    # Derive computed margins & net debt if missing
    for plbl in period_labels:
        rev = raw_lookup.get("total_revenue", {}).get(plbl) or (revenue_by_col or {}).get(plbl)
        gp_v = raw_lookup.get("gross_profit", {}).get(plbl)
        if "gross_margin_pct" in raw_lookup and rev and gp_v is not None:
            raw_lookup["gross_margin_pct"][plbl] = round((gp_v / rev) * 100.0, 2)
        ebitda_v = raw_lookup.get("ebitda", {}).get(plbl)
        if "ebitda_margin_pct" in raw_lookup and rev and ebitda_v is not None:
            raw_lookup["ebitda_margin_pct"][plbl] = round((ebitda_v / rev) * 100.0, 2)
        op_v = raw_lookup.get("operating_income", {}).get(plbl)
        if "operating_margin_pct" in raw_lookup and rev and op_v is not None:
            raw_lookup["operating_margin_pct"][plbl] = round((op_v / rev) * 100.0, 2)
        ni_v = raw_lookup.get("net_income", {}).get(plbl)
        if "net_margin_pct" in raw_lookup and rev and ni_v is not None:
            raw_lookup["net_margin_pct"][plbl] = round((ni_v / rev) * 100.0, 2)
        fcf_v = raw_lookup.get("free_cf", {}).get(plbl)
        if "fcf_margin_pct" in raw_lookup and rev and fcf_v is not None:
            raw_lookup["fcf_margin_pct"][plbl] = round((fcf_v / rev) * 100.0, 2)
        if "net_debt" in raw_lookup and raw_lookup["net_debt"].get(plbl) is None:
            td = raw_lookup.get("total_debt", {}).get(plbl)
            tc = raw_lookup.get("total_cash", {}).get(plbl) or raw_lookup.get("cash_equiv", {}).get(plbl)
            if td is not None and tc is not None:
                raw_lookup["net_debt"][plbl] = round(td - tc, 2)
        if "free_cf" in raw_lookup and raw_lookup["free_cf"].get(plbl) is None:
            ocf = raw_lookup.get("operating_cf", {}).get(plbl)
            cx = raw_lookup.get("capex", {}).get(plbl)
            if ocf is not None and cx is not None:
                raw_lookup["free_cf"][plbl] = round(ocf - abs(cx), 2)

    rows_out: list[dict[str, Any]] = []
    for key, label, _cands, is_ratio in spec:
        vals = raw_lookup[key]
        common_size: dict[str, float | None] = {}
        yoy_growth: dict[str, float | None] = {}
        for i, plbl in enumerate(period_labels):
            v = vals.get(plbl)
            denom = (
                (assets_by_col or raw_lookup.get("total_assets", {})).get(plbl)
                if assets_by_col is not None or "total_assets" in raw_lookup
                else (revenue_by_col or raw_lookup.get("total_revenue", {})).get(plbl)
            )
            if not is_ratio and v is not None and denom and abs(denom) > 1e-6:
                common_size[plbl] = round((v / denom) * 100.0, 1)
            else:
                common_size[plbl] = v

            # Columns in yfinance are newest -> oldest, so prior period is i + 1
            if i + 1 < len(period_labels):
                prev_v = vals.get(period_labels[i + 1])
                if v is not None and prev_v is not None and abs(prev_v) > 1e-6:
                    if is_ratio:
                        yoy_growth[plbl] = round(v - prev_v, 2)
                    else:
                        yoy_growth[plbl] = round(((v - prev_v) / abs(prev_v)) * 100.0, 1)
                else:
                    yoy_growth[plbl] = None
            else:
                yoy_growth[plbl] = None

        rows_out.append(
            {
                "key": key,
                "label": label,
                "is_ratio": is_ratio,
                "values": vals,
                "common_size": common_size,
                "yoy": yoy_growth,
            }
        )

    return {"periods": period_labels, "rows": rows_out}


def _df_to_records(df: pd.DataFrame | None, max_rows: int = 12) -> list[dict[str, Any]]:
    if df is None or df.empty:
        return []
    work = df.head(max_rows).reset_index()
    records: list[dict[str, Any]] = []
    for _, row in work.iterrows():
        rec: dict[str, Any] = {}
        for col in work.columns:
            v = row[col]
            if isinstance(v, (pd.Timestamp,)):
                rec[str(col)] = str(v)[:10]
            elif pd.isna(v):
                rec[str(col)] = None
            elif isinstance(v, (np.floating, float)):
                rec[str(col)] = round(float(v), 4) if np.isfinite(v) else None
            elif isinstance(v, (np.integer, int)):
                rec[str(col)] = int(v)
            else:
                rec[str(col)] = str(v)
        records.append(rec)
    return records


class EquityResearchProvider:
    """Delivers standardized 3-statements, Wall Street estimates, consensus targets, and earnings surprises."""

    def fetch_full_equity_research(self, symbol: str) -> dict[str, Any]:
        sym = symbol.upper()

        def _fetch_attr(attr: str) -> Any:
            try:
                # Separate Ticker instance per worker avoids yfinance shared lazy-init races
                return getattr(yf.Ticker(sym), attr, None)
            except Exception:
                return None

        attrs = [
            "info",
            "income_stmt",
            "balance_sheet",
            "cashflow",
            "quarterly_income_stmt",
            "quarterly_balance_sheet",
            "quarterly_cashflow",
            "analyst_price_targets",
            "recommendations_summary",
            "upgrades_downgrades",
            "earnings_estimate",
            "revenue_estimate",
            "eps_trend",
            "eps_revisions",
            "earnings_history",
        ]
        # Bounded concurrent fetch (max 10s wall-clock so slow Yahoo sub-endpoints never hang a tab)
        fetched: dict[str, Any] = {}
        pool = ThreadPoolExecutor(max_workers=5)
        try:
            future_map = {pool.submit(_fetch_attr, a): a for a in attrs}
            done, _ = wait(future_map.keys(), timeout=10.0)
            for fut in done:
                attr_name = future_map[fut]
                try:
                    fetched[attr_name] = fut.result(timeout=0)
                except Exception:
                    fetched[attr_name] = None
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        info = fetched.get("info") or {}

        spot = _safe_float(info.get("currentPrice") or info.get("regularMarketPrice") or info.get("previousClose"))
        prev_close = _safe_float(info.get("previousClose"))
        chg_pct = (
            round(((spot - prev_close) / prev_close) * 100.0, 2)
            if (spot is not None and prev_close is not None and prev_close > 0)
            else None
        )
        profile = {
            "symbol": sym,
            "name": info.get("longName") or info.get("shortName") or sym,
            "exchange": info.get("exchange") or "",
            "sector": info.get("sector") or "N/A",
            "industry": info.get("industry") or "N/A",
            "spot_price": spot,
            "change_pct": chg_pct,
            "week52_high": _safe_float(info.get("fiftyTwoWeekHigh")),
            "week52_low": _safe_float(info.get("fiftyTwoWeekLow")),
            "market_cap": _safe_float(info.get("marketCap")),
            "enterprise_value": _safe_float(info.get("enterpriseValue")),
            "shares_outstanding": _safe_float(info.get("sharesOutstanding")),
            "trailing_pe": _safe_float(info.get("trailingPE")),
            "forward_pe": _safe_float(info.get("forwardPE")),
            "peg_ratio": _safe_float(info.get("pegRatio") or info.get("trailingPegRatio")),
            "ev_to_ebitda": _safe_float(info.get("enterpriseToEbitda")),
            "ev_to_revenue": _safe_float(info.get("enterpriseToRevenue")),
            "price_to_sales": _safe_float(info.get("priceToSalesTrailing12Months")),
            "price_to_book": _safe_float(info.get("priceToBook")),
            "gross_margin": _safe_float(info.get("grossMargins")),
            "operating_margin": _safe_float(info.get("operatingMargins")),
            "profit_margin": _safe_float(info.get("profitMargins")),
            "roe": _safe_float(info.get("returnOnEquity")),
            "roa": _safe_float(info.get("returnOnAssets")),
            "debt_to_equity": _safe_float(info.get("debtToEquity")),
            "current_ratio": _safe_float(info.get("currentRatio")),
            "free_cashflow": _safe_float(info.get("freeCashflow")),
            "dividend_yield": _safe_float(info.get("dividendYield")),
            "beta": _safe_float(info.get("beta")),
            "short_pct_float": _safe_float(info.get("shortPercentOfFloat")),
            "employees": info.get("fullTimeEmployees"),
            "website": info.get("website"),
            "summary": info.get("longBusinessSummary") or "",
        }

        # Standardized 3-Statements (Annual & Quarterly) from concurrent fetch results
        inc_a = _extract_statement_matrix(fetched.get("income_stmt"), INCOME_LINE_SPEC)
        rev_a = next((r["values"] for r in inc_a["rows"] if r["key"] == "total_revenue"), {})
        bal_a = _extract_statement_matrix(fetched.get("balance_sheet"), BALANCE_LINE_SPEC)
        cf_a = _extract_statement_matrix(fetched.get("cashflow"), CASHFLOW_LINE_SPEC, revenue_by_col=rev_a)

        inc_q = _extract_statement_matrix(fetched.get("quarterly_income_stmt"), INCOME_LINE_SPEC)
        rev_q = next((r["values"] for r in inc_q["rows"] if r["key"] == "total_revenue"), {})
        bal_q = _extract_statement_matrix(fetched.get("quarterly_balance_sheet"), BALANCE_LINE_SPEC)
        cf_q = _extract_statement_matrix(fetched.get("quarterly_cashflow"), CASHFLOW_LINE_SPEC, revenue_by_col=rev_q)

        # Wall Street Consensus Estimates, Price Targets & Earnings Surprises
        targets_raw = fetched.get("analyst_price_targets") or {}
        if not isinstance(targets_raw, dict):
            targets_raw = {}

        t_mean = _safe_float(targets_raw.get("mean") or info.get("targetMeanPrice"))
        t_median = _safe_float(targets_raw.get("median") or info.get("targetMedianPrice"))
        t_low = _safe_float(targets_raw.get("low") or info.get("targetLowPrice"))
        t_high = _safe_float(targets_raw.get("high") or info.get("targetHighPrice"))

        price_targets = {
            "current": spot,
            "low": t_low,
            "mean": t_mean,
            "median": t_median,
            "high": t_high,
            "upside_mean_pct": round(((t_mean - spot) / spot) * 100.0, 2) if (t_mean and spot) else None,
            "analyst_count": info.get("numberOfAnalystOpinions"),
            "recommendation_key": str(info.get("recommendationKey") or "N/A").upper(),
            "recommendation_mean": _safe_float(info.get("recommendationMean")),
        }

        def _as_df(key: str) -> pd.DataFrame | None:
            v = fetched.get(key)
            return v if isinstance(v, pd.DataFrame) else None

        consensus = {
            "price_targets": price_targets,
            "recommendations": _df_to_records(_as_df("recommendations_summary"), 4),
            "upgrades_downgrades": _df_to_records(_as_df("upgrades_downgrades"), 15),
            "earnings_estimate": _df_to_records(_as_df("earnings_estimate"), 6),
            "revenue_estimate": _df_to_records(_as_df("revenue_estimate"), 6),
            "eps_trend": _df_to_records(_as_df("eps_trend"), 6),
            "eps_revisions": _df_to_records(_as_df("eps_revisions"), 6),
            "earnings_history": _df_to_records(_as_df("earnings_history"), 8),
        }

        return {
            "profile": profile,
            "statements": {
                "annual": {"income": inc_a, "balance": bal_a, "cashflow": cf_a},
                "quarterly": {"income": inc_q, "balance": bal_q, "cashflow": cf_q},
            },
            "consensus": consensus,
        }
