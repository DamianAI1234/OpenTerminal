"""Institutional TradingView-Style Multi-Asset Market Heatmap Provider (USD + CAD across 5 Asset Classes)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pandas as pd

from app.providers.fast_quotes import SHARED_FAST_QUOTES

# Tuple format: (symbol, display_symbol, name, sector, currency, weight_usd_b, badge_override)
HeatmapEntry = tuple[str, str, str, str, str, float, str]

HEATMAP_CATEGORIES: dict[str, dict[str, Any]] = {
    "EQUITIES": {
        "label": "Equities",
        "subtitle": "US S&P 500 & Canada S&P/TSX Leaders",
        "weight_label": "Market Cap",
        "items": [
            # --- USD EQUITIES (~102 S&P 500 leaders across TradingView sectors) ---
            # Electronic Technology
            ("AAPL", "AAPL", "Apple Inc.", "Electronic Technology", "USD", 3480.0, ""),
            ("NVDA", "NVDA", "NVIDIA Corp.", "Electronic Technology", "USD", 3320.0, ""),
            ("AVGO", "AVGO", "Broadcom Inc.", "Electronic Technology", "USD", 1040.0, ""),
            ("AMD", "AMD", "Advanced Micro Devices", "Electronic Technology", "USD", 245.0, ""),
            ("QCOM", "QCOM", "Qualcomm Inc.", "Electronic Technology", "USD", 190.0, ""),
            ("TXN", "TXN", "Texas Instruments", "Electronic Technology", "USD", 185.0, ""),
            ("CSCO", "CSCO", "Cisco Systems", "Electronic Technology", "USD", 235.0, ""),
            ("AMAT", "AMAT", "Applied Materials", "Electronic Technology", "USD", 155.0, ""),
            ("MU", "MU", "Micron Technology", "Electronic Technology", "USD", 130.0, ""),
            ("ANET", "ANET", "Arista Networks", "Electronic Technology", "USD", 135.0, ""),
            ("LRCX", "LRCX", "Lam Research", "Electronic Technology", "USD", 105.0, ""),
            ("KLAC", "KLAC", "KLA Corp.", "Electronic Technology", "USD", 100.0, ""),
            ("ADI", "ADI", "Analog Devices", "Electronic Technology", "USD", 112.0, ""),
            ("INTC", "INTC", "Intel Corp.", "Electronic Technology", "USD", 105.0, ""),
            ("DELL", "DELL", "Dell Technologies", "Electronic Technology", "USD", 85.0, ""),
            ("GE", "GE", "GE Aerospace", "Electronic Technology", "USD", 205.0, ""),
            ("RTX", "RTX", "RTX Corp.", "Electronic Technology", "USD", 168.0, ""),
            ("LMT", "LMT", "Lockheed Martin", "Electronic Technology", "USD", 122.0, ""),
            ("BA", "BA", "Boeing Co.", "Electronic Technology", "USD", 118.0, ""),
            # Technology Services
            ("MSFT", "MSFT", "Microsoft Corp.", "Technology Services", "USD", 3190.0, ""),
            ("GOOGL", "GOOGL", "Alphabet Inc.", "Technology Services", "USD", 2240.0, ""),
            ("META", "META", "Meta Platforms", "Technology Services", "USD", 1580.0, ""),
            ("ORCL", "ORCL", "Oracle Corp.", "Technology Services", "USD", 485.0, ""),
            ("NFLX", "NFLX", "Netflix Inc.", "Technology Services", "USD", 380.0, ""),
            ("CRM", "CRM", "Salesforce Inc.", "Technology Services", "USD", 315.0, ""),
            ("ACN", "ACN", "Accenture plc", "Technology Services", "USD", 225.0, ""),
            ("IBM", "IBM", "IBM Corp.", "Technology Services", "USD", 210.0, ""),
            ("NOW", "NOW", "ServiceNow Inc.", "Technology Services", "USD", 215.0, ""),
            ("ADBE", "ADBE", "Adobe Inc.", "Technology Services", "USD", 210.0, ""),
            ("INTU", "INTU", "Intuit Inc.", "Technology Services", "USD", 180.0, ""),
            ("PLTR", "PLTR", "Palantir Technologies", "Technology Services", "USD", 175.0, ""),
            ("PANW", "PANW", "Palo Alto Networks", "Technology Services", "USD", 128.0, ""),
            ("CRWD", "CRWD", "CrowdStrike Holdings", "Technology Services", "USD", 92.0, ""),
            ("ADP", "ADP", "Automatic Data Proc.", "Technology Services", "USD", 120.0, ""),
            ("SNPS", "SNPS", "Synopsys Inc.", "Technology Services", "USD", 82.0, ""),
            ("CDNS", "CDNS", "Cadence Design", "Technology Services", "USD", 80.0, ""),
            # Finance
            ("BRK-B", "BRK.B", "Berkshire Hathaway", "Finance", "USD", 990.0, ""),
            ("JPM", "JPM", "JPMorgan Chase", "Finance", "USD", 685.0, ""),
            ("V", "V", "Visa Inc.", "Finance", "USD", 610.0, ""),
            ("MA", "MA", "Mastercard Inc.", "Finance", "USD", 485.0, ""),
            ("BAC", "BAC", "Bank of America", "Finance", "USD", 355.0, ""),
            ("WFC", "WFC", "Wells Fargo & Co.", "Finance", "USD", 245.0, ""),
            ("GS", "GS", "Goldman Sachs", "Finance", "USD", 185.0, ""),
            ("MS", "MS", "Morgan Stanley", "Finance", "USD", 205.0, ""),
            ("AXP", "AXP", "American Express", "Finance", "USD", 210.0, ""),
            ("BLK", "BLK", "BlackRock Inc.", "Finance", "USD", 155.0, ""),
            ("SPGI", "SPGI", "S&P Global Inc.", "Finance", "USD", 160.0, ""),
            ("C", "C", "Citigroup Inc.", "Finance", "USD", 135.0, ""),
            ("SCHW", "SCHW", "Charles Schwab", "Finance", "USD", 140.0, ""),
            ("PGR", "PGR", "Progressive Corp.", "Finance", "USD", 148.0, ""),
            ("CB", "CB", "Chubb Ltd.", "Finance", "USD", 115.0, ""),
            ("MRSH", "MRSH", "Marsh & McLennan", "Finance", "USD", 112.0, ""),
            ("PYPL", "PYPL", "PayPal Holdings", "Finance", "USD", 86.0, ""),
            ("COIN", "COIN", "Coinbase Global", "Finance", "USD", 72.0, ""),
            # Health Technology & Services
            ("LLY", "LLY", "Eli Lilly & Co.", "Health Technology", "USD", 785.0, ""),
            ("UNH", "UNH", "UnitedHealth Group", "Health Technology", "USD", 515.0, ""),
            ("JNJ", "JNJ", "Johnson & Johnson", "Health Technology", "USD", 375.0, ""),
            ("ABBV", "ABBV", "AbbVie Inc.", "Health Technology", "USD", 320.0, ""),
            ("MRK", "MRK", "Merck & Co.", "Health Technology", "USD", 260.0, ""),
            ("TMO", "TMO", "Thermo Fisher Sci.", "Health Technology", "USD", 205.0, ""),
            ("ABT", "ABT", "Abbott Laboratories", "Health Technology", "USD", 200.0, ""),
            ("ISRG", "ISRG", "Intuitive Surgical", "Health Technology", "USD", 190.0, ""),
            ("AMGN", "AMGN", "Amgen Inc.", "Health Technology", "USD", 155.0, ""),
            ("PFE", "PFE", "Pfizer Inc.", "Health Technology", "USD", 150.0, ""),
            ("DHR", "DHR", "Danaher Corp.", "Health Technology", "USD", 172.0, ""),
            ("SYK", "SYK", "Stryker Corp.", "Health Technology", "USD", 142.0, ""),
            ("VRTX", "VRTX", "Vertex Pharma", "Health Technology", "USD", 115.0, ""),
            ("GILD", "GILD", "Gilead Sciences", "Health Technology", "USD", 112.0, ""),
            ("MDT", "MDT", "Medtronic plc", "Health Technology", "USD", 108.0, ""),
            ("BMY", "BMY", "Bristol-Myers Squibb", "Health Technology", "USD", 115.0, ""),
            # Retail Trade
            ("AMZN", "AMZN", "Amazon.com Inc.", "Retail Trade", "USD", 2320.0, ""),
            ("WMT", "WMT", "Walmart Inc.", "Retail Trade", "USD", 745.0, ""),
            ("COST", "COST", "Costco Wholesale", "Retail Trade", "USD", 425.0, ""),
            ("HD", "HD", "Home Depot Inc.", "Retail Trade", "USD", 405.0, ""),
            ("LOW", "LOW", "Lowe's Companies", "Retail Trade", "USD", 150.0, ""),
            ("TJX", "TJX", "TJX Companies", "Retail Trade", "USD", 138.0, ""),
            ("TGT", "TGT", "Target Corp.", "Retail Trade", "USD", 65.0, ""),
            ("ROST", "ROST", "Ross Stores", "Retail Trade", "USD", 52.0, ""),
            # Consumer Durables & Services
            ("TSLA", "TSLA", "Tesla Inc.", "Consumer Durables", "USD", 1180.0, ""),
            ("MCD", "MCD", "McDonald's Corp.", "Consumer Services", "USD", 212.0, ""),
            ("DIS", "DIS", "Walt Disney Co.", "Consumer Services", "USD", 202.0, ""),
            ("BKNG", "BKNG", "Booking Holdings", "Consumer Services", "USD", 168.0, ""),
            ("SBUX", "SBUX", "Starbucks Corp.", "Consumer Services", "USD", 108.0, ""),
            ("CMG", "CMG", "Chipotle Mexican", "Consumer Services", "USD", 82.0, ""),
            ("NKE", "NKE", "Nike Inc.", "Consumer Durables", "USD", 115.0, ""),
            ("GM", "GM", "General Motors", "Consumer Durables", "USD", 58.0, ""),
            ("F", "F", "Ford Motor Co.", "Consumer Durables", "USD", 44.0, ""),
            # Consumer Non-Durables
            ("PG", "PG", "Procter & Gamble", "Consumer Non-Durables", "USD", 398.0, ""),
            ("KO", "KO", "Coca-Cola Co.", "Consumer Non-Durables", "USD", 275.0, ""),
            ("PEP", "PEP", "PepsiCo Inc.", "Consumer Non-Durables", "USD", 218.0, ""),
            ("PM", "PM", "Philip Morris Intl.", "Consumer Non-Durables", "USD", 198.0, ""),
            ("MO", "MO", "Altria Group", "Consumer Non-Durables", "USD", 92.0, ""),
            ("MDLZ", "MDLZ", "Mondelez Intl.", "Consumer Non-Durables", "USD", 86.0, ""),
            ("CL", "CL", "Colgate-Palmolive", "Consumer Non-Durables", "USD", 76.0, ""),
            # Energy Minerals
            ("XOM", "XOM", "Exxon Mobil Corp.", "Energy Minerals", "USD", 515.0, ""),
            ("CVX", "CVX", "Chevron Corp.", "Energy Minerals", "USD", 285.0, ""),
            ("COP", "COP", "ConocoPhillips", "Energy Minerals", "USD", 132.0, ""),
            ("EOG", "EOG", "EOG Resources", "Energy Minerals", "USD", 74.0, ""),
            ("SLB", "SLB", "SLB (Schlumberger)", "Energy Minerals", "USD", 62.0, ""),
            ("OXY", "OXY", "Occidental Petroleum", "Energy Minerals", "USD", 48.0, ""),
            # Producer Manufacturing & Transportation
            ("CAT", "CAT", "Caterpillar Inc.", "Producer Manufacturing", "USD", 188.0, ""),
            ("HON", "HON", "Honeywell Intl.", "Producer Manufacturing", "USD", 148.0, ""),
            ("ETN", "ETN", "Eaton Corp. plc", "Producer Manufacturing", "USD", 140.0, ""),
            ("DE", "DE", "Deere & Co.", "Producer Manufacturing", "USD", 122.0, ""),
            ("MMM", "MMM", "3M Company", "Producer Manufacturing", "USD", 74.0, ""),
            ("UNP", "UNP", "Union Pacific", "Transportation", "USD", 148.0, ""),
            ("UBER", "UBER", "Uber Technologies", "Transportation", "USD", 152.0, ""),
            ("UPS", "UPS", "United Parcel Service", "Transportation", "USD", 112.0, ""),
            ("FDX", "FDX", "FedEx Corp.", "Transportation", "USD", 70.0, ""),
            ("DAL", "DAL", "Delta Air Lines", "Transportation", "USD", 40.0, ""),
            # Communications, Utilities, Materials & Real Estate
            ("TMUS", "TMUS", "T-Mobile US", "Communications", "USD", 265.0, ""),
            ("VZ", "VZ", "Verizon Comm.", "Communications", "USD", 178.0, ""),
            ("T", "T", "AT&T Inc.", "Communications", "USD", 164.0, ""),
            ("CMCSA", "CMCSA", "Comcast Corp.", "Communications", "USD", 158.0, ""),
            ("NEE", "NEE", "NextEra Energy", "Utilities", "USD", 156.0, ""),
            ("SO", "SO", "Southern Co.", "Utilities", "USD", 96.0, ""),
            ("DUK", "DUK", "Duke Energy", "Utilities", "USD", 90.0, ""),
            ("CEG", "CEG", "Constellation Energy", "Utilities", "USD", 80.0, ""),
            ("LIN", "LIN", "Linde plc", "Materials & Mining", "USD", 218.0, ""),
            ("SHW", "SHW", "Sherwin-Williams", "Materials & Mining", "USD", 95.0, ""),
            ("FCX", "FCX", "Freeport-McMoRan", "Materials & Mining", "USD", 64.0, ""),
            ("NEM", "NEM", "Newmont Corp.", "Materials & Mining", "USD", 52.0, ""),
            ("PLD", "PLD", "Prologis Inc.", "Real Estate", "USD", 108.0, ""),
            ("AMT", "AMT", "American Tower", "Real Estate", "USD", 96.0, ""),
            ("EQIX", "EQIX", "Equinix Inc.", "Real Estate", "USD", 90.0, ""),
            # --- CAD EQUITIES (~50 S&P/TSX 60 leaders, USD-normalized market cap weights) ---
            # Finance (CAD)
            ("RY.TO", "RY", "Royal Bank of Canada", "Finance", "CAD", 178.0, ""),
            ("TD.TO", "TD", "Toronto-Dominion Bank", "Finance", "CAD", 108.0, ""),
            ("BN.TO", "BN", "Brookfield Corp.", "Finance", "CAD", 95.0, ""),
            ("BMO.TO", "BMO", "Bank of Montreal", "Finance", "CAD", 76.0, ""),
            ("BNS.TO", "BNS", "Bank of Nova Scotia", "Finance", "CAD", 68.0, ""),
            ("CM.TO", "CM", "CIBC", "Finance", "CAD", 64.0, ""),
            ("MFC.TO", "MFC", "Manulife Financial", "Finance", "CAD", 58.0, ""),
            ("SLF.TO", "SLF", "Sun Life Financial", "Finance", "CAD", 38.0, ""),
            ("NA.TO", "NA", "National Bank of Canada", "Finance", "CAD", 34.0, ""),
            ("IFC.TO", "IFC", "Intact Financial", "Finance", "CAD", 36.0, ""),
            ("FFH.TO", "FFH", "Fairfax Financial", "Finance", "CAD", 35.0, ""),
            ("POW.TO", "POW", "Power Corp. of Canada", "Finance", "CAD", 22.0, ""),
            ("GWO.TO", "GWO", "Great-West Lifeco", "Finance", "CAD", 33.0, ""),
            # Technology Services (CAD)
            ("SHOP.TO", "SHOP", "Shopify Inc.", "Technology Services", "CAD", 142.0, ""),
            ("CSU.TO", "CSU", "Constellation Software", "Technology Services", "CAD", 70.0, ""),
            ("TRI.TO", "TRI", "Thomson Reuters", "Technology Services", "CAD", 74.0, ""),
            ("GIB-A.TO", "GIB.A", "CGI Inc.", "Technology Services", "CAD", 25.0, ""),
            ("OTEX.TO", "OTEX", "Open Text Corp.", "Technology Services", "CAD", 9.0, ""),
            ("DSG.TO", "DSG", "Descartes Systems", "Technology Services", "CAD", 10.0, ""),
            ("KXS.TO", "KXS", "Kinaxis Inc.", "Technology Services", "CAD", 4.0, ""),
            # Energy Minerals (CAD)
            ("ENB.TO", "ENB", "Enbridge Inc.", "Energy Minerals", "CAD", 96.0, ""),
            ("CNQ.TO", "CNQ", "Canadian Natural Res.", "Energy Minerals", "CAD", 74.0, ""),
            ("SU.TO", "SU", "Suncor Energy", "Energy Minerals", "CAD", 52.0, ""),
            ("TRP.TO", "TRP", "TC Energy Corp.", "Energy Minerals", "CAD", 50.0, ""),
            ("IMO.TO", "IMO", "Imperial Oil Ltd.", "Energy Minerals", "CAD", 39.0, ""),
            ("CVE.TO", "CVE", "Cenovus Energy", "Energy Minerals", "CAD", 31.0, ""),
            ("PPL.TO", "PPL", "Pembina Pipeline", "Energy Minerals", "CAD", 24.0, ""),
            ("TOU.TO", "TOU", "Tourmaline Oil", "Energy Minerals", "CAD", 18.0, ""),
            ("ARX.TO", "ARX", "ARC Resources", "Energy Minerals", "CAD", 12.0, ""),
            # Materials & Mining (CAD)
            ("AEM.TO", "AEM", "Agnico Eagle Mines", "Materials & Mining", "CAD", 46.0, ""),
            ("WPM.TO", "WPM", "Wheaton Precious Metals", "Materials & Mining", "CAD", 32.0, ""),
            ("ABX.TO", "ABX", "Barrick Gold Corp.", "Materials & Mining", "CAD", 31.0, ""),
            ("FNV.TO", "FNV", "Franco-Nevada Corp.", "Materials & Mining", "CAD", 26.0, ""),
            ("NTR.TO", "NTR", "Nutrien Ltd.", "Materials & Mining", "CAD", 25.0, ""),
            ("CCO.TO", "CCO", "Cameco Corp.", "Materials & Mining", "CAD", 24.0, ""),
            ("TECK-B.TO", "TECK.B", "Teck Resources", "Materials & Mining", "CAD", 22.0, ""),
            ("K.TO", "K", "Kinross Gold", "Materials & Mining", "CAD", 14.0, ""),
            ("FM.TO", "FM", "First Quantum Minerals", "Materials & Mining", "CAD", 11.0, ""),
            ("LUN.TO", "LUN", "Lundin Mining", "Materials & Mining", "CAD", 9.0, ""),
            # Transportation & Industrials (CAD)
            ("CP.TO", "CP", "CP Kansas City", "Transportation", "CAD", 74.0, ""),
            ("CNR.TO", "CNR", "Canadian Nat. Railway", "Transportation", "CAD", 68.0, ""),
            ("WCN.TO", "WCN", "Waste Connections", "Producer Manufacturing", "CAD", 48.0, ""),
            ("WSP.TO", "WSP", "WSP Global Inc.", "Producer Manufacturing", "CAD", 24.0, ""),
            ("TIH.TO", "TIH", "Toromont Industries", "Producer Manufacturing", "CAD", 8.0, ""),
            ("AC.TO", "AC", "Air Canada", "Transportation", "CAD", 6.5, ""),
            # Retail, Staples & Services (CAD)
            ("ATD.TO", "ATD", "Alimentation Couche-Tard", "Retail Trade", "CAD", 54.0, ""),
            ("L.TO", "L", "Loblaw Companies", "Retail Trade", "CAD", 42.0, ""),
            ("DOL.TO", "DOL", "Dollarama Inc.", "Retail Trade", "CAD", 31.0, ""),
            ("QSR.TO", "QSR", "Restaurant Brands Intl.", "Consumer Services", "CAD", 30.0, ""),
            ("MRU.TO", "MRU", "Metro Inc.", "Retail Trade", "CAD", 15.0, ""),
            ("WN.TO", "WN", "George Weston Ltd.", "Consumer Non-Durables", "CAD", 22.0, ""),
            # Communications, Utilities & Real Estate (CAD)
            ("BCE.TO", "BCE", "BCE Inc.", "Communications", "CAD", 25.0, ""),
            ("T.TO", "T.TO", "TELUS Corp.", "Communications", "CAD", 24.0, ""),
            ("RCI-B.TO", "RCI.B", "Rogers Communications", "Communications", "CAD", 20.0, ""),
            ("FTS.TO", "FTS", "Fortis Inc.", "Utilities", "CAD", 22.0, ""),
            ("H.TO", "H", "Hydro One Ltd.", "Utilities", "CAD", 20.0, ""),
            ("EMA.TO", "EMA", "Emera Inc.", "Utilities", "CAD", 12.0, ""),
            ("BIP-UN.TO", "BIP.UN", "Brookfield Infra. Part.", "Utilities", "CAD", 16.0, ""),
            ("CAR-UN.TO", "CAR.UN", "Canadian Apt. Prop. REIT", "Real Estate", "CAD", 6.0, ""),
            ("REI-UN.TO", "REI.UN", "RioCan REIT", "Real Estate", "CAD", 4.5, ""),
        ],
    },
    "ETFS": {
        "label": "ETFs",
        "subtitle": "US & Canadian Broad, Sector, Factor & International ETFs",
        "weight_label": "AUM ($B)",
        "items": [
            # --- USD ETFs ---
            # Broad Market
            ("SPY", "SPY", "SPDR S&P 500 ETF", "Broad Market", "USD", 620.0, "SPY"),
            ("VOO", "VOO", "Vanguard S&P 500 ETF", "Broad Market", "USD", 580.0, "VOO"),
            ("IVV", "IVV", "iShares Core S&P 500", "Broad Market", "USD", 560.0, "IVV"),
            ("VTI", "VTI", "Vanguard Total Stock Mkt", "Broad Market", "USD", 460.0, "VTI"),
            ("QQQ", "QQQ", "Invesco QQQ Trust", "Broad Market", "USD", 310.0, "QQQ"),
            ("IWM", "IWM", "iShares Russell 2000", "Broad Market", "USD", 75.0, "IWM"),
            ("RSP", "RSP", "Invesco S&P 500 Equal Wt", "Broad Market", "USD", 72.0, "RSP"),
            ("DIA", "DIA", "SPDR Dow Jones Indus.", "Broad Market", "USD", 38.0, "DIA"),
            ("MDY", "MDY", "SPDR S&P MidCap 400", "Broad Market", "USD", 24.0, "MDY"),
            # Sector & Thematic
            ("XLK", "XLK", "Technology Select SPDR", "Sector & Tech", "USD", 74.0, "TECH"),
            ("XLF", "XLF", "Financial Select SPDR", "Sector & Tech", "USD", 52.0, "FIN"),
            ("XLV", "XLV", "Health Care Select SPDR", "Sector & Tech", "USD", 41.0, "HLTH"),
            ("XLE", "XLE", "Energy Select SPDR", "Sector & Tech", "USD", 38.0, "ENGY"),
            ("SMH", "SMH", "VanEck Semiconductor", "Sector & Tech", "USD", 26.0, "SEMI"),
            ("XLI", "XLI", "Industrial Select SPDR", "Sector & Tech", "USD", 22.0, "IND"),
            ("XLY", "XLY", "Consumer Discret. SPDR", "Sector & Tech", "USD", 22.0, "CONS"),
            ("XLC", "XLC", "Comm. Services SPDR", "Sector & Tech", "USD", 21.0, "COMM"),
            ("XLP", "XLP", "Consumer Staples SPDR", "Sector & Tech", "USD", 17.0, "STPL"),
            ("XLU", "XLU", "Utilities Select SPDR", "Sector & Tech", "USD", 18.0, "UTIL"),
            ("SOXX", "SOXX", "iShares Semiconductor", "Sector & Tech", "USD", 15.0, "SOX"),
            ("IGV", "IGV", "iShares Tech-Software", "Sector & Tech", "USD", 10.0, "SOFT"),
            ("XLRE", "XLRE", "Real Estate Select SPDR", "Sector & Tech", "USD", 8.0, "REIT"),
            ("XLB", "XLB", "Materials Select SPDR", "Sector & Tech", "USD", 6.5, "MAT"),
            ("IBB", "IBB", "iShares Biotechnology", "Sector & Tech", "USD", 7.5, "BIO"),
            ("XBI", "XBI", "SPDR S&P Biotech", "Sector & Tech", "USD", 7.0, "XBI"),
            ("ARKK", "ARKK", "ARK Innovation ETF", "Sector & Tech", "USD", 6.5, "ARK"),
            ("KRE", "KRE", "SPDR Regional Banking", "Sector & Tech", "USD", 5.5, "BANK"),
            # Dividend & Factor
            ("VIG", "VIG", "Vanguard Div. Apprec.", "Dividend & Factor", "USD", 90.0, "VIG"),
            ("SCHD", "SCHD", "Schwab US Div. Equity", "Dividend & Factor", "USD", 66.0, "SCHD"),
            ("VYM", "VYM", "Vanguard High Div Yield", "Dividend & Factor", "USD", 60.0, "VYM"),
            ("QUAL", "QUAL", "iShares MSCI USA Quality", "Dividend & Factor", "USD", 50.0, "QUAL"),
            ("USMV", "USMV", "iShares MSCI Min Vol", "Dividend & Factor", "USD", 25.0, "VOL"),
            ("MTUM", "MTUM", "iShares MSCI Momentum", "Dividend & Factor", "USD", 14.0, "MTUM"),
            # International & EM
            ("VEA", "VEA", "Vanguard FTSE Dev. Mkts", "International & EM", "USD", 142.0, "DEV"),
            ("VWO", "VWO", "Vanguard FTSE EM", "International & EM", "USD", 85.0, "EM"),
            ("EFA", "EFA", "iShares MSCI EAFE", "International & EM", "USD", 58.0, "EAFE"),
            ("EEM", "EEM", "iShares MSCI EM", "International & EM", "USD", 18.0, "EEM"),
            ("EWJ", "EWJ", "iShares MSCI Japan", "International & EM", "USD", 15.0, "JPN"),
            ("FXI", "FXI", "iShares China Large-Cap", "International & EM", "USD", 8.0, "CHN"),
            ("EWC", "EWC", "iShares MSCI Canada", "International & EM", "USD", 3.5, "CAN"),
            # --- CAD ETFs (TSX-listed CAD ETFs) ---
            # Broad Market (CAD)
            ("VFV.TO", "VFV", "Vanguard S&P 500 (CAD)", "Broad Market", "CAD", 14.5, "VFV"),
            ("XIU.TO", "XIU", "iShares S&P/TSX 60", "Broad Market", "CAD", 11.5, "TSX60"),
            ("XIC.TO", "XIC", "iShares Core S&P/TSX", "Broad Market", "CAD", 11.0, "TSX"),
            ("ZSP.TO", "ZSP", "BMO S&P 500 Index (CAD)", "Broad Market", "CAD", 12.0, "ZSP"),
            ("XUS.TO", "XUS", "iShares Core S&P 500 CAD", "Broad Market", "CAD", 7.5, "XUS"),
            ("VCN.TO", "VCN", "Vanguard FTSE Canada", "Broad Market", "CAD", 6.2, "VCN"),
            ("XEQT.TO", "XEQT", "iShares Core Equity All", "Broad Market", "CAD", 5.8, "XEQT"),
            ("VEQT.TO", "VEQT", "Vanguard All-Equity ETF", "Broad Market", "CAD", 5.2, "VEQT"),
            ("XGRO.TO", "XGRO", "iShares Core Growth ETF", "Broad Market", "CAD", 3.0, "XGRO"),
            ("VGRO.TO", "VGRO", "Vanguard Growth ETF", "Broad Market", "CAD", 4.6, "VGRO"),
            ("ZQQ.TO", "ZQQ", "BMO Nasdaq 100 CAD-Hdg", "Broad Market", "CAD", 2.2, "ZQQ"),
            ("HXQ.TO", "HXQ", "Global X Nasdaq-100 CAD", "Broad Market", "CAD", 1.1, "HXQ"),
            # Sector & Tech (CAD)
            ("ZEB.TO", "ZEB", "BMO Equal Wt Banks", "Sector & Tech", "CAD", 3.4, "BANK"),
            ("XEG.TO", "XEG", "iShares S&P/TSX Energy", "Sector & Tech", "CAD", 1.8, "ENGY"),
            ("XGD.TO", "XGD", "iShares S&P/TSX Gold", "Sector & Tech", "CAD", 1.4, "GOLD"),
            ("XFN.TO", "XFN", "iShares TSX Financials", "Sector & Tech", "CAD", 1.3, "FIN"),
            ("XRE.TO", "XRE", "iShares TSX Capped REIT", "Sector & Tech", "CAD", 1.0, "REIT"),
            ("XIT.TO", "XIT", "iShares TSX Info Tech", "Sector & Tech", "CAD", 0.7, "TECH"),
            ("XUT.TO", "XUT", "iShares TSX Utilities", "Sector & Tech", "CAD", 0.5, "UTIL"),
            # Dividend & Factor (CAD)
            ("VDY.TO", "VDY", "Vanguard FTSE Cdn Div", "Dividend & Factor", "CAD", 2.8, "VDY"),
            ("XEI.TO", "XEI", "iShares TSX High Div", "Dividend & Factor", "CAD", 1.5, "XEI"),
            ("XDIV.TO", "XDIV", "iShares Core MSCI Cdn Div", "Dividend & Factor", "CAD", 1.6, "XDIV"),
            ("ZDV.TO", "ZDV", "BMO Canadian Dividend", "Dividend & Factor", "CAD", 1.1, "ZDV"),
            ("CDZ.TO", "CDZ", "iShares Div Aristocrats", "Dividend & Factor", "CAD", 0.9, "CDZ"),
            # International & EM (CAD)
            ("XEF.TO", "XEF", "iShares Core EAFE (CAD)", "International & EM", "CAD", 6.5, "EAFE"),
            ("VIU.TO", "VIU", "Vanguard Dev ex-NA (CAD)", "International & EM", "CAD", 3.2, "VIU"),
            ("XEC.TO", "XEC", "iShares Core EM (CAD)", "International & EM", "CAD", 1.5, "XEC"),
            ("VEE.TO", "VEE", "Vanguard FTSE EM (CAD)", "International & EM", "CAD", 1.3, "VEE"),
            # Income & Cash (CAD)
            ("CASH.TO", "CASH", "Global X High Int Savings", "Income & Cash", "CAD", 3.8, "HISA"),
            ("PSA.TO", "PSA", "Purpose High Int Savings", "Income & Cash", "CAD", 3.4, "PSA"),
            ("CBIL.TO", "CBIL", "Global X 0-3M Cda T-Bill", "Income & Cash", "CAD", 1.8, "TBIL"),
        ],
    },
    "CREDIT_BONDS": {
        "label": "Credit & Bonds",
        "subtitle": "US & Canadian Treasuries, Sovereign, IG Credit, High Yield & Preferreds",
        "weight_label": "AUM ($B)",
        "items": [
            # --- USD Fixed Income & Credit ---
            # Aggregate & Core
            ("AGG", "AGG", "iShares Core US Agg Bond", "Aggregate & Core", "USD", 122.0, "AGG"),
            ("BND", "BND", "Vanguard Total Bond Mkt", "Aggregate & Core", "USD", 120.0, "BND"),
            ("BNDX", "BNDX", "Vanguard Total Intl Bond", "Aggregate & Core", "USD", 62.0, "INTL"),
            ("MUB", "MUB", "iShares National Muni", "Aggregate & Core", "USD", 39.0, "MUNI"),
            ("VTEB", "VTEB", "Vanguard Tax-Exempt Bond", "Aggregate & Core", "USD", 36.0, "VTEB"),
            ("SCHZ", "SCHZ", "Schwab US Aggregate Bond", "Aggregate & Core", "USD", 8.5, "SCHZ"),
            # Sovereign & Treasuries
            ("TLT", "TLT", "iShares 20+ Yr Treasury", "Sovereign & Treasuries", "USD", 58.0, "20Y+"),
            ("SGOV", "SGOV", "iShares 0-3M Treasury", "Sovereign & Treasuries", "USD", 34.0, "0-3M"),
            ("BIL", "BIL", "SPDR 1-3M T-Bill ETF", "Sovereign & Treasuries", "USD", 37.0, "TBIL"),
            ("IEF", "IEF", "iShares 7-10 Yr Treasury", "Sovereign & Treasuries", "USD", 33.0, "7-10Y"),
            ("GOVT", "GOVT", "iShares US Treasury Bond", "Sovereign & Treasuries", "USD", 29.0, "UST"),
            ("SHY", "SHY", "iShares 1-3 Yr Treasury", "Sovereign & Treasuries", "USD", 24.0, "1-3Y"),
            ("IEI", "IEI", "iShares 3-7 Yr Treasury", "Sovereign & Treasuries", "USD", 15.0, "3-7Y"),
            ("TLH", "TLH", "iShares 10-20 Yr Treasury", "Sovereign & Treasuries", "USD", 8.5, "10-20"),
            ("EDV", "EDV", "Vanguard Extended Dur.", "Sovereign & Treasuries", "USD", 4.5, "STRP"),
            # Investment Grade Credit
            ("VCIT", "VCIT", "Vanguard Interm. Corp.", "Investment Grade Credit", "USD", 48.0, "IG-M"),
            ("VCSH", "VCSH", "Vanguard Short-Term Corp.", "Investment Grade Credit", "USD", 36.0, "IG-S"),
            ("LQD", "LQD", "iShares Inv Grade Corp.", "Investment Grade Credit", "USD", 32.0, "LQD"),
            ("IGIB", "IGIB", "iShares 5-10Y IG Corp.", "Investment Grade Credit", "USD", 14.0, "IG5-10"),
            ("USIG", "USIG", "iShares Broad USD IG", "Investment Grade Credit", "USD", 12.0, "USIG"),
            ("VCLT", "VCLT", "Vanguard Long-Term Corp.", "Investment Grade Credit", "USD", 6.5, "IG-L"),
            # High Yield & Loans
            ("HYG", "HYG", "iShares High Yield Corp.", "High Yield & Loans", "USD", 16.5, "HYG"),
            ("USHY", "USHY", "iShares Broad USD HY", "High Yield & Loans", "USD", 18.0, "USHY"),
            ("JAAA", "JAAA", "Janus Henderson AAA CLO", "High Yield & Loans", "USD", 16.0, "CLO"),
            ("JNK", "JNK", "SPDR Bloomberg High Yield", "High Yield & Loans", "USD", 8.5, "JNK"),
            ("BKLN", "BKLN", "Invesco Senior Loan ETF", "High Yield & Loans", "USD", 7.2, "LOAN"),
            ("SRLN", "SRLN", "SPDR Blackstone Sr. Loan", "High Yield & Loans", "USD", 6.8, "SRLN"),
            ("EMB", "EMB", "iShares JPM USD EM Bond", "High Yield & Loans", "USD", 15.0, "EMBD"),
            # Inflation & Preferreds
            ("VTIP", "VTIP", "Vanguard Short-Term TIPS", "Inflation & Preferreds", "USD", 29.0, "VTIP"),
            ("TIP", "TIP", "iShares TIPS Bond ETF", "Inflation & Preferreds", "USD", 18.0, "TIPS"),
            ("SCHP", "SCHP", "Schwab US TIPS ETF", "Inflation & Preferreds", "USD", 12.0, "SCHP"),
            ("PFF", "PFF", "iShares Preferred & Inc.", "Inflation & Preferreds", "USD", 15.0, "PREF"),
            # --- CAD Fixed Income & Credit (TSX-listed CAD ETFs) ---
            # Aggregate & Core (CAD)
            ("ZAG.TO", "ZAG", "BMO Aggregate Bond (CAD)", "Aggregate & Core", "CAD", 7.8, "ZAG"),
            ("XBB.TO", "XBB", "iShares Core Cdn Universe", "Aggregate & Core", "CAD", 6.4, "XBB"),
            ("VAB.TO", "VAB", "Vanguard Cdn Agg Bond", "Aggregate & Core", "CAD", 4.6, "VAB"),
            ("XSB.TO", "XSB", "iShares Core Short Bond", "Aggregate & Core", "CAD", 2.9, "XSB"),
            ("VSB.TO", "VSB", "Vanguard Cdn Short Bond", "Aggregate & Core", "CAD", 1.6, "VSB"),
            # Sovereign & Treasuries (CAD)
            ("ZFL.TO", "ZFL", "BMO Long Federal Bond", "Sovereign & Treasuries", "CAD", 2.8, "GOC-L"),
            ("XGB.TO", "XGB", "iShares Core Cdn Gov Bond", "Sovereign & Treasuries", "CAD", 1.2, "GOC"),
            ("ZFM.TO", "ZFM", "BMO Mid Federal Bond", "Sovereign & Treasuries", "CAD", 1.1, "GOC-M"),
            ("ZFS.TO", "ZFS", "BMO Short Federal Bond", "Sovereign & Treasuries", "CAD", 0.9, "GOC-S"),
            ("XLB.TO", "XLB.TO", "iShares Core Long Bond", "Sovereign & Treasuries", "CAD", 1.5, "XLB"),
            ("ZPL.TO", "ZPL", "BMO Long Provincial Bond", "Sovereign & Treasuries", "CAD", 1.4, "PROV"),
            ("CBIL.TO", "CBIL", "Global X 0-3M Cda T-Bill", "Sovereign & Treasuries", "CAD", 1.8, "TBIL"),
            ("CMR.TO", "CMR", "iShares Premium Money Mkt", "Sovereign & Treasuries", "CAD", 1.4, "MMKT"),
            # Investment Grade Credit (CAD)
            ("XCB.TO", "XCB", "iShares Core Cdn Corp.", "Investment Grade Credit", "CAD", 1.8, "XCB"),
            ("ZCS.TO", "ZCS", "BMO Short Corp. Bond", "Investment Grade Credit", "CAD", 1.6, "ZCS"),
            ("ZCM.TO", "ZCM", "BMO Mid Corp. Bond", "Investment Grade Credit", "CAD", 1.2, "ZCM"),
            ("VCB.TO", "VCB", "Vanguard Cdn Corp. Bond", "Investment Grade Credit", "CAD", 0.6, "VCB"),
            # High Yield & Loans (CAD)
            ("XHY.TO", "XHY", "iShares US HY CAD-Hdg", "High Yield & Loans", "CAD", 0.6, "XHY"),
            ("ZHY.TO", "ZHY", "BMO High Yield US Corp CAD", "High Yield & Loans", "CAD", 0.8, "ZHY"),
            # Inflation & Preferreds (CAD)
            ("ZPR.TO", "ZPR", "BMO Laddered Preferred", "Inflation & Preferreds", "CAD", 1.3, "PREF"),
            ("CPD.TO", "CPD", "iShares TSX Preferred Sh.", "Inflation & Preferreds", "CAD", 1.0, "CPD"),
            ("XRB.TO", "XRB", "iShares Cdn Real Return", "Inflation & Preferreds", "CAD", 0.5, "RRB"),
            ("ZRR.TO", "ZRR", "BMO Real Return Bond", "Inflation & Preferreds", "CAD", 0.3, "ZRR"),
        ],
    },
    "COMMODITIES": {
        "label": "Commodities",
        "subtitle": "US & Canadian Precious Metals, Energy, Industrial, Uranium & Agriculture",
        "weight_label": "AUM / Scale",
        "items": [
            # --- USD Commodities ---
            # Precious Metals
            ("GLD", "GLD", "SPDR Gold Shares", "Precious Metals", "USD", 76.0, "Au"),
            ("IAU", "IAU", "iShares Gold Trust", "Precious Metals", "USD", 34.0, "Au"),
            ("SLV", "SLV", "iShares Silver Trust", "Precious Metals", "USD", 15.5, "Ag"),
            ("GDX", "GDX", "VanEck Gold Miners", "Precious Metals", "USD", 14.5, "AU-M"),
            ("GDXJ", "GDXJ", "VanEck Jr Gold Miners", "Precious Metals", "USD", 5.5, "JR-AU"),
            ("SIL", "SIL", "Global X Silver Miners", "Precious Metals", "USD", 1.6, "AG-M"),
            ("PPLT", "PPLT", "abrdn Physical Platinum", "Precious Metals", "USD", 1.2, "Pt"),
            ("PALL", "PALL", "abrdn Physical Palladium", "Precious Metals", "USD", 0.4, "Pd"),
            # Energy
            ("USO", "USO", "United States Oil Fund", "Energy", "USD", 1.4, "WTI"),
            ("XOP", "XOP", "SPDR Oil & Gas E&P", "Energy", "USD", 3.4, "E&P"),
            ("OIH", "OIH", "VanEck Oil Services", "Energy", "USD", 2.1, "OIH"),
            ("UNG", "UNG", "US Natural Gas Fund", "Energy", "USD", 0.9, "NG"),
            ("BNO", "BNO", "US Brent Oil Fund", "Energy", "USD", 0.4, "BRNT"),
            ("DBO", "DBO", "Invesco DB Oil Fund", "Energy", "USD", 0.35, "OIL"),
            ("UGA", "UGA", "US Gasoline Fund", "Energy", "USD", 0.2, "GAS"),
            # Industrial & Battery Metals
            ("COPX", "COPX", "Global X Copper Miners", "Industrial & Battery", "USD", 2.8, "Cu"),
            ("LIT", "LIT", "Global X Lithium & Batt.", "Industrial & Battery", "USD", 1.3, "Li"),
            ("CPER", "CPER", "US Copper Index Fund", "Industrial & Battery", "USD", 0.45, "Cu"),
            ("REMX", "REMX", "VanEck Rare Earth Metals", "Industrial & Battery", "USD", 0.4, "REE"),
            ("DBB", "DBB", "Invesco DB Base Metals", "Industrial & Battery", "USD", 0.3, "BASE"),
            ("SLX", "SLX", "VanEck Steel ETF", "Industrial & Battery", "USD", 0.25, "Fe"),
            # Uranium & Nuclear
            ("URA", "URA", "Global X Uranium ETF", "Uranium & Nuclear", "USD", 3.6, "U3O8"),
            ("URNM", "URNM", "Sprott Uranium Miners", "Uranium & Nuclear", "USD", 1.9, "U-MN"),
            ("NLR", "NLR", "VanEck Uranium & Nuclear", "Uranium & Nuclear", "USD", 0.8, "NUC"),
            # Agriculture & Broad
            ("PDBC", "PDBC", "Invesco Opt. Yield Comm.", "Agriculture & Broad", "USD", 4.8, "CMDT"),
            ("DBC", "DBC", "Invesco DB Commodity Idx", "Agriculture & Broad", "USD", 1.7, "DBC"),
            ("GSG", "GSG", "iShares S&P GSCI Comm.", "Agriculture & Broad", "USD", 1.1, "GSCI"),
            ("DBA", "DBA", "Invesco DB Agriculture", "Agriculture & Broad", "USD", 0.9, "AGRI"),
            ("WEAT", "WEAT", "Teucrium Wheat Fund", "Agriculture & Broad", "USD", 0.25, "WHT"),
            ("CORN", "CORN", "Teucrium Corn Fund", "Agriculture & Broad", "USD", 0.2, "CORN"),
            ("SOYB", "SOYB", "Teucrium Soybean Fund", "Agriculture & Broad", "USD", 0.15, "SOY"),
            ("WOOD", "WOOD", "iShares Global Timber", "Agriculture & Broad", "USD", 0.3, "TMBR"),
            # --- CAD Commodities (TSX CAD Commodity Trusts, ETFs & Resource Proxies) ---
            # Precious Metals (CAD)
            ("PHYS.TO", "PHYS", "Sprott Physical Gold CAD", "Precious Metals", "CAD", 8.5, "Au"),
            ("PSLV.TO", "PSLV", "Sprott Physical Silver CAD", "Precious Metals", "CAD", 5.2, "Ag"),
            ("CEF.TO", "CEF", "Sprott Gold & Silver CAD", "Precious Metals", "CAD", 4.8, "AuAg"),
            ("XGD.TO", "XGD", "iShares TSX Global Gold", "Precious Metals", "CAD", 1.6, "GOLD"),
            ("CGL.TO", "CGL", "iShares Gold Bullion CAD", "Precious Metals", "CAD", 1.4, "Au"),
            ("KILO.TO", "KILO", "Purpose Gold Bullion CAD", "Precious Metals", "CAD", 0.9, "Au"),
            ("SVR.TO", "SVR", "iShares Silver Bullion CAD", "Precious Metals", "CAD", 0.5, "Ag"),
            ("ZJG.TO", "ZJG", "BMO Junior Gold Index", "Precious Metals", "CAD", 0.4, "JR-AU"),
            # Energy (CAD)
            ("XEG.TO", "XEG", "iShares TSX Energy CAD", "Energy", "CAD", 2.2, "ENGY"),
            ("ZEO.TO", "ZEO", "BMO Equal Wt Oil & Gas", "Energy", "CAD", 0.7, "O&G"),
            ("HUC.TO", "HUC", "Global X Crude Oil CAD", "Energy", "CAD", 0.35, "WTI"),
            ("HOU.TO", "HOU", "BetaPro Crude Oil 2x CAD", "Energy", "CAD", 0.3, "2xOIL"),
            ("HNU.TO", "HNU", "BetaPro Nat Gas 2x CAD", "Energy", "CAD", 0.45, "2xNG"),
            ("HUN.TO", "HUN", "Global X Nat Gas CAD", "Energy", "CAD", 0.25, "NG"),
            # Industrial & Battery (CAD)
            ("XBM.TO", "XBM", "iShares Base Metals CAD", "Industrial & Battery", "CAD", 0.65, "BASE"),
            ("ZMT.TO", "ZMT", "BMO Equal Wt Base Metals", "Industrial & Battery", "CAD", 0.45, "METL"),
            ("XMA.TO", "XMA", "iShares TSX Materials", "Industrial & Battery", "CAD", 0.55, "MAT"),
            # Uranium & Nuclear (CAD)
            ("U-UN.TO", "U.UN", "Sprott Physical Uranium", "Uranium & Nuclear", "CAD", 4.6, "U3O8"),
            ("HURA.TO", "HURA", "Global X Uranium CAD", "Uranium & Nuclear", "CAD", 0.35, "URAN"),
            # Agriculture & Broad (CAD)
            ("NTR.TO", "NTR", "Nutrien Potash/Agri CAD", "Agriculture & Broad", "CAD", 2.5, "AGRI"),
            ("COW.TO", "COW", "iShares Global Agri CAD", "Agriculture & Broad", "CAD", 0.5, "COW"),
        ],
    },
    "FUTURES": {
        "label": "Futures",
        "subtitle": "CME/CBOT/NYMEX/COMEX US Futures & CAD Futures / Benchmarks",
        "weight_label": "Liquidity Wt",
        "items": [
            # --- USD Futures (CME / CBOT / NYMEX / COMEX) ---
            # Equity Index
            ("ES=F", "ES", "E-Mini S&P 500 Futures", "Equity Index", "USD", 120.0, "S&P"),
            ("NQ=F", "NQ", "E-Mini Nasdaq-100 Fut", "Equity Index", "USD", 95.0, "NDX"),
            ("YM=F", "YM", "Mini Dow Jones Futures", "Equity Index", "USD", 55.0, "DOW"),
            ("RTY=F", "RTY", "E-Mini Russell 2000 Fut", "Equity Index", "USD", 45.0, "RUT"),
            ("NKD=F", "NKD", "Nikkei 225 USD Futures", "Equity Index", "USD", 24.0, "NKY"),
            # Interest Rates
            ("ZN=F", "ZN", "10-Year US T-Note Fut", "Interest Rates", "USD", 90.0, "10Y"),
            ("ZB=F", "ZB", "30-Year US T-Bond Fut", "Interest Rates", "USD", 65.0, "30Y"),
            ("ZF=F", "ZF", "5-Year US T-Note Fut", "Interest Rates", "USD", 60.0, "5Y"),
            ("ZT=F", "ZT", "2-Year US T-Note Fut", "Interest Rates", "USD", 55.0, "2Y"),
            ("ZQ=F", "ZQ", "30-Day Fed Funds Fut", "Interest Rates", "USD", 40.0, "FED"),
            # Energy
            ("CL=F", "CL", "WTI Crude Oil Futures", "Energy", "USD", 95.0, "WTI"),
            ("BZ=F", "BZ", "Brent Crude Oil Futures", "Energy", "USD", 68.0, "BRNT"),
            ("NG=F", "NG", "Henry Hub Nat Gas Fut", "Energy", "USD", 55.0, "NG"),
            ("RB=F", "RB", "RBOB Gasoline Futures", "Energy", "USD", 32.0, "GAS"),
            ("HO=F", "HO", "NY Harbor ULSD Heating Oil", "Energy", "USD", 30.0, "HO"),
            # Metals
            ("GC=F", "GC", "COMEX Gold Futures", "Metals", "USD", 90.0, "Au"),
            ("SI=F", "SI", "COMEX Silver Futures", "Metals", "USD", 52.0, "Ag"),
            ("HG=F", "HG", "COMEX Copper Futures", "Metals", "USD", 48.0, "Cu"),
            ("PL=F", "PL", "NYMEX Platinum Futures", "Metals", "USD", 22.0, "Pt"),
            ("PA=F", "PA", "NYMEX Palladium Futures", "Metals", "USD", 18.0, "Pd"),
            # Currencies / FX
            ("DX-Y.NYB", "DXY", "US Dollar Index Futures", "Currencies / FX", "USD", 65.0, "DXY"),
            ("6E=F", "6E", "CME Euro FX Futures", "Currencies / FX", "USD", 58.0, "EUR"),
            ("6J=F", "6J", "CME Japanese Yen Fut", "Currencies / FX", "USD", 46.0, "JPY"),
            ("6B=F", "6B", "CME British Pound Fut", "Currencies / FX", "USD", 40.0, "GBP"),
            ("6A=F", "6A", "CME Australian Dollar Fut", "Currencies / FX", "USD", 34.0, "AUD"),
            ("6S=F", "6S", "CME Swiss Franc Futures", "Currencies / FX", "USD", 28.0, "CHF"),
            # Agriculture
            ("ZC=F", "ZC", "CBOT Corn Futures", "Agriculture", "USD", 38.0, "CORN"),
            ("ZS=F", "ZS", "CBOT Soybeans Futures", "Agriculture", "USD", 38.0, "SOY"),
            ("ZW=F", "ZW", "CBOT SRW Wheat Futures", "Agriculture", "USD", 30.0, "WHT"),
            ("KC=F", "KC", "ICE Coffee C Futures", "Agriculture", "USD", 24.0, "COFF"),
            ("SB=F", "SB", "ICE Sugar #11 Futures", "Agriculture", "USD", 24.0, "SUG"),
            ("CC=F", "CC", "ICE Cocoa Futures", "Agriculture", "USD", 22.0, "COCO"),
            ("LE=F", "LE", "CME Live Cattle Futures", "Agriculture", "USD", 26.0, "CATL"),
            # --- CAD Futures & Canadian Futures Proxies ---
            # Currencies / FX (CAD)
            ("6C=F", "6C", "CME Canadian Dollar Fut", "Currencies / FX", "CAD", 48.0, "CAD"),
            ("USDCAD=X", "USDCAD", "USD / CAD FX Forward", "Currencies / FX", "CAD", 42.0, "U/C"),
            ("EURCAD=X", "EURCAD", "EUR / CAD FX Cross", "Currencies / FX", "CAD", 22.0, "E/C"),
            ("CADJPY=X", "CADJPY", "CAD / JPY FX Cross", "Currencies / FX", "CAD", 22.0, "C/J"),
            ("GBPCAD=X", "GBPCAD", "GBP / CAD FX Cross", "Currencies / FX", "CAD", 20.0, "G/C"),
            # Equity Index (CAD)
            ("^GSPTSE", "TSX", "S&P/TSX Comp (SXF Bench)", "Equity Index", "CAD", 58.0, "TSX"),
            ("XIU.TO", "SXF/XIU", "TSX 60 Futures Proxy", "Equity Index", "CAD", 45.0, "SXF"),
            ("HXT.TO", "HXT", "TSX 60 Total Return Swap", "Equity Index", "CAD", 24.0, "TSX60"),
            # Interest Rates (CAD)
            ("ZFL.TO", "CGB/ZFL", "GoC Long Bond Fut Proxy", "Interest Rates", "CAD", 42.0, "CGB"),
            ("ZFM.TO", "CGF/ZFM", "GoC 5Y Bond Fut Proxy", "Interest Rates", "CAD", 32.0, "CGF"),
            ("ZFS.TO", "CGZ/ZFS", "GoC 2Y Bond Fut Proxy", "Interest Rates", "CAD", 28.0, "CGZ"),
            ("CBIL.TO", "CORRA", "Canada 3M T-Bill Proxy", "Interest Rates", "CAD", 30.0, "CRA"),
            # Energy (CAD)
            ("HUC.TO", "HUC", "CAD-Hdg Crude Oil Fut", "Energy", "CAD", 32.0, "WTI-C"),
            ("HOU.TO", "HOU", "CAD 2x WTI Crude Fut", "Energy", "CAD", 26.0, "2xWTI"),
            ("HUN.TO", "HUN", "CAD-Hdg Nat Gas Fut", "Energy", "CAD", 24.0, "NG-C"),
            ("HNU.TO", "HNU", "CAD 2x Nat Gas Fut", "Energy", "CAD", 26.0, "2xNG"),
            # Metals (CAD)
            ("HUG.TO", "HUG", "CAD-Hdg Gold Futures", "Metals", "CAD", 32.0, "Au-C"),
            ("HUZ.TO", "HUZ", "CAD-Hdg Silver Futures", "Metals", "CAD", 22.0, "Ag-C"),
        ],
    },
}


def _build_logo_urls(sym: str, category: str) -> tuple[str, str]:
    """Return primary & fallback logo URLs for Equities & ETFs; futures/commodities rely on crisp monograms unless stock/ETF."""
    if category == "FUTURES" and ("=F" in sym or "=X" in sym or sym.startswith("^")):
        return "", ""
    clean_us = sym.replace("-", ".")
    if sym.endswith(".TO"):
        # Parqet supports many TSX listings directly; FMP supports dual-listed symbols via base ticker
        base = sym[:-3].replace("-", ".")
        return (
            f"https://assets.parqet.com/logos/symbol/{sym}?format=png",
            f"https://financialmodelingprep.com/image-stock/{base}.png",
        )
    return (
        f"https://financialmodelingprep.com/image-stock/{clean_us}.png",
        f"https://assets.parqet.com/logos/symbol/{sym}?format=png",
    )


def _extract_heatmap_quote(sym: str, sub: pd.DataFrame) -> dict[str, Any] | None:
    if sub is None or sub.empty:
        return None
    closes = [float(x) for x in sub["Close"].dropna()]
    if not closes:
        return None
    last = closes[-1]
    if last <= 0:
        return None
    prev_1d = closes[-2] if len(closes) >= 2 else last
    prev_5d = closes[-6] if len(closes) >= 6 else closes[0]
    prev_1m = closes[0]

    chg_1d = last - prev_1d
    chg_1d_pct = ((last - prev_1d) / prev_1d * 100.0) if prev_1d > 0 else 0.0
    chg_5d_pct = ((last - prev_5d) / prev_5d * 100.0) if prev_5d > 0 else 0.0
    chg_1m_pct = ((last - prev_1m) / prev_1m * 100.0) if prev_1m > 0 else 0.0

    vol_series = sub["Volume"].dropna() if "Volume" in sub.columns else pd.Series(dtype=float)
    volume = float(vol_series.iloc[-1]) if not vol_series.empty else 0.0
    dollar_vol_m = round((last * volume) / 1e6, 2) if (volume > 0 and last > 0) else 0.0
    dec = 4 if "=X" in sym else 2

    return {
        "last": round(last, dec),
        "chg_1d": round(chg_1d, dec),
        "chg_1d_pct": round(chg_1d_pct, 2),
        "chg_5d_pct": round(chg_5d_pct, 2),
        "chg_1m_pct": round(chg_1m_pct, 2),
        "volume": round(volume, 0),
        "dollar_vol_m": dollar_vol_m,
        "trend_5d": [round(x, dec) for x in closes[-7:]],
    }


class MarketHeatmapProvider:
    """Fetches multi-asset USD + CAD heatmap snapshots via the shared lock-free FastQuoteClient."""

    def _batch_download_1mo(self, symbols: list[str], force: bool = False) -> dict[str, dict[str, Any]]:
        return SHARED_FAST_QUOTES.fetch_quotes_batch(symbols, force=force, range_str="1mo")

    def get_category_heatmap(self, category: str = "EQUITIES", force: bool = False) -> dict[str, Any]:
        cat_key = category.strip().upper()
        if cat_key not in HEATMAP_CATEGORIES:
            cat_key = "EQUITIES"
        spec = HEATMAP_CATEGORIES[cat_key]
        entries: list[HeatmapEntry] = spec["items"]

        all_syms = [e[0] for e in entries]
        quote_map = self._batch_download_1mo(all_syms, force=force)

        items: list[dict[str, Any]] = []
        for sym, disp, name, sector, currency, weight_b, badge in entries:
            q = quote_map.get(sym.upper())
            if not q:
                continue
            logo_url, logo_fb = _build_logo_urls(sym, cat_key)
            items.append(
                {
                    "symbol": sym,
                    "display_symbol": disp,
                    "name": name,
                    "sector": sector,
                    "currency": currency,
                    "weight": round(float(weight_b), 2),
                    "badge": badge,
                    "logo_url": logo_url,
                    "logo_fallback_url": logo_fb,
                    **q,
                }
            )

        if not items:
            raise RuntimeError(f"Live quote provider returned 0 instruments for {cat_key} heatmap.")

        usd_count = sum(1 for x in items if x["currency"] == "USD")
        cad_count = sum(1 for x in items if x["currency"] == "CAD")
        adv = sum(1 for x in items if x["chg_1d_pct"] > 0)
        dec = sum(1 for x in items if x["chg_1d_pct"] < 0)
        total_w = sum(x["weight"] for x in items) or 1.0
        w_1d = sum(x["chg_1d_pct"] * x["weight"] for x in items) / total_w

        return {
            "category": cat_key,
            "label": spec["label"],
            "subtitle": spec["subtitle"],
            "weight_label": spec["weight_label"],
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "counts": {
                "total": len(items),
                "usd": usd_count,
                "cad": cad_count,
                "advancers": adv,
                "decliners": dec,
                "unchanged": max(0, len(items) - adv - dec),
            },
            "weighted_chg_1d_pct": round(w_1d, 2),
            "sectors": sorted({x["sector"] for x in items}),
            "items": items,
        }
