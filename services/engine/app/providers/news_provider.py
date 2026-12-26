"""Real-Time Financial News Wire, Federal Reserve Releases & Research Notes Provider."""

from __future__ import annotations

import hashlib
import uuid
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any

import requests
import yfinance as yf

from app.config import get_settings
from app.db.warehouse import WarehouseManager
from app.providers.base import NewsResearchProvider


PUBLIC_RSS_FEEDS: list[tuple[str, str, str]] = [
    ("Federal Reserve", "https://www.federalreserve.gov/feeds/press_monetary.xml", "FED"),
    ("Federal Reserve All", "https://www.federalreserve.gov/feeds/press_all.xml", "FED"),
    ("CNBC Economy", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258", "MACRO"),
    ("CNBC Markets", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664", "MARKETS"),
    ("MarketWatch Top", "https://feeds.content.dowjones.io/public/rss/mw_topstories", "MARKETS"),
]

TAG_KEYWORDS: dict[str, tuple[str, ...]] = {
    "FED": ("fed", "fomc", "powell", "rate cut", "rate hike", "monetary policy", "central bank", "dot plot"),
    "INFLATION": ("cpi", "ppi", "pce", "inflation", "disinflation", "consumer price", "producer price"),
    "LABOR_PMI": ("payroll", "jobs", "unemployment", "pmi", "manufacturing", "ism", "jobless"),
    "RATES_CREDIT": ("treasury", "yield", "bond", "credit", "spread", "high yield", "default", "debt"),
    "M&A": ("merger", "acquire", "acquisition", "buyout", "takeover", "deal", "tender offer", "activist"),
    "DERIVATIVES": ("options", "vix", "volatility", "gamma", "futures", "hedging"),
    "EARNINGS": ("earnings", "eps", "guidance", "revenue", "quarter", "10-q", "10-k"),
}

BULLISH_WORDS = ("beat", "surge", "rally", "upgrade", "cut rates", "cooling inflation", "record high", "growth")
BEARISH_WORDS = ("miss", "plunge", "selloff", "downgrade", "default", "hot inflation", "recession", "tariff", "slump")


def classify_headline(headline: str, summary: str = "", default_tag: str = "MARKETS") -> tuple[list[str], str]:
    text = f"{headline} {summary}".lower()
    tags: list[str] = []
    for tag, words in TAG_KEYWORDS.items():
        if any(w in text for w in words):
            tags.append(tag)
    if not tags:
        tags.append(default_tag)

    bull = sum(1 for w in BULLISH_WORDS if w in text)
    bear = sum(1 for w in BEARISH_WORDS if w in text)
    sentiment = "BULLISH" if bull > bear else ("BEARISH" if bear > bull else "NEUTRAL")
    return tags, sentiment


class MultiSourceNewsProvider(NewsResearchProvider):
    provider_name = "multi_rss_wire"

    def __init__(self, warehouse: WarehouseManager) -> None:
        self.warehouse = warehouse
        self.http = requests.Session()
        self.http.headers.update({"User-Agent": "OpenTerminal/1.0"})

    def _parse_pub_date(self, raw: str) -> datetime:
        if not raw:
            return datetime.now(timezone.utc).replace(tzinfo=None)
        try:
            dt = parsedate_to_datetime(raw)
            return dt.astimezone(timezone.utc).replace(tzinfo=None)
        except Exception:
            try:
                return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(timezone.utc).replace(tzinfo=None)
            except Exception:
                return datetime.now(timezone.utc).replace(tzinfo=None)

    def _sync_rss_feeds(self) -> None:
        if self.warehouse.is_synced_within("news:rss", 300):
            return

        def _fetch_one(spec: tuple[str, str, str]) -> list[tuple[Any, ...]]:
            source_name, url, default_tag = spec
            out: list[tuple[Any, ...]] = []
            try:
                resp = requests.get(url, headers={"User-Agent": "OpenTerminal/2.0"}, timeout=4)
                resp.raise_for_status()
                root = ET.fromstring(resp.content)
                for item in root.findall(".//item")[:18]:
                    title = (item.findtext("title") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    desc = (item.findtext("description") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    if not title or not link:
                        continue
                    tags, sentiment = classify_headline(title, desc, default_tag)
                    item_id = hashlib.sha1(f"{source_name}:{link}".encode("utf-8")).hexdigest()[:20]
                    out.append(
                        (
                            item_id,
                            self._parse_pub_date(pub),
                            source_name,
                            title,
                            desc[:380],
                            link,
                            "",
                            ",".join(tags),
                            sentiment,
                        )
                    )
            except Exception:
                pass
            return out

        items_to_save: list[tuple[Any, ...]] = []
        with ThreadPoolExecutor(max_workers=len(PUBLIC_RSS_FEEDS)) as pool:
            for batch in pool.map(_fetch_one, PUBLIC_RSS_FEEDS):
                items_to_save.extend(batch)

        if items_to_save:
            with self.warehouse.connection() as con:
                con.executemany(
                    """
                    INSERT OR REPLACE INTO news_items
                    (item_id, published_ts, source, headline, summary, url, tickers_csv, tags_csv, sentiment)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    items_to_save,
                )
        self.warehouse.mark_synced("news:rss")

    def _sync_symbol_news(self, symbol: str) -> None:
        sym = symbol.upper()
        if self.warehouse.is_synced_within(f"news:sym:{sym}", 300):
            return
        settings = get_settings()
        rows = []

        # Optional Finnhub company news upgrade if key configured
        if settings.finnhub_api_key:
            try:
                today = datetime.now(timezone.utc).date()
                from_dt = today - timedelta(days=14)
                resp = self.http.get(
                    "https://finnhub.io/api/v1/company-news",
                    params={
                        "symbol": sym,
                        "from": from_dt.isoformat(),
                        "to": today.isoformat(),
                        "token": settings.finnhub_api_key,
                    },
                    timeout=8,
                )
                if resp.ok:
                    for art in resp.json()[:20]:
                        hl = art.get("headline", "")
                        url = art.get("url", "")
                        if not hl:
                            continue
                        tags, sent = classify_headline(hl, art.get("summary", ""), "COMPANY")
                        ts = datetime.fromtimestamp(art.get("datetime", 0), tz=timezone.utc).replace(tzinfo=None)
                        iid = hashlib.sha1(f"fh:{sym}:{hl}".encode("utf-8")).hexdigest()[:20]
                        rows.append(
                            (iid, ts, art.get("source", "Finnhub"), hl, art.get("summary", "")[:380], url, sym, ",".join(tags), sent)
                        )
            except Exception:
                pass

        # Optional Alpha Vantage News & Sentiment upgrade when ALPHA_VANTAGE_API_KEY is saved
        if settings.alpha_vantage_api_key:
            try:
                resp = self.http.get(
                    "https://www.alphavantage.co/query",
                    params={
                        "function": "NEWS_SENTIMENT",
                        "tickers": sym,
                        "limit": 15,
                        "apikey": settings.alpha_vantage_api_key,
                    },
                    timeout=5,
                )
                if resp.ok:
                    for art in resp.json().get("feed", [])[:15]:
                        hl = str(art.get("title") or "").strip()
                        if not hl:
                            continue
                        raw_sent = str(art.get("overall_sentiment_label") or "").upper()
                        tags, heuristic_sent = classify_headline(hl, str(art.get("summary") or ""), "COMPANY")
                        sent = (
                            "BULLISH"
                            if "BULLISH" in raw_sent
                            else ("BEARISH" if "BEARISH" in raw_sent else heuristic_sent)
                        )
                        tp = str(art.get("time_published") or "")
                        try:
                            ts = datetime.strptime(tp[:15], "%Y%m%dT%H%M%S")
                        except Exception:
                            ts = datetime.now(timezone.utc).replace(tzinfo=None)
                        iid = hashlib.sha1(f"av:{sym}:{hl}".encode("utf-8")).hexdigest()[:20]
                        rows.append(
                            (
                                iid,
                                ts,
                                str(art.get("source") or "Alpha Vantage"),
                                hl,
                                str(art.get("summary") or "")[:380],
                                str(art.get("url") or "https://www.alphavantage.co"),
                                sym,
                                ",".join(tags),
                                sent,
                            )
                        )
            except Exception:
                pass

        # Optional Massive (formerly Polygon.io) reference news upgrade when MASSIVE_API_KEY is saved
        if settings.massive_api_key:
            try:
                resp = self.http.get(
                    "https://api.polygon.io/v2/reference/news",
                    params={"ticker": sym, "limit": 15, "apiKey": settings.massive_api_key},
                    timeout=5,
                )
                if resp.ok:
                    for art in resp.json().get("results", [])[:15]:
                        hl = str(art.get("title") or "").strip()
                        if not hl:
                            continue
                        summary = str(art.get("description") or "")
                        tags, sent = classify_headline(hl, summary, "COMPANY")
                        ts = self._parse_pub_date(str(art.get("published_utc") or ""))
                        pub_name = str((art.get("publisher") or {}).get("name") or "Massive")
                        iid = hashlib.sha1(f"msv:{sym}:{hl}".encode("utf-8")).hexdigest()[:20]
                        rows.append(
                            (
                                iid,
                                ts,
                                pub_name,
                                hl,
                                summary[:380],
                                str(art.get("article_url") or "https://massive.com"),
                                sym,
                                ",".join(tags),
                                sent,
                            )
                        )
            except Exception:
                pass

        # Optional Financial Modeling Prep (FMP) company news upgrade when FMP_API_KEY is saved
        if settings.fmp_api_key:
            try:
                resp = self.http.get(
                    "https://financialmodelingprep.com/stable/news/stock",
                    params={"symbols": sym, "limit": 15, "apikey": settings.fmp_api_key},
                    timeout=5,
                )
                if resp.ok and isinstance(resp.json(), list):
                    for art in resp.json()[:15]:
                        hl = str(art.get("title") or "").strip()
                        if not hl:
                            continue
                        summary = str(art.get("text") or "")
                        tags, sent = classify_headline(hl, summary, "COMPANY")
                        ts = self._parse_pub_date(str(art.get("publishedDate") or ""))
                        iid = hashlib.sha1(f"fmp:{sym}:{hl}".encode("utf-8")).hexdigest()[:20]
                        rows.append(
                            (
                                iid,
                                ts,
                                str(art.get("site") or "FMP News"),
                                hl,
                                summary[:380],
                                str(art.get("url") or "https://financialmodelingprep.com"),
                                sym,
                                ",".join(tags),
                                sent,
                            )
                        )
            except Exception:
                pass

        # Zero-key yfinance ticker news
        try:
            yf_news = yf.Ticker(sym).news or []
            for entry in yf_news[:20]:
                content = entry.get("content", entry)
                hl = content.get("title", "")
                summary = content.get("summary", "") or ""
                pub_str = content.get("pubDate", "")
                canonical = content.get("canonicalUrl", {})
                url = canonical.get("url") if isinstance(canonical, dict) else entry.get("link", "https://finance.yahoo.com")
                provider = content.get("provider", {})
                src = provider.get("displayName", "Yahoo Finance") if isinstance(provider, dict) else "Yahoo Finance"
                if not hl:
                    continue
                tags, sent = classify_headline(hl, summary, "COMPANY")
                ts = self._parse_pub_date(pub_str)
                iid = hashlib.sha1(f"yf:{sym}:{hl}".encode("utf-8")).hexdigest()[:20]
                rows.append((iid, ts, src, hl, summary[:380], url or "https://finance.yahoo.com", sym, ",".join(tags), sent))
        except Exception:
            pass

        if rows:
            with self.warehouse.connection() as con:
                con.executemany(
                    """
                    INSERT OR REPLACE INTO news_items
                    (item_id, published_ts, source, headline, summary, url, tickers_csv, tags_csv, sentiment)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    rows,
                )
        self.warehouse.mark_synced(f"news:sym:{sym}")

    def fetch_news(
        self,
        symbol: str | None = None,
        category: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        if symbol:
            self._sync_symbol_news(symbol)
        else:
            self._sync_rss_feeds()

        clauses = []
        params: list[Any] = []
        safe_limit = max(1, min(int(limit), 200))
        if symbol:
            sym_u = symbol.strip().upper()
            if len(sym_u) >= 3:
                # Exact CSV ticker token OR bounded headline mention (prevents "F"/"A"/"V" matching every English headline)
                clauses.append("(',' || UPPER(tickers_csv) || ',' LIKE ? OR (' ' || UPPER(headline) || ' ') LIKE ?)")
                params.extend([f"%,{sym_u},%", f"% {sym_u} %"])
            else:
                clauses.append("(',' || UPPER(tickers_csv) || ',' LIKE ?)")
                params.append(f"%,{sym_u},%")
        if category and category != "ALL":
            clauses.append("(',' || UPPER(tags_csv) || ',' LIKE ?)")
            params.append(f"%,{category.upper()},%")

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(safe_limit)
        with self.warehouse.connection() as con:
            rows = con.execute(
                f"""
                SELECT item_id, published_ts, source, headline, summary, url, tickers_csv, tags_csv, sentiment
                FROM news_items
                {where_sql}
                ORDER BY published_ts DESC
                LIMIT ?
                """,
                params,
            ).fetchall()

        return [
            {
                "item_id": r[0],
                "published_ts": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
                "source": r[2],
                "headline": r[3],
                "summary": r[4],
                "url": r[5],
                "tickers": [t for t in (r[6] or "").split(",") if t],
                "tags": [t for t in (r[7] or "").split(",") if t],
                "sentiment": r[8],
            }
            for r in rows
        ]

    def list_notes(self, symbol: str | None = None) -> list[dict[str, Any]]:
        with self.warehouse.connection() as con:
            if symbol:
                rows = con.execute(
                    "SELECT note_id, created_ts, symbol, anchor_ts, title, body_md FROM research_notes WHERE symbol = ? ORDER BY created_ts DESC",
                    [symbol.upper()],
                ).fetchall()
            else:
                rows = con.execute(
                    "SELECT note_id, created_ts, symbol, anchor_ts, title, body_md FROM research_notes ORDER BY created_ts DESC LIMIT 100"
                ).fetchall()
        return [
            {
                "note_id": r[0],
                "created_ts": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
                "symbol": r[2],
                "anchor_ts": r[3].isoformat() if (r[3] and hasattr(r[3], "isoformat")) else (str(r[3]) if r[3] else None),
                "title": r[4],
                "body_md": r[5],
            }
            for r in rows
        ]

    def add_note(self, symbol: str, title: str, body_md: str, anchor_ts: str | None = None) -> dict[str, Any]:
        sym = (symbol or "").strip().upper()
        clean_title = (title or "").strip()
        if not sym:
            raise ValueError("Symbol is required for research notes.")
        if not clean_title:
            raise ValueError("Title cannot be empty.")
        nid = f"note-{uuid.uuid4().hex[:10]}"
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        anc = None
        if anchor_ts and str(anchor_ts).strip():
            try:
                anc = datetime.fromisoformat(str(anchor_ts).strip().replace("Z", "+00:00")).replace(tzinfo=None)
            except ValueError as exc:
                raise ValueError(f"Invalid anchor timestamp '{anchor_ts}'.") from exc
        with self.warehouse.connection() as con:
            con.execute(
                "INSERT INTO research_notes (note_id, created_ts, symbol, anchor_ts, title, body_md) VALUES (?, ?, ?, ?, ?, ?)",
                [nid, now, sym, anc, clean_title, body_md],
            )
        return {
            "note_id": nid,
            "created_ts": now.isoformat(),
            "symbol": sym,
            "anchor_ts": anc.isoformat() if anc else None,
            "title": clean_title,
            "body_md": body_md,
        }
