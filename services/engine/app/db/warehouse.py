"""DuckDB Point-in-Time Analytical Warehouse for OpenTerminal."""

from __future__ import annotations

import json
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import duckdb
import numpy as np
import pandas as pd


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS securities (
    symbol VARCHAR PRIMARY KEY,
    asset_class VARCHAR NOT NULL,
    name VARCHAR NOT NULL,
    cik VARCHAR,
    exchange VARCHAR,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ohlcv_bars (
    symbol VARCHAR NOT NULL,
    timeframe VARCHAR NOT NULL,
    ts TIMESTAMP NOT NULL,
    open DOUBLE NOT NULL,
    high DOUBLE NOT NULL,
    low DOUBLE NOT NULL,
    close DOUBLE NOT NULL,
    volume DOUBLE NOT NULL,
    PRIMARY KEY (symbol, timeframe, ts)
);

CREATE TABLE IF NOT EXISTS macro_series (
    series_id VARCHAR PRIMARY KEY,
    name VARCHAR NOT NULL,
    category VARCHAR NOT NULL,
    units VARCHAR NOT NULL,
    frequency VARCHAR NOT NULL,
    default_pub_lag_days INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS macro_observations (
    series_id VARCHAR NOT NULL,
    period_date DATE NOT NULL,
    effective_release_ts TIMESTAMP NOT NULL,
    value DOUBLE NOT NULL,
    yoy_pct DOUBLE,
    mom_pct DOUBLE,
    ann_3m_pct DOUBLE,
    zscore_2y DOUBLE,
    PRIMARY KEY (series_id, period_date)
);

CREATE TABLE IF NOT EXISTS fomc_events (
    event_date DATE PRIMARY KEY,
    effective_ts TIMESTAMP NOT NULL,
    decision_bps DOUBLE NOT NULL,
    target_upper DOUBLE NOT NULL,
    target_lower DOUBLE NOT NULL,
    action_type VARCHAR NOT NULL,
    label VARCHAR NOT NULL,
    summary VARCHAR
);

CREATE TABLE IF NOT EXISTS options_snapshots (
    underlying_symbol VARCHAR NOT NULL,
    snapshot_ts TIMESTAMP NOT NULL,
    expiration DATE NOT NULL,
    strike DOUBLE NOT NULL,
    option_type VARCHAR NOT NULL,
    bid DOUBLE,
    ask DOUBLE,
    last_price DOUBLE,
    implied_vol DOUBLE,
    open_interest BIGINT,
    volume BIGINT,
    delta DOUBLE,
    gamma DOUBLE,
    theta DOUBLE,
    vega DOUBLE,
    gex_notional DOUBLE,
    PRIMARY KEY (underlying_symbol, snapshot_ts, expiration, strike, option_type)
);

CREATE TABLE IF NOT EXISTS fundamental_facts (
    symbol VARCHAR NOT NULL,
    cik VARCHAR,
    period_end DATE NOT NULL,
    fiscal_period VARCHAR NOT NULL,
    form_type VARCHAR NOT NULL,
    metric VARCHAR NOT NULL,
    value DOUBLE NOT NULL,
    PRIMARY KEY (symbol, period_end, fiscal_period, metric)
);

CREATE TABLE IF NOT EXISTS ma_deals_and_filings (
    accession_no VARCHAR PRIMARY KEY,
    filed_ts TIMESTAMP NOT NULL,
    cik VARCHAR,
    ticker VARCHAR,
    company_name VARCHAR NOT NULL,
    form_type VARCHAR NOT NULL,
    deal_category VARCHAR NOT NULL,
    headline VARCHAR NOT NULL,
    filing_url VARCHAR NOT NULL,
    target_offer_price DOUBLE,
    acquirer_ticker VARCHAR,
    expected_close_date DATE
);

CREATE TABLE IF NOT EXISTS merger_arb_deals (
    deal_id VARCHAR PRIMARY KEY,
    target_ticker VARCHAR NOT NULL,
    target_name VARCHAR NOT NULL,
    acquirer_ticker VARCHAR NOT NULL,
    acquirer_name VARCHAR NOT NULL,
    deal_type VARCHAR NOT NULL,
    cash_per_share DOUBLE NOT NULL,
    stock_ratio DOUBLE NOT NULL,
    announced_date DATE NOT NULL,
    expected_close_date DATE NOT NULL,
    status VARCHAR NOT NULL,
    notes VARCHAR
);

CREATE TABLE IF NOT EXISTS news_items (
    item_id VARCHAR PRIMARY KEY,
    published_ts TIMESTAMP NOT NULL,
    source VARCHAR NOT NULL,
    headline VARCHAR NOT NULL,
    summary VARCHAR,
    url VARCHAR NOT NULL,
    tickers_csv VARCHAR,
    tags_csv VARCHAR,
    sentiment VARCHAR
);

CREATE TABLE IF NOT EXISTS research_notes (
    note_id VARCHAR PRIMARY KEY,
    created_ts TIMESTAMP NOT NULL,
    symbol VARCHAR NOT NULL,
    anchor_ts TIMESTAMP,
    title VARCHAR NOT NULL,
    body_md VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_strategies (
    strategy_id VARCHAR PRIMARY KEY,
    name VARCHAR NOT NULL,
    target_symbol VARCHAR NOT NULL,
    spec_json VARCHAR NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_watermarks (
    cache_key VARCHAR PRIMARY KEY,
    synced_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS api_snapshot_cache (
    cache_key VARCHAR PRIMARY KEY,
    updated_at TIMESTAMP NOT NULL,
    payload_json VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS iv_history (
    symbol VARCHAR NOT NULL,
    obs_date DATE NOT NULL,
    atm_iv_pct DOUBLE NOT NULL,
    rv_20d_pct DOUBLE,
    PRIMARY KEY (symbol, obs_date)
);
"""


def to_naive_utc(series: pd.Series) -> pd.Series:
    """Standardize any timestamp series to naive UTC datetime64[us] for DuckDB ASOF joins."""
    dt = pd.to_datetime(series, utc=True)
    return dt.dt.tz_localize(None).astype("datetime64[us]")


class WarehouseManager:
    """Thread-safe DuckDB analytical warehouse with Point-in-Time ASOF alignment."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = str(db_path)
        self._lock = threading.RLock()
        self._con = duckdb.connect(self.db_path)
        with self.connection() as con:
            con.execute(SCHEMA_SQL)
            self._seed_default_arb_deals(con)

    @contextmanager
    def connection(self) -> Iterator[duckdb.DuckDBPyConnection]:
        with self._lock:
            cur = self._con.cursor()
            try:
                yield cur
            finally:
                cur.close()

    def close(self) -> None:
        with self._lock:
            self._con.close()

    def _seed_default_arb_deals(self, con: duckdb.DuckDBPyConnection) -> None:
        # Remove legacy delisted 2024 tickers if seeded during initial warm-up
        con.execute(
            "DELETE FROM merger_arb_deals WHERE deal_id IN ('arb-k-mars', 'arb-juniper-hpe', 'arb-hess-cvx', 'arb-exact-abbv')"
        )
        row = con.execute("SELECT COUNT(*) FROM merger_arb_deals").fetchone()
        count = int(row[0]) if row else 0
        if count > 0:
            return
        seeds = [
            (
                "arb-ea-takeprivate",
                "EA",
                "Electronic Arts Inc. (Watchlist Template)",
                "PRIVATE",
                "Strategic Consortium",
                "ALL_CASH",
                168.00,
                0.0,
                "2026-09-14",
                "2027-04-30",
                "REGULATORY_REVIEW",
                "Editable all-cash merger-arb template against live EA spot price",
            ),
            (
                "arb-docu-pe",
                "DOCU",
                "DocuSign Inc. (Watchlist Template)",
                "PRIVATE",
                "Private Equity Sponsor",
                "ALL_CASH",
                105.00,
                0.0,
                "2026-10-02",
                "2027-03-31",
                "PENDING_VOTE",
                "Editable all-cash buyout template against live DOCU spot price",
            ),
            (
                "arb-intc-qcom",
                "INTC",
                "Intel Corp. (Strategic Scenario)",
                "QCOM",
                "QUALCOMM Inc.",
                "CASH_AND_STOCK",
                15.00,
                0.12,
                "2026-10-20",
                "2027-06-30",
                "ANNOUNCED",
                "Editable cash + stock merger-arb spread model ($15 + 0.12x QCOM)",
            ),
            (
                "arb-pypl-strategic",
                "PYPL",
                "PayPal Holdings (Watchlist Template)",
                "V",
                "Visa Inc.",
                "CASH_AND_STOCK",
                55.00,
                0.14,
                "2026-11-05",
                "2027-05-30",
                "ANNOUNCED",
                "Editable cash + stock merger-arb spread model ($55 + 0.14x V)",
            ),
        ]
        con.executemany(
            """
            INSERT INTO merger_arb_deals (
                deal_id, target_ticker, target_name, acquirer_ticker, acquirer_name,
                deal_type, cash_per_share, stock_ratio, announced_date, expected_close_date,
                status, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            seeds,
        )

    def upsert_ohlcv(self, symbol: str, timeframe: str, df: pd.DataFrame) -> int:
        if df.empty:
            return 0
        work = df.copy()
        work["symbol"] = symbol.upper()
        work["timeframe"] = timeframe
        work["ts"] = to_naive_utc(work["ts"])
        for col in ("open", "high", "low", "close", "volume"):
            work[col] = pd.to_numeric(work[col], errors="coerce")
        work = work.dropna(subset=["ts", "open", "high", "low", "close"])
        work["volume"] = work["volume"].fillna(0.0)
        work = work[["symbol", "timeframe", "ts", "open", "high", "low", "close", "volume"]]
        work = work.drop_duplicates(subset=["symbol", "timeframe", "ts"], keep="last")

        with self.connection() as con:
            con.register("incoming_ohlcv", work)
            con.execute(
                """
                INSERT OR REPLACE INTO ohlcv_bars
                SELECT symbol, timeframe, ts, open, high, low, close, volume
                FROM incoming_ohlcv
                """
            )
            con.unregister("incoming_ohlcv")
        return len(work)

    def get_ohlcv(
        self,
        symbol: str,
        timeframe: str = "1d",
        start_ts: str | None = None,
        end_ts: str | None = None,
        limit: int | None = None,
    ) -> pd.DataFrame:
        clauses = ["symbol = ?", "timeframe = ?"]
        params: list[Any] = [symbol.upper(), timeframe]
        if start_ts:
            clauses.append("ts >= ?")
            params.append(start_ts)
        if end_ts:
            clauses.append("ts <= ?")
            params.append(end_ts)
        where_sql = " AND ".join(clauses)
        if limit:
            sql = f"""
                SELECT * FROM (
                    SELECT ts, open, high, low, close, volume
                    FROM ohlcv_bars
                    WHERE {where_sql}
                    ORDER BY ts DESC
                    LIMIT {int(limit)}
                ) sub ORDER BY ts ASC
            """
        else:
            sql = f"""
                SELECT ts, open, high, low, close, volume
                FROM ohlcv_bars
                WHERE {where_sql}
                ORDER BY ts ASC
            """
        with self.connection() as con:
            return con.execute(sql, params).df()

    def upsert_macro_series_meta(
        self,
        series_id: str,
        name: str,
        category: str,
        units: str,
        frequency: str,
        default_pub_lag_days: int,
    ) -> None:
        with self.connection() as con:
            con.execute(
                """
                INSERT OR REPLACE INTO macro_series
                (series_id, name, category, units, frequency, default_pub_lag_days)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                [series_id, name, category, units, frequency, default_pub_lag_days],
            )

    def upsert_macro_observations(self, series_id: str, df: pd.DataFrame) -> int:
        if df.empty:
            return 0
        work = df.copy()
        work["series_id"] = series_id
        work["period_date"] = pd.to_datetime(work["period_date"]).dt.date
        work["effective_release_ts"] = to_naive_utc(work["effective_release_ts"])
        for col in ("value", "yoy_pct", "mom_pct", "ann_3m_pct", "zscore_2y"):
            if col not in work.columns:
                work[col] = np.nan
            work[col] = pd.to_numeric(work[col], errors="coerce")
        work = work.dropna(subset=["period_date", "effective_release_ts", "value"])
        work = work[
            [
                "series_id",
                "period_date",
                "effective_release_ts",
                "value",
                "yoy_pct",
                "mom_pct",
                "ann_3m_pct",
                "zscore_2y",
            ]
        ].drop_duplicates(subset=["series_id", "period_date"], keep="last")

        with self.connection() as con:
            con.register("incoming_macro", work)
            con.execute(
                """
                INSERT OR REPLACE INTO macro_observations
                SELECT
                    series_id, period_date, effective_release_ts,
                    value, yoy_pct, mom_pct, ann_3m_pct, zscore_2y
                FROM incoming_macro
                """
            )
            con.unregister("incoming_macro")
        return len(work)

    def upsert_fomc_events(self, events_df: pd.DataFrame) -> int:
        if events_df.empty:
            return 0
        work = events_df.copy()
        work["event_date"] = pd.to_datetime(work["event_date"]).dt.date
        work["effective_ts"] = to_naive_utc(work["effective_ts"])
        work = work[
            [
                "event_date",
                "effective_ts",
                "decision_bps",
                "target_upper",
                "target_lower",
                "action_type",
                "label",
                "summary",
            ]
        ].drop_duplicates(subset=["event_date"], keep="last")
        with self.connection() as con:
            con.register("incoming_fomc", work)
            con.execute(
                """
                INSERT OR REPLACE INTO fomc_events
                SELECT * FROM incoming_fomc
                """
            )
            con.unregister("incoming_fomc")
        return len(work)

    def load_pit_aligned_frame(
        self,
        base_symbol: str,
        timeframe: str = "1d",
        macro_series_ids: list[str] | None = None,
        market_overlay_symbols: list[str] | None = None,
        start_ts: str = "2015-01-01",
        end_ts: str | None = None,
    ) -> pd.DataFrame:
        """
        Point-in-Time (zero-lookahead) alignment across base OHLCV bars,
        macro/credit observations (joined strictly on effective_release_ts <= bar.ts),
        and market/volatility overlay tickers (joined on overlay.ts <= bar.ts).
        """
        effective_end = end_ts or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        macro_ids = macro_series_ids or []
        overlay_syms = market_overlay_symbols or []

        with self.connection() as con:
            base_df = con.execute(
                """
                SELECT ts, open, high, low, close, volume
                FROM ohlcv_bars
                WHERE symbol = ? AND timeframe = ? AND ts >= ? AND ts <= ?
                ORDER BY ts ASC
                """,
                [base_symbol.upper(), timeframe, start_ts, effective_end],
            ).df()

            if base_df.empty:
                return base_df

            for series_id in macro_ids:
                aligned = con.execute(
                    """
                    SELECT
                        b.ts,
                        m.value,
                        m.yoy_pct,
                        m.mom_pct,
                        m.ann_3m_pct,
                        m.zscore_2y,
                        m.effective_release_ts
                    FROM ohlcv_bars b
                    ASOF LEFT JOIN macro_observations m
                      ON m.series_id = ? AND b.ts >= m.effective_release_ts
                    WHERE b.symbol = ? AND b.timeframe = ? AND b.ts >= ? AND b.ts <= ?
                    ORDER BY b.ts ASC
                    """,
                    [series_id, base_symbol.upper(), timeframe, start_ts, effective_end],
                ).df()
                base_df[f"MACRO:{series_id}:LEVEL"] = aligned["value"].to_numpy()
                base_df[f"MACRO:{series_id}:YOY_PCT"] = aligned["yoy_pct"].to_numpy()
                base_df[f"MACRO:{series_id}:MOM_PCT"] = aligned["mom_pct"].to_numpy()
                base_df[f"MACRO:{series_id}:ZSCORE"] = aligned["zscore_2y"].to_numpy()

            for ov_sym in overlay_syms:
                aligned_mkt = con.execute(
                    """
                    SELECT b.ts, o.close AS ov_close
                    FROM ohlcv_bars b
                    ASOF LEFT JOIN ohlcv_bars o
                      ON o.symbol = ? AND o.timeframe = ? AND b.ts >= o.ts
                    WHERE b.symbol = ? AND b.timeframe = ? AND b.ts >= ? AND b.ts <= ?
                    ORDER BY b.ts ASC
                    """,
                    [
                        ov_sym.upper(),
                        timeframe,
                        base_symbol.upper(),
                        timeframe,
                        start_ts,
                        effective_end,
                    ],
                ).df()
                base_df[f"MKT:{ov_sym.upper()}:CLOSE"] = aligned_mkt["ov_close"].to_numpy()

        return base_df

    def save_strategy(self, name: str, target_symbol: str, spec: dict[str, Any], strategy_id: str | None = None) -> str:
        sid = strategy_id or f"strat-{uuid.uuid4().hex[:10]}"
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.connection() as con:
            con.execute(
                """
                INSERT OR REPLACE INTO saved_strategies
                (strategy_id, name, target_symbol, spec_json, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                [sid, name, target_symbol.upper(), json.dumps(spec), now],
            )
        return sid

    def list_strategies(self) -> list[dict[str, Any]]:
        with self.connection() as con:
            rows = con.execute(
                "SELECT strategy_id, name, target_symbol, spec_json, updated_at FROM saved_strategies ORDER BY updated_at DESC"
            ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            try:
                spec = json.loads(r[3])
            except Exception:
                continue
            out.append(
                {
                    "strategy_id": r[0],
                    "name": r[1],
                    "target_symbol": r[2],
                    "spec": spec,
                    "updated_at": r[4].isoformat() if r[4] else None,
                }
            )
        return out

    def mark_synced(self, cache_key: str) -> None:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.connection() as con:
            con.execute(
                "INSERT OR REPLACE INTO sync_watermarks (cache_key, synced_at) VALUES (?, ?)",
                [cache_key, now],
            )

    def is_synced_within(self, cache_key: str, ttl_seconds: int) -> bool:
        with self.connection() as con:
            row = con.execute(
                "SELECT synced_at FROM sync_watermarks WHERE cache_key = ?",
                [cache_key],
            ).fetchone()
        if not row or not row[0]:
            return False
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        age = (now - row[0]).total_seconds()
        return age <= ttl_seconds

    def get_snapshot(self, cache_key: str) -> tuple[dict[str, Any], float] | None:
        with self.connection() as con:
            row = con.execute(
                "SELECT payload_json, updated_at FROM api_snapshot_cache WHERE cache_key = ?",
                [cache_key],
            ).fetchone()
        if not row or not row[0]:
            return None
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        age_sec = max(0.0, (now - row[1]).total_seconds())
        try:
            return json.loads(row[0]), age_sec
        except Exception:
            return None

    def put_snapshot(self, cache_key: str, payload: dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        encoded = json.dumps(payload, default=str)
        with self.connection() as con:
            con.execute(
                "INSERT OR REPLACE INTO api_snapshot_cache (cache_key, updated_at, payload_json) VALUES (?, ?, ?)",
                [cache_key, now, encoded],
            )

    def upsert_iv_history(self, symbol: str, obs_date: str, atm_iv_pct: float, rv_20d_pct: float | None = None) -> None:
        sym = symbol.strip().upper()
        if not sym or not np.isfinite(atm_iv_pct) or atm_iv_pct <= 0:
            return
        with self.connection() as con:
            con.execute(
                "INSERT OR REPLACE INTO iv_history (symbol, obs_date, atm_iv_pct, rv_20d_pct) VALUES (?, ?, ?, ?)",
                [sym, obs_date[:10], float(atm_iv_pct), float(rv_20d_pct) if rv_20d_pct is not None and np.isfinite(rv_20d_pct) else None],
            )

    def get_iv_history(self, symbol: str, limit: int = 252) -> list[float]:
        sym = symbol.strip().upper()
        with self.connection() as con:
            rows = con.execute(
                """
                SELECT atm_iv_pct FROM iv_history
                WHERE symbol = ?
                ORDER BY obs_date DESC
                LIMIT ?
                """,
                [sym, int(limit)],
            ).fetchall()
        return [float(r[0]) for r in rows if r and r[0] is not None and np.isfinite(float(r[0])) and float(r[0]) > 0]
