// SYNTHETIC FIXTURES for unit tests only. These are invented numbers
// shaped like CoinGecko onchain responses; they are NOT real token data
// and must never be shown to users as if they were.

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-12T12:00:00Z');

export const FIXTURE_NOW = NOW;

// Healthy, established token: deep multi-pool liquidity, old pools,
// distributed holders, authorities renounced, balanced flow.
export const healthyFixture = {
  source: 'fixture',
  fetchedAt: new Date(NOW).toISOString(),
  address: 'FixtureHealthy1111111111111111111111111111',
  token: { name: 'Fixture Healthy', symbol: 'HEALTHY', priceUsd: 1.2, fdvUsd: 8e7, marketCapUsd: 6e7, totalReserveUsd: 2_400_000, volume24hUsd: 900_000 },
  info: { gtScore: 82, gtVerified: true, holdersCount: 250_000, top10HolderPct: 18.5, mintAuthority: 'no', freezeAuthority: 'no', isHoneypot: 'no', developerHoldingPct: 0.4 },
  pools: [
    { name: 'HEALTHY / SOL', address: 'PoolA', reserveUsd: 1_200_000, createdAt: new Date(NOW - 400 * 24 * HOUR).toISOString(), volume24hUsd: 500_000, buys24h: 4000, sells24h: 3600, buyers24h: 2100, sellers24h: 1900, priceChange24hPct: 2.1 },
    { name: 'HEALTHY / USDC', address: 'PoolB', reserveUsd: 800_000, createdAt: new Date(NOW - 300 * 24 * HOUR).toISOString(), volume24hUsd: 300_000, buys24h: 2000, sells24h: 1900, buyers24h: 1100, sellers24h: 1000, priceChange24hPct: 2.0 },
    { name: 'HEALTHY / SOL', address: 'PoolC', reserveUsd: 400_000, createdAt: new Date(NOW - 90 * 24 * HOUR).toISOString(), volume24hUsd: 100_000, buys24h: 700, sells24h: 650, buyers24h: 400, sellers24h: 380, priceChange24hPct: 1.9 },
  ],
  // [ts, o, h, l, c, v] — calm range, ~6% peak-to-trough
  ohlcvHourly: Array.from({ length: 24 }, (_, i) => [NOW / 1000 - i * 3600, 1.2, 1.24, 1.17, 1.21, 40_000]),
  topHolders: null,
};

// Rug-like token: brand-new single thin pool, concentrated holders,
// live mint+freeze authority, dev-heavy, sellers dominating, crashed.
export const rugFixture = {
  source: 'fixture',
  fetchedAt: new Date(NOW).toISOString(),
  address: 'FixtureRug111111111111111111111111111111111',
  token: { name: 'Fixture Rug', symbol: 'RUG', priceUsd: 0.0004, fdvUsd: 400_000, marketCapUsd: 380_000, totalReserveUsd: 6_500, volume24hUsd: 90_000 },
  info: { gtScore: 12, gtVerified: false, holdersCount: 63, top10HolderPct: 87.2, mintAuthority: 'DevWallet1111111111111111111111111111111111', freezeAuthority: 'DevWallet1111111111111111111111111111111111', isHoneypot: 'unknown', developerHoldingPct: 34.0 },
  pools: [
    { name: 'RUG / SOL', address: 'PoolRug', reserveUsd: 6_500, createdAt: new Date(NOW - 3 * HOUR).toISOString(), volume24hUsd: 90_000, buys24h: 320, sells24h: 890, buyers24h: 210, sellers24h: 480, priceChange24hPct: -72.0 },
  ],
  // peak 0.0016 -> trough 0.0003 = ~81% drawdown
  ohlcvHourly: Array.from({ length: 24 }, (_, i) => [NOW / 1000 - i * 3600, 0.0005, 0.0016, 0.0003, 0.0004, 8_000]),
  topHolders: null,
};
