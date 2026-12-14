import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchTokenSnapshot, upstreamErrorMessage } from './coingecko.js';
import { scoreToken } from './scoring.js';
import { estimateExecution } from './execution.js';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const srcRoot = fileURLToPath(new URL('../src/', import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
// Static allowlist: only these files are ever served, whatever else
// ends up in public/ later. lib/*.js maps to the shared src modules
// so the browser fallback runs the exact same code as the server.
const STATIC_FILES = new Map([
  ['index.html', join(root, 'index.html')],
  ['app.js', join(root, 'app.js')],
  ['style.css', join(root, 'style.css')],
  ['lib/coingecko.js', join(srcRoot, 'coingecko.js')],
  ['lib/scoring.js', join(srcRoot, 'scoring.js')],
  ['lib/execution.js', join(srcRoot, 'execution.js')],
]);

// Solana mint addresses are base58, 32-44 chars.
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  // Token images come from CoinGecko's CDN; the keyless GeckoTerminal
  // API is allowed for the browser fallback. Everything else same-origin.
  'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self' https://api.geckoterminal.com; base-uri 'none'",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 405, { error: 'Method not allowed.' });
    }
    if (url.pathname === '/api/check') {
      const address = (url.searchParams.get('address') || '').trim();
      if (!MINT_RE.test(address)) {
        return json(res, 400, { error: 'That does not look like a Solana mint address (base58, 32–44 characters). Paste the token mint, not a wallet or pool address.' });
      }
      let orderUsd = 100;
      if (url.searchParams.has('size')) {
        const sizeParam = Number(url.searchParams.get('size'));
        if (!Number.isFinite(sizeParam) || sizeParam <= 0 || sizeParam > 1_000_000) {
          return json(res, 400, { error: 'Order size must be a number between $0.01 and $1,000,000.' });
        }
        orderUsd = sizeParam;
      }
      const snapshot = await fetchTokenSnapshot(address);
      const result = scoreToken(snapshot);
      const execution = estimateExecution(snapshot.pools, orderUsd);
      return json(res, 200, { snapshot, result, execution });
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!STATIC_FILES.has(file)) return json(res, 404, { error: 'Not found.' });
    const body = await readFile(STATIC_FILES.get(file));
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': MIME[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    if (err.code === 'ENOENT') return json(res, 404, { error: 'Not found.' });
    // Log the provider detail server-side; the client gets a plain,
    // actionable message with no upstream body or URL in it.
    console.error(err.message);
    const { httpStatus, message } = upstreamErrorMessage(err);
    return json(res, httpStatus, { error: message });
  }
});

function json(res, status, obj) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

server.listen(PORT, () => {
  const keyed = Boolean(process.env.COINGECKO_API_KEY);
  console.log(`long-tail-risk-check on http://localhost:${PORT} (CoinGecko key: ${keyed ? 'configured' : 'none, keyless fallback'})`);
});
