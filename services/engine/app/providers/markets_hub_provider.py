"""Fincept-Style Global Markets Hub Aggregator (Benchmarks, 10 Panels incl. Canada TSX, Movers, Volume & Custom Watchlists)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pandas as pd

from app.providers.fast_quotes import SHARED_FAST_QUOTES


BENCHMARK_TILES: list[tuple[str, str]] = [
    ("^GSPC", "S&P 500"),
    ("^NDX", "NASDAQ 100"),
    ("^DJI", "DOW"),
    ("^GSPTSE", "TSX COMP"),
    ("^VIX", "VIX"),
    ("^TNX", "US 10Y"),
    ("DX-Y.NYB", "DOLLAR"),
    ("GC=F", "GOLD"),
    ("CL=F", "WTI"),
    ("BTC-USD", "BITCOIN"),
]

# Each panel contains its full live screening pool (used for Default, Top Gainers/Losers & Top Volume modes)
MARKETS_PANELS: list[tuple[str, list[tuple[str, str]]]] = [
    (
        "STOCK INDICES",
        [
            ("^GSPC", "S&P 500"),
            ("^IXIC", "NASDAQ Composite"),
            ("^DJI", "Dow Jones Indus"),
            ("^RUT", "Russell 2000"),
            ("^GSPTSE", "S&P/TSX Composite"),
            ("^VIX", "CBOE Volatility"),
            ("^FTSE", "FTSE 100"),
            ("^GDAXI", "DAX 40"),
            ("^N225", "Nikkei 225"),
            ("^HSI", "Hang Seng Index"),
        ],
    ),
    (
        "UNITED STATES",
        [
            ("AAPL", "Apple Inc."),
            ("MSFT", "Microsoft Corp."),
            ("NVDA", "NVIDIA Corp."),
            ("GOOGL", "Alphabet Inc."),
            ("AMZN", "Amazon.com Inc."),
            ("META", "Meta Platforms"),
            ("TSLA", "Tesla Inc."),
            ("JPM", "JPMorgan Chase"),
            ("AVGO", "Broadcom Inc."),
            ("AMD", "AMD Inc."),
            ("PLTR", "Palantir Tech"),
            ("NFLX", "Netflix Inc."),
            ("ORCL", "Oracle Corp."),
            ("CRM", "Salesforce Inc."),
            ("LLY", "Eli Lilly & Co."),
            ("UNH", "UnitedHealth Grp"),
            ("XOM", "Exxon Mobil"),
            ("CVX", "Chevron Corp."),
            ("BAC", "Bank of America"),
            ("GS", "Goldman Sachs"),
            ("WMT", "Walmart Inc."),
            ("COST", "Costco Wholesale"),
            ("HD", "Home Depot"),
            ("DIS", "Walt Disney Co."),
            ("UBER", "Uber Tech"),
            ("INTC", "Intel Corp."),
            ("MU", "Micron Tech"),
            ("COIN", "Coinbase Global"),
        ],
    ),
    (
        "CANADA",
        [
            ("RY.TO", "Royal Bank of Canada"),
            ("TD.TO", "Toronto-Dominion Bank"),
            ("SHOP.TO", "Shopify Inc."),
            ("ENB.TO", "Enbridge Inc."),
            ("CNR.TO", "Canadian Nat. Railway"),
            ("BN.TO", "Brookfield Corp."),
            ("BMO.TO", "Bank of Montreal"),
            ("CNQ.TO", "Canadian Natural Res."),
            ("BNS.TO", "Bank of Nova Scotia"),
            ("SU.TO", "Suncor Energy"),
            ("CP.TO", "CP Kansas City"),
            ("CSU.TO", "Constellation Soft."),
            ("AEM.TO", "Agnico Eagle Mines"),
            ("ABX.TO", "Barrick Gold Corp."),
            ("ATD.TO", "Alimentation Couche-Tard"),
            ("MFC.TO", "Manulife Financial"),
            ("BCE.TO", "BCE Inc."),
            ("TRI.TO", "Thomson Reuters"),
            ("NTR.TO", "Nutrien Ltd."),
            ("WCN.TO", "Waste Connections"),
        ],
    ),
    (
        "FOREX",
        [
            ("EURUSD=X", "EUR/USD"),
            ("GBPUSD=X", "GBP/USD"),
            ("USDJPY=X", "USD/JPY"),
            ("USDCAD=X", "USD/CAD"),
            ("USDCHF=X", "USD/CHF"),
            ("AUDUSD=X", "AUD/USD"),
            ("NZDUSD=X", "NZD/USD"),
            ("DX-Y.NYB", "DXY Dollar Idx"),
        ],
    ),
    (
        "COMMODITIES",
        [
            ("GC=F", "Gold"),
            ("SI=F", "Silver"),
            ("PL=F", "Platinum"),
            ("HG=F", "Copper"),
            ("CL=F", "Crude Oil WTI"),
            ("BZ=F", "Brent Crude"),
            ("NG=F", "Natural Gas"),
            ("ZC=F", "Corn Futures"),
        ],
    ),
    (
        "BONDS & CREDIT",
        [
            ("^TNX", "US 10Y Yield"),
            ("^TYX", "US 30Y Yield"),
            ("^FVX", "US 5Y Yield"),
            ("^IRX", "13W Treasury Bill"),
            ("TLT", "20+ Yr Treasury ETF"),
            ("IEF", "7-10 Yr Treasury ETF"),
            ("HYG", "High Yield Credit ETF"),
            ("LQD", "Inv Grade Credit ETF"),
        ],
    ),
    (
        "ETFS",
        [
            ("SPY", "SPDR S&P 500"),
            ("QQQ", "Invesco QQQ"),
            ("IWM", "Russell 2000 ETF"),
            ("XIU.TO", "iShares S&P/TSX 60"),
            ("EEM", "Emerging Markets"),
            ("GLD", "SPDR Gold Trust"),
            ("XLK", "Technology Sector"),
            ("XLF", "Financials Sector"),
            ("XLE", "Energy Sector"),
            ("XLV", "Health Care Sector"),
        ],
    ),
    (
        "CRYPTOCURRENCIES",
        [
            ("BTC-USD", "Bitcoin USD"),
            ("ETH-USD", "Ethereum USD"),
            ("SOL-USD", "Solana USD"),
            ("BNB-USD", "BNB USD"),
            ("XRP-USD", "XRP USD"),
            ("ADA-USD", "Cardano USD"),
            ("DOGE-USD", "Dogecoin USD"),
            ("LINK-USD", "Chainlink USD"),
        ],
    ),
    (
        "CHINA & APAC",
        [
            ("BABA", "Alibaba Group"),
            ("PDD", "PDD Holdings"),
            ("JD", "JD.com Inc."),
            ("BIDU", "Baidu Inc."),
            ("NIO", "NIO Inc."),
            ("LI", "Li Auto Inc."),
            ("TSM", "Taiwan Semi ADR"),
            ("SONY", "Sony Group ADR"),
        ],
    ),
    (
        "FUTURES DESK",
        [
            ("ES=F", "E-Mini S&P 500"),
            ("NQ=F", "E-Mini Nasdaq"),
            ("YM=F", "Mini Dow"),
            ("RTY=F", "E-Mini Russell"),
            ("ZN=F", "10Y T-Note Fut"),
            ("ZB=F", "30Y T-Bond Fut"),
            ("ZT=F", "2Y T-Note Fut"),
            ("ZQ=F", "30D Fed Funds"),
        ],
    ),
]


KNOWN_SYMBOL_NAMES: dict[str, str] = {
    sym: name for _, rows in MARKETS_PANELS for sym, name in rows
}


def _extract_quote_from_frame(sym: str, sub: pd.DataFrame) -> dict[str, Any] | None:
    if sub is None or sub.empty:
        return None
    closes = [float(x) for x in sub["Close"].dropna().tail(7)]
    if not closes:
        return None
    last = closes[-1]
    prev = closes[-2] if len(closes) > 1 else last
    chg = last - prev
    chg_pct = (chg / prev * 100.0) if prev else 0.0
    avg5 = sum(closes[-5:]) / max(len(closes[-5:]), 1)
    ext_pct = ((last - avg5) / avg5 * 100.0) if avg5 else 0.0
    vol_series = sub["Volume"].dropna() if "Volume" in sub.columns else pd.Series(dtype=float)
    volume = float(vol_series.iloc[-1]) if not vol_series.empty else 0.0
    dollar_vol_m = round((last * volume) / 1e6, 2) if (volume > 0 and last > 0) else 0.0
    dec = 4 if "=X" in sym else (3 if sym in ("^TNX", "^TYX", "^FVX", "^IRX") else 2)
    return {
        "symbol": sym,
        "last": round(last, dec),
        "chg": round(chg, dec),
        "chg_pct": round(chg_pct, 2),
        "ext_pct": round(ext_pct, 2),
        "volume": round(volume, 0),
        "dollar_vol_m": dollar_vol_m,
        "trend_5d": [round(x, dec) for x in closes],
    }


class MarketsHubProvider:
    def __init__(self) -> None:
        self._cache: tuple[float, dict[str, Any]] | None = None

    def _batch_download_map(self, symbols: list[str], force: bool = False) -> dict[str, dict[str, Any]]:
        return SHARED_FAST_QUOTES.fetch_quotes_batch(symbols, force=force, range_str="1mo")

    def fetch_custom_panel_rows(self, symbols: list[str], max_symbols: int = 80, force: bool = False) -> list[dict[str, Any]]:
        """Fetch live quotes, volume, and 5D sparklines for user-selected Custom panel watchlists or Global Ticker Tape."""
        clean_syms = list(dict.fromkeys([s.strip().upper() for s in symbols if s and s.strip()]))[:max_symbols]
        if not clean_syms:
            return []
        qmap = self._batch_download_map(clean_syms, force=force)
        out: list[dict[str, Any]] = []
        for sym in clean_syms:
            q = qmap.get(sym)
            if q:
                out.append({**q, "name": KNOWN_SYMBOL_NAMES.get(sym, sym), "panel": "CUSTOM"})
        return out

    def get_markets_overview(self, force: bool = False) -> dict[str, Any]:
        now_ts = datetime.now(timezone.utc).timestamp()
        if not force and self._cache and (now_ts - self._cache[0]) < 90:
            return self._cache[1]

        all_syms = list(
            dict.fromkeys(
                [s for s, _ in BENCHMARK_TILES]
                + [s for _, rows in MARKETS_PANELS for s, _ in rows]
            )
        )

        quote_map = self._batch_download_map(all_syms, force=force)
        if not quote_map and self._cache:
            return self._cache[1]

        benchmarks = []
        for sym, label in BENCHMARK_TILES:
            q = quote_map.get(sym)
            if q:
                benchmarks.append({**q, "name": label})

        panels = []
        flat_items: list[dict[str, Any]] = []
        for title, items in MARKETS_PANELS:
            pool_rows = []
            for sym, name in items:
                q = quote_map.get(sym)
                if q:
                    entry = {**q, "name": name, "panel": title}
                    pool_rows.append(entry)
                    flat_items.append(entry)
            default_rows = pool_rows[:8]
            avg_chg = round(sum(r["chg_pct"] for r in pool_rows) / max(len(pool_rows), 1), 2) if pool_rows else 0.0
            panels.append(
                {
                    "title": title,
                    "avg_chg_pct": avg_chg,
                    "rows": default_rows,
                    "pool_rows": pool_rows,
                }
            )

        # Deduplicate for movers scanner
        uniq_items = list({item["symbol"]: item for item in flat_items}.values())
        gainers = sorted(uniq_items, key=lambda x: x["chg_pct"], reverse=True)[:14]
        losers = sorted(uniq_items, key=lambda x: x["chg_pct"])[:14]
        extended = sorted(uniq_items, key=lambda x: abs(x["ext_pct"]), reverse=True)[:14]

        advancers = sum(1 for x in uniq_items if x["chg_pct"] > 0)
        decliners = sum(1 for x in uniq_items if x["chg_pct"] < 0)

        payload = {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "total_quotes": len(uniq_items),
            "advancers": advancers,
            "decliners": decliners,
            "benchmarks": benchmarks,
            "panels": panels,
            "movers": {
                "gainers": gainers,
                "losers": losers,
                "extended": extended,
            },
        }
        self._cache = (now_ts, payload)
        return payload
