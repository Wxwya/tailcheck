// Execution-quality estimate: what a given order size actually costs
// against the deepest pool, before you place it.
//
// Model (stated on the page, never hidden): constant-product approximation.
// CoinGecko's reserve_in_usd is the pool's total value on both sides; a
// balanced token/quote pool holds roughly half of that in the quote asset
// (SOL/USDC), so quote depth Y ≈ reserveUsd / 2. For an order worth Δ
// (buying with Δ dollars, or selling a position worth Δ at spot), the
// average fill is worse than spot by Δ / (Y + Δ). That is the price-impact
// share of the order; the dollar cost is Δ² / (Y + Δ).
//
// Entry and exit are shown as separate one-way scenarios against the pool
// as it stands now. They are NOT added into a "round trip" number: on an
// unchanged constant-product pool, selling straight back unwinds the
// entry impact (only pool fees are lost), so summing them would overstate
// the cost. The exit row answers a different question: "if I later need
// to sell a position this size into a pool like today's, what does the
// exit door cost?"
//
// Concentrated-liquidity pools (Orca/Raydium CLMM) can fill better or
// worse than this near the current price depending on range distribution,
// and pool fees are excluded. Treat it as an order-of-magnitude guardrail,
// which is exactly what a pre-trade check needs.

export const PRESET_SIZES_USD = [10, 50, 100, 500, 1000];

export function estimateExecution(pools, orderUsd = 100) {
  if (!Number.isFinite(orderUsd) || orderUsd <= 0) orderUsd = 100;
  const usable = [...(pools ?? [])]
    .filter((p) => p && Number.isFinite(p.reserveUsd) && p.reserveUsd > 0)
    .sort((a, b) => b.reserveUsd - a.reserveUsd);
  // Prefer pools where this token is the base asset: a quote-side
  // pool's reserve is mostly the other token (a scam token paired
  // against USDC can report billions), so it must not set the exit
  // depth. Fall back to any pool only if no base pool exists.
  const basePools = usable.filter((p) => p.isBase !== false);
  if (usable.length && !basePools.length) {
    // E.g. USDC: every fetched pool has it as the quote asset, and
    // those reserves are mostly the other token (scam pairs report
    // billions). Any number derived from them would be fiction.
    return {
      available: false,
      reason: 'No fetched pool has this token as the base asset — it mainly trades as a quote/stable asset, so execution cost cannot be estimated from quote-side pools whose reserve is mostly the other token.',
    };
  }
  const sorted = basePools;
  const deepest = sorted[0] ?? null;
  if (!deepest) {
    return {
      available: false,
      reason: 'No pool with reported liquidity; execution cost cannot be estimated — assume exit may be impossible.',
    };
  }

  const quoteDepthUsd = deepest.reserveUsd / 2;
  const totalLiquidityUsd = sorted.reduce((s, p) => s + p.reserveUsd, 0);

  const row = (sizeUsd) => {
    const impactPct = (sizeUsd / (quoteDepthUsd + sizeUsd)) * 100;
    return {
      sizeUsd,
      impactPct,
      costUsd: (sizeUsd * sizeUsd) / (quoteDepthUsd + sizeUsd),
      // Position size relative to everything that could absorb a sell.
      pctOfTotalLiquidity: totalLiquidityUsd > 0 ? (sizeUsd / totalLiquidityUsd) * 100 : null,
    };
  };

  const sizes = [...new Set([...PRESET_SIZES_USD, orderUsd])]
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  // Largest one-way order that keeps impact at or under a threshold:
  // Δ / (Y + Δ) = t  =>  Δ = Y·t / (1 − t).
  const maxForImpact = (t) => (quoteDepthUsd * t) / (1 - t);

  const chosen = row(orderUsd);
  const band = chosen.impactPct <= 1 ? 'clean' : chosen.impactPct <= 3 ? 'noticeable' : chosen.impactPct <= 10 ? 'expensive' : 'trap';

  return {
    available: true,
    poolName: deepest.name ?? deepest.address ?? 'deepest pool',
    poolDex: deepest.dex ?? null,
    poolReserveUsd: deepest.reserveUsd,
    quoteDepthUsd,
    totalLiquidityUsd,
    orderUsd,
    chosen: { ...chosen, band },
    rows: sizes.map(row),
    maxOrderUsd: { impact1Pct: maxForImpact(0.01), impact3Pct: maxForImpact(0.03), impact10Pct: maxForImpact(0.10) },
    assumptions:
      'Constant-product estimate on the deepest base pool only; quote-side depth ≈ half of CoinGecko reserve_in_usd; ' +
      'pool fees excluded; concentrated-liquidity pools may fill differently. Entry and exit are separate ' +
      'one-way scenarios, not a summed round trip.',
  };
}
