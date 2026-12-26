import { describe, expect, it } from 'vitest'
import { layoutGroupedTreemap, layoutSquarified, tradingViewHeatColor } from './treemap'

describe('Squarified Treemap Layout Engine', () => {
  it('fills 100% of container bounds with zero overlaps or NaN dimensions', () => {
    const bounds = { x: 0, y: 0, w: 1200, h: 680 }
    const items = [
      { id: 'AAPL', value: 3480, data: 'AAPL' },
      { id: 'NVDA', value: 3320, data: 'NVDA' },
      { id: 'MSFT', value: 3190, data: 'MSFT' },
      { id: 'AMZN', value: 2320, data: 'AMZN' },
      { id: 'GOOGL', value: 2240, data: 'GOOGL' },
      { id: 'META', value: 1580, data: 'META' },
      { id: 'RY.TO', value: 178, data: 'RY.TO' },
      { id: 'SHOP.TO', value: 142, data: 'SHOP.TO' },
      { id: 'ZERO', value: 0, data: 'ZERO' }
    ]

    const rects = layoutSquarified(items, bounds)
    expect(rects.length).toBe(items.length)

    let areaSum = 0
    for (const r of rects) {
      expect(Number.isFinite(r.x)).toBe(true)
      expect(Number.isFinite(r.y)).toBe(true)
      expect(r.w).toBeGreaterThan(0)
      expect(r.h).toBeGreaterThan(0)
      expect(r.x).toBeGreaterThanOrEqual(-0.01)
      expect(r.y).toBeGreaterThanOrEqual(-0.01)
      expect(r.x + r.w).toBeLessThanOrEqual(bounds.w + 0.05)
      expect(r.y + r.h).toBeLessThanOrEqual(bounds.h + 0.05)
      areaSum += r.w * r.h
    }
    expect(areaSum).toBeCloseTo(bounds.w * bounds.h, 0)
  })

  it('lays out nested sector groups and tiles cleanly without clipping', () => {
    const bounds = { x: 0, y: 0, w: 1000, h: 600 }
    const groups = [
      {
        id: 'Electronic Technology',
        label: 'Electronic Technology',
        value: 6800,
        weightedChange: -1.4,
        items: [
          { id: 'AAPL', value: 3480, data: { sym: 'AAPL' } },
          { id: 'NVDA', value: 3320, data: { sym: 'NVDA' } }
        ]
      },
      {
        id: 'Finance',
        label: 'Finance',
        value: 1850,
        weightedChange: 0.65,
        items: [
          { id: 'BRK-B', value: 990, data: { sym: 'BRK.B' } },
          { id: 'JPM', value: 685, data: { sym: 'JPM' } },
          { id: 'RY.TO', value: 175, data: { sym: 'RY' } }
        ]
      }
    ]
    const laid = layoutGroupedTreemap(groups, bounds, 19, 3)
    expect(laid.length).toBe(2)
    expect(laid[0].tiles.length).toBe(2)
    expect(laid[1].tiles.length).toBe(3)
    for (const g of laid) {
      expect(g.w).toBeGreaterThan(0)
      expect(g.h).toBeGreaterThan(0)
      for (const t of g.tiles) {
        expect(t.x + t.w).toBeLessThanOrEqual(g.w + 0.1)
        expect(t.y + t.h).toBeLessThanOrEqual(g.h - g.headerHeight + 0.1)
      }
    }
  })

  it('produces valid TradingView red/neutral/green colors across full range', () => {
    expect(tradingViewHeatColor(-5)).toBe('rgb(242, 54, 69)')
    expect(tradingViewHeatColor(0)).toBe('rgb(54, 58, 69)')
    expect(tradingViewHeatColor(5)).toBe('rgb(8, 153, 129)')
    expect(tradingViewHeatColor(Number.NaN)).toBe('rgb(54, 58, 69)')
  })
})
