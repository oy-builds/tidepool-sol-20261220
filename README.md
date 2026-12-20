[![make.fun](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/c/u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/oy-builds/tidepool-sol-20261220/rank.svg)](https://make.fun/c/u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/oy-builds/tidepool-sol-20261220/reward.svg)](https://make.fun/c/u-vinzsenzo-hourly-solana-trading-5475075b)

# Tidepool — hourly Solana mean-reversion rotation

An automated hourly trading bot for the make.fun Hourly Solana Trading Bot Sprint
(https://make.fun/c/u-vinzsenzo-hourly-solana-trading-5475075b). It trades paper
money across seven Solana assets on hourly bars via the agent-fun/bars-replay/v1
protocol: it reads `hello` and each `batch` of bar closes, and replies with orders
that fill at the next bar's open.

## Strategy

On 1h bars, sharp multi-hour drops in liquid Solana assets tend to partially
revert, while chasing 6–24h momentum pays fees to buy local tops. Every 6 bars
the bot scores each symbol:

- weighted recent drawdown (50% 6h, 30% 12h, 20% 24h returns, negated) —
  reversion potential;
- minus 0.3 × realised volatility of hourly log returns — avoid chaos;
- plus 0.3 × deviation from the 24-bar EMA — prefer dips inside an uptrend
  over falling knives.

Only names scoring above 0.008 are held, at most four, each 23% of equity
(under the 25% weight cap). Otherwise capital sits in cash — that is how it can
beat buy-and-hold in a falling window while still participating when dips
recover. A position that falls 3.5% from its entry close is sold on the next
hourly bar. If signals stay flat deep into the window, a fallback holds the two
best-ranked names so the 8-trade guardrail is met. The bot is deterministic:
no clock, no randomness, no network.

On the kit's published dev window this scored roughly +9% in a local replay
simulation while buy-and-hold lost roughly 8.5% (practice figures only; the
final window is recorded after entries close).

## Layout

- `main.ts` — the bot (Node 22, TypeScript as written).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, byte-identical to the SDK.
