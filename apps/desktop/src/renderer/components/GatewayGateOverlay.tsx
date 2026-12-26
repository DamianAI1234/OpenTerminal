import React, { useEffect, useState } from 'react'
import { ArrowRight, Download, ExternalLink, RefreshCw, ShieldAlert, X } from 'lucide-react'
import {
  CLIENT_APP_VERSION,
  emitGatewayGate,
  GatewayGateEvent,
  getBuildDefaultGatewayUrl,
  getGatewayConnection,
  LOCAL_ENGINE_URL,
  setGatewayConnection
} from '../lib/gatewayConfig'
import { clearClientCaches, terminalApi } from '../lib/api'

interface GatewayGateOverlayProps {
  gate: Exclude<GatewayGateEvent, { kind: 'CLEAR' }>
  onUnlocked: () => void
  onRecheck: () => Promise<void>
}

export const GatewayGateOverlay: React.FC<GatewayGateOverlayProps> = ({ gate, onUnlocked, onRecheck }) => {
  const initialConn = getGatewayConnection()
  const buildDefaultUrl = getBuildDefaultGatewayUrl()
  const [serverUrl, setServerUrl] = useState(initialConn.serverUrl)
  const [inviteToken, setInviteToken] = useState(initialConn.inviteToken)
  const [busy, setBusy] = useState(false)
  const [errMsg, setErrMsg] = useState('')
  const [installingUpdate, setInstallingUpdate] = useState(false)
  const [updateProgress, setUpdateProgress] = useState<{
    stage: 'DOWNLOADING' | 'VERIFYING' | 'INSTALLING' | 'ERROR'
    percent: number
    bytesLoaded: number
    bytesTotal: number
    message: string
  } | null>(null)

  const isPreview = gate.kind === 'UPDATE_REQUIRED' && Boolean(gate.isPreview)

  useEffect(() => {
    const unsub = window.terminalBridge?.onUpdateProgress?.((prog) => {
      setUpdateProgress(prog)
      if (prog.stage === 'ERROR') {
        setInstallingUpdate(false)
        setErrMsg(prog.message)
      }
    })
    return () => {
      unsub?.()
    }
  }, [])

  // Allow dismissing preview mode with Esc (real mandatory friend lockouts cannot be dismissed)
  useEffect(() => {
    if (!isPreview) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        emitGatewayGate({ kind: 'CLEAR' })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isPreview])

  const targetDownloadUrl =
    gate.kind === 'UPDATE_REQUIRED'
      ? gate.downloadUrl || 'https://github.com/DamianAI1234/OpenTerminal/releases/latest/download/OpenTerminal-arm64.dmg'
      : ''

  const handleAutoInstallUpdate = async (): Promise<void> => {
    if (isPreview) {
      setErrMsg('Preview mode — click Exit preview to return to Owner Dev Mode.')
      return
    }
    if (!window.terminalBridge?.installUpdate) {
      openExternal(targetDownloadUrl)
      return
    }
    setErrMsg('')
    setInstallingUpdate(true)
    setUpdateProgress({
      stage: 'DOWNLOADING',
      percent: 0,
      bytesLoaded: 0,
      bytesTotal: 0,
      message: 'Connecting to GitHub Releases...'
    })
    try {
      await window.terminalBridge.installUpdate(targetDownloadUrl)
    } catch (err) {
      setInstallingUpdate(false)
      setErrMsg(err instanceof Error ? err.message : 'Auto-install failed. Try Manual download instead.')
    }
  }

  const openExternal = (url: string): void => {
    if (!url) return
    if (window.terminalBridge?.openExternal) {
      window.terminalBridge.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleConnect = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setErrMsg('')
    if (!serverUrl.trim()) {
      setErrMsg('Enter your OpenTerminal Cloud Gateway URL.')
      return
    }
    if (!inviteToken.trim()) {
      setErrMsg('Enter the Invite Code provided by the terminal administrator.')
      return
    }
    setBusy(true)
    try {
      setGatewayConnection({ serverUrl: serverUrl.trim(), inviteToken: inviteToken.trim() })
      clearClientCaches()
      const st = await terminalApi.getGatewayStatus()
      if (st.token_revoked) {
        setErrMsg('This invite code has been revoked by the administrator.')
        return
      }
      if (st.auth_required || !st.authenticated) {
        setErrMsg('Invalid invite code. Check the code and try again.')
        return
      }
      if (st.update_required && st.role !== 'admin') {
        await onRecheck()
        return
      }
      onUnlocked()
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to connect to Cloud Gateway server.')
    } finally {
      setBusy(false)
    }
  }

  const handleUseLocal = async (): Promise<void> => {
    setBusy(true)
    setErrMsg('')
    try {
      setGatewayConnection({ serverUrl: LOCAL_ENGINE_URL, inviteToken: '' })
      clearClientCaches()
      await onRecheck()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={isPreview ? () => emitGatewayGate({ kind: 'CLEAR' }) : undefined}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(6, 6, 8, 0.90)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", sans-serif)'
      }}
    >
      {gate.kind === 'UPDATE_REQUIRED' ? (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 480,
            background: '#111114',
            border: '1px solid #26262c',
            boxShadow: '0 32px 96px rgba(0, 0, 0, 0.85)',
            borderRadius: 20,
            padding: '28px 28px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 18
          }}
        >
          {/* Top Row: Minimal Icon + Optional Preview Exit Button */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: '#1b1b20',
                border: '1px solid #2a2a32',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#fafafa'
              }}
            >
              <Download size={18} />
            </div>

            {isPreview ? (
              <button
                type="button"
                onClick={() => emitGatewayGate({ kind: 'CLEAR' })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 13px',
                  borderRadius: 999,
                  background: '#1c1c21',
                  border: '1px solid #2e2e36',
                  color: '#e4e4e7',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Exit preview
                <X size={13} />
              </button>
            ) : (
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: '#1a1a1f',
                  border: '1px solid #2a2a32',
                  color: '#a1a1aa'
                }}
              >
                Update required
              </span>
            )}
          </div>

          {/* Title & Subtitle */}
          <div>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 700, color: '#fafafa', letterSpacing: '-0.025em' }}>
              Update OpenTerminal
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 13.5, color: '#8e8e93', lineHeight: 1.55 }}>
              A newer release is required to continue. Click below to download and replace the app automatically.
            </p>
          </div>

          {/* Clean Version Pill Transition */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '13px 16px',
              background: '#0a0a0c',
              border: '1px solid #1f1f24',
              borderRadius: 12
            }}
          >
            <div>
              <div style={{ fontSize: 11, color: '#71717a' }}>Installed</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 600, color: '#a1a1aa', marginTop: 2 }}>
                v{gate.currentVersion || CLIENT_APP_VERSION}
              </div>
            </div>
            <ArrowRight size={16} style={{ color: '#52525b' }} />
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 11, color: '#71717a' }}>New version</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 700, color: '#4ade80', marginTop: 2 }}>
                v{gate.latestVersion || gate.minRequiredVersion}
              </div>
            </div>
          </div>

          {/* Clean Release Notes */}
          {gate.releaseNotes ? (
            <div
              style={{
                padding: '12px 14px',
                background: '#0a0a0c',
                border: '1px solid #1f1f24',
                borderRadius: 12
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#a1a1aa', marginBottom: 5 }}>
                What&apos;s new
              </div>
              <div style={{ fontSize: 12.5, color: '#d4d4d8', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                {gate.releaseNotes}
              </div>
            </div>
          ) : null}

          {/* Clean Live Progress Bar */}
          {updateProgress && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: '#0a0a0c',
                border: '1px solid #27272e',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 12, color: '#e4e4e7', fontWeight: 500 }}>{updateProgress.message}</span>
                <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: '#4ade80' }}>
                  {updateProgress.percent}%
                </span>
              </div>
              <div style={{ height: 5, borderRadius: 99, background: '#1e1e24', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${Math.max(4, updateProgress.percent)}%`,
                    height: '100%',
                    borderRadius: 99,
                    background: '#4ade80',
                    transition: 'width 180ms ease'
                  }}
                />
              </div>
            </div>
          )}

          {errMsg && (
            <div
              style={{
                fontSize: 12,
                color: '#fca5a5',
                padding: '9px 12px',
                borderRadius: 10,
                background: 'rgba(248, 113, 113, 0.08)',
                border: '1px solid rgba(248, 113, 113, 0.25)'
              }}
            >
              {errMsg}
            </div>
          )}

          {/* Primary Full-Width Crisp White CTA Button */}
          <button
            type="button"
            disabled={installingUpdate || busy}
            onClick={handleAutoInstallUpdate}
            style={{
              width: '100%',
              padding: '12px 18px',
              borderRadius: 999,
              background: '#fafafa',
              border: 'none',
              color: '#09090b',
              fontSize: 13.5,
              fontWeight: 700,
              cursor: installingUpdate || busy ? 'default' : 'pointer',
              opacity: installingUpdate || busy ? 0.72 : 1,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8
            }}
          >
            <Download size={15} />
            {installingUpdate
              ? 'Installing & relaunching...'
              : `Download & install v${gate.latestVersion || gate.minRequiredVersion}`}
          </button>

          {/* Subtle Secondary Actions Row */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 2 }}>
            <button
              type="button"
              disabled={installingUpdate}
              onClick={() => openExternal(targetDownloadUrl)}
              style={{
                background: 'none',
                border: 'none',
                color: '#8e8e93',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: 0
              }}
            >
              Manual download
              <ExternalLink size={12} />
            </button>

            <button
              type="button"
              disabled={busy || installingUpdate}
              onClick={async () => {
                if (isPreview) {
                  emitGatewayGate({ kind: 'CLEAR' })
                  return
                }
                setBusy(true)
                try {
                  await onRecheck()
                } finally {
                  setBusy(false)
                }
              }}
              style={{
                background: 'none',
                border: 'none',
                color: '#8e8e93',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: 0
              }}
            >
              <RefreshCw size={12} />
              {busy ? 'Checking...' : 'Check again'}
            </button>
          </div>

          <div style={{ fontSize: 11.5, color: '#52525b', lineHeight: 1.45, textAlign: 'center' }}>
            Replaces OpenTerminal in Applications cleanly with zero duplicates. Your account, keys, and layouts stay saved.
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleConnect}
          style={{
            width: '100%',
            maxWidth: 460,
            background: '#111114',
            border: '1px solid #26262c',
            boxShadow: '0 32px 96px rgba(0, 0, 0, 0.85)',
            borderRadius: 20,
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            gap: 16
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 11,
                background: '#1b1b20',
                border: '1px solid #2a2a32',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: gate.revoked ? '#f87171' : '#4ade80'
              }}
            >
              <ShieldAlert size={18} />
            </div>
            <span className="mono" style={{ fontSize: 11, color: '#71717a' }}>
              v{CLIENT_APP_VERSION}
            </span>
          </div>

          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#fafafa' }}>
              {gate.revoked ? 'Access revoked' : 'Enter invite code'}
            </h2>
            <p style={{ margin: '5px 0 0', fontSize: 13, color: '#8e8e93', lineHeight: 1.5 }}>
              {gate.detail || 'Connect to your OpenTerminal Cloud Gateway server to unlock live feeds.'}
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 12, color: '#a1a1aa' }}>Gateway URL</span>
              <input
                type="url"
                placeholder="https://your-openterminal-server.up.railway.app"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                required
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#0a0a0c',
                  border: '1px solid #27272c',
                  color: '#fafafa',
                  fontSize: 13
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 12, color: '#a1a1aa' }}>Invite code</span>
              <input
                type="password"
                placeholder="ot_usr_..."
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                autoFocus
                required
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#0a0a0c',
                  border: '1px solid #27272c',
                  color: '#fafafa',
                  fontSize: 13
                }}
              />
            </label>
          </div>

          {errMsg ? (
            <div style={{ fontSize: 12, color: '#fca5a5', padding: '8px 11px', borderRadius: 9, background: 'rgba(248,113,113,0.08)' }}>
              {errMsg}
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 2 }}>
            <button
              type="submit"
              disabled={busy}
              style={{
                flex: 1,
                padding: '11px 16px',
                borderRadius: 999,
                background: '#fafafa',
                border: 'none',
                color: '#09090b',
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              {busy ? 'Verifying...' : 'Connect'}
            </button>
            {!buildDefaultUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={handleUseLocal}
                style={{
                  padding: '11px 14px',
                  borderRadius: 999,
                  background: '#1c1c21',
                  border: '1px solid #2b2b32',
                  color: '#e4e4e7',
                  fontSize: 12.5,
                  cursor: 'pointer'
                }}
              >
                Use local
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  )
}
