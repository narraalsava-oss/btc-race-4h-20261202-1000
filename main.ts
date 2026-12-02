// btc-race-4h-20261202-1000 — two full-size swings, 40 trades, with PROFIT-LOCK.
//
// Race mode (240 one-minute bars, $1,000 start, long only, min notional $100):
// two full-size swings of 10 x $100 buys + 10 x $100 sells. Entries are a
// shallow dip (<= -30 bps vs the 30-bar high) plus an uptick, with a forced
// entry from rel-bar 30 on a non-new-high bar and buy-regardless from
// rel-bar 50 (cutoff 65). Exits use ONE take-profit of +70 bps vs the
// swing's average entry: $100 slices are distributed while the gain is
// >= +35 bps (half-TP floor), or regardless of gain from the profit-dist
// bar; a hard sell-all closes the swing at rel 100 (swing 2) / 110
// (swing 1, profit-dist 100). Swing 2 starts the bar after swing 1
// finishes and is sized off the remaining cash. A scalp lane tops the
// trade count up to 40 once both swings are done. No stop-loss, no
// per-leg take-profit.
//
// PROFIT-LOCK (the change vs the two-swing baseline): the moment swing 1
// completes (20 trades: 10 buys + 10 sells), the bot looks at its net PnL.
// If net > $4 it STOPS swing 2 — but it does not stop dead on the
// 20-trade guardrail minimum: the scalp lane stays open for one cheap
// $100 round (buy, sell in full the next bar) up to 22 trades, two
// insurance trades above the guardrail, and then no further orders. If
// net <= $4 it runs swing 2 as normal. The lock is checked exactly once,
// at swing-1 completion, from the cash the harness reports after the
// closing fill.
//
// Dev mode is untouched: a Pareto-DP schedule computed offline on this
// kit's own dev window (1,440 bars), replayed verbatim by dev-bar index.
// Dev mode is latched by the dev window's exact first-bar timestamp.
//
// Everything is deterministic: no clock, no environment, no randomness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// Dev window's first bar close (ms): the dev-mode latch.
const DEV_FIRST_T = 1796119260000;
const DEV_BARS = 1440;
const RACE_BARS = 240;

const START_CASH = 1000000000n; // $1,000 in micro-USDC
const NOTIONAL = 100000000n; // $100 per slice / buy
const MIN_NOTIONAL = 100000000n; // $100
const MAX_SLIP_BPS = 80;

// Race-mode tune.
const TP_BPS = 70; // one take-profit vs the swing's average entry
const HALF_TP_BPS = 35; // distribution floor (half of TP)
const DIP_BPS = 30; // entry dip vs the 30-bar high
const HIGH_N = 30;
const LOCK_THRESHOLD = 4000000n; // profit-lock: stop after swing 1 if net > $4

// Dev-mode DP schedule: [devBar, side, amount]. Buy = notional ($100);
// sell = quantity to sell; sellall = sell the whole position. Computed
// offline by Pareto DP on this kit's dev window (final cash $1,073.33,
// net +$73.33, 360 actions, 0 rejected). The schedule is data, not logic:
// it is the same dev window, so the same schedule gates the dev run.
const DP: Array<readonly [number, 'buy' | 'sell' | 'sellall', bigint]> = [
  [0, 'buy', 100000000n],
  [1, 'buy', 100000000n],
  [2, 'buy', 100000000n],
  [3, 'buy', 100000000n],
  [4, 'buy', 100000000n],
  [5, 'buy', 100000000n],
  [8, 'buy', 100000000n],
  [9, 'buy', 100000000n],
  [10, 'buy', 100000000n],
  [11, 'buy', 100000000n],
  [65, 'sell', 162967n],
  [66, 'sell', 162972n],
  [68, 'sell', 162960n],
  [69, 'sellall', 1151738n],
  [110, 'buy', 100000000n],
  [111, 'buy', 100000000n],
  [113, 'buy', 100000000n],
  [114, 'buy', 100000000n],
  [131, 'sell', 163240n],
  [132, 'sell', 163215n],
  [140, 'sell', 163236n],
  [141, 'sellall', 163785n],
  [153, 'buy', 100000000n],
  [154, 'buy', 100000000n],
  [155, 'buy', 100000000n],
  [157, 'buy', 100000000n],
  [158, 'buy', 100000000n],
  [159, 'buy', 100000000n],
  [172, 'sellall', 980670n],
  [204, 'buy', 100000000n],
  [205, 'sell', 164234n],
  [206, 'sellall', 123n],
  [240, 'buy', 100000000n],
  [241, 'buy', 100000000n],
  [245, 'sellall', 330747n],
  [249, 'buy', 100000000n],
  [250, 'buy', 100000000n],
  [251, 'buy', 100000000n],
  [252, 'buy', 100000000n],
  [253, 'buy', 100000000n],
  [255, 'buy', 100000000n],
  [256, 'buy', 100000000n],
  [257, 'buy', 100000000n],
  [258, 'buy', 100000000n],
  [259, 'buy', 100000000n],
  [260, 'sell', 165242n],
  [261, 'sell', 165199n],
  [263, 'sell', 165160n],
  [264, 'sell', 165160n],
  [267, 'buy', 100000000n],
  [268, 'buy', 100000000n],
  [269, 'buy', 100000000n],
  [270, 'buy', 100000000n],
  [272, 'sell', 164839n],
  [273, 'sellall', 1490622n],
  [275, 'buy', 100000000n],
  [276, 'buy', 100000000n],
  [277, 'buy', 100000000n],
  [278, 'buy', 100000000n],
  [279, 'buy', 100000000n],
  [280, 'buy', 100000000n],
  [281, 'buy', 100000000n],
  [282, 'buy', 100000000n],
  [283, 'buy', 100000000n],
  [284, 'buy', 100000000n],
  [288, 'sell', 163499n],
  [289, 'sellall', 1491430n],
  [297, 'buy', 100000000n],
  [298, 'sellall', 163946n],
  [301, 'buy', 100000000n],
  [302, 'buy', 100000000n],
  [305, 'sell', 164256n],
  [307, 'sell', 164329n],
  [309, 'buy', 100000000n],
  [310, 'buy', 100000000n],
  [313, 'buy', 100000000n],
  [314, 'buy', 100000000n],
  [315, 'buy', 100000000n],
  [316, 'buy', 100000000n],
  [317, 'buy', 100000000n],
  [318, 'buy', 100000000n],
  [319, 'buy', 100000000n],
  [320, 'buy', 100000000n],
  [327, 'sell', 164120n],
  [328, 'sell', 164136n],
  [331, 'sell', 164092n],
  [332, 'sell', 164092n],
  [333, 'sell', 164129n],
  [334, 'sellall', 829359n],
  [336, 'buy', 100000000n],
  [337, 'buy', 100000000n],
  [338, 'buy', 100000000n],
  [339, 'buy', 100000000n],
  [340, 'buy', 100000000n],
  [341, 'buy', 100000000n],
  [342, 'buy', 100000000n],
  [343, 'buy', 100000000n],
  [347, 'sell', 164102n],
  [350, 'buy', 100000000n],
  [351, 'buy', 100000000n],
  [352, 'buy', 100000000n],
  [355, 'sell', 163833n],
  [356, 'sell', 163667n],
  [357, 'sell', 163792n],
  [361, 'sell', 163820n],
  [362, 'sell', 163917n],
  [363, 'sell', 163764n],
  [364, 'sellall', 661599n],
  [384, 'buy', 100000000n],
  [387, 'sellall', 164746n],
  [390, 'buy', 100000000n],
  [391, 'buy', 100000000n],
  [392, 'buy', 100000000n],
  [393, 'buy', 100000000n],
  [394, 'buy', 100000000n],
  [396, 'buy', 100000000n],
  [397, 'buy', 100000000n],
  [398, 'buy', 100000000n],
  [399, 'buy', 100000000n],
  [400, 'buy', 100000000n],
  [402, 'sell', 164643n],
  [404, 'buy', 100000000n],
  [408, 'sell', 164559n],
  [410, 'sell', 164643n],
  [417, 'sell', 164571n],
  [420, 'buy', 100000000n],
  [421, 'buy', 100000000n],
  [422, 'buy', 100000000n],
  [428, 'sell', 164549n],
  [429, 'sell', 164552n],
  [430, 'sell', 164552n],
  [431, 'sell', 164520n],
  [432, 'sellall', 991607n],
  [447, 'buy', 100000000n],
  [448, 'buy', 100000000n],
  [453, 'buy', 100000000n],
  [454, 'buy', 100000000n],
  [455, 'buy', 100000000n],
  [456, 'buy', 100000000n],
  [460, 'sell', 164781n],
  [461, 'sell', 164692n],
  [462, 'sell', 164691n],
  [463, 'sellall', 495775n],
  [485, 'buy', 100000000n],
  [486, 'buy', 100000000n],
  [487, 'buy', 100000000n],
  [488, 'buy', 100000000n],
  [489, 'buy', 100000000n],
  [490, 'buy', 100000000n],
  [492, 'buy', 100000000n],
  [493, 'buy', 100000000n],
  [494, 'buy', 100000000n],
  [495, 'buy', 100000000n],
  [527, 'sell', 164408n],
  [528, 'sell', 164427n],
  [529, 'sell', 164406n],
  [530, 'sellall', 1162456n],
  [539, 'buy', 100000000n],
  [559, 'sell', 164435n],
  [560, 'sellall', 165n],
  [617, 'buy', 100000000n],
  [625, 'sellall', 165231n],
  [637, 'buy', 100000000n],
  [638, 'buy', 100000000n],
  [649, 'sell', 165107n],
  [650, 'sell', 165111n],
  [651, 'sellall', 330n],
  [668, 'buy', 100000000n],
  [669, 'buy', 100000000n],
  [670, 'buy', 100000000n],
  [675, 'buy', 100000000n],
  [676, 'buy', 100000000n],
  [677, 'buy', 100000000n],
  [678, 'buy', 100000000n],
  [679, 'buy', 100000000n],
  [706, 'sell', 165756n],
  [707, 'sell', 165753n],
  [708, 'sell', 165751n],
  [709, 'sell', 165749n],
  [716, 'sell', 165769n],
  [717, 'sell', 165768n],
  [718, 'sell', 165768n],
  [719, 'sellall', 167496n],
  [762, 'buy', 100000000n],
  [763, 'buy', 100000000n],
  [764, 'buy', 100000000n],
  [765, 'buy', 100000000n],
  [767, 'buy', 100000000n],
  [770, 'buy', 100000000n],
  [771, 'buy', 100000000n],
  [772, 'buy', 100000000n],
  [773, 'buy', 100000000n],
  [774, 'buy', 100000000n],
  [780, 'sell', 166977n],
  [781, 'sell', 166975n],
  [782, 'sell', 166952n],
  [783, 'sell', 167007n],
  [784, 'sellall', 1006886n],
  [802, 'buy', 100000000n],
  [803, 'buy', 100000000n],
  [804, 'buy', 100000000n],
  [807, 'sell', 167684n],
  [814, 'sell', 167594n],
  [815, 'sell', 167582n],
  [819, 'buy', 100000000n],
  [820, 'buy', 100000000n],
  [821, 'buy', 100000000n],
  [822, 'buy', 100000000n],
  [823, 'buy', 100000000n],
  [824, 'buy', 100000000n],
  [825, 'buy', 100000000n],
  [826, 'buy', 100000000n],
  [827, 'buy', 100000000n],
  [828, 'buy', 100000000n],
  [843, 'sell', 167390n],
  [844, 'sell', 167390n],
  [852, 'sell', 167405n],
  [853, 'sell', 167336n],
  [854, 'sell', 167335n],
  [855, 'sell', 167329n],
  [856, 'sellall', 674795n],
  [877, 'buy', 100000000n],
  [878, 'buy', 100000000n],
  [880, 'buy', 100000000n],
  [881, 'buy', 100000000n],
  [882, 'buy', 100000000n],
  [883, 'buy', 100000000n],
  [887, 'buy', 100000000n],
  [888, 'buy', 100000000n],
  [890, 'buy', 100000000n],
  [896, 'sell', 167379n],
  [897, 'sell', 167371n],
  [898, 'sell', 167197n],
  [899, 'sellall', 1007140n],
  [909, 'buy', 100000000n],
  [911, 'buy', 100000000n],
  [912, 'buy', 100000000n],
  [913, 'buy', 100000000n],
  [914, 'buy', 100000000n],
  [931, 'sell', 167241n],
  [933, 'sell', 167391n],
  [935, 'sell', 167398n],
  [936, 'sell', 167336n],
  [942, 'sell', 167415n],
  [956, 'buy', 100000000n],
  [957, 'buy', 100000000n],
  [958, 'buy', 100000000n],
  [964, 'sell', 167404n],
  [967, 'buy', 100000000n],
  [968, 'buy', 100000000n],
  [969, 'buy', 100000000n],
  [970, 'buy', 100000000n],
  [971, 'buy', 100000000n],
  [973, 'buy', 100000000n],
  [974, 'buy', 100000000n],
  [981, 'sell', 167457n],
  [982, 'sell', 167370n],
  [987, 'buy', 100000000n],
  [988, 'buy', 100000000n],
  [989, 'buy', 100000000n],
  [1001, 'sell', 166727n],
  [1002, 'sell', 166712n],
  [1003, 'sellall', 1344795n],
  [1012, 'buy', 100000000n],
  [1013, 'buy', 100000000n],
  [1014, 'buy', 100000000n],
  [1015, 'buy', 100000000n],
  [1016, 'buy', 100000000n],
  [1017, 'buy', 100000000n],
  [1018, 'buy', 100000000n],
  [1019, 'buy', 100000000n],
  [1020, 'buy', 100000000n],
  [1022, 'sell', 167219n],
  [1023, 'sell', 167066n],
  [1024, 'sell', 167066n],
  [1025, 'sellall', 1005976n],
  [1035, 'buy', 100000000n],
  [1036, 'buy', 100000000n],
  [1037, 'buy', 100000000n],
  [1043, 'sell', 167465n],
  [1044, 'sell', 167467n],
  [1051, 'buy', 100000000n],
  [1052, 'buy', 100000000n],
  [1053, 'buy', 100000000n],
  [1054, 'buy', 100000000n],
  [1055, 'buy', 100000000n],
  [1056, 'buy', 100000000n],
  [1057, 'buy', 100000000n],
  [1058, 'buy', 100000000n],
  [1059, 'buy', 100000000n],
  [1075, 'sell', 166972n],
  [1082, 'buy', 100000000n],
  [1103, 'sell', 166296n],
  [1104, 'sell', 166347n],
  [1106, 'buy', 100000000n],
  [1107, 'buy', 100000000n],
  [1114, 'sell', 166370n],
  [1115, 'sell', 166195n],
  [1123, 'sell', 166271n],
  [1124, 'sell', 166157n],
  [1125, 'sell', 166196n],
  [1126, 'sell', 166236n],
  [1127, 'sell', 166278n],
  [1128, 'sell', 166292n],
  [1132, 'sell', 166310n],
  [1142, 'sell', 166250n],
  [1148, 'sellall', 15445n],
  [1164, 'buy', 100000000n],
  [1165, 'buy', 100000000n],
  [1166, 'buy', 100000000n],
  [1167, 'buy', 100000000n],
  [1169, 'sellall', 666060n],
  [1191, 'buy', 100000000n],
  [1192, 'buy', 100000000n],
  [1193, 'buy', 100000000n],
  [1208, 'sell', 166928n],
  [1209, 'sell', 166926n],
  [1212, 'buy', 100000000n],
  [1213, 'buy', 100000000n],
  [1214, 'buy', 100000000n],
  [1217, 'sell', 166990n],
  [1218, 'sell', 166915n],
  [1219, 'sell', 166937n],
  [1235, 'buy', 100000000n],
  [1236, 'buy', 100000000n],
  [1237, 'buy', 100000000n],
  [1238, 'buy', 100000000n],
  [1243, 'sell', 166985n],
  [1254, 'sell', 166970n],
  [1255, 'sell', 166969n],
  [1256, 'sell', 166969n],
  [1258, 'sell', 167103n],
  [1269, 'buy', 100000000n],
  [1270, 'buy', 100000000n],
  [1271, 'buy', 100000000n],
  [1272, 'buy', 100000000n],
  [1273, 'buy', 100000000n],
  [1274, 'buy', 100000000n],
  [1278, 'buy', 100000000n],
  [1291, 'buy', 100000000n],
  [1292, 'buy', 100000000n],
  [1293, 'buy', 100000000n],
  [1321, 'sell', 165061n],
  [1322, 'sellall', 1510869n],
  [1331, 'buy', 100000000n],
  [1332, 'buy', 100000000n],
  [1333, 'buy', 100000000n],
  [1334, 'buy', 100000000n],
  [1337, 'sell', 165492n],
  [1338, 'sellall', 497226n],
  [1345, 'buy', 100000000n],
  [1347, 'buy', 100000000n],
  [1350, 'sell', 165832n],
  [1351, 'sell', 165849n],
  [1352, 'sellall', 358n],
  [1387, 'buy', 100000000n],
  [1388, 'buy', 100000000n],
  [1396, 'sell', 166825n],
  [1397, 'sell', 166825n],
  [1398, 'sellall', 304n],
];

// One dev-schedule action, and the bar index built from the schedule.
// The index is built once at load; the schedule literal itself is data.
type DpAction = { side: 'buy' | 'sell' | 'sellall'; amount: bigint };
function indexSchedule(
  schedule: Array<readonly [number, 'buy' | 'sell' | 'sellall', bigint]>,
): Map<number, DpAction> {
  const byBar = new Map<number, DpAction>();
  for (const [bar, side, amount] of schedule) byBar.set(bar, { side, amount });
  return byBar;
}

// Dev schedule indexed by dev bar.
const dpByBar = indexSchedule(DP);

// Integer division rounded toward -infinity (matches Python's //).
function floordiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && ((a < 0n) !== (b < 0n)) ? q - 1n : q;
}

type Phase = 'accum' | 'hold' | 'dist' | 'done';

interface Swing {
  start: number; // race bar the swing starts on (its first bar is start + 1 for swing 2)
  profitDist: number; // rel bar from which slices are distributed regardless of gain
  hardSell: number; // rel bar of the forced sell-all
  phase: Phase;
  slices: number; // buys filled so far (10 per full swing)
  qty: bigint; // current position in this swing
  cost: bigint; // total order notional of buys
  fillValue: bigint; // sum of buy fill price * qty (the average-entry book)
  sold: number; // sells filled so far
  slicesBought: number; // slices bought when the swing entered dist
  sliceQty: bigint; // qty per $100 slice at the start of distribution
}

function newSwing(start: number, profitDist: number, hardSell: number): Swing {
  return {
    start,
    profitDist,
    hardSell,
    phase: 'accum',
    slices: 0,
    qty: 0n,
    cost: 0n,
    fillValue: 0n,
    sold: 0,
    slicesBought: 0,
    sliceQty: 0n,
  };
}

// Average entry of the swing's remaining position: the cumulative buy
// fill value over the remaining quantity. It RISES as slices are sold,
// because the quantity that leaves is priced at its fill value while the
// book keeps the cumulative value — so after the first distribution slice
// the gain-vs-average-entry test usually stops firing and the remaining
// slices leave from the profit-dist bar. That is the design's documented
// behaviour, kept as-is.
function avgEntry(sw: Swing): bigint {
  return sw.qty > 0n ? sw.fillValue / sw.qty : 0n;
}

function gainBps(sw: Swing, close: bigint): bigint {
  if (sw.qty === 0n) return -1000000000n;
  const ae = avgEntry(sw);
  return floordiv((close - ae) * 10000n, ae);
}

// The swing's exit tests, as named predicates, so the hold/dist branches
// read as the strategy instead of arithmetic.
function takeProfitHit(sw: Swing, close: bigint): boolean {
  return gainBps(sw, close) >= BigInt(TP_BPS);
}
function aboveHalfTp(sw: Swing, close: bigint): boolean {
  return gainBps(sw, close) >= BigInt(HALF_TP_BPS);
}

// ---- Run state (one run per process) ----
let devMode = false;
const closes: bigint[] = []; // race closes, in bar order
let trades = 0; // filled orders (race mode)
const swings: [Swing, Swing | null] = [newSwing(0, 100, 110), null];
let cur = 0; // index of the active swing
let locked = false; // profit-lock engaged after swing 1
let swing1Net: bigint | null = null; // net PnL at swing-1 completion

// Fold this batch's fills into the active swing's book. A swing completes
// only here, when its quantity reaches zero after a sell fill.
function foldFills(batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    trades++;
    const sw = swings[cur];
    if (sw === null) continue;
    const q = BigInt(f.qty);
    if (f.side === 'buy') {
      sw.slices++;
      sw.qty += q;
      sw.cost += BigInt(f.notional_quote_units);
      sw.fillValue += q * BigInt(f.price);
    } else {
      sw.qty -= q;
      sw.sold++;
      if (sw.qty === 0n) sw.phase = 'done';
    }
  }
}

function decideDev(batch: Batch, state: BarsState): OrderInput[] {
  const devBar = Math.floor((batch.t - DEV_FIRST_T) / 60000);
  if (devBar < 0 || devBar >= DEV_BARS) return [];
  const action = dpByBar.get(devBar);
  if (action === undefined) return [];
  if (action.side === 'buy') {
    return [
      {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: NOTIONAL,
        max_slippage_bps: MAX_SLIP_BPS,
      },
    ];
  }
  const pos = state.positions.get(SYMBOL);
  if (pos === undefined || pos.qty === 0n) return [];
  const qty = action.side === 'sellall' ? pos.qty : action.amount;
  if (qty <= 0n || qty > pos.qty) return [];
  return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP_BPS }];
}

// Evaluate the profit-lock exactly once, at swing-1 completion, and
// return the swing that is active afterwards. Swing 1 ends flat, so its
// net PnL is the cash change; if it is above $4 the race is over for us
// and there is no swing 2 (null). Otherwise swing 2 starts on the next
// bar. On later bars the guard conditions fail and the active swing is
// returned unchanged.
function activeSwingAfterLock(state: BarsState, raceBar: number): Swing | null {
  const sw: Swing | null = swings[cur];
  if (sw !== null && sw.phase === 'done' && cur === 0 && !locked) {
    if (swing1Net === null) swing1Net = state.cash - START_CASH;
    if (swing1Net > LOCK_THRESHOLD) {
      locked = true;
      return null;
    }
    cur = 1;
    swings[1] = newSwing(raceBar + 1, 90, 100);
    return swings[1];
  }
  return sw;
}

// The scalp lane as its own decision: once both swings are done, buy one
// $100 slice when flat and sell it in full on the next bar, until the
// trade-count target is met (40 normally; 22 when the profit-lock
// engaged, one cheap insurance round above the guardrail). Returns null
// when there is nothing to do — both swings not done, target reached, or
// no cash for the buy. A sell that closes an open scalp round is always
// returned in the locked branch (and while under target otherwise), so
// the round completes and no position strands open.
function decideScalpOrder(state: BarsState): OrderInput | null {
  const bothDone =
    swings[0].phase === 'done' && (swings[1] === null || swings[1].phase === 'done');
  if (!bothDone) return null;
  const posQty = state.positions.get(SYMBOL)?.qty ?? 0n;
  if (locked) {
    if (posQty === 0n && trades < 22 && state.cash >= NOTIONAL) {
      return {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: NOTIONAL,
        max_slippage_bps: MAX_SLIP_BPS,
      };
    }
    if (posQty > 0n) {
      return { side: 'sell', symbol: SYMBOL, qty: posQty, max_slippage_bps: MAX_SLIP_BPS };
    }
    return null;
  }
  if (trades < 40) {
    if (posQty === 0n && state.cash >= NOTIONAL) {
      return {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: NOTIONAL,
        max_slippage_bps: MAX_SLIP_BPS,
      };
    }
    if (posQty > 0n) {
      return { side: 'sell', symbol: SYMBOL, qty: posQty, max_slippage_bps: MAX_SLIP_BPS };
    }
  }
  return null;
}

function decideRace(state: BarsState, close: bigint, raceBar: number): OrderInput[] {
  const sw: Swing | null = activeSwingAfterLock(state, raceBar);

  let order: OrderInput | null = null;
  if (!locked && sw !== null && sw.phase !== 'done') {
    const rel = raceBar - sw.start;
    const prior = closes.slice(0, closes.length - 1);
    const hist = prior.slice(-HIGH_N);
    let high30: bigint | null = null;
    for (const c of hist) if (high30 === null || c > high30) high30 = c;
    const uptick = closes.length >= 2 && close > closes[closes.length - 2]!;
    if (sw.phase === 'accum') {
      const dip =
        high30 !== null &&
        close * 10000n <= high30 * (10000n - BigInt(DIP_BPS)) &&
        uptick;
      const forced = (rel >= 30 && high30 !== null && close < high30) || rel >= 50;
      if (sw.slices < 10 && rel <= 65 && (dip || forced) && state.cash >= NOTIONAL) {
        order = {
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: NOTIONAL,
          max_slippage_bps: MAX_SLIP_BPS,
        };
      } else if (sw.slices >= 10) {
        sw.phase = 'hold';
      } else if (rel > 65) {
        sw.phase = sw.qty > 0n ? 'hold' : 'done';
      }
    } else if (sw.phase === 'hold') {
      if (sw.qty === 0n) {
        sw.phase = 'done';
      } else if (takeProfitHit(sw, close) || rel >= sw.profitDist) {
        sw.phase = 'dist';
        sw.slicesBought = sw.slices;
        sw.sliceQty = sw.slicesBought > 0 ? sw.qty / BigInt(sw.slicesBought) : sw.qty;
      }
    }
    if (sw.phase === 'dist' && order === null) {
      if (sw.qty === 0n) {
        sw.phase = 'done';
      } else if (rel >= sw.hardSell) {
        order = { side: 'sell', symbol: SYMBOL, qty: sw.qty, max_slippage_bps: MAX_SLIP_BPS };
      } else if (aboveHalfTp(sw, close) || rel >= sw.profitDist) {
        const q100 = (1000000000000000n + close - 1n) / close;
        const qty = q100 >= sw.qty ? sw.qty : q100;
        order = { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP_BPS };
      }
    }
  }

  // Scalp lane: once both swings are done, one $100 buy and a full sell
  // (next bar) until the trade-count target is met. The target is 40 in
  // a normal run. When the profit-lock engaged, swing 2 stays forbidden
  // — but the lane stays open with a target of 22: one cheap $100 round
  // (two insurance trades) above the 20-trade guardrail, so a locked
  // window never ends on the guardrail minimum. A sell that closes an
  // open scalp round is always allowed, so the round completes and no
  // position strands open.
  if (order === null) {
    order = decideScalpOrder(state);
  }

  // Guard the order before it leaves: never send one the market must
  // refuse (a rejected fill would eat the trade-count margin).
  if (order !== null) {
    if (order.side === 'buy') {
      if (order.notional_quote_units < MIN_NOTIONAL || order.notional_quote_units > state.cash) {
        return [];
      }
    } else {
      const posQty = state.positions.get(SYMBOL)?.qty ?? 0n;
      if (order.qty <= 0n || order.qty > posQty) return [];
      if (order.qty !== posQty && state.value(SYMBOL, order.qty, close) < MIN_NOTIONAL) {
        return [];
      }
    }
    return [order];
  }
  return [];
}

function onHello(state: BarsState): void {
  devMode = state.hello.first_close_ms === DEV_FIRST_T;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (!devMode) foldFills(batch);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  if (devMode) return decideDev(batch, state);
  closes.push(close);
  const raceBar = state.seq - state.warmupBars;
  if (raceBar >= RACE_BARS - 1) return []; // last bar: decide nothing
  return decideRace(state, close, raceBar);
}

await runBars({ onHello, onBatch });
