import { describe, expect, it } from 'vitest'
import { getCommandSuggestions, isBareSymbolQuery, normalizeTickerInput, parseBloombergCommand } from './commandParser'

describe('Bloomberg Command Bar Parser', () => {
  it('parses standalone macro and rates mnemonics without overwriting symbol', () => {
    expect(parseBloombergCommand('FOMC', 'SPY')).toEqual({ mnemonic: 'FOMC', symbol: undefined })
    expect(parseBloombergCommand('ECO <GO>', 'QQQ')).toEqual({ mnemonic: 'ECO', symbol: undefined })
    expect(parseBloombergCommand('YCRV', 'SPY')).toEqual({ mnemonic: 'YCRV', symbol: undefined })
    expect(parseBloombergCommand('CRDT', 'SPY')).toEqual({ mnemonic: 'CRDT', symbol: undefined })
    expect(parseBloombergCommand('MA', 'AAPL')).toEqual({ mnemonic: 'MA', symbol: undefined })
    expect(parseBloombergCommand('EARN', 'SPY')).toEqual({ mnemonic: 'EARN', symbol: undefined })
  })

  it('parses ticker-scoped Bloomberg commands and yellow-key syntax', () => {
    expect(parseBloombergCommand('NVDA OMON', 'SPY')).toEqual({ mnemonic: 'OMON', symbol: 'NVDA' })
    expect(parseBloombergCommand('AAPL US EQUITY FA <GO>', 'SPY')).toEqual({ mnemonic: 'FA', symbol: 'AAPL' })
    expect(parseBloombergCommand('SPY OVRL', 'QQQ')).toEqual({ mnemonic: 'OVRL', symbol: 'SPY' })
    expect(parseBloombergCommand('TLT BT', 'SPY')).toEqual({ mnemonic: 'BT', symbol: 'TLT' })
    expect(parseBloombergCommand('NVDA VAL', 'SPY')).toEqual({ mnemonic: 'VAL', symbol: 'NVDA' })
    expect(parseBloombergCommand('NVDA RATIOS', 'SPY')).toEqual({ mnemonic: 'RATIOS', symbol: 'NVDA' })
    expect(parseBloombergCommand('MSFT PE', 'SPY')).toEqual({ mnemonic: 'RATIOS', symbol: 'MSFT' })
    expect(parseBloombergCommand('AAPL CONS', 'SPY')).toEqual({ mnemonic: 'CONS', symbol: 'AAPL' })
  })

  it('normalizes FX, index, and futures shorthand tickers', () => {
    expect(normalizeTickerInput('eurusd')).toBe('EURUSD=X')
    expect(normalizeTickerInput('dxy')).toBe('DX-Y.NYB')
    expect(normalizeTickerInput('es')).toBe('ES=F')
    expect(parseBloombergCommand('EURUSD GP')).toEqual({ mnemonic: 'GP', symbol: 'EURUSD=X' })
  })

  it('generates contextual autocomplete suggestions for partial tickers and mnemonics', () => {
    const nvdaSug = getCommandSuggestions('NVDA', 'SPY')
    expect(nvdaSug.some((s) => s.command === 'NVDA GP')).toBe(true)
    expect(nvdaSug.some((s) => s.command === 'NVDA OMON')).toBe(true)

    const creditSug = getCommandSuggestions('CREDIT', 'SPY')
    expect(creditSug.some((s) => s.command === 'CRDT')).toBe(true)

    const spxSug = getCommandSuggestions('SPX GP', 'SPY')
    expect(spxSug.some((s) => s.command === '^GSPC GP')).toBe(true)
  })

  it('disambiguates ticker-mnemonic collisions and supports PORT, AI, and standalone GO', () => {
    expect(parseBloombergCommand('PORT', 'NVDA')).toEqual({ mnemonic: 'PORT', symbol: undefined })
    expect(parseBloombergCommand('AI', 'NVDA')).toEqual({ mnemonic: 'AI', symbol: 'NVDA' })
    expect(parseBloombergCommand('MARKETS', 'NVDA')).toEqual({ mnemonic: 'WEI', symbol: undefined })
    expect(parseBloombergCommand('GP MA', 'SPY')).toEqual({ mnemonic: 'GP', symbol: 'MA' })
    expect(parseBloombergCommand('FA MA', 'SPY')).toEqual({ mnemonic: 'FA', symbol: 'MA' })
    expect(parseBloombergCommand('GP VIX', 'SPY')).toEqual({ mnemonic: 'GP', symbol: '^VIX' })
    expect(parseBloombergCommand('GP KEYS', 'SPY')).toEqual({ mnemonic: 'GP', symbol: 'KEYS' })
    expect(parseBloombergCommand('MA GP', 'SPY')).toEqual({ mnemonic: 'GP', symbol: 'MA' })
    expect(parseBloombergCommand('GO', 'SPY')).toEqual({ mnemonic: 'GP', symbol: 'GO' })
  })

  it('distinguishes bare symbol searches from explicit workspace commands', () => {
    expect(isBareSymbolQuery('NVDA')).toBe(true)
    expect(isBareSymbolQuery('AAPL US EQUITY')).toBe(true)
    expect(isBareSymbolQuery('SHOP.TO')).toBe(true)
    expect(isBareSymbolQuery('EURUSD')).toBe(true)

    expect(isBareSymbolQuery('NVDA OMON')).toBe(false)
    expect(isBareSymbolQuery('AAPL FA')).toBe(false)
    expect(isBareSymbolQuery('FOMC')).toBe(false)
    expect(isBareSymbolQuery('CRDT')).toBe(false)
    expect(isBareSymbolQuery('')).toBe(false)
  })
})
