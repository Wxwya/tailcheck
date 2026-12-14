// Data layer: CoinGecko onchain (GeckoTerminal) API, network = solana.
//
// Verified against https://docs.coingecko.com (Demo endpoint overview,
// updated 2026-11-23) and live responses on 2026-12-12/13:
//
//   GET /onchain/networks/solana/tokens/{address}
//       -> data.attributes: price_usd, fdv_usd, market_cap_usd,
//          total_reserve_in_usd, volume_usd.h24
//   GET /onchain/networks/solana/tokens/{address}/info
//       -> data.attributes: gt_score, holders {count,
//          distribution_percentage {top_10, ...}}, mint_authority,
//          freeze_authority, is_honeypot, developer_holding_percentage
//          (CoinGecko: token info is free/demo tier)
//   GET /onchain/networks/solana/tokens/{address}/pools?page=N
//       -> data[] pool attributes: name, address, reserve_in_usd,
//          pool_created_at, volume_usd {h24,...},
//          transactions {h24 {buys, sells, buyers, sellers}},
//          price_change_percentage {h24,...}
//          + relationships {base_token, quote_token, dex} with ids
//          like "solana_<mint>". 20 pools per page; we fetch up to
//          3 pages so liquidity/age/share are not page-1 artifacts.
//   GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=24
//       -> data.attributes.ohlcv_list: [ts, open, high, low, close, volume][]
//   GET /onchain/networks/solana/tokens/{address}/top_holders
//       -> Analyst plan and above only (CoinGecko holders guide).
//          Optional enrichment; failures are ignored.
//
// Hosts/auth:
//   Analyst/Pro : https://pro-api.coingecko.com/api/v3, header x-cg-pro-api-key
//   Demo        : https://api.coingecko.com/api/v3,     header x-cg-demo-api-key
//   No key      : https://api.geckoterminal.com/api/v2 (keyless, same JSON
//                 shapes without the /onchain prefix, low rate limit)
//
// This module runs in Node (server mode, key from env) and in the
// browser (static GitHub Pages demo, keyless only — a key must never
// ship to the client). Pass { keylessOnly: true } to force the
// keyless GeckoTerminal provider regardless of environment.

const NETWORK = 'solana';
const MAX_POOL_PAGES = 3;
const POOLS_PER_PAGE = 20;

export class UpstreamError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status; // HTTP status from CoinGecko, or 0 for network/timeout
  }
}

// User-facing message for an upstream failure. Never includes the
// upstream body or URL: those can carry provider internals and are
// useless to the person pasting an address.
export function upstreamErrorMessage(err) {
  const status = err instanceof UpstreamError ? err.status : null;
  if (status === 404) {
    return {
      httpStatus: 404,
      message: 'CoinGecko has no Solana token at that address. Check it is the token mint address — not a wallet, pool, or transaction address — and that the token has traded on a DEX.',
    };
  }
  if (status === 429) {
    return { httpStatus: 429, message: 'CoinGecko rate limit hit. Wait a few seconds and try again.' };
  }
  if (status === 0) {
    return { httpStatus: 502, message: 'CoinGecko did not respond in time. Try again in a moment.' };
  }
  return { httpStatus: 502, message: 'CoinGecko data is temporarily unavailable. Try again in a moment.' };
}

const env = typeof process !== 'undefined' ? process.env : {};

function provider(options = {}) {
  const key = options.keylessOnly ? null : env.COINGECKO_API_KEY?.trim();
  const plan = (env.COINGECKO_PLAN || 'analyst').toLowerCase();
  if (key && plan === 'demo') {
    return { name: 'CoinGecko Demo API', base: 'https://api.coingecko.com/api/v3/onchain', headers: { 'x-cg-demo-api-key': key } };
  }
  if (key) {
    return { name: 'CoinGecko Analyst API', base: 'https://pro-api.coingecko.com/api/v3/onchain', headers: { 'x-cg-pro-api-key': key } };
  }
  return { name: 'GeckoTerminal keyless API (no key configured)', base: 'https://api.geckoterminal.com/api/v2', headers: {} };
}

async function getJson(url, headers, attempt = 0) {
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    throw new UpstreamError(0, `network/timeout fetching ${url.split('?')[0]}: ${err.message}`);
  }
  // Keyless tier rate-limits hard; one snapshot is several calls, so
  // back off and retry a 429 instead of failing the whole check.
  if (res.status === 429 && attempt < 2) {
    await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    return getJson(url, headers, attempt + 1);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new UpstreamError(res.status, `HTTP ${res.status} from ${url.split('?')[0]}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

const num = (v) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
};

// Relationship ids look like "solana_<mint>".
const relAddress = (rel) => {
  const id = rel?.data?.id;
  if (typeof id !== 'string') return null;
  return id.startsWith(`${NETWORK}_`) ? id.slice(NETWORK.length + 1) : id;
};

/**
 * Fetch everything the scoring engine needs for one mint address.
 * Returns a normalized snapshot; every field traces to one API response.
 */
export async function fetchTokenSnapshot(address, options = {}) {
  const p = provider(options);
  const enc = encodeURIComponent(address);
  const [tokenRes, infoRes] = await Promise.all([
    getJson(`${p.base}/networks/${NETWORK}/tokens/${enc}`, p.headers),
    getJson(`${p.base}/networks/${NETWORK}/tokens/${enc}/info`, p.headers).catch(() => null),
  ]);

  // Pools, up to MAX_POOL_PAGES. A 404 on page 1 for a token that
  // exists means "no pools indexed", which scoring reports as its
  // own red flag; a failure on a later page keeps what we have.
  const poolRows = [];
  const seenPools = new Set();
  for (let page = 1; page <= MAX_POOL_PAGES; page++) {
    let poolsRes;
    try {
      poolsRes = await getJson(`${p.base}/networks/${NETWORK}/tokens/${enc}/pools?page=${page}`, p.headers);
    } catch (err) {
      if (page === 1 && err instanceof UpstreamError && err.status === 404) break;
      if (page > 1) break;
      throw err;
    }
    const rows = poolsRes?.data ?? [];
    for (const row of rows) {
      const addr = row?.attributes?.address;
      if (addr && seenPools.has(addr)) continue;
      if (addr) seenPools.add(addr);
      poolRows.push(row);
    }
    if (rows.length < POOLS_PER_PAGE) break;
  }

  const token = tokenRes?.data?.attributes ?? {};
  const info = infoRes?.data?.attributes ?? {};
  const pools = poolRows
    .filter((d) => d?.attributes)
    .map((d) => {
      const pl = d.attributes;
      const baseAddress = relAddress(d.relationships?.base_token);
      const quoteAddress = relAddress(d.relationships?.quote_token);
      return {
        name: pl.name ?? null,
        address: pl.address,
        dex: d.relationships?.dex?.data?.id ?? null,
        // Unknown relationship data (older/keyless shapes) counts as
        // base so the pool is not silently dropped from scoring.
        isBase: baseAddress == null ? true : baseAddress === address,
        isQuote: quoteAddress === address,
        reserveUsd: num(pl.reserve_in_usd),
        createdAt: pl.pool_created_at ?? null,
        volume24hUsd: num(pl.volume_usd?.h24),
        buys24h: num(pl.transactions?.h24?.buys),
        sells24h: num(pl.transactions?.h24?.sells),
        buyers24h: num(pl.transactions?.h24?.buyers),
        sellers24h: num(pl.transactions?.h24?.sellers),
        priceChange24hPct: num(pl.price_change_percentage?.h24),
      };
    })
    .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));

  // OHLCV from the deepest base pool for volatility/drawdown.
  const ohlcvPool = pools.find((pl) => pl.isBase && pl.address) ?? pools[0];
  let ohlcv = [];
  if (ohlcvPool?.address) {
    const o = await getJson(
      `${p.base}/networks/${NETWORK}/pools/${encodeURIComponent(ohlcvPool.address)}/ohlcv/hour?aggregate=1&limit=24`,
      p.headers,
    ).catch(() => null);
    ohlcv = o?.data?.attributes?.ohlcv_list ?? [];
  }

  // Analyst-only enrichment: exact top holders. Never fatal.
  let topHolders = null;
  if (!options.keylessOnly && env.COINGECKO_API_KEY && (env.COINGECKO_PLAN || 'analyst') !== 'demo') {
    const th = await getJson(`${p.base}/networks/${NETWORK}/tokens/${enc}/top_holders`, p.headers).catch(() => null);
    topHolders = th?.data ?? null;
  }

  return {
    source: p.name,
    fetchedAt: new Date().toISOString(),
    address,
    token: {
      name: token.name ?? info.name ?? null,
      symbol: token.symbol ?? info.symbol ?? null,
      imageUrl: token.image_url ?? info.image_url ?? null,
      priceUsd: num(token.price_usd),
      fdvUsd: num(token.fdv_usd),
      marketCapUsd: num(token.market_cap_usd),
      totalReserveUsd: num(token.total_reserve_in_usd),
      volume24hUsd: num(token.volume_usd?.h24),
    },
    info: {
      gtScore: num(info.gt_score),
      gtVerified: info.gt_verified ?? null,
      holdersCount: num(info.holders?.count),
      top10HolderPct: num(info.holders?.distribution_percentage?.top_10),
      // API returns "no" when renounced; otherwise an address / "yes".
      mintAuthority: info.mint_authority ?? null,
      freezeAuthority: info.freeze_authority ?? null,
      isHoneypot: info.is_honeypot ?? null,
      developerHoldingPct: num(info.developer_holding_percentage),
    },
    pools,
    ohlcvHourly: ohlcv, // [ts, o, h, l, c, v][], newest first
    topHolders,
  };
}
