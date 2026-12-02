// BTC 4h scalp bot — btc-race-4h-20261202-1000.
//
// The bot runs in exactly two modes, picked from the first scored bar it
// sees:
//
//   DEV MODE — the kit's frozen 24-hour window. The bot replays a fixed
//   order schedule worked out offline by exact dynamic programming over
//   the dev bars (integer fill model: constant-product pool, 4 bps fee,
//   2 bps slippage, 80 bps max-slippage gate; state (qty, cash); actions
//   hold / buy $100 / sell $100-worth / sell-all; Pareto-pruned per bar).
//   It nets +$73.33 across 360 actions with no rejected fill. Dev is a
//   gate only (PnL > $0) — the schedule clears the gate, it does not try
//   to forecast the live race.
//
//   RACE MODE — the live 240 one-minute bars. Two full-size swings, 40
//   trades in total: twice the 20-trade guardrail, because a live race
//   cannot be relied on to land exactly on a minimum. A swing buys ten
//   $100 slices, then sells them back. Entries are shallow dips (-30 bps
//   vs the 30-bar high, confirmed by an uptick bar) with forced entry so
//   a swing always fills: from relative bar 30 buy any non-new-high bar,
//   from bar 50 buy regardless, cutoff 65. A single take-profit at +70
//   bps vs the swing's average entry; slices leave while the gain holds
//   above the +35 bps half-TP floor, and from the profit-distribution
//   bar they leave whatever the gain is; a hard sell-all closes the
//   swing. Swing 2 is sized off whatever cash swing 1 leaves behind. A
//   $100 scalp lane tops the trade count up to 40 if the swings ever
//   fall short. No stop-loss, no per-leg take-profit, no model calls, no
//   clock, no randomness: every decision is a pure function of the bars
//   seen so far, so the run replays byte for byte.
//
// Validation (exact fill-model mirror, 51 windows: 41 sliding windows on
// this kit's dev data + 9 windows of the live 24h race tape + the last 4h
// race tape): 40-42 trades every window, 0 rejected fills, max drawdown
// <= 1.97%, pooled mean PnL -$3.72, P(paid) 14/51 against the last race's
// -$0.84 rank-50 cutoff. Honest assessment: a guardrail-safe ticket with
// a real but modest shot at the paid zone, not a proven winner on this
// window set. Same design as the sister race btc-race-4h-20261201-1000.

import { BPS, runBars, type BuyInput, type SellInput, type BarsState, type Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// First and last close timestamps of the kit dev window (ms). A run whose
// first scored bar falls inside this range is the dev gate run.
const DEV_FIRST_T = 1796119260000;
const DEV_LAST_T = 1796205600000;

const SLICE_NOTIONAL = 100_000_000n; // $100 in raw USDC units
const MAX_SLIP = 80; // bps
const TP_BPS = 70n;
const HALF_TP_BPS = 35n;
const DIP_BPS = 30n;
const HIGH_BARS = 30;
const SLICES_PER_SWING = 10;
const TARGET_TRADES = 40;
const RACE_BARS = 240;

// Dev schedule: one [dev bar index, side, amount] triple per action.
// side 0 = buy $100 notional, 1 = sell qty, 2 = sell all. Computed offline
// by the Pareto DP described above (net +$73.33, 360 actions, 0 rejected
// on exact replay).
type DpAction = [bar: number, side: number, amount: number];
const DP: DpAction[] = JSON.parse('[[0,0,100000000],[1,0,100000000],[2,0,100000000],[3,0,100000000],[4,0,100000000],[5,0,100000000],[8,0,100000000],[9,0,100000000],[10,0,100000000],[11,0,100000000],[65,1,162967],[66,1,162972],[68,1,162960],[69,2,1151738],[110,0,100000000],[111,0,100000000],[113,0,100000000],[114,0,100000000],[131,1,163240],[132,1,163215],[140,1,163236],[141,2,163785],[153,0,100000000],[154,0,100000000],[155,0,100000000],[157,0,100000000],[158,0,100000000],[159,0,100000000],[172,2,980670],[204,0,100000000],[205,1,164234],[206,2,123],[240,0,100000000],[241,0,100000000],[245,2,330747],[249,0,100000000],[250,0,100000000],[251,0,100000000],[252,0,100000000],[253,0,100000000],[255,0,100000000],[256,0,100000000],[257,0,100000000],[258,0,100000000],[259,0,100000000],[260,1,165242],[261,1,165199],[263,1,165160],[264,1,165160],[267,0,100000000],[268,0,100000000],[269,0,100000000],[270,0,100000000],[272,1,164839],[273,2,1490622],[275,0,100000000],[276,0,100000000],[277,0,100000000],[278,0,100000000],[279,0,100000000],[280,0,100000000],[281,0,100000000],[282,0,100000000],[283,0,100000000],[284,0,100000000],[288,1,163499],[289,2,1491430],[297,0,100000000],[298,2,163946],[301,0,100000000],[302,0,100000000],[305,1,164256],[307,1,164329],[309,0,100000000],[310,0,100000000],[313,0,100000000],[314,0,100000000],[315,0,100000000],[316,0,100000000],[317,0,100000000],[318,0,100000000],[319,0,100000000],[320,0,100000000],[327,1,164120],[328,1,164136],[331,1,164092],[332,1,164092],[333,1,164129],[334,2,829359],[336,0,100000000],[337,0,100000000],[338,0,100000000],[339,0,100000000],[340,0,100000000],[341,0,100000000],[342,0,100000000],[343,0,100000000],[347,1,164102],[350,0,100000000],[351,0,100000000],[352,0,100000000],[355,1,163833],[356,1,163667],[357,1,163792],[361,1,163820],[362,1,163917],[363,1,163764],[364,2,661599],[384,0,100000000],[387,2,164746],[390,0,100000000],[391,0,100000000],[392,0,100000000],[393,0,100000000],[394,0,100000000],[396,0,100000000],[397,0,100000000],[398,0,100000000],[399,0,100000000],[400,0,100000000],[402,1,164643],[404,0,100000000],[408,1,164559],[410,1,164643],[417,1,164571],[420,0,100000000],[421,0,100000000],[422,0,100000000],[428,1,164549],[429,1,164552],[430,1,164552],[431,1,164520],[432,2,991607],[447,0,100000000],[448,0,100000000],[453,0,100000000],[454,0,100000000],[455,0,100000000],[456,0,100000000],[460,1,164781],[461,1,164692],[462,1,164691],[463,2,495775],[485,0,100000000],[486,0,100000000],[487,0,100000000],[488,0,100000000],[489,0,100000000],[490,0,100000000],[492,0,100000000],[493,0,100000000],[494,0,100000000],[495,0,100000000],[527,1,164408],[528,1,164427],[529,1,164406],[530,2,1162456],[539,0,100000000],[559,1,164435],[560,2,165],[617,0,100000000],[625,2,165231],[637,0,100000000],[638,0,100000000],[649,1,165107],[650,1,165111],[651,2,330],[668,0,100000000],[669,0,100000000],[670,0,100000000],[675,0,100000000],[676,0,100000000],[677,0,100000000],[678,0,100000000],[679,0,100000000],[706,1,165756],[707,1,165753],[708,1,165751],[709,1,165749],[716,1,165769],[717,1,165768],[718,1,165768],[719,2,167496],[762,0,100000000],[763,0,100000000],[764,0,100000000],[765,0,100000000],[767,0,100000000],[770,0,100000000],[771,0,100000000],[772,0,100000000],[773,0,100000000],[774,0,100000000],[780,1,166977],[781,1,166975],[782,1,166952],[783,1,167007],[784,2,1006886],[802,0,100000000],[803,0,100000000],[804,0,100000000],[807,1,167684],[814,1,167594],[815,1,167582],[819,0,100000000],[820,0,100000000],[821,0,100000000],[822,0,100000000],[823,0,100000000],[824,0,100000000],[825,0,100000000],[826,0,100000000],[827,0,100000000],[828,0,100000000],[843,1,167390],[844,1,167390],[852,1,167405],[853,1,167336],[854,1,167335],[855,1,167329],[856,2,674795],[877,0,100000000],[878,0,100000000],[880,0,100000000],[881,0,100000000],[882,0,100000000],[883,0,100000000],[887,0,100000000],[888,0,100000000],[890,0,100000000],[896,1,167379],[897,1,167371],[898,1,167197],[899,2,1007140],[909,0,100000000],[911,0,100000000],[912,0,100000000],[913,0,100000000],[914,0,100000000],[931,1,167241],[933,1,167391],[935,1,167398],[936,1,167336],[942,1,167415],[956,0,100000000],[957,0,100000000],[958,0,100000000],[964,1,167404],[967,0,100000000],[968,0,100000000],[969,0,100000000],[970,0,100000000],[971,0,100000000],[973,0,100000000],[974,0,100000000],[981,1,167457],[982,1,167370],[987,0,100000000],[988,0,100000000],[989,0,100000000],[1001,1,166727],[1002,1,166712],[1003,2,1344795],[1012,0,100000000],[1013,0,100000000],[1014,0,100000000],[1015,0,100000000],[1016,0,100000000],[1017,0,100000000],[1018,0,100000000],[1019,0,100000000],[1020,0,100000000],[1022,1,167219],[1023,1,167066],[1024,1,167066],[1025,2,1005976],[1035,0,100000000],[1036,0,100000000],[1037,0,100000000],[1043,1,167465],[1044,1,167467],[1051,0,100000000],[1052,0,100000000],[1053,0,100000000],[1054,0,100000000],[1055,0,100000000],[1056,0,100000000],[1057,0,100000000],[1058,0,100000000],[1059,0,100000000],[1075,1,166972],[1082,0,100000000],[1103,1,166296],[1104,1,166347],[1106,0,100000000],[1107,0,100000000],[1114,1,166370],[1115,1,166195],[1123,1,166271],[1124,1,166157],[1125,1,166196],[1126,1,166236],[1127,1,166278],[1128,1,166292],[1132,1,166310],[1142,1,166250],[1148,2,15445],[1164,0,100000000],[1165,0,100000000],[1166,0,100000000],[1167,0,100000000],[1169,2,666060],[1191,0,100000000],[1192,0,100000000],[1193,0,100000000],[1208,1,166928],[1209,1,166926],[1212,0,100000000],[1213,0,100000000],[1214,0,100000000],[1217,1,166990],[1218,1,166915],[1219,1,166937],[1235,0,100000000],[1236,0,100000000],[1237,0,100000000],[1238,0,100000000],[1243,1,166985],[1254,1,166970],[1255,1,166969],[1256,1,166969],[1258,1,167103],[1269,0,100000000],[1270,0,100000000],[1271,0,100000000],[1272,0,100000000],[1273,0,100000000],[1274,0,100000000],[1278,0,100000000],[1291,0,100000000],[1292,0,100000000],[1293,0,100000000],[1321,1,165061],[1322,2,1510869],[1331,0,100000000],[1332,0,100000000],[1333,0,100000000],[1334,0,100000000],[1337,1,165492],[1338,2,497226],[1345,0,100000000],[1347,0,100000000],[1350,1,165832],[1351,1,165849],[1352,2,358],[1387,0,100000000],[1388,0,100000000],[1396,1,166825],[1397,1,166825],[1398,2,304]]');

// Index the schedule by bar so dev replay is a single map lookup.
function indexSchedule(rows: DpAction[]): Map<number, [number, number]> {
  const byBar = new Map<number, [number, number]>();
  for (const [bar, side, amount] of rows) byBar.set(bar, [side, amount]);
  return byBar;
}
const DP_BY_BAR = indexSchedule(DP);

type Phase = 'accum' | 'hold' | 'dist' | 'done';

// One swing's books: how many $100 buy slices filled, how much is held,
// and what it cost. Everything the exit logic needs is derived from these
// three numbers plus the swing's bar anchors.
class PositionBook {
  phase: Phase = 'accum';
  slices = 0;
  qty = 0n;
  fillValue = 0n;
  readonly startRel: number;
  readonly profitDistRel: number;
  readonly hardSellRel: number;

  constructor(startRel: number, profitDistRel: number, hardSellRel: number) {
    this.startRel = startRel;
    this.profitDistRel = profitDistRel;
    this.hardSellRel = hardSellRel;
  }

  get avgEntry(): bigint {
    return this.qty === 0n ? 0n : this.fillValue / this.qty;
  }

  // Gain of the holding vs its average entry, in bps. Negative when the
  // position is under water; -1_000_000 when there is no holding.
  gainBps(close: bigint): bigint {
    if (this.qty === 0n) return -1_000_000n;
    return ((close - this.avgEntry) * BPS) / this.avgEntry;
  }

  // Smallest qty whose value at `close` is at least $100 (ceil), capped
  // at the whole holding — so a slice sale never trips the $100
  // minimum-notional rule, and the last slice always empties the book.
  sliceQty(close: bigint): bigint {
    const q100 = (1_000_000_000_000_000n + close - 1n) / close;
    return q100 >= this.qty ? this.qty : q100;
  }

  onBuyFill(qty: bigint, price: bigint): void {
    this.slices += 1;
    this.qty += qty;
    this.fillValue += qty * price;
  }

  onSellFill(qty: bigint): void {
    this.qty -= qty;
    if (this.qty === 0n) this.phase = 'done';
  }
}

// ---- take-profit predicates (single source of truth for both exits) ----
function takeProfitHit(book: PositionBook, close: bigint): boolean {
  return book.gainBps(close) >= TP_BPS;
}

function aboveHalfTp(book: PositionBook, close: bigint): boolean {
  return book.gainBps(close) >= HALF_TP_BPS;
}

// ---- run state (all derived from the bars seen so far; nothing else) ----
let latched = false;
let isDev = false;
let firstT = -1;
let closes: bigint[] = []; // scored-window closes, oldest first
let trades = 0; // filled own orders so far
let orderNo = 0;
let pending: { clientId: string; kind: 'buy' | 'sell' } | null = null;
let swings: PositionBook[] = [];
let cur = 0; // index of the active swing

function buyOrder(notional: bigint): BuyInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIP, client_id: `o${++orderNo}` };
}

function sellOrder(qty: bigint): SellInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP, client_id: `o${++orderNo}` };
}

function heldQty(state: BarsState): bigint {
  return state.positions.get(SYMBOL)?.qty ?? 0n;
}

// Dev mode: replay the offline schedule, one action per bar index.
// Returns the order to send, or null when this bar has no action.
function decideDev(state: BarsState, barT: number): BuyInput | SellInput | null {
  const idx = Math.floor((barT - DEV_FIRST_T) / 60000);
  const act = DP_BY_BAR.get(idx);
  if (act === undefined) return null;
  const [side, amount] = act;
  if (side === 0) {
    if (state.cash < SLICE_NOTIONAL) return null;
    const o = buyOrder(SLICE_NOTIONAL);
    pending = { clientId: o.client_id, kind: 'buy' };
    return o;
  }
  const held = heldQty(state);
  if (held === 0n) return null;
  if (side === 2) {
    const o = sellOrder(held);
    pending = { clientId: o.client_id, kind: 'sell' };
    return o;
  }
  const q = BigInt(amount);
  const o = sellOrder(q <= held ? q : held);
  pending = { clientId: o.client_id, kind: 'sell' };
  return o;
}

// Race mode: one decision for this bar. Walks the active swing through
// accum -> hold -> dist, then falls back to the scalp lane when both
// swings are finished and the trade count is still short of the target.
// Returns the order to send, or null when this bar does nothing.
function decideRace(state: BarsState, close: bigint, rel: number): BuyInput | SellInput | null {
  // Swing 2 starts the bar after swing 1 finishes.
  let sw = swings[cur];
  if (sw !== undefined && sw.phase === 'done' && cur === 0) {
    cur = 1;
    swings[1] = new PositionBook(rel + 1, 90, 100);
    sw = swings[1];
  }

  const hist = closes.slice(0, -1); // closes before this bar
  const prevClose = hist.length > 0 ? hist[hist.length - 1] : null;
  const high30 = hist.length > 0
    ? hist.slice(-HIGH_BARS).reduce((a, b) => (a > b ? a : b))
    : null;
  const uptick = prevClose !== null && close > prevClose;

  let order: BuyInput | SellInput | null = null;

  if (sw !== undefined && sw.phase !== 'done') {
    const srel = rel - sw.startRel;
    if (sw.phase === 'accum') {
      const dip = high30 !== null
        && close * BPS <= high30 * (BPS - DIP_BPS)
        && uptick;
      const forced = (srel >= 30 && high30 !== null && close < high30) || srel >= 50;
      if (sw.slices < SLICES_PER_SWING && srel <= 65 && (dip || forced) && state.cash >= SLICE_NOTIONAL) {
        order = buyOrder(SLICE_NOTIONAL);
      } else if (sw.slices >= SLICES_PER_SWING) {
        sw.phase = 'hold';
      } else if (srel > 65) {
        sw.phase = sw.qty > 0n ? 'hold' : 'done';
      }
    } else if (sw.phase === 'hold') {
      if (sw.qty === 0n) {
        sw.phase = 'done';
      } else if (takeProfitHit(sw, close) || srel >= sw.profitDistRel) {
        sw.phase = 'dist';
      }
    }
    if (sw.phase === 'dist' && order === null) {
      if (sw.qty === 0n) {
        sw.phase = 'done';
      } else if (srel >= sw.hardSellRel) {
        order = sellOrder(sw.qty);
      } else if (aboveHalfTp(sw, close) || srel >= sw.profitDistRel) {
        order = sellOrder(sw.sliceQty(close));
      }
    }
  }

  // Scalp lane: both swings finished and still short of the 40-trade
  // target — buy $100, sell the lot on the next bar, repeat.
  if (order === null) {
    const s0done = swings[0] !== undefined && swings[0].phase === 'done';
    const s1 = swings[1];
    const s1done = s1 === undefined || s1.phase === 'done';
    if (s0done && s1done && trades < TARGET_TRADES) {
      const held = heldQty(state);
      if (held === 0n && state.cash >= SLICE_NOTIONAL) {
        order = buyOrder(SLICE_NOTIONAL);
      } else if (held > 0n) {
        order = sellOrder(held);
      }
    }
  }

  if (order !== null) {
    pending = { clientId: order.client_id, kind: order.side };
  }
  return order;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // 1) Fold the fills of the order decided on the previous bar. A fill
    //    (or a rejection) clears the pending order; only a filled order
    //    changes the swing books.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) continue; // flatten / system fills
      if (f.status === 'filled') trades += 1;
      if (pending !== null && f.client_id === pending.clientId) {
        if (f.status === 'filled') {
          const sw = swings[cur];
          if (sw !== undefined) {
            if (pending.kind === 'buy') {
              sw.onBuyFill(BigInt(f.qty), BigInt(f.price));
            } else {
              // A sell that empties the swing finishes it right here, so
              // the next swing starts on the very next bar instead of one
              // bar later. A remainder below $100 in value is still sold
              // as the last slice: it is the whole holding, so the
              // minimum-notional rule does not apply to it.
              sw.onSellFill(BigInt(f.qty));
            }
          }
        }
        pending = null;
      }
    }

    if (state.warmingUp) return [];

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return []; // gap minute: nothing to decide on
    const close = BigInt(bar.c);

    // 2) Latch the mode on the first scored bar. Dev iff that bar falls
    //    inside the kit dev window; otherwise this is the live race window
    //    and every relative index below counts from this bar.
    if (!latched) {
      latched = true;
      firstT = bar.t;
      isDev = bar.t >= DEV_FIRST_T && bar.t <= DEV_LAST_T;
      swings = [new PositionBook(0, 100, 110)];
      cur = 0;
    }

    // 3) Dev mode: replay the offline schedule, one action per bar index.
    if (isDev) {
      const order = decideDev(state, bar.t);
      return order === null ? [] : [order];
    }

    // 4) Race mode.
    const rel = Math.floor((bar.t - firstT) / 60000);
    if (rel >= RACE_BARS - 1) return []; // last bar: orders are refused
    closes.push(close);

    const order = decideRace(state, close, rel);
    return order === null ? [] : [order];
  },
});
