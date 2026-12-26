"""S&P 500-Filtered Monthly Earnings Calendar Provider (FMP / Finnhub / Alpha Vantage / Nasdaq Public)."""

from __future__ import annotations

import calendar
import csv
import io
import math
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from html.parser import HTMLParser
from typing import Any

import requests

from app.config import get_settings
from app.db.warehouse import WarehouseManager


# Built-in core S&P 500 constituent fallback (used only if live Wikipedia & FMP constituent fetches fail)
CORE_SP500_FALLBACK: dict[str, tuple[str, str]] = {
    "AAPL": ("Apple Inc.", "Information Technology"),
    "MSFT": ("Microsoft Corp.", "Information Technology"),
    "NVDA": ("NVIDIA Corp.", "Information Technology"),
    "AMZN": ("Amazon.com Inc.", "Consumer Discretionary"),
    "META": ("Meta Platforms Inc.", "Communication Services"),
    "GOOGL": ("Alphabet Inc. (Class A)", "Communication Services"),
    "GOOG": ("Alphabet Inc. (Class C)", "Communication Services"),
    "BRK-B": ("Berkshire Hathaway Inc.", "Financials"),
    "AVGO": ("Broadcom Inc.", "Information Technology"),
    "TSLA": ("Tesla Inc.", "Consumer Discretionary"),
    "LLY": ("Eli Lilly and Co.", "Health Care"),
    "WMT": ("Walmart Inc.", "Consumer Staples"),
    "JPM": ("JPMorgan Chase & Co.", "Financials"),
    "V": ("Visa Inc.", "Financials"),
    "XOM": ("Exxon Mobil Corp.", "Energy"),
    "UNH": ("UnitedHealth Group Inc.", "Health Care"),
    "ORCL": ("Oracle Corp.", "Information Technology"),
    "MA": ("Mastercard Inc.", "Financials"),
    "COST": ("Costco Wholesale Corp.", "Consumer Staples"),
    "HD": ("Home Depot Inc.", "Consumer Discretionary"),
    "PG": ("Procter & Gamble Co.", "Consumer Staples"),
    "NFLX": ("Netflix Inc.", "Communication Services"),
    "JNJ": ("Johnson & Johnson", "Health Care"),
    "BAC": ("Bank of America Corp.", "Financials"),
    "ABBV": ("AbbVie Inc.", "Health Care"),
    "CRM": ("Salesforce Inc.", "Information Technology"),
    "CVX": ("Chevron Corp.", "Energy"),
    "KO": ("Coca-Cola Co.", "Consumer Staples"),
    "MRK": ("Merck & Co. Inc.", "Health Care"),
    "AMD": ("Advanced Micro Devices Inc.", "Information Technology"),
    "PEP": ("PepsiCo Inc.", "Consumer Staples"),
    "LIN": ("Linde plc", "Materials"),
    "TMO": ("Thermo Fisher Scientific", "Health Care"),
    "ADBE": ("Adobe Inc.", "Information Technology"),
    "ACN": ("Accenture plc", "Information Technology"),
    "WFC": ("Wells Fargo & Co.", "Financials"),
    "CSCO": ("Cisco Systems Inc.", "Information Technology"),
    "MCD": ("McDonald's Corp.", "Consumer Discretionary"),
    "ABT": ("Abbott Laboratories", "Health Care"),
    "IBM": ("IBM Corp.", "Information Technology"),
    "GE": ("GE Aerospace", "Industrials"),
    "PM": ("Philip Morris International", "Consumer Staples"),
    "NOW": ("ServiceNow Inc.", "Information Technology"),
    "QCOM": ("QUALCOMM Inc.", "Information Technology"),
    "ISRG": ("Intuitive Surgical Inc.", "Health Care"),
    "INTU": ("Intuit Inc.", "Information Technology"),
    "CAT": ("Caterpillar Inc.", "Industrials"),
    "TXN": ("Texas Instruments Inc.", "Information Technology"),
    "GS": ("Goldman Sachs Group Inc.", "Financials"),
    "AXP": ("American Express Co.", "Financials"),
    "MS": ("Morgan Stanley", "Financials"),
    "DIS": ("Walt Disney Co.", "Communication Services"),
    "BKNG": ("Booking Holdings Inc.", "Consumer Discretionary"),
    "RTX": ("RTX Corp.", "Industrials"),
    "SPGI": ("S&P Global Inc.", "Financials"),
    "BLK": ("BlackRock Inc.", "Financials"),
    "T": ("AT&T Inc.", "Communication Services"),
    "VZ": ("Verizon Communications", "Communication Services"),
    "AMGN": ("Amgen Inc.", "Health Care"),
    "PFE": ("Pfizer Inc.", "Health Care"),
    "LOW": ("Lowe's Companies Inc.", "Consumer Discretionary"),
    "UNP": ("Union Pacific Corp.", "Industrials"),
    "UBER": ("Uber Technologies Inc.", "Industrials"),
    "HON": ("Honeywell International", "Industrials"),
    "NEE": ("NextEra Energy Inc.", "Utilities"),
    "C": ("Citigroup Inc.", "Financials"),
    "SCHW": ("Charles Schwab Corp.", "Financials"),
    "BA": ("Boeing Co.", "Industrials"),
    "DE": ("Deere & Co.", "Industrials"),
    "LMT": ("Lockheed Martin Corp.", "Industrials"),
    "SBUX": ("Starbucks Corp.", "Consumer Discretionary"),
    "NKE": ("Nike Inc.", "Consumer Discretionary"),
    "MU": ("Micron Technology Inc.", "Information Technology"),
    "AMAT": ("Applied Materials Inc.", "Information Technology"),
    "LRCX": ("Lam Research Corp.", "Information Technology"),
    "KLAC": ("KLA Corp.", "Information Technology"),
    "PANW": ("Palo Alto Networks Inc.", "Information Technology"),
    "CRWD": ("CrowdStrike Holdings Inc.", "Information Technology"),
    "PLTR": ("Palantir Technologies Inc.", "Information Technology"),
    "INTC": ("Intel Corp.", "Information Technology"),
    "PYPL": ("PayPal Holdings Inc.", "Financials"),
    "COP": ("ConocoPhillips", "Energy"),
    "SLB": ("Schlumberger NV", "Energy"),
    "UPS": ("United Parcel Service", "Industrials"),
    "FDX": ("FedEx Corp.", "Industrials"),
    "TGT": ("Target Corp.", "Consumer Staples"),
    "CMCSA": ("Comcast Corp.", "Communication Services"),
    "GILD": ("Gilead Sciences Inc.", "Health Care"),
    "VRTX": ("Vertex Pharmaceuticals", "Health Care"),
    "REGN": ("Regeneron Pharmaceuticals", "Health Care"),
    "MDT": ("Medtronic plc", "Health Care"),
    "BMY": ("Bristol-Myers Squibb", "Health Care"),
    "ADP": ("Automatic Data Processing", "Industrials"),
    "MMC": ("Marsh & McLennan Cos.", "Financials"),
    "CB": ("Chubb Ltd.", "Financials"),
    "PGR": ("Progressive Corp.", "Financials"),
    "ETN": ("Eaton Corp. plc", "Industrials"),
    "SO": ("Southern Co.", "Utilities"),
    "DUK": ("Duke Energy Corp.", "Utilities"),
    "PLD": ("Prologis Inc.", "Real Estate"),
    "AMT": ("American Tower Corp.", "Real Estate"),
    "EQIX": ("Equinix Inc.", "Real Estate"),
    "F": ("Ford Motor Co.", "Consumer Discretionary"),
    "GM": ("General Motors Co.", "Consumer Discretionary"),
    "DAL": ("Delta Air Lines Inc.", "Industrials"),
    "UAL": ("United Airlines Holdings", "Industrials"),
}


class _WikiTableParser(HTMLParser):
    """Zero-dependency HTML parser for Wikipedia's id='constituents' S&P 500 table."""

    def __init__(self) -> None:
        super().__init__()
        self._in_target_table = False
        self._in_tr = False
        self._in_cell = False
        self._cur_row: list[str] = []
        self._cur_cell: list[str] = []
        self.rows: list[list[str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if tag == "table" and attr_map.get("id") == "constituents":
            self._in_target_table = True
        elif self._in_target_table and tag == "tr":
            self._in_tr = True
            self._cur_row = []
        elif self._in_tr and tag in ("td", "th"):
            self._in_cell = True
            self._cur_cell = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self._in_target_table:
            self._in_target_table = False
        elif tag == "tr" and self._in_tr:
            self._in_tr = False
            if self._cur_row:
                self.rows.append(self._cur_row)
        elif tag in ("td", "th") and self._in_cell:
            self._in_cell = False
            self._cur_row.append("".join(self._cur_cell).strip())

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._cur_cell.append(data)


def _norm_ticker(raw: str) -> str:
    return raw.strip().upper().replace(".", "-")


def _parse_float(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).strip().replace("$", "").replace(",", "").replace("(", "-").replace(")", "")
    if not s or s.upper() in ("N/A", "NONE", "NAN", "--", "-", "INF", "-INF", "INFINITY", "-INFINITY"):
        return None
    try:
        f = float(s)
        return round(f, 4) if math.isfinite(f) else None
    except Exception:
        return None


def _normalize_timing(raw: Any) -> str:
    s = str(raw or "").strip().lower()
    if not s:
        return "TBD"
    # Check AMC/after-close BEFORE checking "am" so "amc" never matches "am"!
    if s in ("amc", "pm", "after-hours", "after hours", "after close", "after market close", "time-after-hours") or any(
        k in s for k in ("amc", "after", "post")
    ):
        return "AMC"
    if s in ("bmo", "am", "pre-market", "pre market", "before open", "before market open", "time-pre-market") or any(
        k in s for k in ("bmo", "pre", "before")
    ):
        return "BMO"
    if s.endswith(" pm") or s == "pm":
        return "AMC"
    if s.endswith(" am") or s == "am":
        return "BMO"
    return "TBD"


def parse_sp500_wikipedia_html(html_text: str) -> dict[str, dict[str, str]]:
    parser = _WikiTableParser()
    parser.feed(html_text)
    out: dict[str, dict[str, str]] = {}
    for row in parser.rows[1:]:
        if len(row) < 3:
            continue
        sym = _norm_ticker(row[0])
        if not sym or len(sym) > 8:
            continue
        name = row[1].strip() or sym
        sector = row[2].strip() if len(row) > 2 and row[2].strip() else "Other"
        out[sym] = {"symbol": sym, "name": name, "sector": sector}
    return out


class Sp500EarningsCalendarProvider:
    """Fetches & filters monthly corporate earnings strictly to S&P 500 constituents with logos & timing."""

    def __init__(self, warehouse: WarehouseManager) -> None:
        self.warehouse = warehouse
        self.http = requests.Session()
        self.http.headers.update(
            {
                "User-Agent": (
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                ),
                "Accept": "application/json, text/html;q=0.9, */*;q=0.8",
            }
        )
        self._sp500_mem: dict[str, dict[str, str]] | None = None

    def get_sp500_constituents(self) -> dict[str, dict[str, str]]:
        if self._sp500_mem and len(self._sp500_mem) >= 400:
            return self._sp500_mem

        # 1. Persistent DuckDB cache (valid 7 days)
        cached = self.warehouse.get_snapshot("sp500:constituents_v1")
        if cached is not None and cached[1] <= 86400 * 7 and isinstance(cached[0], dict) and len(cached[0]) >= 400:
            self._sp500_mem = cached[0]
            return self._sp500_mem

        constituents: dict[str, dict[str, str]] = {}
        settings = get_settings()

        # 2. FMP official S&P 500 constituents endpoint if FMP key configured
        if settings.fmp_api_key:
            try:
                resp = self.http.get(
                    "https://financialmodelingprep.com/stable/sp500-constituent",
                    params={"apikey": settings.fmp_api_key},
                    timeout=7,
                )
                if resp.ok and isinstance(resp.json(), list):
                    for item in resp.json():
                        sym = _norm_ticker(str(item.get("symbol") or ""))
                        if sym:
                            constituents[sym] = {
                                "symbol": sym,
                                "name": str(item.get("name") or sym),
                                "sector": str(item.get("sector") or "Other"),
                            }
            except Exception:
                pass

        # 3. Zero-key Wikipedia S&P 500 constituents table
        if len(constituents) < 400:
            try:
                resp = self.http.get("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies", timeout=8)
                if resp.ok:
                    parsed = parse_sp500_wikipedia_html(resp.text)
                    if len(parsed) >= 400:
                        constituents = parsed
            except Exception:
                pass

        if len(constituents) >= 400:
            self._sp500_mem = constituents
            try:
                self.warehouse.put_snapshot("sp500:constituents_v1", constituents)
            except Exception:
                pass
            return constituents

        # 4. Built-in fallback core universe
        fallback = {sym: {"symbol": sym, "name": nm, "sector": sec} for sym, (nm, sec) in CORE_SP500_FALLBACK.items()}
        self._sp500_mem = fallback
        return fallback

    def _enrich_event(
        self,
        raw_sym: str,
        report_date: str,
        sp500_map: dict[str, dict[str, str]],
        timing: str = "TBD",
        eps_est: float | None = None,
        eps_act: float | None = None,
        rev_est_m: float | None = None,
        fiscal_q: str = "",
        raw_name: str = "",
    ) -> dict[str, Any] | None:
        sym = _norm_ticker(raw_sym)
        meta = sp500_map.get(sym)
        if not meta:
            return None
        logo_sym = sym.replace("-", ".")
        return {
            "symbol": sym,
            "name": meta["name"] or raw_name or sym,
            "sector": meta["sector"],
            "date": report_date[:10],
            "time": _normalize_timing(timing),
            "eps_estimate": eps_est,
            "eps_actual": eps_act,
            "revenue_estimate_m": round(rev_est_m, 1) if rev_est_m is not None else None,
            "fiscal_quarter": fiscal_q,
            "logo_url": f"https://financialmodelingprep.com/image-stock/{logo_sym}.png",
            "logo_fallback_url": f"https://assets.parqet.com/logos/symbol/{sym}?format=png",
        }

    def _fetch_from_fmp(
        self, start_iso: str, end_iso: str, api_key: str, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        try:
            resp = self.http.get(
                "https://financialmodelingprep.com/stable/earnings-calendar",
                params={"from": start_iso, "to": end_iso, "apikey": api_key},
                timeout=8,
            )
            if resp.ok and isinstance(resp.json(), list):
                for r in resp.json():
                    dt = str(r.get("date") or "")[:10]
                    if not (start_iso <= dt <= end_iso):
                        continue
                    rev_raw = _parse_float(r.get("revenueEstimated"))
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=dt,
                        sp500_map=sp500_map,
                        timing=r.get("time") or "",
                        eps_est=_parse_float(r.get("epsEstimated")),
                        eps_act=_parse_float(r.get("epsActual")),
                        rev_est_m=(rev_raw / 1e6) if (rev_raw is not None and abs(rev_raw) > 1e5) else rev_raw,
                        fiscal_q=str(r.get("fiscalDateEnding") or ""),
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_from_finnhub(
        self, start_iso: str, end_iso: str, api_key: str, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        try:
            resp = self.http.get(
                "https://finnhub.io/api/v1/calendar/earnings",
                params={"from": start_iso, "to": end_iso, "token": api_key},
                timeout=8,
            )
            if resp.ok:
                for r in resp.json().get("earningsCalendar", []):
                    dt = str(r.get("date") or "")[:10]
                    if not (start_iso <= dt <= end_iso):
                        continue
                    rev_raw = _parse_float(r.get("revenueEstimate"))
                    q_lbl = f"Q{r.get('quarter')} {r.get('year')}" if r.get("quarter") and r.get("year") else ""
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=dt,
                        sp500_map=sp500_map,
                        timing=r.get("hour") or "",
                        eps_est=_parse_float(r.get("epsEstimate")),
                        eps_act=_parse_float(r.get("epsActual")),
                        rev_est_m=(rev_raw / 1e6) if (rev_raw is not None and abs(rev_raw) > 1e5) else rev_raw,
                        fiscal_q=q_lbl,
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_from_alpha_vantage(
        self, start_iso: str, end_iso: str, api_key: str, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        try:
            resp = self.http.get(
                "https://www.alphavantage.co/query",
                params={"function": "EARNINGS_CALENDAR", "horizon": "3month", "apikey": api_key},
                timeout=8,
            )
            if resp.ok and "reportDate" in resp.text:
                reader = csv.DictReader(io.StringIO(resp.text))
                for r in reader:
                    dt = str(r.get("reportDate") or "")[:10]
                    if not (start_iso <= dt <= end_iso):
                        continue
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=dt,
                        sp500_map=sp500_map,
                        timing="TBD",
                        eps_est=_parse_float(r.get("estimate")),
                        fiscal_q=str(r.get("fiscalDateEnding") or ""),
                        raw_name=str(r.get("name") or ""),
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_from_nasdaq_public(
        self, year: int, month: int, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        """Zero-key public Nasdaq daily earnings calendar fetched concurrently across all weekdays of the month."""
        _, num_days = calendar.monthrange(year, month)
        weekdays = [
            date(year, month, d).isoformat()
            for d in range(1, num_days + 1)
            if date(year, month, d).weekday() < 5
        ]

        def _fetch_day(day_iso: str) -> list[dict[str, Any]]:
            day_events: list[dict[str, Any]] = []
            try:
                resp = requests.get(
                    "https://api.nasdaq.com/api/calendar/earnings",
                    params={"date": day_iso},
                    headers={
                        "User-Agent": (
                            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                        ),
                        "Accept": "application/json, text/plain, */*",
                        "Origin": "https://www.nasdaq.com",
                        "Referer": "https://www.nasdaq.com/",
                    },
                    timeout=5,
                )
                if not resp.ok:
                    return []
                rows = (resp.json().get("data") or {}).get("rows") or []
                for r in rows:
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=day_iso,
                        sp500_map=sp500_map,
                        timing=str(r.get("time") or ""),
                        eps_est=_parse_float(r.get("epsForecast")),
                        eps_act=_parse_float(r.get("eps")),
                        fiscal_q=str(r.get("fiscalQuarterEnding") or ""),
                        raw_name=str(r.get("name") or ""),
                    )
                    if ev:
                        day_events.append(ev)
            except Exception:
                pass
            return day_events

        collected: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=8) as pool:
            for batch in pool.map(_fetch_day, weekdays):
                collected.extend(batch)
        return collected

    def get_monthly_sp500_calendar(self, year: int | None = None, month: int | None = None) -> dict[str, Any]:
        today = date.today()
        y = max(1990, min(2100, int(year))) if year is not None else today.year
        m = max(1, min(12, int(month))) if month is not None else today.month
        _, last_day = calendar.monthrange(y, m)
        start_iso = date(y, m, 1).isoformat()
        end_iso = date(y, m, last_day).isoformat()

        sp500_map = self.get_sp500_constituents()
        settings = get_settings()

        events: list[dict[str, Any]] = []
        source_used = "NONE"

        # Priority cascade: fastest single-call APIs (using saved keys) -> zero-key Nasdaq public calendar
        if settings.finnhub_api_key:
            events = self._fetch_from_finnhub(start_iso, end_iso, settings.finnhub_api_key, sp500_map)
            if events:
                source_used = "FINNHUB_SP500"

        if not events and settings.fmp_api_key:
            events = self._fetch_from_fmp(start_iso, end_iso, settings.fmp_api_key, sp500_map)
            if events:
                source_used = "FMP_SP500"

        if not events and settings.alpha_vantage_api_key:
            events = self._fetch_from_alpha_vantage(start_iso, end_iso, settings.alpha_vantage_api_key, sp500_map)
            if events:
                source_used = "ALPHA_VANTAGE_SP500"

        if not events:
            events = self._fetch_from_nasdaq_public(y, m, sp500_map)
            if events:
                source_used = "NASDAQ_PUBLIC_SP500"

        # Deduplicate by (date, symbol) keeping richest record
        dedup: dict[tuple[str, str], dict[str, Any]] = {}
        for ev in events:
            key = (ev["date"], ev["symbol"])
            existing = dedup.get(key)
            if existing is None or (existing["time"] == "TBD" and ev["time"] != "TBD"):
                dedup[key] = ev

        timing_rank = {"BMO": 0, "AMC": 1, "TBD": 2}
        clean_events = sorted(
            dedup.values(),
            key=lambda e: (e["date"], timing_rank.get(e["time"], 2), e["symbol"]),
        )

        days_map: dict[str, list[dict[str, Any]]] = {}
        for ev in clean_events:
            days_map.setdefault(ev["date"], []).append(ev)

        busiest_date = max(days_map.keys(), key=lambda d: len(days_map[d])) if days_map else None
        sectors = sorted({ev["sector"] for ev in clean_events if ev.get("sector")})

        return {
            "year": y,
            "month": m,
            "month_label": datetime(y, m, 1).strftime("%B %Y").upper(),
            "start_date": start_iso,
            "end_date": end_iso,
            "source": source_used,
            "sp500_universe_size": len(sp500_map),
            "total_events": len(clean_events),
            "bmo_count": sum(1 for e in clean_events if e["time"] == "BMO"),
            "amc_count": sum(1 for e in clean_events if e["time"] == "AMC"),
            "busiest_date": busiest_date,
            "busiest_count": len(days_map[busiest_date]) if busiest_date else 0,
            "sectors": sectors,
            "days": days_map,
            "events": clean_events,
        }
