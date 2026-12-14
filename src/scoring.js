// Explainable risk scoring engine.
//
// Score starts at 100 (safest) and every deduction is listed with the
// observed value and the rule that fired, so a user can audit each point
// back to a CoinGecko onchain field. Missing data never deducts and
// never silently passes: the item is reported as "no data".
//
// Verdict bands: >=70 "OK to trade", 45-69 "Small size only", <45 "Stay away".
//
// Calibration notes (checked against live data 2026-12-13, BONK/JUP/
// POPCAT/MEW/PYTH/Fartcoin/GOAT + fresh launches):
// - Top-10 holder share on established Solana tokens routinely reads
//   40-78% because LP, exchange and vesting wallets sit in the top 10,
//   so concentration deductions are graduated gently until >80%.
// - 24h buy/sell counts near 50/50 are balanced flow plus arbitrage
//   bots, not sell pressure; only clear seller dominance deducts.
// - Total liquidity prefers CoinGecko's own total_reserve_in_usd
//   (aggregate across all pools) over summing fetched pools, which
//   misses pools beyond the fetched pages and can be polluted by
//   quote-side pools. Fresh launches report total reserve 0 before
//   aggregation catches up, so a positive fetched sum is the fallback.

const fmtUsd = (n) =>
  n == null ? 'n/a' : '$' + n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : 0 });
const fmtPct = (n, digits = 1) => (n == null ? 'n/a' : n.toFixed(digits) + '%');

function item(id, label, observed, deduction, reason, status) {
  return { id, label, observed, deduction, reason, status: status ?? (deduction > 0 ? 'deduct' : 'pass') };
}
const noData = (id, label) =>
  item(id, label, 'no data', 0, 'CoinGecko returned no value for this check; not scored either way.', 'nodata');

export function scoreToken(snap, now = Date.now()) {
  const items = [];
  const pools = snap.pools ?? [];
  // Pools where this token is the base asset are the ones that absorb a
  // sell of it. Quote-side pools (e.g. a scam token paired against
  // USDC) say nothing about this token's exit depth and their reserve
  // is mostly the other token. Fixtures/older snapshots without the
  // flag are treated as base pools.
  const basePools = pools.filter((p) => p.isBase !== false);
  const fetchedLiquidity = basePools.reduce((s, p) => s + (p.reserveUsd ?? 0), 0);
  const reportedTotal = snap.token?.totalReserveUsd;
  const totalLiquidity = reportedTotal > 0 ? reportedTotal : fetchedLiquidity;
  const liquiditySource = reportedTotal > 0
    ? 'CoinGecko total reserve across all pools'
    : 'sum of fetched base pools (CoinGecko total not yet aggregated)';
  const largest = [...basePools].sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))[0] ?? null;

  // 1. Total liquidity — can you exit without moving price?
  if (!pools.length) items.push(item('liquidity', 'Total liquidity', 'no pools found', 40, 'No DEX pool found on CoinGecko; there may be nowhere to sell.'));
  else if (totalLiquidity < 10_000) items.push(item('liquidity', 'Total liquidity', fmtUsd(totalLiquidity), 35, `Under $10k (${liquiditySource}): a small sell can crater the price.`));
  else if (totalLiquidity < 50_000) items.push(item('liquidity', 'Total liquidity', fmtUsd(totalLiquidity), 25, `Under $50k (${liquiditySource}): exit slippage will be severe.`));
  else if (totalLiquidity < 250_000) items.push(item('liquidity', 'Total liquidity', fmtUsd(totalLiquidity), 15, `Under $250k (${liquiditySource}): only small orders exit cleanly.`));
  else if (totalLiquidity < 1_000_000) items.push(item('liquidity', 'Total liquidity', fmtUsd(totalLiquidity), 8, `Under $1M (${liquiditySource}): fine for small size, thin for anything larger.`));
  else items.push(item('liquidity', 'Total liquidity', fmtUsd(totalLiquidity), 0, `Over $1M (${liquiditySource}).`));

  // 2. Liquidity vs market cap — a big paper valuation on a thin pool
  //    means the quoted price only holds for tiny size. (CEX liquidity
  //    is not in CoinGecko onchain data, so majors can look thin here;
  //    the deduction is capped accordingly.)
  const mcap = snap.token?.marketCapUsd;
  if (!(mcap > 0) || !(totalLiquidity > 0)) items.push(noData('liquidity-mcap', 'Liquidity / market cap'));
  else {
    const ratioPct = (totalLiquidity / mcap) * 100;
    if (ratioPct < 0.5) items.push(item('liquidity-mcap', 'Liquidity / market cap', fmtPct(ratioPct, 2), 8, 'DEX liquidity under 0.5% of market cap; quoted price holds only for tiny size (CEX depth not counted).'));
    else if (ratioPct < 1.5) items.push(item('liquidity-mcap', 'Liquidity / market cap', fmtPct(ratioPct, 2), 5, 'DEX liquidity under 1.5% of market cap (CEX depth not counted).'));
    else if (ratioPct < 3) items.push(item('liquidity-mcap', 'Liquidity / market cap', fmtPct(ratioPct, 2), 2, 'DEX liquidity under 3% of market cap.'));
    else items.push(item('liquidity-mcap', 'Liquidity / market cap', fmtPct(ratioPct, 2), 0, 'Liquidity is a healthy share of market cap.'));
  }

  // 3. Largest pool share of fetched base-pool liquidity — single point
  //    of failure if that LP is pulled.
  if (largest && fetchedLiquidity > 0) {
    const share = ((largest.reserveUsd ?? 0) / fetchedLiquidity) * 100;
    const scope = `of fetched base-pool liquidity (${basePools.length} pools)`;
    if (share > 90) items.push(item('pool-share', 'Largest pool share', fmtPct(share), 10, `One pool holds >90% ${scope}; if it is pulled, exit disappears.`));
    else if (share > 75) items.push(item('pool-share', 'Largest pool share', fmtPct(share), 6, `Liquidity concentrated in one pool ${scope}.`));
    else if (share > 60) items.push(item('pool-share', 'Largest pool share', fmtPct(share), 3, `Liquidity somewhat concentrated ${scope}.`));
    else items.push(item('pool-share', 'Largest pool share', fmtPct(share), 0, `Liquidity spread across pools ${scope}.`));
  } else items.push(noData('pool-share', 'Largest pool share'));

  // 4. Oldest base pool age — most rugs happen in the first days.
  const agePools = basePools.length ? basePools : pools;
  const ages = agePools.map((p) => (p.createdAt ? now - Date.parse(p.createdAt) : null)).filter((v) => v != null && v >= 0);
  if (!ages.length) items.push(noData('pool-age', 'Oldest pool age'));
  else {
    const hours = Math.max(...ages) / 3_600_000;
    const label = hours < 48 ? `${hours.toFixed(1)}h` : hours < 24 * 365 ? `${(hours / 24).toFixed(1)}d` : `${(hours / (24 * 365)).toFixed(1)}y`;
    if (hours < 1) items.push(item('pool-age', 'Oldest pool age', label, 20, 'Pool created under an hour ago; no track record at all.'));
    else if (hours < 24) items.push(item('pool-age', 'Oldest pool age', label, 15, 'Pool under a day old; highest rug-risk window.'));
    else if (hours < 24 * 7) items.push(item('pool-age', 'Oldest pool age', label, 10, 'Pool under a week old.'));
    else if (hours < 24 * 30) items.push(item('pool-age', 'Oldest pool age', label, 5, 'Pool under a month old.'));
    else items.push(item('pool-age', 'Oldest pool age', label, 0, 'Pool has survived over a month.'));
  }

  // 5. Top-10 holder concentration (CoinGecko token info distribution).
  const top10 = snap.info?.top10HolderPct;
  if (top10 == null) items.push(noData('concentration', 'Top-10 holder share'));
  else if (top10 > 80) items.push(item('concentration', 'Top-10 holder share', fmtPct(top10), 25, 'Top 10 wallets hold >80%; one dump ends the market.'));
  else if (top10 > 60) items.push(item('concentration', 'Top-10 holder share', fmtPct(top10), 12, 'Top 10 wallets hold >60% (may include LP/exchange/vesting wallets).'));
  else if (top10 > 40) items.push(item('concentration', 'Top-10 holder share', fmtPct(top10), 6, 'Top 10 wallets hold >40% (may include LP/exchange/vesting wallets).'));
  else if (top10 > 25) items.push(item('concentration', 'Top-10 holder share', fmtPct(top10), 3, 'Top 10 wallets hold >25%.'));
  else items.push(item('concentration', 'Top-10 holder share', fmtPct(top10), 0, 'Holder base looks distributed.'));

  // 6. Mint / freeze authority — can supply be inflated or your tokens frozen?
  const authority = (id, label, value, points, risk) => {
    if (value == null) return noData(id, label);
    if (value === false || String(value).toLowerCase() === 'no') return item(id, label, 'renounced', 0, 'Authority renounced on-chain.');
    return item(id, label, 'still active', points, risk);
  };
  items.push(authority('mint-authority', 'Mint authority', snap.info?.mintAuthority, 20, 'Mint authority is live: supply can be inflated at any time. (Expected for regulated stablecoins; a rug lever for a memecoin.)'));
  items.push(authority('freeze-authority', 'Freeze authority', snap.info?.freezeAuthority, 15, 'Freeze authority is live: your tokens can be frozen in your wallet. (Expected for regulated stablecoins; a rug lever for a memecoin.)'));

  // 7. Honeypot flag.
  const honeypot = snap.info?.isHoneypot;
  if (honeypot == null || String(honeypot).toLowerCase() === 'unknown')
    items.push(item('honeypot', 'Honeypot check', 'unknown', 0, 'CoinGecko could not classify; treat as unverified, not safe.', 'nodata'));
  else if (String(honeypot).toLowerCase() === 'yes')
    items.push(item('honeypot', 'Honeypot check', 'flagged', 40, 'Flagged as honeypot: buys may work, sells may not.'));
  else items.push(item('honeypot', 'Honeypot check', 'not flagged', 0, 'No honeypot flag.'));

  // 8. Developer holding.
  const dev = snap.info?.developerHoldingPct;
  if (dev == null) items.push(noData('dev-holding', 'Developer holding'));
  else if (dev > 20) items.push(item('dev-holding', 'Developer holding', fmtPct(dev), 15, 'Developer holds >20% of supply.'));
  else if (dev > 10) items.push(item('dev-holding', 'Developer holding', fmtPct(dev), 10, 'Developer holds >10% of supply.'));
  else if (dev > 5) items.push(item('dev-holding', 'Developer holding', fmtPct(dev), 5, 'Developer holds >5% of supply.'));
  else items.push(item('dev-holding', 'Developer holding', fmtPct(dev), 0, 'Developer holding is small.'));

  // 9. 24h sell pressure across base pools (transaction counts; counts
  //    can be gamed by bots, so this is a soft signal with modest
  //    weight, and near-50/50 flow does not deduct).
  const counted = basePools.filter((p) => p.buys24h != null || p.sells24h != null);
  if (!counted.length) items.push(noData('sell-pressure', '24h sell pressure'));
  else {
    const buys = counted.reduce((s, p) => s + (p.buys24h ?? 0), 0);
    const sells = counted.reduce((s, p) => s + (p.sells24h ?? 0), 0);
    if (buys + sells === 0) items.push(item('sell-pressure', '24h sell pressure', 'no trades', 8, 'No trades in 24h across base pools; market looks dead.'));
    else {
      const ratio = sells / (buys + sells);
      const observed = `${sells.toLocaleString()} sells / ${buys.toLocaleString()} buys (${fmtPct(ratio * 100, 0)} sells)`;
      if (ratio > 0.68) items.push(item('sell-pressure', '24h sell pressure', observed, 12, 'Sellers clearly dominate the last 24h.'));
      else if (ratio > 0.60) items.push(item('sell-pressure', '24h sell pressure', observed, 7, 'Materially more sells than buys in the last 24h.'));
      else if (ratio > 0.55) items.push(item('sell-pressure', '24h sell pressure', observed, 3, 'More sells than buys in the last 24h.'));
      else items.push(item('sell-pressure', '24h sell pressure', observed, 0, 'Buy/sell flow is broadly balanced.'));
    }
  }

  // 10. 24h max drawdown from hourly OHLCV of the deepest pool,
  //     measured chronologically (peak before trough). CoinGecko
  //     returns candles newest first.
  const candles = (snap.ohlcvHourly ?? [])
    .filter((c) => Array.isArray(c) && c.length >= 5 && Number.isFinite(c[2]) && Number.isFinite(c[3]))
    .slice()
    .reverse();
  if (!candles.length) items.push(noData('drawdown', '24h max drawdown'));
  else {
    let peak = -Infinity;
    let dd = 0;
    for (const c of candles) {
      peak = Math.max(peak, c[2]);
      if (peak > 0) dd = Math.max(dd, ((peak - c[3]) / peak) * 100);
    }
    if (dd > 50) items.push(item('drawdown', '24h max drawdown', fmtPct(dd), 15, 'Price fell >50% peak-to-trough within 24h.'));
    else if (dd > 30) items.push(item('drawdown', '24h max drawdown', fmtPct(dd), 10, 'Price fell >30% peak-to-trough within 24h.'));
    else if (dd > 15) items.push(item('drawdown', '24h max drawdown', fmtPct(dd), 5, 'Price fell >15% peak-to-trough within 24h.'));
    else items.push(item('drawdown', '24h max drawdown', fmtPct(dd), 0, '24h range is comparatively contained.'));
  }

  // 11. Holder count — tiny bases are easy to manipulate.
  const holders = snap.info?.holdersCount;
  if (holders == null) items.push(noData('holders', 'Holder count'));
  else if (holders < 100) items.push(item('holders', 'Holder count', holders.toLocaleString(), 10, 'Under 100 holders.'));
  else if (holders < 500) items.push(item('holders', 'Holder count', holders.toLocaleString(), 6, 'Under 500 holders.'));
  else if (holders < 2000) items.push(item('holders', 'Holder count', holders.toLocaleString(), 3, 'Under 2,000 holders.'));
  else items.push(item('holders', 'Holder count', holders.toLocaleString(), 0, 'Broad holder base.'));

  // 12. Volume vs liquidity — churn far above liquidity suggests wash
  //     trading; near-zero volume means no real market.
  const vol = snap.token?.volume24hUsd;
  if (vol == null || totalLiquidity === 0) items.push(noData('turnover', '24h volume / liquidity'));
  else {
    const ratio = vol / totalLiquidity;
    if (ratio > 3) items.push(item('turnover', '24h volume / liquidity', ratio.toFixed(2) + 'x', 8, 'Volume is >3x liquidity in 24h; possible wash trading.'));
    else if (ratio < 0.005) items.push(item('turnover', '24h volume / liquidity', ratio.toFixed(3) + 'x', 5, 'Almost no trading relative to liquidity.'));
    else items.push(item('turnover', '24h volume / liquidity', ratio.toFixed(2) + 'x', 0, 'Turnover looks organic.'));
  }

  const totalDeduction = items.reduce((s, i) => s + i.deduction, 0);
  const score = Math.max(0, Math.min(100, 100 - totalDeduction));
  const verdict = score >= 70
    ? { band: 'ok', label: 'OK to trade', zh: '能碰', note: 'No major red flags in CoinGecko onchain data. Still size like a long-tail token.' }
    : score >= 45
      ? { band: 'small', label: 'Small size only', zh: '小仓试', note: 'Real risks present. If you trade it, keep size small and assume exit may be hard.' }
      : { band: 'avoid', label: 'Stay away', zh: '别碰', note: 'Multiple severe red flags. The data says this can go to zero fast.' };

  return {
    score,
    verdict,
    items,
    summary: {
      totalLiquidityUsd: totalLiquidity,
      liquiditySource,
      fetchedLiquidityUsd: fetchedLiquidity,
      poolCount: pools.length,
      basePoolCount: basePools.length,
      largestPoolSharePct: largest && fetchedLiquidity > 0 ? ((largest.reserveUsd ?? 0) / fetchedLiquidity) * 100 : null,
      gtScore: snap.info?.gtScore ?? null, // shown as cross-check, not scored
    },
  };
}
