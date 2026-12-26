"""Tool-Calling Multi-Provider AI Financial Analyst Copilot (Gemini, Claude, OpenAI, Local Ollama & Quant Brief)."""

from __future__ import annotations

import json
import os
from typing import Any, Literal

import requests
from pydantic import BaseModel

from app.analytics.valuation_models import (
    compute_dcf_and_reverse_dcf,
    compute_macro_factor_betas,
    compute_quality_and_credit_scores,
)
from app.db.warehouse import WarehouseManager
from app.providers.cboe_options_provider import CboeOptionsProvider
from app.providers.equity_research_provider import EquityResearchProvider
from app.providers.fred_treasury_provider import FredTreasuryProvider
from app.providers.market_derivatives_provider import YFinanceMarketDerivativesProvider
from app.providers.news_provider import MultiSourceNewsProvider


class AiAnalyzeRequest(BaseModel):
    prompt: str
    symbol: str = "NVDA"
    workflow: Literal["CHAT", "EQUITY_BRIEF", "MACRO_REGIME", "OPTIONS_CHECK"] = "CHAT"
    provider: Literal["AUTO", "GEMINI", "ANTHROPIC", "OPENAI", "GROQ", "OLLAMA", "QUANT_LOCAL"] = "AUTO"
    model: str | None = None


def _gather_grounded_context(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    cboe: CboeOptionsProvider,
    equity: EquityResearchProvider,
    news: MultiSourceNewsProvider,
    symbol: str,
    workflow: str,
) -> tuple[dict[str, Any], list[str]]:
    """Executes deterministic terminal tools first so every AI answer cites real verified figures."""
    tools_used: list[str] = []
    ctx: dict[str, Any] = {"symbol": symbol.upper(), "workflow": workflow}

    # Always attach Macro Regime & Credit Spreads context
    regime = fred.get_macro_regime_context()
    ctx["macro_regime"] = regime
    tools_used.append("FRED_MACRO_REGIME_AND_CREDIT_OAS")

    if workflow in ("CHAT", "EQUITY_BRIEF"):
        try:
            eq = equity.fetch_full_equity_research(symbol)
            ctx["company_profile"] = eq["profile"]
            ctx["consensus_targets"] = eq["consensus"]["price_targets"]
            ctx["earnings_history"] = eq["consensus"]["earnings_history"][:4]
            tools_used.append("STANDARDIZED_FINANCIALS_AND_CONSENSUS")
        except Exception:
            pass

        try:
            dgs10 = fred.sync_series("DGS10")
            rf = float(dgs10["value"].iloc[-1]) if not dgs10.empty else 4.25
            ctx["dcf_valuation"] = compute_dcf_and_reverse_dcf(symbol, rf_rate_pct=rf)
            ctx["quality_scores"] = compute_quality_and_credit_scores(symbol)
            tools_used.append("AUTO_DCF_REVERSE_DCF_ALTMAN_Z_PIOTROSKI_F")
        except Exception:
            pass

        try:
            ctx["macro_betas"] = compute_macro_factor_betas(warehouse, fred, market, symbol)
            tools_used.append("6_FACTOR_MACRO_BETA_OLS")
        except Exception:
            pass

    if workflow in ("CHAT", "OPTIONS_CHECK", "EQUITY_BRIEF"):
        try:
            opt = cboe.get_full_options_analytics(symbol)
            ctx["options_positioning"] = {
                "source": opt.get("source"),
                "spot": opt.get("spot"),
                "expiration": opt.get("expiration"),
                "zero_gamma_flip": opt.get("zero_gamma_flip"),
                "summary": opt.get("summary"),
            }
            tools_used.append("CBOE_OPTIONS_GREEKS_AND_NET_GEX")
        except Exception:
            pass

    try:
        stories = news.fetch_news(symbol=symbol if workflow != "MACRO_REGIME" else None, limit=6)
        ctx["recent_headlines"] = [f"[{s['source']}] {s['headline']} ({s['sentiment']})" for s in stories]
        tools_used.append("LIVE_NEWS_WIRE")
    except Exception:
        pass

    return ctx, tools_used


def _build_quant_local_brief(ctx: dict[str, Any], prompt: str) -> str:
    """Zero-key deterministic institutional analyst brief synthesized directly from terminal models."""
    sym = ctx.get("symbol", "SPY")
    reg = ctx.get("macro_regime", {})
    prof = ctx.get("company_profile", {})
    cons = ctx.get("consensus_targets", {})
    dcf = ctx.get("dcf_valuation", {})
    qual = ctx.get("quality_scores", {})
    opt = ctx.get("options_positioning", {})
    betas = ctx.get("macro_betas", {})

    lines = [
        f"## INSTITUTIONAL QUANT SYNTHESIS — {sym}",
        f"**Query:** {prompt}",
        "",
        "### 1. Macro, Fed & Credit Regime Context",
        f"- **Active Quadrant:** `{reg.get('quadrant', 'N/A')}` (PMI Proxy `{reg.get('growth_pmi')}` [{reg.get('growth_trend')}], CPI YoY `{reg.get('inflation_cpi_yoy')}%` [{reg.get('inflation_trend')}], Core PCE `{reg.get('core_pce_yoy')}%`)",
        f"- **Credit & Curve Pulse:** US High Yield OAS `{reg.get('hy_oas_bps')} bps` | 2s10s Curve `{reg.get('curve_2s10s_bps')} bps`",
        f"- **Regime Desk Note:** {reg.get('desk_note', '')}",
    ]

    if prof:
        lines.extend(
            [
                "",
                "### 2. Fundamental Valuation, Wall Street Consensus & Models",
                f"- **Spot & Multiples:** `${prof.get('spot_price')}` | Trailing P/E `{prof.get('trailing_pe')}` | Forward P/E `{prof.get('forward_pe')}` | EV/EBITDA `{prof.get('ev_to_ebitda')}`",
                f"- **Wall Street Consensus:** Rating `{cons.get('recommendation_key')}` ({cons.get('analyst_count')} analysts) | Target Mean `${cons.get('mean')}` (Range `${cons.get('low')}`–`${cons.get('high')}`, Implied Upside `{cons.get('upside_mean_pct')}%`)",
            ]
        )

    if dcf:
        lines.extend(
            [
                f"- **Auto-DCF & Reverse-DCF:** Blended Fair Value `${dcf.get('intrinsic_blended')}` (Perpetuity `${dcf.get('intrinsic_perpetuity')}` / Exit Mult `${dcf.get('intrinsic_exit_multiple')}`, Upside `{dcf.get('upside_pct')}%`) | **Reverse-DCF Implied 5Y CAGR:** `{dcf.get('reverse_dcf_implied_cagr_pct')}%` at WACC `{dcf.get('assumptions', {}).get('wacc_pct')}%`",
            ]
        )

    if qual:
        az = qual.get("altman_z", {})
        pf = qual.get("piotroski_f", {})
        dp = qual.get("dupont_roe", {})
        lines.extend(
            [
                f"- **Credit & Financial Health:** Altman Z-Score `{az.get('score')}` (`{az.get('zone')}`) | Piotroski F-Score `{pf.get('score')}/9` (`{pf.get('rating')}`) | DuPont ROE `{dp.get('roe_pct')}%` (`{dp.get('net_margin_pct')}%` margin × `{dp.get('asset_turnover')}x` turnover × `{dp.get('financial_leverage')}x` lev)",
            ]
        )

    if betas and betas.get("factors"):
        top_sens = sorted(betas["factors"], key=lambda x: abs(x["expected_stock_impact_pct"]), reverse=True)[:3]
        sens_str = " | ".join(
            f"{f['factor_id']}: `{f['expected_stock_impact_pct']:+.2f}%` ({f['shock_scenario']})" for f in top_sens
        )
        lines.append(f"- **Macro Factor Sensitivities (R² {betas.get('r_squared_pct')}%):** {sens_str}")

    if opt and opt.get("summary"):
        osym = opt["summary"]
        vrp_raw = osym.get("variance_risk_premium_pct")
        vrp_str = f"{float(vrp_raw):+.1f}%" if isinstance(vrp_raw, (int, float)) else "N/A"
        lines.extend(
            [
                "",
                f"### 3. Derivatives & Options Positioning ({opt.get('source', 'CBOE')}, Exp {opt.get('expiration')})",
                f"- **Volatility:** ATM IV `{osym.get('atm_iv_pct')}%` vs 20D Realized Vol `{osym.get('realized_vol_20d_pct')}%` (VRP `{vrp_str}`)",
                f"- **Dealer GEX & Walls:** Net GEX `${osym.get('net_gex_total_m')}M` (`{osym.get('gamma_regime')}`) | Call Wall `${osym.get('call_wall_strike')}` | Put Wall `${osym.get('put_wall_strike')}` | Zero-Gamma Flip `${opt.get('zero_gamma_flip')}` | P/C OI `{osym.get('put_call_oi_ratio')}`",
            ]
        )

    headlines = ctx.get("recent_headlines") or []
    if headlines:
        lines.extend(["", "### 4. Latest News & Catalyst Tape"] + [f"- {h}" for h in headlines[:4]])

    lines.extend(
        [
            "",
            "_Tip: Add `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or start local `Ollama` in `SETTINGS` for full conversational multi-turn LLM reasoning over these exact datasets._",
        ]
    )
    return "\n".join(lines)


def run_ai_analyst(
    warehouse: WarehouseManager,
    fred: FredTreasuryProvider,
    market: YFinanceMarketDerivativesProvider,
    cboe: CboeOptionsProvider,
    equity: EquityResearchProvider,
    news: MultiSourceNewsProvider,
    req: AiAnalyzeRequest,
) -> dict[str, Any]:
    ctx, tools_used = _gather_grounded_context(
        warehouse, fred, market, cboe, equity, news, req.symbol, req.workflow
    )

    system_prompt = (
        "You are an institutional hedge-fund equity, macro, credit, and derivatives analyst inside OpenTerminal. "
        "Cite ONLY verified numbers from the provided terminal JSON context below. Never invent metrics. "
        "Structure responses cleanly with crisp bullet points, bold metrics, bull/bear trade-offs, and actionable risk levels."
    )
    user_payload = f"USER REQUEST:\n{req.prompt}\n\nVERIFIED TERMINAL DATA CONTEXT (JSON):\n{json.dumps(ctx, default=str)[:14000]}"

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    anthropic_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    openai_key = os.getenv("OPENAI_API_KEY", "").strip()
    groq_key = os.getenv("GROQ_API_KEY", "").strip()
    ollama_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip()
    ollama_model = req.model or os.getenv("OLLAMA_MODEL", "qwen2.5:14b").strip()

    chosen = req.provider
    if chosen == "AUTO":
        if gemini_key:
            chosen = "GEMINI"
        elif anthropic_key:
            chosen = "ANTHROPIC"
        elif openai_key:
            chosen = "OPENAI"
        elif groq_key:
            chosen = "GROQ"
        else:
            chosen = "QUANT_LOCAL"

    answer = ""
    used_provider = chosen
    used_model = req.model or "deterministic-quant-v2"

    try:
        if chosen == "GEMINI" and gemini_key:
            model_name = req.model or "gemini-2.5-flash"
            resp = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={gemini_key}",
                json={
                    "system_instruction": {"parts": [{"text": system_prompt}]},
                    "contents": [{"parts": [{"text": user_payload}]}],
                },
                timeout=30,
            )
            resp.raise_for_status()
            answer = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
            used_model = model_name

        elif chosen == "ANTHROPIC" and anthropic_key:
            model_name = req.model or "claude-sonnet-4-20250514"
            resp = requests.post(
                "https://api.anthropic.com/v1/messages",
                headers={
                    "x-api-key": anthropic_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": model_name,
                    "max_tokens": 1400,
                    "system": system_prompt,
                    "messages": [{"role": "user", "content": user_payload}],
                },
                timeout=30,
            )
            resp.raise_for_status()
            answer = resp.json()["content"][0]["text"]
            used_model = model_name

        elif chosen == "OPENAI" and openai_key:
            model_name = req.model or "gpt-4o-mini"
            resp = requests.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {openai_key}", "Content-Type": "application/json"},
                json={
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_payload},
                    ],
                },
                timeout=30,
            )
            resp.raise_for_status()
            answer = resp.json()["choices"][0]["message"]["content"]
            used_model = model_name

        elif chosen == "GROQ" and groq_key:
            model_name = req.model or "llama-3.3-70b-versatile"
            resp = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {groq_key}", "Content-Type": "application/json"},
                json={
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_payload},
                    ],
                },
                timeout=30,
            )
            resp.raise_for_status()
            answer = resp.json()["choices"][0]["message"]["content"]
            used_model = model_name

        elif chosen == "OLLAMA":
            resp = requests.post(
                f"{ollama_url.rstrip('/')}/api/chat",
                json={
                    "model": ollama_model,
                    "stream": False,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_payload},
                    ],
                },
                timeout=45,
            )
            resp.raise_for_status()
            answer = resp.json()["message"]["content"]
            used_model = ollama_model
    except Exception:
        answer = ""

    if not answer:
        used_provider = "QUANT_LOCAL"
        used_model = "deterministic-quant-v2"
        answer = _build_quant_local_brief(ctx, req.prompt)

    return {
        "provider": used_provider,
        "model": used_model,
        "symbol": req.symbol.upper(),
        "tools_used": tools_used,
        "answer_md": answer,
    }
