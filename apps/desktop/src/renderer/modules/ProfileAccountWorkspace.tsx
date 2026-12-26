import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Cloud,
  Fingerprint,
  KeyRound,
  LogOut,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  User
} from 'lucide-react'
import { terminalApi } from '../lib/api'
import { CLIENT_APP_VERSION } from '../lib/gatewayConfig'
import { getCachedPreferences, replaceLocalPreferencesFromCloud } from '../lib/preferences'
import {
  buildAutoSecUserAgent,
  CloudUserProfile,
  getLocalAvatarUrl,
  hasCachedVaultEncryptionKey,
  pushKeysToSupabaseCloud,
  schedulePushPortfolioToCloud,
  schedulePushPreferencesToCloud,
  signOutSupabase,
  unlockAndSyncVaultWithPassword,
  updateUserAvatar,
  updateUserProfileName
} from '../lib/supabaseAccount'

interface ProfileAccountWorkspaceProps {
  profile: CloudUserProfile | null
  signedIn: boolean
  onBack: () => void
  onOpenSettings: () => void
  onRequestSignIn: () => void
  onProfileChanged: (next: CloudUserProfile | null) => void
}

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

export const ProfileAccountWorkspace: React.FC<ProfileAccountWorkspaceProps> = ({
  profile,
  signedIn,
  onBack,
  onOpenSettings,
  onRequestSignIn,
  onProfileChanged
}) => {
  const [localAvatar, setLocalAvatar] = useState<string | null>(() => profile?.avatar_url || getLocalAvatarUrl())
  const [firstName, setFirstName] = useState(profile?.first_name || '')
  const [lastName, setLastName] = useState(profile?.last_name || '')
  const [vaultPwd, setVaultPwd] = useState('')
  const [touchIdPwd, setTouchIdPwd] = useState('')
  const [bioStatus, setBioStatus] = useState<{
    supported: boolean
    touchIdAvailable: boolean
    encryptionAvailable: boolean
    hasSavedCredentials: boolean
    savedEmail: string | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<{ text: string; isError?: boolean } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    window.terminalBridge?.biometric?.getStatus().then(setBioStatus).catch(() => {})
  }, [])

  useEffect(() => {
    if (profile) {
      setFirstName(profile.first_name || '')
      setLastName(profile.last_name || '')
      if (profile.avatar_url !== undefined) setLocalAvatar(profile.avatar_url || null)
    }
  }, [profile])

  const effectiveAvatar = profile?.avatar_url ?? localAvatar
  const initials = getInitials(profile)
  const hasVaultKey = hasCachedVaultEncryptionKey()
  const hasEncryptedKeysCloud = Boolean(profile?.encrypted_keys_blob)
  const needsVaultUnlock = signedIn && (!hasVaultKey || !hasEncryptedKeysCloud)
  const hasPrefsCloud = Boolean(profile?.preferences && Object.keys(profile.preferences).length > 0)
  const hasPortfolioCloud = Boolean(
    profile?.portfolio &&
      typeof profile.portfolio === 'object' &&
      Boolean((profile.portfolio as { initialized?: boolean }).initialized)
  )

  const ringColor = profile?.is_admin
    ? 'rgba(251, 191, 36, 0.78)'
    : signedIn
      ? 'rgba(46, 232, 165, 0.70)'
      : 'rgba(148, 163, 184, 0.35)'

  const handleFileChange = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = ev.target.files?.[0]
    ev.target.value = ''
    if (!file) return
    setBusy(true)
    setBanner(null)
    try {
      const dataUrl = await resizeImageFileToAvatarDataUrl(file)
      setLocalAvatar(dataUrl)
      const updated = await updateUserAvatar(dataUrl)
      if (updated) onProfileChanged(updated)
      setBanner({ text: 'Profile picture updated and synced to your account.' })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Failed to update photo', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveAvatar = async (): Promise<void> => {
    setBusy(true)
    setBanner(null)
    try {
      setLocalAvatar(null)
      const updated = await updateUserAvatar(null)
      if (updated) onProfileChanged(updated)
      setBanner({ text: 'Profile picture reset to initials.' })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Failed to remove photo', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveName = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!firstName.trim() || !lastName.trim()) {
      setBanner({ text: 'Enter both your First Name and Last Name.', isError: true })
      return
    }
    setBusy(true)
    setBanner(null)
    try {
      const updated = await updateUserProfileName(firstName, lastName)
      if (updated) onProfileChanged(updated)
      if (profile?.email) {
        const secHdr = buildAutoSecUserAgent(firstName, lastName, profile.email)
        await terminalApi.updateKeys({ SEC_USER_AGENT: secHdr }).catch(() => {})
      }
      setBanner({ text: 'Profile name saved & SEC EDGAR identity updated.' })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Failed to save profile', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleUnlockAndBackup = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!vaultPwd.trim()) return
    setBusy(true)
    setBanner(null)
    try {
      const res = await unlockAndSyncVaultWithPassword(vaultPwd, {
        exportLocalKeys: async () => (await terminalApi.exportKeysForSync()).keys,
        applyLocalKeys: async (keys) => terminalApi.updateKeys(keys),
        getLocalPrefs: () => getCachedPreferences() as Record<string, unknown>,
        applyLocalPrefs: (prefs) => replaceLocalPreferencesFromCloud(prefs),
        exportLocalPortfolio: () => terminalApi.exportPortfolioState(),
        restoreLocalPortfolio: (portfolio) => terminalApi.restorePortfolioState(portfolio)
      })
      setVaultPwd('')
      if (res.profile) onProfileChanged(res.profile)
      if (profile?.email && bioStatus?.supported && window.terminalBridge?.biometric) {
        const nextBio = await window.terminalBridge.biometric.saveCredentials(profile.email, vaultPwd).catch(() => null)
        if (nextBio) setBioStatus(nextBio)
      }
      setBanner({
        text: `Encrypted & synced ${res.uploadedKeysCount} API keys, your workspace layouts, and your portfolio to the cloud!`
      })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Invalid password or sync failed', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    setBusy(true)
    setBanner(null)
    try {
      const keysOk = await pushKeysToSupabaseCloud(async () => (await terminalApi.exportKeysForSync()).keys)
      schedulePushPreferencesToCloud(getCachedPreferences() as Record<string, unknown>)
      schedulePushPortfolioToCloud(() => terminalApi.exportPortfolioState())
      setBanner({
        text: keysOk
          ? 'All encrypted API keys, layouts, watchlists, and portfolio holdings synced to your account.'
          : 'Synced layouts & portfolio. Enter your account password below once to encrypt & back up API keys.'
      })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Cloud sync failed', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleEnableTouchId = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!profile?.email || !touchIdPwd.trim() || !window.terminalBridge?.biometric) return
    setBusy(true)
    setBanner(null)
    try {
      // Verify password against Supabase before storing into macOS Keychain
      await unlockAndSyncVaultWithPassword(touchIdPwd, {
        exportLocalKeys: async () => (await terminalApi.exportKeysForSync()).keys,
        applyLocalKeys: async (keys) => terminalApi.updateKeys(keys),
        getLocalPrefs: () => getCachedPreferences() as Record<string, unknown>,
        applyLocalPrefs: (prefs) => replaceLocalPreferencesFromCloud(prefs),
        exportLocalPortfolio: () => terminalApi.exportPortfolioState(),
        restoreLocalPortfolio: (portfolio) => terminalApi.restorePortfolioState(portfolio)
      })
      const nextBio = await window.terminalBridge.biometric.saveCredentials(profile.email, touchIdPwd)
      setBioStatus(nextBio)
      setTouchIdPwd('')
      setBanner({
        text: nextBio.touchIdAvailable
          ? 'Touch ID + macOS Keychain Unlock enabled on this Mac!'
          : 'macOS Keychain Auto-Unlock enabled on this Mac!'
      })
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Could not verify password for Touch ID setup', isError: true })
    } finally {
      setBusy(false)
    }
  }

  const handleDisableTouchId = async (): Promise<void> => {
    if (!window.terminalBridge?.biometric) return
    setBusy(true)
    try {
      const nextBio = await window.terminalBridge.biometric.clear()
      setBioStatus(nextBio)
      setBanner({ text: 'Removed saved Touch ID / macOS Keychain credentials from this Mac.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '18px 20px 36px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      {/* Top Navigation Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            className="terminal-btn"
            style={{ padding: '6px 12px', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={onBack}
          >
            <ArrowLeft size={13} />
            Back to Dashboard
            <span className="mono muted" style={{ fontSize: 9.5, marginLeft: 2 }}>
              (Esc)
            </span>
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.02em' }}>
              Account &amp; Profile
            </h1>
            <div className="mono muted" style={{ fontSize: 10.5 }}>
              OPEN TERMINAL v{CLIENT_APP_VERSION} · CROSS-DEVICE ENCRYPTED ACCOUNT SYNC
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className="terminal-btn"
            style={{ padding: '6px 12px', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={onOpenSettings}
          >
            <Settings size={12} style={{ color: '#38bdf8' }} />
            {profile?.is_admin ? 'Owner Dev Mode & API Settings' : 'API Settings'}
          </button>
          {signedIn ? (
            <button
              type="button"
              className="terminal-btn"
              style={{
                padding: '6px 12px',
                fontSize: 11,
                color: '#f87171',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6
              }}
              onClick={async () => {
                await signOutSupabase()
                onProfileChanged(null)
                onRequestSignIn()
              }}
            >
              <LogOut size={12} />
              Sign Out
            </button>
          ) : (
            <button type="button" className="terminal-btn active" style={{ padding: '6px 14px', fontSize: 11 }} onClick={onRequestSignIn}>
              Sign In / Create Account
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`section-card mono ${banner.isError ? 'neg' : 'pos'}`}
          style={{
            padding: '10px 14px',
            fontSize: 11.5,
            borderColor: banner.isError ? 'rgba(248,113,113,0.4)' : 'rgba(46,232,165,0.4)',
            background: banner.isError ? 'rgba(248,113,113,0.07)' : 'rgba(46,232,165,0.07)'
          }}
        >
          {banner.text}
        </div>
      )}

      {/* Hero Profile Identity & Avatar Card */}
      <div
        className="section-card"
        style={{
          padding: 22,
          display: 'grid',
          gridTemplateColumns: '210px 1fr',
          gap: 24,
          alignItems: 'center'
        }}
      >
        {/* Left: Large 96px Customizable Circular Avatar */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            title="Click to upload a custom profile picture"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            style={{
              position: 'relative',
              width: 104,
              height: 104,
              borderRadius: '50%',
              padding: 0,
              cursor: 'pointer',
              border: `2.5px solid ${ringColor}`,
              boxShadow: `0 0 28px ${ringColor.replace(/0\.\d+\)/, '0.22)')}`,
              background: profile?.is_admin
                ? 'linear-gradient(135deg, rgba(251,191,36,0.22), rgba(46,232,165,0.18))'
                : 'linear-gradient(135deg, rgba(46,232,165,0.18), rgba(56,189,248,0.22))',
              overflow: 'hidden',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#f8fafc',
              fontSize: 32,
              fontWeight: 700
            }}
          >
            {effectiveAvatar ? (
              <img
                src={effectiveAvatar}
                alt="Profile"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            ) : (
              initials || <User size={38} />
            )}
            <span
              style={{
                position: 'absolute',
                inset: 'auto 0 0 0',
                height: 28,
                background: 'rgba(5, 7, 12, 0.78)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                fontSize: 10,
                color: '#e2e8f0'
              }}
            >
              <Camera size={11} />
              Edit
            </span>
          </button>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              className="terminal-btn active"
              disabled={busy}
              style={{ padding: '5px 11px', fontSize: 10.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() => fileInputRef.current?.click()}
            >
              <Camera size={11} />
              {effectiveAvatar ? 'Change Picture' : 'Upload Picture'}
            </button>
            {effectiveAvatar && (
              <button
                type="button"
                className="terminal-btn"
                disabled={busy}
                style={{ padding: '5px 9px', fontSize: 10.5, color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onClick={handleRemoveAvatar}
              >
                <Trash2 size={11} />
                Remove
              </button>
            )}
          </div>
          <div className="mono muted" style={{ fontSize: 9.5, textAlign: 'center' }}>
            PNG, JPG, or WebP · Auto-cropped to circle &amp; synced
          </div>
        </div>

        {/* Right: Editable Account Details */}
        <form onSubmit={handleSaveName} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 17, fontWeight: 700, color: '#f8fafc' }}>
              {profile?.first_name || profile?.last_name
                ? `${profile.first_name} ${profile.last_name}`.trim()
                : profile?.email || 'Not Signed In'}
            </span>
            {profile?.is_admin ? (
              <span className="badge badge-amber" style={{ fontSize: 10 }}>
                ★ OWNER DEV MODE
              </span>
            ) : signedIn ? (
              <span className="badge badge-green" style={{ fontSize: 10 }}>
                ● CLOUD SYNCED ACCOUNT
              </span>
            ) : (
              <span className="badge badge-red" style={{ fontSize: 10 }}>
                SIGNED OUT
              </span>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="mono muted" style={{ fontSize: 9.5 }}>FIRST NAME</span>
              <input
                className="input-dark"
                style={{ padding: '7px 10px', fontSize: 12 }}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="First name"
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="mono muted" style={{ fontSize: 9.5 }}>LAST NAME</span>
              <input
                className="input-dark"
                style={{ padding: '7px 10px', fontSize: 12 }}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last name"
              />
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="mono muted" style={{ fontSize: 9.5 }}>ACCOUNT EMAIL (AUTO-CONFIGURES SEC EDGAR ACCESS)</span>
            <input
              className="input-dark"
              style={{ padding: '7px 10px', fontSize: 12, opacity: 0.78 }}
              value={profile?.email || ''}
              disabled
            />
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="submit" className="terminal-btn active" disabled={busy || !signedIn} style={{ padding: '7px 16px', fontSize: 11.5 }}>
              {busy ? 'Saving...' : 'Save Profile Changes'}
            </button>
          </div>
        </form>
      </div>

      {/* Initial One-Time Encrypted Vault Backup Prompt (shown only if pending) */}
      {needsVaultUnlock && (
        <form
          onSubmit={handleUnlockAndBackup}
          className="section-card"
          style={{
            padding: 18,
            borderColor: 'rgba(251, 191, 36, 0.45)',
            background: 'rgba(251, 191, 36, 0.055)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={15} style={{ color: '#fbbf24' }} />
            <span className="mono" style={{ fontWeight: 700, fontSize: 12, color: '#fbbf24' }}>
              FINISH INITIAL ENCRYPTED CLOUD BACKUP
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
            Enter your OpenTerminal account password once to derive your client-side <strong>AES-256-GCM</strong> key
            and back up all your local API keys, layouts, watchlists, and portfolio to the cloud. After this, everything
            syncs automatically across Macs.
          </div>
          <div style={{ display: 'flex', gap: 8, maxWidth: 460 }}>
            <input
              className="input-dark"
              type="password"
              style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
              placeholder="Enter your account password..."
              value={vaultPwd}
              onChange={(e) => setVaultPwd(e.target.value)}
            />
            <button type="submit" className="terminal-btn active" disabled={busy} style={{ padding: '7px 16px', fontSize: 11.5 }}>
              {busy ? 'Encrypting...' : 'Encrypt & Sync Now →'}
            </button>
          </div>
        </form>
      )}

      {/* Native macOS Touch ID & Keychain Quick-Unlock Card */}
      {bioStatus?.supported && signedIn && (
        <div className="section-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Fingerprint size={14} style={{ color: '#2ee8a5' }} />
              MACOS TOUCH ID &amp; KEYCHAIN QUICK-UNLOCK
            </span>
            <span className={`badge ${bioStatus.hasSavedCredentials ? 'badge-green' : 'badge-amber'}`} style={{ fontSize: 9.5 }}>
              {bioStatus.hasSavedCredentials ? '● ENABLED ON THIS MAC' : 'NOT ENABLED'}
            </span>
          </div>

          {bioStatus.hasSavedCredentials ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Your account credentials are encrypted natively in <strong>macOS Keychain</strong> (<code>safeStorage</code>).
                Next time you sign in on this Mac, tap{' '}
                <strong style={{ color: '#2ee8a5' }}>{bioStatus.touchIdAvailable ? 'Touch ID' : 'Keychain Unlock'}</strong>{' '}
                instead of typing your password.
              </div>
              <button
                type="button"
                className="terminal-btn"
                disabled={busy}
                style={{ padding: '6px 12px', fontSize: 11, color: '#f87171' }}
                onClick={handleDisableTouchId}
              >
                Disable &amp; Forget Mac
              </button>
            </div>
          ) : (
            <form onSubmit={handleEnableTouchId} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Verify your OpenTerminal password once to store it encrypted inside <strong>macOS Keychain</strong> and
                enable 1-tap <strong>{bioStatus.touchIdAvailable ? 'Touch ID' : 'Keychain'}</strong> sign-in on this Mac.
              </div>
              <div style={{ display: 'flex', gap: 8, maxWidth: 460 }}>
                <input
                  className="input-dark"
                  type="password"
                  style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
                  placeholder="Account password..."
                  value={touchIdPwd}
                  onChange={(e) => setTouchIdPwd(e.target.value)}
                />
                <button type="submit" className="terminal-btn active" disabled={busy} style={{ padding: '7px 14px', fontSize: 11 }}>
                  {busy ? 'Enabling...' : bioStatus.touchIdAvailable ? 'Enable Touch ID' : 'Enable Keychain Unlock'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Cross-Device Cloud Sync Matrix */}
      <div className="section-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="section-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Cloud size={13} style={{ color: '#2ee8a5' }} />
            CROSS-DEVICE ACCOUNT SYNC STATUS
          </span>
          <button
            type="button"
            className="terminal-btn active"
            disabled={busy || !signedIn}
            style={{ padding: '4px 11px', fontSize: 10.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={handleSyncNow}
          >
            <RefreshCw size={11} />
            Sync All Now
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
          {[
            {
              title: 'Encrypted API Keys',
              detail: hasEncryptedKeysCloud ? 'AES-256-GCM backed up in cloud' : 'Pending initial password sync',
              ok: hasEncryptedKeysCloud
            },
            {
              title: 'Layouts & Watchlist',
              detail: hasPrefsCloud ? 'Synced across Macs' : 'Auto-syncs on next layout edit',
              ok: hasPrefsCloud || signedIn
            },
            {
              title: 'Portfolio & Positions',
              detail: hasPortfolioCloud ? 'Full ledger backed up' : 'Auto-syncs on portfolio changes',
              ok: hasPortfolioCloud || signedIn
            },
            {
              title: 'Avatar & SEC Identity',
              detail: effectiveAvatar ? 'Custom photo + SEC synced' : 'Initials + SEC auto-configured',
              ok: signedIn
            }
          ].map((card) => (
            <div
              key={card.title}
              style={{
                padding: 12,
                borderRadius: 10,
                background: '#070a10',
                border: `1px solid ${card.ok ? 'rgba(46, 232, 165, 0.25)' : 'rgba(251, 191, 36, 0.30)'}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 5
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11.5, color: '#f8fafc' }}>
                <CheckCircle2 size={13} style={{ color: card.ok ? '#2ee8a5' : '#fbbf24' }} />
                {card.title}
              </div>
              <div className="muted" style={{ fontSize: 10.5, lineHeight: 1.4 }}>
                {card.detail}
              </div>
            </div>
          ))}
        </div>

        <div className="mono muted" style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', gap: 6 }}>
          <ShieldCheck size={13} style={{ color: '#2ee8a5' }} />
          Sign in on any new Mac with your email &amp; password to automatically restore your profile photo, encrypted
          API keys, custom Markets panels, watchlists, ratio presets, and portfolio.
        </div>
      </div>
    </div>
  )
}
