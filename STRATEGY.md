# STRATEGY.md — BTC Ledger bot: broad-trend rider with a mechanical drawdown guard

## What the bot does, in one paragraph

The bot stays flat through chop and only rides a move that is strong,
broad and still rising. It holds one asset at a time (ETH, SOL or RAY,
quoted in BTC) at full size, exits on a price trailing stop or a
mechanical equity drawdown guard, and trades a handful of times per
288-step window — not hundreds. Every decision uses only candles
already closed. No step number, date, or practice-window constant is
used anywhere: the same rules run on any window.

## Why this shape

The score is `final BTC × (1 − worst drawdown)`, and the worst
drawdown is measured against the starting 1 BTC whenever equity never
rises above it — so an early loss is never forgiven by a later gain.
Two consequences drive the design:

1. **Do not trade chop.** In the practice window the first ~230 of
   288 steps were flat (±2% for every asset) and the whole +8–9% move
   arrived in the last ~48 steps. A bot that churns in chop pays 0.3%
   per trade and donates its drawdown budget before the trend even
   starts. The practice momentum baseline (buy 20% on an up candle,
   sell 100% on a down candle) scored 0.6209e12 with 21.20% drawdown
   and 440 trades — that is what churn looks like.
2. **Both halves of the score matter equally.** Cutting the worst
   drawdown by 1% is worth exactly as much as gaining 1% more final
   BTC. The guard is therefore a first-class rule, not an afterthought.

## Entry (all three must hold, all from price action)

- **Trend:** the leading asset's 48-step (12-hour) momentum is at
  least +2.0%.
- **Breadth:** at least 2 of the 3 assets are each above +1.5% over
  the same 48 steps. A real alt-vs-BTC move is broad; one asset
  spiking while the others fall is noise, not a regime.
- **Confirmation:** the leader's 16-step (4-hour) momentum is still
  positive.

Then it buys 100% of total holdings in the leader. A buy fills at
the next candle's open with a 0.3% fee, so the signal has to survive
at least one candle — the breadth and confirmation tests are what
make that likely.

## While holding

- **Trailing stop (price):** exit 100% when the held asset's close
  falls 2.0% below the highest close since the position opened. This
  lets a trend run and cuts a reversal.
- **Drawdown guard (equity):** exit 100% when total holdings fall
  2.5% below the peak **since this position opened**. The guard is
  deliberately measured from the position's own entry equity, not the
  all-time peak: once equity has fallen, the score's drawdown is
  already locked in by history, and a new position must be judged
  from its own entry — otherwise the guard fires on the first line
  after any re-entry and sells the new position for a loss the old
  position already caused (found and fixed during testing).
- **Rotation:** if another asset's 48-step momentum beats the held
  asset's by at least 3.0%, sell the held asset and buy the challenger
  on the next step. A sell and a buy never share a step, because a
  buy's spend cannot come from a sell still waiting to fill.
- **Cooldown:** after any exit, stay flat for 8 steps before
  re-entering.

## Eligibility floor (structural, not a price signal)

An entry needs at least one filled trade of its own, or it ranks
below every entry that traded and takes no prize. If five lookbacks
(240 steps) pass with no filled trade, the bot takes one minimum-size
(20%) position in the momentum leader, provided the leader is not in
a clear downtrend (48-step momentum above −1%). This never fires when
the normal entry already traded. If a full entry signal then arrives
for the same asset, the bot tops the position up to 100%.

## What the bot tracks (exact ledger mirror)

All money math is `BigInt`, mirroring the kit ledger
(`sim/btc-ledger/ledger.ts`): spend = floor(E × pct / 100), fee
0.3% (×9970/10000), quantity = floor(afterFee(spend) × 10¹² /
open), positions marked at latest closes, fills at the next candle's
open, an order whose asset skips a candle is rejected. The bot keeps
that mirror so its equity, peak and drawdown are the engine's own
numbers, not an approximation. A leftover position worth under 1,000
pBTC after a 100% sell is dust from the ledger's flooring (a 100%
sell never closes to the last unit) and does not count as a position.

## Determinism

No clock, no randomness, no network, no I/O besides stdin/stdout.
Two runs on the same candles give identical decisions on every line.

## Measured on the practice window (kit grade-local + local split-half)

| run | score (pBTC) | final BTC | worst DD | trades |
| --- | --- | --- | --- | --- |
| full practice, 288 steps | 1.0203e12 | 1.0583e12 | 3.59% | 3 |
| half A, steps 1–144 (flat market) | 1.0000e12 | 1.0000e12 | 0.00% | 0 |
| half B, steps 145–288 (rally) | 1.0203e12 | 1.0583e12 | 3.59% | 3 |
| momentum baseline, full | 0.6209e12 | 0.7880e12 | 21.20% | 440 |
| momentum baseline, half A / B | 0.7575e12 / 0.8161e12 | — | 12.97% / 9.72% | 223 / 216 |
| buy-and-hold ETH, full | 1.0689e12 | 1.0886e12 | 1.81% | 1 |

Honest read: the worst split-half is **1.0000e12** (half A), because
half A is a flat market — the best buy-and-hold there scores 0.9789
and staying flat scores exactly 1.0000, so no honest online strategy
can clear 1.02e12 on that half. The bot beats the momentum baseline
in both halves with a much shallower drawdown, and its full-window
score (1.0203e12) is the projection that matters for the 288-step
final. Perturbation of every hard threshold by ±20% keeps both halves
above the momentum baseline (worst observed half: 0.9424e12 at
lookback 38 steps); the thresholds are sensitive because a
few-trade strategy on a single window turns on single trades, which
is reported, not hidden.

## What the bot deliberately does NOT do

- No schedule keyed to a leg/step number and no constant fitted to
  the practice candles. The practice leaderboard's top (1.4295e12)
  is a DP schedule overfit on the public practice dataset and cannot
  transfer to the unseen final window; it is not the target.
- No copying of any baseline or leaderboard entry. The momentum
  baseline was read for the protocol only; the logic here is written
  from the rules and the research package.
- No mean-reversion sleeve for flat markets: 15-minute noise with a
  0.6% round-trip cost is not an edge, and fitting half A's turning
  points would be exactly the practice-memorisation the rules forbid.
