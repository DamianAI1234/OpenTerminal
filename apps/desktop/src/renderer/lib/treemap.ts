/**
 * Deterministic Squarified Treemap Layout Engine (Bruls, Huizing & van Wijk 2000)
 * + TradingView-style 7-stop market performance color ramp.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface TreemapInput<T> {
  id: string
  value: number
  data: T
}

export interface TreemapRect<T> extends Rect {
  id: string
  value: number
  data: T
}

export interface TreemapGroupInput<T> {
  id: string
  label: string
  value: number
  weightedChange: number
  items: Array<TreemapInput<T>>
}

export interface TreemapGroupLayout<T> extends Rect {
  id: string
  label: string
  value: number
  weightedChange: number
  headerHeight: number
  tiles: Array<TreemapRect<T>>
}

function worstAspectRatio(rowAreas: number[], sideLen: number): number {
  if (rowAreas.length === 0 || sideLen <= 0) return Infinity
  let sum = 0
  let maxA = 0
  let minA = Infinity
  for (const a of rowAreas) {
    sum += a
    if (a > maxA) maxA = a
    if (a < minA) minA = a
  }
  if (sum <= 0 || minA <= 0) return Infinity
  const s2 = sideLen * sideLen
  const sum2 = sum * sum
  return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA))
}

/**
 * Computes a zero-hole, non-overlapping squarified treemap layout inside `bounds`.
 */
export function layoutSquarified<T>(items: Array<TreemapInput<T>>, bounds: Rect): Array<TreemapRect<T>> {
  if (!items.length || bounds.w <= 0 || bounds.h <= 0) return []

  const cleaned = items
    .map((it) => ({
      ...it,
      value: Number.isFinite(it.value) && it.value > 0 ? it.value : 0
    }))
    .sort((a, b) => b.value - a.value)

  const positiveMin = cleaned.reduce((m, it) => (it.value > 0 && it.value < m ? it.value : m), Infinity)
  const fallbackVal = Number.isFinite(positiveMin) ? positiveMin * 0.2 : 1
  const weighted = cleaned.map((it) => ({
    ...it,
    normVal: it.value > 0 ? it.value : fallbackVal
  }))

  const totalVal = weighted.reduce((acc, it) => acc + it.normVal, 0)
  if (totalVal <= 0) return []

  const totalArea = bounds.w * bounds.h
  const scaled = weighted.map((it) => ({
    ...it,
    area: (it.normVal / totalVal) * totalArea
  }))

  const out: Array<TreemapRect<T>> = []
  let remX = bounds.x
  let remY = bounds.y
  let remW = bounds.w
  let remH = bounds.h

  let idx = 0
  while (idx < scaled.length && remW > 1e-6 && remH > 1e-6) {
    const horizontalStrip = remW >= remH
    const shortSide = horizontalStrip ? remH : remW

    const row: typeof scaled = [scaled[idx]]
    const rowAreas: number[] = [scaled[idx].area]
    idx += 1

    while (idx < scaled.length) {
      const next = scaled[idx]
      const curWorst = worstAspectRatio(rowAreas, shortSide)
      rowAreas.push(next.area)
      const nextWorst = worstAspectRatio(rowAreas, shortSide)
      if (nextWorst <= curWorst) {
        row.push(next)
        idx += 1
      } else {
        rowAreas.pop()
        break
      }
    }

    const rowAreaSum = rowAreas.reduce((a, b) => a + b, 0)
    const isLastRow = idx >= scaled.length

    if (horizontalStrip) {
      // Lay out a vertical column strip on the left side of the remaining rect
      const stripW = isLastRow ? remW : Math.min(remW, rowAreaSum / Math.max(remH, 1e-9))
      let cursorY = remY
      for (let i = 0; i < row.length; i++) {
        const item = row[i]
        const isLastItem = i === row.length - 1
        const cellH = isLastItem ? Math.max(0, remY + remH - cursorY) : item.area / Math.max(stripW, 1e-9)
        out.push({
          id: item.id,
          value: item.value,
          data: item.data,
          x: remX,
          y: cursorY,
          w: Math.max(0, stripW),
          h: Math.max(0, cellH)
        })
        cursorY += cellH
      }
      remX += stripW
      remW = Math.max(0, remW - stripW)
    } else {
      // Lay out a horizontal row strip along the top of the remaining rect
      const stripH = isLastRow ? remH : Math.min(remH, rowAreaSum / Math.max(remW, 1e-9))
      let cursorX = remX
      for (let i = 0; i < row.length; i++) {
        const item = row[i]
        const isLastItem = i === row.length - 1
        const cellW = isLastItem ? Math.max(0, remX + remW - cursorX) : item.area / Math.max(stripH, 1e-9)
        out.push({
          id: item.id,
          value: item.value,
          data: item.data,
          x: cursorX,
          y: remY,
          w: Math.max(0, cellW),
          h: Math.max(0, stripH)
        })
        cursorX += cellW
      }
      remY += stripH
      remH = Math.max(0, remH - stripH)
    }
  }

  return out
}

/**
 * Two-level squarified treemap: Sector/Category containers -> inner constituent tiles.
 */
export function layoutGroupedTreemap<T>(
  groups: Array<TreemapGroupInput<T>>,
  bounds: Rect,
  headerHeight = 19,
  groupGap = 3
): Array<TreemapGroupLayout<T>> {
  const validGroups = groups.filter((g) => g.items.length > 0)
  if (!validGroups.length || bounds.w <= 0 || bounds.h <= 0) return []

  const groupRects = layoutSquarified(
    validGroups.map((g) => ({ id: g.id, value: g.value, data: g })),
    bounds
  )

  return groupRects.map((gr) => {
    const pad = Math.min(groupGap, gr.w * 0.08, gr.h * 0.08)
    const boxX = gr.x + pad * 0.5
    const boxY = gr.y + pad * 0.5
    const boxW = Math.max(0, gr.w - pad)
    const boxH = Math.max(0, gr.h - pad)
    const effHeaderH = boxH >= 38 && boxW >= 54 ? Math.min(headerHeight, boxH * 0.35) : 0

    const innerBounds: Rect = {
      x: 0,
      y: 0,
      w: Math.max(0, boxW),
      h: Math.max(0, boxH - effHeaderH)
    }
    const tiles = layoutSquarified(gr.data.items, innerBounds)
    return {
      id: gr.data.id,
      label: gr.data.label,
      value: gr.data.value,
      weightedChange: gr.data.weightedChange,
      x: boxX,
      y: boxY,
      w: boxW,
      h: boxH,
      headerHeight: effHeaderH,
      tiles
    }
  })
}

const TV_HEAT_STOPS: Array<{ pct: number; rgb: [number, number, number] }> = [
  { pct: -3.0, rgb: [242, 54, 69] }, // Bright TradingView Crimson (#f23645)
  { pct: -2.0, rgb: [186, 40, 52] }, // Deep Red (#ba2834)
  { pct: -1.0, rgb: [125, 34, 43] }, // Muted Maroon (#7d222b)
  { pct: 0.0, rgb: [54, 58, 69] }, // Neutral Slate (#363a45)
  { pct: 1.0, rgb: [30, 96, 62] }, // Deep Forest (#1e603e)
  { pct: 2.0, rgb: [18, 134, 75] }, // Strong Emerald (#12864b)
  { pct: 3.0, rgb: [8, 153, 129] } // Vivid TradingView Teal-Green (#089981)
]

export const TRADINGVIEW_LEGEND_STOPS = [
  { label: '-3%', color: 'rgb(242, 54, 69)' },
  { label: '-2%', color: 'rgb(186, 40, 52)' },
  { label: '-1%', color: 'rgb(125, 34, 43)' },
  { label: '0%', color: 'rgb(54, 58, 69)' },
  { label: '1%', color: 'rgb(30, 96, 62)' },
  { label: '2%', color: 'rgb(18, 134, 75)' },
  { label: '3%', color: 'rgb(8, 153, 129)' }
]

/** Smoothly interpolates the TradingView -3% .. +3% (or scaled) performance color ramp. */
export function tradingViewHeatColor(pct: number, scaleMax = 3.0): string {
  const safePct = Number.isFinite(pct) ? pct : 0
  const scaled = (safePct / Math.max(scaleMax, 0.5)) * 3.0
  const clamped = Math.max(-3.0, Math.min(3.0, scaled))

  for (let i = 0; i < TV_HEAT_STOPS.length - 1; i++) {
    const a = TV_HEAT_STOPS[i]
    const b = TV_HEAT_STOPS[i + 1]
    if (clamped >= a.pct && clamped <= b.pct) {
      const t = (clamped - a.pct) / Math.max(b.pct - a.pct, 1e-9)
      const r = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * t)
      const g = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * t)
      const bl = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * t)
      return `rgb(${r}, ${g}, ${bl})`
    }
  }
  const end = clamped < 0 ? TV_HEAT_STOPS[0].rgb : TV_HEAT_STOPS[TV_HEAT_STOPS.length - 1].rgb
  return `rgb(${end[0]}, ${end[1]}, ${end[2]})`
}
