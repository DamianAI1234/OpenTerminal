import { describe, expect, it } from 'vitest'
import { buildBalancedRows, computeResponsiveMaxCols } from './layoutGrid'

describe('Adaptive Zero-Hole Market Grid Balancer', () => {
  it('distributes panels evenly with zero orphan 1-box rows for 3-column layouts', () => {
    const make = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

    expect(buildBalancedRows([], 3)).toEqual([])
    expect(buildBalancedRows(make(1), 3).map((r) => r.length)).toEqual([1])
    expect(buildBalancedRows(make(2), 3).map((r) => r.length)).toEqual([2])
    expect(buildBalancedRows(make(3), 3).map((r) => r.length)).toEqual([3])
    expect(buildBalancedRows(make(4), 3).map((r) => r.length)).toEqual([2, 2])
    expect(buildBalancedRows(make(5), 3).map((r) => r.length)).toEqual([3, 2])
    expect(buildBalancedRows(make(6), 3).map((r) => r.length)).toEqual([3, 3])
    expect(buildBalancedRows(make(7), 3).map((r) => r.length)).toEqual([3, 2, 2])
    expect(buildBalancedRows(make(8), 3).map((r) => r.length)).toEqual([3, 3, 2])
    expect(buildBalancedRows(make(9), 3).map((r) => r.length)).toEqual([3, 3, 3])
    expect(buildBalancedRows(make(10), 3).map((r) => r.length)).toEqual([3, 3, 2, 2])
  })

  it('preserves exact drag-and-drop panel ordering across all counts and column caps', () => {
    for (const cap of [1, 2, 3, 4]) {
      for (let n = 1; n <= 12; n++) {
        const src = Array.from({ length: n }, (_, i) => `P${i}`)
        const rows = buildBalancedRows(src, cap)
        expect(rows.flat()).toEqual(src)
        const lengths = rows.map((r) => r.length)
        expect(Math.max(...lengths)).toBeLessThanOrEqual(cap)
        expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('adapts column cap cleanly to split-screen and wide monitor container widths', () => {
    expect(computeResponsiveMaxCols(620, 'AUTO')).toBe(1)
    expect(computeResponsiveMaxCols(950, 'AUTO')).toBe(2)
    expect(computeResponsiveMaxCols(1400, 'AUTO')).toBe(3)
    expect(computeResponsiveMaxCols(1920, 'AUTO')).toBe(4)
    // User preference cap is respected, while still protecting narrow split-screen panes
    expect(computeResponsiveMaxCols(1920, 2)).toBe(2)
    expect(computeResponsiveMaxCols(620, 3)).toBe(1)
  })
})
