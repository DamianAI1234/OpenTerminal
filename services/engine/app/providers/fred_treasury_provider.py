"""FRED, ALFRED & US Treasury Macro, Fed Liquidity, Yield Curve, 8-Tier Credit OAS & Regime Provider."""

from __future__ import annotations

import io
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
import requests

from app.config import get_settings
from app.db.warehouse import WarehouseManager
from app.providers.base import MacroCreditProvider


@dataclass(frozen=True)
class SeriesMeta:
    series_id: str
    name: str
    category: str
    units: str
    frequency: str          # "D", "W", "M", "Q"
    pub_lag_days: int       # Conservative lag after period end when ALFRED key not set
    is_rate_or_diff: bool   # True -> use additive change instead of ratio % change


FRED_CATALOG: dict[str, SeriesMeta] = {
    # Fed Policy & Liquidity
    "DFEDTARU": SeriesMeta("DFEDTARU", "Fed Funds Target Upper", "FED", "%", "D", 0, True),
    "DFEDTARL": SeriesMeta("DFEDTARL", "Fed Funds Target Lower", "FED", "%", "D", 0, True),
    "DFF": SeriesMeta("DFF", "Effective Fed Funds Rate", "FED", "%", "D", 1, True),
    "SOFR": SeriesMeta("SOFR", "Secured Overnight Financing Rate", "FED", "%", "D", 1, True),
    "WALCL": SeriesMeta("WALCL", "Fed Balance Sheet Total Assets", "FED", "$M", "W", 2, False),
    "WTREGEN": SeriesMeta("WTREGEN", "US Treasury General Account (TGA)", "FED", "$B", "W", 2, False),
    "RRPONTSYD": SeriesMeta("RRPONTSYD", "Overnight Reverse Repo (ON RRP)", "FED", "$B", "D", 0, True),
    # Inflation & Price Gauges
    "CPIAUCSL": SeriesMeta("CPIAUCSL", "Headline CPI (All Urban)", "INFLATION", "Index", "M", 43, False),
    "CPILFESL": SeriesMeta("CPILFESL", "Core CPI (Ex Food & Energy)", "INFLATION", "Index", "M", 43, False),
    "PPIFIS": SeriesMeta("PPIFIS", "Headline PPI (Final Demand)", "INFLATION", "Index", "M", 45, False),
    "PCEPI": SeriesMeta("PCEPI", "PCE Price Index", "INFLATION", "Index", "M", 58, False),
    "PCEPILFE": SeriesMeta("PCEPILFE", "Core PCE (Fed Preferred Target)", "INFLATION", "Index", "M", 58, False),
    "T10YIE": SeriesMeta("T10YIE", "10Y Breakeven Inflation Rate", "INFLATION", "%", "D", 0, True),
    "T5YIFR": SeriesMeta("T5YIFR", "5Y, 5Y Forward Inflation Rate", "INFLATION", "%", "D", 0, True),
    # Labor, Growth, Consumer Spending & Business Surveys (Manufacturing + Services)
    "PAYEMS": SeriesMeta("PAYEMS", "Total Nonfarm Payrolls", "LABOR", "Thousands", "M", 37, False),
    "UNRATE": SeriesMeta("UNRATE", "US Unemployment Rate (U-3)", "LABOR", "%", "M", 37, True),
    "ICSA": SeriesMeta("ICSA", "Initial Jobless Claims", "LABOR", "Claims", "W", 5, False),
    "UEMPMEAN": SeriesMeta("UEMPMEAN", "Avg Duration of Unemployment (Lagging)", "LABOR", "Weeks", "M", 37, True),
    "AWHMAN": SeriesMeta("AWHMAN", "Avg Weekly Hours: Manufacturing (Leading)", "LABOR", "Hours", "M", 37, True),
    "SAHMREALTIME": SeriesMeta("SAHMREALTIME", "Sahm Rule Recession Indicator (≥0.50 = Trigger)", "CYCLES", "pp", "M", 37, True),
    "GDPC1": SeriesMeta("GDPC1", "Real Gross Domestic Product", "GROWTH_PMI", "$B Chained", "Q", 120, False),
    "GDPNOW": SeriesMeta("GDPNOW", "Atlanta Fed GDPNow Real-Time Estimate", "CYCLES", "% SAAR", "Q", 1, True),
    "USALOLITONOSTSAM": SeriesMeta("USALOLITONOSTSAM", "OECD Composite Leading Indicator (US CLI, 100=Trend)", "CYCLES", "Index", "M", 40, True),
    "CFNAI": SeriesMeta("CFNAI", "Chicago Fed National Activity Index (CFNAI)", "CYCLES", "Index", "M", 50, True),
    "CFNAIMA3": SeriesMeta("CFNAIMA3", "Chicago Fed CFNAI 3-Month Avg (Recession < -0.70)", "CYCLES", "Index", "M", 50, True),
    "RSAFS": SeriesMeta("RSAFS", "Advance Retail & Food Services Sales (Nominal)", "CONSUMER", "$M", "M", 46, False),
    "RRSFS": SeriesMeta("RRSFS", "Real Retail & Food Services Sales (Inflation-Adj)", "CONSUMER", "$M Real", "M", 46, False),
    "UMCSENT": SeriesMeta("UMCSENT", "Univ. of Michigan Consumer Sentiment", "CONSUMER", "Index", "M", 15, True),
    "CSCICP03USM665S": SeriesMeta("CSCICP03USM665S", "OECD US Consumer Confidence (100=Trend)", "CONSUMER", "Index", "M", 35, True),
    "PCES": SeriesMeta("PCES", "Personal Consumption Expenditures: Services", "CONSUMER", "$B", "M", 58, False),
    "INDPRO": SeriesMeta("INDPRO", "Industrial Production Index", "GROWTH_PMI", "Index", "M", 47, False),
    "PERMIT": SeriesMeta("PERMIT", "US Building Permits (Housing Leading)", "CYCLES", "k Units", "M", 48, False),
    "NEWORDER": SeriesMeta("NEWORDER", "Core Capital Goods New Orders ex-Aircraft", "GROWTH_PMI", "$M", "M", 55, False),
    "ISRATIO": SeriesMeta("ISRATIO", "Total Business Inventories-to-Sales Ratio (Lagging)", "CYCLES", "Ratio", "M", 75, True),
    "MPRIME": SeriesMeta("MPRIME", "Bank Prime Loan Rate (Lagging Cost of Credit)", "CREDIT", "%", "M", 2, True),
    "GACDFSA066MSFRBNY": SeriesMeta("GACDFSA066MSFRBNY", "NY Empire State Mfg Survey", "GROWTH_PMI", "Diffusion", "M", 16, True),
    "GACDFSA066MSFRBPHI": SeriesMeta("GACDFSA066MSFRBPHI", "Philly Fed Mfg Business Outlook", "GROWTH_PMI", "Diffusion", "M", 19, True),
    "BACTSAMFRBDAL": SeriesMeta("BACTSAMFRBDAL", "Dallas Fed Mfg General Activity", "GROWTH_PMI", "Diffusion", "M", 28, True),
    "TSSOSBACTSAMFRBDAL": SeriesMeta("TSSOSBACTSAMFRBDAL", "Dallas Fed Texas Services General Activity", "GROWTH_PMI", "Diffusion", "M", 29, True),
    "TSSOSREVSAMFRBDAL": SeriesMeta("TSSOSREVSAMFRBDAL", "Dallas Fed Texas Services Revenue", "GROWTH_PMI", "Diffusion", "M", 29, True),
    "GABNDIF066MSFRBPHI": SeriesMeta("GABNDIF066MSFRBPHI", "Philly Fed Nonmanufacturing General Activity", "GROWTH_PMI", "Diffusion", "M", 22, True),
    # Credit Cycle: Bank Lending Standards, Loan Growth & Financial Conditions
    "DRTSCILM": SeriesMeta("DRTSCILM", "Fed SLOOS: Net % Banks Tightening C&I Loans", "CREDIT", "% Net", "Q", 35, True),
    "BUSLOANS": SeriesMeta("BUSLOANS", "Commercial & Industrial Loans (All Banks)", "CREDIT", "$B", "M", 14, False),
    "NFCI": SeriesMeta("NFCI", "Chicago Fed National Financial Conditions (0=Avg)", "CREDIT", "Index", "W", 5, True),
    # US Treasury Yield Curve & Real Rates
    "DGS1MO": SeriesMeta("DGS1MO", "US 1-Month Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS3MO": SeriesMeta("DGS3MO", "US 3-Month Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS6MO": SeriesMeta("DGS6MO", "US 6-Month Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS1": SeriesMeta("DGS1", "US 1-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS2": SeriesMeta("DGS2", "US 2-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS5": SeriesMeta("DGS5", "US 5-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS7": SeriesMeta("DGS7", "US 7-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS10": SeriesMeta("DGS10", "US 10-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS20": SeriesMeta("DGS20", "US 20-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "DGS30": SeriesMeta("DGS30", "US 30-Year Treasury Yield", "RATES", "%", "D", 0, True),
    "T10Y2Y": SeriesMeta("T10Y2Y", "Treasury 2s10s Yield Spread", "RATES", "%", "D", 0, True),
    "T10Y3M": SeriesMeta("T10Y3M", "Treasury 3m10y Yield Spread", "RATES", "%", "D", 0, True),
    "DFII10": SeriesMeta("DFII10", "10Y TIPS Real Yield", "RATES", "%", "D", 0, True),
    # 8-Tier Corporate Credit Spreads (Option-Adjusted Spreads)
    "BAMLC0A1CAAA": SeriesMeta("BAMLC0A1CAAA", "ICE BofA AAA US Corporate OAS", "CREDIT", "%", "D", 0, True),
    "BAMLC0A0CM": SeriesMeta("BAMLC0A0CM", "ICE BofA US Investment Grade OAS", "CREDIT", "%", "D", 0, True),
    "BAMLC0A4CBBB": SeriesMeta("BAMLC0A4CBBB", "ICE BofA BBB US Corporate OAS (Fallen-Angel Cliff)", "CREDIT", "%", "D", 0, True),
    "BAMLH0A1HYBB": SeriesMeta("BAMLH0A1HYBB", "ICE BofA BB US High Yield OAS", "CREDIT", "%", "D", 0, True),
    "BAMLH0A0HYM2": SeriesMeta("BAMLH0A0HYM2", "ICE BofA US High Yield Master II OAS", "CREDIT", "%", "D", 0, True),
    "BAMLH0A2HYB": SeriesMeta("BAMLH0A2HYB", "ICE BofA Single-B US High Yield OAS", "CREDIT", "%", "D", 0, True),
    "BAMLH0A3HYC": SeriesMeta("BAMLH0A3HYC", "ICE BofA CCC & Lower Distressed OAS", "CREDIT", "%", "D", 0, True),
    "BAMLEMCBPIOAS": SeriesMeta("BAMLEMCBPIOAS", "ICE BofA Emerging Markets Corporate OAS", "CREDIT", "%", "D", 0, True),
}

SYNTHETIC_SERIES: dict[str, SeriesMeta] = {
    "NET_FED_LIQ": SeriesMeta("NET_FED_LIQ", "Net Fed Liquidity (Assets - TGA - RRP)", "FED", "$B", "W", 2, False),
    "NFP_CHANGE": SeriesMeta("NFP_CHANGE", "Nonfarm Payrolls Monthly Change", "LABOR", "k Jobs", "M", 37, True),
    "COMPOSITE_PMI": SeriesMeta("COMPOSITE_PMI", "Manufacturing PMI Proxy (50 = Neutral, Regional Fed Composite)", "GROWTH_PMI", "PMI Scale", "M", 22, True),
    "COMPOSITE_SERVICES_PMI": SeriesMeta("COMPOSITE_SERVICES_PMI", "ISM Services PMI Proxy (50 = Neutral, Regional Fed Services Composite)", "GROWTH_PMI", "PMI Scale", "M", 26, True),
    "HY_MINUS_IG": SeriesMeta("HY_MINUS_IG", "High Yield minus Investment Grade Spread", "CREDIT", "%", "D", 0, True),
    "CCC_MINUS_BB": SeriesMeta("CCC_MINUS_BB", "CCC Distressed minus BB Quality Compression Spread", "CREDIT", "%", "D", 0, True),
}

CREDIT_TIER_ORDER: list[tuple[str, str, str]] = [
    ("BAMLC0A1CAAA", "AAA Corporate", "IG Prime"),
    ("BAMLC0A0CM", "US Investment Grade", "IG Master"),
    ("BAMLC0A4CBBB", "BBB Corporate", "IG Floor"),
    ("BAMLH0A1HYBB", "BB High Yield", "Crossover"),
    ("BAMLH0A0HYM2", "US High Yield Master", "HY Benchmark"),
    ("BAMLH0A2HYB", "Single-B High Yield", "Leveraged"),
    ("BAMLH0A3HYC", "CCC & Lower", "Distressed"),
    ("BAMLEMCBPIOAS", "EM Corporate Plus", "Emerging Mkts"),
]

YIELD_CURVE_TENORS: list[tuple[str, str, float]] = [
    ("1M", "DGS1MO", 1 / 12),
    ("3M", "DGS3MO", 0.25),
    ("6M", "DGS6MO", 0.5),
    ("1Y", "DGS1", 1.0),
    ("2Y", "DGS2", 2.0),
    ("5Y", "DGS5", 5.0),
    ("7Y", "DGS7", 7.0),
    ("10Y", "DGS10", 10.0),
    ("20Y", "DGS20", 20.0),
    ("30Y", "DGS30", 30.0),
]

UPCOMING_FOMC_DATES: list[tuple[str, str]] = [
    ("2026-12-16", "December FOMC Rate Decision & SEP Dot Plot"),
    ("2027-01-27", "January FOMC Rate Decision"),
    ("2027-03-17", "March FOMC Rate Decision & SEP Dot Plot"),
    ("2027-05-05", "May FOMC Rate Decision"),
    ("2027-06-16", "June FOMC Rate Decision & SEP Dot Plot"),
]


class FredTreasuryProvider(MacroCreditProvider):
    provider_name = "fred_treasury"

    def __init__(self, warehouse: WarehouseManager) -> None:
        self.warehouse = warehouse
        self.http = requests.Session()
        self.http.headers.update({"User-Agent": "OpenTerminal/2.0"})

    def _periods_per_year(self, freq: str) -> tuple[int, int, int]:
        if freq == "D":
            return 252, 63, 504
        if freq == "W":
            return 52, 13, 104
        if freq == "Q":
            return 4, 1, 12
        return 12, 3, 24

    def _compute_transforms(self, df: pd.DataFrame, meta: SeriesMeta) -> pd.DataFrame:
        work = df.sort_values("period_date").reset_index(drop=True).copy()
        yoy_lag, qtr_lag, z_win = self._periods_per_year(meta.frequency)
        val = work["value"].astype(float)

        if meta.is_rate_or_diff:
            work["yoy_pct"] = val - val.shift(yoy_lag)
            work["mom_pct"] = val - val.shift(1)
            work["ann_3m_pct"] = (val - val.shift(qtr_lag)) * (4.0 if meta.frequency != "Q" else 1.0)
        else:
            prev_yoy = val.shift(yoy_lag).replace(0, np.nan)
            prev_1 = val.shift(1).replace(0, np.nan)
            prev_3 = val.shift(qtr_lag).replace(0, np.nan)
            work["yoy_pct"] = (val / prev_yoy - 1.0) * 100.0
            work["mom_pct"] = (val / prev_1 - 1.0) * 100.0
            ann_power = 4.0 if meta.frequency == "M" else (52.0 / 13.0 if meta.frequency == "W" else 1.0)
            ratio_3 = (val / prev_3).where((val / prev_3) > 0)
            work["ann_3m_pct"] = (np.power(ratio_3, ann_power) - 1.0) * 100.0

        min_p = max(4, z_win // 3)
        roll_mean = val.rolling(z_win, min_periods=min_p).mean()
        roll_std = val.rolling(z_win, min_periods=min_p).std().replace(0, np.nan)
        work["zscore_2y"] = ((val - roll_mean) / roll_std).clip(-5.0, 5.0)
        for col in ("yoy_pct", "mom_pct", "ann_3m_pct", "zscore_2y"):
            work[col] = work[col].replace([np.inf, -np.inf], np.nan)
        return work

    def _estimate_release_ts(self, period_dates: pd.Series, meta: SeriesMeta) -> pd.Series:
        dt = pd.to_datetime(period_dates)
        if meta.frequency == "D":
            return dt + pd.Timedelta(days=meta.pub_lag_days, hours=21)
        return dt + pd.Timedelta(days=meta.pub_lag_days, hours=13, minutes=30)

    def _fetch_fred_raw(self, series_id: str, start_date: str = "2014-01-01") -> pd.DataFrame:
        settings = get_settings()
        headers = {"User-Agent": "OpenTerminal/2.0 (Macro Quant Workbench)"}
        if settings.fred_api_key:
            try:
                resp = requests.get(
                    "https://api.stlouisfed.org/fred/series/observations",
                    params={
                        "series_id": series_id,
                        "api_key": settings.fred_api_key,
                        "file_type": "json",
                        "observation_start": start_date,
                    },
                    headers=headers,
                    timeout=8,
                )
                resp.raise_for_status()
                obs = resp.json().get("observations", [])
                rows = [
                    {"period_date": o["date"], "value": float(o["value"])}
                    for o in obs
                    if o.get("value") not in (None, ".", "")
                ]
                if rows:
                    return pd.DataFrame(rows)
            except Exception:
                pass

        url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}&cosd={start_date}"
        resp = requests.get(url, headers=headers, timeout=7)
        resp.raise_for_status()
        raw = pd.read_csv(io.StringIO(resp.text))
        date_col = raw.columns[0]
        val_col = raw.columns[1]
        raw = raw.rename(columns={date_col: "period_date", val_col: "value"})
        raw["value"] = pd.to_numeric(raw["value"], errors="coerce")
        return raw.dropna(subset=["period_date", "value"]).reset_index(drop=True)

    def sync_series(self, series_id: str, force: bool = False) -> pd.DataFrame:
        if series_id in SYNTHETIC_SERIES:
            return self._build_synthetic_series(series_id, force=force)

        meta = FRED_CATALOG.get(
            series_id,
            SeriesMeta(series_id, series_id, "CUSTOM", "Units", "M", 35, False),
        )
        self.warehouse.upsert_macro_series_meta(
            meta.series_id,
            meta.name,
            meta.category,
            meta.units,
            meta.frequency,
            meta.pub_lag_days,
        )

        watermark_key = f"fred:{series_id}"
        ttl_sec = 3600 if meta.frequency == "D" else 14400
        if not force:
            with self.warehouse.connection() as con:
                cached = con.execute(
                    """
                    SELECT period_date, effective_release_ts, value, yoy_pct, mom_pct, ann_3m_pct, zscore_2y
                    FROM macro_observations
                    WHERE series_id = ?
                    ORDER BY period_date ASC
                    """,
                    [series_id],
                ).df()
            if not cached.empty:
                if self.warehouse.is_synced_within(watermark_key, ttl_sec):
                    return cached
                latest_dt = pd.to_datetime(cached["period_date"].max()).date()
                stale_days = 4 if meta.frequency == "D" else (10 if meta.frequency == "W" else 45)
                if (date.today() - latest_dt).days <= stale_days:
                    self.warehouse.mark_synced(watermark_key)
                    return cached

        try:
            raw = self._fetch_fred_raw(series_id)
            raw["effective_release_ts"] = self._estimate_release_ts(raw["period_date"], meta)
            enriched = self._compute_transforms(raw, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            self.warehouse.mark_synced(watermark_key)
            if series_id == "DFEDTARU":
                self._extract_fomc_decisions_from_target(enriched)
            return enriched
        except Exception:
            self.warehouse.mark_synced(watermark_key)
            with self.warehouse.connection() as con:
                return con.execute(
                    "SELECT period_date, effective_release_ts, value, yoy_pct, mom_pct, ann_3m_pct, zscore_2y FROM macro_observations WHERE series_id = ? ORDER BY period_date ASC",
                    [series_id],
                ).df()

    def sync_many(self, series_ids: list[str], force: bool = False) -> None:
        """Fetch raw FRED series concurrently so multi-series dashboards load in ~1s instead of ~20s."""
        raw_needed: list[str] = []
        for sid in series_ids:
            if sid == "NET_FED_LIQ":
                raw_needed.extend(["WALCL", "WTREGEN", "RRPONTSYD"])
            elif sid == "NFP_CHANGE":
                raw_needed.append("PAYEMS")
            elif sid == "COMPOSITE_PMI":
                raw_needed.extend(["GACDFSA066MSFRBNY", "GACDFSA066MSFRBPHI", "BACTSAMFRBDAL"])
            elif sid == "COMPOSITE_SERVICES_PMI":
                raw_needed.extend(["TSSOSBACTSAMFRBDAL", "TSSOSREVSAMFRBDAL", "GABNDIF066MSFRBPHI", "PCES"])
            elif sid == "HY_MINUS_IG":
                raw_needed.extend(["BAMLH0A0HYM2", "BAMLC0A0CM"])
            elif sid == "CCC_MINUS_BB":
                raw_needed.extend(["BAMLH0A3HYC", "BAMLH0A1HYBB"])
            else:
                raw_needed.append(sid)

        uniq_raw = list(dict.fromkeys(raw_needed))
        if not uniq_raw:
            return
        with ThreadPoolExecutor(max_workers=min(10, len(uniq_raw))) as pool:
            list(pool.map(lambda s: self.sync_series(s, force=force), uniq_raw))

    def _build_synthetic_series(self, series_id: str, force: bool = False) -> pd.DataFrame:
        meta = SYNTHETIC_SERIES[series_id]
        self.warehouse.upsert_macro_series_meta(
            meta.series_id, meta.name, meta.category, meta.units, meta.frequency, meta.pub_lag_days
        )

        if series_id in ("HY_MINUS_IG", "CCC_MINUS_BB"):
            left_id, right_id = (
                ("BAMLH0A0HYM2", "BAMLC0A0CM") if series_id == "HY_MINUS_IG" else ("BAMLH0A3HYC", "BAMLH0A1HYBB")
            )
            a = self.sync_series(left_id, force=force)
            b = self.sync_series(right_id, force=force)
            if a.empty or b.empty:
                return pd.DataFrame()
            da = pd.DataFrame({"dt": pd.to_datetime(a["period_date"]), "va": a["value"]}).sort_values("dt")
            db = pd.DataFrame({"dt": pd.to_datetime(b["period_date"]), "vb": b["value"]}).sort_values("dt")
            m = pd.merge_asof(da, db, on="dt", direction="backward").dropna()
            out = pd.DataFrame(
                {
                    "period_date": m["dt"].dt.date,
                    "effective_release_ts": self._estimate_release_ts(m["dt"], meta),
                    "value": m["va"] - m["vb"],
                }
            )
            enriched = self._compute_transforms(out, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            return enriched

        if series_id == "NFP_CHANGE":
            payems = self.sync_series("PAYEMS", force=force)
            if payems.empty:
                return payems
            work = payems[["period_date", "effective_release_ts", "value"]].copy()
            work["value"] = work["value"].diff()
            work = work.dropna(subset=["value"]).reset_index(drop=True)
            enriched = self._compute_transforms(work, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            return enriched

        if series_id == "NET_FED_LIQ":
            walcl = self.sync_series("WALCL", force=force)
            tga = self.sync_series("WTREGEN", force=force)
            rrp = self.sync_series("RRPONTSYD", force=force)
            if walcl.empty:
                return walcl
            w = pd.DataFrame({"dt": pd.to_datetime(walcl["period_date"]), "assets_b": walcl["value"]}).sort_values("dt")
            if w["assets_b"].median() > 50_000:
                w["assets_b"] = w["assets_b"] / 1000.0

            if not tga.empty:
                t = pd.DataFrame({"dt": pd.to_datetime(tga["period_date"]), "tga_b": tga["value"]}).sort_values("dt")
                if t["tga_b"].median() > 50_000:
                    t["tga_b"] = t["tga_b"] / 1000.0
                w = pd.merge_asof(w, t, on="dt", direction="backward")
            else:
                w["tga_b"] = 0.0

            if not rrp.empty:
                r = pd.DataFrame({"dt": pd.to_datetime(rrp["period_date"]), "rrp_b": rrp["value"]}).sort_values("dt")
                if r["rrp_b"].median() > 50_000:
                    r["rrp_b"] = r["rrp_b"] / 1000.0
                w = pd.merge_asof(w, r, on="dt", direction="backward")
            else:
                w["rrp_b"] = 0.0

            out = pd.DataFrame(
                {
                    "period_date": w["dt"].dt.date,
                    "effective_release_ts": self._estimate_release_ts(w["dt"], meta),
                    "value": w["assets_b"] - w["tga_b"].fillna(0.0) - w["rrp_b"].fillna(0.0),
                }
            )
            enriched = self._compute_transforms(out, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            return enriched

        if series_id == "COMPOSITE_PMI":
            regional_ids = ["GACDFSA066MSFRBNY", "GACDFSA066MSFRBPHI", "BACTSAMFRBDAL"]
            frames: list[pd.Series] = []
            for rid in regional_ids:
                df = self.sync_series(rid, force=force)
                if not df.empty:
                    s = df.set_index(pd.to_datetime(df["period_date"]).dt.to_period("M"))["value"]
                    z = (s - s.rolling(36, min_periods=12).mean()) / s.rolling(36, min_periods=12).std().replace(0, np.nan)
                    frames.append(z.rename(rid))
            if not frames:
                return pd.DataFrame()
            merged = pd.concat(frames, axis=1).dropna(how="all")
            pmi_val = (50.0 + merged.mean(axis=1) * 5.5).clip(32.0, 68.0).dropna()
            p_dates = pmi_val.index.to_timestamp()
            out = pd.DataFrame(
                {
                    "period_date": p_dates.date,
                    "effective_release_ts": self._estimate_release_ts(pd.Series(p_dates), meta).values,
                    "value": pmi_val.values,
                }
            )
            enriched = self._compute_transforms(out, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            return enriched

        if series_id == "COMPOSITE_SERVICES_PMI":
            # Blend Dallas Fed Services Activity & Revenue + Philly Fed Nonmanufacturing Diffusion on ISM Services PMI scale (50 = neutral, mean ~53.5)
            svc_ids = ["TSSOSBACTSAMFRBDAL", "TSSOSREVSAMFRBDAL", "GABNDIF066MSFRBPHI"]
            frames: list[pd.Series] = []
            for rid in svc_ids:
                df = self.sync_series(rid, force=force)
                if not df.empty:
                    s = (
                        df.set_index(pd.to_datetime(df["period_date"]).dt.to_period("M"))["value"]
                        .groupby(level=0)
                        .last()
                        .sort_index()
                    )
                    z = (s - s.rolling(36, min_periods=12).mean()) / s.rolling(36, min_periods=12).std().replace(0, np.nan)
                    frames.append(z.rename(rid))
            if not frames:
                # Fallback to Services PCE YoY deviation if regional Fed services feeds are temporarily unavailable
                pces = self.sync_series("PCES", force=force)
                if not pces.empty and "yoy_pct" in pces.columns:
                    s = pces.set_index(pd.to_datetime(pces["period_date"]).dt.to_period("M"))["yoy_pct"].dropna()
                    if not s.empty:
                        frames.append(((s - 4.5) / 2.0).rename("PCES"))
            if not frames:
                return pd.DataFrame()
            merged = pd.concat(frames, axis=1).dropna(how="all")
            # Services historically average ~53.5 on ISM Services scale (rarely below 50 outside recessions)
            svc_pmi = (53.2 + merged.mean(axis=1) * 4.2).clip(34.0, 68.0).dropna()
            p_dates = svc_pmi.index.to_timestamp()
            out = pd.DataFrame(
                {
                    "period_date": p_dates.date,
                    "effective_release_ts": self._estimate_release_ts(pd.Series(p_dates), meta).values,
                    "value": svc_pmi.values,
                }
            )
            enriched = self._compute_transforms(out, meta)
            self.warehouse.upsert_macro_observations(series_id, enriched)
            return enriched

        return pd.DataFrame()

    def _extract_fomc_decisions_from_target(self, target_upper_df: pd.DataFrame) -> None:
        if target_upper_df.empty:
            return
        work = target_upper_df.sort_values("period_date").copy()
        work["delta_bps"] = (work["value"].diff() * 100.0).round(0)
        changes = work[work["delta_bps"].abs() >= 10].copy()
        if changes.empty:
            return
        rows = []
        for _, r in changes.iterrows():
            bps = float(r["delta_bps"])
            upper = float(r["value"])
            lower = max(0.0, upper - 0.25)
            action = "HIKE" if bps > 0 else "CUT"
            sign = "+" if bps > 0 else ""
            dt = pd.to_datetime(r["period_date"])
            rows.append(
                {
                    "event_date": dt.date(),
                    "effective_ts": dt + pd.Timedelta(hours=18),
                    "decision_bps": bps,
                    "target_upper": upper,
                    "target_lower": lower,
                    "action_type": action,
                    "label": f"FOMC {sign}{int(bps)}bp",
                    "summary": f"FOMC {action.title()} {sign}{int(bps)} bps to {lower:.2f}%-{upper:.2f}%",
                }
            )
        self.warehouse.upsert_fomc_events(pd.DataFrame(rows))

    def get_macro_regime_context(self) -> dict[str, Any]:
        """Classifies current macro regime into Goldilocks / Reflation / Stagflation / Deflation Bust."""
        pmi = self.sync_series("COMPOSITE_PMI")
        cpi = self.sync_series("CPIAUCSL")
        pce = self.sync_series("PCEPILFE")
        hy = self.sync_series("BAMLH0A0HYM2")
        c210 = self.sync_series("T10Y2Y")

        growth_val = float(pmi["value"].iloc[-1]) if not pmi.empty else 50.0
        growth_prev = float(pmi["value"].iloc[-4]) if len(pmi) >= 4 else growth_val
        growth_rising = growth_val >= 50.0 and growth_val >= growth_prev - 0.4

        infl_val = float(cpi["yoy_pct"].dropna().iloc[-1]) if (not cpi.empty and not cpi["yoy_pct"].dropna().empty) else 2.5
        infl_prev = float(cpi["yoy_pct"].dropna().iloc[-4]) if (not cpi.empty and len(cpi["yoy_pct"].dropna()) >= 4) else infl_val
        infl_rising = infl_val > infl_prev + 0.1 or infl_val > 3.2

        if growth_rising and not infl_rising:
            quadrant = "GOLDILOCKS"
            favored = ["Tech / Growth Equities", "Investment Grade Credit", "Quality Cyclicals"]
            risk = "Low inflation + expanding activity favors duration-tolerant risk assets."
        elif growth_rising and infl_rising:
            quadrant = "REFLATION"
            favored = ["Commodities & Energy", "Value / Financials", "TIPS & Short Duration"]
            risk = "Rising inflation pressures yields higher; watch Fed hawkishness."
        elif not growth_rising and infl_rising:
            quadrant = "STAGFLATION"
            favored = ["Gold & Commodities", "Cash / T-Bills", "Defensive Healthcare / Utilities"]
            risk = "Slowing growth with sticky inflation compresses equity multiples and widens credit spreads."
        else:
            quadrant = "DEFLATION_SLOWDOWN"
            favored = ["Long US Treasuries (TLT)", "High-Grade Quality", "USD & Vol Hedges"]
            risk = "Disinflationary growth slowdown; bond yields typically drop as markets price Fed rate cuts."

        hy_bps = round(float(hy["value"].iloc[-1]) * 100.0, 0) if not hy.empty else 320.0
        curve_bps = round(float(c210["value"].iloc[-1]) * 100.0, 0) if not c210.empty else 20.0
        core_pce = round(float(pce["yoy_pct"].dropna().iloc[-1]), 2) if (not pce.empty and not pce["yoy_pct"].dropna().empty) else 2.6

        return {
            "quadrant": quadrant,
            "growth_pmi": round(growth_val, 1),
            "growth_trend": "EXPANDING" if growth_rising else "SLOWING",
            "inflation_cpi_yoy": round(infl_val, 2),
            "core_pce_yoy": core_pce,
            "inflation_trend": "ACCELERATING" if infl_rising else "COOLING",
            "hy_oas_bps": hy_bps,
            "curve_2s10s_bps": curve_bps,
            "favored_assets": favored,
            "desk_note": risk,
        }

    def get_macro_dashboard_snapshot(self) -> dict[str, Any]:
        key_ids = [
            "USALOLITONOSTSAM", "CFNAIMA3", "CFNAI", "GDPNOW", "SAHMREALTIME", "PERMIT", "ISRATIO",
            "CPIAUCSL", "CPILFESL", "PPIFIS", "PCEPILFE", "T10YIE", "T5YIFR",
            "RSAFS", "RRSFS", "UMCSENT", "CSCICP03USM665S", "PCES",
            "COMPOSITE_SERVICES_PMI", "COMPOSITE_PMI", "GDPC1", "INDPRO", "NEWORDER",
            "NFP_CHANGE", "UNRATE", "ICSA", "UEMPMEAN", "AWHMAN",
            "DFEDTARU", "DFF", "SOFR", "NET_FED_LIQ",
            "DGS2", "DGS10", "T10Y2Y", "T10Y3M", "DFII10",
            "DRTSCILM", "BUSLOANS", "NFCI", "MPRIME",
            "BAMLH0A0HYM2", "BAMLC0A0CM", "BAMLH0A3HYC", "CCC_MINUS_BB",
        ]
        self.sync_many(key_ids, force=False)
        items: list[dict[str, Any]] = []
        for sid in key_ids:
            meta = FRED_CATALOG.get(sid) or SYNTHETIC_SERIES.get(sid)
            df = self.sync_series(sid, force=False)
            if df.empty or meta is None:
                continue
            last = df.iloc[-1]
            prev = df.iloc[-2] if len(df) > 1 else last
            def _clean(val: Any, digits: int, fallback: float | None = None) -> float | None:
                if pd.notna(val):
                    fv = float(val)
                    if np.isfinite(fv):
                        return round(fv, digits)
                return fallback

            spark = [
                {"date": str(r["period_date"])[:10], "value": round(float(r["value"]), 3)}
                for _, r in df.tail(24).iterrows()
                if pd.notna(r["value"]) and np.isfinite(float(r["value"]))
            ]
            items.append(
                {
                    "series_id": sid,
                    "name": meta.name,
                    "category": meta.category,
                    "units": meta.units,
                    "frequency": meta.frequency,
                    "period_date": str(last["period_date"])[:10],
                    "release_date": str(last["effective_release_ts"])[:10],
                    "latest": _clean(last["value"], 3, 0.0),
                    "prior": _clean(prev["value"], 3, 0.0),
                    "yoy": _clean(last["yoy_pct"], 2),
                    "mom": _clean(last["mom_pct"], 2),
                    "ann_3m": _clean(last["ann_3m_pct"], 2),
                    "zscore_2y": _clean(last["zscore_2y"], 2, 0.0),
                    "sparkline": spark,
                }
            )
        return {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "regime": self.get_macro_regime_context(),
            "indicators": items,
        }

    def get_yield_curve_comparison(self) -> dict[str, Any]:
        batch_ids = (
            [sid for _, sid, _ in YIELD_CURVE_TENORS]
            + [sid for sid, _, _ in CREDIT_TIER_ORDER]
            + ["T10Y2Y", "T10Y3M", "DFII10", "T10YIE", "CCC_MINUS_BB", "HY_MINUS_IG"]
        )
        self.sync_many(batch_ids, force=False)
        tenor_frames: dict[str, pd.Series] = {}
        for label, sid, _ in YIELD_CURVE_TENORS:
            df = self.sync_series(sid, force=False)
            if not df.empty:
                s = df.set_index(pd.to_datetime(df["period_date"]))["value"].sort_index()
                tenor_frames[label] = s

        if not tenor_frames:
            return {
                "dates": {"current": "", "ago_1w": "", "ago_1m": "", "ago_1y": ""},
                "curve": [],
                "credit_ladder": [],
                "history": {},
                "credit_etfs": [],
                "credit_ratios": {"hyg_to_ief": None, "lqd_to_ief": None, "hyg_to_lqd": None},
            }

        matrix = pd.DataFrame(tenor_frames).sort_index().ffill().dropna(how="all")
        latest_dt = matrix.index[-1]

        def _snap_before(days_ago: int) -> tuple[str, pd.Series]:
            target = latest_dt - pd.Timedelta(days=days_ago)
            idx = matrix.index.searchsorted(target, side="right") - 1
            idx = max(0, min(idx, len(matrix) - 1))
            return str(matrix.index[idx].date()), matrix.iloc[idx]

        d_now, s_now = str(latest_dt.date()), matrix.iloc[-1]
        d_1w, s_1w = _snap_before(7)
        d_1m, s_1m = _snap_before(30)
        d_1y, s_1y = _snap_before(365)

        curve_points = []
        for label, _, years in YIELD_CURVE_TENORS:
            if label not in matrix.columns:
                continue
            curve_points.append(
                {
                    "tenor": label,
                    "years": years,
                    "current": round(float(s_now[label]), 3) if pd.notna(s_now[label]) else None,
                    "ago_1w": round(float(s_1w[label]), 3) if pd.notna(s_1w[label]) else None,
                    "ago_1m": round(float(s_1m[label]), 3) if pd.notna(s_1m[label]) else None,
                    "ago_1y": round(float(s_1y[label]), 3) if pd.notna(s_1y[label]) else None,
                }
            )

        # Full 8-Tier Corporate Credit OAS Ladder
        credit_ladder: list[dict[str, Any]] = []
        for sid, tier_name, bucket in CREDIT_TIER_ORDER:
            df = self.sync_series(sid, force=False)
            if df.empty:
                continue
            cur = float(df["value"].iloc[-1])
            d1w = float(df["value"].iloc[-6]) if len(df) >= 6 else cur
            d1m = float(df["value"].iloc[-22]) if len(df) >= 22 else cur
            d1y = float(df["value"].iloc[-252]) if len(df) >= 252 else cur
            z2y = float(df["zscore_2y"].iloc[-1]) if pd.notna(df["zscore_2y"].iloc[-1]) else 0.0
            pct_rank = float((df["value"].tail(756) <= cur).mean() * 100.0)
            credit_ladder.append(
                {
                    "series_id": sid,
                    "tier": tier_name,
                    "bucket": bucket,
                    "oas_bps": round(cur * 100.0, 1),
                    "oas_pct": round(cur, 2),
                    "chg_1w_bps": round((cur - d1w) * 100.0, 1),
                    "chg_1m_bps": round((cur - d1m) * 100.0, 1),
                    "chg_1y_bps": round((cur - d1y) * 100.0, 1),
                    "zscore_2y": round(z2y, 2),
                    "percentile_3y": round(pct_rank, 0),
                    "sparkline": [round(float(v) * 100.0, 1) for v in df["value"].tail(90)],
                }
            )

        t2s10s = self.sync_series("T10Y2Y", force=False).tail(756)
        t3m10y = self.sync_series("T10Y3M", force=False).tail(756)
        real10 = self.sync_series("DFII10", force=False).tail(756)
        be10 = self.sync_series("T10YIE", force=False).tail(756)
        hy_oas = self.sync_series("BAMLH0A0HYM2", force=False).tail(756)
        ig_oas = self.sync_series("BAMLC0A0CM", force=False).tail(756)
        ccc_oas = self.sync_series("BAMLH0A3HYC", force=False).tail(756)
        ccc_bb = self.sync_series("CCC_MINUS_BB", force=False).tail(756)
        hy_ig = self.sync_series("HY_MINUS_IG", force=False).tail(756)

        def _series_pts(df: pd.DataFrame) -> list[dict[str, Any]]:
            return [
                {"date": str(r["period_date"])[:10], "value": round(float(r["value"]), 3)}
                for _, r in df.iterrows()
                if pd.notna(r["value"])
            ]

        return {
            "dates": {"current": d_now, "ago_1w": d_1w, "ago_1m": d_1m, "ago_1y": d_1y},
            "curve": curve_points,
            "credit_ladder": credit_ladder,
            "history": {
                "spread_2s10s": _series_pts(t2s10s),
                "spread_3m10y": _series_pts(t3m10y),
                "real_yield_10y": _series_pts(real10),
                "breakeven_10y": _series_pts(be10),
                "hy_oas": _series_pts(hy_oas),
                "ig_oas": _series_pts(ig_oas),
                "ccc_oas": _series_pts(ccc_oas),
                "ccc_minus_bb": _series_pts(ccc_bb),
                "hy_minus_ig": _series_pts(hy_ig),
            },
        }
