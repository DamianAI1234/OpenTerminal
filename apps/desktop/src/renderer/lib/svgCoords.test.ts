import { describe, expect, it } from 'vitest'
import {
  clampTooltipPosition,
  clientToViewBoxCoords,
  findNearestPoint2D,
  getSvgPointerPoint,
  indexFromSvgX,
  invertScreenCtmPoint,
  isInsidePlotArea,
  isNearCurveY,
  lookupAsofByTime,
  nearestIndexByX
} from './svgCoords'

describe('svgCoords precision pointer, 2D dot hit-testing & tooltip utilities', () => {
  it('recovers exact viewBox coordinates on wide letterboxed SVGs (fixes cursor off-to-the-side bug)', () => {
    const rect = { left: 100, top: 50, width: 1000, height: 205 }
    const vbW = 440
    const vbH = 215
    const scale = 205 / 215
    const renderedW = vbW * scale
    const leftGutter = (1000 - renderedW) / 2

    const leftEdge = clientToViewBoxCoords(rect.left + leftGutter, rect.top, rect, vbW, vbH)
    expect(leftEdge.x).toBeCloseTo(0, 5)
    expect(leftEdge.y).toBeCloseTo(0, 5)

    const center = clientToViewBoxCoords(rect.left + 500, rect.top + 102.5, rect, vbW, vbH)
    expect(center.x).toBeCloseTo(220, 5)
    expect(center.y).toBeCloseTo(107.5, 5)

    const rightEdge = clientToViewBoxCoords(rect.left + leftGutter + renderedW, rect.top + 205, rect, vbW, vbH)
    expect(rightEdge.x).toBeCloseTo(440, 5)
    expect(rightEdge.y).toBeCloseTo(215, 5)
  })

  it('recovers exact viewBox coordinates on tall letterboxed SVGs (narrow split-screen panes)', () => {
    const rect = { left: 20, top: 40, width: 370, height: 150 }
    const vbW = 740
    const vbH = 95
    const topLeft = clientToViewBoxCoords(20, 40 + 51.25, rect, vbW, vbH)
    expect(topLeft.x).toBeCloseTo(0, 5)
    expect(topLeft.y).toBeCloseTo(0, 5)

    const botRight = clientToViewBoxCoords(20 + 370, 40 + 51.25 + 47.5, rect, vbW, vbH)
    expect(botRight.x).toBeCloseTo(740, 5)
    expect(botRight.y).toBeCloseTo(95, 5)
  })

  it('uses getBoundingClientRect() cleanly in getSvgPointerPoint without getScreenCTM drift', () => {
    const svgEl = {
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 600, height: 200 })
    } as unknown as SVGSVGElement

    // 400x200 in 600x200 -> scale 1, leftGutter = 100 -> clientX=110 maps to x=0, clientX=310 maps to x=200
    const ptLeft = getSvgPointerPoint(svgEl, 110, 120, 400, 200)
    expect(ptLeft.x).toBeCloseTo(0, 5)
    expect(ptLeft.y).toBeCloseTo(100, 5)

    const ptMid = getSvgPointerPoint(svgEl, 310, 120, 400, 200)
    expect(ptMid.x).toBeCloseTo(200, 5)
    expect(ptMid.y).toBeCloseTo(100, 5)
  })

  it('inverts 2D affine matrices cleanly and rejects singular matrices', () => {
    const ctm = { a: 1.5, b: 0, c: 0, d: 1.5, e: 120, f: 80 }
    const pt = invertScreenCtmPoint(270, 230, ctm)
    expect(pt).not.toBeNull()
    expect(pt!.x).toBeCloseTo(100, 5)
    expect(pt!.y).toBeCloseTo(100, 5)
    expect(invertScreenCtmPoint(100, 100, { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 })).toBeNull()
  })

  it('rejects far-away cursor hovers with strict 2D dot hit-testing, plot-area bounds & curve proximity', () => {
    // Plot area rejection for axis label gutters & outer margins
    expect(isInsidePlotArea({ x: 10, y: 100 }, 50, 20, 16, 28, 600, 220)).toBe(false)
    expect(isInsidePlotArea({ x: 300, y: 215 }, 50, 20, 16, 28, 600, 220)).toBe(false)
    expect(isInsidePlotArea({ x: 300, y: 100 }, 50, 20, 16, 28, 600, 220)).toBe(true)

    // 2D dot proximity: returns null when cursor is far from all dots
    const dots = [
      { x: 100, y: 120 },
      { x: 220, y: 80 },
      { x: 340, y: 150 }
    ]
    expect(findNearestPoint2D({ x: 160, y: 20 }, dots, 18)).toBeNull() // far in empty space!
    expect(findNearestPoint2D({ x: 220, y: 130 }, dots, 18)).toBeNull() // right X, far Y!
    expect(findNearestPoint2D({ x: 228, y: 86 }, dots, 18)).toBe(1) // within 10px of dot #1

    // Continuous curve vertical proximity
    expect(isNearCurveY(30, [140, 165], 28)).toBe(false)
    expect(isNearCurveY(152, [140, 165], 28)).toBe(true)
    expect(isNearCurveY(152, [null, undefined], 28)).toBe(false)
  })

  it('snaps discrete and non-uniform X coordinates accurately within bounds', () => {
    expect(indexFromSvgX(40, 40, 20, 460, 11)).toBe(0)
    expect(indexFromSvgX(240, 40, 20, 460, 11)).toBe(5)
    expect(indexFromSvgX(440, 40, 20, 460, 11)).toBe(10)
    expect(indexFromSvgX(-50, 40, 20, 460, 11)).toBe(0)
    expect(indexFromSvgX(999, 40, 20, 460, 11)).toBe(10)

    expect(nearestIndexByX(148, [50, 110, 155, 290, 400])).toBe(2)
    expect(nearestIndexByX(10, [50, 110, 155, 290, 400])).toBe(0)
  })

  it('performs point-in-time ASOF binary lookup cleanly for sparse macro/credit tracks', () => {
    const pts = [
      { time: 100, value: 3.1 },
      { time: 200, value: 3.4 },
      { time: 300, value: 3.8 }
    ]
    expect(lookupAsofByTime(pts, 50)).toBeNull()
    expect(lookupAsofByTime(pts, 100)?.value).toBe(3.1)
    expect(lookupAsofByTime(pts, 249)?.value).toBe(3.4)
    expect(lookupAsofByTime(pts, 999)?.value).toBe(3.8)
  })

  it('clamps floating tooltips cleanly inside viewport edges', () => {
    const pos = clampTooltipPosition(1420, 15, 240, 110, 1440, 900)
    expect(pos.left).toBeLessThanOrEqual(1440 - 240 - 8)
    expect(pos.top).toBeGreaterThanOrEqual(8)

    const pos2 = clampTooltipPosition(10, 890, 240, 110, 1440, 900)
    expect(pos2.left).toBeGreaterThanOrEqual(8)
    expect(pos2.top).toBeLessThanOrEqual(900 - 110 - 8)
  })
})
