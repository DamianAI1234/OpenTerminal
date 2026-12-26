"""Fincept-Style Portfolio & Risk Analytics Engine (NAV, Treemap, Sector Allocation & 63D Correlation Matrix)."""

from __future__ import annotations

import json
import math
import os
import shutil
import time
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from app.config import USER_CONFIG_DIR
from app.db.warehouse import WarehouseManager
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider

USER_PORTFOLIO_FILE = USER_CONFIG_DIR / "portfolio.json"


SECTOR_MAP: dict[str, str] = {
    "AAPL": "Technology",
    "MSFT": "Technology",
    "NVDA": "Technology",
    "AVGO": "Technology",
    "AMD": "Technology",
    "GOOGL": "Communication",
    "META": "Communication",
    "AMZN": "Consumer Disc",
    "TSLA": "Consumer Disc",
    "JPM": "Financials",
    "V": "Financials",
    "GS": "Financials",
    "JNJ": "Healthcare",
    "UNH": "Healthcare",
    "LLY": "Healthcare",
    "XOM": "Energy",
    "CVX": "Energy",
    "PG": "Consumer Staples",
    "TLT": "Fixed Income",
    "HYG": "Credit",
    "GLD": "Commodities",
    "SPY": "Index ETF",
    "QQQ": "Index ETF",
}

PORTFOLIO_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS portfolio_transactions (
    tx_id VARCHAR PRIMARY KEY,
    tx_date DATE NOT NULL,
    tx_type VARCHAR NOT NULL,
    symbol VARCHAR NOT NULL,
    qty DOUBLE NOT NULL,
    price DOUBLE NOT NULL,
    sector VARCHAR,
    notes VARCHAR
);
CREATE TABLE IF NOT EXISTS portfolio_meta (
    key VARCHAR PRIMARY KEY,
    value VARCHAR
);
"""


def _get_portfolio_vault_path() -> Path:
    custom = os.getenv("OPEN_TERMINAL_PORTFOLIO_PATH", "").strip()
    if custom:
        return Path(custom).expanduser()
    return USER_PORTFOLIO_FILE


class PortfolioRiskEngine:
    def __init__(
        self,
        warehouse: WarehouseManager,
        market: YFinanceMarketDerivativesProvider,
        vault_path: Path | None = None,
    ) -> None:
        self.warehouse = warehouse
        self.market = market
        self._custom_vault_path = vault_path
        with self.warehouse.connection() as con:
            con.execute(PORTFOLIO_SCHEMA_SQL)
            self._init_or_restore_portfolio(con)

    def _vault_path(self) -> Path:
        return self._custom_vault_path if self._custom_vault_path is not None else _get_portfolio_vault_path()

    def _export_vault(self, con: Any) -> None:
        """Atomically mirror all portfolio transactions to user's portfolio.json so updates never lose holdings."""
        try:
            rows = con.execute(
                "SELECT tx_id, tx_date, tx_type, symbol, qty, price, sector, notes FROM portfolio_transactions ORDER BY tx_date ASC, tx_id ASC"
            ).fetchall()
            payload = {
                "initialized": True,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "transactions": [
                    {
                        "tx_id": str(r[0]),
                        "tx_date": str(r[1]),
                        "tx_type": str(r[2]),
                        "symbol": str(r[3]),
                        "qty": float(r[4]),
                        "price": float(r[5]),
                        "sector": str(r[6] or "Equities"),
                        "notes": str(r[7] or ""),
                    }
                    for r in rows
                ],
            }
            vpath = self._vault_path()
            vpath.parent.mkdir(parents=True, exist_ok=True)
            tmp = vpath.with_name(f"{vpath.name}.{uuid.uuid4().hex}.tmp")
            tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            os.replace(tmp, vpath)
        except Exception:
            pass

    def _init_or_restore_portfolio(self, con: Any) -> None:
        meta_row = con.execute("SELECT value FROM portfolio_meta WHERE key = 'initialized'").fetchone()
        cnt = con.execute("SELECT COUNT(*) FROM portfolio_transactions").fetchone()[0]

        if meta_row and meta_row[0] == "true":
            # Already initialized (even if user intentionally cleared all positions -> NEVER re-seed!)
            return

        if cnt > 0:
            # Existing DuckDB rows from prior version -> mark initialized and mirror to permanent vault
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            if not self._vault_path().exists():
                self._export_vault(con)
            return

        # Try restoring from permanent portfolio.json before seeding defaults
        vpath = self._vault_path()
        if vpath.exists():
            try:
                data = json.loads(vpath.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("initialized"):
                    txs = data.get("transactions") or []
                    if txs:
                        con.executemany(
                            """
                            INSERT OR REPLACE INTO portfolio_transactions
                            (tx_id, tx_date, tx_type, symbol, qty, price, sector, notes)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            [
                                (
                                    t["tx_id"],
                                    t["tx_date"],
                                    t["tx_type"],
                                    t["symbol"],
                                    float(t["qty"]),
                                    float(t["price"]),
                                    t.get("sector", "Equities"),
                                    t.get("notes", ""),
                                )
                                for t in txs
                            ],
                        )
                    con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
                    return
            except Exception:
                # Preserve unreadable vault before reseeding so user holdings are never permanently wiped
                try:
                    backup = vpath.with_name(f"{vpath.name}.corrupt.{int(time.time())}")
                    shutil.copy2(vpath, backup)
                except Exception:
                    pass

        # Fresh first-time launch -> seed starter portfolio once
        self._seed_model_portfolio(con)
        con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
        self._export_vault(con)

    def _seed_model_portfolio(self, con: Any) -> None:
        seeds = [
            ("tx-1", "2025-11-24", "BUY", "AAPL", 15, 228.50, "Technology", "Core quality tech"),
            ("tx-2", "2025-11-24", "BUY", "MSFT", 12, 415.20, "Technology", "Enterprise cloud AI"),
            ("tx-3", "2025-11-24", "BUY", "NVDA", 28, 134.00, "Technology", "AI compute infrastructure"),
            ("tx-4", "2025-11-24", "BUY", "GOOGL", 18, 172.80, "Communication", "Search & cloud"),
            ("tx-5", "2025-11-24", "BUY", "AMZN", 14, 198.25, "Consumer Disc", "AWS & logistics"),
            ("tx-6", "2025-11-24", "BUY", "JPM", 20, 238.50, "Financials", "Money-center bank"),
            ("tx-7", "2025-11-24", "BUY", "V", 12, 305.00, "Financials", "Global payments rail"),
            ("tx-8", "2025-11-24", "BUY", "JNJ", 16, 155.75, "Healthcare", "Defensive pharma"),
            ("tx-9", "2025-11-24", "BUY", "XOM", 25, 118.30, "Energy", "Inflation / energy hedge"),
            ("tx-10", "2025-11-24", "BUY", "TLT", 30, 91.20, "Fixed Income", "Duration recession hedge"),
            ("tx-11", "2025-11-24", "BUY", "GLD", 14, 244.00, "Commodities", "Real-rate & sovereign hedge"),
        ]
        con.executemany(
            """
            INSERT INTO portfolio_transactions (tx_id, tx_date, tx_type, symbol, qty, price, sector, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            seeds,
        )

    @staticmethod
    def _validate_iso_date(raw: str | None) -> str:
        if not raw or not str(raw).strip():
            return datetime.now(timezone.utc).date().isoformat()
        clean = str(raw).strip()[:10]
        try:
            date.fromisoformat(clean)
        except ValueError as exc:
            raise ValueError(f"Invalid transaction date '{raw}'. Expected YYYY-MM-DD.") from exc
        return clean

    def get_active_holding_symbols(self) -> list[str]:
        """Return ordered unique ticker symbols with net positive open shares using the same clamped-lot logic as the dashboard."""
        with self.warehouse.connection() as con:
            tx_rows = con.execute(
                """
                SELECT tx_date, tx_type, symbol, qty
                FROM portfolio_transactions
                ORDER BY tx_date ASC, CASE WHEN UPPER(tx_type) = 'SELL' THEN 1 ELSE 0 END ASC, tx_id ASC
                """
            ).fetchall()
        qty_by_sym: dict[str, float] = {}
        first_order: list[str] = []
        for _, ttype, raw_sym, raw_qty in tx_rows:
            sym = str(raw_sym or "").strip().upper()
            if not sym:
                continue
            if sym not in qty_by_sym:
                qty_by_sym[sym] = 0.0
                first_order.append(sym)
            q = float(raw_qty or 0.0)
            tt = str(ttype or "").strip().upper()
            if tt == "BUY":
                qty_by_sym[sym] += q
            elif tt == "SELL" and qty_by_sym[sym] > 0:
                qty_by_sym[sym] = max(0.0, qty_by_sym[sym] - min(q, qty_by_sym[sym]))
        return [sym for sym in first_order if qty_by_sym.get(sym, 0.0) > 1e-6]

    def add_transaction(
        self,
        symbol: str,
        tx_type: str,
        qty: float,
        price: float,
        tx_date: str | None = None,
        sector: str | None = None,
        notes: str = "",
    ) -> dict[str, Any]:
        sym = (symbol or "").strip().upper()
        if not sym:
            raise ValueError("Ticker symbol cannot be empty.")
        tt = (tx_type or "").strip().upper()
        if tt not in ("BUY", "SELL"):
            raise ValueError(f"Unsupported transaction type '{tx_type}'. Must be BUY or SELL.")
        qty_f = float(qty)
        price_f = float(price)
        if not math.isfinite(qty_f) or qty_f <= 0:
            raise ValueError("Quantity must be a positive finite number.")
        if not math.isfinite(price_f) or price_f < 0:
            raise ValueError("Execution price must be a non-negative finite number.")
        dt = self._validate_iso_date(tx_date)
        tid = f"tx-{uuid.uuid4().hex[:8]}"
        sec = (sector or "").strip() or SECTOR_MAP.get(sym, "Equities")
        with self.warehouse.connection() as con:
            con.execute(
                """
                INSERT INTO portfolio_transactions (tx_id, tx_date, tx_type, symbol, qty, price, sector, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [tid, dt, tt, sym, qty_f, price_f, sec, notes],
            )
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.get_portfolio_dashboard()

    def set_position(
        self,
        symbol: str,
        qty: float,
        avg_cost: float,
        sector: str | None = None,
        notes: str = "Edited position",
    ) -> dict[str, Any]:
        """Directly update a holding's share quantity, average cost & sector (or remove if qty <= 0)."""
        sym = (symbol or "").strip().upper()
        if not sym:
            raise ValueError("Ticker symbol cannot be empty.")
        qty_f = float(qty)
        cost_f = float(avg_cost)
        if not math.isfinite(qty_f) or qty_f < 0:
            raise ValueError("Quantity must be a non-negative finite number.")
        if not math.isfinite(cost_f) or cost_f < 0:
            raise ValueError("Average cost must be a non-negative finite number.")
        with self.warehouse.connection() as con:
            prev_row = con.execute(
                "SELECT MIN(tx_date), MAX(sector) FROM portfolio_transactions WHERE UPPER(symbol) = ?",
                [sym],
            ).fetchone()
            orig_date = str(prev_row[0]) if (prev_row and prev_row[0]) else datetime.now(timezone.utc).date().isoformat()
            orig_sector = str(prev_row[1]) if (prev_row and prev_row[1]) else SECTOR_MAP.get(sym, "Equities")

            con.execute("DELETE FROM portfolio_transactions WHERE UPPER(symbol) = ?", [sym])
            if qty_f > 1e-6:
                tid = f"tx-{uuid.uuid4().hex[:8]}"
                sec = (sector or "").strip() or orig_sector
                con.execute(
                    """
                    INSERT INTO portfolio_transactions (tx_id, tx_date, tx_type, symbol, qty, price, sector, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [tid, orig_date, "BUY", sym, qty_f, cost_f, sec, notes],
                )
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.get_portfolio_dashboard()

    def delete_position(self, symbol: str) -> dict[str, Any]:
        """Completely remove a position (all lots/transactions for this symbol)."""
        sym = symbol.strip().upper()
        with self.warehouse.connection() as con:
            con.execute("DELETE FROM portfolio_transactions WHERE UPPER(symbol) = ?", [sym])
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.get_portfolio_dashboard()

    def delete_transaction(self, tx_id: str) -> dict[str, Any]:
        """Delete a single transaction record from the ledger."""
        with self.warehouse.connection() as con:
            con.execute("DELETE FROM portfolio_transactions WHERE tx_id = ?", [tx_id])
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.get_portfolio_dashboard()

    def clear_all_positions(self) -> dict[str, Any]:
        """Remove all holdings & transactions so the user can start cleanly from scratch (never re-seeds)."""
        with self.warehouse.connection() as con:
            con.execute("DELETE FROM portfolio_transactions")
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.get_portfolio_dashboard()

    def get_portfolio_dashboard(self) -> dict[str, Any]:
        with self.warehouse.connection() as con:
            tx_rows = con.execute(
                """
                SELECT tx_id, tx_date, tx_type, symbol, qty, price, sector, notes
                FROM portfolio_transactions
                ORDER BY tx_date DESC, CASE WHEN UPPER(tx_type) = 'SELL' THEN 1 ELSE 0 END DESC, tx_id DESC
                """
            ).fetchall()

        # Aggregate current positions (average cost method)
        holdings: dict[str, dict[str, Any]] = {}
        realized_pnl = 0.0
        for r in reversed(tx_rows):
            _, _, ttype, sym, qty, px, sector, _ = r
            h = holdings.setdefault(
                sym, {"symbol": sym, "qty": 0.0, "cost_basis": 0.0, "sector": sector or SECTOR_MAP.get(sym, "Equities")}
            )
            if ttype == "BUY":
                h["cost_basis"] += qty * px
                h["qty"] += qty
            elif ttype == "SELL" and h["qty"] > 0:
                avg_c = h["cost_basis"] / h["qty"]
                sell_q = min(qty, h["qty"])
                realized_pnl += sell_q * (px - avg_c)
                h["qty"] -= sell_q
                h["cost_basis"] = max(0.0, h["qty"] * avg_c)

        active = [h for h in holdings.values() if h["qty"] > 1e-6]
        symbols = [h["symbol"] for h in active]

        # Pull daily history for all positions + SPY concurrently (skip network call if portfolio is empty)
        close_frames: dict[str, pd.Series] = {}
        all_dfs = (
            self.market.fetch_ohlcv_many(list(dict.fromkeys(symbols + ["SPY"])), "1d", lookback_days=420)
            if symbols
            else {}
        )
        for sym, df in all_dfs.items():
            if not df.empty:
                s = df.set_index(pd.to_datetime(df["ts"]).dt.normalize())["close"].sort_index()
                close_frames[sym] = s[~s.index.duplicated(keep="last")]

        positions_out: list[dict[str, Any]] = []
        total_value = 0.0
        total_cost = 0.0
        today_pnl = 0.0

        for h in active:
            sym = h["symbol"]
            s = close_frames.get(sym)
            last_px = float(s.iloc[-1]) if (s is not None and not s.empty) else (h["cost_basis"] / h["qty"])
            prev_px = float(s.iloc[-2]) if (s is not None and len(s) > 1) else last_px
            avg_cost = h["cost_basis"] / h["qty"]
            mkt_val = h["qty"] * last_px
            pnl = mkt_val - h["cost_basis"]
            pnl_pct = (pnl / h["cost_basis"] * 100.0) if h["cost_basis"] > 0 else 0.0
            day_chg_pct = ((last_px - prev_px) / prev_px * 100.0) if prev_px > 0 else 0.0
            day_pnl = h["qty"] * (last_px - prev_px)

            total_value += mkt_val
            total_cost += h["cost_basis"]
            today_pnl += day_pnl

            positions_out.append(
                {
                    "symbol": sym,
                    "sector": h["sector"],
                    "qty": round(h["qty"], 3),
                    "avg_cost": round(avg_cost, 2),
                    "last_price": round(last_px, 2),
                    "market_value": round(mkt_val, 2),
                    "pnl": round(pnl, 2),
                    "pnl_pct": round(pnl_pct, 2),
                    "day_chg_pct": round(day_chg_pct, 2),
                    "day_pnl": round(day_pnl, 2),
                }
            )

        for p in positions_out:
            p["weight_pct"] = round((p["market_value"] / max(total_value, 1.0)) * 100.0, 2)
        positions_out.sort(key=lambda x: x["market_value"], reverse=True)

        # Sector Allocation
        sector_totals: dict[str, float] = {}
        for p in positions_out:
            sector_totals[p["sector"]] = sector_totals.get(p["sector"], 0.0) + p["market_value"]
        sectors_out = [
            {
                "sector": sec,
                "value": round(val, 2),
                "weight_pct": round((val / max(total_value, 1.0)) * 100.0, 1),
            }
            for sec, val in sorted(sector_totals.items(), key=lambda x: x[1], reverse=True)
        ]

        # Historical Portfolio NAV Curve, Risk Metrics & 63D Correlation Matrix
        nav_curve: list[dict[str, Any]] = []
        vol_pct = 0.0
        sharpe = 0.0
        beta_spy = 1.0
        max_dd_pct = 0.0
        ytd_ret_pct = 0.0
        corr_matrix: dict[str, Any] = {"symbols": [], "matrix": []}

        if close_frames and symbols:
            price_df = pd.DataFrame({s: close_frames[s] for s in symbols if s in close_frames}).sort_index().ffill().dropna()
            if len(price_df) >= 20:
                qty_vec = pd.Series({h["symbol"]: h["qty"] for h in active if h["symbol"] in price_df.columns})
                port_nav = (price_df[qty_vec.index] * qty_vec).sum(axis=1)
                port_ret = port_nav.pct_change().dropna()

                raw_vol = float(port_ret.std() * np.sqrt(252) * 100.0) if len(port_ret) >= 2 else 0.0
                vol_pct = raw_vol if math.isfinite(raw_vol) else 0.0
                rf_daily = 0.042 / 252.0
                excess = port_ret - rf_daily
                std_ret = float(port_ret.std()) if len(port_ret) >= 2 else 0.0
                raw_sharpe = float((excess.mean() / std_ret) * np.sqrt(252)) if (math.isfinite(std_ret) and std_ret > 1e-9) else 0.0
                sharpe = raw_sharpe if math.isfinite(raw_sharpe) else 0.0
                cummax = port_nav.cummax().replace(0.0, np.nan)
                dd = ((port_nav / cummax) - 1.0) * 100.0
                raw_dd = float(dd.min()) if dd.notna().any() else 0.0
                max_dd_pct = raw_dd if math.isfinite(raw_dd) else 0.0

                # YTD return
                cur_year = port_nav.index[-1].year
                ytd_slice = port_nav[port_nav.index.year == cur_year]
                if len(ytd_slice) >= 2 and float(ytd_slice.iloc[0]) > 1e-9:
                    raw_ytd = float((ytd_slice.iloc[-1] / ytd_slice.iloc[0] - 1.0) * 100.0)
                    ytd_ret_pct = raw_ytd if math.isfinite(raw_ytd) else 0.0

                spy_s = close_frames.get("SPY")
                if spy_s is not None and not spy_s.empty:
                    # .bfill() prevents leading weekend/holiday NaN (e.g. BTC-USD / TSX holdings) from poisoning benchmark JSON
                    aligned_spy = spy_s.reindex(port_nav.index).ffill().bfill()
                    spy_ret = aligned_spy.pct_change().dropna()
                    common_idx = port_ret.index.intersection(spy_ret.index)
                    if len(common_idx) >= 20:
                        cov = np.cov(port_ret.loc[common_idx], spy_ret.loc[common_idx])
                        if np.isfinite(cov[1, 1]) and cov[1, 1] > 1e-12 and np.isfinite(cov[0, 1]):
                            beta_spy = float(cov[0, 1] / cov[1, 1])
                    spy_first = float(aligned_spy.iloc[0]) if len(aligned_spy) > 0 else 0.0
                    nav_first = float(port_nav.iloc[0]) if len(port_nav) > 0 else 0.0
                    if math.isfinite(spy_first) and spy_first > 1e-9 and math.isfinite(nav_first):
                        spy_scaled = aligned_spy / spy_first * nav_first
                    else:
                        spy_scaled = port_nav
                else:
                    spy_scaled = port_nav

                for dt_idx, nav_val, bench_val in zip(port_nav.index, port_nav.values, spy_scaled.values):
                    nf = float(nav_val)
                    bf = float(bench_val)
                    if not math.isfinite(nf):
                        continue
                    if not math.isfinite(bf):
                        bf = nf
                    nav_curve.append(
                        {
                            "date": str(dt_idx.date()),
                            "nav": round(nf, 2),
                            "benchmark": round(bf, 2),
                        }
                    )

                # Rolling 63-Trading-Day Cross-Holding Correlation Matrix (top 8 holdings)
                top_syms = [p["symbol"] for p in positions_out[:8] if p["symbol"] in price_df.columns]
                if len(top_syms) >= 2:
                    rets_63 = price_df[top_syms].pct_change().dropna().tail(63)
                    cmat = rets_63.corr().fillna(0.0)
                    corr_matrix = {
                        "symbols": top_syms,
                        "matrix": [[round(float(cmat.loc[r_s, c_s]), 2) for c_s in top_syms] for r_s in top_syms],
                    }

        unrealized_pnl = total_value - total_cost
        unrealized_pct = (unrealized_pnl / total_cost * 100.0) if total_cost > 0 else 0.0
        today_pct = (today_pnl / max(total_value - today_pnl, 1.0)) * 100.0

        transactions_out = [
            {
                "tx_id": r[0],
                "date": str(r[1]),
                "type": r[2],
                "symbol": r[3],
                "qty": float(r[4]),
                "price": float(r[5]),
                "gross": round(float(r[4]) * float(r[5]), 2),
                "sector": r[6],
                "notes": r[7],
            }
            for r in tx_rows[:50]
        ]

        return {
            "kpis": {
                "nav": round(total_value, 2),
                "cost_basis": round(total_cost, 2),
                "positions_count": len(positions_out),
                "today_pnl": round(today_pnl, 2),
                "today_pct": round(today_pct, 2),
                "return_ytd_pct": round(ytd_ret_pct, 2),
                "unrealized_pnl": round(unrealized_pnl, 2),
                "unrealized_pct": round(unrealized_pct, 2),
                "realized_pnl": round(realized_pnl, 2),
                "volatility_pct": round(vol_pct, 1),
                "sharpe": round(sharpe, 2),
                "beta_spy": round(beta_spy, 2),
                "max_drawdown_pct": round(max_dd_pct, 2),
            },
            "positions": positions_out,
            "sectors": sectors_out,
            "nav_curve": nav_curve,
            "correlation_63d": corr_matrix,
            "transactions": transactions_out,
        }

    def export_portfolio_state(self) -> dict[str, Any]:
        """Export full transaction ledger for cross-device account cloud sync."""
        with self.warehouse.connection() as con:
            rows = con.execute(
                "SELECT tx_id, tx_date, tx_type, symbol, qty, price, sector, notes "
                "FROM portfolio_transactions ORDER BY tx_date ASC, tx_id ASC"
            ).fetchall()
            return {
                "initialized": True,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "transactions": [
                    {
                        "tx_id": str(r[0]),
                        "tx_date": str(r[1]),
                        "tx_type": str(r[2]),
                        "symbol": str(r[3]),
                        "qty": float(r[4]),
                        "price": float(r[5]),
                        "sector": str(r[6] or "Equities"),
                        "notes": str(r[7] or ""),
                    }
                    for r in rows
                ],
            }

    def restore_portfolio_state(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Restore portfolio transactions from a user's cloud-synced account snapshot."""
        txs = payload.get("transactions")
        if not isinstance(txs, list):
            return self.export_portfolio_state()
        with self.warehouse.connection() as con:
            con.execute("DELETE FROM portfolio_transactions")
            for tx in txs:
                if not isinstance(tx, dict) or not tx.get("symbol"):
                    continue
                con.execute(
                    "INSERT OR REPLACE INTO portfolio_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                        str(tx.get("tx_id") or f"tx-{uuid.uuid4().hex[:10]}"),
                        str(tx.get("tx_date") or date.today().isoformat())[:10],
                        str(tx.get("tx_type") or "BUY").upper(),
                        str(tx.get("symbol") or "").upper(),
                        float(tx.get("qty") or 0.0),
                        float(tx.get("price") or 0.0),
                        str(tx.get("sector") or "Equities"),
                        str(tx.get("notes") or ""),
                    ],
                )
            con.execute("INSERT OR REPLACE INTO portfolio_meta VALUES ('initialized', 'true')")
            self._export_vault(con)
        return self.export_portfolio_state()
