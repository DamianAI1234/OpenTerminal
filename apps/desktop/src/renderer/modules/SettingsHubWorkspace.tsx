import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Fingerprint,
  KeyRound,
  LogOut,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Sparkles,
  Trash2,
  User,
  X
} from 'lucide-react'
import { WorkspaceErrorBanner } from '../components/WorkspaceErrorBanner'
import {
  clearClientCaches,
  GatewayAdminOverview,
  GatewayStatusResponse,
  KeysVaultResponse,
  terminalApi
} from '../lib/api'
import {
  CLIENT_APP_VERSION,
  emitGatewayGate,
  getGatewayConnection,
  isCloudGatewayTarget,
  LOCAL_ENGINE_URL,
  resetToLocalEngine,
  setGatewayConnection
} from '../lib/gatewayConfig'
import {
  getCachedPreferences,
  getTickerTapePrefs,
  replaceLocalPreferencesFromCloud,
  subscribePreferences,
  TickerTapePrefs,
  updatePreferences
} from '../lib/preferences'
import {
  buildAutoSecUserAgent,
  CloudReleasePolicy,
  CloudUserProfile,
  fetchCloudReleasePolicy,
  getLocalAvatarUrl,
  getStoredProfileSummary,
  hasCachedVaultEncryptionKey,
  publishCloudReleasePolicy,
  pushKeysToSupabaseCloud,
  schedulePushPortfolioToCloud,
  schedulePushPreferencesToCloud,
  signOutSupabase,
  subscribeCloudAccount,
  unlockAndSyncVaultWithPassword,
  updateUserAvatar,
  updateUserProfileName
} from '../lib/supabaseAccount'
import { isVersionOlderThan } from '../lib/updateManifest'

interface GitHubReleaseOption {
  version: string
  tag: string
  publishedAt: string
  notes: string
  dmgUrl: string
  onGitHub: boolean
}

const GITHUB_RELEASES_API = 'https://api.github.com/repos/DamianAI1234/OpenTerminal/releases?per_page=15'

function compareSemverDesc(a: string, b: string): number {
  if (a === b) return 0
  return isVersionOlderThan(a, b) ? 1 : -1
}

function fmtShortDate(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

type SettingsSection = 'HUB' | 'PROFILE' | 'API_KEYS' | 'PROVIDERS' | 'DEV_MODE'
type KeyCategoryTab = 'ALL' | 'REQUIRED' | 'DATA' | 'AI'

interface SettingsHubWorkspaceProps {
  isActive?: boolean
  profile: CloudUserProfile | null
  signedIn: boolean
  onBack: () => void
  onRequestSignIn: () => void
  onProfileChanged: (next: CloudUserProfile | null) => void
}

const NON_SECRET_FIELDS = new Set(['SEC_USER_AGENT', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL'])
const DEFAULT_GITHUB_DMG_URL =
  'https://github.com/DamianAI1234/OpenTerminal/releases/latest/download/OpenTerminal-arm64.dmg'

async function resizeImageFileToAvatarDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read image file'))
    reader.readAsDataURL(file)
  })

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('Invalid image file'))
    el.src = rawUrl
  })

  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return rawUrl

  const minSide = Math.min(img.width, img.height)
  const sx = (img.width - minSide) / 2
  const sy = (img.height - minSide) / 2
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size)

  const webp = canvas.toDataURL('image/webp', 0.88)
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.88)
}

function getInitials(profile: CloudUserProfile | null): string {
  if (!profile) return 'OT'
  const f = (profile.first_name || '').trim()
  const l = (profile.last_name || '').trim()
  if (f && l) return `${f[0]}${l[0]}`.toUpperCase()
  if (f) return f.slice(0, 2).toUpperCase()
  const em = (profile.email || '').trim()
  return em ? em.slice(0, 2).toUpperCase() : 'OT'
}

export const SettingsHubWorkspace: React.FC<SettingsHubWorkspaceProps> = ({
  isActive = true,
  profile: externalProfile,
  signedIn,
  onBack,
  onRequestSignIn,
  onProfileChanged
}) => {
  const [section, setSection] = useState<SettingsSection>('HUB')

  // Profile, Avatar & Touch ID state
  const [cloudProfile, setCloudProfile] = useState<CloudUserProfile | null>(
    () => externalProfile || getStoredProfileSummary()
  )
  const [localAvatar, setLocalAvatar] = useState<string | null>(
    () => externalProfile?.avatar_url || getLocalAvatarUrl()
  )
  const [firstName, setFirstName] = useState(externalProfile?.first_name || '')
  const [lastName, setLastName] = useState(externalProfile?.last_name || '')
  const [vaultPwd, setVaultPwd] = useState('')
  const [touchIdPwd, setTouchIdPwd] = useState('')
  const [bioStatus, setBioStatus] = useState<{
    supported: boolean
    touchIdAvailable: boolean
    encryptionAvailable: boolean
    hasSavedCredentials: boolean
    savedEmail: string | null
  } | null>(null)
  const [profileBusy, setProfileBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Vault & Provider Health
  const [vault, setVault] = useState<KeysVaultResponse | null>(null)
  const [vaultError, setVaultError] = useState('')
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [keySearch, setKeySearch] = useState('')
  const [keyTab, setKeyTab] = useState<KeyCategoryTab>('ALL')
  const [savingKeys, setSavingKeys] = useState(false)

  // Workspace Preferences
  const [tapePrefs, setTapePrefs] = useState<TickerTapePrefs>(() => getTickerTapePrefs())

  // Owner Dev Publisher (auto-selects currently running latest version + GitHub release dropdown)
  const [cloudPolicy, setCloudPolicy] = useState<CloudReleasePolicy | null>(null)
  const [ghReleases, setGhReleases] = useState<GitHubReleaseOption[]>([])
  const [devVersion, setDevVersion] = useState(CLIENT_APP_VERSION)
  const [customVersionMode, setCustomVersionMode] = useState(false)
  const [devMinOverride, setDevMinOverride] = useState('')
  const [devDownloadUrl, setDevDownloadUrl] = useState(DEFAULT_GITHUB_DMG_URL)
  const [devNotes, setDevNotes] = useState('')
  const [notesTouched, setNotesTouched] = useState(false)
  const [devReqKeys, setDevReqKeys] = useState<string[]>([
    'FRED_API_KEY',
    'FINNHUB_API_KEY',
    'FMP_API_KEY',
    'ALPHA_VANTAGE_API_KEY',
    'MASSIVE_API_KEY',
    'NOAA_API_KEY',
    'SEC_USER_AGENT'
  ])
  const [showDevAdvanced, setShowDevAdvanced] = useState(false)
  const [devBusy, setDevBusy] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)

  // Optional Advanced Self-Hosted Gateway (collapsed inside Data Providers)
  const initialConn = getGatewayConnection()
  const [connUrl, setConnUrl] = useState(initialConn.serverUrl)
  const [connToken, setConnToken] = useState(initialConn.inviteToken)
  const [gwStatus, setGwStatus] = useState<GatewayStatusResponse | null>(null)
  const [adminOverview, setAdminOverview] = useState<GatewayAdminOverview | null>(null)
  const [showAdvancedGateway, setShowAdvancedGateway] = useState(false)
  const [newInviteLabel, setNewInviteLabel] = useState('')
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<{ label: string; token: string } | null>(null)
  const [copiedToken, setCopiedToken] = useState(false)
  const [gwBusy, setGwBusy] = useState(false)

  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null)

  const showToast = (text: string, isError = false): void => {
    setToast({ text, isError })
  }

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 5000)
    return () => window.clearTimeout(t)
  }, [toast])

  useEffect(() => {
    setCloudProfile(externalProfile)
    if (externalProfile) {
      setFirstName(externalProfile.first_name || '')
      setLastName(externalProfile.last_name || '')
      if (externalProfile.avatar_url !== undefined) setLocalAvatar(externalProfile.avatar_url || null)
    }
  }, [externalProfile])

  useEffect(() => {
    const unsubAcct = subscribeCloudAccount((prof) => {
      setCloudProfile(prof)
      if (prof) {
        setFirstName(prof.first_name || '')
        setLastName(prof.last_name || '')
        if (prof.avatar_url !== undefined) setLocalAvatar(prof.avatar_url || null)
      }
    })
    const unsubPrefs = subscribePreferences((prefs) => setTapePrefs(getTickerTapePrefs(prefs)))
    return () => {
      unsubAcct()
      unsubPrefs()
    }
  }, [])

  // Esc navigates back: Sub-page -> Settings Hub -> Dashboard
  useEffect(() => {
    if (!isActive) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (section !== 'HUB') {
        e.stopPropagation()
        setSection('HUB')
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isActive, section])

  const loadAll = (): void => {
    setVaultError('')
    terminalApi
      .getKeysStatus()
      .then((res) => {
        setVault(res)
        setVaultError('')
      })
      .catch((err) => {
        setVaultError(err instanceof Error ? err.message : 'Unable to reach local OpenTerminal engine')
      })

    terminalApi
      .getGatewayStatus()
      .then((st) => {
        setGwStatus(st)
        if (!st.gateway_mode || st.role === 'admin') {
          terminalApi
            .getGatewayAdminOverview()
            .then(setAdminOverview)
            .catch(() => {})
        } else {
          setAdminOverview(null)
        }
      })
      .catch(() => {})

    fetchCloudReleasePolicy(true)
      .then((pol) => {
        if (!pol) return
        setCloudPolicy(pol)
        if (Array.isArray(pol.required_keys) && pol.required_keys.length > 0) {
          setDevReqKeys(pol.required_keys)
        }
        // Keep currently running version auto-selected (never revert to an older pushed version!)
        setDevNotes((prev) => prev || pol.release_notes || '')
      })
      .catch(() => {})

    // Fetch published GitHub Releases so the Owner can pick any release from a dropdown (auto-defaults to latest)
    fetch(GITHUB_RELEASES_API, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: unknown) => {
        if (!Array.isArray(rows)) return
        const parsed: GitHubReleaseOption[] = []
        for (const item of rows) {
          if (!item || typeof item !== 'object') continue
          const r = item as {
            tag_name?: string
            published_at?: string
            body?: string
            draft?: boolean
            assets?: Array<{ name?: string; browser_download_url?: string }>
          }
          if (r.draft || !r.tag_name) continue
          const ver = String(r.tag_name).trim().replace(/^[vV]/, '')
          if (!ver) continue
          const dmgAsset = (r.assets || []).find((a) => String(a.name || '').toLowerCase().endsWith('.dmg'))
          parsed.push({
            version: ver,
            tag: r.tag_name,
            publishedAt: r.published_at || '',
            notes: (r.body || '').trim(),
            dmgUrl: dmgAsset?.browser_download_url || DEFAULT_GITHUB_DMG_URL,
            onGitHub: true
          })
        }
        setGhReleases(parsed)
        // Auto-select latest release notes for the currently running version if user hasn't typed custom notes
        const matchingCurrent = parsed.find((x) => x.version === CLIENT_APP_VERSION) || parsed[0]
        if (matchingCurrent) {
          const newest = isVersionOlderThan(CLIENT_APP_VERSION, matchingCurrent.version)
            ? matchingCurrent.version
            : CLIENT_APP_VERSION
          setDevVersion(newest)
          setDevDownloadUrl(DEFAULT_GITHUB_DMG_URL)
          if (!notesTouched && matchingCurrent.notes) {
            setDevNotes(matchingCurrent.notes)
          }
        }
      })
      .catch(() => {})

    window.terminalBridge?.biometric?.getStatus().then(setBioStatus).catch(() => {})
  }

  useEffect(() => {
    if (!isActive) return
    loadAll()
  }, [isActive])

  const openUrl = (url: string): void => {
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const updateTape = (patch: Partial<TickerTapePrefs>): void => {
    const next = { ...tapePrefs, ...patch }
    setTapePrefs(next)
    updatePreferences({ tickerTapePrefs: next })
  }

  const handleSyncAccount = async (): Promise<void> => {
    setSyncBusy(true)
    try {
      const keysOk = await pushKeysToSupabaseCloud(async () => (await terminalApi.exportKeysForSync()).keys)
      schedulePushPreferencesToCloud(getCachedPreferences() as Record<string, unknown>)
      schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
      showToast(
        keysOk
          ? 'Account synced — API keys, layouts, watchlist & portfolio backed up.'
          : 'Synced layouts & portfolio. Unlock your vault once in Profile to sync encrypted API keys.'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Sync failed', true)
    } finally {
      setSyncBusy(false)
    }
  }

  // --- Profile Handlers ---

  const handleFileChange = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = ev.target.files?.[0]
    ev.target.value = ''
    if (!file) return
    setProfileBusy(true)
    try {
      const dataUrl = await resizeImageFileToAvatarDataUrl(file)
      setLocalAvatar(dataUrl)
      const updated = await updateUserAvatar(dataUrl)
      if (updated) onProfileChanged(updated)
      showToast('Profile picture updated and synced to your account.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update photo', true)
    } finally {
      setProfileBusy(false)
    }
  }

  const handleRemoveAvatar = async (): Promise<void> => {
    setProfileBusy(true)
    try {
      setLocalAvatar(null)
      const updated = await updateUserAvatar(null)
      if (updated) onProfileChanged(updated)
      showToast('Profile picture reset to initials.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove photo', true)
    } finally {
      setProfileBusy(false)
    }
  }

  const handleSaveName = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!firstName.trim() || !lastName.trim()) {
      showToast('Enter both your first name and last name.', true)
      return
    }
    setProfileBusy(true)
    try {
      const updated = await updateUserProfileName(firstName, lastName)
      if (updated) onProfileChanged(updated)
      if (cloudProfile?.email) {
        const secHdr = buildAutoSecUserAgent(firstName, lastName, cloudProfile.email)
        await terminalApi.updateKeys({ SEC_USER_AGENT: secHdr }).catch(() => {})
      }
      showToast('Profile saved & SEC EDGAR identity updated.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save profile', true)
    } finally {
      setProfileBusy(false)
    }
  }

  const handleUnlockAndBackup = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!vaultPwd.trim()) return
    setProfileBusy(true)
    try {
      const res = await unlockAndSyncVaultWithPassword(vaultPwd, {
        exportLocalKeys: async () => (await terminalApi.exportKeysForSync()).keys,
        applyLocalKeys: async (keys) => terminalApi.updateKeys(keys),
        getLocalPrefs: () => getCachedPreferences() as Record<string, unknown>,
        applyLocalPrefs: (prefs) => replaceLocalPreferencesFromCloud(prefs),
        exportLocalPortfolio: () => terminalApi.exportPortfolioState(),
        restoreLocalPortfolio: (portfolio) => terminalApi.restorePortfolioState(portfolio)
      })
      const savedPwd = vaultPwd
      setVaultPwd('')
      if (res.profile) onProfileChanged(res.profile)
      if (cloudProfile?.email && bioStatus?.supported && window.terminalBridge?.biometric) {
        const nextBio = await window.terminalBridge.biometric.saveCredentials(cloudProfile.email, savedPwd).catch(() => null)
        if (nextBio) setBioStatus(nextBio)
      }
      showToast(`Encrypted & backed up ${res.uploadedKeysCount} API keys to your account.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid password or sync failed', true)
    } finally {
      setProfileBusy(false)
    }
  }

  const handleEnableTouchId = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!cloudProfile?.email || !touchIdPwd.trim() || !window.terminalBridge?.biometric) return
    setProfileBusy(true)
    try {
      await unlockAndSyncVaultWithPassword(touchIdPwd, {
        exportLocalKeys: async () => (await terminalApi.exportKeysForSync()).keys,
        applyLocalKeys: async (keys) => terminalApi.updateKeys(keys),
        getLocalPrefs: () => getCachedPreferences() as Record<string, unknown>,
        applyLocalPrefs: (prefs) => replaceLocalPreferencesFromCloud(prefs),
        exportLocalPortfolio: () => terminalApi.exportPortfolioState(),
        restoreLocalPortfolio: (portfolio) => terminalApi.restorePortfolioState(portfolio)
      })
      const nextBio = await window.terminalBridge.biometric.saveCredentials(cloudProfile.email, touchIdPwd)
      setBioStatus(nextBio)
      setTouchIdPwd('')
      showToast(
        nextBio.touchIdAvailable ? 'Touch ID Quick-Unlock enabled on this Mac.' : 'macOS Keychain Unlock enabled.'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not verify password for Touch ID', true)
    } finally {
      setProfileBusy(false)
    }
  }

  const handleDisableTouchId = async (): Promise<void> => {
    if (!window.terminalBridge?.biometric) return
    setProfileBusy(true)
    try {
      const nextBio = await window.terminalBridge.biometric.clear()
      setBioStatus(nextBio)
      showToast('Removed saved Touch ID credentials from this Mac.')
    } finally {
      setProfileBusy(false)
    }
  }

  // --- API Keys & Dev Publisher Handlers ---

  const handleSaveKeys = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(keyInputs)) {
      if (v && v.trim()) clean[k] = v.trim()
    }
    if (Object.keys(clean).length === 0) {
      showToast('Type one or more keys to update. Existing saved keys stay intact.')
      return
    }
    setSavingKeys(true)
    try {
      const res = await terminalApi.updateKeys(clean)
      setVault(res)
      setKeyInputs({})
      showToast(`Saved ${Object.keys(clean).length} API key(s) & synced to your vault.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', true)
    } finally {
      setSavingKeys(false)
    }
  }

  const handleClearKey = async (keyName: string): Promise<void> => {
    try {
      const res = await terminalApi.deleteKey(keyName)
      setVault(res)
      showToast(`Removed ${keyName}.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Remove failed', true)
    }
  }

  const handleDevPublishRelease = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const cleanVer = devVersion.trim().replace(/^[vV]/, '') || CLIENT_APP_VERSION
    const cleanMin = devMinOverride.trim().replace(/^[vV]/, '') || cleanVer
    setDevBusy(true)
    try {
      const updated = await publishCloudReleasePolicy({
        min_required_version: cleanMin,
        latest_version: cleanVer,
        download_url: devDownloadUrl.trim() || DEFAULT_GITHUB_DMG_URL,
        release_notes: devNotes,
        required_keys: devReqKeys,
        required_ai_any_of: cloudPolicy?.required_ai_any_of || [
          'GEMINI_API_KEY',
          'GROQ_API_KEY',
          'OPENAI_API_KEY',
          'ANTHROPIC_API_KEY',
          'OLLAMA_MODEL'
        ]
      })
      setCloudPolicy(updated)
      showToast(`Published v${updated.latest_version} live! Anyone below v${updated.min_required_version} now gets the 1-click update prompt.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Publish failed', true)
    } finally {
      setDevBusy(false)
    }
  }

  const handleApplyGateway = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setGwBusy(true)
    try {
      setGatewayConnection({ serverUrl: connUrl.trim() || LOCAL_ENGINE_URL, inviteToken: connToken.trim() })
      clearClientCaches()
      const st = await terminalApi.getGatewayStatus()
      setGwStatus(st)
      loadAll()
      showToast(st.gateway_mode ? `Connected to Cloud Gateway (${st.user_label}).` : `Connected to Local Engine v${st.engine_version}.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Connection failed', true)
    } finally {
      setGwBusy(false)
    }
  }

  const handleCreateInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!newInviteLabel.trim()) return
    setGwBusy(true)
    setCopiedToken(false)
    try {
      const res = await terminalApi.createGatewayInvite(newInviteLabel.trim(), 'member')
      setNewlyCreatedToken({ label: res.created.label, token: res.created.token })
      setNewInviteLabel('')
      setAdminOverview((prev) => (prev ? { ...prev, tokens: res.tokens } : prev))
      showToast(`Invite code created for ${res.created.label}.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create invite', true)
    } finally {
      setGwBusy(false)
    }
  }

  const handleRevokeInvite = async (userId: string, label: string): Promise<void> => {
    setGwBusy(true)
    try {
      const res = await terminalApi.revokeGatewayInvite(userId)
      setAdminOverview((prev) => (prev ? { ...prev, tokens: res.tokens } : prev))
      showToast(`Revoked access for ${label}.`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not revoke invite', true)
    } finally {
      setGwBusy(false)
    }
  }

  const effectiveAvatar = cloudProfile?.avatar_url ?? localAvatar
  const initials = getInitials(cloudProfile)
  const displayName =
    cloudProfile?.first_name || cloudProfile?.last_name
      ? `${cloudProfile.first_name} ${cloudProfile.last_name}`.trim()
      : cloudProfile?.email || 'Not signed in'

  const hasVaultKey = hasCachedVaultEncryptionKey()
  const hasEncryptedKeysCloud = Boolean(cloudProfile?.encrypted_keys_blob)
  const needsVaultUnlock = signedIn && (!hasVaultKey || !hasEncryptedKeysCloud)
  const hasPrefsCloud = Boolean(cloudProfile?.preferences && Object.keys(cloudProfile.preferences).length > 0)
  const hasPortfolioCloud = Boolean(
    cloudProfile?.portfolio &&
      typeof cloudProfile.portfolio === 'object' &&
      Boolean((cloudProfile.portfolio as { initialized?: boolean }).initialized)
  )

  const providers = vault?.providers || {}
  const masks = vault?.key_masks || {}
  const registry = vault?.registry || []
  const configuredKeysCount = Object.keys(masks).length
  const activeProvidersCount = Object.values(providers).filter(Boolean).length
  const totalProvidersCount = Object.keys(providers).length
  const isManagedMember = Boolean(vault?.managed_by_gateway && vault?.role !== 'admin')
  const requiredKeySet = useMemo(() => new Set(vault?.required_status?.required_keys || devReqKeys), [vault, devReqKeys])

  const filteredRegistry = useMemo(() => {
    const q = keySearch.trim().toLowerCase()
    return registry.filter((entry) => {
      if (keyTab === 'REQUIRED' && !requiredKeySet.has(entry.key) && entry.group !== 'AI_MODELS') return false
      if (keyTab === 'DATA' && entry.group === 'AI_MODELS') return false
      if (keyTab === 'AI' && entry.group !== 'AI_MODELS') return false
      if (q) {
        const hay = `${entry.label} ${entry.key} ${entry.hint}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [registry, keyTab, keySearch, requiredKeySet])

  const lastPushedVersion = cloudPolicy?.min_required_version || cloudPolicy?.latest_version || ''
  const hasNewerLocalBuild = Boolean(lastPushedVersion && isVersionOlderThan(lastPushedVersion, CLIENT_APP_VERSION))

  const versionDropdownOptions = useMemo<GitHubReleaseOption[]>(() => {
    const byVer = new Map<string, GitHubReleaseOption>()
    for (const rel of ghReleases) {
      byVer.set(rel.version, rel)
    }
    if (!byVer.has(CLIENT_APP_VERSION)) {
      byVer.set(CLIENT_APP_VERSION, {
        version: CLIENT_APP_VERSION,
        tag: `v${CLIENT_APP_VERSION}`,
        publishedAt: '',
        notes: '',
        dmgUrl: DEFAULT_GITHUB_DMG_URL,
        onGitHub: false
      })
    }
    if (lastPushedVersion && !byVer.has(lastPushedVersion)) {
      byVer.set(lastPushedVersion, {
        version: lastPushedVersion,
        tag: `v${lastPushedVersion}`,
        publishedAt: cloudPolicy?.updated_at || '',
        notes: cloudPolicy?.release_notes || '',
        dmgUrl: cloudPolicy?.download_url || DEFAULT_GITHUB_DMG_URL,
        onGitHub: false
      })
    }
    return Array.from(byVer.values()).sort((a, b) => compareSemverDesc(a.version, b.version))
  }, [ghReleases, lastPushedVersion, cloudPolicy])

  const selectedReleaseMeta = useMemo(
    () => versionDropdownOptions.find((o) => o.version === devVersion) || null,
    [versionDropdownOptions, devVersion]
  )

  const handleSelectPushVersion = (val: string): void => {
    if (val === '__CUSTOM__') {
      setCustomVersionMode(true)
      return
    }
    setCustomVersionMode(false)
    setDevVersion(val)
    setDevMinOverride('')
    const opt = versionDropdownOptions.find((o) => o.version === val)
    const latestVer = versionDropdownOptions[0]?.version || CLIENT_APP_VERSION
    if (opt) {
      setDevDownloadUrl(opt.version === latestVer ? DEFAULT_GITHUB_DMG_URL : opt.dmgUrl || DEFAULT_GITHUB_DMG_URL)
      if (opt.notes) {
        setDevNotes(opt.notes)
        setNotesTouched(false)
      }
    }
  }

  const hubCards: Array<{
    id: SettingsSection
    title: string
    subtitle: string
    icon: React.ReactNode
    accent?: string
    hidden?: boolean
  }> = [
    {
      id: 'PROFILE',
      title: 'Profile & security',
      subtitle: signedIn ? `${displayName} · Touch ID & sync` : 'Sign in, photo & Touch ID',
      icon: (
        <span
          style={{
            width: 28,
            height: 28,
            borderRadius: '50%',
            overflow: 'hidden',
            background: '#222228',
            border: '1px solid #34343d',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 10.5,
            fontWeight: 700,
            color: '#fafafa'
          }}
        >
          {effectiveAvatar ? (
            <img src={effectiveAvatar} alt="Profile" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : signedIn ? (
            initials
          ) : (
            <User size={15} />
          )}
        </span>
      )
    },
    {
      id: 'API_KEYS',
      title: 'API keys & feeds',
      subtitle: isManagedMember
        ? 'Managed by Cloud Gateway'
        : `${configuredKeysCount} of ${registry.length || 18} keys active`,
      icon: <KeyRound size={20} strokeWidth={1.7} />
    },
    {
      id: 'PROVIDERS',
      title: 'Data providers',
      subtitle: totalProvidersCount > 0 ? `${activeProvidersCount} of ${totalProvidersCount} feeds online` : 'Live feed health',
      icon: <Activity size={20} strokeWidth={1.7} />
    },
    {
      id: 'DEV_MODE',
      title: 'Push update',
      subtitle: hasNewerLocalBuild
        ? `v${CLIENT_APP_VERSION} ready · last pushed v${lastPushedVersion}`
        : lastPushedVersion
          ? `Live on v${lastPushedVersion} · up to date`
          : `Running v${CLIENT_APP_VERSION}`,
      icon: <Rocket size={20} strokeWidth={1.7} style={{ color: '#fbbf24' }} />,
      accent: 'rgba(251, 191, 36, 0.28)',
      hidden: !cloudProfile?.is_admin
    }
  ]

  return (
    <div
      style={{
        minHeight: '100%',
        background: '#09090b',
        color: '#f4f4f5',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", sans-serif)',
        padding: '24px 32px 48px'
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      <div style={{ maxWidth: 1160, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 24 }}>
        {/* TOP HEADER BAR */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              onClick={() => (section === 'HUB' ? onBack() : setSection('HUB'))}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '6px 13px 6px 10px',
                borderRadius: 999,
                background: '#161619',
                border: '1px solid #27272c',
                color: '#f4f4f5',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <ArrowLeft size={14} />
              {section === 'HUB' ? 'Dashboard' : 'Settings'}
              <span style={{ color: '#71717a', fontSize: 11, fontWeight: 500 }}>(Esc)</span>
            </button>

            {section === 'HUB' && (
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#fafafa', letterSpacing: '-0.025em' }}>
                Settings
              </h1>
            )}
          </div>

          {/* Right Rounded Pill Actions (Wealthsimple style) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {cloudProfile?.is_admin && (
              <button
                type="button"
                onClick={() => setSection('DEV_MODE')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '7px 15px',
                  borderRadius: 999,
                  background: section === 'DEV_MODE' ? 'rgba(251, 191, 36, 0.16)' : '#141417',
                  border: '1px solid rgba(251, 191, 36, 0.42)',
                  color: '#fde68a',
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                <Sparkles size={13} style={{ color: '#fbbf24' }} />
                Owner Dev Mode
              </button>
            )}

            {signedIn && (
              <button
                type="button"
                disabled={syncBusy}
                onClick={() => void handleSyncAccount()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '7px 14px',
                  borderRadius: 999,
                  background: '#18181b',
                  border: '1px solid #27272c',
                  color: '#e4e4e7',
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer'
                }}
              >
                <RefreshCw size={13} />
                {syncBusy ? 'Syncing...' : 'Sync account'}
              </button>
            )}

            {signedIn ? (
              <button
                type="button"
                onClick={async () => {
                  await signOutSupabase()
                  onProfileChanged(null)
                  onRequestSignIn()
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '7px 14px',
                  borderRadius: 999,
                  background: '#18181b',
                  border: '1px solid #27272c',
                  color: '#fca5a5',
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer'
                }}
              >
                <LogOut size={13} />
                Sign out
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestSignIn}
                style={{
                  padding: '7px 16px',
                  borderRadius: 999,
                  background: '#fafafa',
                  border: 'none',
                  color: '#09090b',
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Sign in
              </button>
            )}
          </div>
        </div>

        {/* Clean Toast Notification */}
        {toast && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: toast.isError ? 'rgba(248, 113, 113, 0.08)' : 'rgba(74, 222, 128, 0.08)',
              border: `1px solid ${toast.isError ? 'rgba(248, 113, 113, 0.35)' : 'rgba(74, 222, 128, 0.35)'}`,
              color: toast.isError ? '#fca5a5' : '#86efac',
              fontSize: 12.5,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10
            }}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 2 }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        {vaultError && <WorkspaceErrorBanner title="Engine Connection" message={vaultError} onRetry={loadAll} />}

        {/* ==================== MAIN SETTINGS HUB (Clean 2-Column Layout) ==================== */}
        {section === 'HUB' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.85fr) minmax(270px, 1fr)',
              gap: 44,
              alignItems: 'start'
            }}
          >
            {/* LEFT: Clean 2-Column Matte Rounded Action Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
              {hubCards
                .filter((c) => !c.hidden)
                .map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => setSection(card.id)}
                    style={{
                      textAlign: 'left',
                      padding: '22px 24px',
                      minHeight: 112,
                      borderRadius: 14,
                      background: '#141417',
                      border: `1px solid ${card.accent || '#242429'}`,
                      color: '#fafafa',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 14,
                      transition: 'background 140ms ease, border-color 140ms ease'
                    }}
                    onMouseOver={(e) => {
                      e.currentTarget.style.background = '#1b1b20'
                      e.currentTarget.style.borderColor = card.accent ? 'rgba(251, 191, 36, 0.52)' : '#383840'
                    }}
                    onMouseOut={(e) => {
                      e.currentTarget.style.background = '#141417'
                      e.currentTarget.style.borderColor = card.accent || '#242429'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                      <span style={{ color: '#e4e4e7', display: 'inline-flex', alignItems: 'center' }}>{card.icon}</span>
                      <ChevronRight size={15} style={{ color: '#52525b' }} />
                    </div>
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 600, color: '#fafafa', letterSpacing: '-0.01em' }}>
                        {card.title}
                      </div>
                      <div style={{ fontSize: 12, color: '#71717a', marginTop: 4 }}>{card.subtitle}</div>
                    </div>
                  </button>
                ))}
            </div>

            {/* RIGHT: Clean "General preferences" + "System & releases" Sidebar */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    color: '#a1a1aa',
                    paddingBottom: 12,
                    borderBottom: '1px solid #1e1e23'
                  }}
                >
                  General preferences
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '15px 0',
                    borderBottom: '1px solid #16161a',
                    cursor: 'pointer'
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 500, color: '#f4f4f5' }}>Live ticker tape</div>
                    <div style={{ fontSize: 12.5, color: '#71717a', marginTop: 2 }}>
                      {tapePrefs.hidden ? 'Hidden' : 'Visible across terminal'}
                    </div>
                  </div>
                  <select
                    value={tapePrefs.hidden ? 'HIDDEN' : 'SHOWN'}
                    onChange={(e) => updateTape({ hidden: e.target.value === 'HIDDEN' })}
                    style={{
                      background: '#141417',
                      color: '#e4e4e7',
                      border: '1px solid #27272c',
                      borderRadius: 8,
                      padding: '5px 10px',
                      fontSize: 12,
                      cursor: 'pointer'
                    }}
                  >
                    <option value="SHOWN">Shown</option>
                    <option value="HIDDEN">Hidden</option>
                  </select>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '15px 0',
                    cursor: 'pointer'
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 500, color: '#f4f4f5' }}>Tape scroll speed</div>
                    <div style={{ fontSize: 12.5, color: '#71717a', marginTop: 2 }}>
                      {tapePrefs.speed === 'SLOW' ? 'Slow (0.7x)' : tapePrefs.speed === 'FAST' ? 'Fast (1.6x)' : 'Normal (1.0x)'}
                    </div>
                  </div>
                  <select
                    value={tapePrefs.speed}
                    onChange={(e) => updateTape({ speed: e.target.value as TickerTapePrefs['speed'] })}
                    style={{
                      background: '#141417',
                      color: '#e4e4e7',
                      border: '1px solid #27272c',
                      borderRadius: 8,
                      padding: '5px 10px',
                      fontSize: 12,
                      cursor: 'pointer'
                    }}
                  >
                    <option value="SLOW">0.7x</option>
                    <option value="NORMAL">1.0x</option>
                    <option value="FAST">1.6x</option>
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    color: '#a1a1aa',
                    paddingBottom: 12,
                    borderBottom: '1px solid #1e1e23'
                  }}
                >
                  System &amp; releases
                </div>

                <button
                  type="button"
                  onClick={() => openUrl('https://github.com/DamianAI1234/OpenTerminal/releases/latest')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '15px 0',
                    background: 'transparent',
                    border: 'none',
                    borderBottom: '1px solid #16161a',
                    textAlign: 'left',
                    cursor: 'pointer',
                    gap: 12
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: '#f4f4f5' }}>GitHub releases</div>
                    <div style={{ fontSize: 12, color: '#71717a', marginTop: 3, lineHeight: 1.45 }}>
                      Download the latest macOS installer or share the link with friends.
                    </div>
                  </div>
                  <ExternalLink size={15} style={{ color: '#a1a1aa', flexShrink: 0 }} />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    clearClientCaches()
                    loadAll()
                    showToast('Cleared local cache and re-synced live engine status.')
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '15px 0',
                    background: 'transparent',
                    border: 'none',
                    borderBottom: '1px solid #16161a',
                    textAlign: 'left',
                    cursor: 'pointer',
                    gap: 12
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: '#f4f4f5' }}>Refresh terminal cache</div>
                    <div style={{ fontSize: 12, color: '#71717a', marginTop: 3, lineHeight: 1.45 }}>
                      Clear client caches and reload quotes, heatmaps, and filings.
                    </div>
                  </div>
                  <RefreshCw size={15} style={{ color: '#a1a1aa', flexShrink: 0 }} />
                </button>

                <div style={{ padding: '15px 0' }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#f4f4f5' }}>OpenTerminal v{CLIENT_APP_VERSION}</div>
                  <div style={{ fontSize: 12, color: '#71717a', marginTop: 3 }}>
                    {gwStatus?.gateway_mode
                      ? `Cloud Gateway · Key Rev #${gwStatus.key_revision}`
                      : `Local engine online · ${configuredKeysCount} vault keys saved`}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== SUB-PAGE: PROFILE & SECURITY (Integrated into Settings) ==================== */}
        {section === 'PROFILE' && (
          <div style={{ maxWidth: 820, display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#fafafa' }}>Profile &amp; security</h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#71717a' }}>
                Manage your profile photo, name, macOS Touch ID unlock, and encrypted cross-device sync.
              </p>
            </div>

            {/* Avatar + Name Card */}
            <div
              style={{
                padding: 24,
                borderRadius: 14,
                background: '#141417',
                border: '1px solid #242429',
                display: 'grid',
                gridTemplateColumns: '170px 1fr',
                gap: 28,
                alignItems: 'center'
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                <button
                  type="button"
                  disabled={profileBusy}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    position: 'relative',
                    width: 96,
                    height: 96,
                    borderRadius: '50%',
                    padding: 0,
                    cursor: 'pointer',
                    border: '2px solid #32323a',
                    background: '#1d1d22',
                    overflow: 'hidden',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fafafa',
                    fontSize: 28,
                    fontWeight: 700
                  }}
                >
                  {effectiveAvatar ? (
                    <img
                      src={effectiveAvatar}
                      alt="Profile"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : signedIn ? (
                    initials
                  ) : (
                    <User size={34} />
                  )}
                  <span
                    style={{
                      position: 'absolute',
                      inset: 'auto 0 0 0',
                      height: 26,
                      background: 'rgba(9, 9, 11, 0.80)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      fontSize: 10.5,
                      color: '#e4e4e7'
                    }}
                  >
                    <Camera size={11} />
                    Edit
                  </span>
                </button>

                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    disabled={profileBusy}
                    onClick={() => fileInputRef.current?.click()}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      background: '#222228',
                      border: '1px solid #32323b',
                      color: '#f4f4f5',
                      fontSize: 11.5,
                      fontWeight: 500,
                      cursor: 'pointer'
                    }}
                  >
                    {effectiveAvatar ? 'Change' : 'Upload'}
                  </button>
                  {effectiveAvatar && (
                    <button
                      type="button"
                      disabled={profileBusy}
                      onClick={() => void handleRemoveAvatar()}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 999,
                        background: 'transparent',
                        border: '1px solid #2b2b32',
                        color: '#fca5a5',
                        fontSize: 11.5,
                        cursor: 'pointer'
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              <form onSubmit={handleSaveName} style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, color: '#a1a1aa' }}>First name</span>
                    <input
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      placeholder="First name"
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: '#0a0a0c',
                        border: '1px solid #27272c',
                        color: '#fafafa',
                        fontSize: 13
                      }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 12, color: '#a1a1aa' }}>Last name</span>
                    <input
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      placeholder="Last name"
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: '#0a0a0c',
                        border: '1px solid #27272c',
                        color: '#fafafa',
                        fontSize: 13
                      }}
                    />
                  </label>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <span style={{ fontSize: 12, color: '#a1a1aa' }}>Email address (auto-configures SEC EDGAR)</span>
                  <input
                    value={cloudProfile?.email || ''}
                    disabled
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      background: '#0a0a0c',
                      border: '1px solid #1f1f24',
                      color: '#71717a',
                      fontSize: 13
                    }}
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    disabled={profileBusy || !signedIn}
                    style={{
                      padding: '8px 18px',
                      borderRadius: 999,
                      background: '#fafafa',
                      border: 'none',
                      color: '#09090b',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    {profileBusy ? 'Saving...' : 'Save profile'}
                  </button>
                </div>
              </form>
            </div>

            {/* Initial Encrypted Vault Unlock (only shown if pending) */}
            {needsVaultUnlock && (
              <form
                onSubmit={handleUnlockAndBackup}
                style={{
                  padding: 20,
                  borderRadius: 14,
                  background: '#141417',
                  border: '1px solid rgba(251, 191, 36, 0.35)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: '#fde68a' }}>Finish encrypted cloud backup</div>
                <div style={{ fontSize: 12.5, color: '#a1a1aa', lineHeight: 1.5 }}>
                  Enter your account password once to encrypt and back up all local API keys to your account.
                </div>
                <div style={{ display: 'flex', gap: 8, maxWidth: 440 }}>
                  <input
                    type="password"
                    placeholder="Account password"
                    value={vaultPwd}
                    onChange={(e) => setVaultPwd(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '9px 11px',
                      borderRadius: 9,
                      background: '#0a0a0c',
                      border: '1px solid #27272c',
                      color: '#fafafa',
                      fontSize: 13
                    }}
                  />
                  <button
                    type="submit"
                    disabled={profileBusy}
                    style={{
                      padding: '9px 16px',
                      borderRadius: 999,
                      background: '#fafafa',
                      border: 'none',
                      color: '#09090b',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    Encrypt &amp; sync
                  </button>
                </div>
              </form>
            )}

            {/* Touch ID & macOS Keychain Card */}
            {bioStatus?.supported && signedIn && (
              <div
                style={{
                  padding: 20,
                  borderRadius: 14,
                  background: '#141417',
                  border: '1px solid #242429',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14.5, fontWeight: 600, color: '#fafafa' }}>
                    <Fingerprint size={17} style={{ color: '#4ade80' }} />
                    Touch ID &amp; macOS Keychain
                  </div>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: bioStatus.hasSavedCredentials ? '#4ade80' : '#71717a'
                    }}
                  >
                    {bioStatus.hasSavedCredentials ? 'Enabled' : 'Not enabled'}
                  </span>
                </div>

                {bioStatus.hasSavedCredentials ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 12.5, color: '#8e8e93', lineHeight: 1.5 }}>
                      Touch ID automatically prompts when signing in on this Mac.
                    </div>
                    <button
                      type="button"
                      disabled={profileBusy}
                      onClick={() => void handleDisableTouchId()}
                      style={{
                        padding: '7px 14px',
                        borderRadius: 999,
                        background: 'transparent',
                        border: '1px solid #2c2c34',
                        color: '#fca5a5',
                        fontSize: 12,
                        cursor: 'pointer'
                      }}
                    >
                      Disable on this Mac
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleEnableTouchId} style={{ display: 'flex', gap: 8, maxWidth: 440 }}>
                    <input
                      type="password"
                      placeholder="Verify account password to enable..."
                      value={touchIdPwd}
                      onChange={(e) => setTouchIdPwd(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: '#0a0a0c',
                        border: '1px solid #27272c',
                        color: '#fafafa',
                        fontSize: 13
                      }}
                    />
                    <button
                      type="submit"
                      disabled={profileBusy}
                      style={{
                        padding: '9px 16px',
                        borderRadius: 999,
                        background: '#fafafa',
                        border: 'none',
                        color: '#09090b',
                        fontSize: 12.5,
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Enable Touch ID
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* Cross-Device Cloud Sync Status */}
            <div
              style={{
                padding: 20,
                borderRadius: 14,
                background: '#141417',
                border: '1px solid #242429',
                display: 'flex',
                flexDirection: 'column',
                gap: 12
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 14.5, fontWeight: 600, color: '#fafafa' }}>Encrypted cloud sync</span>
                <button
                  type="button"
                  disabled={syncBusy || !signedIn}
                  onClick={() => void handleSyncAccount()}
                  style={{
                    padding: '6px 13px',
                    borderRadius: 999,
                    background: '#1e1e24',
                    border: '1px solid #2e2e36',
                    color: '#e4e4e7',
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer'
                  }}
                >
                  {syncBusy ? 'Syncing...' : 'Sync now'}
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
                {[
                  { title: 'API keys', ok: hasEncryptedKeysCloud, sub: hasEncryptedKeysCloud ? 'AES-256-GCM' : 'Pending' },
                  { title: 'Layouts', ok: hasPrefsCloud || signedIn, sub: 'Synced' },
                  { title: 'Portfolio', ok: hasPortfolioCloud || signedIn, sub: 'Synced' },
                  { title: 'Avatar & SEC', ok: signedIn, sub: effectiveAvatar ? 'Custom photo' : 'Initials' }
                ].map((c) => (
                  <div
                    key={c.title}
                    style={{
                      padding: '11px 12px',
                      borderRadius: 10,
                      background: '#0a0a0c',
                      border: '1px solid #1f1f24'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: '#f4f4f5' }}>
                      <CheckCircle2 size={13} style={{ color: c.ok ? '#4ade80' : '#fbbf24' }} />
                      {c.title}
                    </div>
                    <div style={{ fontSize: 11, color: '#71717a', marginTop: 3 }}>{c.sub}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== SUB-PAGE: API KEYS & DATA FEEDS ==================== */}
        {section === 'API_KEYS' && (
          <form onSubmit={handleSaveKeys} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#fafafa' }}>API keys &amp; feeds</h2>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#71717a' }}>
                  Keys stay encrypted in your account vault and persist automatically across every update.
                </p>
              </div>
              {!isManagedMember && (
                <button
                  type="submit"
                  disabled={savingKeys}
                  style={{
                    padding: '9px 20px',
                    borderRadius: 999,
                    background: '#fafafa',
                    border: 'none',
                    color: '#09090b',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {savingKeys ? 'Saving...' : 'Save changes'}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div
                style={{
                  display: 'inline-flex',
                  background: '#141417',
                  border: '1px solid #242429',
                  borderRadius: 999,
                  padding: 3,
                  gap: 2
                }}
              >
                {(
                  [
                    ['ALL', 'All'],
                    ['REQUIRED', 'Required Pack'],
                    ['DATA', 'Market & Macro'],
                    ['AI', 'AI Models']
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setKeyTab(id)}
                    style={{
                      border: 'none',
                      borderRadius: 999,
                      padding: '5px 14px',
                      fontSize: 12,
                      fontWeight: keyTab === id ? 600 : 500,
                      background: keyTab === id ? '#27272c' : 'transparent',
                      color: keyTab === id ? '#ffffff' : '#8e8e93',
                      cursor: 'pointer'
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: '#141417',
                  border: '1px solid #242429',
                  borderRadius: 999,
                  padding: '6px 14px',
                  width: 260
                }}
              >
                <Search size={13} style={{ color: '#71717a' }} />
                <input
                  style={{
                    flex: 1,
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: '#fafafa',
                    fontSize: 12.5
                  }}
                  placeholder="Search API keys..."
                  value={keySearch}
                  onChange={(e) => setKeySearch(e.target.value)}
                />
              </div>
            </div>

            {isManagedMember ? (
              <div
                style={{
                  padding: 24,
                  borderRadius: 14,
                  background: '#141417',
                  border: '1px solid #242429',
                  fontSize: 13.5,
                  color: '#a1a1aa'
                }}
              >
                Your API feeds are managed automatically by your connected Cloud Gateway (Key Rev #{vault?.key_revision ?? 1}).
              </div>
            ) : (
              <div
                style={{
                  borderRadius: 14,
                  background: '#141417',
                  border: '1px solid #242429',
                  overflow: 'hidden'
                }}
              >
                {filteredRegistry.map((entry, idx) => {
                  const savedMask = masks[entry.key]
                  const isPlain = NON_SECRET_FIELDS.has(entry.key)
                  const isReq = requiredKeySet.has(entry.key)
                  return (
                    <div
                      key={entry.key}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(200px, 1.1fr) 86px minmax(200px, 1.3fr) auto',
                        alignItems: 'center',
                        gap: 14,
                        padding: '13px 18px',
                        borderBottom: idx < filteredRegistry.length - 1 ? '1px solid #1f1f24' : 'none'
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: '#fafafa' }}>{entry.label}</div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: '#71717a',
                            marginTop: 2,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                          title={entry.hint}
                        >
                          {entry.hint}
                        </div>
                      </div>

                      <div>
                        {savedMask ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: '#4ade80',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4
                            }}
                          >
                            <Check size={12} /> Active
                          </span>
                        ) : isReq ? (
                          <span style={{ fontSize: 11, fontWeight: 600, color: '#fbbf24' }}>Required</span>
                        ) : (
                          <span style={{ fontSize: 11, color: '#71717a' }}>Optional</span>
                        )}
                      </div>

                      <input
                        type={isPlain ? 'text' : 'password'}
                        placeholder={
                          savedMask
                            ? `Saved (${savedMask})`
                            : entry.key === 'SEC_USER_AGENT'
                              ? 'Auto-filled from your account'
                              : `Paste ${entry.key}...`
                        }
                        value={keyInputs[entry.key] || ''}
                        onChange={(e) => setKeyInputs({ ...keyInputs, [entry.key]: e.target.value })}
                        style={{
                          width: '100%',
                          padding: '8px 11px',
                          borderRadius: 8,
                          background: '#0a0a0c',
                          border: '1px solid #27272c',
                          color: '#fafafa',
                          fontSize: 12.5,
                          outline: 'none'
                        }}
                      />

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {entry.key !== 'SEC_USER_AGENT' && (
                          <button
                            type="button"
                            onClick={() => openUrl(entry.signup)}
                            style={{
                              padding: '6px 11px',
                              borderRadius: 999,
                              background: '#1c1c21',
                              border: '1px solid #2b2b32',
                              color: '#e4e4e7',
                              fontSize: 11.5,
                              fontWeight: 500,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            Get key ↗
                          </button>
                        )}
                        {savedMask && (
                          <button
                            type="button"
                            title={`Remove ${entry.key}`}
                            onClick={() => void handleClearKey(entry.key)}
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: '50%',
                              background: 'transparent',
                              border: '1px solid #27272c',
                              color: '#71717a',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer'
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </form>
        )}

        {/* ==================== SUB-PAGE: SIMPLIFIED OWNER DEV MODE (PUSH UPDATE) ==================== */}
        {section === 'DEV_MODE' && cloudProfile?.is_admin && (
          <form
            onSubmit={handleDevPublishRelease}
            style={{ maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 18 }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#fafafa' }}>Push update</h2>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '2px 9px',
                    borderRadius: 999,
                    background: 'rgba(251, 191, 36, 0.14)',
                    color: '#fde68a'
                  }}
                >
                  Owner only
                </span>
              </div>
              <p style={{ margin: '5px 0 0', fontSize: 13.5, color: '#a1a1aa', lineHeight: 1.5 }}>
                {hasNewerLocalBuild ? (
                  <>
                    You&apos;re running <strong style={{ color: '#fafafa' }}>v{CLIENT_APP_VERSION}</strong> (last pushed:{' '}
                    <strong style={{ color: '#d4d4d8' }}>v{lastPushedVersion}</strong>). Push{' '}
                    <strong style={{ color: '#4ade80' }}>v{devVersion}</strong> to all users?
                  </>
                ) : lastPushedVersion ? (
                  <>
                    Users are currently on <strong style={{ color: '#4ade80' }}>v{lastPushedVersion}</strong> (matches this Mac).
                    Select any release below if you want to republish or switch versions.
                  </>
                ) : (
                  <>Push <strong style={{ color: '#fafafa' }}>v{devVersion}</strong> so every user gets the 1-click update prompt.</>
                )}
              </p>
            </div>

            {/* Clean 2-Stat Version Summary Strip: Running on Mac vs Last Pushed Live */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: '#141417',
                  border: '1px solid #242429'
                }}
              >
                <div style={{ fontSize: 11.5, color: '#71717a' }}>Running on this Mac</div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                  <span className="mono" style={{ fontSize: 18, fontWeight: 700, color: '#fafafa' }}>
                    v{CLIENT_APP_VERSION}
                  </span>
                  {hasNewerLocalBuild && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: 'rgba(74, 222, 128, 0.14)',
                        color: '#4ade80'
                      }}
                    >
                      Ready to push
                    </span>
                  )}
                </div>
              </div>

              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: '#141417',
                  border: '1px solid #242429'
                }}
              >
                <div style={{ fontSize: 11.5, color: '#71717a' }}>Last pushed live</div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                  <span className="mono" style={{ fontSize: 18, fontWeight: 700, color: lastPushedVersion ? '#e4e4e7' : '#71717a' }}>
                    {lastPushedVersion ? `v${lastPushedVersion}` : 'None yet'}
                  </span>
                  {lastPushedVersion && !hasNewerLocalBuild && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: 'rgba(74, 222, 128, 0.14)',
                        color: '#4ade80'
                      }}
                    >
                      Up to date
                    </span>
                  )}
                  {cloudPolicy?.updated_at && hasNewerLocalBuild && (
                    <span style={{ fontSize: 11, color: '#71717a' }}>{fmtShortDate(cloudPolicy.updated_at)}</span>
                  )}
                </div>
              </div>
            </div>

            <div
              style={{
                padding: 22,
                borderRadius: 14,
                background: '#141417',
                border: '1px solid #242429',
                display: 'flex',
                flexDirection: 'column',
                gap: 16
              }}
            >
              {/* Selectable Version Dropdown (Auto-defaults to latest / currently running version) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: '#a1a1aa' }}>Version to push</span>
                  {selectedReleaseMeta?.onGitHub ? (
                    <span style={{ fontSize: 11.5, color: '#4ade80', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Check size={12} /> Verified on GitHub Releases
                    </span>
                  ) : !customVersionMode ? (
                    <span style={{ fontSize: 11.5, color: '#fbbf24' }}>Not yet uploaded to GitHub Releases</span>
                  ) : null}
                </div>

                <select
                  value={customVersionMode ? '__CUSTOM__' : devVersion}
                  onChange={(e) => handleSelectPushVersion(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#0a0a0c',
                    border: '1px solid #27272c',
                    color: '#fafafa',
                    fontSize: 13.5,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {versionDropdownOptions.map((opt, idx) => {
                    const tags: string[] = []
                    if (opt.version === CLIENT_APP_VERSION) tags.push('Running on this Mac')
                    if (idx === 0) tags.push('Latest')
                    if (opt.version === lastPushedVersion) tags.push('Last pushed')
                    const datePart = opt.publishedAt ? ` · ${fmtShortDate(opt.publishedAt)}` : ''
                    const suffix = tags.length > 0 ? ` (${tags.join(' · ')})` : datePart
                    return (
                      <option key={opt.version} value={opt.version}>
                        v{opt.version}
                        {suffix}
                      </option>
                    )
                  })}
                  <option value="__CUSTOM__">Custom version...</option>
                </select>

                {customVersionMode && (
                  <input
                    value={devVersion}
                    onChange={(e) => setDevVersion(e.target.value)}
                    placeholder={CLIENT_APP_VERSION}
                    autoFocus
                    style={{
                      marginTop: 6,
                      padding: '9px 12px',
                      borderRadius: 10,
                      background: '#0a0a0c',
                      border: '1px solid #34343c',
                      color: '#fafafa',
                      fontSize: 13.5,
                      fontWeight: 600
                    }}
                  />
                )}
              </div>

              {/* Clean Release Notes */}
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 500, color: '#a1a1aa' }}>What&apos;s new</span>
                <textarea
                  rows={3}
                  value={devNotes}
                  onChange={(e) => {
                    setNotesTouched(true)
                    setDevNotes(e.target.value)
                  }}
                  placeholder="Short summary shown to users on the update screen..."
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#0a0a0c',
                    border: '1px solid #27272c',
                    color: '#fafafa',
                    fontSize: 13,
                    resize: 'vertical'
                  }}
                />
              </label>

              {/* Collapsible Advanced Options (Custom DMG URL, Min Override, Required Keys) */}
              <div style={{ borderTop: '1px solid #202025', paddingTop: 14 }}>
                <button
                  type="button"
                  onClick={() => setShowDevAdvanced((v) => !v)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: 'none',
                    border: 'none',
                    color: '#a1a1aa',
                    fontSize: 12.5,
                    fontWeight: 500,
                    cursor: 'pointer',
                    padding: 0
                  }}
                >
                  <span>Advanced options (download link &amp; required API keys)</span>
                  <ChevronDown
                    size={15}
                    style={{
                      color: '#71717a',
                      transform: showDevAdvanced ? 'rotate(180deg)' : 'none',
                      transition: 'transform 140ms ease'
                    }}
                  />
                </button>

                {showDevAdvanced && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: '#a1a1aa' }}>Direct macOS .dmg link</span>
                        <button
                          type="button"
                          onClick={() => setDevDownloadUrl(DEFAULT_GITHUB_DMG_URL)}
                          style={{ background: 'none', border: 'none', color: '#4ade80', fontSize: 11.5, cursor: 'pointer', padding: 0 }}
                        >
                          Reset to GitHub latest
                        </button>
                      </div>
                      <input
                        value={devDownloadUrl}
                        onChange={(e) => setDevDownloadUrl(e.target.value)}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#0a0a0c',
                          border: '1px solid #27272c',
                          color: '#fafafa',
                          fontSize: 12.5
                        }}
                      />
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <span style={{ fontSize: 12, color: '#a1a1aa' }}>
                        Minimum required version override (leave blank to match pushed version)
                      </span>
                      <input
                        value={devMinOverride}
                        onChange={(e) => setDevMinOverride(e.target.value)}
                        placeholder={`Same as ${devVersion || CLIENT_APP_VERSION}`}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#0a0a0c',
                          border: '1px solid #27272c',
                          color: '#fafafa',
                          fontSize: 12.5
                        }}
                      />
                    </label>

                    <div>
                      <div style={{ fontSize: 12, color: '#a1a1aa', marginBottom: 8 }}>
                        Required startup API keys ({devReqKeys.length} selected)
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                        {registry
                          .filter((r) => r.group !== 'AI_MODELS')
                          .map((r) => {
                            const checked = devReqKeys.includes(r.key)
                            return (
                              <button
                                key={r.key}
                                type="button"
                                onClick={() =>
                                  setDevReqKeys((prev) =>
                                    prev.includes(r.key) ? prev.filter((x) => x !== r.key) : [...prev, r.key]
                                  )
                                }
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: 999,
                                  fontSize: 12,
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                  background: checked ? 'rgba(74, 222, 128, 0.14)' : '#1c1c21',
                                  border: `1px solid ${checked ? 'rgba(74, 222, 128, 0.45)' : '#2b2b32'}`,
                                  color: checked ? '#86efac' : '#a1a1aa'
                                }}
                              >
                                {checked ? '✓ ' : '+ '}
                                {r.label.split(' (')[0]}
                              </button>
                            )
                          })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <button
                type="button"
                onClick={() =>
                  emitGatewayGate({
                    kind: 'UPDATE_REQUIRED',
                    currentVersion: CLIENT_APP_VERSION,
                    minRequiredVersion: (devMinOverride || devVersion || CLIENT_APP_VERSION).trim(),
                    latestVersion: (devVersion || CLIENT_APP_VERSION).trim(),
                    downloadUrl: devDownloadUrl || DEFAULT_GITHUB_DMG_URL,
                    releaseNotes: devNotes || 'Clean matte OLED redesign, live Nasdaq/TSX earnings calendar, and faster quotes.',
                    isPreview: true
                  })
                }
                style={{
                  padding: '9px 18px',
                  borderRadius: 999,
                  background: '#18181b',
                  border: '1px solid #2c2c32',
                  color: '#e4e4e7',
                  fontSize: 13,
                  fontWeight: 500,
                  cursor: 'pointer'
                }}
              >
                Preview update screen
              </button>

              <button
                type="submit"
                disabled={devBusy}
                style={{
                  padding: '10px 22px',
                  borderRadius: 999,
                  background: '#fafafa',
                  border: 'none',
                  color: '#09090b',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                {devBusy ? 'Publishing...' : `Push v${(devVersion || CLIENT_APP_VERSION).trim().replace(/^[vV]/, '')} to all users`}
              </button>
            </div>
          </form>
        )}

        {/* ==================== SUB-PAGE: DATA PROVIDERS + OPTIONAL GATEWAY ==================== */}
        {section === 'PROVIDERS' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#fafafa' }}>Data providers</h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#71717a' }}>
                {activeProvidersCount} of {totalProvidersCount} live adapters connected.
              </p>
            </div>

            <div
              style={{
                padding: 20,
                borderRadius: 14,
                background: '#141417',
                border: '1px solid #242429',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                gap: 10
              }}
            >
              {Object.entries(providers).map(([k, ok]) => {
                const label = k
                  .replace(/_configured/g, '')
                  .replace(/_/g, ' ')
                  .replace(/\b\w/g, (c) => c.toUpperCase())
                return (
                  <div
                    key={k}
                    style={{
                      padding: '10px 13px',
                      borderRadius: 10,
                      background: '#0a0a0c',
                      border: `1px solid ${ok ? 'rgba(74, 222, 128, 0.24)' : '#1e1e23'}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 12.5
                    }}
                  >
                    <span style={{ color: ok ? '#f4f4f5' : '#71717a', fontWeight: 500 }}>{label}</span>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: ok ? '#4ade80' : '#3f3f46'
                      }}
                    />
                  </div>
                )
              })}
            </div>

            {/* Collapsible Advanced Self-Hosted Gateway */}
            <div
              style={{
                padding: 18,
                borderRadius: 14,
                background: '#141417',
                border: '1px solid #242429'
              }}
            >
              <button
                type="button"
                onClick={() => setShowAdvancedGateway((v) => !v)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: 'none',
                  border: 'none',
                  color: '#d4d4d8',
                  fontSize: 13.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <Server size={15} style={{ color: '#71717a' }} />
                  Advanced: Self-hosted cloud gateway
                </span>
                <ChevronDown
                  size={15}
                  style={{
                    color: '#71717a',
                    transform: showAdvancedGateway ? 'rotate(180deg)' : 'none'
                  }}
                />
              </button>

              {(showAdvancedGateway || isCloudGatewayTarget(connUrl) || gwStatus?.gateway_mode) && (
                <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <form onSubmit={handleApplyGateway} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      value={connUrl}
                      onChange={(e) => setConnUrl(e.target.value)}
                      placeholder={LOCAL_ENGINE_URL}
                      style={{
                        flex: '1 1 240px',
                        padding: '8px 11px',
                        borderRadius: 8,
                        background: '#0a0a0c',
                        border: '1px solid #27272c',
                        color: '#fafafa',
                        fontSize: 12.5
                      }}
                    />
                    <input
                      type="password"
                      value={connToken}
                      onChange={(e) => setConnToken(e.target.value)}
                      placeholder="Invite / Admin Token (optional)"
                      style={{
                        flex: '1 1 180px',
                        padding: '8px 11px',
                        borderRadius: 8,
                        background: '#0a0a0c',
                        border: '1px solid #27272c',
                        color: '#fafafa',
                        fontSize: 12.5
                      }}
                    />
                    <button
                      type="submit"
                      disabled={gwBusy}
                      style={{
                        padding: '8px 16px',
                        borderRadius: 999,
                        background: '#fafafa',
                        border: 'none',
                        color: '#09090b',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Connect
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = resetToLocalEngine()
                        setConnUrl(next.serverUrl)
                        setConnToken('')
                        clearClientCaches()
                        loadAll()
                        showToast('Switched back to local Python engine.')
                      }}
                      style={{
                        padding: '8px 14px',
                        borderRadius: 999,
                        background: '#1c1c21',
                        border: '1px solid #2b2b32',
                        color: '#e4e4e7',
                        fontSize: 12,
                        cursor: 'pointer'
                      }}
                    >
                      Use local
                    </button>
                  </form>

                  {gwStatus?.gateway_mode && gwStatus.role === 'admin' && adminOverview && (
                    <div style={{ borderTop: '1px solid #202025', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#e4e4e7' }}>Gateway invite codes</div>
                      <form onSubmit={handleCreateInvite} style={{ display: 'flex', gap: 8 }}>
                        <input
                          value={newInviteLabel}
                          onChange={(e) => setNewInviteLabel(e.target.value)}
                          placeholder="Friend name..."
                          style={{
                            flex: 1,
                            padding: '8px 11px',
                            borderRadius: 8,
                            background: '#0a0a0c',
                            border: '1px solid #27272c',
                            color: '#fafafa',
                            fontSize: 12.5
                          }}
                        />
                        <button
                          type="submit"
                          disabled={gwBusy}
                          style={{
                            padding: '8px 15px',
                            borderRadius: 999,
                            background: '#fafafa',
                            border: 'none',
                            color: '#09090b',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          Generate code
                        </button>
                      </form>
                      {newlyCreatedToken && (
                        <div
                          style={{
                            padding: '10px 12px',
                            borderRadius: 9,
                            background: 'rgba(74, 222, 128, 0.08)',
                            border: '1px solid rgba(74, 222, 128, 0.35)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10
                          }}
                        >
                          <code className="mono" style={{ fontSize: 11.5, color: '#fafafa', wordBreak: 'break-all' }}>
                            {newlyCreatedToken.token}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(newlyCreatedToken.token).catch(() => {})
                              setCopiedToken(true)
                            }}
                            style={{
                              padding: '5px 12px',
                              borderRadius: 999,
                              background: '#fafafa',
                              border: 'none',
                              color: '#09090b',
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            {copiedToken ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      )}
                      {adminOverview.tokens.map((tok) => (
                        <div
                          key={tok.user_id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '8px 10px',
                            borderRadius: 8,
                            background: '#0a0a0c',
                            fontSize: 12
                          }}
                        >
                          <span>
                            <strong>{tok.label}</strong> <span style={{ color: '#71717a' }}>({tok.token_prefix})</span>
                          </span>
                          {!tok.revoked ? (
                            <button
                              type="button"
                              onClick={() => void handleRevokeInvite(tok.user_id, tok.label)}
                              style={{ background: 'none', border: 'none', color: '#f87171', fontSize: 12, cursor: 'pointer' }}
                            >
                              Revoke
                            </button>
                          ) : (
                            <span style={{ color: '#71717a', fontSize: 11 }}>Revoked</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
