import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreToken } from '../src/scoring.js';
import { healthyFixture, rugFixture, FIXTURE_NOW } from './fixtures.js';

test('healthy fixture scores in the OK band with no deductions', () => {
  const r = scoreToken(healthyFixture, FIXTURE_NOW);
  assert.equal(r.score, 100);
  assert.equal(r.verdict.band, 'ok');
  assert.ok(r.items.every((i) => i.deduction === 0));
});

test('rug fixture scores in the avoid band', () => {
  const r = scoreToken(rugFixture, FIXTURE_NOW);
  assert.ok(r.score < 45, `expected <45, got ${r.score}`);
  assert.equal(r.verdict.band, 'avoid');
  const byId = Object.fromEntries(r.items.map((i) => [i.id, i.deduction]));
  assert.equal(byId['liquidity'], 35);
  assert.equal(byId['mint-authority'], 20);
  assert.equal(byId['freeze-authority'], 15);
  assert.equal(byId['concentration'], 25);
  assert.equal(byId['pool-age'], 15);
});

test('missing data is reported, never silently passed or deducted', () => {
  const sparse = { token: {}, info: {}, pools: [], ohlcvHourly: [] };
  const r = scoreToken(sparse, FIXTURE_NOW);
  const noData = r.items.filter((i) => i.observed === 'no data');
  assert.ok(noData.length >= 5);
  assert.ok(noData.every((i) => i.deduction === 0));
  // No pools at all is itself a scored red flag.
  assert.equal(r.items.find((i) => i.id === 'liquidity').deduction, 40);
});

test('score is clamped to 0..100 and every deduction has a reason', () => {
  for (const fx of [healthyFixture, rugFixture]) {
    const r = scoreToken(fx, FIXTURE_NOW);
    assert.ok(r.score >= 0 && r.score <= 100);
    assert.ok(r.items.every((i) => typeof i.reason === 'string' && i.reason.length > 0));
    assert.ok(r.items.every((i) => typeof i.observed === 'string' && i.observed.length > 0));
  }
});

test('drawdown is chronological: a rise from trough to peak is not a drawdown', () => {
  // Newest first, as CoinGecko returns: price rose 0.5 -> 1.0 over 24h.
  // Max-high/min-low arithmetic would call this a 50% drawdown.
  const rising = {
    ...healthyFixture,
    ohlcvHourly: [
      [3, 0.95, 1.0, 0.94, 0.99, 1],
      [2, 0.7, 0.8, 0.68, 0.75, 1],
      [1, 0.5, 0.55, 0.5, 0.52, 1],
    ],
  };
  const item = scoreToken(rising, FIXTURE_NOW).items.find((i) => i.id === 'drawdown');
  assert.equal(item.deduction, 0);
});

test('quote-side pools do not inflate liquidity, share, or sell pressure', () => {
  const snap = {
    ...rugFixture,
    token: { ...rugFixture.token, totalReserveUsd: null },
    pools: [
      ...rugFixture.pools.map((p) => ({ ...p, isBase: true })),
      // Scam token paired against this token: huge reserve, all sells.
      { name: 'SCAM / RUG', address: 'PoolQuote', isBase: false, reserveUsd: 50_000_000, createdAt: rugFixture.pools[0].createdAt, volume24hUsd: 1, buys24h: 0, sells24h: 9999, priceChange24hPct: 0 },
    ],
  };
  const r = scoreToken(snap, FIXTURE_NOW);
  assert.equal(r.summary.totalLiquidityUsd, 6_500);
  assert.equal(r.items.find((i) => i.id === 'liquidity').deduction, 35);
  assert.ok(!r.items.find((i) => i.id === 'sell-pressure').observed.includes('9,999'));
});

test('total liquidity prefers CoinGecko total reserve over fetched sum', () => {
  const snap = { ...healthyFixture, token: { ...healthyFixture.token, totalReserveUsd: 9_000_000 } };
  const r = scoreToken(snap, FIXTURE_NOW);
  assert.equal(r.summary.totalLiquidityUsd, 9_000_000);
  assert.match(r.summary.liquiditySource, /total reserve/);
});

test('sell pressure with no trade counts is no-data, not a dead market', () => {
  const snap = {
    ...healthyFixture,
    pools: healthyFixture.pools.map((p) => ({ ...p, buys24h: null, sells24h: null })),
  };
  const item = scoreToken(snap, FIXTURE_NOW).items.find((i) => i.id === 'sell-pressure');
  assert.equal(item.status, 'nodata');
  assert.equal(item.deduction, 0);
});

test('boolean false authority counts as renounced; items carry status', () => {
  const snap = { ...healthyFixture, info: { ...healthyFixture.info, mintAuthority: false, freezeAuthority: true } };
  const r = scoreToken(snap, FIXTURE_NOW);
  assert.equal(r.items.find((i) => i.id === 'mint-authority').deduction, 0);
  assert.equal(r.items.find((i) => i.id === 'freeze-authority').deduction, 15);
  assert.ok(r.items.every((i) => ['pass', 'deduct', 'nodata'].includes(i.status)));
});
