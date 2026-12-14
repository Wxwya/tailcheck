const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// Money with precision matched to magnitude: $661,895 / $2.74 / $0.36 /
// $0.0000019 (a memecoin price must not round to $0.000002 or $0).
function fmtUsd(n) {
  if (n == null || !Number.isFinite(n)) return 'n/a';
  const abs = Math.abs(n);
  if (abs === 0) return '$0';
  if (abs >= 100) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 0.01) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return '$' + n.toPrecision(2);
}
function fmtPct(n, digits = 2) {
  if (n == null || !Number.isFinite(n)) return 'n/a';
  if (n > 0 && n < 0.01) return '<0.01%';
  return n.toFixed(digits) + '%';
}
function ageLabel(iso) {
  if (!iso) return 'n/a';
  const h = (Date.now() - Date.parse(iso)) / 3_600_000;
  if (!(h >= 0)) return 'n/a';
  if (h < 48) return h.toFixed(1) + 'h';
  if (h < 24 * 365) return (h / 24).toFixed(1) + 'd';
  return (h / (24 * 365)).toFixed(1) + 'y';
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let requestSeq = 0;
let currentAddress = null;

// Server mode first (Analyst key stays server-side). On a static host
// (GitHub Pages demo) there is no /api/check, so fall back to calling
// the keyless GeckoTerminal API (CoinGecko onchain data) directly
// from the browser with the same scoring/execution modules. A JSON
// error from a real server is respected, never masked by the fallback.
async function fetchCheck(address, size) {
  try {
    const res = await fetch('api/check?address=' + encodeURIComponent(address) + '&size=' + encodeURIComponent(size));
    const data = await res.json().catch(() => null);
    if (data && (res.ok || data.error)) {
      if (!res.ok) throw new Error(data.error);
      return data;
    }
    // Non-JSON response (e.g. static-host 404 page): fall through.
  } catch (err) {
    if (err instanceof Error && err.message && !/fetch|network|load/i.test(err.message)) throw err;
  }
  const [{ fetchTokenSnapshot, upstreamErrorMessage }, { scoreToken }, { estimateExecution }] =
    await Promise.all([
      import('./lib/coingecko.js'),
      import('./lib/scoring.js'),
      import('./lib/execution.js'),
    ]);
  try {
    const snapshot = await fetchTokenSnapshot(address, { keylessOnly: true });
    return { snapshot, result: scoreToken(snapshot), execution: estimateExecution(snapshot.pools, size) };
  } catch (err) {
    throw new Error(upstreamErrorMessage(err).message);
  }
}

function setStatus(text, kind = '') {
  const status = $('#status');
  status.textContent = text;
  status.dataset.kind = kind;
}
function setBusy(busy) {
  $('#check').disabled = busy;
  $('#check').textContent = busy ? 'Checking…' : 'Check risk';
  document.querySelectorAll('[data-preset]').forEach((b) => { b.disabled = busy; });
}

async function check(address) {
  const seq = ++requestSeq;
  setBusy(true);
  setStatus('Fetching CoinGecko onchain data…', 'loading');
  try {
    const size = Number($('#size').value);
    if (!Number.isFinite(size) || size <= 0 || size > 1_000_000) {
      throw new Error('Order size must be between $0.01 and $1,000,000.');
    }
    const data = await fetchCheck(address, size);
    if (seq !== requestSeq) return; // a newer check superseded this one
    currentAddress = address;
    render(data.snapshot, data.result, data.execution);
    setStatus('');
    $('#empty-state').classList.add('hidden');
    const params = new URLSearchParams({ address, size: String(size) });
    history.replaceState(null, '', '?' + params.toString());
  } catch (err) {
    if (seq !== requestSeq) return;
    setStatus('⚠ ' + err.message, 'error');
  } finally {
    if (seq === requestSeq) setBusy(false);
  }
}

function render(snap, result, execution) {
  const t = snap.token;
  $('#token-name').textContent = `${t.name ?? 'Unknown token'} (${t.symbol ?? '?'})`;
  $('#token-meta').textContent =
    `${snap.address.slice(0, 6)}…${snap.address.slice(-6)} · price ${fmtUsd(t.priceUsd)} · ` +
    `mcap ${fmtUsd(t.marketCapUsd)} · 24h vol ${fmtUsd(t.volume24hUsd)}`;
  const copyBtn = $('#copy-address');
  copyBtn.classList.remove('hidden');
  copyBtn.textContent = 'Copy mint address';
  const img = $('#token-img');
  if (t.imageUrl) {
    img.onerror = () => img.classList.add('hidden');
    img.alt = t.symbol ? `${t.symbol} logo` : '';
    img.src = t.imageUrl;
    img.classList.remove('hidden');
  } else img.classList.add('hidden');

  $('#score').textContent = result.score;
  const arc = $('#dial-arc');
  const len = arc.getTotalLength();
  arc.style.strokeDasharray = len;
  // Start from empty so the dial animates on every check.
  arc.style.strokeDashoffset = len;
  requestAnimationFrame(() => { arc.style.strokeDashoffset = len * (1 - result.score / 100); });
  arc.dataset.band = result.verdict.band;

  const verdict = $('#verdict');
  verdict.textContent = `${result.verdict.label} · ${result.verdict.zh}`;
  verdict.dataset.band = result.verdict.band;
  $('#verdict-note').textContent = result.verdict.note;

  const gt = result.summary.gtScore;
  $('#cross-check').textContent =
    `Cross-check (not scored): CoinGecko GT Score ${gt == null ? 'n/a' : gt.toFixed(1)} · ` +
    `${result.summary.basePoolCount} base pools fetched · total liquidity ${fmtUsd(result.summary.totalLiquidityUsd)}`;

  $('#items tbody').innerHTML = result.items.map((i) => `
    <tr class="${esc(i.status ?? (i.deduction > 0 ? 'deduct' : 'pass'))}">
      <td>${esc(i.label)}</td><td class="mono">${esc(i.observed)}</td>
      <td class="points">${i.status === 'nodata' ? '—' : i.deduction > 0 ? '−' + i.deduction : '0'}</td>
      <td>${esc(i.reason)}</td>
    </tr>`).join('');

  renderExecution(execution);

  // Base pools first (they absorb a sell of this token); quote-side
  // pools after, tagged, however large their reported reserve.
  const displayPools = [...snap.pools].sort((a, b) =>
    (a.isBase === false) - (b.isBase === false) || (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));
  $('#pools tbody').innerHTML = displayPools.slice(0, 10).map((p) => `
    <tr>
      <td>${esc(p.name ?? p.address)}${p.isBase === false ? ' <span class="quote-tag">quote-side</span>' : ''}</td>
      <td>${esc(p.dex ?? 'n/a')}</td>
      <td class="mono">${fmtUsd(p.reserveUsd)}</td>
      <td>${ageLabel(p.createdAt)}</td><td class="mono">${fmtUsd(p.volume24hUsd)}</td>
      <td class="mono">${p.buys24h ?? 'n/a'} / ${p.sells24h ?? 'n/a'}</td>
      <td class="mono ${p.priceChange24hPct == null ? '' : p.priceChange24hPct >= 0 ? 'pos' : 'neg'}">${p.priceChange24hPct == null ? 'n/a' : (p.priceChange24hPct >= 0 ? '+' : '') + p.priceChange24hPct.toFixed(1) + '%'}</td>
    </tr>`).join('') || '<tr><td colspan="7">No pools found for this token on CoinGecko.</td></tr>';

  $('#source').textContent = `Source: ${snap.source} · fetched ${new Date(snap.fetchedAt).toLocaleTimeString()}`;
  $('#result').classList.remove('hidden');
}

const BAND_TEXT = {
  clean: 'clean fill — impact is noise',
  noticeable: 'noticeable — you pay real slippage both ways in and out',
  expensive: 'expensive — a chunk of the trade is gone before price moves',
  trap: 'a trap — this size cannot exit through a pool this thin',
};

function renderExecution(ex) {
  const summary = $('#exec-summary');
  const tbody = $('#execution tbody');
  const note = $('#exec-note');
  if (!ex || !ex.available) {
    summary.textContent = ex?.reason ?? 'Execution cost unavailable.';
    tbody.innerHTML = '<tr><td colspan="4">No pool with reported liquidity to estimate against.</td></tr>';
    note.textContent = '';
    return;
  }
  const c = ex.chosen;
  summary.innerHTML =
    `A <strong>${fmtUsd(ex.orderUsd)}</strong> order against the deepest pool (${esc(ex.poolName)}` +
    `${ex.poolDex ? ' on ' + esc(ex.poolDex) : ''}, ${fmtUsd(ex.poolReserveUsd)} liquidity) fills about ` +
    `<strong>${fmtPct(c.impactPct)}</strong> worse than spot (≈${fmtUsd(c.costUsd)}): ` +
    `<span class="exec-band" data-band="${esc(c.band)}">${esc(BAND_TEXT[c.band] ?? c.band)}</span>. ` +
    `Largest order keeping impact ≤1%: <strong>${fmtUsd(ex.maxOrderUsd.impact1Pct)}</strong>; ` +
    `≤3%: <strong>${fmtUsd(ex.maxOrderUsd.impact3Pct)}</strong>.`;
  tbody.innerHTML = ex.rows.map((r) => `
    <tr class="${r.sizeUsd === ex.orderUsd ? 'chosen' : ''}">
      <td class="mono">${fmtUsd(r.sizeUsd)}${r.sizeUsd === ex.orderUsd ? ' ← yours' : ''}</td>
      <td class="mono">${fmtPct(r.impactPct)}</td>
      <td class="mono">${fmtUsd(r.costUsd)}</td>
      <td class="mono">${fmtPct(r.pctOfTotalLiquidity)}</td>
    </tr>`).join('');
  note.textContent = ex.assumptions;
}

function submit() {
  const v = $('#address').value.trim();
  if (!v) {
    setStatus('Paste a Solana mint address first — or tap a demo case below.', 'error');
    $('#address').focus();
    return;
  }
  if (!MINT_RE.test(v)) {
    setStatus('⚠ That does not look like a Solana mint address (base58, 32–44 characters). Paste the token mint, not a wallet or pool address.', 'error');
    $('#address').focus();
    return;
  }
  check(v);
}

$('#check').addEventListener('click', submit);
$('#address').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
$('#size').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
document.querySelectorAll('[data-preset]').forEach((b) =>
  b.addEventListener('click', () => { $('#address').value = b.dataset.preset; check(b.dataset.preset); }));
$('#copy-address').addEventListener('click', async (e) => {
  if (!currentAddress) return;
  try {
    await navigator.clipboard.writeText(currentAddress);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    e.currentTarget.textContent = currentAddress;
  }
});

// Shareable links: ?address=<mint>&size=<usd> runs the check on load.
{
  const params = new URLSearchParams(location.search);
  const address = params.get('address')?.trim();
  const size = Number(params.get('size'));
  if (Number.isFinite(size) && size > 0 && size <= 1_000_000) $('#size').value = size;
  if (address && MINT_RE.test(address)) {
    $('#address').value = address;
    check(address);
  }
}
