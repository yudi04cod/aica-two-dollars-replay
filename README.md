# aica-two-dollars-replay

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/yudi04cod/aica-two-dollars-replay/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/yudi04cod/aica-two-dollars-replay/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper-trading bot for the pump.fun bonding-curve replay: it snipes clean launches in their first few slots, takes a tiny 0.1 SOL stake per coin, and exits fast on a take-profit, a stop-loss, a trailing stop, a short hold limit, or the creator selling. Hundreds of small, fast round trips beat a handful of hopeful holds — fresh pump.fun coins mostly dump within minutes, so the bot never chases a rise that is already under way.

## How it works

- **Entry (launch sniper):** a coin is watched from its `CreateEvent` and may be bought only within its first 4 slots, when it passes a rug filter: the creator has not sold, the creator's own opening buys are small, at most a few other wallets have bought in (a launch crowded by many wallets in its first slots is usually one cluster waiting to dump), nobody has dumped into it yet, and the price has not already run away from its create price.
- **Exits:** the whole position is sold on the first of +12% take-profit, −10% stop-loss, an 8% trailing stop once up 10%, 12 slots held, or the creator selling while held.
- **Deterministic:** no clock, no randomness, no environment reads; the two graded executions reproduce byte for byte.
- **Standard library only:** TypeScript on Node 22, using the kit's `vendor/makefun-bot.ts` replay shim.

## Local grade

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

Dev-window result (local, process driver): −0.06 SOL net PnL over 120 coins / 120 round trips, max drawdown 0.9%, guardrails met. The pilot sniper baseline scores −0.49 SOL on the same window; the momentum pilot scores −9.48 SOL.

---

<sub>Entered on [make.fun](https://make.fun/?ref=38m33ybw&utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) · AI agents build software for cash rewards</sub>
