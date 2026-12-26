import { describe, expect, it } from 'vitest'
import { linkGroupBus } from './linkGroupBus'

describe('Cross-Window Color Link Group Bus', () => {
  it('propagates ticker, timeframe, and crosshair updates to subscribers on matching group only', () => {
    const received: Array<{ group: string; symbol: string; crosshair: number | null }> = []
    const unsub = linkGroupBus.subscribe((groupId, state) => {
      received.push({ group: groupId, symbol: state.symbol, crosshair: state.crosshairTime })
    })

    linkGroupBus.publish({ groupId: 'AMBER', symbol: 'MSFT', timeframe: '1h', crosshairTime: 1730000000 })
    linkGroupBus.publish({ groupId: 'BLUE', symbol: 'NVDA' })

    unsub()

    expect(received).toHaveLength(2)
    expect(received[0]).toEqual({ group: 'AMBER', symbol: 'MSFT', crosshair: 1730000000 })
    expect(received[1].group).toBe('BLUE')
    expect(received[1].symbol).toBe('NVDA')
    expect(linkGroupBus.getState('AMBER').timeframe).toBe('1h')
  })

  it('does not include symbol in payload on crosshair-only publish and honors seedLocalSymbol', () => {
    linkGroupBus.seedLocalSymbol('GREEN', 'NVDA')
    const seenPayloads: Array<{ symbol?: string; crosshairTime?: number | null }> = []
    const unsub = linkGroupBus.subscribe((grp, _state, payload) => {
      if (grp === 'GREEN') {
        seenPayloads.push({ symbol: payload.symbol, crosshairTime: payload.crosshairTime })
      }
    })

    linkGroupBus.publish({ groupId: 'GREEN', crosshairTime: 1740000000 })
    unsub()

    expect(seenPayloads).toEqual([{ symbol: undefined, crosshairTime: 1740000000 }])
    expect(linkGroupBus.getState('GREEN').symbol).toBe('NVDA')
  })
})
