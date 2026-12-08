// BTC Ledger bot: online cross-sectional trend rider with a mechanical
// drawdown guard. It reads one 15-minute candle per line (ETH, SOL, RAY
// quoted in BTC), answers one decision per line, and never looks ahead:
// every decision uses only candles already closed. No step index, date,
// or practice-window constant is used anywhere: the same rules run on
// any 288-step window.
//
// Idea, in one paragraph: the score is final BTC times (1 - worst
// drawdown), so both halves matter equally, and the worst drawdown is
// measured against the starting 1 BTC whenever equity never rises
// above it — an early loss is never forgiven by a later gain. The bot
// therefore stays flat through chop and only rides a move that is
// strong, broad and still rising (48-step cross-sectional momentum,
// a breadth test across the three assets, 16-step confirmation),
// holds one asset at a time at full size so fees stay small, rotates
// only when another asset is clearly stronger, and exits on a price
// trailing stop or a mechanical equity drawdown guard measured from
// the position's own entry equity. It trades a handful of times per window, not hundreds: each trade costs 0.3%
// and fills at the next candle's open.
//
// Exactness: all money math is BigInt, mirroring the kit ledger
// (sim/btc-ledger/ledger.ts): spend = floor(E * pct / 100), fee 0.3%
// (x9970/10000), qty = floor(afterFee(spend) * 1e12 / open), positions
// marked at latest closes, fills at the next candle's open, an order
// whose asset skips a candle is rejected. The bot keeps that mirror so
// its equity, peak and drawdown are the engine's own numbers, not an
// approximation. Fully deterministic: no clock, no randomness, no I/O
// besides stdin/stdout.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line in,
// one JSON decision per line out:
//   {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
// N a whole number 20..100. Unreadable lines are answered hold.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = 1_000_000_000_000n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

// ---- Tunable thresholds (millionths: 10_000 = 1.00%) ----
// Lookbacks in steps (15 minutes each): 48 steps = 12 hours of trend,
// 16 steps = 4 hours of confirmation. A trend that matters here lasts
// hours, not candles: the practice window's whole +8% move arrived in
// its last two days' worth of steps, so the lookback must be long
// enough to see a regime, not a wiggle.
const LOOKBACK = 48;
const SHORT_LOOKBACK = 16;
// Enter only when the leader gained at least this over LOOKBACK.
const ENTRY_MIN = 20_000;
// Breadth: at least this many assets must each be above BREADTH_MIN
// over LOOKBACK. A real alt-vs-BTC move is broad; a single asset
// spiking while the others fall is noise, not a regime.
const BREADTH_COUNT = 2;
const BREADTH_MIN = 15_000;
// Trailing stop: exit when the held asset's close falls this far below
// the highest close since entry. Lets a trend run, cuts a reversal.
const TRAIL_DROP = 20_000;
// Rotate only when the challenger beats the held asset by this much
// over LOOKBACK. Rotations cost a round trip, so the bar is high.
const ROTATE_MARGIN = 30_000;
// Exit everything when equity falls this far below its running peak.
const GUARD_DROP = 25_000;
// Steps to stay flat after an exit before re-entering.
const COOLDOWN_STEPS = 8;
// Eligibility floor: an entry needs at least one filled trade of its
// own, or it ranks below every entry that traded and takes no prize.
// If five lookbacks have passed with no filled trade, the bot takes
// one minimum-size (20%) position in the momentum leader instead of
// risking a zero-trade window. This is a structural rule about the
// competition's 288-step window, not a price level: it never fires
// when the normal entry already traded, and it buys the leader only
// when the leader is not in a clear downtrend.
const INSURANCE_AFTER = 5 * LOOKBACK;
const INSURANCE_PCT = 20;
const INSURANCE_FLOOR = -10_000;
// Position size on entry: the whole of total holdings.
const BUY_PCT = 100;
const SELL_PCT = 100;
// A leftover position worth less than this is dust from the ledger's
// flooring (sell 100% never closes to the last unit); it is not a
// position and never blocks a re-entry.
const DUST_PBTC = 1_000n;

const HOLD = '{"action":"hold"}\n';
const afterFee = (x) => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty, price) => (qty * price) / PBTC;

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r"
 * stays inside its line (the replay never sends one), an empty line is a
 * line, and a last line with no newline is yielded too. Each is answered
 * before the next is read on.
 */
async function* stdinLines() {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

// ---- Ledger mirror: the bot's own books, kept exactly as the engine
// keeps them, so every decision is priced on true holdings. ----
const btc = { balance: START_PBTC };
const qty = new Map();
const latest = new Map();
const pending = new Map();
const closes = new Map();
// Filled orders of the bot's own (the closing sale at the end is none).
let filledTrades = 0;

for (const a of ['ETH', 'SOL', 'RAY']) {
  qty.set(a, 0n);
  latest.set(a, 0n);
  pending.set(a, null);
  closes.set(a, []);
}

/** Total holdings E: BTC balance plus every position at latest close. */
function equity() {
  let e = btc.balance;
  for (const [a, q] of qty) {
    if (q > 0n) e += valueOf(q, latest.get(a));
  }
  return e;
}

/**
 * Apply the fill of this asset's pending order, if any, at this line's
 * open. A pending order fills only when this candle is the very next
 * step after the decision; a later candle means the asset skipped a
 * step and the engine rejected the order (no_candle).
 */
function applyFill(asset, t, open) {
  const p = pending.get(asset);
  if (p === null) return;
  pending.set(asset, null);
  if (t !== p.t + STEP_MS) return;
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return;
    btc.balance -= p.amount;
    qty.set(asset, qty.get(asset) + q);
    filledTrades += 1;
  } else {
    const gross = valueOf(p.amount, open);
    btc.balance += afterFee(gross);
    qty.set(asset, qty.get(asset) - p.amount);
    filledTrades += 1;
  }
}

/**
 * Momentum of one asset over `back` steps, in millionths of the price
 * back then: 10_000 = +1.00%. Returns null while history is too short.
 */
function momentum(asset, back) {
  const hist = closes.get(asset);
  const n = hist.length;
  if (n <= back) return null;
  const now = hist[n - 1];
  const then = hist[n - 1 - back];
  return Number(((now - then) * 1_000_000n) / then);
}

// ---- Decision state (price action only, no step or date anywhere). ----
// What the bot holds is read off its own books (qty > 0), never off a
// flag set at decision time: a buy rejected at its fill (zero quantity,
// a skipped candle) leaves the books flat, so the bot cannot believe
// it holds what the engine never gave it.
let stepCount = 0;
let lastStepT = -1;
let coolUntilStep = -1;
let wantBuy = null;
// The drawdown guard is measured against the peak since the CURRENT
// position opened, not the all-time peak: the score's drawdown is
// already locked in by history once equity has fallen, and a new
// position must be judged from its own entry equity — otherwise the
// guard fires on the first line after any re-entry, selling the new
// position for a loss the old position already caused.
let guardPeak = START_PBTC;

/** The one asset currently held, or null when flat. Dust left over
 * from the ledger's flooring (a sell of 100% never closes to the last
 * unit) does not count as a position. */
function held() {
  for (const a of ['ETH', 'SOL', 'RAY']) {
    if (valueOf(qty.get(a), latest.get(a)) > DUST_PBTC) return a;
  }
  return null;
}

/** Highest close of the held asset since the current position opened. */
let entryPeakClose = 0n;

function buy(asset, e, pct = BUY_PCT) {
  const spend = (e * BigInt(pct)) / 100n;
  const waiting = [...pending.values()].reduce(
    (s, p) => (p !== null && p.side === 'buy' ? s + p.amount : s),
    0n,
  );
  if (spend > btc.balance - waiting) return HOLD;
  pending.set(asset, { side: 'buy', amount: spend, t: lastStepT });
  return `{"action":"buy","pct":${pct}}\n`;
}

function sellAll(asset, e) {
  const left = qty.get(asset);
  if (left <= 0n || valueOf(left, latest.get(asset)) <= DUST_PBTC) return HOLD;
  const want = (e * BigInt(SELL_PCT)) / 100n;
  let q = (want * PBTC) / latest.get(asset);
  if (q >= left) q = left;
  if (q === 0n) return HOLD;
  const selling = [...pending.values()].reduce(
    (s, p) => (p !== null && p.side === 'sell' && p.asset === asset ? s + p.amount : s),
    0n,
  );
  if (left - selling <= 0n) return HOLD;
  pending.set(asset, { side: 'sell', amount: q, asset, t: lastStepT });
  return `{"action":"sell","pct":${SELL_PCT}}\n`;
}

/**
 * The decision for one candle line. The order of checks is the
 * strategy: guard first (protect the score's drawdown half), then
 * trailing stop / rotation, then entry. A sell and a buy never share a
 * step: the buy waits until the sell has filled, because a buy's
 * spend cannot come from a sell still waiting to fill.
 */
function decide(line) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !['ETH', 'SOL', 'RAY'].includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  if (t !== lastStepT) {
    lastStepT = t;
    stepCount += 1;
  }
  applyFill(asset, t, o);
  latest.set(asset, k);
  closes.get(asset).push(k);
  const e = equity();
  const heldAsset = held();
  if (heldAsset === asset) {
    if (k > entryPeakClose) entryPeakClose = k;
    if (e > guardPeak) guardPeak = e;
  } else if (heldAsset === null) {
    entryPeakClose = 0n;
    guardPeak = e;
  }

  // 1. Drawdown guard: equity fell GUARD_DROP below the peak since
  // this position opened. It can only act on the held asset's own
  // line (one decision per line, for that line's asset); the held
  // asset's line arrives within the same step, so the delay is at
  // most two lines. Exit the whole position now; the fill lands at
  // the next open.
  if (heldAsset !== null && heldAsset === asset) {
    const drop = Number(((guardPeak - e) * 1_000_000n) / guardPeak);
    if (drop >= GUARD_DROP) {
      const out = sellAll(asset, e);
      if (out !== HOLD) {
        coolUntilStep = stepCount + COOLDOWN_STEPS;
        wantBuy = null;
        return out;
      }
    }
  }

  // 2. Trailing stop and rotation, only on the held asset's own line.
  if (heldAsset === asset) {
    // Trailing stop on price: the position's peak close is the
    // reference, so a pullback of TRAIL_DROP ends the ride even while
    // the longer momentum still reads positive.
    if (entryPeakClose > 0n) {
      const trail = Number(((entryPeakClose - k) * 1_000_000n) / entryPeakClose);
      if (trail >= TRAIL_DROP) {
        const out = sellAll(asset, e);
        if (out !== HOLD) {
          coolUntilStep = stepCount + COOLDOWN_STEPS;
          wantBuy = null;
        }
        return out;
      }
    }
    const heldMom = momentum(asset, LOOKBACK);
    let best = null;
    let bestMom = -Infinity;
    let broad = 0;
    for (const a of ['ETH', 'SOL', 'RAY']) {
      const m = momentum(a, LOOKBACK);
      if (m === null) continue;
      if (m >= BREADTH_MIN) broad += 1;
      if (m > bestMom) {
        bestMom = m;
        best = a;
      }
    }
    if (best !== null && best !== asset && heldMom !== null && bestMom - heldMom >= ROTATE_MARGIN) {
      const out = sellAll(asset, e);
      if (out !== HOLD) wantBuy = best;
      return out;
    }
    // Top-up: the position opened small (the eligibility trade below)
    // and a full entry signal has now arrived for the same asset.
    // Fill the rest of the position instead of sitting on 20%.
    if (best === asset && bestMom >= ENTRY_MIN && broad >= BREADTH_COUNT) {
      const share = Number((valueOf(qty.get(asset), latest.get(asset)) * 100n) / e);
      if (share < 50) {
        const shortMom = momentum(asset, SHORT_LOOKBACK);
        if (shortMom !== null && shortMom > 0) {
          return buy(asset, e, 100 - share);
        }
      }
    }
    return HOLD;
  }

  // 3. Entry: flat and not cooling down. Three conditions, all from
  // price action: the leader's long momentum clears ENTRY_MIN, the
  // move is broad (BREADTH_COUNT assets above BREADTH_MIN), and the
  // leader is still rising on the short horizon. A flat or falling
  // market is left alone rather than churned.
  if (heldAsset === null && stepCount > coolUntilStep) {
    let best = null;
    let bestMom = -Infinity;
    let broad = 0;
    for (const a of ['ETH', 'SOL', 'RAY']) {
      const m = momentum(a, LOOKBACK);
      if (m === null) continue;
      if (m >= BREADTH_MIN) broad += 1;
      if (m > bestMom) {
        bestMom = m;
        best = a;
      }
    }
    if (best !== null && bestMom >= ENTRY_MIN && broad >= BREADTH_COUNT) {
      if (wantBuy !== null && wantBuy !== best) wantBuy = null;
      if (asset === best) {
        const shortMom = momentum(best, SHORT_LOOKBACK);
        if (shortMom !== null && shortMom > 0) {
          wantBuy = null;
          return buy(asset, e);
        }
      }
    }
    // Eligibility floor: no filled trade yet and the window is
    // nearly over. Take the minimum-size position in the leader so
    // the entry counts as a trading entry at all.
    if (filledTrades === 0 && stepCount >= INSURANCE_AFTER) {
      if (best !== null && bestMom > INSURANCE_FLOOR && asset === best) {
        return buy(asset, e, INSURANCE_PCT);
      }
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  const out = decide(line);
  if (!process.stdout.write(out)) {
    await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
}
