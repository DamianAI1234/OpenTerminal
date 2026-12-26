"""Deterministic Financial Valuation, Credit Quality & Cross-Asset Macro Factor Beta Models."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import math
import time
from typing import Any, Literal

import numpy as np
import pandas as pd
import yfinance as yf
from pydantic import BaseModel
from scipy.optimize import brentq

from app.db.warehouse import WarehouseManager
from app.providers.fred_treasury_provider import FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider


def _finite_float(val: Any, default: float | None = None) -> float | None:
    if val is None or isinstance(val, bool):
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


SECTOR_PEER_GROUPS: dict[str, list[str]] = {
    "NVDA": ["AMD", "AVGO", "TSM", "QCOM", "INTC", "MRVL"],
    "AMD": ["NVDA", "INTC", "AVGO", "QCOM", "MRVL"],
    "AAPL": ["MSFT", "GOOGL", "AMZN", "META", "DELL"],
    "MSFT": ["AAPL", "GOOGL", "AMZN", "ORCL", "CRM"],
    "GOOGL": ["META", "MSFT", "AMZN", "NFLX", "AAPL"],
    "META": ["GOOGL", "AMZN", "NFLX", "SNAP", "MSFT"],
    "AMZN": ["WMT", "MSFT", "GOOGL", "BABA", "COST"],
    "TSLA": ["TM", "GM", "F", "RIVN", "BYDDY"],
    "JPM": ["BAC", "WFC", "C", "GS", "MS"],
    "GS": ["MS", "JPM", "BAC", "C", "SCHW"],
    "XOM": ["CVX", "COP", "SLB", "EOG", "BP"],
    "LLY": ["NVO", "JNJ", "ABBV", "MRK", "PFE"],
}


IndustryDcfModelType = Literal[
    "AUTO",
    "STANDARD",
    "TECH_SAAS",
    "BANK_FINANCIAL",
    "REIT",
    "ENERGY_COMMODITIES",
    "HEALTHCARE_PHARMA",
]

INDUSTRY_DCF_CATALOG: list[dict[str, str]] = [
    {
        "id": "TECH_SAAS",
        "short": "Tech / Semis & SaaS",
        "label": "Tech / Semis & SaaS (2-Stage 10Y + SBC)",
        "badge": "TECH / SAAS 10Y",
        "summary": "10Y 2-stage growth fade with explicit Stock-Based Compensation (SBC) cash deduction & Rule of 40.",
    },
    {
        "id": "BANK_FINANCIAL",
        "short": "Bank / Financial",
        "label": "Banks & Financials (Excess Return / DDM)",
        "badge": "BANK EXCESS RETURN",
        "summary": "Equity-only Excess Return (ROE vs. Cost of Equity Ke) + Exit P/B model — avoids broken EV/UFCF for lenders.",
    },
    {
        "id": "REIT",
        "short": "REIT / Real Estate",
        "label": "REITs & Real Estate (AFFO DCF + Cap-Rate NAV)",
        "badge": "REIT AFFO / NAV",
        "summary": "Values real-estate cash flows via AFFO perpetuity & Exit P/AFFO discounted at Ke, benchmarked against Cap-Rate NAV.",
    },
    {
        "id": "ENERGY_COMMODITIES",
        "short": "Energy / Commodities",
        "label": "Energy & Materials (Mid-Cycle Normalized UFCF)",
        "badge": "ENERGY MID-CYCLE",
        "summary": "Separates Maintenance vs. Growth CapEx, applies Commodity Price Deck shock & cyclical EV/EBITDAX exit multiple.",
    },
    {
        "id": "HEALTHCARE_PHARMA",
        "short": "Healthcare / Pharma",
        "label": "Healthcare & Pharma (10Y R&D + LOE Fade)",
        "badge": "PHARMA 10Y LOE",
        "summary": "10Y franchise & pipeline ramp followed by Stage-2 Patent Cliff / Loss-of-Exclusivity (LOE) fade & R&D intensity.",
    },
    {
        "id": "STANDARD",
        "short": "Core Corporate",
        "label": "Core Corporate / Industrials & Consumer (5Y UFCF)",
        "badge": "CORE 5Y UFCF",
        "summary": "Classic institutional 5-year Unlevered Free Cash Flow (NOPAT + D&A − CapEx − NWC) with WACC & Exit EV/EBITDA.",
    },
]

_TICKER_MODEL_HINTS: dict[str, str] = {
    # Tech / Semis / SaaS / Interactive Media
    "NVDA": "TECH_SAAS", "AMD": "TECH_SAAS", "AVGO": "TECH_SAAS", "TSM": "TECH_SAAS", "INTC": "TECH_SAAS",
    "QCOM": "TECH_SAAS", "MRVL": "TECH_SAAS", "ASML": "TECH_SAAS", "MU": "TECH_SAAS", "ARM": "TECH_SAAS",
    "MSFT": "TECH_SAAS", "AAPL": "TECH_SAAS", "GOOGL": "TECH_SAAS", "GOOG": "TECH_SAAS", "META": "TECH_SAAS",
    "NFLX": "TECH_SAAS", "CRM": "TECH_SAAS", "ORCL": "TECH_SAAS", "NOW": "TECH_SAAS", "ADBE": "TECH_SAAS",
    "PLTR": "TECH_SAAS", "CRWD": "TECH_SAAS", "PANW": "TECH_SAAS", "SNOW": "TECH_SAAS", "DDOG": "TECH_SAAS",
    "SHOP": "TECH_SAAS", "SHOP.TO": "TECH_SAAS", "UBER": "TECH_SAAS", "INTU": "TECH_SAAS", "APP": "TECH_SAAS",
    # Banks & Balance-Sheet Financials
    "JPM": "BANK_FINANCIAL", "BAC": "BANK_FINANCIAL", "WFC": "BANK_FINANCIAL", "C": "BANK_FINANCIAL",
    "GS": "BANK_FINANCIAL", "MS": "BANK_FINANCIAL", "SCHW": "BANK_FINANCIAL", "USB": "BANK_FINANCIAL",
    "PNC": "BANK_FINANCIAL", "TFC": "BANK_FINANCIAL", "BK": "BANK_FINANCIAL", "STT": "BANK_FINANCIAL",
    "BLK": "BANK_FINANCIAL", "BRK-B": "BANK_FINANCIAL", "BRK-A": "BANK_FINANCIAL", "CB": "BANK_FINANCIAL",
    "PGR": "BANK_FINANCIAL", "TRV": "BANK_FINANCIAL", "AIG": "BANK_FINANCIAL", "MET": "BANK_FINANCIAL",
    "RY.TO": "BANK_FINANCIAL", "TD.TO": "BANK_FINANCIAL", "BMO.TO": "BANK_FINANCIAL", "BNS.TO": "BANK_FINANCIAL",
    "CM.TO": "BANK_FINANCIAL", "NA.TO": "BANK_FINANCIAL", "MFC.TO": "BANK_FINANCIAL", "SLF.TO": "BANK_FINANCIAL",
    # REITs
    "O": "REIT", "PLD": "REIT", "AMT": "REIT", "EQIX": "REIT", "SPG": "REIT", "WELL": "REIT",
    "DLR": "REIT", "VICI": "REIT", "PSA": "REIT", "CCI": "REIT", "AVB": "REIT", "EQR": "REIT",
    "EXR": "REIT", "IRM": "REIT", "SBAC": "REIT", "CAR-UN.TO": "REIT", "REI-UN.TO": "REIT", "SRU-UN.TO": "REIT",
    # Energy & Mining / Commodities
    "XOM": "ENERGY_COMMODITIES", "CVX": "ENERGY_COMMODITIES", "COP": "ENERGY_COMMODITIES", "EOG": "ENERGY_COMMODITIES",
    "SLB": "ENERGY_COMMODITIES", "OXY": "ENERGY_COMMODITIES", "MPC": "ENERGY_COMMODITIES", "VLO": "ENERGY_COMMODITIES",
    "PSX": "ENERGY_COMMODITIES", "HAL": "ENERGY_COMMODITIES", "BKR": "ENERGY_COMMODITIES", "DVN": "ENERGY_COMMODITIES",
    "FCX": "ENERGY_COMMODITIES", "NEM": "ENERGY_COMMODITIES", "BHP": "ENERGY_COMMODITIES", "RIO": "ENERGY_COMMODITIES",
    "SCCO": "ENERGY_COMMODITIES", "SU.TO": "ENERGY_COMMODITIES", "CNQ.TO": "ENERGY_COMMODITIES", "CVE.TO": "ENERGY_COMMODITIES",
    "ENB.TO": "ENERGY_COMMODITIES", "TRP.TO": "ENERGY_COMMODITIES", "AEM.TO": "ENERGY_COMMODITIES", "ABX.TO": "ENERGY_COMMODITIES",
    # Healthcare / Pharma / Biotech
    "LLY": "HEALTHCARE_PHARMA", "NVO": "HEALTHCARE_PHARMA", "JNJ": "HEALTHCARE_PHARMA", "ABBV": "HEALTHCARE_PHARMA",
    "MRK": "HEALTHCARE_PHARMA", "PFE": "HEALTHCARE_PHARMA", "AMGN": "HEALTHCARE_PHARMA", "GILD": "HEALTHCARE_PHARMA",
    "VRTX": "HEALTHCARE_PHARMA", "REGN": "HEALTHCARE_PHARMA", "BMY": "HEALTHCARE_PHARMA", "UNH": "HEALTHCARE_PHARMA",
    "TMO": "HEALTHCARE_PHARMA", "ISRG": "HEALTHCARE_PHARMA", "ABT": "HEALTHCARE_PHARMA", "DHR": "HEALTHCARE_PHARMA",
    "SYK": "HEALTHCARE_PHARMA", "BSX": "HEALTHCARE_PHARMA", "ELV": "HEALTHCARE_PHARMA", "CVS": "HEALTHCARE_PHARMA",
}

_INFO_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def _get_cached_ticker_info(symbol: str) -> dict[str, Any]:
    sym = symbol.strip().upper()
    now = time.monotonic()
    hit = _INFO_CACHE.get(sym)
    if hit and (now - hit[0]) < 300.0:
        return hit[1]
    try:
        data = yf.Ticker(sym).info or {}
    except Exception:
        data = {}
    if data:
        _INFO_CACHE[sym] = (now, data)
    return data


def detect_industry_dcf_template(symbol: str, sector: str = "", industry: str = "") -> str:
    """Deterministically selects the Wall Street DCF template matching a company's sector & industry."""
    sym = symbol.strip().upper()
    sec = (sector or "").strip().lower()
    ind = (industry or "").strip().lower()

    if "reit" in ind or "real estate" in sec:
        return "REIT"
    if "financial" in sec or any(k in ind for k in ("bank", "capital markets", "insurance", "asset management", "mortgage")):
        # Pure payment networks / fintech rails (V, MA, PYPL) are better modeled as Tech/Core than Bank DDM
        if any(k in ind for k in ("credit services", "financial data")) and sym in ("V", "MA", "PYPL", "SQ", "XYZ", "FI", "FIS", "SPGI", "MCO", "MSCI"):
            return "TECH_SAAS"
        return "BANK_FINANCIAL"
    if "energy" in sec or any(k in ind for k in ("oil & gas", "gold", "copper", "silver", "mining", "metals", "coal", "steel")):
        return "ENERGY_COMMODITIES"
    if "health" in sec or any(k in ind for k in ("biotech", "pharma", "drug", "medical", "diagnostics")):
        return "HEALTHCARE_PHARMA"
    if "technology" in sec or any(
        k in ind
        for k in (
            "semiconductor",
            "software",
            "internet content",
            "electronic gaming",
            "cloud",
            "information technology",
            "communication equipment",
        )
    ):
        return "TECH_SAAS"
    if sym in _TICKER_MODEL_HINTS:
        return _TICKER_MODEL_HINTS[sym]
    return "STANDARD"


class DcfOverrideInput(BaseModel):
    model_type: IndustryDcfModelType = "AUTO"
    revenue_growth_pct: float | None = None
    ebit_margin_pct: float | None = None
    tax_rate_pct: float | None = None
    da_pct_rev: float | None = None
    capex_pct_rev: float | None = None
    nwc_pct_rev: float | None = None
    wacc_pct: float | None = None
    terminal_growth_pct: float | None = None
    exit_ev_ebitda: float | None = None
    equity_risk_premium_pct: float = 4.75
    # Tech / Semis & SaaS specific
    sbc_pct_rev: float | None = None
    # Bank / Financial (Excess Return / DDM) specific
    roe_pct: float | None = None
    payout_ratio_pct: float | None = None
    book_value_per_share: float | None = None
    exit_pb: float | None = None
    # REIT (AFFO / Cap-Rate NAV) specific
    affo_margin_pct: float | None = None
    cap_rate_pct: float | None = None
    exit_p_affo: float | None = None
    # Energy / Commodities specific
    maint_capex_pct_rev: float | None = None
    commodity_shock_pct: float | None = None
    # Healthcare / Pharma specific
    rd_pct_rev: float | None = None
    loe_haircut_pct: float | None = None


def _project_dcf_price(
    base_rev_m: float,
    rev_growth: float,
    ebit_margin: float,
    tax_rate: float,
    da_pct: float,
    capex_pct: float,
    nwc_pct: float,
    wacc: float,
    terminal_g: float,
    exit_mult: float,
    cash_m: float,
    debt_m: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    w = max(wacc, terminal_g + 0.015, 0.01)
    projections = []
    pv_ufcf_sum = 0.0
    rev = base_rev_m
    last_ebitda = 0.0
    last_ufcf = 0.0

    for yr in range(1, 6):
        # Gentle growth fade in years 4-5 toward long-run nominal GDP
        g_yr = rev_growth if yr <= 3 else (rev_growth * 0.75 + terminal_g * 0.25)
        rev = rev * (1.0 + g_yr)
        ebit = rev * ebit_margin
        nopat = ebit * (1.0 - tax_rate)
        da = rev * da_pct
        capex = rev * capex_pct
        nwc = rev * nwc_pct
        ufcf = nopat + da - capex - nwc
        ebitda = ebit + da
        disc = (1.0 + w) ** yr
        pv_ufcf = ufcf / disc
        pv_ufcf_sum += pv_ufcf
        last_ebitda = ebitda
        last_ufcf = ufcf
        projections.append(
            {
                "year": f"Y+{yr}",
                "revenue_m": round(rev, 1),
                "ebit_m": round(ebit, 1),
                "ebitda_m": round(ebitda, 1),
                "ufcf_m": round(ufcf, 1),
                "pv_ufcf_m": round(pv_ufcf, 1),
            }
        )

    tv_perp = (last_ufcf * (1.0 + terminal_g)) / (w - terminal_g)
    pv_tv_perp = tv_perp / ((1.0 + w) ** 5)
    ev_perp = pv_ufcf_sum + pv_tv_perp
    eq_perp = ev_perp + cash_m - debt_m
    px_perp = max(0.0, eq_perp / max(shares_m, 1e-6))

    tv_mult = max(0.0, last_ebitda * exit_mult)
    pv_tv_mult = tv_mult / ((1.0 + w) ** 5)
    ev_mult = pv_ufcf_sum + pv_tv_mult
    eq_mult = ev_mult + cash_m - debt_m
    px_mult = max(0.0, eq_mult / max(shares_m, 1e-6))

    return px_perp, px_mult, projections


def _project_tech_saas_dcf(
    base_rev_m: float,
    rev_growth: float,
    start_ebit_margin: float,
    target_ebit_margin: float,
    tax_rate: float,
    da_pct: float,
    capex_pct: float,
    nwc_pct: float,
    sbc_pct: float,
    wacc: float,
    terminal_g: float,
    exit_mult: float,
    cash_m: float,
    debt_m: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    """10-Year 2-Stage High-Growth Tech/Semis/SaaS DCF with explicit SBC cash deduction & linear Stage-2 fade."""
    w = max(wacc, terminal_g + 0.015, 0.01)
    projections = []
    pv_ufcf_sum = 0.0
    rev = base_rev_m
    last_ebitda = 0.0
    last_ufcf = 0.0

    for yr in range(1, 11):
        if yr <= 3:
            g_yr = rev_growth
        elif yr <= 5:
            frac = (yr - 3) / 4.0
            g_yr = rev_growth * (1.0 - frac * 0.4) + terminal_g * (frac * 0.4)
        else:
            # Stage 2 (Y6..Y10): smooth linear fade to long-run terminal growth
            fade = (yr - 5) / 5.0
            g_y5 = rev_growth * 0.8 + terminal_g * 0.2
            g_yr = g_y5 * (1.0 - fade) + terminal_g * fade

        # Margin smoothly expands/converges to target over Stage 1 (Y1..Y5)
        m_frac = min(1.0, yr / 5.0)
        ebit_m_yr = start_ebit_margin + (target_ebit_margin - start_ebit_margin) * m_frac
        # SBC intensity gently moderates with scale in Stage 2 (down to 65% of initial SBC % by Y10)
        sbc_yr_pct = sbc_pct * (1.0 - 0.35 * max(0.0, (yr - 5) / 5.0))

        rev = rev * (1.0 + g_yr)
        ebit = rev * ebit_m_yr
        nopat = ebit * (1.0 - tax_rate)
        da = rev * da_pct
        capex = rev * capex_pct
        nwc = rev * nwc_pct
        sbc = rev * sbc_yr_pct
        ufcf = nopat + da - capex - nwc - sbc
        ebitda = ebit + da
        disc = (1.0 + w) ** yr
        pv_ufcf = ufcf / disc
        pv_ufcf_sum += pv_ufcf
        last_ebitda = ebitda
        last_ufcf = ufcf
        projections.append(
            {
                "year": f"Y+{yr}",
                "revenue_m": round(rev, 1),
                "ebit_m": round(ebit, 1),
                "ebitda_m": round(ebitda, 1),
                "sbc_m": round(sbc, 1),
                "ufcf_m": round(ufcf, 1),
                "pv_ufcf_m": round(pv_ufcf, 1),
            }
        )

    tv_perp = (last_ufcf * (1.0 + terminal_g)) / (w - terminal_g)
    pv_tv_perp = tv_perp / ((1.0 + w) ** 10)
    eq_perp = pv_ufcf_sum + pv_tv_perp + cash_m - debt_m
    px_perp = max(0.0, eq_perp / max(shares_m, 1e-6))

    tv_mult = max(0.0, last_ebitda * exit_mult)
    pv_tv_mult = tv_mult / ((1.0 + w) ** 10)
    eq_mult = pv_ufcf_sum + pv_tv_mult + cash_m - debt_m
    px_mult = max(0.0, eq_mult / max(shares_m, 1e-6))

    return px_perp, px_mult, projections


def _project_bank_excess_return_dcf(
    bv_m: float,
    target_roe: float,
    payout_ratio: float,
    ke: float,
    terminal_g: float,
    exit_pb: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    """Excess Return / Dividend Discount Model (DDM) for Banks & Balance-Sheet Financials (no EV/WACC!)."""
    k = max(ke, terminal_g + 0.015, 0.02)
    bv0 = max(bv_m, 1.0)
    bv = bv0
    pv_er_sum = 0.0
    pv_div_sum = 0.0
    projections = []

    for yr in range(1, 6):
        # Gentle competitive fade in Y4-Y5 toward Cost of Equity
        roe_yr = target_roe if yr <= 3 else (target_roe * 0.85 + k * 0.15)
        ni = bv * roe_yr
        divs = max(0.0, ni * payout_ratio)
        retained = ni - divs
        excess_ret = (roe_yr - k) * bv
        disc = (1.0 + k) ** yr
        pv_er = excess_ret / disc
        pv_div = divs / disc
        pv_er_sum += pv_er
        pv_div_sum += pv_div
        bv = max(1.0, bv + retained)
        projections.append(
            {
                "year": f"Y+{yr}",
                "book_value_m": round(bv, 1),
                "net_income_m": round(ni, 1),
                "excess_return_m": round(excess_ret, 1),
                "dividends_m": round(divs, 1),
                "pv_ufcf_m": round(pv_er, 1),
                "ufcf_m": round(excess_ret, 1),
            }
        )

    # Terminal Excess Return assumes sustainable long-run ROE fades halfway toward Cost of Equity
    roe_term = (0.55 * target_roe + 0.45 * k) if target_roe > k else target_roe
    tv_er = ((roe_term - k) * bv) / max(k - terminal_g, 0.015)
    pv_tv_er = tv_er / ((1.0 + k) ** 5)
    eq_er = bv0 + pv_er_sum + pv_tv_er
    px_er = max(0.0, eq_er / max(shares_m, 1e-6))

    # Method 2: DDM + Terminal Exit P/B Multiple on Year-5 Book Value
    pv_tv_pb = (bv * max(0.2, exit_pb)) / ((1.0 + k) ** 5)
    eq_pb = pv_div_sum + pv_tv_pb
    px_pb = max(0.0, eq_pb / max(shares_m, 1e-6))

    return px_er, px_pb, projections


def _project_reit_affo_dcf(
    base_rev_m: float,
    affo_growth: float,
    affo_margin: float,
    noi_margin: float,
    payout_ratio: float,
    ke: float,
    terminal_g: float,
    exit_p_affo: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    """Equity AFFO Perpetuity & Exit P/AFFO Multiple DCF for REITs (discounted at Cost of Equity Ke)."""
    k = max(ke, terminal_g + 0.015, 0.02)
    rev = base_rev_m
    pv_affo_sum = 0.0
    pv_div_sum = 0.0
    last_affo = 0.0
    projections = []

    for yr in range(1, 6):
        g_yr = affo_growth if yr <= 3 else (affo_growth * 0.7 + terminal_g * 0.3)
        rev = rev * (1.0 + g_yr)
        noi = rev * noi_margin
        affo = rev * affo_margin
        divs = max(0.0, affo * payout_ratio)
        disc = (1.0 + k) ** yr
        pv_affo = affo / disc
        pv_div = divs / disc
        pv_affo_sum += pv_affo
        pv_div_sum += pv_div
        last_affo = affo
        projections.append(
            {
                "year": f"Y+{yr}",
                "revenue_m": round(rev, 1),
                "noi_m": round(noi, 1),
                "affo_m": round(affo, 1),
                "dividends_m": round(divs, 1),
                "ufcf_m": round(affo, 1),
                "pv_ufcf_m": round(pv_affo, 1),
            }
        )

    tv_affo = (last_affo * (1.0 + terminal_g)) / (k - terminal_g)
    pv_tv_affo = tv_affo / ((1.0 + k) ** 5)
    px_perp = max(0.0, (pv_affo_sum + pv_tv_affo) / max(shares_m, 1e-6))

    pv_tv_mult = (max(0.0, last_affo) * max(4.0, exit_p_affo)) / ((1.0 + k) ** 5)
    px_mult = max(0.0, (pv_div_sum + pv_tv_mult) / max(shares_m, 1e-6))

    return px_perp, px_mult, projections


def _project_energy_commodities_dcf(
    base_rev_m: float,
    rev_growth: float,
    ebit_margin: float,
    tax_rate: float,
    dda_pct: float,
    maint_capex_pct: float,
    growth_capex_pct: float,
    nwc_pct: float,
    commodity_shock: float,
    wacc: float,
    terminal_g: float,
    exit_mult: float,
    cash_m: float,
    debt_m: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    """Mid-Cycle Normalized UFCF DCF for Energy & Mining with Maintenance vs. Growth CapEx & Commodity Deck Shock."""
    w = max(wacc, terminal_g + 0.015, 0.01)
    # Commodity deck shock impacts realized revenue & operating leverage smoothly
    rev = base_rev_m * max(0.45, 1.0 + 0.65 * commodity_shock)
    eff_margin = float(np.clip(ebit_margin + 0.35 * commodity_shock, 0.02, 0.58))
    pv_ufcf_sum = 0.0
    last_ebitda = 0.0
    last_ufcf = 0.0
    projections = []

    for yr in range(1, 6):
        g_yr = rev_growth if yr <= 3 else (rev_growth * 0.65 + terminal_g * 0.35)
        rev = rev * (1.0 + g_yr)
        ebit = rev * eff_margin
        nopat = ebit * (1.0 - tax_rate)
        dda = rev * dda_pct
        maint_capex = rev * maint_capex_pct
        growth_capex = rev * growth_capex_pct
        nwc = rev * nwc_pct
        ufcf = nopat + dda - maint_capex - growth_capex - nwc
        ebitda = ebit + dda
        disc = (1.0 + w) ** yr
        pv_ufcf = ufcf / disc
        pv_ufcf_sum += pv_ufcf
        last_ebitda = ebitda
        last_ufcf = ufcf
        projections.append(
            {
                "year": f"Y+{yr}",
                "revenue_m": round(rev, 1),
                "ebitda_m": round(ebitda, 1),
                "maint_capex_m": round(maint_capex, 1),
                "ufcf_m": round(ufcf, 1),
                "pv_ufcf_m": round(pv_ufcf, 1),
            }
        )

    tv_perp = (last_ufcf * (1.0 + terminal_g)) / (w - terminal_g)
    pv_tv_perp = tv_perp / ((1.0 + w) ** 5)
    px_perp = max(0.0, (pv_ufcf_sum + pv_tv_perp + cash_m - debt_m) / max(shares_m, 1e-6))

    tv_mult = max(0.0, last_ebitda * exit_mult)
    pv_tv_mult = tv_mult / ((1.0 + w) ** 5)
    px_mult = max(0.0, (pv_ufcf_sum + pv_tv_mult + cash_m - debt_m) / max(shares_m, 1e-6))

    return px_perp, px_mult, projections


def _project_healthcare_pharma_dcf(
    base_rev_m: float,
    rev_growth: float,
    ebit_margin: float,
    tax_rate: float,
    da_pct: float,
    capex_pct: float,
    nwc_pct: float,
    rd_pct: float,
    loe_haircut: float,
    wacc: float,
    terminal_g: float,
    exit_mult: float,
    cash_m: float,
    debt_m: float,
    shares_m: float,
) -> tuple[float, float, list[dict[str, Any]]]:
    """10-Year Healthcare & Pharma DCF capturing Stage-1 product ramp and Stage-2 Patent Cliff (LOE) fade."""
    w = max(wacc, terminal_g + 0.015, 0.01)
    rev = base_rev_m
    pv_ufcf_sum = 0.0
    last_ebitda = 0.0
    last_ufcf = 0.0
    projections = []

    for yr in range(1, 11):
        if yr <= 5:
            g_yr = rev_growth if yr <= 3 else (rev_growth * 0.8 + terminal_g * 0.2)
            margin_yr = ebit_margin
        else:
            # Stage 2 (Y6..Y10): patent cliff / LOE fade gradually trims margin & growth toward terminal
            fade = (yr - 5) / 5.0
            g_yr = (rev_growth * 0.6) * (1.0 - fade) + terminal_g * fade
            margin_yr = max(0.04, ebit_margin * (1.0 - loe_haircut * 0.5 * fade))

        rev = rev * (1.0 + g_yr)
        rd_spend = rev * rd_pct
        ebit = rev * margin_yr
        nopat = ebit * (1.0 - tax_rate)
        da = rev * da_pct
        capex = rev * capex_pct
        nwc = rev * nwc_pct
        raw_ufcf = nopat + da - capex - nwc
        # Apply pipeline risk haircut gently on Stage-2 outer years
        risk_mult = 1.0 if yr <= 5 else (1.0 - loe_haircut * 0.35 * ((yr - 5) / 5.0))
        ufcf = raw_ufcf * max(0.5, risk_mult)
        ebitda = ebit + da
        disc = (1.0 + w) ** yr
        pv_ufcf = ufcf / disc
        pv_ufcf_sum += pv_ufcf
        last_ebitda = ebitda
        last_ufcf = ufcf
        projections.append(
            {
                "year": f"Y+{yr}",
                "revenue_m": round(rev, 1),
                "rd_m": round(rd_spend, 1),
                "ebit_m": round(ebit, 1),
                "ufcf_m": round(ufcf, 1),
                "pv_ufcf_m": round(pv_ufcf, 1),
            }
        )

    tv_perp = (last_ufcf * (1.0 + terminal_g)) / (w - terminal_g)
    pv_tv_perp = tv_perp / ((1.0 + w) ** 10)
    px_perp = max(0.0, (pv_ufcf_sum + pv_tv_perp + cash_m - debt_m) / max(shares_m, 1e-6))

    tv_mult = max(0.0, last_ebitda * exit_mult)
    pv_tv_mult = tv_mult / ((1.0 + w) ** 10)
    px_mult = max(0.0, (pv_ufcf_sum + pv_tv_mult + cash_m - debt_m) / max(shares_m, 1e-6))

    return px_perp, px_mult, projections


def compute_dcf_and_reverse_dcf(
    symbol: str,
    rf_rate_pct: float = 4.25,
    overrides: DcfOverrideInput | None = None,
    info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ov = overrides or DcfOverrideInput()
    if info is None:
        info = _get_cached_ticker_info(symbol)

    sector = str(info.get("sector") or "")
    industry = str(info.get("industry") or "")
    detected_model = detect_industry_dcf_template(symbol, sector, industry)
    model_type = detected_model if (not ov.model_type or ov.model_type == "AUTO") else str(ov.model_type)
    if model_type not in {m["id"] for m in INDUSTRY_DCF_CATALOG}:
        model_type = detected_model
    meta = next(m for m in INDUSTRY_DCF_CATALOG if m["id"] == model_type)

    spot = _finite_float(info.get("currentPrice")) or _finite_float(info.get("regularMarketPrice")) or _finite_float(info.get("previousClose")) or 100.0
    shares_m = (_finite_float(info.get("sharesOutstanding")) or 1e9) / 1e6
    base_rev_m = (_finite_float(info.get("totalRevenue")) or (spot * shares_m * 0.25 * 1e6)) / 1e6
    cash_m = (_finite_float(info.get("totalCash")) or 0.0) / 1e6
    debt_m = (_finite_float(info.get("totalDebt")) or 0.0) / 1e6
    beta = float(np.clip(_finite_float(info.get("beta")) or 1.1, 0.4, 2.6))

    rev_g_raw = _finite_float(info.get("revenueGrowth"))
    ebit_m_raw = _finite_float(info.get("operatingMargins"))
    mcap_m = max(spot * shares_m, 1.0)
    tax_r_default = 0.21
    tax_r = (ov.tax_rate_pct / 100.0) if ov.tax_rate_pct is not None else tax_r_default

    cost_of_equity = (rf_rate_pct / 100.0) + beta * (ov.equity_risk_premium_pct / 100.0)
    cost_of_debt_at = ((rf_rate_pct + 1.5) / 100.0) * (1.0 - tax_r)
    tot_cap = mcap_m + debt_m
    auto_wacc = float(np.clip((mcap_m / tot_cap) * cost_of_equity + (debt_m / tot_cap) * cost_of_debt_at, 0.06, 0.16))
    auto_ke = float(np.clip(cost_of_equity, 0.07, 0.16))

    # Industry-calibrated defaults + overrides
    if model_type == "TECH_SAAS":
        rev_g_def = float(np.clip(rev_g_raw if rev_g_raw is not None else 0.16, -0.02, 0.45))
        ebit_m_def = float(np.clip(ebit_m_raw if ebit_m_raw is not None else 0.28, 0.05, 0.68))
        rev_g = (ov.revenue_growth_pct / 100.0) if ov.revenue_growth_pct is not None else rev_g_def
        ebit_m = (ov.ebit_margin_pct / 100.0) if ov.ebit_margin_pct is not None else ebit_m_def
        da_p = (ov.da_pct_rev / 100.0) if ov.da_pct_rev is not None else 0.04
        capex_p = (ov.capex_pct_rev / 100.0) if ov.capex_pct_rev is not None else 0.045
        nwc_p = (ov.nwc_pct_rev / 100.0) if ov.nwc_pct_rev is not None else 0.01
        sbc_def = 0.08 if "software" in industry.lower() else 0.045
        sbc_p = (ov.sbc_pct_rev / 100.0) if ov.sbc_pct_rev is not None else sbc_def
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.0325
        exit_m = ov.exit_ev_ebitda if ov.exit_ev_ebitda is not None else 18.0
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_wacc

        def _eval(g_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_tech_saas_dcf(
                base_rev_m, g_v, ebit_m_def, ebit_m, tax_r, da_p, capex_p, nwc_p, sbc_p,
                dr_v, tg_v, exit_m, cash_m, debt_m, shares_m,
            )

        px_perp, px_mult, projections = _eval(rev_g, disc_r, term_g)
        fcf_margin_y1 = (projections[0]["ufcf_m"] / max(projections[0]["revenue_m"], 1.0)) * 100.0 if projections else 0.0
        rule_of_40 = round(rev_g * 100.0 + fcf_margin_y1, 1)

        method1_label = "10Y 2-Stage Perpetuity"
        method2_label = f"Exit {exit_m:.1f}x EV/EBITDA"
        discount_rate_label = "WACC"
        reverse_label = "Implied Stage-1 Rev CAGR"
        methodology_note = (
            f"10Y 2-Stage Tech/SaaS DCF ({sector or 'Technology'}): Stage-1 high growth (Y1–5) fades linearly in Y6–10 "
            f"with SBC ({sbc_p * 100:.1f}% of rev) deducted as a true economic cash outflow."
        )
        industry_kpis = [
            {"label": "Rule of 40 Score", "value": f"{rule_of_40:.1f}%", "sub": f"{rev_g * 100:.1f}% rev + {fcf_margin_y1:.1f}% FCF mgn", "tone": "pos" if rule_of_40 >= 40 else "amber"},
            {"label": "SBC Drag (% Rev)", "value": f"-{sbc_p * 100:.1f}%", "sub": f"${projections[0]['sbc_m']:,.0f}M Y+1 cash adj" if projections else "", "tone": "orange"},
            {"label": "Y+1 Adj. FCF Margin", "value": f"{fcf_margin_y1:.1f}%", "sub": "After CapEx & SBC", "tone": "cyan"},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "revenue_m", "label": "Rev ($M)", "fmt": "currency_m"},
            {"key": "ebit_m", "label": "EBIT ($M)", "fmt": "currency_m"},
            {"key": "sbc_m", "label": "SBC ($M)", "fmt": "currency_m"},
            {"key": "ufcf_m", "label": "Adj. UFCF ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV UFCF ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "revenue_growth_pct", "label": "Stage-1 Rev CAGR %", "step": 0.5, "min": -20, "max": 80},
            {"key": "ebit_margin_pct", "label": "Target EBIT Margin %", "step": 0.5, "min": 2, "max": 75},
            {"key": "sbc_pct_rev", "label": "SBC % of Rev", "step": 0.5, "min": 0, "max": 35},
            {"key": "capex_pct_rev", "label": "CapEx % of Rev", "step": 0.5, "min": 0, "max": 40},
            {"key": "wacc_pct", "label": f"WACC % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 20},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.5, "max": 5.5},
            {"key": "exit_ev_ebitda", "label": "Exit EV/EBITDA (x)", "step": 0.5, "min": 4, "max": 45},
        ]
        assumptions: dict[str, Any] = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(rev_g * 100.0, 2),
            "ebit_margin_pct": round(ebit_m * 100.0, 2),
            "tax_rate_pct": round(tax_r * 100.0, 2),
            "da_pct_rev": round(da_p * 100.0, 2),
            "capex_pct_rev": round(capex_p * 100.0, 2),
            "sbc_pct_rev": round(sbc_p * 100.0, 2),
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_m, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (-0.20, 0.75)

    elif model_type == "BANK_FINANCIAL":
        bvps_raw = _finite_float(info.get("bookValue"))
        bvps_def = bvps_raw if (bvps_raw is not None and bvps_raw > 1.0) else round(spot / 1.4, 2)
        bvps = ov.book_value_per_share if (ov.book_value_per_share is not None and ov.book_value_per_share > 0.5) else bvps_def
        bv_m = bvps * shares_m
        roe_raw = _finite_float(info.get("returnOnEquity"))
        roe_def = float(np.clip(roe_raw if (roe_raw is not None and roe_raw > 0.02) else 0.135, 0.06, 0.28))
        roe = (ov.roe_pct / 100.0) if ov.roe_pct is not None else roe_def
        payout_raw = _finite_float(info.get("payoutRatio"))
        payout_def = float(np.clip(payout_raw if (payout_raw is not None and 0.05 <= payout_raw <= 0.85) else 0.35, 0.10, 0.75))
        payout = (ov.payout_ratio_pct / 100.0) if ov.payout_ratio_pct is not None else payout_def
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_ke
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.03
        just_pb = float(np.clip((roe - term_g) / max(disc_r - term_g, 0.02), 0.7, 3.2))
        exit_pb = ov.exit_pb if ov.exit_pb is not None else round(just_pb, 2)

        def _eval(roe_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_bank_excess_return_dcf(bv_m, roe_v, payout, dr_v, tg_v, exit_pb, shares_m)

        px_perp, px_mult, projections = _eval(roe, disc_r, term_g)
        spread_pct = round((roe - disc_r) * 100.0, 2)
        fair_pb = round(((px_perp + px_mult) / 2.0) / max(bvps, 0.01), 2)
        cur_pb = round(spot / max(bvps, 0.01), 2)

        method1_label = "Excess Return (BV + PV ER)"
        method2_label = f"DDM + Exit {exit_pb:.2f}x P/B"
        discount_rate_label = "Cost of Equity (Ke)"
        reverse_label = "Implied 5Y Target ROE"
        methodology_note = (
            f"Bank & Financial Excess Return / DDM ({industry or 'Financial Services'}): Debt is operating inventory, "
            f"so valuation anchors on Book Value (${bvps:.2f}/sh) + PV of ROE ({roe * 100:.1f}%) minus Ke ({disc_r * 100:.1f}%) spreads."
        )
        industry_kpis = [
            {"label": "Excess Spread (ROE − Ke)", "value": f"{spread_pct:+.2f}%", "sub": f"ROE {roe * 100:.1f}% vs Ke {disc_r * 100:.1f}%", "tone": "pos" if spread_pct > 0 else "neg"},
            {"label": "Implied Fair P/B", "value": f"{fair_pb:.2f}x", "sub": f"Current P/B: {cur_pb:.2f}x (BV ${bvps:.2f})", "tone": "cyan"},
            {"label": "Dividend Payout", "value": f"{payout * 100:.0f}%", "sub": f"Retention {(1 - payout) * 100:.0f}% compounds BV", "tone": "amber"},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "book_value_m", "label": "Book Eq ($M)", "fmt": "currency_m"},
            {"key": "net_income_m", "label": "Net Inc ($M)", "fmt": "currency_m"},
            {"key": "excess_return_m", "label": "Excess Ret ($M)", "fmt": "currency_m"},
            {"key": "dividends_m", "label": "Dividends ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV ER ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "roe_pct", "label": "Target ROE %", "step": 0.5, "min": 2, "max": 35},
            {"key": "wacc_pct", "label": f"Cost of Equity Ke % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 20},
            {"key": "payout_ratio_pct", "label": "Dividend Payout %", "step": 2.5, "min": 0, "max": 95},
            {"key": "book_value_per_share", "label": "Book Value / Sh ($)", "step": 1.0, "min": 1, "max": 5000},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.5, "max": 5.5},
            {"key": "exit_pb", "label": "Exit P/B Multiple (x)", "step": 0.1, "min": 0.4, "max": 5.0},
        ]
        assumptions = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(roe * (1.0 - payout) * 100.0, 2),
            "ebit_margin_pct": round(roe * 100.0, 2),
            "roe_pct": round(roe * 100.0, 2),
            "payout_ratio_pct": round(payout * 100.0, 2),
            "book_value_per_share": round(bvps, 2),
            "exit_pb": round(exit_pb, 2),
            "tax_rate_pct": round(tax_r * 100.0, 2),
            "da_pct_rev": 0.0,
            "capex_pct_rev": 0.0,
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_pb, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (0.01, 0.45)

    elif model_type == "REIT":
        affo_g_def = float(np.clip(rev_g_raw if rev_g_raw is not None else 0.055, -0.02, 0.18))
        affo_g = (ov.revenue_growth_pct / 100.0) if ov.revenue_growth_pct is not None else affo_g_def
        # REIT AFFO adds back massive real-estate D&A to GAAP operating margin
        affo_m_def = float(np.clip((ebit_m_raw if ebit_m_raw is not None else 0.34) + 0.18, 0.30, 0.72))
        affo_m = (ov.affo_margin_pct / 100.0) if ov.affo_margin_pct is not None else affo_m_def
        noi_m = float(np.clip(affo_m + 0.14, 0.45, 0.85))
        cap_rate = (ov.cap_rate_pct / 100.0) if ov.cap_rate_pct is not None else round((rf_rate_pct + 2.25) / 100.0, 4)
        payout = (ov.payout_ratio_pct / 100.0) if ov.payout_ratio_pct is not None else 0.78
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_ke
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.025
        exit_p_affo = ov.exit_p_affo if ov.exit_p_affo is not None else 16.0

        def _eval(g_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_reit_affo_dcf(base_rev_m, g_v, affo_m, noi_m, payout, dr_v, tg_v, exit_p_affo, shares_m)

        px_perp, px_mult, projections = _eval(affo_g, disc_r, term_g)
        y1_noi = projections[0]["noi_m"] if projections else base_rev_m * noi_m
        cap_rate_nav_sh = max(0.0, ((y1_noi / max(cap_rate, 0.02)) + cash_m - debt_m) / max(shares_m, 1e-6))
        y1_affo_sh = (projections[0]["affo_m"] / max(shares_m, 1e-6)) if projections else 1.0
        implied_affo_yield = (y1_affo_sh / max(spot, 0.01)) * 100.0

        method1_label = "AFFO Perpetuity DCF"
        method2_label = f"DDM + Exit {exit_p_affo:.1f}x P/AFFO"
        discount_rate_label = "Cost of Equity (Ke)"
        reverse_label = "Implied 5Y AFFO CAGR"
        methodology_note = (
            f"REIT AFFO & Cap-Rate NAV Model ({industry or 'Real Estate'}): Strips out non-economic real estate D&A, "
            f"discounts equity AFFO at Ke ({disc_r * 100:.1f}%), and benchmarks against {cap_rate * 100:.2f}% Cap-Rate NAV."
        )
        industry_kpis = [
            {"label": "Cap-Rate NAV / Sh", "value": f"${cap_rate_nav_sh:.2f}", "sub": f"At {cap_rate * 100:.2f}% market cap rate", "tone": "pos" if cap_rate_nav_sh >= spot else "neg"},
            {"label": "Y+1 AFFO Yield", "value": f"{implied_affo_yield:.2f}%", "sub": f"${y1_affo_sh:.2f}/sh AFFO ({spot / max(y1_affo_sh, 0.01):.1f}x)", "tone": "cyan"},
            {"label": "REIT Payout Ratio", "value": f"{payout * 100:.0f}%", "sub": "90% taxable-income rule", "tone": "amber"},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "revenue_m", "label": "Rev ($M)", "fmt": "currency_m"},
            {"key": "noi_m", "label": "NOI ($M)", "fmt": "currency_m"},
            {"key": "affo_m", "label": "AFFO ($M)", "fmt": "currency_m"},
            {"key": "dividends_m", "label": "Dividends ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV AFFO ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "revenue_growth_pct", "label": "5Y AFFO CAGR %", "step": 0.25, "min": -10, "max": 25},
            {"key": "affo_margin_pct", "label": "AFFO Margin %", "step": 1.0, "min": 20, "max": 85},
            {"key": "wacc_pct", "label": f"Cost of Equity Ke % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 18},
            {"key": "cap_rate_pct", "label": "Market Cap Rate %", "step": 0.25, "min": 3.0, "max": 12.0},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.5, "max": 4.5},
            {"key": "exit_p_affo", "label": "Exit P/AFFO (x)", "step": 0.5, "min": 6, "max": 32},
        ]
        assumptions = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(affo_g * 100.0, 2),
            "ebit_margin_pct": round(affo_m * 100.0, 2),
            "affo_margin_pct": round(affo_m * 100.0, 2),
            "noi_margin_pct": round(noi_m * 100.0, 2),
            "cap_rate_pct": round(cap_rate * 100.0, 2),
            "cap_rate_nav_per_share": round(cap_rate_nav_sh, 2),
            "payout_ratio_pct": round(payout * 100.0, 2),
            "exit_p_affo": round(exit_p_affo, 2),
            "tax_rate_pct": 0.0,
            "da_pct_rev": 0.0,
            "capex_pct_rev": 0.0,
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_p_affo, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (-0.15, 0.45)

    elif model_type == "ENERGY_COMMODITIES":
        rev_g_def = float(np.clip(rev_g_raw if rev_g_raw is not None else 0.04, -0.08, 0.20))
        ebit_m_def = float(np.clip(ebit_m_raw if ebit_m_raw is not None else 0.16, 0.05, 0.42))
        rev_g = (ov.revenue_growth_pct / 100.0) if ov.revenue_growth_pct is not None else rev_g_def
        ebit_m = (ov.ebit_margin_pct / 100.0) if ov.ebit_margin_pct is not None else ebit_m_def
        dda_p = (ov.da_pct_rev / 100.0) if ov.da_pct_rev is not None else 0.105
        maint_capex_p = (ov.maint_capex_pct_rev / 100.0) if ov.maint_capex_pct_rev is not None else 0.09
        growth_capex_p = (ov.capex_pct_rev / 100.0) if ov.capex_pct_rev is not None else 0.03
        nwc_p = (ov.nwc_pct_rev / 100.0) if ov.nwc_pct_rev is not None else 0.005
        comm_shock = (ov.commodity_shock_pct / 100.0) if ov.commodity_shock_pct is not None else 0.0
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.02
        exit_m = ov.exit_ev_ebitda if ov.exit_ev_ebitda is not None else 7.5
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_wacc

        def _eval(g_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_energy_commodities_dcf(
                base_rev_m, g_v, ebit_m, tax_r, dda_p, maint_capex_p, growth_capex_p, nwc_p,
                comm_shock, dr_v, tg_v, exit_m, cash_m, debt_m, shares_m,
            )

        px_perp, px_mult, projections = _eval(rev_g, disc_r, term_g)
        fcf_yield = ((projections[0]["ufcf_m"] / mcap_m) * 100.0) if projections else 0.0

        method1_label = "Mid-Cycle Perpetuity"
        method2_label = f"Exit {exit_m:.1f}x EV/EBITDAX"
        discount_rate_label = "WACC"
        reverse_label = "Implied 5Y Rev CAGR"
        methodology_note = (
            f"Energy & Commodities Mid-Cycle DCF ({industry or 'Energy'}): Models Maintenance CapEx ({maint_capex_p * 100:.1f}%) "
            f"+ Growth CapEx ({growth_capex_p * 100:.1f}%) vs DD&A ({dda_p * 100:.1f}%) with Commodity Price Deck sensitivity."
        )
        industry_kpis = [
            {"label": "Total CapEx Intensity", "value": f"{(maint_capex_p + growth_capex_p) * 100:.1f}%", "sub": f"Maint {maint_capex_p * 100:.1f}% + Growth {growth_capex_p * 100:.1f}%", "tone": "orange"},
            {"label": "Y+1 FCF Yield", "value": f"{fcf_yield:.2f}%", "sub": f"${projections[0]['ufcf_m']:,.0f}M FCFF" if projections else "", "tone": "pos" if fcf_yield >= 5 else "cyan"},
            {"label": "Commodity Deck Shock", "value": f"{comm_shock * 100:+.0f}%", "sub": "Oil / Metals sensitivity", "tone": "pos" if comm_shock > 0 else ("neg" if comm_shock < 0 else "cyan")},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "revenue_m", "label": "Rev ($M)", "fmt": "currency_m"},
            {"key": "ebitda_m", "label": "EBITDAX ($M)", "fmt": "currency_m"},
            {"key": "maint_capex_m", "label": "Maint CapEx ($M)", "fmt": "currency_m"},
            {"key": "ufcf_m", "label": "FCFF ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV FCFF ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "revenue_growth_pct", "label": "Mid-Cycle Rev CAGR %", "step": 0.5, "min": -15, "max": 25},
            {"key": "ebit_margin_pct", "label": "Mid-Cycle EBIT Margin %", "step": 0.5, "min": 2, "max": 50},
            {"key": "maint_capex_pct_rev", "label": "Maint. CapEx % Rev", "step": 0.5, "min": 1, "max": 30},
            {"key": "commodity_shock_pct", "label": "Commodity Deck Shock %", "step": 5.0, "min": -35, "max": 35},
            {"key": "wacc_pct", "label": f"WACC % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 18},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.0, "max": 4.0},
            {"key": "exit_ev_ebitda", "label": "Exit EV/EBITDAX (x)", "step": 0.5, "min": 3, "max": 18},
        ]
        assumptions = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(rev_g * 100.0, 2),
            "ebit_margin_pct": round(ebit_m * 100.0, 2),
            "tax_rate_pct": round(tax_r * 100.0, 2),
            "da_pct_rev": round(dda_p * 100.0, 2),
            "maint_capex_pct_rev": round(maint_capex_p * 100.0, 2),
            "capex_pct_rev": round(growth_capex_p * 100.0, 2),
            "commodity_shock_pct": round(comm_shock * 100.0, 1),
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_m, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (-0.25, 0.55)

    elif model_type == "HEALTHCARE_PHARMA":
        rev_g_def = float(np.clip(rev_g_raw if rev_g_raw is not None else 0.095, -0.05, 0.35))
        ebit_m_def = float(np.clip(ebit_m_raw if ebit_m_raw is not None else 0.26, 0.05, 0.55))
        rev_g = (ov.revenue_growth_pct / 100.0) if ov.revenue_growth_pct is not None else rev_g_def
        ebit_m = (ov.ebit_margin_pct / 100.0) if ov.ebit_margin_pct is not None else ebit_m_def
        da_p = (ov.da_pct_rev / 100.0) if ov.da_pct_rev is not None else 0.05
        capex_p = (ov.capex_pct_rev / 100.0) if ov.capex_pct_rev is not None else 0.045
        nwc_p = (ov.nwc_pct_rev / 100.0) if ov.nwc_pct_rev is not None else 0.01
        rd_p = (ov.rd_pct_rev / 100.0) if ov.rd_pct_rev is not None else 0.16
        loe_haircut = (ov.loe_haircut_pct / 100.0) if ov.loe_haircut_pct is not None else 0.12
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.025
        exit_m = ov.exit_ev_ebitda if ov.exit_ev_ebitda is not None else 13.5
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_wacc

        def _eval(g_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_healthcare_pharma_dcf(
                base_rev_m, g_v, ebit_m, tax_r, da_p, capex_p, nwc_p, rd_p, loe_haircut,
                dr_v, tg_v, exit_m, cash_m, debt_m, shares_m,
            )

        px_perp, px_mult, projections = _eval(rev_g, disc_r, term_g)

        method1_label = "10Y LOE-Adj Perpetuity"
        method2_label = f"Exit {exit_m:.1f}x EV/EBITDA"
        discount_rate_label = "WACC"
        reverse_label = "Implied Stage-1 Rev CAGR"
        methodology_note = (
            f"10Y Healthcare & Pharma DCF ({industry or 'Healthcare'}): Projects Stage-1 core + pipeline ramp (Y1–5), "
            f"tracks R&D intensity ({rd_p * 100:.1f}% of rev), and applies Stage-2 Patent Cliff / LOE fade ({loe_haircut * 100:.0f}%)."
        )
        industry_kpis = [
            {"label": "R&D Intensity (% Rev)", "value": f"{rd_p * 100:.1f}%", "sub": f"${projections[0]['rd_m']:,.0f}M Y+1 R&D" if projections else "", "tone": "cyan"},
            {"label": "LOE / Patent Haircut", "value": f"-{loe_haircut * 100:.0f}%", "sub": "Stage-2 exclusivity fade", "tone": "amber"},
            {"label": "Tax Rate (Effective)", "value": f"{tax_r * 100:.0f}%", "sub": "IP / R&D credit adjusted", "tone": "pos"},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "revenue_m", "label": "Rev ($M)", "fmt": "currency_m"},
            {"key": "rd_m", "label": "R&D ($M)", "fmt": "currency_m"},
            {"key": "ebit_m", "label": "EBIT ($M)", "fmt": "currency_m"},
            {"key": "ufcf_m", "label": "Risk-Adj UFCF ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV UFCF ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "revenue_growth_pct", "label": "Stage-1 Rev CAGR %", "step": 0.5, "min": -15, "max": 45},
            {"key": "ebit_margin_pct", "label": "Core EBIT Margin %", "step": 0.5, "min": 4, "max": 60},
            {"key": "rd_pct_rev", "label": "R&D % of Rev", "step": 0.5, "min": 0, "max": 45},
            {"key": "loe_haircut_pct", "label": "LOE / Patent Fade %", "step": 2.0, "min": 0, "max": 50},
            {"key": "wacc_pct", "label": f"WACC % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 18},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.5, "max": 4.5},
            {"key": "exit_ev_ebitda", "label": "Exit EV/EBITDA (x)", "step": 0.5, "min": 5, "max": 30},
        ]
        assumptions = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(rev_g * 100.0, 2),
            "ebit_margin_pct": round(ebit_m * 100.0, 2),
            "tax_rate_pct": round(tax_r * 100.0, 2),
            "da_pct_rev": round(da_p * 100.0, 2),
            "capex_pct_rev": round(capex_p * 100.0, 2),
            "rd_pct_rev": round(rd_p * 100.0, 2),
            "loe_haircut_pct": round(loe_haircut * 100.0, 1),
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_m, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (-0.25, 0.65)

    else:
        # STANDARD Core Corporate 5-Year UFCF DCF (Industrials, Consumer, Utilities, General)
        rev_g_def = float(np.clip(rev_g_raw if rev_g_raw is not None else 0.10, -0.05, 0.40))
        ebit_m_def = float(np.clip(ebit_m_raw if ebit_m_raw is not None else 0.20, 0.04, 0.65))
        rev_g = (ov.revenue_growth_pct / 100.0) if ov.revenue_growth_pct is not None else rev_g_def
        ebit_m = (ov.ebit_margin_pct / 100.0) if ov.ebit_margin_pct is not None else ebit_m_def
        da_p = (ov.da_pct_rev / 100.0) if ov.da_pct_rev is not None else 0.045
        capex_p = (ov.capex_pct_rev / 100.0) if ov.capex_pct_rev is not None else 0.055
        nwc_p = (ov.nwc_pct_rev / 100.0) if ov.nwc_pct_rev is not None else 0.01
        term_g = (ov.terminal_growth_pct / 100.0) if ov.terminal_growth_pct is not None else 0.0275
        exit_m = ov.exit_ev_ebitda if ov.exit_ev_ebitda is not None else 14.0
        disc_r = (ov.wacc_pct / 100.0) if ov.wacc_pct is not None else auto_wacc

        def _eval(g_v: float, dr_v: float, tg_v: float) -> tuple[float, float, list[dict[str, Any]]]:
            return _project_dcf_price(
                base_rev_m, g_v, ebit_m, tax_r, da_p, capex_p, nwc_p,
                dr_v, tg_v, exit_m, cash_m, debt_m, shares_m,
            )

        px_perp, px_mult, projections = _eval(rev_g, disc_r, term_g)
        fcf_conv = (projections[0]["ufcf_m"] / max(projections[0]["ebit_m"] * (1.0 - tax_r), 1.0)) * 100.0 if projections else 0.0

        method1_label = "Perpetuity Growth"
        method2_label = f"Exit {exit_m:.1f}x EV/EBITDA"
        discount_rate_label = "WACC"
        reverse_label = "Implied 5Y Rev CAGR"
        methodology_note = (
            f"Core 5Y Corporate UFCF DCF ({sector or 'General Equities'}): Projects NOPAT + D&A ({da_p * 100:.1f}%) "
            f"− CapEx ({capex_p * 100:.1f}%) − NWC ({nwc_p * 100:.1f}%) discounted at CAPM WACC ({disc_r * 100:.2f}%)."
        )
        industry_kpis = [
            {"label": "FCF / NOPAT Conv.", "value": f"{fcf_conv:.0f}%", "sub": "Cash conversion quality", "tone": "pos" if fcf_conv >= 85 else "amber"},
            {"label": "Net CapEx (CapEx−D&A)", "value": f"{(capex_p - da_p) * 100:+.1f}%", "sub": "Reinvestment intensity", "tone": "cyan"},
            {"label": "Capital Structure", "value": f"{(debt_m / max(tot_cap, 1.0)) * 100:.0f}% Debt", "sub": f"WACC {disc_r * 100:.2f}%", "tone": "amber"},
        ]
        projection_columns = [
            {"key": "year", "label": "Year", "fmt": "text"},
            {"key": "revenue_m", "label": "Rev ($M)", "fmt": "currency_m"},
            {"key": "ebit_m", "label": "EBIT ($M)", "fmt": "currency_m"},
            {"key": "ebitda_m", "label": "EBITDA ($M)", "fmt": "currency_m"},
            {"key": "ufcf_m", "label": "UFCF ($M)", "fmt": "currency_m"},
            {"key": "pv_ufcf_m", "label": "PV UFCF ($M)", "fmt": "currency_m"},
        ]
        input_specs = [
            {"key": "revenue_growth_pct", "label": "5Y Rev CAGR %", "step": 0.5, "min": -20, "max": 50},
            {"key": "ebit_margin_pct", "label": "Target EBIT Margin %", "step": 0.5, "min": 2, "max": 70},
            {"key": "da_pct_rev", "label": "D&A % of Rev", "step": 0.5, "min": 0, "max": 25},
            {"key": "capex_pct_rev", "label": "CapEx % of Rev", "step": 0.5, "min": 0, "max": 35},
            {"key": "wacc_pct", "label": f"WACC % (Rf {rf_rate_pct:.2f}%)", "step": 0.25, "min": 5, "max": 18},
            {"key": "terminal_growth_pct", "label": "Terminal Growth %", "step": 0.25, "min": 0.5, "max": 5.0},
            {"key": "exit_ev_ebitda", "label": "Exit EV/EBITDA (x)", "step": 0.5, "min": 4, "max": 35},
        ]
        assumptions = {
            "base_revenue_m": round(base_rev_m, 1),
            "revenue_growth_pct": round(rev_g * 100.0, 2),
            "ebit_margin_pct": round(ebit_m * 100.0, 2),
            "tax_rate_pct": round(tax_r * 100.0, 2),
            "da_pct_rev": round(da_p * 100.0, 2),
            "capex_pct_rev": round(capex_p * 100.0, 2),
            "wacc_pct": round(disc_r * 100.0, 2),
            "risk_free_rate_pct": round(rf_rate_pct, 2),
            "beta": round(beta, 2),
            "terminal_growth_pct": round(term_g * 100.0, 2),
            "exit_ev_ebitda": round(exit_m, 2),
            "cash_m": round(cash_m, 1),
            "debt_m": round(debt_m, 1),
            "shares_m": round(shares_m, 1),
        }
        rev_bounds = (-0.25, 0.75)

    blended_px = (px_perp + px_mult) / 2.0
    upside_pct = ((blended_px - spot) / spot) * 100.0 if spot > 0 else 0.0

    # 5x5 Sensitivity Matrix (Discount Rate WACC/Ke x Terminal Growth g)
    wacc_steps = [round((disc_r + d) * 100.0, 2) for d in (-0.01, -0.005, 0.0, 0.005, 0.01)]
    tg_steps = [round((term_g + d) * 100.0, 2) for d in (-0.005, -0.0025, 0.0, 0.0025, 0.005)]
    primary_driver = float(assumptions["roe_pct"] / 100.0) if model_type == "BANK_FINANCIAL" else float(assumptions["revenue_growth_pct"] / 100.0)
    sensitivity: list[dict[str, Any]] = []
    for w_pct in wacc_steps:
        row_cells = {}
        for tg_pct in tg_steps:
            p_cell, _, _ = _eval(primary_driver, w_pct / 100.0, tg_pct / 100.0)
            row_cells[f"{tg_pct:.2f}%"] = round(p_cell, 2)
        sensitivity.append({"wacc": f"{w_pct:.2f}%", "values": row_cells})

    # Reverse-DCF: solve exact implied primary driver (Rev CAGR, AFFO CAGR, or Bank Target ROE) baked into market spot price
    reverse_implied_pct: float | None = None
    try:
        def _obj(x_try: float) -> float:
            p_try, _, _ = _eval(x_try, disc_r, term_g)
            return p_try - spot

        lo_b, hi_b = rev_bounds
        if _obj(lo_b) * _obj(hi_b) < 0:
            solved = brentq(_obj, lo_b, hi_b, xtol=1e-4)
            reverse_implied_pct = round(float(solved) * 100.0, 2)
    except Exception:
        reverse_implied_pct = None

    return {
        "symbol": symbol.upper(),
        "model_type": model_type,
        "detected_model_type": detected_model,
        "model_name": meta["label"],
        "model_badge": meta["badge"],
        "sector": sector,
        "industry": industry,
        "methodology_note": methodology_note,
        "method1_label": method1_label,
        "method2_label": method2_label,
        "discount_rate_label": discount_rate_label,
        "reverse_dcf_metric_label": reverse_label,
        "industry_kpis": industry_kpis,
        "projection_columns": projection_columns,
        "input_specs": input_specs,
        "available_models": INDUSTRY_DCF_CATALOG,
        "spot_price": round(spot, 2),
        "intrinsic_perpetuity": round(px_perp, 2),
        "intrinsic_exit_multiple": round(px_mult, 2),
        "intrinsic_blended": round(blended_px, 2),
        "upside_pct": round(upside_pct, 1),
        "reverse_dcf_implied_cagr_pct": reverse_implied_pct,
        "assumptions": assumptions,
        "projections": projections,
        "sensitivity_tg_headers": [f"{t:.2f}%" for t in tg_steps],
        "sensitivity_matrix": sensitivity,
    }


def compute_quality_and_credit_scores(symbol: str, tkr: yf.Ticker | None = None) -> dict[str, Any]:
    """Computes Altman Z-Score, Piotroski F-Score (0-9), Beneish M-Score & DuPont 3-Factor ROE."""
    ticker = tkr or yf.Ticker(symbol.upper())
    try:
        info = ticker.info or {}
    except Exception:
        info = {}
    try:
        inc = getattr(ticker, "income_stmt", pd.DataFrame())
    except Exception:
        inc = pd.DataFrame()
    try:
        bal = getattr(ticker, "balance_sheet", pd.DataFrame())
    except Exception:
        bal = pd.DataFrame()
    try:
        cf = getattr(ticker, "cashflow", pd.DataFrame())
    except Exception:
        cf = pd.DataFrame()

    def _get(df: pd.DataFrame, names: list[str], col_idx: int = 0) -> float | None:
        if df is None or df.empty or col_idx >= len(df.columns):
            return None
        col = df.columns[col_idx]
        for n in names:
            if n in df.index:
                v = df.loc[n, col]
                if pd.notna(v) and np.isfinite(float(v)):
                    return float(v)
        return None

    mcap = _finite_float(info.get("marketCap"), 0.0) or 0.0
    rev0 = _get(inc, ["Total Revenue", "Operating Revenue"], 0) or 0.0
    rev1 = _get(inc, ["Total Revenue", "Operating Revenue"], 1) or rev0
    ebit0 = _get(inc, ["Operating Income", "EBIT"], 0) or 0.0
    ni0 = _get(inc, ["Net Income", "Net Income Common Stockholders"], 0) or 0.0
    gp0 = _get(inc, ["Gross Profit"], 0) or 0.0
    gp1 = _get(inc, ["Gross Profit"], 1) or gp0
    ocf0 = _get(cf, ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"], 0) or 0.0

    ta0_raw = _get(bal, ["Total Assets"], 0)
    ta0 = ta0_raw if (ta0_raw is not None and ta0_raw > 1.0) else 1.0
    ta1_raw = _get(bal, ["Total Assets"], 1)
    ta1 = ta1_raw if (ta1_raw is not None and ta1_raw > 1.0) else ta0
    has_balance_sheet = ta0_raw is not None and ta0_raw > 1e5
    ca0 = _get(bal, ["Current Assets"], 0) or 0.0
    ca1 = _get(bal, ["Current Assets"], 1) or ca0
    cl0 = _get(bal, ["Current Liabilities"], 0) or 1.0
    cl1 = _get(bal, ["Current Liabilities"], 1) or cl0
    tl0_raw = _get(bal, ["Total Liabilities Net Minority Interest"], 0)
    tl0 = tl0_raw if (tl0_raw is not None and tl0_raw > 1.0) else 1.0
    re0 = _get(bal, ["Retained Earnings"], 0) or 0.0
    eq0_raw = _get(bal, ["Stockholders Equity", "Common Stock Equity"], 0)
    ltd0 = _get(bal, ["Long Term Debt"], 0) or 0.0
    ltd1 = _get(bal, ["Long Term Debt"], 1) or ltd0
    sh0 = _get(inc, ["Diluted Average Shares", "Basic Average Shares"], 0) or 1.0
    sh1 = _get(inc, ["Diluted Average Shares", "Basic Average Shares"], 1) or sh0

    # 1. Altman Z-Score (guard missing balance sheet on ETFs/crypto and cap extreme mcap/liab ratios)
    if has_balance_sheet:
        x1 = (ca0 - cl0) / ta0
        x2 = re0 / ta0
        x3 = ebit0 / ta0
        x4 = min(mcap / tl0, 50.0) if (tl0_raw is not None and tl0_raw > 1e5) else 0.0
        x5 = rev0 / ta0
        altman_z = round(1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4 + 1.0 * x5, 2)
    else:
        x1 = x2 = x3 = x4 = x5 = 0.0
        altman_z = 0.0
    z_zone = "SAFE" if altman_z >= 2.99 else ("GREY_ZONE" if altman_z >= 1.81 else "DISTRESS_RISK")

    # 2. Piotroski F-Score (9 Fundamental Momentum & Quality Criteria)
    roa0 = (ni0 / ta0) if has_balance_sheet else 0.0
    roa1 = ((_get(inc, ["Net Income"], 1) or 0.0) / ta1) if has_balance_sheet else 0.0
    gm0 = (gp0 / rev0) if rev0 > 1e5 else 0.0
    gm1 = (gp1 / rev1) if rev1 > 1e5 else 0.0
    at0 = (rev0 / ta0) if has_balance_sheet else 0.0
    at1 = (rev1 / ta1) if has_balance_sheet else 0.0
    cr0 = (ca0 / cl0) if cl0 > 1.0 else 0.0
    cr1 = (ca1 / cl1) if cl1 > 1.0 else 0.0

    f_checks = [
        ("Positive Net Income (ROA > 0)", roa0 > 0),
        ("Positive Operating Cash Flow", ocf0 > 0),
        ("Expanding ROA (YoY)", roa0 > roa1),
        ("Cash Flow Quality (OCF > Net Income)", ocf0 > ni0),
        ("Declining Leverage (LT Debt / Assets)", (ltd0 / ta0) <= (ltd1 / ta1)),
        ("Improving Liquidity (Current Ratio YoY)", cr0 >= cr1),
        ("No Share Dilution (Shares <= Prior Yr)", sh0 <= sh1 * 1.01),
        ("Expanding Gross Margin (YoY)", gm0 >= gm1),
        ("Improving Asset Turnover (YoY)", at0 >= at1),
    ]
    f_score = sum(1 for _, passed in f_checks if passed)

    # 3. DuPont 3-Factor ROE Decomposition (guard negative-equity firms like MCD/SBUX/BA)
    net_margin = ((ni0 / rev0) * 100.0) if rev0 > 1e5 else 0.0
    asset_turnover = (rev0 / ta0) if has_balance_sheet else 0.0
    if has_balance_sheet and eq0_raw is not None and eq0_raw > 1e5:
        fin_leverage = float(np.clip(ta0 / eq0_raw, 0.0, 50.0))
        dupont_roe = (ni0 / max(rev0, 1.0)) * asset_turnover * fin_leverage * 100.0 if rev0 > 1e5 else 0.0
    else:
        fin_leverage = 0.0
        dupont_roe = 0.0

    # 4. Simplified Earnings Accrual / Quality Indicator (Sloan Accrual Ratio)
    accrual_ratio = round(((ni0 - ocf0) / ta0) * 100.0, 2) if has_balance_sheet else 0.0
    earnings_quality = "HIGH_CASH_BACKED" if accrual_ratio < 0 else ("NORMAL" if accrual_ratio < 5.0 else "HIGH_ACCRUAL_WATCH")

    return {
        "altman_z": {
            "score": altman_z,
            "zone": z_zone,
            "components": {
                "wc_to_assets": round(x1, 3),
                "re_to_assets": round(x2, 3),
                "ebit_to_assets": round(x3, 3),
                "mcap_to_liab": round(x4, 2),
                "sales_to_assets": round(x5, 2),
            },
        },
        "piotroski_f": {
            "score": f_score,
            "max_score": 9,
            "rating": "STRONG" if f_score >= 7 else ("MODERATE" if f_score >= 4 else "WEAK"),
            "checklist": [{"criterion": c, "passed": bool(p)} for c, p in f_checks],
        },
        "dupont_roe": {
            "net_margin_pct": round(net_margin, 2),
            "asset_turnover": round(asset_turnover, 2),
            "financial_leverage": round(fin_leverage, 2),
            "roe_pct": round(dupont_roe, 2),
        },
        "earnings_quality": {
            "sloan_accrual_ratio_pct": accrual_ratio,
            "status": earnings_quality,
        },
    }


def compute_peer_comps(symbol: str, custom_peers: list[str] | None = None) -> dict[str, Any]:
    sym = symbol.upper()
    peers = [p.upper() for p in (custom_peers or SECTOR_PEER_GROUPS.get(sym, ["SPY", "AAPL", "MSFT", "NVDA", "GOOGL"]))]
    universe = [sym] + [p for p in peers if p != sym][:6]

    def _load_one(t: str) -> dict[str, Any] | None:
        try:
            inf = yf.Ticker(t).info or {}
            px = _finite_float(inf.get("currentPrice")) or _finite_float(inf.get("regularMarketPrice")) or _finite_float(inf.get("previousClose")) or 0.0
            mcap = _finite_float(inf.get("marketCap"))
            fcf = _finite_float(inf.get("freeCashflow"))
            ev_rev = _finite_float(inf.get("enterpriseToRevenue"))
            ev_ebitda = _finite_float(inf.get("enterpriseToEbitda"))
            tr_pe = _finite_float(inf.get("trailingPE"))
            fw_pe = _finite_float(inf.get("forwardPE"))
            rev_g = _finite_float(inf.get("revenueGrowth"))
            op_m = _finite_float(inf.get("operatingMargins"))
            return {
                "symbol": t,
                "name": inf.get("shortName") or t,
                "is_target": t == sym,
                "price": round(px, 2) if px > 0 else None,
                "market_cap_b": round(mcap / 1e9, 1) if (mcap is not None and mcap > 0) else None,
                "ev_sales": round(ev_rev, 2) if ev_rev is not None else None,
                "ev_ebitda": round(ev_ebitda, 2) if ev_ebitda is not None else None,
                "trailing_pe": round(tr_pe, 1) if tr_pe is not None else None,
                "forward_pe": round(fw_pe, 1) if fw_pe is not None else None,
                "rev_growth_pct": round(rev_g * 100.0, 1) if rev_g is not None else None,
                "op_margin_pct": round(op_m * 100.0, 1) if op_m is not None else None,
                "fcf_yield_pct": round((fcf / mcap) * 100.0, 2) if (fcf is not None and mcap is not None and mcap > 0) else None,
            }
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=min(7, len(universe))) as pool:
        rows = [r for r in pool.map(_load_one, universe) if r is not None]

    peer_only = [r for r in rows if not r["is_target"]]
    medians: dict[str, float | None] = {}
    for k in ("ev_sales", "ev_ebitda", "trailing_pe", "forward_pe", "rev_growth_pct", "op_margin_pct", "fcf_yield_pct"):
        vals = [r[k] for r in peer_only if r[k] is not None and math.isfinite(float(r[k]))]
        medians[k] = round(float(np.median(vals)), 2) if vals else None

    target_row = next((r for r in rows if r["is_target"]), None)
    implied_by_fwd_pe = None
    implied_by_ev_ebitda = None
    implied_by_ev_sales = None
    if target_row and target_row.get("price"):
        px = float(target_row["price"])
        if (
            target_row.get("forward_pe") is not None
            and medians.get("forward_pe") is not None
            and float(target_row["forward_pe"]) > 0
            and float(medians["forward_pe"]) > 0
        ):
            implied_by_fwd_pe = round(px * (float(medians["forward_pe"]) / float(target_row["forward_pe"])), 2)
        if (
            target_row.get("ev_ebitda") is not None
            and medians.get("ev_ebitda") is not None
            and float(target_row["ev_ebitda"]) > 0
            and float(medians["ev_ebitda"]) > 0
        ):
            implied_by_ev_ebitda = round(px * (float(medians["ev_ebitda"]) / float(target_row["ev_ebitda"])), 2)
        if (
            target_row.get("ev_sales") is not None
            and medians.get("ev_sales") is not None
            and float(target_row["ev_sales"]) > 0
            and float(medians["ev_sales"]) > 0
        ):
            implied_by_ev_sales = round(px * (float(medians["ev_sales"]) / float(target_row["ev_sales"])), 2)

    return {
        "symbol": sym,
        "peers": rows,
        "peer_medians": medians,
        "implied_price_peer_fwd_pe": implied_by_fwd_pe,
        "implied_price_peer_ev_ebitda": implied_by_ev_ebitda,
        "implied_price_peer_ev_sales": implied_by_ev_sales,
    }


def compute_macro_factor_betas(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    symbol: str,
) -> dict[str, Any]:
    """Multivariate OLS regression of equity returns against 6 Cross-Asset Macro & Credit Factors."""
    sym = symbol.upper()
    market.fetch_ohlcv_many([sym, "SPY", "DX-Y.NYB", "CL=F", "^VIX"], "1d", lookback_days=900)
    fred.sync_many(["DFII10", "BAMLH0A0HYM2"])

    frame = warehouse.load_pit_aligned_frame(
        base_symbol=sym,
        timeframe="1d",
        macro_series_ids=["DFII10", "BAMLH0A0HYM2"],
        market_overlay_symbols=["SPY", "DX-Y.NYB", "CL=F", "^VIX"],
        start_ts="2023-01-01",
    )
    if frame.empty or len(frame) < 60:
        return {"symbol": sym, "observations": 0, "r_squared_pct": 0.0, "annualized_alpha_pct": 0.0, "factors": []}

    work = pd.DataFrame(index=frame.index)
    work["y"] = frame["close"].pct_change() * 100.0
    work["SPY"] = frame["MKT:SPY:CLOSE"].pct_change() * 100.0 if "MKT:SPY:CLOSE" in frame else 0.0
    work["REAL10Y_BPS"] = frame["MACRO:DFII10:LEVEL"].ffill().diff() * 100.0 if "MACRO:DFII10:LEVEL" in frame else 0.0
    work["HY_OAS_BPS"] = frame["MACRO:BAMLH0A0HYM2:LEVEL"].ffill().diff() * 100.0 if "MACRO:BAMLH0A0HYM2:LEVEL" in frame else 0.0
    work["DXY_PCT"] = frame["MKT:DX-Y.NYB:CLOSE"].pct_change() * 100.0 if "MKT:DX-Y.NYB:CLOSE" in frame else 0.0
    work["OIL_PCT"] = frame["MKT:CL=F:CLOSE"].pct_change() * 100.0 if "MKT:CL=F:CLOSE" in frame else 0.0
    work["VIX_PTS"] = frame["MKT:^VIX:CLOSE"].diff() if "MKT:^VIX:CLOSE" in frame else 0.0

    work = work.replace([np.inf, -np.inf], np.nan).dropna()
    if len(work) < 40:
        return {"symbol": sym, "observations": 0, "r_squared_pct": 0.0, "annualized_alpha_pct": 0.0, "factors": []}

    factor_defs = [
        ("SPY", "S&P 500 Market Beta", "+1% SPY move"),
        ("REAL10Y_BPS", "10Y TIPS Real Yield Sensitivity", "+10 bps real yield jump"),
        ("HY_OAS_BPS", "High Yield Credit OAS Sensitivity", "+25 bps credit widening"),
        ("DXY_PCT", "US Dollar (DXY) Sensitivity", "+1% USD rally"),
        ("OIL_PCT", "WTI Crude Oil Sensitivity", "+5% Oil spike"),
        ("VIX_PTS", "CBOE VIX Volatility Beta", "+2 pt VIX spike"),
    ]
    shock_scales = {"SPY": 1.0, "REAL10Y_BPS": 10.0, "HY_OAS_BPS": 25.0, "DXY_PCT": 1.0, "OIL_PCT": 5.0, "VIX_PTS": 2.0}

    y = work["y"].to_numpy()
    cols = [f[0] for f in factor_defs]
    X_raw = work[cols].to_numpy()
    X = np.column_stack([np.ones(len(work)), X_raw])

    coef, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
    y_hat = X @ coef
    resid = y - y_hat
    ss_res = float(np.sum(resid**2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    r2 = max(0.0, 1.0 - ss_res / max(ss_tot, 1e-9))

    dof = max(1, len(y) - X.shape[1])
    mse = ss_res / dof
    cov = mse * np.linalg.pinv(X.T @ X)
    se = np.sqrt(np.maximum(np.diag(cov), 1e-12))
    t_stats = coef / se

    factors_out = []
    for i, (col_key, label, shock_label) in enumerate(factor_defs, start=1):
        b = float(coef[i])
        scale = shock_scales[col_key]
        factors_out.append(
            {
                "factor_id": col_key,
                "label": label,
                "beta": round(b, 4),
                "t_stat": round(float(t_stats[i]), 2),
                "significant": abs(float(t_stats[i])) >= 1.96,
                "shock_scenario": shock_label,
                "expected_stock_impact_pct": round(b * scale, 2),
            }
        )

    return {
        "symbol": sym,
        "observations": len(work),
        "r_squared_pct": round(r2 * 100.0, 1),
        "annualized_alpha_pct": round(float(coef[0]) * 252.0, 2),
        "factors": factors_out,
    }


class TandemValuationRequest(BaseModel):
    # Multi-Model Tandem Weights (auto-normalized across active/available models)
    weight_dcf_perpetuity: float = 30.0
    weight_dcf_exit_mult: float = 25.0
    weight_comps_fwd_pe: float = 25.0
    weight_comps_ev_ebitda: float = 20.0
    weight_consensus_target: float = 0.0
    # Model-Relies-on-Model Chaining Toggles
    chain_credit_beta_to_wacc: bool = True      # Altman Z credit spread + Macro Beta OLS -> DCF WACC
    chain_comps_to_dcf_exit: bool = True        # Peer Comps Median EV/EBITDA -> DCF Terminal Exit Multiple
    chain_quality_to_margin: bool = True        # Piotroski F-Score -> DCF EBIT Margin adjustment
    # Cross-Asset Macro Stress Shocks applied across chained models
    real_yield_shock_bps: float = 0.0           # e.g., +50 bps real rate shock
    hy_oas_shock_bps: float = 0.0               # e.g., +100 bps credit widening shock
    # Optional custom DCF base overrides
    revenue_growth_pct: float | None = None
    terminal_growth_pct: float = 2.75


def compute_tandem_valuation_pipeline(
    symbol: str,
    base_suite: dict[str, Any],
    req: TandemValuationRequest,
    consensus_mean_target: float | None = None,
) -> dict[str, Any]:
    """
    Orchestrates multiple financial valuation models in tandem (weighted Football Field blend)
    AND chains upstream models directly into downstream DCF assumptions:
      1. Altman Z-Score + 6-Factor Macro Beta OLS -> Dynamic Risk-Adjusted WACC
      2. Peer Comps Median EV/EBITDA -> DCF Exit Multiple
      3. Piotroski F-Score -> DCF Target EBIT Margin adjustment
      4. Real Yield & Credit OAS Shocks -> Simultaneous WACC + Macro Beta stress test
    """
    base_dcf = base_suite["dcf"]
    scores = base_suite["scores"]
    comps = base_suite["comps"]
    macro_betas = base_suite["macro_betas"]
    base_a = base_dcf["assumptions"]

    spot = float(base_dcf["spot_price"])
    base_wacc = float(base_a["wacc_pct"])
    base_margin = float(base_a["ebit_margin_pct"])
    base_exit = float(base_a["exit_ev_ebitda"])
    base_rev_g = float(req.revenue_growth_pct if req.revenue_growth_pct is not None else base_a["revenue_growth_pct"])

    chain_steps: list[dict[str, Any]] = []

    # Chain 1: Altman Z Credit Risk + Macro Beta OLS -> Dynamic WACC
    chained_wacc = base_wacc
    if req.chain_credit_beta_to_wacc:
        z_zone = scores["altman_z"]["zone"]
        credit_add_bps = 0.0 if z_zone == "SAFE" else (150.0 if z_zone == "GREY_ZONE" else 350.0)
        spy_factor = next((f for f in macro_betas.get("factors", []) if f["factor_id"] == "SPY"), None)
        ols_beta = float(spy_factor["beta"]) if spy_factor else float(base_a.get("beta", 1.0))
        ols_beta = float(np.clip(ols_beta, 0.4, 2.5))
        rf = float(base_a.get("risk_free_rate_pct", 4.25)) + (req.real_yield_shock_bps / 100.0)
        # Re-anchor WACC with OLS market beta + Altman Z credit tier + Credit OAS shock
        beta_adj_wacc = rf + ols_beta * 4.75 + (credit_add_bps / 100.0) + (req.hy_oas_shock_bps / 100.0) * 0.35
        chained_wacc = round(float(np.clip(beta_adj_wacc, 5.5, 19.0)), 2)
        chain_steps.append(
            {
                "from_model": "Altman Z-Score + Macro Beta OLS",
                "to_model": "DCF WACC",
                "effect": f"{base_wacc:.2f}% → {chained_wacc:.2f}%",
                "detail": f"OLS β={ols_beta:.2f}, Altman Z={scores['altman_z']['score']} ({z_zone}, +{int(credit_add_bps)}bp), Macro Shocks ({req.real_yield_shock_bps:+.0f}bp 10Y Real, {req.hy_oas_shock_bps:+.0f}bp HY OAS)",
            }
        )
    elif req.real_yield_shock_bps != 0 or req.hy_oas_shock_bps != 0:
        chained_wacc = round(float(np.clip(base_wacc + (req.real_yield_shock_bps + req.hy_oas_shock_bps * 0.35) / 100.0, 5.5, 19.0)), 2)

    # Chain 2: Peer Comps Median EV/EBITDA -> DCF Terminal Exit Multiple (skip EV/EBITDA override for equity-only Bank/REIT models)
    dcf_model_type = str(base_dcf.get("model_type") or "STANDARD")
    chained_exit = base_exit
    peer_ev_ebitda = comps.get("peer_medians", {}).get("ev_ebitda")
    if dcf_model_type not in ("BANK_FINANCIAL", "REIT") and req.chain_comps_to_dcf_exit and peer_ev_ebitda and float(peer_ev_ebitda) > 2.0:
        # Macro shock compresses terminal multiple slightly when real rates rise
        mult_shock = 1.0 - (req.real_yield_shock_bps / 1000.0) * 0.8
        chained_exit = round(float(np.clip(float(peer_ev_ebitda) * mult_shock, 4.0, 45.0)), 2)
        chain_steps.append(
            {
                "from_model": "Peer Comps Median EV/EBITDA",
                "to_model": "DCF Terminal Exit Multiple",
                "effect": f"{base_exit:.1f}x → {chained_exit:.1f}x",
                "detail": f"Injected Peer Group Median EV/EBITDA ({float(peer_ev_ebitda):.1f}x) directly into DCF terminal value",
            }
        )

    # Chain 3: Piotroski F-Score Quality -> DCF Target Margin / ROE
    chained_margin = base_margin
    if req.chain_quality_to_margin:
        f_score = int(scores["piotroski_f"]["score"])
        margin_delta = 1.25 if f_score >= 7 else (0.0 if f_score >= 4 else -1.75)
        chained_margin = round(float(np.clip(base_margin + margin_delta, 3.0, 75.0)), 2)
        chain_steps.append(
            {
                "from_model": f"Piotroski F-Score ({f_score}/9)",
                "to_model": "Bank Target ROE" if dcf_model_type == "BANK_FINANCIAL" else ("REIT AFFO Margin" if dcf_model_type == "REIT" else "DCF Target EBIT Margin"),
                "effect": f"{base_margin:.1f}% → {chained_margin:.1f}%",
                "detail": f"Quality rating '{scores['piotroski_f']['rating']}' applies {margin_delta:+.2f}% profitability conviction adjustment",
            }
        )

    # Run Industry-Specific Chained DCF deterministically in <1ms using cached financial base (no network!)
    base_rev_m = float(base_a.get("base_revenue_m", base_dcf.get("base_revenue_m", 1000.0)))
    tax_rate = float(base_a.get("tax_rate_pct", base_dcf.get("tax_rate_pct", 21.0))) / 100.0
    da_pct = float(base_a.get("da_pct_rev", base_dcf.get("da_pct", 4.5))) / 100.0
    capex_pct = float(base_a.get("capex_pct_rev", base_dcf.get("capex_pct", 5.5))) / 100.0
    cash_m = float(base_a.get("cash_m", 0.0))
    debt_m = float(base_a.get("debt_m", 0.0))
    shares_m = float(base_a.get("shares_m", base_dcf.get("shares_m", 100.0)))

    if dcf_model_type == "TECH_SAAS":
        px_perp, px_exit, projections = _project_tech_saas_dcf(
            base_rev_m=base_rev_m,
            rev_growth=base_rev_g / 100.0,
            start_ebit_margin=base_margin / 100.0,
            target_ebit_margin=chained_margin / 100.0,
            tax_rate=tax_rate,
            da_pct=da_pct,
            capex_pct=capex_pct,
            nwc_pct=0.01,
            sbc_pct=float(base_a.get("sbc_pct_rev", 5.0)) / 100.0,
            wacc=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_mult=chained_exit,
            cash_m=cash_m,
            debt_m=debt_m,
            shares_m=shares_m,
        )
        m1_lbl = "Chained Tech 10Y DCF (Perpetuity)"
        m2_lbl = f"Chained Tech 10Y DCF (Exit {chained_exit:.1f}x)"
    elif dcf_model_type == "BANK_FINANCIAL":
        bvps = float(base_a.get("book_value_per_share", spot / 1.4))
        exit_pb = float(base_a.get("exit_pb", base_exit)) * max(0.7, 1.0 - (req.real_yield_shock_bps / 1000.0) * 0.5)
        px_perp, px_exit, projections = _project_bank_excess_return_dcf(
            bv_m=bvps * shares_m,
            target_roe=chained_margin / 100.0,
            payout_ratio=float(base_a.get("payout_ratio_pct", 35.0)) / 100.0,
            ke=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_pb=exit_pb,
            shares_m=shares_m,
        )
        m1_lbl = "Chained Bank Excess Return (DDM)"
        m2_lbl = f"Chained Bank DDM (Exit {exit_pb:.2f}x P/B)"
    elif dcf_model_type == "REIT":
        exit_p_affo = float(base_a.get("exit_p_affo", base_exit)) * max(0.7, 1.0 - (req.real_yield_shock_bps / 1000.0) * 0.6)
        px_perp, px_exit, projections = _project_reit_affo_dcf(
            base_rev_m=base_rev_m,
            affo_growth=base_rev_g / 100.0,
            affo_margin=chained_margin / 100.0,
            noi_margin=float(base_a.get("noi_margin_pct", min(82.0, chained_margin + 14.0))) / 100.0,
            payout_ratio=float(base_a.get("payout_ratio_pct", 78.0)) / 100.0,
            ke=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_p_affo=exit_p_affo,
            shares_m=shares_m,
        )
        m1_lbl = "Chained REIT AFFO DCF (Perpetuity)"
        m2_lbl = f"Chained REIT DCF (Exit {exit_p_affo:.1f}x P/AFFO)"
    elif dcf_model_type == "ENERGY_COMMODITIES":
        px_perp, px_exit, projections = _project_energy_commodities_dcf(
            base_rev_m=base_rev_m,
            rev_growth=base_rev_g / 100.0,
            ebit_margin=chained_margin / 100.0,
            tax_rate=tax_rate,
            dda_pct=da_pct,
            maint_capex_pct=float(base_a.get("maint_capex_pct_rev", 9.0)) / 100.0,
            growth_capex_pct=capex_pct,
            nwc_pct=0.005,
            commodity_shock=float(base_a.get("commodity_shock_pct", 0.0)) / 100.0,
            wacc=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_mult=chained_exit,
            cash_m=cash_m,
            debt_m=debt_m,
            shares_m=shares_m,
        )
        m1_lbl = "Chained Energy Mid-Cycle DCF"
        m2_lbl = f"Chained Energy DCF (Exit {chained_exit:.1f}x EBITDAX)"
    elif dcf_model_type == "HEALTHCARE_PHARMA":
        px_perp, px_exit, projections = _project_healthcare_pharma_dcf(
            base_rev_m=base_rev_m,
            rev_growth=base_rev_g / 100.0,
            ebit_margin=chained_margin / 100.0,
            tax_rate=tax_rate,
            da_pct=da_pct,
            capex_pct=capex_pct,
            nwc_pct=0.01,
            rd_pct=float(base_a.get("rd_pct_rev", 16.0)) / 100.0,
            loe_haircut=float(base_a.get("loe_haircut_pct", 12.0)) / 100.0,
            wacc=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_mult=chained_exit,
            cash_m=cash_m,
            debt_m=debt_m,
            shares_m=shares_m,
        )
        m1_lbl = "Chained Pharma 10Y LOE DCF"
        m2_lbl = f"Chained Pharma DCF (Exit {chained_exit:.1f}x)"
    else:
        px_perp, px_exit, projections = _project_dcf_price(
            base_rev_m=base_rev_m,
            rev_growth=base_rev_g / 100.0,
            ebit_margin=chained_margin / 100.0,
            tax_rate=tax_rate,
            da_pct=da_pct,
            capex_pct=capex_pct,
            nwc_pct=0.01,
            wacc=chained_wacc / 100.0,
            terminal_g=req.terminal_growth_pct / 100.0,
            exit_mult=chained_exit,
            cash_m=cash_m,
            debt_m=debt_m,
            shares_m=shares_m,
        )
        m1_lbl = "Chained DCF (Perpetuity Growth)"
        m2_lbl = f"Chained DCF (Exit {chained_exit:.1f}x EV/EBITDA)"

    # Apply Macro Beta OLS price shock to Comps implied valuations if stress sliders are moved
    macro_shock_pct = 0.0
    if req.real_yield_shock_bps != 0 or req.hy_oas_shock_bps != 0:
        for f in macro_betas.get("factors", []):
            if f["factor_id"] == "REAL10Y_BPS":
                macro_shock_pct += float(f["beta"]) * req.real_yield_shock_bps
            elif f["factor_id"] == "HY_OAS_BPS":
                macro_shock_pct += float(f["beta"]) * req.hy_oas_shock_bps
        chain_steps.append(
            {
                "from_model": "6-Factor Macro Beta OLS",
                "to_model": "Comps Multiple Stress",
                "effect": f"{macro_shock_pct:+.2f}%",
                "detail": f"Applied OLS sensitivity to {req.real_yield_shock_bps:+.0f}bp 10Y Real Yield & {req.hy_oas_shock_bps:+.0f}bp HY OAS shocks",
            }
        )

    shock_mult = max(0.3, 1.0 + macro_shock_pct / 100.0)
    comps_pe_px = (
        round(float(comps["implied_price_peer_fwd_pe"]) * shock_mult, 2)
        if comps.get("implied_price_peer_fwd_pe")
        else None
    )
    comps_ev_px = (
        round(float(comps["implied_price_peer_ev_ebitda"]) * shock_mult, 2)
        if comps.get("implied_price_peer_ev_ebitda")
        else None
    )

    model_outputs: list[dict[str, Any]] = [
        {
            "id": "dcf_perpetuity",
            "label": m1_lbl,
            "implied_price": round(px_perp, 2),
            "low": round(px_perp * 0.88, 2),
            "high": round(px_perp * 1.12, 2),
            "raw_weight": max(0.0, req.weight_dcf_perpetuity),
        },
        {
            "id": "dcf_exit_mult",
            "label": m2_lbl,
            "implied_price": round(px_exit, 2),
            "low": round(px_exit * 0.88, 2),
            "high": round(px_exit * 1.12, 2),
            "raw_weight": max(0.0, req.weight_dcf_exit_mult),
        },
    ]

    if comps_pe_px is not None:
        model_outputs.append(
            {
                "id": "comps_fwd_pe",
                "label": "Peer Comps (Median Fwd P/E)",
                "implied_price": comps_pe_px,
                "low": round(comps_pe_px * 0.90, 2),
                "high": round(comps_pe_px * 1.10, 2),
                "raw_weight": max(0.0, req.weight_comps_fwd_pe),
            }
        )
    if comps_ev_px is not None:
        model_outputs.append(
            {
                "id": "comps_ev_ebitda",
                "label": "Peer Comps (Median EV/EBITDA)",
                "implied_price": comps_ev_px,
                "low": round(comps_ev_px * 0.90, 2),
                "high": round(comps_ev_px * 1.10, 2),
                "raw_weight": max(0.0, req.weight_comps_ev_ebitda),
            }
        )
    if consensus_mean_target and consensus_mean_target > 0:
        model_outputs.append(
            {
                "id": "consensus_target",
                "label": "Wall St. Consensus Mean Target",
                "implied_price": round(consensus_mean_target, 2),
                "low": round(consensus_mean_target * 0.92, 2),
                "high": round(consensus_mean_target * 1.08, 2),
                "raw_weight": max(0.0, req.weight_consensus_target),
            }
        )

    valid_models = [m for m in model_outputs if m["implied_price"] > 0]
    total_w = sum(m["raw_weight"] for m in valid_models)
    blended_price = 0.0
    for m in model_outputs:
        if m["implied_price"] <= 0:
            norm_w = 0.0
        elif total_w > 0:
            norm_w = m["raw_weight"] / total_w
        else:
            norm_w = 1.0 / max(len(valid_models), 1)
        m["normalized_weight_pct"] = round(norm_w * 100.0, 1)
        m["upside_pct"] = round(((m["implied_price"] - spot) / spot) * 100.0, 1) if spot > 0 else 0.0
        blended_price += m["implied_price"] * norm_w

    active_prices = [m["implied_price"] for m in model_outputs if m["normalized_weight_pct"] > 0]
    dispersion_pct = (
        round((float(np.std(active_prices)) / max(blended_price, 1.0)) * 100.0, 1)
        if len(active_prices) >= 2
        else 0.0
    )
    blended_upside = round(((blended_price - spot) / spot) * 100.0, 1) if spot > 0 else 0.0
    verdict = "UNDERVALUED" if blended_upside >= 10.0 else ("OVERVALUED" if blended_upside <= -10.0 else "FAIRLY_VALUED")

    return {
        "symbol": symbol.upper(),
        "spot_price": round(spot, 2),
        "tandem_fair_value": round(blended_price, 2),
        "tandem_upside_pct": blended_upside,
        "model_dispersion_pct": dispersion_pct,
        "verdict": verdict,
        "effective_inputs": {
            "wacc_pct": chained_wacc,
            "ebit_margin_pct": chained_margin,
            "exit_ev_ebitda": chained_exit,
            "revenue_growth_pct": base_rev_g,
            "terminal_growth_pct": req.terminal_growth_pct,
        },
        "chain_steps": chain_steps,
        "models": model_outputs,
        "projections": projections,
    }
