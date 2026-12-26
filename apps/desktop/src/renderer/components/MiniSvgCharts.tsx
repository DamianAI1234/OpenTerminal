import React, { useEffect, useState } from 'react'
import type { CorporateBondBenchmarkCurve, CorporateBondIssue } from '../lib/api'
import {
  getSvgPointerPoint,
  indexFromSvgX,
  isInsidePlotArea,
  isNearCurveY,
  nearestIndexByX,
  useContainerWidth
} from '../lib/svgCoords'
import { FloatingDataTooltip, TooltipRow } from './ChartTooltip'

function fmtSignedMoney(val: number, decimals = 0): string {
  const abs = Math.abs(val)
  const body = decimals > 0 ? abs.toFixed(decimals) : Math.round(abs).toLocaleString()
  return `${val >= 0 ? '+' : '-'}$${body}`
}

function fmtCompactValue(val: number, prefix = '', unit = '', decimals?: number): string {
  if (!Number.isFinite(val)) return '—'
  const dec = decimals !== undefined ? decimals : Math.abs(val) >= 1000 ? 1 : Math.abs(val) >= 10 ? 2 : 3
  return `${prefix}${val.toLocaleString(undefined, { maximumFractionDigits: dec, minimumFractionDigits: Math.min(dec, 2) })}${unit}`
}

/* ============================================================================
 * 1. INTERACTIVE SPARKLINE (Used across Markets, Credit, Macro, Ratios, Backtest)
 * ============================================================================ */
export const SparklineSvg: React.FC<{
  values: number[]
  labels?: string[]
  color?: string
  width?: number
  height?: number
  title?: string
  prefix?: string
  unit?: string
  decimals?: number
  interactive?: boolean
}> = ({
  values,
  labels,
  color = '#00d2ff',
  width = 92,
  height = 22,
  title,
  prefix = '',
  unit = '',
  decimals,
  interactive = true
}) => {
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)
  if (!values.length) return <span className="muted">—</span>

  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const padX = 3
  const padY = 3

  const xAt = (i: number): number =>
    values.length <= 1 ? width / 2 : padX + (i / (values.length - 1)) * (width - padX * 2)
  const yAt = (v: number): number => height - padY - ((v - min) / span) * (height - padY * 2)

  const pts = values.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')

  const hIdx = hover ? Math.min(Math.max(0, hover.idx), values.length - 1) : null
  const hVal = hIdx !== null ? values[hIdx] : null
  const firstVal = values[0]
  const chgPct =
    hVal !== null && Math.abs(firstVal) > 1e-9 ? ((hVal - firstVal) / Math.abs(firstVal)) * 100 : null

  return (
    <span style={{ display: 'inline-block', position: 'relative', lineHeight: 0 }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{
          display: 'block',
          cursor: interactive ? 'crosshair' : 'inherit',
          overflow: 'visible'
        }}
        onMouseMove={
          interactive
            ? (e) => {
                const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, width, height)
                if (pt.x < 0 || pt.x > width || pt.y < 0 || pt.y > height) {
                  setHover(null)
                  return
                }
                const idx = indexFromSvgX(pt.x, padX, padX, width, values.length)
                const py = yAt(values[idx])
                if (height > 26 && Math.abs(pt.y - py) > 18) {
                  setHover(null)
                  return
                }
                setHover({ idx, clientX: e.clientX, clientY: e.clientY })
              }
            : undefined
        }
        onMouseLeave={interactive ? () => setHover(null) : undefined}
      >
        <polyline fill="none" stroke={color} strokeWidth="1.5" points={pts} />
        {hIdx !== null && hVal !== null && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xAt(hIdx)}
              x2={xAt(hIdx)}
              y1={1}
              y2={height - 1}
              stroke="rgba(148, 163, 184, 0.55)"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <circle cx={xAt(hIdx)} cy={yAt(hVal)} r="2.8" fill={color} stroke="#050507" strokeWidth="1" />
          </g>
        )}
      </svg>

      {interactive && hover && hIdx !== null && hVal !== null && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={title || (labels?.[hIdx] ? labels[hIdx] : `Point ${hIdx + 1} / ${values.length}`)}
          subtitle={title && labels?.[hIdx] ? labels[hIdx] : undefined}
          maxWidth={210}
          rows={[
            { label: 'Value', value: fmtCompactValue(hVal, prefix, unit, decimals), color },
            ...(chgPct !== null
              ? [
                  {
                    label: 'vs Window Start',
                    value: `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%`,
                    color: chgPct >= 0 ? '#00e676' : '#ff3b5c'
                  }
                ]
              : []),
            {
              label: 'Range (Min–Max)',
              value: `${fmtCompactValue(min, prefix, unit, decimals)} – ${fmtCompactValue(max, prefix, unit, decimals)}`,
              color: '#94a3b8'
            }
          ]}
        />
      )}
    </span>
  )
}

/* ============================================================================
 * 2. US TREASURY YIELD CURVE COMPARISON (Credit & Rates Tab — Direct Dot Hit-Targets)
 * ============================================================================ */
export const YieldCurveComparisonSvg: React.FC<{
  points: Array<{
    tenor: string
    current: number | null
    ago_1w?: number | null
    ago_1m: number | null
    ago_1y: number | null
  }>
}> = ({ points }) => {
  const [wrapRef, w] = useContainerWidth(640, 320)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  const valid = points.filter((p) => p.current !== null)
  if (!valid.length) return null

  const h = 215
  const padL = 44
  const padR = 18
  const padT = 16
  const padB = 28

  const allVals: number[] = []
  for (const p of points) {
    if (p.current !== null) allVals.push(p.current)
    if (p.ago_1m !== null) allVals.push(p.ago_1m)
    if (p.ago_1y !== null) allVals.push(p.ago_1y)
  }
  const minY = Math.floor((Math.min(...allVals) - 0.25) * 4) / 4
  const maxY = Math.ceil((Math.max(...allVals) + 0.25) * 4) / 4
  const spanY = maxY - minY || 1

  const xAt = (idx: number): number => padL + (idx / Math.max(points.length - 1, 1)) * (w - padL - padR)
  const yAt = (val: number): number => h - padB - ((val - minY) / spanY) * (h - padT - padB)

  const buildPath = (key: 'current' | 'ago_1m' | 'ago_1y'): string => {
    const segs: string[] = []
    points.forEach((p, idx) => {
      const v = p[key]
      if (v !== null && v !== undefined) {
        segs.push(`${segs.length === 0 ? 'M' : 'L'}${xAt(idx).toFixed(1)},${yAt(v).toFixed(1)}`)
      }
    })
    return segs.join(' ')
  }

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => minY + f * spanY)
  const hIdx = hover ? Math.min(Math.max(0, hover.idx), points.length - 1) : null
  const hPt = hIdx !== null ? points[hIdx] : null

  const tooltipRows: TooltipRow[] = hPt
    ? [
        {
          label: 'Current Yield',
          value: hPt.current !== null ? `${hPt.current.toFixed(2)}%` : '—',
          color: '#ff8c00'
        },
        ...(hPt.ago_1w !== undefined && hPt.ago_1w !== null
          ? [
              {
                label: '1W Ago',
                value: `${hPt.ago_1w.toFixed(2)}%${
                  hPt.current !== null ? ` (${(hPt.current - hPt.ago_1w) * 100 >= 0 ? '+' : ''}${((hPt.current - hPt.ago_1w) * 100).toFixed(0)} bp)` : ''
                }`,
                color: '#cbd5e1'
              }
            ]
          : []),
        {
          label: '1M Ago',
          value:
            hPt.ago_1m !== null
              ? `${hPt.ago_1m.toFixed(2)}%${
                  hPt.current !== null
                    ? ` (${(hPt.current - hPt.ago_1m) * 100 >= 0 ? '+' : ''}${((hPt.current - hPt.ago_1m) * 100).toFixed(0)} bp)`
                    : ''
                }`
              : '—',
          color: '#00d2ff'
        },
        {
          label: '1Y Ago',
          value:
            hPt.ago_1y !== null
              ? `${hPt.ago_1y.toFixed(2)}%${
                  hPt.current !== null
                    ? ` (${(hPt.current - hPt.ago_1y) * 100 >= 0 ? '+' : ''}${((hPt.current - hPt.ago_1y) * 100).toFixed(0)} bp)`
                    : ''
                }`
              : '—',
          color: '#94a3b8'
        }
      ]
    : []

  const onDotEnter = (idx: number) => (e: React.MouseEvent<SVGCircleElement>): void => {
    setHover({ idx, clientX: e.clientX, clientY: e.clientY })
  }

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', borderRadius: 7 }}
        onMouseLeave={() => setHover(null)}
      >
        {gridTicks.map((tv) => (
          <g key={tv}>
            <line x1={padL} x2={w - padR} y1={yAt(tv)} y2={yAt(tv)} stroke="#1b1e28" strokeDasharray="3,3" />
            <text x={padL - 6} y={yAt(tv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
              {tv.toFixed(2)}%
            </text>
          </g>
        ))}
        <path d={buildPath('ago_1y')} fill="none" stroke="#64748b" strokeWidth="1.4" strokeDasharray="4,4" />
        <path d={buildPath('ago_1m')} fill="none" stroke="#00d2ff" strokeWidth="1.8" />
        <path d={buildPath('current')} fill="none" stroke="#ff8c00" strokeWidth="2.5" />

        {hIdx !== null && hPt && (
          <line
            x1={xAt(hIdx)}
            x2={xAt(hIdx)}
            y1={padT}
            y2={h - padB}
            stroke="#94a3b8"
            strokeWidth="1"
            strokeDasharray="2,2"
            style={{ pointerEvents: 'none' }}
          />
        )}

        {/* Direct Native Browser SVG Hit-Targets on Every Plotted Dot (0px Drift, Never Triggers Far Away) */}
        {points.map((p, idx) => {
          const isHov = idx === hIdx
          const cx = xAt(idx)
          return (
            <g key={p.tenor}>
              <text
                x={cx}
                y={h - 8}
                textAnchor="middle"
                fill={isHov ? '#ff8c00' : '#94a3b8'}
                fontWeight={isHov ? '800' : '400'}
                fontSize="10"
                fontFamily="monospace"
                style={{ pointerEvents: 'none' }}
              >
                {p.tenor}
              </text>

              {p.ago_1y !== null && (
                <>
                  <circle
                    cx={cx}
                    cy={yAt(p.ago_1y)}
                    r={isHov ? 3.8 : 2.2}
                    fill="#94a3b8"
                    stroke="#050507"
                    strokeWidth="0.9"
                    style={{ pointerEvents: 'none' }}
                  />
                  <circle
                    cx={cx}
                    cy={yAt(p.ago_1y)}
                    r={12}
                    fill="transparent"
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={onDotEnter(idx)}
                    onMouseMove={onDotEnter(idx)}
                    onMouseLeave={() => setHover(null)}
                  />
                </>
              )}

              {p.ago_1m !== null && (
                <>
                  <circle
                    cx={cx}
                    cy={yAt(p.ago_1m)}
                    r={isHov ? 4.2 : 2.5}
                    fill="#00d2ff"
                    stroke="#050507"
                    strokeWidth="0.9"
                    style={{ pointerEvents: 'none' }}
                  />
                  <circle
                    cx={cx}
                    cy={yAt(p.ago_1m)}
                    r={12}
                    fill="transparent"
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={onDotEnter(idx)}
                    onMouseMove={onDotEnter(idx)}
                    onMouseLeave={() => setHover(null)}
                  />
                </>
              )}

              {p.current !== null && (
                <>
                  <circle
                    cx={cx}
                    cy={yAt(p.current)}
                    r={isHov ? 5.6 : 3.6}
                    fill="#ff8c00"
                    stroke={isHov ? '#fff' : '#050507'}
                    strokeWidth={isHov ? 1.5 : 0.9}
                    style={{ pointerEvents: 'none' }}
                  />
                  <circle
                    cx={cx}
                    cy={yAt(p.current)}
                    r={14}
                    fill="transparent"
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={onDotEnter(idx)}
                    onMouseMove={onDotEnter(idx)}
                    onMouseLeave={() => setHover(null)}
                  />
                </>
              )}
            </g>
          )
        })}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`US Treasury ${hPt.tenor}`}
          subtitle="Par Yield Curve"
          rows={tooltipRows}
          maxWidth={240}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 3. EVENT STUDY CONE (Backtest Lab -> EVNT Tab — Plot & Cone Proximity Gated)
 * ============================================================================ */
export const EventStudyConeSvg: React.FC<{
  cone: Array<{ offset: number; mean: number; median: number; p25: number; p75: number }>
}> = ({ cone }) => {
  const [wrapRef, w] = useContainerWidth(680, 320)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  if (!cone.length) return null
  const h = 230
  const padL = 50
  const padR = 20
  const padT = 18
  const padB = 28

  const allVals = cone.flatMap((c) => [c.mean, c.median, c.p25, c.p75, 0])
  const minY = Math.min(...allVals) - 0.5
  const maxY = Math.max(...allVals) + 0.5
  const spanY = maxY - minY || 1

  const xAt = (idx: number): number => padL + (idx / Math.max(cone.length - 1, 1)) * (w - padL - padR)
  const yAt = (val: number): number => h - padB - ((val - minY) / spanY) * (h - padT - padB)

  const upperPts = cone.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.p75).toFixed(1)}`)
  const lowerPts = [...cone].reverse().map((c, revIdx) => {
    const i = cone.length - 1 - revIdx
    return `${xAt(i).toFixed(1)},${yAt(c.p25).toFixed(1)}`
  })
  const bandPolygon = [...upperPts, ...lowerPts].join(' ')
  const medLine = cone.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.median).toFixed(1)}`).join(' ')
  const meanLine = cone.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.mean).toFixed(1)}`).join(' ')
  const zeroIdx = cone.findIndex((c) => c.offset === 0)

  const hIdx = hover ? Math.min(Math.max(0, hover.idx), cone.length - 1) : null
  const hPt = hIdx !== null ? cone[hIdx] : null

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', borderRadius: 7, cursor: hover ? 'crosshair' : 'default' }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 4)) {
            setHover(null)
            return
          }
          const idx = indexFromSvgX(pt.x, padL, padR, w, cone.length)
          const row = cone[idx]
          const yTopBand = Math.min(yAt(row.p75), yAt(row.p25))
          const yBotBand = Math.max(yAt(row.p75), yAt(row.p25))
          const inBand = pt.y >= yTopBand - 16 && pt.y <= yBotBand + 16
          const nearLine = isNearCurveY(pt.y, [yAt(row.median), yAt(row.mean)], 24)
          if (!inBand && !nearLine) {
            setHover(null)
            return
          }
          setHover({ idx, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1={padL} x2={w - padR} y1={yAt(0)} y2={yAt(0)} stroke="#334155" strokeWidth="1" />
        {zeroIdx >= 0 && (
          <>
            <line
              x1={xAt(zeroIdx)}
              x2={xAt(zeroIdx)}
              y1={padT}
              y2={h - padB}
              stroke="#ff8c00"
              strokeWidth="1.4"
              strokeDasharray="4,3"
            />
            <text x={xAt(zeroIdx) + 4} y={padT + 10} fill="#ff8c00" fontSize="9.5" fontFamily="monospace">
              T=0 EVENT
            </text>
          </>
        )}
        <polygon points={bandPolygon} fill="rgba(0, 210, 255, 0.14)" />
        <polyline fill="none" stroke="#00d2ff" strokeWidth="2.3" points={medLine} />
        <polyline fill="none" stroke="#ff8c00" strokeWidth="1.6" strokeDasharray="4,3" points={meanLine} />

        {hIdx !== null && hPt && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xAt(hIdx)}
              x2={xAt(hIdx)}
              y1={padT}
              y2={h - padB}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <line
              x1={xAt(hIdx)}
              x2={xAt(hIdx)}
              y1={yAt(hPt.p75)}
              y2={yAt(hPt.p25)}
              stroke="#38bdf8"
              strokeWidth="3"
              opacity="0.55"
            />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.p75)} r="2.6" fill="#38bdf8" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.p25)} r="2.6" fill="#38bdf8" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.mean)} r="3.8" fill="#ff8c00" stroke="#050507" strokeWidth="1" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.median)} r="4.5" fill="#00d2ff" stroke="#fff" strokeWidth="1.2" />
          </g>
        )}

        {[minY, 0, maxY].map((yv, idx) => (
          <text key={idx} x={padL - 6} y={yAt(yv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
            {yv >= 0 ? `+${yv.toFixed(1)}%` : `${yv.toFixed(1)}%`}
          </text>
        ))}
        {cone
          .filter((c) => c.offset % 5 === 0)
          .map((c) => {
            const i = cone.findIndex((x) => x.offset === c.offset)
            return (
              <text key={c.offset} x={xAt(i)} y={h - 8} textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
                T{c.offset >= 0 ? `+${c.offset}` : c.offset}
              </text>
            )
          })}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`Event Offset T${hPt.offset >= 0 ? `+${hPt.offset}` : hPt.offset}`}
          subtitle={hPt.offset === 0 ? 'Event Day' : `${Math.abs(hPt.offset)} trading days ${hPt.offset > 0 ? 'post' : 'pre'}`}
          maxWidth={235}
          rows={[
            {
              label: 'Median Drift',
              value: `${hPt.median >= 0 ? '+' : ''}${hPt.median.toFixed(2)}%`,
              color: '#00d2ff'
            },
            {
              label: 'Mean Drift',
              value: `${hPt.mean >= 0 ? '+' : ''}${hPt.mean.toFixed(2)}%`,
              color: '#ff8c00'
            },
            {
              label: '75th Percentile',
              value: `${hPt.p75 >= 0 ? '+' : ''}${hPt.p75.toFixed(2)}%`,
              color: '#00e676'
            },
            {
              label: '25th Percentile',
              value: `${hPt.p25 >= 0 ? '+' : ''}${hPt.p25.toFixed(2)}%`,
              color: '#ff3b5c'
            },
            {
              label: 'IQR Spread',
              value: `${(hPt.p75 - hPt.p25).toFixed(2)}%`,
              color: '#94a3b8'
            }
          ]}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 4. OPTIONS STRATEGY PAYOFF DIAGRAM (Options Lab — Curve & Breakeven Proximity)
 * ============================================================================ */
export const OptionsPayoffSvg: React.FC<{
  spot: number
  breakevens: number[]
  curve: Array<{ price: number; expiration: number; t0: number; midpoint: number }>
  daysForward?: number
}> = ({ spot, breakevens, curve, daysForward = 0 }) => {
  const [wrapRef, w] = useContainerWidth(720, 320)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  if (!curve.length) return null
  const h = 250
  const padL = 64
  const padR = 20
  const padT = 18
  const padB = 30

  const minX = curve[0].price
  const maxX = curve[curve.length - 1].price
  const spanX = maxX - minX || 1

  const allY = curve.flatMap((p) => [p.expiration, p.t0, p.midpoint, 0])
  const rawMinY = Math.min(...allY)
  const rawMaxY = Math.max(...allY)
  const padY = Math.max(Math.abs(rawMaxY - rawMinY) * 0.12, 25)
  const minY = rawMinY - padY
  const maxY = rawMaxY + padY
  const spanY = maxY - minY || 1

  const xAt = (px: number): number => padL + ((px - minX) / spanX) * (w - padL - padR)
  const yAt = (val: number): number => h - padB - ((val - minY) / spanY) * (h - padT - padB)
  const yZero = yAt(0)
  const xs = curve.map((p) => xAt(p.price))

  const expPts = curve.map((p) => `${xAt(p.price).toFixed(1)},${yAt(p.expiration).toFixed(1)}`).join(' ')
  const t0Pts = curve.map((p) => `${xAt(p.price).toFixed(1)},${yAt(p.t0).toFixed(1)}`).join(' ')
  const midPts = curve.map((p) => `${xAt(p.price).toFixed(1)},${yAt(p.midpoint).toFixed(1)}`).join(' ')

  const profitPoly = [
    `${xAt(curve[0].price).toFixed(1)},${yZero.toFixed(1)}`,
    ...curve.map((p) => `${xAt(p.price).toFixed(1)},${yAt(Math.max(0, p.expiration)).toFixed(1)}`),
    `${xAt(curve[curve.length - 1].price).toFixed(1)},${yZero.toFixed(1)}`
  ].join(' ')

  const lossPoly = [
    `${xAt(curve[0].price).toFixed(1)},${yZero.toFixed(1)}`,
    ...curve.map((p) => `${xAt(p.price).toFixed(1)},${yAt(Math.min(0, p.expiration)).toFixed(1)}`),
    `${xAt(curve[curve.length - 1].price).toFixed(1)},${yZero.toFixed(1)}`
  ].join(' ')

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => minX + f * spanX)
  const hPt = hover ? curve[Math.min(Math.max(0, hover.idx), curve.length - 1)] : null
  const movePct = hPt && spot > 0 ? ((hPt.price - spot) / spot) * 100 : 0

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      {hPt && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: 4,
            right: 8,
            background: 'rgba(8, 10, 16, 0.92)',
            border: '1px solid #263147',
            padding: '2px 7px',
            fontSize: 9.5,
            pointerEvents: 'none',
            zIndex: 2
          }}
        >
          <span className="muted">Px</span> <strong className="orange">${hPt.price.toFixed(2)}</strong> ({movePct >= 0 ? '+' : ''}
          {movePct.toFixed(1)}%) · <span className="muted">Exp:</span>{' '}
          <strong className={hPt.expiration >= 0 ? 'pos' : 'neg'}>{fmtSignedMoney(hPt.expiration)}</strong> ·{' '}
          <span className="muted">T+{daysForward}:</span>{' '}
          <strong className={hPt.t0 >= 0 ? 'cyan' : 'neg'}>{fmtSignedMoney(hPt.t0)}</strong>
        </div>
      )}
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ background: '#07090d', borderRadius: 7, cursor: hover ? 'crosshair' : 'default', display: 'block' }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 4)) {
            setHover(null)
            return
          }
          const idx = nearestIndexByX(pt.x, xs)
          const row = curve[idx]
          const nearCurve = isNearCurveY(
            pt.y,
            [yAt(row.expiration), yAt(row.t0), yAt(row.midpoint)],
            28
          )
          const nearBe = breakevens.some((be) => Math.hypot(pt.x - xAt(be), pt.y - yZero) <= 16)
          if (!nearCurve && !nearBe) {
            setHover(null)
            return
          }
          setHover({ idx, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseLeave={() => setHover(null)}
      >
        <polygon points={profitPoly} fill="rgba(0, 230, 118, 0.14)" />
        <polygon points={lossPoly} fill="rgba(255, 59, 92, 0.15)" />

        <line x1={padL} x2={w - padR} y1={yZero} y2={yZero} stroke="#475569" strokeWidth="1.2" />

        <line x1={xAt(spot)} x2={xAt(spot)} y1={padT} y2={h - padB} stroke="#ff8c00" strokeWidth="1.3" strokeDasharray="4,3" />
        <text x={xAt(spot) + 4} y={padT + 10} fill="#ff8c00" fontSize="9.5" fontFamily="monospace">
          SPOT ${spot.toFixed(2)}
        </text>

        <polyline fill="none" stroke="#c084fc" strokeWidth="1.3" strokeDasharray="2,3" points={midPts} />
        <polyline fill="none" stroke="#00d2ff" strokeWidth="2.0" strokeDasharray="5,3" points={t0Pts} />
        <polyline fill="none" stroke="#eaecef" strokeWidth="2.4" points={expPts} />

        {breakevens.map((be) => {
          const nearBe = hPt && Math.abs(hPt.price - be) / Math.max(spot, 1) < 0.012
          return (
            <g key={be}>
              <circle
                cx={xAt(be)}
                cy={yZero}
                r={nearBe ? 5.6 : 4}
                fill="#ffb000"
                stroke={nearBe ? '#fff' : '#000'}
                strokeWidth={nearBe ? 1.4 : 1}
              />
              <text x={xAt(be)} y={yZero - 9} textAnchor="middle" fill="#ffb000" fontSize="9" fontFamily="monospace">
                BE ${be}
              </text>
            </g>
          )
        })}

        {hPt && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xAt(hPt.price)}
              x2={xAt(hPt.price)}
              y1={padT}
              y2={h - padB}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <circle cx={xAt(hPt.price)} cy={yAt(hPt.midpoint)} r="3.4" fill="#c084fc" stroke="#000" strokeWidth="1" />
            <circle cx={xAt(hPt.price)} cy={yAt(hPt.t0)} r="4.0" fill="#00d2ff" stroke="#000" strokeWidth="1" />
            <circle cx={xAt(hPt.price)} cy={yAt(hPt.expiration)} r="4.4" fill="#eaecef" stroke="#000" strokeWidth="1.2" />
          </g>
        )}

        {[rawMinY, 0, rawMaxY].map((yv, idx) => (
          <text key={idx} x={padL - 6} y={yAt(yv) + 3} textAnchor="end" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
            {yv >= 0 ? `+$${Math.round(yv)}` : `-$${Math.abs(Math.round(yv))}`}
          </text>
        ))}

        {xTicks.map((xv, idx) => (
          <text key={idx} x={xAt(xv)} y={h - 8} textAnchor="middle" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
            ${xv.toFixed(0)}
          </text>
        ))}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`Underlying $${hPt.price.toFixed(2)}`}
          subtitle={`${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}% vs Spot`}
          maxWidth={240}
          rows={[
            {
              label: 'Expiration P&L',
              value: fmtSignedMoney(hPt.expiration),
              color: hPt.expiration >= 0 ? '#00e676' : '#ff3b5c'
            },
            {
              label: `T+${daysForward} Theoretical`,
              value: fmtSignedMoney(hPt.t0),
              color: hPt.t0 >= 0 ? '#00d2ff' : '#ff3b5c'
            },
            {
              label: 'Mid-Life Est.',
              value: fmtSignedMoney(hPt.midpoint),
              color: '#c084fc'
            },
            ...(breakevens.length
              ? [
                  {
                    label: 'Breakeven(s)',
                    value: breakevens.map((b) => `$${b}`).join(' / '),
                    color: '#ffb000'
                  }
                ]
              : [])
          ]}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 5. PORTFOLIO NAV VS SPY BENCHMARK AREA CHART (Portfolio Tab — Curve Proximity)
 * ============================================================================ */
export const NavAreaSvg: React.FC<{
  series: Array<{ date: string; nav: number; benchmark: number }>
}> = ({ series }) => {
  const [wrapRef, w] = useContainerWidth(620, 300)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  if (!series.length) return null
  const h = 210
  const padL = 58
  const padR = 14
  const padT = 14
  const padB = 26

  const allY = series.flatMap((s) => [s.nav, s.benchmark])
  const minY = Math.min(...allY) * 0.985
  const maxY = Math.max(...allY) * 1.015
  const spanY = maxY - minY || 1

  const xAt = (i: number): number => padL + (i / Math.max(series.length - 1, 1)) * (w - padL - padR)
  const yAt = (v: number): number => h - padB - ((v - minY) / spanY) * (h - padT - padB)

  const navPts = series.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.nav).toFixed(1)}`).join(' ')
  const benchPts = series.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.benchmark).toFixed(1)}`).join(' ')
  const areaPts = `${padL},${h - padB} ${navPts} ${w - padR},${h - padB}`

  const step = Math.max(1, Math.floor(series.length / 6))
  const hIdx = hover ? Math.min(Math.max(0, hover.idx), series.length - 1) : null
  const hPt = hIdx !== null ? series[hIdx] : null
  const startNav = series[0].nav || 1
  const startBench = series[0].benchmark || 1
  const navRetPct = hPt ? ((hPt.nav - startNav) / startNav) * 100 : 0
  const benchRetPct = hPt ? ((hPt.benchmark - startBench) / startBench) * 100 : 0
  const alphaDiff = hPt ? hPt.nav - hPt.benchmark : 0
  const alphaPct = navRetPct - benchRetPct

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', borderRadius: 7, cursor: hover ? 'crosshair' : 'default' }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 4)) {
            setHover(null)
            return
          }
          const idx = indexFromSvgX(pt.x, padL, padR, w, series.length)
          const row = series[idx]
          if (!isNearCurveY(pt.y, [yAt(row.nav), yAt(row.benchmark)], 28)) {
            setHover(null)
            return
          }
          setHover({ idx, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="navOrangeGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2ee8a5" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#2ee8a5" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {[minY, (minY + maxY) / 2, maxY].map((yv, idx) => (
          <g key={idx}>
            <line x1={padL} x2={w - padR} y1={yAt(yv)} y2={yAt(yv)} stroke="rgba(255,255,255,0.06)" strokeDasharray="3,3" />
            <text x={padL - 6} y={yAt(yv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
              ${(yv / 1000).toFixed(1)}K
            </text>
          </g>
        ))}
        <polygon points={areaPts} fill="url(#navOrangeGrad)" />
        <polyline fill="none" stroke="#fbbf24" strokeWidth="1.4" strokeDasharray="4,3" opacity="0.85" points={benchPts} />
        <polyline fill="none" stroke="#2ee8a5" strokeWidth="2.2" points={navPts} />

        {hIdx !== null && hPt && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xAt(hIdx)}
              x2={xAt(hIdx)}
              y1={padT}
              y2={h - padB}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.benchmark)} r="3.6" fill="#fbbf24" stroke="#07090d" strokeWidth="1" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.nav)} r="4.5" fill="#2ee8a5" stroke="#fff" strokeWidth="1.2" />
          </g>
        )}

        {series
          .filter((_, i) => i % step === 0)
          .map((pt) => {
            const i = series.indexOf(pt)
            return (
              <text key={pt.date} x={xAt(i)} y={h - 7} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                {pt.date.slice(2, 7)}
              </text>
            )
          })}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={hPt.date}
          subtitle="Portfolio vs SPY"
          maxWidth={240}
          rows={[
            {
              label: 'Portfolio NAV',
              value: `$${Math.round(hPt.nav).toLocaleString()} (${navRetPct >= 0 ? '+' : ''}${navRetPct.toFixed(1)}%)`,
              color: '#ff8c00'
            },
            {
              label: 'SPY Scaled',
              value: `$${Math.round(hPt.benchmark).toLocaleString()} (${benchRetPct >= 0 ? '+' : ''}${benchRetPct.toFixed(1)}%)`,
              color: '#94a3b8'
            },
            {
              label: 'Active Alpha',
              value: `${fmtSignedMoney(alphaDiff)} (${alphaPct >= 0 ? '+' : ''}${alphaPct.toFixed(1)}%)`,
              color: alphaDiff >= 0 ? '#00e676' : '#ff3b5c'
            }
          ]}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 6. INTERACTIVE SECTOR ALLOCATION DONUT (Portfolio Tab — Ring Hit-Testing)
 * ============================================================================ */
export const SectorDonutSvg: React.FC<{
  sectors: Array<{ sector: string; weight_pct: number; value: number }>
  totalNav: number
}> = ({ sectors, totalNav }) => {
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)
  const palette = ['#2ee8a5', '#38bdf8', '#a78bfa', '#fbbf24', '#f87171', '#f472b6', '#60a5fa', '#a3e635']
  const r = 46
  const cx = 62
  const cy = 62
  const circ = 2 * Math.PI * r

  const totalWeight = sectors.reduce((sum, s) => sum + Math.max(0, s.weight_pct), 0) || 100
  let cumAngle = 0
  const slices = sectors.map((s, idx) => {
    const frac = Math.max(0, s.weight_pct) / totalWeight
    const startAngle = cumAngle
    const endAngle = cumAngle + frac * Math.PI * 2
    cumAngle = endAngle
    return { ...s, idx, frac, startAngle, endAngle, color: palette[idx % palette.length] }
  })

  const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>): void => {
    const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, 124, 124)
    const dx = pt.x - cx
    const dy = pt.y - cy
    const dist = Math.hypot(dx, dy)
    if (dist < r - 11 || dist > r + 11) {
      setHover(null)
      return
    }
    let angle = Math.atan2(dy, dx) + Math.PI / 2
    if (angle < 0) angle += Math.PI * 2
    const hit = slices.find((sl) => angle >= sl.startAngle && angle <= sl.endAngle) || slices[slices.length - 1]
    if (hit) setHover({ idx: hit.idx, clientX: e.clientX, clientY: e.clientY })
  }

  let offset = 0
  const activeSlice = hover !== null ? slices[hover.idx] : null

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <svg
        width={124}
        height={124}
        viewBox="0 0 124 124"
        style={{ cursor: activeSlice ? 'pointer' : 'default', flexShrink: 0 }}
        onMouseMove={handleSvgMove}
        onMouseLeave={() => setHover(null)}
      >
        {slices.map((s) => {
          const dash = s.frac * circ
          const isHov = activeSlice?.idx === s.idx
          const seg = (
            <circle
              key={s.sector}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={isHov ? 19 : 15}
              opacity={activeSlice && !isHov ? 0.42 : 1}
              strokeDasharray={`${dash} ${circ - dash}`}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${cx} ${cy})`}
              style={{ transition: 'stroke-width 110ms ease, opacity 110ms ease' }}
            />
          )
          offset += dash
          return seg
        })}
        <text
          x={cx}
          y={cy - 6}
          textAnchor="middle"
          fill={activeSlice ? activeSlice.color : '#94a3b8'}
          fontSize="8"
          fontWeight={activeSlice ? '800' : '600'}
          fontFamily="monospace"
          style={{ pointerEvents: 'none' }}
        >
          {activeSlice ? activeSlice.sector.slice(0, 10).toUpperCase() : 'SECTOR'}
        </text>
        <text x={cx} y={cy + 7} textAnchor="middle" fill="#fff" fontSize="11" fontWeight="800" fontFamily="monospace" style={{ pointerEvents: 'none' }}>
          ${((activeSlice ? activeSlice.value : totalNav) / 1000).toFixed(1)}K
        </text>
        {activeSlice && (
          <text x={cx} y={cy + 18} textAnchor="middle" fill="#94a3b8" fontSize="8.5" fontFamily="monospace" style={{ pointerEvents: 'none' }}>
            {activeSlice.weight_pct.toFixed(1)}%
          </text>
        )}
      </svg>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {slices.slice(0, 7).map((s) => {
          const isHov = activeSlice?.idx === s.idx
          return (
            <div
              key={s.sector}
              className="mono"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 10,
                padding: '1px 4px',
                borderRadius: 2,
                background: isHov ? 'rgba(255, 140, 0, 0.14)' : 'transparent',
                cursor: 'pointer'
              }}
              onMouseMove={(e) => setHover({ idx: s.idx, clientX: e.clientX, clientY: e.clientY })}
              onMouseLeave={() => setHover(null)}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: isHov ? '#fff' : undefined }}>
                <span style={{ width: 7, height: 7, background: s.color, display: 'inline-block' }} />
                {s.sector}
              </span>
              <span>
                ${(s.value / 1000).toFixed(1)}K <span className={isHov ? 'orange' : 'muted'}>{s.weight_pct}%</span>
              </span>
            </div>
          )
        })}
      </div>

      {hover && activeSlice && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={activeSlice.sector}
          subtitle="Sector Exposure"
          maxWidth={210}
          rows={[
            { label: 'Market Value', value: `$${Math.round(activeSlice.value).toLocaleString()}`, color: activeSlice.color },
            { label: 'Portfolio Weight', value: `${activeSlice.weight_pct.toFixed(2)}%`, color: '#fff' },
            { label: 'Total Portfolio', value: `$${Math.round(totalNav).toLocaleString()}`, color: '#94a3b8' }
          ]}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 7. FULL-LIFETIME OPTION THETA DECAY CURVE & BURN BARS (Options Lab -> Theta Lab)
 * ============================================================================ */
export const ThetaDecaySvg: React.FC<{
  schedule: Array<{
    day: number
    date?: string
    dte_remaining: number
    option_price: number
    intrinsic: number
    extrinsic: number
    daily_theta_bs?: number
    daily_decay_per_share?: number
    daily_decay_dollars: number
    cum_decay_dollars?: number
    time_value_remaining_pct?: number
  }>
  halfLifeDay: number | null
  selectedDay: number
  isShort: boolean
  qty?: number
  onSelectDay?: (day: number) => void
}> = ({ schedule, halfLifeDay, selectedDay, isShort, qty = 1, onSelectDay }) => {
  const [wrapRef, w] = useContainerWidth(740, 320)
  const [dragging, setDragging] = useState(false)
  const [hover, setHover] = useState<{ day: number; clientX: number; clientY: number } | null>(null)

  useEffect(() => {
    if (!dragging) return
    const stop = (): void => setDragging(false)
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [dragging])

  if (!schedule.length) return null
  const topH = 195
  const botH = 98
  const padL = 56
  const padR = 18
  const padT = 16
  const padB = 22

  const maxDay = Math.max(schedule[schedule.length - 1].day, 1)
  const maxPx = Math.max(...schedule.map((s) => s.option_price), 0.1) * 1.08
  const maxDailyBurn = Math.max(...schedule.slice(1).map((s) => Math.abs(s.daily_decay_dollars)), 1.0)

  const xAt = (day: number): number => padL + (day / maxDay) * (w - padL - padR)
  const yTop = (px: number): number => topH - padB - (px / maxPx) * (topH - padT - padB)

  const resolveDayFromSvgX = (svgX: number): number => {
    const frac = Math.max(0, Math.min(1, (svgX - padL) / Math.max(w - padL - padR, 1)))
    return Math.round(frac * maxDay)
  }

  const pricePts = schedule.map((s) => `${xAt(s.day).toFixed(1)},${yTop(s.option_price).toFixed(1)}`).join(' ')
  const intrY = yTop(schedule[0].intrinsic)

  const extrinsicArea = [
    ...schedule.map((s) => `${xAt(s.day).toFixed(1)},${yTop(s.option_price).toFixed(1)}`),
    `${xAt(maxDay).toFixed(1)},${intrY.toFixed(1)}`,
    `${xAt(0).toFixed(1)},${intrY.toFixed(1)}`
  ].join(' ')

  const stepTick = Math.max(1, Math.round(maxDay / 6))
  const tickDays: number[] = []
  for (let d = 0; d <= maxDay; d += stepTick) tickDays.push(d)
  if (tickDays[tickDays.length - 1] !== maxDay) tickDays.push(maxDay)

  const clampedDay = Math.min(Math.max(0, selectedDay), schedule.length - 1)
  const selPoint = schedule[clampedDay]
  const hoverDayIdx = hover !== null ? Math.min(Math.max(0, hover.day), schedule.length - 1) : null
  const hovPoint = hoverDayIdx !== null ? schedule[hoverDayIdx] : null

  const dailyRows = schedule.slice(1)
  const barStride = Math.max(1, Math.ceil(dailyRows.length / 180))
  const plottedBars = dailyRows.filter((_, i) => i % barStride === 0 || i === dailyRows.length - 1)
  const barW = Math.max(1.8, ((w - padL - padR) / Math.max(plottedBars.length, 1)) * 0.78)
  const nearestBarDay = plottedBars.length
    ? plottedBars.reduce((best, b) => (Math.abs(b.day - clampedDay) < Math.abs(best.day - clampedDay) ? b : best)).day
    : -1
  const nearestHoverBarDay =
    plottedBars.length && hoverDayIdx !== null && hoverDayIdx > 0
      ? plottedBars.reduce((best, b) => (Math.abs(b.day - hoverDayIdx) < Math.abs(best.day - hoverDayIdx) ? b : best)).day
      : -1

  return (
    <div ref={wrapRef} style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', position: 'relative' }}>
      {/* Top Panel: Interactive Option Value & Time-Value Decay Curve */}
      <svg
        width="100%"
        height={topH}
        viewBox={`0 0 ${w} ${topH}`}
        style={{
          display: 'block',
          background: '#07090d',
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
          cursor: dragging ? 'ew-resize' : hover ? 'crosshair' : 'default',
          userSelect: 'none'
        }}
        onMouseDown={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, topH)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, topH, 6)) return
          setDragging(true)
          const day = resolveDayFromSvgX(pt.x)
          setHover({ day, clientX: e.clientX, clientY: e.clientY })
          onSelectDay?.(day)
        }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, topH)
          if (dragging) {
            const day = resolveDayFromSvgX(pt.x)
            setHover({ day, clientX: e.clientX, clientY: e.clientY })
            onSelectDay?.(day)
            return
          }
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, topH, 4)) {
            setHover(null)
            return
          }
          const day = resolveDayFromSvgX(pt.x)
          const row = schedule[Math.min(Math.max(0, day), schedule.length - 1)]
          const curveY = yTop(row.option_price)
          const inExtrinsicBand = pt.y >= Math.min(curveY, intrY) - 16 && pt.y <= Math.max(curveY, intrY) + 16
          const nearCurve = Math.abs(pt.y - curveY) <= 26
          if (!inExtrinsicBand && !nearCurve) {
            setHover(null)
            return
          }
          setHover({ day, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseUp={() => setDragging(false)}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const val = maxPx * f
          return (
            <g key={f}>
              <line x1={padL} x2={w - padR} y1={yTop(val)} y2={yTop(val)} stroke="#181b24" strokeDasharray="3,3" />
              <text x={padL - 6} y={yTop(val) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
                ${val.toFixed(2)}
              </text>
            </g>
          )
        })}

        <polygon points={extrinsicArea} fill={isShort ? 'rgba(0, 230, 118, 0.14)' : 'rgba(255, 140, 0, 0.16)'} />
        <line x1={padL} x2={w - padR} y1={intrY} y2={intrY} stroke="#64748b" strokeWidth="1.2" strokeDasharray="4,3" />
        <polyline fill="none" stroke={isShort ? '#00e676' : '#ff8c00'} strokeWidth="2.3" points={pricePts} />

        {halfLifeDay !== null && (
          <g>
            <line
              x1={xAt(halfLifeDay)}
              x2={xAt(halfLifeDay)}
              y1={padT}
              y2={topH - padB}
              stroke="#ffb000"
              strokeWidth="1.3"
              strokeDasharray="4,3"
            />
            <text
              x={xAt(halfLifeDay) > w - 190 ? xAt(halfLifeDay) - 4 : xAt(halfLifeDay) + 4}
              y={padT + 10}
              textAnchor={xAt(halfLifeDay) > w - 190 ? 'end' : 'start'}
              fill="#ffb000"
              fontSize="9"
              fontFamily="monospace"
            >
              50% HALF-LIFE (D{halfLifeDay} / {maxDay - halfLifeDay} DTE)
            </text>
          </g>
        )}

        {hovPoint && hovPoint.day !== selPoint?.day && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={xAt(hovPoint.day)}
              x2={xAt(hovPoint.day)}
              y1={padT}
              y2={topH - padB}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,2"
            />
            <circle
              cx={xAt(hovPoint.day)}
              cy={yTop(hovPoint.option_price)}
              r="3.8"
              fill="#ffb000"
              stroke="#050507"
              strokeWidth="1"
            />
          </g>
        )}

        {selPoint && (
          <g style={{ pointerEvents: 'none' }}>
            <line x1={xAt(selPoint.day)} x2={xAt(selPoint.day)} y1={padT} y2={topH - padB} stroke="#00d2ff" strokeWidth="1.5" />
            <circle cx={xAt(selPoint.day)} cy={yTop(selPoint.option_price)} r="4.5" fill="#00d2ff" stroke="#fff" strokeWidth="1.1" />
          </g>
        )}

        {tickDays.map((d) => (
          <text key={d} x={xAt(d)} y={topH - 6} textAnchor="middle" fill="#94a3b8" fontSize="9" fontFamily="monospace">
            D{d} ({maxDay - d}d)
          </text>
        ))}
      </svg>

      {/* Bottom Panel: Daily Theta Acceleration ($/Day) — Bar Proximity Gated */}
      <svg
        width="100%"
        height={botH}
        viewBox={`0 0 ${w} ${botH}`}
        style={{
          display: 'block',
          background: '#07090d',
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
          cursor: dragging ? 'ew-resize' : hover ? 'crosshair' : 'default',
          userSelect: 'none'
        }}
        onMouseDown={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, botH)
          if (!isInsidePlotArea(pt, padL, padR, 14, 10, w, botH, 6)) return
          setDragging(true)
          const day = resolveDayFromSvgX(pt.x)
          setHover({ day, clientX: e.clientX, clientY: e.clientY })
          onSelectDay?.(day)
        }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, botH)
          if (dragging) {
            const day = resolveDayFromSvgX(pt.x)
            setHover({ day, clientX: e.clientX, clientY: e.clientY })
            onSelectDay?.(day)
            return
          }
          if (!isInsidePlotArea(pt, padL, padR, 16, 10, w, botH, 4) || !plottedBars.length) {
            setHover(null)
            return
          }
          const day = resolveDayFromSvgX(pt.x)
          const nearest = plottedBars.reduce((best, b) =>
            Math.abs(b.day - day) < Math.abs(best.day - day) ? b : best
          )
          const barH = Math.max(1.5, (Math.abs(nearest.daily_decay_dollars) / maxDailyBurn) * (botH - 28))
          const barTop = botH - 12 - barH
          const dxBar = Math.abs(pt.x - xAt(nearest.day))
          if (dxBar > Math.max(barW, 12) || pt.y < barTop - 12 || pt.y > botH - 6) {
            setHover(null)
            return
          }
          setHover({ day: nearest.day, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseUp={() => setDragging(false)}
        onMouseLeave={() => setHover(null)}
      >
        <text x={padL + 4} y={12} fill="#94a3b8" fontSize="9" fontFamily="monospace">
          DAILY THETA BURN ACCELERATION ({isShort ? '+$/DAY GAINED' : '−$/DAY LOST'}) · HOVER CURVE/BARS · CLICK/DRAG TO LOCK DAY
        </text>
        <text x={padL - 6} y={24} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
          {isShort ? '+' : '-'}${maxDailyBurn.toFixed(0)}/d
        </text>
        <text x={padL - 6} y={botH - 12} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
          $0
        </text>
        {plottedBars.map((b) => {
          const hPct = Math.abs(b.daily_decay_dollars) / maxDailyBurn
          const barH = Math.max(1.5, hPct * (botH - 28))
          const isSel = b.day === nearestBarDay && clampedDay > 0
          const isHovBar = b.day === nearestHoverBarDay
          return (
            <rect
              key={b.day}
              x={xAt(b.day) - barW / 2}
              y={botH - 12 - barH}
              width={barW}
              height={barH}
              fill={isSel ? '#00d2ff' : isHovBar ? '#ffb000' : isShort ? '#00e676' : '#ff3b5c'}
              opacity={isSel || isHovBar ? 1 : 0.78}
            />
          )
        })}
        {hovPoint && (
          <line
            x1={xAt(hovPoint.day)}
            x2={xAt(hovPoint.day)}
            y1={16}
            y2={botH - 10}
            stroke="#94a3b8"
            strokeWidth="1"
            strokeDasharray="2,2"
            style={{ pointerEvents: 'none' }}
          />
        )}
      </svg>

      {hover && hovPoint && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`Day ${hovPoint.day} (${hovPoint.dte_remaining} DTE Left)`}
          subtitle={hovPoint.date || undefined}
          maxWidth={245}
          rows={[
            { label: 'Option Model Px ($/sh)', value: `$${hovPoint.option_price.toFixed(2)}/sh`, color: '#00d2ff' },
            {
              label: 'Extrinsic / Intr ($/sh)',
              value: `$${hovPoint.extrinsic.toFixed(2)} / $${hovPoint.intrinsic.toFixed(2)}`,
              color: '#ffb000'
            },
            ...(hovPoint.time_value_remaining_pct !== undefined
              ? [{ label: 'Time Value Left', value: `${hovPoint.time_value_remaining_pct.toFixed(1)}%`, color: '#eaecef' }]
              : []),
            ...(() => {
              const sign = isShort ? -1 : 1
              const dailyDollars =
                hovPoint.day === 0 && hovPoint.daily_theta_bs !== undefined
                  ? sign * 100 * qty * hovPoint.daily_theta_bs
                  : hovPoint.daily_decay_dollars
              const dailySh =
                hovPoint.day === 0 && hovPoint.daily_theta_bs !== undefined
                  ? sign * hovPoint.daily_theta_bs
                  : hovPoint.daily_decay_per_share !== undefined
                    ? sign * hovPoint.daily_decay_per_share
                    : dailyDollars / Math.max(100 * qty, 1)
              return [
                {
                  label: `Daily Θ (×${100 * qty} / sh)`,
                  value: `${dailyDollars >= 0 ? '+' : '-'}$${Math.abs(dailyDollars).toFixed(2)}/d (${dailySh >= 0 ? '+' : '-'}$${Math.abs(dailySh).toFixed(3)}/sh)`,
                  color: dailyDollars >= 0 ? '#00e676' : '#ff3b5c'
                }
              ]
            })(),
            ...(hovPoint.cum_decay_dollars !== undefined
              ? [
                  {
                    label: `Cumulative Decay (×${100 * qty})`,
                    value: fmtSignedMoney(hovPoint.cum_decay_dollars),
                    color: hovPoint.cum_decay_dollars >= 0 ? '#00e676' : '#ff3b5c'
                  }
                ]
              : [])
          ]}
          footer="Click or drag chart to lock selected day"
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 8. FOMC MARKET-IMPLIED RATE PATH (Macro & Fed Tab — Direct Dot Hit-Targets)
 * ============================================================================ */
export const FomcRatePathSvg: React.FC<{
  meetings: Array<{
    meeting_date: string
    days_away: number
    description: string
    implied_rate: number
    cumulative_bps: number
    prob_cut_pct: number
    prob_hold_pct: number
    prob_hike_pct: number
  }>
  currentEffr?: number | null
}> = ({ meetings, currentEffr }) => {
  const [wrapRef, w] = useContainerWidth(680, 320)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  if (!meetings.length) return null
  const h = 158
  const padL = 46
  const padR = 24
  const padT = 16
  const padB = 26

  const vals = meetings.map((m) => m.implied_rate)
  if (currentEffr !== null && currentEffr !== undefined && Number.isFinite(currentEffr)) vals.push(currentEffr)
  const minY = Math.floor((Math.min(...vals) - 0.15) * 4) / 4
  const maxY = Math.ceil((Math.max(...vals) + 0.15) * 4) / 4
  const spanY = maxY - minY || 0.5

  const xAt = (idx: number): number =>
    meetings.length <= 1 ? (padL + w - padR) / 2 : padL + (idx / (meetings.length - 1)) * (w - padL - padR)
  const yAt = (val: number): number => h - padB - ((val - minY) / spanY) * (h - padT - padB)

  const linePts = meetings.map((m, idx) => `${xAt(idx).toFixed(1)},${yAt(m.implied_rate).toFixed(1)}`).join(' ')
  const areaPts =
    meetings.length >= 2
      ? `${xAt(0).toFixed(1)},${(h - padB).toFixed(1)} ${linePts} ${xAt(meetings.length - 1).toFixed(1)},${(h - padB).toFixed(1)}`
      : ''
  const hIdx = hover ? Math.min(Math.max(0, hover.idx), meetings.length - 1) : null
  const hMt = hIdx !== null ? meetings[hIdx] : null

  const ticks = [0, 0.5, 1].map((f) => minY + f * spanY)

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', marginBottom: 8 }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', border: '1px solid var(--border-subtle)', borderRadius: 8 }}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="fomcPathGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2ee8a5" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#2ee8a5" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {ticks.map((tv) => (
          <g key={tv}>
            <line x1={padL} x2={w - padR} y1={yAt(tv)} y2={yAt(tv)} stroke="rgba(255,255,255,0.06)" strokeDasharray="3,3" />
            <text x={padL - 6} y={yAt(tv) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
              {tv.toFixed(2)}%
            </text>
          </g>
        ))}

        {areaPts && <polygon points={areaPts} fill="url(#fomcPathGrad)" />}

        {currentEffr !== null && currentEffr !== undefined && Number.isFinite(currentEffr) && (
          <g>
            <line
              x1={padL}
              x2={w - padR}
              y1={yAt(currentEffr)}
              y2={yAt(currentEffr)}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="4,3"
              opacity="0.55"
            />
            <text x={w - padR - 2} y={yAt(currentEffr) - 4} textAnchor="end" fill="#94a3b8" fontSize="8.5" fontFamily="monospace">
              EFFR {currentEffr.toFixed(2)}%
            </text>
          </g>
        )}

        <polyline fill="none" stroke="#2ee8a5" strokeWidth="2.3" points={linePts} />

        {hIdx !== null && (
          <line
            x1={xAt(hIdx)}
            x2={xAt(hIdx)}
            y1={padT}
            y2={h - padB}
            stroke="#94a3b8"
            strokeWidth="1"
            strokeDasharray="2,2"
            style={{ pointerEvents: 'none' }}
          />
        )}

        {/* Direct Native SVG Hit-Targets + Floating Implied Rate Labels Centered on Every FOMC Meeting Dot (Page 9) */}
        {meetings.map((m, idx) => {
          const isHov = idx === hIdx
          const cx = xAt(idx)
          const cy = yAt(m.implied_rate)
          return (
            <g key={m.meeting_date}>
              <circle
                cx={cx}
                cy={cy}
                r={isHov ? 5.8 : 4.2}
                fill="#2ee8a5"
                stroke={isHov ? '#ffffff' : '#07090d'}
                strokeWidth={isHov ? 1.8 : 1.2}
                style={{ pointerEvents: 'none' }}
              />
              <text
                x={cx}
                y={Math.max(padT + 9, cy - 9)}
                textAnchor="middle"
                fill={isHov ? '#ffffff' : '#e2e8f0'}
                fontWeight="700"
                fontSize="9.5"
                fontFamily="monospace"
                style={{ pointerEvents: 'none' }}
              >
                {m.implied_rate.toFixed(2)}%
              </text>
              <circle
                cx={cx}
                cy={cy}
                r={15}
                fill="transparent"
                style={{ cursor: 'pointer' }}
                onMouseEnter={(e) => setHover({ idx, clientX: e.clientX, clientY: e.clientY })}
                onMouseMove={(e) => setHover({ idx, clientX: e.clientX, clientY: e.clientY })}
                onMouseLeave={() => setHover(null)}
              />
              <text
                x={cx}
                y={h - 8}
                textAnchor="middle"
                fill={isHov ? '#2ee8a5' : '#94a3b8'}
                fontWeight={isHov ? '700' : '400'}
                fontSize="9"
                fontFamily="monospace"
                style={{ pointerEvents: 'none' }}
              >
                {m.meeting_date.slice(5)}
              </text>
            </g>
          )
        })}
      </svg>

      {hover && hMt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`FOMC ${hMt.meeting_date}`}
          subtitle={`${hMt.days_away}d away`}
          maxWidth={245}
          rows={[
            { label: 'Implied Rate', value: `${hMt.implied_rate.toFixed(2)}%`, color: '#00d2ff' },
            {
              label: 'Cumulative Δ',
              value: `${hMt.cumulative_bps > 0 ? '+' : ''}${hMt.cumulative_bps.toFixed(1)} bp`,
              color: hMt.cumulative_bps <= 0 ? '#00e676' : '#ff3b5c'
            },
            { label: 'Cut / Hold / Hike', value: `${hMt.prob_cut_pct}% / ${hMt.prob_hold_pct}% / ${hMt.prob_hike_pct}%`, color: '#ffb000' }
          ]}
          footer={hMt.description}
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 9. CBOE VIX TERM STRUCTURE CURVE (Options Lab -> IV Surface — Direct Dot Hit-Targets)
 * ============================================================================ */
export const VixTermCurveSvg: React.FC<{
  termCurve: Array<{ tenor: string; symbol: string; value: number | null }>
}> = ({ termCurve }) => {
  const [wrapRef, w] = useContainerWidth(440, 260)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  const valid = termCurve.filter((t): t is { tenor: string; symbol: string; value: number } => t.value !== null && Number.isFinite(t.value))
  if (valid.length < 2) return null

  const h = 132
  const padL = 38
  const padR = 18
  const padT = 14
  const padB = 24

  const vals = valid.map((v) => v.value)
  const minY = Math.max(0, Math.floor(Math.min(...vals) - 1.5))
  const maxY = Math.ceil(Math.max(...vals) + 1.5)
  const spanY = maxY - minY || 1

  const xAt = (idx: number): number => padL + (idx / Math.max(valid.length - 1, 1)) * (w - padL - padR)
  const yAt = (val: number): number => h - padB - ((val - minY) / spanY) * (h - padT - padB)
  const pts = valid.map((v, idx) => `${xAt(idx).toFixed(1)},${yAt(v.value).toFixed(1)}`).join(' ')

  const spotVix = valid.find((v) => v.symbol.includes('VIX') && !v.symbol.includes('9D') && !v.symbol.includes('3M') && !v.symbol.includes('6M'))?.value ?? valid[0].value
  const hIdx = hover ? Math.min(Math.max(0, hover.idx), valid.length - 1) : null
  const hPt = hIdx !== null ? valid[hIdx] : null

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', marginBottom: 8 }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', border: '1px solid var(--border-subtle)', borderRadius: 8 }}
        onMouseLeave={() => setHover(null)}
      >
        {[minY, (minY + maxY) / 2, maxY].map((yv, idx) => (
          <g key={idx}>
            <line x1={padL} x2={w - padR} y1={yAt(yv)} y2={yAt(yv)} stroke="#181b24" strokeDasharray="3,3" />
            <text x={padL - 5} y={yAt(yv) + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
              {yv.toFixed(0)}
            </text>
          </g>
        ))}

        <polyline fill="none" stroke="#ff8c00" strokeWidth="2.1" points={pts} />

        {hIdx !== null && (
          <line
            x1={xAt(hIdx)}
            x2={xAt(hIdx)}
            y1={padT}
            y2={h - padB}
            stroke="#94a3b8"
            strokeWidth="1"
            strokeDasharray="2,2"
            style={{ pointerEvents: 'none' }}
          />
        )}

        {/* Direct Native SVG Hit-Targets Centered on Every VIX Tenor Dot */}
        {valid.map((v, idx) => {
          const isHov = idx === hIdx
          const cx = xAt(idx)
          const cy = yAt(v.value)
          return (
            <g key={v.symbol}>
              <circle
                cx={cx}
                cy={cy}
                r={isHov ? 5.4 : 3.8}
                fill="#ff8c00"
                stroke={isHov ? '#fff' : '#050507'}
                strokeWidth={isHov ? 1.4 : 1}
                style={{ pointerEvents: 'none' }}
              />
              <circle
                cx={cx}
                cy={cy}
                r={15}
                fill="transparent"
                style={{ cursor: 'pointer' }}
                onMouseEnter={(e) => setHover({ idx, clientX: e.clientX, clientY: e.clientY })}
                onMouseMove={(e) => setHover({ idx, clientX: e.clientX, clientY: e.clientY })}
                onMouseLeave={() => setHover(null)}
              />
              <text
                x={cx}
                y={h - 7}
                textAnchor="middle"
                fill={isHov ? '#00d2ff' : '#94a3b8'}
                fontWeight={isHov ? '800' : '400'}
                fontSize="9"
                fontFamily="monospace"
                style={{ pointerEvents: 'none' }}
              >
                {v.tenor}
              </text>
            </g>
          )
        })}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={`${hPt.tenor} (${hPt.symbol})`}
          subtitle="CBOE Vol Curve"
          maxWidth={210}
          rows={[
            { label: 'Implied Vol', value: `${hPt.value.toFixed(2)}`, color: '#ff8c00' },
            {
              label: 'vs Spot VIX',
              value: `${hPt.value - spotVix >= 0 ? '+' : ''}${(hPt.value - spotVix).toFixed(2)} pts`,
              color: hPt.value >= spotVix ? '#00e676' : '#ff3b5c'
            }
          ]}
        />
      )}
    </div>
  )
}

/** Interactive Multi-Issuer Corporate Bond Yield & Credit Spread Curve Comparator (1Y → 30Y+). */
export const CorporateBondCurveSvg: React.FC<{
  mode: 'YTM' | 'OAS'
  issuers: Array<{
    symbol: string
    name: string
    color: string
    isPrimary: boolean
    bonds: CorporateBondIssue[]
  }>
  benchmarks: CorporateBondBenchmarkCurve[]
  selectedBondId?: string | null
  onSelectBond?: (bond: CorporateBondIssue) => void
}> = ({ mode, issuers, benchmarks, selectedBondId, onSelectBond }) => {
  const [wrapRef, w] = useContainerWidth(640, 320)
  const [hover, setHover] = useState<{ bond: CorporateBondIssue; color: string; clientX: number; clientY: number } | null>(
    null
  )
  const h = 250
  const padL = 48
  const padR = 72
  const padT = 16
  const padB = 26
  const innerW = w - padL - padR
  const innerH = h - padT - padB

  const allBonds = issuers.flatMap((iss) => iss.bonds.map((b) => ({ bond: b, color: iss.color, isPrimary: iss.isPrimary })))
  const allX = [
    ...allBonds.map((x) => x.bond.years_to_maturity),
    ...benchmarks.flatMap((bm) => bm.points.map((p) => p.years)),
    30
  ]
  const maxX = Math.max(30, Math.min(40, Math.ceil(Math.max(...allX) / 5) * 5))
  const minX = 0

  const yOfBond = (b: CorporateBondIssue): number => (mode === 'YTM' ? b.ytm_pct : b.spread_ust_bps)
  const yOfBench = (p: { ytm_pct: number; oas_bps: number }): number => (mode === 'YTM' ? p.ytm_pct : p.oas_bps)

  const allY = [
    ...allBonds.map((x) => yOfBond(x.bond)),
    ...benchmarks.flatMap((bm) => bm.points.map((p) => yOfBench(p)))
  ].filter((v) => Number.isFinite(v))

  if (allY.length === 0) {
    return (
      <div className="mono muted" style={{ height: h, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        No corporate bond curve points available.
      </div>
    )
  }

  let minY = Math.min(...allY)
  let maxY = Math.max(...allY)
  if (mode === 'OAS') minY = Math.min(0, minY)
  const spanY = Math.max(maxY - minY, mode === 'YTM' ? 0.8 : 40)
  minY = mode === 'OAS' ? Math.max(0, minY - spanY * 0.04) : minY - spanY * 0.08
  maxY = maxY + spanY * 0.1

  const xAt = (yr: number): number => padL + (Math.min(maxX, Math.max(minX, yr)) / maxX) * innerW
  const yAt = (v: number): number => padT + innerH - ((v - minY) / Math.max(maxY - minY, 1e-4)) * innerH

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => minY + f * (maxY - minY))
  const xTicks = maxX >= 35 ? [1, 5, 10, 15, 20, 30, 35] : [1, 2, 5, 10, 15, 20, 30]

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ background: '#07090d', borderRadius: 8, display: 'block', cursor: hover ? 'pointer' : 'crosshair' }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 8)) {
            setHover(null)
            return
          }
          let best: { bond: CorporateBondIssue; color: string; dist: number } | null = null
          for (const item of allBonds) {
            const cx = xAt(item.bond.years_to_maturity)
            const cy = yAt(yOfBond(item.bond))
            const dist = Math.hypot(pt.x - cx, pt.y - cy)
            if (dist <= 20 && (!best || dist < best.dist)) {
              best = { bond: item.bond, color: item.color, dist }
            }
          }
          if (!best) {
            setHover(null)
            return
          }
          setHover({ bond: best.bond, color: best.color, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseLeave={() => setHover(null)}
        onClick={() => {
          if (hover && onSelectBond) onSelectBond(hover.bond)
        }}
      >
        <defs>
          <filter id="bondCurveGlow" x="-15%" y="-25%" width="130%" height="150%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {/* Horizontal Y gridlines */}
        {yTicks.map((yt, idx) => {
          const y = yAt(yt)
          return (
            <g key={idx}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3,3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
                {mode === 'YTM' ? `${yt.toFixed(2)}%` : `${yt.toFixed(0)}bp`}
              </text>
            </g>
          )
        })}

        {/* Vertical X maturity gridlines */}
        {xTicks.map((xt) => {
          const x = xAt(xt)
          return (
            <g key={xt}>
              <line x1={x} x2={x} y1={padT} y2={h - padB} stroke="rgba(255,255,255,0.04)" />
              <text x={x} y={h - 8} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                {xt}Y
              </text>
            </g>
          )
        })}

        {/* Benchmark Curves (UST, AAA, IG Master, BBB, HY Master) */}
        {benchmarks.map((bm) => {
          const pts = bm.points
            .filter((p) => p.years <= maxX)
            .map((p) => `${xAt(p.years).toFixed(1)},${yAt(yOfBench(p)).toFixed(1)}`)
            .join(' ')
          const lastP = bm.points[bm.points.length - 1]
          return (
            <g key={bm.id}>
              <polyline
                fill="none"
                stroke={bm.color}
                strokeWidth={bm.id === 'IG_MASTER' || bm.id === 'UST' ? '1.8' : '1.25'}
                strokeDasharray={bm.dashed ? '4,3' : undefined}
                strokeOpacity={0.85}
                points={pts}
              />
              {lastP && (
                <text
                  x={xAt(Math.min(lastP.years, maxX)) + 5}
                  y={yAt(yOfBench(lastP)) + 3}
                  fill={bm.color}
                  fontSize="8.5"
                  fontFamily="monospace"
                  fontWeight="700"
                >
                  {bm.id === 'UST'
                    ? 'UST'
                    : bm.id === 'IG_MASTER'
                      ? 'IG'
                      : bm.id === 'IG_AAA'
                        ? 'AAA'
                        : bm.id === 'IG_BBB'
                          ? 'BBB'
                          : 'HY'}
                </text>
              )}
            </g>
          )
        })}

        {/* Corporate Issuer Curves & Interactive Bond Nodes */}
        {issuers.map((iss) => {
          const sortedB = [...iss.bonds].sort((a, b) => a.years_to_maturity - b.years_to_maturity)
          const polyPts = sortedB.map((b) => `${xAt(b.years_to_maturity).toFixed(1)},${yAt(yOfBond(b)).toFixed(1)}`).join(' ')
          const lastB = sortedB[sortedB.length - 1]
          return (
            <g key={iss.symbol}>
              {sortedB.length >= 2 && (
                <polyline
                  fill="none"
                  stroke={iss.color}
                  strokeWidth={iss.isPrimary ? '2.6' : '1.8'}
                  filter={iss.isPrimary ? 'url(#bondCurveGlow)' : undefined}
                  points={polyPts}
                />
              )}
              {sortedB.map((b) => {
                const cx = xAt(b.years_to_maturity)
                const cy = yAt(yOfBond(b))
                const isHov = hover?.bond.id === b.id
                const isSel = selectedBondId === b.id
                return (
                  <circle
                    key={b.id}
                    cx={cx}
                    cy={cy}
                    r={isHov || isSel ? 6.2 : iss.isPrimary ? 4.4 : 3.6}
                    fill={iss.color}
                    stroke={isHov || isSel ? '#ffffff' : '#050609'}
                    strokeWidth={isHov || isSel ? 1.8 : 1.1}
                  />
                )
              })}
              {lastB && (
                <text
                  x={xAt(lastB.years_to_maturity) + 6}
                  y={yAt(yOfBond(lastB)) - 4}
                  fill={iss.color}
                  fontSize={iss.isPrimary ? '9.5' : '8.5'}
                  fontFamily="monospace"
                  fontWeight="800"
                >
                  {iss.symbol}
                </text>
              )}
            </g>
          )
        })}
      </svg>

      {hover && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={hover.bond.label}
          subtitle={`${hover.bond.issuer_name} · ${hover.bond.sp_rating} / ${hover.bond.moodys_rating} · ${hover.bond.years_to_maturity.toFixed(1)}Y`}
          maxWidth={280}
          rows={[
            { label: 'Yield to Maturity (YTM)', value: `${hover.bond.ytm_pct.toFixed(2)}%`, color: hover.color },
            { label: 'Clean Price (% Par)', value: `$${hover.bond.price.toFixed(2)} (CY ${hover.bond.current_yield_pct.toFixed(2)}%)`, color: '#e2e8f0' },
            { label: 'Spread vs US Treasury', value: `+${hover.bond.spread_ust_bps.toFixed(0)} bps (UST ${hover.bond.ust_yield_pct.toFixed(2)}%)`, color: '#00d2ff' },
            {
              label: 'vs ICE BofA IG Master',
              value: `${hover.bond.vs_ig_bps >= 0 ? '+' : ''}${hover.bond.vs_ig_bps.toFixed(0)} bps (${hover.bond.vs_ig_bps <= 0 ? 'Tighter / Rich' : 'Wider / Cheap'})`,
              color: hover.bond.vs_ig_bps <= 0 ? '#00e676' : '#ffb000'
            },
            { label: 'Mod Dur / DV01 ($10k)', value: `${hover.bond.mod_duration.toFixed(2)}y / $${hover.bond.dv01_per_10k.toFixed(2)}`, color: '#94a3b8' },
            { label: 'Issue Size / Seniority', value: `$${hover.bond.principal_m.toLocaleString()}M · ${hover.bond.seniority}`, color: '#cbd5e1' }
          ]}
          footer="Click node to inspect Rate-Shock Stress Matrix"
        />
      )}
    </div>
  )
}

/* ============================================================================
 * 11. BUSINESS CYCLE vs CREDIT CYCLE TRAJECTORY (10Y Dual Composite + Recession/Boom Shading)
 * ============================================================================ */
export const BusinessCreditCycleSvg: React.FC<{
  history: Array<{
    date: string
    business_score: number
    credit_score: number
    dual_recession: boolean
    dual_boom: boolean
  }>
}> = ({ history }) => {
  const [wrapRef, w] = useContainerWidth(720, 320)
  const [hover, setHover] = useState<{ idx: number; clientX: number; clientY: number } | null>(null)

  if (!history || history.length < 2) {
    return (
      <div className="mono muted" style={{ height: 210, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        Syncing 10-year Business &amp; Credit Cycle history...
      </div>
    )
  }

  const h = 216
  const padL = 44
  const padR = 20
  const padT = 16
  const padB = 26
  const innerW = w - padL - padR
  const innerH = h - padT - padB

  const xAt = (i: number): number => padL + (i / Math.max(history.length - 1, 1)) * innerW
  const yAt = (score: number): number => {
    const clamped = Math.max(-100, Math.min(100, score))
    return padT + ((100 - clamped) / 200) * innerH
  }
  const yZero = yAt(0)

  const bizPts = history.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.business_score).toFixed(1)}`).join(' ')
  const credPts = history.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.credit_score).toFixed(1)}`).join(' ')
  const bizArea = `${xAt(0).toFixed(1)},${yZero.toFixed(1)} ${bizPts} ${xAt(history.length - 1).toFixed(1)},${yZero.toFixed(1)}`

  // Contiguous Dual-Contraction (Recession) & Dual-Expansion (Boom) background spans
  const bands: Array<{ x1: number; x2: number; kind: 'RECESSION' | 'BOOM' }> = []
  let curKind: 'RECESSION' | 'BOOM' | null = null
  let bandStart = 0
  for (let i = 0; i < history.length; i++) {
    const k = history[i].dual_recession ? 'RECESSION' : history[i].dual_boom ? 'BOOM' : null
    if (k !== curKind) {
      if (curKind) {
        bands.push({ x1: xAt(bandStart), x2: xAt(i - 1), kind: curKind })
      }
      curKind = k
      bandStart = i
    }
  }
  if (curKind) {
    bands.push({ x1: xAt(bandStart), x2: xAt(history.length - 1), kind: curKind })
  }

  const yTicks = [100, 50, 0, -50, -100]
  const xStep = Math.max(1, Math.floor(history.length / 6))
  const hIdx = hover ? Math.max(0, Math.min(history.length - 1, hover.idx)) : null
  const hPt = hIdx !== null ? history[hIdx] : null
  const hQuad = hPt
    ? hPt.business_score >= 0 && hPt.credit_score >= 0
      ? 'Boom / Expansion'
      : hPt.business_score >= 0 && hPt.credit_score < 0
        ? 'Late-Cycle Warning (Credit Tightening)'
        : hPt.business_score < 0 && hPt.credit_score < 0
          ? 'Recession (Dual Contraction)'
          : 'Early Recovery (Credit Easing)'
    : ''

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%' }}>
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{ display: 'block', background: '#07090d', borderRadius: 8, cursor: hover ? 'crosshair' : 'default' }}
        onMouseMove={(e) => {
          const pt = getSvgPointerPoint(e.currentTarget, e.clientX, e.clientY, w, h)
          if (!isInsidePlotArea(pt, padL, padR, padT, padB, w, h, 6)) {
            setHover(null)
            return
          }
          const idx = indexFromSvgX(pt.x, padL, padR, w, history.length)
          setHover({ idx, clientX: e.clientX, clientY: e.clientY })
        }}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="bizCycleGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2ee8a5" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#2ee8a5" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Shaded Dual-Recession & Dual-Boom Regimes */}
        {bands.map((b, idx) => (
          <rect
            key={idx}
            x={b.x1}
            y={padT}
            width={Math.max(3, b.x2 - b.x1)}
            height={innerH}
            fill={b.kind === 'RECESSION' ? 'rgba(248, 113, 113, 0.14)' : 'rgba(46, 232, 165, 0.055)'}
          />
        ))}

        {/* Horizontal Gridlines & Zero Equilibrium Line */}
        {yTicks.map((tv) => {
          const y = yAt(tv)
          const isZero = tv === 0
          return (
            <g key={tv}>
              <line
                x1={padL}
                x2={w - padR}
                y1={y}
                y2={y}
                stroke={isZero ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.06)'}
                strokeWidth={isZero ? 1.2 : 1}
                strokeDasharray={isZero ? '4,3' : '2,3'}
              />
              <text x={padL - 6} y={y + 3} textAnchor="end" fill={isZero ? '#cbd5e1' : '#64748b'} fontSize="9" fontFamily="monospace">
                {tv > 0 ? `+${tv}` : tv}
              </text>
            </g>
          )
        })}

        {/* Business Cycle Area + Line (Mint) & Credit Cycle Line (Violet) */}
        <polygon points={bizArea} fill="url(#bizCycleGrad)" />
        <polyline fill="none" stroke="#a78bfa" strokeWidth="2.1" points={credPts} />
        <polyline fill="none" stroke="#2ee8a5" strokeWidth="2.3" points={bizPts} />

        {/* Live Right-Edge Dots */}
        <circle cx={xAt(history.length - 1)} cy={yAt(history[history.length - 1].credit_score)} r="4" fill="#a78bfa" stroke="#07090d" strokeWidth="1.2" />
        <circle cx={xAt(history.length - 1)} cy={yAt(history[history.length - 1].business_score)} r="4.3" fill="#2ee8a5" stroke="#ffffff" strokeWidth="1.2" />

        {/* Hover Crosshair */}
        {hIdx !== null && hPt && (
          <g style={{ pointerEvents: 'none' }}>
            <line x1={xAt(hIdx)} x2={xAt(hIdx)} y1={padT} y2={h - padB} stroke="#94a3b8" strokeWidth="1" strokeDasharray="2,2" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.credit_score)} r="4.4" fill="#a78bfa" stroke="#ffffff" strokeWidth="1.3" />
            <circle cx={xAt(hIdx)} cy={yAt(hPt.business_score)} r="4.8" fill="#2ee8a5" stroke="#ffffff" strokeWidth="1.3" />
          </g>
        )}

        {/* X-Axis Dates */}
        {history.map((pt, i) => {
          if (i % xStep !== 0 && i !== history.length - 1) return null
          return (
            <text key={pt.date} x={xAt(i)} y={h - 7} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
              {pt.date}
            </text>
          )
        })}
      </svg>

      {hover && hPt && (
        <FloatingDataTooltip
          visible
          clientX={hover.clientX}
          clientY={hover.clientY}
          title={hPt.date}
          subtitle={hQuad}
          maxWidth={260}
          rows={[
            {
              label: 'Business Cycle Score',
              value: `${hPt.business_score >= 0 ? '+' : ''}${hPt.business_score.toFixed(1)}`,
              color: hPt.business_score >= 0 ? '#2ee8a5' : '#f87171'
            },
            {
              label: 'Credit Cycle Score',
              value: `${hPt.credit_score >= 0 ? '+' : ''}${hPt.credit_score.toFixed(1)}`,
              color: hPt.credit_score >= 0 ? '#a78bfa' : '#f87171'
            },
            {
              label: 'Combined Regime',
              value: hQuad,
              color: hPt.dual_recession ? '#f87171' : hPt.dual_boom ? '#2ee8a5' : '#fbbf24'
            }
          ]}
          footer="Green shading = Dual Boom · Red shading = Dual Contraction (Recession)"
        />
      )}
    </div>
  )
}
