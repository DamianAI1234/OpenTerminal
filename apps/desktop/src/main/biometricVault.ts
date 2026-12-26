import { app, safeStorage, systemPreferences } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

export interface BiometricStatus {
  supported: boolean
  touchIdAvailable: boolean
  encryptionAvailable: boolean
  hasSavedCredentials: boolean
  savedEmail: string | null
}

function getVaultBinPath(): string {
  return join(app.getPath('userData'), 'touchid-vault.bin')
}

function getMetaPath(): string {
  return join(app.getPath('userData'), 'touchid-meta.json')
}

function readSavedEmail(): string | null {
  try {
    const p = getMetaPath()
    if (!existsSync(p)) return null
    const parsed = JSON.parse(readFileSync(p, 'utf-8')) as { email?: string }
    return typeof parsed?.email === 'string' && parsed.email.trim() ? parsed.email.trim() : null
  } catch {
    return null
  }
}

export function getBiometricVaultStatus(): BiometricStatus {
  const encryptionAvailable = (() => {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  })()

  const touchIdAvailable = (() => {
    try {
      return process.platform === 'darwin' && typeof systemPreferences.canPromptTouchID === 'function'
        ? systemPreferences.canPromptTouchID()
        : false
    } catch {
      return false
    }
  })()

  const hasBin = existsSync(getVaultBinPath())
  const savedEmail = hasBin ? readSavedEmail() : null

  return {
    supported: encryptionAvailable && (touchIdAvailable || process.platform === 'darwin'),
    touchIdAvailable,
    encryptionAvailable,
    hasSavedCredentials: Boolean(encryptionAvailable && hasBin && savedEmail),
    savedEmail
  }
}

export function saveBiometricCredentials(email: string, password: string): BiometricStatus {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('macOS Keychain encryption (safeStorage) is unavailable.')
  }
  const cleanEmail = email.trim().toLowerCase()
  if (!cleanEmail || !password) {
    throw new Error('Email and password are required to save to macOS Keychain.')
  }
  const encrypted = safeStorage.encryptString(JSON.stringify({ email: cleanEmail, password }))
  writeFileSync(getVaultBinPath(), encrypted, { mode: 0o600 })
  writeFileSync(
    getMetaPath(),
    JSON.stringify({ email: cleanEmail, updatedAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 }
  )
  return getBiometricVaultStatus()
}

let activeUnlockPromise: Promise<{ email: string; password: string }> | null = null

export async function unlockBiometricCredentials(): Promise<{ email: string; password: string }> {
  if (activeUnlockPromise) {
    return activeUnlockPromise
  }

  const run = async (): Promise<{ email: string; password: string }> => {
    const status = getBiometricVaultStatus()
    if (!status.hasSavedCredentials) {
      throw new Error('No saved macOS Keychain credentials found on this Mac.')
    }
    if (status.touchIdAvailable) {
      await systemPreferences.promptTouchID('unlock your OpenTerminal account and encrypted API vault')
    }
    const encrypted = readFileSync(getVaultBinPath())
    let decrypted = ''
    try {
      decrypted = safeStorage.decryptString(encrypted)
    } catch {
      throw new Error(
        'macOS Keychain needs to re-link after an app update. Sign in once with your password (keep Touch ID checked) to re-enable Touch ID.'
      )
    }
    const parsed = JSON.parse(decrypted) as { email?: string; password?: string }
    if (!parsed?.email || !parsed?.password) {
      throw new Error('Saved Keychain credentials were corrupted. Please sign in once with your password.')
    }
    return { email: parsed.email, password: parsed.password }
  }

  activeUnlockPromise = run().finally(() => {
    activeUnlockPromise = null
  })
  return activeUnlockPromise
}

export function clearBiometricCredentials(): BiometricStatus {
  for (const p of [getVaultBinPath(), getMetaPath()]) {
    try {
      if (existsSync(p)) unlinkSync(p)
    } catch {
      // ignore
    }
  }
  return getBiometricVaultStatus()
}
