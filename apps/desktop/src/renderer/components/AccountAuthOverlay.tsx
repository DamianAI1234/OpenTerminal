import React, { useEffect, useRef, useState } from 'react'
import { Cloud, Fingerprint, Lock, ShieldCheck, UserPlus } from 'lucide-react'
import { clearClientCaches, KeysVaultResponse, terminalApi } from '../lib/api'
import { CLIENT_APP_VERSION } from '../lib/gatewayConfig'
import { getCachedPreferences, replaceLocalPreferencesFromCloud } from '../lib/preferences'
import {
  CloudUserProfile,
  hydrateAndSyncAccountAfterAuth,
  signInWithSupabase,
  signUpWithSupabase
} from '../lib/supabaseAccount'

interface AccountAuthOverlayProps {
  onAuthenticated: (result: {
    profile: CloudUserProfile | null
    vault: KeysVaultResponse | null
    summaryText: string
  }) => void
}

export const AccountAuthOverlay: React.FC<AccountAuthOverlayProps> = ({ onAuthenticated }) => {
  const [tab, setTab] = useState<'SIGN_IN' | 'SIGN_UP'>('SIGN_IN')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [rememberTouchId, setRememberTouchId] = useState(true)
  const [biometricStatus, setBiometricStatus] = useState<{
    supported: boolean
    touchIdAvailable: boolean
    encryptionAvailable: boolean
    hasSavedCredentials: boolean
    savedEmail: string | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [touchIdBusy, setTouchIdBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [infoMsg, setInfoMsg] = useState('')
  const autoPromptedRef = useRef(false)

  const syncBridge = {
    exportLocalKeys: async () => (await terminalApi.exportKeysForSync()).keys,
    applyLocalKeys: async (keys: Record<string, string>) => terminalApi.updateKeys(keys),
    getLocalPrefs: () => getCachedPreferences() as Record<string, unknown>,
    applyLocalPrefs: (prefs: Record<string, unknown>) => replaceLocalPreferencesFromCloud(prefs),
    exportLocalPortfolio: () => terminalApi.exportPortfolioState(),
    restoreLocalPortfolio: (portfolio: Record<string, unknown>) => terminalApi.restorePortfolioState(portfolio)
  }

  const handleTouchIdUnlock = async (statusOverride?: {
    touchIdAvailable: boolean
  }): Promise<void> => {
    const bio = window.terminalBridge?.biometric
    if (!bio) return
    setErrorMsg('')
    setInfoMsg('')
    setBusy(true)
    setTouchIdBusy(true)
    try {
      const creds = await bio.unlock()
      const res = await signInWithSupabase({ email: creds.email, password: creds.password })
      const synced = await hydrateAndSyncAccountAfterAuth(res.session, res.profile, creds.password, syncBridge)
      clearClientCaches()
      const freshVault = await terminalApi.getKeysStatus().catch(() => null)
      const usedTouchId = statusOverride?.touchIdAvailable ?? biometricStatus?.touchIdAvailable
      onAuthenticated({
        profile: synced.profile,
        vault: freshVault,
        summaryText: `Unlocked via ${usedTouchId ? 'Touch ID' : 'macOS Keychain'} (${creds.email}).`
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Touch ID unlock failed.'
      if (!/cancel/i.test(msg)) setErrorMsg(msg)
    } finally {
      setBusy(false)
      setTouchIdBusy(false)
    }
  }

  useEffect(() => {
    const bio = window.terminalBridge?.biometric
    if (!bio) return
    let cancelled = false
    let autoTimer: number | null = null
    bio
      .getStatus()
      .then((st) => {
        if (cancelled) return
        setBiometricStatus(st)
        if (st.hasSavedCredentials && st.savedEmail) {
          setTab('SIGN_IN')
          setEmail((prev) => prev || st.savedEmail || '')
          // Automatically prompt native macOS Touch ID once when landing on the Login menu
          if (st.touchIdAvailable && !autoPromptedRef.current) {
            autoPromptedRef.current = true
            autoTimer = window.setTimeout(() => {
              if (!cancelled) {
                void handleTouchIdUnlock(st)
              }
            }, 220)
          }
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      if (autoTimer !== null) window.clearTimeout(autoTimer)
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setErrorMsg('')
    setInfoMsg('')

    const cleanEmail = email.trim().toLowerCase()
    if (!cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setErrorMsg('Enter a valid email address.')
      return
    }
    if (password.length < 8) {
      setErrorMsg('Password must be at least 8 characters (used to encrypt your API key vault).')
      return
    }

    if (tab === 'SIGN_UP') {
      if (!firstName.trim() || !lastName.trim()) {
        setErrorMsg('Enter both your First Name and Last Name (used to auto-configure SEC EDGAR access).')
        return
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.')
        return
      }
    }

    setBusy(true)
    try {
      if (tab === 'SIGN_UP') {
        const res = await signUpWithSupabase({
          firstName,
          lastName,
          email: cleanEmail,
          password
        })
        if (res.needsEmailConfirmation || !res.session) {
          setInfoMsg(
            `Account created for ${cleanEmail}! Check your inbox to confirm your email address, then switch to Sign In.`
          )
          setTab('SIGN_IN')
          return
        }
        const synced = await hydrateAndSyncAccountAfterAuth(res.session, res.profile, password, syncBridge)
        if (rememberTouchId && biometricStatus?.supported && window.terminalBridge?.biometric) {
          await window.terminalBridge.biometric.saveCredentials(cleanEmail, password).catch(() => {})
        }
        clearClientCaches()
        const freshVault = await terminalApi.getKeysStatus().catch(() => null)
        onAuthenticated({
          profile: synced.profile,
          vault: freshVault,
          summaryText: `Account created & synced (${synced.uploadedKeysCount} encrypted keys backed up).`
        })
      } else {
        const res = await signInWithSupabase({ email: cleanEmail, password })
        const synced = await hydrateAndSyncAccountAfterAuth(res.session, res.profile, password, syncBridge)
        if (rememberTouchId && biometricStatus?.supported && window.terminalBridge?.biometric) {
          await window.terminalBridge.biometric.saveCredentials(cleanEmail, password).catch(() => {})
        }
        clearClientCaches()
        const freshVault = await terminalApi.getKeysStatus().catch(() => null)
        onAuthenticated({
          profile: synced.profile,
          vault: freshVault,
          summaryText:
            synced.restoredKeysCount > 0
              ? `Signed in & restored ${synced.restoredKeysCount} encrypted API keys, layouts, and portfolio.`
              : `Signed in & synced your terminal profile.`
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.'
      if (/relation .* does not exist|Could not find the table/i.test(msg)) {
        setErrorMsg(
          'Supabase database tables are not initialized yet. Run supabase/schema.sql once in your Supabase SQL Editor.'
        )
      } else {
        setErrorMsg(msg)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99995,
        background: 'rgba(3, 5, 9, 0.96)',
        backdropFilter: 'blur(22px)',
        WebkitBackdropFilter: 'blur(22px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        overflow: 'auto'
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          width: '100%',
          maxWidth: 490,
          background: 'linear-gradient(165deg, #0b1018 0%, #06080d 100%)',
          border: '1px solid rgba(46, 232, 165, 0.34)',
          boxShadow: '0 28px 90px rgba(0,0,0,0.85), 0 0 55px rgba(46, 232, 165, 0.08)',
          borderRadius: 18,
          padding: 26,
          display: 'flex',
          flexDirection: 'column',
          gap: 15
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span
            className="badge badge-green"
            style={{ fontSize: 10, padding: '3px 9px', display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <Cloud size={11} />
            OPEN TERMINAL ACCOUNT SYNC
          </span>
          <span className="mono muted" style={{ fontSize: 10 }}>
            v{CLIENT_APP_VERSION}
          </span>
        </div>

        <div>
          <h2 style={{ margin: 0, fontSize: 21, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.02em' }}>
            {tab === 'SIGN_UP' ? 'Create Your OpenTerminal Account' : 'Sign In to OpenTerminal'}
          </h2>
          <p className="muted" style={{ margin: '5px 0 0', fontSize: 12, lineHeight: 1.5 }}>
            {tab === 'SIGN_UP'
              ? 'Your encrypted API keys, layouts, watchlists, and portfolio stay synced to your account across every Mac you use.'
              : 'Sign in to automatically restore your encrypted API keys, custom layouts, watchlist, and portfolio.'}
          </p>
        </div>

        {/* One-Tap macOS Touch ID / Keychain Quick-Unlock */}
        {biometricStatus?.hasSavedCredentials && (
          <button
            type="button"
            className="terminal-btn active"
            disabled={busy}
            onClick={() => void handleTouchIdUnlock()}
            style={{
              padding: '11px 16px',
              fontSize: 12.5,
              fontWeight: 700,
              background: 'linear-gradient(90deg, rgba(46,232,165,0.22), rgba(56,189,248,0.22))',
              borderColor: 'rgba(46,232,165,0.58)',
              color: '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8
            }}
          >
            <Fingerprint size={16} style={{ color: '#2ee8a5' }} />
            <span>
              {touchIdBusy
                ? biometricStatus.touchIdAvailable
                  ? 'Waiting for Touch ID...'
                  : 'Unlocking with macOS Keychain...'
                : biometricStatus.touchIdAvailable
                  ? 'Unlock with Touch ID'
                  : 'Unlock with macOS Keychain'}
              {!touchIdBusy && biometricStatus.savedEmail ? ` (${biometricStatus.savedEmail})` : ''}
            </span>
          </button>
        )}

        {/* Mode Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 6,
            padding: 4,
            background: '#070a10',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 10
          }}
        >
          <button
            type="button"
            className={`terminal-btn ${tab === 'SIGN_UP' ? 'active' : ''}`}
            style={{
              padding: '7px 10px',
              fontSize: 11.5,
              display: 'inline-flex',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 6
            }}
            onClick={() => {
              setTab('SIGN_UP')
              setErrorMsg('')
              setInfoMsg('')
            }}
          >
            <UserPlus size={13} />
            Create Account
          </button>
          <button
            type="button"
            className={`terminal-btn ${tab === 'SIGN_IN' ? 'active' : ''}`}
            style={{
              padding: '7px 10px',
              fontSize: 11.5,
              display: 'inline-flex',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 6
            }}
            onClick={() => {
              setTab('SIGN_IN')
              setErrorMsg('')
              setInfoMsg('')
            }}
          >
            <Lock size={13} />
            Sign In
          </button>
        </div>

        {/* Fields */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tab === 'SIGN_UP' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>
                  FIRST NAME
                </span>
                <input
                  className="input-dark"
                  style={{ padding: '7px 10px', fontSize: 12 }}
                  type="text"
                  placeholder="e.g. Alex"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  required
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 9.5 }}>
                  LAST NAME
                </span>
                <input
                  className="input-dark"
                  style={{ padding: '7px 10px', fontSize: 12 }}
                  type="text"
                  placeholder="e.g. Smith"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  required
                />
              </label>
            </div>
          )}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="mono muted" style={{ fontSize: 9.5 }}>
              EMAIL ADDRESS
            </span>
            <input
              className="input-dark"
              style={{ padding: '7px 10px', fontSize: 12 }}
              type="email"
              name="email"
              autoComplete="username"
              placeholder="alex@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus={tab === 'SIGN_IN'}
              required
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="mono muted" style={{ fontSize: 9.5 }}>
              PASSWORD (MIN 8 CHARS — ALSO ENCRYPTS YOUR API KEY VAULT)
            </span>
            <input
              className="input-dark"
              style={{ padding: '7px 10px', fontSize: 12 }}
              type="password"
              name="password"
              autoComplete={tab === 'SIGN_UP' ? 'new-password' : 'current-password'}
              placeholder="••••••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          {tab === 'SIGN_UP' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="mono muted" style={{ fontSize: 9.5 }}>
                CONFIRM PASSWORD
              </span>
              <input
                className="input-dark"
                style={{ padding: '7px 10px', fontSize: 12 }}
                type="password"
                placeholder="••••••••••••"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </label>
          )}

          {biometricStatus?.supported && (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 11.5,
                color: '#cbd5e1',
                cursor: 'pointer',
                marginTop: 2
              }}
            >
              <input
                type="checkbox"
                checked={rememberTouchId}
                onChange={(e) => setRememberTouchId(e.target.checked)}
                style={{ accentColor: '#2ee8a5' }}
              />
              <span>
                Save encrypted login to macOS Keychain for{' '}
                <strong style={{ color: '#2ee8a5' }}>
                  {biometricStatus.touchIdAvailable ? 'Touch ID Quick-Unlock' : 'Auto-Unlock'}
                </strong>
              </span>
            </label>
          )}
        </div>

        {errorMsg && (
          <div
            className="mono neg"
            style={{
              fontSize: 11,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(248, 113, 113, 0.08)',
              border: '1px solid rgba(248, 113, 113, 0.28)'
            }}
          >
            {errorMsg}
          </div>
        )}

        {infoMsg && (
          <div
            className="mono pos"
            style={{
              fontSize: 11,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(46, 232, 165, 0.08)',
              border: '1px solid rgba(46, 232, 165, 0.28)'
            }}
          >
            {infoMsg}
          </div>
        )}

        <button
          type="submit"
          className="terminal-btn active"
          disabled={busy}
          style={{
            padding: '10px 18px',
            fontSize: 12.5,
            fontWeight: 700,
            background: 'linear-gradient(90deg, rgba(46,232,165,0.24), rgba(56,189,248,0.24))',
            borderColor: 'rgba(46,232,165,0.55)',
            color: '#f8fafc'
          }}
        >
          {busy
            ? tab === 'SIGN_UP'
              ? 'Creating Account & Encrypting Vault...'
              : 'Signing In & Restoring Your Terminal...'
            : tab === 'SIGN_UP'
              ? 'Create Account & Continue →'
              : 'Sign In & Sync Terminal →'}
        </button>

        <div
          className="mono muted"
          style={{
            fontSize: 10,
            lineHeight: 1.5,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            paddingTop: 4,
            borderTop: '1px solid rgba(255,255,255,0.07)'
          }}
        >
          <ShieldCheck size={14} style={{ color: '#2ee8a5', flexShrink: 0, marginTop: 1 }} />
          <span>
            End-to-end AES-256-GCM encrypted API vault + auto-configured SEC EDGAR access. Zero plaintext API keys are
            stored in the cloud.
          </span>
        </div>
      </form>
    </div>
  )
}
