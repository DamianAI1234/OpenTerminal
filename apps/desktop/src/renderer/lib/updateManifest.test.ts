import { describe, expect, it } from 'vitest'
import { isVersionOlderThan, parseSemverTuple } from './updateManifest'
import { DEFAULT_REQUIRED_DATA_KEYS, evaluateRequiredKeys } from '../components/RequiredKeysOnboardingOverlay'
import type { KeysVaultResponse } from './api'

describe('updateManifest & RequiredKeysOnboardingOverlay gate logic', () => {
  it('compares semantic versions accurately for forced update lockouts', () => {
    expect(parseSemverTuple('v2.16.0')).toEqual([2, 16, 0])
    expect(isVersionOlderThan('2.15.9', '2.16.0')).toBe(true)
    expect(isVersionOlderThan('2.16.0', '2.16.0')).toBe(false)
    expect(isVersionOlderThan('2.17.0', '2.16.0')).toBe(false)
    expect(isVersionOlderThan('2.16.0', '2.16.1')).toBe(true)
  })

  it('requires all 7 free data/SEC keys plus at least 1 AI key before unlocking', () => {
    const emptyVault: KeysVaultResponse = {
      vault_path: '~/.config/open-terminal/keys.env',
      providers: {},
      key_masks: {},
      registry: []
    }
    const r0 = evaluateRequiredKeys(emptyVault)
    expect(r0.complete).toBe(false)
    expect(r0.completedCount).toBe(0)
    expect(r0.totalCount).toBe(8)

    const allDataMasks: Record<string, string> = {}
    for (const k of DEFAULT_REQUIRED_DATA_KEYS) allDataMasks[k] = '••••1234'

    const rNoAi = evaluateRequiredKeys({ ...emptyVault, key_masks: allDataMasks })
    expect(rNoAi.complete).toBe(false)
    expect(rNoAi.aiSatisfied).toBe(false)
    expect(rNoAi.completedCount).toBe(7)

    const rFull = evaluateRequiredKeys({
      ...emptyVault,
      key_masks: { ...allDataMasks, GROQ_API_KEY: '••••7777' }
    })
    expect(rFull.complete).toBe(true)
    expect(rFull.completedCount).toBe(8)

    // Future manifest adding a new key re-gates only for that missing key
    const rFuture = evaluateRequiredKeys(
      { ...emptyVault, key_masks: { ...allDataMasks, GROQ_API_KEY: '••••7777' } },
      [...DEFAULT_REQUIRED_DATA_KEYS, 'EIA_API_KEY']
    )
    expect(rFuture.complete).toBe(false)
    expect(rFuture.missingKeys).toEqual(['EIA_API_KEY'])
  })
})
