// Aica Two Dollars Replay — a paper-trading bot for the pump.fun replay harness.
//
// Idea, learned the hard way on the dev window: fresh pump.fun coins mostly dump
// within minutes, so chasing a rise that is already under way loses money. The
// money, if any, is in the first few slots after a launch — buy a tiny stake in
// a launch that looks clean, then take a quick profit or cut the loss and move
// on to the next coin. Hundreds of small, fast round trips beat a handful of
// hopeful holds.
//
// What "clean" means here: the creator has not sold yet and did not stuff the
// opening slot with their own money, only a few other wallets bought in (a
// launch crowded by many wallets in its first slots is usually one cluster
// waiting to dump), nobody has dumped into it yet, and the price has not
// already run away from its create price. A position is sold whole on the
// first of: a +100% take-profit (effectively letting the trailing stop bank
// the run instead of capping it early), -10% stop-loss, a trailing stop once
// it is up 10%, 30 slots held, or the creator selling.
//
// Deterministic by construction: no clock, no randomness, no environment reads.
// Iteration is over insertion-ordered maps fed by the batch stream only.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000n;
const FEE_BPS = 125n; // 95 bps protocol + 30 bps creator on the way out
const BPS = 10_000n;

// ---- tunables -------------------------------------------------------------
const MAX_AGE = 4; // slots after CreateEvent inside which a first buy may be decided
const STAKE_SOL = 0.1; // SOL to aim for per coin, one buy only, no adds
const MIN_BUY_SOL = 0.01; // smallest buy worth paying the tx fee for
const MIN_REAL_SOL = 0.3; // curve real SOL bounds at decision time
const MAX_REAL_SOL = 25;
const MAX_DEV_BUY_SOL = 2; // creator's own buys in the create slot, at most
const MAX_BUYERS = 2; // distinct non-creator buyers seen before entry, at most
const MAX_SELL_RATIO_BPS = 10_000; // lamports sold by others / lamports bought, at most
const MAX_RUNUP_BPS = 2000; // price now over the create price, at most (+20%)
const BUY_SLIP_BPS = 10_000; // buys go out wide open: the price moves fast in slot 0-4
const TP_BPS = 10000; // sell whole once the position is worth +100% over its basis
const SL_BPS = 1000; // sell whole once it is worth -10% under its basis
const TRAIL_ARM_BPS = 1000; // trailing stop arms once the position is up +10%
const TRAIL_BPS = 800; // ... then sells on an 8% fall from its best value
const MAX_HOLD = 30; // slots; never hold past this
const STALE_SLOTS = 600; // sell when no trade has hit the coin for this long

// ---- per-coin launch record -----------------------------------------------
interface Coin {
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  boughtOnce: boolean;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

const coins = new Map<Pubkey, Coin>();
const held = new Map<Pubkey, Held>();
/** Mints with a sell of ours in flight. */
const selling = new Set<Pubkey>();

function coinOf(mint: Pubkey): Coin | undefined {
  return coins.get(mint);
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    // --- fold the batch's events into the launch records -------------------
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          boughtOnce: false,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
        }
      } else {
        const c = coinOf(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));

    // --- fold fills: track our own positions and their tx costs ------------
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        const c = coinOf(f.mint);
        held.set(f.mint, {
          openedSlot: f.slot,
          txPaid: BigInt(f.tx_fee_lamports),
          best: 0n,
          devSoldAtOpen: c?.devSold ?? false,
        });
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) {
        held.delete(mint);
      }
    }

    // --- exits first --------------------------------------------------------
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const c = coinOf(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
        held.set(mint, h);
      }
      const mk = marks.get(mint);
      // Marks carry u64 decimal strings; curves carry bigints.
      const vq = mk !== undefined ? BigInt(mk.virtual_quote_reserves) : state.curves.get(mint)?.virtual_quote_reserves;
      const vt = mk !== undefined ? BigInt(mk.virtual_token_reserves) : state.curves.get(mint)?.virtual_token_reserves;
      if (vq === undefined || vt === undefined) continue;
      const value = sellValue(pos.token_amount, vq, vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + BigInt(TP_BPS))) exit = true;
        if (value * BPS <= basis * (BPS - BigInt(SL_BPS))) exit = true;
        if (h.best * BPS >= basis * (BPS + BigInt(TRAIL_ARM_BPS)) && value * BPS <= h.best * (BPS - BigInt(TRAIL_BPS))) {
          exit = true;
        }
      }
      if (state.slot - h.openedSlot >= MAX_HOLD) exit = true;
      if (c !== undefined) {
        if (c.devSold && !h.devSoldAtOpen) exit = true;
        if (state.slot - c.lastTradeSlot >= STALE_SLOTS) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // --- entries: one tiny buy per clean launch, in its first slots ---------
    let free = state.freeCashLamports();
    let open = state.committedPositionCount();
    const stake = BigInt(Math.floor(STAKE_SOL * Number(LAMPORTS)));
    const minBuy = BigInt(Math.floor(MIN_BUY_SOL * Number(LAMPORTS)));
    for (const [mint, c] of coins) {
      if (orders.length >= cap) break;
      if (c.done || c.complete || c.boughtOnce) continue;
      const age = state.slot - c.createSlot;
      if (age > MAX_AGE) {
        c.done = true;
        continue;
      }
      if (open >= state.hello.caps.max_open_positions) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      // Rug filter: creator selling, or a crowded opening, or dumping already.
      if (c.devSold) {
        c.done = true;
        continue;
      }
      if (c.buyers.size < 1 || c.buyers.size > MAX_BUYERS) continue;
      const rq = curve.real_quote_reserves;
      if (rq < BigInt(Math.floor(MIN_REAL_SOL * Number(LAMPORTS))) || rq > BigInt(Math.floor(MAX_REAL_SOL * Number(LAMPORTS)))) {
        continue;
      }
      if (c.devBuy > BigInt(MAX_DEV_BUY_SOL) * LAMPORTS) continue;
      if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(MAX_SELL_RATIO_BPS)) continue;
      // Do not chase a launch whose price already ran away from its create price.
      const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
      if (runup > BPS + BigInt(MAX_RUNUP_BPS)) continue;
      const amount = stake < state.maxBuyLamports(mint) ? stake : state.maxBuyLamports(mint);
      if (amount < minBuy) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      c.boughtOnce = true;
      open += 1;
    }
    return orders;
  },
});
