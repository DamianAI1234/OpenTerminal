import React, { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import {
  CLIENT_APP_VERSION,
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

  const targetDownloadUrl =
    gate.kind === 'UPDATE_REQUIRED'
      ? gate.downloadUrl || 'https://github.com/DamianAI1234/OpenTerminal/releases/latest/download/OpenTerminal-arm64.dmg'
      : ''

  const handleAutoInstallUpdate = async (): Promise<void> => {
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
      message: 'Starting automatic download & replacement...'
    })
    try {
      await window.terminalBridge.installUpdate(targetDownloadUrl)
    } catch (err) {
      setInstallingUpdate(false)
      setErrMsg(err instanceof Error ? err.message : 'Auto-install failed. Try Manual Download instead.')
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
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(3, 5, 9, 0.94)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24
      }}
    >
      {gate.kind === 'UPDATE_REQUIRED' ? (
        <div
          style={{
            width: '100%',
            maxWidth: 560,
            background: 'linear-gradient(160deg, #0b1018 0%, #07090e 100%)',
            border: '1px solid rgba(248, 113, 113, 0.45)',
            boxShadow: '0 24px 80px rgba(0,0,0,0.75), 0 0 40px rgba(248, 113, 113, 0.14)',
            borderRadius: 16,
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            gap: 16
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span className="badge badge-red" style={{ fontSize: 10, padding: '4px 10px' }}>
              ● MANDATORY UPDATE REQUIRED — TERMINAL LOCKED
            </span>
            {gate.keyRevision ? (
              <span className="mono muted" style={{ fontSize: 10 }}>
                SERVER KEY REV #{gate.keyRevision}
              </span>
            ) : null}
          </div>

          <div>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#f8fafc', letterSpacing: '-0.02em' }}>
              Update OpenTerminal to Continue
            </h2>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5, lineHeight: 1.55 }}>
              The terminal administrator has pushed a required update and synced server feeds. Older desktop builds are
              locked until you install the latest macOS release.
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
              padding: 12,
              background: 'rgba(255,255,255,0.025)',
              border: '1px solid rgba(255,255,255,0.07)',
              borderRadius: 10
            }}
          >
            <div>
              <div className="mono muted" style={{ fontSize: 9.5 }}>
                YOUR INSTALLED VERSION
              </div>
              <div className="mono neg" style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>
                v{gate.currentVersion || CLIENT_APP_VERSION}
              </div>
            </div>
            <div>
              <div className="mono muted" style={{ fontSize: 9.5 }}>
                REQUIRED VERSION
              </div>
              <div className="mono pos" style={{ fontSize: 18, fontWeight: 700, marginTop: 2 }}>
                v{gate.minRequiredVersion}
              </div>
            </div>
          </div>

          {gate.releaseNotes ? (
            <div
              style={{
                padding: '10px 12px',
                background: 'rgba(56, 189, 248, 0.05)',
                border: '1px solid rgba(56, 189, 248, 0.2)',
                borderRadius: 10
              }}
            >
              <div className="mono cyan" style={{ fontSize: 9.5, fontWeight: 700, marginBottom: 4 }}>
                WHAT&apos;S IN v{gate.latestVersion || gate.minRequiredVersion}
              </div>
              <div style={{ fontSize: 11.5, color: '#e2e8f0', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                {gate.releaseNotes}
              </div>
            </div>
          ) : null}

          {updateProgress && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(46, 232, 165, 0.06)',
                border: '1px solid rgba(46, 232, 165, 0.28)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="mono" style={{ fontSize: 10.5, color: '#e2e8f0', fontWeight: 600 }}>
                  {updateProgress.message}
                </span>
                <span className="mono pos" style={{ fontSize: 10.5, fontWeight: 700 }}>
                  {updateProgress.percent}%
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 99, background: 'rgba(255,255,255,0.09)', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${Math.max(4, updateProgress.percent)}%`,
                    height: '100%',
                    borderRadius: 99,
                    background: 'linear-gradient(90deg, #2ee8a5, #38bdf8)',
                    transition: 'width 180ms ease'
                  }}
                />
              </div>
            </div>
          )}

          {errMsg && (
            <div className="mono neg" style={{ fontSize: 11, padding: '7px 10px', borderRadius: 8, background: 'rgba(248,113,113,0.08)' }}>
              {errMsg}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <button
              type="button"
              className="terminal-btn active"
              disabled={installingUpdate || busy}
              style={{
                flex: 1,
                padding: '10px 16px',
                fontSize: 12.5,
                fontWeight: 700,
                background: 'linear-gradient(90deg, rgba(46,232,165,0.22), rgba(56,189,248,0.22))',
                borderColor: 'rgba(46,232,165,0.55)',
                color: '#f8fafc',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 7
              }}
              onClick={handleAutoInstallUpdate}
            >
              <Download size={14} />
              {installingUpdate
                ? 'Installing & Replacing OpenTerminal.app...'
                : `1-Click Download & Replace (v${gate.latestVersion || gate.minRequiredVersion})`}
            </button>
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '10px 12px', fontSize: 11 }}
              disabled={installingUpdate}
              onClick={() => openExternal(targetDownloadUrl)}
              title="Open .dmg download directly in your browser"
            >
              Manual .dmg ↗
            </button>
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '10px 12px', fontSize: 11 }}
              disabled={busy || installingUpdate}
              onClick={async () => {
                setBusy(true)
                try {
                  await onRecheck()
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? 'Checking...' : '↻ Re-Check'}
            </button>
          </div>

          <div className="mono muted" style={{ fontSize: 10, lineHeight: 1.45 }}>
            Automatically overwrites <code>/Applications/OpenTerminal.app</code> cleanly (zero duplicates) and
            relaunches. Your account, API keys, layouts, and portfolio stay preserved.
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleConnect}
          style={{
            width: '100%',
            maxWidth: 480,
            background: 'linear-gradient(160deg, #0b1018 0%, #07090e 100%)',
            border: `1px solid ${gate.revoked ? 'rgba(248, 113, 113, 0.45)' : 'rgba(46, 232, 165, 0.35)'}`,
            boxShadow: '0 24px 80px rgba(0,0,0,0.75)',
            borderRadius: 16,
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            gap: 14
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className={`badge ${gate.revoked ? 'badge-red' : 'badge-green'}`} style={{ fontSize: 10 }}>
              {gate.revoked ? '● INVITE CODE REVOKED' : '● OPEN TERMINAL CLOUD GATEWAY'}
            </span>
            <span className="mono muted" style={{ fontSize: 10 }}>
              v{CLIENT_APP_VERSION}
            </span>
          </div>

          <div>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: '#f8fafc' }}>
              Enter Your Access Invite Code
            </h2>
            <p className="muted" style={{ margin: '5px 0 0', fontSize: 12, lineHeight: 1.5 }}>
              {gate.detail ||
                'Connect to the private OpenTerminal Gateway server to stream live feeds, AI research, and synced server APIs.'}
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span className="mono muted" style={{ fontSize: 10 }}>
                CLOUD GATEWAY SERVER URL
              </span>
              <input
                className="input-dark"
                style={{ padding: '8px 10px', fontSize: 12 }}
                type="url"
                placeholder="https://your-openterminal-server.up.railway.app"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                required
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span className="mono muted" style={{ fontSize: 10 }}>
                INVITE CODE (OR ADMIN TOKEN)
              </span>
              <input
                className="input-dark"
                style={{ padding: '8px 10px', fontSize: 12 }}
                type="password"
                placeholder="ot_usr_..."
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                autoFocus
                required
              />
            </label>
          </div>

          {errMsg ? (
            <div className="mono neg" style={{ fontSize: 11, padding: '6px 9px', borderRadius: 6, background: 'rgba(248,113,113,0.08)' }}>
              {errMsg}
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 2 }}>
            <button
              type="submit"
              className="terminal-btn active"
              style={{ flex: 1, padding: '9px 16px', fontSize: 12, fontWeight: 700 }}
              disabled={busy}
            >
              {busy ? 'Verifying Access...' : 'Connect & Unlock Terminal →'}
            </button>
            {!buildDefaultUrl && (
              <button
                type="button"
                className="terminal-btn"
                style={{ padding: '9px 12px', fontSize: 11 }}
                disabled={busy}
                onClick={handleUseLocal}
              >
                Use Local Engine
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  )
}
