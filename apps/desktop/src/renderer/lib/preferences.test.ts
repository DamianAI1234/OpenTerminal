import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RECENT_SEARCHES,
  getRecentSearches,
  MAX_RECENT_SEARCHES,
  recordRecentSearch
} from './preferences'

describe('Recent Searches Store (Last 5)', () => {
  it('returns 5 default recent searches when none are persisted', () => {
    const initial = getRecentSearches({})
    expect(initial).toEqual(DEFAULT_RECENT_SEARCHES)
    expect(initial.length).toBe(MAX_RECENT_SEARCHES)
  })

  it('deduplicates, caps strictly at 5, promotes new searches to front, and keeps existing order when promoteIfExists=false', () => {
    const r1 = recordRecentSearch('AMD')
    expect(r1[0]).toBe('AMD')
    expect(r1.length).toBe(5)

    const r2 = recordRecentSearch('TSLA')
    expect(r2.slice(0, 2)).toEqual(['TSLA', 'AMD'])
    expect(r2.length).toBe(5)

    // Clicking an existing chip in the bar with promoteIfExists=false must NOT shift chip positions
    const r3 = recordRecentSearch('AMD', false)
    expect(r3).toEqual(r2)

    // Re-searching AMD from the top search bar promotes it cleanly to slot #1 without duplicating
    const r4 = recordRecentSearch('amd', true)
    expect(r4[0]).toBe('AMD')
    expect(r4.filter((s) => s === 'AMD').length).toBe(1)
    expect(r4.length).toBe(5)
  })
})
