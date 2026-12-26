"""Modular Data Provider Protocols & Plug-in Adapter Registry."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any
import pandas as pd


class MacroCreditProvider(ABC):
    """Interface for macroeconomic, central bank, yield curve, and credit OAS feeds."""

    provider_name: str = "base_macro"

    @abstractmethod
    def sync_series(self, series_id: str, force: bool = False) -> pd.DataFrame:
        ...

    @abstractmethod
    def get_yield_curve_comparison(self) -> dict[str, Any]:
        ...


class MarketDataProvider(ABC):
    """Interface for live & historical Equities, FX, Futures, and Indices."""

    provider_name: str = "base_market"

    @abstractmethod
    def fetch_ohlcv(self, symbol: str, timeframe: str = "1d", lookback_days: int = 3650) -> pd.DataFrame:
        ...

    @abstractmethod
    def fetch_watchlist_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        ...


class DerivativesProvider(ABC):
    """Interface for Options Chains, Implied Volatility Surface, Greeks, and Net GEX."""

    provider_name: str = "base_derivatives"

    @abstractmethod
    def fetch_option_chain_analytics(self, symbol: str, expiration: str | None = None) -> dict[str, Any]:
        ...


class FundamentalsMaProvider(ABC):
    """Interface for Company Financials (XBRL) and M&A / Corporate Action filings."""

    provider_name: str = "base_fundamentals"

    @abstractmethod
    def fetch_company_fundamentals(self, symbol: str) -> dict[str, Any]:
        ...

    @abstractmethod
    def fetch_ma_filings(self, limit: int = 40) -> list[dict[str, Any]]:
        ...


class NewsResearchProvider(ABC):
    """Interface for Financial News Wires, Central Bank Releases, and SEC Streams."""

    provider_name: str = "base_news"

    @abstractmethod
    def fetch_news(self, symbol: str | None = None, category: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        ...
