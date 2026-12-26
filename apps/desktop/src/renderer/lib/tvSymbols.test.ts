import { describe, expect, it } from 'vitest'
import { resolveTradingViewSymbol } from './tvSymbols'

describe('TradingView Cross-Asset Symbol Mapper', () => {
  it('maps US equities, indices, futures, FX, yields, and crypto onto TradingView prefixes', () => {
    expect(resolveTradingViewSymbol('SPY')).toBe('AMEX:SPY')
    expect(resolveTradingViewSymbol('NVDA')).toBe('NASDAQ:NVDA')
    expect(resolveTradingViewSymbol('^GSPC')).toBe('SP:SPX')
    expect(resolveTradingViewSymbol('^VIX')).toBe('CBOE:VIX')
    expect(resolveTradingViewSymbol('ES=F')).toBe('CME_MINI:ES1!')
    expect(resolveTradingViewSymbol('EURUSD=X')).toBe('FX:EURUSD')
    expect(resolveTradingViewSymbol('^TNX')).toBe('TVC:US10Y')
    expect(resolveTradingViewSymbol('BTC-USD')).toBe('BINANCE:BTCUSDT')
    expect(resolveTradingViewSymbol('RY.TO')).toBe('TSX:RY')
    expect(resolveTradingViewSymbol('SHOP.TO')).toBe('TSX:SHOP')
    expect(resolveTradingViewSymbol('^GSPTSE')).toBe('TSX:TSX')
  })

  it('passes already-prefixed TradingView symbols through unchanged and maps share-class dashes to dots', () => {
    expect(resolveTradingViewSymbol('NYSE:JPM')).toBe('NYSE:JPM')
    expect(resolveTradingViewSymbol('BRK-B')).toBe('NYSE:BRK.B')
    expect(resolveTradingViewSymbol('BRK.B')).toBe('NYSE:BRK.B')
    expect(resolveTradingViewSymbol('BRK-A')).toBe('NYSE:BRK.A')
    expect(resolveTradingViewSymbol('BF-B')).toBe('NYSE:BF.B')
  })
})
