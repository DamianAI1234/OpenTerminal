import {
  emitGatewayGate,
  getActiveApiBase,
  getActiveWsBase,
  getGatewayConnection,
  getGatewayRequestHeaders,
  isCloudGatewayTarget
} from './gatewayConfig'
import { pushKeysToSupabaseCloud, schedulePushPortfolioToCloud } from './supabaseAccount'

// Instant Client-Side Stale-While-Revalidate Cache + Persistent LocalStorage Hot Hydration + In-Flight Deduplication
const clientCache = new Map<string, { ts: number; data: unknown }>()
const inFlight = new Map<string, Promise<unknown>>()
let lastObservedKeyRevision: number | null = null

export function clearClientCaches(): void {
  clientCache.clear()
  inFlight.clear()
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const toDelete: string[] = []
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i)
        if (k && k.startsWith(HOT_DISK_PREFIX)) toDelete.push(k)
      }
      for (const k of toDelete) window.localStorage.removeItem(k)
    } catch {
      // ignore
    }
  }
}

const HOT_DISK_PREFIX = 'ot_hot_v1:'
const HOT_DISK_MAX_AGE_MS = 6 * 60 * 60 * 1000 // 6h max warm-boot hydration
const HOT_DISK_MAX_BYTES = 260_000 // 260KB per entry cap to keep localStorage fast & lean
const HOT_DISK_PATH_PREFIXES = [
  '/api/markets/overview',
  '/api/markets/heatmap',
  '/api/markets/movers',
  '/api/markets/ticker-tape',
  '/api/portfolio/dashboard',
  '/api/macro/fomc',
  '/api/macro/eco',
  '/api/rates-credit/overview',
  '/api/news/feed',
  '/api/options/universe'
]

function isHotDiskEligible(path: string): boolean {
  return HOT_DISK_PATH_PREFIXES.some((p) => path.startsWith(p))
}

function readHotDisk(cacheKey: string): { ts: number; data: unknown } | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(`${HOT_DISK_PREFIX}${cacheKey}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { ts?: number; data?: unknown }
    if (typeof parsed?.ts !== 'number' || parsed.data === undefined) return null
    if (Date.now() - parsed.ts > HOT_DISK_MAX_AGE_MS) {
      window.localStorage.removeItem(`${HOT_DISK_PREFIX}${cacheKey}`)
      return null
    }
    return { ts: parsed.ts, data: parsed.data }
  } catch {
    return null
  }
}

function writeHotDisk(cacheKey: string, data: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const serialized = JSON.stringify({ ts: Date.now(), data })
    if (serialized.length > HOT_DISK_MAX_BYTES) return
    window.localStorage.setItem(`${HOT_DISK_PREFIX}${cacheKey}`, serialized)
  } catch {
    // Quota exceeded: clear stale hot-cache entries and retry once quietly
    try {
      const keys: string[] = []
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i)
        if (k && k.startsWith(HOT_DISK_PREFIX)) keys.push(k)
      }
      for (const k of keys.slice(0, Math.max(4, Math.ceil(keys.length / 2)))) {
        window.localStorage.removeItem(k)
      }
      const serialized = JSON.stringify({ ts: Date.now(), data })
      if (serialized.length <= HOT_DISK_MAX_BYTES) {
        window.localStorage.setItem(`${HOT_DISK_PREFIX}${cacheKey}`, serialized)
      }
    } catch {
      // ignore storage errors
    }
  }
}

function purgeHotDiskMatching(fragment: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const toDelete: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(HOT_DISK_PREFIX) && k.includes(fragment)) toDelete.push(k)
    }
    for (const k of toDelete) window.localStorage.removeItem(k)
  } catch {
    // ignore
  }
}

async function fetchJsonRaw<T>(path: string, init?: RequestInit, timeoutMs = 18_000): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const apiBase = getActiveApiBase()
  try {
    const res = await fetch(`${apiBase}${path}`, {
      ...init,
      signal: init?.signal || controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...getGatewayRequestHeaders(),
        ...(init?.headers || {})
      }
    })
    const keyRevRaw = res.headers.get('X-OpenTerminal-Key-Revision')
    if (keyRevRaw) {
      const revNum = Number(keyRevRaw)
      if (Number.isFinite(revNum)) {
        if (lastObservedKeyRevision !== null && revNum !== lastObservedKeyRevision) {
          // Server admin added/rotated API keys -> clear local SWR cache so new provider data loads immediately
          clearClientCaches()
        }
        lastObservedKeyRevision = revNum
      }
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      let errBody: Record<string, unknown> = {}
      try {
        errBody = (await res.json()) as Record<string, unknown>
        if (typeof errBody.detail === 'string' && errBody.detail) detail = errBody.detail
      } catch {
        // ignore
      }
      if (res.status === 426) {
        emitGatewayGate({
          kind: 'UPDATE_REQUIRED',
          currentVersion: String(errBody.current_version || ''),
          minRequiredVersion: String(errBody.min_required_version || ''),
          latestVersion: String(errBody.latest_version || errBody.min_required_version || ''),
          downloadUrl: String(errBody.download_url || ''),
          releaseNotes: String(errBody.release_notes || ''),
          keyRevision: typeof errBody.key_revision === 'number' ? errBody.key_revision : undefined
        })
      } else if (res.status === 401 && path !== '/api/gateway/status') {
        emitGatewayGate({
          kind: 'AUTH_REQUIRED',
          revoked: String(errBody.code || '') === 'TOKEN_REVOKED',
          detail
        })
      }
      throw new Error(detail)
    }
    return (await res.json()) as T
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Engine request timed out (${Math.round(timeoutMs / 1000)}s) for ${path}. Click Retry.`)
    }
    if (err instanceof TypeError && String(err.message).toLowerCase().includes('fetch')) {
      throw new Error(
        isCloudGatewayTarget(apiBase)
          ? `Cannot reach OpenTerminal Cloud Gateway at ${apiBase}. Check your connection or Server URL.`
          : `Cannot reach local Python engine at ${apiBase}. Make sure the sidecar is running.`
      )
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

function stripForceQuery(path: string): string {
  const [base, qs] = path.split('?')
  if (!qs) return path
  const params = new URLSearchParams(qs)
  params.delete('force')
  const rest = params.toString()
  return rest ? `${base}?${rest}` : base
}

async function requestJson<T>(path: string, init?: RequestInit, ttlMs = 0, timeoutMs = 18_000): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase()
  const isForced = /[?&]force=true(?:&|$)/.test(path)
  const isCacheable = !isForced && (ttlMs > 0 || method === 'GET')
  const effectiveTtl = ttlMs > 0 ? ttlMs : 120_000
  const bodyKey = typeof init?.body === 'string' ? init.body : ''
  const cacheKey = `${method}:${path}:${bodyKey}`

  if (isCacheable) {
    let hit = clientCache.get(cacheKey)
    if (!hit && method === 'GET' && isHotDiskEligible(path)) {
      const diskHit = readHotDisk(cacheKey)
      if (diskHit) {
        clientCache.set(cacheKey, diskHit)
        hit = diskHit
      }
    }
    if (hit) {
      const age = Date.now() - hit.ts
      if (age > effectiveTtl && !inFlight.has(cacheKey)) {
        // Silent background refresh
        const bg = fetchJsonRaw<T>(path, init, timeoutMs)
          .then((fresh) => {
            clientCache.set(cacheKey, { ts: Date.now(), data: fresh })
            if (method === 'GET' && isHotDiskEligible(path)) writeHotDisk(cacheKey, fresh)
            return fresh
          })
          .catch(() => hit!.data as T)
          .finally(() => inFlight.delete(cacheKey))
        inFlight.set(cacheKey, bg)
      }
      return hit.data as T
    }

    const existing = inFlight.get(cacheKey)
    if (existing) {
      return existing as Promise<T>
    }

    const promise = fetchJsonRaw<T>(path, init, timeoutMs)
      .then((data) => {
        clientCache.set(cacheKey, { ts: Date.now(), data })
        if (method === 'GET' && isHotDiskEligible(path)) writeHotDisk(cacheKey, data)
        return data
      })
      .finally(() => inFlight.delete(cacheKey))
    inFlight.set(cacheKey, promise)
    return promise
  }

  // Forced GET refreshes bypass cache AND update the base non-forced cache entry once fetched
  if (isForced && method === 'GET') {
    const fresh = await fetchJsonRaw<T>(path, init, timeoutMs)
    const stripped = stripForceQuery(path)
    const baseKey = `${method}:${stripped}:${bodyKey}`
    clientCache.set(baseKey, { ts: Date.now(), data: fresh })
    if (isHotDiskEligible(stripped)) writeHotDisk(baseKey, fresh)
    return fresh
  }

  // Mutations invalidate related cached reads AFTER server commit succeeds (prevents stale re-caching)
  const res = await fetchJsonRaw<T>(path, init, timeoutMs)
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    if (path.includes('/portfolio/')) {
      for (const k of Array.from(clientCache.keys())) {
        if (k.includes('/portfolio/') || k.includes('/markets/ticker-tape')) clientCache.delete(k)
      }
      purgeHotDiskMatching('/portfolio/')
      purgeHotDiskMatching('/markets/ticker-tape')
    } else if (path.includes('/ma/')) {
      for (const k of Array.from(clientCache.keys())) if (k.includes('/ma')) clientCache.delete(k)
    } else if (path.includes('/notes')) {
      for (const k of Array.from(clientCache.keys())) if (k.includes('/notes')) clientCache.delete(k)
    } else if (path.includes('/system/keys')) {
      for (const k of Array.from(clientCache.keys())) if (k.includes('/system/keys') || k.includes('/health')) clientCache.delete(k)
    }
  }
  return res
}

export interface QuoteItem {
  symbol: string
  name: string
  category: string
  group: string
  price: number
  change: number
  change_pct: number
  high: number
  low: number
  volume: number
}

export interface MarketHubRow {
  symbol: string
  name: string
  panel?: string
  last: number
  chg: number
  chg_pct: number
  ext_pct: number
  volume?: number
  dollar_vol_m?: number
  trend_5d: number[]
}

export type HeatmapCategory = 'EQUITIES' | 'ETFS' | 'CREDIT_BONDS' | 'COMMODITIES' | 'FUTURES'

export interface HeatmapItem {
  symbol: string
  display_symbol: string
  name: string
  sector: string
  currency: 'USD' | 'CAD'
  weight: number
  badge: string
  logo_url: string
  logo_fallback_url: string
  last: number
  chg_1d: number
  chg_1d_pct: number
  chg_5d_pct: number
  chg_1m_pct: number
  volume: number
  dollar_vol_m: number
  trend_5d: number[]
}

export interface MarketHeatmapPayload {
  category: HeatmapCategory
  label: string
  subtitle: string
  weight_label: string
  updated_at: string
  counts: {
    total: number
    usd: number
    cad: number
    advancers: number
    decliners: number
    unchanged: number
  }
  weighted_chg_1d_pct: number
  sectors: string[]
  items: HeatmapItem[]
}

export interface WholeMarketMoverRow {
  symbol: string
  display_symbol: string
  name: string
  currency: 'USD' | 'CAD'
  exchange: string
  last: number
  chg: number
  chg_pct: number
  volume: number
  avg_vol_3m: number
  rel_vol: number
  dollar_vol_m: number
  market_cap_b: number
  ext_50d_pct: number
  ext_200d_pct: number
  day_low: number
  day_high: number
}

export interface WholeMarketMoversPayload {
  market: 'ALL' | 'USD' | 'CAD'
  cap_tier: 'MID_LARGE' | 'ALL_CAPS'
  source: string
  updated_at: string
  scanned_unique: number
  counts: { usd: number; cad: number; total: number }
  gainers: WholeMarketMoverRow[]
  losers: WholeMarketMoverRow[]
  most_active: WholeMarketMoverRow[]
  extended: WholeMarketMoverRow[]
}

export interface PortfolioDashboardPayload {
  kpis: Record<string, number>
  positions: Array<{
    symbol: string
    sector: string
    qty: number
    avg_cost: number
    last_price: number
    market_value: number
    pnl: number
    pnl_pct: number
    day_chg_pct: number
    day_pnl: number
    weight_pct: number
  }>
  sectors: Array<{ sector: string; value: number; weight_pct: number }>
  nav_curve: Array<{ date: string; nav: number; benchmark: number }>
  correlation_63d: { symbols: string[]; matrix: number[][] }
  transactions: Array<{
    tx_id: string
    date: string
    type: string
    symbol: string
    qty: number
    price: number
    gross: number
    sector: string
    notes: string
  }>
}

export interface TickerTapeItem {
  symbol: string
  display_label: string
  name: string
  group: 'CORE' | 'HOLDING' | 'WATCHLIST'
  last: number
  chg: number
  chg_pct: number
  trend_5d: number[]
}

export interface OhlcvBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface OverlayTrack {
  id: string
  label: string
  group: string
  color: string
  points: Array<{ time: number; value: number }>
}

export interface ChartEventPin {
  time: number
  date: string
  type: string
  label: string
  detail: string
  color: string
}

export interface CorporateBondRateShock {
  shock_bps: number
  new_ytm_pct: number
  new_price: number
  price_return_pct: number
  total_return_1y_pct: number
}

export interface CorporateBondIssue {
  id: string
  issuer: string
  issuer_name: string
  label: string
  cusip?: string | null
  coupon_pct: number
  maturity_date: string
  years_to_maturity: number
  principal_m: number
  seniority: string
  callable: boolean
  sp_rating: string
  moodys_rating: string
  rating_bucket: string
  price: number
  ytm_pct: number
  current_yield_pct: number
  ust_yield_pct: number
  spread_ust_bps: number
  vs_ig_bps: number
  vs_rating_bps: number
  vs_aaa_bps: number
  vs_bbb_bps: number
  vs_hy_bps: number
  macaulay_duration: number
  mod_duration: number
  dv01_per_10k: number
  convexity: number
  rate_shocks: CorporateBondRateShock[]
}

export interface CorporateBondIssuerPayload {
  symbol: string
  name: string
  sector: string
  source: string
  cik?: string | null
  sec_filing_label?: string | null
  sec_filing_url?: string | null
  sp_rating: string
  moodys_rating: string
  rating_bucket: string
  default_peers: string[]
  total_debt_b: number
  total_cash_b: number | null
  net_debt_to_ebitda: number | null
  summary: {
    bond_count: number
    total_face_b: number
    avg_ytm_pct: number
    avg_spread_ust_bps: number
    avg_vs_ig_bps: number
    avg_mod_duration: number
  }
  tenor_summary: Record<string, { ytm_pct: number; oas_bps: number }>
  bonds: CorporateBondIssue[]
}

export interface CorporateBondBenchmarkCurve {
  id: string
  label: string
  color: string
  dashed: boolean
  index_oas_bps: number
  points: Array<{ years: number; ytm_pct: number; oas_bps: number }>
  tenor_summary: Record<string, { ytm_pct: number; oas_bps: number }>
}

export interface CorporateBondsComparisonPayload {
  as_of: string
  pricing_basis: string
  primary: CorporateBondIssuerPayload
  peers: CorporateBondIssuerPayload[]
  benchmarks: CorporateBondBenchmarkCurve[]
  comparison_matrix: Array<{
    kind: 'PRIMARY' | 'PEER' | 'BENCHMARK'
    code: string
    name: string
    rating: string
    y2_ytm: number
    y2_oas: number
    y5_ytm: number
    y5_oas: number
    y10_ytm: number
    y10_oas: number
    y30_ytm: number
    y30_oas: number
    delta_10y_vs_primary_bps: number
  }>
  catalog_issuers: Array<{ symbol: string; name: string; rating: string; sector: string }>
}

export interface DcfModelTemplateMeta {
  id: string
  short: string
  label: string
  badge: string
  summary: string
}

export interface DcfModelResult {
  symbol?: string
  model_type?: string
  detected_model_type?: string
  model_name?: string
  model_badge?: string
  sector?: string
  industry?: string
  methodology_note?: string
  method1_label?: string
  method2_label?: string
  discount_rate_label?: string
  reverse_dcf_metric_label?: string
  industry_kpis?: Array<{ label: string; value: string; sub?: string; tone?: 'pos' | 'neg' | 'cyan' | 'amber' | 'orange' }>
  projection_columns?: Array<{ key: string; label: string; fmt: string }>
  input_specs?: Array<{ key: string; label: string; step: number; min: number; max: number }>
  available_models?: DcfModelTemplateMeta[]
  spot_price: number
  intrinsic_perpetuity: number
  intrinsic_exit_multiple: number
  intrinsic_blended: number
  upside_pct: number
  reverse_dcf_implied_cagr_pct: number | null
  assumptions: Record<string, number>
  projections: Array<Record<string, string | number>>
  sensitivity_tg_headers: string[]
  sensitivity_matrix: Array<{ wacc: string; values: Record<string, number> }>
}

export interface OptionLegSpec {
  action: 'BUY' | 'SELL'
  option_type: 'CALL' | 'PUT' | 'STOCK'
  strike: number
  dte: number
  qty: number
  premium: number
  iv: number
  expiration?: string
}

export interface ConditionLeafSpec {
  kind: 'CONDITION'
  left_source: string
  left_transform: string
  left_window: number
  operator: string
  compare_to: 'CONSTANT' | 'SERIES'
  right_constant: number
  right_source?: string | null
  right_transform?: string
  right_window?: number
}

export interface RuleGroupSpec {
  kind: 'GROUP'
  logic: 'AND' | 'OR'
  conditions: Array<ConditionLeafSpec | RuleGroupSpec>
}

export interface VisualStrategySpec {
  name: string
  target_symbol: string
  benchmark_symbol: string
  timeframe: '1d' | '1h'
  start_date: string
  end_date?: string | null
  initial_capital: number
  entry_rules: RuleGroupSpec
  exit_rules: RuleGroupSpec
  stop_loss_pct?: number | null
  take_profit_pct?: number | null
  max_holding_bars?: number | null
  fees_bps: number
  slippage_bps: number
}

export interface StatementMatrix {
  periods: string[]
  period_meta?: Record<string, { form?: string; fp?: string; filed?: string }>
  rows: Array<{
    key: string
    label: string
    section?: string
    unit_kind?: 'USD_M' | 'PCT' | 'PER_SHARE' | 'SHARES_M' | 'RATIO_X'
    is_ratio: boolean
    highlight?: boolean
    xbrl_tag?: string | null
    values: Record<string, number | null>
    common_size: Record<string, number | null>
    yoy: Record<string, number | null>
  }>
}

export interface SecFootnoteTable {
  headers: string[]
  rows: string[][]
  row_count: number
  unit_hint: string
}

export interface SecExtractedNote {
  note_id: string
  position: number
  raw_title: string
  title: string
  html_file: string
  category: string
  category_label: string
  priority: number
  sec_url: string
  unit_hint: string
  xbrl_concepts: string[]
  paragraph_count: number
  char_count: number
  excerpt: string
  highlights: string[]
  tables: SecFootnoteTable[]
  mapped_rows?: string[]
  prior_match?: { note_id: string | null; title: string | null; is_new: boolean }
}

export interface SecFilingRef {
  form: string
  filing_date: string
  report_date: string
  accession_number: string
  primary_document?: string
  label: string
  role?: string
  is_newer_update?: boolean
  sec_url?: string
  cache_key?: string
  total_notes_in_filing?: number
  extracted_notes_count?: number
}

export interface RowNoteLink {
  note_id: string
  title: string
  category: string
  sec_url: string
  match_score: number
  match_reason: string
}

export interface DollarBridgeItem {
  label: string
  amount: string
  direction: 'ADD' | 'SUBTRACT' | 'NEUTRAL' | string
  detail: string
  note_ref?: string
}

export interface ThreeStatementRipple {
  statement: 'INCOME' | 'BALANCE' | 'CASHFLOW' | string
  row_key: string
  impact: string
  explanation: string
}

export interface LineItemExplanation {
  what_and_why: string
  inference: string
  dollar_bridge: DollarBridgeItem[]
  three_statement_ripple: ThreeStatementRipple[]
  note_refs: string[]
  is_ai_synthesized?: boolean
}

export interface FootnoteIntelligencePayload {
  schema_version: number
  is_ai_generated: boolean
  provider: string
  model: string
  generated_at: string
  cache_hit?: 'LOCAL_DUCKDB' | 'SUPABASE_SHARED' | 'FRESH_AI' | 'FALLBACK_LOCAL' | 'NONE' | string
  executive_brief: {
    headline: string
    story_summary: string
    capital_allocation_stance: string
    key_takeaways: Array<{
      theme: string
      title: string
      summary: string
      dollar_impact?: string
      note_refs?: string[]
    }>
  }
  money_flow_pillars: {
    where_revenue_comes_from: {
      summary: string
      drivers: Array<{ label: string; amount: string; direction: string; why: string; note_ref?: string }>
    }
    where_money_is_spent: {
      summary: string
      drivers: Array<{ label: string; amount: string; direction: string; why: string; note_ref?: string }>
    }
    debt_and_commitments: {
      summary: string
      drivers: Array<{ label: string; amount: string; direction: string; why: string; note_ref?: string }>
    }
  }
  accounting_quality_flags: Array<{
    severity: 'HIGH' | 'MEDIUM' | 'WATCH' | 'POSITIVE' | string
    category: string
    title: string
    dollar_impact?: string
    explanation: string
    affected_rows?: string[]
    note_ref?: string
  }>
  what_changed: Array<{
    change_type: 'NEW_NOTE' | 'MAJOR_SHIFT' | 'POLICY_CHANGE' | 'REMOVED_NOTE' | string
    title: string
    summary: string
    dollar_impact?: string
    note_ref?: string
  }>
  note_summaries: Record<
    string,
    {
      tldr: string
      why_it_matters: string
      money_moves?: Array<{ item: string; amount: string; direction: string; statement_row?: string }>
      red_flags?: string[]
    }
  >
  line_item_explanations: Record<string, LineItemExplanation>
}

export interface SecFootnotesBundle {
  symbol: string
  status: 'OK' | 'UNAVAILABLE' | 'ERROR'
  data_mode?: 'SEC_EDGAR' | 'NON_SEC_STATEMENTS'
  reason?: string
  cik: string | null
  entity_name: string
  schema_version?: number
  active_filing: SecFilingRef | null
  available_filings: SecFilingRef[]
  notes: SecExtractedNote[]
  row_note_map: Record<string, RowNoteLink[]>
  filing_diff: {
    available: boolean
    prior_filing?: SecFilingRef | null
    added_notes: Array<{ note_id: string; title: string; category: string; sec_url?: string }>
    removed_notes: Array<{ note_id: string; title: string; category: string }>
    continuing_count: number
  }
  extracted_at?: string
  intelligence: FootnoteIntelligencePayload | null
}

export interface KeysVaultResponse {
  vault_path: string
  managed_by_gateway?: boolean
  role?: string
  key_revision?: number
  providers: Record<string, boolean>
  key_masks: Record<string, string>
  required_status?: {
    complete: boolean
    required_keys: string[]
    missing_keys: string[]
    ai_any_of: string[]
    ai_satisfied: boolean
    completed_count: number
    total_count: number
  }
  registry: Array<{
    key: string
    label: string
    group: 'MACRO_GOV' | 'MARKET_DATA' | 'AI_MODELS'
    signup: string
    hint: string
  }>
}

export interface GatewayStatusResponse {
  gateway_mode: boolean
  engine_version: string
  min_required_version: string
  latest_version: string
  download_url: string
  release_notes: string
  key_revision: number
  keys_updated_at: string
  update_required: boolean
  auth_required: boolean
  token_revoked: boolean
  authenticated: boolean
  role: 'local' | 'admin' | 'member'
  user_id: string
  user_label: string
  providers?: Record<string, boolean>
}

export interface GatewayInviteTokenItem {
  user_id: string
  label: string
  role: string
  token_prefix: string
  created_at: string | null
  last_seen_at: string | null
  last_app_version: string | null
  revoked: boolean
}

export interface GatewayAdminOverview {
  gateway_mode: boolean
  engine_version: string
  policy: {
    min_required_version: string
    latest_version: string
    download_url: string
    release_notes: string
    key_revision: number
    keys_updated_at: string
    updated_at: string
  }
  tokens: GatewayInviteTokenItem[]
  providers: Record<string, boolean>
}

export interface MacroCycleIndicator {
  series_id: string
  name: string
  bucket: string
  units: string
  frequency: string
  period_date: string
  latest: number
  prior: number
  yoy: number | null
  ann_3m: number | null
  zscore_2y: number
  delta_3m: number | null
  score: number
  signal: 'EXPANDING' | 'NEUTRAL' | 'WARNING' | 'CONTRACTING' | string
  direction: 'UP' | 'DOWN' | 'FLAT' | string
  benchmark_note: string
  sparkline: Array<{ date: string; value: number }>
}

export interface MacroCyclePlaybookPhase {
  phase_id: 'ENTERING_RECESSION' | 'RECESSION' | 'EARLY_RECOVERY' | 'MID_CYCLE_BOOM' | 'LATE_CYCLE_BOOM' | string
  title: string
  subtitle: string
  cycle_combo: string
  is_current: boolean
  macro_backdrop: string
  credit_backdrop: string
  winning_sectors: Array<{
    sector: string
    rationale: string
    tickers: Array<{ symbol: string; name: string }>
  }>
  lagging_sectors: string[]
  historical_note: string
}

export interface MacroCyclesPayload {
  updated_at: string
  summary: {
    current_phase: string
    phase_title: string
    phase_subtitle: string
    business_cycle: {
      score: number
      state: 'EXPANDING' | 'CONTRACTING' | string
      momentum: string
      leading_score: number
      coincident_score: number
      lagging_score: number
    }
    credit_cycle: {
      score: number
      state: 'EXPANDING' | 'CONTRACTING' | string
      momentum: string
      sloos_tightening_pct: number | null
      hy_oas_bps: number | null
      nfci: number | null
      ci_loans_yoy: number | null
    }
    recession_boom: {
      matrix_quadrant: 'BOOM' | 'LATE_CYCLE_WARNING' | 'RECESSION' | 'EARLY_RECOVERY' | string
      matrix_label: string
      recession_probability_pct: number
      boom_score_pct: number
      hard_triggers: Array<{
        label: string
        value: string
        threshold: string
        triggered: boolean
      }>
      fact_check_note: string
    }
    key_readings: {
      oecd_cli: number | null
      cfnai_ma3: number | null
      gdp_now: number | null
      sahm_rule: number | null
      cpi_yoy: number | null
      svc_pmi: number | null
      mfg_pmi: number | null
      real_retail_yoy: number | null
    }
  }
  nowcasts: Record<string, MacroCycleIndicator | null | undefined>
  buckets: {
    LEADING: MacroCycleIndicator[]
    COINCIDENT: MacroCycleIndicator[]
    LAGGING: MacroCycleIndicator[]
    CREDIT: MacroCycleIndicator[]
  }
  matrix_2x2: Array<{
    id: string
    title: string
    business_state: string
    credit_state: string
    is_active: boolean
    tone: 'green' | 'amber' | 'cyan' | 'red' | string
    summary: string
    examples: string
  }>
  sector_playbook: MacroCyclePlaybookPhase[]
  history: Array<{
    date: string
    business_score: number
    credit_score: number
    dual_recession: boolean
    dual_boom: boolean
  }>
}

export const terminalApi = {
  health: () =>
    fetchJsonRaw<{ status: string; version?: string; gateway_mode?: boolean; providers: Record<string, boolean> }>(
      '/health',
      undefined,
      6_000
    ),

  getGatewayStatus: () => fetchJsonRaw<GatewayStatusResponse>('/api/gateway/status', undefined, 8_000),

  getGatewayAdminOverview: () => fetchJsonRaw<GatewayAdminOverview>('/api/gateway/admin/overview', undefined, 10_000),

  updateGatewayPolicy: (payload: {
    min_required_version?: string
    latest_version?: string
    download_url?: string
    release_notes?: string
  }) =>
    fetchJsonRaw<{ policy: GatewayAdminOverview['policy'] }>('/api/gateway/admin/policy', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  createGatewayInvite: (label: string, role: 'member' | 'admin' = 'member') =>
    fetchJsonRaw<{
      created: {
        user_id: string
        label: string
        role: string
        token: string
        token_prefix: string
        created_at: string
      }
      tokens: GatewayInviteTokenItem[]
    }>('/api/gateway/admin/tokens', {
      method: 'POST',
      body: JSON.stringify({ label, role })
    }),

  revokeGatewayInvite: (userId: string) =>
    fetchJsonRaw<{ user_id: string; revoked: boolean; tokens: GatewayInviteTokenItem[] }>(
      `/api/gateway/admin/tokens/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    ),

  getKeysStatus: () => requestJson<KeysVaultResponse>('/api/system/keys', undefined, 5_000),
  exportKeysForSync: () => fetchJsonRaw<{ keys: Record<string, string> }>('/api/system/keys/export-for-sync'),
  updateKeys: async (payload: Record<string, string>) => {
    const res = await requestJson<KeysVaultResponse>('/api/system/keys', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
    void pushKeysToSupabaseCloud(async () => (await terminalApi.exportKeysForSync()).keys)
    return res
  },
  deleteKey: async (keyName: string) => {
    const res = await requestJson<KeysVaultResponse>(`/api/system/keys/${encodeURIComponent(keyName)}`, {
      method: 'DELETE'
    })
    void pushKeysToSupabaseCloud(async () => (await terminalApi.exportKeysForSync()).keys)
    return res
  },
  exportPortfolioState: () => fetchJsonRaw<Record<string, unknown>>('/api/portfolio/export'),
  restorePortfolioState: (payload: Record<string, unknown>) =>
    fetchJsonRaw<Record<string, unknown>>('/api/portfolio/restore', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // --- Markets Hub ---
  getMarketsOverview: (force = false) =>
    requestJson<{
      updated_at: string
      total_quotes: number
      advancers: number
      decliners: number
      benchmarks: MarketHubRow[]
      panels: Array<{ title: string; avg_chg_pct: number; rows: MarketHubRow[]; pool_rows?: MarketHubRow[] }>
      movers: { gainers: MarketHubRow[]; losers: MarketHubRow[]; extended: MarketHubRow[] }
    }>(`/api/markets/overview?force=${force}`),

  getMarketHeatmap: (category: HeatmapCategory = 'EQUITIES', force = false) => {
    const qs = new URLSearchParams({ category })
    if (force) qs.set('force', 'true')
    return requestJson<MarketHeatmapPayload>(
      `/api/markets/heatmap?${qs.toString()}`,
      undefined,
      force ? 0 : 120_000,
      26_000
    )
  },

  getWholeMarketMovers: (
    market: 'ALL' | 'USD' | 'CAD' = 'ALL',
    capTier: 'MID_LARGE' | 'ALL_CAPS' = 'MID_LARGE',
    force = false
  ) => {
    const qs = new URLSearchParams({ market, cap_tier: capTier, limit: '25' })
    if (force) qs.set('force', 'true')
    return requestJson<WholeMarketMoversPayload>(
      `/api/markets/movers?${qs.toString()}`,
      undefined,
      force ? 0 : 120_000,
      24_000
    )
  },

  getCustomPanelQuotes: (symbols: string[], force = false) => {
    const qs = new URLSearchParams({ symbols: symbols.join(',') })
    if (force) qs.set('force', 'true')
    return requestJson<{ updated_at: string; rows: MarketHubRow[] }>(
      `/api/markets/panel-quotes?${qs.toString()}`,
      undefined,
      force ? 0 : 120_000
    )
  },

  getGlobalTickerTape: (
    opts: { coreSymbols: string[]; watchlist: string[]; includeHoldings: boolean; force?: boolean }
  ) => {
    const qs = new URLSearchParams({
      core: opts.coreSymbols.join(','),
      watchlist: opts.watchlist.join(','),
      include_holdings: String(opts.includeHoldings)
    })
    if (opts.force) qs.set('force', 'true')
    return requestJson<{ updated_at: string; holdings: string[]; items: TickerTapeItem[] }>(
      `/api/markets/ticker-tape?${qs.toString()}`,
      undefined,
      opts.force ? 0 : 90_000
    )
  },

  getQuotes: (category = 'EQUITIES', symbols?: string[]) => {
    const qs = new URLSearchParams({ category })
    if (symbols?.length) qs.set('symbols', symbols.join(','))
    return requestJson<{ category: string; quotes: QuoteItem[] }>(`/api/markets/quotes?${qs.toString()}`)
  },

  getOhlcv: (symbol: string, timeframe = '1d', lookbackDays = 1825, force = false) =>
    requestJson<{ symbol: string; timeframe: string; bars: OhlcvBar[] }>(
      `/api/markets/ohlcv/${encodeURIComponent(symbol)}?timeframe=${timeframe}&lookback_days=${lookbackDays}&force=${force}`
    ),

  // --- Macro & Fed ---
  getFomcDashboard: (rStar = 1.0, piTarget = 2.0, uStar = 4.2) =>
    requestJson<{
      summary: Record<string, number | string>
      regime?: {
        quadrant: string
        growth_pmi: number
        growth_trend: string
        inflation_cpi_yoy: number
        core_pce_yoy: number
        inflation_trend: string
        hy_oas_bps: number
        curve_2s10s_bps: number
        favored_assets: string[]
        desk_note: string
      }
      liquidity: {
        fed_assets_b: number
        tga_balance_b: number
        on_rrp_b: number
        net_liquidity_b: number
        history: Array<{ date: string; net_liquidity_b: number }>
      }
      upcoming_meetings: Array<{
        meeting_date: string
        days_away: number
        description: string
        implied_rate: number
        cumulative_bps: number
        prob_cut_pct: number
        prob_hold_pct: number
        prob_hike_pct: number
      }>
      past_decisions: Array<{
        event_date: string
        decision_bps: number
        target_range: string
        action_type: string
        label: string
        summary: string
      }>
      policy_history: Array<{
        date: string
        effr: number
        us2y: number | null
        taylor_rate: number
        core_pce_yoy: number
        unrate: number
      }>
    }>(`/api/macro/fomc?r_star=${rStar}&pi_target=${piTarget}&u_star=${uStar}`),

  getMacroEco: () =>
    requestJson<{
      updated_at: string
      regime?: {
        quadrant: string
        growth_pmi: number
        growth_trend: string
        inflation_cpi_yoy: number
        core_pce_yoy: number
        inflation_trend: string
        hy_oas_bps: number
        curve_2s10s_bps: number
        favored_assets: string[]
        desk_note: string
      }
      indicators: Array<{
        series_id: string
        name: string
        category: string
        units: string
        frequency: string
        period_date: string
        release_date?: string
        latest: number
        prior: number
        yoy: number | null
        mom: number | null
        ann_3m: number | null
        zscore_2y: number
        sparkline: Array<{ date: string; value: number }>
      }>
    }>('/api/macro/eco'),

  getMacroCycles: (force = false) =>
    requestJson<MacroCyclesPayload>(`/api/macro/cycles?force=${force ? 'true' : 'false'}`),

  // --- Credit Spreads & Rates ---
  getRatesCreditOverview: () =>
    requestJson<{
      dates: { current: string; ago_1w: string; ago_1m: string; ago_1y: string }
      curve: Array<{
        tenor: string
        years: number
        current: number | null
        ago_1w: number | null
        ago_1m: number | null
        ago_1y: number | null
      }>
      credit_ladder: Array<{
        series_id: string
        tier: string
        bucket: string
        oas_bps: number
        oas_pct: number
        chg_1w_bps: number
        chg_1m_bps: number
        chg_1y_bps: number
        zscore_2y: number
        percentile_3y: number
        sparkline: number[]
      }>
      credit_ratios?: { hyg_to_ief: number | null; lqd_to_ief: number | null; hyg_to_lqd: number | null }
      history: Record<string, Array<{ date: string; value: number }>>
      credit_etfs: QuoteItem[]
    }>('/api/rates-credit/overview'),

  getCorporateBonds: (symbol: string, comparePeers?: string[], force = false) => {
    const params = new URLSearchParams()
    if (comparePeers !== undefined) params.set('compare', comparePeers.join(','))
    if (force) params.set('force', 'true')
    const qs = params.toString() ? `?${params.toString()}` : ''
    return requestJson<CorporateBondsComparisonPayload>(
      `/api/credit/corporate-bonds/${encodeURIComponent(symbol)}${qs}`,
      undefined,
      force ? 0 : 180_000,
      20_000
    )
  },

  // --- 24/7 CBOE + Yahoo LEAPS Options & Multi-Leg Strategy Architect ---
  getOptionsUniverse: () =>
    requestJson<{
      count: number
      items: Array<{ symbol: string; name: string; group: string }>
    }>('/api/options/universe', undefined, 3_600_000),

  getOptionsChain: (symbol: string, expiration?: string, force = false) => {
    const params = new URLSearchParams()
    if (expiration) params.set('expiration', expiration)
    if (force) params.set('force', 'true')
    const qs = params.toString() ? `?${params.toString()}` : ''
    return requestJson<{
      source?: string
      symbol: string
      spot: number
      spot_change?: number
      spot_change_pct?: number
      day_open?: number
      day_high?: number
      day_low?: number
      prev_close?: number
      expiration: string
      dte: number
      zero_gamma_flip?: number
      expected_move_dollars?: number
      expected_move_pct?: number
      available_expirations: string[]
      available_expirations_meta?: Array<{ expiration: string; dte: number; kind?: '0DTE' | 'WK' | 'MO' | 'LEAP' | string }>
      summary: {
        atm_iv_pct: number
        realized_vol_20d_pct: number
        variance_risk_premium_pct: number
        iv_rank_pct?: number
        iv_percentile_pct?: number
        iv_52w_low?: number
        iv_52w_high?: number
        iv_rank_source?: string
        iv_obs_count?: number
        put_call_oi_ratio: number
        total_call_oi: number
        total_put_oi: number
        call_wall_strike: number
        put_wall_strike: number
        net_gex_total_m: number
        gamma_regime: string
      }
      iv_surface?: Array<Record<string, string | number | null>>
      chain: Array<Record<string, number | null>>
      strike_profile: Array<{
        strike: number
        call_oi: number
        put_oi: number
        net_gex_m: number
        call_iv: number | null
        put_iv: number | null
      }>
    }>(`/api/options/cboe/${encodeURIComponent(symbol)}${qs}`, undefined, force ? 0 : 120_000, 24_000)
  },

  getOptionPresetLegs: (symbol: string, presetId: string, expiration?: string) => {
    const qs = new URLSearchParams({ preset_id: presetId })
    if (expiration) qs.set('expiration', expiration)
    return requestJson<{
      symbol: string
      spot: number
      expiration: string
      dte: number
      preset_id: string
      legs: OptionLegSpec[]
    }>(`/api/options/preset-legs/${encodeURIComponent(symbol)}?${qs.toString()}`)
  },

  analyzeOptionsStrategy: (payload: {
    symbol: string
    spot: number
    iv_shift_pct: number
    days_forward: number
    legs: OptionLegSpec[]
  }) =>
    requestJson<{
      symbol: string
      spot: number
      net_debit_credit: number
      cost_label: string
      max_profit: number | null
      max_loss: number | null
      breakevens: number[]
      pop_pct: number
      expected_value: number
      effective_leverage?: number
      greeks: { delta: number; gamma: number; theta_per_day: number; vega_per_1pct: number; rho_per_1pct?: number }
      payoff_curve: Array<{ price: number; expiration: number; t0: number; midpoint: number }>
    }>('/api/options/strategy-analyze', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  calculateThetaDecay: (payload: {
    symbol: string
    spot: number
    strike: number
    option_type: 'CALL' | 'PUT'
    action: 'BUY' | 'SELL'
    qty: number
    dte: number
    iv: number
    entry_premium?: number | null
    spot_shock_pct?: number
    iv_shock_pct?: number
  }) =>
    requestJson<{
      symbol: string
      option_type: 'CALL' | 'PUT'
      action: 'BUY' | 'SELL'
      qty: number
      strike: number
      eval_spot: number
      eval_iv_pct: number
      dte_total: number
      summary: {
        initial_model_price: number
        entry_premium: number
        expiration_price: number
        intrinsic_value: number
        initial_extrinsic_value: number
        day0_theta_per_share?: number
        day0_theta_dollars?: number
        total_theta_decay_per_share: number
        total_theta_decay_dollars: number
        avg_daily_theta_dollars: number
        peak_daily_theta_dollars: number
        peak_theta_day: number
        peak_theta_dte_left: number
        half_life_day: number | null
        half_life_dte_left: number | null
      }
      phases: Array<{
        phase: string
        day_range: string
        dte_range: string
        days: number
        decay_per_share: number
        decay_dollars: number
        avg_per_day_dollars: number
        pct_of_total_decay: number
      }>
      schedule: Array<{
        day: number
        date: string
        dte_remaining: number
        option_price: number
        intrinsic: number
        extrinsic: number
        time_value_remaining_pct: number
        daily_theta_bs: number
        daily_decay_per_share: number
        daily_decay_dollars: number
        cum_decay_per_share: number
        cum_decay_dollars: number
        position_pnl_dollars: number
        delta: number
        gamma: number
        vega: number
      }>
    }>('/api/options/theta-decay', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  getVolRegime: () =>
    requestJson<{
      regime: string
      ratio_vix_vix3m: number | null
      ratio_vix9d_vix: number | null
      vvix: number | null
      skew: number | null
      term_curve: Array<{ tenor: string; symbol: string; value: number | null }>
    }>('/api/derivatives/vol-regime'),

  // --- Standardized Equity Research, Consensus & Quant Valuation Models ---
  getFullEquityResearch: (symbol: string) =>
    requestJson<{
      profile: Record<string, string | number | null>
      statements: {
        annual: { income: StatementMatrix; balance: StatementMatrix; cashflow: StatementMatrix }
        quarterly: { income: StatementMatrix; balance: StatementMatrix; cashflow: StatementMatrix }
      }
      consensus: {
        price_targets: {
          current: number | null
          low: number | null
          mean: number | null
          median: number | null
          high: number | null
          upside_mean_pct: number | null
          analyst_count: number | null
          recommendation_key: string
          recommendation_mean: number | null
        }
        recommendations: Array<Record<string, string | number | null>>
        upgrades_downgrades: Array<Record<string, string | number | null>>
        earnings_estimate: Array<Record<string, string | number | null>>
        revenue_estimate: Array<Record<string, string | number | null>>
        eps_trend: Array<Record<string, string | number | null>>
        eps_revisions: Array<Record<string, string | number | null>>
        earnings_history: Array<Record<string, string | number | null>>
      }
    }>(`/api/equity/full-research/${encodeURIComponent(symbol)}`),

  getValuationModelSuite: (symbol: string, peers?: string) => {
    const qs = peers ? `?peers=${encodeURIComponent(peers)}` : ''
    return requestJson<{
      symbol: string
      dcf: DcfModelResult
      scores: {
        altman_z: { score: number; zone: string; components: Record<string, number> }
        piotroski_f: { score: number; max_score: number; rating: string; checklist: Array<{ criterion: string; passed: boolean }> }
        dupont_roe: { net_margin_pct: number; asset_turnover: number; financial_leverage: number; roe_pct: number }
        earnings_quality: { sloan_accrual_ratio_pct: number; status: string }
      }
      comps: {
        peers: Array<Record<string, string | number | boolean | null>>
        peer_medians: Record<string, number | null>
        implied_price_peer_fwd_pe: number | null
        implied_price_peer_ev_ebitda?: number | null
        implied_price_peer_ev_sales?: number | null
      }
      macro_betas: {
        observations?: number
        r_squared_pct: number
        annualized_alpha_pct?: number
        factors: Array<{
          factor_id: string
          label: string
          beta: number
          t_stat: number
          significant: boolean
          shock_scenario: string
          expected_stock_impact_pct: number
        }>
      }
    }>(`/api/equity/models/suite/${encodeURIComponent(symbol)}${qs}`)
  },

  runDcfModel: (symbol: string, overrides: Record<string, string | number | null | undefined>) =>
    requestJson<DcfModelResult>(`/api/equity/models/dcf/${encodeURIComponent(symbol)}`, {
      method: 'POST',
      body: JSON.stringify(overrides)
    }),

  runTandemValuationPipeline: (
    symbol: string,
    payload: {
      weight_dcf_perpetuity: number
      weight_dcf_exit_mult: number
      weight_comps_fwd_pe: number
      weight_comps_ev_ebitda: number
      weight_consensus_target: number
      chain_credit_beta_to_wacc: boolean
      chain_comps_to_dcf_exit: boolean
      chain_quality_to_margin: boolean
      real_yield_shock_bps: number
      hy_oas_shock_bps: number
      revenue_growth_pct?: number | null
      terminal_growth_pct?: number
    }
  ) =>
    requestJson<{
      symbol: string
      spot_price: number
      tandem_fair_value: number
      tandem_upside_pct: number
      model_dispersion_pct: number
      verdict: string
      effective_inputs: Record<string, number>
      chain_steps: Array<{ from_model: string; to_model: string; effect: string; detail: string }>
      models: Array<{
        id: string
        label: string
        implied_price: number
        low: number
        high: number
        raw_weight: number
        normalized_weight_pct: number
        upside_pct: number
      }>
      projections: Array<Record<string, string | number>>
    }>(`/api/equity/models/tandem/${encodeURIComponent(symbol)}`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  getCompanyFundamentals: (symbol: string) =>
    requestJson<{
      profile: Record<string, string | number | null>
      annual_statements: Array<Record<string, string | number | null>>
      quarterly_statements: Array<Record<string, string | number | null>>
    }>(`/api/fundamentals/company/${encodeURIComponent(symbol)}`),

  getSecFinancialStatements: (symbol: string, force = false) =>
    requestJson<{
      symbol: string
      source: 'SEC_EDGAR_XBRL' | 'YAHOO_FALLBACK' | 'UNAVAILABLE'
      cik: string | null
      entity_name: string
      sec_url: string
      history_stats?: {
        annual_count: number
        quarterly_count: number
        earliest_period: string | null
        latest_period: string | null
        available_years: number[]
      } | null
      profile: Record<string, string | number | null>
      statements: {
        annual: { income: StatementMatrix; balance: StatementMatrix; cashflow: StatementMatrix }
        quarterly: { income: StatementMatrix; balance: StatementMatrix; cashflow: StatementMatrix }
      }
    }>(`/api/financials/sec/${encodeURIComponent(symbol)}?force=${force}`, undefined, 300_000, 26_000),

  getSecFootnotes: (symbol: string, filingKind = '10-K', accession?: string, force = false) => {
    const qs = new URLSearchParams({ filing_kind: filingKind, force: String(force) })
    if (accession) qs.set('accession', accession)
    return requestJson<SecFootnotesBundle>(
      `/api/financials/sec/${encodeURIComponent(symbol)}/footnotes?${qs.toString()}`,
      undefined,
      force ? 0 : 120_000,
      40_000
    )
  },

  synthesizeSecFootnotes: (
    symbol: string,
    payload: { filing_kind?: string; accession?: string; force?: boolean; provider?: string } = {}
  ) =>
    requestJson<SecFootnotesBundle>(
      `/api/financials/sec/${encodeURIComponent(symbol)}/footnotes/synthesize`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      },
      0,
      90_000
    ),

  hydrateSecFootnotesCache: (
    symbol: string,
    payload: { cik: string; accession_number: string; intelligence: FootnoteIntelligencePayload }
  ) =>
    requestJson<{ status: string; symbol: string }>(
      `/api/financials/sec/${encodeURIComponent(symbol)}/footnotes/hydrate-cache`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      },
      0,
      8_000
    ),

  explainSecStatementRow: (
    symbol: string,
    payload: {
      row_key: string
      row_label?: string
      filing_kind?: string
      accession?: string
      force?: boolean
      provider?: string
    }
  ) =>
    requestJson<{
      row_key: string
      explanation: LineItemExplanation
      provider: string
      model: string
      cache_hit: string
    }>(
      `/api/financials/sec/${encodeURIComponent(symbol)}/footnotes/explain-row`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      },
      0,
      45_000
    ),

  getHistoricalRatios: (symbol: string, force = false) =>
    requestJson<{
      symbol: string
      name: string
      source: string
      dates: string[]
      prices: number[]
      families: Array<{ id: string; label: string; short: string; description: string }>
      catalog: Array<{
        id: string
        family: string
        label: string
        unit: string
        formula: string
        higher_is_better: boolean
      }>
      series: Record<string, Array<number | null>>
    }>(`/api/equity/ratios/${encodeURIComponent(symbol)}?force=${force}`, undefined, 300_000, 26_000),

  getSp500EarningsCalendar: (year?: number, month?: number, force = false) => {
    const qs = new URLSearchParams()
    if (year) qs.set('year', String(year))
    if (month) qs.set('month', String(month))
    if (force) qs.set('force', 'true')
    return requestJson<{
      year: number
      month: number
      month_label: string
      start_date: string
      end_date: string
      grid_start?: string
      grid_end?: string
      source: string
      sources_used?: string[]
      sp500_universe_size: number
      total_events: number
      grid_total_events?: number
      bmo_count: number
      amc_count: number
      beat_count?: number
      miss_count?: number
      met_count?: number
      upcoming_count?: number
      us_count?: number
      ca_count?: number
      busiest_date: string | null
      busiest_count: number
      sectors: string[]
      days: Record<
        string,
        Array<{
          symbol: string
          display_symbol?: string
          us_symbol?: string
          name: string
          sector: string
          country?: 'US' | 'CA'
          is_sp500?: boolean
          date: string
          time: 'BMO' | 'AMC' | 'TBD'
          outcome?: 'BEAT' | 'MISS' | 'MET' | 'UPCOMING'
          eps_estimate: number | null
          eps_actual: number | null
          eps_surprise_pct?: number | null
          revenue_estimate_m: number | null
          revenue_actual_m?: number | null
          market_cap_b?: number | null
          fiscal_quarter: string
          source?: string
          logo_url: string
          logo_fallback_url: string
        }>
      >
      events: Array<{
        symbol: string
        display_symbol?: string
        us_symbol?: string
        name: string
        sector: string
        country?: 'US' | 'CA'
        is_sp500?: boolean
        date: string
        time: 'BMO' | 'AMC' | 'TBD'
        outcome?: 'BEAT' | 'MISS' | 'MET' | 'UPCOMING'
        eps_estimate: number | null
        eps_actual: number | null
        eps_surprise_pct?: number | null
        revenue_estimate_m: number | null
        revenue_actual_m?: number | null
        market_cap_b?: number | null
        fiscal_quarter: string
        source?: string
        logo_url: string
        logo_fallback_url: string
      }>
    }>(`/api/earnings/sp500-calendar?${qs.toString()}`, undefined, 300_000, 28_000)
  },

  getMaDesk: () =>
    requestJson<{
      sec_filings: Array<{
        accession_no: string
        filed_ts: string
        cik: string
        ticker: string
        company_name: string
        form_type: string
        deal_category: string
        headline: string
        filing_url: string
      }>
      arb_deals: Array<{
        deal_id: string
        target_ticker: string
        target_name: string
        target_price: number | null
        acquirer_ticker: string
        acquirer_name: string
        acquirer_price: number | null
        deal_type: string
        cash_per_share: number
        stock_ratio: number
        implied_offer_price: number
        gross_spread_pct: number | null
        annualized_irr_pct: number | null
        days_to_close: number
        announced_date: string
        expected_close_date: string
        status: string
        notes: string
      }>
    }>('/api/fundamentals/ma'),

  upsertArbDeal: (payload: Record<string, unknown>) =>
    requestJson<{ arb_deals: Array<Record<string, unknown>> }>('/api/fundamentals/ma/deals', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // --- News Intelligence & Tone ---
  getNewsFeed: (symbol?: string, category?: string) => {
    const qs = new URLSearchParams()
    if (symbol) qs.set('symbol', symbol)
    if (category && category !== 'ALL') qs.set('category', category)
    return requestJson<{
      metrics?: {
        total: number
        sources: number
        bullish: number
        bearish: number
        neutral: number
        tone_score: number
      }
      regime?: {
        quadrant: string
        growth_pmi: number
        inflation_cpi_yoy: number
        hy_oas_bps: number
        desk_note: string
      }
      items: Array<{
        item_id: string
        published_ts: string
        source: string
        headline: string
        summary: string
        url: string
        tickers: string[]
        tags: string[]
        sentiment: string
      }>
    }>(`/api/news/feed?${qs.toString()}`)
  },

  getResearchNotes: (symbol?: string) => {
    const qs = symbol ? `?symbol=${encodeURIComponent(symbol)}` : ''
    return requestJson<{
      notes: Array<{
        note_id: string
        created_ts: string
        symbol: string
        anchor_ts: string | null
        title: string
        body_md: string
      }>
    }>(`/api/news/notes${qs}`)
  },

  addResearchNote: (payload: { symbol: string; title: string; body_md: string; anchor_ts?: string }) =>
    requestJson<{ note: Record<string, string | null> }>('/api/news/notes', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // --- Portfolio & Risk ---
  getPortfolioDashboard: (force = false) =>
    requestJson<PortfolioDashboardPayload>(`/api/portfolio/dashboard${force ? '?force=true' : ''}`),

  addPortfolioTransaction: async (payload: {
    symbol: string
    tx_type: 'BUY' | 'SELL'
    qty: number
    price: number
    tx_date?: string
    sector?: string
    notes?: string
  }) => {
    const res = await requestJson<PortfolioDashboardPayload>('/api/portfolio/transactions', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
    schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
    return res
  },

  updatePortfolioPosition: async (
    symbol: string,
    payload: { qty: number; avg_cost: number; sector?: string; notes?: string }
  ) => {
    const res = await requestJson<PortfolioDashboardPayload>(`/api/portfolio/positions/${encodeURIComponent(symbol)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    })
    schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
    return res
  },

  deletePortfolioPosition: async (symbol: string) => {
    const res = await requestJson<PortfolioDashboardPayload>(`/api/portfolio/positions/${encodeURIComponent(symbol)}`, {
      method: 'DELETE'
    })
    schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
    return res
  },

  deletePortfolioTransaction: async (txId: string) => {
    const res = await requestJson<PortfolioDashboardPayload>(`/api/portfolio/transactions/${encodeURIComponent(txId)}`, {
      method: 'DELETE'
    })
    schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
    return res
  },

  clearPortfolio: async () => {
    const res = await requestJson<PortfolioDashboardPayload>('/api/portfolio/clear', {
      method: 'POST'
    })
    schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
    return res
  },

  // --- Backtest & Causal Overlay ---
  getBacktestMetadata: () =>
    requestJson<{
      overlay_layers: Array<{ id: string; label: string; group: string; color: string }>
      builder_sources: Array<{ id: string; label: string; group: string }>
      strategy_templates: Array<{ template_id: string; title: string; description: string; spec: VisualStrategySpec }>
      event_presets: Array<{ id: string; label: string; category: string; description: string }>
      saved_strategies: Array<{ strategy_id: string; name: string; target_symbol: string; spec: VisualStrategySpec }>
    }>('/api/backtest/metadata'),

  getCausalOverlay: (payload: {
    base_symbol: string
    timeframe?: string
    layer_ids: string[]
    start_ts?: string
    end_ts?: string
  }) =>
    requestJson<{
      symbol: string
      timeframe: string
      bars: OhlcvBar[]
      tracks: OverlayTrack[]
      events: ChartEventPin[]
    }>(
      '/api/backtest/causal-overlay',
      {
        method: 'POST',
        body: JSON.stringify(payload)
      },
      120_000
    ),

  explainPriceMove: (payload: { symbol: string; start_ts: string; end_ts: string }) =>
    requestJson<{
      symbol: string
      start_date: string
      end_date: string
      bars_count: number
      return_pct: number
      max_drawdown_in_window_pct: number
      narrative: string
      factors: Array<{
        domain: string
        factor: string
        start_val: number
        end_val: number
        change: number
        unit: string
        zscore_2y: number | null
        early_warning: string | null
        impact_score: number
      }>
      catalysts: Array<{ date: string; category: string; title: string; detail: string }>
      error?: string
    }>('/api/backtest/explain-window', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  runVisualBacktest: (spec: VisualStrategySpec) =>
    requestJson<{
      strategy_name: string
      target_symbol: string
      benchmark_symbol: string
      start_date: string
      end_date: string
      metrics: Record<string, number>
      equity_curve: Array<{ time: number; strategy: number; benchmark: number; drawdown_pct: number }>
      trades: Array<{
        trade_id: number
        entry_date: string
        entry_time: number
        entry_price: number
        exit_date: string
        exit_time: number
        exit_price: number
        return_pct: number
        pnl: number
        status: string
      }>
      chart_markers: Array<{ time: number; type: 'BUY' | 'SELL'; price: number; label: string }>
    }>('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify(spec)
    }),

  getEventStudy: (symbol: string, eventType: string, preBars = 10, postBars = 30) =>
    requestJson<{
      symbol: string
      event_type: string
      count: number
      stats: Record<string, number>
      aggregate_cone: Array<{ offset: number; mean: number; median: number; p25: number; p75: number }>
      occurrences: Array<{
        event_date: string
        label: string
        t_plus_5_pct: number
        t_plus_10_pct: number
        t_plus_end_pct: number
        series: Array<{ offset: number; cum_return_pct: number }>
      }>
    }>(
      `/api/backtest/event-study?symbol=${encodeURIComponent(symbol)}&event_type=${encodeURIComponent(eventType)}&pre_bars=${preBars}&post_bars=${postBars}`
    ),

  // --- Tool-Grounded AI Analyst ---
  runAiAnalyst: (payload: {
    prompt: string
    symbol: string
    workflow?: 'CHAT' | 'EQUITY_BRIEF' | 'MACRO_REGIME' | 'OPTIONS_CHECK'
    provider?: 'AUTO' | 'GEMINI' | 'ANTHROPIC' | 'OPENAI' | 'GROQ' | 'OLLAMA' | 'QUANT_LOCAL'
    model?: string
  }) =>
    requestJson<{
      provider: string
      model: string
      symbol: string
      tools_used: string[]
      answer_md: string
    }>('/api/ai/analyze', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  connectQuoteStream: (onSnapshot: (quotes: QuoteItem[]) => void): (() => void) => {
    let closed = false
    let ws: WebSocket | null = null

    const connect = (): void => {
      if (closed) return
      try {
        const conn = getGatewayConnection()
        const qs = new URLSearchParams()
        if (conn.inviteToken) qs.set('token', conn.inviteToken)
        qs.set('version', getGatewayRequestHeaders()['X-OpenTerminal-Version'] || '')
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        ws = new WebSocket(`${getActiveWsBase()}/ws/quotes${suffix}`)
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data as string) as { type?: string; quotes?: QuoteItem[] }
            if (msg.type === 'QUOTE_SNAPSHOT' && Array.isArray(msg.quotes)) {
              onSnapshot(msg.quotes)
            }
          } catch {
            // ignore
          }
        }
        ws.onclose = () => {
          if (!closed) setTimeout(connect, 4000)
        }
      } catch {
        if (!closed) setTimeout(connect, 5000)
      }
    }
    connect()

    return () => {
      closed = true
      ws?.close()
    }
  }
}
