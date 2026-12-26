/**
 * Adaptive Zero-Blank-Square Row Balancer for Markets Hub Panels & Heatmaps.
 *
 * Distributes N panels across ceil(N / maxCols) horizontal rows as evenly as possible
 * so every row spans 100% width with ZERO empty trailing squares and NO lonely orphan
 * 1-panel bottom rows when N >= 4 (e.g. 4 -> [2,2], 5 -> [3,2], 7 -> [3,2,2], 8 -> [3,3,2], 10 -> [3,3,2,2]).
 */

export type MarketColumnPreference = 'AUTO' | 1 | 2 | 3

export function computeResponsiveMaxCols(containerWidthPx: number, pref: MarketColumnPreference): number {
  let widthCap: number
  if (containerWidthPx < 740) {
    widthCap = 1
  } else if (containerWidthPx < 1160) {
    widthCap = 2
  } else if (containerWidthPx < 1680) {
    widthCap = 3
  } else {
    widthCap = 4
  }

  if (pref === 'AUTO') return widthCap
  return Math.max(1, Math.min(pref, widthCap))
}

export function buildBalancedRows<T>(items: T[], maxCols: number): T[][] {
  const n = items.length
  if (n === 0) return []
  const cap = Math.max(1, Math.floor(maxCols))
  if (cap === 1) return items.map((item) => [item])
  if (n <= cap) return [items]

  const rowCount = Math.ceil(n / cap)
  const base = Math.floor(n / rowCount)
  const extra = n % rowCount

  const rows: T[][] = []
  let cursor = 0
  for (let r = 0; r < rowCount; r++) {
    const size = base + (r < extra ? 1 : 0)
    rows.push(items.slice(cursor, cursor + size))
    cursor += size
  }
  return rows
}
