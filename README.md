# TailCheck — Solana long-tail token pre-trade risk checker

Paste a Solana mint address, get an explainable 0–100 safety score in
seconds: total liquidity, largest-pool share, pool age, top-10 holder
concentration, mint/freeze authority, developer holding, 24h sell
pressure, 24h drawdown, holder count, and volume/liquidity turnover.
Every deduction is listed with the observed value and the rule that
fired. One-line verdict: **OK to trade / Small size only / Stay away**.
Then enter your planned order size: TailCheck estimates the execution
cost of that size against the deepest pool (price impact, dollar cost
vs spot, and the largest order that keeps impact ≤1% / ≤3%), because a
"safe" token you cannot exit at your size is not safe for you.

Built for the Superteam "Long Tail: CoinGecko API Hackathon" (Trading
track). Read-only: no trading, no wallet connection, no return promises.

## Setup

Requires Node.js ≥ 20. No dependencies, no build step.

```bash
cp .env.example .env   # put your CoinGecko key in .env (never commit it)
npm start              # http://localhost:3000
npm test               # scoring-engine unit tests (synthetic fixtures)
```

Environment:

| Variable | Meaning |
|---|---|
| `COINGECKO_API_KEY` | Your CoinGecko API key. Empty = keyless GeckoTerminal fallback (same JSON shapes, strict rate limit, labeled in the UI). |
| `COINGECKO_PLAN` | `analyst` (default, pro-api host) or `demo` (free demo key host). |
| `PORT` | HTTP port, default 3000. |

Deploy anywhere that runs Node (VPS, Render, Railway, Fly.io…): set the
two env vars and run `npm start`. The key stays server-side; the browser
only talks to `/api/check`.

## How CoinGecko data is used

All market/security data comes from CoinGecko's onchain (GeckoTerminal)
API on network `solana` (Analyst plan: `pro-api.coingecko.com/api/v3`,
Demo plan: `api.coingecko.com/api/v3`; with no key configured the same
paths minus the `/onchain` prefix are read from the keyless
GeckoTerminal API, `api.geckoterminal.com/api/v2`):

| Endpoint | What it powers |
|---|---|
| `GET /onchain/networks/solana/tokens/{address}` | Name/symbol/image, price, FDV, market cap, total reserve, 24h volume |
| `GET /onchain/networks/solana/tokens/{address}/info` | GT Score + verified flag (cross-check), holder count + top-10 distribution, mint/freeze authority, honeypot flag, developer holding % |
| `GET /onchain/networks/solana/tokens/{address}/pools?page=N` | Per-pool liquidity, pool age, 24h buys/sells, volume, price change, DEX and base/quote token relationships (up to 3 pages × 20 pools) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=24` | 24h peak-to-trough drawdown on the deepest base pool |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Analyst plan only: exact top-holder enrichment (optional, non-fatal if unavailable) |

The browser only calls TailCheck's own endpoint, which returns the
normalized snapshot, the scored result, and the execution estimate:

```bash
curl 'http://localhost:3000/api/check?address=6SjiDj8z9BrMdUCiYAYbJ4pqGM2ofpgWpKd8fuTG1qu8&size=100'
```

Abbreviated real response (measured 2026-12-14; live values change):

```json
{
  "snapshot": { "source": "CoinGecko Analyst API", "address": "6Sji…uqu8",
                "token": { "name": "Justice For Poppy", "symbol": "Poppy" } },
  "result": {
    "score": 30,
    "verdict": { "band": "avoid", "label": "Stay away", "zh": "别碰" },
    "items": [
      { "id": "liquidity", "label": "Total liquidity", "observed": "$23,358",
        "deduction": 25, "status": "deduct" }
    ]
  },
  "execution": { "available": true, "poolName": "Poppy / SOL",
                 "poolReserveUsd": 42568.36, "orderUsd": 100,
                 "chosen": { "impactPct": 0.468, "costUsd": 0.47, "band": "clean" },
                 "maxOrderUsd": { "impact1Pct": 214.99, "impact3Pct": 658.27 } }
}
```

The scoring engine (`src/scoring.js`) is deterministic and auditable:
start at 100, deduct per published rule, list every deduction with its
observed value. CoinGecko's own GT Score is shown as a cross-check but
deliberately not scored, to avoid double-counting a black box. Missing
data is reported as "no data" — never silently passed.

Data attribution is shown in the page footer, per CoinGecko requirements.

## How Solana integration works

TailCheck is Solana-native by design: it reads mint-level security state
(mint authority, freeze authority, holder distribution) and DEX pool
state (Raydium/Orca/Meteora/pump.fun pools as indexed by CoinGecko)
for any SPL token mint address. It is strictly read-only — it never
connects a wallet, signs, or trades.

### Preset demo cases

The three preset buttons run the exact same code path as a pasted
address. Scores below are a measured snapshot from 2026-12-14 (Analyst
API, $100 order size) — they are live data and will drift, which is
the point of the tool:

| Case | Mint | Demonstrates | Score on 2026-12-14 |
|---|---|---|---|
| BONK — established | `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | Established memecoin: deep total liquidity, only mild deductions (liquidity/market cap, top-10 share) | 89 · OK to trade |
| JUP — established | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | Established infrastructure token that still gets flagged for holder concentration and thin DEX liquidity vs market cap | 80 · OK to trade |
| Poppy — fresh, high risk | `6SjiDj8z9BrMdUCiYAYbJ4pqGM2ofpgWpKd8fuTG1qu8` | Days-old launch: ~$23k total liquidity, one pool holding most of it, >50% 24h drawdown, volume many times liquidity | 30 · Stay away |

The contrast is the demo: same checks, same rules — the established
tokens pass with explainable deductions, the fresh launch fails on
liquidity, pool age, drawdown, and churn at once, and its execution
table shows even a few hundred dollars moves the price >1%.

## Scoring rules (summary)

No pools found −40 · liquidity <$10k −35 / <$50k −25 / <$250k −15 /
<$1M −8 (CoinGecko `total_reserve_in_usd`, fetched base pools as
fallback) · liquidity/market cap <0.5% −8 / <1.5% −5 / <3% −2 ·
largest pool >90% of fetched base-pool liquidity −10 / >75% −6 /
>60% −3 · oldest pool <1h −20 / <24h −15 / <7d −10 / <30d −5 ·
top-10 holders >80% −25 / >60% −12 / >40% −6 / >25% −3 · mint
authority live −20 · freeze authority live −15 · honeypot −40 ·
developer holding >20% −15 / >10% −10 / >5% −5 · 24h sells >68% of
trades −12 / >60% −7 / >55% −3 (no trades at all −8) · 24h
chronological peak-to-trough drawdown >50% −15 / >30% −10 / >15% −5 ·
holders <100 −10 / <500 −6 / <2,000 −3 · volume >3× liquidity −8 /
<0.005× liquidity −5. Quote-side pools (this token as the quote
asset) never count toward liquidity, share, sell pressure, or the
execution estimate. Full rules with calibration rationale live in
`src/scoring.js`.

## Execution-quality model

`src/execution.js` applies a constant-product approximation to the
deepest base pool: quote-side depth ≈ half of CoinGecko's `reserve_in_usd`
(both sides), so an order worth Δ fills Δ/(Y+Δ) worse than spot. Entry
and exit are shown as separate one-way scenarios against today's pool,
never summed into a round trip (on an unchanged pool, selling straight
back unwinds entry impact; only fees are lost). Pool fees are excluded
and concentrated-liquidity pools may fill differently — the assumptions
are printed next to the numbers in the UI.

## Disclaimer

Risk summary of public onchain data, not financial advice. Long-tail
tokens can go to zero regardless of score.
