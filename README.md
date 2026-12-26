# Regime-Gated Momentum Rotation

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/heruruben-hub/solana-1h-paper-dec26-20261226/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/heruruben-hub/solana-1h-paper-dec26-20261226/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`bars-forward-72h`, ranked by net PnL) over the hourly FARTCOIN, JITOSOL,
POPCAT, RAY, SOL, WETH and WIF bars. Paper money only; no network, no clock,
no randomness — identical bars always produce identical orders.

## Strategy

Buy-and-hold owns the whole universe through every drawdown. This bot instead:

1. **Ranks** all seven assets every 8 bars (after a day of warm-up) by a volatility-normalised,
   multi-horizon momentum score (short/medium/long trailing log returns,
   weighted 0.5/0.3/0.2 and divided by hourly volatility).
2. **Holds only the top three** names whose score clears a floor, sized
   inverse to their recent volatility under the 25% per-name weight cap.
3. **Gates total exposure by regime** — the median asset's trailing return,
   scaled to 24 bars: 30% invested in a falling tape, 55% when flat, 90%
   when rising. Cash is a
   position in a crash; full exposure keeps it in the race during a rally.
4. **Stops out** any position that falls 6% below its entry close, on any bar.

The 8-bar rebalance cadence keeps fee and price-impact churn low while still
rotating several times inside a 72-hour window, comfortably clearing the
minimum-trades guardrail, and the cash gate keeps drawdown far below the 25%
guardrail in falling markets.

## Run

The grader executes `node main.ts` and speaks the `agent-fun/bars-replay/v1`
protocol over stdin/stdout via the vendored shim in `vendor/makefun-bars.ts`.
Locally, grade it with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this-repo> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
