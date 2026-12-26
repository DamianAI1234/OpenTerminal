"""Permanent User-Level Configuration & API Key Vault for OpenTerminal Engine."""

from __future__ import annotations

import json
import os
import re
import sys
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from dotenv import dotenv_values, load_dotenv, set_key, unset_key

_VAULT_LOCK = threading.Lock()

ENGINE_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = ENGINE_ROOT.parent.parent
LEGACY_ENV_FILE = WORKSPACE_ROOT / ".env"

# Persistent user-level vaults OUTSIDE the project folder so git updates/rebuilds NEVER wipe keys or layouts!
USER_CONFIG_DIR = Path.home() / ".config" / "open-terminal"
USER_VAULT_FILE = USER_CONFIG_DIR / "keys.env"
USER_PREFS_FILE = USER_CONFIG_DIR / "preferences.json"


def _resolve_default_data_dir() -> Path:
    """Use repo data/ in dev, or writable macOS Application Support when running inside a packaged .app bundle."""
    in_app_bundle = ".app/Contents/" in str(WORKSPACE_ROOT) or getattr(sys, "frozen", False)
    if in_app_bundle:
        if sys.platform == "darwin":
            return Path.home() / "Library" / "Application Support" / "OpenTerminal" / "data"
        return USER_CONFIG_DIR / "data"
    return WORKSPACE_ROOT / "data"


DEFAULT_DATA_DIR = _resolve_default_data_dir()


KEY_REGISTRY: list[dict[str, str]] = [
    # 1. Macro, Weather/Commodities & US Government Feeds
    {"key": "FRED_API_KEY", "label": "FRED / ALFRED (St. Louis Fed)", "group": "MACRO_GOV", "signup": "https://fred.stlouisfed.org/docs/api/api_key.html", "hint": "Official Fed Macro, CPI/PPI/PCE, Yield Curve & 8-Tier Credit OAS"},
    {"key": "NOAA_API_KEY", "label": "NOAA Climate & Weather (NCEI)", "group": "MACRO_GOV", "signup": "https://www.ncdc.noaa.gov/cdo-web/token", "hint": "Weather anomalies, HDD/CDD driving NatGas, Energy & Ag commodities"},
    {"key": "EIA_API_KEY", "label": "EIA Energy Data (US Gov)", "group": "MACRO_GOV", "signup": "https://www.eia.gov/opendata/register.php", "hint": "Weekly Crude inventories, NatGas storage, Refinery & Grid demand"},
    {"key": "BLS_API_KEY", "label": "BLS Labor & Inflation (US Gov)", "group": "MACRO_GOV", "signup": "https://data.bls.gov/registrationEngine/", "hint": "Direct CPI, PPI, Nonfarm Payrolls, JOLTS & Wages v2 quota"},
    {"key": "BEA_API_KEY", "label": "BEA GDP & PCE (US Gov)", "group": "MACRO_GOV", "signup": "https://apps.bea.gov/api/signup/", "hint": "Direct GDP breakdown, Core PCE & Corporate Profits"},
    {"key": "SEC_USER_AGENT", "label": "SEC EDGAR Email (No Signup Needed)", "group": "MACRO_GOV", "signup": "https://www.sec.gov/os/accessing-edgar-data", "hint": "Just enter your email (e.g. you@gmail.com) — no account needed for SEC 10-K/10-Q & Bonds"},
    # 2. Equities, Fundamentals, Options & Multi-Asset Market Data
    {"key": "ALPHA_VANTAGE_API_KEY", "label": "Alpha Vantage", "group": "MARKET_DATA", "signup": "https://www.alphavantage.co/support/#api-key", "hint": "Equities, FX, Commodities, Earnings & News Sentiment"},
    {"key": "FMP_API_KEY", "label": "Financial Modeling Prep (FMP)", "group": "MARKET_DATA", "signup": "https://site.financialmodelingprep.com/developer/docs", "hint": "Company financials, DCF/Comps, Analyst Estimates, Insider & M&A"},
    {"key": "MASSIVE_API_KEY", "label": "Massive (formerly Polygon.io)", "group": "MARKET_DATA", "signup": "https://massive.com/", "hint": "US Stocks, Options contracts/aggregates, Forex, Crypto & News"},
    {"key": "FINNHUB_API_KEY", "label": "Finnhub (Free Live WS + News)", "group": "MARKET_DATA", "signup": "https://finnhub.io/register", "hint": "60 req/min + Free Live US Equity/FX/Crypto WS, News & Ratings"},
    {"key": "ALPACA_API_KEY", "label": "Alpaca Markets API Key", "group": "MARKET_DATA", "signup": "https://app.alpaca.markets/signup", "hint": "Free Paper Account: Live IEX US Equity ticks & intraday bars"},
    {"key": "ALPACA_SECRET_KEY", "label": "Alpaca Markets Secret Key", "group": "MARKET_DATA", "signup": "https://app.alpaca.markets/signup", "hint": "Paired secret key for Alpaca IEX real-time feed"},
    {"key": "TRADIER_API_KEY", "label": "Tradier (Live Options & Greeks)", "group": "MARKET_DATA", "signup": "https://developer.tradier.com/", "hint": "Free developer token for live US equity & ORATS options chains"},
    {"key": "TWELVE_DATA_API_KEY", "label": "Twelve Data (Global FX/Stocks)", "group": "MARKET_DATA", "signup": "https://twelvedata.com/pricing", "hint": "800 free req/day + WebSocket for global equities, FX & crypto"},
    {"key": "TIINGO_API_KEY", "label": "Tiingo (IEX Quotes & News)", "group": "MARKET_DATA", "signup": "https://www.tiingo.com/account/api/token", "hint": "Free IEX real-time quotes, clean EOD history & financial news"},
    {"key": "COINGECKO_API_KEY", "label": "CoinGecko (Crypto Demo API)", "group": "MARKET_DATA", "signup": "https://www.coingecko.com/en/api", "hint": "Free 30 req/min live crypto prices, dominance & market cap"},
    # 3. AI Financial Analyst Copilot
    {"key": "GEMINI_API_KEY", "label": "Google Gemini API Key", "group": "AI_MODELS", "signup": "https://aistudio.google.com/apikey", "hint": "Free tier via Google AI Studio for AI Analyst Copilot"},
    {"key": "ANTHROPIC_API_KEY", "label": "Anthropic Claude API Key", "group": "AI_MODELS", "signup": "https://console.anthropic.com/", "hint": "Claude models for institutional research memos"},
    {"key": "OPENAI_API_KEY", "label": "OpenAI API Key", "group": "AI_MODELS", "signup": "https://platform.openai.com/api-keys", "hint": "GPT-4o / o3 models for AI Analyst Copilot"},
    {"key": "GROQ_API_KEY", "label": "Groq API Key (Free Ultra-Fast)", "group": "AI_MODELS", "signup": "https://console.groq.com/keys", "hint": "Free high-speed Llama/DeepSeek inference for instant briefs"},
    {"key": "OLLAMA_BASE_URL", "label": "Local Ollama URL", "group": "AI_MODELS", "signup": "https://ollama.com/", "hint": "Default: http://127.0.0.1:11434 (100% free local LLM)"},
    {"key": "OLLAMA_MODEL", "label": "Local Ollama Model", "group": "AI_MODELS", "signup": "https://ollama.com/library", "hint": "e.g. qwen2.5:14b, llama3.3, deepseek-r1"},
]

ALLOWED_KEYS: set[str] = {item["key"] for item in KEY_REGISTRY} | {"ALPACA_DATA_FEED", "POLYGON_API_KEY"}
NON_SECRET_KEYS: set[str] = {"SEC_USER_AGENT", "OLLAMA_BASE_URL", "OLLAMA_MODEL", "ALPACA_DATA_FEED"}

# Mandatory Free Full Pack keys enforced by the Startup Onboarding Gate before unlocking OpenTerminal
REQUIRED_STARTUP_KEYS: list[str] = [
    "FRED_API_KEY",
    "FINNHUB_API_KEY",
    "FMP_API_KEY",
    "ALPHA_VANTAGE_API_KEY",
    "MASSIVE_API_KEY",
    "NOAA_API_KEY",
    "SEC_USER_AGENT",
]
REQUIRED_AI_ANY_OF: list[str] = [
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OLLAMA_MODEL",
]


def _get_vault_path() -> Path:
    custom = os.getenv("OPEN_TERMINAL_VAULT_PATH", "").strip()
    if custom:
        return Path(custom).expanduser()
    return USER_VAULT_FILE


def _ensure_vault_migrated() -> Path:
    """Ensure ~/.config/open-terminal/keys.env exists and auto-migrate any legacy repo .env keys once."""
    vault = _get_vault_path()
    vault.parent.mkdir(parents=True, exist_ok=True)
    if not vault.exists():
        vault.write_text(
            "# OpenTerminal Persistent API Key Vault (stored outside repo so updates never reset keys)\n",
            encoding="utf-8",
        )
        try:
            os.chmod(vault, 0o600)
        except OSError:
            pass
        # One-time migration from legacy workspace .env if present
        if LEGACY_ENV_FILE.exists():
            legacy_vals = dotenv_values(LEGACY_ENV_FILE)
            for k, v in legacy_vals.items():
                if k in ALLOWED_KEYS and v and v.strip():
                    set_key(str(vault), k, v.strip())
    return vault


def _load_all_env_layers() -> dict[str, str]:
    vault = _ensure_vault_migrated()
    merged: dict[str, str] = {}
    if LEGACY_ENV_FILE.exists():
        for k, v in dotenv_values(LEGACY_ENV_FILE).items():
            if v is not None:
                merged[k] = v.strip()
    if vault.exists():
        load_dotenv(vault, override=True)
        for k, v in dotenv_values(vault).items():
            if v is not None:
                merged[k] = v.strip()
    return merged


@dataclass
class EngineSettings:
    host: str
    port: int
    data_dir: Path
    db_path: Path
    vault_path: Path
    fred_api_key: str
    noaa_api_key: str
    eia_api_key: str
    bls_api_key: str
    bea_api_key: str
    alpha_vantage_api_key: str
    fmp_api_key: str
    massive_api_key: str
    alpaca_api_key: str
    alpaca_secret_key: str
    alpaca_data_feed: str
    finnhub_api_key: str
    tradier_api_key: str
    twelve_data_api_key: str
    tiingo_api_key: str
    coingecko_api_key: str
    sec_user_agent: str
    gemini_api_key: str
    anthropic_api_key: str
    openai_api_key: str
    groq_api_key: str
    ollama_base_url: str
    ollama_model: str


def get_settings() -> EngineSettings:
    vault = _ensure_vault_migrated()
    if LEGACY_ENV_FILE.exists():
        load_dotenv(LEGACY_ENV_FILE, override=False)
    if vault.exists():
        load_dotenv(vault, override=True)

    raw_data_dir = os.getenv("OPEN_TERMINAL_DATA_DIR", "").strip()
    if raw_data_dir:
        data_dir = Path(raw_data_dir)
        if not data_dir.is_absolute():
            data_dir = (WORKSPACE_ROOT / data_dir).resolve()
    else:
        data_dir = DEFAULT_DATA_DIR

    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = Path(os.getenv("OPEN_TERMINAL_DB_PATH", str(data_dir / "warehouse.duckdb")))
    massive_val = (os.getenv("MASSIVE_API_KEY", "") or os.getenv("POLYGON_API_KEY", "")).strip()

    return EngineSettings(
        host=os.getenv("ENGINE_HOST", "127.0.0.1"),
        port=int(os.getenv("ENGINE_PORT", "8765")),
        data_dir=data_dir,
        db_path=db_path,
        vault_path=vault,
        fred_api_key=os.getenv("FRED_API_KEY", "").strip(),
        noaa_api_key=os.getenv("NOAA_API_KEY", "").strip(),
        eia_api_key=os.getenv("EIA_API_KEY", "").strip(),
        bls_api_key=os.getenv("BLS_API_KEY", "").strip(),
        bea_api_key=os.getenv("BEA_API_KEY", "").strip(),
        alpha_vantage_api_key=os.getenv("ALPHA_VANTAGE_API_KEY", "").strip(),
        fmp_api_key=os.getenv("FMP_API_KEY", "").strip(),
        massive_api_key=massive_val,
        alpaca_api_key=os.getenv("ALPACA_API_KEY", "").strip(),
        alpaca_secret_key=os.getenv("ALPACA_SECRET_KEY", "").strip(),
        alpaca_data_feed=os.getenv("ALPACA_DATA_FEED", "iex").strip() or "iex",
        finnhub_api_key=os.getenv("FINNHUB_API_KEY", "").strip(),
        tradier_api_key=os.getenv("TRADIER_API_KEY", "").strip(),
        twelve_data_api_key=os.getenv("TWELVE_DATA_API_KEY", "").strip(),
        tiingo_api_key=os.getenv("TIINGO_API_KEY", "").strip(),
        coingecko_api_key=os.getenv("COINGECKO_API_KEY", "").strip(),
        sec_user_agent=(
            os.getenv("SEC_USER_AGENT", "").strip()
            or "OpenTerminal/2.4 (research@openterminal.local)"
        ),
        gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
        anthropic_api_key=os.getenv("ANTHROPIC_API_KEY", "").strip(),
        openai_api_key=os.getenv("OPENAI_API_KEY", "").strip(),
        groq_api_key=os.getenv("GROQ_API_KEY", "").strip(),
        ollama_base_url=os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip(),
        ollama_model=os.getenv("OLLAMA_MODEL", "qwen2.5:14b").strip(),
    )


def update_api_keys(updates: dict[str, str]) -> dict[str, Any]:
    """Persist API keys permanently to ~/.config/open-terminal/keys.env (survives all updates)."""
    with _VAULT_LOCK:
        vault = _ensure_vault_migrated()
        for key, val in updates.items():
            if key in ALLOWED_KEYS and val is not None:
                clean = val.strip()
                if not clean:
                    continue
                # Auto-format plain email addresses into SEC-compliant User-Agent string
                if key == "SEC_USER_AGENT" and "@" in clean and "(" not in clean and "/" not in clean:
                    clean = f"OpenTerminal/2.16 ({clean})"
                set_key(str(vault), key, clean)
                os.environ[key] = clean
        try:
            os.chmod(vault, 0o600)
        except OSError:
            pass
    return get_keys_vault_summary()


def delete_api_key(key_name: str) -> dict[str, Any]:
    """Remove a single API key from the persistent vault."""
    with _VAULT_LOCK:
        vault = _ensure_vault_migrated()
        k = key_name.strip().upper()
        if k in ALLOWED_KEYS:
            keys_to_clear = [k, "POLYGON_API_KEY"] if k == "MASSIVE_API_KEY" else [k]
            for target_key in keys_to_clear:
                if vault.exists():
                    unset_key(str(vault), target_key)
                if LEGACY_ENV_FILE.exists():
                    unset_key(str(LEGACY_ENV_FILE), target_key)
                os.environ.pop(target_key, None)
    return get_keys_vault_summary()


def _mask_secret(key: str, raw: str) -> str:
    clean = raw.strip()
    if not clean:
        return ""
    if key in NON_SECRET_KEYS:
        return clean
    if len(clean) <= 6:
        return "••••••"
    return f"••••{clean[-4:]}"


def get_provider_key_status() -> dict[str, bool]:
    vals = _load_all_env_layers()

    def _has(k: str) -> bool:
        return bool((vals.get(k) or os.getenv(k) or "").strip())

    return {
        "cboe_options_live": True,
        "fred_credit_macro_live": True,
        "sec_edgar_live": True,
        "yfinance_markets_live": True,
        "fred_api_key_configured": _has("FRED_API_KEY"),
        "noaa_configured": _has("NOAA_API_KEY"),
        "eia_configured": _has("EIA_API_KEY"),
        "bls_configured": _has("BLS_API_KEY"),
        "bea_configured": _has("BEA_API_KEY"),
        "alpha_vantage_configured": _has("ALPHA_VANTAGE_API_KEY"),
        "fmp_configured": _has("FMP_API_KEY"),
        "massive_configured": _has("MASSIVE_API_KEY") or _has("POLYGON_API_KEY"),
        "finnhub_configured": _has("FINNHUB_API_KEY"),
        "alpaca_configured": _has("ALPACA_API_KEY") and _has("ALPACA_SECRET_KEY"),
        "tradier_configured": _has("TRADIER_API_KEY"),
        "twelve_data_configured": _has("TWELVE_DATA_API_KEY"),
        "tiingo_configured": _has("TIINGO_API_KEY"),
        "coingecko_configured": _has("COINGECKO_API_KEY"),
        "gemini_ai_configured": _has("GEMINI_API_KEY"),
        "anthropic_ai_configured": _has("ANTHROPIC_API_KEY"),
        "openai_ai_configured": _has("OPENAI_API_KEY"),
        "groq_ai_configured": _has("GROQ_API_KEY"),
    }


def get_required_keys_status(
    masks: dict[str, str] | None = None,
    required_keys: list[str] | None = None,
    required_ai_any_of: list[str] | None = None,
) -> dict[str, Any]:
    """Evaluate whether all Mandatory Startup Pack API keys (7 free data/gov + >=1 AI key) are configured."""
    if masks is None:
        vals = _load_all_env_layers()
        masks = {}
        for entry in KEY_REGISTRY:
            k = entry["key"]
            raw = (vals.get(k) or os.getenv(k) or "").strip()
            if k == "MASSIVE_API_KEY" and not raw:
                raw = (vals.get("POLYGON_API_KEY") or os.getenv("POLYGON_API_KEY") or "").strip()
            if raw:
                masks[k] = _mask_secret(k, raw)

    req_list = [k for k in (required_keys if required_keys is not None else REQUIRED_STARTUP_KEYS) if k in ALLOWED_KEYS]
    ai_list = [k for k in (required_ai_any_of if required_ai_any_of is not None else REQUIRED_AI_ANY_OF) if k in ALLOWED_KEYS]

    missing_keys = [k for k in req_list if not masks.get(k)]
    ai_satisfied = True if not ai_list else any(bool(masks.get(k)) for k in ai_list)
    completed_count = (len(req_list) - len(missing_keys)) + (1 if (ai_list and ai_satisfied) else 0)
    total_count = len(req_list) + (1 if ai_list else 0)

    return {
        "complete": len(missing_keys) == 0 and ai_satisfied,
        "required_keys": req_list,
        "missing_keys": missing_keys,
        "ai_any_of": ai_list,
        "ai_satisfied": ai_satisfied,
        "completed_count": completed_count,
        "total_count": total_count,
    }


def get_keys_vault_summary() -> dict[str, Any]:
    """Return full vault metadata, masked previews for saved keys, provider statuses, required onboarding status & catalog."""
    vault = _ensure_vault_migrated()
    vals = _load_all_env_layers()
    masks: dict[str, str] = {}
    for entry in KEY_REGISTRY:
        k = entry["key"]
        raw = (vals.get(k) or os.getenv(k) or "").strip()
        if k == "MASSIVE_API_KEY" and not raw:
            raw = (vals.get("POLYGON_API_KEY") or os.getenv("POLYGON_API_KEY") or "").strip()
        if raw:
            masks[k] = _mask_secret(k, raw)

    return {
        "vault_path": str(vault),
        "providers": get_provider_key_status(),
        "key_masks": masks,
        "registry": KEY_REGISTRY,
        "required_status": get_required_keys_status(masks),
    }


def export_raw_keys_for_local_sync() -> dict[str, str]:
    """
    Read configured API key values on a local workstation so the desktop client can
    encrypt them client-side (AES-256-GCM) for cross-device account backup.
    Never called in shared Cloud Gateway mode.
    """
    vals = _load_all_env_layers()
    out: dict[str, str] = {}
    for entry in KEY_REGISTRY:
        k = entry["key"]
        raw = (vals.get(k) or os.getenv(k) or "").strip()
        if k == "MASSIVE_API_KEY" and not raw:
            raw = (vals.get("POLYGON_API_KEY") or os.getenv("POLYGON_API_KEY") or "").strip()
        if raw:
            out[k] = raw
    return out


def _get_prefs_path(user_id: str | None = None) -> Path:
    uid = (user_id or "").strip()
    if uid and uid not in ("local", "admin"):
        safe_uid = re.sub(r"[^A-Za-z0-9_-]", "_", uid)[:48]
        return get_settings().data_dir / "users" / safe_uid / "preferences.json"
    custom = os.getenv("OPEN_TERMINAL_PREFS_PATH", "").strip()
    if custom:
        return Path(custom).expanduser()
    return USER_PREFS_FILE


_ATOMIC_PREF_MAP_KEYS = {"customTickers", "panelModes"}


def _deep_merge_dict(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in patch.items():
        if (
            k not in _ATOMIC_PREF_MAP_KEYS
            and isinstance(v, dict)
            and isinstance(out.get(k), dict)
        ):
            out[k] = _deep_merge_dict(out[k], v)
        else:
            out[k] = v
    return out


def get_user_preferences(user_id: str | None = None) -> dict[str, Any]:
    """Read permanent user UI/layout preferences (isolated per user_id in Cloud Gateway mode)."""
    prefs_file = _get_prefs_path(user_id)
    prefs_file.parent.mkdir(parents=True, exist_ok=True)
    data: dict[str, Any] = {}
    if prefs_file.exists():
        try:
            loaded = json.loads(prefs_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}
    return {
        "prefs_path": str(prefs_file),
        "preferences": data,
    }


def save_user_preferences(patch: dict[str, Any], user_id: str | None = None) -> dict[str, Any]:
    """Atomically deep-merge and persist UI layouts/settings so future updates never wipe user state."""
    with _VAULT_LOCK:
        prefs_file = _get_prefs_path(user_id)
        prefs_file.parent.mkdir(parents=True, exist_ok=True)
        current = get_user_preferences(user_id)["preferences"]
        merged = _deep_merge_dict(current, patch)
        tmp_file = prefs_file.with_name(f"{prefs_file.name}.{uuid.uuid4().hex}.tmp")
        tmp_file.write_text(json.dumps(merged, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp_file, prefs_file)
        return {
            "prefs_path": str(prefs_file),
            "preferences": merged,
        }
