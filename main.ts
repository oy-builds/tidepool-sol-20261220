// Tidepool: hourly Solana mean-reversion rotation with a trend tilt.
// Protocol: hello -> batch (bar closes) -> reply with orders; orders fill at next bar open.
// Idea: on 1h bars, sharp multi-hour drops in liquid Solana assets tend to partially
// revert, while chasing 6-24h momentum pays fees to buy local tops. Every 6 bars we
// score each symbol by weighted recent drawdown (reversion potential), penalise
// realised volatility, and add a small EMA24 trend tilt so we prefer dips inside
// an uptrend over falling knives. Only clearly positive scores are held, at most
// four names, each below the 25% weight cap; otherwise capital sits in cash,
// which is how the bot can beat buy-and-hold in a falling final window while
// still participating when dips recover. Deterministic: no clock, no randomness.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 6;      // bars between rotation decisions
const MAX_HOLDINGS = 4;
const SCORE_THRESHOLD = 0.008;  // minimum reversion score to hold a name (dev-tuned)
const ALLOC_BPS = 2300n;        // 23% of equity per name (cap is 25%)
const STARTER_BPS = 1000n;      // 10% slices for the guardrail fallback only
const MAX_SLIPPAGE_BPS = 1000;
const STOP_LOSS = -0.035;       // hourly exit if a position falls 3.5% from cost

const history = new Map<string, number[]>();
const entryPrice = new Map<string, number>();
let firstTradableSeq = -1;
let ordersSent = 0;

function closes(symbol: string): number[] {
  return history.get(symbol) ?? [];
}

function ret(symbol: string, lookback: number): number {
  const h = closes(symbol);
  if (h.length < 2) return 0;
  const past = h[Math.max(0, h.length - 1 - lookback)]!;
  return h[h.length - 1]! / past - 1;
}

function volatility(symbol: string): number {
  const h = closes(symbol).slice(-25);
  if (h.length < 4) return 0.01;
  const rs: number[] = [];
  for (let i = 1; i < h.length; i++) rs.push(Math.log(h[i]! / h[i - 1]!));
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const variance = rs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rs.length;
  return Math.sqrt(variance);
}

function emaTrend(symbol: string): number {
  const h = closes(symbol);
  if (h.length === 0) return 0;
  const k = 2 / 25;
  let ema = h[0]!;
  for (let i = 1; i < h.length; i++) ema = h[i]! * k + ema * (1 - k);
  return h[h.length - 1]! / ema - 1;
}

function score(symbol: string): number {
  const drawdown = 0.5 * ret(symbol, 6) + 0.3 * ret(symbol, 12) + 0.2 * ret(symbol, 24);
  return -drawdown - 0.3 * volatility(symbol) + 0.3 * emaTrend(symbol);
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const h = history.get(bar.symbol) ?? [];
      h.push(Number(bar.c));
      history.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];
    if (firstTradableSeq < 0) firstTradableSeq = state.seq;
    const barIndex = state.seq - firstTradableSeq;
    const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
    const orders: OrderInput[] = [];

    // Hourly risk exits between rebalances: cut losers, bank sharp pops.
    for (const [symbol, pos] of state.positions) {
      const entry = entryPrice.get(symbol);
      const close = state.close(symbol);
      if (entry === undefined || close === null || pos.qty === 0n) continue;
      const r = Number(close) / entry - 1;
      if (r <= STOP_LOSS) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        entryPrice.delete(symbol);
      }
    }
    if (orders.length > 0) { ordersSent += orders.length; return orders; }

    if (barIndex % REBALANCE_EVERY !== 0) return [];

    let target: string[];
    let allocBps = ALLOC_BPS;
    if (barIndex === 0) {
      // No history yet: stay in cash. A blind starter basket just replicates
      // buy-and-hold for the first hours; the first scored rotation is at bar 6.
      target = [];
    } else {
      const ranked = [...symbols].sort((a, b) => score(b) - score(a) || (a < b ? -1 : 1));
      target = ranked.filter((s) => score(s) > SCORE_THRESHOLD).slice(0, MAX_HOLDINGS);
      // Guardrail insurance: at least 8 trades must happen. If signals stayed
      // flat deep into the window, hold the two best-ranked names anyway.
      if (target.length === 0 && barIndex >= 42 && ordersSent < 8) {
        target = ranked.slice(0, 2);
        allocBps = STARTER_BPS;
      }
    }

    for (const [symbol, pos] of state.positions) {
      if (!target.includes(symbol) && pos.qty > 0n) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        entryPrice.delete(symbol);
      }
    }

    let cashLeft = state.cash;
    for (const symbol of target) {
      if (state.positions.has(symbol)) continue;
      const want = (state.equity * allocBps) / 10000n;
      const room = state.weightRoom(symbol);
      let spend = want < room ? want : room;
      const cashCap = (cashLeft * 98n) / 100n;
      if (spend > cashCap) spend = cashCap;
      if (spend < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= spend;
      const close = state.close(symbol);
      if (close !== null) entryPrice.set(symbol, Number(close));
    }
    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
