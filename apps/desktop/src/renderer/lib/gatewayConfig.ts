/**
 * Cloud Gateway Connection Config & Hard Force-Update Gate Event Bus.
 * Shared across api.ts, preferences.ts, App.tsx, and NewsSystemDesk.tsx without circular imports.
 */

export const CLIENT_APP_VERSION = '2.18.3'
export const LOCAL_ENGINE_URL = 'http://127.0.0.1:8765'

const GATEWAY_CONN_STORAGE_KEY = 'ot_gateway_connection_v1'

export interface GatewayConnectionConfig {
  serverUrl: string
  inviteToken: string
}

export type GatewayGateEvent =
  | {
      kind: 'UPDATE_REQUIRED'
      currentVersion: string
      minRequiredVersion: string
      latestVersion: string
      downloadUrl: string
      releaseNotes: string
      keyRevision?: number
      isPreview?: boolean
    }
  | {
      kind: 'AUTH_REQUIRED'
      revoked: boolean
      detail: string
    }
  | { kind: 'CLEAR' }

function normalizeBaseUrl(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return LOCAL_ENGINE_URL
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`
  }
  return trimmed
}

export function getBuildDefaultGatewayUrl(): string {
  try {
    const envVal = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_DEFAULT_GATEWAY_URL || '').trim()
    if (envVal) return normalizeBaseUrl(envVal)
  } catch {
    // ignore in non-Vite test runners
  }
  return ''
}

export function getGatewayConnection(): GatewayConnectionConfig {
  const buildDefault = getBuildDefaultGatewayUrl()
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(GATEWAY_CONN_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GatewayConnectionConfig>
        const url = parsed.serverUrl ? normalizeBaseUrl(parsed.serverUrl) : buildDefault || LOCAL_ENGINE_URL
        return {
          serverUrl: url,
          inviteToken: typeof parsed.inviteToken === 'string' ? parsed.inviteToken.trim() : ''
        }
      }
    } catch {
      // ignore malformed storage
    }
  }
  return {
    serverUrl: buildDefault || LOCAL_ENGINE_URL,
    inviteToken: ''
  }
}

export function getActiveApiBase(): string {
  return getGatewayConnection().serverUrl
}

export function getActiveWsBase(): string {
  const api = getActiveApiBase()
  if (api.startsWith('https://')) return `wss://${api.slice('https://'.length)}`
  if (api.startsWith('http://')) return `ws://${api.slice('http://'.length)}`
  return `ws://${api}`
}

export function isCloudGatewayTarget(url?: string): boolean {
  const target = (url ?? getActiveApiBase()).toLowerCase()
  return !target.startsWith('http://127.0.0.1') && !target.startsWith('http://localhost')
}

export function getGatewayRequestHeaders(): Record<string, string> {
  const conn = getGatewayConnection()
  const headers: Record<string, string> = {
    'X-OpenTerminal-Version': CLIENT_APP_VERSION
  }
  if (conn.inviteToken) {
    headers['X-OpenTerminal-Token'] = conn.inviteToken
  }
  return headers
}

const gateListeners = new Set<(ev: GatewayGateEvent) => void>()
const connListeners = new Set<(cfg: GatewayConnectionConfig) => void>()

export function subscribeGatewayGate(fn: (ev: GatewayGateEvent) => void): () => void {
  gateListeners.add(fn)
  return () => gateListeners.delete(fn)
}

export function emitGatewayGate(ev: GatewayGateEvent): void {
  for (const fn of gateListeners) {
    try {
      fn(ev)
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeGatewayConnection(fn: (cfg: GatewayConnectionConfig) => void): () => void {
  connListeners.add(fn)
  return () => connListeners.delete(fn)
}

export function setGatewayConnection(patch: Partial<GatewayConnectionConfig>): GatewayConnectionConfig {
  const prev = getGatewayConnection()
  const next: GatewayConnectionConfig = {
    serverUrl: patch.serverUrl !== undefined ? normalizeBaseUrl(patch.serverUrl) : prev.serverUrl,
    inviteToken: patch.inviteToken !== undefined ? patch.inviteToken.trim() : prev.inviteToken
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(GATEWAY_CONN_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore
    }
  }
  for (const fn of connListeners) {
    try {
      fn(next)
    } catch {
      // ignore
    }
  }
  return next
}

export function resetToLocalEngine(): GatewayConnectionConfig {
  return setGatewayConnection({ serverUrl: LOCAL_ENGINE_URL, inviteToken: '' })
}
