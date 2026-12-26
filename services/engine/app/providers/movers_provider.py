"""Whole-Market Live Movers Scanner (US & Canada Full Exchange Screener via Yahoo Finance + FMP / Broad Fallback)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

import requests
import yfinance as yf
from yfinance import EquityQuery

from app.config import get_settings
from app.providers.heatmap_provider import MarketHeatmapProvider


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        if val is None:
            return default
        f = float(val)
        return f if (f == f and abs(f) != float("inf")) else default
    except Exception:
        return default


def _normalize_yf_screener_quote(raw: dict[str, Any], default_currency: str) -> dict[str, Any] | None:
    sym = str(raw.get("symbol") or "").strip().upper()
    if not sym:
        return None
    last = _safe_float(raw.get("regularMarketPrice"))
    if last <= 0:
        return None
    chg = _safe_float(raw.get("regularMarketChange"))
    chg_pct = _safe_float(raw.get("regularMarketChangePercent"))
    vol = _safe_float(raw.get("regularMarketVolume"))
    avg_vol_3m = _safe_float(raw.get("averageDailyVolume3Month"))
    rel_vol = round(vol / avg_vol_3m, 2) if (vol > 0 and avg_vol_3m > 0) else 0.0
    mcap = _safe_float(raw.get("marketCap"))
    mcap_b = round(mcap / 1e9, 2) if mcap > 0 else 0.0
    dollar_vol_m = round((last * vol) / 1e6, 2) if (last > 0 and vol > 0) else 0.0

    # Yahoo screener returns fiftyDayAverageChangePercent as decimal (e.g. 0.142 = +14.2%)
    raw_50d = raw.get("fiftyDayAverageChangePercent")
    ext_50d = _safe_float(raw_50d, 0.0)
    if abs(ext_50d) <= 2.5 and raw_50d is not None:
        ext_50d = ext_50d * 100.0
    raw_200d = raw.get("twoHundredDayAverageChangePercent")
    ext_200d = _safe_float(raw_200d, 0.0)
    if abs(ext_200d) <= 4.0 and raw_200d is not None:
        ext_200d = ext_200d * 100.0

    currency = str(raw.get("currency") or default_currency).upper()
    if currency not in ("USD", "CAD"):
        currency = "CAD" if sym.endswith((".TO", ".V", ".CN", ".NE")) else default_currency

    exchange = str(raw.get("fullExchangeName") or raw.get("exchange") or ("TSX" if currency == "CAD" else "US"))
    name = str(raw.get("shortName") or raw.get("longName") or sym).strip()

    return {
        "symbol": sym,
        "display_symbol": sym.replace(".TO", "").replace(".V", ""),
        "name": name,
        "currency": currency,
        "exchange": exchange,
        "last": round(last, 2),
        "chg": round(chg, 2),
        "chg_pct": round(chg_pct, 2),
        "volume": round(vol, 0),
        "avg_vol_3m": round(avg_vol_3m, 0),
        "rel_vol": rel_vol,
        "dollar_vol_m": dollar_vol_m,
        "market_cap_b": mcap_b,
        "ext_50d_pct": round(ext_50d, 2),
        "ext_200d_pct": round(ext_200d, 2),
        "day_low": round(_safe_float(raw.get("regularMarketDayLow"), last), 2),
        "day_high": round(_safe_float(raw.get("regularMarketDayHigh"), last), 2),
    }


class WholeMarketMoversProvider:
    """Scans the entire US (NYSE/NASDAQ/AMEX) and Canadian (TSX/TSXV) equity markets for top movers."""

    def __init__(self, heatmap_fallback: MarketHeatmapProvider | None = None) -> None:
        self.heatmap_fallback = heatmap_fallback or MarketHeatmapProvider()
        self.http = requests.Session()
        self.http.headers.update({"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"})

    def _run_yf_screen(
        self,
        query: Any,
        sort_field: str | None = None,
        sort_asc: bool | None = None,
        size: int = 30,
        default_currency: str = "USD",
    ) -> list[dict[str, Any]]:
        try:
            if isinstance(query, str):
                res = yf.screen(query, count=size)
            else:
                res = yf.screen(query, size=size, sortField=sort_field, sortAsc=sort_asc)
            quotes = res.get("quotes", []) if isinstance(res, dict) else []
            out: list[dict[str, Any]] = []
            for q in quotes:
                norm = _normalize_yf_screener_quote(q, default_currency)
                if norm:
                    out.append(norm)
            return out
        except Exception:
            return []

    def _scan_region(self, region: str, min_cap_usd: float) -> dict[str, list[dict[str, Any]]]:
        reg = region.lower()
        currency = "CAD" if reg == "ca" else "USD"
        min_px = 1.0 if reg == "ca" else 2.0
        min_vol = 25_000 if reg == "ca" else 100_000
        min_act_vol = 100_000 if reg == "ca" else 500_000
        # For Canada, scale cap floor slightly lower so mid-cap TSX movers appear cleanly
        eff_cap = min_cap_usd * 0.5 if reg == "ca" else min_cap_usd

        q_gainers = EquityQuery(
            "and",
            [
                EquityQuery("eq", ["region", reg]),
                EquityQuery("gte", ["intradaymarketcap", eff_cap]),
                EquityQuery("gte", ["intradayprice", min_px]),
                EquityQuery("gt", ["dayvolume", min_vol]),
                EquityQuery("gt", ["percentchange", 0]),
            ],
        )
        q_losers = EquityQuery(
            "and",
            [
                EquityQuery("eq", ["region", reg]),
                EquityQuery("gte", ["intradaymarketcap", eff_cap]),
                EquityQuery("gte", ["intradayprice", min_px]),
                EquityQuery("gt", ["dayvolume", min_vol]),
                EquityQuery("lt", ["percentchange", 0]),
            ],
        )
        q_actives = EquityQuery(
            "and",
            [
                EquityQuery("eq", ["region", reg]),
                EquityQuery("gte", ["intradaymarketcap", eff_cap]),
                EquityQuery("gte", ["intradayprice", min_px]),
                EquityQuery("gt", ["dayvolume", min_act_vol]),
            ],
        )

        with ThreadPoolExecutor(max_workers=3) as pool:
            f_g = pool.submit(self._run_yf_screen, q_gainers, "percentchange", False, 30, currency)
            f_l = pool.submit(self._run_yf_screen, q_losers, "percentchange", True, 30, currency)
            f_a = pool.submit(self._run_yf_screen, q_actives, "dayvolume", False, 30, currency)
            gainers = f_g.result()
            losers = f_l.result()
            actives = f_a.result()

        # Fallback to Yahoo predefined US screens if custom EquityQuery returned empty for US
        if reg == "us":
            if not gainers:
                gainers = self._run_yf_screen("day_gainers", size=30, default_currency="USD")
            if not losers:
                losers = self._run_yf_screen("day_losers", size=30, default_currency="USD")
            if not actives:
                actives = self._run_yf_screen("most_actives", size=30, default_currency="USD")

        return {"gainers": gainers, "losers": losers, "actives": actives}

    def _fmp_us_fallback(self) -> dict[str, list[dict[str, Any]]]:
        key = get_settings().fmp_api_key
        if not key:
            return {"gainers": [], "losers": [], "actives": []}

        def _fetch_fmp(endpoint: str) -> list[dict[str, Any]]:
            try:
                resp = self.http.get(
                    f"https://financialmodelingprep.com/stable/{endpoint}",
                    params={"apikey": key},
                    timeout=8,
                )
                if not resp.ok or not isinstance(resp.json(), list):
                    return []
                out: list[dict[str, Any]] = []
                for row in resp.json()[:30]:
                    sym = str(row.get("symbol") or "").strip().upper()
                    px = _safe_float(row.get("price"))
                    if not sym or px <= 1.0:
                        continue
                    chg = _safe_float(row.get("change"))
                    chg_pct = _safe_float(row.get("changesPercentage"))
                    out.append(
                        {
                            "symbol": sym,
                            "display_symbol": sym,
                            "name": str(row.get("name") or sym),
                            "currency": "USD",
                            "exchange": str(row.get("exchange") or "US"),
                            "last": round(px, 2),
                            "chg": round(chg, 2),
                            "chg_pct": round(chg_pct, 2),
                            "volume": 0.0,
                            "avg_vol_3m": 0.0,
                            "rel_vol": 0.0,
                            "dollar_vol_m": 0.0,
                            "market_cap_b": 0.0,
                            "ext_50d_pct": round(chg_pct, 2),
                            "ext_200d_pct": 0.0,
                            "day_low": round(px, 2),
                            "day_high": round(px, 2),
                        }
                    )
                return out
            except Exception:
                return []

        return {
            "gainers": _fetch_fmp("biggest-gainers"),
            "losers": _fetch_fmp("biggest-losers"),
            "actives": _fetch_fmp("most-actives"),
        }

    def _broad_universe_fallback(self, market: str) -> list[dict[str, Any]]:
        """Last-resort broad S&P 500 + TSX 60 scan if live exchange screeners are completely unreachable."""
        hm = self.heatmap_fallback.get_category_heatmap("EQUITIES")
        out: list[dict[str, Any]] = []
        for it in hm.get("items", []):
            if market in ("USD", "CAD") and it["currency"] != market:
                continue
            out.append(
                {
                    "symbol": it["symbol"],
                    "display_symbol": it["display_symbol"],
                    "name": it["name"],
                    "currency": it["currency"],
                    "exchange": "TSX" if it["currency"] == "CAD" else "US",
                    "last": it["last"],
                    "chg": it["chg_1d"],
                    "chg_pct": it["chg_1d_pct"],
                    "volume": it["volume"],
                    "avg_vol_3m": 0.0,
                    "rel_vol": 0.0,
                    "dollar_vol_m": it["dollar_vol_m"],
                    "market_cap_b": it["weight"],
                    "ext_50d_pct": it["chg_1m_pct"],
                    "ext_200d_pct": 0.0,
                    "day_low": it["last"],
                    "day_high": it["last"],
                }
            )
        return out

    def get_whole_market_movers(
        self,
        market: str = "ALL",
        cap_tier: str = "MID_LARGE",
        limit: int = 25,
    ) -> dict[str, Any]:
        mkt = market.strip().upper()
        if mkt not in ("ALL", "USD", "CAD"):
            mkt = "ALL"
        tier = cap_tier.strip().upper()
        if tier not in ("MID_LARGE", "ALL_CAPS"):
            tier = "MID_LARGE"

        min_cap = 2_000_000_000.0 if tier == "MID_LARGE" else 300_000_000.0
        lim = max(10, min(int(limit), 50))

        regions = ["us", "ca"] if mkt == "ALL" else (["us"] if mkt == "USD" else ["ca"])
        gainers_pool: list[dict[str, Any]] = []
        losers_pool: list[dict[str, Any]] = []
        actives_pool: list[dict[str, Any]] = []
        source = "YAHOO_WHOLE_MARKET_SCREENER"

        with ThreadPoolExecutor(max_workers=len(regions)) as pool:
            futs = [pool.submit(self._scan_region, reg, min_cap) for reg in regions]
            for f in futs:
                res = f.result()
                gainers_pool.extend(res["gainers"])
                losers_pool.extend(res["losers"])
                actives_pool.extend(res["actives"])

        if not gainers_pool and not losers_pool and mkt in ("ALL", "USD"):
            fmp = self._fmp_us_fallback()
            gainers_pool.extend(fmp["gainers"])
            losers_pool.extend(fmp["losers"])
            actives_pool.extend(fmp["actives"])
            if gainers_pool or losers_pool:
                source = "FMP_WHOLE_MARKET"

        if not gainers_pool and not losers_pool:
            broad = self._broad_universe_fallback(mkt)
            gainers_pool = [x for x in broad if x["chg_pct"] > 0]
            losers_pool = [x for x in broad if x["chg_pct"] < 0]
            actives_pool = list(broad)
            source = "SP500_TSX_BROAD_FALLBACK"

        def _dedup(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
            seen: set[str] = set()
            out: list[dict[str, Any]] = []
            for r in rows:
                s = r["symbol"]
                if s not in seen:
                    seen.add(s)
                    out.append(r)
            return out

        gainers = sorted(_dedup(gainers_pool), key=lambda x: x["chg_pct"], reverse=True)[:lim]
        losers = sorted(_dedup(losers_pool), key=lambda x: x["chg_pct"])[:lim]
        actives = sorted(_dedup(actives_pool), key=lambda x: (x["dollar_vol_m"], x["volume"]), reverse=True)[:lim]

        # Build whole-market Most Extended scanner from all unique scanned movers ranked by |50D MA deviation|
        combined_pool = _dedup(gainers_pool + losers_pool + actives_pool)
        extended = sorted(
            combined_pool,
            key=lambda x: abs(x["ext_50d_pct"]) if x["ext_50d_pct"] != 0 else abs(x["chg_pct"]),
            reverse=True,
        )[:lim]

        usd_count = sum(1 for x in combined_pool if x["currency"] == "USD")
        cad_count = sum(1 for x in combined_pool if x["currency"] == "CAD")

        return {
            "market": mkt,
            "cap_tier": tier,
            "source": source,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "scanned_unique": len(combined_pool),
            "counts": {"usd": usd_count, "cad": cad_count, "total": len(combined_pool)},
            "gainers": gainers,
            "losers": losers,
            "most_active": actives,
            "extended": extended,
        }
