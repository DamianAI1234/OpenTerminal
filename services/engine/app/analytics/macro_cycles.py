"""Institutional Business Cycle & Credit Cycle Engine: Leading/Coincident/Lagging, OECD CLI, CFNAI, GDPNow & Sector Rotation."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd

from app.providers.fred_treasury_provider import FRED_CATALOG, SYNTHETIC_SERIES, FredTreasuryProvider

# All FRED & synthetic series needed for the Business & Credit Cycle engine
CYCLE_SERIES_IDS: list[str] = [
    # Leading
    "USALOLITONOSTSAM",
    "T10Y2Y",
    "T10Y3M",
    "PERMIT",
    "ICSA",
    "UMCSENT",
    "CSCICP03USM665S",
    "NEWORDER",
    "AWHMAN",
    "COMPOSITE_PMI",
    # Coincident
    "CFNAIMA3",
    "CFNAI",
    "GDPNOW",
    "NFP_CHANGE",
    "INDPRO",
    "RRSFS",
    "RSAFS",
    "COMPOSITE_SERVICES_PMI",
    "SAHMREALTIME",
    # Lagging
    "UNRATE",
    "UEMPMEAN",
    "CPIAUCSL",
    "CPILFESL",
    "MPRIME",
    "ISRATIO",
    # Credit Cycle
    "DRTSCILM",
    "BUSLOANS",
    "BAMLH0A0HYM2",
    "BAMLC0A0CM",
    "NFCI",
    "CCC_MINUS_BB",
]


def _safe_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        fv = float(val)
        return fv if np.isfinite(fv) else None
    except (TypeError, ValueError):
        return None


def _clip_score(x: float) -> float:
    return round(float(np.clip(x, -100.0, 100.0)), 1)


def _signal_from_score(score: float) -> str:
    if score >= 20.0:
        return "EXPANDING"
    if score <= -30.0:
        return "CONTRACTING"
    if score <= -10.0:
        return "WARNING"
    return "NEUTRAL"


def _score_indicator(
    series_id: str,
    latest: float | None,
    yoy: float | None,
    ann_3m: float | None,
    z2y: float | None,
    delta_3: float | None,
) -> tuple[float, str, str]:
    """
    Score each macro/credit series onto a unified institutional [-100, +100] scale:
      +100 = strong expansion / very loose credit
         0 = trend / neutral
      -100 = severe contraction / acute credit crunch
    Returns (score, benchmark_note, direction).
    """
    val = latest if latest is not None else 0.0
    d3 = delta_3 if delta_3 is not None else 0.0
    direction = "UP" if d3 > 1e-4 else ("DOWN" if d3 < -1e-4 else "FLAT")

    # --- LEADING ---
    if series_id == "USALOLITONOSTSAM":
        # OECD CLI: 100 = long-term trend; 99.0 = slowdown, 101.0 = boom; momentum matters heavily
        score = (val - 100.0) * 45.0 + d3 * 55.0
        return _clip_score(score), "100 = Trend (>100 & rising = Expansion; <99.5 & falling = Slowdown)", direction
    if series_id == "T10Y2Y":
        score = val * 48.0
        return _clip_score(score), "> 0% = Normal; < 0% = Inverted (Recession Warning 6–18m ahead)", direction
    if series_id == "T10Y3M":
        score = val * 38.0
        return _clip_score(score), "NY Fed preferred lead: < 0% signals tight policy / downturn risk", direction
    if series_id == "PERMIT":
        g = yoy if yoy is not None else (z2y or 0.0) * 8.0
        score = g * 3.5
        return _clip_score(score), "Housing leads business cycles by 3–5 quarters (YoY % > 0 = Healthy)", direction
    if series_id == "ICSA":
        # Weekly initial jobless claims: <240k tight/healthy, >300k warning, >380k recessionary
        y_pen = -(yoy or 0.0) * 1.4
        lvl_sc = (260_000.0 - val) / 1400.0
        score = 0.65 * lvl_sc + 0.35 * y_pen
        return _clip_score(score), "< 250k = Healthy labor; > 300k & rising = Early downturn alert", direction
    if series_id == "UMCSENT":
        # UMich Sentiment: historical avg ~85; <65 stressed, >85 booming
        score = (val - 76.0) * 2.8 + d3 * 1.6
        return _clip_score(score), "Historical avg ~85 (>80 confident; <65 stressed consumer)", direction
    if series_id == "CSCICP03USM665S":
        score = (val - 100.0) * 38.0 + d3 * 30.0
        return _clip_score(score), "OECD Consumer Confidence: 100 = Long-term norm", direction
    if series_id == "NEWORDER":
        g = yoy if yoy is not None else 0.0
        score = g * 6.5
        return _clip_score(score), "Core CapEx orders YoY % (> +2% = Corporate investment boom)", direction
    if series_id == "AWHMAN":
        # Mfg avg weekly hours: ~41.2 neutral, <40.2 slowing, >41.8 booming
        score = (val - 40.9) * 55.0
        return _clip_score(score), "Employers cut hours before layoffs (>41.2h = Expansion)", direction
    if series_id == "COMPOSITE_PMI":
        score = (val - 50.0) * 10.5
        return _clip_score(score), "> 50 = Manufacturing expansion; < 47 = Contraction", direction

    # --- COINCIDENT ---
    if series_id == "CFNAIMA3":
        # Chicago Fed official rule: -0.70 or below = high likelihood recession has begun; > +0.20 = above-trend growth
        if val <= -0.70:
            score = -70.0 + (val + 0.70) * 35.0
        else:
            score = val * 85.0
        return _clip_score(score), "0 = Trend growth; ≤ -0.70 = Official Chicago Fed Recession Threshold", direction
    if series_id == "CFNAI":
        score = val * 65.0
        return _clip_score(score), "85-indicator monthly national activity index (0 = Trend)", direction
    if series_id == "GDPNOW":
        # Atlanta Fed GDPNow (% SAAR): 2.0% = trend, <=0% = contraction, >3.0% = boom
        score = (val - 1.5) * 32.0
        return _clip_score(score), "Real-time Qtr GDP SAAR (>2.5% Boom; <0% Contraction)", direction
    if series_id == "NFP_CHANGE":
        # Monthly payrolls (thousands): 150k trend, <50k stall, <0 contraction
        score = (val - 110.0) * 0.45
        return _clip_score(score), "> +150k/mo = Healthy job growth; < +50k = Stall speed", direction
    if series_id == "INDPRO":
        g = yoy if yoy is not None else 0.0
        score = g * 16.0
        return _clip_score(score), "Industrial output YoY % (< -1% = Industrial contraction)", direction
    if series_id == "RRSFS":
        # Real retail sales YoY %: core gauge of real household spending volume
        g = yoy if yoy is not None else 0.0
        score = g * 18.0
        return _clip_score(score), "Inflation-adjusted consumer spending YoY (> +1.5% Healthy; < 0% Contracting)", direction
    if series_id == "RSAFS":
        g = yoy if yoy is not None else 0.0
        score = (g - 2.5) * 14.0
        return _clip_score(score), "Nominal retail sales YoY % (> +4% Strong; < +1.5% Weak)", direction
    if series_id == "COMPOSITE_SERVICES_PMI":
        # Services is ~70% of US GDP; >52 healthy, <50 contraction
        score = (val - 50.5) * 11.0
        return _clip_score(score), "Services (~70% of GDP): > 50 Expansion; < 50 Contraction", direction
    if series_id == "SAHMREALTIME":
        # Sahm Rule: >= 0.50pp historically signals start of recession with near-100% accuracy since 1970
        if val >= 0.50:
            score = -80.0 - (val - 0.50) * 40.0
        elif val >= 0.30:
            score = -25.0 - (val - 0.30) * 200.0
        else:
            score = 35.0 - val * 180.0
        return _clip_score(score), "≥ +0.50pp = Official Sahm Rule Recession Trigger (3M U-3 vs 12M low)", direction

    # --- LAGGING (High positive score here indicates LATE-CYCLE OVERHEATING / PRESSURE) ---
    if series_id == "UNRATE":
        # Lower unemployment = tighter late-cycle labor; rising sharply = recession
        score = (4.8 - val) * 28.0 - d3 * 60.0
        return _clip_score(score), "Lagging labor gauge: <4.2% tight late-cycle; sharp rise confirms recession", direction
    if series_id == "UEMPMEAN":
        score = (23.0 - val) * 6.0 - d3 * 12.0
        return _clip_score(score), "Avg weeks unemployed: rises steeply during & right after recessions", direction
    if series_id == "CPIAUCSL":
        g = yoy if yoy is not None else 2.5
        # For business cycle health: 1.5–2.6% is Goldilocks (+40); >3.5% overheated/Fed hike risk (-30..-80); <0.5% deflation (-40)
        if g > 2.8:
            score = -(g - 2.6) * 28.0
        elif g < 1.0:
            score = -(1.2 - g) * 35.0
        else:
            score = 35.0 - abs(g - 2.1) * 20.0
        return _clip_score(score), "Fed target ~2.0%; >3.3% = Late-cycle overheating / hawkish Fed risk", direction
    if series_id == "CPILFESL":
        g = yoy if yoy is not None else 2.5
        score = -(g - 2.6) * 30.0 if g > 2.8 else (30.0 - abs(g - 2.2) * 18.0)
        return _clip_score(score), "Sticky services/shelter inflation gauge (>3.2% constrains Fed cuts)", direction
    if series_id == "MPRIME":
        # High prime rate = restrictive lagging debt service burden
        score = (6.5 - val) * 22.0
        return _clip_score(score), "Prime lending rate: >7.5% = Restrictive debt-servicing drag", direction
    if series_id == "ISRATIO":
        # High inventories-to-sales (>1.42) = unsold goods overhang
        score = (1.38 - val) * 260.0
        return _clip_score(score), "> 1.42 = Inventory overhang / margin pressure; < 1.32 = Lean demand", direction

    # --- CREDIT CYCLE ---
    if series_id == "DRTSCILM":
        # Fed SLOOS: Net % banks tightening C&I loans. <=0 easing (+), +10..+20 caution, >+25 credit crunch (-)
        score = (5.0 - val) * 2.1
        return _clip_score(score), "Fed SLOOS: <0% Banks Easing; >+20% Credit Tightening; >+40% Credit Crunch", direction
    if series_id == "BUSLOANS":
        g = yoy if yoy is not None else 0.0
        # Commercial & Industrial loan growth YoY %
        score = (g - 1.5) * 10.0
        return _clip_score(score), "Bank C&I loan volume YoY % (> +3% Credit Boom; < 0% Deleveraging)", direction
    if series_id == "BAMLH0A0HYM2":
        # HY OAS (%): <3.5% very loose (+), 4.0% neutral, >5.5% stress (-), >7% recessionary
        score = (4.25 - val) * 32.0
        return _clip_score(score), "HY OAS: <3.5% Loose/Risk-On; 4.5–5.5% Stress; >6.0% Credit Contraction", direction
    if series_id == "BAMLC0A0CM":
        # IG OAS (%): <1.0% loose, 1.25% neutral, >1.8% stress
        score = (1.28 - val) * 85.0
        return _clip_score(score), "IG OAS: <1.0% Benign; >1.6% Institutional credit stress", direction
    if series_id == "NFCI":
        # Chicago Fed NFCI: 0 = average, negative = loose financial conditions (+), positive = tight (-)
        score = -val * 115.0
        return _clip_score(score), "0 = Historical Avg (<0 Loose Credit; >0 Tight Financial Conditions)", direction
    if series_id == "CCC_MINUS_BB":
        # Distressed vs BB spread (%): <4.5% healthy risk appetite, >7% distressed risk-off
        score = (5.5 - val) * 24.0
        return _clip_score(score), "Distressed credit canary: spikes sharply before default waves", direction

    return _clip_score((z2y or 0.0) * 35.0), "2-Year Z-Score vs historical trend", direction


SECTOR_PLAYBOOK_CATALOG: list[dict[str, Any]] = [
    {
        "phase_id": "ENTERING_RECESSION",
        "title": "Entering Recession",
        "subtitle": "Late-Cycle Slowdown → Contraction Warning",
        "cycle_combo": "Business Slowing · Credit Tightening",
        "macro_backdrop": "Leading indicators (OECD CLI, Building Permits, Mfg PMI) roll over and yield curves invert/un-invert while corporate earnings estimates begin revising downward.",
        "credit_backdrop": "Banks tighten C&I lending standards (SLOOS > +15%), High Yield OAS widens off lows, and refinancing costs squeeze leveraged balance sheets.",
        "winning_sectors": [
            {
                "sector": "Consumer Staples",
                "rationale": "Inelastic household demand & pricing power protect margins as discretionary spending slows.",
                "tickers": [{"symbol": "WMT", "name": "Walmart"}, {"symbol": "PG", "name": "Procter & Gamble"}, {"symbol": "KO", "name": "Coca-Cola"}],
            },
            {
                "sector": "Healthcare & Pharma",
                "rationale": "Non-cyclical medical utilization insulates EPS when broader S&P 500 earnings contract.",
                "tickers": [{"symbol": "LLY", "name": "Eli Lilly"}, {"symbol": "JNJ", "name": "Johnson & Johnson"}, {"symbol": "UNH", "name": "UnitedHealth"}],
            },
            {
                "sector": "Utilities & Gold",
                "rationale": "Regulated cash flows + falling long-end yields lift defensive dividend & hard-asset hedges.",
                "tickers": [{"symbol": "NEE", "name": "NextEra Energy"}, {"symbol": "DUK", "name": "Duke Energy"}, {"symbol": "GLD", "name": "SPDR Gold"}],
            },
        ],
        "lagging_sectors": ["Small-Cap Leveraged Cyclicals", "Consumer Discretionary (Autos/Retail)", "Regional Banks & High-Yield Credit"],
        "historical_note": "Fact-check: Historically, credit tightening (SLOOS + HY OAS) precedes NBER recessions by 2–4 quarters. Rotating up in balance-sheet quality before Coincident data breaks preserves capital.",
    },
    {
        "phase_id": "RECESSION",
        "title": "Recession (Contraction)",
        "subtitle": "Dual Business & Credit Contraction / Trough",
        "cycle_combo": "Business Contracting · Credit Contracting",
        "macro_backdrop": "Real GDP (GDPNow), Industrial Production, Real Retail Sales, and Payrolls contract (CFNAI-MA3 ≤ -0.70 / Sahm ≥ +0.50pp); unemployment rises and corporate profits fall.",
        "credit_backdrop": "Credit defaults peak, banks sharply restrict loans, and HY spreads spike > 600bps — forcing the Fed into aggressive rate cuts and liquidity injections.",
        "winning_sectors": [
            {
                "sector": "Consumer Staples & Discount Retail",
                "rationale": "Trade-down consumer behavior boosts discount grocers & essential household brands.",
                "tickers": [{"symbol": "COST", "name": "Costco"}, {"symbol": "WMT", "name": "Walmart"}, {"symbol": "PG", "name": "Procter & Gamble"}],
            },
            {
                "sector": "Utilities & Defensive Healthcare",
                "rationale": "Bond-proxy stability benefits directly from Fed rate cuts and flight-to-safety flows.",
                "tickers": [{"symbol": "SO", "name": "Southern Co."}, {"symbol": "JNJ", "name": "Johnson & Johnson"}, {"symbol": "ABBV", "name": "AbbVie"}],
            },
            {
                "sector": "Long US Treasuries & Fortress AAA/AA",
                "rationale": "Duration rallies sharply as inflation collapses and the Fed slashes policy rates.",
                "tickers": [{"symbol": "TLT", "name": "20Y+ Treasury ETF"}, {"symbol": "IEF", "name": "7–10Y Treasury"}, {"symbol": "MSFT", "name": "Microsoft"}],
            },
        ],
        "lagging_sectors": ["Industrials", "Energy & Basic Materials", "Consumer Discretionary", "Deep-Value Financials"],
        "historical_note": "Fact-check: When BOTH business & credit cycles contract, NBER recessions are confirmed. However, equities typically bottom 3–6 months BEFORE unemployment peaks — watch Credit OAS peaking!",
    },
    {
        "phase_id": "EARLY_RECOVERY",
        "title": "Coming Out of Recession",
        "subtitle": "Early-Cycle Recovery & Credit Repair",
        "cycle_combo": "Business Bottoming · Credit Easing",
        "macro_backdrop": "Leading indicators (OECD CLI, Permits, Mfg New Orders, Consumer Sentiment) inflect sharply higher while inventories clear and operating leverage explodes.",
        "credit_backdrop": "Accommodative Fed policy, steepening yield curve, collapsing High Yield OAS, and easing bank standards ignite a fresh credit expansion.",
        "winning_sectors": [
            {
                "sector": "Information Technology & Semis",
                "rationale": "Falling rates expand long-duration growth multiples while depressed capex/semi cycles snap back sharply.",
                "tickers": [{"symbol": "NVDA", "name": "NVIDIA"}, {"symbol": "AMD", "name": "AMD"}, {"symbol": "MSFT", "name": "Microsoft"}],
            },
            {
                "sector": "Consumer Discretionary",
                "rationale": "Historically the #1 early-cycle winner (Fidelity 1962–2024) as pent-up retail & housing demand rebounds.",
                "tickers": [{"symbol": "AMZN", "name": "Amazon"}, {"symbol": "HD", "name": "Home Depot"}, {"symbol": "TSLA", "name": "Tesla"}],
            },
            {
                "sector": "Financials & Real Estate (REITs)",
                "rationale": "Steep yield curves boost net interest margins, credit loss reserves release, and lower rates re-rate REIT NAVs.",
                "tickers": [{"symbol": "JPM", "name": "JPMorgan Chase"}, {"symbol": "GS", "name": "Goldman Sachs"}, {"symbol": "PLD", "name": "Prologis"}],
            },
        ],
        "lagging_sectors": ["Utilities", "Consumer Staples", "Long Duration Treasuries (as yields bottom)"],
        "historical_note": "Fact-check: Your intuition is spot-on — Tech, Consumer Discretionary, Financials, and REITs generate the strongest relative outperformance coming out of a recession as cheap credit meets recovering earnings.",
    },
    {
        "phase_id": "MID_CYCLE_BOOM",
        "title": "Mid-Cycle Boom",
        "subtitle": "Sustained Broad Expansion (Longest Phase)",
        "cycle_combo": "Business Expanding · Credit Expanding",
        "macro_backdrop": "Steady positive GDPNow, healthy Real Retail Sales, Services PMI > 52, strong payrolls, and contained inflation (~2.0%–2.8% CPI) drive broad corporate profit growth.",
        "credit_backdrop": "Abundant credit availability, tight IG/HY spreads, growing C&I loans, and neutral-to-supportive financial conditions (NFCI < 0).",
        "winning_sectors": [
            {
                "sector": "Information Technology",
                "rationale": "Secular earnings compounders, cloud/AI hyperscalers, and software scale margins consistently across mid-cycle booms.",
                "tickers": [{"symbol": "NVDA", "name": "NVIDIA"}, {"symbol": "MSFT", "name": "Microsoft"}, {"symbol": "AVGO", "name": "Broadcom"}],
            },
            {
                "sector": "Communication Services & Quality Growth",
                "rationale": "Digital ad spend, streaming, and platform monetization accelerate alongside rising business confidence.",
                "tickers": [{"symbol": "META", "name": "Meta Platforms"}, {"symbol": "GOOGL", "name": "Alphabet"}, {"symbol": "NFLX", "name": "Netflix"}],
            },
            {
                "sector": "Industrials & Capital Goods",
                "rationale": "Sustained corporate CapEx, automation, and infrastructure orders drive multi-year backlog expansion.",
                "tickers": [{"symbol": "GE", "name": "GE Aerospace"}, {"symbol": "ETN", "name": "Eaton"}, {"symbol": "CAT", "name": "Caterpillar"}],
            },
        ],
        "lagging_sectors": ["Utilities", "Materials (until late-cycle inflation picks up)", "Cash / T-Bills"],
        "historical_note": "Fact-check: Mid-Cycle Expansion is historically the longest phase (~3–6 years) and delivers the highest batting average for Tech, Communication Services, and Industrials.",
    },
    {
        "phase_id": "LATE_CYCLE_BOOM",
        "title": "Late-Cycle Boom (Overheating)",
        "subtitle": "Peak Growth, Sticky Inflation & Credit Tightening",
        "cycle_combo": "Business Peak · Credit Starting to Tighten",
        "macro_backdrop": "Economy runs hot above potential: tight labor (<4% U-3), rising wages, sticky CPI (>3.3%), and decelerating leading indicators compress corporate profit margins.",
        "credit_backdrop": "Central bank hikes rates aggressively to fight inflation; yield curves flatten/invert and banks start raising lending standards even while GDP remains positive.",
        "winning_sectors": [
            {
                "sector": "Energy & Commodities",
                "rationale": "Peak global demand + supply bottlenecks drive oil, gas, and metals prices higher — a direct inflation hedge.",
                "tickers": [{"symbol": "XOM", "name": "Exxon Mobil"}, {"symbol": "CVX", "name": "Chevron"}, {"symbol": "COP", "name": "ConocoPhillips"}],
            },
            {
                "sector": "Materials & Industrial Metals",
                "rationale": "Commodity producers pass through input inflation and expand free cash flow during overheating booms.",
                "tickers": [{"symbol": "LIN", "name": "Linde"}, {"symbol": "FCX", "name": "Freeport-McMoRan"}, {"symbol": "NEM", "name": "Newmont"}],
            },
            {
                "sector": "Healthcare & Consumer Staples",
                "rationale": "Smart money begins rotating early into defensive pricing-power compounders before the credit squeeze bites.",
                "tickers": [{"symbol": "LLY", "name": "Eli Lilly"}, {"symbol": "COST", "name": "Costco"}, {"symbol": "ABBV", "name": "AbbVie"}],
            },
        ],
        "lagging_sectors": ["High-Multiple Unprofitable Tech", "Real Estate (Rate-Sensitive)", "Consumer Discretionary"],
        "historical_note": "Fact-check: Late-Cycle Booms can still post positive GDP for 6–12 months while Energy/Commodities surge — this is where Credit Cycle deterioration gives the earliest warning before Recession.",
    },
]


def _monthly_series(df: pd.DataFrame, col: str = "value") -> pd.Series:
    if df.empty or col not in df.columns:
        return pd.Series(dtype=float)
    tmp = df[["period_date", col]].dropna().copy()
    if tmp.empty:
        return pd.Series(dtype=float)
    idx = pd.to_datetime(tmp["period_date"]).dt.to_period("M")
    s = pd.Series(tmp[col].astype(float).values, index=idx)
    return s.groupby(level=0).last().sort_index()


def build_business_credit_cycles_dashboard(
    fred: FredTreasuryProvider,
    force: bool = False,
) -> dict[str, Any]:
    """
    Compute live Business Cycle (Leading / Coincident / Lagging + OECD CLI, CFNAI, GDPNow,
    Retail Sales, Consumer Confidence, ISM Services, PMI, CPI) & Credit Cycle (SLOOS, C&I Loans,
    HY/IG OAS, NFCI), Recession/Boom 2x2 Matrix, Historical Trajectory, and Sector Rotation Playbook.
    """
    fred.sync_many(CYCLE_SERIES_IDS, force=force)

    frames: dict[str, pd.DataFrame] = {}
    for sid in CYCLE_SERIES_IDS:
        frames[sid] = fred.sync_series(sid, force=False)

    def _extract_indicator(sid: str, bucket: str) -> dict[str, Any] | None:
        df = frames.get(sid)
        meta = FRED_CATALOG.get(sid) or SYNTHETIC_SERIES.get(sid)
        if df is None or df.empty or meta is None:
            return None
        clean_df = df.dropna(subset=["value"]).reset_index(drop=True)
        if clean_df.empty:
            return None

        last = clean_df.iloc[-1]
        prev = clean_df.iloc[-2] if len(clean_df) >= 2 else last
        # ~3-month momentum window depending on frequency
        lag_3m = 63 if meta.frequency == "D" else (13 if meta.frequency == "W" else (1 if meta.frequency == "Q" else 3))
        prev_3m = clean_df.iloc[-1 - lag_3m] if len(clean_df) > lag_3m else prev

        latest = _safe_float(last["value"])
        prior = _safe_float(prev["value"])
        v3 = _safe_float(prev_3m["value"])
        yoy = _safe_float(last.get("yoy_pct"))
        ann_3m = _safe_float(last.get("ann_3m_pct"))
        z2y = _safe_float(last.get("zscore_2y"))
        delta_3 = (latest - v3) if (latest is not None and v3 is not None) else None

        score, bench_note, direction = _score_indicator(sid, latest, yoy, ann_3m, z2y, delta_3)
        spark = [
            {"date": str(r["period_date"])[:10], "value": round(float(r["value"]), 3)}
            for _, r in clean_df.tail(24).iterrows()
            if _safe_float(r["value"]) is not None
        ]
        return {
            "series_id": sid,
            "name": meta.name,
            "bucket": bucket,
            "units": meta.units,
            "frequency": meta.frequency,
            "period_date": str(last["period_date"])[:10],
            "latest": round(latest, 3) if latest is not None else 0.0,
            "prior": round(prior, 3) if prior is not None else 0.0,
            "yoy": round(yoy, 2) if yoy is not None else None,
            "ann_3m": round(ann_3m, 2) if ann_3m is not None else None,
            "zscore_2y": round(z2y, 2) if z2y is not None else 0.0,
            "delta_3m": round(delta_3, 3) if delta_3 is not None else None,
            "score": score,
            "signal": _signal_from_score(score),
            "direction": direction,
            "benchmark_note": bench_note,
            "sparkline": spark,
        }

    bucket_specs: dict[str, list[tuple[str, float]]] = {
        "LEADING": [
            ("USALOLITONOSTSAM", 0.22),
            ("T10Y2Y", 0.14),
            ("T10Y3M", 0.12),
            ("PERMIT", 0.12),
            ("ICSA", 0.12),
            ("UMCSENT", 0.10),
            ("NEWORDER", 0.06),
            ("AWHMAN", 0.05),
            ("COMPOSITE_PMI", 0.07),
        ],
        "COINCIDENT": [
            ("CFNAIMA3", 0.20),
            ("GDPNOW", 0.18),
            ("COMPOSITE_SERVICES_PMI", 0.14),
            ("RRSFS", 0.14),
            ("RSAFS", 0.06),
            ("NFP_CHANGE", 0.12),
            ("INDPRO", 0.08),
            ("SAHMREALTIME", 0.08),
        ],
        "LAGGING": [
            ("CPIAUCSL", 0.24),
            ("CPILFESL", 0.20),
            ("UNRATE", 0.18),
            ("UEMPMEAN", 0.14),
            ("MPRIME", 0.12),
            ("ISRATIO", 0.12),
        ],
        "CREDIT": [
            ("DRTSCILM", 0.28),
            ("BAMLH0A0HYM2", 0.24),
            ("NFCI", 0.20),
            ("BUSLOANS", 0.14),
            ("BAMLC0A0CM", 0.08),
            ("CCC_MINUS_BB", 0.06),
        ],
    }

    buckets: dict[str, list[dict[str, Any]]] = {}
    bucket_scores: dict[str, float] = {}
    by_id: dict[str, dict[str, Any]] = {}

    for b_name, spec_list in bucket_specs.items():
        rows: list[dict[str, Any]] = []
        w_sum = 0.0
        w_val = 0.0
        for sid, wt in spec_list:
            row = _extract_indicator(sid, b_name)
            if row is not None:
                rows.append(row)
                by_id[sid] = row
                w_sum += wt
                w_val += row["score"] * wt
        buckets[b_name] = rows
        bucket_scores[b_name] = round(w_val / w_sum, 1) if w_sum > 0 else 0.0

    # Also extract monthly CFNAI & OECD Consumer Confidence for nowcasts display if present
    for extra_sid, b_name in (("CFNAI", "COINCIDENT"), ("CSCICP03USM665S", "LEADING")):
        row = _extract_indicator(extra_sid, b_name)
        if row is not None:
            by_id[extra_sid] = row

    leading_score = bucket_scores["LEADING"]
    coincident_score = bucket_scores["COINCIDENT"]
    lagging_score = bucket_scores["LAGGING"]
    credit_score = bucket_scores["CREDIT"]
    business_score = round(0.45 * leading_score + 0.55 * coincident_score, 1)

    # Compute 3M directional momentum for Leading & Credit from indicator deltas
    def _bucket_momentum(rows: list[dict[str, Any]], inverted_ids: set[str]) -> str:
        ups = 0
        downs = 0
        for r in rows:
            d = r.get("direction")
            if d == "FLAT":
                continue
            is_pos = (d == "DOWN") if r["series_id"] in inverted_ids else (d == "UP")
            if is_pos:
                ups += 1
            else:
                downs += 1
        if ups >= downs + 2:
            return "IMPROVING"
        if downs >= ups + 2:
            return "DETERIORATING"
        return "STABLE"

    lead_mom = _bucket_momentum(buckets["LEADING"], {"ICSA"})
    credit_mom = _bucket_momentum(buckets["CREDIT"], {"DRTSCILM", "BAMLH0A0HYM2", "BAMLC0A0CM", "NFCI", "CCC_MINUS_BB"})

    # Key raw values for hard NBER / Fed recession & overheating triggers
    cfnai_ma3 = by_id["CFNAIMA3"]["latest"] if "CFNAIMA3" in by_id else None
    gdp_now = by_id["GDPNOW"]["latest"] if "GDPNOW" in by_id else None
    sahm_val = by_id["SAHMREALTIME"]["latest"] if "SAHMREALTIME" in by_id else None
    oecd_cli = by_id["USALOLITONOSTSAM"]["latest"] if "USALOLITONOSTSAM" in by_id else None
    cpi_yoy = by_id["CPIAUCSL"]["yoy"] if "CPIAUCSL" in by_id else None
    sloos = by_id["DRTSCILM"]["latest"] if "DRTSCILM" in by_id else None
    hy_oas = by_id["BAMLH0A0HYM2"]["latest"] if "BAMLH0A0HYM2" in by_id else None
    nfci = by_id["NFCI"]["latest"] if "NFCI" in by_id else None
    t2s10s = by_id["T10Y2Y"]["latest"] if "T10Y2Y" in by_id else None
    t3m10y = by_id["T10Y3M"]["latest"] if "T10Y3M" in by_id else None
    rrsfs_yoy = by_id["RRSFS"]["yoy"] if "RRSFS" in by_id else None
    svc_pmi = by_id["COMPOSITE_SERVICES_PMI"]["latest"] if "COMPOSITE_SERVICES_PMI" in by_id else None
    mfg_pmi = by_id["COMPOSITE_PMI"]["latest"] if "COMPOSITE_PMI" in by_id else None

    hard_triggers: list[dict[str, Any]] = []
    if sahm_val is not None:
        hard_triggers.append(
            {
                "label": "Sahm Rule Recession Trigger",
                "value": f"{sahm_val:+.2f} pp",
                "threshold": "≥ +0.50 pp",
                "triggered": sahm_val >= 0.50,
            }
        )
    if cfnai_ma3 is not None:
        hard_triggers.append(
            {
                "label": "Chicago Fed CFNAI (3M Avg)",
                "value": f"{cfnai_ma3:+.2f}",
                "threshold": "≤ -0.70",
                "triggered": cfnai_ma3 <= -0.70,
            }
        )
    if gdp_now is not None:
        hard_triggers.append(
            {
                "label": "Atlanta Fed GDPNow",
                "value": f"{gdp_now:+.2f}%",
                "threshold": "< 0.0% SAAR",
                "triggered": gdp_now < 0.0,
            }
        )
    if sloos is not None:
        hard_triggers.append(
            {
                "label": "Fed SLOOS Bank Tightening",
                "value": f"{sloos:+.1f}%",
                "threshold": "≥ +20% Net",
                "triggered": sloos >= 20.0,
            }
        )
    if hy_oas is not None:
        hard_triggers.append(
            {
                "label": "High Yield Credit Spread",
                "value": f"{hy_oas * 100.0:.0f} bps",
                "threshold": "≥ 550 bps",
                "triggered": hy_oas >= 5.5,
            }
        )
    if t3m10y is not None or t2s10s is not None:
        inv_val = t3m10y if t3m10y is not None else (t2s10s or 0.0)
        hard_triggers.append(
            {
                "label": "Treasury Yield Curve (3m10y)" if t3m10y is not None else "Treasury Curve (2s10s)",
                "value": f"{inv_val:+.2f}%",
                "threshold": "< 0.00% Inverted",
                "triggered": inv_val < 0.0,
            }
        )

    business_expanding = business_score >= 0.0
    credit_expanding = credit_score >= 0.0

    # 2x2 Credit Cycle x Business Cycle Matrix Quadrant
    if business_expanding and credit_expanding:
        matrix_quadrant = "BOOM"
        matrix_label = "Business Expanding + Credit Expanding → Expansion / Boom"
    elif business_expanding and not credit_expanding:
        matrix_quadrant = "LATE_CYCLE_WARNING"
        matrix_label = "Business Expanding + Credit Contracting → Late-Cycle / Entering Recession Risk"
    elif not business_expanding and not credit_expanding:
        matrix_quadrant = "RECESSION"
        matrix_label = "Business Contracting + Credit Contracting → Recession / Credit Bust"
    else:
        matrix_quadrant = "EARLY_RECOVERY"
        matrix_label = "Business Bottoming + Credit Easing → Early Recovery (Coming Out of Recession)"

    # 5-Stage Current Cycle Phase Classification
    hard_recession = (
        (sahm_val is not None and sahm_val >= 0.50)
        or (cfnai_ma3 is not None and cfnai_ma3 <= -0.70)
        or (gdp_now is not None and gdp_now < 0.0 and (rrsfs_yoy is not None and rrsfs_yoy < 0.0))
    )
    inflation_hot = cpi_yoy is not None and cpi_yoy >= 3.3

    if hard_recession or (business_score <= -15.0 and credit_score <= -10.0):
        current_phase = "RECESSION"
    elif not business_expanding and (credit_expanding or (credit_mom == "IMPROVING" and lead_mom == "IMPROVING")):
        current_phase = "EARLY_RECOVERY"
    elif (not business_expanding and not credit_expanding) or (
        business_score < 5.0 and leading_score <= -12.0 and not credit_expanding
    ):
        current_phase = "ENTERING_RECESSION"
    elif business_expanding and (
        not credit_expanding
        or inflation_hot
        or (sloos is not None and sloos >= 15.0)
        or lead_mom == "DETERIORATING"
    ):
        current_phase = "LATE_CYCLE_BOOM"
    else:
        current_phase = "MID_CYCLE_BOOM"

    # Quantitative Recession Probability (0-99%) & Boom Strength Score (0-100%)
    rec_raw = 22.0
    rec_raw += max(0.0, -business_score) * 0.45
    rec_raw += max(0.0, -credit_score) * 0.35
    rec_raw -= max(0.0, business_score) * 0.22
    rec_raw -= max(0.0, credit_score) * 0.14
    if sahm_val is not None and sahm_val >= 0.50:
        rec_raw += 35.0
    elif sahm_val is not None and sahm_val >= 0.30:
        rec_raw += 14.0
    if cfnai_ma3 is not None and cfnai_ma3 <= -0.70:
        rec_raw += 30.0
    if gdp_now is not None and gdp_now < 0.0:
        rec_raw += 18.0
    if not business_expanding and not credit_expanding:
        rec_raw += 16.0  # Dual-contraction amplification
    recession_prob = int(round(float(np.clip(rec_raw, 3.0, 96.0))))

    boom_raw = 50.0 + business_score * 0.42 + credit_score * 0.32
    if business_expanding and credit_expanding:
        boom_raw += 8.0
    if gdp_now is not None and gdp_now >= 2.5:
        boom_raw += 7.0
    if svc_pmi is not None and svc_pmi >= 52.0:
        boom_raw += 4.0
    if hard_recession:
        boom_raw = min(boom_raw, 18.0)
    boom_score = int(round(float(np.clip(boom_raw, 2.0, 98.0))))

    # Build 10-Year Aligned Monthly Historical Business vs Credit Cycle Trajectory
    m_cli = _monthly_series(frames.get("USALOLITONOSTSAM", pd.DataFrame()), "value")
    m_cfnai = _monthly_series(frames.get("CFNAIMA3", pd.DataFrame()), "value")
    m_pmi = _monthly_series(frames.get("COMPOSITE_PMI", pd.DataFrame()), "value")
    m_rrsfs = _monthly_series(frames.get("RRSFS", pd.DataFrame()), "yoy_pct")
    m_hy = _monthly_series(frames.get("BAMLH0A0HYM2", pd.DataFrame()), "value")
    m_sloos = _monthly_series(frames.get("DRTSCILM", pd.DataFrame()), "value")
    m_nfci = _monthly_series(frames.get("NFCI", pd.DataFrame()), "value")
    m_loans = _monthly_series(frames.get("BUSLOANS", pd.DataFrame()), "yoy_pct")

    biz_parts = []
    if not m_cli.empty:
        biz_parts.append(((m_cli - 100.0) * 50.0).clip(-100, 100).rename("cli"))
    if not m_cfnai.empty:
        biz_parts.append((m_cfnai * 80.0).clip(-100, 100).rename("cfnai"))
    if not m_pmi.empty:
        biz_parts.append(((m_pmi - 50.0) * 10.0).clip(-100, 100).rename("pmi"))
    if not m_rrsfs.empty:
        biz_parts.append((m_rrsfs * 16.0).clip(-100, 100).rename("rrsfs"))

    cred_parts = []
    if not m_hy.empty:
        cred_parts.append(((4.25 - m_hy) * 32.0).clip(-100, 100).rename("hy"))
    if not m_sloos.empty:
        cred_parts.append(((5.0 - m_sloos) * 2.1).clip(-100, 100).rename("sloos"))
    if not m_nfci.empty:
        cred_parts.append((-m_nfci * 115.0).clip(-100, 100).rename("nfci"))
    if not m_loans.empty:
        cred_parts.append(((m_loans - 1.5) * 10.0).clip(-100, 100).rename("loans"))

    history: list[dict[str, Any]] = []
    if biz_parts or cred_parts:
        all_parts = biz_parts + cred_parts
        comb = pd.concat(all_parts, axis=1).sort_index().ffill(limit=3)
        biz_cols = [p.name for p in biz_parts]
        cred_cols = [p.name for p in cred_parts]
        comb["biz_score"] = comb[biz_cols].mean(axis=1) if biz_cols else 0.0
        comb["cred_score"] = comb[cred_cols].mean(axis=1) if cred_cols else 0.0
        comb = comb.dropna(subset=["biz_score", "cred_score"]).tail(120)
        for period_idx, r in comb.iterrows():
            b_sc = round(float(r["biz_score"]), 1)
            c_sc = round(float(r["cred_score"]), 1)
            history.append(
                {
                    "date": period_idx.to_timestamp().strftime("%Y-%m"),
                    "business_score": b_sc,
                    "credit_score": c_sc,
                    "dual_recession": bool(b_sc < -10.0 and c_sc < -10.0),
                    "dual_boom": bool(b_sc > 10.0 and c_sc > 10.0),
                }
            )

    # Anchor latest history point to live headline scores so chart endpoint matches KPI strip exactly
    if history:
        history[-1]["business_score"] = business_score
        history[-1]["credit_score"] = credit_score
        history[-1]["dual_recession"] = bool(not business_expanding and not credit_expanding)
        history[-1]["dual_boom"] = bool(business_expanding and credit_expanding)

    matrix_2x2 = [
        {
            "id": "BOOM",
            "title": "BOOM / EXPANSION",
            "business_state": "EXPANDING",
            "credit_state": "EXPANDING",
            "is_active": matrix_quadrant == "BOOM",
            "tone": "green",
            "summary": "Output, jobs, and real retail spending grow alongside easy credit & tight spreads. Watch CPI (>3.3%) for Late-Cycle Overheating.",
            "examples": "2013–2019 · 2021 · 2024",
        },
        {
            "id": "LATE_CYCLE_WARNING",
            "title": "LATE-CYCLE / ENTERING RECESSION",
            "business_state": "EXPANDING",
            "credit_state": "CONTRACTING",
            "is_active": matrix_quadrant == "LATE_CYCLE_WARNING",
            "tone": "amber",
            "summary": "Banks tighten lending (SLOOS) and yields invert BEFORE GDP/jobs break. Credit typically leads recessions by 2–4 quarters (soft landings like 2022–23 occur when services & spending hold up).",
            "examples": "2006–2007 · 2019 · 2022–2023",
        },
        {
            "id": "EARLY_RECOVERY",
            "title": "EARLY RECOVERY (OUT OF RECESSION)",
            "business_state": "CONTRACTING",
            "credit_state": "EXPANDING",
            "is_active": matrix_quadrant == "EARLY_RECOVERY",
            "tone": "cyan",
            "summary": "Fed cuts + collapsing credit spreads turn the Credit Cycle up BEFORE employment/GDP recover — historically the #1 highest-returning entry point for Tech, Discretionary & Financials.",
            "examples": "Mid-2009 · H2 2020 · 2003",
        },
        {
            "id": "RECESSION",
            "title": "RECESSION / CREDIT BUST",
            "business_state": "CONTRACTING",
            "credit_state": "CONTRACTING",
            "is_active": matrix_quadrant == "RECESSION",
            "tone": "red",
            "summary": "Confirmed dual contraction: real output, spending & payrolls fall WHILE banks restrict credit and HY spreads widen. Defensives (Staples, Healthcare, Utilities) & Treasuries lead.",
            "examples": "1990–91 · 2001 · 2008–09 · 2020 Q2",
        },
    ]

    playbook_out = [
        {**item, "is_current": item["phase_id"] == current_phase}
        for item in SECTOR_PLAYBOOK_CATALOG
    ]
    active_phase_meta = next((p for p in playbook_out if p["is_current"]), playbook_out[3])

    # Flagship Nowcasting & Consumer Spending Spotlight Cards
    nowcasts = {
        "oecd_cli": by_id.get("USALOLITONOSTSAM"),
        "cfnai_ma3": by_id.get("CFNAIMA3"),
        "cfnai_monthly": by_id.get("CFNAI"),
        "gdp_now": by_id.get("GDPNOW"),
        "sahm_rule": by_id.get("SAHMREALTIME"),
        "retail_sales_real": by_id.get("RRSFS"),
        "retail_sales_nom": by_id.get("RSAFS"),
        "consumer_confidence": by_id.get("UMCSENT"),
        "oecd_consumer_conf": by_id.get("CSCICP03USM665S"),
        "ism_services": by_id.get("COMPOSITE_SERVICES_PMI"),
        "mfg_pmi": by_id.get("COMPOSITE_PMI"),
        "cpi": by_id.get("CPIAUCSL"),
        "core_cpi": by_id.get("CPILFESL"),
        "sloos": by_id.get("DRTSCILM"),
        "hy_oas": by_id.get("BAMLH0A0HYM2"),
        "nfci": by_id.get("NFCI"),
        "ci_loans": by_id.get("BUSLOANS"),
    }

    return {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "current_phase": current_phase,
            "phase_title": active_phase_meta["title"],
            "phase_subtitle": active_phase_meta["subtitle"],
            "business_cycle": {
                "score": business_score,
                "state": "EXPANDING" if business_expanding else "CONTRACTING",
                "momentum": lead_mom,
                "leading_score": leading_score,
                "coincident_score": coincident_score,
                "lagging_score": lagging_score,
            },
            "credit_cycle": {
                "score": credit_score,
                "state": "EXPANDING" if credit_expanding else "CONTRACTING",
                "momentum": credit_mom,
                "sloos_tightening_pct": sloos,
                "hy_oas_bps": round(hy_oas * 100.0, 1) if hy_oas is not None else None,
                "nfci": nfci,
                "ci_loans_yoy": by_id["BUSLOANS"]["yoy"] if "BUSLOANS" in by_id else None,
            },
            "recession_boom": {
                "matrix_quadrant": matrix_quadrant,
                "matrix_label": matrix_label,
                "recession_probability_pct": recession_prob,
                "boom_score_pct": boom_score,
                "hard_triggers": hard_triggers,
                "fact_check_note": (
                    "Fact-check: YES — simultaneous Business + Credit Cycle contraction is the hallmark of an NBER recession. "
                    "Key nuance: Credit tightening (SLOOS / HY OAS / Yield Curve) usually LEADS economic downturns by 2–4 quarters "
                    "(Late-Cycle Warning), and can occasionally tighten without recession if Services & Real Retail Spending stay resilient (e.g., 2022–23). "
                    "Conversely, Credit easing while output lags marks the Early Recovery trough where Tech, Discretionary & Financials surge."
                ),
            },
            "key_readings": {
                "oecd_cli": oecd_cli,
                "cfnai_ma3": cfnai_ma3,
                "gdp_now": gdp_now,
                "sahm_rule": sahm_val,
                "cpi_yoy": cpi_yoy,
                "svc_pmi": svc_pmi,
                "mfg_pmi": mfg_pmi,
                "real_retail_yoy": rrsfs_yoy,
            },
        },
        "nowcasts": nowcasts,
        "buckets": buckets,
        "matrix_2x2": matrix_2x2,
        "sector_playbook": playbook_out,
        "history": history,
    }
