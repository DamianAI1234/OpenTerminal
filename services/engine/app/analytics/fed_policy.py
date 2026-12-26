"""Fed Policy Desk Analytics: Implied Rate Path (ZQ=F), Taylor Rule & Net Fed Liquidity."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

import numpy as np
import pandas as pd

from app.db.warehouse import WarehouseManager
from app.providers.fred_treasury_provider import UPCOMING_FOMC_DATES, FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider


def build_fed_policy_dashboard(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    r_star: float = 1.0,
    pi_target: float = 2.0,
    u_star: float = 4.2,
) -> dict[str, Any]:
    fred.sync_many(
        ["DFEDTARU", "DFEDTARL", "DFF", "SOFR", "DGS2", "PCEPILFE", "UNRATE", "WALCL", "WTREGEN", "RRPONTSYD"]
    )
    upper_df = fred.sync_series("DFEDTARU")
    lower_df = fred.sync_series("DFEDTARL")
    effr_df = fred.sync_series("DFF")
    sofr_df = fred.sync_series("SOFR")
    dgs2_df = fred.sync_series("DGS2")
    core_pce_df = fred.sync_series("PCEPILFE")
    unrate_df = fred.sync_series("UNRATE")
    net_liq_df = fred.sync_series("NET_FED_LIQ")
    walcl_df = fred.sync_series("WALCL")
    tga_df = fred.sync_series("WTREGEN")
    rrp_df = fred.sync_series("RRPONTSYD")

    def _latest(df: pd.DataFrame, col: str = "value", default: float = 0.0) -> float:
        if df.empty or col not in df.columns:
            return default
        s = df[col].dropna()
        return float(s.iloc[-1]) if not s.empty else default

    target_upper = _latest(upper_df, "value", 4.50)
    target_lower = _latest(lower_df, "value", max(0.0, target_upper - 0.25))
    effr = _latest(effr_df, "value", target_upper - 0.12)
    sofr = _latest(sofr_df, "value", effr)
    us2y = _latest(dgs2_df, "value", effr)
    core_pce_yoy = _latest(core_pce_df, "yoy_pct", 2.6)
    unrate = _latest(unrate_df, "value", 4.2)

    # Fed Funds Futures (ZQ=F) front implied rate
    zq_quotes = market.fetch_watchlist_quotes(["ZQ=F"])
    raw_zq = float(zq_quotes[0]["price"]) if (zq_quotes and zq_quotes[0].get("price") is not None) else 0.0
    zq_price = raw_zq if raw_zq > 0 else (100.0 - effr)
    zq_implied_rate = round(max(0.0, 100.0 - zq_price), 3)

    # 2Y Treasury vs EFFR spread acts as the bond market's 12-month forward policy proxy
    market_lead_spread_bps = round((us2y - effr) * 100.0, 1)
    implied_12m_cuts_25bp = round((us2y - effr) / 0.25, 2)

    # Classic Inertial / Okun-gap Taylor Rule
    taylor_rate = round(
        r_star + core_pce_yoy + 0.5 * (core_pce_yoy - pi_target) + 1.0 * (u_star - unrate),
        2,
    )
    policy_gap_bps = round((effr - taylor_rate) * 100.0, 1)

    # Next FOMC Countdown & Implied Meeting Trajectory
    today = date.today()
    upcoming_meetings = []
    future_dates = [(d, desc) for d, desc in UPCOMING_FOMC_DATES if d >= today.isoformat()]
    if not future_dates:
        # Roll forward quarterly synthetic schedule if calendar passes static list
        for i in range(1, 5):
            dt = today + pd.Timedelta(days=42 * i)
            future_dates.append((dt.isoformat(), f"Scheduled FOMC Policy Meeting #{i}"))

    total_horiz = max(len(future_dates), 1)
    terminal_proxy = (zq_implied_rate * 0.35) + (us2y * 0.65)
    for idx, (m_date, desc) in enumerate(future_dates[:5]):
        days_away = max(0, (pd.to_datetime(m_date).date() - today).days)
        weight = (idx + 1) / total_horiz
        proj_rate = round(effr + (terminal_proxy - effr) * weight, 3)
        cum_bps = round((proj_rate - effr) * 100.0, 1)
        # Implied probability of cut vs hold vs hike at next meeting
        step_bps = cum_bps / max(idx + 1, 1)
        prob_cut = int(np.clip(50 - step_bps * 2.2, 2, 96)) if step_bps < -3 else int(np.clip(20 - step_bps, 2, 35))
        prob_hike = int(np.clip(step_bps * 2.2 + 30, 2, 95)) if step_bps > 4 else 4
        prob_hold = max(0, 100 - prob_cut - prob_hike)
        upcoming_meetings.append(
            {
                "meeting_date": m_date,
                "days_away": days_away,
                "description": desc,
                "implied_rate": proj_rate,
                "cumulative_bps": cum_bps,
                "prob_cut_pct": prob_cut,
                "prob_hold_pct": prob_hold,
                "prob_hike_pct": prob_hike,
            }
        )

    # Historical Taylor Rule vs Actual EFFR vs 2Y Treasury (monthly series)
    hist_policy: list[dict[str, Any]] = []
    if not core_pce_df.empty and not unrate_df.empty and not effr_df.empty:
        pce_m = pd.DataFrame(
            {"dt": pd.to_datetime(core_pce_df["period_date"]), "yoy_pct": core_pce_df["yoy_pct"]}
        ).dropna().sort_values("dt")
        un_m = pd.DataFrame(
            {"dt": pd.to_datetime(unrate_df["period_date"]), "value_un": unrate_df["value"]}
        ).dropna().sort_values("dt")
        ef_d = pd.DataFrame(
            {"dt": pd.to_datetime(effr_df["period_date"]), "value_effr": effr_df["value"]}
        ).dropna().sort_values("dt")

        merged = pd.merge_asof(pce_m, un_m, on="dt", direction="backward")
        merged = pd.merge_asof(merged, ef_d, on="dt", direction="backward")
        if not dgs2_df.empty:
            y2_d = pd.DataFrame(
                {"dt": pd.to_datetime(dgs2_df["period_date"]), "us2y": dgs2_df["value"]}
            ).dropna().sort_values("dt")
            merged = pd.merge_asof(merged, y2_d, on="dt", direction="backward")
        else:
            merged["us2y"] = np.nan
        merged = merged.dropna(subset=["yoy_pct", "value_un", "value_effr"])

        for _, r in merged.tail(96).iterrows():
            pi_v = float(r["yoy_pct"])
            u_v = float(r["value_un"])
            ef_v = float(r["value_effr"])
            tr_v = r_star + pi_v + 0.5 * (pi_v - pi_target) + 1.0 * (u_star - u_v)
            hist_policy.append(
                {
                    "date": str(r["dt"].date()),
                    "effr": round(ef_v, 2),
                    "us2y": round(float(r["us2y"]), 2) if pd.notna(r["us2y"]) else None,
                    "taylor_rate": round(tr_v, 2),
                    "core_pce_yoy": round(pi_v, 2),
                    "unrate": round(u_v, 2),
                }
            )

    # Net Liquidity History
    liq_history = [
        {"date": str(r["period_date"])[:10], "net_liquidity_b": round(float(r["value"]), 1)}
        for _, r in net_liq_df.tail(260).iterrows()
        if pd.notna(r["value"])
    ]
    walcl_b = _latest(walcl_df, "value", 0.0)
    if (not walcl_df.empty and float(walcl_df["value"].median()) > 50_000) or walcl_b > 50_000:
        walcl_b /= 1000.0
    tga_b = _latest(tga_df, "value", 0.0)
    if (not tga_df.empty and float(tga_df["value"].median()) > 50_000) or tga_b > 50_000:
        tga_b /= 1000.0
    rrp_b = _latest(rrp_df, "value", 0.0)
    if (not rrp_df.empty and float(rrp_df["value"].median()) > 50_000) or rrp_b > 50_000:
        rrp_b /= 1000.0

    # Historical FOMC Hike / Cut decisions from DuckDB
    with warehouse.connection() as con:
        fomc_rows = con.execute(
            """
            SELECT event_date, decision_bps, target_lower, target_upper, action_type, label, summary
            FROM fomc_events
            ORDER BY event_date DESC
            LIMIT 25
            """
        ).fetchall()

    past_decisions = [
        {
            "event_date": str(r[0]),
            "decision_bps": float(r[1]),
            "target_range": f"{float(r[2]):.2f}% - {float(r[3]):.2f}%",
            "action_type": r[4],
            "label": r[5],
            "summary": r[6],
        }
        for r in fomc_rows
    ]

    return {
        "summary": {
            "target_range": f"{target_lower:.2f}% - {target_upper:.2f}%",
            "target_upper": round(target_upper, 2),
            "target_lower": round(target_lower, 2),
            "effr": round(effr, 2),
            "sofr": round(sofr, 2),
            "us2y": round(us2y, 2),
            "zq_front_implied_rate": zq_implied_rate,
            "market_2y_vs_effr_bps": market_lead_spread_bps,
            "implied_25bp_moves_12m": implied_12m_cuts_25bp,
            "taylor_rule_rate": taylor_rate,
            "policy_restrictiveness_bps": policy_gap_bps,
            "stance": "RESTRICTIVE" if policy_gap_bps > 35 else ("ACCOMMODATIVE" if policy_gap_bps < -35 else "NEUTRAL"),
            "core_pce_yoy": round(core_pce_yoy, 2),
            "unrate": round(unrate, 2),
        },
        "liquidity": {
            "fed_assets_b": round(walcl_b, 1),
            "tga_balance_b": round(tga_b, 1),
            "on_rrp_b": round(rrp_b, 1),
            "net_liquidity_b": round(_latest(net_liq_df, "value", walcl_b - tga_b - rrp_b), 1),
            "history": liq_history,
        },
        "upcoming_meetings": upcoming_meetings,
        "past_decisions": past_decisions,
        "policy_history": hist_policy,
    }
