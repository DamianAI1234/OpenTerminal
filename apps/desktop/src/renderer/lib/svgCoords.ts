import { useCallback, useEffect, useState } from 'react'

export interface SvgPoint {
  x: number
  y: number
}

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface MatrixLike {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

/**
 * Pure-math mapping from CSS viewport coordinates (clientX, clientY)
 * into SVG viewBox user coordinates accounting for default
 * preserveAspectRatio="xMidYMid meet" letterboxing (or "none").
 */
export function clientToViewBoxCoords(
  clientX: number,
  clientY: number,
  rect: RectLike,
  vbWidth: number,
  vbHeight: number,
  preserveAspectRatio: 'meet' | 'none' = 'meet'
): SvgPoint {
  if (rect.width <= 0 || rect.height <= 0 || vbWidth <= 0 || vbHeight <= 0) {
    return { x: 0, y: 0 }
  }

  if (preserveAspectRatio === 'none') {
    return {
      x: ((clientX - rect.left) / rect.width) * vbWidth,
      y: ((clientY - rect.top) / rect.height) * vbHeight
    }
  }

  const scale = Math.min(rect.width / vbWidth, rect.height / vbHeight)
  const renderedW = vbWidth * scale
  const renderedH = vbHeight * scale
  const offsetX = (rect.width - renderedW) / 2
  const offsetY = (rect.height - renderedH) / 2

  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale
  }
}

/**
 * Invert a 2D affine matrix cleanly without DOMPoint allocation.
 */
export function invertScreenCtmPoint(clientX: number, clientY: number, ctm: MatrixLike): SvgPoint | null {
  const det = ctm.a * ctm.d - ctm.b * ctm.c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null
  const dx = clientX - ctm.e
  const dy = clientY - ctm.f
  return {
    x: (ctm.d * dx - ctm.c * dy) / det,
    y: (-ctm.b * dx + ctm.a * dy) / det
  }
}

/**
 * Compute the exact inner content box of an <svg> element in CSS viewport coordinates
 * (same coordinate space as MouseEvent.clientX / clientY), subtracting CSS borders & padding.
 * Using getBoundingClientRect() avoids Blink/Electron getScreenCTM() scroll/Retina quirks.
 */
export function getSvgContentRect(svgEl: SVGSVGElement): RectLike {
  const rect = svgEl.getBoundingClientRect()
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(svgEl)
      const bl = parseFloat(cs.borderLeftWidth) || 0
      const br = parseFloat(cs.borderRightWidth) || 0
      const bt = parseFloat(cs.borderTopWidth) || 0
      const bb = parseFloat(cs.borderBottomWidth) || 0
      const pl = parseFloat(cs.paddingLeft) || 0
      const pr = parseFloat(cs.paddingRight) || 0
      const pt = parseFloat(cs.paddingTop) || 0
      const pb = parseFloat(cs.paddingBottom) || 0
      const innerW = rect.width - bl - br - pl - pr
      const innerH = rect.height - bt - bb - pt - pb
      if (innerW > 0 && innerH > 0) {
        return {
          left: rect.left + bl + pl,
          top: rect.top + bt + pt,
          width: innerW,
          height: innerH
        }
      }
    } catch {
      // Fall through to raw bounding rect
    }
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/**
 * Convert a React/DOM MouseEvent on an <svg> element into exact SVG viewBox user coordinates.
 * Uses border-adjusted getBoundingClientRect() + exact preserveAspectRatio="xMidYMid meet" math,
 * which is guaranteed to share the exact CSS viewport coordinate space of clientX/clientY
 * across Retina displays, Electron zoom, and nested overflow:auto scroll containers.
 */
export function getSvgPointerPoint(
  svgEl: SVGSVGElement,
  clientX: number,
  clientY: number,
  vbWidth: number,
  vbHeight: number,
  preserveAspectRatio: 'meet' | 'none' = 'meet'
): SvgPoint {
  const contentRect = getSvgContentRect(svgEl)
  return clientToViewBoxCoords(clientX, clientY, contentRect, vbWidth, vbHeight, preserveAspectRatio)
}

/**
 * Check whether an SVG pointer coordinate lies within the active chart plot area
 * (rejects Y-axis label gutters, X-axis label margins, and outer whitespace).
 */
export function isInsidePlotArea(
  pt: SvgPoint,
  padL: number,
  padR: number,
  padT: number,
  padB: number,
  vbWidth: number,
  vbHeight: number,
  slop = 6
): boolean {
  return (
    pt.x >= padL - slop &&
    pt.x <= vbWidth - padR + slop &&
    pt.y >= padT - slop &&
    pt.y <= vbHeight - padB + slop
  )
}

/**
 * Find the nearest 2D dot within maxRadiusPx Euclidean distance (in SVG units).
 * Returns null if the cursor is farther than maxRadiusPx from every dot.
 */
export function findNearestPoint2D(
  pt: SvgPoint,
  points: Array<SvgPoint | null>,
  maxRadiusPx = 18
): number | null {
  let bestIdx: number | null = null
  let bestDist = maxRadiusPx
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (!p) continue
    const d = Math.hypot(pt.x - p.x, pt.y - p.y)
    if (d <= bestDist) {
      bestDist = d
      bestIdx = i
    }
  }
  return bestIdx
}

/**
 * Check whether a pointer's Y coordinate is within tolerancePx of any plotted curve Y
 * at the hovered X index (prevents firing tooltips when cursor is far above/below lines).
 */
export function isNearCurveY(
  pointerY: number,
  curveYs: Array<number | null | undefined>,
  tolerancePx = 28
): boolean {
  for (const y of curveYs) {
    if (y !== null && y !== undefined && Number.isFinite(y) && Math.abs(pointerY - y) <= tolerancePx) {
      return true
    }
  }
  return false
}

/**
 * Map a pointer's SVG X coordinate inside [padL, vbWidth - padR] to the nearest discrete index in [0, count - 1].
 */
export function indexFromSvgX(
  svgX: number,
  padL: number,
  padR: number,
  vbWidth: number,
  count: number
): number {
  if (count <= 1) return 0
  const plotW = Math.max(vbWidth - padL - padR, 1)
  const frac = Math.max(0, Math.min(1, (svgX - padL) / plotW))
  return Math.round(frac * (count - 1))
}

/**
 * Map a pointer's SVG X coordinate to the nearest item whose plotted X coordinate is closest.
 */
export function nearestIndexByX(svgX: number, xs: number[]): number {
  if (xs.length <= 1) return 0
  let bestIdx = 0
  let bestDist = Math.abs(svgX - xs[0])
  for (let i = 1; i < xs.length; i++) {
    const d = Math.abs(svgX - xs[i])
    if (d < bestDist) {
      bestDist = d
      bestIdx = i
    }
  }
  return bestIdx
}

/**
 * Point-in-time ASOF binary search: returns the latest item with item.time <= targetTime.
 */
export function lookupAsofByTime<T extends { time: number }>(sortedItems: T[], targetTime: number): T | null {
  if (!sortedItems.length) return null
  if (targetTime < sortedItems[0].time) return null
  let lo = 0
  let hi = sortedItems.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sortedItems[mid].time <= targetTime) {
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return hi >= 0 ? sortedItems[hi] : null
}

/**
 * Clamp a fixed-position floating tooltip box cleanly inside the visible viewport
 * so it never clips off the right, left, top, or bottom edge of the screen.
 */
export function clampTooltipPosition(
  anchorClientX: number,
  anchorClientY: number,
  tooltipWidth: number,
  tooltipHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  offset = 14
): { left: number; top: number } {
  let left = anchorClientX + offset
  if (left + tooltipWidth > viewportWidth - 8) {
    left = anchorClientX - tooltipWidth - offset
  }
  left = Math.max(8, Math.min(left, Math.max(8, viewportWidth - tooltipWidth - 8)))

  let top = anchorClientY - tooltipHeight - 10
  if (top < 8) {
    top = anchorClientY + offset
  }
  top = Math.max(8, Math.min(top, Math.max(8, viewportHeight - tooltipHeight - 8)))

  return { left, top }
}

/**
 * Measure a chart container's live CSS pixel width via callback ref + ResizeObserver.
 * Using a callback ref guarantees observation attaches even when a chart mounts
 * asynchronously after API data arrives or becomes visible from display:none.
 * Ignores width <= 20px so display:none keep-alive tabs never collapse chart state.
 */
export function useContainerWidth(
  fallbackWidth = 640,
  minWidth = 260
): [(node: HTMLElement | null) => void, number] {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number>(fallbackWidth)

  const refCallback = useCallback((el: HTMLElement | null) => {
    setNode(el)
  }, [])

  useEffect(() => {
    if (!node) return

    const sync = (): void => {
      const w = Math.round(node.clientWidth)
      if (w > 20) {
        setWidth(Math.max(minWidth, w))
      }
    }

    sync()

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync)
      ro.observe(node)
      return () => ro.disconnect()
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [node, minWidth])

  return [refCallback, width]
}
