"""SEC EDGAR XBRL Company Fundamentals & Live M&A / Corporate Control Filings Provider."""

from __future__ import annotations

import math
import threading
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timezone
from typing import Any

import pandas as pd
import requests
import yfinance as yf

from app.config import get_settings
from app.db.warehouse import WarehouseManager
from app.providers.base import FundamentalsMaProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider
from app.providers.sec_statements_parser import parse_sec_companyfacts_3_statements


XBRL_CONCEPT_CANDIDATES: dict[str, list[str]] = {
    "revenue": [
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        "Revenues",
        "SalesRevenueNet",
        "InterestAndDividendIncomeOperating",
    ],
    "operating_income": [
        "OperatingIncomeLoss",
    ],
    "net_income": [
        "NetIncomeLoss",
        "ProfitLoss",
    ],
    "total_assets": [
        "Assets",
    ],
    "cash_and_equiv": [
        "CashAndCashEquivalentsAtCarryingValue",
        "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    ],
    "long_term_debt": [
        "LongTermDebtNoncurrent",
        "LongTermDebt",
    ],
    "stockholders_equity": [
        "StockholdersEquity",
    ],
    "operating_cash_flow": [
        "NetCashProvidedByUsedInOperatingActivities",
    ],
    "capex": [
        "PaymentsToAcquirePropertyPlantAndEquipment",
    ],
}


_INTL_SUFFIX_RE = __import__("re").compile(r"\.(TO|V|NE|CN|TSX|L|DE|PA|AS|SW|AX|HK|T|CO|ST|OL|MI|MC|BR|WA)$", __import__("re").IGNORECASE)

# Verified Canadian TSX & International -> US SEC EDGAR dual-listed ticker aliases
# (Prevents false matches like L.TO Loblaw -> L Loews, T.TO TELUS -> T AT&T, NA.TO -> NA Nano Labs)
_VERIFIED_DUAL_LISTED_SEC_MAP: dict[str, str] = {
    "SHOP.TO": "SHOP",
    "RY.TO": "RY",
    "TD.TO": "TD",
    "BMO.TO": "BMO",
    "BNS.TO": "BNS",
    "CM.TO": "CM",
    "ENB.TO": "ENB",
    "CNQ.TO": "CNQ",
    "SU.TO": "SU",
    "CP.TO": "CP",
    "CNR.TO": "CNI",
    "BCE.TO": "BCE",
    "T.TO": "TU",
    "NTR.TO": "NTR",
    "AEM.TO": "AEM",
    "FNV.TO": "FNV",
    "WPM.TO": "WPM",
    "TRI.TO": "TRI",
    "BN.TO": "BN",
    "BAM.TO": "BAM",
    "QSR.TO": "QSR",
    "MFC.TO": "MFC",
    "SLF.TO": "SLF",
    "WCN.TO": "WCN",
    "OTEX.TO": "OTEX",
    "CVE.TO": "CVE",
    "FTS.TO": "FTS",
    "TRP.TO": "TRP",
    "PPL.TO": "PBA",
    "IMO.TO": "IMO",
    "MG.TO": "MGA",
    "CCO.TO": "CCJ",
    "GIB-A.TO": "GIB",
    "GIB.A.TO": "GIB",
    "RCI-B.TO": "RCI",
    "RCI.B.TO": "RCI",
    "TECK-B.TO": "TECK",
    "TECK.B.TO": "TECK",
    "BIP-UN.TO": "BIP",
    "BEP-UN.TO": "BEP",
    "ABX.TO": "GOLD",
    "K.TO": "KGC",
    "BB.TO": "BB",
    "LSPD.TO": "LSPD",
    "CLS.TO": "CLS",
    "GIL.TO": "GIL",
    "DOO.TO": "DOOO",
    "GOOS.TO": "GOOS",
    "TFII.TO": "TFII",
    "STN.TO": "STN",
    "FSV.TO": "FSV",
    "CIGI.TO": "CIGI",
    "PAAS.TO": "PAAS",
    "GFL.TO": "GFL",
    "BHC.TO": "BHC",
    "NVO.CO": "NVO",
    "ASML.AS": "ASML",
    "SAP.DE": "SAP",
    "AZN.L": "AZN",
    "SHEL.L": "SHEL",
    "BP.L": "BP",
    "HSBA.L": "HSBC",
    "ULVR.L": "UL",
    "GSK.L": "GSK",
    "RIO.L": "RIO",
    "BHP.AX": "BHP",
}


def _company_name_tokens(name: str) -> set[str]:
    import re as _re
    cleaned = _re.sub(r"[^a-z0-9\s]+", " ", (name or "").lower())
    stop = {
        "inc", "incorporated", "corp", "corporation", "ltd", "limited", "co", "company",
        "plc", "nv", "sa", "ag", "se", "group", "holdings", "holding", "the", "of", "and",
        "class", "common", "shares", "adr", "ads", "new", "international", "intl",
    }
    return {t for t in cleaned.split() if len(t) > 1 and t not in stop}


class SecEdgarProvider(FundamentalsMaProvider):
    provider_name = "sec_edgar"

    def __init__(self, warehouse: WarehouseManager, market_provider: YFinanceMarketDerivativesProvider) -> None:
        self.warehouse = warehouse
        self.market_provider = market_provider
        self._ticker_to_cik: dict[str, tuple[str, str]] = {}
        self._last_req_ts = 0.0
        self._lock = threading.Lock()

    def _sec_get(self, url: str, params: dict[str, Any] | None = None) -> requests.Response:
        # Strict < 8 req/s SEC fair-access rate limiting (thread-safe)
        with self._lock:
            elapsed = time.monotonic() - self._last_req_ts
            if elapsed < 0.14:
                time.sleep(0.14 - elapsed)
            self._last_req_ts = time.monotonic()
        headers = {
            "User-Agent": get_settings().sec_user_agent,
            "Accept-Encoding": "gzip, deflate",
        }
        resp = requests.get(url, params=params, headers=headers, timeout=16)
        resp.raise_for_status()
        return resp

    def _ensure_ticker_map_loaded(self) -> None:
        with self._lock:
            if self._ticker_to_cik:
                return
            cached = self.warehouse.get_snapshot("sec:company_tickers_map")
            if cached is not None and cached[1] <= 86400 * 7 and isinstance(cached[0], dict):
                self._ticker_to_cik = {
                    k: (v[0], v[1]) for k, v in cached[0].items() if isinstance(v, list) and len(v) == 2
                }
                if self._ticker_to_cik:
                    return
        try:
            resp = self._sec_get("https://www.sec.gov/files/company_tickers.json")
            payload = resp.json()
            built: dict[str, tuple[str, str]] = {}
            for entry in payload.values():
                tkr = str(entry.get("ticker", "")).upper()
                cik = str(entry.get("cik_str", "")).zfill(10)
                title = str(entry.get("title", tkr))
                if tkr:
                    built[tkr] = (cik, title)
            if built:
                with self._lock:
                    self._ticker_to_cik = built
                self.warehouse.put_snapshot(
                    "sec:company_tickers_map",
                    {k: [v[0], v[1]] for k, v in built.items()},
                )
        except Exception:
            pass

    def resolve_cik(self, symbol: str) -> tuple[str | None, str | None]:
        raw = symbol.strip().upper()
        self._ensure_ticker_map_loaded()

        # 1. Exact US ticker or US share class (e.g. BRK.B -> BRK-B)
        direct_sym = raw.replace(".", "-")
        with self._lock:
            if direct_sym in self._ticker_to_cik:
                return self._ticker_to_cik[direct_sym]
            if raw in self._ticker_to_cik:
                return self._ticker_to_cik[raw]

        # 2. Verified Canadian TSX / International dual-listed SEC alias (e.g. SHOP.TO -> SHOP, CNR.TO -> CNI)
        aliased = _VERIFIED_DUAL_LISTED_SEC_MAP.get(raw)
        if aliased:
            with self._lock:
                hit = self._ticker_to_cik.get(aliased)
                if hit:
                    return hit

        # 3. Safe company-name-verified lookup for any other suffixed international ticker (e.g. XYZ.TO)
        # Checks DuckDB cache first so yfinance is never called repeatedly for non-SEC stocks like DOL.TO
        if _INTL_SUFFIX_RE.search(raw):
            alias_ckey = f"sec:intl_cik_resolve:v1:{raw}"
            cached_alias = self.warehouse.get_snapshot(alias_ckey)
            if cached_alias is not None and cached_alias[1] <= 86400 * 14 and isinstance(cached_alias[0], dict):
                c_cik = cached_alias[0].get("cik")
                c_name = cached_alias[0].get("name")
                return (c_cik, c_name)

            resolved: tuple[str | None, str | None] = (None, None)
            try:
                info = yf.Ticker(raw).info or {}
                yf_name = str(info.get("longName") or info.get("shortName") or "").strip()
                yf_toks = _company_name_tokens(yf_name)
                if yf_toks:
                    base = _INTL_SUFFIX_RE.sub("", raw)
                    base_clean = base.split("-")[0].split(".")[0]
                    with self._lock:
                        # First check stripped base ticker if company names genuinely match
                        for cand in (base, base_clean):
                            hit = self._ticker_to_cik.get(cand)
                            if hit:
                                sec_toks = _company_name_tokens(hit[1])
                                if sec_toks and len(yf_toks & sec_toks) >= 1 and (
                                    len(yf_toks & sec_toks) / min(len(yf_toks), len(sec_toks)) >= 0.5
                                ):
                                    resolved = hit
                                    break
                        # Otherwise search exact strong company-name match across SEC issuers (catches different US ticker!)
                        if not resolved[0] and len(yf_toks) >= 2:
                            best_score = 0.0
                            for _tkr, (c_cik, c_title) in self._ticker_to_cik.items():
                                sec_toks = _company_name_tokens(c_title)
                                if not sec_toks:
                                    continue
                                inter = len(yf_toks & sec_toks)
                                union = len(yf_toks | sec_toks)
                                sim = inter / union if union else 0.0
                                if inter >= 2 and sim >= 0.72 and sim > best_score:
                                    best_score = sim
                                    resolved = (c_cik, c_title)
            except Exception:
                pass
            self.warehouse.put_snapshot(alias_ckey, {"cik": resolved[0], "name": resolved[1]})
            return resolved

        return (None, None)

    def _archive_sec_statements_to_duckdb(self, symbol: str, parsed: dict[str, Any]) -> None:
        """Persist up to 20+ years of annual 10-K & quarterly 10-Q SEC metrics into DuckDB for backtesting."""
        cik = str(parsed.get("cik") or "")
        rows: list[dict[str, Any]] = []
        for freq_key, default_fp, default_form in (("annual", "FY", "10-K"), ("quarterly", "Q", "10-Q")):
            freq_block = parsed.get(freq_key) or {}
            for stmt_key in ("income", "balance", "cashflow"):
                mat = freq_block.get(stmt_key) or {}
                p_meta = mat.get("period_meta") or {}
                for row in mat.get("rows", []):
                    metric = str(row.get("key") or "")
                    vals = row.get("values") or {}
                    for p_end, val in vals.items():
                        if val is None:
                            continue
                        meta = p_meta.get(p_end) or {}
                        fp_code = str(meta.get("fp") or default_fp)
                        if freq_key == "quarterly" and fp_code == "FY":
                            fp_code = "Q4"
                        rows.append(
                            {
                                "symbol": symbol,
                                "cik": cik,
                                "period_end": p_end,
                                "fiscal_period": fp_code,
                                "form_type": str(meta.get("form") or default_form),
                                "metric": metric,
                                "value": float(val),
                            }
                        )
        if not rows:
            return
        df = pd.DataFrame(rows).drop_duplicates(subset=["symbol", "period_end", "fiscal_period", "metric"], keep="last")
        try:
            with self.warehouse.connection() as con:
                con.register("incoming_sec_facts", df)
                con.execute(
                    """
                    INSERT OR REPLACE INTO fundamental_facts
                    SELECT symbol, cik, CAST(period_end AS DATE), fiscal_period, form_type, metric, value
                    FROM incoming_sec_facts
                    """
                )
                con.unregister("incoming_sec_facts")
        except Exception:
            pass

    def fetch_full_sec_3_statements(
        self,
        symbol: str,
        max_periods: int = 25,
        max_quarterly_periods: int = 100,
    ) -> dict[str, Any] | None:
        """Pull full audited 10-K Annual (up to 25Y) & 10-Q Standalone (up to 100Q) 3-Statements from SEC EDGAR XBRL."""
        sym = symbol.upper()
        cik, sec_name = self.resolve_cik(sym)
        if not cik:
            return None
        try:
            resp = self._sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json")
            raw = resp.json()
            parsed = parse_sec_companyfacts_3_statements(
                raw, max_periods=max_periods, max_quarterly_periods=max_quarterly_periods
            )
            parsed["symbol"] = sym
            if not parsed.get("entity_name") and sec_name:
                parsed["entity_name"] = sec_name
            self._archive_sec_statements_to_duckdb(sym, parsed)
            return parsed
        except Exception:
            return None

    def _extract_xbrl_series(
        self,
        us_gaap: dict[str, Any],
        candidates: list[str],
        annual_only: bool,
    ) -> dict[str, float]:
        out: dict[str, float] = {}
        target_forms = {"10-K", "20-F"} if annual_only else {"10-Q", "10-K"}
        for concept in candidates:
            node = us_gaap.get(concept)
            if not node:
                continue
            units = node.get("units", {})
            usd_entries = units.get("USD", [])
            if not usd_entries:
                continue
            for row in usd_entries:
                form = row.get("form", "")
                if form not in target_forms:
                    continue
                fp = str(row.get("fp", ""))
                if annual_only and fp != "FY":
                    continue
                end_dt = str(row.get("end", ""))
                start_dt = str(row.get("start", ""))
                # For income/cash-flow duration facts in annual mode, ensure ~full-year span (~300+ days)
                if start_dt and end_dt:
                    days = (pd.to_datetime(end_dt) - pd.to_datetime(start_dt)).days
                    if annual_only and days < 300:
                        continue
                    if not annual_only and not (70 <= days <= 115):
                        continue
                val = row.get("val")
                if end_dt and val is not None:
                    out[end_dt] = float(val)
            if len(out) >= 3:
                break
        return out

    def fetch_company_fundamentals(self, symbol: str) -> dict[str, Any]:
        sym = symbol.upper()
        cik, sec_name = self.resolve_cik(sym)

        # Market & Valuation Overview via yfinance info
        profile: dict[str, Any] = {
            "symbol": sym,
            "name": sec_name or sym,
            "cik": cik,
            "sector": None,
            "industry": None,
            "market_cap": None,
            "enterprise_value": None,
            "trailing_pe": None,
            "forward_pe": None,
            "ev_to_ebitda": None,
            "price_to_sales": None,
            "price_to_book": None,
            "profit_margin": None,
            "operating_margin": None,
            "roe": None,
            "dividend_yield": None,
            "beta": None,
            "summary": None,
        }
        try:
            def _fnum(v: Any) -> float | None:
                if v is None or isinstance(v, bool):
                    return None
                try:
                    fv = float(v)
                    return fv if math.isfinite(fv) else None
                except (TypeError, ValueError):
                    return None

            info = yf.Ticker(sym).info or {}
            profile.update(
                {
                    "name": info.get("longName") or info.get("shortName") or sec_name or sym,
                    "sector": info.get("sector"),
                    "industry": info.get("industry"),
                    "market_cap": _fnum(info.get("marketCap")),
                    "enterprise_value": _fnum(info.get("enterpriseValue")),
                    "trailing_pe": _fnum(info.get("trailingPE")),
                    "forward_pe": _fnum(info.get("forwardPE")),
                    "ev_to_ebitda": _fnum(info.get("enterpriseToEbitda")),
                    "price_to_sales": _fnum(info.get("priceToSalesTrailing12Months")),
                    "price_to_book": _fnum(info.get("priceToBook")),
                    "profit_margin": _fnum(info.get("profitMargins")),
                    "operating_margin": _fnum(info.get("operatingMargins")),
                    "roe": _fnum(info.get("returnOnEquity")),
                    "dividend_yield": _fnum(info.get("dividendYield")),
                    "beta": _fnum(info.get("beta")),
                    "summary": info.get("longBusinessSummary"),
                }
            )
        except Exception:
            pass

        annual_rows: list[dict[str, Any]] = []
        quarterly_rows: list[dict[str, Any]] = []

        if cik:
            try:
                resp = self._sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json")
                us_gaap = resp.json().get("facts", {}).get("us-gaap", {})
                if us_gaap:
                    annual_rows = self._assemble_statement_table(sym, cik, us_gaap, annual_only=True)
                    quarterly_rows = self._assemble_statement_table(sym, cik, us_gaap, annual_only=False)
            except Exception:
                pass

        return {
            "profile": profile,
            "annual_statements": annual_rows,
            "quarterly_statements": quarterly_rows,
        }

    def _assemble_statement_table(
        self,
        symbol: str,
        cik: str,
        us_gaap: dict[str, Any],
        annual_only: bool,
    ) -> list[dict[str, Any]]:
        metric_maps: dict[str, dict[str, float]] = {}
        for metric_key, concepts in XBRL_CONCEPT_CANDIDATES.items():
            metric_maps[metric_key] = self._extract_xbrl_series(us_gaap, concepts, annual_only=annual_only)

        periods = sorted(
            set().union(*[set(m.keys()) for m in metric_maps.values()]),
        )[-8:]

        rows: list[dict[str, Any]] = []
        db_records = []
        fp_tag = "FY" if annual_only else "Q"
        form_tag = "10-K" if annual_only else "10-Q"

        for p in periods:
            rev = metric_maps["revenue"].get(p)
            op_inc = metric_maps["operating_income"].get(p)
            net_inc = metric_maps["net_income"].get(p)
            ocf = metric_maps["operating_cash_flow"].get(p)
            capex = metric_maps["capex"].get(p)
            fcf = (ocf - abs(capex)) if (ocf is not None and capex is not None) else ocf

            row = {
                "period_end": p,
                "revenue_m": round(rev / 1e6, 1) if rev is not None else None,
                "operating_income_m": round(op_inc / 1e6, 1) if op_inc is not None else None,
                "net_income_m": round(net_inc / 1e6, 1) if net_inc is not None else None,
                "operating_margin_pct": round((op_inc / rev) * 100.0, 2) if (rev and op_inc is not None) else None,
                "net_margin_pct": round((net_inc / rev) * 100.0, 2) if (rev and net_inc is not None) else None,
                "cash_m": round(metric_maps["cash_and_equiv"][p] / 1e6, 1)
                if p in metric_maps["cash_and_equiv"]
                else None,
                "total_assets_m": round(metric_maps["total_assets"][p] / 1e6, 1)
                if p in metric_maps["total_assets"]
                else None,
                "long_term_debt_m": round(metric_maps["long_term_debt"][p] / 1e6, 1)
                if p in metric_maps["long_term_debt"]
                else None,
                "equity_m": round(metric_maps["stockholders_equity"][p] / 1e6, 1)
                if p in metric_maps["stockholders_equity"]
                else None,
                "operating_cf_m": round(ocf / 1e6, 1) if ocf is not None else None,
                "capex_m": round(abs(capex) / 1e6, 1) if capex is not None else None,
                "free_cf_m": round(fcf / 1e6, 1) if fcf is not None else None,
            }
            rows.append(row)
            for k, v in row.items():
                if k != "period_end" and v is not None:
                    db_records.append((symbol, cik, p, fp_tag, form_tag, k, float(v)))

        if db_records:
            with self.warehouse.connection() as con:
                con.executemany(
                    """
                    INSERT OR REPLACE INTO fundamental_facts
                    (symbol, cik, period_end, fiscal_period, form_type, metric, value)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    db_records,
                )
        return rows

    def fetch_ma_filings(self, limit: int = 40) -> list[dict[str, Any]]:
        """Pull live M&A, Tender Offer, Merger Proxy, and Activist 13D filings from SEC EDGAR EFTS JSON + Atom."""
        collected: list[dict[str, Any]] = []
        if self.warehouse.is_synced_within("sec:ma_filings", 600):
            with self.warehouse.connection() as con:
                cached_rows = con.execute(
                    """
                    SELECT accession_no, filed_ts, cik, ticker, company_name, form_type, deal_category, headline, filing_url
                    FROM ma_deals_and_filings
                    ORDER BY filed_ts DESC
                    LIMIT ?
                    """,
                    [limit],
                ).fetchall()
            if cached_rows:
                return [
                    {
                        "accession_no": r[0],
                        "filed_ts": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
                        "cik": r[2],
                        "ticker": r[3],
                        "company_name": r[4],
                        "form_type": r[5],
                        "deal_category": r[6],
                        "headline": r[7],
                        "filing_url": r[8],
                    }
                    for r in cached_rows
                ]
        cat_map = {
            "DEFM14A": "MERGER_PROXY",
            "PREM14A": "MERGER_PROXY",
            "S-4": "MERGER_REGISTRATION",
            "S-4/A": "MERGER_REGISTRATION",
            "SC TO-T": "TENDER_OFFER",
            "SC 13D": "ACTIVIST_STAKE",
            "SC 13D/A": "ACTIVIST_STAKE",
        }

        # Primary: SEC EDGAR EFTS Search JSON API
        try:
            resp = self._sec_get(
                "https://efts.sec.gov/LATEST/search-index",
                params={"forms": "DEFM14A,PREM14A,S-4,SC TO-T,SC 13D"},
            )
            hits = resp.json().get("hits", {}).get("hits", [])
            for h in hits[:limit]:
                src = h.get("_source", {})
                form_code = str(src.get("form", "S-4")).strip()
                ciks = src.get("ciks") or []
                cik_val = str(ciks[0]).zfill(10) if ciks else ""
                names = src.get("display_names") or []
                comp_name = str(names[0]) if names else "SEC Filer"
                adsh = str(src.get("adsh") or h.get("_id") or "").split(":")[0]
                file_date = str(src.get("file_date") or datetime.now(timezone.utc).date().isoformat())
                cik_num = cik_val.lstrip("0") or "0"
                adsh_clean = adsh.replace("-", "")
                url = (
                    f"https://www.sec.gov/Archives/edgar/data/{cik_num}/{adsh_clean}/{adsh}-index.htm"
                    if cik_val and adsh
                    else "https://www.sec.gov/edgar/searchedgar/companysearch"
                )
                collected.append(
                    {
                        "accession_no": (adsh or f"{form_code}-{comp_name}")[:64],
                        "filed_ts": f"{file_date}T13:00:00",
                        "cik": cik_val,
                        "ticker": "",
                        "company_name": comp_name,
                        "form_type": form_code,
                        "deal_category": cat_map.get(form_code, "CORPORATE_CONTROL"),
                        "headline": f"{form_code} — {comp_name}",
                        "filing_url": url,
                    }
                )
        except Exception:
            pass

        # Fallback: SEC EDGAR Atom XML feed if EFTS returned empty
        if not collected:
            ma_forms = [
                ("DEFM14A", "MERGER_PROXY"),
                ("S-4", "MERGER_REGISTRATION"),
                ("SC TO-T", "TENDER_OFFER"),
                ("SC 13D", "ACTIVIST_STAKE"),
            ]
            atom_ns = {"atom": "http://www.w3.org/2005/Atom"}
            for form_code, category in ma_forms:
                try:
                    resp = self._sec_get(
                        "https://www.sec.gov/cgi-bin/browse-edgar",
                        params={
                            "action": "getcurrent",
                            "type": form_code,
                            "owner": "include",
                            "count": "12",
                            "output": "atom",
                        },
                    )
                    root = ET.fromstring(resp.text)
                    for entry in root.findall("atom:entry", atom_ns):
                        title = (entry.findtext("atom:title", default="", namespaces=atom_ns) or "").strip()
                        updated = (entry.findtext("atom:updated", default="", namespaces=atom_ns) or "").strip()
                        entry_id = (entry.findtext("atom:id", default="", namespaces=atom_ns) or "").strip()
                        link_el = entry.find("atom:link", atom_ns)
                        href = link_el.attrib.get("href", "") if link_el is not None else ""
                        accession = entry_id.split("=")[-1] if "=" in entry_id else f"{form_code}-{hash(title)}"
                        comp_part = title.split(" - ", 1)[-1] if " - " in title else title
                        comp_name = comp_part.split(" (")[0].strip()
                        filed_dt = (
                            pd.to_datetime(updated, utc=True).tz_localize(None)
                            if updated
                            else datetime.now(timezone.utc).replace(tzinfo=None)
                        )
                        collected.append(
                            {
                                "accession_no": accession[:64],
                                "filed_ts": filed_dt.isoformat(),
                                "cik": "",
                                "ticker": "",
                                "company_name": comp_name,
                                "form_type": form_code,
                                "deal_category": category,
                                "headline": title,
                                "filing_url": href or "https://www.sec.gov/edgar/searchedgar/companysearch",
                            }
                        )
                except Exception:
                    continue

        if collected:
            with self.warehouse.connection() as con:
                for item in collected:
                    con.execute(
                        """
                        INSERT OR REPLACE INTO ma_deals_and_filings
                        (accession_no, filed_ts, cik, ticker, company_name, form_type, deal_category, headline, filing_url)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        [
                            item["accession_no"],
                            item["filed_ts"],
                            item["cik"],
                            item["ticker"],
                            item["company_name"],
                            item["form_type"],
                            item["deal_category"],
                            item["headline"],
                            item["filing_url"],
                        ],
                    )
        self.warehouse.mark_synced("sec:ma_filings")

        with self.warehouse.connection() as con:
            rows = con.execute(
                """
                SELECT accession_no, filed_ts, cik, ticker, company_name, form_type, deal_category, headline, filing_url
                FROM ma_deals_and_filings
                ORDER BY filed_ts DESC
                LIMIT ?
                """,
                [limit],
            ).fetchall()

        return [
            {
                "accession_no": r[0],
                "filed_ts": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
                "cik": r[2],
                "ticker": r[3],
                "company_name": r[4],
                "form_type": r[5],
                "deal_category": r[6],
                "headline": r[7],
                "filing_url": r[8],
            }
            for r in rows
        ]

    def get_merger_arb_table(self) -> list[dict[str, Any]]:
        """Computes live Merger Arbitrage Gross Spread % and Annualized IRR against live market quotes."""
        with self.warehouse.connection() as con:
            deals = con.execute(
                """
                SELECT deal_id, target_ticker, target_name, acquirer_ticker, acquirer_name,
                       deal_type, cash_per_share, stock_ratio, announced_date, expected_close_date,
                       status, notes
                FROM merger_arb_deals
                ORDER BY expected_close_date ASC
                """
            ).fetchall()

        tickers = set()
        for d in deals:
            tickers.add(d[1])
            if d[3] and d[3] != "PRIVATE":
                tickers.add(d[3])

        quote_map = {q["symbol"]: q["price"] for q in self.market_provider.fetch_watchlist_quotes(list(tickers))}
        today = date.today()
        results: list[dict[str, Any]] = []

        for d in deals:
            (
                deal_id,
                tgt_sym,
                tgt_name,
                acq_sym,
                acq_name,
                deal_type,
                cash_part,
                stock_ratio,
                ann_dt,
                close_dt,
                status,
                notes,
            ) = d
            tgt_px = quote_map.get(tgt_sym)
            acq_px = quote_map.get(acq_sym) if acq_sym != "PRIVATE" else None
            implied_offer = float(cash_part) + (float(stock_ratio) * float(acq_px) if acq_px else 0.0)

            gross_spread_pct = None
            annualized_irr_pct = None
            days_to_close = max(1, (pd.to_datetime(close_dt).date() - today).days)

            if tgt_px and tgt_px > 0 and implied_offer > 0:
                gross_spread = (implied_offer - tgt_px) / tgt_px
                gross_spread_pct = round(gross_spread * 100.0, 2)
                if gross_spread > -0.95:
                    try:
                        base = min(max(1.0 + gross_spread, 0.05), 10.0)
                        irr = (base ** (365.0 / max(days_to_close, 14)) - 1.0) * 100.0
                        if math.isfinite(irr):
                            annualized_irr_pct = round(float(min(max(irr, -99.0), 250.0)), 2)
                    except OverflowError:
                        annualized_irr_pct = 250.0

            results.append(
                {
                    "deal_id": deal_id,
                    "target_ticker": tgt_sym,
                    "target_name": tgt_name,
                    "target_price": tgt_px,
                    "acquirer_ticker": acq_sym,
                    "acquirer_name": acq_name,
                    "acquirer_price": acq_px,
                    "deal_type": deal_type,
                    "cash_per_share": float(cash_part),
                    "stock_ratio": float(stock_ratio),
                    "implied_offer_price": round(implied_offer, 2),
                    "gross_spread_pct": gross_spread_pct,
                    "annualized_irr_pct": annualized_irr_pct,
                    "days_to_close": days_to_close,
                    "announced_date": str(ann_dt),
                    "expected_close_date": str(close_dt),
                    "status": status,
                    "notes": notes,
                }
            )
        return results
