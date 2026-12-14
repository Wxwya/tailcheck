import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateExecution } from '../src/execution.js';
import { healthyFixture, rugFixture } from './fixtures.js';

test('healthy pool: $100 order is a clean fill, math matches CPMM formula', () => {
  const ex = estimateExecution(healthyFixture.pools, 100);
  assert.equal(ex.available, true);
  // Deepest pool reserve $1.2M -> quote depth $600k; impact = 100/600100.
  assert.ok(Math.abs(ex.quoteDepthUsd - 600_000) < 1e-9);
  assert.ok(Math.abs(ex.chosen.impactPct - (100 / 600_100) * 100) < 1e-9);
  assert.equal(ex.chosen.band, 'clean');
});

test('rug pool: $100 into $6.5k liquidity already costs ~3%, $1,000 is a trap', () => {
  const ex = estimateExecution(rugFixture.pools, 100);
  // Quote depth $3,250; impact = 100/3350 ≈ 2.99%... and $1,000 ≈ 23.5%.
  assert.ok(Math.abs(ex.chosen.impactPct - (100 / 3350) * 100) < 1e-9);
  const big = ex.rows.find((r) => r.sizeUsd === 1000);
  assert.ok(big.impactPct > 20);
  assert.ok(big.costUsd > 200);
});

test('max order for an impact cap inverts the impact formula', () => {
  const ex = estimateExecution(rugFixture.pools, 50);
  const cap = ex.maxOrderUsd.impact3Pct;
  const check = estimateExecution(rugFixture.pools, cap);
  assert.ok(Math.abs(check.chosen.impactPct - 3) < 1e-9);
  assert.ok(ex.maxOrderUsd.impact1Pct < ex.maxOrderUsd.impact3Pct);
});

test('custom order size joins the preset rows, sorted and deduped', () => {
  const ex = estimateExecution(healthyFixture.pools, 250);
  assert.deepEqual(ex.rows.map((r) => r.sizeUsd), [10, 50, 100, 250, 500, 1000]);
  const dup = estimateExecution(healthyFixture.pools, 100);
  assert.deepEqual(dup.rows.map((r) => r.sizeUsd), [10, 50, 100, 500, 1000]);
});

test('no usable pool reports unavailable instead of inventing numbers', () => {
  for (const pools of [[], null, [{ reserveUsd: 0 }], [{ reserveUsd: null }]]) {
    const ex = estimateExecution(pools, 100);
    assert.equal(ex.available, false);
    assert.ok(ex.reason.length > 0);
  }
});

test('execution uses deepest base pool, not a deeper quote-side pool', () => {
  const pools = [
    { name: 'SCAM / TOK', address: 'Q', isBase: false, reserveUsd: 10_000_000 },
    { name: 'TOK / SOL', address: 'B', isBase: true, reserveUsd: 20_000, dex: 'raydium' },
  ];
  const ex = estimateExecution(pools, 100);
  assert.equal(ex.poolName, 'TOK / SOL');
  assert.equal(ex.poolDex, 'raydium');
  assert.equal(ex.totalLiquidityUsd, 20_000);
});

test('quote-side-only pools report unavailable instead of a fictional estimate', () => {
  const ex = estimateExecution([{ name: 'SCAM / TOK', address: 'Q', isBase: false, reserveUsd: 10_000 }], 100);
  assert.equal(ex.available, false);
  assert.match(ex.reason, /base asset/);
});

test('invalid order size defaults to $100 instead of NaN rows', () => {
  for (const bad of [NaN, 0, -5, Infinity, undefined]) {
    const ex = estimateExecution(healthyFixture.pools, bad);
    assert.equal(ex.orderUsd, 100);
    assert.ok(ex.rows.every((r) => Number.isFinite(r.impactPct)));
  }
});
