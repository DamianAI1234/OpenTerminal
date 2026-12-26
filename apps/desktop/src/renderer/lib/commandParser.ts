export type ModuleMnemonic =
  | 'GP'
  | 'WEI'
  | 'FOMC'
  | 'ECO'
  | 'CYCLE'
  | 'YCRV'
  | 'CRDT'
  | 'OMON'
  | 'VOL'
  | 'FA'
  | 'RATIOS'
  | 'VAL'
  | 'MA'
  | 'EARN'
  | 'TOP'
  | 'CN'
  | 'CONS'
  | 'OVRL'
  | 'BT'
  | 'EVNT'
  | 'PORT'
  | 'AI'
  | 'KEYS'

export interface MnemonicMeta {
  code: ModuleMnemonic
  title: string
  shortLabel: string
  category: string
  requiresSymbol: boolean
  description: string
  shortcutKey?: string
}

export const MNEMONIC_CATALOG: MnemonicMeta[] = [
  {
    code: 'GP',
    title: 'Price Graph & Multi-Asset Workstation',
    shortLabel: 'Markets / GP',
    category: 'Equities, FX & Futures',
    requiresSymbol: true,
    description: 'Live & historical OHLCV candlesticks, technicals, Equities, FX & Futures watchlists',
    shortcutKey: 'F1'
  },
  {
    code: 'WEI',
    title: 'World Equity Indices, FX & Futures Board',
    shortLabel: 'Cross-Asset WEI',
    category: 'Equities, FX & Futures',
    requiresSymbol: false,
    description: 'Global indices (WEI), FX spot matrix (FXC), and global futures board (CT)'
  },
  {
    code: 'FOMC',
    title: 'Fed Policy, Implied Rate Path & Net Liquidity',
    shortLabel: 'Fed / FOMC',
    category: 'Fed & Macro',
    requiresSymbol: false,
    description: 'FOMC countdown, Fed Funds futures (ZQ=F) implied path, Taylor Rule & Net Fed Liquidity',
    shortcutKey: 'F2'
  },
  {
    code: 'ECO',
    title: 'Macroeconomic Matrix (CPI, PPI, PCE, NFP, PMI, Retail, Services)',
    shortLabel: 'Macro / ECO',
    category: 'Fed & Macro',
    requiresSymbol: false,
    description: 'Inflation, Labor, Consumer Spending, Services & Mfg PMI with YoY/MoM/3M-Ann & Z-scores',
    shortcutKey: 'F3'
  },
  {
    code: 'CYCLE',
    title: 'Business Cycle, Credit Cycle & Recession/Boom Playbook',
    shortLabel: 'Cycles / CYCLE',
    category: 'Fed & Macro',
    requiresSymbol: false,
    description: 'Leading/Coincident/Lagging indicators, OECD CLI, CFNAI, GDPNow, Credit×Business Matrix & Sector Rotation'
  },
  {
    code: 'YCRV',
    title: 'US Treasury Yield Curve & Real Rates',
    shortLabel: 'Rates / YCRV',
    category: 'Fixed Income & Credit',
    requiresSymbol: false,
    description: '1M-30Y Treasury yield curve historical comparison, 2s10s/3m10y & 10Y TIPS real yields',
    shortcutKey: 'F4'
  },
  {
    code: 'CRDT',
    title: 'Corporate Credit Spreads (HY, IG, CCC OAS)',
    shortLabel: 'Credit / CRDT',
    category: 'Fixed Income & Credit',
    requiresSymbol: false,
    description: 'ICE BofA High Yield, Investment Grade & CCC distressed OAS spreads + credit ETFs'
  },
  {
    code: 'OMON',
    title: 'Options Chain, Black-Scholes Greeks & Net GEX',
    shortLabel: 'Options / OMON',
    category: 'Derivatives & Vol',
    requiresSymbol: true,
    description: 'Options chain monitor, Delta/Gamma/Theta/Vega, IV smile skew, OI walls & Net GEX',
    shortcutKey: 'F5'
  },
  {
    code: 'VOL',
    title: 'VIX Term Structure & Tail Skew Regime',
    shortLabel: 'Vol / VIX',
    category: 'Derivatives & Vol',
    requiresSymbol: false,
    description: '9D/30D/3M/6M VIX term structure contango/backwardation, VVIX & CBOE SKEW'
  },
  {
    code: 'FA',
    title: 'Financial Analysis — Standardized 3-Statement Financials',
    shortLabel: 'Financial Analysis / FA',
    category: 'Financial Analysis',
    requiresSymbol: true,
    description: 'Standardized Income Statement, Balance Sheet & Cash Flow (10-K/10-Q, $M, Common-Size %, YoY %)',
    shortcutKey: 'F6'
  },
  {
    code: 'RATIOS',
    title: 'Financial Ratios — 5 Families vs Stock Price (1Y–10Y, 3 Charts)',
    shortLabel: 'Ratios / RATIOS',
    category: 'Financial Ratios',
    requiresSymbol: true,
    description: 'Liquidity, Solvency/Leverage, Efficiency, Profitability & Valuation ratios plotted against 1Y–10Y stock price'
  },
  {
    code: 'VAL',
    title: 'Valuation Models — Tandem Pipeline, DCF, Comps, Scores & Macro Beta',
    shortLabel: 'Valuation / VAL',
    category: 'Valuation Models',
    requiresSymbol: true,
    description: 'Chained multi-model valuation blending (DCF + Comps + Altman Z + Piotroski F + 6-Factor Macro Beta)'
  },
  {
    code: 'MA',
    title: 'M&A Filings Monitor & Merger Arbitrage Tracker',
    shortLabel: 'M&A / Arb',
    category: 'Valuation Models',
    requiresSymbol: false,
    description: 'Live SEC EDGAR S-4, DEFM14A, SC TO-T & 13D M&A stream + live Merger Arb IRR table'
  },
  {
    code: 'EARN',
    title: 'S&P 500 Monthly Earnings Calendar Grid',
    shortLabel: 'Earnings Calendar / EARN',
    category: 'Earnings Calendar',
    requiresSymbol: false,
    description: 'Interactive monthly calendar grid of S&P 500 earnings dates, logos, BMO/AMC timing & EPS estimates'
  },
  {
    code: 'TOP',
    title: 'Top Breaking Macro, Fed & Market News Wire',
    shortLabel: 'News / TOP',
    category: 'News & Consensus',
    requiresSymbol: false,
    description: 'Real-time Federal Reserve, macro & market wire with catalyst sentiment tags & desk notes',
    shortcutKey: 'F7'
  },
  {
    code: 'CN',
    title: 'Company News & Research Pad',
    shortLabel: 'Ticker News / CN',
    category: 'News & Consensus',
    requiresSymbol: true,
    description: 'Company-specific breaking news, filings & timestamped analyst research notes'
  },
  {
    code: 'CONS',
    title: 'Wall Street Consensus Targets, Estimates & Analyst Ratings',
    shortLabel: 'Consensus / CONS',
    category: 'News & Consensus',
    requiresSymbol: true,
    description: 'Street price targets, EPS/revenue estimates, earnings surprises, and bank upgrades/downgrades'
  },
  {
    code: 'OVRL',
    title: 'Multi-Data Causal Overlay & Attribution Canvas',
    shortLabel: 'Causal Overlay',
    category: 'Backtest & Attribution',
    requiresSymbol: true,
    description: 'Overlay Macro, Fed, Credit OAS, Real Yields & Vol on price + drag-range Why Price Moved',
    shortcutKey: 'F8'
  },
  {
    code: 'BT',
    title: 'Visual No-Code Strategy Backtester',
    shortLabel: 'Backtester / BT',
    category: 'Backtest & Attribution',
    requiresSymbol: true,
    description: 'Dropdown multi-dataset strategy builder (Price + Macro + Credit + Vol) powered by vectorbt'
  },
  {
    code: 'EVNT',
    title: 'Historical Macro & Regime Event Study Lab',
    shortLabel: 'Event Study',
    category: 'Backtest & Attribution',
    requiresSymbol: true,
    description: 'T-10 to T+30 return cones around FOMC cuts/hikes, CPI shocks, credit spikes & VIX inversions'
  },
  {
    code: 'PORT',
    title: 'Portfolio Tracker, Risk Analytics & Synced Watchlist',
    shortLabel: 'Portfolio / PORT',
    category: 'Portfolio & Risk',
    requiresSymbol: false,
    description: 'Live portfolio NAV vs SPY, position editor, sector allocation, 63D correlation & synced watchlist'
  },
  {
    code: 'AI',
    title: 'Tool-Grounded AI Financial Analyst',
    shortLabel: 'AI Analyst / AI',
    category: 'AI Copilot',
    requiresSymbol: true,
    description: 'Execute live quant, SEC, options & macro tools to synthesize actionable institutional briefs'
  },
  {
    code: 'KEYS',
    title: 'Data Providers, API Keys & Multi-Monitor Setup',
    shortLabel: 'System / KEYS',
    category: 'System',
    requiresSymbol: false,
    description: 'Configure optional free FRED/Alpaca/Finnhub API keys & save multi-monitor window layouts'
  }
]

const MNEMONIC_ALIASES: Record<string, ModuleMnemonic> = {
  GP: 'GP',
  CHART: 'GP',
  CHARTS: 'GP',
  G: 'GP',
  WEI: 'WEI',
  MARKETS: 'WEI',
  MKT: 'WEI',
  FXC: 'WEI',
  FX: 'WEI',
  CT: 'WEI',
  FUT: 'WEI',
  FOMC: 'FOMC',
  FED: 'FOMC',
  WIRP: 'FOMC',
  ECO: 'ECO',
  ECST: 'ECO',
  MACRO: 'ECO',
  CPI: 'ECO',
  PMI: 'ECO',
  CYCLE: 'CYCLE',
  CYCLES: 'CYCLE',
  RECESSION: 'CYCLE',
  BOOM: 'CYCLE',
  CLI: 'CYCLE',
  CFNAI: 'CYCLE',
  GDPNOW: 'CYCLE',
  YCRV: 'YCRV',
  GC: 'YCRV',
  RATES: 'YCRV',
  CRDT: 'CRDT',
  CREDIT: 'CRDT',
  OAS: 'CRDT',
  OMON: 'OMON',
  OPT: 'OMON',
  OPTIONS: 'OMON',
  GEX: 'OMON',
  VOL: 'VOL',
  VIX: 'VOL',
  FA: 'FA',
  FINANCIALS: 'FA',
  DES: 'FA',
  FUND: 'FA',
  STMT: 'FA',
  RATIOS: 'RATIOS',
  RATIO: 'RATIOS',
  PE: 'RATIOS',
  MULT: 'RATIOS',
  MULTIPLES: 'RATIOS',
  VAL: 'VAL',
  DCF: 'VAL',
  MODELS: 'VAL',
  COMPS: 'VAL',
  TANDEM: 'VAL',
  MA: 'MA',
  MERGER: 'MA',
  ARB: 'MA',
  EARN: 'EARN',
  EARNINGS: 'EARN',
  CAL: 'EARN',
  ECAL: 'EARN',
  TOP: 'TOP',
  NEWS: 'TOP',
  CN: 'CN',
  CONS: 'CONS',
  CONSENSUS: 'CONS',
  EST: 'CONS',
  ESTIMATES: 'CONS',
  OVRL: 'OVRL',
  OVERLAY: 'OVRL',
  WHY: 'OVRL',
  BT: 'BT',
  BACKTEST: 'BT',
  EVNT: 'EVNT',
  EVENT: 'EVNT',
  PORT: 'PORT',
  PORTFOLIO: 'PORT',
  PF: 'PORT',
  AI: 'AI',
  CHAT: 'AI',
  ANALYST: 'AI',
  KEYS: 'KEYS',
  SETTINGS: 'KEYS'
}

/** Functions that strongly expect a symbol when placed first (e.g. `GP MA`, `FA MA`, `GP VIX`, `GP KEYS`). */
const PRIMARY_VIEW_MNEMONICS = new Set<ModuleMnemonic>([
  'GP',
  'FA',
  'RATIOS',
  'VAL',
  'OMON',
  'OVRL',
  'BT',
  'EVNT',
  'CN',
  'CONS',
  'AI'
])

const YELLOW_KEYS = new Set(['US', 'EQUITY', 'GOVT', 'CORP', 'INDEX', 'CURNCY', 'COMDTY', 'GO', '<GO>'])

const COMMON_FX_ALIASES: Record<string, string> = {
  EURUSD: 'EURUSD=X',
  USDJPY: 'USDJPY=X',
  GBPUSD: 'GBPUSD=X',
  USDCHF: 'USDCHF=X',
  AUDUSD: 'AUDUSD=X',
  USDCAD: 'USDCAD=X',
  USDCNH: 'USDCNH=X',
  DXY: 'DX-Y.NYB',
  SPX: '^GSPC',
  NDX: '^NDX',
  VIX: '^VIX',
  ES: 'ES=F',
  NQ: 'NQ=F',
  ZN: 'ZN=F',
  CL: 'CL=F',
  GC_FUT: 'GC=F',
  GOLD: 'GC=F',
  OIL: 'CL=F'
}

export interface ParsedBloombergCommand {
  mnemonic: ModuleMnemonic
  symbol?: string
}

export function normalizeTickerInput(raw: string): string {
  const up = raw.trim().toUpperCase()
  return COMMON_FX_ALIASES[up] || up
}

/** True when input specifies only a ticker/security with no explicit workspace function mnemonic (e.g. `NVDA` or `AAPL US EQUITY`). */
export function isBareSymbolQuery(rawInput: string): boolean {
  const cleaned = rawInput
    .trim()
    .toUpperCase()
    .replace(/<GO>$/i, '')
    .trim()
  if (!cleaned) return false
  const rawTokens = cleaned.split(/\s+/).filter(Boolean)
  const filteredTokens = rawTokens.filter((t) => !YELLOW_KEYS.has(t))
  const tokens = filteredTokens.length > 0 ? filteredTokens : rawTokens
  if (tokens.length !== 1) return false
  return !MNEMONIC_ALIASES[tokens[0]]
}

export function parseBloombergCommand(rawInput: string, currentSymbol = 'SPY'): ParsedBloombergCommand | null {
  const cleaned = rawInput
    .trim()
    .toUpperCase()
    .replace(/<GO>$/i, '')
    .trim()
  if (!cleaned) return null

  const rawTokens = cleaned.split(/\s+/).filter(Boolean)
  const filteredTokens = rawTokens.filter((t) => !YELLOW_KEYS.has(t))
  const tokens = filteredTokens.length > 0 ? filteredTokens : rawTokens

  if (tokens.length === 0) return null

  if (tokens.length === 1) {
    const single = tokens[0]
    if (MNEMONIC_ALIASES[single]) {
      const m = MNEMONIC_ALIASES[single]
      const meta = MNEMONIC_CATALOG.find((x) => x.code === m)
      return {
        mnemonic: m,
        symbol: meta?.requiresSymbol ? currentSymbol : undefined
      }
    }
    return {
      mnemonic: 'GP',
      symbol: normalizeTickerInput(single)
    }
  }

  // Two or more tokens: could be "<SYMBOL> <MNEMONIC>" or "<MNEMONIC> <SYMBOL>"
  // Disambiguate collisions like `GP MA` / `FA MA` / `GP VIX` / `GP KEYS` (Mastercard, VIX, Keysight) vs `MA GP` / `VIX GP`
  const firstAsMnemonic = MNEMONIC_ALIASES[tokens[0]]
  const lastAsMnemonic = MNEMONIC_ALIASES[tokens[tokens.length - 1]]

  if (firstAsMnemonic && lastAsMnemonic) {
    if (PRIMARY_VIEW_MNEMONICS.has(firstAsMnemonic) && !PRIMARY_VIEW_MNEMONICS.has(lastAsMnemonic)) {
      return {
        mnemonic: firstAsMnemonic,
        symbol: normalizeTickerInput(tokens[tokens.length - 1])
      }
    }
    return {
      mnemonic: lastAsMnemonic,
      symbol: normalizeTickerInput(tokens[0])
    }
  }

  if (lastAsMnemonic) {
    return {
      mnemonic: lastAsMnemonic,
      symbol: normalizeTickerInput(tokens[0])
    }
  }

  if (firstAsMnemonic) {
    return {
      mnemonic: firstAsMnemonic,
      symbol: normalizeTickerInput(tokens[tokens.length - 1])
    }
  }

  return {
    mnemonic: 'GP',
    symbol: normalizeTickerInput(tokens[0])
  }
}

export function getCommandSuggestions(query: string, currentSymbol = 'SPY'): Array<{
  command: string
  label: string
  category: string
}> {
  const q = query.trim().toUpperCase()
  if (!q) {
    return MNEMONIC_CATALOG.slice(0, 10).map((m) => ({
      command: m.requiresSymbol ? `${currentSymbol} ${m.code}` : m.code,
      label: m.title,
      category: m.category
    }))
  }

  const parts = q.split(/\s+/)
  const maybeTicker = parts.length >= 1 && !MNEMONIC_ALIASES[parts[0]] && parts[0].length <= 10 ? parts[0] : null
  const normalizedTicker = maybeTicker ? normalizeTickerInput(maybeTicker) : null
  const trailingQuery = parts.length >= 2 ? parts.slice(1).join(' ') : ''

  const results: Array<{ command: string; label: string; category: string }> = []

  if (maybeTicker && parts.length === 1 && normalizedTicker) {
    for (const code of ['GP', 'RATIOS', 'FA', 'VAL', 'OVRL', 'OMON', 'BT'] as ModuleMnemonic[]) {
      const meta = MNEMONIC_CATALOG.find((m) => m.code === code)!
      results.push({
        command: `${normalizedTicker} ${code}`,
        label: `${normalizedTicker} — ${meta.title}`,
        category: meta.category
      })
    }
  }

  for (const m of MNEMONIC_CATALOG) {
    const cmd = m.requiresSymbol ? `${normalizedTicker || currentSymbol} ${m.code}` : m.code
    const rawCmd = m.requiresSymbol && maybeTicker ? `${maybeTicker} ${m.code}` : m.code
    const matchesTrailing =
      Boolean(maybeTicker && trailingQuery) &&
      (m.code.includes(trailingQuery) || m.title.toUpperCase().includes(trailingQuery))
    if (
      m.code.includes(q) ||
      m.title.toUpperCase().includes(q) ||
      m.category.toUpperCase().includes(q) ||
      cmd.includes(q) ||
      rawCmd.includes(q) ||
      matchesTrailing
    ) {
      if (!results.some((r) => r.command === cmd)) {
        results.push({ command: cmd, label: m.title, category: m.category })
      }
    }
  }

  return results.slice(0, 10)
}
