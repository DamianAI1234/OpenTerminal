import React, { useMemo, useState } from 'react'
import { ExternalLink, KeyRound, Lock, ShieldCheck, Sparkles } from 'lucide-react'
import { clearClientCaches, KeysVaultResponse, terminalApi } from '../lib/api'
import { CLIENT_APP_VERSION } from '../lib/gatewayConfig'

export const DEFAULT_REQUIRED_DATA_KEYS = [
  'FRED_API_KEY',
  'FINNHUB_API_KEY',
  'FMP_API_KEY',
  'ALPHA_VANTAGE_API_KEY',
  'MASSIVE_API_KEY',
  'NOAA_API_KEY',
  'SEC_USER_AGENT'
] as const

export const DEFAULT_REQUIRED_AI_ANY_OF = [
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OLLAMA_MODEL'
] as const

const PRIMARY_FREE_AI_KEYS = ['GEMINI_API_KEY', 'GROQ_API_KEY'] as const
const EXTRA_AI_KEYS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OLLAMA_MODEL'] as const
const PLAIN_TEXT_KEYS = new Set(['SEC_USER_AGENT', 'OLLAMA_MODEL', 'OLLAMA_BASE_URL'])

export function evaluateRequiredKeys(
  vault: KeysVaultResponse | null,
  overrideRequiredKeys?: string[],
  overrideAiAnyOf?: string[]
): {
  complete: boolean
  requiredKeys: string[]
  missingKeys: string[]
  aiAnyOf: string[]
  aiSatisfied: boolean
  completedCount: number
  totalCount: number
} {
  const masks = vault?.key_masks || {}
  const reqKeys =
    overrideRequiredKeys && overrideRequiredKeys.length > 0
      ? overrideRequiredKeys
      : vault?.required_status?.required_keys || [...DEFAULT_REQUIRED_DATA_KEYS]
  const aiAnyOf =
    overrideAiAnyOf && overrideAiAnyOf.length > 0
      ? overrideAiAnyOf
      : vault?.required_status?.ai_any_of || [...DEFAULT_REQUIRED_AI_ANY_OF]

  const missingKeys = reqKeys.filter((k) => !masks[k])
  const aiSatisfied = aiAnyOf.length === 0 || aiAnyOf.some((k) => Boolean(masks[k]))
  const completedCount = reqKeys.length - missingKeys.length + (aiAnyOf.length > 0 && aiSatisfied ? 1 : 0)
  const totalCount = reqKeys.length + (aiAnyOf.length > 0 ? 1 : 0)

  return {
    complete: missingKeys.length === 0 && aiSatisfied,
    requiredKeys: reqKeys,
    missingKeys,
    aiAnyOf,
    aiSatisfied,
    completedCount,
    totalCount
  }
}

interface RequiredKeysOnboardingOverlayProps {
  vault: KeysVaultResponse
  overrideRequiredKeys?: string[]
  overrideAiAnyOf?: string[]
  onVaultUpdated: (next: KeysVaultResponse) => void
}

export const RequiredKeysOnboardingOverlay: React.FC<RequiredKeysOnboardingOverlayProps> = ({
  vault,
  overrideRequiredKeys,
  overrideAiAnyOf,
  onVaultUpdated
}) => {
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [editingProfile, setEditingProfile] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showOtherAi, setShowOtherAi] = useState(false)
  const [banner, setBanner] = useState<{ text: string; isError?: boolean } | null>(null)

  const registryMap = useMemo(() => {
    const map = new Map<string, KeysVaultResponse['registry'][number]>()
    for (const item of vault.registry || []) map.set(item.key, item)
    return map
  }, [vault.registry])

  const status = useMemo(
    () => evaluateRequiredKeys(vault, overrideRequiredKeys, overrideAiAnyOf),
    [vault, overrideRequiredKeys, overrideAiAnyOf]
  )

  const masks = vault.key_masks || {}
  const secSaved = Boolean(masks['SEC_USER_AGENT'])
  const dataApiKeys = useMemo(
    () => status.requiredKeys.filter((k) => k !== 'SEC_USER_AGENT'),
    [status.requiredKeys]
  )
  const dataApiSavedCount = dataApiKeys.filter((k) => Boolean(masks[k])).length
  const pct = status.totalCount > 0 ? Math.round((status.completedCount / status.totalCount) * 100) : 100
  const remainingCount = status.totalCount - status.completedCount
  const profileDraftReady = Boolean(firstName.trim() && lastName.trim() && email.trim().includes('@'))
  const pendingTypedCount =
    Object.values(inputs).filter((v) => v && v.trim().length > 0).length + (profileDraftReady ? 1 : 0)

  const openExternal = (url: string): void => {
    if (!url) return
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleOpenAllMissingSignups = (): void => {
    const urls: string[] = []
    for (const key of status.missingKeys) {
      if (key === 'SEC_USER_AGENT') continue // No signup required for SEC header
      const entry = registryMap.get(key)
      if (entry?.signup && !urls.includes(entry.signup)) urls.push(entry.signup)
    }
    if (!status.aiSatisfied) {
      const gemini = registryMap.get('GEMINI_API_KEY')
      if (gemini?.signup) urls.push(gemini.signup)
    }
    for (const u of urls) openExternal(u)
    setBanner({
      text: `Opened ${urls.length} free API signup page(s) in your browser. Paste each key below as you receive it.`
    })
  }

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const payload: Record<string, string> = {}

    // Auto-build SEC EDGAR compliance header from First Name + Last Name + Email
    const fn = firstName.trim()
    const ln = lastName.trim()
    const em = email.trim()
    if (fn || ln || em) {
      if (!fn || !ln || !em.includes('@') || !em.includes('.')) {
        setBanner({
          text: 'Please enter your First Name, Last Name, and a valid Email address to complete your profile.',
          isError: true
        })
        return
      }
      const cleanName = `${fn}${ln}`.replace(/[^A-Za-z0-9._-]/g, '') || 'OpenTerminalUser'
      payload['SEC_USER_AGENT'] = `${cleanName}/OpenTerminal (${em})`
    }

    for (const [k, v] of Object.entries(inputs)) {
      if (v && v.trim()) {
        let clean = v.trim()
        if (k === 'SEC_USER_AGENT' && clean.includes('@') && !clean.includes('(') && !clean.includes('/')) {
          clean = `OpenTerminal/2.16 (${clean})`
        }
        payload[k] = clean
      }
    }
    if (Object.keys(payload).length === 0) {
      setBanner({
        text: `Fill in your profile or paste at least one API key above to save (${remainingCount} remaining to unlock).`,
        isError: true
      })
      return
    }
    setSaving(true)
    setBanner(null)
    try {
      const updated = await terminalApi.updateKeys(payload)
      clearClientCaches()
      setInputs({})
      if (payload['SEC_USER_AGENT']) {
        setFirstName('')
        setLastName('')
        setEmail('')
        setEditingProfile(false)
      }
      onVaultUpdated(updated)
      const nextStatus = evaluateRequiredKeys(updated, overrideRequiredKeys, overrideAiAnyOf)
      if (nextStatus.complete) {
        setBanner({ text: 'All required API keys saved permanently — unlocking OpenTerminal...' })
      } else {
        setBanner({
          text: `Saved ${Object.keys(payload).length} key(s) permanently to ~/.config/open-terminal/keys.env (${
            nextStatus.totalCount - nextStatus.completedCount
          } remaining).`
        })
      }
    } catch (err) {
      setBanner({ text: err instanceof Error ? err.message : 'Failed to save API keys', isError: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99990,
        background: 'rgba(3, 5, 9, 0.96)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        overflow: 'auto'
      }}
    >
      <form
        onSubmit={handleSave}
        style={{
          width: '100%',
          maxWidth: 840,
          maxHeight: '92vh',
          overflowY: 'auto',
          background: 'linear-gradient(165deg, #0b1018 0%, #06080d 100%)',
          border: '1px solid rgba(46, 232, 165, 0.32)',
          boxShadow: '0 28px 90px rgba(0,0,0,0.82), 0 0 50px rgba(46, 232, 165, 0.08)',
          borderRadius: 18,
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 16
        }}
      >
        {/* Top Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span className="badge badge-amber" style={{ fontSize: 10, padding: '3px 9px', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Lock size={11} />
                {status.completedCount > 0 ? 'REQUIRED API KEYS SETUP IN PROGRESS' : 'FIRST-TIME SETUP REQUIRED'}
              </span>
              <span className="mono muted" style={{ fontSize: 10 }}>
                OPEN TERMINAL v{CLIENT_APP_VERSION}
              </span>
            </div>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.02em' }}>
              Connect Your Free API Keys to Unlock OpenTerminal
            </h2>
            <p className="muted" style={{ margin: '5px 0 0', fontSize: 12, lineHeight: 1.5, maxWidth: 640 }}>
              Click <strong style={{ color: '#2ee8a5' }}>Get Free Key ↗</strong> beside each data feed, create your free
              key, and paste it in. Keys are saved permanently on your Mac (<code className="cyan">~/.config/open-terminal/keys.env</code>)
              and never reset when updating the app.
            </p>
          </div>

          <button
            type="button"
            className="terminal-btn"
            style={{
              padding: '7px 12px',
              fontSize: 11,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              borderColor: 'rgba(56, 189, 248, 0.4)',
              color: '#38bdf8'
            }}
            onClick={handleOpenAllMissingSignups}
          >
            <ExternalLink size={12} />
            Open All Missing Signups ↗
          </button>
        </div>

        {/* Progress Bar */}
        <div
          style={{
            padding: '10px 14px',
            background: 'rgba(255,255,255,0.025)',
            border: '1px solid rgba(255,255,255,0.07)',
            borderRadius: 10
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: '#e2e8f0' }}>
              SETUP PROGRESS: {status.completedCount} / {status.totalCount} REQUIRED KEYS CONFIGURED
            </span>
            <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: pct === 100 ? '#2ee8a5' : '#fbbf24' }}>
              {pct}% ({remainingCount} remaining)
            </span>
          </div>
          <div style={{ height: 7, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${pct}%`,
                height: '100%',
                borderRadius: 99,
                background: 'linear-gradient(90deg, #2ee8a5, #38bdf8)',
                transition: 'width 240ms ease'
              }}
            />
          </div>
        </div>

        {/* Step 1: Automated Profile & SEC EDGAR Access (First Name + Last Name + Email) */}
        {status.requiredKeys.includes('SEC_USER_AGENT') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="mono muted" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em' }}>
                STEP 1 — YOUR PROFILE ({secSaved ? '1/1 READY' : '0/1 REQUIRED'})
              </div>
              {secSaved && !editingProfile && (
                <button
                  type="button"
                  className="terminal-btn"
                  style={{ padding: '2px 8px', fontSize: 10 }}
                  onClick={() => setEditingProfile(true)}
                >
                  Edit Profile
                </button>
              )}
            </div>

            {secSaved && !editingProfile ? (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'rgba(46, 232, 165, 0.06)',
                  border: '1px solid rgba(46, 232, 165, 0.30)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12, color: '#2ee8a5' }}>
                    ✓ Profile Saved — SEC EDGAR 10-K/10-Q &amp; Corporate Bonds Auto-Configured
                  </div>
                  <div className="mono muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                    Registered identity: {masks['SEC_USER_AGENT']}
                  </div>
                </div>
                <span className="badge badge-green" style={{ fontSize: 9.5 }}>
                  ✓ Ready
                </span>
              </div>
            ) : (
              <div
                style={{
                  background: '#070a10',
                  border: '1px solid rgba(46, 232, 165, 0.25)',
                  borderRadius: 12,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.45fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>FIRST NAME</span>
                    <input
                      className="input-dark"
                      style={{ padding: '6px 9px', fontSize: 11.5 }}
                      type="text"
                      placeholder="e.g. Alex"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>LAST NAME</span>
                    <input
                      className="input-dark"
                      style={{ padding: '6px 9px', fontSize: 11.5 }}
                      type="text"
                      placeholder="e.g. Smith"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="mono muted" style={{ fontSize: 9.5 }}>EMAIL ADDRESS</span>
                    <input
                      className="input-dark"
                      style={{ padding: '6px 9px', fontSize: 11.5 }}
                      type="email"
                      placeholder="e.g. alex@gmail.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                </div>
                <div className="muted" style={{ fontSize: 10.5 }}>
                  Automatically configures your US SEC EDGAR access for live 10-K/10-Q financials &amp; corporate bonds —{' '}
                  <strong style={{ color: '#2ee8a5' }}>no signup or SEC account required</strong>.
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step 2: Required Market & Macro API Keys */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="mono muted" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em' }}>
            STEP 2 — FREE MARKET &amp; MACRO DATA API KEYS ({dataApiSavedCount}/{dataApiKeys.length})
          </div>
          <div
            style={{
              background: '#070a10',
              border: '1px solid rgba(255,255,255,0.07)',
              borderRadius: 12,
              padding: '4px 12px'
            }}
          >
            {dataApiKeys.map((keyName, idx) => {
              const entry = registryMap.get(keyName)
              const savedMask = masks[keyName]
              const isPlain = PLAIN_TEXT_KEYS.has(keyName)
              return (
                <div
                  key={keyName}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(180px, 1.15fr) 76px minmax(190px, 1.35fr) auto',
                    alignItems: 'center',
                    gap: 10,
                    padding: '9px 0',
                    borderBottom: idx < dataApiKeys.length - 1 ? '1px solid rgba(255,255,255,0.055)' : 'none'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 12, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <KeyRound size={12} style={{ color: savedMask ? '#2ee8a5' : '#fbbf24', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry?.label || keyName}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: 10, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={entry?.hint}>
                      {entry?.hint || keyName}
                    </div>
                  </div>

                  <div>
                    {savedMask ? (
                      <span className="badge badge-green" style={{ fontSize: 9.5 }}>
                        ✓ Saved
                      </span>
                    ) : (
                      <span className="badge badge-amber" style={{ fontSize: 9.5 }}>
                        Required
                      </span>
                    )}
                  </div>

                  <input
                    className="input-dark"
                    style={{
                      width: '100%',
                      padding: '6px 9px',
                      fontSize: 11,
                      borderColor: savedMask ? 'rgba(46, 232, 165, 0.35)' : undefined
                    }}
                    type={isPlain ? 'text' : 'password'}
                    placeholder={savedMask ? `Saved (${savedMask}) — paste to replace` : `Paste ${keyName}...`}
                    value={inputs[keyName] || ''}
                    onChange={(e) => setInputs({ ...inputs, [keyName]: e.target.value })}
                  />

                  <button
                    type="button"
                    className="terminal-btn"
                    style={{
                      padding: '6px 10px',
                      fontSize: 10.5,
                      whiteSpace: 'nowrap',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      borderColor: savedMask ? 'var(--border-subtle)' : 'rgba(46, 232, 165, 0.45)',
                      color: savedMask ? '#94a3b8' : '#2ee8a5'
                    }}
                    onClick={() => openExternal(entry?.signup || '')}
                  >
                    Get Free Key ↗
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        {/* Step 3: At Least 1 Free AI Copilot Key */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="mono muted" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={12} style={{ color: '#38bdf8' }} />
              STEP 3 — PICK AT LEAST 1 FREE AI COPILOT KEY ({status.aiSatisfied ? '1/1 READY' : '0/1 REQUIRED'})
            </div>
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '2px 8px', fontSize: 10 }}
              onClick={() => setShowOtherAi((v) => !v)}
            >
              {showOtherAi ? 'Hide Paid / Local AI Options' : 'Use OpenAI / Claude / Ollama Instead?'}
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {PRIMARY_FREE_AI_KEYS.map((aiKey) => {
              const entry = registryMap.get(aiKey)
              const savedMask = masks[aiKey]
              return (
                <div
                  key={aiKey}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: savedMask ? 'rgba(46, 232, 165, 0.05)' : '#070a10',
                    border: `1px solid ${savedMask ? 'rgba(46, 232, 165, 0.35)' : 'rgba(56, 189, 248, 0.25)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 12, color: '#f8fafc' }}>{entry?.label || aiKey}</div>
                      <div className="muted" style={{ fontSize: 10 }}>{entry?.hint}</div>
                    </div>
                    <span className={`badge ${savedMask ? 'badge-green' : 'badge-cyan'}`} style={{ fontSize: 9 }}>
                      {savedMask ? '✓ Saved' : 'FREE TIER'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input-dark"
                      style={{ flex: 1, padding: '6px 9px', fontSize: 11 }}
                      type="password"
                      placeholder={savedMask ? `Saved (${savedMask})` : `Paste ${aiKey}...`}
                      value={inputs[aiKey] || ''}
                      onChange={(e) => setInputs({ ...inputs, [aiKey]: e.target.value })}
                    />
                    <button
                      type="button"
                      className="terminal-btn"
                      style={{
                        padding: '6px 10px',
                        fontSize: 10.5,
                        whiteSpace: 'nowrap',
                        borderColor: 'rgba(56, 189, 248, 0.45)',
                        color: '#38bdf8'
                      }}
                      onClick={() => openExternal(entry?.signup || '')}
                    >
                      Get Free Key ↗
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          {showOtherAi && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 2 }}>
              {EXTRA_AI_KEYS.map((aiKey) => {
                const entry = registryMap.get(aiKey)
                const savedMask = masks[aiKey]
                const isPlain = PLAIN_TEXT_KEYS.has(aiKey)
                return (
                  <div
                    key={aiKey}
                    style={{
                      padding: 9,
                      borderRadius: 10,
                      background: '#070a10',
                      border: '1px solid rgba(255,255,255,0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#e2e8f0' }}>{entry?.label || aiKey}</span>
                      <button
                        type="button"
                        className="terminal-btn"
                        style={{ padding: '2px 6px', fontSize: 9.5 }}
                        onClick={() => openExternal(entry?.signup || '')}
                      >
                        Link ↗
                      </button>
                    </div>
                    <input
                      className="input-dark"
                      style={{ width: '100%', padding: '5px 8px', fontSize: 10.5 }}
                      type={isPlain ? 'text' : 'password'}
                      placeholder={savedMask ? `Saved (${savedMask})` : `Enter ${aiKey}...`}
                      value={inputs[aiKey] || ''}
                      onChange={(e) => setInputs({ ...inputs, [aiKey]: e.target.value })}
                    />
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {banner && (
          <div
            className={`mono ${banner.isError ? 'neg' : 'pos'}`}
            style={{
              fontSize: 11,
              padding: '8px 11px',
              borderRadius: 8,
              background: banner.isError ? 'rgba(248,113,113,0.08)' : 'rgba(46,232,165,0.08)',
              border: `1px solid ${banner.isError ? 'rgba(248,113,113,0.28)' : 'rgba(46,232,165,0.28)'}`
            }}
          >
            {banner.text}
          </div>
        )}

        {/* Bottom Action Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            paddingTop: 4,
            borderTop: '1px solid rgba(255,255,255,0.07)'
          }}
        >
          <div className="mono muted" style={{ fontSize: 10.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={13} style={{ color: '#2ee8a5' }} />
            Stored locally on your Mac only (chmod 600) — never shared or reset on updates.
          </div>

          <button
            type="submit"
            className="terminal-btn active"
            disabled={saving}
            style={{
              padding: '9px 20px',
              fontSize: 12,
              fontWeight: 700,
              background: 'linear-gradient(90deg, rgba(46,232,165,0.24), rgba(56,189,248,0.24))',
              borderColor: 'rgba(46,232,165,0.55)',
              color: '#f8fafc',
              whiteSpace: 'nowrap'
            }}
          >
            {saving
              ? 'Saving Keys...'
              : pendingTypedCount > 0
                ? `Save ${pendingTypedCount} Key(s) & Check Unlock →`
                : `Save Keys (${remainingCount} Remaining to Unlock)`}
          </button>
        </div>
      </form>
    </div>
  )
}
