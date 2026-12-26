import { describe, expect, it } from 'vitest'
import {
  buildAutoSecUserAgent,
  buildSupabaseHeaders,
  decryptApiKeysForUser,
  encryptApiKeysForUser,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL
} from './supabaseAccount'

describe('supabaseAccount AES-256-GCM vault encryption & sb_publishable header contract', () => {
  it('encrypts and decrypts user API keys across devices with AES-256-GCM and rejects wrong password', async () => {
    const keys = {
      FRED_API_KEY: 'fred_test_abc123',
      FINNHUB_API_KEY: 'finn_test_xyz789',
      GEMINI_API_KEY: 'AIzaSyTestKey123456',
      SEC_USER_AGENT: 'AlexSmith/OpenTerminal (alex@gmail.com)'
    }
    const { blob } = await encryptApiKeysForUser(keys, 'StrongPass!2026', 'usr-uuid-42')
    expect(blob.alg).toBe('AES-256-GCM')
    expect(blob.ct_b64).not.toContain('fred_test_abc123')
    expect(blob.ct_b64).not.toContain('AIzaSyTestKey123456')

    const { keys: restored } = await decryptApiKeysForUser(blob, 'StrongPass!2026', 'usr-uuid-42')
    expect(restored).toEqual(keys)

    await expect(decryptApiKeysForUser(blob, 'WrongPassword999', 'usr-uuid-42')).rejects.toThrow()
  })

  it('never sends sb_publishable_ key inside Authorization Bearer header', () => {
    expect(SUPABASE_URL).toContain('supabase.co')
    expect(SUPABASE_PUBLISHABLE_KEY.startsWith('sb_publishable_')).toBe(true)

    const pubHeaders = buildSupabaseHeaders()
    expect(pubHeaders.apikey).toBe(SUPABASE_PUBLISHABLE_KEY)
    expect(pubHeaders.Authorization).toBeUndefined()

    const authHeaders = buildSupabaseHeaders('user.jwt.token')
    expect(authHeaders.apikey).toBe(SUPABASE_PUBLISHABLE_KEY)
    expect(authHeaders.Authorization).toBe('Bearer user.jwt.token')

    expect(buildAutoSecUserAgent('Alex', 'Smith', 'alex@gmail.com')).toBe('AlexSmith/OpenTerminal (alex@gmail.com)')
  })
})
