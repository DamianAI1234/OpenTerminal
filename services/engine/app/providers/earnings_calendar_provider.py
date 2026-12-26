"""S&P 500-Filtered Monthly Earnings Calendar Provider (FMP / Finnhub / Alpha Vantage / Nasdaq Public)."""

from __future__ import annotations

import calendar
import csv
import io
import math
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from typing import Any

import requests
import yfinance as yf

try:
    from curl_cffi import requests as cf_requests
except Exception:  # pragma: no cover
    cf_requests = None

from app.config import get_settings
from app.db.warehouse import WarehouseManager

# Major Canadian dual-listed companies reported under US ticker on Nasdaq/Zacks -> map cleanly to TSX ticker
CA_DUAL_LISTED: dict[str, tuple[str, str, str, float]] = {
    "RY": ("RY.TO", "Royal Bank of Canada", "Financials", 185.0),
    "SHOP": ("SHOP.TO", "Shopify Inc.", "Information Technology", 145.0),
    "TD": ("TD.TO", "Toronto-Dominion Bank", "Financials", 125.0),
    "BMO": ("BMO.TO", "Bank of Montreal", "Financials", 102.0),
    "ENB": ("ENB.TO", "Enbridge Inc.", "Energy", 98.0),
    "BNS": ("BNS.TO", "Bank of Nova Scotia", "Financials", 97.0),
    "BN": ("BN.TO", "Brookfield Corp.", "Financials", 95.0),
    "BAM": ("BAM.TO", "Brookfield Asset Mgmt", "Financials", 88.0),
    "CNQ": ("CNQ.TO", "Canadian Natural Resources", "Energy", 78.0),
    "TRI": ("TRI.TO", "Thomson Reuters Corp.", "Industrials", 76.0),
    "CP": ("CP.TO", "Canadian Pacific Kansas City", "Industrials", 75.0),
    "CNI": ("CNR.TO", "Canadian National Railway", "Industrials", 72.0),
    "CM": ("CM.TO", "CIBC", "Financials", 68.0),
    "MFC": ("MFC.TO", "Manulife Financial", "Financials", 58.0),
    "SU": ("SU.TO", "Suncor Energy Inc.", "Energy", 52.0),
    "TRP": ("TRP.TO", "TC Energy Corp.", "Energy", 50.0),
    "AEM": ("AEM.TO", "Agnico Eagle Mines", "Materials", 48.0),
    "WCN": ("WCN.TO", "Waste Connections", "Industrials", 48.0),
    "IMO": ("IMO.TO", "Imperial Oil Ltd.", "Energy", 39.0),
    "SLF": ("SLF.TO", "Sun Life Financial", "Financials", 36.0),
    "WPM": ("WPM.TO", "Wheaton Precious Metals", "Materials", 32.0),
    "CVE": ("CVE.TO", "Cenovus Energy", "Energy", 32.0),
    "QSR": ("QSR.TO", "Restaurant Brands Intl.", "Consumer Discretionary", 31.0),
    "BCE": ("BCE.TO", "BCE Inc.", "Communication Services", 28.0),
    "FNV": ("FNV.TO", "Franco-Nevada Corp.", "Materials", 28.0),
    "NTR": ("NTR.TO", "Nutrien Ltd.", "Materials", 26.0),
    "CCJ": ("CCO.TO", "Cameco Corp.", "Energy", 26.0),
    "GIB": ("GIB-A.TO", "CGI Inc.", "Information Technology", 26.0),
    "TU": ("T.TO", "TELUS Corp.", "Communication Services", 24.0),
    "RCI": ("RCI-B.TO", "Rogers Communications", "Communication Services", 20.0),
    "TFII": ("TFII.TO", "TFI International", "Industrials", 12.0),
    "STN": ("STN.TO", "Stantec Inc.", "Industrials", 10.0),
}

# TSX-only Canadian leaders (not US dual-listed on NYSE/Nasdaq) fetched once per 24h via Yahoo Finance
CA_TSX_ONLY_LEADERS: dict[str, tuple[str, str, float]] = {
    "CSU.TO": ("Constellation Software", "Information Technology", 72.0),
    "ATD.TO": ("Alimentation Couche-Tard", "Consumer Staples", 58.0),
    "L.TO": ("Loblaw Companies", "Consumer Staples", 42.0),
    "NA.TO": ("National Bank of Canada", "Financials", 38.0),
    "IFC.TO": ("Intact Financial", "Financials", 36.0),
    "FFH.TO": ("Fairfax Financial", "Financials", 35.0),
    "GWO.TO": ("Great-West Lifeco", "Financials", 34.0),
    "DOL.TO": ("Dollarama Inc.", "Consumer Discretionary", 33.0),
    "POW.TO": ("Power Corp. of Canada", "Financials", 24.0),
    "WSP.TO": ("WSP Global Inc.", "Industrials", 24.0),
    "FTS.TO": ("Fortis Inc.", "Utilities", 23.0),
    "MRU.TO": ("Metro Inc.", "Consumer Staples", 16.0),
}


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
    clean = raw.strip().upper()
    if clean.endswith(".TO"):
        return clean[:-3].replace(".", "-") + ".TO"
    return clean.replace(".", "-")


def _parse_market_cap_b(val: Any) -> float | None:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        if not math.isfinite(f) or f <= 0:
            return None
        return round(f / 1e9, 4)
    s = str(val).strip().replace("$", "").replace(",", "")
    if not s or s.upper() in ("N/A", "NONE", "--", "-"):
        return None
    try:
        f = float(s)
        if not math.isfinite(f) or f <= 0:
            return None
        return round(f / 1e9, 4)
    except Exception:
        return None


def _compute_outcome(
    eps_est: float | None,
    eps_act: float | None,
    surprise_pct: float | None = None,
) -> str:
    if eps_act is None:
        return "UPCOMING"
    if eps_est is not None:
        diff = eps_act - eps_est
        if abs(diff) <= 0.0049:
            return "MET"
        return "BEAT" if diff > 0 else "MISS"
    if surprise_pct is not None:
        if abs(surprise_pct) < 0.05:
            return "MET"
        return "BEAT" if surprise_pct > 0 else "MISS"
    return "UPCOMING"


def _compute_surprise_pct(
    eps_est: float | None,
    eps_act: float | None,
    raw_surprise: float | None = None,
) -> float | None:
    if raw_surprise is not None and math.isfinite(raw_surprise):
        return round(raw_surprise, 2)
    if eps_act is not None and eps_est is not None and abs(eps_est) > 1e-6:
        return round(((eps_act - eps_est) / abs(eps_est)) * 100.0, 2)
    return None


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
    """Multi-source North American (US S&P 500 + Major Growth + Canadian TSX) Earnings Calendar Provider."""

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
        self._tls = threading.local()
        self._sp500_mem: dict[str, dict[str, str]] | None = None

    def _get_cf_session(self) -> Any:
        sess = getattr(self._tls, "cf_session", None)
        if sess is not None:
            return sess
        if cf_requests is not None:
            try:
                sess = cf_requests.Session(impersonate="chrome")
                self._tls.cf_session = sess
                return sess
            except Exception:
                pass
        self._tls.cf_session = self.http
        return self.http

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
        rev_act_m: float | None = None,
        fiscal_q: str = "",
        raw_name: str = "",
        market_cap_b: float | None = None,
        surprise_pct: float | None = None,
        source: str = "NASDAQ",
        allow_major: bool = False,
    ) -> dict[str, Any] | None:
        sym = _norm_ticker(raw_sym)
        if not sym or len(sym) > 10:
            return None

        meta = sp500_map.get(sym)
        is_sp500 = meta is not None
        ca_dual = CA_DUAL_LISTED.get(sym)
        ca_tsx_only = CA_TSX_ONLY_LEADERS.get(sym)

        country = "US"
        display_symbol = sym
        us_symbol = sym
        name = (meta["name"] if meta else "") or raw_name or sym
        sector = (meta["sector"] if meta else "") or "Other"
        mcap_b = market_cap_b

        if ca_dual:
            tsx_sym, ca_name, ca_sec, ca_mcap = ca_dual
            country = "CA"
            display_symbol = tsx_sym
            sym = tsx_sym
            name = ca_name
            sector = ca_sec
            if mcap_b is None:
                mcap_b = ca_mcap
        elif ca_tsx_only:
            ca_name, ca_sec, ca_mcap = ca_tsx_only
            country = "CA"
            display_symbol = sym
            name = ca_name
            sector = ca_sec
            if mcap_b is None:
                mcap_b = ca_mcap
        elif not is_sp500:
            if not allow_major:
                return None
            # Keep meaningful North American mid/large-cap companies ($2B+ market cap) and skip microcap noise
            if mcap_b is None or mcap_b < 2.0:
                return None
            if sym.endswith(".TO"):
                country = "CA"

        # Build crisp logo URLs (FMP uses US/base symbol; Parqet supports both US & .TO symbols)
        logo_base = us_symbol.replace("-", ".")
        if sym.endswith(".TO") and not ca_dual:
            base_ca = sym[:-3].replace("-", ".")
            logo_url = f"https://assets.parqet.com/logos/symbol/{sym}?format=png"
            logo_fb = f"https://financialmodelingprep.com/image-stock/{base_ca}.png"
        else:
            logo_url = f"https://financialmodelingprep.com/image-stock/{logo_base}.png"
            logo_fb = f"https://assets.parqet.com/logos/symbol/{sym}?format=png"

        calc_surprise = _compute_surprise_pct(eps_est, eps_act, surprise_pct)
        outcome = _compute_outcome(eps_est, eps_act, calc_surprise)

        return {
            "symbol": sym,
            "display_symbol": display_symbol,
            "us_symbol": us_symbol,
            "name": name,
            "sector": sector,
            "country": country,
            "is_sp500": is_sp500,
            "date": report_date[:10],
            "time": _normalize_timing(timing),
            "outcome": outcome,
            "eps_estimate": eps_est,
            "eps_actual": eps_act,
            "eps_surprise_pct": calc_surprise,
            "revenue_estimate_m": round(rev_est_m, 1) if rev_est_m is not None else None,
            "revenue_actual_m": round(rev_act_m, 1) if rev_act_m is not None else None,
            "market_cap_b": round(mcap_b, 2) if mcap_b is not None else None,
            "fiscal_quarter": fiscal_q,
            "source": source,
            "logo_url": logo_url,
            "logo_fallback_url": logo_fb,
        }

    def _fetch_from_fmp(
        self, start_iso: str, end_iso: str, api_key: str, sp500_map: dict[str, dict[str, str]], allow_major: bool = True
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
                    rev_act_raw = _parse_float(r.get("revenueActual"))
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=dt,
                        sp500_map=sp500_map,
                        timing=r.get("time") or "",
                        eps_est=_parse_float(r.get("epsEstimated")),
                        eps_act=_parse_float(r.get("epsActual")),
                        rev_est_m=(rev_raw / 1e6) if (rev_raw is not None and abs(rev_raw) > 1e5) else rev_raw,
                        rev_act_m=(rev_act_raw / 1e6) if (rev_act_raw is not None and abs(rev_act_raw) > 1e5) else rev_act_raw,
                        fiscal_q=str(r.get("fiscalDateEnding") or ""),
                        source="FMP",
                        allow_major=allow_major,
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_from_finnhub(
        self, start_iso: str, end_iso: str, api_key: str, sp500_map: dict[str, dict[str, str]], allow_major: bool = False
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
                    rev_act_raw = _parse_float(r.get("revenueActual"))
                    q_lbl = f"Q{r.get('quarter')} {r.get('year')}" if r.get("quarter") and r.get("year") else ""
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=dt,
                        sp500_map=sp500_map,
                        timing=r.get("hour") or "",
                        eps_est=_parse_float(r.get("epsEstimate")),
                        eps_act=_parse_float(r.get("epsActual")),
                        rev_est_m=(rev_raw / 1e6) if (rev_raw is not None and abs(rev_raw) > 1e5) else rev_raw,
                        rev_act_m=(rev_act_raw / 1e6) if (rev_act_raw is not None and abs(rev_act_raw) > 1e5) else rev_act_raw,
                        fiscal_q=q_lbl,
                        source="FINNHUB",
                        allow_major=allow_major,
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_finnhub_raw_index(self, start_iso: str, end_iso: str, api_key: str) -> dict[str, list[dict[str, Any]]]:
        """Raw Finnhub rows indexed by normalized US symbol (used to enrich Nasdaq/FMP events with BMO/AMC & revenue)."""
        idx: dict[str, list[dict[str, Any]]] = {}
        try:
            resp = self.http.get(
                "https://finnhub.io/api/v1/calendar/earnings",
                params={"from": start_iso, "to": end_iso, "token": api_key},
                timeout=8,
            )
            if resp.ok:
                for r in resp.json().get("earningsCalendar", []):
                    sym = _norm_ticker(str(r.get("symbol") or ""))
                    if not sym:
                        continue
                    idx.setdefault(sym, []).append(r)
        except Exception:
            pass
        return idx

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
                        source="ALPHA_VANTAGE",
                        allow_major=False,
                    )
                    if ev:
                        out.append(ev)
        except Exception:
            pass
        return out

    def _fetch_from_nasdaq_range(
        self, start_d: date, end_d: date, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        """Zacks-backed official Nasdaq daily earnings calendar fetched concurrently via curl_cffi Chrome TLS."""
        weekdays: list[str] = []
        cur = start_d
        while cur <= end_d:
            if cur.weekday() < 5:
                weekdays.append(cur.isoformat())
            cur += timedelta(days=1)

        def _fetch_day(day_iso: str) -> list[dict[str, Any]]:
            day_events: list[dict[str, Any]] = []
            try:
                sess = self._get_cf_session()
                resp = sess.get(
                    "https://api.nasdaq.com/api/calendar/earnings",
                    params={"date": day_iso},
                    headers={
                        "Accept": "application/json, text/plain, */*",
                        "Origin": "https://www.nasdaq.com",
                        "Referer": "https://www.nasdaq.com/",
                    },
                    timeout=7,
                )
                if resp.status_code != 200:
                    return []
                rows = (resp.json().get("data") or {}).get("rows") or []
                for r in rows:
                    mcap_b = _parse_market_cap_b(r.get("marketCap"))
                    ev = self._enrich_event(
                        raw_sym=str(r.get("symbol") or ""),
                        report_date=day_iso,
                        sp500_map=sp500_map,
                        timing=str(r.get("time") or ""),
                        eps_est=_parse_float(r.get("epsForecast")),
                        eps_act=_parse_float(r.get("eps")),
                        fiscal_q=str(r.get("fiscalQuarterEnding") or ""),
                        raw_name=str(r.get("name") or ""),
                        market_cap_b=mcap_b,
                        surprise_pct=_parse_float(r.get("surprise")),
                        source="NASDAQ_ZACKS",
                        allow_major=True,
                    )
                    if ev:
                        day_events.append(ev)
            except Exception:
                pass
            return day_events

        collected: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=10) as pool:
            for batch in pool.map(_fetch_day, weekdays):
                collected.extend(batch)
        return collected

    def _fetch_from_nasdaq_public(
        self, year: int, month: int, sp500_map: dict[str, dict[str, str]]
    ) -> list[dict[str, Any]]:
        _, num_days = calendar.monthrange(year, month)
        return self._fetch_from_nasdaq_range(date(year, month, 1), date(year, month, num_days), sp500_map)

    def _fetch_tsx_only_events(self, start_iso: str, end_iso: str, sp500_map: dict[str, dict[str, str]]) -> list[dict[str, Any]]:
        """Fetch earnings schedules for TSX-only Canadian leaders (NA.TO, DOL.TO, CSU.TO, etc.) cached 24h in DuckDB."""
        cached = self.warehouse.get_snapshot("earnings:tsx_only_schedules_v1")
        raw_schedules: dict[str, list[dict[str, Any]]] | None = None
        if cached is not None and cached[1] <= 86400 and isinstance(cached[0], dict):
            raw_schedules = cached[0]

        if raw_schedules is None:
            raw_schedules = {}

            def _pull_one(sym: str) -> tuple[str, list[dict[str, Any]]]:
                rows_out: list[dict[str, Any]] = []
                try:
                    df = yf.Ticker(sym).earnings_dates
                    if df is not None and not df.empty:
                        for idx, row in df.head(10).iterrows():
                            dt_str = str(idx)[:10]
                            if len(dt_str) == 10 and dt_str[4] == "-":
                                rows_out.append(
                                    {
                                        "date": dt_str,
                                        "eps_est": _parse_float(row.get("EPS Estimate")),
                                        "eps_act": _parse_float(row.get("Reported EPS")),
                                        "surprise": _parse_float(row.get("Surprise(%)")),
                                    }
                                )
                except Exception:
                    pass
                return sym, rows_out

            with ThreadPoolExecutor(max_workers=12) as pool:
                for sym, rows in pool.map(_pull_one, list(CA_TSX_ONLY_LEADERS.keys())):
                    raw_schedules[sym] = rows

            try:
                self.warehouse.put_snapshot("earnings:tsx_only_schedules_v1", raw_schedules)
            except Exception:
                pass

        out: list[dict[str, Any]] = []
        for sym, rows in raw_schedules.items():
            for r in rows:
                dt = str(r.get("date") or "")[:10]
                if not (start_iso <= dt <= end_iso):
                    continue
                ev = self._enrich_event(
                    raw_sym=sym,
                    report_date=dt,
                    sp500_map=sp500_map,
                    timing="TBD",
                    eps_est=r.get("eps_est"),
                    eps_act=r.get("eps_act"),
                    surprise_pct=r.get("surprise"),
                    source="YAHOO_TSX",
                    allow_major=True,
                )
                if ev:
                    out.append(ev)
        return out

    def get_monthly_sp500_calendar(self, year: int | None = None, month: int | None = None) -> dict[str, Any]:
        today = date.today()
        y = max(1990, min(2100, int(year))) if year is not None else today.year
        m = max(1, min(12, int(month))) if month is not None else today.month
        _, last_day = calendar.monthrange(y, m)
        first_d = date(y, m, 1)
        last_d = date(y, m, last_day)
        start_iso = first_d.isoformat()
        end_iso = last_d.isoformat()

        # Visible 7-column Sun-Sat grid bounds (so leading/trailing days like Nov 30 on Dec grid show earnings too)
        lead_sun = (first_d.weekday() + 1) % 7
        trail_sat = (5 - last_d.weekday()) % 7
        grid_start_d = first_d - timedelta(days=lead_sun)
        grid_end_d = last_d + timedelta(days=trail_sat)
        grid_start_iso = grid_start_d.isoformat()
        grid_end_iso = grid_end_d.isoformat()

        # Slightly wider Finnhub enrichment window (+/- 4 days) because Finnhub future dates can lag/lead by 1-3 days
        fh_start_iso = (grid_start_d - timedelta(days=4)).isoformat()
        fh_end_iso = (grid_end_d + timedelta(days=4)).isoformat()

        sp500_map = self.get_sp500_constituents()
        settings = get_settings()

        # Fetch all feeds concurrently for sub-3s consensus accuracy
        with ThreadPoolExecutor(max_workers=5) as pool:
            f_nasdaq = pool.submit(self._fetch_from_nasdaq_range, grid_start_d, grid_end_d, sp500_map)
            f_tsx = pool.submit(self._fetch_tsx_only_events, grid_start_iso, grid_end_iso, sp500_map)
            f_fmp = (
                pool.submit(self._fetch_from_fmp, grid_start_iso, grid_end_iso, settings.fmp_api_key, sp500_map, True)
                if settings.fmp_api_key
                else None
            )
            f_av = (
                pool.submit(self._fetch_from_alpha_vantage, grid_start_iso, grid_end_iso, settings.alpha_vantage_api_key, sp500_map)
                if settings.alpha_vantage_api_key
                else None
            )
            f_fh_raw = (
                pool.submit(self._fetch_finnhub_raw_index, fh_start_iso, fh_end_iso, settings.finnhub_api_key)
                if settings.finnhub_api_key
                else None
            )

            nasdaq_events = f_nasdaq.result()
            tsx_events = f_tsx.result()
            fmp_events = f_fmp.result() if f_fmp else []
            av_events = f_av.result() if f_av else []
            fh_raw_index = f_fh_raw.result() if f_fh_raw else {}

        sources_used: list[str] = []
        if nasdaq_events:
            sources_used.append("NASDAQ_ZACKS")
        if tsx_events:
            sources_used.append("YAHOO_TSX")
        if fmp_events:
            sources_used.append("FMP")
        if av_events:
            sources_used.append("ALPHA_VANTAGE")
        if fh_raw_index:
            sources_used.append("FINNHUB_ENRICH")

        # Authoritative merge by canonical symbol (each company reports at most once in a ~35-day grid window)
        # Date & EPS priority: Nasdaq (Zacks) > Yahoo TSX-only > FMP > Alpha Vantage > Finnhub fallback
        merged_by_sym: dict[str, dict[str, Any]] = {}
        for batch in (nasdaq_events, tsx_events, fmp_events, av_events):
            for ev in batch:
                sym = ev["symbol"]
                existing = merged_by_sym.get(sym)
                if existing is None:
                    merged_by_sym[sym] = ev
                else:
                    # Fill missing metadata without overwriting higher-priority accurate report date
                    if existing["time"] == "TBD" and ev["time"] != "TBD":
                        existing["time"] = ev["time"]
                    if existing["eps_actual"] is None and ev["eps_actual"] is not None:
                        existing["eps_actual"] = ev["eps_actual"]
                    if existing["eps_estimate"] is None and ev["eps_estimate"] is not None:
                        existing["eps_estimate"] = ev["eps_estimate"]
                    if existing["revenue_estimate_m"] is None and ev["revenue_estimate_m"] is not None:
                        existing["revenue_estimate_m"] = ev["revenue_estimate_m"]
                    if existing["revenue_actual_m"] is None and ev["revenue_actual_m"] is not None:
                        existing["revenue_actual_m"] = ev["revenue_actual_m"]
                    if not existing["fiscal_quarter"] and ev["fiscal_quarter"]:
                        existing["fiscal_quarter"] = ev["fiscal_quarter"]

        # Enrich merged events with Finnhub timing (BMO/AMC), revenue estimates/actuals, and fiscal quarter
        # WITHOUT letting Finnhub overwrite Nasdaq/FMP/AV's more accurate report dates
        for ev in merged_by_sym.values():
            lookup_sym = ev.get("us_symbol") or ev["symbol"]
            fh_rows = fh_raw_index.get(lookup_sym) or fh_raw_index.get(ev["symbol"]) or []
            best_fh: dict[str, Any] | None = None
            best_gap = 999
            try:
                ev_d = date.fromisoformat(ev["date"])
            except Exception:
                ev_d = None
            for r in fh_rows:
                rdt = str(r.get("date") or "")[:10]
                if not ev_d or len(rdt) != 10:
                    continue
                try:
                    gap = abs((date.fromisoformat(rdt) - ev_d).days)
                except Exception:
                    continue
                if gap <= 5 and gap < best_gap:
                    best_gap = gap
                    best_fh = r
            if best_fh:
                fh_time = _normalize_timing(best_fh.get("hour"))
                if ev["time"] == "TBD" and fh_time != "TBD":
                    ev["time"] = fh_time
                rev_est = _parse_float(best_fh.get("revenueEstimate"))
                if ev["revenue_estimate_m"] is None and rev_est is not None:
                    ev["revenue_estimate_m"] = round(rev_est / 1e6 if abs(rev_est) > 1e5 else rev_est, 1)
                rev_act = _parse_float(best_fh.get("revenueActual"))
                if ev["revenue_actual_m"] is None and rev_act is not None:
                    ev["revenue_actual_m"] = round(rev_act / 1e6 if abs(rev_act) > 1e5 else rev_act, 1)
                if not ev["fiscal_quarter"] and best_fh.get("quarter") and best_fh.get("year"):
                    ev["fiscal_quarter"] = f"Q{best_fh.get('quarter')} {best_fh.get('year')}"
                if ev["eps_actual"] is None:
                    fh_act = _parse_float(best_fh.get("epsActual"))
                    if fh_act is not None:
                        ev["eps_actual"] = fh_act
                        if ev["eps_estimate"] is None:
                            ev["eps_estimate"] = _parse_float(best_fh.get("epsEstimate"))
                ev["eps_surprise_pct"] = _compute_surprise_pct(
                    ev["eps_estimate"], ev["eps_actual"], ev.get("eps_surprise_pct")
                )
                ev["outcome"] = _compute_outcome(ev["eps_estimate"], ev["eps_actual"], ev["eps_surprise_pct"])

        # Add Finnhub-only S&P 500 or Canadian dual-listed companies ONLY when missing from Nasdaq, FMP, and AV
        for fh_sym, rows in fh_raw_index.items():
            target_key = CA_DUAL_LISTED[fh_sym][0] if fh_sym in CA_DUAL_LISTED else fh_sym
            if target_key in merged_by_sym:
                continue
            for r in rows:
                dt = str(r.get("date") or "")[:10]
                if not (grid_start_iso <= dt <= grid_end_iso):
                    continue
                rev_est = _parse_float(r.get("revenueEstimate"))
                rev_act = _parse_float(r.get("revenueActual"))
                q_lbl = f"Q{r.get('quarter')} {r.get('year')}" if r.get("quarter") and r.get("year") else ""
                ev = self._enrich_event(
                    raw_sym=fh_sym,
                    report_date=dt,
                    sp500_map=sp500_map,
                    timing=r.get("hour") or "",
                    eps_est=_parse_float(r.get("epsEstimate")),
                    eps_act=_parse_float(r.get("epsActual")),
                    rev_est_m=(rev_est / 1e6) if (rev_est is not None and abs(rev_est) > 1e5) else rev_est,
                    rev_act_m=(rev_act / 1e6) if (rev_act is not None and abs(rev_act) > 1e5) else rev_act,
                    fiscal_q=q_lbl,
                    source="FINNHUB",
                    allow_major=False,
                )
                if ev:
                    merged_by_sym[ev["symbol"]] = ev
                    break

        # Sort by date ascending, then highest market cap first (putting flagship tickers in the visible top 3 per day!)
        clean_events = sorted(
            merged_by_sym.values(),
            key=lambda e: (
                e["date"],
                -(float(e["market_cap_b"]) if e.get("market_cap_b") is not None else (50.0 if e.get("is_sp500") else 0.0)),
                0 if e.get("is_sp500") else 1,
                e["symbol"],
            ),
        )

        days_map: dict[str, list[dict[str, Any]]] = {}
        for ev in clean_events:
            days_map.setdefault(ev["date"], []).append(ev)

        in_month_events = [e for e in clean_events if start_iso <= e["date"] <= end_iso]
        in_month_days = {d: evs for d, evs in days_map.items() if start_iso <= d <= end_iso}
        busiest_date = max(in_month_days.keys(), key=lambda d: len(in_month_days[d])) if in_month_days else None
        sectors = sorted({ev["sector"] for ev in clean_events if ev.get("sector")})
        source_used = " + ".join(sources_used) if sources_used else "NONE"

        return {
            "year": y,
            "month": m,
            "month_label": datetime(y, m, 1).strftime("%B %Y").upper(),
            "start_date": start_iso,
            "end_date": end_iso,
            "grid_start": grid_start_iso,
            "grid_end": grid_end_iso,
            "source": source_used,
            "sources_used": sources_used,
            "sp500_universe_size": len(sp500_map),
            "total_events": len(in_month_events),
            "grid_total_events": len(clean_events),
            "bmo_count": sum(1 for e in in_month_events if e["time"] == "BMO"),
            "amc_count": sum(1 for e in in_month_events if e["time"] == "AMC"),
            "beat_count": sum(1 for e in in_month_events if e["outcome"] == "BEAT"),
            "miss_count": sum(1 for e in in_month_events if e["outcome"] == "MISS"),
            "met_count": sum(1 for e in in_month_events if e["outcome"] == "MET"),
            "upcoming_count": sum(1 for e in in_month_events if e["outcome"] == "UPCOMING"),
            "us_count": sum(1 for e in in_month_events if e["country"] == "US"),
            "ca_count": sum(1 for e in in_month_events if e["country"] == "CA"),
            "busiest_date": busiest_date,
            "busiest_count": len(in_month_days[busiest_date]) if busiest_date else 0,
            "sectors": sectors,
            "days": days_map,
            "events": clean_events,
        }
