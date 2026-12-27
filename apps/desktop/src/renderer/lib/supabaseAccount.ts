/**
 * Supabase Account Auth, Client-Side AES-256-GCM Encrypted Vault Sync,
 * Cross-Device Layouts/Portfolio Sync & Admin-Only Release Policy Client.
 *
 * Uses native fetch() + Web Crypto API with zero external bundle dependencies.
 * Follows Supabase's `sb_publishable_` header contract: ALWAYS send `apikey`,
 * and ONLY send `Authorization: Bearer <user_jwt>` for authenticated sessions.
 */

import { CLIENT_APP_VERSION, emitGatewayGate } from './gatewayConfig'
import { isVersionOlderThan } from './updateManifest'

export const SUPABASE_URL = (
  ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SUPABASE_URL || '').trim() ||
  'https://mdfsfizjkvcloelwlvlt.supabase.co'
).replace(/\/+$/, '')

export const SUPABASE_PUBLISHABLE_KEY =
  ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim() ||
  'sb_publishable_GxKnTPr5dApWKmWi2tTCMw_H6nZzdC1'

const SESSION_STORAGE_KEY = 'ot_supabase_session_v1'
const VAULT_KEY_STORAGE_KEY = 'ot_supabase_vault_key_v1'
const PROFILE_CACHE_KEY = 'ot_supabase_profile_v1'
const LOCAL_AVATAR_KEY = 'ot_local_avatar_v1'

export interface EncryptedVaultBlob {
  v: 1
  alg: 'AES-256-GCM'
  kdf: 'PBKDF2-SHA256'
  iter: number
  salt_b64: string
  iv_b64: string
  ct_b64: string
}

export interface SupabaseSession {
  access_token: string
  refresh_token: string
  expires_at: number
  user: {
    id: string
    email: string
    first_name: string
    last_name: string
  }
}

export interface CloudUserProfile {
  user_id: string
  email: string
  first_name: string
  last_name: string
  avatar_url?: string | null
  is_admin: boolean
  encrypted_keys_blob: EncryptedVaultBlob | null
  preferences: Record<string, unknown>
  portfolio: Record<string, unknown>
  updated_at?: string
}

export interface CloudReleasePolicy {
  id: string
  min_required_version: string
  latest_version: string
  download_url: string
  release_notes: string
  required_keys: string[]
  required_ai_any_of: string[]
  updated_at?: string
}

interface CachedVaultKeyMaterial {
  userId: string
  salt_b64: string
  raw_key_b64: string
}

// --- Base64 Helpers (Browser & Node Safe) ---

function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function getCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto
  }
  throw new Error('Web Crypto API is unavailable in this runtime.')
}

// --- Client-Side AES-256-GCM + PBKDF2-SHA256 Key Vault Encryption ---

const PBKDF2_ITERATIONS = 120_000

async function deriveRawAesKeyFromPassword(
  password: string,
  userId: string,
  saltBytes: Uint8Array
): Promise<Uint8Array> {
  const c = getCrypto()
  const enc = new TextEncoder()
  const secretInput = enc.encode(`${password}::ot_v1::${userId}`)
  const baseKey = await c.subtle.importKey('raw', toArrayBuffer(secretInput), 'PBKDF2', false, ['deriveBits'])
  const bits = await c.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    256
  )
  return new Uint8Array(bits)
}

export async function encryptApiKeysWithRawKey(
  keysMap: Record<string, string>,
  rawKeyBytes: Uint8Array,
  saltB64: string
): Promise<EncryptedVaultBlob> {
  const c = getCrypto()
  const iv = c.getRandomValues(new Uint8Array(12))
  const aesKey = await c.subtle.importKey('raw', toArrayBuffer(rawKeyBytes), { name: 'AES-GCM' }, false, ['encrypt'])
  const plaintext = new TextEncoder().encode(JSON.stringify(keysMap))
  const ctBuf = await c.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, aesKey, toArrayBuffer(plaintext))
  return {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt_b64: saltB64,
    iv_b64: bytesToB64(iv),
    ct_b64: bytesToB64(new Uint8Array(ctBuf))
  }
}

export async function encryptApiKeysForUser(
  keysMap: Record<string, string>,
  password: string,
  userId: string,
  existingSaltB64?: string
): Promise<{ blob: EncryptedVaultBlob; keyMaterial: CachedVaultKeyMaterial }> {
  const c = getCrypto()
  const saltBytes = existingSaltB64 ? b64ToBytes(existingSaltB64) : c.getRandomValues(new Uint8Array(16))
  const saltB64 = bytesToB64(saltBytes)
  const rawKeyBytes = await deriveRawAesKeyFromPassword(password, userId, saltBytes)
  const blob = await encryptApiKeysWithRawKey(keysMap, rawKeyBytes, saltB64)
  return {
    blob,
    keyMaterial: { userId, salt_b64: saltB64, raw_key_b64: bytesToB64(rawKeyBytes) }
  }
}

export async function decryptApiKeysForUser(
  blob: EncryptedVaultBlob,
  password: string,
  userId: string
): Promise<{ keys: Record<string, string>; keyMaterial: CachedVaultKeyMaterial }> {
  const saltBytes = b64ToBytes(blob.salt_b64)
  const rawKeyBytes = await deriveRawAesKeyFromPassword(password, userId, saltBytes)
  const keys = await decryptApiKeysWithRawKey(blob, rawKeyBytes)
  return {
    keys,
    keyMaterial: { userId, salt_b64: blob.salt_b64, raw_key_b64: bytesToB64(rawKeyBytes) }
  }
}

export async function decryptApiKeysWithRawKey(
  blob: EncryptedVaultBlob,
  rawKeyBytes: Uint8Array
): Promise<Record<string, string>> {
  const c = getCrypto()
  const iv = b64ToBytes(blob.iv_b64)
  const ct = b64ToBytes(blob.ct_b64)
  const aesKey = await c.subtle.importKey('raw', toArrayBuffer(rawKeyBytes), { name: 'AES-GCM' }, false, ['decrypt'])
  const plainBuf = await c.subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, aesKey, toArrayBuffer(ct))
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as Record<string, unknown>
  const out: Record<string, string> = {}
  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim()
    }
  }
  return out
}

// --- Session & Profile Local Storage ---

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY)
}

export function getStoredSession(): SupabaseSession | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SupabaseSession
    if (parsed?.access_token && parsed?.user?.id) return parsed
  } catch {
    // ignore
  }
  return null
}

function saveStoredSession(session: SupabaseSession | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (session) window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
    else window.localStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // ignore
  }
}

export function getStoredProfileSummary(): CloudUserProfile | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(PROFILE_CACHE_KEY)
    return raw ? (JSON.parse(raw) as CloudUserProfile) : null
  } catch {
    return null
  }
}

function saveStoredProfileSummary(profile: CloudUserProfile | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (profile) window.localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile))
    else window.localStorage.removeItem(PROFILE_CACHE_KEY)
  } catch {
    // ignore
  }
}

function getCachedVaultKeyMaterial(userId: string): CachedVaultKeyMaterial | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(VAULT_KEY_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as CachedVaultKeyMaterial
    if (parsed?.userId === userId && parsed.raw_key_b64 && parsed.salt_b64) return parsed
  } catch {
    // ignore
  }
  return null
}

function saveCachedVaultKeyMaterial(mat: CachedVaultKeyMaterial | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (mat) window.localStorage.setItem(VAULT_KEY_STORAGE_KEY, JSON.stringify(mat))
    else window.localStorage.removeItem(VAULT_KEY_STORAGE_KEY)
  } catch {
    // ignore
  }
}

export function hasCachedVaultEncryptionKey(): boolean {
  const sess = getStoredSession()
  if (!sess) return false
  return Boolean(getCachedVaultKeyMaterial(sess.user.id))
}

export function getLocalAvatarUrl(): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    return window.localStorage.getItem(LOCAL_AVATAR_KEY) || null
  } catch {
    return null
  }
}

function saveLocalAvatarUrl(url: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    if (url) window.localStorage.setItem(LOCAL_AVATAR_KEY, url)
    else window.localStorage.removeItem(LOCAL_AVATAR_KEY)
  } catch {
    // ignore
  }
}

const accountListeners = new Set<(profile: CloudUserProfile | null) => void>()

export function subscribeCloudAccount(fn: (profile: CloudUserProfile | null) => void): () => void {
  accountListeners.add(fn)
  return () => accountListeners.delete(fn)
}

function emitAccountChange(profile: CloudUserProfile | null): void {
  saveStoredProfileSummary(profile)
  for (const fn of accountListeners) {
    try {
      fn(profile)
    } catch {
      // ignore
    }
  }
}

// --- Supabase HTTP Helpers (Publishable Key Contract: apikey always, Bearer ONLY for user JWT) ---

export function buildSupabaseHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    'Content-Type': 'application/json'
  }
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`
  }
  return headers
}

async function sbFetchJson<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      ...buildSupabaseHeaders(accessToken),
      ...(init.headers || {})
    }
  })
  const text = await res.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = { message: text }
    }
  }
  if (!res.ok) {
    const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
    const msg =
      String(errObj.msg || errObj.error_description || errObj.message || errObj.hint || `Supabase HTTP ${res.status}`)
    throw new Error(msg)
  }
  return parsed as T
}

function normalizeSession(raw: Record<string, unknown>, fallbackNames?: { first: string; last: string }): SupabaseSession {
  const u = (raw.user || {}) as Record<string, unknown>
  const meta = (u.user_metadata || {}) as Record<string, unknown>
  const nowSec = Math.floor(Date.now() / 1000)
  const expiresAt =
    typeof raw.expires_at === 'number'
      ? raw.expires_at
      : nowSec + (typeof raw.expires_in === 'number' ? raw.expires_in : 3600)
  return {
    access_token: String(raw.access_token || ''),
    refresh_token: String(raw.refresh_token || ''),
    expires_at: expiresAt,
    user: {
      id: String(u.id || ''),
      email: String(u.email || ''),
      first_name: String(meta.first_name || fallbackNames?.first || ''),
      last_name: String(meta.last_name || fallbackNames?.last || '')
    }
  }
}

export async function ensureValidSession(): Promise<SupabaseSession | null> {
  const cur = getStoredSession()
  if (!cur) return null
  const nowSec = Math.floor(Date.now() / 1000)
  if (cur.expires_at > nowSec + 90) return cur
  if (!cur.refresh_token) return cur
  try {
    const refreshed = await sbFetchJson<Record<string, unknown>>('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: cur.refresh_token })
    })
    const next = normalizeSession(refreshed, { first: cur.user.first_name, last: cur.user.last_name })
    if (next.access_token) {
      saveStoredSession(next)
      return next
    }
  } catch {
    // offline or refresh token expired -> keep existing until explicit sign-in if rejected
  }
  return cur
}

export function buildAutoSecUserAgent(firstName: string, lastName: string, email: string): string {
  const cleanName = `${firstName.trim()}${lastName.trim()}`.replace(/[^A-Za-z0-9._-]/g, '') || 'OpenTerminalUser'
  return `${cleanName}/OpenTerminal (${email.trim()})`
}

// --- Auth Actions: Sign Up, Sign In, Sign Out ---

export async function fetchCloudProfile(session: SupabaseSession): Promise<CloudUserProfile | null> {
  const rows = await sbFetchJson<CloudUserProfile[]>(
    `/rest/v1/user_profiles?user_id=eq.${encodeURIComponent(session.user.id)}&select=*`,
    { method: 'GET' },
    session.access_token
  )
  if (Array.isArray(rows) && rows.length > 0) {
    if (rows[0].avatar_url) saveLocalAvatarUrl(rows[0].avatar_url)
    emitAccountChange(rows[0])
    return rows[0]
  }
  // Ensure profile row exists if auth trigger hadn't run yet
  const created = await sbFetchJson<CloudUserProfile[]>(
    '/rest/v1/user_profiles',
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        user_id: session.user.id,
        email: session.user.email,
        first_name: session.user.first_name,
        last_name: session.user.last_name
      })
    },
    session.access_token
  )
  const prof = Array.isArray(created) && created[0] ? created[0] : null
  if (prof) emitAccountChange(prof)
  return prof
}

export async function signUpWithSupabase(params: {
  firstName: string
  lastName: string
  email: string
  password: string
}): Promise<{
  session: SupabaseSession | null
  profile: CloudUserProfile | null
  needsEmailConfirmation: boolean
  password: string
}> {
  const first = params.firstName.trim()
  const last = params.lastName.trim()
  const email = params.email.trim().toLowerCase()
  const res = await sbFetchJson<Record<string, unknown>>('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: params.password,
      data: { first_name: first, last_name: last }
    })
  })
  // Supabase returns session fields at top-level or under `.session` when email confirmation is disabled
  const sessSrc =
    res.access_token ? res : ((res.session as Record<string, unknown> | undefined) ?? null)
  if (!sessSrc || !sessSrc.access_token) {
    return { session: null, profile: null, needsEmailConfirmation: true, password: params.password }
  }
  const session = normalizeSession(sessSrc, { first, last })
  const profile = await fetchCloudProfile(session)
  saveStoredSession(session)
  return { session, profile, needsEmailConfirmation: false, password: params.password }
}

export async function signInWithSupabase(params: {
  email: string
  password: string
}): Promise<{ session: SupabaseSession; profile: CloudUserProfile | null }> {
  const email = params.email.trim().toLowerCase()
  const res = await sbFetchJson<Record<string, unknown>>('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email, password: params.password })
  })
  const session = normalizeSession(res)
  if (!session.access_token) {
    throw new Error('Sign-in succeeded without a session token.')
  }
  const profile = await fetchCloudProfile(session)
  saveStoredSession(session)
  return { session, profile }
}

export async function updateUserAvatar(avatarDataUrl: string | null): Promise<CloudUserProfile | null> {
  saveLocalAvatarUrl(avatarDataUrl)
  const session = await ensureValidSession()
  if (!session) return null
  return await patchUserProfile(session, { avatar_url: avatarDataUrl })
}

export async function updateUserProfileName(firstName: string, lastName: string): Promise<CloudUserProfile | null> {
  const session = await ensureValidSession()
  if (!session) return null
  return await patchUserProfile(session, {
    first_name: firstName.trim(),
    last_name: lastName.trim()
  })
}

export async function unlockAndSyncVaultWithPassword(
  password: string,
  bridge: LocalSyncBridge
): Promise<{
  restoredKeysCount: number
  uploadedKeysCount: number
  restoredPrefs: boolean
  restoredPortfolio: boolean
  profile: CloudUserProfile | null
}> {
  const session = await ensureValidSession()
  if (!session) throw new Error('Sign in to your account first.')
  // Verify password against Supabase Auth before encrypting with it so password always matches account
  const verified = await signInWithSupabase({ email: session.user.email, password })
  return hydrateAndSyncAccountAfterAuth(verified.session, verified.profile, password, bridge)
}

export async function signOutSupabase(): Promise<void> {
  const sess = getStoredSession()
  if (sess?.access_token) {
    sbFetchJson('/auth/v1/logout', { method: 'POST' }, sess.access_token).catch(() => {})
  }
  saveStoredSession(null)
  saveCachedVaultKeyMaterial(null)
  emitAccountChange(null)
}

// --- Bidirectional Cloud Sync (Encrypted API Keys + Layouts + Portfolio) ---

async function patchUserProfile(session: SupabaseSession, patch: Record<string, unknown>): Promise<CloudUserProfile | null> {
  const rows = await sbFetchJson<CloudUserProfile[]>(
    `/rest/v1/user_profiles?user_id=eq.${encodeURIComponent(session.user.id)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        ...patch,
        updated_at: new Date().toISOString()
      })
    },
    session.access_token
  )
  const updated = Array.isArray(rows) && rows[0] ? rows[0] : null
  if (updated) emitAccountChange(updated)
  return updated
}

export interface LocalSyncBridge {
  exportLocalKeys: () => Promise<Record<string, string>>
  applyLocalKeys: (keys: Record<string, string>) => Promise<unknown>
  getLocalPrefs: () => Record<string, unknown>
  applyLocalPrefs: (prefs: Record<string, unknown>) => void
  exportLocalPortfolio: () => Promise<Record<string, unknown>>
  restoreLocalPortfolio: (portfolio: Record<string, unknown>) => Promise<unknown>
}

export async function hydrateAndSyncAccountAfterAuth(
  session: SupabaseSession,
  profile: CloudUserProfile | null,
  password: string,
  bridge: LocalSyncBridge
): Promise<{
  restoredKeysCount: number
  uploadedKeysCount: number
  restoredPrefs: boolean
  restoredPortfolio: boolean
  profile: CloudUserProfile | null
}> {
  let restoredKeysCount = 0
  let uploadedKeysCount = 0
  let restoredPrefs = false
  let restoredPortfolio = false
  let activeProfile = profile

  // 1. Sync & Decrypt/Encrypt API Keys
  const localKeys = await bridge.exportLocalKeys().catch(() => ({} as Record<string, string>))
  const autoSec = buildAutoSecUserAgent(
    activeProfile?.first_name || session.user.first_name,
    activeProfile?.last_name || session.user.last_name,
    activeProfile?.email || session.user.email
  )

  let mergedKeys: Record<string, string> = { ...localKeys }
  let keyMat: CachedVaultKeyMaterial | null = null

  if (activeProfile?.encrypted_keys_blob) {
    try {
      const dec = await decryptApiKeysForUser(activeProfile.encrypted_keys_blob, password, session.user.id)
      keyMat = dec.keyMaterial
      saveCachedVaultKeyMaterial(keyMat)
      // Cloud keys take priority when signing into a fresh Mac; keep any newly entered local keys too
      mergedKeys = { ...localKeys, ...dec.keys }
      if (!mergedKeys.SEC_USER_AGENT) mergedKeys.SEC_USER_AGENT = autoSec
      restoredKeysCount = Object.keys(dec.keys).length
      if (Object.keys(mergedKeys).length > 0) {
        await bridge.applyLocalKeys(mergedKeys)
      }
    } catch {
      // Password changed or fresh salt needed -> fall back to encrypting local keys with current password
      if (!mergedKeys.SEC_USER_AGENT) mergedKeys.SEC_USER_AGENT = autoSec
      await bridge.applyLocalKeys({ SEC_USER_AGENT: mergedKeys.SEC_USER_AGENT })
    }
  } else {
    if (!mergedKeys.SEC_USER_AGENT) {
      mergedKeys.SEC_USER_AGENT = autoSec
      await bridge.applyLocalKeys({ SEC_USER_AGENT: autoSec })
    }
  }

  // Re-encrypt merged keys & push to cloud if local had keys not yet backed up
  const { blob, keyMaterial } = await encryptApiKeysForUser(
    mergedKeys,
    password,
    session.user.id,
    keyMat?.salt_b64
  )
  saveCachedVaultKeyMaterial(keyMaterial)
  uploadedKeysCount = Object.keys(mergedKeys).length

  // 2. Sync Preferences (Layouts, Watchlist, Ticker Tape, Ratios, Custom Panels)
  const cloudPrefs = activeProfile?.preferences
  let finalPrefs: Record<string, unknown> = bridge.getLocalPrefs()
  if (cloudPrefs && typeof cloudPrefs === 'object' && Object.keys(cloudPrefs).length > 0) {
    bridge.applyLocalPrefs(cloudPrefs)
    finalPrefs = cloudPrefs
    restoredPrefs = true
  }

  // 3. Sync Portfolio Holdings & Transactions
  const cloudPort = activeProfile?.portfolio
  let finalPort: Record<string, unknown> = await bridge.exportLocalPortfolio().catch(() => ({}))
  if (
    cloudPort &&
    typeof cloudPort === 'object' &&
    Boolean((cloudPort as { initialized?: boolean }).initialized) &&
    Array.isArray((cloudPort as { transactions?: unknown[] }).transactions)
  ) {
    await bridge.restoreLocalPortfolio(cloudPort).catch(() => {})
    finalPort = cloudPort
    restoredPortfolio = true
  }

  activeProfile = await patchUserProfile(session, {
    first_name: activeProfile?.first_name || session.user.first_name,
    last_name: activeProfile?.last_name || session.user.last_name,
    email: activeProfile?.email || session.user.email,
    encrypted_keys_blob: blob,
    preferences: finalPrefs,
    portfolio: finalPort
  })

  return {
    restoredKeysCount,
    uploadedKeysCount,
    restoredPrefs,
    restoredPortfolio,
    profile: activeProfile
  }
}

export async function pushKeysToSupabaseCloud(exportLocalKeys: () => Promise<Record<string, string>>): Promise<boolean> {
  const session = await ensureValidSession()
  if (!session) return false
  const keyMat = getCachedVaultKeyMaterial(session.user.id)
  if (!keyMat) return false
  try {
    const keys = await exportLocalKeys()
    const blob = await encryptApiKeysWithRawKey(keys, b64ToBytes(keyMat.raw_key_b64), keyMat.salt_b64)
    await patchUserProfile(session, { encrypted_keys_blob: blob })
    return true
  } catch {
    return false
  }
}

let prefSyncTimer: number | null = null
export function schedulePushPreferencesToCloud(prefs: Record<string, unknown>): void {
  if (typeof window === 'undefined') return
  if (!getStoredSession()) return
  if (prefSyncTimer !== null) window.clearTimeout(prefSyncTimer)
  prefSyncTimer = window.setTimeout(async () => {
    prefSyncTimer = null
    const session = await ensureValidSession()
    if (!session) return
    await patchUserProfile(session, { preferences: prefs }).catch(() => {})
  }, 1_200)
}

let portSyncTimer: number | null = null
export function schedulePushPortfolioToCloud(exportLocalPortfolio: () => Promise<Record<string, unknown>>): void {
  if (typeof window === 'undefined') return
  if (!getStoredSession()) return
  if (portSyncTimer !== null) window.clearTimeout(portSyncTimer)
  portSyncTimer = window.setTimeout(async () => {
    portSyncTimer = null
    const session = await ensureValidSession()
    if (!session) return
    try {
      const portfolio = await exportLocalPortfolio()
      await patchUserProfile(session, { portfolio })
    } catch {
      // ignore offline errors; local portfolio vault remains source of truth
    }
  }, 1_000)
}

// --- Global $0 Forced-Update Policy & Admin Publisher (Supabase app_releases) ---

export async function fetchCloudReleasePolicy(bypassLockoutForAdmin = false): Promise<CloudReleasePolicy | null> {
  if (!isSupabaseConfigured()) return null
  try {
    const rows = await sbFetchJson<CloudReleasePolicy[]>(
      `/rest/v1/app_releases?id=eq.production&select=*`,
      { method: 'GET', cache: 'no-store' }
    )
    const policy = Array.isArray(rows) && rows[0] ? rows[0] : null
    if (!policy) return null

    if (
      !bypassLockoutForAdmin &&
      policy.min_required_version &&
      isVersionOlderThan(CLIENT_APP_VERSION, policy.min_required_version)
    ) {
      emitGatewayGate({
        kind: 'UPDATE_REQUIRED',
        currentVersion: CLIENT_APP_VERSION,
        minRequiredVersion: policy.min_required_version,
        latestVersion: policy.latest_version || policy.min_required_version,
        downloadUrl: policy.download_url || '',
        releaseNotes: policy.release_notes || ''
      })
    }
    return policy
  } catch {
    return null
  }
}

export async function publishCloudReleasePolicy(patch: {
  min_required_version: string
  latest_version: string
  download_url: string
  release_notes: string
  required_keys: string[]
  required_ai_any_of: string[]
}): Promise<CloudReleasePolicy> {
  const session = await ensureValidSession()
  if (!session) throw new Error('Sign in with your Owner Admin account first.')
  const rows = await sbFetchJson<CloudReleasePolicy[]>(
    '/rest/v1/app_releases?id=eq.production',
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        min_required_version: patch.min_required_version.trim().replace(/^[vV]/, ''),
        latest_version: patch.latest_version.trim().replace(/^[vV]/, ''),
        download_url: patch.download_url.trim(),
        release_notes: patch.release_notes.trim(),
        required_keys: patch.required_keys,
        required_ai_any_of: patch.required_ai_any_of,
        updated_at: new Date().toISOString()
      })
    },
    session.access_token
  )
  if (!Array.isArray(rows) || !rows[0]) {
    throw new Error('Update blocked by Supabase RLS — make sure your account has is_admin = true in user_profiles.')
  }
  return rows[0]
}

// --- Shared Public SEC 10-K / 10-Q Footnote Intelligence Cache (Supabase sec_footnote_cache) ---

interface SharedFootnoteCacheRow {
  cache_key: string
  symbol: string
  cik: string
  accession_number: string
  form_type: string
  filing_date: string
  report_date: string
  schema_version: number
  provider: string
  model: string
  payload: Record<string, unknown>
}

export async function fetchSharedFootnoteCache(cacheKey: string): Promise<Record<string, unknown> | null> {
  if (!isSupabaseConfigured() || !cacheKey) return null
  try {
    const session = await ensureValidSession()
    const rows = await sbFetchJson<SharedFootnoteCacheRow[]>(
      `/rest/v1/sec_footnote_cache?cache_key=eq.${encodeURIComponent(cacheKey)}&select=payload,provider,model&limit=1`,
      { method: 'GET', cache: 'no-store' },
      session?.access_token
    )
    if (Array.isArray(rows) && rows[0]?.payload && typeof rows[0].payload === 'object') {
      return {
        ...rows[0].payload,
        provider: String(rows[0].payload.provider || rows[0].provider || 'AI'),
        model: String(rows[0].payload.model || rows[0].model || ''),
        cache_hit: 'SUPABASE_SHARED'
      }
    }
  } catch {
    // Graceful fallback: offline or table unavailable -> local DuckDB / AI synthesis handles it seamlessly
  }
  return null
}

export async function saveSharedFootnoteCache(entry: {
  cache_key: string
  symbol: string
  cik: string
  accession_number: string
  form_type: string
  filing_date: string
  report_date?: string
  schema_version?: number
  provider: string
  model: string
  payload: Record<string, unknown>
}): Promise<boolean> {
  if (!isSupabaseConfigured() || !entry.cache_key || !entry.accession_number) return false
  try {
    const session = await ensureValidSession()
    if (!session?.access_token) return false
    await sbFetchJson<unknown>(
      '/rest/v1/sec_footnote_cache?on_conflict=cache_key',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          cache_key: entry.cache_key,
          symbol: entry.symbol.toUpperCase(),
          cik: entry.cik,
          accession_number: entry.accession_number,
          form_type: entry.form_type,
          filing_date: entry.filing_date || '',
          report_date: entry.report_date || '',
          schema_version: entry.schema_version ?? 1,
          provider: entry.provider || 'AI',
          model: entry.model || '',
          payload: entry.payload,
          updated_at: new Date().toISOString()
        })
      },
      session.access_token
    )
    return true
  } catch {
    return false
  }
}
