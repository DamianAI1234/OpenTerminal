import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Columns2, ExternalLink, Search, Sparkles } from 'lucide-react'
import { AccountAuthOverlay } from './components/AccountAuthOverlay'
import { GatewayGateOverlay } from './components/GatewayGateOverlay'
import { GlobalTickerTape } from './components/GlobalTickerTape'
import { ProfileAvatarMenu } from './components/ProfileAvatarMenu'
import {
  evaluateRequiredKeys,
  RequiredKeysOnboardingOverlay
} from './components/RequiredKeysOnboardingOverlay'
import { clearClientCaches, GatewayStatusResponse, KeysVaultResponse, terminalApi } from './lib/api'
import {
  CLIENT_APP_VERSION,
  GatewayGateEvent,
  getActiveApiBase,
  isCloudGatewayTarget,
  subscribeGatewayConnection,
  subscribeGatewayGate
} from './lib/gatewayConfig'
import {
  CloudReleasePolicy,
  CloudUserProfile,
  ensureValidSession,
  fetchCloudProfile,
  fetchCloudReleasePolicy,
  getStoredProfileSummary,
  getStoredSession,
  isSupabaseConfigured,
  subscribeCloudAccount
} from './lib/supabaseAccount'
import { checkRemoteUpdateManifest, isVersionOlderThan, RemoteReleaseManifest } from './lib/updateManifest'
import {
  getCommandSuggestions,
  isBareSymbolQuery,
  ModuleMnemonic,
  normalizeTickerInput,
  parseBloombergCommand
} from './lib/commandParser'
import { ColorLinkGroup, linkGroupBus } from './lib/linkGroupBus'
import {
  getCachedPreferences,
  getRecentSearches,
  getTickerTapePrefs,
  hydratePreferencesFromDisk,
  recordRecentSearch,
  subscribePreferences,
  updatePreferences
} from './lib/preferences'
import { AiAnalystWorkspace, AiWorkflowKind, PendingAiPrompt } from './modules/AiAnalystWorkspace'
import { BacktestCausalDesk } from './modules/BacktestCausalDesk'
import { CreditRatesWorkspace } from './modules/CreditRatesWorkspace'
import { EarningsCalendarWorkspace } from './modules/EarningsCalendarWorkspace'
import { EquityResearchWorkspace } from './modules/EquityResearchWorkspace'
import { FedMacroDesk } from './modules/FedMacroDesk'
import { FinancialAnalysisWorkspace } from './modules/FinancialAnalysisWorkspace'
import { MarketsHubWorkspace } from './modules/MarketsHubWorkspace'
import { NewsIntelWorkspace } from './modules/NewsIntelWorkspace'
import { NewsSystemDesk } from './modules/NewsSystemDesk'
import { OptionsStrategyWorkspace } from './modules/OptionsStrategyWorkspace'
import { PortfolioRiskWorkspace } from './modules/PortfolioRiskWorkspace'
import { RatiosAnalysisWorkspace } from './modules/RatiosAnalysisWorkspace'
import { SettingsHubWorkspace } from './modules/SettingsHubWorkspace'
import { ValuationModelSubTab, ValuationModelsWorkspace } from './modules/ValuationModelsWorkspace'

type WorkspaceTabId =
  | 'MARKETS'
  | 'CHARTS'
  | 'FINANCIALS'
  | 'RATIOS'
  | 'MODELS'
  | 'EARNINGS'
  | 'CREDIT'
  | 'OPTIONS'
  | 'MACRO'
  | 'NEWS'
  | 'PORTFOLIO'
  | 'BACKTEST'

const PRIMARY_WORKSPACES: Array<{ id: WorkspaceTabId; label: string }> = [
  { id: 'MARKETS', label: 'Markets' },
  { id: 'CHARTS', label: 'Charts' },
  { id: 'FINANCIALS', label: 'Financial Analysis' },
  { id: 'RATIOS', label: 'Ratios' },
  { id: 'MODELS', label: 'Valuation Models' },
  { id: 'EARNINGS', label: 'Earnings Calendar' },
  { id: 'CREDIT', label: 'Credit & Rates' },
  { id: 'OPTIONS', label: 'Options Lab' },
  { id: 'MACRO', label: 'Macro & Fed' },
  { id: 'NEWS', label: 'News & Consensus' },
  { id: 'PORTFOLIO', label: 'Portfolio' },
  { id: 'BACKTEST', label: 'Backtest Lab' }
]

const COMPANY_AWARE_TABS = new Set<WorkspaceTabId>([
  'CHARTS',
  'FINANCIALS',
  'RATIOS',
  'MODELS',
  'CREDIT',
  'OPTIONS',
  'NEWS',
  'BACKTEST'
])
const LINK_CYCLE: ColorLinkGroup[] = ['AMBER', 'BLUE', 'GREEN', 'PURPLE', 'NONE']

function mnemonicToWorkspace(m: ModuleMnemonic): WorkspaceTabId {
  switch (m) {
    case 'GP':
      return 'CHARTS'
    case 'WEI':
      return 'MARKETS'
    case 'FA':
      return 'FINANCIALS'
    case 'RATIOS':
      return 'RATIOS'
    case 'VAL':
    case 'MA':
      return 'MODELS'
    case 'EARN':
      return 'EARNINGS'
    case 'YCRV':
    case 'CRDT':
      return 'CREDIT'
    case 'OMON':
    case 'VOL':
      return 'OPTIONS'
    case 'FOMC':
    case 'ECO':
    case 'CYCLE':
      return 'MACRO'
    case 'TOP':
    case 'CN':
    case 'CONS':
      return 'NEWS'
    case 'OVRL':
    case 'BT':
    case 'EVNT':
      return 'BACKTEST'
    case 'PORT':
      return 'PORTFOLIO'
    default:
      return 'MARKETS'
  }
}

function formatWorldClocks(now: Date): string {
  const fmt = (tz: string): string =>
    now.toLocaleTimeString('en-US', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' })
  return `NY ${fmt('America/New_York')} · LON ${fmt('Europe/London')} · TOK ${fmt('Asia/Tokyo')}`
}

/** Isolated 1s clock so ticking seconds never re-renders the entire OpenTerminal workspace tree. */
const HeaderClock: React.FC = React.memo(() => {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return (
    <span className="muted">
      {now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }).toUpperCase()}{' '}
      {now.toLocaleTimeString('en-US', { hour12: false })}
    </span>
  )
})

const FooterWorldClock: React.FC = React.memo(() => {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000)
    return () => window.clearInterval(id)
  }, [])
  return (
    <span className="muted" style={{ whiteSpace: 'nowrap' }}>
      {formatWorldClocks(now)}
    </span>
  )
})

export const App: React.FC = () => {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const isPopout = urlParams.get('mode') === 'popout'
  const initialPrefs = useMemo(() => (isPopout ? {} : getCachedPreferences()), [isPopout])
  const userInteractedRef = useRef(false)

  const [activeTab, setActiveTab] = useState<WorkspaceTabId>(() => {
    const rawM = urlParams.get('mnemonic')
    if (rawM === 'EQUITY') return 'CHARTS'
    if (rawM && PRIMARY_WORKSPACES.some((w) => w.id === rawM)) return rawM as WorkspaceTabId
    const savedTab = initialPrefs.activeTab === 'EQUITY' ? 'CHARTS' : initialPrefs.activeTab
    if (savedTab && PRIMARY_WORKSPACES.some((w) => w.id === savedTab)) return savedTab as WorkspaceTabId
    return 'MARKETS'
  })
  const activeTabRef = useRef<WorkspaceTabId>(activeTab)
  activeTabRef.current = activeTab
  // Keep visited tabs mounted (hidden via display:none) so cycling across tabs is 0ms & preserves chart/scroll state
  const [visitedTabs, setVisitedTabs] = useState<WorkspaceTabId[]>(() => [activeTab])
  const [secondaryTab, setSecondaryTab] = useState<WorkspaceTabId>(() => {
    const savedSec = initialPrefs.secondaryTab
    if (savedSec && PRIMARY_WORKSPACES.some((w) => w.id === savedSec)) return savedSec as WorkspaceTabId
    return 'CHARTS'
  })
  const [splitMode, setSplitMode] = useState(() => !isPopout && Boolean(initialPrefs.splitMode))
  const [aiChatOpen, setAiChatOpen] = useState<boolean>(() => urlParams.get('mnemonic') === 'AI')
  const [aiChatMounted, setAiChatMounted] = useState<boolean>(() => urlParams.get('mnemonic') === 'AI')
  const [aiChatWide, setAiChatWide] = useState(false)
  const [symbol, setSymbol] = useState<string>(() => urlParams.get('symbol') || initialPrefs.symbol || 'NVDA')
  const [linkGroup, setLinkGroup] = useState<ColorLinkGroup>(() => {
    const raw = (urlParams.get('linkGroup') as ColorLinkGroup) || initialPrefs.linkGroup
    return raw && LINK_CYCLE.includes(raw) ? raw : 'AMBER'
  })

  const [modelsSubMode, setModelsSubMode] = useState<ValuationModelSubTab>('TANDEM')
  const [newsSubMode, setNewsSubMode] = useState<'WIRE' | 'CONSENSUS'>('WIRE')
  const [backtestSubMode, setBacktestSubMode] = useState<'OVRL' | 'BT' | 'EVNT'>('OVRL')
  const [macroSubMode, setMacroSubMode] = useState<'FOMC' | 'ECO' | 'CYCLE'>('FOMC')
  const [subModeNonce, setSubModeNonce] = useState(0)
  const [pendingAiPrompt, setPendingAiPrompt] = useState<PendingAiPrompt | null>(null)
  const aiPromptSeqRef = useRef(0)

  const [cmdText, setCmdText] = useState('')
  const [cmdOpen, setCmdOpen] = useState(false)
  const [cmdHighlightIdx, setCmdHighlightIdx] = useState(-1)
  const [recentSearches, setRecentSearches] = useState<string[]>(() => getRecentSearches(initialPrefs))
  const [symbolUniverse, setSymbolUniverse] = useState<Array<{ symbol: string; name: string; group: string }>>([])
  const [engineOnline, setEngineOnline] = useState(true)
  const [gatewayGate, setGatewayGate] = useState<Exclude<GatewayGateEvent, { kind: 'CLEAR' }> | null>(null)
  const [gatewayInfo, setGatewayInfo] = useState<GatewayStatusResponse | null>(null)
  const [vaultSnapshot, setVaultSnapshot] = useState<KeysVaultResponse | null>(null)
  const [remoteManifest, setRemoteManifest] = useState<RemoteReleaseManifest | null>(null)
  const [cloudRelease, setCloudRelease] = useState<CloudReleasePolicy | null>(null)
  const [cloudSignedIn, setCloudSignedIn] = useState<boolean>(() => Boolean(getStoredSession()))
  const [cloudProfile, setCloudProfile] = useState<CloudUserProfile | null>(() => getStoredProfileSummary())
  const [profileScreenOpen, setProfileScreenOpen] = useState(false)
  const gatewayBootedRef = useRef(false)
  const [tapeHidden, setTapeHidden] = useState<boolean>(() => getTickerTapePrefs().hidden)
  const [footerWire, setFooterWire] = useState(
    'OpenTerminal v2.17 Ready — macOS Touch ID Unlock, 1-Click Auto-Updater, Business & Credit Cycles & Live SEC Bonds'
  )
  const cmdInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    return subscribePreferences((prefs) => {
      setTapeHidden(getTickerTapePrefs(prefs).hidden)
      setRecentSearches(getRecentSearches(prefs))
    })
  }, [])

  // Load 515+ S&P 500 + major index universe once so the single top search bar matches ticker AND company name
  useEffect(() => {
    let mounted = true
    terminalApi
      .getOptionsUniverse()
      .then((res) => {
        if (mounted && Array.isArray(res.items)) setSymbolUniverse(res.items)
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])

  // Hydrate permanent disk preferences (~/.config/open-terminal/preferences.json) so updates never reset layouts
  useEffect(() => {
    let mounted = true
    hydratePreferencesFromDisk().then((prefs) => {
      if (!mounted || isPopout || userInteractedRef.current) return
      if (!urlParams.get('mnemonic') && prefs.activeTab) {
        const mapped = prefs.activeTab === 'EQUITY' ? 'CHARTS' : prefs.activeTab
        if (PRIMARY_WORKSPACES.some((w) => w.id === mapped)) {
          const tab = mapped as WorkspaceTabId
          setActiveTab(tab)
          setVisitedTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]))
        }
      }
      if (prefs.secondaryTab && PRIMARY_WORKSPACES.some((w) => w.id === prefs.secondaryTab)) {
        setSecondaryTab(prefs.secondaryTab as WorkspaceTabId)
      }
      if (typeof prefs.splitMode === 'boolean') {
        setSplitMode(prefs.splitMode)
      }
      if (!urlParams.get('symbol') && prefs.symbol) {
        setSymbol(prefs.symbol)
      }
      if (!urlParams.get('linkGroup') && prefs.linkGroup && LINK_CYCLE.includes(prefs.linkGroup)) {
        setLinkGroup(prefs.linkGroup)
      }
    })
    return () => {
      mounted = false
    }
  }, [isPopout, urlParams])

  const activateTab = (tab: WorkspaceTabId): void => {
    userInteractedRef.current = true
    setProfileScreenOpen(false)
    setActiveTab(tab)
    setVisitedTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]))
    if (!isPopout) updatePreferences({ activeTab: tab })
  }

  const cycleMainTab = (delta: -1 | 1): void => {
    const curIdx = PRIMARY_WORKSPACES.findIndex((w) => w.id === activeTabRef.current)
    const baseIdx = curIdx >= 0 ? curIdx : 0
    const nextIdx = (baseIdx + delta + PRIMARY_WORKSPACES.length) % PRIMARY_WORKSPACES.length
    activateTab(PRIMARY_WORKSPACES[nextIdx].id)
  }

  const verifyGatewayAccess = async (): Promise<void> => {
    // 1. Refresh Supabase account session & profile (checks is_admin & cloud sync state)
    let activeProfile = getStoredProfileSummary()
    if (isSupabaseConfigured()) {
      const sess = await ensureValidSession()
      setCloudSignedIn(Boolean(sess))
      if (sess) {
        try {
          const prof = await fetchCloudProfile(sess)
          if (prof) {
            activeProfile = prof
            setCloudProfile(prof)
          }
        } catch {
          // offline: keep cached profile summary
        }
      } else {
        activeProfile = null
        setCloudProfile(null)
      }
    }

    // 2. Check Supabase Global Forced-Update Policy (admins bypass self-lockout so Owner Dev Mode stays reachable)
    const sbPolicy = await fetchCloudReleasePolicy(Boolean(activeProfile?.is_admin))
    if (sbPolicy) setCloudRelease(sbPolicy)

    // 3. Also check optional GitHub Release Manifest (if configured)
    const manifest = await checkRemoteUpdateManifest()
    if (manifest) setRemoteManifest(manifest)

    try {
      const st = await terminalApi.getGatewayStatus()
      setGatewayInfo(st)
      setEngineOnline(true)
      gatewayBootedRef.current = true
      if (st.gateway_mode && st.update_required && st.role !== 'admin') {
        setGatewayGate({
          kind: 'UPDATE_REQUIRED',
          currentVersion: CLIENT_APP_VERSION,
          minRequiredVersion: st.min_required_version,
          latestVersion: st.latest_version,
          downloadUrl: st.download_url,
          releaseNotes: st.release_notes,
          keyRevision: st.key_revision
        })
      } else if (st.gateway_mode && (st.auth_required || st.token_revoked || !st.authenticated)) {
        setGatewayGate({
          kind: 'AUTH_REQUIRED',
          revoked: st.token_revoked,
          detail: st.token_revoked
            ? 'This invite code has been revoked by the terminal administrator.'
            : 'Enter your invite code to unlock the OpenTerminal Cloud Gateway.'
        })
      } else {
        // Fetch local key vault to enforce Mandatory Startup API Key Gate in standalone/local mode
        if (!st.gateway_mode) {
          try {
            const kv = await terminalApi.getKeysStatus()
            setVaultSnapshot(kv)
          } catch {
            // engine may still be warming up; retried on next tick
          }
        }
        const sbOutdated = Boolean(
          sbPolicy?.min_required_version &&
            !activeProfile?.is_admin &&
            isVersionOlderThan(CLIENT_APP_VERSION, sbPolicy.min_required_version)
        )
        const ghOutdated = Boolean(
          manifest?.min_required_version && isVersionOlderThan(CLIENT_APP_VERSION, manifest.min_required_version)
        )
        if (!sbOutdated && !ghOutdated) {
          setGatewayGate(null)
        }
      }
    } catch {
      if (isCloudGatewayTarget(getActiveApiBase())) {
        setEngineOnline(false)
      }
    }
  }

  // Subscribe to reactive 426 Force-Update, Auth & Supabase Account changes + poll policy
  useEffect(() => {
    const unsubGate = subscribeGatewayGate((ev) => {
      if (ev.kind === 'CLEAR') {
        setGatewayGate(null)
      } else {
        setGatewayGate(ev)
      }
    })
    const unsubConn = subscribeGatewayConnection(() => {
      clearClientCaches()
      void verifyGatewayAccess()
    })
    const unsubAcct = subscribeCloudAccount((prof) => {
      setCloudProfile(prof)
      setCloudSignedIn(Boolean(getStoredSession()))
      // Immediately re-evaluate forced-update lockout whenever account signs out or switches
      if (!prof) {
        void fetchCloudReleasePolicy(false).then((pol) => {
          if (pol) setCloudRelease(pol)
        })
      }
    })
    const onFocus = (): void => {
      void verifyGatewayAccess()
    }
    window.addEventListener('focus', onFocus)
    void verifyGatewayAccess()
    // Fast boot retry while embedded local Python engine is spinning up
    const bootRetry = window.setInterval(() => {
      if (!gatewayBootedRef.current) {
        void verifyGatewayAccess()
      }
    }, 2_500)
    const policyTimer = window.setInterval(() => {
      void verifyGatewayAccess()
    }, 30_000)
    return () => {
      unsubGate()
      unsubConn()
      unsubAcct()
      window.removeEventListener('focus', onFocus)
      window.clearInterval(bootRetry)
      window.clearInterval(policyTimer)
    }
  }, [])

  // Engine Health Check + Auto-Retry While Booting + Breaking Headline Footer
  useEffect(() => {
    let mounted = true
    const checkHealth = (): void => {
      terminalApi
        .health()
        .then(() => {
          if (mounted) setEngineOnline(true)
        })
        .catch(() => {
          if (mounted) setEngineOnline(false)
        })
    }
    checkHealth()
    const healthPoll = window.setInterval(checkHealth, 12000)

    const wireTimer = window.setTimeout(() => {
      terminalApi
        .getNewsFeed(undefined, 'ALL')
        .then((res) => {
          if (mounted && res.items.length > 0) {
            const top = res.items
              .slice(0, 4)
              .map((i) => `[${i.source.toUpperCase()}] ${i.headline}`)
              .join('   ///   ')
            setFooterWire(top)
          }
        })
        .catch(() => {})
    }, 1500)

    return () => {
      mounted = false
      window.clearInterval(healthPoll)
      window.clearTimeout(wireTimer)
    }
  }, [])

  // Keep local link-group seed synced to current active ticker without broadcasting
  useEffect(() => {
    if (linkGroup !== 'NONE') {
      linkGroupBus.seedLocalSymbol(linkGroup, symbol)
    }
  }, [linkGroup, symbol])

  // Multi-Monitor Color Link Group Sync (only update active symbol when a payload explicitly carries a symbol!)
  useEffect(() => {
    return linkGroupBus.subscribe((grp, _state, payload) => {
      if (linkGroup === grp && payload.symbol) {
        setSymbol(payload.symbol)
      }
    })
  }, [linkGroup])

  const gatewayGateRef = useRef(gatewayGate)
  gatewayGateRef.current = gatewayGate

  // Electron main-process Command+Option+Left/Right (⌘⌥←/→) tab cycling (works even inside TradingView iframes!)
  useEffect(() => {
    if (isPopout || !window.terminalBridge?.onCycleTab) return
    return window.terminalBridge.onCycleTab((delta) => {
      if (gatewayGateRef.current) return
      cycleMainTab(delta)
    })
  }, [isPopout])

  // Global Cmd+K / '/' / Escape / Cmd+Option+Left|Right Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      // Browser fallback when running outside Electron (Electron handles this via before-input-event)
      if (!window.terminalBridge?.onCycleTab && !isPopout && e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          if (!gatewayGateRef.current) cycleMainTab(-1)
          return
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          if (!gatewayGateRef.current) cycleMainTab(1)
          return
        }
      }
      const tag = (e.target as HTMLElement)?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        cmdInputRef.current?.focus()
        setCmdOpen(true)
      } else if (!inInput && e.key === '/') {
        e.preventDefault()
        cmdInputRef.current?.focus()
        setCmdOpen(true)
      } else if (e.key === 'Escape') {
        setCmdOpen((open) => {
          if (open) return false
          setAiChatOpen((chatOpen) => {
            if (chatOpen) return false
            setProfileScreenOpen(false)
            return false
          })
          return false
        })
        cmdInputRef.current?.blur()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isPopout])

  const updateActiveSymbol = (
    rawSym: string,
    opts?: { recordRecent?: boolean; promoteIfExists?: boolean }
  ): void => {
    userInteractedRef.current = true
    const clean = normalizeTickerInput(rawSym)
    if (!clean) return
    setSymbol(clean)
    if (!isPopout) {
      updatePreferences({ symbol: clean })
      if (opts?.recordRecent !== false) {
        setRecentSearches(recordRecentSearch(clean, opts?.promoteIfExists ?? true))
      }
    }
    if (linkGroup !== 'NONE') {
      linkGroupBus.publish({ groupId: linkGroup, symbol: clean })
    }
  }

  const selectCompanyFromTopSearch = (sym: string): void => {
    updateActiveSymbol(sym, { recordRecent: true, promoteIfExists: true })
    if (!COMPANY_AWARE_TABS.has(activeTab)) {
      activateTab('CHARTS')
    }
    setCmdText('')
    setCmdOpen(false)
    setCmdHighlightIdx(-1)
  }

  const runCommand = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed) return

    // Single-token company name/ticker search (no mnemonic) keeps you right in your active company workspace!
    if (isBareSymbolQuery(trimmed)) {
      const upper = trimmed.toUpperCase()
      const exactTicker = symbolUniverse.find((u) => u.symbol === upper)
      if (exactTicker) {
        selectCompanyFromTopSearch(exactTicker.symbol)
        return
      }
      // Resolve well-known company name queries like "APPLE", "NVIDIA", "MICROSOFT" to their ticker
      if (upper.length >= 3 && !/[.=^/-]/.test(upper)) {
        const nameHit = symbolUniverse.find((u) => {
          const nm = u.name.toUpperCase()
          return nm === upper || nm.startsWith(`${upper} `) || nm.startsWith(`${upper}.`) || nm.startsWith(`${upper},`)
        })
        if (nameHit) {
          selectCompanyFromTopSearch(nameHit.symbol)
          return
        }
      }
      selectCompanyFromTopSearch(normalizeTickerInput(upper))
      return
    }

    // Multi-word company name match (e.g. "BANK OF AMERICA", "ELI LILLY") when neither word is a mnemonic
    const parsed = parseBloombergCommand(trimmed, symbol)
    if (!parsed) return
    if (parsed.symbol) updateActiveSymbol(parsed.symbol, { recordRecent: true, promoteIfExists: true })
    if (parsed.mnemonic === 'FOMC' || parsed.mnemonic === 'ECO' || parsed.mnemonic === 'CYCLE') {
      setMacroSubMode(parsed.mnemonic)
    }
    if (parsed.mnemonic === 'OVRL' || parsed.mnemonic === 'BT' || parsed.mnemonic === 'EVNT') {
      setBacktestSubMode(parsed.mnemonic)
    }
    if (parsed.mnemonic === 'MA') setModelsSubMode('MA')
    if (parsed.mnemonic === 'VAL') setModelsSubMode('TANDEM')
    if (parsed.mnemonic === 'CONS') setNewsSubMode('CONSENSUS')
    if (parsed.mnemonic === 'TOP' || parsed.mnemonic === 'CN') setNewsSubMode('WIRE')
    if (parsed.mnemonic === 'AI') {
      setAiChatMounted(true)
      setAiChatOpen(true)
      setCmdText('')
      setCmdOpen(false)
      setCmdHighlightIdx(-1)
      return
    }
    if (parsed.mnemonic === 'KEYS') {
      setProfileScreenOpen(true)
      setCmdText('')
      setCmdOpen(false)
      setCmdHighlightIdx(-1)
      return
    }
    setSubModeNonce((n) => n + 1)
    activateTab(mnemonicToWorkspace(parsed.mnemonic))
    setCmdText('')
    setCmdOpen(false)
    setCmdHighlightIdx(-1)
  }

  const openAiChat = (): void => {
    setAiChatMounted(true)
    setAiChatOpen(true)
  }

  const toggleAiChat = (): void => {
    setAiChatMounted(true)
    setAiChatOpen((v) => !v)
  }

  const launchAiBrief = (sym: string, promptText: string, workflow: AiWorkflowKind = 'EQUITY_BRIEF'): void => {
    updateActiveSymbol(sym)
    setPendingAiPrompt({ id: ++aiPromptSeqRef.current, prompt: promptText, workflow })
    openAiChat()
  }

  const popOutActiveWorkspace = (): void => {
    if (window.terminalBridge?.popOutPanel) {
      window.terminalBridge.popOutPanel({
        panelId: `pop-${activeTab}-${Date.now()}`,
        mnemonic: activeTab,
        symbol,
        linkGroup
      })
    } else {
      const qs = new URLSearchParams({
        mode: 'popout',
        panelId: `pop-${activeTab}`,
        mnemonic: activeTab,
        symbol,
        linkGroup
      })
      window.open(`${window.location.pathname}?${qs.toString()}`, '_blank', 'width=1320,height=860')
    }
  }

  const renderWorkspace = (tabId: WorkspaceTabId, isVisible: boolean): React.ReactNode => {
    switch (tabId) {
      case 'MARKETS':
        return (
          <MarketsHubWorkspace
            symbol={symbol}
            isActive={isVisible}
            onSelectSymbol={updateActiveSymbol}
            onOpenEquityResearch={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
            onOpenCausalOverlay={(sym) => {
              updateActiveSymbol(sym)
              setBacktestSubMode('OVRL')
              setSubModeNonce((n) => n + 1)
              activateTab('BACKTEST')
            }}
          />
        )
      case 'CHARTS':
        return (
          <EquityResearchWorkspace
            symbol={symbol}
            isActive={isVisible}
            onChangeSymbol={updateActiveSymbol}
            onAskAiAnalyst={launchAiBrief}
            onOpenOptionsLab={(sym) => {
              updateActiveSymbol(sym)
              activateTab('OPTIONS')
            }}
            onOpenFinancials={(sym) => {
              updateActiveSymbol(sym)
              activateTab('FINANCIALS')
            }}
            onOpenRatios={(sym) => {
              updateActiveSymbol(sym)
              activateTab('RATIOS')
            }}
            onOpenValuationModels={(sym) => {
              updateActiveSymbol(sym)
              setModelsSubMode('TANDEM')
              setSubModeNonce((n) => n + 1)
              activateTab('MODELS')
            }}
            onOpenWallStConsensus={(sym) => {
              updateActiveSymbol(sym)
              setNewsSubMode('CONSENSUS')
              setSubModeNonce((n) => n + 1)
              activateTab('NEWS')
            }}
            onOpenCausalOverlay={(sym) => {
              updateActiveSymbol(sym)
              setBacktestSubMode('OVRL')
              setSubModeNonce((n) => n + 1)
              activateTab('BACKTEST')
            }}
          />
        )
      case 'FINANCIALS':
        return (
          <FinancialAnalysisWorkspace
            symbol={symbol}
            isActive={isVisible}
            onOpenRatios={(sym) => {
              updateActiveSymbol(sym)
              activateTab('RATIOS')
            }}
            onOpenValuationModels={(sym) => {
              updateActiveSymbol(sym)
              setModelsSubMode('TANDEM')
              setSubModeNonce((n) => n + 1)
              activateTab('MODELS')
            }}
            onAskAiAnalyst={launchAiBrief}
          />
        )
      case 'RATIOS':
        return (
          <RatiosAnalysisWorkspace
            symbol={symbol}
            isActive={isVisible}
            onOpenCharts={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
            onOpenFinancials={(sym) => {
              updateActiveSymbol(sym)
              activateTab('FINANCIALS')
            }}
            onAskAiAnalyst={launchAiBrief}
          />
        )
      case 'MODELS':
        return (
          <ValuationModelsWorkspace
            symbol={symbol}
            isActive={isVisible}
            initialSubTab={modelsSubMode}
            subModeNonce={subModeNonce}
            onChangeSymbol={updateActiveSymbol}
            onOpenCharts={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
            onOpenFinancials={(sym) => {
              updateActiveSymbol(sym)
              activateTab('FINANCIALS')
            }}
            onAskAiAnalyst={launchAiBrief}
          />
        )
      case 'EARNINGS':
        return (
          <EarningsCalendarWorkspace
            isActive={isVisible}
            onOpenCharts={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
            onOpenFinancials={(sym) => {
              updateActiveSymbol(sym)
              activateTab('FINANCIALS')
            }}
            onOpenModels={(sym) => {
              updateActiveSymbol(sym)
              setModelsSubMode('TANDEM')
              setSubModeNonce((n) => n + 1)
              activateTab('MODELS')
            }}
            onOpenOptions={(sym) => {
              updateActiveSymbol(sym)
              activateTab('OPTIONS')
            }}
            onOpenConsensus={(sym) => {
              updateActiveSymbol(sym)
              setNewsSubMode('CONSENSUS')
              setSubModeNonce((n) => n + 1)
              activateTab('NEWS')
            }}
          />
        )
      case 'CREDIT':
        return (
          <CreditRatesWorkspace
            symbol={symbol}
            isActive={isVisible}
            onChangeSymbol={updateActiveSymbol}
            onOpenSymbolChart={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
            onOpenCausalOverlay={(sym) => {
              updateActiveSymbol(sym)
              setBacktestSubMode('OVRL')
              setSubModeNonce((n) => n + 1)
              activateTab('BACKTEST')
            }}
          />
        )
      case 'OPTIONS':
        return (
          <OptionsStrategyWorkspace
            symbol={symbol}
            isActive={isVisible}
            onChangeSymbol={updateActiveSymbol}
            onOpenCausalOverlay={(sym) => {
              updateActiveSymbol(sym)
              setBacktestSubMode('OVRL')
              setSubModeNonce((n) => n + 1)
              activateTab('BACKTEST')
            }}
          />
        )
      case 'MACRO':
        return (
          <div style={{ padding: 10 }}>
            <FedMacroDesk
              mode={macroSubMode}
              subModeNonce={subModeNonce}
              isActive={isVisible}
              onOpenSymbolChart={(sym) => {
                updateActiveSymbol(sym)
                activateTab('CHARTS')
              }}
              onNavigateModule={(m, sym) => {
                if (sym) updateActiveSymbol(sym)
                if (m === 'EVNT' || m === 'OVRL' || m === 'BT') {
                  setBacktestSubMode(m)
                  setSubModeNonce((n) => n + 1)
                  activateTab('BACKTEST')
                }
              }}
            />
          </div>
        )
      case 'NEWS':
        return (
          <NewsIntelWorkspace
            symbol={symbol}
            isActive={isVisible}
            initialSection={newsSubMode}
            subModeNonce={subModeNonce}
            onAskAiMacroBrief={(p, wf) => launchAiBrief(symbol, p, wf || 'MACRO_REGIME')}
            onOpenValuationModels={(sym) => {
              updateActiveSymbol(sym)
              setModelsSubMode('TANDEM')
              setSubModeNonce((n) => n + 1)
              activateTab('MODELS')
            }}
          />
        )
      case 'PORTFOLIO':
        return (
          <PortfolioRiskWorkspace
            isActive={isVisible}
            onOpenEquityResearch={(sym) => {
              updateActiveSymbol(sym)
              activateTab('CHARTS')
            }}
          />
        )
      case 'BACKTEST':
        return (
          <div style={{ padding: 8 }}>
            <BacktestCausalDesk
              mode={backtestSubMode}
              subModeNonce={subModeNonce}
              symbol={symbol}
              isActive={isVisible}
              onChangeSymbol={updateActiveSymbol}
              onCrosshairSync={(ts) => {
                if (linkGroup !== 'NONE') {
                  linkGroupBus.publish({ groupId: linkGroup, crosshairTime: ts })
                }
              }}
            />
          </div>
        )
      default:
        return null
    }
  }

  const topSearchItems = useMemo(() => {
    const q = cmdText.trim().toUpperCase()
    const items: Array<{
      key: string
      kind: 'COMPANY' | 'COMMAND'
      primary: string
      label: string
      badge: string
      actionValue: string
    }> = []

    if (q && !q.includes(' ') && symbolUniverse.length > 0) {
      const exactOrPrefix: typeof symbolUniverse = []
      const contains: typeof symbolUniverse = []
      for (const u of symbolUniverse) {
        const symU = u.symbol.toUpperCase()
        const nameU = u.name.toUpperCase()
        if (symU === q || symU.startsWith(q) || nameU.startsWith(q)) {
          exactOrPrefix.push(u)
        } else if (symU.includes(q) || nameU.includes(q)) {
          contains.push(u)
        }
      }
      const companyHits = [...exactOrPrefix, ...contains].slice(0, 6)
      for (const u of companyHits) {
        items.push({
          key: `co:${u.symbol}`,
          kind: 'COMPANY',
          primary: u.symbol,
          label: u.name,
          badge: u.group,
          actionValue: u.symbol
        })
      }
    } else if (q.includes(' ') && symbolUniverse.length > 0) {
      // Multi-word company name match (e.g. "bank of america", "eli lilly")
      const nameHits = symbolUniverse.filter((u) => u.name.toUpperCase().includes(q)).slice(0, 4)
      for (const u of nameHits) {
        items.push({
          key: `co:${u.symbol}`,
          kind: 'COMPANY',
          primary: u.symbol,
          label: u.name,
          badge: u.group,
          actionValue: u.symbol
        })
      }
    }

    const cmdSugs = getCommandSuggestions(cmdText, symbol).slice(0, items.length > 0 ? 5 : 10)
    for (const s of cmdSugs) {
      items.push({
        key: `cmd:${s.command}`,
        kind: 'COMMAND',
        primary: s.command,
        label: s.label,
        badge: s.category,
        actionValue: s.command
      })
    }
    return items
  }, [cmdText, symbol, symbolUniverse])

  return (
    <div className="terminal-shell">
      {/* Row 1: OLED Top System Bar — SINGLE PRIMARY COMPANY & COMMAND SEARCH PILL */}
      <header className={`sys-top-bar ${!window.terminalBridge ? 'no-traffic-pad' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span className="brand-mark">OPEN TERMINAL</span>
          <span style={{ color: 'rgba(255,255,255,0.2)', fontSize: 11 }}>·</span>
          <span className="live-pill">
            <span className={`live-dot ${engineOnline ? '' : 'offline'}`} />
            {engineOnline ? 'LIVE' : 'OFFLINE'}
          </span>
        </div>

        <div className="command-input-wrap">
          <form
            className="command-input-box"
            onSubmit={(e) => {
              e.preventDefault()
              if (cmdOpen && cmdHighlightIdx >= 0 && cmdHighlightIdx < topSearchItems.length) {
                const picked = topSearchItems[cmdHighlightIdx]
                if (picked.kind === 'COMPANY') selectCompanyFromTopSearch(picked.actionValue)
                else runCommand(picked.actionValue)
                return
              }
              runCommand(cmdText)
            }}
          >
            <Search size={13} style={{ color: '#94a3b8', flexShrink: 0 }} />
            <input
              ref={cmdInputRef}
              className="command-input"
              placeholder={`Search company, ticker, command, or ask AI... (${symbol})`}
              value={cmdText}
              onFocus={() => setCmdOpen(true)}
              onBlur={() => setTimeout(() => setCmdOpen(false), 160)}
              onChange={(e) => {
                setCmdText(e.target.value)
                setCmdOpen(true)
                setCmdHighlightIdx(-1)
              }}
              onKeyDown={(e) => {
                if (!cmdOpen || topSearchItems.length === 0) return
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setCmdHighlightIdx((i) => (i + 1) % topSearchItems.length)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setCmdHighlightIdx((i) => (i <= 0 ? topSearchItems.length - 1 : i - 1))
                }
              }}
            />
            {cmdText.trim() ? (
              <button type="submit" className="go-btn">
                GO
              </button>
            ) : (
              <span className="kbd-hint-pill">⌘K</span>
            )}
          </form>

          {cmdOpen && topSearchItems.length > 0 && (
            <div className="command-dropdown">
              {topSearchItems.map((s, idx) => (
                <div
                  key={s.key}
                  className="command-suggestion-row"
                  style={idx === cmdHighlightIdx ? { background: 'rgba(255, 255, 255, 0.065)' } : undefined}
                  onMouseEnter={() => setCmdHighlightIdx(idx)}
                  onMouseDown={() => {
                    if (s.kind === 'COMPANY') selectCompanyFromTopSearch(s.actionValue)
                    else runCommand(s.actionValue)
                  }}
                >
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span
                      className={`mono ${s.kind === 'COMPANY' ? 'pos' : 'cyan'}`}
                      style={{ fontWeight: 700, marginRight: 10 }}
                    >
                      {s.primary}
                    </span>
                    <span style={{ color: '#e2e8f0' }}>{s.label}</span>
                  </div>
                  <span className={`badge ${s.kind === 'COMPANY' ? 'badge-green' : 'badge-cyan'}`}>{s.badge}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mono" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10.5 }}>
          <HeaderClock />
          {!isPopout && (
            <>
              <button
                className={`terminal-btn ${splitMode ? 'active' : ''}`}
                title="Toggle Side-by-Side Dual Workspace Split"
                onClick={() => {
                  userInteractedRef.current = true
                  setSplitMode((v) => {
                    const next = !v
                    if (!isPopout) updatePreferences({ splitMode: next })
                    return next
                  })
                }}
              >
                <Columns2 size={12} />
                Split
              </button>
              <button
                className={`ai-glow-btn ${aiChatOpen ? 'open' : ''}`}
                title="Toggle Tool-Grounded AI Financial Analyst Drawer"
                onClick={toggleAiChat}
              >
                <Sparkles size={12} style={{ color: '#a78bfa' }} />
                AI Chat
              </button>
              <button
                className="terminal-btn"
                title="Pop Out Active Workspace to Secondary Monitor"
                onClick={popOutActiveWorkspace}
              >
                <ExternalLink size={12} />
                Pop Out
              </button>
              <ProfileAvatarMenu
                profile={cloudProfile}
                signedIn={cloudSignedIn}
                isActive={profileScreenOpen}
                onOpenProfile={() => setProfileScreenOpen((v) => !v)}
                onRequestSignIn={() => {
                  setProfileScreenOpen(false)
                  setCloudSignedIn(false)
                }}
              />
            </>
          )}
        </div>
      </header>

      {/* Row 2: Fincept Primary Horizontal Workspace Bar */}
      <nav className="workspace-nav-bar">
        <div className="nav-tabs-row">
          {PRIMARY_WORKSPACES.map((ws) => (
            <button
              key={ws.id}
              className={`ws-nav-tab ${activeTab === ws.id && !profileScreenOpen ? 'active' : ''}`}
              title={`${ws.label} (Cycle tabs: ⌘⌥← / ⌘⌥→)`}
              onClick={() => activateTab(ws.id)}
            >
              {ws.label}
            </button>
          ))}
        </div>

        {splitMode && !isPopout && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            <span className="mono muted" style={{ fontSize: 10 }}>
              RIGHT PANE:
            </span>
            <select
              className="select-dark"
              value={secondaryTab}
              onChange={(e) => {
                userInteractedRef.current = true
                const next = e.target.value as WorkspaceTabId
                setSecondaryTab(next)
                if (!isPopout) updatePreferences({ secondaryTab: next })
              }}
            >
              {PRIMARY_WORKSPACES.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </nav>

      {/* Row 2.5: Global Award-Winning Right-to-Left Scrolling Live Ticker Tape (Across All Tabs) */}
      <GlobalTickerTape
        activeSymbol={symbol}
        onSelectSymbol={updateActiveSymbol}
        onOpenChart={(sym) => {
          updateActiveSymbol(sym)
          activateTab('CHARTS')
        }}
      />

      {/* Row 3: Active Ticker Pill + Last 5 Recent Searches Strip */}
      <div className="context-sub-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="active-sym-pill"
            title="Active security — click or press ⌘K to search another company in the top bar"
            onClick={() => {
              cmdInputRef.current?.focus()
              setCmdOpen(true)
            }}
          >
            <span style={{ fontSize: 8 }}>●</span>
            ACTIVE: {symbol}
          </button>
          <span className="mono muted" style={{ fontSize: 9.5, marginLeft: 4 }}>
            RECENT:
          </span>
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto' }}>
            {recentSearches.slice(0, 5).map((tk) => (
              <button
                key={tk}
                className={`terminal-btn mono ${symbol === tk ? 'active' : ''}`}
                style={{ padding: '2px 8px', fontSize: 10 }}
                title={`Switch active company to ${tk}`}
                onClick={() => updateActiveSymbol(tk, { recordRecent: true, promoteIfExists: false })}
              >
                {tk}
              </button>
            ))}
          </div>
        </div>

        <div className="mono muted" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 10 }}>
          {tapeHidden && (
            <button
              type="button"
              className="terminal-btn cyan-active"
              style={{ padding: '1px 6px', fontSize: 9.5 }}
              onClick={() => updatePreferences({ tickerTapePrefs: { ...getTickerTapePrefs(), hidden: false } })}
            >
              ▶ SHOW LIVE TAPE
            </button>
          )}
          <span>TRADINGVIEW + CBOE + FRED + SEC EDGAR</span>
        </div>
      </div>

      {/* Main Workspace Viewport (Unified Profile & Settings Screen + Keep-Alive Dashboard Tabs) */}
      <main className="workspace-main">
        {profileScreenOpen && !isPopout && (
          <div style={{ flex: 1, height: '100%', minHeight: 0, overflow: 'auto', background: '#09090b' }}>
            <SettingsHubWorkspace
              isActive={true}
              profile={cloudProfile}
              signedIn={cloudSignedIn}
              onBack={() => setProfileScreenOpen(false)}
              onRequestSignIn={() => {
                setProfileScreenOpen(false)
                setCloudSignedIn(false)
              }}
              onProfileChanged={(next) => {
                setCloudProfile(next)
                if (!next) setCloudSignedIn(false)
              }}
            />
          </div>
        )}
        <div
          className={splitMode && !isPopout ? 'split-grid-2' : undefined}
          style={{
            display: profileScreenOpen && !isPopout ? 'none' : undefined,
            ...(!splitMode || isPopout ? { flex: 1, height: '100%', minHeight: 0 } : {})
          }}
        >
          <div style={{ height: '100%', minHeight: 0, overflow: 'hidden', background: 'var(--bg-void)' }}>
            {visitedTabs.map((tabId) => (
              <div
                key={tabId}
                style={{
                  display: activeTab === tabId ? 'block' : 'none',
                  height: '100%',
                  minHeight: 0,
                  overflow: 'auto'
                }}
              >
                {renderWorkspace(tabId, activeTab === tabId && !profileScreenOpen)}
              </div>
            ))}
          </div>
          {splitMode && !isPopout && (
            <div style={{ overflow: 'auto', minHeight: 0, background: 'var(--bg-void)' }}>
              {renderWorkspace(secondaryTab, !profileScreenOpen)}
            </div>
          )}
        </div>

        {/* Docked Slide-Over AI Financial Analyst Drawer (Kept Mounted Once Opened so Chat History Persists) */}
        {aiChatMounted && (
          <aside
            className={`ai-chat-drawer ${aiChatWide ? 'wide' : ''}`}
            style={{ display: aiChatOpen ? 'flex' : 'none' }}
          >
            <AiAnalystWorkspace
              symbol={symbol}
              initialPrompt={pendingAiPrompt}
              onClearInitialPrompt={() => setPendingAiPrompt(null)}
              isWide={aiChatWide}
              onToggleWide={() => setAiChatWide((w) => !w)}
              onClose={() => setAiChatOpen(false)}
            />
          </aside>
        )}
      </main>

      {/* Bottom Institutional Status & Breaking Wire Footer */}
      <footer className="terminal-footer">
        <span style={{ color: 'var(--amber)', fontWeight: 700 }}>
          v{CLIENT_APP_VERSION} // OPEN TERMINAL
          {cloudProfile ? (
            <span style={{ color: cloudProfile.is_admin ? '#fbbf24' : '#2ee8a5', marginLeft: 8 }}>
              · {cloudProfile.first_name || cloudProfile.email}
              {cloudProfile.is_admin ? ' [DEV OWNER]' : ' · CLOUD SYNCED'}
            </span>
          ) : gatewayInfo?.gateway_mode ? (
            <span style={{ color: gatewayInfo.role === 'admin' ? '#2ee8a5' : '#38bdf8', marginLeft: 8 }}>
              · CLOUD {gatewayInfo.role === 'admin' ? 'ADMIN' : 'SYNCED'} (REV #{gatewayInfo.key_revision})
            </span>
          ) : null}
        </span>
        <span className="wire-marquee">{footerWire}</span>
        <FooterWorldClock />
      </footer>

      {/* Priority 1: Un-Bypassable Forced-Update Lockout Gate */}
      {gatewayGate && (
        <GatewayGateOverlay
          gate={gatewayGate}
          onUnlocked={() => {
            setGatewayGate(null)
            clearClientCaches()
            void verifyGatewayAccess()
            window.location.reload()
          }}
          onRecheck={verifyGatewayAccess}
        />
      )}

      {/* Priority 2: Supabase User Account Sign-Up / Sign-In (Syncs Encrypted Keys, Layouts & Portfolio Across Macs) */}
      {!gatewayGate && !isPopout && !gatewayInfo?.gateway_mode && isSupabaseConfigured() && !cloudSignedIn && (
        <AccountAuthOverlay
          onAuthenticated={({ profile, vault, summaryText }) => {
            setCloudProfile(profile)
            setCloudSignedIn(true)
            if (vault) setVaultSnapshot(vault)
            setFooterWire(summaryText)
            void verifyGatewayAccess()
          }}
        />
      )}

      {/* Priority 3: Mandatory Startup API Key Gate (Free Full Pack — Auto-Skipped Once Account Keys Sync) */}
      {!gatewayGate &&
        !isPopout &&
        !gatewayInfo?.gateway_mode &&
        (!isSupabaseConfigured() || cloudSignedIn) &&
        vaultSnapshot &&
        !evaluateRequiredKeys(
          vaultSnapshot,
          cloudRelease?.required_keys || remoteManifest?.required_keys,
          cloudRelease?.required_ai_any_of || remoteManifest?.required_ai_any_of
        ).complete && (
          <RequiredKeysOnboardingOverlay
            vault={vaultSnapshot}
            overrideRequiredKeys={cloudRelease?.required_keys || remoteManifest?.required_keys}
            overrideAiAnyOf={cloudRelease?.required_ai_any_of || remoteManifest?.required_ai_any_of}
            onVaultUpdated={(nextVault) => {
              setVaultSnapshot(nextVault)
            }}
          />
        )}
    </div>
  )
}
