"""Comprehensive Pytest Suite for OpenTerminal v2 Point-in-Time Engine, Options Strategy Architect & Valuation Models."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest

from app.analytics.causal_attribution import explain_price_move_window
from app.analytics.financial_ratios import RATIO_FAMILIES, build_historical_ratios_dataset
from app.analytics.options_strategy import (
    OptionLegSpec,
    OptionsStrategyRequest,
    ThetaDecayRequest,
    analyze_options_strategy,
    compute_theta_decay_schedule,
)
from app.analytics.portfolio_engine import PortfolioRiskEngine
from app.analytics.valuation_models import (
    DcfOverrideInput,
    TandemValuationRequest,
    compute_dcf_and_reverse_dcf,
    compute_tandem_valuation_pipeline,
)
from app.backtest.event_study import run_historical_event_study
from app.backtest.rule_engine import (
    ConditionLeaf,
    RuleGroup,
    VisualStrategySpec,
    run_visual_strategy_backtest,
)
from app.cache import SwrSnapshotCache
from app.config import (
    delete_api_key,
    get_keys_vault_summary,
    get_settings,
    get_user_preferences,
    save_user_preferences,
    update_api_keys,
)
from app.db.warehouse import WarehouseManager
from app.providers.cboe_options_provider import CboeOptionsProvider, _classify_expiration_kind, parse_occ_symbol
from app.providers.earnings_calendar_provider import Sp500EarningsCalendarProvider, parse_sp500_wikipedia_html
from app.providers.market_derivatives_provider import compute_black_scholes_greeks
from app.providers.sec_statements_parser import parse_sec_companyfacts_3_statements


def test_point_in_time_asof_zero_lookahead(tmp_path: Path) -> None:
    wh = WarehouseManager(tmp_path / "pit_test.duckdb")

    dates = pd.date_range("2026-10-01", "2026-12-20", freq="D")
    bars = pd.DataFrame(
        {
            "ts": dates,
            "open": 500.0,
            "high": 505.0,
            "low": 495.0,
            "close": np.linspace(500.0, 540.0, len(dates)),
            "volume": 1_000_000.0,
        }
    )
    wh.upsert_ohlcv("SPY", "1d", bars)

    cpi_obs = pd.DataFrame(
        [
            {
                "period_date": "2026-09-01",
                "effective_release_ts": "2026-10-12 13:30:00",
                "value": 314.0,
                "yoy_pct": 2.4,
                "mom_pct": 0.2,
                "ann_3m_pct": 2.1,
                "zscore_2y": -0.5,
            },
            {
                "period_date": "2026-10-01",
                "effective_release_ts": "2026-11-13 13:30:00",
                "value": 315.5,
                "yoy_pct": 2.6,
                "mom_pct": 0.3,
                "ann_3m_pct": 2.5,
                "zscore_2y": -0.2,
            },
            {
                "period_date": "2026-11-01",
                "effective_release_ts": "2026-12-11 13:30:00",
                "value": 317.2,
                "yoy_pct": 2.9,
                "mom_pct": 0.4,
                "ann_3m_pct": 3.1,
                "zscore_2y": 0.4,
            },
        ]
    )
    wh.upsert_macro_observations("CPIAUCSL", cpi_obs)

    aligned = wh.load_pit_aligned_frame(
        base_symbol="SPY",
        timeframe="1d",
        macro_series_ids=["CPIAUCSL"],
        start_ts="2026-10-01",
        end_ts="2026-12-20",
    )

    by_day = aligned.set_index(pd.to_datetime(aligned["ts"]).dt.strftime("%Y-%m-%d"))
    assert pd.isna(by_day.loc["2026-10-10", "MACRO:CPIAUCSL:YOY_PCT"])
    assert by_day.loc["2026-11-05", "MACRO:CPIAUCSL:YOY_PCT"] == pytest.approx(2.4)
    assert by_day.loc["2026-11-14", "MACRO:CPIAUCSL:YOY_PCT"] == pytest.approx(2.6)
    assert by_day.loc["2026-12-10", "MACRO:CPIAUCSL:YOY_PCT"] == pytest.approx(2.6)
    assert by_day.loc["2026-12-12", "MACRO:CPIAUCSL:YOY_PCT"] == pytest.approx(2.9)
    wh.close()


def test_black_scholes_greeks_parity() -> None:
    strikes = np.array([480.0, 500.0, 520.0])
    ivs = np.array([0.22, 0.18, 0.16])
    calls = compute_black_scholes_greeks(
        spot=500.0, strikes=strikes, tte_years=30 / 365.0, risk_free_rate=0.045, iv=ivs, is_call=np.array([True, True, True])
    )
    puts = compute_black_scholes_greeks(
        spot=500.0, strikes=strikes, tte_years=30 / 365.0, risk_free_rate=0.045, iv=ivs, is_call=np.array([False, False, False])
    )
    np.testing.assert_allclose(calls["delta"] - puts["delta"], np.ones(3), atol=1e-3)
    assert np.all(calls["gamma"] > 0)
    np.testing.assert_allclose(calls["gamma"], puts["gamma"], atol=1e-6)


def test_cboe_occ_parser_and_multi_leg_options_strategy() -> None:
    assert parse_occ_symbol("SPY261218C00700000") == ("2026-12-18", "CALL", 700.0)
    assert parse_occ_symbol("NVDA270115P00125500") == ("2027-01-15", "PUT", 125.5)

    # Bull Put Credit Spread: Sell 490P @ $4.00, Buy 480P @ $1.50 -> Net Credit $250, Max Loss -$750, BE = 487.50
    req = OptionsStrategyRequest(
        symbol="SPY",
        spot=500.0,
        legs=[
            OptionLegSpec(action="SELL", option_type="PUT", strike=490.0, dte=30, qty=1, premium=4.0, iv=0.20),
            OptionLegSpec(action="BUY", option_type="PUT", strike=480.0, dte=30, qty=1, premium=1.5, iv=0.21),
        ],
    )
    res = analyze_options_strategy(req)
    assert res["cost_label"] == "NET CREDIT"
    assert res["net_debit_credit"] == pytest.approx(-250.0, abs=1.0)
    assert res["max_profit"] == pytest.approx(250.0, abs=2.0)
    assert res["max_loss"] == pytest.approx(-750.0, abs=2.0)
    assert len(res["breakevens"]) == 1
    assert res["breakevens"][0] == pytest.approx(487.5, abs=0.5)
    assert res["greeks"]["delta"] > 0
    assert res["greeks"]["theta_per_day"] > 0


def test_theta_decay_schedule_180dte_and_10dte() -> None:
    # 180 DTE ATM Call: verify full 181-day curve, sqrt(T) half-life, and accelerating final-third decay
    res_180 = compute_theta_decay_schedule(
        ThetaDecayRequest(symbol="SPY", spot=500.0, strike=500.0, option_type="CALL", action="BUY", qty=1, dte=180, iv=0.20)
    )
    assert len(res_180["schedule"]) == 181
    assert res_180["schedule"][0]["dte_remaining"] == 180
    assert res_180["schedule"][-1]["dte_remaining"] == 0
    assert res_180["schedule"][-1]["extrinsic"] == 0.0
    # Classic ATM sqrt(T) half-life: 50% time value burns around 70%-80% through the 180d lifetime
    assert res_180["summary"]["half_life_day"] is not None
    assert 120 <= res_180["summary"]["half_life_day"] <= 150
    assert res_180["phases"][-1]["pct_of_total_decay"] > res_180["phases"][0]["pct_of_total_decay"]

    # 10 DTE Short Put: verify full 11-day schedule and exact sum of daily decay dollars == total theta decay dollars
    res_10 = compute_theta_decay_schedule(
        ThetaDecayRequest(symbol="NVDA", spot=130.0, strike=125.0, option_type="PUT", action="SELL", qty=2, dte=10, iv=0.45)
    )
    assert len(res_10["schedule"]) == 11
    summed = sum(row["daily_decay_dollars"] for row in res_10["schedule"])
    assert summed == pytest.approx(res_10["summary"]["total_theta_decay_dollars"], abs=0.5)
    # Short OTM put profits from theta decay as time passes
    assert res_10["summary"]["total_theta_decay_dollars"] > 0


def test_dcf_and_reverse_dcf_round_trip() -> None:
    synthetic_info = {
        "currentPrice": 150.0,
        "sharesOutstanding": 1_000_000_000,
        "totalRevenue": 50_000_000_000,
        "totalCash": 10_000_000_000,
        "totalDebt": 5_000_000_000,
        "beta": 1.1,
        "revenueGrowth": 0.14,
        "operatingMargins": 0.25,
    }
    res = compute_dcf_and_reverse_dcf(
        "SYN",
        rf_rate_pct=4.2,
        overrides=DcfOverrideInput(revenue_growth_pct=14.0, ebit_margin_pct=25.0, wacc_pct=9.5, terminal_growth_pct=2.75),
        info=synthetic_info,
    )
    assert res["intrinsic_perpetuity"] > 0
    assert len(res["sensitivity_matrix"]) == 5
    # Verify Reverse-DCF solved CAGR reproduces market spot price
    implied_g = res["reverse_dcf_implied_cagr_pct"]
    assert implied_g is not None
    check = compute_dcf_and_reverse_dcf(
        "SYN",
        rf_rate_pct=4.2,
        overrides=DcfOverrideInput(revenue_growth_pct=implied_g, ebit_margin_pct=25.0, wacc_pct=9.5, terminal_growth_pct=2.75),
        info=synthetic_info,
    )
    assert check["intrinsic_perpetuity"] == pytest.approx(150.0, abs=1.0)


def test_tandem_and_chained_valuation_pipeline() -> None:
    synthetic_info = {
        "currentPrice": 150.0,
        "sharesOutstanding": 1_000_000_000,
        "totalRevenue": 50_000_000_000,
        "totalCash": 10_000_000_000,
        "totalDebt": 5_000_000_000,
        "beta": 1.1,
        "revenueGrowth": 0.14,
        "operatingMargins": 0.25,
    }
    base_dcf = compute_dcf_and_reverse_dcf(
        "SYN",
        rf_rate_pct=4.2,
        overrides=DcfOverrideInput(revenue_growth_pct=14.0, ebit_margin_pct=25.0, wacc_pct=9.5, terminal_growth_pct=2.75),
        info=synthetic_info,
    )
    mock_suite = {
        "symbol": "SYN",
        "dcf": base_dcf,
        "scores": {
            "altman_z": {"score": 4.2, "zone": "SAFE", "components": {}},
            "piotroski_f": {"score": 8, "max_score": 9, "rating": "STRONG_QUALITY", "checklist": []},
            "dupont_roe": {"net_margin_pct": 20.0, "asset_turnover": 1.0, "financial_leverage": 1.5, "roe_pct": 30.0},
            "earnings_quality": {"sloan_accrual_ratio_pct": -1.5, "status": "HIGH_QUALITY"},
        },
        "comps": {
            "peers": [],
            "peer_medians": {"forward_pe": 24.0, "ev_ebitda": 18.5, "ev_sales": 6.0},
            "implied_price_peer_fwd_pe": 170.0,
            "implied_price_peer_ev_ebitda": 185.0,
            "implied_price_peer_ev_sales": 175.0,
        },
        "macro_betas": {
            "observations": 250,
            "r_squared_pct": 55.0,
            "factors": [
                {"factor_id": "SPY", "label": "S&P 500", "beta": 1.25, "t_stat": 8.0, "significant": True, "shock_scenario": "+1%", "expected_stock_impact_pct": 1.25},
                {"factor_id": "REAL10Y_BPS", "label": "10Y Real", "beta": -0.05, "t_stat": -3.1, "significant": True, "shock_scenario": "+10bp", "expected_stock_impact_pct": -0.5},
                {"factor_id": "HY_OAS_BPS", "label": "HY OAS", "beta": -0.02, "t_stat": -2.2, "significant": True, "shock_scenario": "+25bp", "expected_stock_impact_pct": -0.5},
            ],
        },
    }

    base_res = compute_tandem_valuation_pipeline(
        "SYN",
        mock_suite,
        TandemValuationRequest(
            weight_dcf_perpetuity=30,
            weight_dcf_exit_mult=25,
            weight_comps_fwd_pe=25,
            weight_comps_ev_ebitda=20,
            weight_consensus_target=10,
            chain_credit_beta_to_wacc=True,
            chain_comps_to_dcf_exit=True,
            chain_quality_to_margin=True,
        ),
        consensus_mean_target=190.0,
    )
    assert base_res["tandem_fair_value"] > 0
    assert len(base_res["chain_steps"]) == 3
    assert base_res["effective_inputs"]["exit_ev_ebitda"] == pytest.approx(18.5, abs=0.1)
    assert base_res["effective_inputs"]["ebit_margin_pct"] == pytest.approx(26.25, abs=0.1)
    assert sum(m["normalized_weight_pct"] for m in base_res["models"]) == pytest.approx(100.0, abs=0.4)

    # Macro stress shock (+75bp 10Y Real Yield & +150bp HY OAS) must lower blended valuation
    stressed = compute_tandem_valuation_pipeline(
        "SYN",
        mock_suite,
        TandemValuationRequest(
            real_yield_shock_bps=75.0,
            hy_oas_shock_bps=150.0,
            chain_credit_beta_to_wacc=True,
            chain_comps_to_dcf_exit=True,
            chain_quality_to_margin=True,
        ),
        consensus_mean_target=190.0,
    )
    assert stressed["tandem_fair_value"] < base_res["tandem_fair_value"]
    assert stressed["effective_inputs"]["wacc_pct"] > base_res["effective_inputs"]["wacc_pct"]


def test_visual_rule_ast_backtest_and_causal_attribution(tmp_path: Path) -> None:
    wh = WarehouseManager(tmp_path / "bt_test.duckdb")

    n = 320
    dates = pd.date_range("2025-01-01", periods=n, freq="D")
    px = np.concatenate(
        [
            np.linspace(500, 560, 120),
            np.linspace(559, 490, 60),
            np.linspace(492, 590, 140),
        ]
    )
    wh.upsert_ohlcv(
        "SPY",
        "1d",
        pd.DataFrame({"ts": dates, "open": px, "high": px * 1.005, "low": px * 0.995, "close": px, "volume": 5e6}),
    )

    vix = np.concatenate([np.full(120, 14.0), np.full(60, 29.0), np.full(140, 15.0)])
    vix3m = np.concatenate([np.full(120, 16.5), np.full(60, 24.0), np.full(140, 17.5)])
    wh.upsert_ohlcv("^VIX", "1d", pd.DataFrame({"ts": dates, "open": vix, "high": vix, "low": vix, "close": vix, "volume": 0}))
    wh.upsert_ohlcv("^VIX3M", "1d", pd.DataFrame({"ts": dates, "open": vix3m, "high": vix3m, "low": vix3m, "close": vix3m, "volume": 0}))

    hy_oas = np.concatenate([np.full(115, 3.2), np.linspace(3.5, 5.8, 65), np.full(140, 3.3)])
    hy_z = np.concatenate([np.full(115, -0.4), np.linspace(0.6, 2.4, 65), np.full(140, -0.3)])
    wh.upsert_macro_series_meta("BAMLH0A0HYM2", "US High Yield OAS", "CREDIT", "%", "D", 0)
    wh.upsert_macro_observations(
        "BAMLH0A0HYM2",
        pd.DataFrame(
            {
                "period_date": dates.date,
                "effective_release_ts": dates,
                "value": hy_oas,
                "yoy_pct": 0.0,
                "mom_pct": 0.0,
                "ann_3m_pct": 0.0,
                "zscore_2y": hy_z,
            }
        ),
    )

    wh.upsert_fomc_events(
        pd.DataFrame(
            [
                {
                    "event_date": dates[60].date(),
                    "effective_ts": dates[60],
                    "decision_bps": -25.0,
                    "target_upper": 4.50,
                    "target_lower": 4.25,
                    "action_type": "CUT",
                    "label": "FOMC -25bp",
                    "summary": "FOMC Cut -25 bps",
                },
                {
                    "event_date": dates[210].date(),
                    "effective_ts": dates[210],
                    "decision_bps": -25.0,
                    "target_upper": 4.25,
                    "target_lower": 4.00,
                    "action_type": "CUT",
                    "label": "FOMC -25bp",
                    "summary": "FOMC Cut -25 bps",
                },
            ]
        )
    )

    mock_fred = MagicMock()
    mock_fred.sync_series.side_effect = lambda sid, force=False: pd.DataFrame()
    mock_market = MagicMock()
    mock_market.fetch_ohlcv.side_effect = lambda sym, timeframe="1d", lookback_days=3650: wh.get_ohlcv(sym, timeframe)

    spec = VisualStrategySpec(
        name="Test Credit + Vol Regime Strategy",
        target_symbol="SPY",
        benchmark_symbol="SPY",
        timeframe="1d",
        start_date="2025-02-01",
        entry_rules=RuleGroup(
            logic="AND",
            conditions=[
                ConditionLeaf(left_source="MACRO:BAMLH0A0HYM2", left_transform="ZSCORE", operator="LT", right_constant=1.0),
                ConditionLeaf(left_source="VOL:VIX_TERM_RATIO", left_transform="LEVEL", operator="LT", right_constant=1.0),
            ],
        ),
        exit_rules=RuleGroup(
            logic="OR",
            conditions=[
                ConditionLeaf(left_source="MACRO:BAMLH0A0HYM2", left_transform="ZSCORE", operator="GT", right_constant=1.2),
                ConditionLeaf(left_source="VOL:VIX_TERM_RATIO", left_transform="LEVEL", operator="GT", right_constant=1.05),
            ],
        ),
    )

    bt_res = run_visual_strategy_backtest(wh, mock_fred, mock_market, spec)
    assert bt_res["metrics"]["total_trades"] >= 2
    assert bt_res["metrics"]["alpha_vs_benchmark_pct"] > 5.0

    explain = explain_price_move_window(
        wh, mock_fred, mock_market, symbol="SPY", start_ts=str(dates[120].date()), end_ts=str(dates[175].date())
    )
    assert explain["return_pct"] < -10.0

    ev = run_historical_event_study(
        wh, mock_fred, mock_market, target_symbol="SPY", event_type="FOMC_CUT", pre_bars=5, post_bars=15, start_date="2025-01-01"
    )
    assert ev["count"] == 2
    wh.close()


def test_swr_snapshot_cache_and_sync_watermarks(tmp_path: Path) -> None:
    wh = WarehouseManager(tmp_path / "swr_test.duckdb")
    cache = SwrSnapshotCache(wh)

    calls = {"count": 0}

    def producer() -> dict[str, int]:
        calls["count"] += 1
        return {"val": 42, "call": calls["count"]}

    first = cache.get_or_compute("desk:test", ttl_sec=300, producer=producer)
    second = cache.get_or_compute("desk:test", ttl_sec=300, producer=producer)
    assert first == {"val": 42, "call": 1}
    assert second == {"val": 42, "call": 1}
    assert calls["count"] == 1

    # Simulate cold app restart (new RAM cache reading from persistent DuckDB snapshot)
    cache_restarted = SwrSnapshotCache(wh)
    third = cache_restarted.get_or_compute("desk:test", ttl_sec=300, producer=producer)
    assert third == {"val": 42, "call": 1}
    assert calls["count"] == 1

    assert wh.is_synced_within("fred:DGS10", 3600) is False
    wh.mark_synced("fred:DGS10")
    assert wh.is_synced_within("fred:DGS10", 3600) is True
    # Regression guard: DuckDB 1.5+ fetchone() followed immediately by con.register() must never raise ResourceInUseException
    wh.upsert_ohlcv(
        "TEST",
        "1d",
        pd.DataFrame({"ts": [pd.Timestamp("2026-12-10")], "open": [10.0], "high": [11.0], "low": [9.5], "close": [10.5], "volume": [100.0]}),
    )
    wh.close()


def test_sec_edgar_full_3_statements_and_q4_derivation() -> None:
    """Verify full SEC EDGAR XBRL 3-statement parsing, derived subtotals/ratios, and standalone Q4 = FY - (Q1+Q2+Q3)."""
    mock_sec_json = {
        "cik": 1045810,
        "entityName": "NVIDIA CORP",
        "facts": {
            "us-gaap": {
                "RevenueFromContractWithCustomerExcludingAssessedTax": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 130_500_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                            {"start": "2023-01-30", "end": "2024-01-28", "val": 60_922_000_000, "form": "10-K", "fp": "FY", "fy": 2024, "filed": "2024-02-21"},
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 26_044_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-04-29", "end": "2024-07-28", "val": 30_040_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-07-29", "end": "2024-10-27", "val": 35_082_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                            # 9M YTD entry that MUST be ignored in quarterly standalone view (270 days)
                            {"start": "2024-01-29", "end": "2024-10-27", "val": 91_166_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                        ]
                    }
                },
                "CostOfGoodsAndServicesSold": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 32_639_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "OperatingIncomeLoss": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 81_453_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "DepreciationDepletionAndAmortization": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 1_864_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "NetIncomeLoss": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 72_880_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "EarningsPerShareDiluted": {
                    "units": {
                        "USD/shares": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 2.94, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "CashAndCashEquivalentsAtCarryingValue": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 8_589_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "MarketableSecuritiesCurrent": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 34_621_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "AssetsCurrent": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 80_126_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "Assets": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 111_601_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "LiabilitiesCurrent": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 18_047_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "LongTermDebtNoncurrent": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 8_463_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "StockholdersEquity": {
                    "units": {"USD": [{"end": "2025-01-26", "val": 79_327_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "NetCashProvidedByUsedInOperatingActivities": {
                    "units": {"USD": [{"start": "2024-01-29", "end": "2025-01-26", "val": 64_089_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
                "PaymentsToAcquirePropertyPlantAndEquipment": {
                    "units": {"USD": [{"start": "2024-01-29", "end": "2025-01-26", "val": 3_236_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"}]}
                },
            }
        },
    }

    res = parse_sec_companyfacts_3_statements(mock_sec_json, max_periods=8)
    assert res["source"] == "SEC_EDGAR_XBRL"
    assert res["cik"] == "0001045810"

    # Annual 10-K checks
    inc_a = {r["key"]: r for r in res["annual"]["income"]["rows"]}
    assert inc_a["total_revenue"]["values"]["2025-01-26"] == pytest.approx(130_500.0)
    assert inc_a["gross_profit"]["values"]["2025-01-26"] == pytest.approx(97_861.0)
    assert inc_a["gross_margin_pct"]["values"]["2025-01-26"] == pytest.approx(74.99, abs=0.1)
    assert inc_a["ebitda"]["values"]["2025-01-26"] == pytest.approx(83_317.0)
    assert inc_a["diluted_eps"]["values"]["2025-01-26"] == pytest.approx(2.94)
    assert inc_a["total_revenue"]["yoy"]["2025-01-26"] == pytest.approx(114.2, abs=0.2)

    # Balance Sheet derived metrics checks
    bal_a = {r["key"]: r for r in res["annual"]["balance"]["rows"]}
    assert bal_a["total_cash"]["values"]["2025-01-26"] == pytest.approx(43_210.0)
    assert bal_a["total_liabilities"]["values"]["2025-01-26"] == pytest.approx(32_274.0)
    assert bal_a["net_debt"]["values"]["2025-01-26"] == pytest.approx(8_463.0 - 43_210.0)
    assert bal_a["current_ratio"]["values"]["2025-01-26"] == pytest.approx(4.44, abs=0.02)

    # Cash Flow derived FCF & conversion checks
    cf_a = {r["key"]: r for r in res["annual"]["cashflow"]["rows"]}
    assert cf_a["free_cf"]["values"]["2025-01-26"] == pytest.approx(60_853.0)
    assert cf_a["fcf_margin_pct"]["values"]["2025-01-26"] == pytest.approx(46.63, abs=0.1)

    # Quarterly standalone Q3 (ignoring 9M YTD) & auto-derived Q4 = FY - (Q1+Q2+Q3)
    inc_q = {r["key"]: r for r in res["quarterly"]["income"]["rows"]}
    assert inc_q["total_revenue"]["values"]["2024-10-27"] == pytest.approx(35_082.0)
    assert inc_q["total_revenue"]["values"]["2025-01-26"] == pytest.approx(130_500.0 - (26_044.0 + 30_040.0 + 35_082.0))


def test_persistent_key_vault_save_mask_and_delete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault_file = tmp_path / "keys.env"
    monkeypatch.setenv("OPEN_TERMINAL_VAULT_PATH", str(vault_file))
    for k in ("ALPHA_VANTAGE_API_KEY", "FMP_API_KEY", "MASSIVE_API_KEY", "NOAA_API_KEY", "FRED_API_KEY"):
        monkeypatch.delenv(k, raising=False)

    res = update_api_keys(
        {
            "ALPHA_VANTAGE_API_KEY": "av_test_secret_1234",
            "FMP_API_KEY": "fmp_test_secret_5678",
            "MASSIVE_API_KEY": "msv_test_secret_9012",
            "NOAA_API_KEY": "noaa_token_abcd",
            "FRED_API_KEY": "fred_key_efgh",
        }
    )
    assert res["vault_path"] == str(vault_file)
    assert res["providers"]["alpha_vantage_configured"] is True
    assert res["providers"]["fmp_configured"] is True
    assert res["providers"]["massive_configured"] is True
    assert res["providers"]["noaa_configured"] is True
    assert res["providers"]["fred_api_key_configured"] is True
    assert res["key_masks"]["ALPHA_VANTAGE_API_KEY"] == "••••1234"
    assert res["key_masks"]["MASSIVE_API_KEY"] == "••••9012"

    # Settings must load persisted values directly from the user vault
    settings = get_settings()
    assert settings.alpha_vantage_api_key == "av_test_secret_1234"
    assert settings.fmp_api_key == "fmp_test_secret_5678"
    assert settings.massive_api_key == "msv_test_secret_9012"
    assert settings.noaa_api_key == "noaa_token_abcd"

    # Deleting one key keeps all others intact
    after_del = delete_api_key("FMP_API_KEY")
    assert after_del["providers"]["fmp_configured"] is False
    assert after_del["providers"]["massive_configured"] is True
    assert "FMP_API_KEY" not in get_keys_vault_summary()["key_masks"]


def test_sp500_earnings_calendar_strict_filter_and_wiki_parser(tmp_path: Path) -> None:
    sample_html = """
    <table id="constituents">
      <tr><th>Symbol</th><th>Security</th><th>GICS Sector</th></tr>
      <tr><td>NVDA</td><td>NVIDIA</td><td>Information Technology</td></tr>
      <tr><td>BRK.B</td><td>Berkshire Hathaway</td><td>Financials</td></tr>
    </table>
    """
    parsed = parse_sp500_wikipedia_html(sample_html)
    assert "NVDA" in parsed
    assert "BRK-B" in parsed
    assert parsed["NVDA"]["sector"] == "Information Technology"

    wh = WarehouseManager(tmp_path / "earn_test.duckdb")
    prov = Sp500EarningsCalendarProvider(wh)
    sp_map = {
        "NVDA": {"symbol": "NVDA", "name": "NVIDIA Corp.", "sector": "Information Technology"},
        "AAPL": {"symbol": "AAPL", "name": "Apple Inc.", "sector": "Information Technology"},
    }
    nvda_ev = prov._enrich_event("NVDA", "2026-12-16", sp_map, timing="time-after-hours", eps_est=0.89)
    non_sp_ev = prov._enrich_event("GME", "2026-12-16", sp_map, timing="time-after-hours", eps_est=0.12)

    assert nvda_ev is not None
    assert nvda_ev["symbol"] == "NVDA"
    assert nvda_ev["time"] == "AMC"
    assert nvda_ev["logo_url"].endswith("/NVDA.png")
    # Non-S&P 500 companies must be strictly excluded
    assert non_sp_ev is None
    wh.close()


def test_permanent_preferences_vault_deep_merge_and_atomic_reset(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify permanent ~/.config/open-terminal/preferences.json survives restarts, deep-merges sections, and cleanly resets customTickers."""
    prefs_file = tmp_path / "open-terminal" / "preferences.json"
    monkeypatch.setenv("OPEN_TERMINAL_PREFS_PATH", str(prefs_file))

    assert get_user_preferences()["preferences"] == {}

    save_user_preferences(
        {
            "activeTab": "RATIOS",
            "symbol": "NVDA",
            "marketsLayout": {
                "order": ["CANADA", "UNITED STATES"],
                "hidden": ["CRYPTO"],
                "columns": 2,
                "panelModes": {"CANADA": "CUSTOM", "UNITED STATES": "VOLUME"},
                "customTickers": {"CANADA": ["SHOP.TO", "RY.TO"]},
            },
            "ratiosPrefs": {
                "years": 7,
                "slots": ["pe_ratio", "roe_pct", "debt_to_equity"],
                "normalized": False,
                "activeFamily": "VALUATION",
            },
        }
    )

    # Updating only ratiosPrefs.years must preserve marketsLayout, activeTab, and other ratio fields
    save_user_preferences({"ratiosPrefs": {"years": 10}})
    loaded = get_user_preferences()["preferences"]
    assert loaded["activeTab"] == "RATIOS"
    assert loaded["symbol"] == "NVDA"
    assert loaded["marketsLayout"]["columns"] == 2
    assert loaded["marketsLayout"]["customTickers"] == {"CANADA": ["SHOP.TO", "RY.TO"]}
    assert loaded["ratiosPrefs"]["years"] == 10
    assert loaded["ratiosPrefs"]["slots"] == ["pe_ratio", "roe_pct", "debt_to_equity"]

    # Resetting customTickers to {} must atomically clear old keys rather than leaking stale tickers
    save_user_preferences({"marketsLayout": {"customTickers": {}}})
    after_reset = get_user_preferences()["preferences"]
    assert after_reset["marketsLayout"]["customTickers"] == {}
    assert after_reset["marketsLayout"]["order"] == ["CANADA", "UNITED STATES"]


def test_historical_5_family_ratios_and_split_adjustment() -> None:
    """Verify all 5 ratio families compute cleanly and pre-split SEC shares align with split-adjusted prices (10:1 split)."""
    # Build synthetic 3-year daily split-adjusted price series (stock price = $100 post-split across 2023–2025)
    dates = pd.date_range("2023-01-02", "2025-12-31", freq="B")
    px_df = pd.DataFrame(
        {
            "ts": dates,
            "open": np.full(len(dates), 100.0),
            "high": np.full(len(dates), 101.0),
            "low": np.full(len(dates), 99.0),
            "close": np.full(len(dates), 100.0),
            "volume": np.full(len(dates), 1_000_000.0),
        }
    )

    # Company earned $40,000M Net Income on $100,000M Revenue.
    # In FY2023 (pre-split, filed 2024-02-20 before a 10:1 split on 2024-06-10), SEC reports 1,000M pre-split shares.
    # Post-split equivalent = 10,000M shares -> at $100 split-adjusted price, Market Cap = $1,000,000M -> P/E = 25.0x!
    # In FY2024 (post-split, filed 2025-02-20), SEC reports 10,000M shares -> Market Cap = $1,000,000M -> P/E = 25.0x!
    def _row(k: str, v2023: float, v2024: float) -> dict:
        return {"key": k, "values": {"2023-12-31": v2023, "2024-12-31": v2024}}

    statements_bundle = {
        "source": "SEC_EDGAR_XBRL",
        "statements": {
            "annual": {
                "income": {
                    "periods": ["2024-12-31", "2023-12-31"],
                    "period_meta": {
                        "2023-12-31": {"filed": "2024-02-20", "form": "10-K", "fp": "FY"},
                        "2024-12-31": {"filed": "2025-02-20", "form": "10-K", "fp": "FY"},
                    },
                    "rows": [
                        _row("total_revenue", 100_000.0, 100_000.0),
                        _row("cost_of_revenue", 30_000.0, 30_000.0),
                        _row("gross_profit", 70_000.0, 70_000.0),
                        _row("operating_income", 50_000.0, 50_000.0),
                        _row("da_expense", 5_000.0, 5_000.0),
                        _row("ebitda", 55_000.0, 55_000.0),
                        _row("interest_expense", 1_000.0, 1_000.0),
                        _row("pretax_income", 49_000.0, 49_000.0),
                        _row("tax_provision", 9_000.0, 9_000.0),
                        _row("net_income", 40_000.0, 40_000.0),
                        _row("diluted_shares_m", 1_000.0, 10_000.0),
                    ],
                },
                "balance": {
                    "periods": ["2024-12-31", "2023-12-31"],
                    "rows": [
                        _row("total_cash", 25_000.0, 25_000.0),
                        _row("receivables", 10_000.0, 10_000.0),
                        _row("inventory", 6_000.0, 6_000.0),
                        _row("current_assets", 45_000.0, 45_000.0),
                        _row("total_assets", 125_000.0, 125_000.0),
                        _row("current_liabilities", 15_000.0, 15_000.0),
                        _row("total_debt", 20_000.0, 20_000.0),
                        _row("total_liabilities", 45_000.0, 45_000.0),
                        _row("stockholders_equity", 80_000.0, 80_000.0),
                    ],
                },
                "cashflow": {
                    "periods": ["2024-12-31", "2023-12-31"],
                    "rows": [
                        _row("operating_cf", 48_000.0, 48_000.0),
                        _row("capex", -8_000.0, -8_000.0),
                        _row("free_cf", 40_000.0, 40_000.0),
                    ],
                },
            },
            "quarterly": {},
        },
    }

    ds = build_historical_ratios_dataset(
        symbol="SYN",
        statements_bundle=statements_bundle,
        price_bars_df=px_df,
        splits=[("2024-06-10", 10.0)],
        current_shares_m=10_000.0,
        company_name="Synthetic Split Corp",
    )

    assert len(ds["families"]) == 5
    assert {f["id"] for f in RATIO_FAMILIES} == {"LIQUIDITY", "SOLVENCY", "EFFICIENCY", "PROFITABILITY", "VALUATION"}
    assert len(ds["dates"]) > 100
    assert len(ds["prices"]) == len(ds["dates"])

    # Verify all 5 families produce accurate non-null values on latest point
    # 1. Liquidity: Current Ratio = 45,000 / 15,000 = 3.0x
    assert ds["series"]["current_ratio"][-1] == pytest.approx(3.0, abs=0.05)
    # 2. Solvency & Leverage: Debt / Equity = 20,000 / 80,000 = 0.25x
    assert ds["series"]["debt_to_equity"][-1] == pytest.approx(0.25, abs=0.02)
    # 3. Efficiency: Total Asset Turnover = 100,000 / 125,000 = 0.80x
    assert ds["series"]["asset_turnover"][-1] == pytest.approx(0.80, abs=0.02)
    # 4. Profitability: Gross Margin = 70%, ROE = 40,000 / 80,000 = 50%
    assert ds["series"]["gross_margin_pct"][-1] == pytest.approx(70.0, abs=0.1)
    assert ds["series"]["roe_pct"][-1] == pytest.approx(50.0, abs=0.1)
    # 5. Valuation: Split-adjusted P/E MUST stay 25.0x both before AND after the 10:1 split!
    non_null_pe = [v for v in ds["series"]["pe_ratio"] if v is not None]
    assert len(non_null_pe) >= 50
    assert non_null_pe[0] == pytest.approx(25.0, abs=0.2)
    assert non_null_pe[-1] == pytest.approx(25.0, abs=0.2)
    assert ds["series"]["fcf_yield_pct"][-1] == pytest.approx(4.0, abs=0.1)


def test_sec_ytd_cashflow_decumulation_and_high_interest_coverage_continuity() -> None:
    """Verify SEC 10-Q YTD Cash Flow / D&A (6M/9M/12M) de-cumulate cleanly into standalone Q2/Q3/Q4 and Interest Coverage > 300x never drops to None."""
    mock_sec_ytd = {
        "cik": 1045810,
        "entityName": "NVIDIA CORP",
        "facts": {
            "us-gaap": {
                "RevenueFromContractWithCustomerExcludingAssessedTax": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 130_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 26_000_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-04-29", "end": "2024-07-28", "val": 30_000_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-07-29", "end": "2024-10-27", "val": 35_000_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                        ]
                    }
                },
                "OperatingIncomeLoss": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 100_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 20_000_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-04-29", "end": "2024-07-28", "val": 24_000_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-07-29", "end": "2024-10-27", "val": 26_000_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                        ]
                    }
                },
                "InterestExpense": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 200_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 50_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-04-29", "end": "2024-07-28", "val": 50_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-07-29", "end": "2024-10-27", "val": 50_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                        ]
                    }
                },
                # Cash Flow reported ONLY as YTD (3M Q1, 6M Q2, 9M Q3, 12M FY) — exact real-world SEC 10-Q pattern!
                "NetCashProvidedByUsedInOperatingActivities": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 15_000_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-01-29", "end": "2024-07-28", "val": 35_000_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-01-29", "end": "2024-10-27", "val": 60_000_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 90_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "PaymentsToAcquirePropertyPlantAndEquipment": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 1_000_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-01-29", "end": "2024-07-28", "val": 2_500_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-01-29", "end": "2024-10-27", "val": 4_500_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 7_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "DepreciationDepletionAndAmortization": {
                    "units": {
                        "USD": [
                            {"start": "2024-01-29", "end": "2024-04-28", "val": 500_000_000, "form": "10-Q", "fp": "Q1", "fy": 2025, "filed": "2024-05-29"},
                            {"start": "2024-01-29", "end": "2024-07-28", "val": 1_100_000_000, "form": "10-Q", "fp": "Q2", "fy": 2025, "filed": "2024-08-28"},
                            {"start": "2024-01-29", "end": "2024-10-27", "val": 1_800_000_000, "form": "10-Q", "fp": "Q3", "fy": 2025, "filed": "2024-11-20"},
                            {"start": "2024-01-29", "end": "2025-01-26", "val": 2_600_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "Assets": {
                    "units": {
                        "USD": [
                            {"end": "2025-01-26", "val": 110_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
                "LiabilitiesCurrent": {
                    "units": {
                        "USD": [
                            {"end": "2025-01-26", "val": 18_000_000_000, "form": "10-K", "fp": "FY", "fy": 2025, "filed": "2025-02-26"},
                        ]
                    }
                },
            }
        },
    }

    parsed = parse_sec_companyfacts_3_statements(mock_sec_ytd)
    q_cf = {r["key"]: r["values"] for r in parsed["quarterly"]["cashflow"]["rows"]}
    q_inc = {r["key"]: r["values"] for r in parsed["quarterly"]["income"]["rows"]}

    # Verify standalone Q1, Q2 (=6M-Q1), Q3 (=9M-6M), Q4 (=FY-9M) Operating Cash Flow & D&A!
    assert q_cf["operating_cf"]["2024-04-28"] == pytest.approx(15_000.0)
    assert q_cf["operating_cf"]["2024-07-28"] == pytest.approx(20_000.0)
    assert q_cf["operating_cf"]["2024-10-27"] == pytest.approx(25_000.0)
    assert q_cf["operating_cf"]["2025-01-26"] == pytest.approx(30_000.0)
    assert q_cf["free_cf"]["2024-07-28"] == pytest.approx(18_500.0)
    assert q_inc["da_expense"]["2024-07-28"] == pytest.approx(600.0)
    assert q_inc["da_expense"]["2024-10-27"] == pytest.approx(700.0)
    assert q_inc["da_expense"]["2025-01-26"] == pytest.approx(800.0)

    # Verify Interest Coverage = $100,000M / $200M = 500.0x is NEVER dropped to None (previously capped at 300x!)
    dates = pd.date_range("2025-01-27", "2025-06-30", freq="B")
    px_df = pd.DataFrame({"ts": dates, "open": 130.0, "high": 131.0, "low": 129.0, "close": 130.0, "volume": 1e6})
    ds = build_historical_ratios_dataset("NVDA", parsed, px_df, current_shares_m=24_500.0)
    assert ds["series"]["interest_coverage"][-1] == pytest.approx(500.0, abs=0.5)
    assert ds["series"]["ocf_ratio"][-1] == pytest.approx(5.0, abs=0.05)
    assert ds["series"]["ebitda_margin_pct"][-1] > ds["series"]["operating_margin_pct"][-1]


def test_portfolio_active_holding_symbols_for_ticker_tape(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify open-holdings query, position edit/delete/clear CRUD, and permanent portfolio.json vault persistence."""
    vault_file = tmp_path / "open-terminal" / "portfolio.json"
    monkeypatch.setenv("OPEN_TERMINAL_PORTFOLIO_PATH", str(vault_file))

    wh = WarehouseManager(tmp_path / "port_tape_test.duckdb")
    mock_market = MagicMock()
    mock_market.fetch_ohlcv_many.return_value = {}
    eng = PortfolioRiskEngine(wh, mock_market)

    initial = eng.get_active_holding_symbols()
    assert "NVDA" in initial
    assert "AAPL" in initial
    assert vault_file.exists()

    # Edit NVDA directly to 50 shares @ $110.25 in Semiconductors
    dash_edit = eng.set_position("NVDA", qty=50.0, avg_cost=110.25, sector="Semiconductors")
    nvda_pos = next(p for p in dash_edit["positions"] if p["symbol"] == "NVDA")
    assert nvda_pos["qty"] == pytest.approx(50.0)
    assert nvda_pos["avg_cost"] == pytest.approx(110.25)
    assert nvda_pos["sector"] == "Semiconductors"

    # Delete AAPL completely
    dash_del = eng.delete_position("AAPL")
    assert all(p["symbol"] != "AAPL" for p in dash_del["positions"])
    assert "AAPL" not in eng.get_active_holding_symbols()

    # Add TSM then close it out -> must disappear from open holdings
    eng.add_transaction("TSM", "BUY", 15, 200.0)
    assert "TSM" in eng.get_active_holding_symbols()
    eng.add_transaction("TSM", "SELL", 15, 210.0)
    assert "TSM" not in eng.get_active_holding_symbols()

    # Simulate fresh DB / update rebuild -> must restore custom NVDA (50 @ 110.25) WITHOUT re-seeding AAPL!
    wh2 = WarehouseManager(tmp_path / "fresh_after_update.duckdb")
    eng2 = PortfolioRiskEngine(wh2, mock_market)
    assert "NVDA" in eng2.get_active_holding_symbols()
    assert "AAPL" not in eng2.get_active_holding_symbols()
    wh2.close()

    # Clear all positions -> must remain empty even after restart (NEVER re-seed demo stocks!)
    cleared = eng.clear_all_positions()
    assert cleared["positions"] == []
    assert cleared["kpis"]["positions_count"] == 0
    wh.close()

    wh3 = WarehouseManager(tmp_path / "after_clear_restart.duckdb")
    eng3 = PortfolioRiskEngine(wh3, mock_market)
    assert eng3.get_active_holding_symbols() == []
    wh3.close()


def test_options_leaps_730dte_and_wide_strikes_union(tmp_path: Path) -> None:
    """Verify vectorized 730-DTE LEAP theta decay, expiration kind classification, and CBOE+YF LEAPS union (>125 DTE & wide strikes)."""
    from datetime import date, timedelta

    # 1. Vectorized 730-DTE LEAP Theta Decay
    res_leap = compute_theta_decay_schedule(
        ThetaDecayRequest(symbol="SPY", spot=600.0, strike=600.0, option_type="CALL", action="BUY", qty=1, dte=730, iv=0.22)
    )
    assert res_leap["dte_total"] == 730
    assert len(res_leap["schedule"]) == 731
    assert res_leap["schedule"][-1]["dte_remaining"] == 0
    assert res_leap["schedule"][-1]["extrinsic"] == 0.0
    assert res_leap["summary"]["total_theta_decay_dollars"] < 0
    assert res_leap["phases"][-1]["pct_of_total_decay"] > res_leap["phases"][0]["pct_of_total_decay"]

    # 2. Expiration kind classification
    today = date.today()
    assert _classify_expiration_kind((today + timedelta(days=1)).isoformat(), today)[1] == "0DTE"
    assert _classify_expiration_kind((today + timedelta(days=400)).isoformat(), today)[1] == "LEAP"

    # 3. CBOE provider merges Yahoo LEAPS (> 125 DTE) and keeps wide strikes beyond ±18%
    wh = WarehouseManager(tmp_path / "opt_leaps_test.duckdb")
    mock_mkt = MagicMock()
    bars = pd.DataFrame(
        {
            "ts": pd.date_range("2026-09-01", periods=30, freq="B"),
            "open": [600.0] * 30,
            "high": [605.0] * 30,
            "low": [595.0] * 30,
            "close": [600.0] * 30,
            "volume": [1e6] * 30,
        }
    )
    mock_mkt.fetch_ohlcv.return_value = bars
    prov = CboeOptionsProvider(wh, mock_mkt)

    near_exp = (today + timedelta(days=30)).isoformat()
    leap_exp = (today + timedelta(days=450)).isoformat()
    yymmdd_near = near_exp[2:4] + near_exp[5:7] + near_exp[8:10]
    prov._fetch_cboe_raw = MagicMock(
        return_value={
            "data": {
                "current_price": 600.0,
                "prev_day_close": 598.0,
                "options": [
                    # Deep ITM (-35% = $390), ATM ($600), and far OTM (+35% = $810) — previously dropped beyond ±18%!
                    {"option": f"SPY{yymmdd_near}C00390000", "bid": 211.0, "ask": 212.0, "iv": 0.28, "open_interest": 1200, "volume": 50},
                    {"option": f"SPY{yymmdd_near}C00600000", "bid": 15.0, "ask": 15.4, "iv": 0.20, "open_interest": 25000, "volume": 4000},
                    {"option": f"SPY{yymmdd_near}P00600000", "bid": 14.0, "ask": 14.4, "iv": 0.21, "open_interest": 22000, "volume": 3800},
                    {"option": f"SPY{yymmdd_near}C00810000", "bid": 0.15, "ask": 0.25, "iv": 0.24, "open_interest": 900, "volume": 120},
                ],
            }
        }
    )
    prov._get_yf_expirations = MagicMock(return_value=[near_exp, leap_exp])

    out = prov.get_full_options_analytics("SPY", expiration=near_exp)
    assert leap_exp in out["available_expirations"]
    assert max(m["dte"] for m in out["available_expirations_meta"]) >= 445
    strikes_out = [r["strike"] for r in out["chain"]]
    assert 390.0 in strikes_out
    assert 600.0 in strikes_out
    assert 810.0 in strikes_out
    assert out["expected_move_dollars"] > 0
    wh.close()


def test_pandas3_unix_timestamps_causal_overlay_and_backtest_edge_cases(tmp_path: Path) -> None:
    """Guard against Pandas 3.x datetime64[us] 1000x timestamp truncation (1970 dates) & RSI/SMA/window=1 edge cases."""
    from app.analytics.causal_attribution import prepare_causal_overlay_dataset
    from app.backtest.rule_engine import _compute_rsi

    wh = WarehouseManager(tmp_path / "ts_edge_test.duckdb")
    dates = pd.date_range("2025-01-02", periods=90, freq="B")
    px = np.linspace(100.0, 150.0, len(dates))
    wh.upsert_ohlcv(
        "NVDA",
        "1d",
        pd.DataFrame({"ts": dates, "open": px, "high": px * 1.01, "low": px * 0.99, "close": px, "volume": 1e6}),
    )

    mock_fred = MagicMock()
    mock_fred.sync_series.side_effect = lambda sid, force=False: pd.DataFrame()
    mock_mkt = MagicMock()
    mock_mkt.fetch_ohlcv.side_effect = lambda sym, timeframe="1d", lookback_days=3650: wh.get_ohlcv(sym, timeframe)

    # 1. Causal overlay bar timestamps must be modern Unix seconds (> 1.7e9), NEVER 1970 (1.7e6)!
    ov = prepare_causal_overlay_dataset(wh, mock_fred, mock_mkt, base_symbol="NVDA", start_ts="2025-01-01", layer_ids=[])
    assert len(ov["bars"]) >= 80
    assert ov["bars"][0]["time"] > 1_700_000_000
    assert ov["bars"][-1]["time"] > 1_700_000_000

    # 2. Monotonic rally RSI must be 100.0 (never NaN); flat series RSI must be 50.0
    rally_rsi = _compute_rsi(pd.Series(np.linspace(100.0, 140.0, 30)), 14)
    assert float(rally_rsi.iloc[-1]) == pytest.approx(100.0)
    flat_rsi = _compute_rsi(pd.Series(np.full(30, 100.0)), 14)
    assert float(flat_rsi.iloc[-1]) == pytest.approx(50.0)

    # 3. Backtest with window=1 SMA/ZSCORE must succeed and produce modern Unix timestamps on equity_curve
    spec = VisualStrategySpec(
        name="Window-1 Guard Test",
        target_symbol="NVDA",
        benchmark_symbol="MISSING_BENCH",
        start_date="2025-01-10",
        end_date="2025-05-01",
        entry_rules=RuleGroup(
            logic="AND",
            conditions=[
                ConditionLeaf(left_source="PRICE:TARGET", left_transform="SMA", left_window=1, operator="GT", right_constant=105.0),
            ],
        ),
        exit_rules=RuleGroup(
            logic="OR",
            conditions=[
                ConditionLeaf(left_source="PRICE:TARGET", left_transform="ZSCORE", left_window=2, operator="GT", right_constant=99.0),
            ],
        ),
    )
    res = run_visual_strategy_backtest(wh, mock_fred, mock_mkt, spec)
    assert len(res["equity_curve"]) > 10
    assert res["equity_curve"][0]["time"] > 1_700_000_000

    # 4. Reversed dates and non-positive capital must raise clean ValueError
    with pytest.raises(ValueError):
        run_visual_strategy_backtest(
            wh, mock_fred, mock_mkt, spec.model_copy(update={"start_date": "2025-06-01", "end_date": "2025-01-01"})
        )
    with pytest.raises(ValueError):
        run_visual_strategy_backtest(wh, mock_fred, mock_mkt, spec.model_copy(update={"initial_capital": 0.0}))

    # 5. Reversed explain_price_move_window dates auto-swap cleanly; empty window returns full safe schema
    exp_swapped = explain_price_move_window(wh, mock_fred, mock_mkt, "NVDA", "2025-04-01", "2025-02-01")
    assert exp_swapped["return_pct"] > 0
    exp_empty = explain_price_move_window(wh, mock_fred, mock_mkt, "NVDA", "2099-01-01", "2099-02-01")
    assert "error" in exp_empty and exp_empty["factors"] == [] and exp_empty["catalysts"] == []
    wh.close()


def test_earnings_amc_timing_options_long_put_and_leaps_pop() -> None:
    """Verify 'amc' never misclassifies as 'BMO', Long Put max profit is bounded at $0, and 1095D LEAPS PoP > 0."""
    from app.providers.earnings_calendar_provider import _normalize_timing

    assert _normalize_timing("amc") == "AMC"
    assert _normalize_timing("time-after-hours") == "AMC"
    assert _normalize_timing("bmo") == "BMO"
    assert _normalize_timing("am") == "BMO"

    # Long Put: stock cannot drop below $0 -> max_profit is strictly finite (NOT None / Unlimited!)
    lp = analyze_options_strategy(
        OptionsStrategyRequest(
            symbol="SPY",
            spot=100.0,
            legs=[OptionLegSpec(action="BUY", option_type="PUT", strike=100.0, dte=30, qty=1, premium=5.0, iv=0.25)],
        )
    )
    assert lp["max_profit"] is not None
    assert lp["max_profit"] == pytest.approx(9500.0, abs=10.0)
    assert lp["max_loss"] == pytest.approx(-500.0, abs=5.0)

    # 3-Year LEAP (1095 DTE) Call must compute realistic non-zero PoP (> 15%) rather than 0.0%
    leap_call = analyze_options_strategy(
        OptionsStrategyRequest(
            symbol="NVDA",
            spot=130.0,
            legs=[OptionLegSpec(action="BUY", option_type="CALL", strike=130.0, dte=1095, qty=1, premium=42.0, iv=0.45)],
        )
    )
    assert 15.0 < leap_call["pop_pct"] < 85.0


def test_portfolio_weekend_crypto_nan_free_same_day_order_and_cache_generation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify crypto/weekend leading NaN in SPY never breaks JSON, same-day BUY+SELL orders deterministically, and cache generation blocks stale overwrites."""
    import json
    import threading
    import time as time_mod

    vault_file = tmp_path / "open-terminal" / "portfolio.json"
    monkeypatch.setenv("OPEN_TERMINAL_PORTFOLIO_PATH", str(vault_file))

    wh = WarehouseManager(tmp_path / "port_nan_test.duckdb")

    # Crypto trades 7 days/week (starts Saturday 2025-01-04); SPY only starts Monday 2025-01-06!
    btc_dates = pd.date_range("2025-01-04", periods=40, freq="D")
    spy_dates = pd.date_range("2025-01-06", periods=28, freq="B")
    btc_df = pd.DataFrame({"ts": btc_dates, "open": 90000.0, "high": 91000.0, "low": 89000.0, "close": np.linspace(90000.0, 98000.0, len(btc_dates)), "volume": 1e5})
    spy_df = pd.DataFrame({"ts": spy_dates, "open": 580.0, "high": 585.0, "low": 575.0, "close": np.linspace(580.0, 600.0, len(spy_dates)), "volume": 1e7})

    mock_market = MagicMock()
    mock_market.fetch_ohlcv_many.return_value = {"BTC-USD": btc_df, "SPY": spy_df}
    eng = PortfolioRiskEngine(wh, mock_market)
    eng.clear_all_positions()

    # Same-day BUY + partial SELL must never depend on random UUID sort order!
    eng.add_transaction("BTC-USD", "SELL", 0.5, 95000.0, tx_date="2025-01-05")
    dash = eng.add_transaction("BTC-USD", "BUY", 1.5, 90000.0, tx_date="2025-01-05")
    assert len(dash["positions"]) == 1
    assert dash["positions"][0]["qty"] == pytest.approx(1.0)
    assert eng.get_active_holding_symbols() == ["BTC-USD"]

    # Must be 100% strict JSON-compliant (allow_nan=False -> zero NaN/Infinity!)
    serialized = json.dumps(dash, allow_nan=False)
    assert "BTC-USD" in serialized
    assert len(dash["nav_curve"]) >= 20

    # Validation errors on negative/zero qty
    with pytest.raises(ValueError):
        eng.add_transaction("BTC-USD", "BUY", -1.0, 90000.0)
    with pytest.raises(ValueError):
        eng.add_transaction("BTC-USD", "BUY", 1.0, 90000.0, tx_date="not-a-date")

    # SwrSnapshotCache generation guard: stale background refresh must NOT overwrite fresh put()
    cache = SwrSnapshotCache(wh)
    gate = threading.Event()
    started = threading.Event()

    def slow_stale_producer() -> dict[str, str]:
        started.set()
        gate.wait(timeout=2.0)
        return {"version": "STALE_BG"}

    cache.put("port:gen", {"version": "V1"})
    # Age RAM entry so SWR triggers background refresh
    cache._mem["port:gen"] = (time_mod.monotonic() - 9999.0, {"version": "V1"})
    _ = cache.get_or_compute("port:gen", ttl_sec=1, producer=slow_stale_producer)
    started.wait(timeout=1.0)
    # Concurrent mutation invalidates & puts V2 while slow background refresh is still running
    cache.put("port:gen", {"version": "V2_FRESH"})
    gate.set()
    time_mod.sleep(0.08)
    assert cache.get_or_compute("port:gen", ttl_sec=300, producer=lambda: {"version": "UNEXPECTED"}) == {"version": "V2_FRESH"}
    wh.close()


def test_tandem_weights_sum_to_100_when_model_is_zero() -> None:
    """When one model has implied_price=0, remaining active models must normalize cleanly to 100.0%."""
    mock_suite = {
        "symbol": "TST",
        "dcf": {
            "spot_price": 100.0,
            "assumptions": {
                "base_revenue_m": 1000.0,
                "revenue_growth_pct": 10.0,
                "ebit_margin_pct": 0.0,
                "tax_rate_pct": 21.0,
                "da_pct_rev": 2.0,
                "capex_pct_rev": 5.0,
                "wacc_pct": 10.0,
                "risk_free_rate_pct": 4.2,
                "beta": 1.0,
                "exit_ev_ebitda": 12.0,
                "cash_m": 10.0,
                "debt_m": 5000.0,
                "shares_m": 100.0,
            },
        },
        "scores": {
            "altman_z": {"score": 1.2, "zone": "DISTRESS_RISK"},
            "piotroski_f": {"score": 3, "rating": "WEAK"},
        },
        "comps": {
            "peer_medians": {"forward_pe": 20.0, "ev_ebitda": 12.0},
            "implied_price_peer_fwd_pe": 120.0,
            "implied_price_peer_ev_ebitda": 110.0,
        },
        "macro_betas": {"observations": 0, "r_squared_pct": 0.0, "factors": []},
    }
    res = compute_tandem_valuation_pipeline(
        "TST",
        mock_suite,
        TandemValuationRequest(
            weight_dcf_perpetuity=40,
            weight_dcf_exit_mult=20,
            weight_comps_fwd_pe=20,
            weight_comps_ev_ebitda=20,
            chain_credit_beta_to_wacc=False,
            chain_comps_to_dcf_exit=False,
            chain_quality_to_margin=False,
        ),
    )
    assert sum(m["normalized_weight_pct"] for m in res["models"]) == pytest.approx(100.0, abs=0.2)
    for m in res["models"]:
        if m["implied_price"] <= 0:
            assert m["normalized_weight_pct"] == 0.0


def test_repair_implied_volatility_from_market_fixes_corrupted_leaps_iv() -> None:
    """Yahoo/CBOE corrupted LEAPS IV (e.g. 350% or 0%) must be repaired from live bid/ask mid prices."""
    from app.providers.market_derivatives_provider import (
        _bs_price_vectorized,
        repair_implied_volatility_from_market,
    )

    spot = 180.0
    tte = 185.0 / 365.0
    r = 0.043
    strikes = np.array([150.0, 180.0, 210.0, 240.0])
    is_call = np.array([True, True, True, True])
    true_iv = np.array([0.52, 0.48, 0.46, 0.49])
    mids = _bs_price_vectorized(spot, strikes, tte, r, true_iv, is_call)

    corrupted = np.array([3.50, 0.0001, np.nan, 0.49])
    repaired = repair_implied_volatility_from_market(
        spot=spot,
        strikes=strikes,
        tte_years=tte,
        risk_free_rate=r,
        reported_iv=corrupted,
        bid=mids - 0.10,
        ask=mids + 0.10,
        last_price=mids,
        is_call=is_call,
    )
    assert np.allclose(repaired, true_iv, atol=0.005)


def test_theta_decay_schedule_deep_itm_put_enforces_intrinsic_floor_and_day0_theta() -> None:
    """Deep-ITM equity puts must not drop below intrinsic or emit >100% phases; ATM 185D exposes Day-0 BS theta."""
    from app.analytics.options_strategy import ThetaDecayRequest, compute_theta_decay_schedule

    deep_put = compute_theta_decay_schedule(
        ThetaDecayRequest(
            symbol="NVDA",
            spot=140.0,
            strike=200.0,
            option_type="PUT",
            action="BUY",
            qty=1,
            dte=185,
            iv=0.45,
        )
    )
    assert all(row["option_price"] >= 60.0 - 1e-6 for row in deep_put["schedule"])
    assert deep_put["summary"]["initial_extrinsic_value"] >= 0.0
    for ph in deep_put["phases"]:
        assert 0.0 <= ph["pct_of_total_decay"] <= 100.0

    mod_put = compute_theta_decay_schedule(
        ThetaDecayRequest(
            symbol="NVDA",
            spot=140.0,
            strike=180.0,
            option_type="PUT",
            action="BUY",
            qty=1,
            dte=185,
            iv=0.45,
        )
    )
    assert all(row["option_price"] >= 40.0 - 1e-6 for row in mod_put["schedule"])
    assert sum(ph["pct_of_total_decay"] for ph in mod_put["phases"]) == pytest.approx(100.0, abs=0.3)

    atm_call = compute_theta_decay_schedule(
        ThetaDecayRequest(
            symbol="NVDA",
            spot=180.0,
            strike=180.0,
            option_type="CALL",
            action="BUY",
            qty=1,
            dte=185,
            iv=0.50,
        )
    )
    # Day 0 BS theta on 185D ATM NVDA Call is around -$0.0765/sh (-$7.65/contract), much slower than avg -$14.67/contract
    assert -0.10 < atm_call["summary"]["day0_theta_per_share"] < -0.05
    assert atm_call["summary"]["day0_theta_dollars"] == pytest.approx(
        atm_call["summary"]["day0_theta_per_share"] * 100.0, abs=0.05
    )
    assert abs(atm_call["summary"]["day0_theta_dollars"]) < abs(atm_call["summary"]["avg_daily_theta_dollars"])


def test_heatmap_catalog_covers_all_5_asset_classes_with_both_usd_and_cad() -> None:
    """Every heatmap micro-tab must supply both USD and CAD constituents with unique symbols and positive weights."""
    from app.providers.heatmap_provider import HEATMAP_CATEGORIES, MarketHeatmapProvider, _extract_heatmap_quote

    expected = {"EQUITIES", "ETFS", "CREDIT_BONDS", "COMMODITIES", "FUTURES"}
    assert expected.issubset(set(HEATMAP_CATEGORIES.keys()))

    for cat_key in expected:
        spec = HEATMAP_CATEGORIES[cat_key]
        items = spec["items"]
        syms = [e[0] for e in items]
        assert len(syms) == len(set(syms)), f"Duplicate symbols in {cat_key}"
        usd_items = [e for e in items if e[4] == "USD"]
        cad_items = [e for e in items if e[4] == "CAD"]
        assert len(usd_items) >= 20, f"Too few USD entries in {cat_key}"
        assert len(cad_items) >= 15, f"Too few CAD entries in {cat_key}"
        assert all(e[5] > 0 for e in items), f"Non-positive weight in {cat_key}"

    # Verify 1D / 5D / 1M return extraction math offline
    dates = pd.date_range("2026-11-10", periods=22, freq="B")
    frame = pd.DataFrame({"Close": np.linspace(100.0, 121.0, 22), "Volume": np.full(22, 1_500_000.0)}, index=dates)
    q = _extract_heatmap_quote("RY.TO", frame)
    assert q is not None
    assert q["last"] == 121.0
    assert q["chg_1d_pct"] == pytest.approx((121.0 - 120.0) / 120.0 * 100.0, abs=0.02)
    assert q["chg_5d_pct"] == pytest.approx((121.0 - 116.0) / 116.0 * 100.0, abs=0.02)
    assert q["chg_1m_pct"] == pytest.approx(21.0, abs=0.02)
    assert q["dollar_vol_m"] == pytest.approx(121.0 * 1.5, abs=0.1)

    # Verify provider payload structure with mocked batch downloader
    prov = MarketHeatmapProvider()
    prov._batch_download_1mo = lambda syms, force=False: {  # type: ignore[method-assign]
        s: {
            "last": 100.0,
            "chg_1d": 1.5,
            "chg_1d_pct": 1.5,
            "chg_5d_pct": 3.0,
            "chg_1m_pct": 5.0,
            "volume": 1_000_000.0,
            "dollar_vol_m": 100.0,
            "trend_5d": [97.0, 98.0, 99.0, 100.0],
        }
        for s in syms
    }
    res = prov.get_category_heatmap("FUTURES")
    assert res["category"] == "FUTURES"
    assert res["counts"]["usd"] >= 20
    assert res["counts"]["cad"] >= 15
    assert res["counts"]["total"] == res["counts"]["usd"] + res["counts"]["cad"]
    assert res["weighted_chg_1d_pct"] == pytest.approx(1.5, abs=0.05)


def test_whole_market_movers_normalization_and_us_ca_ranking() -> None:
    """WholeMarketMoversProvider must normalize Yahoo screener quotes and rank US+CA gainers, losers, volume & extended."""
    from app.providers.movers_provider import WholeMarketMoversProvider, _normalize_yf_screener_quote

    q_us = _normalize_yf_screener_quote(
        {
            "symbol": "SMCI",
            "shortName": "Super Micro Computer",
            "regularMarketPrice": 48.50,
            "regularMarketChange": 7.20,
            "regularMarketChangePercent": 17.43,
            "regularMarketVolume": 85_000_000,
            "averageDailyVolume3Month": 25_000_000,
            "marketCap": 28_500_000_000,
            "currency": "USD",
            "fullExchangeName": "NasdaqGS",
            "fiftyDayAverageChangePercent": 0.342,
        },
        "USD",
    )
    assert q_us is not None
    assert q_us["rel_vol"] == pytest.approx(3.4, abs=0.01)
    assert q_us["market_cap_b"] == 28.5
    assert q_us["ext_50d_pct"] == pytest.approx(34.2, abs=0.05)

    q_ca = _normalize_yf_screener_quote(
        {
            "symbol": "SHOP.TO",
            "shortName": "Shopify Inc.",
            "regularMarketPrice": 152.0,
            "regularMarketChange": -9.50,
            "regularMarketChangePercent": -5.88,
            "regularMarketVolume": 4_200_000,
            "averageDailyVolume3Month": 1_400_000,
            "marketCap": 195_000_000_000,
            "currency": "CAD",
            "fullExchangeName": "Toronto",
            "fiftyDayAverageChangePercent": -0.215,
        },
        "CAD",
    )
    assert q_ca is not None
    assert q_ca["display_symbol"] == "SHOP"
    assert q_ca["currency"] == "CAD"
    assert q_ca["rel_vol"] == pytest.approx(3.0, abs=0.01)

    prov = WholeMarketMoversProvider()

    def _mock_scan(reg: str, _min_cap: float) -> dict[str, list[dict[str, Any]]]:
        if reg == "us":
            return {"gainers": [q_us], "losers": [], "actives": [q_us]}
        return {"gainers": [], "losers": [q_ca], "actives": [q_ca]}

    prov._scan_region = _mock_scan  # type: ignore[method-assign]
    out = prov.get_whole_market_movers(market="ALL", cap_tier="MID_LARGE", limit=20)
    assert out["counts"]["usd"] == 1
    assert out["counts"]["cad"] == 1
    assert out["gainers"][0]["symbol"] == "SMCI"
    assert out["losers"][0]["symbol"] == "SHOP.TO"
    assert out["extended"][0]["symbol"] == "SMCI"
    assert out["most_active"][0]["symbol"] == "SMCI"


def test_fast_quote_client_v8_parser_and_shared_ram_cache_reuse() -> None:
    """FastQuoteClient must parse Yahoo v8 chart JSON accurately and reuse cached symbols with zero duplicate calls."""
    from app.providers.fast_quotes import FastQuoteClient, _parse_chart_json

    sample_json = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "regularMarketPrice": 182.50,
                        "regularMarketVolume": 52_000_000,
                        "regularMarketDayHigh": 184.00,
                        "regularMarketDayLow": 179.25,
                    },
                    "indicators": {
                        "quote": [
                            {
                                "close": [160.0, 165.0, 170.0, 172.0, 175.0, 178.0, 180.0, 182.5],
                                "volume": [40e6, 42e6, 41e6, 39e6, 45e6, 48e6, 50e6, 52e6],
                            }
                        ]
                    },
                }
            ]
        }
    }
    parsed = _parse_chart_json("NVDA", sample_json)
    assert parsed is not None
    assert parsed["last"] == 182.5
    assert parsed["chg_1d_pct"] == pytest.approx((182.5 - 180.0) / 180.0 * 100.0, abs=0.02)
    assert parsed["chg_5d_pct"] == pytest.approx((182.5 - 170.0) / 170.0 * 100.0, abs=0.02)
    assert parsed["chg_1m_pct"] == pytest.approx((182.5 - 160.0) / 160.0 * 100.0, abs=0.02)
    assert parsed["dollar_vol_m"] == pytest.approx(182.5 * 52.0, abs=0.2)

    client = FastQuoteClient(cache_ttl_sec=60.0, max_workers=4)
    calls: list[str] = []

    def _fake_v8(sym: str, _rng: str = "1mo") -> dict[str, Any]:
        calls.append(sym)
        return {**parsed, "symbol": sym}

    client._fetch_single_v8 = _fake_v8  # type: ignore[method-assign]

    # First call fetches AAPL + NVDA
    r1 = client.fetch_quotes_batch(["AAPL", "NVDA"], fallback_yf=False)
    assert set(r1.keys()) == {"AAPL", "NVDA"}
    assert len(calls) == 2

    # Second call across overlapping symbols must ONLY fetch MSFT (reuses AAPL + NVDA from shared RAM pool!)
    r2 = client.fetch_quotes_batch(["AAPL", "NVDA", "MSFT"], fallback_yf=False)
    assert set(r2.keys()) == {"AAPL", "NVDA", "MSFT"}
    assert calls.count("AAPL") == 1
    assert calls.count("NVDA") == 1
    assert calls.count("MSFT") == 1


def test_options_five_greeks_rho_parity_microstructure_and_ivr_ivp_tiers(tmp_path: Path) -> None:
    """Verify Rho put-call parity, Spread/Lambda/Vol-OI microstructure, 3-tier IVR/IVP, and Strategy/Theta Rho + Leverage."""
    from datetime import date, timedelta
    from app.providers.market_derivatives_provider import (
        compute_black_scholes_greeks,
        compute_contract_microstructure,
        compute_iv_rank_and_percentile,
    )

    # 1. Exact Black-Scholes Rho Put-Call Parity: rho_call - rho_put == K * T * exp(-r*T) / 100
    spot, strike, tte, r, iv = 180.0, 185.0, 180.0 / 365.0, 0.043, 0.38
    g = compute_black_scholes_greeks(
        spot=spot,
        strikes=np.array([strike, strike]),
        tte_years=tte,
        risk_free_rate=r,
        iv=np.array([iv, iv]),
        is_call=np.array([True, False]),
    )
    rho_call, rho_put = float(g["rho"][0]), float(g["rho"][1])
    expected_parity = strike * tte * float(np.exp(-r * tte)) / 100.0
    assert rho_call > 0.0
    assert rho_put < 0.0
    assert (rho_call - rho_put) == pytest.approx(expected_parity, abs=1e-3)

    # 2. Microstructure: Bid-Ask Spread ($ & %), Leverage/Elasticity Lambda, Vol/OI, and penny-price guard
    micro = compute_contract_microstructure(spot=200.0, delta=0.50, bid=9.80, ask=10.20, mid=10.00, volume=1500, oi=1000)
    assert micro["spread"] == pytest.approx(0.40)
    assert micro["spread_pct"] == pytest.approx(4.0)
    assert micro["lambda"] == pytest.approx(10.0)
    assert micro["vol_oi"] == pytest.approx(1.5)

    penny_guard = compute_contract_microstructure(spot=200.0, delta=0.01, bid=0.0, ask=0.01, mid=0.01, volume=10, oi=0)
    assert penny_guard["spread"] is None
    assert penny_guard["lambda"] is None
    assert penny_guard["vol_oi"] is None

    # 3. 3-Tier IV Rank / IV Percentile calculator
    wh = WarehouseManager(tmp_path / "ivr_tiers_test.duckdb")
    dates_1y = pd.date_range("2025-01-02", periods=260, freq="B")
    rng = np.random.default_rng(42)
    rets = rng.normal(0.0, 0.015, size=len(dates_1y))
    closes = 100.0 * np.exp(np.cumsum(rets))
    bars_1y = pd.DataFrame({"ts": dates_1y, "close": closes})

    # Tier 1: Mapped CBOE Volatility Index (SPY -> ^VIX)
    vix_vals = np.linspace(12.0, 32.0, 100)
    vix_df = pd.DataFrame({"ts": dates_1y[-100:], "close": vix_vals})
    tier1 = compute_iv_rank_and_percentile(wh, "SPY", current_atm_iv_pct=22.0, rv_20d_pct=18.0, bars_1y=bars_1y, vol_index_bars=vix_df)
    assert tier1["iv_rank_source"] == "52W VIX"
    assert tier1["iv_rank_pct"] == pytest.approx(50.0, abs=1.0)
    assert 45.0 <= tier1["iv_percentile_pct"] <= 55.0
    assert tier1["iv_52w_low"] == pytest.approx(12.0, abs=0.1)
    assert tier1["iv_52w_high"] == pytest.approx(32.0, abs=0.1)

    # Tier 2: Accumulated DuckDB iv_history (>= 30 days) for an unmapped ticker (NVDA)
    base_dt = date.today() - timedelta(days=45)
    for i in range(40):
        obs = (base_dt + timedelta(days=i)).isoformat()
        wh.upsert_iv_history("NVDA", obs, 30.0 + float(i), 35.0)
    tier2 = compute_iv_rank_and_percentile(wh, "NVDA", current_atm_iv_pct=50.0, rv_20d_pct=40.0, bars_1y=bars_1y)
    assert tier2["iv_rank_source"] == "52W IV HIST"
    assert 45.0 <= tier2["iv_rank_pct"] <= 55.0

    # Tier 3: Unmapped ticker with no history -> 52W HV-BAND from rolling 20D realized vol
    tier3 = compute_iv_rank_and_percentile(wh, "TSLA", current_atm_iv_pct=24.0, rv_20d_pct=24.0, bars_1y=bars_1y)
    assert tier3["iv_rank_source"] == "52W HV-BAND"
    assert 0.0 <= tier3["iv_rank_pct"] <= 100.0
    assert 0.0 <= tier3["iv_percentile_pct"] <= 100.0
    wh.close()

    # 4. Strategy Architect Net Rho + Effective Leverage & Theta Lab Rho + Leverage
    long_call = analyze_options_strategy(
        OptionsStrategyRequest(
            symbol="NVDA",
            spot=180.0,
            legs=[OptionLegSpec(action="BUY", option_type="CALL", strike=180.0, dte=180, qty=1, premium=20.0, iv=0.40)],
        )
    )
    assert long_call["greeks"]["rho_per_1pct"] > 0.0
    assert long_call["effective_leverage"] == pytest.approx((long_call["greeks"]["delta"] * 180.0) / 2000.0, abs=0.1)

    stock_pos = analyze_options_strategy(
        OptionsStrategyRequest(
            symbol="NVDA",
            spot=180.0,
            legs=[OptionLegSpec(action="BUY", option_type="STOCK", strike=180.0, dte=30, qty=1, premium=180.0, iv=0.40)],
        )
    )
    assert stock_pos["effective_leverage"] == pytest.approx(1.0, abs=0.05)

    theta_res = compute_theta_decay_schedule(
        ThetaDecayRequest(symbol="NVDA", spot=180.0, strike=180.0, option_type="CALL", action="BUY", qty=1, dte=180, iv=0.40)
    )
    assert theta_res["summary"]["day0_rho_per_share"] > 0.0
    assert theta_res["summary"]["day0_leverage"] is not None and theta_res["summary"]["day0_leverage"] > 1.0
    assert theta_res["schedule"][0]["rho"] > 0.0
    assert theta_res["schedule"][-1]["rho"] == 0.0
    assert theta_res["schedule"][0]["leverage"] > 1.0

    # 5. Smart expected-move wing selector on a wide 140-strike chain keeps Iron Condor realistic (not ±40% OTM)
    from app.analytics.options_strategy import build_strategy_preset_legs

    wide_chain = [
        {"strike": float(40 + i * 2), "call_mid": 5.0, "put_mid": 5.0, "call_iv": 40.0, "put_iv": 41.0}
        for i in range(140)
    ]
    ic_legs = build_strategy_preset_legs("IRON_CONDOR", spot=180.0, chain=wide_chain, dte=30, expected_move_dollars=20.0)
    assert len(ic_legs) == 4
    ic_strikes = [lg["strike"] for lg in ic_legs]
    assert ic_strikes == sorted(ic_strikes)
    assert len(set(ic_strikes)) == 4
    assert all(abs(k - 180.0) / 180.0 < 0.25 for k in ic_strikes)


def test_industry_specific_dcf_models_auto_detection_and_economics() -> None:
    """Verify all 6 industry DCF templates (Tech/SaaS 10Y+SBC, Bank DDM, REIT AFFO/NAV, Energy, Pharma LOE, Standard) + Tandem integration."""
    from app.analytics.valuation_models import detect_industry_dcf_template

    # 1. Sector/industry auto-detection (including FinTech payment network exception vs Banks)
    assert detect_industry_dcf_template("NVDA", "Technology", "Semiconductors") == "TECH_SAAS"
    assert detect_industry_dcf_template("JPM", "Financial Services", "Banks - Diversified") == "BANK_FINANCIAL"
    assert detect_industry_dcf_template("V", "Financial Services", "Credit Services") == "TECH_SAAS"
    assert detect_industry_dcf_template("O", "Real Estate", "REIT - Retail") == "REIT"
    assert detect_industry_dcf_template("XOM", "Energy", "Oil & Gas Integrated") == "ENERGY_COMMODITIES"
    assert detect_industry_dcf_template("LLY", "Healthcare", "Drug Manufacturers - General") == "HEALTHCARE_PHARMA"
    assert detect_industry_dcf_template("COST", "Consumer Defensive", "Discount Stores") == "STANDARD"

    # 2. Tech / Semis & SaaS: 10Y horizon + explicit SBC drag lowers fair value
    tech_info = {
        "sector": "Technology",
        "industry": "Semiconductors",
        "currentPrice": 180.0,
        "sharesOutstanding": 24_000_000_000,
        "totalRevenue": 130_000_000_000,
        "totalCash": 40_000_000_000,
        "totalDebt": 10_000_000_000,
        "beta": 1.6,
        "revenueGrowth": 0.28,
        "operatingMargins": 0.58,
    }
    tech_with_sbc = compute_dcf_and_reverse_dcf(
        "NVDA", rf_rate_pct=4.25, overrides=DcfOverrideInput(sbc_pct_rev=8.0), info=tech_info
    )
    tech_no_sbc = compute_dcf_and_reverse_dcf(
        "NVDA", rf_rate_pct=4.25, overrides=DcfOverrideInput(sbc_pct_rev=0.0), info=tech_info
    )
    assert tech_with_sbc["model_type"] == "TECH_SAAS"
    assert len(tech_with_sbc["projections"]) == 10
    assert tech_with_sbc["intrinsic_perpetuity"] < tech_no_sbc["intrinsic_perpetuity"]
    assert any("Rule of 40" in k["label"] for k in tech_with_sbc["industry_kpis"])

    # 3. Bank / Financial Excess Return DDM: ROE == Ke implies Excess Return PV == Book Value per share!
    bank_info = {
        "sector": "Financial Services",
        "industry": "Banks - Diversified",
        "currentPrice": 200.0,
        "sharesOutstanding": 2_800_000_000,
        "totalRevenue": 160_000_000_000,
        "bookValue": 110.0,
        "returnOnEquity": 0.16,
        "payoutRatio": 0.30,
        "beta": 1.1,
    }
    bank_par = compute_dcf_and_reverse_dcf(
        "JPM",
        rf_rate_pct=4.25,
        overrides=DcfOverrideInput(roe_pct=10.0, wacc_pct=10.0, book_value_per_share=110.0),
        info=bank_info,
    )
    assert bank_par["model_type"] == "BANK_FINANCIAL"
    assert bank_par["intrinsic_perpetuity"] == pytest.approx(110.0, abs=0.5)

    bank_hi_roe = compute_dcf_and_reverse_dcf(
        "JPM",
        rf_rate_pct=4.25,
        overrides=DcfOverrideInput(roe_pct=16.0, wacc_pct=10.0, book_value_per_share=110.0),
        info=bank_info,
    )
    assert bank_hi_roe["intrinsic_perpetuity"] > 150.0
    assert bank_hi_roe["reverse_dcf_implied_cagr_pct"] is not None
    assert bank_hi_roe["reverse_dcf_implied_cagr_pct"] > 10.0

    # 4. REIT AFFO + Cap-Rate NAV: lower Cap Rate yields higher Cap-Rate NAV/share
    reit_info = {
        "sector": "Real Estate",
        "industry": "REIT - Retail",
        "currentPrice": 60.0,
        "sharesOutstanding": 850_000_000,
        "totalRevenue": 5_200_000_000,
        "totalCash": 500_000_000,
        "totalDebt": 24_000_000_000,
        "beta": 0.85,
        "revenueGrowth": 0.05,
        "operatingMargins": 0.40,
    }
    reit_lo_cap = compute_dcf_and_reverse_dcf("O", overrides=DcfOverrideInput(cap_rate_pct=5.5), info=reit_info)
    reit_hi_cap = compute_dcf_and_reverse_dcf("O", overrides=DcfOverrideInput(cap_rate_pct=7.5), info=reit_info)
    assert reit_lo_cap["model_type"] == "REIT"
    assert reit_lo_cap["assumptions"]["cap_rate_nav_per_share"] > reit_hi_cap["assumptions"]["cap_rate_nav_per_share"]

    # 5. Energy & Commodities: +20% commodity deck shock strictly beats -20% shock
    energy_info = {
        "sector": "Energy",
        "industry": "Oil & Gas Integrated",
        "currentPrice": 115.0,
        "sharesOutstanding": 4_400_000_000,
        "totalRevenue": 340_000_000_000,
        "totalCash": 25_000_000_000,
        "totalDebt": 40_000_000_000,
        "beta": 0.95,
        "revenueGrowth": 0.04,
        "operatingMargins": 0.16,
    }
    en_bull = compute_dcf_and_reverse_dcf("XOM", overrides=DcfOverrideInput(commodity_shock_pct=20.0), info=energy_info)
    en_bear = compute_dcf_and_reverse_dcf("XOM", overrides=DcfOverrideInput(commodity_shock_pct=-20.0), info=energy_info)
    assert en_bull["model_type"] == "ENERGY_COMMODITIES"
    assert en_bull["intrinsic_blended"] > en_bear["intrinsic_blended"] * 1.4

    # 6. Healthcare / Pharma 10Y LOE fade: higher patent cliff haircut lowers fair value
    pharma_info = {
        "sector": "Healthcare",
        "industry": "Drug Manufacturers - General",
        "currentPrice": 800.0,
        "sharesOutstanding": 900_000_000,
        "totalRevenue": 45_000_000_000,
        "totalCash": 5_000_000_000,
        "totalDebt": 28_000_000_000,
        "beta": 0.75,
        "revenueGrowth": 0.22,
        "operatingMargins": 0.36,
    }
    ph_low_loe = compute_dcf_and_reverse_dcf("LLY", overrides=DcfOverrideInput(loe_haircut_pct=5.0), info=pharma_info)
    ph_high_loe = compute_dcf_and_reverse_dcf("LLY", overrides=DcfOverrideInput(loe_haircut_pct=30.0), info=pharma_info)
    assert ph_low_loe["model_type"] == "HEALTHCARE_PHARMA"
    assert len(ph_low_loe["projections"]) == 10
    assert ph_low_loe["intrinsic_perpetuity"] > ph_high_loe["intrinsic_perpetuity"]

    # 7. Tandem pipeline routes Bank DDM cleanly with bank-specific labels (without injecting EV/EBITDA into P/B)
    bank_suite = {
        "symbol": "JPM",
        "dcf": bank_hi_roe,
        "scores": {"altman_z": {"score": 3.2, "zone": "SAFE"}, "piotroski_f": {"score": 7, "rating": "STRONG"}},
        "comps": {"peer_medians": {"forward_pe": 13.0, "ev_ebitda": 11.0}, "implied_price_peer_fwd_pe": 210.0, "implied_price_peer_ev_ebitda": None},
        "macro_betas": {"observations": 100, "r_squared_pct": 50.0, "factors": []},
    }
    tandem_bank = compute_tandem_valuation_pipeline("JPM", bank_suite, TandemValuationRequest())
    assert tandem_bank["tandem_fair_value"] > 100.0
    assert any("Bank" in m["label"] for m in tandem_bank["models"])


def test_corporate_bonds_semi_annual_pricing_and_relative_comparator(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify exact semi-annual bond pricing/duration/convexity, NVDA vs IG/HY/peer spread ordering, and uncurated fallback."""
    from app.providers.corporate_bonds_provider import (
        CorporateBondsProvider,
        compute_bond_rate_shocks,
        price_bond_semi_annual,
    )

    # 1. Exact Par Bond Identity: 5.0% coupon @ 5.0% YTM for 10Y must price at exact 100.00!
    par = price_bond_semi_annual(coupon_pct=5.0, ytm_pct=5.0, years_to_maturity=10.0)
    assert par["price"] == pytest.approx(100.0, abs=0.02)
    assert 7.5 < par["mod_duration"] < 8.1
    assert par["convexity"] > 50.0
    assert par["dv01_per_10k"] > 7.0

    # Discount bond & positive convexity check: -100bp gain > +100bp loss magnitude
    shocks = compute_bond_rate_shocks(5.0, 5.0, 10.0, par["price"], par["current_yield_pct"])
    sh_map = {s["shock_bps"]: s for s in shocks}
    assert sh_map[0]["price_return_pct"] == pytest.approx(0.0, abs=0.02)
    assert sh_map[-100]["price_return_pct"] > abs(sh_map[100]["price_return_pct"])

    # 2. Corporate Bonds & Relative Value Comparator (offline deterministic mocked FRED + ticker info)
    mock_fred = MagicMock()
    mock_fred.get_yield_curve_snapshot.return_value = {
        "dates": {"current": "2026-12-16"},
        "curve": [
            {"tenor": "1Y", "years": 1.0, "current": 4.20},
            {"tenor": "2Y", "years": 2.0, "current": 4.10},
            {"tenor": "5Y", "years": 5.0, "current": 4.15},
            {"tenor": "10Y", "years": 10.0, "current": 4.30},
            {"tenor": "30Y", "years": 30.0, "current": 4.55},
        ],
    }
    mock_fred.sync_series.return_value = pd.DataFrame()  # uses realistic fallback ICE BofA OAS benchmarks

    monkeypatch.setattr(
        "app.providers.corporate_bonds_provider._get_cached_ticker_info",
        lambda sym: {
            "shortName": f"{sym} Corp.",
            "sector": "Technology",
            "marketCap": 80_000_000_000,
            "totalDebt": 10_000_000_000,
            "totalCash": 12_000_000_000,
            "ebitda": 18_000_000_000,
        },
    )

    prov = CorporateBondsProvider(mock_fred)
    comp = prov.get_corporate_bonds_comparison("NVDA", compare_symbols=["MSFT", "INTC", "F"])
    assert comp["primary"]["symbol"] == "NVDA"
    assert comp["primary"]["source"] == "SEC_10K_DEBT_SCHEDULE"
    assert len(comp["primary"]["bonds"]) >= 5
    # AA- NVDA trades tighter than ICE BofA IG Master, wider than UST, and tighter than BBB+ INTC & crossover F!
    assert comp["primary"]["summary"]["avg_spread_ust_bps"] > 0.0
    assert comp["primary"]["summary"]["avg_vs_ig_bps"] < 0.0

    peer_by_sym = {p["symbol"]: p for p in comp["peers"]}
    assert set(peer_by_sym.keys()) == {"MSFT", "INTC", "F"}
    assert peer_by_sym["MSFT"]["summary"]["avg_spread_ust_bps"] < comp["primary"]["summary"]["avg_spread_ust_bps"]
    assert peer_by_sym["INTC"]["summary"]["avg_spread_ust_bps"] > comp["primary"]["summary"]["avg_spread_ust_bps"]
    assert peer_by_sym["F"]["summary"]["avg_vs_ig_bps"] > 0.0

    # Comparison matrix includes PRIMARY + 3 PEERS + 5 BENCHMARKS
    mat_by_code = {r["code"]: r for r in comp["comparison_matrix"]}
    assert mat_by_code["NVDA"]["delta_10y_vs_primary_bps"] == 0.0
    assert mat_by_code["UST"]["delta_10y_vs_primary_bps"] < 0.0
    assert mat_by_code["IG_MASTER"]["delta_10y_vs_primary_bps"] > 0.0
    assert mat_by_code["HY_MASTER"]["delta_10y_vs_primary_bps"] > mat_by_code["IG_MASTER"]["delta_10y_vs_primary_bps"]

    # 3. Uncurated ticker fallback cleanly constructs balance-sheet-implied bond ladder
    fallback_comp = prov.get_corporate_bonds_comparison("ACME", compare_symbols=["NVDA"])
    assert fallback_comp["primary"]["symbol"] == "ACME"
    assert fallback_comp["primary"]["source"] == "BALANCE_SHEET_IMPLIED"
    assert len(fallback_comp["primary"]["bonds"]) == 5


def test_live_sec_edgar_bond_parser_and_provider_integration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify FilingSummary R*.htm selection, 10-K table & 424B5/FWP CUSIP parsing, structured-note guard, and DuckDB cache reuse."""
    from datetime import date
    from app.providers.corporate_bonds_provider import CorporateBondsProvider
    from app.providers.sec_bond_parser import (
        parse_bonds_from_sec_html,
        select_debt_reports_from_filing_summary,
    )

    # 1. FilingSummary.xml Debt Footnote report selection (ignores Leases / Tax / Goodwill)
    summary_xml = """<?xml version="1.0"?>
    <FilingSummary><MyReports>
      <Report><ShortName>Income Taxes (Details)</ShortName><HtmlFileName>R41.htm</HtmlFileName></Report>
      <Report><ShortName>Leases (Tables)</ShortName><HtmlFileName>R45.htm</HtmlFileName></Report>
      <Report><ShortName>Long-Term Debt (Details)</ShortName><HtmlFileName>R52.htm</HtmlFileName></Report>
      <Report><ShortName>Debt and Derivative Instruments (Tables)</ShortName><HtmlFileName>R53.htm</HtmlFileName></Report>
      <Report><ShortName>Goodwill and Intangibles</ShortName><HtmlFileName>R30.htm</HtmlFileName></Report>
    </MyReports></FilingSummary>"""
    selected = select_debt_reports_from_filing_summary(summary_xml)
    assert [fname for _, fname in selected] == ["R52.htm", "R53.htm"]

    # 2. SEC 10-K Debt Footnote HTML table parsing (in millions & in thousands scaling + matured bond filtering)
    tenk_html_millions = """<html><body><p>Note 5 — Long-Term Debt (in millions)</p><table>
      <tr><td>2.95% Senior Notes due June 15, 2029</td><td>$1,750</td><td>$1,750</td></tr>
      <tr><td>4.95% Senior Notes due September 15, 2034</td><td>$2,000</td><td>$1,990</td></tr>
      <tr><td>3.30% Senior Notes due April 15, 2040</td><td>$1,250</td><td>$1,250</td></tr>
      <tr><td>2.125% Senior Notes due September 15, 2026</td><td>$1,000</td><td>$1,000</td></tr>
    </table></body></html>"""
    parsed_m = parse_bonds_from_sec_html(tenk_html_millions, today=date(2026, 12, 16))
    assert len(parsed_m) == 3  # matured Sep 2026 note excluded!
    assert parsed_m[0]["coupon_pct"] == pytest.approx(2.95)
    assert parsed_m[0]["maturity_date"] == "2029-06-15"
    assert parsed_m[0]["principal_m"] == 1750
    assert parsed_m[1]["principal_m"] == 2000

    tenk_html_thousands = """<html><body><p>Schedule of Long-Term Debt ($ in thousands)</p><table>
      <tr><td>5.125% Senior Secured Notes due May 1, 2031</td><td>$850,000</td></tr>
    </table></body></html>"""
    parsed_k = parse_bonds_from_sec_html(tenk_html_thousands, today=date(2026, 12, 16))
    assert len(parsed_k) == 1
    assert parsed_k[0]["principal_m"] == 850
    assert parsed_k[0]["seniority"] == "Senior Secured"

    # 3. 424B5 / FWP pricing term sheet CUSIP extraction + structured-note guard
    fwp_html = """<html><body>
      <p>Pricing Term Sheet: $1,500,000,000 5.300% Senior Notes due March 15, 2054. CUSIP: 437076DB5.</p>
    </body></html>"""
    parsed_fwp = parse_bonds_from_sec_html(fwp_html, today=date(2026, 12, 16), reject_structured=True)
    assert len(parsed_fwp) == 1
    assert parsed_fwp[0]["coupon_pct"] == pytest.approx(5.30)
    assert parsed_fwp[0]["principal_m"] == 1500
    assert parsed_fwp[0]["cusip"] == "437076DB5"

    structured_html = """<html><body>
      <p>Autocallable Contingent Income Barrier Notes Linked to the Worst-Performing S&P 500 Index
      11.50% Senior Notes due May 1, 2030.</p>
    </body></html>"""
    assert parse_bonds_from_sec_html(structured_html, today=date(2026, 12, 16), reject_structured=True) == []

    # 4. End-to-end CorporateBondsProvider Tier 1 SEC_EDGAR_LIVE + DuckDB cache reuse for uncurated S&P 500 issuer (HD)
    wh = WarehouseManager(tmp_path / "sec_live_bonds.duckdb")
    mock_edgar = MagicMock()
    mock_edgar.warehouse = wh
    mock_edgar.resolve_cik.return_value = ("0000354950", "HOME DEPOT, INC.")

    sec_calls: list[str] = []

    def fake_sec_get(url: str) -> MagicMock:
        sec_calls.append(url)
        resp = MagicMock()
        if url.endswith("CIK0000354950.json"):
            resp.json.return_value = {
                "name": "HOME DEPOT, INC.",
                "filings": {
                    "recent": {
                        "form": ["FWP", "10-K"],
                        "filingDate": ["2026-06-12", "2026-03-20"],
                        "accessionNumber": ["0001193125-26-111111", "0000354950-26-000012"],
                        "primaryDocument": ["d123fwp.htm", "hd-20260201.htm"],
                    }
                },
            }
        elif url.endswith("FilingSummary.xml"):
            resp.text = summary_xml
        elif url.endswith("R52.htm"):
            resp.text = tenk_html_millions
        elif url.endswith("R53.htm"):
            resp.text = "<html><body>No extra bonds</body></html>"
        elif url.endswith("d123fwp.htm"):
            resp.text = fwp_html
        else:
            resp.text = ""
        return resp

    mock_edgar._sec_get.side_effect = fake_sec_get

    mock_fred = MagicMock()
    mock_fred.get_yield_curve_snapshot.return_value = {
        "dates": {"current": "2026-12-16"},
        "curve": [
            {"tenor": "2Y", "years": 2.0, "current": 4.10},
            {"tenor": "5Y", "years": 5.0, "current": 4.15},
            {"tenor": "10Y", "years": 10.0, "current": 4.30},
            {"tenor": "30Y", "years": 30.0, "current": 4.55},
        ],
    }
    mock_fred.sync_series.return_value = pd.DataFrame()

    monkeypatch.setattr(
        "app.providers.corporate_bonds_provider._get_cached_ticker_info",
        lambda sym: {
            "shortName": "The Home Depot, Inc." if sym == "HD" else f"{sym} Corp.",
            "sector": "Consumer Cyclical",
            "marketCap": 380_000_000_000,
            "totalDebt": 52_000_000_000,
            "totalCash": 3_000_000_000,
            "ebitda": 24_000_000_000,
        },
    )

    prov = CorporateBondsProvider(mock_fred, mock_edgar)
    res1 = prov.get_corporate_bonds_comparison("HD", compare_symbols=["WMT"])
    assert res1["primary"]["source"] == "SEC_EDGAR_LIVE"
    assert res1["primary"]["cik"] == "0000354950"
    assert "10-K (2026-03-20)" in res1["primary"]["sec_filing_label"]
    assert "FWP (2026-06-12)" in res1["primary"]["sec_filing_label"]
    assert res1["primary"]["sec_filing_url"].startswith("https://www.sec.gov/Archives/edgar/data/354950/")
    assert len(res1["primary"]["bonds"]) == 4  # 3 active 10-K notes + 1 post-10-K FWP note
    fwp_bond = next(b for b in res1["primary"]["bonds"] if b["maturity_date"] == "2054-03-15")
    assert fwp_bond["cusip"] == "437076DB5"
    assert fwp_bond["principal_m"] == 1500

    # Warm DuckDB cache verification: 2nd call must make ZERO new SEC HTTP requests!
    calls_after_first = len(sec_calls)
    assert calls_after_first >= 4
    res2 = prov.get_corporate_bonds_comparison("HD", compare_symbols=["WMT"])
    assert len(sec_calls) == calls_after_first
    assert res2["primary"]["source"] == "SEC_EDGAR_LIVE"
    assert len(res2["primary"]["bonds"]) == 4
    wh.close()


def test_business_and_credit_cycles_regime_matrix_playbook_and_services_pmi(tmp_path: Path):
    """Verify Business/Credit Cycle scoring, 2x2 Matrix, 5-phase classifier, playbook & COMPOSITE_SERVICES_PMI."""
    from app.analytics.macro_cycles import build_business_credit_cycles_dashboard
    from app.providers.fred_treasury_provider import FredTreasuryProvider

    dates = pd.date_range("2022-01-01", periods=36, freq="MS")

    def _mk_df(val: float, prev: float | None = None, yoy: float | None = None) -> pd.DataFrame:
        p = val if prev is None else prev
        vals = [p] * 32 + [p + (val - p) * 0.35, p + (val - p) * 0.7, val, val]
        yoy_col = [yoy] * len(dates) if yoy is not None else [0.0] * len(dates)
        return pd.DataFrame(
            {
                "period_date": dates.date,
                "effective_release_ts": dates + pd.Timedelta(days=14),
                "value": vals,
                "yoy_pct": yoy_col,
                "mom_pct": [0.1] * len(dates),
                "ann_3m_pct": yoy_col,
                "zscore_2y": [0.0] * len(dates),
            }
        )

    def _run_scenario(series_map: dict[str, pd.DataFrame]) -> dict:
        mock_fred = MagicMock()
        mock_fred.sync_many.return_value = None
        mock_fred.sync_series.side_effect = lambda sid, force=False: series_map.get(sid, pd.DataFrame())
        return build_business_credit_cycles_dashboard(mock_fred, force=False)

    # 1. Dual Contraction -> RECESSION (Business contracting + Credit contracting + CFNAI-MA3 <= -0.70 / Sahm >= 0.50)
    recession_frames = {
        "USALOLITONOSTSAM": _mk_df(98.4, 99.6),
        "T10Y2Y": _mk_df(-0.65, -0.40),
        "T10Y3M": _mk_df(-0.90, -0.50),
        "PERMIT": _mk_df(1250.0, 1450.0, yoy=-14.0),
        "ICSA": _mk_df(365_000.0, 260_000.0, yoy=38.0),
        "UMCSENT": _mk_df(56.0, 68.0),
        "NEWORDER": _mk_df(68_000.0, 72_000.0, yoy=-5.5),
        "AWHMAN": _mk_df(40.1, 40.8),
        "COMPOSITE_PMI": _mk_df(44.5, 48.0),
        "CFNAIMA3": _mk_df(-0.88, -0.45),
        "CFNAI": _mk_df(-1.05, -0.50),
        "GDPNOW": _mk_df(-1.4, 0.2),
        "NFP_CHANGE": _mk_df(-85.0, 40.0),
        "INDPRO": _mk_df(98.0, 102.0, yoy=-3.8),
        "RRSFS": _mk_df(215_000.0, 224_000.0, yoy=-3.4),
        "RSAFS": _mk_df(695_000.0, 705_000.0, yoy=-1.0),
        "COMPOSITE_SERVICES_PMI": _mk_df(46.2, 49.5),
        "SAHMREALTIME": _mk_df(0.63, 0.35),
        "UNRATE": _mk_df(5.2, 4.4),
        "UEMPMEAN": _mk_df(26.0, 21.0),
        "CPIAUCSL": _mk_df(310.0, 308.0, yoy=1.4),
        "CPILFESL": _mk_df(315.0, 313.0, yoy=1.9),
        "MPRIME": _mk_df(7.5, 8.0),
        "ISRATIO": _mk_df(1.46, 1.39),
        "DRTSCILM": _mk_df(48.0, 28.0),
        "BUSLOANS": _mk_df(2650.0, 2780.0, yoy=-4.2),
        "BAMLH0A0HYM2": _mk_df(7.10, 5.20),
        "BAMLC0A0CM": _mk_df(2.15, 1.55),
        "NFCI": _mk_df(0.65, 0.20),
        "CCC_MINUS_BB": _mk_df(9.2, 6.4),
    }
    rec = _run_scenario(recession_frames)
    assert rec["summary"]["current_phase"] == "RECESSION"
    assert rec["summary"]["recession_boom"]["matrix_quadrant"] == "RECESSION"
    assert rec["summary"]["business_cycle"]["state"] == "CONTRACTING"
    assert rec["summary"]["credit_cycle"]["state"] == "CONTRACTING"
    assert rec["summary"]["recession_boom"]["recession_probability_pct"] >= 70
    assert rec["summary"]["recession_boom"]["boom_score_pct"] <= 20
    assert any(t["triggered"] and "Sahm" in t["label"] for t in rec["summary"]["recession_boom"]["hard_triggers"])
    assert any(t["triggered"] and "CFNAI" in t["label"] for t in rec["summary"]["recession_boom"]["hard_triggers"])
    active_rec_play = next(p for p in rec["sector_playbook"] if p["is_current"])
    assert active_rec_play["phase_id"] == "RECESSION"
    assert len(rec["history"]) >= 12
    assert rec["history"][-1]["dual_recession"] is True

    # 2. Dual Expansion -> MID_CYCLE_BOOM (Business expanding + Credit expanding + benign CPI)
    boom_frames = {
        "USALOLITONOSTSAM": _mk_df(101.2, 100.5),
        "T10Y2Y": _mk_df(0.85, 0.60),
        "T10Y3M": _mk_df(1.10, 0.80),
        "PERMIT": _mk_df(1650.0, 1520.0, yoy=8.5),
        "ICSA": _mk_df(210_000.0, 225_000.0, yoy=-6.0),
        "UMCSENT": _mk_df(86.0, 81.0),
        "NEWORDER": _mk_df(78_000.0, 74_000.0, yoy=5.4),
        "AWHMAN": _mk_df(41.6, 41.3),
        "COMPOSITE_PMI": _mk_df(54.2, 52.5),
        "CFNAIMA3": _mk_df(0.42, 0.25),
        "CFNAI": _mk_df(0.48, 0.30),
        "GDPNOW": _mk_df(3.1, 2.5),
        "NFP_CHANGE": _mk_df(230.0, 195.0),
        "INDPRO": _mk_df(106.0, 103.0, yoy=2.9),
        "RRSFS": _mk_df(235_000.0, 228_000.0, yoy=3.1),
        "RSAFS": _mk_df(745_000.0, 710_000.0, yoy=5.2),
        "COMPOSITE_SERVICES_PMI": _mk_df(55.4, 54.0),
        "SAHMREALTIME": _mk_df(0.05, 0.08),
        "UNRATE": _mk_df(3.9, 4.0),
        "UEMPMEAN": _mk_df(19.5, 20.5),
        "CPIAUCSL": _mk_df(316.0, 314.0, yoy=2.2),
        "CPILFESL": _mk_df(320.0, 318.0, yoy=2.3),
        "MPRIME": _mk_df(6.0, 6.25),
        "ISRATIO": _mk_df(1.33, 1.35),
        "DRTSCILM": _mk_df(-8.0, -2.0),
        "BUSLOANS": _mk_df(2920.0, 2760.0, yoy=5.8),
        "BAMLH0A0HYM2": _mk_df(3.10, 3.35),
        "BAMLC0A0CM": _mk_df(0.88, 0.96),
        "NFCI": _mk_df(-0.45, -0.30),
        "CCC_MINUS_BB": _mk_df(3.9, 4.2),
    }
    boom = _run_scenario(boom_frames)
    assert boom["summary"]["current_phase"] == "MID_CYCLE_BOOM"
    assert boom["summary"]["recession_boom"]["matrix_quadrant"] == "BOOM"
    assert boom["summary"]["business_cycle"]["state"] == "EXPANDING"
    assert boom["summary"]["credit_cycle"]["state"] == "EXPANDING"
    assert boom["summary"]["recession_boom"]["boom_score_pct"] >= 65
    assert boom["summary"]["recession_boom"]["recession_probability_pct"] <= 20
    assert boom["history"][-1]["dual_boom"] is True

    # 3. Coming Out of Recession -> EARLY_RECOVERY (Business still weak/bottoming while Credit is easing)
    recovery_frames = dict(recession_frames)
    recovery_frames.update(
        {
            "SAHMREALTIME": _mk_df(0.35, 0.55),
            "CFNAIMA3": _mk_df(-0.45, -0.85),
            "GDPNOW": _mk_df(0.8, -0.5),
            "DRTSCILM": _mk_df(-10.0, 12.0),
            "BUSLOANS": _mk_df(2850.0, 2750.0, yoy=3.6),
            "BAMLH0A0HYM2": _mk_df(3.30, 5.10),
            "BAMLC0A0CM": _mk_df(0.95, 1.45),
            "NFCI": _mk_df(-0.35, 0.15),
            "CCC_MINUS_BB": _mk_df(4.2, 6.5),
        }
    )
    recov = _run_scenario(recovery_frames)
    assert recov["summary"]["recession_boom"]["matrix_quadrant"] == "EARLY_RECOVERY"
    assert recov["summary"]["current_phase"] == "EARLY_RECOVERY"
    active_recov_play = next(p for p in recov["sector_playbook"] if p["is_current"])
    winning_names = [w["sector"] for w in active_recov_play["winning_sectors"]]
    assert any("Technology" in s for s in winning_names)
    assert any("Discretionary" in s for s in winning_names)

    # 4. Late-Cycle Warning -> LATE_CYCLE_BOOM (Business still expanding while Credit contracts / SLOOS tight)
    late_frames = dict(boom_frames)
    late_frames.update(
        {
            "DRTSCILM": _mk_df(38.0, 20.0),
            "BUSLOANS": _mk_df(2720.0, 2760.0, yoy=-1.5),
            "BAMLH0A0HYM2": _mk_df(5.40, 4.10),
            "BAMLC0A0CM": _mk_df(1.75, 1.30),
            "NFCI": _mk_df(0.38, 0.05),
            "CCC_MINUS_BB": _mk_df(7.5, 5.2),
            "CPIAUCSL": _mk_df(325.0, 315.0, yoy=3.9),
        }
    )
    late = _run_scenario(late_frames)
    assert late["summary"]["recession_boom"]["matrix_quadrant"] == "LATE_CYCLE_WARNING"
    assert late["summary"]["current_phase"] == "LATE_CYCLE_BOOM"

    # 5. Synthetic COMPOSITE_SERVICES_PMI computation in FredTreasuryProvider
    wh = WarehouseManager(tmp_path / "services_pmi.duckdb")
    fred = FredTreasuryProvider(wh)
    svc_dates = pd.date_range("2022-01-01", periods=48, freq="MS")
    for idx_i, rid in enumerate(("TSSOSBACTSAMFRBDAL", "TSSOSREVSAMFRBDAL", "GABNDIF066MSFRBPHI")):
        vals = np.linspace(-5.0 + idx_i, 18.0 + idx_i, len(svc_dates))
        df_raw = pd.DataFrame(
            {
                "period_date": svc_dates.date,
                "effective_release_ts": svc_dates + pd.Timedelta(days=25),
                "value": vals,
                "yoy_pct": [np.nan] * len(svc_dates),
                "mom_pct": [np.nan] * len(svc_dates),
                "ann_3m_pct": [np.nan] * len(svc_dates),
                "zscore_2y": [np.nan] * len(svc_dates),
            }
        )
        wh.upsert_macro_series_meta(rid, rid, "GROWTH", "Diffusion Index", "M", 25)
        wh.upsert_macro_observations(rid, df_raw)

    svc_df = fred._build_synthetic_series("COMPOSITE_SERVICES_PMI", force=False)
    assert not svc_df.empty
    assert 34.0 <= float(svc_df["value"].iloc[-1]) <= 68.0
    assert float(svc_df["value"].iloc[-1]) > 53.2  # Strongly rising diffusion surveys -> expansionary ISM Services proxy
    wh.close()


def test_cloud_gateway_426_lockout_invite_rbac_key_revision_and_user_isolation(tmp_path: Path, monkeypatch):
    """Verify Cloud Gateway mode: 401 auth, 426 hard force-update lockout, 403 friend RBAC, key revision & per-user prefs."""
    from fastapi.testclient import TestClient

    import app.main as main_mod
    from app.gateway_control import is_version_outdated, parse_semver

    assert parse_semver("v2.16.0") == (2, 16, 0)
    assert is_version_outdated("2.15.9", "2.16.0") is True
    assert is_version_outdated("2.16.0", "2.16.0") is False
    assert is_version_outdated("2.17.0", "2.16.0") is False
    assert is_version_outdated("", "2.16.0") is True

    gw_data = tmp_path / "gw_data"
    gw_vault = tmp_path / "gw_keys.env"
    gw_prefs = tmp_path / "gw_admin_prefs.json"
    gw_portfolio = tmp_path / "gw_admin_portfolio.json"

    monkeypatch.setenv("OPEN_TERMINAL_GATEWAY_MODE", "true")
    monkeypatch.setenv("OPEN_TERMINAL_ADMIN_TOKEN", "ot_admin_unit_test_secret_999")
    monkeypatch.setenv("OPEN_TERMINAL_DATA_DIR", str(gw_data))
    monkeypatch.setenv("OPEN_TERMINAL_VAULT_PATH", str(gw_vault))
    monkeypatch.setenv("OPEN_TERMINAL_PREFS_PATH", str(gw_prefs))
    monkeypatch.setenv("OPEN_TERMINAL_PORTFOLIO_PATH", str(gw_portfolio))
    monkeypatch.setenv("OPEN_TERMINAL_MIN_VERSION", "2.16.0")
    monkeypatch.setenv("OPEN_TERMINAL_LATEST_VERSION", "2.16.0")

    prev_ctx = main_mod.ctx
    test_ctx = main_mod.EngineContext(db_path=str(gw_data / "warehouse.duckdb"))
    monkeypatch.setattr(main_mod, "ctx", test_ctx)

    try:
        client = TestClient(main_mod.app)
        admin_hdrs = {
            "X-OpenTerminal-Token": "ot_admin_unit_test_secret_999",
            "X-OpenTerminal-Version": "2.16.0",
        }

        # 1. Public endpoints work without token; protected endpoints block with 401
        r_health = client.get("/health")
        assert r_health.status_code == 200
        assert r_health.json()["gateway_mode"] is True

        r_unauth = client.get("/api/system/preferences")
        assert r_unauth.status_code == 401
        assert r_unauth.json()["code"] == "AUTH_REQUIRED"

        # 2. Admin mints revocable invite codes for two friends (Alex & Jordan)
        r_alex = client.post("/api/gateway/admin/tokens", headers=admin_hdrs, json={"label": "Alex MacBook"})
        assert r_alex.status_code == 200
        alex_token = r_alex.json()["created"]["token"]
        alex_uid = r_alex.json()["created"]["user_id"]
        assert alex_token.startswith("ot_usr_")

        r_jordan = client.post("/api/gateway/admin/tokens", headers=admin_hdrs, json={"label": "Jordan MacBook"})
        assert r_jordan.status_code == 200
        jordan_token = r_jordan.json()["created"]["token"]

        alex_hdrs = {"X-OpenTerminal-Token": alex_token, "X-OpenTerminal-Version": "2.16.0"}
        jordan_hdrs = {"X-OpenTerminal-Token": jordan_token, "X-OpenTerminal-Version": "2.16.0"}

        # 3. Admin saves a server API key -> bumps key_revision, friend sees provider status ONLY (zero key_masks!)
        r_save_key = client.post(
            "/api/system/keys",
            headers=admin_hdrs,
            json={"FRED_API_KEY": "fred_secret_owner_key_12345"},
        )
        assert r_save_key.status_code == 200
        assert r_save_key.json()["key_revision"] == 2
        assert "FRED_API_KEY" in r_save_key.json()["key_masks"]

        r_alex_keys = client.get("/api/system/keys", headers=alex_hdrs)
        assert r_alex_keys.status_code == 200
        assert r_alex_keys.json()["managed_by_gateway"] is True
        assert r_alex_keys.json()["key_masks"] == {}  # Never leaks even masked hints to friends
        assert r_alex_keys.json()["providers"]["fred_api_key_configured"] is True
        assert r_alex_keys.headers.get("X-OpenTerminal-Key-Revision") == "2"

        # 4. Friend RBAC: blocked with 403 on key mutations & admin policy routes
        assert client.post("/api/system/keys", headers=alex_hdrs, json={"FRED_API_KEY": "hijack"}).status_code == 403
        assert client.delete("/api/system/keys/FRED_API_KEY", headers=alex_hdrs).status_code == 403
        assert client.post("/api/gateway/admin/policy", headers=alex_hdrs, json={"min_required_version": "1.0.0"}).status_code == 403

        # 5. Per-user preference isolation (Alex vs Jordan never collide)
        assert client.post("/api/system/preferences", headers=alex_hdrs, json={"symbol": "NVDA"}).status_code == 200
        assert client.post("/api/system/preferences", headers=jordan_hdrs, json={"symbol": "AAPL"}).status_code == 200
        assert client.get("/api/system/preferences", headers=alex_hdrs).json()["preferences"]["symbol"] == "NVDA"
        assert client.get("/api/system/preferences", headers=jordan_hdrs).json()["preferences"]["symbol"] == "AAPL"

        # 6. Admin publishes forced update (2.17.0) -> Alex on 2.16.0 gets hard 426 Upgrade Required!
        r_pol = client.post(
            "/api/gateway/admin/policy",
            headers=admin_hdrs,
            json={
                "min_required_version": "2.17.0",
                "latest_version": "2.17.0",
                "download_url": "https://example.com/OpenTerminal-2.17.0-arm64.dmg",
                "release_notes": "Mandatory update with new synced server feeds.",
            },
        )
        assert r_pol.status_code == 200

        r_locked = client.get("/api/system/preferences", headers=alex_hdrs)
        assert r_locked.status_code == 426
        locked_body = r_locked.json()
        assert locked_body["code"] == "UPDATE_REQUIRED"
        assert locked_body["min_required_version"] == "2.17.0"
        assert locked_body["download_url"] == "https://example.com/OpenTerminal-2.17.0-arm64.dmg"

        # Upgrading header to 2.17.0 unlocks immediately!
        alex_upgraded = {"X-OpenTerminal-Token": alex_token, "X-OpenTerminal-Version": "2.17.0"}
        assert client.get("/api/system/preferences", headers=alex_upgraded).status_code == 200

        # Admin running 2.16.0 is never locked out of managing policy
        assert client.get("/api/gateway/admin/overview", headers=admin_hdrs).status_code == 200

        # 7. Admin revokes Alex's token -> immediate 401 TOKEN_REVOKED even on 2.17.0!
        r_rev = client.delete(f"/api/gateway/admin/tokens/{alex_uid}", headers=admin_hdrs)
        assert r_rev.status_code == 200
        r_after_rev = client.get("/api/system/preferences", headers=alex_upgraded)
        assert r_after_rev.status_code == 401
        assert r_after_rev.json()["code"] == "TOKEN_REVOKED"
    finally:
        test_ctx.close_all()
        main_mod.ctx = prev_ctx


def test_required_startup_free_full_pack_keys_gate():
    """Verify Mandatory Startup Free Full Pack (7 free data/SEC keys + >=1 AI key) completion & future-key re-gating."""
    from app.config import REQUIRED_STARTUP_KEYS, get_required_keys_status

    # Empty vault -> locked (0/8)
    s0 = get_required_keys_status(masks={})
    assert s0["complete"] is False
    assert s0["completed_count"] == 0
    assert s0["total_count"] == 8
    assert s0["ai_satisfied"] is False
    assert len(s0["missing_keys"]) == 7

    # All 7 data/SEC keys saved, missing AI key -> still locked (7/8)
    data_only = {k: "••••1234" for k in REQUIRED_STARTUP_KEYS}
    s7 = get_required_keys_status(masks=data_only)
    assert s7["complete"] is False
    assert s7["completed_count"] == 7
    assert s7["missing_keys"] == []
    assert s7["ai_satisfied"] is False

    # Adding 1 free AI key (Gemini or Groq) -> unlocked (8/8)
    full_pack = {**data_only, "GEMINI_API_KEY": "••••9999"}
    s8 = get_required_keys_status(masks=full_pack)
    assert s8["complete"] is True
    assert s8["completed_count"] == 8
    assert s8["ai_satisfied"] is True

    # Pushing a new required key in a future update re-gates ONLY for that new key
    s_future = get_required_keys_status(
        masks=full_pack,
        required_keys=[*REQUIRED_STARTUP_KEYS, "EIA_API_KEY"],
    )
    assert s_future["complete"] is False
    assert s_future["missing_keys"] == ["EIA_API_KEY"]
    assert s_future["completed_count"] == 8
    assert s_future["total_count"] == 9


def test_portfolio_export_restore_and_local_key_sync_export(tmp_path: Path, monkeypatch):
    """Verify portfolio ledger export/restore for cross-device account sync & local SEC email auto-formatting."""
    from app.analytics.portfolio_engine import PortfolioRiskEngine
    from app.config import export_raw_keys_for_local_sync, update_api_keys

    vault_file = tmp_path / "sync_keys.env"
    monkeypatch.setenv("OPEN_TERMINAL_VAULT_PATH", str(vault_file))
    update_api_keys({"FRED_API_KEY": "fred_sync_001", "SEC_USER_AGENT": "alex@gmail.com"})
    exported_keys = export_raw_keys_for_local_sync()
    assert exported_keys["FRED_API_KEY"] == "fred_sync_001"
    assert exported_keys["SEC_USER_AGENT"] == "OpenTerminal/2.16 (alex@gmail.com)"

    wh1 = WarehouseManager(tmp_path / "mac1.duckdb")
    wh2 = WarehouseManager(tmp_path / "mac2.duckdb")
    mock_mkt = MagicMock()
    pf1 = PortfolioRiskEngine(wh1, mock_mkt, vault_path=tmp_path / "mac1_pf.json")
    pf1.clear_all_positions()
    pf1.set_position("NVDA", qty=25.0, avg_cost=120.5, sector="Technology")
    pf1.set_position("MSFT", qty=10.0, avg_cost=410.0, sector="Technology")
    exported = pf1.export_portfolio_state()
    assert exported["initialized"] is True
    assert len(exported["transactions"]) == 2

    # Simulate signing into a brand-new second Mac and restoring from Supabase cloud payload
    pf2 = PortfolioRiskEngine(wh2, mock_mkt, vault_path=tmp_path / "mac2_pf.json")
    restored = pf2.restore_portfolio_state(exported)
    assert len(restored["transactions"]) == 2
    assert set(pf2.get_active_holding_symbols()) == {"NVDA", "MSFT"}
    wh1.close()
    wh2.close()
