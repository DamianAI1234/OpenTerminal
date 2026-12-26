import React, { useEffect, useState } from 'react'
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
import { getCachedPreferences } from '../lib/preferences'
import {
  CloudReleasePolicy,
  CloudUserProfile,
  fetchCloudReleasePolicy,
  getStoredProfileSummary,
  publishCloudReleasePolicy,
  pushKeysToSupabaseCloud,
  schedulePushPortfolioToCloud,
  schedulePushPreferencesToCloud,
  signOutSupabase,
  subscribeCloudAccount
} from '../lib/supabaseAccount'

interface NewsSystemDeskProps {
  mode: 'TOP' | 'CN' | 'KEYS'
  symbol: string
  isActive?: boolean
}

const NEWS_FILTERS = ['ALL', 'FED', 'INFLATION', 'LABOR_PMI', 'RATES_CREDIT', 'M&A', 'DERIVATIVES', 'EARNINGS'] as const

const GROUP_TITLES: Record<'MACRO_GOV' | 'MARKET_DATA' | 'AI_MODELS', string> = {
  MACRO_GOV: '1. MACRO, WEATHER/COMMODITIES & US GOVERNMENT DATA APIS',
  MARKET_DATA: '2. LIVE EQUITIES, FUNDAMENTALS, OPTIONS, FX & CRYPTO APIS',
  AI_MODELS: '3. AI FINANCIAL ANALYST COPILOT MODELS'
}

const NON_SECRET_FIELDS = new Set(['SEC_USER_AGENT', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL'])

export const NewsSystemDesk: React.FC<NewsSystemDeskProps> = ({ mode, symbol, isActive = true }) => {
  const [category, setCategory] = useState<string>('ALL')
  const [items, setItems] = useState<Awaited<ReturnType<typeof terminalApi.getNewsFeed>>['items']>([])
  const [notes, setNotes] = useState<Awaited<ReturnType<typeof terminalApi.getResearchNotes>>['notes']>([])
  const [noteTitle, setNoteTitle] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [loading, setLoading] = useState(false)

  // Persistent API Key Vault & Multi-Monitor System Settings
  const [vault, setVault] = useState<KeysVaultResponse | null>(null)
  const [vaultError, setVaultError] = useState('')
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [displays, setDisplays] = useState<
    Array<{ index: number; label: string; width: number; height: number; isPrimary: boolean }>
  >([])
  const [statusBanner, setStatusBanner] = useState<{ text: string; isError?: boolean } | null>(null)

  // Cloud Gateway Connection, Admin Force-Update Publisher & Revocable Friend Invite Codes
  const initialConn = getGatewayConnection()
  const [connUrl, setConnUrl] = useState(initialConn.serverUrl)
  const [connToken, setConnToken] = useState(initialConn.inviteToken)
  const [gwStatus, setGwStatus] = useState<GatewayStatusResponse | null>(null)
  const [adminOverview, setAdminOverview] = useState<GatewayAdminOverview | null>(null)
  const [policyMinVer, setPolicyMinVer] = useState(CLIENT_APP_VERSION)
  const [policyLatestVer, setPolicyLatestVer] = useState(CLIENT_APP_VERSION)
  const [policyUrl, setPolicyUrl] = useState('')
  const [policyNotes, setPolicyNotes] = useState('')
  const [newInviteLabel, setNewInviteLabel] = useState('')
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<{ label: string; token: string } | null>(null)
  const [copiedToken, setCopiedToken] = useState(false)
  const [adminBusy, setAdminBusy] = useState(false)
  const [gwBanner, setGwBanner] = useState<{ text: string; isError?: boolean } | null>(null)
  const [showAdvancedGateway, setShowAdvancedGateway] = useState(false)

  // Supabase Account Cloud Sync & Owner-Only Dev Publisher Mode (RLS-enforced is_admin = true)
  const [cloudProfile, setCloudProfile] = useState<CloudUserProfile | null>(() => getStoredProfileSummary())
  const [cloudPolicy, setCloudPolicy] = useState<CloudReleasePolicy | null>(null)
  const [devMinVer, setDevMinVer] = useState(CLIENT_APP_VERSION)
  const [devLatestVer, setDevLatestVer] = useState(CLIENT_APP_VERSION)
  const [devDownloadUrl, setDevDownloadUrl] = useState('')
  const [devNotes, setDevNotes] = useState('')
  const [devReqKeys, setDevReqKeys] = useState<string[]>([
    'FRED_API_KEY',
    'FINNHUB_API_KEY',
    'FMP_API_KEY',
    'ALPHA_VANTAGE_API_KEY',
    'MASSIVE_API_KEY',
    'NOAA_API_KEY',
    'SEC_USER_AGENT'
  ])
  const [devBusy, setDevBusy] = useState(false)
  const [devBanner, setDevBanner] = useState<{ text: string; isError?: boolean } | null>(null)
  const [syncBusy, setSyncBusy] = useState(false)

  useEffect(() => {
    return subscribeCloudAccount((prof) => setCloudProfile(prof))
  }, [])

  const loadSupabasePolicy = (): void => {
    fetchCloudReleasePolicy(true)
      .then((pol) => {
        if (pol) {
          setCloudPolicy(pol)
          setDevMinVer(pol.min_required_version || CLIENT_APP_VERSION)
          setDevLatestVer(pol.latest_version || CLIENT_APP_VERSION)
          setDevDownloadUrl(pol.download_url || '')
          setDevNotes(pol.release_notes || '')
          if (Array.isArray(pol.required_keys) && pol.required_keys.length > 0) {
            setDevReqKeys(pol.required_keys)
          }
        }
      })
      .catch(() => {})
  }

  const loadGatewayAdmin = (): void => {
    terminalApi
      .getGatewayStatus()
      .then((st) => {
        setGwStatus(st)
        if (!st.gateway_mode || st.role === 'admin') {
          terminalApi
            .getGatewayAdminOverview()
            .then((ov) => {
              setAdminOverview(ov)
              setPolicyMinVer(ov.policy.min_required_version || CLIENT_APP_VERSION)
              setPolicyLatestVer(ov.policy.latest_version || CLIENT_APP_VERSION)
              setPolicyUrl(ov.policy.download_url || '')
              setPolicyNotes(ov.policy.release_notes || '')
            })
            .catch(() => {})
        } else {
          setAdminOverview(null)
        }
      })
      .catch(() => {})
  }

  const loadVault = (): void => {
    setVaultError('')
    terminalApi
      .getKeysStatus()
      .then((res) => {
        setVault(res)
        setVaultError('')
      })
      .catch((err) => {
        setVaultError(err instanceof Error ? err.message : 'Failed to connect to OpenTerminal API Key Vault')
      })
    loadGatewayAdmin()
    loadSupabasePolicy()
  }

  useEffect(() => {
    if (!isActive) return
    if (mode === 'KEYS') {
      loadVault()
      if (window.terminalBridge?.getDisplays) {
        window.terminalBridge.getDisplays().then(setDisplays).catch(() => {})
      }
      return
    }

    let cancelled = false
    setLoading(true)
    Promise.all([
      terminalApi.getNewsFeed(mode === 'CN' ? symbol : undefined, category),
      terminalApi.getResearchNotes(mode === 'CN' ? symbol : undefined)
    ])
      .then(([newsRes, notesRes]) => {
        if (!cancelled) {
          setItems(newsRes.items)
          setNotes(notesRes.notes)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, mode, symbol, category])

  const openUrl = (url: string): void => {
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleSaveNote = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!noteTitle.trim()) return
    await terminalApi.addResearchNote({
      symbol,
      title: noteTitle,
      body_md: noteBody
    })
    setNoteTitle('')
    setNoteBody('')
    const res = await terminalApi.getResearchNotes(mode === 'CN' ? symbol : undefined)
    setNotes(res.notes)
  }

  const handleSaveKeys = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(keyInputs)) {
      if (v && v.trim()) clean[k] = v.trim()
    }
    if (Object.keys(clean).length === 0) {
      setStatusBanner({ text: 'Enter one or more keys above to save. Existing saved keys remain safely persisted.' })
      return
    }
    setSaving(true)
    try {
      const res = await terminalApi.updateKeys(clean)
      setVault(res)
      setKeyInputs({})
      setStatusBanner({
        text: `Saved ${Object.keys(clean).length} key(s) permanently to ${res.vault_path} (persists across all updates).`
      })
    } catch (err) {
      setStatusBanner({ text: `Save failed: ${err instanceof Error ? err.message : 'Unknown error'}`, isError: true })
    } finally {
      setSaving(false)
    }
  }

  const handleClearKey = async (keyName: string): Promise<void> => {
    try {
      const res = await terminalApi.deleteKey(keyName)
      setVault(res)
      setStatusBanner({ text: `Cleared ${keyName} from permanent vault.` })
    } catch (err) {
      setStatusBanner({ text: `Clear failed: ${err instanceof Error ? err.message : 'Unknown error'}`, isError: true })
    }
  }

  const handleApplyConnection = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setAdminBusy(true)
    setGwBanner(null)
    try {
      setGatewayConnection({ serverUrl: connUrl.trim() || LOCAL_ENGINE_URL, inviteToken: connToken.trim() })
      clearClientCaches()
      const st = await terminalApi.getGatewayStatus()
      setGwStatus(st)
      loadVault()
      setGwBanner({
        text: st.gateway_mode
          ? `Connected to Cloud Gateway (${st.role.toUpperCase()} · ${st.user_label} · Key Rev #${st.key_revision}).`
          : `Connected to Local Engine (${st.engine_version}).`
      })
    } catch (err) {
      setGwBanner({ text: err instanceof Error ? err.message : 'Connection failed', isError: true })
    } finally {
      setAdminBusy(false)
    }
  }

  const handleResetLocal = (): void => {
    const next = resetToLocalEngine()
    setConnUrl(next.serverUrl)
    setConnToken('')
    clearClientCaches()
    loadVault()
    setGwBanner({ text: 'Switched back to Local Python Engine (http://127.0.0.1:8765).' })
  }

  const handlePublishPolicy = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setAdminBusy(true)
    setGwBanner(null)
    try {
      const res = await terminalApi.updateGatewayPolicy({
        min_required_version: policyMinVer,
        latest_version: policyLatestVer,
        download_url: policyUrl,
        release_notes: policyNotes
      })
      setAdminOverview((prev) => (prev ? { ...prev, policy: res.policy } : prev))
      setGwBanner({
        text: `Published forced update gate: clients below v${res.policy.min_required_version} are now locked out until updated.`
      })
    } catch (err) {
      setGwBanner({ text: err instanceof Error ? err.message : 'Failed to publish update policy', isError: true })
    } finally {
      setAdminBusy(false)
    }
  }

  const handleCreateInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!newInviteLabel.trim()) return
    setAdminBusy(true)
    setGwBanner(null)
    setCopiedToken(false)
    try {
      const res = await terminalApi.createGatewayInvite(newInviteLabel.trim(), 'member')
      setNewlyCreatedToken({ label: res.created.label, token: res.created.token })
      setNewInviteLabel('')
      setAdminOverview((prev) => (prev ? { ...prev, tokens: res.tokens } : prev))
      setGwBanner({ text: `Generated invite code for "${res.created.label}". Copy and send it privately now.` })
    } catch (err) {
      setGwBanner({ text: err instanceof Error ? err.message : 'Failed to create invite code', isError: true })
    } finally {
      setAdminBusy(false)
    }
  }

  const handleRevokeInvite = async (userId: string, label: string): Promise<void> => {
    setAdminBusy(true)
    setGwBanner(null)
    try {
      const res = await terminalApi.revokeGatewayInvite(userId)
      setAdminOverview((prev) => (prev ? { ...prev, tokens: res.tokens } : prev))
      setGwBanner({ text: `Revoked "${label}" — their terminal is now locked out immediately.` })
    } catch (err) {
      setGwBanner({ text: err instanceof Error ? err.message : 'Failed to revoke invite code', isError: true })
    } finally {
      setAdminBusy(false)
    }
  }

  const handleManualCloudSync = async (): Promise<void> => {
    setSyncBusy(true)
    setDevBanner(null)
    try {
      await pushKeysToSupabaseCloud(async () => (await terminalApi.exportKeysForSync()).keys)
      schedulePushPreferencesToCloud(getCachedPreferences() as Record<string, unknown>)
      schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
      setDevBanner({ text: 'Synced encrypted API keys, layouts, watchlist & portfolio to your OpenTerminal account.' })
    } catch (err) {
      setDevBanner({ text: err instanceof Error ? err.message : 'Cloud sync failed', isError: true })
    } finally {
      setSyncBusy(false)
    }
  }

  const handleDevPublishRelease = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setDevBusy(true)
    setDevBanner(null)
    try {
      const updated = await publishCloudReleasePolicy({
        min_required_version: devMinVer,
        latest_version: devLatestVer,
        download_url: devDownloadUrl,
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
      setDevBanner({
        text: `Published live! Every non-admin user below v${updated.min_required_version} is now locked until they install the update.`
      })
    } catch (err) {
      setDevBanner({ text: err instanceof Error ? err.message : 'Failed to publish release policy', isError: true })
    } finally {
      setDevBusy(false)
    }
  }

  const toggleDevReqKey = (k: string): void => {
    setDevReqKeys((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]))
  }

  if (mode === 'KEYS') {
    const providers = vault?.providers || {}
    const masks = vault?.key_masks || {}
    const registry = vault?.registry || []
    const configuredCount = Object.keys(masks).length
    const isManagedMember = Boolean(vault?.managed_by_gateway && vault?.role !== 'admin')
    const canManageGateway = !gwStatus?.gateway_mode || gwStatus?.role === 'admin'

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {vaultError && (
          <WorkspaceErrorBanner
            title="API Key Vault Load Error"
            message={vaultError}
            onRetry={loadVault}
          />
        )}
        {/* OpenTerminal Account & Cross-Device Encrypted Cloud Sync Card */}
        {cloudProfile && (
          <div
            className="section-card"
            style={{
              background: cloudProfile.is_admin ? 'rgba(251, 191, 36, 0.06)' : 'rgba(46, 232, 165, 0.06)',
              borderColor: cloudProfile.is_admin ? 'rgba(251, 191, 36, 0.35)' : 'rgba(46, 232, 165, 0.30)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: '#f8fafc' }}>
                  {cloudProfile.first_name || cloudProfile.last_name
                    ? `${cloudProfile.first_name} ${cloudProfile.last_name}`.trim()
                    : cloudProfile.email}
                </span>
                <span className="mono muted" style={{ fontSize: 11 }}>
                  ({cloudProfile.email})
                </span>
                {cloudProfile.is_admin ? (
                  <span className="badge badge-amber" style={{ fontSize: 9.5 }}>
                    ★ OWNER DEV MODE ACTIVE
                  </span>
                ) : (
                  <span className="badge badge-green" style={{ fontSize: 9.5 }}>
                    ● ENCRYPTED ACCOUNT SYNC ACTIVE
                  </span>
                )}
              </div>
              <div className="mono muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                Your API keys (AES-256-GCM encrypted), layouts, watchlists, and portfolio sync automatically with your
                account — sign in on any Mac to transfer everything instantly.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
              <button
                type="button"
                className="terminal-btn active"
                style={{ padding: '6px 12px', fontSize: 11 }}
                disabled={syncBusy}
                onClick={handleManualCloudSync}
              >
                {syncBusy ? 'Syncing...' : '↻ Sync Account Now'}
              </button>
              <button
                type="button"
                className="terminal-btn"
                style={{ padding: '6px 12px', fontSize: 11, color: '#f87171' }}
                onClick={() => void signOutSupabase()}
              >
                Sign Out
              </button>
            </div>
          </div>
        )}

        {/* OWNER-ONLY DEV MODE: Force Updates & Required Startup Keys Publisher (Invisible to Friends, RLS-Enforced) */}
        {cloudProfile?.is_admin && (
          <form
            onSubmit={handleDevPublishRelease}
            className="section-card"
            style={{
              borderColor: 'rgba(251, 191, 36, 0.42)',
              background: 'linear-gradient(160deg, rgba(251, 191, 36, 0.05) 0%, rgba(7, 10, 16, 0.96) 60%)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10
            }}
          >
            <div className="section-title">
              <span style={{ color: '#fbbf24' }}>★ OWNER DEV MODE // FORCE UPDATES &amp; REQUIRED API KEYS</span>
              <span className="mono muted" style={{ fontSize: 10 }}>
                SUPABASE RLS ADMIN ONLY · LIVE APP v{CLIENT_APP_VERSION}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>MIN REQUIRED VERSION (LOCKS OLDER APPS)</span>
                <input
                  className="input-dark"
                  style={{ padding: '6px 9px', fontSize: 11.5 }}
                  value={devMinVer}
                  onChange={(e) => setDevMinVer(e.target.value)}
                  placeholder="2.16.0"
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>LATEST RELEASE VERSION</span>
                <input
                  className="input-dark"
                  style={{ padding: '6px 9px', fontSize: 11.5 }}
                  value={devLatestVer}
                  onChange={(e) => setDevLatestVer(e.target.value)}
                  placeholder="2.16.0"
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>NEW .DMG DOWNLOAD URL (GITHUB RELEASE / DRIVE)</span>
                <input
                  className="input-dark"
                  style={{ padding: '6px 9px', fontSize: 11.5 }}
                  value={devDownloadUrl}
                  onChange={(e) => setDevDownloadUrl(e.target.value)}
                  placeholder="https://github.com/you/open-terminal/releases/latest"
                />
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="mono muted" style={{ fontSize: 9.5 }}>RELEASE NOTES SHOWN ON MANDATORY UPDATE LOCKOUT SCREEN</span>
              <textarea
                className="input-dark"
                rows={2}
                style={{ padding: '6px 9px', fontSize: 11, resize: 'vertical' }}
                value={devNotes}
                onChange={(e) => setDevNotes(e.target.value)}
                placeholder="What changed in this update..."
              />
            </label>

            <div>
              <div className="mono muted" style={{ fontSize: 9.5, marginBottom: 5 }}>
                REQUIRED STARTUP API KEYS (CHECK ANY KEY TO FORCE ALL USERS TO ADD IT ON NEXT LAUNCH):
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {registry
                  .filter((r) => r.group !== 'AI_MODELS')
                  .map((r) => {
                    const checked = devReqKeys.includes(r.key)
                    return (
                      <button
                        key={r.key}
                        type="button"
                        className={`terminal-btn ${checked ? 'active' : ''}`}
                        style={{
                          padding: '3px 9px',
                          fontSize: 10,
                          borderColor: checked ? 'rgba(251, 191, 36, 0.55)' : undefined,
                          color: checked ? '#fbbf24' : '#94a3b8'
                        }}
                        onClick={() => toggleDevReqKey(r.key)}
                      >
                        {checked ? '✓ ' : '+ '}
                        {r.label.split(' (')[0]}
                      </button>
                    )
                  })}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="terminal-btn"
                style={{ padding: '6px 11px', fontSize: 10.5 }}
                onClick={() =>
                  emitGatewayGate({
                    kind: 'UPDATE_REQUIRED',
                    currentVersion: CLIENT_APP_VERSION,
                    minRequiredVersion: devMinVer || '2.17.0',
                    latestVersion: devLatestVer || devMinVer || '2.17.0',
                    downloadUrl: devDownloadUrl,
                    releaseNotes: devNotes || 'Preview of the mandatory update lockout screen shown to friends.'
                  })
                }
              >
                Preview Friend Lockout Screen
              </button>

              <button
                type="submit"
                className="terminal-btn active"
                disabled={devBusy}
                style={{
                  padding: '7px 16px',
                  fontSize: 11.5,
                  fontWeight: 700,
                  borderColor: 'rgba(251, 191, 36, 0.6)',
                  color: '#fbbf24'
                }}
              >
                {devBusy ? 'Publishing Live...' : 'Publish Forced Update & Required Keys Live →'}
              </button>
            </div>
          </form>
        )}

        {devBanner && (
          <div
            className={`section-card mono ${devBanner.isError ? 'neg' : 'pos'}`}
            style={{
              padding: '8px 12px',
              fontSize: 11,
              borderColor: devBanner.isError ? 'rgba(248,113,113,0.35)' : 'rgba(46,232,165,0.35)'
            }}
          >
            {devBanner.text}
          </div>
        )}

        {/* Permanent Vault / Cloud Gateway Status Banner */}
        <div
          className="section-card"
          style={{
            background: isManagedMember ? 'rgba(56, 189, 248, 0.06)' : 'rgba(46, 232, 165, 0.06)',
            borderColor: isManagedMember ? 'rgba(56, 189, 248, 0.30)' : 'rgba(46, 232, 165, 0.28)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8
          }}
        >
          <div>
            <div className="mono" style={{ fontWeight: 700, color: isManagedMember ? '#38bdf8' : '#2ee8a5', fontSize: 11.5 }}>
              {isManagedMember
                ? `● Connected to OpenTerminal Cloud Gateway — All Shared API Feeds Synced (Key Rev #${vault?.key_revision ?? 1})`
                : gwStatus?.gateway_mode
                  ? `● Cloud Gateway Admin Connected — ${configuredCount} Server Keys Active (Key Rev #${vault?.key_revision ?? 1})`
                  : `● Local Encrypted Key Vault — ${configuredCount} API keys saved + synced to account`}
            </div>
            <div className="mono muted" style={{ fontSize: 10.5, marginTop: 2 }}>
              API keys stored locally at{' '}
              <strong className="cyan">{vault?.vault_path || '~/.config/open-terminal/keys.env'}</strong> (chmod 600)
              and backed up end-to-end encrypted to your account so they transfer across Macs &amp; survive all updates.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {statusBanner && (
              <span className={`badge ${statusBanner.isError ? 'badge-red' : 'badge-green'}`}>{statusBanner.text}</span>
            )}
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '4px 9px', fontSize: 10 }}
              onClick={() => setShowAdvancedGateway((v) => !v)}
            >
              {showAdvancedGateway ? 'Hide Self-Hosted Gateway' : 'Advanced: Self-Hosted Gateway'}
            </button>
          </div>
        </div>

        {/* Optional Self-Hosted Cloud Gateway Connection Switcher (Collapsed by default in Standalone Account Mode) */}
        {(showAdvancedGateway || isCloudGatewayTarget(connUrl) || gwStatus?.gateway_mode) && (
        <div className="section-card">
          <div className="section-title">
            <span>CLOUD GATEWAY &amp; ENGINE CONNECTION</span>
            <span className="mono" style={{ fontSize: 10, color: isCloudGatewayTarget(connUrl) ? '#38bdf8' : '#2ee8a5' }}>
              {isCloudGatewayTarget(connUrl) ? 'CLOUD GATEWAY MODE' : 'LOCAL ENGINE MODE'} · APP v{CLIENT_APP_VERSION}
            </span>
          </div>
          <form
            onSubmit={handleApplyConnection}
            style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1.4fr) minmax(200px, 1.1fr) auto auto', gap: 8, alignItems: 'center' }}
          >
            <input
              className="input-dark"
              style={{ padding: '6px 9px', fontSize: 11 }}
              type="text"
              placeholder="http://127.0.0.1:8765 or https://your-gateway.up.railway.app"
              value={connUrl}
              onChange={(e) => setConnUrl(e.target.value)}
            />
            <input
              className="input-dark"
              style={{ padding: '6px 9px', fontSize: 11 }}
              type="password"
              placeholder="Invite Code or Admin Token (ot_...)"
              value={connToken}
              onChange={(e) => setConnToken(e.target.value)}
            />
            <button type="submit" className="terminal-btn active" style={{ padding: '6px 12px', fontSize: 11 }} disabled={adminBusy}>
              {adminBusy ? 'Connecting...' : 'Connect'}
            </button>
            <button type="button" className="terminal-btn" style={{ padding: '6px 10px', fontSize: 11 }} onClick={handleResetLocal}>
              Use Local
            </button>
          </form>
          {gwBanner && (
            <div className={`mono ${gwBanner.isError ? 'neg' : 'pos'}`} style={{ fontSize: 10.5, marginTop: 7 }}>
              {gwBanner.text}
            </div>
          )}
        </div>
        )}

        {/* Admin Force-Update Gate Publisher & Revocable Friend Invite Manager (Only when Self-Hosted Gateway is expanded) */}
        {(showAdvancedGateway || gwStatus?.gateway_mode) && canManageGateway && adminOverview && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'start' }}>
            {/* Force-Update Policy Control */}
            <form onSubmit={handlePublishPolicy} className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-title">
                <span>ADMIN // FORCE-UPDATE LOCKOUT GATE</span>
                <span className={`badge ${adminOverview.gateway_mode ? 'badge-green' : 'badge-amber'}`} style={{ fontSize: 9 }}>
                  {adminOverview.gateway_mode ? 'ENFORCING 426 LOCKOUT' : 'LOCAL PREVIEW (DEPLOY TO ENFORCE)'}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span className="mono muted" style={{ fontSize: 9.5 }}>MIN REQUIRED VERSION (LOCKS OLDER APPS)</span>
                  <input
                    className="input-dark"
                    style={{ padding: '5px 8px', fontSize: 11 }}
                    value={policyMinVer}
                    onChange={(e) => setPolicyMinVer(e.target.value)}
                    placeholder="2.16.0"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span className="mono muted" style={{ fontSize: 9.5 }}>LATEST RELEASE VERSION</span>
                  <input
                    className="input-dark"
                    style={{ padding: '5px 8px', fontSize: 11 }}
                    value={policyLatestVer}
                    onChange={(e) => setPolicyLatestVer(e.target.value)}
                    placeholder="2.16.0"
                  />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>MACOS .DMG / GITHUB RELEASE DOWNLOAD URL</span>
                <input
                  className="input-dark"
                  style={{ padding: '5px 8px', fontSize: 11 }}
                  value={policyUrl}
                  onChange={(e) => setPolicyUrl(e.target.value)}
                  placeholder="https://github.com/you/open-terminal/releases/latest"
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>UPDATE NOTES SHOWN ON LOCKOUT SCREEN</span>
                <textarea
                  className="input-dark"
                  rows={2}
                  style={{ padding: '5px 8px', fontSize: 11, resize: 'vertical' }}
                  value={policyNotes}
                  onChange={(e) => setPolicyNotes(e.target.value)}
                  placeholder="Describe new features & synced server API keys..."
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>
                  Server Key Revision: <strong className="cyan">#{adminOverview.policy.key_revision}</strong>
                </span>
                <button type="submit" className="terminal-btn active" style={{ padding: '6px 14px', fontSize: 11 }} disabled={adminBusy}>
                  Publish Forced Update Policy
                </button>
              </div>
            </form>

            {/* Revocable Friend Invite Code Manager */}
            <div className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-title">
                <span>ADMIN // REVOCABLE FRIEND INVITE CODES</span>
                <span className="mono muted" style={{ fontSize: 10 }}>
                  {adminOverview.tokens.filter((t) => !t.revoked).length} ACTIVE
                </span>
              </div>
              <form onSubmit={handleCreateInvite} style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input-dark"
                  style={{ flex: 1, padding: '5px 8px', fontSize: 11 }}
                  placeholder="Friend name (e.g. Alex MacBook)..."
                  value={newInviteLabel}
                  onChange={(e) => setNewInviteLabel(e.target.value)}
                />
                <button type="submit" className="terminal-btn active" style={{ padding: '5px 12px', fontSize: 11 }} disabled={adminBusy}>
                  + Generate Code
                </button>
              </form>

              {newlyCreatedToken && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(46, 232, 165, 0.08)',
                    border: '1px solid rgba(46, 232, 165, 0.35)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5
                  }}
                >
                  <div className="mono pos" style={{ fontSize: 10, fontWeight: 700 }}>
                    ONE-TIME CODE FOR {newlyCreatedToken.label.toUpperCase()} (SHOWN ONCE — COPY NOW):
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <code className="mono" style={{ flex: 1, fontSize: 10.5, color: '#f8fafc', wordBreak: 'break-all' }}>
                      {newlyCreatedToken.token}
                    </code>
                    <button
                      type="button"
                      className="terminal-btn active"
                      style={{ padding: '4px 10px', fontSize: 10 }}
                      onClick={() => {
                        navigator.clipboard?.writeText(newlyCreatedToken.token).catch(() => {})
                        setCopiedToken(true)
                      }}
                    >
                      {copiedToken ? '✓ Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}

              {adminOverview.tokens.length === 0 ? (
                <div className="mono muted" style={{ fontSize: 10.5, padding: '8px 2px' }}>
                  No friend invite codes minted yet. Generate one above to give a friend instant access to your server feeds without sharing raw API keys.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Code</th>
                      <th>App Ver</th>
                      <th>Status</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminOverview.tokens.map((tok) => (
                      <tr key={tok.user_id}>
                        <td style={{ fontWeight: 600 }}>{tok.label}</td>
                        <td className="mono muted">{tok.token_prefix}</td>
                        <td className="mono">{tok.last_app_version ? `v${tok.last_app_version}` : '—'}</td>
                        <td>
                          <span className={`badge ${tok.revoked ? 'badge-red' : 'badge-green'}`} style={{ fontSize: 9 }}>
                            {tok.revoked ? 'REVOKED' : 'ACTIVE'}
                          </span>
                        </td>
                        <td className="num">
                          {!tok.revoked && (
                            <button
                              type="button"
                              className="terminal-btn"
                              style={{ padding: '2px 7px', fontSize: 9.5, color: '#f87171' }}
                              disabled={adminBusy}
                              onClick={() => handleRevokeInvite(tok.user_id, tok.label)}
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* Active Zero-Key & Configured Adapter Pill Strip (Matches 13_Settings.jpg!) */}
        <div className="section-card">
          <div className="section-title">
            <span>DATA PROVIDER STATUS</span>
            <span className="muted mono" style={{ fontSize: 9.5 }}>ZERO-KEY FEEDS + SAVED VAULT KEYS</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
            {Object.entries(providers).map(([k, ok]) => {
              const label = k
                .replace(/_configured/g, '')
                .replace(/_/g, ' ')
                .replace(/\b\w/g, (c) => c.toUpperCase())
              return (
                <span
                  key={k}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 10px',
                    borderRadius: 7,
                    background: ok ? 'rgba(46, 232, 165, 0.06)' : 'rgba(255, 255, 255, 0.025)',
                    border: `1px solid ${ok ? 'rgba(46, 232, 165, 0.25)' : 'var(--border-subtle)'}`,
                    fontSize: 11,
                    fontWeight: 500,
                    color: ok ? '#f1f5f9' : '#94a3b8'
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: ok ? '#2ee8a5' : '#475569',
                      boxShadow: ok ? '0 0 6px rgba(46, 232, 165, 0.75)' : undefined
                    }}
                  />
                  {label}
                </span>
              )
            })}
          </div>
        </div>

        {/* Categorized Persistent API Key Form — Hidden for Non-Admin Cloud Gateway Members */}
        {!isManagedMember && (
        <form onSubmit={handleSaveKeys} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'start' }}>
            {(['MACRO_GOV', 'MARKET_DATA'] as const).map((groupId) => {
              const entries = registry.filter((r) => r.group === groupId)
              const activeInGroup = entries.filter((e) => Boolean(masks[e.key])).length
              return (
                <div className="section-card" key={groupId}>
                  <div className="section-title">
                    <span>{GROUP_TITLES[groupId].replace(/^\d+\.\s*/, '')}</span>
                    <span className="muted mono" style={{ fontSize: 10 }}>
                      {activeInGroup} / {entries.length} ACTIVE
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {entries.map((entry, idx) => {
                      const savedMask = masks[entry.key]
                      const isPlain = NON_SECRET_FIELDS.has(entry.key)
                      const monoTag = entry.label.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()
                      return (
                        <div
                          key={entry.key}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(140px, 1.05fr) 74px minmax(140px, 1.3fr) auto',
                            alignItems: 'center',
                            gap: 8,
                            padding: '9px 2px',
                            borderBottom: idx < entries.length - 1 ? '1px solid rgba(255, 255, 255, 0.055)' : 'none'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                            <span
                              className="mono"
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: 7,
                                background: savedMask ? 'rgba(46, 232, 165, 0.14)' : 'rgba(255, 255, 255, 0.05)',
                                border: `1px solid ${savedMask ? 'rgba(46, 232, 165, 0.35)' : 'var(--border-subtle)'}`,
                                color: savedMask ? '#2ee8a5' : '#94a3b8',
                                fontSize: 9,
                                fontWeight: 700,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}
                            >
                              {monoTag}
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 11.5, color: '#f1f5f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {entry.label}
                              </div>
                              <div className="muted" style={{ fontSize: 9.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={entry.hint}>
                                {entry.hint}
                              </div>
                            </div>
                          </div>

                          <div>
                            {savedMask ? (
                              <span className="badge badge-green" style={{ fontSize: 9 }}>
                                ● Active
                              </span>
                            ) : vault?.required_status?.required_keys?.includes(entry.key) ? (
                              <span className="badge badge-amber" style={{ fontSize: 9 }}>
                                Required
                              </span>
                            ) : (
                              <span
                                className="badge"
                                style={{
                                  fontSize: 9,
                                  background: 'rgba(255,255,255,0.04)',
                                  color: '#94a3b8',
                                  border: '1px solid var(--border-subtle)'
                                }}
                              >
                                Optional
                              </span>
                            )}
                          </div>

                          <input
                            className="input-dark"
                            style={{ width: '100%', padding: '5px 8px', fontSize: 10.5 }}
                            type={isPlain ? 'text' : 'password'}
                            placeholder={
                              savedMask
                                ? `•••••••••• (${savedMask})`
                                : entry.key === 'SEC_USER_AGENT'
                                  ? 'Just type your email (e.g. you@gmail.com)'
                                  : `Enter ${entry.key}...`
                            }
                            value={keyInputs[entry.key] || ''}
                            onChange={(e) => setKeyInputs({ ...keyInputs, [entry.key]: e.target.value })}
                          />

                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            {entry.key === 'SEC_USER_AGENT' ? (
                              <span
                                className="badge badge-green"
                                style={{ padding: '4px 8px', fontSize: 9.5, whiteSpace: 'nowrap' }}
                                title="No signup needed — just enter your email"
                              >
                                No Signup
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="terminal-btn"
                                style={{ padding: '4px 8px', fontSize: 10, whiteSpace: 'nowrap' }}
                                onClick={() => openUrl(entry.signup)}
                              >
                                Get Key ↗
                              </button>
                            )}
                            {savedMask && (
                              <button
                                type="button"
                                className="terminal-btn"
                                style={{ padding: '4px 7px', fontSize: 10, color: '#f87171' }}
                                title={`Remove saved ${entry.key}`}
                                onClick={() => handleClearKey(entry.key)}
                              >
                                Clear
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>

          {/* AI Financial Analyst Models Group */}
          {(() => {
            const entries = registry.filter((r) => r.group === 'AI_MODELS')
            return (
              <div className="section-card">
                <div className="section-title">
                  <span>{GROUP_TITLES.AI_MODELS.replace(/^\d+\.\s*/, '')}</span>
                  <span className="muted mono" style={{ fontSize: 10 }}>
                    {entries.filter((e) => Boolean(masks[e.key])).length} / {entries.length} ACTIVE
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  {entries.map((entry) => {
                    const savedMask = masks[entry.key]
                    const isPlain = NON_SECRET_FIELDS.has(entry.key)
                    return (
                      <div
                        key={entry.key}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'minmax(130px, 1fr) 70px minmax(140px, 1.3fr) auto',
                          alignItems: 'center',
                          gap: 8,
                          padding: '8px 10px',
                          background: savedMask ? 'rgba(46, 232, 165, 0.04)' : '#07090d',
                          border: `1px solid ${savedMask ? 'rgba(46, 232, 165, 0.25)' : 'var(--border-subtle)'}`,
                          borderRadius: 8
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 11.5, color: '#f1f5f9' }}>{entry.label}</div>
                          <div className="muted" style={{ fontSize: 9.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={entry.hint}>
                            {entry.hint}
                          </div>
                        </div>
                        <div>
                          {savedMask ? (
                            <span className="badge badge-green" style={{ fontSize: 9 }}>● Active</span>
                          ) : (
                            <span className="badge" style={{ fontSize: 9, background: 'rgba(255,255,255,0.04)', color: '#94a3b8', border: '1px solid var(--border-subtle)' }}>
                              Optional
                            </span>
                          )}
                        </div>
                        <input
                          className="input-dark"
                          style={{ width: '100%', padding: '5px 8px', fontSize: 10.5 }}
                          type={isPlain ? 'text' : 'password'}
                          placeholder={savedMask ? `•••••••••• (${savedMask})` : `Enter ${entry.key}...`}
                          value={keyInputs[entry.key] || ''}
                          onChange={(e) => setKeyInputs({ ...keyInputs, [entry.key]: e.target.value })}
                        />
                        {savedMask ? (
                          <button
                            type="button"
                            className="terminal-btn"
                            style={{ padding: '4px 8px', fontSize: 10, color: '#f87171' }}
                            onClick={() => handleClearKey(entry.key)}
                          >
                            Clear
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="terminal-btn"
                            style={{ padding: '4px 8px', fontSize: 10 }}
                            onClick={() => openUrl(entry.signup)}
                          >
                            Get Key ↗
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button type="submit" className="terminal-btn active" style={{ padding: '7px 18px', fontSize: 11.5 }} disabled={saving}>
              {saving ? 'Saving to Vault...' : 'Save & Hot-Reload Keys to Permanent Vault'}
            </button>
            {statusBanner && (
              <span className={`mono ${statusBanner.isError ? 'neg' : 'pos'}`}>{statusBanner.text}</span>
            )}
          </div>
        </form>
        )}

        {/* Multi-Monitor Window Orchestration */}
        <div className="section-card">
          <div className="section-title">
            <span>MULTI-MONITOR WORKSPACE ORCHESTRATION</span>
            <span className="muted">{displays.length || 1} DISPLAY(S) DETECTED</span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <button
              className="terminal-btn"
              onClick={async () => {
                const res = await window.terminalBridge?.saveMonitorLayout()
                setStatusBanner({ text: `Saved ${res?.savedPopouts ?? 0} detached monitor window(s).` })
              }}
            >
              Save Multi-Monitor Window Layout
            </button>
            <button
              className="terminal-btn"
              onClick={async () => {
                const res = await window.terminalBridge?.restoreMonitorLayout()
                setStatusBanner({ text: `Restored ${res?.restoredPopouts ?? 0} detached monitor window(s).` })
              }}
            >
              Restore Detached Monitor Windows
            </button>
          </div>
          {displays.length > 0 && (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Monitor #</th>
                  <th>Display</th>
                  <th className="num">Resolution</th>
                  <th>Role</th>
                </tr>
              </thead>
              <tbody>
                {displays.map((d) => (
                  <tr key={d.index}>
                    <td className="mono amber">DISPLAY {d.index + 1}</td>
                    <td>{d.label}</td>
                    <td className="num">
                      {d.width} × {d.height}
                    </td>
                    <td>{d.isPrimary ? 'Primary Launchpad' : 'Secondary Pop-Out Target'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.55fr 1fr', gap: 8, minHeight: 0 }}>
      <div className="section-card" style={{ overflow: 'auto' }}>
        <div className="section-title">
          <span>{mode === 'CN' ? `CN // ${symbol} COMPANY NEWS & FILINGS` : 'TOP // REAL-TIME MACRO, FED & MARKET WIRE'}</span>
          <span className="muted">{loading ? 'REFRESHING...' : `${items.length} STORIES`}</span>
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
          {NEWS_FILTERS.map((f) => (
            <button
              key={f}
              className={`terminal-btn ${category === f ? 'active' : ''}`}
              onClick={() => setCategory(f)}
            >
              {f}
            </button>
          ))}
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Source</th>
              <th>Catalyst</th>
              <th>Headline</th>
            </tr>
          </thead>
          <tbody>
            {items.map((n) => (
              <tr key={n.item_id} style={{ cursor: 'pointer' }} onClick={() => openUrl(n.url)}>
                <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                  {n.published_ts.slice(5, 16).replace('T', ' ')}
                </td>
                <td className="mono amber">{n.source}</td>
                <td>
                  {n.tags.slice(0, 2).map((t) => (
                    <span
                      key={t}
                      className={`badge ${
                        n.sentiment === 'BULLISH'
                          ? 'badge-green'
                          : n.sentiment === 'BEARISH'
                            ? 'badge-red'
                            : 'badge-cyan'
                      }`}
                      style={{ marginRight: 3 }}
                    >
                      {t}
                    </span>
                  ))}
                </td>
                <td style={{ fontWeight: 500 }}>{n.headline}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Analyst Desk Research Pad */}
      <div className="section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="section-title">
          <span>DESK RESEARCH NOTES ({symbol})</span>
        </div>
        <form onSubmit={handleSaveNote} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            className="input-dark"
            placeholder={`Thesis / Note title for ${symbol}...`}
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
          />
          <textarea
            className="input-dark"
            rows={3}
            placeholder="Record macro/credit/options catalyst thesis..."
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
          />
          <button type="submit" className="terminal-btn active" style={{ alignSelf: 'flex-start' }}>
            + Pin Research Note
          </button>
        </form>

        <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {notes.map((nt) => (
            <div
              key={nt.note_id}
              style={{
                padding: 7,
                background: '#080c13',
                border: '1px solid var(--border-subtle)',
                borderRadius: 3
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <span className="mono cyan" style={{ fontWeight: 700 }}>
                  [{nt.symbol}] {nt.title}
                </span>
                <span className="mono muted" style={{ fontSize: 9.5 }}>
                  {nt.created_ts.slice(0, 16).replace('T', ' ')}
                </span>
              </div>
              <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>
                {nt.body_md}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
