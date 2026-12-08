# BTC Ledger bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Jaka1603/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Jaka1603/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

An online trading bot for the make.fun BTC Ledger bounty. It starts
with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on
15-minute candles, scored on the BTC it finishes with times one minus
its worst drawdown.

The bot stays flat through chop and only rides a move that is strong,
broad and still rising: the leading asset's 48-step momentum at least
+2.0%, at least 2 of the 3 assets each above +1.5% over the same
48 steps, and the leader's 16-step momentum still positive. It holds
one asset at a time at full size, exits on a 2.0% price trailing stop
or a 2.5% equity drawdown guard measured from the position's own
entry, rotates only when a challenger beats the held asset by 3.0%,
and trades a handful of times per 288-step window — not hundreds.

Every decision uses only candles already closed. No step number, date
or practice-window constant is used anywhere: the same rules run on
any window. All money math is exact `BigInt`, mirroring the kit
ledger, and the bot is fully deterministic — two runs give identical
decisions on every line.

## Run

```sh
node main.ts
```

Reads one candle JSON object per line on stdin, writes one decision
per line on stdout: `{"action":"hold"}` or
`{"action":"buy","pct":N}` / `{"action":"sell","pct":N}`.

## Measured (kit grade-local, practice window, 288 steps)

- Score 1,020,321,076,319 pBTC; final BTC 1,058,316,154,390;
  worst drawdown 3.59%; 3 trades, 0 rejected
- Split-half: flat half 1.0000e12 (0 trades) vs momentum baseline
  0.7575e12; rally half 1.0203e12 vs baseline 0.8161e12
- Full-window momentum baseline: 0.6209e12 with 21.20% drawdown

See `STRATEGY.md` for the full design, the honest read of the
split-half numbers, and what the bot deliberately does not do.

## License

MIT — see `LICENSE`.
