// Regime-Gated Momentum Rotation — deterministic paper-trading bot for the
// solana-bars-1h template (bars-forward-72h, ranked by net_pnl).
//
// Idea: buy-and-hold owns the whole universe through every drawdown. This bot
// instead (1) ranks the seven hourly assets by a volatility-normalised,
// multi-horizon momentum score, (2) holds only the top three, sized inverse
// to their recent volatility, and (3) gates total exposure by the market
// regime — the median asset's trailing return. In a falling tape it keeps
// most capital in cash; in a rising tape it goes close to fully invested, so
// it can still chase a rally instead of merely hiding from a crash. A hard
// per-position stop cuts anything that falls 6% from its entry close.
// A day of warm-up, then rebalances every 8 bars, limit fee/impact churn
// while still rotating several times in a 72-hour window. No clock, no randomness,
// no network: identical bars always produce identical orders.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const WARMUP_BARS = 24; // a full day of history before the first decision
const REBALANCE_EVERY = 8; // bars between rotations
const TOP_N = 3; // most symbols held at once
const MIN_SCORE = -0.5; // weakest momentum score still worth holding
const STOP_LOSS = 0.06; // exit a position 6% below its entry close
const EXPO_DOWN = 0.3; // total exposure when the median asset is falling
const EXPO_FLAT = 0.55; // total exposure in a flat regime
const EXPO_UP = 0.9; // total exposure in a rising regime (per-name cap still binds)
const EARLY_SCALE = 0.5; // halve exposure while history is under a day
const MAX_SLIPPAGE_BPS = 300;

/** Latest close (as a float, scale-free ratios only) per symbol per batch. */
const history = new Map<string, number[]>();
/** Entry close per held symbol, for the stop-loss. */
const entryClose = new Map<string, number>();
/** Buys chosen on a rebalance bar whose sells must fill first. */
let queued: { want: string[]; expo: number; vol: Map<string, number> } | null = null;
let startSeq: number | null = null;

interface Score { score: number; vol: number; regimeRet: number }

function scoreSymbol(closes: number[], t: number): Score | null {
  const L = Math.min(24, t);
  if (L < 6 || closes.length <= L) return null;
  const horizons = [Math.max(2, Math.floor(L / 4)), Math.max(3, Math.floor(L / 2)), L];
  const last = closes[closes.length - 1];
  const rets = horizons.map((h) => Math.log(last / closes[closes.length - 1 - h]));
  let mean = 0;
  const hourly: number[] = [];
  for (let i = closes.length - L; i < closes.length; i++) {
    const r = Math.log(closes[i] / closes[i - 1]);
    hourly.push(r);
    mean += r;
  }
  mean /= hourly.length;
  let variance = 0;
  for (const r of hourly) variance += (r - mean) * (r - mean);
  const vol = Math.sqrt(variance / hourly.length);
  const denom = Math.max(vol, 0.002);
  const score =
    (0.5 * rets[0] / Math.sqrt(horizons[0]) +
      0.3 * rets[1] / Math.sqrt(horizons[1]) +
      0.2 * rets[2] / Math.sqrt(horizons[2])) / denom;
  // Scale the trailing return to a 24-bar equivalent for the regime gate.
  return { score, vol, regimeRet: rets[2] * (24 / L) };
}

function buys(state: BarsState, want: string[], expo: number, vol: Map<string, number>): BuyInput[] {
  const { caps, fees } = state.hello;
  const fresh = want.filter((s) => !state.positions.has(s) && state.close(s) !== null);
  if (fresh.length === 0) return [];
  const inv = new Map(fresh.map((s) => [s, 1 / Math.max(vol.get(s) ?? 0.01, 0.002)]));
  const totalInv = [...inv.values()].reduce((a, b) => a + b, 0);
  const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const orders: BuyInput[] = [];
  let cash = state.cash;
  for (const symbol of fresh) {
    if (orders.length >= caps.max_orders_per_bar) break;
    const weightBps = Math.min(caps.max_weight_bps, Math.floor(10_000 * expo * (inv.get(symbol)! / totalInv)));
    let slice = (BigInt(weightBps) * state.equity) / BPS;
    if (slice > byWeight) slice = byWeight;
    if (slice > cash) slice = cash;
    if (slice < BigInt(fees.min_notional_quote_units)) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cash -= slice;
    const closes = history.get(symbol)!;
    entryClose.set(symbol, closes[closes.length - 1]);
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    if (startSeq === null) startSeq = batch.seq;
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      const close = state.close(symbol);
      // Carry the last known close through a missing bar so horizons stay aligned.
      closes.push(close === null ? (closes[closes.length - 1] ?? 0) : Number(close));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];

    // Sells from the previous rebalance have filled; send the queued buys now.
    if (queued !== null) {
      const { want, expo, vol } = queued;
      queued = null;
      return buys(state, want, expo, vol);
    }

    // Stop-loss first, on any bar.
    const stops: OrderInput[] = [];
    for (const [symbol, position] of state.positions) {
      const closes = history.get(symbol)!;
      const entry = entryClose.get(symbol);
      if (entry !== undefined && entry > 0 && closes[closes.length - 1] < entry * (1 - STOP_LOSS)) {
        stops.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        entryClose.delete(symbol);
      }
    }
    if (stops.length > 0) return stops;

    const t = batch.seq - startSeq;
    if (t < WARMUP_BARS || (t - WARMUP_BARS) % REBALANCE_EVERY !== 0) return [];

    const scores = new Map<string, Score>();
    for (const { symbol } of state.hello.symbols) {
      const s = scoreSymbol(history.get(symbol)!, t);
      if (s !== null) scores.set(symbol, s);
    }
    if (scores.size === 0) return [];

    const regimeRets = [...scores.values()].map((s) => s.regimeRet).sort((a, b) => a - b);
    const median = regimeRets[Math.floor(regimeRets.length / 2)];
    let expo = median > 0.01 ? EXPO_UP : median > -0.01 ? EXPO_FLAT : EXPO_DOWN;
    if (t < 24) expo *= EARLY_SCALE;

    const ranked = [...scores.keys()].sort((a, b) => scores.get(b)!.score - scores.get(a)!.score);
    const want = ranked.slice(0, TOP_N).filter((s) => scores.get(s)!.score > MIN_SCORE);
    const vol = new Map([...scores].map(([s, v]) => [s, v.vol]));

    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !want.includes(symbol))
      .map(([symbol, p]) => {
        entryClose.delete(symbol);
        return { side: 'sell' as const, symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      });
    if (sells.length > 0) {
      queued = { want, expo, vol };
      return sells;
    }
    return buys(state, want, expo, vol);
  },
});
