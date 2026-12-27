"""FastAPI + Live WebSocket Sidecar Server for OpenTerminal v2 (SWR Cached & Pre-Warmed)."""

from __future__ import annotations

import asyncio
import os
import re
import signal
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.analytics.ai_analyst import AiAnalyzeRequest, run_ai_analyst
from app.analytics.causal_attribution import (
    AVAILABLE_OVERLAY_LAYERS,
    explain_price_move_window,
    prepare_causal_overlay_dataset,
)
from app.analytics.fed_policy import build_fed_policy_dashboard
from app.analytics.financial_ratios import build_historical_ratios_dataset, fetch_stock_splits_list
from app.analytics.footnote_intelligence import (
    build_nonsec_statement_bundle,
    build_statement_snapshot,
    explain_single_statement_row,
    get_cached_intelligence,
    save_cached_intelligence,
    synthesize_filing_intelligence,
)
from app.analytics.macro_cycles import build_business_credit_cycles_dashboard
from app.analytics.options_strategy import (
    OptionsStrategyRequest,
    ThetaDecayRequest,
    analyze_options_strategy,
    build_strategy_preset_legs,
    compute_theta_decay_schedule,
)
from app.analytics.portfolio_engine import PortfolioRiskEngine
from app.analytics.valuation_models import (
    DcfOverrideInput,
    TandemValuationRequest,
    compute_dcf_and_reverse_dcf,
    compute_macro_factor_betas,
    compute_peer_comps,
    compute_quality_and_credit_scores,
    compute_tandem_valuation_pipeline,
)
from app.backtest.event_study import EVENT_PRESETS, run_historical_event_study
from app.backtest.rule_engine import (
    BUILDER_DATA_SOURCES,
    STRATEGY_TEMPLATES,
    VisualStrategySpec,
    run_visual_strategy_backtest,
)
from app.cache import SwrSnapshotCache
from app.config import (
    delete_api_key,
    export_raw_keys_for_local_sync,
    get_keys_vault_summary,
    get_provider_key_status,
    get_settings,
    get_user_preferences,
    save_user_preferences,
    update_api_keys,
)
from app.db.warehouse import WarehouseManager
from app.gateway_control import GatewayController, is_gateway_mode_enabled, is_version_outdated
from app.providers.cboe_options_provider import CboeOptionsProvider
from app.providers.corporate_bonds_provider import CorporateBondsProvider
from app.providers.earnings_calendar_provider import Sp500EarningsCalendarProvider
from app.providers.equity_research_provider import EquityResearchProvider
from app.providers.fred_treasury_provider import FRED_CATALOG, SYNTHETIC_SERIES, FredTreasuryProvider
from app.providers.heatmap_provider import HEATMAP_CATEGORIES, MarketHeatmapProvider
from app.providers.market_derivatives_provider import ASSET_CATALOG, YFinanceMarketDerivativesProvider
from app.providers.markets_hub_provider import MarketsHubProvider
from app.providers.movers_provider import WholeMarketMoversProvider
from app.providers.news_provider import MultiSourceNewsProvider
from app.providers.sec_edgar_provider import SecEdgarProvider
from app.providers.sec_footnotes_provider import SecFootnotesProvider


class EngineContext:
    def __init__(self, db_path: str | None = None) -> None:
        settings = get_settings()
        self.settings = settings
        self.warehouse = WarehouseManager(db_path or settings.db_path)
        self.cache = SwrSnapshotCache(self.warehouse)
        self.fred = FredTreasuryProvider(self.warehouse)
        self.market = YFinanceMarketDerivativesProvider(self.warehouse)
        self.markets_hub = MarketsHubProvider()
        self.heatmap = MarketHeatmapProvider()
        self.movers = WholeMarketMoversProvider(self.heatmap)
        self.cboe = CboeOptionsProvider(self.warehouse, self.market)
        self.equity = EquityResearchProvider()
        self.edgar = SecEdgarProvider(self.warehouse, self.market)
        self.footnotes = SecFootnotesProvider(self.edgar)
        self.corp_bonds = CorporateBondsProvider(self.fred, self.edgar)
        self.news = MultiSourceNewsProvider(self.warehouse)
        self.earnings = Sp500EarningsCalendarProvider(self.warehouse)
        self.portfolio = PortfolioRiskEngine(self.warehouse, self.market)
        self.gateway = GatewayController(settings.data_dir, ENGINE_VERSION)
        self._user_lock = threading.RLock()
        self._user_portfolios: dict[str, tuple[WarehouseManager, PortfolioRiskEngine]] = {}

    def get_portfolio_for_user(self, user_id: str | None) -> PortfolioRiskEngine:
        uid = (user_id or "local").strip()
        if uid in ("", "local", "admin"):
            return self.portfolio
        safe_uid = re.sub(r"[^A-Za-z0-9_-]", "_", uid)[:48]
        with self._user_lock:
            existing = self._user_portfolios.get(safe_uid)
            if existing is not None:
                return existing[1]
            user_dir = Path(self.settings.data_dir) / "users" / safe_uid
            user_dir.mkdir(parents=True, exist_ok=True)
            user_wh = WarehouseManager(user_dir / "portfolio.duckdb")
            user_pf = PortfolioRiskEngine(user_wh, self.market, vault_path=user_dir / "portfolio.json")
            self._user_portfolios[safe_uid] = (user_wh, user_pf)
            return user_pf

    def close_all(self) -> None:
        with self._user_lock:
            for user_wh, _ in self._user_portfolios.values():
                try:
                    user_wh.close()
                except Exception:
                    pass
            self._user_portfolios.clear()
        self.warehouse.close()


ctx: EngineContext | None = None


def get_ctx() -> EngineContext:
    global ctx
    if ctx is None:
        ctx = EngineContext()
    return ctx


ENGINE_VERSION = "2.19.1"


def _prewarm_core_workloads() -> None:
    """Fast 2-stage background warmer: warm Markets Overview first (seeding FastQuoteClient RAM pool), then parallel fan-out."""
    from concurrent.futures import ThreadPoolExecutor

    time.sleep(0.4)
    c = get_ctx()
    # Stage 1: Markets Overview seeds shared quote RAM cache (~100 core symbols) so Heatmap/Tape reuse them instantly
    _safe_run(lambda: c.cache.get_or_compute("markets:overview:v2_ca", 240, lambda: c.markets_hub.get_markets_overview(force=False)))

    # Stage 2: Parallel background prewarm across primary tabs so clicking Heatmap/Movers/Macro/Credit/Options/Portfolio is instant
    jobs = [
        lambda: c.cache.get_or_compute("markets:heatmap:v2:EQUITIES", 240, lambda: c.heatmap.get_category_heatmap("EQUITIES")),
        lambda: c.cache.get_or_compute("markets:movers:v1:ALL:MID_LARGE:25", 180, lambda: c.movers.get_whole_market_movers("ALL", "MID_LARGE", 25)),
        lambda: c.cache.get_or_compute("rates_credit:overview", 1800, lambda: _build_rates_credit_payload(c)),
        lambda: c.cache.get_or_compute("macro:fomc:1.00:2.00:4.20", 1800, lambda: _build_fomc_payload(c, 1.0, 2.0, 4.2)),
        lambda: c.cache.get_or_compute("macro:eco:v2", 1800, lambda: c.fred.get_macro_dashboard_snapshot()),
        lambda: c.cache.get_or_compute("macro:cycles:v1", 1800, lambda: build_business_credit_cycles_dashboard(c.fred)),
        lambda: c.cache.get_or_compute("news:ALL:ALL:60", 300, lambda: _build_news_payload(c, None, None, 60)),
        lambda: c.cache.get_or_compute("options:cboe:v3:SPY:default", 180, lambda: c.cboe.get_full_options_analytics("SPY")),
        lambda: c.cache.get_or_compute("portfolio:dashboard", 180, lambda: c.portfolio.get_portfolio_dashboard()),
    ]
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="prewarm") as pool:
        futs = [pool.submit(_safe_run, fn) for fn in jobs]
        for f in futs:
            _safe_run(f.result)


def _safe_run(fn: Any) -> None:
    try:
        fn()
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_: FastAPI):
    get_ctx()
    threading.Thread(target=_prewarm_core_workloads, name="open-terminal-prewarm", daemon=True).start()
    yield
    if ctx is not None:
        ctx.close_all()


app = FastAPI(title="OpenTerminal v2 Quant & Market Sidecar", version=ENGINE_VERSION, lifespan=lifespan)


def _req_user_id(request: Request) -> str:
    return str(getattr(request.state, "user_id", "local") or "local")


def _req_role(request: Request) -> str:
    return str(getattr(request.state, "role", "local") or "local")


@app.middleware("http")
async def gateway_enforcement_middleware(request: Request, call_next: Any):
    """
    When OPEN_TERMINAL_GATEWAY_MODE=true:
    - Enforces revocable invite-code authentication on every endpoint (401).
    - Enforces strict SemVer minimum-version lockout (426 Upgrade Required) on non-admin clients.
    - Restricts API key mutation & admin policy routes strictly to Admin tokens (403).
    In normal local sidecar mode (default), passes all requests through untouched.
    """
    request.state.user_id = "local"
    request.state.role = "local"
    request.state.user_label = "Local Workstation"

    if request.method == "OPTIONS" or not is_gateway_mode_enabled():
        response = await call_next(request)
        return response

    path = request.url.path
    if path in ("/health", "/api/gateway/status"):
        return await call_next(request)

    c = get_ctx()
    raw_token = request.headers.get("X-OpenTerminal-Token") or request.query_params.get("token")
    client_ver = request.headers.get("X-OpenTerminal-Version") or request.query_params.get("version")

    ident = c.gateway.verify_token(raw_token)
    if ident is None:
        return JSONResponse(
            status_code=401,
            content={
                "code": "AUTH_REQUIRED",
                "detail": "Valid OpenTerminal invite code required to access this Cloud Gateway.",
            },
        )
    if ident["revoked"]:
        return JSONResponse(
            status_code=401,
            content={
                "code": "TOKEN_REVOKED",
                "detail": "This invite code has been revoked by the terminal administrator.",
            },
        )

    role = ident["role"]
    user_id = ident["user_id"]
    request.state.user_id = user_id
    request.state.role = role
    request.state.user_label = ident["label"]

    policy = c.gateway.get_policy()
    c.gateway.record_activity(user_id, client_ver)

    # Hard version lockout for members (admins stay able to manage policy even mid-rollout)
    if role != "admin" and is_version_outdated(client_ver, policy["min_required_version"]):
        return JSONResponse(
            status_code=426,
            content={
                "code": "UPDATE_REQUIRED",
                "detail": f"OpenTerminal v{policy['min_required_version']}+ is required. Please download and install the mandatory update.",
                "current_version": client_ver or "unknown",
                "min_required_version": policy["min_required_version"],
                "latest_version": policy["latest_version"],
                "download_url": policy["download_url"],
                "release_notes": policy["release_notes"],
                "key_revision": policy["key_revision"],
            },
        )

    # Admin-only RBAC guard: friends can NEVER view/edit/delete server API keys or gateway policy
    is_admin_route = (
        path.startswith("/api/gateway/admin")
        or path == "/api/system/shutdown"
        or (path.startswith("/api/system/keys") and request.method in ("POST", "PUT", "PATCH", "DELETE"))
    )
    if is_admin_route and role != "admin":
        return JSONResponse(
            status_code=403,
            content={
                "code": "ADMIN_REQUIRED",
                "detail": "Administrator privileges are required for this action.",
            },
        )

    response = await call_next(request)
    response.headers["X-OpenTerminal-Key-Revision"] = str(policy["key_revision"])
    response.headers["X-OpenTerminal-Min-Version"] = str(policy["min_required_version"])
    return response


app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=4)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-OpenTerminal-Key-Revision", "X-OpenTerminal-Min-Version"],
)


class ApiKeysUpdatePayload(BaseModel):
    FRED_API_KEY: str | None = None
    NOAA_API_KEY: str | None = None
    EIA_API_KEY: str | None = None
    BLS_API_KEY: str | None = None
    BEA_API_KEY: str | None = None
    ALPHA_VANTAGE_API_KEY: str | None = None
    FMP_API_KEY: str | None = None
    MASSIVE_API_KEY: str | None = None
    ALPACA_API_KEY: str | None = None
    ALPACA_SECRET_KEY: str | None = None
    FINNHUB_API_KEY: str | None = None
    TRADIER_API_KEY: str | None = None
    TWELVE_DATA_API_KEY: str | None = None
    TIINGO_API_KEY: str | None = None
    COINGECKO_API_KEY: str | None = None
    SEC_USER_AGENT: str | None = None
    GEMINI_API_KEY: str | None = None
    ANTHROPIC_API_KEY: str | None = None
    OPENAI_API_KEY: str | None = None
    GROQ_API_KEY: str | None = None
    OLLAMA_BASE_URL: str | None = None
    OLLAMA_MODEL: str | None = None


class NoteCreatePayload(BaseModel):
    symbol: str
    title: str
    body_md: str
    anchor_ts: str | None = None


class ArbDealCreatePayload(BaseModel):
    deal_id: str | None = None
    target_ticker: str
    target_name: str
    acquirer_ticker: str = "PRIVATE"
    acquirer_name: str
    deal_type: str = "ALL_CASH"
    cash_per_share: float = 0.0
    stock_ratio: float = 0.0
    announced_date: str
    expected_close_date: str
    status: str = "ANNOUNCED"
    notes: str = ""


class PortfolioTxPayload(BaseModel):
    symbol: str
    tx_type: str = "BUY"
    qty: float
    price: float
    tx_date: str | None = None
    sector: str | None = None
    notes: str = ""


class PortfolioPositionUpdatePayload(BaseModel):
    qty: float
    avg_cost: float
    sector: str | None = None
    notes: str = "Edited position"


class CausalOverlayRequest(BaseModel):
    base_symbol: str = "SPY"
    timeframe: str = "1d"
    layer_ids: list[str] | None = None
    start_ts: str = "2019-01-01"
    end_ts: str | None = None


class ExplainWindowRequest(BaseModel):
    symbol: str = "SPY"
    start_ts: str
    end_ts: str


def _build_fomc_payload(c: EngineContext, r_star: float, pi_target: float, u_star: float) -> dict[str, Any]:
    data = build_fed_policy_dashboard(c.warehouse, c.fred, c.market, r_star=r_star, pi_target=pi_target, u_star=u_star)
    data["regime"] = c.fred.get_macro_regime_context()
    return data


def _build_rates_credit_payload(c: EngineContext) -> dict[str, Any]:
    data = c.fred.get_yield_curve_comparison()
    etf_quotes = c.market.fetch_watchlist_quotes(["HYG", "LQD", "JNK", "TLT", "IEF", "SHY", "TIP", "EMB"])
    data["credit_etfs"] = etf_quotes
    qmap = {q["symbol"]: q["price"] for q in etf_quotes}
    data["credit_ratios"] = {
        "hyg_to_ief": round(qmap["HYG"] / qmap["IEF"], 4) if (qmap.get("HYG") and qmap.get("IEF")) else None,
        "lqd_to_ief": round(qmap["LQD"] / qmap["IEF"], 4) if (qmap.get("LQD") and qmap.get("IEF")) else None,
        "hyg_to_lqd": round(qmap["HYG"] / qmap["LQD"], 4) if (qmap.get("HYG") and qmap.get("LQD")) else None,
    }
    return data


def _build_news_payload(c: EngineContext, symbol: str | None, category: str | None, limit: int) -> dict[str, Any]:
    items = c.news.fetch_news(symbol=symbol, category=category, limit=limit)
    bull = sum(1 for i in items if i["sentiment"] == "BULLISH")
    bear = sum(1 for i in items if i["sentiment"] == "BEARISH")
    neut = len(items) - bull - bear
    tone = round((bull - bear) / max(len(items), 1), 2)
    sources = len({i["source"] for i in items})
    return {
        "metrics": {
            "total": len(items),
            "sources": sources,
            "bullish": bull,
            "bearish": bear,
            "neutral": neut,
            "tone_score": tone,
        },
        "regime": c.fred.get_macro_regime_context(),
        "items": items,
    }


class GatewayPolicyUpdatePayload(BaseModel):
    min_required_version: str | None = None
    latest_version: str | None = None
    download_url: str | None = None
    release_notes: str | None = None


class GatewayInviteCreatePayload(BaseModel):
    label: str
    role: str = "member"


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": ENGINE_VERSION,
        "gateway_mode": is_gateway_mode_enabled(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "providers": get_provider_key_status(),
    }


@app.get("/api/gateway/status")
def get_gateway_status(request: Request) -> dict[str, Any]:
    """Public update manifest + invite-code auth inspection for desktop clients."""
    c = get_ctx()
    client_ver = request.headers.get("X-OpenTerminal-Version") or request.query_params.get("version")
    raw_token = request.headers.get("X-OpenTerminal-Token") or request.query_params.get("token")
    status = c.gateway.get_public_status(client_version=client_ver, raw_token=raw_token)
    if status["authenticated"]:
        status["providers"] = get_provider_key_status()
    return status


@app.get("/api/gateway/admin/overview")
def get_gateway_admin_overview(request: Request) -> dict[str, Any]:
    """Admin dashboard state: forced update policy, active friend invite codes & server provider status."""
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    c = get_ctx()
    return {
        "gateway_mode": is_gateway_mode_enabled(),
        "engine_version": ENGINE_VERSION,
        "policy": c.gateway.get_policy(),
        "tokens": c.gateway.list_invite_tokens(),
        "providers": get_provider_key_status(),
    }


@app.post("/api/gateway/admin/policy")
def post_gateway_admin_policy(request: Request, payload: GatewayPolicyUpdatePayload) -> dict[str, Any]:
    """Update forced-update minimum version, download URL & release notes live."""
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    c = get_ctx()
    policy = c.gateway.update_policy(
        min_required_version=payload.min_required_version,
        latest_version=payload.latest_version,
        download_url=payload.download_url,
        release_notes=payload.release_notes,
    )
    return {"policy": policy}


@app.post("/api/gateway/admin/tokens")
def post_gateway_admin_create_token(request: Request, payload: GatewayInviteCreatePayload) -> dict[str, Any]:
    """Mint a revocable friend invite code (raw token returned once)."""
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    c = get_ctx()
    created = c.gateway.create_invite_token(label=payload.label, role=payload.role)
    return {"created": created, "tokens": c.gateway.list_invite_tokens()}


@app.delete("/api/gateway/admin/tokens/{user_id}")
def delete_gateway_admin_revoke_token(request: Request, user_id: str) -> dict[str, Any]:
    """Immediately revoke a friend's invite code."""
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    c = get_ctx()
    try:
        res = c.gateway.revoke_invite_token(user_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {**res, "tokens": c.gateway.list_invite_tokens()}


@app.post("/api/system/shutdown")
def shutdown_sidecar() -> dict[str, Any]:
    """Allow Electron supervisor to cleanly replace an outdated sidecar process."""
    def _exit_soon() -> None:
        time.sleep(0.15)
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=_exit_soon, daemon=True).start()
    return {"status": "shutting_down", "version": ENGINE_VERSION}


@app.get("/api/system/keys")
def get_keys_status(request: Request) -> dict[str, Any]:
    summary = get_keys_vault_summary()
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        # Friends see which providers are live via the Cloud Gateway, never raw or masked keys
        return {
            "vault_path": "Managed by OpenTerminal Cloud Gateway",
            "managed_by_gateway": True,
            "role": _req_role(request),
            "providers": summary["providers"],
            "key_masks": {},
            "registry": summary["registry"],
            "key_revision": get_ctx().gateway.get_policy()["key_revision"],
        }
    return {
        **summary,
        "managed_by_gateway": is_gateway_mode_enabled(),
        "role": _req_role(request),
        "key_revision": get_ctx().gateway.get_policy()["key_revision"],
    }


@app.post("/api/system/keys")
def post_keys_update(request: Request, payload: ApiKeysUpdatePayload) -> dict[str, Any]:
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Only the terminal administrator can update server API keys.")
    clean = {k: v for k, v in payload.model_dump().items() if v is not None and v.strip()}
    summary = update_api_keys(clean)
    c = get_ctx()
    policy = c.gateway.bump_key_revision()
    # Clear stale provider caches so newly added server keys activate immediately for all connected users
    for prefix in ("news:", "earnings:", "macro:", "markets:movers:"):
        c.cache.invalidate_prefix(prefix)
    return {
        **summary,
        "managed_by_gateway": is_gateway_mode_enabled(),
        "role": _req_role(request),
        "key_revision": policy["key_revision"],
    }


@app.delete("/api/system/keys/{key_name}")
def remove_api_key(request: Request, key_name: str) -> dict[str, Any]:
    if is_gateway_mode_enabled() and _req_role(request) != "admin":
        raise HTTPException(status_code=403, detail="Only the terminal administrator can remove server API keys.")
    summary = delete_api_key(key_name)
    policy = get_ctx().gateway.bump_key_revision()
    return {
        **summary,
        "managed_by_gateway": is_gateway_mode_enabled(),
        "role": _req_role(request),
        "key_revision": policy["key_revision"],
    }


@app.get("/api/system/keys/export-for-sync")
def export_local_keys_for_sync() -> dict[str, Any]:
    """Localhost-only export so the desktop client can AES-256-GCM encrypt keys for Supabase account sync."""
    if is_gateway_mode_enabled():
        raise HTTPException(status_code=403, detail="Key export is disabled in shared Cloud Gateway mode.")
    return {"keys": export_raw_keys_for_local_sync()}


@app.get("/api/system/preferences")
def get_preferences(request: Request) -> dict[str, Any]:
    """Permanent user layout & UI settings (isolated per friend in Cloud Gateway mode)."""
    return get_user_preferences(user_id=_req_user_id(request))


@app.post("/api/system/preferences")
def post_preferences(request: Request, patch: dict[str, Any]) -> dict[str, Any]:
    """Atomically merge and save user layout & UI settings across restarts and updates."""
    return save_user_preferences(patch, user_id=_req_user_id(request))


# --- 1. Global Markets Hub (SWR Cached) ---

@app.get("/api/markets/overview")
def get_markets_overview(force: bool = Query(False)) -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "markets:overview:v2_ca",
        ttl_sec=240,
        producer=lambda: c.markets_hub.get_markets_overview(force=force),
        force=force,
    )


@app.get("/api/markets/heatmap")
def get_markets_heatmap(
    category: str = Query("EQUITIES"),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Multi-asset TradingView-style USD+CAD heatmap snapshot (Equities, ETFs, Credit & Bonds, Commodities, Futures)."""
    c = get_ctx()
    cat = category.strip().upper()
    if cat not in HEATMAP_CATEGORIES:
        cat = "EQUITIES"
    res = c.cache.get_or_compute(
        f"markets:heatmap:v2:{cat}",
        ttl_sec=240,
        producer=lambda: c.heatmap.get_category_heatmap(cat, force=force),
        force=force,
    )
    if not res.get("items") and not force:
        res = c.cache.get_or_compute(
            f"markets:heatmap:v2:{cat}",
            ttl_sec=240,
            producer=lambda: c.heatmap.get_category_heatmap(cat, force=True),
            force=True,
        )
    return res


@app.get("/api/markets/movers")
def get_whole_market_movers(
    market: str = Query("ALL"),
    cap_tier: str = Query("MID_LARGE"),
    limit: int = Query(25, ge=10, le=50),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Whole-market US (NYSE/NASDAQ/AMEX) + Canada (TSX/TSXV) live top gainers, losers, most active & extended."""
    c = get_ctx()
    mkt = market.strip().upper()
    if mkt not in ("ALL", "USD", "CAD"):
        mkt = "ALL"
    tier = cap_tier.strip().upper()
    if tier not in ("MID_LARGE", "ALL_CAPS"):
        tier = "MID_LARGE"
    return c.cache.get_or_compute(
        f"markets:movers:v1:{mkt}:{tier}:{limit}",
        ttl_sec=180,
        producer=lambda: c.movers.get_whole_market_movers(market=mkt, cap_tier=tier, limit=limit),
        force=force,
    )


@app.get("/api/markets/panel-quotes")
def get_custom_panel_quotes(
    symbols: str = Query(...),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Live quotes + volume + 5D trend for user-customized Markets Hub panel watchlists & Portfolio Movers."""
    c = get_ctx()
    sym_list = [s.strip().upper() for s in symbols.split(",") if s.strip()][:80]
    ckey = f"markets:custom:{','.join(sorted(sym_list))}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=240,
        producer=lambda: {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "rows": c.markets_hub.fetch_custom_panel_rows(sym_list, max_symbols=80),
        },
        force=force,
    )


_TAPE_CORE_LABELS: dict[str, str] = {
    "^GSPC": "S&P 500",
    "^NDX": "NASDAQ",
    "^IXIC": "NASDAQ",
    "^DJI": "DOW",
    "^GSPTSE": "TSX COMP",
    "^VIX": "VIX",
    "TSM": "TSM",
    "^TNX": "US 10Y",
    "DX-Y.NYB": "DXY",
    "GC=F": "GOLD",
    "CL=F": "WTI",
    "BTC-USD": "BTC",
}


@app.get("/api/markets/ticker-tape")
def get_global_ticker_tape(
    request: Request,
    core: str = Query("^GSPC,^NDX,TSM,^VIX"),
    watchlist: str = Query(""),
    include_holdings: bool = Query(True),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Global right-to-left scrolling live ticker tape combining Core benchmarks, Portfolio Holdings & Watchlist."""
    c = get_ctx()
    core_syms = [s.strip().upper() for s in core.split(",") if s.strip()][:12]
    watch_syms = [s.strip().upper() for s in watchlist.split(",") if s.strip()][:30]
    pf = c.get_portfolio_for_user(_req_user_id(request))
    holding_syms = pf.get_active_holding_symbols() if include_holdings else []

    # Preserve deterministic order: Core -> Portfolio Holdings -> Watchlist (deduplicated, preserving highest-signal badge)
    ordered_meta: list[tuple[str, str]] = []
    seen: set[str] = set()
    for s in core_syms:
        if s not in seen:
            seen.add(s)
            ordered_meta.append((s, "CORE"))
    for s in holding_syms:
        if s not in seen:
            seen.add(s)
            ordered_meta.append((s, "HOLDING"))
    for s in watch_syms:
        if s not in seen:
            seen.add(s)
            ordered_meta.append((s, "WATCHLIST"))

    all_syms = [sym for sym, _ in ordered_meta]
    if not all_syms:
        return {"updated_at": datetime.now(timezone.utc).isoformat(), "items": [], "holdings": holding_syms}

    ckey = f"markets:tape:v1:{','.join(all_syms)}"

    def _build_tape() -> dict[str, Any]:
        rows = c.markets_hub.fetch_custom_panel_rows(all_syms)
        by_sym = {r["symbol"].upper(): r for r in rows}
        items: list[dict[str, Any]] = []
        for sym, grp in ordered_meta:
            row = by_sym.get(sym)
            if not row or row.get("last", 0) <= 0:
                continue
            items.append(
                {
                    "symbol": sym,
                    "display_label": _TAPE_CORE_LABELS.get(sym, sym.replace("=X", "").replace("=F", "")),
                    "name": row.get("name", sym),
                    "group": grp,
                    "last": row["last"],
                    "chg": row["chg"],
                    "chg_pct": row["chg_pct"],
                    "trend_5d": row.get("trend_5d", []),
                }
            )
        return {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "holdings": holding_syms,
            "items": items,
        }

    return c.cache.get_or_compute(ckey, ttl_sec=180, producer=_build_tape, force=force)


@app.get("/api/markets/catalog")
def get_markets_catalog() -> dict[str, Any]:
    return {"catalog": ASSET_CATALOG}


@app.get("/api/markets/quotes")
def get_watchlist_quotes(
    category: str = Query("EQUITIES"),
    symbols: str | None = Query(None),
) -> dict[str, Any]:
    c = get_ctx()
    if symbols:
        sym_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        ckey = f"quotes:custom:{','.join(sorted(sym_list))}"
    else:
        cat_items = ASSET_CATALOG.get(category.upper(), ASSET_CATALOG["EQUITIES"])
        sym_list = [item["symbol"] for item in cat_items]
        ckey = f"quotes:cat:{category.upper()}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=120,
        producer=lambda: {"category": category.upper(), "quotes": c.market.fetch_watchlist_quotes(sym_list)},
    )


@app.get("/api/markets/ohlcv/{symbol}")
def get_symbol_ohlcv(
    symbol: str,
    timeframe: str = Query("1d"),
    lookback_days: int = Query(1825),
    force: bool = Query(False),
) -> dict[str, Any]:
    c = get_ctx()
    df = c.market.fetch_ohlcv(symbol, timeframe=timeframe, lookback_days=lookback_days, force=force)
    if df.empty:
        return {"symbol": symbol.upper(), "timeframe": timeframe, "bars": []}
    # Pandas 3.x preserves datetime64[us] from DuckDB; convert explicitly to second resolution
    ts_unix = pd.to_datetime(df["ts"], utc=True).dt.as_unit("s").astype("int64")
    bars = [
        {
            "time": int(t),
            "open": round(float(o), 4),
            "high": round(float(h), 4),
            "low": round(float(l), 4),
            "close": round(float(cl), 4),
            "volume": float(v) if np.isfinite(float(v)) else 0.0,
        }
        for t, o, h, l, cl, v in zip(ts_unix, df["open"], df["high"], df["low"], df["close"], df["volume"])
        if np.isfinite(float(o)) and np.isfinite(float(h)) and np.isfinite(float(l)) and np.isfinite(float(cl))
    ]
    return {"symbol": symbol.upper(), "timeframe": timeframe, "bars": bars}


# --- 2. Fed Policy (FOMC), Macro Regime Quadrant & Economic Matrix (SWR Cached) ---

@app.get("/api/macro/fomc")
def get_fomc_dashboard(
    r_star: float = Query(1.0),
    pi_target: float = Query(2.0),
    u_star: float = Query(4.2),
) -> dict[str, Any]:
    c = get_ctx()
    ckey = f"macro:fomc:{r_star:.2f}:{pi_target:.2f}:{u_star:.2f}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=1800,
        producer=lambda: _build_fomc_payload(c, r_star, pi_target, u_star),
    )


@app.get("/api/macro/eco")
def get_macro_eco_dashboard() -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "macro:eco:v2",
        ttl_sec=1800,
        producer=lambda: c.fred.get_macro_dashboard_snapshot(),
    )


@app.get("/api/macro/cycles")
def get_macro_cycles_dashboard(force: bool = Query(False)) -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "macro:cycles:v1",
        ttl_sec=1800,
        force=force,
        producer=lambda: build_business_credit_cycles_dashboard(c.fred, force=force),
    )


@app.get("/api/macro/series/{series_id}")
def get_macro_series_detail(series_id: str, force: bool = Query(False)) -> dict[str, Any]:
    c = get_ctx()
    sid = series_id.upper()
    df = c.fred.sync_series(sid, force=force)
    meta = FRED_CATALOG.get(sid) or SYNTHETIC_SERIES.get(sid)
    pts = [
        {
            "date": str(r["period_date"])[:10],
            "release_ts": str(r["effective_release_ts"])[:19],
            "value": round(float(r["value"]), 4),
            "yoy_pct": round(float(r["yoy_pct"]), 3) if (pd.notna(r["yoy_pct"]) and np.isfinite(float(r["yoy_pct"]))) else None,
            "mom_pct": round(float(r["mom_pct"]), 3) if (pd.notna(r["mom_pct"]) and np.isfinite(float(r["mom_pct"]))) else None,
            "zscore_2y": round(float(r["zscore_2y"]), 3) if (pd.notna(r["zscore_2y"]) and np.isfinite(float(r["zscore_2y"]))) else None,
        }
        for _, r in df.tail(360).iterrows()
        if pd.notna(r["value"]) and np.isfinite(float(r["value"]))
    ]
    return {
        "series_id": sid,
        "name": meta.name if meta else sid,
        "units": meta.units if meta else "",
        "observations": pts,
    }


# --- 3. Fixed Income Yield Curve & Full 8-Tier Credit Spreads Desk (SWR Cached) ---

@app.get("/api/rates-credit/overview")
def get_rates_credit_overview() -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "rates_credit:overview",
        ttl_sec=1800,
        producer=lambda: _build_rates_credit_payload(c),
    )


@app.get("/api/credit/corporate-bonds/{symbol}")
def get_corporate_bonds_comparison(
    symbol: str,
    compare: str | None = Query(None, description="Comma-separated peer corporate tickers, e.g. AAPL,MSFT,INTC"),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Individual corporate issuer senior/subordinated bonds + live UST / ICE BofA IG & HY / peer relative comparator."""
    c = get_ctx()
    sym = symbol.strip().upper()
    peers_list: list[str] | None = None
    if compare is not None:
        peers_list = [p.strip().upper() for p in compare.split(",") if p.strip()]
    peer_key = ",".join(peers_list) if peers_list is not None else "default"
    ckey = f"credit:corp_bonds:v2:{sym}:{peer_key}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=300,
        producer=lambda: c.corp_bonds.get_corporate_bonds_comparison(sym, compare_symbols=peers_list, force=force),
        force=force,
    )


# --- 4. Live 24/7 CBOE Options Chains, Strategy Architect & Full-DTE Theta Lab ---

@app.get("/api/derivatives/chain/{symbol}")
@app.get("/api/options/cboe/{symbol}")
def get_cboe_options_chain(
    symbol: str,
    expiration: str | None = Query(None),
    force: bool = Query(False),
) -> dict[str, Any]:
    c = get_ctx()
    sym = symbol.upper()
    ckey = f"options:cboe:v3:{sym}:{expiration or 'default'}"
    res = c.cache.get_or_compute(
        ckey,
        ttl_sec=180,
        producer=lambda: c.cboe.get_full_options_analytics(sym, expiration=expiration),
        force=force,
    )
    # Alias resolved default expiration into cache so subsequent calls with explicit expiration hit RAM in 0ms
    resolved_exp = res.get("expiration") if isinstance(res, dict) else None
    if not expiration and resolved_exp:
        c.cache.put(f"options:cboe:v3:{sym}:{resolved_exp}", res)
    return res


_MAJOR_OPTIONS_INDICES: list[dict[str, str]] = [
    {"symbol": "SPY", "name": "SPDR S&P 500 ETF", "group": "INDEX / ETF"},
    {"symbol": "SPX", "name": "S&P 500 Index (CBOE)", "group": "INDEX / ETF"},
    {"symbol": "QQQ", "name": "Invesco Nasdaq 100 ETF", "group": "INDEX / ETF"},
    {"symbol": "NDX", "name": "Nasdaq 100 Index (CBOE)", "group": "INDEX / ETF"},
    {"symbol": "IWM", "name": "iShares Russell 2000 ETF", "group": "INDEX / ETF"},
    {"symbol": "RUT", "name": "Russell 2000 Index", "group": "INDEX / ETF"},
    {"symbol": "DIA", "name": "SPDR Dow Jones ETF", "group": "INDEX / ETF"},
    {"symbol": "VIX", "name": "CBOE Volatility Index", "group": "INDEX / ETF"},
    {"symbol": "TLT", "name": "20+ Yr Treasury Bond ETF", "group": "INDEX / ETF"},
    {"symbol": "GLD", "name": "SPDR Gold Trust", "group": "INDEX / ETF"},
    {"symbol": "SLV", "name": "iShares Silver Trust", "group": "INDEX / ETF"},
    {"symbol": "SMH", "name": "VanEck Semiconductor ETF", "group": "INDEX / ETF"},
    {"symbol": "XLF", "name": "Financial Select Sector", "group": "INDEX / ETF"},
    {"symbol": "XLK", "name": "Technology Select Sector", "group": "INDEX / ETF"},
    {"symbol": "XLE", "name": "Energy Select Sector", "group": "INDEX / ETF"},
    {"symbol": "HYG", "name": "iShares High Yield Bond", "group": "INDEX / ETF"},
]


@app.get("/api/options/universe")
def get_options_ticker_universe() -> dict[str, Any]:
    """Full searchable list of major indices/ETFs + all S&P 500 optionable constituents."""
    c = get_ctx()
    sp_map = c.earnings.get_sp500_constituents()
    items = list(_MAJOR_OPTIONS_INDICES)
    seen = {x["symbol"] for x in items}
    for sym, info in sorted(sp_map.items()):
        if sym not in seen:
            items.append(
                {
                    "symbol": sym,
                    "name": str(info.get("name") or sym),
                    "group": str(info.get("sector") or "S&P 500"),
                }
            )
    return {"count": len(items), "items": items}


@app.get("/api/options/preset-legs/{symbol}")
def get_option_preset_legs(
    symbol: str,
    preset_id: str = Query("IRON_CONDOR"),
    expiration: str | None = Query(None),
) -> dict[str, Any]:
    chain_data = get_cboe_options_chain(symbol, expiration=expiration)
    legs = build_strategy_preset_legs(
        preset_id=preset_id,
        spot=chain_data["spot"],
        chain=chain_data["chain"],
        dte=chain_data["dte"],
        expected_move_dollars=chain_data.get("expected_move_dollars"),
    )
    return {
        "symbol": chain_data["symbol"],
        "spot": chain_data["spot"],
        "expiration": chain_data["expiration"],
        "dte": chain_data["dte"],
        "preset_id": preset_id,
        "legs": legs,
    }


@app.post("/api/options/strategy-analyze")
def post_analyze_options_strategy(req: OptionsStrategyRequest) -> dict[str, Any]:
    if not req.legs:
        raise HTTPException(status_code=400, detail="At least one option leg is required.")
    return analyze_options_strategy(req)


@app.post("/api/options/theta-decay")
def post_theta_decay_schedule(req: ThetaDecayRequest) -> dict[str, Any]:
    return compute_theta_decay_schedule(req)


@app.get("/api/derivatives/vol-regime")
def get_vol_regime() -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "derivatives:vol_regime",
        ttl_sec=180,
        producer=lambda: c.market.fetch_vix_term_structure(),
    )


# --- 5. Equity Research: Standardized 3-Statements, Consensus, Parallel Model Suite & M&A ---

@app.get("/api/equity/full-research/{symbol}")
def get_full_equity_research(symbol: str) -> dict[str, Any]:
    c = get_ctx()
    sym = symbol.upper()
    return c.cache.get_or_compute(
        f"equity:full:{sym}",
        ttl_sec=1800,
        producer=lambda: c.equity.fetch_full_equity_research(sym),
    )


@app.post("/api/equity/models/dcf/{symbol}")
def post_dcf_model(symbol: str, overrides: DcfOverrideInput | None = None) -> dict[str, Any]:
    c = get_ctx()
    dgs10 = c.fred.sync_series("DGS10")
    rf = float(dgs10["value"].iloc[-1]) if not dgs10.empty else 4.25
    return compute_dcf_and_reverse_dcf(symbol, rf_rate_pct=rf, overrides=overrides)


@app.get("/api/equity/models/suite/{symbol}")
def get_valuation_model_suite(symbol: str, peers: str | None = Query(None)) -> dict[str, Any]:
    c = get_ctx()
    sym = symbol.upper()
    ckey = f"equity:models:v2:{sym}:{peers or 'default'}"

    def _compute_parallel() -> dict[str, Any]:
        dgs10 = c.fred.sync_series("DGS10")
        rf = float(dgs10["value"].iloc[-1]) if not dgs10.empty else 4.25
        custom_peers = [p.strip().upper() for p in peers.split(",") if p.strip()] if peers else None
        # Execute all 4 quant valuation models concurrently!
        with ThreadPoolExecutor(max_workers=4) as pool:
            f_dcf = pool.submit(compute_dcf_and_reverse_dcf, sym, rf)
            f_scores = pool.submit(compute_quality_and_credit_scores, sym)
            f_comps = pool.submit(compute_peer_comps, sym, custom_peers)
            f_betas = pool.submit(compute_macro_factor_betas, c.warehouse, c.fred, c.market, sym)
            return {
                "symbol": sym,
                "dcf": f_dcf.result(),
                "scores": f_scores.result(),
                "comps": f_comps.result(),
                "macro_betas": f_betas.result(),
            }

    return c.cache.get_or_compute(ckey, ttl_sec=1800, producer=_compute_parallel)


@app.post("/api/equity/models/tandem/{symbol}")
def post_tandem_valuation_pipeline(symbol: str, req: TandemValuationRequest) -> dict[str, Any]:
    sym = symbol.upper()
    suite = get_valuation_model_suite(sym)
    consensus_mean = None
    try:
        eq = get_full_equity_research(sym)
        consensus_mean = eq.get("consensus", {}).get("price_targets", {}).get("mean")
    except Exception:
        consensus_mean = None
    return compute_tandem_valuation_pipeline(sym, suite, req, consensus_mean_target=consensus_mean)


@app.get("/api/fundamentals/company/{symbol}")
def get_company_fundamentals(symbol: str) -> dict[str, Any]:
    c = get_ctx()
    sym = symbol.upper()
    return c.cache.get_or_compute(
        f"edgar:company:{sym}",
        ttl_sec=3600,
        producer=lambda: c.edgar.fetch_company_fundamentals(sym),
    )


@app.get("/api/financials/sec/{symbol}")
def get_full_sec_financial_statements(symbol: str, force: bool = Query(False)) -> dict[str, Any]:
    """Primary Financial Analysis endpoint: full audited 10-K/10-Q 3-statement financials straight from SEC EDGAR XBRL."""
    c = get_ctx()
    sym = symbol.upper()

    def _build_sec_bundle() -> dict[str, Any]:
        sec_data = c.edgar.fetch_full_sec_3_statements(sym, max_periods=25, max_quarterly_periods=100)
        profile: dict[str, Any] = {"symbol": sym, "name": sym}
        eq_fallback: dict[str, Any] | None = None
        try:
            eq_fallback = c.cache.get_or_compute(
                f"equity:full:{sym}",
                ttl_sec=1800,
                producer=lambda: c.equity.fetch_full_equity_research(sym),
            )
            profile = eq_fallback.get("profile") or profile
        except Exception:
            pass

        if sec_data and (
            sec_data["annual"]["income"]["periods"]
            or sec_data["annual"]["balance"]["periods"]
            or sec_data["quarterly"]["income"]["periods"]
        ):
            if sec_data.get("entity_name") and profile.get("name") == sym:
                profile["name"] = sec_data["entity_name"]
            return {
                "symbol": sym,
                "source": "SEC_EDGAR_XBRL",
                "cik": sec_data["cik"],
                "entity_name": sec_data["entity_name"],
                "sec_url": sec_data["sec_url"],
                "history_stats": sec_data.get("history_stats"),
                "profile": profile,
                "statements": {
                    "annual": sec_data["annual"],
                    "quarterly": sec_data["quarterly"],
                },
            }

        # Fallback for non-US / ETF tickers without SEC US-GAAP XBRL filings
        if eq_fallback:
            return {
                "symbol": sym,
                "source": "YAHOO_FALLBACK",
                "cik": None,
                "entity_name": str(profile.get("name") or sym),
                "sec_url": "https://www.sec.gov/edgar/searchedgar/companysearch",
                "history_stats": None,
                "profile": profile,
                "statements": eq_fallback["statements"],
            }

        empty = {"periods": [], "period_meta": {}, "rows": []}
        return {
            "symbol": sym,
            "source": "UNAVAILABLE",
            "cik": None,
            "entity_name": sym,
            "sec_url": "https://www.sec.gov/edgar/searchedgar/companysearch",
            "history_stats": None,
            "profile": profile,
            "statements": {
                "annual": {"income": empty, "balance": empty, "cashflow": empty},
                "quarterly": {"income": empty, "balance": empty, "cashflow": empty},
            },
        }

    return c.cache.get_or_compute(
        f"financials:sec:v4_20y_ytd:{sym}",
        ttl_sec=21600,
        producer=_build_sec_bundle,
        force=force,
    )


class FootnoteSynthesizePayload(BaseModel):
    filing_kind: str = "10-K"
    accession: str | None = None
    force: bool = False
    provider: str = "AUTO"


class FootnoteHydratePayload(BaseModel):
    cik: str
    accession_number: str
    intelligence: dict[str, Any]


class FootnoteExplainRowPayload(BaseModel):
    row_key: str
    row_label: str = ""
    filing_kind: str = "10-K"
    accession: str | None = None
    force: bool = False
    provider: str = "AUTO"


def _resolve_footnotes_or_nonsec_bundle(
    c: EngineContext,
    sym: str,
    filing_kind: str = "10-K",
    accession: str | None = None,
    force: bool = False,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """Fetch official SEC 10-K/10-Q/20-F/40-F footnotes, or seamlessly fall back to International 3-Statement Intelligence."""
    extracted = c.footnotes.fetch_filing_footnotes(
        sym,
        filing_kind=filing_kind,
        accession=accession,
        force=force,
    )
    if extracted.get("status") == "OK":
        extracted["data_mode"] = "SEC_EDGAR"
        return extracted, None

    try:
        sec_3stmt = get_full_sec_financial_statements(sym, force=False)
    except Exception:
        sec_3stmt = None
    fallback_bundle = build_nonsec_statement_bundle(sym, sec_3stmt)
    if fallback_bundle.get("status") == "OK":
        return fallback_bundle, sec_3stmt
    return extracted, sec_3stmt


@app.get("/api/financials/sec/{symbol}/footnotes")
def get_sec_filing_footnotes(
    symbol: str,
    filing_kind: str = Query("10-K"),
    accession: str | None = Query(None),
    force: bool = Query(False),
) -> dict[str, Any]:
    """
    Deterministic SEC EDGAR 10-K / 10-Q Footnote Extraction, XBRL Line-Item Pairing & Prior-10-K Diff
    (with seamless Statement Intelligence fallback for non-SEC international equities).
    """
    c = get_ctx()
    sym = symbol.strip().upper()
    extracted, _ = _resolve_footnotes_or_nonsec_bundle(
        c, sym, filing_kind=filing_kind, accession=accession, force=force
    )
    cik = str(extracted.get("cik") or "")
    af = extracted.get("active_filing") or {}
    acc = str(af.get("accession_number") or "")
    cached_intel = get_cached_intelligence(c.warehouse, cik, acc) if (cik and acc and not force) else None
    return {
        **extracted,
        "intelligence": ({**cached_intel, "cache_hit": "LOCAL_DUCKDB"} if cached_intel else None),
    }


@app.post("/api/financials/sec/{symbol}/footnotes/synthesize")
def synthesize_sec_filing_footnotes(symbol: str, payload: FootnoteSynthesizePayload) -> dict[str, Any]:
    """
    Parallel structured JSON Footnote Intelligence synthesis (Executive Brief, Money-Flow Pillars,
    Accounting Quality Flags, Prior-Year Diff, Note Summaries & Line-Item Dollar Bridges).
    """
    c = get_ctx()
    sym = symbol.strip().upper()
    extracted, preloaded_3stmt = _resolve_footnotes_or_nonsec_bundle(
        c, sym, filing_kind=payload.filing_kind, accession=payload.accession, force=False
    )
    if extracted.get("status") != "OK":
        return {**extracted, "intelligence": None}

    prefer_q = str((extracted.get("active_filing") or {}).get("form") or "").upper().startswith("10-Q")
    if preloaded_3stmt is not None:
        sec_3stmt = preloaded_3stmt
    else:
        try:
            sec_3stmt = get_full_sec_financial_statements(sym, force=False)
        except Exception:
            sec_3stmt = None
    stmt_snapshot = build_statement_snapshot(sec_3stmt, prefer_quarterly=prefer_q)

    intel = synthesize_filing_intelligence(
        c.warehouse,
        extracted=extracted,
        stmt_snapshot=stmt_snapshot,
        force=payload.force,
        preferred_provider=payload.provider,
    )
    return {
        **extracted,
        "intelligence": intel,
    }


@app.post("/api/financials/sec/{symbol}/footnotes/hydrate-cache")
def hydrate_sec_footnotes_local_cache(symbol: str, payload: FootnoteHydratePayload) -> dict[str, Any]:
    """Persist a shared cloud cache hit (Supabase) into local DuckDB for instant offline reuse."""
    c = get_ctx()
    if payload.cik and payload.accession_number and isinstance(payload.intelligence, dict):
        save_cached_intelligence(c.warehouse, payload.cik.strip(), payload.accession_number.strip(), payload.intelligence)
        return {"status": "OK", "symbol": symbol.strip().upper()}
    return {"status": "IGNORED", "symbol": symbol.strip().upper()}


@app.post("/api/financials/sec/{symbol}/footnotes/explain-row")
def explain_sec_statement_row_endpoint(symbol: str, payload: FootnoteExplainRowPayload) -> dict[str, Any]:
    """On-demand focused explanation + +/- Dollar Bridge for ANY clicked financial statement row."""
    c = get_ctx()
    sym = symbol.strip().upper()
    extracted, preloaded_3stmt = _resolve_footnotes_or_nonsec_bundle(
        c, sym, filing_kind=payload.filing_kind, accession=payload.accession, force=False
    )
    prefer_q = str((extracted.get("active_filing") or {}).get("form") or "").upper().startswith("10-Q")
    if preloaded_3stmt is not None:
        sec_3stmt = preloaded_3stmt
    else:
        try:
            sec_3stmt = get_full_sec_financial_statements(sym, force=False)
        except Exception:
            sec_3stmt = None
    stmt_snapshot = build_statement_snapshot(sec_3stmt, prefer_quarterly=prefer_q)
    return explain_single_statement_row(
        c.warehouse,
        extracted=extracted,
        stmt_snapshot=stmt_snapshot,
        row_key=payload.row_key.strip(),
        row_label=payload.row_label.strip(),
        force=payload.force,
        preferred_provider=payload.provider,
    )


@app.get("/api/equity/ratios/{symbol}")
def get_historical_financial_ratios(symbol: str, force: bool = Query(False)) -> dict[str, Any]:
    """10-Year weekly split-adjusted 5-Family Financial Ratios aligned with Stock Price."""
    c = get_ctx()
    sym = symbol.upper()

    def _compute_ratios() -> dict[str, Any]:
        sec_bundle = get_full_sec_financial_statements(sym, force=force)
        px_df = c.market.fetch_ohlcv(sym, timeframe="1d", lookback_days=3850, force=force)
        splits, cur_shares_m = fetch_stock_splits_list(sym)
        prof = sec_bundle.get("profile") or {}
        if not cur_shares_m and prof.get("shares_outstanding"):
            try:
                cur_shares_m = float(prof["shares_outstanding"]) / 1e6
            except Exception:
                pass
        return build_historical_ratios_dataset(
            symbol=sym,
            statements_bundle=sec_bundle,
            price_bars_df=px_df,
            splits=splits,
            current_shares_m=cur_shares_m,
            company_name=str(sec_bundle.get("entity_name") or prof.get("name") or sym),
        )

    return c.cache.get_or_compute(
        f"equity:ratios:v2:{sym}",
        ttl_sec=14400,
        producer=_compute_ratios,
        force=force,
    )


@app.get("/api/fundamentals/ma")
def get_ma_desk() -> dict[str, Any]:
    c = get_ctx()
    return c.cache.get_or_compute(
        "fundamentals:ma",
        ttl_sec=600,
        producer=lambda: {
            "sec_filings": c.edgar.fetch_ma_filings(limit=35),
            "arb_deals": c.edgar.get_merger_arb_table(),
        },
    )


@app.post("/api/fundamentals/ma/deals")
def upsert_arb_deal(payload: ArbDealCreatePayload) -> dict[str, Any]:
    c = get_ctx()
    target_tkr = payload.target_ticker.strip().upper()
    acquirer_tkr = payload.acquirer_ticker.strip().upper()
    if not target_tkr or not acquirer_tkr:
        raise HTTPException(status_code=400, detail="Target and acquirer tickers are required.")
    try:
        ann_dt = date.fromisoformat(payload.announced_date.strip()[:10]).isoformat()
        close_dt = date.fromisoformat(payload.expected_close_date.strip()[:10]).isoformat()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid deal date format (expected YYYY-MM-DD): {exc}") from exc
    did = payload.deal_id or f"arb-{target_tkr.lower()}-{acquirer_tkr.lower()}"
    with c.warehouse.connection() as con:
        con.execute(
            """
            INSERT OR REPLACE INTO merger_arb_deals
            (deal_id, target_ticker, target_name, acquirer_ticker, acquirer_name,
             deal_type, cash_per_share, stock_ratio, announced_date, expected_close_date, status, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                did,
                target_tkr,
                payload.target_name,
                acquirer_tkr,
                payload.acquirer_name,
                payload.deal_type,
                payload.cash_per_share,
                payload.stock_ratio,
                ann_dt,
                close_dt,
                payload.status,
                payload.notes,
            ],
        )
    c.cache.invalidate("fundamentals:ma")
    return {"arb_deals": c.edgar.get_merger_arb_table()}


@app.get("/api/earnings/sp500-calendar")
def get_sp500_earnings_calendar(
    year: int | None = Query(None),
    month: int | None = Query(None),
    force: bool = Query(False),
) -> dict[str, Any]:
    """Monthly Multi-Source Earnings Calendar (Nasdaq/Zacks + FMP + Alpha Vantage + Finnhub + TSX) with Beat/Miss/Met & timing."""
    c = get_ctx()
    today = datetime.now(timezone.utc).date()
    y = year or today.year
    m = month or today.month
    ckey = f"earnings:calendar:v2:{y:04d}-{m:02d}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=1800,
        producer=lambda: c.earnings.get_monthly_sp500_calendar(year=y, month=m),
        force=force,
    )


# --- 6. News Intelligence Wire (SWR Cached) & Research Notes ---

@app.get("/api/news/feed")
def get_news_feed(
    symbol: str | None = Query(None),
    category: str | None = Query(None),
    limit: int = Query(60),
) -> dict[str, Any]:
    c = get_ctx()
    safe_limit = max(1, min(int(limit), 200))
    ckey = f"news:{(symbol or 'ALL').upper()}:{(category or 'ALL').upper()}:{safe_limit}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=300,
        producer=lambda: _build_news_payload(c, symbol, category, safe_limit),
    )


@app.get("/api/news/notes")
def get_research_notes(symbol: str | None = Query(None)) -> dict[str, Any]:
    return {"notes": get_ctx().news.list_notes(symbol=symbol)}


@app.post("/api/news/notes")
def post_research_note(payload: NoteCreatePayload) -> dict[str, Any]:
    try:
        note = get_ctx().news.add_note(payload.symbol, payload.title, payload.body_md, payload.anchor_ts)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"note": note}


# --- 7. Portfolio & Risk Workstation (SWR Cached & Isolated Per User) ---

@app.get("/api/portfolio/dashboard")
def get_portfolio_dashboard(request: Request, force: bool = Query(False)) -> dict[str, Any]:
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=180,
        producer=lambda: pf.get_portfolio_dashboard(),
        force=force,
    )


@app.post("/api/portfolio/transactions")
def post_portfolio_transaction(request: Request, payload: PortfolioTxPayload) -> dict[str, Any]:
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    try:
        res = pf.add_transaction(
            symbol=payload.symbol,
            tx_type=payload.tx_type,
            qty=payload.qty,
            price=payload.price,
            tx_date=payload.tx_date,
            sector=payload.sector,
            notes=payload.notes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    c.cache.put(ckey, res)
    c.cache.invalidate_prefix("markets:tape:")
    return res


@app.put("/api/portfolio/positions/{symbol}")
def put_portfolio_position(request: Request, symbol: str, payload: PortfolioPositionUpdatePayload) -> dict[str, Any]:
    """Directly edit a position's shares, average cost & sector (or remove if qty <= 0)."""
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    try:
        res = pf.set_position(
            symbol=symbol,
            qty=payload.qty,
            avg_cost=payload.avg_cost,
            sector=payload.sector,
            notes=payload.notes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    c.cache.put(ckey, res)
    c.cache.invalidate_prefix("markets:tape:")
    return res


@app.delete("/api/portfolio/positions/{symbol}")
def delete_portfolio_position(request: Request, symbol: str) -> dict[str, Any]:
    """Remove a position completely from the portfolio."""
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    res = pf.delete_position(symbol)
    c.cache.put(ckey, res)
    c.cache.invalidate_prefix("markets:tape:")
    return res


@app.delete("/api/portfolio/transactions/{tx_id}")
def delete_portfolio_transaction(request: Request, tx_id: str) -> dict[str, Any]:
    """Remove a single transaction from the portfolio ledger."""
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    res = pf.delete_transaction(tx_id)
    c.cache.put(ckey, res)
    c.cache.invalidate_prefix("markets:tape:")
    return res


@app.post("/api/portfolio/clear")
def clear_portfolio_positions(request: Request) -> dict[str, Any]:
    """Clear all holdings & transactions so the user can enter their own real portfolio from scratch."""
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    res = pf.clear_all_positions()
    c.cache.put(ckey, res)
    c.cache.invalidate_prefix("markets:tape:")
    return res


@app.get("/api/portfolio/export")
def export_portfolio_ledger(request: Request) -> dict[str, Any]:
    """Export raw transaction ledger for cross-device Supabase account sync."""
    c = get_ctx()
    pf = c.get_portfolio_for_user(_req_user_id(request))
    return pf.export_portfolio_state()


@app.post("/api/portfolio/restore")
def restore_portfolio_ledger(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
    """Restore portfolio transaction ledger from a user's synced Supabase account."""
    c = get_ctx()
    uid = _req_user_id(request)
    pf = c.get_portfolio_for_user(uid)
    ckey = "portfolio:dashboard" if uid in ("local", "admin") else f"portfolio:dashboard:{uid}"
    state = pf.restore_portfolio_state(payload)
    c.cache.invalidate_prefix(ckey)
    c.cache.invalidate_prefix("markets:tape:")
    return state


# --- 8. Causal Multi-Data Overlay, Visual Backtester & Event Study Lab ---

@app.get("/api/backtest/metadata")
def get_backtest_metadata() -> dict[str, Any]:
    c = get_ctx()
    return {
        "overlay_layers": AVAILABLE_OVERLAY_LAYERS,
        "builder_sources": BUILDER_DATA_SOURCES,
        "strategy_templates": STRATEGY_TEMPLATES,
        "event_presets": EVENT_PRESETS,
        "saved_strategies": c.warehouse.list_strategies(),
    }


@app.post("/api/backtest/causal-overlay")
def post_causal_overlay(req: CausalOverlayRequest) -> dict[str, Any]:
    c = get_ctx()
    layers_sig = ",".join(sorted(req.layer_ids or []))
    ckey = f"causal:{req.base_symbol.upper()}:{req.timeframe}:{req.start_ts}:{req.end_ts or 'latest'}:{layers_sig}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=600,
        producer=lambda: prepare_causal_overlay_dataset(
            c.warehouse,
            c.fred,
            c.market,
            base_symbol=req.base_symbol,
            timeframe=req.timeframe,
            layer_ids=req.layer_ids,
            start_ts=req.start_ts,
            end_ts=req.end_ts,
        ),
    )


@app.post("/api/backtest/explain-window")
def post_explain_window(req: ExplainWindowRequest) -> dict[str, Any]:
    c = get_ctx()
    return explain_price_move_window(
        c.warehouse,
        c.fred,
        c.market,
        symbol=req.symbol,
        start_ts=req.start_ts,
        end_ts=req.end_ts,
    )


@app.post("/api/backtest/run")
def post_run_visual_backtest(spec: VisualStrategySpec) -> dict[str, Any]:
    c = get_ctx()
    try:
        result = run_visual_strategy_backtest(c.warehouse, c.fred, c.market, spec)
        c.warehouse.save_strategy(spec.name, spec.target_symbol, spec.model_dump())
        return result
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/backtest/event-study")
def get_event_study(
    symbol: str = Query("SPY"),
    event_type: str = Query("FOMC_CUT"),
    pre_bars: int = Query(10),
    post_bars: int = Query(30),
    start_date: str = Query("2015-01-01"),
) -> dict[str, Any]:
    c = get_ctx()
    safe_pre = max(0, min(int(pre_bars), 120))
    safe_post = max(0, min(int(post_bars), 120))
    ckey = f"event_study:{symbol.upper()}:{event_type}:{safe_pre}:{safe_post}:{start_date}"
    return c.cache.get_or_compute(
        ckey,
        ttl_sec=1800,
        producer=lambda: run_historical_event_study(
            c.warehouse,
            c.fred,
            c.market,
            target_symbol=symbol,
            event_type=event_type,
            pre_bars=safe_pre,
            post_bars=safe_post,
            start_date=start_date,
        ),
    )


# --- 9. Tool-Grounded AI Financial Analyst Copilot ---

@app.post("/api/ai/analyze")
def post_ai_analyze(req: AiAnalyzeRequest) -> dict[str, Any]:
    c = get_ctx()
    return run_ai_analyst(c.warehouse, c.fred, c.market, c.cboe, c.equity, c.news, req)


# --- Live WebSocket Quote Pulse Stream ---

@app.websocket("/ws/quotes")
async def websocket_quotes(ws: WebSocket) -> None:
    if is_gateway_mode_enabled():
        c = get_ctx()
        token = ws.query_params.get("token") or ws.headers.get("X-OpenTerminal-Token")
        client_ver = ws.query_params.get("version") or ws.headers.get("X-OpenTerminal-Version")
        ident = c.gateway.verify_token(token)
        if ident is None or ident["revoked"]:
            await ws.close(code=4401)
            return
        policy = c.gateway.get_policy()
        if ident["role"] != "admin" and is_version_outdated(client_ver, policy["min_required_version"]):
            await ws.close(code=4426)
            return
    await ws.accept()
    subscribed = ["SPY", "QQQ", "ES=F", "ZN=F", "EURUSD=X", "^VIX", "GC=F", "CL=F", "BTC-USD"]
    try:
        while True:
            try:
                msg = await asyncio.wait_for(ws.receive_json(), timeout=0.2)
                if isinstance(msg, dict) and isinstance(msg.get("symbols"), list):
                    syms = [str(s).upper() for s in msg["symbols"] if s]
                    if syms:
                        subscribed = syms[:25]
            except asyncio.TimeoutError:
                pass

            c = get_ctx()
            quotes = await asyncio.to_thread(c.market.fetch_watchlist_quotes, subscribed)
            await ws.send_json(
                {
                    "type": "QUOTE_SNAPSHOT",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "quotes": quotes,
                }
            )
            await asyncio.sleep(15.0)
    except WebSocketDisconnect:
        return
    except Exception:
        return
