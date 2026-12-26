/**
 * $0 GitHub Releases Forced-Update & Remote Required-Keys Manifest Checker.
 * Works completely standalone without any paid cloud server: host `release-manifest.json`
 * on GitHub (or GitHub Gist / Releases) and build with VITE_UPDATE_MANIFEST_URL=...
 */

import { CLIENT_APP_VERSION, emitGatewayGate } from './gatewayConfig'

const MANIFEST_URL_STORAGE_KEY = 'ot_update_manifest_url_v1'

export interface RemoteReleaseManifest {
  min_required_version: string
  latest_version: string
  download_url: string
  release_notes: string
  required_keys?: string[]
  required_ai_any_of?: string[]
}

export function parseSemverTuple(ver: string | null | undefined): [number, number, number] {
  if (!ver) return [0, 0, 0]
  const matches = ver.trim().match(/\d+/g) || []
  return [Number(matches[0] || 0), Number(matches[1] || 0), Number(matches[2] || 0)]
}

export function isVersionOlderThan(current: string, minRequired: string): boolean {
  const [mA, nA, pA] = parseSemverTuple(current)
  const [mB, nB, pB] = parseSemverTuple(minRequired)
  if (mB === 0 && nB === 0 && pB === 0) return false
  if (mA !== mB) return mA < mB
  if (nA !== nB) return nA < nB
  return pA < pB
}

export function getBuildUpdateManifestUrl(): string {
  try {
    const val = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_UPDATE_MANIFEST_URL || '').trim()
    return val
  } catch {
    return ''
  }
}

export function getUpdateManifestUrl(): string {
  const buildUrl = getBuildUpdateManifestUrl()
  if (buildUrl) return buildUrl
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      return (window.localStorage.getItem(MANIFEST_URL_STORAGE_KEY) || '').trim()
    } catch {
      // ignore
    }
  }
  return ''
}

export function setUpdateManifestUrl(url: string): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const clean = url.trim()
      if (clean) window.localStorage.setItem(MANIFEST_URL_STORAGE_KEY, clean)
      else window.localStorage.removeItem(MANIFEST_URL_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
}

export async function checkRemoteUpdateManifest(): Promise<RemoteReleaseManifest | null> {
  const url = getUpdateManifestUrl()
  if (!url || !/^https?:\/\//i.test(url)) return null

  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 6_000)
  try {
    const sep = url.includes('?') ? '&' : '?'
    const res = await fetch(`${url}${sep}t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal
    })
    if (!res.ok) return null
    const data = (await res.json()) as Partial<RemoteReleaseManifest>
    if (!data || typeof data !== 'object') return null

    const manifest: RemoteReleaseManifest = {
      min_required_version: String(data.min_required_version || '').trim(),
      latest_version: String(data.latest_version || data.min_required_version || '').trim(),
      download_url: String(data.download_url || '').trim(),
      release_notes: String(data.release_notes || '').trim(),
      required_keys: Array.isArray(data.required_keys) ? data.required_keys.map(String) : undefined,
      required_ai_any_of: Array.isArray(data.required_ai_any_of) ? data.required_ai_any_of.map(String) : undefined
    }

    if (manifest.min_required_version && isVersionOlderThan(CLIENT_APP_VERSION, manifest.min_required_version)) {
      emitGatewayGate({
        kind: 'UPDATE_REQUIRED',
        currentVersion: CLIENT_APP_VERSION,
        minRequiredVersion: manifest.min_required_version,
        latestVersion: manifest.latest_version || manifest.min_required_version,
        downloadUrl: manifest.download_url,
        releaseNotes: manifest.release_notes
      })
    }
    return manifest
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
  }
}
