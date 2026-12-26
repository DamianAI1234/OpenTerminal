import React from 'react'
import { clampTooltipPosition } from '../lib/svgCoords'

export interface TooltipRow {
  label: string
  value: string
  color?: string
}

interface FloatingDataTooltipProps {
  visible: boolean
  clientX: number
  clientY: number
  title?: string
  subtitle?: string
  rows: TooltipRow[]
  footer?: string
  maxWidth?: number
}

/**
 * Unified, instant (0ms) viewport-clamped terminal tooltip card.
 * Renders fixed with pointerEvents="none" so it never clips inside overflow:auto
 * tables/cards and never interferes with cursor tracking.
 */
export const FloatingDataTooltip: React.FC<FloatingDataTooltipProps> = ({
  visible,
  clientX,
  clientY,
  title,
  subtitle,
  rows,
  footer,
  maxWidth = 250
}) => {
  if (!visible) return null

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900
  const estHeight = (title ? 20 : 0) + (subtitle ? 15 : 0) + rows.length * 16 + (footer ? 16 : 0) + 16
  const pos = clampTooltipPosition(clientX, clientY, maxWidth, estHeight, vw, vh, 14)

  return (
    <div
      className="mono"
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: maxWidth,
        background: 'rgba(11, 13, 18, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.05)',
        padding: '7px 10px',
        fontSize: 10.5,
        lineHeight: 1.4,
        color: '#e2e8f0',
        pointerEvents: 'none',
        zIndex: 9999,
        borderRadius: 8
      }}
    >
      {title && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: 8,
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            paddingBottom: 4,
            marginBottom: 5
          }}
        >
          <strong style={{ color: '#f8fafc', fontSize: 11 }}>{title}</strong>
          {subtitle && <span style={{ color: '#94a3b8', fontSize: 9.5 }}>{subtitle}</span>}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {rows.map((r, idx) => (
          <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ color: '#94a3b8' }}>{r.label}</span>
            <strong style={{ color: r.color || '#f8fafc', textAlign: 'right' }}>{r.value}</strong>
          </div>
        ))}
      </div>
      {footer && (
        <div
          style={{
            marginTop: 4,
            paddingTop: 3,
            borderTop: '1px solid #181f2e',
            color: '#64748b',
            fontSize: 9
          }}
        >
          {footer}
        </div>
      )}
    </div>
  )
}
