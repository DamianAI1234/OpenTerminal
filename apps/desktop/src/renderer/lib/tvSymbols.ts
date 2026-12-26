/** Maps Yahoo Finance / Bloomberg desk symbols onto TradingView EXCHANGE:SYMBOL format. */

const DIRECT_TV_MAP: Record<string, string> = {
  SPY: 'AMEX:SPY',
  QQQ: 'NASDAQ:QQQ',
  IWM: 'AMEX:IWM',
  DIA: 'AMEX:DIA',
  TLT: 'NASDAQ:TLT',
  IEF: 'NASDAQ:IEF',
  SHY: 'NASDAQ:SHY',
  HYG: 'AMEX:HYG',
  LQD: 'AMEX:LQD',
  JNK: 'AMEX:JNK',
  GLD: 'AMEX:GLD',
  SLV: 'AMEX:SLV',
  XLK: 'AMEX:XLK',
  XLF: 'AMEX:XLF',
  XLE: 'AMEX:XLE',
  XLV: 'AMEX:XLV',
  EEM: 'AMEX:EEM',
  AAPL: 'NASDAQ:AAPL',
  MSFT: 'NASDAQ:MSFT',
  NVDA: 'NASDAQ:NVDA',
  AMZN: 'NASDAQ:AMZN',
  GOOGL: 'NASDAQ:GOOGL',
  META: 'NASDAQ:META',
  TSLA: 'NASDAQ:TSLA',
  AMD: 'NASDAQ:AMD',
  AVGO: 'NASDAQ:AVGO',
  JPM: 'NYSE:JPM',
  GS: 'NYSE:GS',
  V: 'NYSE:V',
  XOM: 'NYSE:XOM',
  JNJ: 'NYSE:JNJ',
  'BRK-B': 'NYSE:BRK.B',
  'BRK.B': 'NYSE:BRK.B',
  'BRK-A': 'NYSE:BRK.A',
  'BRK.A': 'NYSE:BRK.A',
  'BF-B': 'NYSE:BF.B',
  'BF.B': 'NYSE:BF.B',
  '^GSPC': 'SP:SPX',
  SPX: 'SP:SPX',
  '^NDX': 'NASDAQ:NDX',
  '^IXIC': 'NASDAQ:IXIC',
  '^DJI': 'DJ:DJI',
  '^RUT': 'TVC:RUT',
  '^GSPTSE': 'TSX:TSX',
  '^VIX': 'CBOE:VIX',
  VIX: 'CBOE:VIX',
  '^FTSE': 'TVC:UKX',
  '^GDAXI': 'XETR:DAX',
  '^N225': 'TVC:NI225',
  '^TNX': 'TVC:US10Y',
  '^TYX': 'TVC:US30Y',
  '^FVX': 'TVC:US05Y',
  '^IRX': 'TVC:US03MY',
  'DX-Y.NYB': 'TVC:DXY',
  DXY: 'TVC:DXY',
  'EURUSD=X': 'FX:EURUSD',
  'GBPUSD=X': 'FX:GBPUSD',
  'USDJPY=X': 'FX:USDJPY',
  'USDCHF=X': 'FX:USDCHF',
  'USDCAD=X': 'FX:USDCAD',
  'AUDUSD=X': 'FX:AUDUSD',
  'NZDUSD=X': 'FX:NZDUSD',
  'ES=F': 'CME_MINI:ES1!',
  'NQ=F': 'CME_MINI:NQ1!',
  'YM=F': 'CBOT_MINI:YM1!',
  'RTY=F': 'CME_MINI:RTY1!',
  'NKD=F': 'CME:NKD1!',
  'ZN=F': 'CBOT:ZN1!',
  'ZB=F': 'CBOT:ZB1!',
  'ZF=F': 'CBOT:ZF1!',
  'ZT=F': 'CBOT:ZT1!',
  'ZQ=F': 'CBOT:ZQ1!',
  'GC=F': 'COMEX:GC1!',
  'SI=F': 'COMEX:SI1!',
  'HG=F': 'COMEX:HG1!',
  'PL=F': 'NYMEX:PL1!',
  'PA=F': 'NYMEX:PA1!',
  'CL=F': 'NYMEX:CL1!',
  'BZ=F': 'ICEEUR:BRN1!',
  'NG=F': 'NYMEX:NG1!',
  'RB=F': 'NYMEX:RB1!',
  'HO=F': 'NYMEX:HO1!',
  'DX=F': 'ICEUS:DX1!',
  '6E=F': 'CME:6E1!',
  '6J=F': 'CME:6J1!',
  '6B=F': 'CME:6B1!',
  '6C=F': 'CME:6C1!',
  '6A=F': 'CME:6A1!',
  '6S=F': 'CME:6S1!',
  'ZC=F': 'CBOT:ZC1!',
  'ZS=F': 'CBOT:ZS1!',
  'ZW=F': 'CBOT:ZW1!',
  'KC=F': 'ICEUS:KC1!',
  'SB=F': 'ICEUS:SB1!',
  'CC=F': 'ICEUS:CC1!',
  'LE=F': 'CME:LE1!',
  'BTC-USD': 'BINANCE:BTCUSDT',
  'ETH-USD': 'BINANCE:ETHUSDT',
  'SOL-USD': 'BINANCE:SOLUSDT',
  'BNB-USD': 'BINANCE:BNBUSDT',
  'XRP-USD': 'BINANCE:XRPUSDT',
  'ADA-USD': 'BINANCE:ADAUSDT',
  'DOGE-USD': 'BINANCE:DOGEUSDT',
  'LINK-USD': 'BINANCE:LINKUSDT'
}

export const TV_ADVANCED_SCRIPT = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js'

export function resolveTradingViewSymbol(rawSymbol: string): string {
  const clean = rawSymbol.trim().toUpperCase()
  if (!clean) return 'AMEX:SPY'
  if (clean.includes(':')) return clean
  if (DIRECT_TV_MAP[clean]) return DIRECT_TV_MAP[clean]
  if (clean.endsWith('=X')) {
    return `FX:${clean.replace('=X', '')}`
  }
  if (clean.endsWith('-USD')) {
    return `BINANCE:${clean.replace('-USD', '')}USDT`
  }
  if (clean.endsWith('.TO')) {
    return `TSX:${clean.replace(/\.TO$/, '').replace(/-/g, '.')}`
  }
  if (clean.endsWith('.V')) {
    return `TSXV:${clean.replace(/\.V$/, '')}`
  }
  if (clean.endsWith('.L')) {
    return `LSE:${clean.replace(/\.L$/, '')}`
  }
  return clean.replace(/^\^/, '')
}
